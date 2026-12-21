// @effect-diagnostics nodeBuiltinImport:off - Update leases coordinate Node server processes.
// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { check, lock } from "proper-lockfile";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import type {
  Installation,
  InstallingMarker,
  LocatedInstallation,
} from "./ProviderInstallationGate.ts";

export interface ProviderMaintenanceCommandCoordinatorShape<E> {
  readonly withCommandLock: <A, R>(input: {
    readonly targetKey: string;
    readonly lockKey: string;
    readonly onQueued?: Effect.Effect<void, E, R>;
    readonly run: Effect.Effect<A, E, R>;
  }) => Effect.Effect<A, E, R>;
}

const LEASE_STALE_MS = 60_000;
const INSTALLING_STALE_MS = 20_000;

export const ProviderMaintenanceLockDirectory = Context.Reference<string>(
  "tabs/provider/ProviderMaintenanceLockDirectory",
  {
    defaultValue: () =>
      NodePath.join(
        NodeOS.tmpdir(),
        process.getuid ? `tabs-provider-updates-${process.getuid()}` : "tabs-provider-updates",
      ),
  },
);

const hash = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 32);

class MachineLockError extends Data.TaggedError("MachineLockError")<{
  readonly held: boolean;
  readonly cause: unknown;
}> {}

// On a shared temporary volume, do not follow a pre-existing link or use another user's directory.
async function checkDirectory(directory: string) {
  const info = await NodeFSP.lstat(directory);
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  ) {
    throw new Error("Provider update lock directory is not private.");
  }
}

const acquireLease = Effect.fn("providerMaintenanceCommandCoordinator.acquireLease")(function* (
  directory: string,
  name: string,
  stale: number,
) {
  const lost = yield* Deferred.make<void>();
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
        await checkDirectory(directory);
        return lock(NodePath.join(directory, name), {
          realpath: false,
          stale,
          update: Math.min(stale / 4, 10_000),
          onCompromised: () => Deferred.doneUnsafe(lost, Effect.void),
        });
      },
      catch: (cause) =>
        new MachineLockError({
          held: (cause as NodeJS.ErrnoException | null)?.code === "ELOCKED",
          cause,
        }),
    }),
    // Releasing a lease that was already lost must not mask the result of the protected work.
    (release) => Effect.promise(() => release().catch(() => undefined)),
  );
  return { lost: Deferred.await(lost) };
});

/** Publish this server's work until its scope closes. Reacquire if a suspend loses the lease. */
export const workLease = Effect.fn("providerMaintenanceCommandCoordinator.workLease")(function* (
  directory?: string,
) {
  return yield* acquireLease(
    directory ?? (yield* ProviderMaintenanceLockDirectory),
    `work-${NodeCrypto.randomUUID()}`,
    LEASE_STALE_MS,
  );
});

const anyLeaseHeld = (directory: string, prefix: string, stale: number, onError: boolean) =>
  Effect.promise(async () => {
    try {
      await checkDirectory(directory);
      return await NodeFSP.readdir(directory);
    } catch (cause) {
      return (cause as NodeJS.ErrnoException | null)?.code === "ENOENT" ? [] : null;
    }
  }).pipe(
    Effect.flatMap((names) =>
      names === null
        ? Effect.succeed(onError)
        : Effect.forEach(
            names.filter((name) => name.startsWith(prefix) && name.endsWith(".lock")),
            (name) =>
              Effect.promise(() =>
                check(NodePath.join(directory, name.slice(0, -5)), {
                  realpath: false,
                  stale,
                }).catch(() => onError),
              ),
            { concurrency: 8 },
          ).pipe(Effect.map((held) => held.includes(true))),
    ),
  );

/** An unreadable directory or lease is unsafe for unattended updates. */
export const machineHasWork = Effect.fn("providerMaintenanceCommandCoordinator.machineHasWork")(
  function* (directory?: string) {
    return yield* anyLeaseHeld(
      directory ?? (yield* ProviderMaintenanceLockDirectory),
      "work-",
      LEASE_STALE_MS,
      true,
    );
  },
);

/** A missing command during replacement still waits for that driver at any location. */
export const fileInstallingMarker = (directory?: string): InstallingMarker => {
  const prefix = (installation: Installation) => `installing-${hash(installation.provider)}-`;
  const name = (installation: LocatedInstallation) =>
    `${prefix(installation)}${hash(installation.location)}`;
  return {
    isInstalling: (installation) =>
      Effect.gen(function* () {
        const root = directory ?? (yield* ProviderMaintenanceLockDirectory);
        const { location } = installation;
        // An unavailable directory prevents updates, but must not block ordinary sessions.
        if (location === null)
          return yield* anyLeaseHeld(root, prefix(installation), INSTALLING_STALE_MS, false);
        return yield* Effect.promise(async () => {
          try {
            await checkDirectory(root);
            return await check(NodePath.join(root, name({ ...installation, location })), {
              realpath: false,
              stale: INSTALLING_STALE_MS,
            });
          } catch {
            return false;
          }
        });
      }),
    hold: (installation) =>
      Effect.gen(function* () {
        const root = directory ?? (yield* ProviderMaintenanceLockDirectory);
        // The gate requires a marker before it runs an update. Its caller catches a failure here.
        yield* acquireLease(root, name(installation), INSTALLING_STALE_MS).pipe(
          Effect.catch(() => Effect.die(new Error("Could not reserve the provider installation."))),
        );
      }),
  };
};

export const makeProviderMaintenanceCommandCoordinator = Effect.fn(
  "makeProviderMaintenanceCommandCoordinator",
)(function* <E>(input: {
  readonly makeAlreadyRunningError: (targetKey: string) => E;
  readonly makeLockError?: (targetKey: string, reason: "busy" | "unavailable" | "lost") => E;
  readonly lockWait?: Duration.Input;
}) {
  const directory = yield* ProviderMaintenanceLockDirectory;
  const runningTargetsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const locksRef = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map());

  const acquireTarget = Effect.fn("acquireTarget")(function* (targetKey: string) {
    return yield* Ref.modify(runningTargetsRef, (runningTargets) => {
      if (runningTargets.has(targetKey)) {
        return [false, runningTargets] as const;
      }
      const next = new Set(runningTargets);
      next.add(targetKey);
      return [true, next] as const;
    });
  });

  const releaseTarget = (targetKey: string) =>
    Ref.update(runningTargetsRef, (runningTargets) => {
      const next = new Set(runningTargets);
      next.delete(targetKey);
      return next;
    });

  const getLock = Effect.fn("getProviderMaintenanceCommandLock")(function* (lockKey: string) {
    const existing = (yield* Ref.get(locksRef)).get(lockKey);
    if (existing) {
      return existing;
    }

    const lock = yield* Semaphore.make(1);
    return yield* Ref.modify(locksRef, (locks) => {
      const current = locks.get(lockKey);
      if (current) {
        return [current, locks] as const;
      }
      const next = new Map(locks);
      next.set(lockKey, lock);
      return [lock, next] as const;
    });
  });

  const withCommandLock: ProviderMaintenanceCommandCoordinatorShape<E>["withCommandLock"] = ({
    targetKey,
    lockKey,
    onQueued,
    run,
  }) =>
    Effect.acquireUseRelease(
      acquireTarget(targetKey),
      (acquired) =>
        Effect.scoped(
          Effect.gen(function* () {
            if (!acquired) return yield* Effect.fail(input.makeAlreadyRunningError(targetKey));
            if (onQueued) yield* onQueued;
            const failure = (reason: "busy" | "unavailable" | "lost") =>
              input.makeLockError?.(targetKey, reason) ?? input.makeAlreadyRunningError(targetKey);
            const local = yield* getLock(lockKey);
            // Only the wait is bounded. Do not interrupt a running installer on queue timeout.
            const { lost } = yield* Effect.acquireRelease(local.take(1), () => local.release(1), {
              interruptible: true,
            }).pipe(
              Effect.andThen(
                acquireLease(directory, hash(lockKey), LEASE_STALE_MS).pipe(
                  Effect.retry({
                    while: (error) => error.held,
                    times: 30,
                    schedule: Schedule.spaced("1 second"),
                  }),
                  Effect.mapError((error) => failure(error.held ? "busy" : "unavailable")),
                ),
              ),
              Effect.timeoutOrElse({
                duration: input.lockWait ?? "30 seconds",
                orElse: () => Effect.fail(failure("busy")),
              }),
            );
            return yield* Effect.raceFirst(
              // The gate and idle recheck must use the same directory as the command lock.
              run.pipe(Effect.provideService(ProviderMaintenanceLockDirectory, directory)),
              lost.pipe(Effect.flatMap(() => Effect.fail(failure("lost")))),
            );
          }),
        ),
      (acquired) => (acquired ? releaseTarget(targetKey) : Effect.void),
    );

  return {
    withCommandLock,
  } satisfies ProviderMaintenanceCommandCoordinatorShape<E>;
});
