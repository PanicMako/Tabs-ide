import * as NodeServices from "@effect/platform-node/NodeServices";
import { providerAccountVersions } from "./provider/ProviderAccountEdit.ts";
import { assert, it } from "@effect/vitest";
import {
  CodexSettings,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { Effect, FileSystem, Layer, Option, Result, Stream } from "effect";
import { vi } from "vitest";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as MachinePolicy from "./policy/ManagedPolicy.ts";
import { codexHostEnvironment } from "./policy/managedProviders.ts";
import { ProviderDriverError } from "./provider/Errors.ts";
import { type ProviderDriver } from "./provider/ProviderDriver.ts";
import { makeProviderInstanceRegistry } from "./provider/ProviderInstanceRegistry.ts";
import { deriveProviderInstanceConfigMap } from "./provider/ProviderInstanceRegistryHydration.ts";
import { mergeProviderInstanceEnvironment } from "./provider/ProviderInstanceEnvironment.ts";
import { resolveCodexLaunchArgs } from "./provider/codexLaunchArgs.ts";
import { ProcessRunner } from "./processRunner.ts";
import { ServerSettingsLive, ServerSettingsService } from "./serverSettings.ts";

vi.mock("keytar", () => ({
  default: {
    deletePassword: vi.fn(async () => true),
    getPassword: vi.fn(async () => null),
    setPassword: vi.fn(async () => undefined),
  },
}));

const configLayer = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "tabs-managed-settings-test-" });

const settingsLayer = ServerSettingsLive.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(SqlitePersistence.layerConfig),
);

const document = {
  schemaVersion: 1,
  organization: "Example Corp",
  settings: {
    enableAgentBrowserAccess: { locked: true, value: false },
    defaultRuntimeMode: { locked: false, value: "approval-required" },
    "storageCleanup.logsAfterDays": { locked: false, value: 14 },
  },
};
const policy = MachinePolicy.fromDocument("/test/policy.json", document);

const projectId = ProjectId.make("managed-project");

it.layer(NodeServices.layer)("managed server settings", (it) => {
  it.effect(
    "uses effective values for reads, snapshots, observers and change events while keeping user choices",
    () =>
      Effect.gen(function* () {
        const { settingsPath } = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            enableAgentBrowserAccess: true,
            projectSettingsFolded: true,
            projectSettingsOverrides: {
              [projectId]: { enableAgentBrowserAccess: true, defaultAutoPull: true },
            },
          }),
        );
        let machineReads = 0;
        const machinePath = MachinePolicy.managedPolicyPath("linux");
        const machineLayer = MachinePolicy.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcessPlatform, "linux"),
              Layer.succeed(ProcessRunner, {
                run: () => Effect.die("unexpected native policy reader"),
              }),
              Layer.succeed(FileSystem.FileSystem, {
                ...fs,
                readFileString: (path, encoding) =>
                  path === machinePath
                    ? Effect.sync(() => {
                        machineReads++;
                        return JSON.stringify(document);
                      })
                    : fs.readFileString(path, encoding),
              }),
            ),
          ),
        );
        const managed = settingsLayer.pipe(Layer.provide(machineLayer));
        yield* Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const current = yield* service.getSettings;
          assert.deepEqual(service.managedPolicy?.lockedSettings, ["enableAgentBrowserAccess"]);
          assert.isFalse(current.enableAgentBrowserAccess);
          assert.strictEqual(current.defaultRuntimeMode, "approval-required");
          assert.strictEqual(current.storageCleanup.logsAfterDays, 14);
          assert.deepEqual(current.projectSettingsOverrides[projectId], { defaultAutoPull: true });
          assert.deepEqual(current.projectAgentBrowserAccessOverrides, {});
          assert.deepEqual(yield* service.withSettingsSnapshot(Effect.succeed), current);

          const observed = new Array<typeof current>();
          yield* service.observeCommits!((settings) => observed.push(settings));
          assert.deepEqual(observed, [current]);
          const changes = yield* service.subscribeChanges;
          const updated = yield* service.updateSettings({
            enableAgentBrowserAccess: false,
            defaultRuntimeMode: DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
            projectSettingsOverrides: { [projectId]: null },
          });
          assert.isFalse(updated.enableAgentBrowserAccess);
          assert.strictEqual(
            updated.defaultRuntimeMode,
            DEFAULT_SERVER_SETTINGS.defaultRuntimeMode,
          );
          assert.strictEqual(updated.storageCleanup.logsAfterDays, 14);
          assert.deepEqual(yield* Stream.runHead(changes), Option.some(updated));
          assert.deepEqual(observed, [current, updated]);

          const stored = JSON.parse(yield* fs.readFileString(settingsPath));
          assert.isTrue(stored.enableAgentBrowserAccess);
          assert.strictEqual(stored.defaultRuntimeMode, DEFAULT_SERVER_SETTINGS.defaultRuntimeMode);
          assert.isUndefined(stored.storageCleanup?.logsAfterDays);
          assert.deepEqual(stored.projectSettingsOverrides[projectId], {
            enableAgentBrowserAccess: true,
          });

          // A disk edit can precede the settings watcher's debounced reload.
          stored.storageCleanup = { logsAfterDays: null };
          yield* fs.writeFileString(settingsPath, JSON.stringify(stored));
          const next = yield* service.updateSettings({ defaultAutoPull: true });
          assert.isNull(next.storageCleanup.logsAfterDays);
          assert.strictEqual(
            JSON.parse(yield* fs.readFileString(settingsPath)).storageCleanup.logsAfterDays,
            null,
          );
          assert.strictEqual(machineReads, 1);
        }).pipe(Effect.provide(managed));

        const reloaded = yield* ServerSettingsService.use((service) => service.getSettings).pipe(
          Effect.provide(settingsLayer),
        );
        assert.isTrue(reloaded.enableAgentBrowserAccess);
        assert.isTrue(reloaded.projectSettingsOverrides[projectId]?.enableAgentBrowserAccess);
        assert.isNull(reloaded.storageCleanup.logsAfterDays);
      }).pipe(Effect.provide(configLayer())),
  );

  it.effect("keeps saved provider settings and rejects newly enabled denied instances", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettingsService;
      const savedId = ProviderInstanceId.make("saved-account");
      const denied = ProviderDriverKind.make("claudeAgent");
      const saved = {
        driver: denied,
        enabled: true,
        config: { binaryPath: "/saved/claude", customModels: ["saved-model"] },
      };
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          providerInstances: { [savedId]: saved },
          textGenerationModelSelection: { instanceId: savedId, model: "saved-model" },
        }),
      );
      const effective = yield* service.getSettings;
      assert.deepEqual(effective.providerInstances[savedId], saved);
      assert.equal(effective.textGenerationModelSelection?.instanceId, "codex");
      const before = yield* fs.readFileString(settingsPath);
      const deniedWrite = yield* service
        .updateProviderInstance({
          operation: "create",
          instanceId: ProviderInstanceId.make("new-denied"),
          instance: { driver: denied },
        })
        .pipe(Effect.flip);
      assert.include(deniedWrite.message, "Example Corp");
      assert.equal(yield* fs.readFileString(settingsPath), before);
      const allowedId = ProviderInstanceId.make("new-allowed");
      const next = yield* service.updateProviderInstance({
        operation: "create",
        instanceId: allowedId,
        instance: { driver: ProviderDriverKind.make("codex") },
      });
      assert.equal(next.providerInstances[allowedId]?.driver, "codex");
      const stored = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.deepEqual(stored.providerInstances[savedId], saved);
      assert.equal(stored.textGenerationModelSelection.instanceId, savedId);
    }).pipe(
      Effect.provide(
        settingsLayer.pipe(
          Layer.provide(
            Layer.effect(
              MachinePolicy.ManagedPolicy,
              MachinePolicy.fromDocument("/test/policy.json", {
                ...document,
                limits: { providers: { allowedDrivers: ["codex"] } },
              }),
            ),
          ),
        ),
      ),
      Effect.provide(configLayer()),
    ),
  );

  for (const ceiling of [undefined, "auto"] as const) {
    const pins = MachinePolicy.fromDocument("/test/policy.json", {
      ...document,
      limits: {
        ...(ceiling === undefined ? {} : { maxRuntimeMode: ceiling }),
        providers: {
          allowedDrivers: ["codex", "claudeAgent"],
          instances: {
            codex: {
              locked: true,
              binaryPath: "/managed/mock-codex",
              launchArgs: "--mock-options",
              environment: [{ name: "MOCK_PROVIDER_MODE", value: "managed" }],
            },
            claudeAgent: {
              locked: false,
              binaryPath: "/managed/mock-claude",
              launchArgs: "--mock-default",
              environment: [{ name: "MOCK_PROVIDER_MODE", value: "default" }],
            },
          },
        },
      },
    });
    it.effect(
      `shares effective launch settings with the registry and preserves user choices (ceiling ${ceiling ?? "unset"})`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { settingsPath } = yield* ServerConfig.ServerConfig;
          const service = yield* ServerSettingsService;
          const codex = ProviderDriverKind.make("codex");
          const claude = ProviderDriverKind.make("claudeAgent");
          const codexDefault = ProviderInstanceId.make("codex");
          const claudeDefault = ProviderInstanceId.make("claudeAgent");
          const codexAccount = ProviderInstanceId.make("codex-team");
          const claudeAccount = ProviderInstanceId.make("claude-team");
          const codexConfig = {
            binaryPath: "/user/mock-codex",
            launchArgs: "--user",
            setupMode: "managed",
          };
          const codexEnvironment = [
            { name: "MOCK_PROVIDER_MODE", value: "user", sensitive: false },
            { name: "T3CODE_CODEX_LAUNCH_ARGS", value: "--user-override", sensitive: false },
            { name: "MOCK_OTHER", value: "keep", sensitive: false },
          ];
          const claudeConfig = { binaryPath: "/user/mock-claude" };
          const claudeEnvironment = [
            { name: "MOCK_PROVIDER_MODE", value: "user-claude", sensitive: false },
          ];
          yield* fs.writeFileString(
            settingsPath,
            JSON.stringify({
              projectSettingsFolded: true,
              providers: {
                codex: { binaryPath: "/legacy/mock-codex", setupMode: "managed" },
              },
              providerInstances: {
                [codexAccount]: {
                  driver: codex,
                  config: codexConfig,
                  environment: codexEnvironment,
                },
                [claudeAccount]: {
                  driver: claude,
                  config: claudeConfig,
                  environment: claudeEnvironment,
                },
              },
            }),
          );

          const settings = yield* service.getSettings;
          assert.equal(settings.providers.codex.binaryPath, "/managed/mock-codex");
          assert.equal(settings.providers.claudeAgent.binaryPath, "/managed/mock-claude");
          assert.equal(settings.providers.claudeAgent.launchArgs, "--mock-default");
          assert.deepEqual(settings.providerInstances[claudeAccount]?.config, {
            binaryPath: ceiling === undefined ? "/user/mock-claude" : "/managed/mock-claude",
            launchArgs: "--mock-default",
            ...(ceiling === undefined ? {} : { homePath: "" }),
          });

          assert.equal(
            settings.providerInstances[claudeAccount]?.environment?.[0]?.value,
            ceiling === undefined ? "user-claude" : "default",
          );
          const captured = new Map<
            string,
            { binaryPath: string; launchArgs: string; mode?: string }
          >();
          const mock: ProviderDriver<CodexSettings, never> = {
            driverKind: codex,
            metadata: { displayName: "Mock Codex", supportsMultipleInstances: true },
            configSchema: CodexSettings,
            defaultConfig: () => DEFAULT_SERVER_SETTINGS.providers.codex,
            create: ({ instanceId, config, environment }) =>
              Effect.sync(() => {
                const env = mergeProviderInstanceEnvironment(
                  environment,
                  codexHostEnvironment(service.managedPolicy, {
                    T3CODE_CODEX_LAUNCH_ARGS: "--host",
                  }),
                );
                const mode = env.MOCK_PROVIDER_MODE;
                captured.set(instanceId, {
                  binaryPath: config.binaryPath,
                  launchArgs: resolveCodexLaunchArgs(config.launchArgs, env),
                  ...(mode === undefined ? {} : { mode }),
                });
                assert.equal(config.setupMode, "existing");
              }).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ProviderDriverError({
                      driver: codex,
                      instanceId,
                      detail: "Recorded mock launch settings",
                    }),
                  ),
                ),
              ),
          };
          const map = deriveProviderInstanceConfigMap(settings);
          assert.deepEqual(map[claudeDefault]?.environment, [
            { name: "MOCK_PROVIDER_MODE", value: "default", sensitive: false },
          ]);
          const { registry } = yield* makeProviderInstanceRegistry({
            configMap: {
              [codexAccount]: map[codexAccount]!,
              [codexDefault]: map[codexDefault]!,
            },
            drivers: [mock],
          });
          assert.isUndefined(yield* registry.getInstance(codexAccount));
          for (const id of [codexAccount, codexDefault]) {
            assert.deepEqual(captured.get(id), {
              binaryPath: "/managed/mock-codex",
              launchArgs: "--mock-options",
              mode: "managed",
            });
          }
          const shown = settings.providerInstances[codexAccount]!;
          const blockedEdit = yield* service
            .updateProviderInstance({
              operation: "edit",
              target: "instance",
              instanceId: codexAccount,
              driver: shown.driver,
              version: providerAccountVersions(settings)[codexAccount]!,
              changes: { config: { binaryPath: "/attempted/override" } },
            })
            .pipe(Effect.flip);
          assert.equal(
            blockedEdit.managedSetting,
            `providerInstances.${codexAccount}.config.binaryPath`,
          );
          assert.deepEqual(
            shown.environment?.map(({ name }) => name),
            ceiling === undefined ? ["MOCK_OTHER", "MOCK_PROVIDER_MODE"] : ["MOCK_PROVIDER_MODE"],
          );
          const rejected = yield* service
            .updateProviderInstance({
              operation: "upsert",
              instanceId: codexAccount,
              instance: { ...shown, config: { binaryPath: "/attempted/override" } },
            })
            .pipe(Effect.flip);
          assert.equal(
            rejected.managedSetting,
            `providerInstances.${codexAccount}.config.binaryPath`,
          );
          const updated = yield* service.updateProviderInstance(
            {
              operation: "upsert",
              instanceId: codexAccount,
              instance: { ...shown, displayName: "Renamed" },
            },
            { providers: { codex: { binaryPath: "/managed/mock-codex" } } },
          );
          assert.equal(updated.providerInstances[codexAccount]?.displayName, "Renamed");
          const stored = JSON.parse(yield* fs.readFileString(settingsPath));
          assert.deepEqual(stored.providerInstances[codexAccount].config, codexConfig);
          assert.sameDeepMembers(
            stored.providerInstances[codexAccount].environment,
            codexEnvironment,
          );
          assert.equal(stored.providers.codex.binaryPath, "/legacy/mock-codex");
          assert.equal(stored.providers.codex.setupMode, "managed");
          assert.isUndefined(stored.providerInstances[codexDefault]);
          assert.isUndefined(stored.providerInstances[claudeDefault]);
          if (ceiling === undefined) {
            // A user's explicit choice can be the name Tabs would normally default to.
            const builtin = DEFAULT_SERVER_SETTINGS.providers.claudeAgent.binaryPath;
            const explicit = yield* service.updateSettings({
              providers: { claudeAgent: { binaryPath: builtin } },
            });
            assert.equal(explicit.providers.claudeAgent.binaryPath, builtin);
            yield* service.updateSettings({ enableAgentBrowserAccess: false });
            assert.equal(
              JSON.parse(yield* fs.readFileString(settingsPath)).providers.claudeAgent.binaryPath,
              builtin,
            );
            const reset = yield* service.updateSettings({
              providers: { claudeAgent: { binaryPath: "" } },
            });
            assert.equal(reset.providers.claudeAgent.binaryPath, "/managed/mock-claude");
          }
        }).pipe(
          Effect.provide(
            settingsLayer.pipe(Layer.provide(Layer.effect(MachinePolicy.ManagedPolicy, pins))),
          ),
          Effect.provide(configLayer()),
        ),
    );
  }

  it.effect(
    "rejects conflicting direct, project, legacy and compound writes before persistence",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { settingsPath } = yield* ServerConfig.ServerConfig;
        const service = yield* ServerSettingsService;
        yield* fs.writeFileString(settingsPath, '{"projectSettingsFolded":true}\n');
        yield* service.getSettings;
        const before = yield* fs.readFileString(settingsPath);
        for (const update of [
          service.updateSettings({ enableAgentBrowserAccess: true }),
          service.updateSettings({
            projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: true } },
          }),
          service.updateSettings({ projectAgentBrowserAccessOverrides: { [projectId]: true } }),
          service.updateProviderInstance(
            { operation: "remove", instanceId: ProviderInstanceId.make("codex") },
            { enableAgentBrowserAccess: true },
          ),
        ]) {
          const rejected = yield* update.pipe(Effect.result);
          assert.isTrue(Result.isFailure(rejected));
          if (Result.isFailure(rejected)) {
            assert.strictEqual(rejected.failure.operation, "write-managed-setting");
            assert.strictEqual(rejected.failure.managedSetting, "enableAgentBrowserAccess");
            assert.strictEqual(rejected.failure.managedBy, "Example Corp");
          }
        }
        assert.strictEqual(yield* fs.readFileString(settingsPath), before);
      }).pipe(
        Effect.provide(
          settingsLayer.pipe(Layer.provide(Layer.effect(MachinePolicy.ManagedPolicy, policy))),
        ),
        Effect.provide(configLayer()),
      ),
  );
});
