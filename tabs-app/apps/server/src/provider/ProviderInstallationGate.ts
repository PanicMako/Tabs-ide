// Installation gating adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import type { ProviderInstanceId } from "@tabs/contracts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { fileInstallingMarker } from "./providerMaintenanceCommandCoordinator.ts";

interface RunningSession {
  readonly scope: Scope.Scope;
  readonly requestIdleRelease: Deferred.Deferred<void>;
  readonly closed: Deferred.Deferred<void>;
  readonly withdrawIdleRelease?: Effect.Effect<void>;
}

/** Register this before opening the adapter. Its process finalizers must run before closed. */
export const makeRunningSession = Effect.fnUntraced(function* (scope: Scope.Closeable) {
  const closed = yield* Deferred.make<void>();
  yield* Scope.addFinalizer(scope, Deferred.succeed(closed, undefined));
  let request = Deferred.makeUnsafe<void>();
  let withdrawn = Deferred.makeUnsafe<void>();
  return {
    scope,
    closed,
    get requestIdleRelease() {
      return request;
    },
    get idleReleaseWithdrawn() {
      return withdrawn;
    },
    // A timed-out update must not retire the session after a later turn. Wake a
    // pinned check so it can listen for the next update without waiting for the timer.
    withdrawIdleRelease: Effect.suspend(() => {
      const previous = withdrawn;
      request = Deferred.makeUnsafe<void>();
      withdrawn = Deferred.makeUnsafe<void>();
      return Deferred.succeed(previous, undefined).pipe(Effect.asVoid);
    }),
  };
});

export type Session = Effect.Success<ReturnType<typeof makeRunningSession>>;

interface DrainOptions<A, E, R> {
  readonly drainTimeout: Duration.Input;
  readonly onTimeout: Effect.Effect<A, E, R>;
}

// The pinned Effect version predates Semaphore.takeScoped. A blocked acquisition
// must remain interruptible for the drain timeout to release earlier permits.
const takeScoped = (semaphore: Semaphore.Semaphore, permits: number) =>
  Effect.acquireRelease(semaphore.take(permits), () => semaphore.release(permits), {
    interruptible: true,
  });

// Executions share `room` and an update drains it. A Semaphore lets a smaller request overtake a
// waiting larger one, so an update first holds `turnstile` and new executions queue behind it.
interface InstanceGate {
  readonly turnstile: Semaphore.Semaphore;
  readonly room: Semaphore.Semaphore;
  readonly sessions: Set<RunningSession>;
}

const ROOM_PERMITS = Number.MAX_SAFE_INTEGER;

/** One driver's CLI at one location; a `null` location matches the driver's CLI anywhere. */
export interface Installation {
  readonly provider: string;
  readonly location: string | null;
}

/** An installation an update replaces, which always has a location. */
export type LocatedInstallation = Installation & { readonly location: string };

/** Tells other Tabs servers on this machine that an installation is being replaced. */
export interface InstallingMarker {
  readonly isInstalling: (installation: Installation) => Effect.Effect<boolean>;
  readonly hold: (installation: LocatedInstallation) => Effect.Effect<void, never, Scope.Scope>;
}

export class ProviderInstallationGate extends Context.Service<
  ProviderInstallationGate,
  {
    /** Runs provider work once no update of the instance's installation is running or waiting. */
    readonly execute: <A, E, R>(
      instanceId: ProviderInstanceId,
      effect: Effect.Effect<A, E, R>,
      session?: RunningSession,
    ) => Effect.Effect<A, E, R>;
    /**
     * Runs an installation update after the instances' in-flight work, excluding new work. Naming
     * the `installation` also holds back new work on other Tabs servers on this machine.
     */
    readonly update: <A, E, R>(
      instanceIds: ReadonlyArray<ProviderInstanceId>,
      effect: Effect.Effect<A, E, R>,
      installation?: LocatedInstallation | null,
      options?: DrainOptions<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** Names the installation an instance runs, so `execute` can wait for another server's update. */
    readonly setInstallationResolver: (
      resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
    ) => Effect.Effect<void>;
  }
>()("tabs/provider/ProviderInstallationGate") {}

type MaintenanceIdentity = Pick<
  ProviderMaintenanceCapabilities,
  "provider" | "update" | "commandPath" | "managedUpdate"
>;

// Keyed by driver, not package: a driver whose version probe fails cannot name its package.
const installation = <Location extends string | null>(
  capabilities: MaintenanceIdentity,
  location: Location,
) => ({ provider: capabilities.provider, location });

/** Identify the installation by its executable or its managed runtime directory. */
export const installingIdentity = (capabilities: MaintenanceIdentity): LocatedInstallation | null =>
  capabilities.update
    ? installation(capabilities, capabilities.commandPath ?? capabilities.update.lockKey)
    : capabilities.managedUpdate && capabilities.commandPath
      ? installation(capabilities, capabilities.commandPath)
      : null;

/**
 * The installation an instance launches. A CLI not found now may be one an update is replacing, so
 * it waits on that package at any location: its launch would fail anyway.
 */
export const launchedInstallation = (capabilities: MaintenanceIdentity): Installation => {
  if (capabilities.commandPath !== undefined) {
    return installation(capabilities, capabilities.commandPath);
  }
  return installingIdentity(capabilities) ?? installation(capabilities, null);
};

export const make = (marker: InstallingMarker) => {
  // Instances are few and configured, so their gates are kept for the server's lifetime.
  const gates = new Map<ProviderInstanceId, InstanceGate>();
  const gateFor = (instanceId: ProviderInstanceId) =>
    Effect.sync(() => {
      const existing = gates.get(instanceId);
      if (existing) return existing;
      const gate = {
        turnstile: Semaphore.makeUnsafe(1),
        room: Semaphore.makeUnsafe(ROOM_PERMITS),
        sessions: new Set<RunningSession>(),
      };
      gates.set(instanceId, gate);
      return gate;
    });
  let resolveInstallation = (_instanceId: ProviderInstanceId): Effect.Effect<Installation | null> =>
    Effect.succeed(null);

  const execute = Effect.fn("ProviderInstallationGate.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
    session?: RunningSession,
  ) {
    // Waited for before taking a permit, so this server's own update can still drain its work.
    const installation = yield* resolveInstallation(instanceId);
    if (installation !== null) {
      yield* marker.isInstalling(installation).pipe(
        Effect.repeat({
          while: (installing) => installing,
          schedule: Schedule.spaced("1 second"),
        }),
      );
    }
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermit(
      session === undefined
        ? effect
        : Effect.gen(function* () {
            yield* Effect.uninterruptible(
              Effect.sync(() => gate.sessions.add(session)).pipe(
                Effect.andThen(
                  Scope.addFinalizer(
                    session.scope,
                    Effect.sync(() => gate.sessions.delete(session)),
                  ),
                ),
              ),
            );
            return yield* effect;
          }),
    );
  });

  const update = Effect.fn("ProviderInstallationGate.update")(function* <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
    installation?: LocatedInstallation | null,
    options?: DrainOptions<A, E, R>,
  ) {
    // A stable order keeps two updates that share instances from deadlocking.
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    const finish = yield* Effect.scoped(
      Effect.gen(function* () {
        const drain = Effect.gen(function* () {
          for (const gate of instanceGates) yield* takeScoped(gate.turnstile, 1);
          for (const gate of instanceGates) yield* takeScoped(gate.room, ROOM_PERMITS);
          // No launch can register another session while all rooms are held. Wake every idle
          // check before waiting, so a busy session doesn't delay teardown of its siblings.
          const sessions = instanceGates.flatMap((gate) => [...gate.sessions]);
          for (const session of sessions) {
            if (session.withdrawIdleRelease) {
              const withdraw = session.withdrawIdleRelease;
              yield* Effect.addFinalizer(() => withdraw);
            }
            yield* Deferred.succeed(session.requestIdleRelease, undefined);
          }
          for (const session of sessions) yield* Deferred.await(session.closed);
        });
        if (options !== undefined) {
          if (Option.isNone(yield* drain.pipe(Effect.timeoutOption(options.drainTimeout))))
            return options.onTimeout;
        } else {
          yield* drain;
        }
        // Marked only once this server's own work has drained, so other servers wait for the
        // install alone.
        if (installation) yield* marker.hold(installation);
        return Effect.succeed(yield* effect);
      }),
    );
    // Timeout recovery can need a provider too. Drop all permits and withdraw
    // requests before running it. The install itself always runs inside the scope.
    return yield* finish;
  });

  const setInstallationResolver = (
    resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
  ) =>
    Effect.sync(() => {
      resolveInstallation = resolve;
    });

  return ProviderInstallationGate.of({ execute, update, setInstallationResolver });
};

export const layer = Layer.sync(ProviderInstallationGate, () => make(fileInstallingMarker()));

/**
 * The gate when one is provided, else the work unguarded. Tests and embeddings
 * that never install providers need no gate.
 */
export const executeWhenGated = Effect.fn("ProviderInstallationGate.executeWhenGated")(function* <
  A,
  E,
  R,
>(instanceId: ProviderInstanceId, effect: Effect.Effect<A, E, R>, session?: RunningSession) {
  const gate = yield* Effect.serviceOption(ProviderInstallationGate);
  return yield* gate._tag === "Some" ? gate.value.execute(instanceId, effect, session) : effect;
});

export const updateWhenGated = Effect.fn("ProviderInstallationGate.updateWhenGated")(function* <
  A,
  E,
  R,
>(
  instanceIds: ReadonlyArray<ProviderInstanceId>,
  effect: Effect.Effect<A, E, R>,
  installation?: LocatedInstallation | null,
  options?: DrainOptions<A, E, R>,
) {
  const gate = yield* Effect.serviceOption(ProviderInstallationGate);
  return yield* gate._tag === "Some"
    ? gate.value.update(instanceIds, effect, installation, options)
    : effect;
});
