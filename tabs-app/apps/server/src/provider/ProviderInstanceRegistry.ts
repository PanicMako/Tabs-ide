/**
 * ProviderInstanceRegistry — the single Effect service in the new model.
 *
 * Owns a `Map<ProviderInstanceId, ProviderInstance>` produced by running
 * registered driver factories against `ServerSettings.providerInstances`.
 * The registry watches settings; when an instance's runtime config changes (or
 * the entry disappears), the registry tears down the affected instance's
 * scope and rebuilds — that's the entire hot-reload story.
 *
 * What rest-of-server reads from here:
 *   - `getInstance(instanceId)` — for routing turn/session calls.
 *   - `listInstances` — for snapshot aggregation in `ProviderRegistry`.
 *   - `listUnavailable` — `ServerProvider` shadows for instances whose
 *     driver is not registered in this build (rollback / fork tolerance).
 *   - `streamChanges` — coalesced "registry mutated" pings so consumers
 *     can re-pull lists or re-broadcast.
 *
 * The live implementation (`makeProviderInstanceRegistry`, `layer`) also
 * provides its sibling mutator.
 *
 * Materializes every entry in a `ProviderInstanceConfigMap`:
 *
 *   - When the entry's `driver` matches a registered driver, the registry
 *     decodes the opaque `config` envelope through `driver.configSchema`
 *     and calls `driver.create()` inside a fresh child scope. The
 *     resulting `ProviderInstance` is stored keyed by instance id,
 *     alongside its scope so the entry can be torn down independently.
 *   - When the entry's `driver` is unknown to this build (fork, rollback,
 *     in-flight PR branch), the registry emits an `"unavailable"` shadow
 *     `ServerProvider` snapshot instead of failing. This is what makes
 *     downgrades and fork-hopping safe per the
 *     `forward/backward compatibility invariant` in
 *     `packages/contracts/src/providerInstance.ts`.
 *   - When the entry's config fails schema decode, the registry logs and
 *     emits a shadow snapshot with the schema detail — same bucket as an
 *     unknown driver.
 *
 * Unlike the pre-Slice-D layer, the registry now holds mutable state
 * (`Ref`s + `PubSub`) and exposes an internal mutator
 * (`ProviderInstanceRegistryMutator`) whose `reconcile` method diffs a
 * fresh config map against the live state, tearing down removed instances
 * and building new ones without disturbing unaffected instances.
 *
 * Every live instance runs inside its own child `Scope`. The registry's
 * own scope owns all child scopes via finalizers, so closing the registry
 * tears every instance down in reverse order; closing a single instance
 * (via `reconcile` removing it) leaves the rest untouched.
 *
 * @module provider/ProviderInstanceRegistry
 */
import { secretReferencesInSettings } from "@tabs/contracts";
import {
  resolveInstanceConfigSecrets,
  resolveInstanceEnvironment,
  secretReferencesIn,
  sameSecretReference,
  unreadableSecretReason,
} from "./ProviderInstanceSecrets.ts";
import {
  providerInstanceConfigEnabledFlag,
  ProviderInstanceId,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderDriverKind,
  type ServerProvider,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { disallowedDriverReason } from "../policy/managedProviders.ts";
import { buildUnavailableProviderSnapshot } from "./unavailableProviderSnapshot.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import type { AnyProviderDriver, ProviderInstance } from "./ProviderDriver.ts";

export class ProviderInstanceRegistry extends Context.Service<
  ProviderInstanceRegistry,
  {
    /**
     * Look up one instance by id. Returns `undefined` (not Option) when the
     * id is unknown — callers branch on falsy and emit
     * `ProviderInstanceNotFoundError`.
     */
    readonly getInstance: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ProviderInstance | undefined>;
    /**
     * Every available (driver-registered, successfully created) instance,
     * in stable settings-author order.
     */
    readonly listInstances: Effect.Effect<ReadonlyArray<ProviderInstance>>;
    /**
     * Wire-shape shadow snapshots for instances whose driver is unknown to
     * this build (or whose config failed to decode). Suitable for merging
     * directly into `ProviderRegistry` output.
     */
    readonly listUnavailable: Effect.Effect<ReadonlyArray<ServerProvider>>;
    /** Resolve the policy against the configured driver, including unavailable instances. */
    readonly policyDenial?: (instanceId: ProviderInstanceId) => Effect.Effect<string | undefined>;
    /**
     * Push notification stream emitted whenever the registry's contents
     * change — instance added, removed, or rebuilt. The payload is `void`
     * because consumers always want to re-pull `listInstances` /
     * `listUnavailable` together.
     *
     * NOTE: because `Stream.fromPubSub` defers `PubSub.subscribe` until the
     * stream starts running, forking a consumer via
     * `Stream.runForEach(...).pipe(Effect.forkScoped)` races the next
     * publish — the forked fiber may not have subscribed yet when the
     * publish lands. Hot-reload consumers that must not miss a publish
     * should use `subscribeChanges` below instead, which acquires the
     * subscription synchronously in the caller's fiber before the consumer
     * loop is forked.
     */
    readonly streamChanges: Stream.Stream<void>;
    /**
     * Acquire a subscription to the registry's change channel synchronously
     * in the caller's fiber. Returns a `PubSub.Subscription<void>` whose
     * lifetime is scoped to the provided `Scope` (the subscription is
     * released when the scope closes). Consumers typically `yield*` this
     * in the same fiber that forks their consumer loop, then drain with
     * `PubSub.take(subscription)` inside `Effect.forever`. Because the
     * subscription is registered with the PubSub before this `yield*`
     * returns, no subsequent publish can land in a gap.
     *
     * This exists because the `ProviderInstanceRegistry` publishes on a
     * PubSub and `Stream.fromPubSub` defers subscription until the stream
     * starts executing — a consumer that `forkScoped`s the stream
     * consumption can miss a publish that lands in the narrow window
     * between "fiber scheduled" and "fiber starts running".
     */
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
  }
>()("t3/provider/ProviderInstanceRegistry") {}

export type ProviderInstanceRegistryShape = ProviderInstanceRegistry["Service"];

/**
 * Live registry entry: the materialized `ProviderInstance` + the fresh
 * child scope its `create` effect ran in + the original `entry` envelope
 * so `reconcile` can cheaply detect "no-op" updates.
 */
interface LiveEntry {
  readonly instance: ProviderInstance;
  readonly scope: Scope.Closeable;
  readonly entry: ProviderInstanceConfig;
  readonly updateLabels: (next: ProviderInstanceConfig) => void;
}

/**
 * Internal state shared between the public registry service and the
 * mutator service. Both services are thin shells around these refs.
 */
interface RegistryState {
  readonly entries: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>;
  readonly unavailable: Ref.Ref<ReadonlyMap<ProviderInstanceId, ServerProvider>>;
  readonly changes: PubSub.PubSub<void>;
  /** The config map `reconcile` last applied, so a changed secret can rebuild what reads it. */
  readonly lastConfigMap: Ref.Ref<ProviderInstanceConfigMap>;
}

// Only visual fields can change in place. Unknown fields, credentials and
// environment changes must still rebuild the instance.
function runtimeConfig({
  displayName: _name,
  accentColor: _color,
  ...config
}: ProviderInstanceConfig) {
  return config;
}

export function withAccountLabels<T extends ServerProvider>(
  snapshot: T,
  displayName: string | undefined,
  accentColor: string | undefined,
): T {
  if (snapshot.displayName === displayName && snapshot.accentColor === accentColor) return snapshot;
  const next: { -readonly [K in keyof T]: T[K] } = { ...snapshot };
  if (displayName) next.displayName = displayName;
  else delete next.displayName;
  if (accentColor) next.accentColor = accentColor;
  else delete next.accentColor;
  return next;
}

// A driver can cache the original labels. Read the latest ones when each
// result arrives, including for probes started before a rename.
function attachAccountLabels(
  driver: ProviderInstance,
  initial: ProviderInstanceConfig,
  defaultName: string | undefined,
): Pick<LiveEntry, "instance" | "updateLabels"> {
  const { displayName: initialName, accentColor: initialColor } = initial;
  let displayName = initialName;
  let accentColor = initialColor;
  const apply = <T extends ServerProvider>(snapshot: T): T => {
    if (displayName === initialName && accentColor === initialColor) return snapshot;
    const name = displayName ?? (initialName ? defaultName : snapshot.displayName);
    return withAccountLabels(snapshot, name, accentColor);
  };
  const { snapshot, snapshotForCwd } = driver;
  return {
    instance: {
      ...driver,
      get displayName() {
        return displayName;
      },
      get accentColor() {
        return accentColor;
      },
      snapshot: {
        ...snapshot,
        getSnapshot: Effect.map(
          Effect.suspend(() => snapshot.getSnapshot),
          apply,
        ),
        refresh: Effect.map(
          Effect.suspend(() => snapshot.refresh),
          apply,
        ),
        streamChanges: Stream.map(
          Stream.suspend(() => snapshot.streamChanges),
          apply,
        ),
      },
      ...(snapshotForCwd
        ? {
            snapshotForCwd: (cwd: string) => snapshotForCwd(cwd).pipe(Effect.map(apply)),
          }
        : {}),
    },
    updateLabels(next) {
      displayName = next.displayName;
      accentColor = next.accentColor;
    },
  };
}

/**
 * Resolve an entry's enabled state. An explicit false on either the
 * envelope or the raw config blob wins (most restrictive) — old settings
 * files can carry both flags with conflicting values, and a user's disable
 * must never be silently undone. Otherwise the envelope flag wins, then the
 * decoded config's flag (which carries the driver schema's default for
 * built-ins and forks alike), then enabled by default.
 */
const resolveEntryEnabled = (entry: ProviderInstanceConfig, typedConfig: unknown): boolean => {
  const rawConfigEnabled = providerInstanceConfigEnabledFlag(entry.config);
  if (entry.enabled === false || rawConfigEnabled === false) {
    return false;
  }
  return entry.enabled ?? providerInstanceConfigEnabledFlag(typedConfig) ?? true;
};

/**
 * Build one live entry from a raw config envelope. Returns either a
 * `LiveEntry` plus undefined unavailable shadow, or a shadow snapshot and
 * undefined entry — callers dispatch to the appropriate Ref bucket.
 */
const buildEntry = <R>(input: {
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly instanceId: ProviderInstanceId;
  readonly rawInstanceId: string;
  readonly entry: ProviderInstanceConfig;
}): Effect.Effect<
  | { readonly kind: "live"; readonly live: LiveEntry }
  | { readonly kind: "unavailable"; readonly snapshot: ServerProvider },
  never,
  R
> =>
  Effect.gen(function* () {
    const { driversById, parentScope, instanceId, rawInstanceId, entry } = input;
    const driver = driversById.get(entry.driver);
    if (!driver) {
      return {
        kind: "unavailable" as const,
        snapshot: yield* buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Driver '${entry.driver}' is not registered in this build.`,
        }),
      };
    }

    const decoder = Schema.decodeUnknownEffect(driver.configSchema);
    const decodeResult = yield* decoder(entry.config ?? driver.defaultConfig()).pipe(Effect.result);
    if (decodeResult._tag === "Failure") {
      const issue = decodeResult.failure;
      const detail = issue.message ?? String(issue);
      yield* Effect.logError("Failed to decode provider instance config", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        detail,
      });
      return {
        kind: "unavailable" as const,
        snapshot: yield* buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Invalid config for instance '${rawInstanceId}': ${detail}`,
        }),
      };
    }

    const typedConfig = decodeResult.success;
    // Secrets the environment points at are read now; a driver only ever sees plain values.
    const resolvedConfig = yield* resolveInstanceConfigSecrets(driver.configSchema, typedConfig);
    if (resolvedConfig.unreadable.length > 0) {
      return {
        kind: "unavailable" as const,
        snapshot: yield* buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: unreadableSecretReason({
            unreadable: resolvedConfig.unreadable,
            unreadableProviderLabel: resolvedConfig.unreadableProviderLabel,
          }),
        }),
      };
    }
    const resolvedEnvironment = yield* resolveInstanceEnvironment(entry.environment);
    if (resolvedEnvironment.unreadable.length > 0) {
      return {
        kind: "unavailable" as const,
        snapshot: yield* buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: unreadableSecretReason(resolvedEnvironment),
        }),
      };
    }
    const childScope = yield* Scope.make();
    // Attach the child scope to the registry's parent scope: if the
    // registry scope closes, each surviving instance's child scope is
    // closed through this finalizer. `reconcile` manually closes the
    // child scope on remove/replace; subsequent close via the parent's
    // finalizer is a no-op because `Scope.close` is idempotent.
    yield* Scope.addFinalizer(parentScope, Scope.close(childScope, Exit.void).pipe(Effect.ignore));

    const createResult = yield* driver
      .create({
        instanceId,
        displayName: entry.displayName,
        accentColor: entry.accentColor,
        environment: resolvedEnvironment.environment,
        enabled: resolveEntryEnabled(entry, typedConfig),
        config: resolvedConfig.config,
      })
      .pipe(Effect.provideService(Scope.Scope, childScope), Effect.result);
    if (createResult._tag === "Failure") {
      yield* Effect.logError("Failed to create provider instance", {
        instanceId: rawInstanceId,
        driver: entry.driver,
        detail: createResult.failure.detail,
      });
      yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
      return {
        kind: "unavailable" as const,
        snapshot: yield* buildUnavailableProviderSnapshot({
          driverKind: entry.driver,
          instanceId,
          displayName: entry.displayName,
          accentColor: entry.accentColor,
          reason: `Driver '${entry.driver}' failed to create instance: ${createResult.failure.detail}`,
        }),
      };
    }

    return {
      kind: "live" as const,
      live: {
        ...attachAccountLabels(
          createResult.success,
          entry,
          entry.driver === "acpRegistry" ? undefined : driver.metadata.displayName,
        ),
        scope: childScope,
        entry,
      },
    };
  });

/**
 * Reconcile-only implementation of the mutator. Exposed to the hydration
 * layer; never called directly by the rest of the server.
 */
const makeReconcile = <R>(input: {
  readonly state: RegistryState;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly parentScope: Scope.Scope;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): ((
  configMap: ProviderInstanceConfigMap,
  options?: { readonly rebuild?: (entry: ProviderInstanceConfig) => boolean },
) => Effect.Effect<void, never, R>) => {
  const { state, driversById, parentScope } = input;
  return (configMap: ProviderInstanceConfigMap, options) =>
    Effect.gen(function* () {
      yield* Ref.set(state.lastConfigMap, configMap);
      const previousEntries = yield* Ref.get(state.entries);
      const previousUnavailable = yield* Ref.get(state.unavailable);
      // Retired direct Gemini API entries stay in stored settings but are not instantiated or advertised.
      const nextRaw = Object.entries(configMap).filter(([, entry]) => entry.driver !== "gemini");
      const nextKeys = new Set<ProviderInstanceId>(
        nextRaw.map(([raw]) => ProviderInstanceId.make(raw)),
      );

      // 1. Close scopes for instances that disappeared or whose config
      //    changed. Do this BEFORE creating replacements so ids map 1-to-1
      //    to live scopes at all times.
      const removedIds: Array<ProviderInstanceId> = [];
      const replacedIds = new Set<ProviderInstanceId>();
      for (const [instanceId, live] of previousEntries) {
        if (!nextKeys.has(instanceId)) {
          removedIds.push(instanceId);
          continue;
        }
        const nextEntry = configMap[instanceId];
        if (
          nextEntry !== undefined &&
          (!Equal.equals(runtimeConfig(live.entry), runtimeConfig(nextEntry)) ||
            options?.rebuild?.(nextEntry) === true)
        ) {
          replacedIds.add(instanceId);
        }
      }
      for (const id of [...removedIds, ...replacedIds]) {
        const live = previousEntries.get(id);
        if (live) {
          yield* Scope.close(live.scope, Exit.void).pipe(Effect.ignore);
        }
      }

      // 2. Build additions and replacements. Walk `nextRaw` so the final
      //    entry order follows settings-author order.
      const builtEntries = new Map<ProviderInstanceId, LiveEntry>();
      const builtUnavailable = new Map<ProviderInstanceId, ServerProvider>();
      let orderChanged = false;
      let labelsChanged = false;
      const previousOrder = [...previousEntries.keys()];
      const nextOrder: Array<ProviderInstanceId> = [];

      for (const [rawInstanceId, entry] of nextRaw) {
        const instanceId = ProviderInstanceId.make(rawInstanceId);
        nextOrder.push(instanceId);

        const existing = previousEntries.get(instanceId);
        if (existing !== undefined && !replacedIds.has(instanceId)) {
          if (
            existing.entry.displayName !== entry.displayName ||
            existing.entry.accentColor !== entry.accentColor
          ) {
            existing.updateLabels(entry);
            builtEntries.set(instanceId, { ...existing, entry });
            labelsChanged = true;
          } else {
            builtEntries.set(instanceId, existing);
          }
          continue;
        }

        const reason = disallowedDriverReason(input.managedPolicy, entry.driver);
        if (reason !== undefined) {
          const previous = previousUnavailable.get(instanceId);
          builtUnavailable.set(
            instanceId,
            yield* buildUnavailableProviderSnapshot({
              driverKind: entry.driver,
              instanceId,
              displayName: entry.displayName ?? driversById.get(entry.driver)?.metadata.displayName,
              accentColor: entry.accentColor,
              reason,
              ...(previous === undefined ? {} : { checkedAt: previous.checkedAt }),
            }),
          );
          continue;
        }

        const result = yield* buildEntry({
          driversById,
          parentScope,
          instanceId,
          rawInstanceId,
          entry,
        });
        if (result.kind === "live") {
          builtEntries.set(instanceId, result.live);
        } else {
          builtUnavailable.set(instanceId, result.snapshot);
        }
      }

      if (previousOrder.length === nextOrder.length) {
        for (let i = 0; i < previousOrder.length; i++) {
          if (previousOrder[i] !== nextOrder[i]) {
            orderChanged = true;
            break;
          }
        }
      } else {
        orderChanged = true;
      }

      const entriesChanged =
        labelsChanged ||
        orderChanged ||
        removedIds.length > 0 ||
        replacedIds.size > 0 ||
        builtEntries.size !== previousEntries.size;
      const unavailableChanged =
        builtUnavailable.size !== previousUnavailable.size ||
        [...builtUnavailable].some(([id, snapshot]) => {
          const prev = previousUnavailable.get(id);
          return prev === undefined || !Equal.equals(prev, snapshot);
        }) ||
        [...previousUnavailable].some(([id]) => !builtUnavailable.has(id));

      yield* Ref.set(state.entries, builtEntries);
      yield* Ref.set(state.unavailable, builtUnavailable);

      if (entriesChanged || unavailableChanged) {
        yield* PubSub.publish(state.changes, undefined);
      }
    });
};

/**
 * Build the registry's runtime state from a concrete configMap. Returns a
 * record containing:
 *
 *   - `registry`: the read-only `ProviderInstanceRegistry["Service"]` to expose
 *     under `ProviderInstanceRegistry`.
 *   - `mutator`: the `ProviderInstanceRegistryMutatorShape` to expose
 *     under `ProviderInstanceRegistryMutator`.
 *   - `reconcile`: the raw reconcile function, provided for convenience so
 *     boot-time layers can hydrate an initial map before publishing the
 *     services.
 *
 * The scope that this effect runs in owns every per-instance child scope
 * created during `reconcile`. Closing that scope closes every live
 * instance.
 */
export const makeProviderInstanceRegistry = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): Effect.Effect<
  {
    readonly registry: ProviderInstanceRegistry["Service"];
    readonly mutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape;
  },
  never,
  R | Scope.Scope
> =>
  Effect.gen(function* () {
    const driversById = new Map<ProviderDriverKind, AnyProviderDriver<R>>(
      input.drivers.map((driver) => [driver.driverKind, driver]),
    );

    // Capture the enclosing scope so per-instance child scopes can be
    // attached to it at `reconcile` time. Without this, `reconcile`
    // called later (e.g. from the hydration layer) would attach child
    // scopes to the *caller's* scope instead of the registry's.
    const parentScope = yield* Scope.Scope;

    // Capture the driver R context at construction time so `reconcile`
    // can be invoked later without re-providing driver dependencies.
    // The service tag's declared `reconcile: Effect<void>` hides R from
    // consumers — we materialize that here.
    const driverContext = yield* Effect.context<R>();

    const entries = yield* Ref.make<ReadonlyMap<ProviderInstanceId, LiveEntry>>(new Map());
    const unavailable = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ServerProvider>>(new Map());
    const changes = yield* PubSub.unbounded<void>();
    yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

    const lastConfigMap = yield* Ref.make<ProviderInstanceConfigMap>({});
    const state: RegistryState = { entries, unavailable, changes, lastConfigMap };
    const reconcileWithR = makeReconcile({
      state,
      driversById,
      parentScope,
      managedPolicy: input.managedPolicy,
    });
    const reconcile: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape["reconcile"] =
      (configMap) => reconcileWithR(configMap).pipe(Effect.provideContext(driverContext));
    const refreshSecret: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape["refreshSecret"] =
      (reference) =>
        Ref.get(lastConfigMap).pipe(
          Effect.flatMap((configMap) =>
            reconcileWithR(configMap, {
              // Instances that never started because a secret was unreadable retry on every reconcile.
              rebuild: (entry) => {
                const driver = driversById.get(entry.driver);
                const configReferences =
                  driver === undefined
                    ? []
                    : secretReferencesInSettings(driver.configSchema, entry.config).map(
                        (slot) => slot.reference,
                      );
                return [...secretReferencesIn(entry.environment), ...configReferences].some(
                  (candidate) => sameSecretReference(candidate, reference),
                );
              },
            }),
          ),
          Effect.provideContext(driverContext),
        );

    // Hydrate the initial configMap synchronously so callers can read
    // `listInstances` immediately after this effect completes.
    yield* reconcile(input.configMap);

    const registry: ProviderInstanceRegistry["Service"] = {
      policyDenial: (id) =>
        Ref.get(lastConfigMap).pipe(
          Effect.map((entries) =>
            disallowedDriverReason(input.managedPolicy, entries[id]?.driver ?? id),
          ),
        ),
      getInstance: (id) => Ref.get(entries).pipe(Effect.map((map) => map.get(id)?.instance)),
      listInstances: Ref.get(entries).pipe(
        Effect.map(
          (map) =>
            Array.from(map.values(), (live) => live.instance) as ReadonlyArray<ProviderInstance>,
        ),
      ),
      listUnavailable: Ref.get(unavailable).pipe(
        Effect.map((map) => Array.from(map.values()) as ReadonlyArray<ServerProvider>),
      ),
      // Getters: each read constructs a fresh Stream / Effect descriptor
      // so multiple consumers don't share a single already-started
      // Channel or subscription. Matches the pattern `ProviderRegistry`
      // uses for its own `streamChanges`.
      get streamChanges() {
        return Stream.fromPubSub(changes);
      },
      // Synchronous subscribe — callers that need to consume changes
      // from a forked fibre must acquire the subscription in their own
      // fibre first (via `yield* registry.subscribeChanges`) and only
      // then fork a consumer loop on `Stream.fromSubscription(...)` /
      // `PubSub.take(...)`. See the shape docs for the race this avoids.
      get subscribeChanges() {
        return PubSub.subscribe(changes);
      },
    };

    const mutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape = {
      reconcile,
      refreshSecret,
    };

    return { registry, mutator };
  });

/**
 * Layer variant that also exposes the mutator tag. Consumed by
 * `ProviderInstanceRegistryHydrationLive` to reconcile on settings
 * changes. Tests that exercise the mutator directly can pair this Layer
 * with a test-local `ServerSettingsService`.
 */
export const layer = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}): Layer.Layer<
  ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  never,
  R
> =>
  Layer.effectContext(
    makeProviderInstanceRegistry(input).pipe(
      Effect.map(({ registry, mutator }) =>
        Context.make(ProviderInstanceRegistry, registry).pipe(
          Context.add(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator, mutator),
        ),
      ),
    ),
  ) as Layer.Layer<
    ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
    never,
    R
  >;
