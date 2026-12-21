// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  type ServerProvider,
  ServerSettingsError,
} from "@tabs/contracts";
import { resolveServerBackgroundActivitySettings } from "@tabs/shared/backgroundActivitySettings";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { installationAdvisory } from "./providerInstallationIdentity.ts";
import { applyUsageLimitsUpdate, resolveUsageLimitsAfterProbe } from "./providerUsageLimits.ts";
import type { ServerProviderShape } from "./ServerProvider.ts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";

// The registry rebuilds a provider instance whenever its config changes (even a setting that cannot
// affect health, like Claude's auto-compact window). The rebuilt instance used to start from a
// "has not been checked yet" warning until its first probe finished. Drivers that opt in keep the
// last probed snapshot here so a rebuild shows the previous status while the re-probe runs.
const lastProbedSnapshots = new Map<string, ServerProvider>();
const retainedSnapshotKey = (snapshot: ServerProvider) =>
  `${snapshot.driver}:${snapshot.instanceId ?? ""}`;

interface ProviderSnapshotState {
  readonly snapshot: ServerProvider;
  readonly enrichmentGeneration: number;
  // Explicit refreshes publish once, when the one-shot lookup finishes. Until then
  // readers may still see the last offer, but an empty result must not re-verify it.
  readonly pending: {
    readonly done: Deferred.Deferred<void>;
    readonly result: ServerProvider;
  } | null;
}

const ENRICHMENT_REFRESH_TIMEOUT = Duration.seconds(25);

function withoutAdvisory(snapshot: ServerProvider): ServerProvider {
  if (!snapshot.versionAdvisory) return snapshot;
  const { versionAdvisory: _previous, ...rest } = snapshot;
  return rest;
}

function updateChecksEnabled(settings: unknown): boolean {
  return (
    settings !== false &&
    !(
      typeof settings === "object" &&
      settings !== null &&
      "enableProviderUpdateChecks" in settings &&
      settings.enableProviderUpdateChecks === false
    )
  );
}

function terminalUpdate(snapshot: ServerProvider): boolean {
  const status = snapshot.updateState?.status;
  return status === "succeeded" || status === "failed" || status === "unchanged";
}

// A health probe usually has no release metadata. Preserve the previous answer
// only while a lookup for the very same installation is in flight.
function knownAdvisory(previous: ServerProvider, probed: ServerProvider) {
  const known = previous.versionAdvisory;
  const next = probed.versionAdvisory;
  if (
    !previous.enabled ||
    !previous.installed ||
    !probed.enabled ||
    !probed.installed ||
    previous.driver !== probed.driver ||
    previous.instanceId !== probed.instanceId ||
    !probed.version ||
    probed.version !== previous.version ||
    !known?.latestVersion ||
    known.currentVersion !== probed.version ||
    !Equal.equals(previous.runtimePaths, probed.runtimePaths) ||
    terminalUpdate(previous) ||
    terminalUpdate(probed) ||
    next?.latestVersion ||
    (next &&
      (next.currentVersion !== probed.version ||
        next.installationId !== known.installationId ||
        next.updateCommand !== known.updateCommand ||
        next.canUpdate !== known.canUpdate))
  )
    return undefined;
  return known;
}

// Every driver kicks off its own first health probe when it is built. Left
// unbounded, all of them spawn CLIs/servers in the same instant and starve the
// app's own startup (backend listen, editor workbench). Share a small gate so
// they run a couple at a time; the registry's refresh can still go first.
const STARTUP_PROBE_CONCURRENCY = 2;
const startupProbeGate = Semaphore.makeUnsafe(STARTUP_PROBE_CONCURRENCY);

function withUsageLimits(
  snapshot: ServerProvider,
  usageLimits: ServerProvider["usageLimits"],
): ServerProvider {
  if (snapshot.usageLimits === usageLimits) {
    return snapshot;
  }
  const { usageLimits: _previous, ...rest } = snapshot;
  return usageLimits ? { ...rest, usageLimits } : rest;
}

export const makeManagedServerProvider = Effect.fn("makeManagedServerProvider")(function* <
  Settings,
>(input: {
  readonly resolveMaintenance?: ServerProviderShape["resolveMaintenance"];
  readonly maintenanceCapabilities?: ProviderMaintenanceCapabilities;
  readonly getSettings: Effect.Effect<Settings, ServerSettingsError>;
  readonly streamSettings: Stream.Stream<Settings>;
  readonly haveSettingsChanged: (previous: Settings, next: Settings) => boolean;
  readonly initialSnapshot: (settings: Settings) => Effect.Effect<ServerProvider>;
  readonly checkProvider: Effect.Effect<ServerProvider, ServerSettingsError>;
  readonly enrichSnapshot?: (input: {
    readonly settings: Settings;
    readonly snapshot: ServerProvider;
    readonly getSnapshot: Effect.Effect<ServerProvider>;
    readonly publishSnapshot: (snapshot: ServerProvider) => Effect.Effect<void>;
  }) => Effect.Effect<void>;
  /** Wait for a bounded one-shot enrichment on explicit refresh. Leave streams asynchronous. */
  readonly awaitEnrichmentOnRefresh?: boolean;
  readonly refreshInterval?: Duration.Input;
  readonly refreshOnInterval?: boolean;
  /** Show the last probed status, not a "not checked yet" warning, when this provider is rebuilt. */
  readonly retainSnapshotAcrossRebuilds?: boolean;
  readonly checkProviderOnSettingsChange?: (previous: Settings, next: Settings) => boolean;
}): Effect.fn.Return<
  ServerProviderShape,
  ServerSettingsError,
  Scope.Scope | BackgroundPolicy.BackgroundPolicy | ServerSettings.ServerSettingsService
> {
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const refreshSemaphore = yield* Semaphore.make(1);
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<ServerProvider>(),
    PubSub.shutdown,
  );
  const initialSettings = yield* input.getSettings;
  const pendingSnapshot = yield* input.initialSnapshot(initialSettings);
  const retained = input.retainSnapshotAcrossRebuilds
    ? lastProbedSnapshots.get(retainedSnapshotKey(pendingSnapshot))
    : undefined;
  const initialSnapshot =
    retained !== undefined && retained.enabled === pendingSnapshot.enabled
      ? withoutAdvisory(retained)
      : pendingSnapshot;
  const snapshotStateRef = yield* Ref.make<ProviderSnapshotState>({
    snapshot: initialSnapshot,
    enrichmentGeneration: 0,
    pending: null,
  });
  const settingsRef = yield* Ref.make(initialSettings);
  const hasProbedRef = yield* Ref.make(false);
  const enrichmentFiberRef = yield* Ref.make<Fiber.Fiber<void, unknown> | null>(null);
  const scope = yield* Effect.scope;
  const closed = yield* Deferred.make<void>();
  const getSnapshot = Ref.get(snapshotStateRef).pipe(Effect.map((state) => state.snapshot));
  const awaitOnRefresh = input.awaitEnrichmentOnRefresh === true && !!input.enrichSnapshot;
  const resolveMaintenance: ServerProviderShape["resolveMaintenance"] =
    input.resolveMaintenance ??
    (() =>
      Effect.succeed(
        input.maintenanceCapabilities ?? {
          provider: initialSnapshot.driver,
          packageName: null,
          update: null,
        },
      ));

  const completeEnrichment = Effect.fn("completeEnrichment")(function* (generation: number) {
    const completed = yield* Ref.modify(snapshotStateRef, (state) => {
      if (state.enrichmentGeneration !== generation || !state.pending) {
        return [null, state] as const;
      }
      const snapshot =
        scope.state._tag === "Closed"
          ? state.snapshot
          : withUsageLimits(state.pending.result, state.snapshot.usageLimits);
      return [
        { snapshot, done: state.pending.done },
        // Ignore a late callback from a timed-out lookup.
        { snapshot, pending: null, enrichmentGeneration: generation + 1 },
      ] as const;
    });
    if (completed) {
      const publish =
        scope.state._tag === "Closed"
          ? Effect.void
          : PubSub.publish(changesPubSub, completed.snapshot);
      yield* publish.pipe(Effect.ensuring(Deferred.succeed(completed.done, undefined)));
    }
  });

  const publishEnrichedSnapshot = Effect.fn("publishEnrichedSnapshot")(function* (
    generation: number,
    nextSnapshot: ServerProvider,
  ) {
    const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
      if (scope.state._tag === "Closed" || state.enrichmentGeneration !== generation) {
        return [null, state] as const;
      }
      if (state.pending) {
        return [null, { ...state, pending: { ...state.pending, result: nextSnapshot } }] as const;
      }
      const merged = withUsageLimits(nextSnapshot, state.snapshot.usageLimits);
      if (Equal.equals(state.snapshot, merged)) {
        return [null, state] as const;
      }
      return [merged, { ...state, snapshot: merged }] as const;
    });
    if (snapshotToPublish === null) {
      return;
    }
    yield* PubSub.publish(changesPubSub, snapshotToPublish);
  });

  const restartSnapshotEnrichment = Effect.fn("restartSnapshotEnrichment")(function* (
    settings: Settings,
    snapshot: ServerProvider,
    generation: number,
    deferred: boolean,
  ) {
    const previousFiber = yield* Ref.getAndSet(enrichmentFiberRef, null);
    if (previousFiber) {
      // An old lookup may still be running a finalizer. Generation checks already
      // make it harmless, so do not hold the probe semaphore waiting for it.
      yield* Fiber.interrupt(previousFiber).pipe(Effect.forkIn(scope, { startImmediately: true }));
    }
    const enrich = input.enrichSnapshot;
    if (!enrich || (!snapshot.enabled && awaitOnRefresh)) return;
    const lookup = Effect.suspend(() =>
      enrich({
        settings,
        snapshot,
        getSnapshot,
        publishSnapshot: (nextSnapshot) =>
          publishEnrichedSnapshot(
            generation,
            !updateChecksEnabled(settings) && nextSnapshot.versionAdvisory?.latestVersion
              ? withoutAdvisory(nextSnapshot)
              : nextSnapshot,
          ),
      }),
    );
    // The service owns the timeout so a cancelled caller cannot leave publication
    // suspended. Release readers before waiting for a hung lookup to be interrupted.
    const bounded = deferred
      ? lookup.pipe(
          Effect.timeoutOrElse({
            duration: ENRICHMENT_REFRESH_TIMEOUT,
            orElse: () => completeEnrichment(generation),
          }),
          Effect.ensuring(completeEnrichment(generation)),
        )
      : lookup;
    const fiber = yield* bounded.pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope, { uninterruptible: false }),
    );
    yield* Ref.set(enrichmentFiberRef, fiber);
  });

  const applySnapshotBase = Effect.fn("applySnapshot")(function* (
    nextSettings: Settings,
    options?: { readonly forceRefresh?: boolean; readonly explicit?: boolean },
  ) {
    const forceRefresh = options?.forceRefresh === true;
    const previousSettings = yield* Ref.get(settingsRef);
    const settingsChanged =
      input.haveSettingsChanged(previousSettings, nextSettings) ||
      updateChecksEnabled(previousSettings) !== updateChecksEnabled(nextSettings);
    if (!forceRefresh && !settingsChanged) {
      yield* Ref.set(settingsRef, nextSettings);
      return (yield* Ref.get(snapshotStateRef)).snapshot;
    }

    const skipProbe =
      !forceRefresh &&
      input.checkProviderOnSettingsChange?.(previousSettings, nextSettings) === false;
    const probed = skipProbe ? undefined : yield* input.checkProvider;
    const wasProbed = yield* Ref.get(hasProbedRef);
    const previous = (yield* Ref.get(snapshotStateRef)).snapshot;
    const checksEnabled = updateChecksEnabled(nextSettings);
    let known =
      input.enrichSnapshot && probed && wasProbed && !settingsChanged && checksEnabled
        ? knownAdvisory(previous, probed)
        : undefined;
    if (known?.installationId) {
      // Reuse the driver's cached ownership result. Never start a fresh ownership
      // check just to preserve a provisional offer, or delay a probe indefinitely.
      const capabilities = yield* resolveMaintenance().pipe(Effect.timeoutOption("1 second"));
      if (
        Option.isNone(capabilities) ||
        // Managed runtimes report release state inline. Their stream observes
        // later changes, so a missing offer is already an authoritative answer.
        capabilities.value.managedRuntime ||
        installationAdvisory(capabilities.value).installationId !== known.installationId
      ) {
        known = undefined;
      }
    }

    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        if (scope.state._tag === "Closed") return yield* getSnapshot;
        if (probed) {
          yield* Ref.set(hasProbedRef, true);
          if (input.retainSnapshotAcrossRebuilds) {
            lastProbedSnapshots.set(retainedSnapshotKey(probed), withoutAdvisory(probed));
          }
        }
        const done = awaitOnRefresh ? yield* Deferred.make<void>() : null;
        const next = yield* Ref.modify(snapshotStateRef, (state) => {
          const generation = state.enrichmentGeneration + 1;
          const base = probed
            ? withUsageLimits(
                checksEnabled ? probed : withoutAdvisory(probed),
                resolveUsageLimitsAfterProbe({
                  published: state.snapshot.usageLimits,
                  probed: probed.usageLimits,
                }),
              )
            : withoutAdvisory(state.snapshot);
          const snapshot =
            known && state.snapshot.versionAdvisory === known
              ? { ...base, versionAdvisory: known }
              : base;
          // A settings change or timer can supersede an explicit refresh, too.
          const pending =
            done && base.enabled && (options?.explicit || state.pending)
              ? { done, result: base }
              : null;
          const publish =
            !pending && (probed !== undefined || snapshot !== state.snapshot || !!state.pending);
          return [
            { snapshot, base, generation, replaced: state.pending, publish, deferred: !!pending },
            { snapshot, pending, enrichmentGeneration: generation },
          ] as const;
        });
        yield* Ref.set(settingsRef, nextSettings);
        // Install the replacement before releasing old waiters, even if the old
        // enrichment fiber has never started and cannot run its own finalizer.
        if (next.replaced) yield* Deferred.succeed(next.replaced.done, undefined);
        if (next.publish) yield* PubSub.publish(changesPubSub, next.snapshot);
        yield* restartSnapshotEnrichment(nextSettings, next.base, next.generation, next.deferred);
        return next.snapshot;
      }),
    );
  });

  const applyUsageLimits: ServerProviderShape["applyUsageLimits"] = (update) =>
    Effect.gen(function* () {
      const snapshotToPublish = yield* Ref.modify(snapshotStateRef, (state) => {
        if (scope.state._tag === "Closed") return [null, state] as const;
        const usageLimits = applyUsageLimitsUpdate({
          previous: state.snapshot.usageLimits,
          update,
          checkedAt: update.checkedAt,
        });
        if (usageLimits === state.snapshot.usageLimits) {
          return [null, state] as const;
        }
        const snapshot = withUsageLimits(state.snapshot, usageLimits);
        return [state.pending ? null : snapshot, { ...state, snapshot }] as const;
      });
      if (snapshotToPublish !== null) {
        yield* PubSub.publish(changesPubSub, snapshotToPublish);
      }
    });

  const refreshSnapshot = Effect.fn("refreshSnapshot")(function* (explicit = false) {
    if (scope.state._tag === "Closed") return yield* getSnapshot;
    const snapshot = yield* refreshSemaphore.withPermits(1)(
      input.getSettings.pipe(
        Effect.flatMap((settings) => applySnapshotBase(settings, { forceRefresh: true, explicit })),
      ),
    );
    if (!explicit || !awaitOnRefresh) return snapshot;
    // Wait outside the probe semaphore. If another refresh takes over, follow
    // its own deadline instead of returning or flushing its incomplete result.
    while (true) {
      const state = yield* Ref.get(snapshotStateRef);
      if (!state.pending) return state.snapshot;
      yield* Deferred.await(state.pending.done);
    }
  });

  const hasProviderStatusDemand = Effect.gen(function* () {
    const state = yield* Ref.get(snapshotStateRef);
    const instanceId = state.snapshot.instanceId;
    const [genericDemand, instanceDemand] = yield* Effect.all([
      backgroundPolicy.shouldRunScopeWork({ type: "provider-status" }),
      backgroundPolicy.shouldRunScopeWork({ type: "provider-status", instanceId }),
    ]);
    return genericDemand || instanceDemand;
  });

  const getRefreshInterval =
    input.refreshInterval !== undefined
      ? Effect.succeed(input.refreshInterval)
      : serverSettings.getSettings.pipe(
          Effect.map(
            (settings) =>
              resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
          ),
          Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
        );

  const refreshIntervalChanges = yield* Queue.sliding<void>(1);
  if (input.refreshInterval === undefined) {
    const serverSettingsChanges = yield* serverSettings.subscribeChanges;
    yield* serverSettingsChanges.pipe(
      Stream.map((settings) =>
        Duration.toMillis(
          resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval,
        ),
      ),
      Stream.changes,
      Stream.runForEach(() => Queue.offer(refreshIntervalChanges, undefined).pipe(Effect.asVoid)),
      Effect.forkScoped,
    );
  }

  yield* Stream.runForEach(input.streamSettings, (nextSettings) =>
    refreshSemaphore
      .withPermits(1)(applySnapshotBase(nextSettings))
      .pipe(Effect.ignoreCause({ log: true })),
  ).pipe(Effect.forkScoped);

  yield* Effect.forever(
    getRefreshInterval.pipe(
      Effect.flatMap((refreshInterval) =>
        Effect.raceFirst(
          Effect.sleep(
            Duration.toMillis(Duration.fromInputUnsafe(refreshInterval)) <= 0
              ? "60 seconds"
              : refreshInterval,
          ).pipe(Effect.as(true)),
          Queue.take(refreshIntervalChanges).pipe(Effect.as(false)),
        ).pipe(
          Effect.flatMap((intervalElapsed) =>
            input.refreshOnInterval !== false &&
            intervalElapsed &&
            Duration.toMillis(Duration.fromInputUnsafe(refreshInterval)) > 0
              ? hasProviderStatusDemand.pipe(
                  Effect.flatMap((shouldRefresh) =>
                    shouldRefresh ? refreshSnapshot().pipe(Effect.asVoid) : Effect.void,
                  ),
                )
              : Effect.void,
          ),
        ),
      ),
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);

  // Skip the initial probe if something else (the registry's startup refresh)
  // already probed this provider while we waited for a startup slot.
  yield* startupProbeGate
    .withPermits(1)(
      refreshSemaphore.withPermits(1)(
        Effect.gen(function* () {
          if (yield* Ref.get(hasProbedRef)) return;
          // Settings may have changed while startup was waiting for a probe slot.
          yield* applySnapshotBase(yield* Ref.get(settingsRef), { forceRefresh: true });
        }),
      ),
    )
    .pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);

  // Registry refreshes run in the caller's scope, which can outlive this
  // instance. A replacement can close us during a probe or before a forked
  // lookup has even started and installed its own cleanup.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* Deferred.succeed(closed, undefined);
      yield* completeEnrichment((yield* Ref.get(snapshotStateRef)).enrichmentGeneration);
    }),
  );

  return {
    resolveMaintenance,
    getSnapshot,
    refresh: refreshSnapshot(true).pipe(
      Effect.raceFirst(Deferred.await(closed).pipe(Effect.andThen(getSnapshot))),
      Effect.tapError(Effect.logError),
      Effect.orDie,
    ),
    applyUsageLimits,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
  } satisfies ServerProviderShape;
});
