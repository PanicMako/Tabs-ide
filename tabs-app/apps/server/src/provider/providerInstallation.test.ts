import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ProviderInstallState } from "@tabs/contracts";
import { HostProcessPlatform, HostProcessEnvironment } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as VendorCliInstallation from "./VendorCliInstallation.ts";
import { providerAccountVersions } from "./ProviderAccountEdit.ts";
import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import type { ProviderInstance } from "./ProviderDriver.ts";
import { makeProviderInstallation, watchProviderInstallations } from "./providerInstallation.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const instanceId = ProviderInstanceId.make("antigravity");
const driver = ProviderDriverKind.make("antigravity");
const state: ProviderInstallState = {
  driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

function instance(kind = driver, id = instanceId): ProviderInstance {
  return {
    instanceId: id,
    driverKind: kind,
    enabled: false,
    displayName: undefined,
    continuationIdentity: { driverKind: kind, continuationKey: instanceId },
    get orchestrationAdapter(): never {
      throw new Error("Installation must not start a provider session.");
    },
    get snapshot(): never {
      throw new Error("Installation routing must not probe the provider.");
    },
    get textGeneration(): never {
      throw new Error("Installation must not generate text.");
    },
  };
}

const makeHarness = Effect.fn("providerInstallation.test.makeHarness")(function* (
  input: {
    instance?: ProviderInstance;
    denial?: string;
    vendorChanges?: Stream.Stream<ProviderInstallState>;
    watch?: boolean;
    managedState?: ProviderInstallState;
    siblings?: ReadonlyArray<ProviderInstance>;
    settings?: Parameters<typeof ServerSettings.layerTest>[0];
  } = {},
) {
  const calls: string[] = [];
  let protectedPaths: ReadonlyArray<string> = [];
  const configured = input.instance ?? instance();
  let vendorInput: VendorCliInstallation.VendorCliInstallInput | undefined;
  let checked = 0;
  const vendorState = {
    ...state,
    driver: configured.driverKind,
    operationId: "vendor-id",
    phase: "verifying" as const,
    executablePath: "/private/user/bin",
  };
  const { router, version } = yield* Effect.gen(function* () {
    const service = yield* ServerSettings.ServerSettingsService;
    const version = providerAccountVersions(yield* service.getSettings)[configured.instanceId]!;
    if (input.watch) yield* watchProviderInstallations();
    return { version, router: yield* makeProviderInstallation() };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServerSettings.layerTest(input.settings),
        Layer.succeed(HostProcessEnvironment, {
          PATH: "/bin",
          HOME: "/test",
          ANTHROPIC_API_KEY: "private",
        }),
        Layer.mock(VendorCliInstallation.VendorCliInstallation)({
          start: (request) =>
            Effect.sync(() => {
              calls.push("vendor-" + request.driver);
              vendorInput = request;
              return vendorState;
            }),
          state: (driver) => Effect.succeed(driver === "antigravity" ? state : vendorState),
          changes: (driver) =>
            driver === configured.driverKind && input.vendorChanges
              ? input.vendorChanges
              : Stream.succeed(driver === "antigravity" ? state : vendorState),
          cancel: (driver, operationId) =>
            Effect.sync(() => {
              calls.push("cancel-" + driver + "-" + operationId);
              return { ...vendorState, phase: "cancelled" as const };
            }),
        }),
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.succeed(id === configured.instanceId ? configured : undefined),
          listInstances: Effect.succeed([configured, ...(input.siblings ?? [])]),
          policyDenial: () => Effect.succeed(input.denial),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          refreshInstance: () =>
            Effect.sync(() => {
              calls.push("refresh");
              return [];
            }),
        }),
        Layer.mock(CodexInstallation.CodexInstallation)({
          managedDirectory: "/unused-managed-codex",
          checkForUpdate: Effect.sync(() => {
            checked++;
          }),
          start: Effect.sync(() => {
            calls.push("codex-start");
            return { ...state, driver: ProviderDriverKind.make("codex") };
          }),
          cancel: () =>
            Effect.sync(() => {
              calls.push("codex-cancel");
              return { ...state, driver: ProviderDriverKind.make("codex") };
            }),
          state: Effect.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
          changes: Stream.succeed({ ...state, driver: ProviderDriverKind.make("codex") }),
          remove: (paths) =>
            Effect.sync(() => {
              protectedPaths = paths ?? [];
              calls.push("codex-remove");
            }),
        }),
        Layer.mock(AntigravityInstallation.AntigravityInstallation)({
          managedDirectory: "/unused-managed-runtime",
          resolveCompatiblePath: () => Effect.succeed(null),
          checkForUpdate: Effect.sync(() => {
            checked++;
          }),
          start: Effect.sync(() => {
            calls.push("start");
            return state;
          }),
          cancel: () =>
            Effect.sync(() => {
              calls.push("cancel");
              return state;
            }),
          state: Effect.succeed(input.managedState ?? state),
          changes: Stream.succeed(state),
          remove: (paths) =>
            Effect.sync(() => {
              protectedPaths = paths ?? [];
              calls.push("remove");
            }),
        }),
      ),
    ),
  );
  return {
    router,
    calls,
    version,
    protectedPaths: () => protectedPaths,
    vendorInput: () => vendorInput,
    checked: () => checked,
  };
});

describe("provider installation routing", () => {
  it.effect("allows explicit installation while the provider is disabled", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.router.start({ instanceId });
      assert.deepEqual(harness.calls, ["start"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects another driver and unknown instances before installation", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ instance: instance(ProviderDriverKind.make("codex")) });
      const wrongDriver = yield* Effect.flip(harness.router.start({ instanceId }));
      const missing = yield* Effect.flip(
        harness.router.start({ instanceId: ProviderInstanceId.make("missing") }),
      );
      assert.equal(wrongDriver._tag, "ProviderSetupError");
      assert.equal(missing._tag, "ProviderSetupError");
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps external installs manual without hiding shared install status", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { providers: { antigravity: { binaryPath: "/external/agy" } } },
      });
      const start = yield* Effect.flip(harness.router.start({ instanceId }));
      const remove = yield* Effect.flip(harness.router.remove({ instanceId }));
      assert.include(start.detail, "custom executable");
      assert.include(remove.detail, "custom executable");
      const observed = yield* Stream.runCollect(harness.router.subscribe({ instanceId }));
      assert.deepEqual(Array.from(observed), [state]);
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("routes a managed Codex instance through its own installer and refreshes removal", () =>
    Effect.gen(function* () {
      const codexId = ProviderInstanceId.make("codex");
      const harness = yield* makeHarness({
        instance: instance(ProviderDriverKind.make("codex"), codexId),
        settings: { providers: { codex: { setupMode: "managed" } } },
      });
      assert.equal((yield* harness.router.start({ instanceId: codexId })).driver, "codex");
      yield* harness.router.cancel({ instanceId: codexId, operationId: "operation" });
      const observed = yield* Stream.runCollect(harness.router.subscribe({ instanceId: codexId }));
      assert.equal(Array.from(observed)[0]?.driver, "codex");
      yield* harness.router.remove({ instanceId: codexId });
      assert.deepEqual(harness.calls, ["codex-start", "codex-cancel", "codex-remove", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps native Codex installation outside managed setup", () =>
    Effect.gen(function* () {
      const codexId = ProviderInstanceId.make("codex");
      const harness = yield* makeHarness({
        instance: instance(ProviderDriverKind.make("codex"), codexId),
        settings: { providers: { codex: { setupMode: "existing" } } },
      });
      assert.include(
        (yield* Effect.flip(harness.router.start({ instanceId: codexId }))).detail,
        "Choose managed setup",
      );
      assert.deepEqual(harness.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("protects another instance's binary found through its own PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const platform = yield* HostProcessPlatform;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-provider-install-route-" });
      const binary = platform === "win32" ? "agy-test.exe" : "agy-test";
      const executable = path.join(directory, binary);
      yield* fs.writeFileString(executable, "test");
      yield* fs.chmod(executable, 0o755);
      const other = ProviderInstanceId.make("antigravity-work");
      const harness = yield* makeHarness({
        settings: {
          providerInstances: {
            [other]: {
              driver,
              config: { binaryPath: binary },
              environment: [{ name: "PATH", value: directory, sensitive: false }],
            },
          },
        },
      });
      yield* harness.router.remove({ instanceId });
      assert.include(harness.protectedPaths(), executable);
      assert.deepEqual(harness.calls, ["remove", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("confirmed vendor installation", () => {
  for (const name of ["claudeAgent", "codex"] as const) {
    it.effect("confirms the current " + name + " account and only exposes its operation", () =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make(name);
        const id = ProviderInstanceId.make(name + "-work");
        const h = yield* makeHarness({
          instance: instance(driver, id),
          settings: {
            providerInstances: {
              [id]: {
                driver,
                enabled: false,
                config: {},
                environment: [
                  { name: "PATH", value: "/ours:/bin", sensitive: false },
                  { name: "HOME", value: "/work", sensitive: false },
                  { name: "BASH_ENV", value: "never", sensitive: false },
                  { name: "ALL_PROXY", value: "never", sensitive: true },
                  { name: "API_TOKEN", value: "never", sensitive: true },
                ],
              },
            },
          },
        });
        const request = { instanceId: id, installer: "vendor" as const, accountVersion: h.version };
        yield* Effect.flip(h.router.start({ instanceId: id }));
        yield* Effect.flip(h.router.start({ instanceId: id, installer: "vendor" }));
        yield* Effect.flip(h.router.start({ ...request, accountVersion: "stale" }));
        yield* Effect.flip(h.router.start({ ...request, installer: "vendorWithFallback" }));
        yield* Effect.flip(h.router.remove({ instanceId: id }));
        assert.deepEqual(h.calls, []);
        const started = yield* h.router.start(request);
        assert.isUndefined(started.executablePath);
        assert.deepEqual(h.vendorInput()?.env, {
          HOME: "/work",
          PATH: "/ours:/bin:/work/.local/bin",
        });
        const observed = yield* Stream.runCollect(h.router.subscribe(request));
        assert.deepEqual(Array.from(observed), [started]);
        yield* Effect.flip(h.router.cancel({ instanceId: id, operationId: "another" }));
        const cancelled = yield* h.router.cancel({ instanceId: id, operationId: "vendor-id" });
        assert.equal(cancelled.phase, "cancelled");
        assert.deepEqual(h.calls, ["vendor-" + name, "cancel-" + name + "-vendor-id"]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  }

  it.effect("reserves managed Codex for the private runtime", () =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make("codex");
      const h = yield* makeHarness({
        instance: instance(ProviderDriverKind.make("codex"), id),
        settings: { providers: { codex: { setupMode: "managed" } } },
      });
      yield* Effect.flip(
        h.router.start({ instanceId: id, installer: "vendor", accountVersion: h.version }),
      );
      yield* h.router.start({ instanceId: id, installer: "managed", accountVersion: h.version });
      assert.deepEqual(h.calls, ["codex-start"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("repairs an incomplete managed runtime without running a second vendor script", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        managedState: { ...state, phase: "failed", canRemove: true },
      });
      yield* h.router.start({
        instanceId,
        installer: "vendorWithFallback",
        accountVersion: h.version,
      });
      assert.deepEqual(h.calls, ["start"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the managed fallback behind explicit Antigravity consent", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* Effect.flip(
        h.router.start({ instanceId, installer: "vendor", accountVersion: h.version }),
      );
      yield* h.router.start({
        instanceId,
        installer: "vendorWithFallback",
        accountVersion: h.version,
      });
      const input = h.vendorInput()!;
      assert.equal(input.driver, "antigravity");
      assert.include((yield* Effect.flip(input.verify!)).detail, "compatible");
      assert.isDefined(input.fallback);
      assert.deepEqual(h.calls, ["vendor-antigravity"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("does not install over a custom binary, private path or restricted account", () =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make("work");
      const driver = ProviderDriverKind.make("claudeAgent");
      for (const config of [
        { config: { binaryPath: "/bin/custom" } },
        { environment: [{ name: "PATH", value: "private", sensitive: true }] },
        { environment: [{ name: "HOME", value: "", sensitive: false }] },
      ]) {
        const h = yield* makeHarness({
          instance: instance(driver, id),
          settings: { providerInstances: { [id]: { driver, ...config } } },
        });
        yield* Effect.flip(
          h.router.start({ instanceId: id, installer: "vendor", accountVersion: h.version }),
        );
        assert.deepEqual(h.calls, []);
      }
      const restricted = yield* makeHarness({ denial: "Blocked by policy." });
      const result = yield* Effect.flip(restricted.router.start({ instanceId }));
      assert.equal(result.detail, "Blocked by policy.");
      yield* Effect.flip(Stream.runDrain(restricted.router.subscribe({ instanceId })));
      assert.deepEqual(restricted.calls, []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("only looks up managed releases when update checks are enabled", () =>
    Effect.gen(function* () {
      for (const enableProviderUpdateChecks of [true, false]) {
        const h = yield* makeHarness({ settings: { enableProviderUpdateChecks } });
        yield* Stream.runDrain(h.router.subscribe({ instanceId }));
        yield* Effect.yieldNow;
        assert.equal(h.checked(), enableProviderUpdateChecks ? 1 : 0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes each completed install once even at the same version without a client", () =>
    Effect.gen(function* () {
      const id = ProviderInstanceId.make("claudeAgent");
      const driver = ProviderDriverKind.make("claudeAgent");
      const success = {
        ...state,
        driver,
        operationId: "1",
        phase: "succeeded" as const,
        installedVersion: "1.0.0",
      };
      const h = yield* makeHarness({
        instance: instance(driver, id),
        watch: true,
        vendorChanges: Stream.make(success, success, { ...success, operationId: "2" }),
      });
      yield* Effect.yieldNow;
      assert.deepEqual(h.calls, ["refresh", "refresh"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it.effect(
  "refreshes enabled Antigravity catalogs after vendor success, skipping external binaries",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const account = (name: string, enabled = true) => {
        const value = instance(driver, ProviderInstanceId.make(name));
        return Object.assign(value, {
          enabled,
          refreshModels: () =>
            Effect.sync(() => {
              calls.push(name);
            }),
        });
      };
      const workId = ProviderInstanceId.make("external");
      yield* makeHarness({
        instance: account("antigravity"),
        siblings: [account("other"), account(workId), account("disabled", false)],
        settings: {
          providerInstances: {
            [workId]: { driver, config: { binaryPath: "/custom/runtime" } },
          },
        },
        watch: true,
        vendorChanges: Stream.make(
          { ...state, operationId: "fallback", phase: "succeeded", source: "managed" },
          { ...state, operationId: "vendor", phase: "succeeded", source: "local" },
        ),
      });
      yield* Effect.yieldNow;
      assert.deepEqual(calls, ["antigravity", "other"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
