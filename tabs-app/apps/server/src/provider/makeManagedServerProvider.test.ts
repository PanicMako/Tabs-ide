// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { describe, it, assert } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@tabs/contracts";
import { createModelCapabilities } from "@tabs/shared/model";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Layer from "effect/Layer";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeManagedServerProvider } from "./makeManagedServerProvider";
import { installationAdvisory } from "./providerInstallationIdentity.ts";

const testLayer = Layer.mergeAll(
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({}),
  Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({} as any),
  }),
);

const emptyCapabilities = createModelCapabilities({ optionDescriptors: [] });
const fastModeCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

interface TestSettings {
  readonly enabled: boolean;
}

const maintenanceCapabilities = {
  provider: "codex" as ProviderDriverKind,
  packageName: "@openai/codex",
  update: {
    command: "npm install -g @openai/codex@latest",

    executable: "npm",

    args: ["install", "-g", "@openai/codex@latest"],

    lockKey: "npm-global",
  },
} as const;

const initialSnapshot: ServerProvider = {
  instanceId: "codex" as ProviderInstanceId,
  driver: "codex" as ProviderDriverKind,
  enabled: true,
  installed: true,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  message: "Checking provider availability...",
  models: [],
  slashCommands: [],
  skills: [],
};

const refreshedSnapshot: ServerProvider = {
  instanceId: "codex" as ProviderInstanceId,
  driver: "codex" as ProviderDriverKind,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:01.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const enrichedSnapshot: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:02.000Z",
  models: [
    {
      slug: "composer-2",
      name: "Composer 2",
      isCustom: false,
      capabilities: fastModeCapabilities,
    },
  ],
};

const refreshedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshot,
  checkedAt: "2026-04-10T00:00:03.000Z",
  message: "Refreshed provider availability again.",
};

const enrichedSnapshotSecond: ServerProvider = {
  ...refreshedSnapshotSecond,
  checkedAt: "2026-04-10T00:00:04.000Z",
  models: [
    {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      isCustom: false,
      capabilities: emptyCapabilities,
    },
  ],
};

const behind = {
  status: "behind_latest",
  currentVersion: "1.0.0",
  latestVersion: "2.0.0",
  updateCommand: maintenanceCapabilities.update.command,
  canUpdate: true,
  checkedAt: refreshedSnapshot.checkedAt,
  message: "Update available.",
} as const;
const offeredSnapshot = { ...refreshedSnapshot, versionAdvisory: behind };
const defaultInput = {
  maintenanceCapabilities,
  getSettings: Effect.succeed({ enabled: true }),
  streamSettings: Stream.empty,
  haveSettingsChanged: (previous: TestSettings, next: TestSettings) =>
    previous.enabled !== next.enabled,
  initialSnapshot: () => Effect.succeed(initialSnapshot),
  checkProvider: Effect.succeed(refreshedSnapshot),
  refreshInterval: "1 hour",
} as const;
type Publish = (snapshot: ServerProvider) => Effect.Effect<void>;

describe("makeManagedServerProvider", () => {
  it.effect(
    "runs the initial provider check in the background and streams the refreshed snapshot",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const checkCalls = yield* Ref.make(0);
          const releaseCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            maintenanceCapabilities,
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.update(checkCalls, (count) => count + 1).pipe(
              Effect.flatMap(() => Deferred.await(releaseCheck)),
              Effect.as(refreshedSnapshot),
            ),
            refreshInterval: "1 hour",
          });

          const initial = yield* provider.getSnapshot;
          assert.deepStrictEqual(initial, initialSnapshot);

          const updatesFiber = yield* Stream.take(provider.streamChanges, 1).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* Deferred.succeed(releaseCheck, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot]);
          assert.deepStrictEqual(latest, refreshedSnapshot);
          assert.strictEqual(yield* Ref.get(checkCalls), 1);
        }),
      ).pipe(Effect.provide(testLayer)) as any,
  );

  it.effect(
    "reruns the provider check when streamed settings change",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const settingsRef = yield* Ref.make<TestSettings>({ enabled: true });
          const settingsChanges = yield* PubSub.unbounded<TestSettings>();
          const checkCalls = yield* Ref.make(0);
          const releaseInitialCheck = yield* Deferred.make<void>();
          const releaseSettingsCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            maintenanceCapabilities,
            getSettings: Ref.get(settingsRef),
            streamSettings: Stream.fromPubSub(settingsChanges),
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.updateAndGet(checkCalls, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Deferred.await(releaseInitialCheck).pipe(Effect.as(refreshedSnapshot))
                  : Deferred.await(releaseSettingsCheck).pipe(Effect.as(refreshedSnapshotSecond)),
              ),
            ),
            refreshInterval: "1 hour",
          });

          const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* Deferred.succeed(releaseInitialCheck, undefined);
          yield* Ref.set(settingsRef, { enabled: false });
          yield* PubSub.publish(settingsChanges, { enabled: false });
          yield* Deferred.succeed(releaseSettingsCheck, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot, refreshedSnapshotSecond]);
          assert.deepStrictEqual(latest, refreshedSnapshotSecond);
          assert.strictEqual(yield* Ref.get(checkCalls), 2);
        }),
      ).pipe(Effect.provide(testLayer)) as any,
  );

  it.effect(
    "streams supplemental snapshot updates after the base provider check completes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const releaseEnrichment = yield* Deferred.make<void>();
          const releaseCheck = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            maintenanceCapabilities,
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Deferred.await(releaseCheck).pipe(Effect.as(refreshedSnapshot)),
            enrichSnapshot: ({ publishSnapshot }) =>
              Deferred.await(releaseEnrichment).pipe(
                Effect.flatMap(() => publishSnapshot(enrichedSnapshot)),
              ),
            refreshInterval: "1 hour",
          });

          const updatesFiber = yield* Stream.take(provider.streamChanges, 2).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* Deferred.succeed(releaseCheck, undefined);

          yield* Deferred.succeed(releaseEnrichment, undefined);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [refreshedSnapshot, enrichedSnapshot]);
          assert.deepStrictEqual(latest, enrichedSnapshot);
        }),
      ).pipe(Effect.provide(testLayer)) as any,
  );

  it.effect(
    "ignores stale enrichment callbacks after a newer refresh advances generation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const publishCallbacks: Array<(snapshot: ServerProvider) => Effect.Effect<void>> = [];
          const refreshCount = yield* Ref.make(0);
          const firstCallbackReady = yield* Deferred.make<void>();
          const secondCallbackReady = yield* Deferred.make<void>();
          const allowFirstRefresh = yield* Deferred.make<void>();
          const provider = yield* makeManagedServerProvider<TestSettings>({
            maintenanceCapabilities,
            getSettings: Effect.succeed({ enabled: true }),
            streamSettings: Stream.empty,
            haveSettingsChanged: (previous, next) => previous.enabled !== next.enabled,
            initialSnapshot: () => Effect.succeed(initialSnapshot),
            checkProvider: Ref.updateAndGet(refreshCount, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Deferred.await(allowFirstRefresh).pipe(Effect.as(refreshedSnapshot))
                  : Effect.succeed(refreshedSnapshotSecond),
              ),
            ),
            enrichSnapshot: ({ publishSnapshot }) =>
              Effect.gen(function* () {
                publishCallbacks.push(publishSnapshot);
                if (publishCallbacks.length === 1) {
                  yield* Deferred.succeed(firstCallbackReady, undefined).pipe(Effect.ignore);
                } else if (publishCallbacks.length === 2) {
                  yield* Deferred.succeed(secondCallbackReady, undefined).pipe(Effect.ignore);
                }
              }),
            refreshInterval: "1 hour",
          });

          const updatesFiber = yield* Stream.take(provider.streamChanges, 3).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          yield* Deferred.succeed(allowFirstRefresh, undefined);
          yield* Deferred.await(firstCallbackReady);

          yield* provider.refresh;
          yield* Deferred.await(secondCallbackReady);

          yield* publishCallbacks[0]!(enrichedSnapshot);
          yield* publishCallbacks[1]!(enrichedSnapshotSecond);

          const updates = Array.from(yield* Fiber.join(updatesFiber));
          const latest = yield* provider.getSnapshot;

          assert.deepStrictEqual(updates, [
            refreshedSnapshot,
            refreshedSnapshotSecond,
            enrichedSnapshotSecond,
          ]);
          assert.deepStrictEqual(latest, enrichedSnapshotSecond);
        }),
      ).pipe(Effect.provide(testLayer)) as any,
  );
});

describe("managed provider update checks", () => {
  it.effect(
    "preserves a known release only for an unchanged installation while a stream rechecks",
    () =>
      Effect.gen(function* () {
        const callbacks = yield* Queue.unbounded<Publish>();
        const draft = yield* Ref.make<ServerProvider>(refreshedSnapshot);
        const capabilities = yield* Ref.make({
          ...maintenanceCapabilities,
          commandPath: "/one/codex",
        });
        const provider = yield* makeManagedServerProvider({
          ...defaultInput,
          resolveMaintenance: () => Ref.get(capabilities),
          checkProvider: Ref.get(draft),
          enrichSnapshot: ({ publishSnapshot }) =>
            Queue.offer(callbacks, publishSnapshot).pipe(Effect.andThen(Effect.never)),
        });
        const known = { ...behind, ...installationAdvisory(yield* Ref.get(capabilities)) };
        const first = yield* Queue.take(callbacks);
        yield* first({ ...refreshedSnapshot, versionAdvisory: known });
        assert.deepStrictEqual((yield* provider.refresh).versionAdvisory, known);
        yield* Queue.take(callbacks);
        const unknown = { ...known, latestVersion: null, status: "unknown" } as const;
        yield* Ref.set(draft, { ...refreshedSnapshotSecond, versionAdvisory: unknown });
        assert.deepStrictEqual((yield* provider.refresh).versionAdvisory, known);
        const current = yield* Queue.take(callbacks);
        yield* current({ ...refreshedSnapshotSecond, versionAdvisory: unknown });
        assert.deepStrictEqual((yield* provider.getSnapshot).versionAdvisory, unknown);

        yield* current({ ...refreshedSnapshot, versionAdvisory: known });
        yield* Ref.set(capabilities, { ...maintenanceCapabilities, commandPath: "/two/codex" });
        yield* Ref.set(draft, refreshedSnapshot);
        assert.isUndefined((yield* provider.refresh).versionAdvisory);
        yield* first(offeredSnapshot);
        assert.isUndefined((yield* provider.getSnapshot).versionAdvisory);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "clears an old offer when the version, owner, path, settings or update status changes",
    () =>
      Effect.gen(function* () {
        const callbacks = yield* Queue.unbounded<Publish>();
        const draft = yield* Ref.make<ServerProvider>(refreshedSnapshot);
        const settings = yield* Ref.make({ enabled: true });
        const provider = yield* makeManagedServerProvider({
          ...defaultInput,
          getSettings: Ref.get(settings),
          checkProvider: Ref.get(draft),
          enrichSnapshot: ({ publishSnapshot }) =>
            Queue.offer(callbacks, publishSnapshot).pipe(Effect.asVoid),
        });
        const scenarios: ReadonlyArray<Partial<ServerProvider>> = [
          { enabled: false },
          { installed: false },
          { driver: ProviderDriverKind.make("other") },
          { instanceId: ProviderInstanceId.make("codex-work") },
          { version: null },
          { version: "1.0.0-beta" },
          { runtimePaths: { homePath: "/other", shadowHomePath: null } },
          {
            versionAdvisory: {
              ...behind,
              status: "unknown",
              latestVersion: null,
              installationId: "other",
            },
          },
          {
            versionAdvisory: {
              ...behind,
              status: "unknown",
              latestVersion: null,
              updateCommand: null,
            },
          },
          { versionAdvisory: { ...behind, latestVersion: "3.0.0" } },
          ...(["succeeded", "unchanged", "failed"] as const).map((status) => ({
            updateState: { status, startedAt: null, finishedAt: null, message: null, output: null },
          })),
        ];
        for (const change of scenarios) {
          const publish = yield* Queue.take(callbacks);
          yield* publish(offeredSnapshot);
          const next = { ...refreshedSnapshotSecond, ...change };
          yield* Ref.set(draft, next);
          assert.deepStrictEqual(yield* provider.refresh, next);
        }
        yield* (yield* Queue.take(callbacks))(offeredSnapshot);
        yield* Ref.set(draft, refreshedSnapshot);
        yield* Ref.set(settings, { enabled: false });
        assert.deepStrictEqual(yield* provider.refresh, refreshedSnapshot);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "does not synthesize offers for an inline managed runtime or leak its live stream on close",
    () =>
      Effect.gen(function* () {
        const stopped = yield* Deferred.make<void>();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const managed = {
              provider: ProviderDriverKind.make("antigravity"),
              commandPath: "/managed",
              managedRuntime: true,
              packageName: null,
              update: null,
            } as const;
            const base = { ...refreshedSnapshot, driver: managed.provider };
            const offered = {
              ...base,
              versionAdvisory: { ...behind, updateCommand: null, ...installationAdvisory(managed) },
            };
            const draft = yield* Ref.make<ServerProvider>(offered);
            const started = yield* Queue.unbounded<void>();
            const provider = yield* makeManagedServerProvider({
              ...defaultInput,
              maintenanceCapabilities: managed,
              checkProvider: Ref.get(draft),
              enrichSnapshot: ({ snapshot }) =>
                Queue.offer(started, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.ensuring(
                    snapshot === base ? Deferred.succeed(stopped, undefined) : Effect.void,
                  ),
                ),
            });
            yield* Queue.take(started);
            yield* Ref.set(draft, base);
            assert.deepStrictEqual(yield* provider.refresh, base);
            yield* Queue.take(started);
          }),
        );
        assert.isTrue(yield* Deferred.isDone(stopped));
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("uses a settings opt-out received while queued behind both startup slots", () =>
    Effect.gen(function* () {
      const entered = yield* Queue.unbounded<void>();
      const release = yield* Deferred.make<void>();
      for (let i = 0; i < 2; i++) {
        yield* makeManagedServerProvider({
          ...defaultInput,
          checkProvider: Queue.offer(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(refreshedSnapshot),
          ),
        });
        yield* Queue.take(entered);
      }
      const attempts = yield* Queue.unbounded<{ enabled: boolean; version: string | null }>();
      const source = yield* PubSub.unbounded<{ enableProviderUpdateChecks: boolean }>();
      const provider = yield* makeManagedServerProvider({
        ...defaultInput,
        getSettings: Effect.succeed({ enableProviderUpdateChecks: true }),
        streamSettings: Stream.fromPubSub(source),
        haveSettingsChanged: (a, b) =>
          a.enableProviderUpdateChecks !== b.enableProviderUpdateChecks,
        checkProviderOnSettingsChange: () => false,
        awaitEnrichmentOnRefresh: true,
        enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
          Queue.offer(attempts, {
            enabled: settings.enableProviderUpdateChecks,
            version: snapshot.version,
          }).pipe(Effect.andThen(publishSnapshot({ ...snapshot, versionAdvisory: behind }))),
      });
      yield* Effect.yieldNow;
      yield* PubSub.publish(source, { enableProviderUpdateChecks: false });
      assert.deepStrictEqual(yield* Queue.take(attempts), { enabled: false, version: null });
      yield* Deferred.succeed(release, undefined);
      assert.deepStrictEqual(yield* Queue.take(attempts), { enabled: false, version: "1.0.0" });
      yield* Effect.yieldNow;
      assert.isUndefined((yield* provider.getSnapshot).versionAdvisory);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("retains health without a version offer when the same instance is rebuilt", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("rebuild-test");
      const input = {
        ...defaultInput,
        retainSnapshotAcrossRebuilds: true,
        initialSnapshot: () => Effect.succeed({ ...initialSnapshot, instanceId }),
      };
      const original = yield* makeManagedServerProvider({
        ...input,
        checkProvider: Effect.succeed({ ...offeredSnapshot, instanceId }),
      });
      yield* original.refresh;
      const rebuilt = yield* makeManagedServerProvider({ ...input, checkProvider: Effect.never });
      assert.deepStrictEqual(yield* rebuilt.getSnapshot, { ...refreshedSnapshot, instanceId });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("invalidates outstanding callbacks when update checks change without a new probe", () =>
    Effect.gen(function* () {
      const changes = yield* PubSub.unbounded<{ enableProviderUpdateChecks: boolean }>();
      const callbacks = yield* Queue.unbounded<Publish>();
      const probes = yield* Ref.make(0);
      const provider = yield* makeManagedServerProvider({
        ...defaultInput,
        getSettings: Effect.succeed({ enableProviderUpdateChecks: true }),
        streamSettings: Stream.fromPubSub(changes),
        haveSettingsChanged: (previous, next) =>
          previous.enableProviderUpdateChecks !== next.enableProviderUpdateChecks,
        checkProviderOnSettingsChange: () => false,
        checkProvider: Ref.update(probes, (n) => n + 1).pipe(Effect.as(refreshedSnapshot)),
        enrichSnapshot: ({ publishSnapshot }) =>
          Queue.offer(callbacks, publishSnapshot).pipe(Effect.asVoid),
      });
      const first = yield* Queue.take(callbacks);
      yield* first(offeredSnapshot);
      const changesFiber = yield* provider.streamChanges.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* PubSub.publish(changes, { enableProviderUpdateChecks: false });
      yield* Queue.take(callbacks);
      yield* first(offeredSnapshot);
      assert.deepStrictEqual(Array.from(yield* Fiber.join(changesFiber)), [refreshedSnapshot]);
      assert.deepStrictEqual(yield* provider.getSnapshot, refreshedSnapshot);
      assert.strictEqual(yield* Ref.get(probes), 1);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});

// The initial lookup publishes an offer. Each explicit lookup then waits until
// its test returns a result, declines to publish, or leaves the request hanging.
const makeControlledProvider = Effect.gen(function* () {
  const calls = yield* Queue.unbounded<{
    readonly publish: Publish;
    readonly finish: Deferred.Deferred<ServerProvider | null>;
  }>();
  const ready = yield* Deferred.make<void>();
  const draft = yield* Ref.make<ServerProvider>(refreshedSnapshot);
  const provider = yield* makeManagedServerProvider({
    ...defaultInput,
    awaitEnrichmentOnRefresh: true,
    checkProvider: Ref.get(draft),
    enrichSnapshot: ({ publishSnapshot }) =>
      Effect.gen(function* () {
        if (!(yield* Deferred.isDone(ready))) {
          yield* publishSnapshot(offeredSnapshot);
          yield* Deferred.succeed(ready, undefined);
          return;
        }
        const finish = yield* Deferred.make<ServerProvider | null>();
        yield* Queue.offer(calls, { publish: publishSnapshot, finish });
        const result = yield* Deferred.await(finish);
        if (result) yield* publishSnapshot(result);
      }),
  });
  yield* Deferred.await(ready);
  yield* Ref.set(draft, refreshedSnapshotSecond);
  return { provider, draft, next: Queue.take(calls) };
});

describe("one-shot provider enrichment", () => {
  it.effect("waits for the new offer and publishes once with concurrent usage updates", () =>
    Effect.gen(function* () {
      const { provider, next } = yield* makeControlledProvider;
      const changes = yield* Queue.unbounded<ServerProvider>();
      yield* provider.streamChanges.pipe(
        Stream.runForEach((change) => Queue.offer(changes, change)),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      const refresh = yield* Effect.forkChild(provider.refresh);
      const { finish } = yield* next;
      const usageLimits = {
        checkedAt: refreshedSnapshotSecond.checkedAt,
        windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent: 65 }],
      } as const;
      yield* provider.applyUsageLimits(usageLimits);
      yield* Effect.yieldNow;
      assert.isUndefined(refresh.pollUnsafe());
      assert.strictEqual(yield* Queue.size(changes), 0);
      assert.deepStrictEqual((yield* provider.getSnapshot).versionAdvisory, behind);
      const enriched = {
        ...refreshedSnapshotSecond,
        versionAdvisory: { ...behind, latestVersion: "3.0.0" },
      };
      yield* Deferred.succeed(finish, enriched);
      const expected = { ...enriched, usageLimits };
      assert.deepStrictEqual(yield* Fiber.join(refresh), expected);
      assert.deepStrictEqual(yield* Queue.take(changes), expected);
      assert.strictEqual(yield* Queue.size(changes), 0);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("follows a replacement lookup with its own timeout and refuses stale callbacks", () =>
    Effect.gen(function* () {
      const { provider, next } = yield* makeControlledProvider;
      const first = yield* Effect.forkChild(provider.refresh);
      const stale = yield* next;
      yield* TestClock.adjust("24 seconds");
      const second = yield* Effect.forkChild(provider.refresh);
      const current = yield* next;
      yield* stale.publish(enrichedSnapshot);
      yield* TestClock.adjust("2 seconds");
      assert.isUndefined(first.pollUnsafe());
      assert.isUndefined(second.pollUnsafe());
      yield* Deferred.succeed(current.finish, enrichedSnapshotSecond);
      assert.deepStrictEqual(yield* Fiber.join(first), enrichedSnapshotSecond);
      assert.deepStrictEqual(yield* Fiber.join(second), enrichedSnapshotSecond);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(testLayer, TestClock.layer()))),
  );

  it.effect("finishes both callers if the first worker was replaced before it ran", () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>();
      const count = yield* Ref.make(0);
      const provider = yield* makeManagedServerProvider({
        ...defaultInput,
        awaitEnrichmentOnRefresh: true,
        checkProvider: Ref.updateAndGet(count, (n) => n + 1).pipe(
          Effect.map((n) => ({ ...refreshedSnapshot, version: `1.0.${n}` })),
        ),
        enrichSnapshot: ({ snapshot, publishSnapshot }) => {
          if (snapshot.version === "1.0.1")
            return Deferred.succeed(ready, undefined).pipe(Effect.asVoid);
          if (snapshot.version === "1.0.2") return Effect.never;
          return publishSnapshot({
            ...snapshot,
            versionAdvisory: { ...behind, currentVersion: snapshot.version },
          });
        },
      });
      yield* Deferred.await(ready);
      const first = yield* Effect.forkChild(provider.refresh, { startImmediately: true });
      const second = yield* Effect.forkChild(provider.refresh, { startImmediately: true });
      for (const caller of [first, second]) {
        const result = yield* Fiber.join(caller);
        assert.strictEqual(result.version, "1.0.3");
        assert.strictEqual(result.versionAdvisory?.currentVersion, "1.0.3");
      }
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "releases a stalled refresh at 25 seconds and drops an unverified offer on timeout or no-op",
    () =>
      Effect.gen(function* () {
        const { provider, next } = yield* makeControlledProvider;
        const hung = yield* Effect.forkChild(provider.refresh);
        const stale = yield* next;
        yield* TestClock.adjust("24 seconds");
        assert.isUndefined(hung.pollUnsafe());
        yield* TestClock.adjust("1 second");
        assert.deepStrictEqual(yield* Fiber.join(hung), refreshedSnapshotSecond);
        yield* stale.publish(offeredSnapshot);
        assert.deepStrictEqual(yield* provider.getSnapshot, refreshedSnapshotSecond);

        const verified = yield* Effect.forkChild(provider.refresh);
        yield* Deferred.succeed((yield* next).finish, offeredSnapshot);
        assert.deepStrictEqual(yield* Fiber.join(verified), offeredSnapshot);
        const noop = yield* Effect.forkChild(provider.refresh);
        yield* Deferred.succeed((yield* next).finish, null);
        assert.deepStrictEqual(yield* Fiber.join(noop), refreshedSnapshotSecond);
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(testLayer, TestClock.layer()))),
  );

  it.effect("finishes publication if the caller cancels while the service is enriching", () =>
    Effect.gen(function* () {
      const { provider, next } = yield* makeControlledProvider;
      const refresh = yield* Effect.forkChild(provider.refresh);
      const lookup = yield* next;
      yield* Fiber.interrupt(refresh);
      const changes = yield* provider.streamChanges.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(lookup.finish, enrichedSnapshotSecond);
      assert.deepStrictEqual(Array.from(yield* Fiber.join(changes)), [enrichedSnapshotSecond]);
      assert.deepStrictEqual(yield* provider.getSnapshot, enrichedSnapshotSecond);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("never waits for disabled providers and releases superseded callers", () =>
    Effect.gen(function* () {
      const { provider, draft, next } = yield* makeControlledProvider;
      const pending = yield* Effect.forkChild(provider.refresh);
      const previous = yield* next;
      const disabled = { ...refreshedSnapshotSecond, enabled: false };
      yield* Ref.set(draft, disabled);
      assert.deepStrictEqual(yield* provider.refresh, disabled);
      assert.deepStrictEqual(yield* Fiber.join(pending), disabled);
      yield* previous.publish(offeredSnapshot);
      assert.deepStrictEqual(yield* provider.getSnapshot, disabled);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect("releases an external refresh when its owner's scope closes during the lookup", () =>
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      const { provider, next } = yield* makeControlledProvider.pipe(Scope.provide(owner));
      const refresh = yield* Effect.forkChild(provider.refresh);
      const stale = yield* next;
      yield* Scope.close(owner, Exit.void);
      const closed = yield* Fiber.join(refresh);
      yield* stale.publish(enrichedSnapshot);
      assert.deepStrictEqual(yield* provider.getSnapshot, closed);
      assert.deepStrictEqual(yield* provider.refresh, closed);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("cancels an external refresh blocked on the replaced instance's health check", () =>
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      const ready = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      const provider = yield* makeManagedServerProvider({
        ...defaultInput,
        awaitEnrichmentOnRefresh: true,
        checkProvider: Effect.gen(function* () {
          if (!(yield* Deferred.isDone(ready))) return refreshedSnapshot;
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never.pipe(
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          );
        }),
        enrichSnapshot: () => Deferred.succeed(ready, undefined).pipe(Effect.asVoid),
      }).pipe(Scope.provide(owner));
      yield* Deferred.await(ready);
      const refresh = yield* Effect.forkChild(provider.refresh);
      yield* Deferred.await(started);
      yield* Scope.close(owner, Exit.void);
      assert.deepStrictEqual(yield* Fiber.join(refresh), refreshedSnapshot);
      assert.isTrue(yield* Deferred.isDone(interrupted));
    }).pipe(Effect.provide(testLayer)),
  );
});
