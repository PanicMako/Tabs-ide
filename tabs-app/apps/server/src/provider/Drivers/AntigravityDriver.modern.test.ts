// Managed update cases adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsError,
  type ProviderInstallState,
  type ServerProvider,
} from "@tabs/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/unstable/http";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";

import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  AntigravityInstallation,
  AntigravityInstallationError,
  type AntigravityExecutable,
} from "../AntigravityInstallation.ts";
import * as ModelManifest from "../ModelManifest.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../ProviderEventLoggers.ts";
import { AntigravityDriver } from "./AntigravityDriver.modern.ts";

const makeHarness = Effect.fn("test.makeAntigravityManagedDriver")(function* (
  options: {
    readonly enabled?: boolean;
    readonly checks?: boolean;
    readonly readError?: boolean;
    readonly custom?: boolean;
    readonly source?: "path" | "legacy" | "managed";
    readonly onCheck?: Effect.Effect<void>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-antigravity-managed-driver-" });
  const managedDirectory = path.join(root, "managed");
  const managedVersionDirectory = path.join(managedDirectory, "versions", "a".repeat(64));
  const executablePath = path.join(managedVersionDirectory, "antigravity");
  const managed: AntigravityExecutable = {
    executablePath,
    managedVersionDirectory,
    version: "1.5.7",
    source: "managed",
    harnessPath:
      options.source === "legacy"
        ? path.join(managedVersionDirectory, "localharness_external")
        : null,
  };
  const external: AntigravityExecutable = {
    ...managed,
    executablePath: path.join(root, "agy"),
    source: "path",
    managedVersionDirectory: null,
  };
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: ProviderDriverKind.make("antigravity"),
    operationId: null,
    phase: "idle",
    source: "managed",
    installedVersion: "1.5.7",
    version: "1.5.8",
    executablePath,
    downloadedBytes: 0,
    totalBytes: null,
    canRemove: true,
    message: null,
  });
  const settings = yield* SubscriptionRef.make({
    ...DEFAULT_SERVER_SETTINGS,
    enableProviderUpdateChecks: options.checks ?? true,
  });
  const control = {
    selected: (options.source === "path" ? external : managed) as AntigravityExecutable | null,
    checks: 0,
    resolutions: 0,
    invalidations: 0,
    requests: 0,
    beforeResolve: Effect.void as Effect.Effect<void>,
  };
  const ready = yield* Deferred.make<void>();
  const installation = AntigravityInstallation.of({
    managedDirectory,
    resolve: () =>
      Effect.gen(function* () {
        yield* Deferred.await(ready);
        control.resolutions++;
        yield* control.beforeResolve;
        if (!control.selected)
          return yield* new AntigravityInstallationError({
            operation: "resolve",
            detail: "Antigravity is not installed.",
          });
        return control.selected;
      }),
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    checkForUpdate: Effect.sync(() => {
      control.checks++;
    }).pipe(Effect.andThen(options.onCheck ?? Effect.void)),
    invalidateUpdateCheck: Effect.sync(() => {
      control.invalidations++;
    }),
    compatibility: () => Effect.succeed(undefined),
    resolveCompatiblePath: () => Effect.die("Unexpected launcher probe"),
    acquire: () => Effect.die("Unexpected ACP session"),
    start: Effect.die("Unexpected install"),
    startUpdate: () => Effect.die("Unexpected update"),
    cancel: () => Effect.die("Unexpected cancellation"),
    remove: () => Effect.die("Unexpected removal"),
  });
  const driverScope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(driverScope, Exit.void));
  const instance = yield* AntigravityDriver.create({
    instanceId: ProviderInstanceId.make("antigravity-managed-test"),
    displayName: undefined,
    environment: [
      { name: "PATH", value: "", sensitive: false },
      { name: "HOME", value: root, sensitive: false },
    ],
    enabled: options.enabled ?? true,
    config: {
      ...AntigravityDriver.defaultConfig(),
      binaryPath: options.custom ? executablePath : "",
    },
  }).pipe(
    Effect.provideService(AntigravityInstallation, installation),
    Effect.provideService(ProviderEventLoggers, NoOpProviderEventLoggers),
    Effect.provideService(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make(() => Effect.die("Unexpected process")),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make(() => {
        control.requests++;
        return Effect.die("Unexpected HTTP request");
      }),
    ),
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(root, root),
        ModelManifest.layerTest,
        IdAllocator.layer,
        Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
        Layer.mock(ServerSettingsService)({
          getSettings: options.readError
            ? Effect.fail(
                new ServerSettingsError({
                  operation: "read-file",
                  settingsPath: path.join(root, "settings.json"),
                }),
              )
            : SubscriptionRef.get(settings),
          streamChanges: SubscriptionRef.changes(settings),
          subscribeChanges: Effect.succeed(SubscriptionRef.changes(settings)),
        }),
      ),
    ),
    Scope.provide(driverScope),
  );
  const waitFor = (accept: (value: ServerProvider) => boolean) =>
    Stream.toPull(instance.snapshot.streamChanges.pipe(Stream.filter(accept)));
  const initial = yield* waitFor((snapshot) => snapshot.installed);
  yield* Deferred.succeed(ready, undefined);
  if (instance.enabled) yield* initial;
  const setChecks = (enableProviderUpdateChecks: boolean) =>
    SubscriptionRef.update(settings, (value) => ({ ...value, enableProviderUpdateChecks }));
  return { instance, control, state, setChecks, waitFor, managed, external, driverScope };
});

it.layer(NodeServices.layer)("Antigravity managed updates", (it) => {
  it.effect("publishes a new release and settings changes without rerunning health or usage", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const snapshot = yield* h.instance.snapshot.getSnapshot;
      expect(snapshot.versionAdvisory).toMatchObject({
        status: "behind_latest",
        canUpdate: true,
        currentVersion: "1.5.7",
        latestVersion: "1.5.8",
        updateCommand: null,
      });
      const offered = yield* h.waitFor((value) => value.versionAdvisory?.latestVersion === "1.5.9");
      yield* SubscriptionRef.update(h.state, (state) => ({ ...state, version: "1.5.9" }));
      const [updated] = yield* offered;
      expect(updated.auth).toEqual(snapshot.auth);
      expect(updated.usageLimits).toEqual(snapshot.usageLimits);
      expect(h.control.checks).toBe(1);
      const hidden = yield* h.waitFor(
        (value) => value.installed && value.versionAdvisory === undefined,
      );
      yield* h.setChecks(false);
      yield* hidden;
      expect(
        (yield* h.instance.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
      ).toBeUndefined();
      const shown = yield* h.waitFor((value) => value.versionAdvisory?.canUpdate === true);
      yield* h.setChecks(true);
      yield* shown;
      yield* Effect.yieldNow;
      expect(h.control).toMatchObject({ checks: 2, resolutions: 1, requests: 0 });
      expect(
        (yield* h.instance.snapshot.resolveMaintenance()).managedUpdate?.installedVersion,
      ).toBe("1.5.7");
      yield* h.instance.invalidateCaches!;
      expect(h.control.invalidations).toBe(1);
    }),
  );

  it.effect.each([
    { label: "disabled provider", enabled: false },
    { label: "custom path into the managed directory", custom: true },
    { label: "legacy paired runtime", source: "legacy" as const },
    { label: "PATH CLI of the same version", source: "path" as const },
    { label: "disabled checks", checks: false },
    { label: "unreadable settings", readError: true },
  ])("keeps maintenance manual with $label", (options) =>
    Effect.gen(function* () {
      const h = yield* makeHarness(options);
      const snapshot = yield* h.instance.snapshot.getSnapshot;
      expect(snapshot.versionAdvisory).toBeUndefined();
      expect((yield* h.instance.snapshot.resolveMaintenance()).managedUpdate).toBeUndefined();
      expect(
        (yield* h.instance.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
      ).toBeUndefined();
      expect(h.control.checks).toBe(0);
      expect(h.control.requests).toBe(0);
      if (!h.instance.enabled) expect(h.control.resolutions).toBe(0);
      if (options.custom || options.source === "path")
        expect(snapshot.setup?.canInstall).toBe(false);
    }),
  );

  it.effect("withdraws obsolete offers during installation and after an external activation", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const installing = yield* h.waitFor((value) => value.versionAdvisory?.canUpdate === false);
      yield* SubscriptionRef.update(h.state, (state) => ({
        ...state,
        phase: "downloading" as const,
      }));
      yield* installing;
      expect((yield* h.instance.snapshot.resolveMaintenance()).managedUpdate).toBeUndefined();
      const retry = yield* h.waitFor((value) => value.versionAdvisory?.canUpdate === true);
      yield* SubscriptionRef.update(h.state, (state) => ({ ...state, phase: "failed" as const }));
      yield* retry;
      const obsolete = yield* h.waitFor(
        (value) => value.installed && value.versionAdvisory === undefined,
      );
      yield* SubscriptionRef.update(h.state, (state) => ({
        ...state,
        executablePath: h.external.executablePath,
      }));
      yield* obsolete;
      expect(
        (yield* h.instance.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
      ).toBeUndefined();
      expect(h.control.checks).toBe(1);
    }),
  );

  it.effect(
    "re-resolves ownership before a click and clears stale offers on failed discovery",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        expect(
          (yield* h.instance.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
        ).toBeDefined();
        h.control.selected = h.external;
        expect(
          (yield* h.instance.snapshot.resolveMaintenance({ fresh: true })).managedUpdate,
        ).toBeUndefined();
        expect((yield* h.instance.snapshot.refresh).versionAdvisory).toBeUndefined();
        h.control.selected = h.managed;
        expect((yield* h.instance.snapshot.refresh).versionAdvisory?.canUpdate).toBe(true);
        h.control.selected = null;
        const missing = yield* h.instance.snapshot.refresh;
        expect(missing.installed).toBe(false);
        expect(missing.versionAdvisory).toBeUndefined();
        expect((yield* h.instance.snapshot.resolveMaintenance()).managedUpdate).toBeUndefined();
      }),
  );

  it.effect("honors a change to the update preference during a fresh ownership check", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      h.control.beforeResolve = h.setChecks(false);
      const capabilities = yield* h.instance.snapshot.resolveMaintenance({ fresh: true });
      expect(capabilities.managedUpdate).toBeUndefined();
      expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory).toBeUndefined();
    }),
  );

  it.effect(
    "keeps release checks off the critical path and cancels them when the driver closes",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const h = yield* makeHarness({
          onCheck: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        });
        yield* Deferred.await(entered);
        expect((yield* h.instance.snapshot.getSnapshot).installed).toBe(true);
        yield* Scope.close(h.driverScope, Exit.void);
        expect(yield* Deferred.isDone(interrupted)).toBe(true);
      }),
  );
});
