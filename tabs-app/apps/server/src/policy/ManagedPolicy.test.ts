import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@tabs/contracts";
import { applyManagedProviderLaunchSettings } from "./runtimeModeLimit.ts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { Effect, FileSystem, Layer, PlatformError, Result } from "effect";
import { ProcessRunner, type ProcessRunOutput } from "../processRunner.ts";
import {
  fromDocument,
  load,
  macPreferencesPath,
  managedPolicyPath,
  windowsPolicySource,
} from "./ManagedPolicy.ts";

const document = {
  schemaVersion: 1,
  organization: "Example Corp",
  settings: { enableAgentBrowserAccess: { locked: true, value: false } },
};

function read(
  platform: NodeJS.Platform,
  files: Readonly<Record<string, string>>,
  stdout = "null",
  exitCode = 0,
) {
  return load.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcessPlatform, platform),
        FileSystem.layerNoop({
          readFileString: (path) =>
            Object.hasOwn(files, path)
              ? Effect.succeed(files[path]!)
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: path,
                  }),
                ),
        }),
        Layer.succeed(ProcessRunner, {
          run: () =>
            Effect.succeed({
              stdout,
              stderr: "",
              code: exitCode as ProcessRunOutput["code"],
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        }),
      ),
    ),
  );
}

it.effect("loads the system file on Linux and treats only a missing policy as unmanaged", () =>
  Effect.gen(function* () {
    const path = managedPolicyPath("linux")!;
    assert.isUndefined((yield* read("linux", {})).summary);
    assert.deepEqual((yield* read("linux", { [path]: JSON.stringify(document) })).summary, {
      organization: document.organization,
      lockedSettings: ["enableAgentBrowserAccess"],
    });
    const invalid = yield* read("linux", { [path]: "{" }).pipe(Effect.result);
    assert.isTrue(Result.isFailure(invalid));
    if (Result.isFailure(invalid)) assert.strictEqual(invalid.failure.source, path);
  }),
);

it.effect("loads provider driver allowlists alongside the runtime ceiling", () =>
  Effect.gen(function* () {
    const policy = yield* fromDocument("test", {
      ...document,
      limits: {
        maxRuntimeMode: "full-access",
        providers: { allowedDrivers: ["codex", "acpRegistry"] },
      },
    });
    assert.deepEqual(policy.summary.limits, {
      maxRuntimeMode: "full-access",
      providers: {
        allowedDrivers: [ProviderDriverKind.make("codex"), ProviderDriverKind.make("acpRegistry")],
      },
    });
    for (const providers of [
      { allowedDrivers: [] },
      { allowedDrivers: ["unknown"] },
      { instances: { unknown: { locked: true } } },
      { instances: { grok: { locked: true, launchArgs: "--mock" } } },
      { instances: { openrouter: { locked: true, binaryPath: "/unsupported" } } },
      { instances: { codex: { locked: true, environment: [{ name: "NOT VALID", value: "" }] } } },
      { instances: { codex: { locked: true, binaryPath: " " } } },
    ]) {
      const result = yield* fromDocument("test", {
        ...document,
        limits: { providers },
      }).pipe(Effect.result);
      assert.isTrue(Result.isFailure(result));
    }
  }),
);

it.effect("rejects unsupported, invalid and inconsistent settings at startup", () =>
  Effect.gen(function* () {
    const path = managedPolicyPath("linux")!;
    for (const raw of [
      { ...document, limits: { maxRuntimeMode: "unknown" } },
      { ...document, limits: { unsupported: true } },
      ...[true, false].map((locked) => ({
        schemaVersion: document.schemaVersion,
        organization: document.organization,
        limits: { maxRuntimeMode: "approval-required" },
        settings: { defaultRuntimeMode: { value: "full-access", locked } },
      })),
      { ...document, settings: { observe: { locked: true, value: false } } },
      { ...document, settings: { enableAgentBrowserAccess: { locked: true, value: "false" } } },
      { ...document, settings: { enableAgentBrowserAccess: { locked: true } } },
      {
        ...document,
        settings: { "storageCleanup.worktreeOnMerge": { locked: true, value: true } },
      },
    ]) {
      assert.isTrue(
        Result.isFailure(yield* read("linux", { [path]: JSON.stringify(raw) }).pipe(Effect.result)),
      );
    }
  }),
);

it.effect("caps effective defaults in both settings tiers and preserves saved choices", () =>
  Effect.gen(function* () {
    const path = managedPolicyPath("linux")!;
    const policy = yield* read("linux", {
      [path]: JSON.stringify({ ...document, limits: { maxRuntimeMode: "auto-accept-edits" } }),
    });
    const projectId = ProjectId.make("project-mode-limit");
    const stored = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultRuntimeMode: "full-access" as const,
      projectSettingsOverrides: { [projectId]: { defaultRuntimeMode: "auto" as const } },
    };
    const effective = policy.settings.effective(stored, policy.settings.storedChoices(stored));
    assert.equal(policy.summary?.limits?.maxRuntimeMode, "auto-accept-edits");
    assert.equal(effective.defaultRuntimeMode, "auto-accept-edits");
    assert.equal(
      effective.projectSettingsOverrides[projectId]?.defaultRuntimeMode,
      "auto-accept-edits",
    );
    assert.equal(stored.defaultRuntimeMode, "full-access");
    assert.equal(stored.projectSettingsOverrides[projectId]?.defaultRuntimeMode, "auto");
    assert.isFalse(effective.enableAgentBrowserAccess);
  }),
);

it.effect("withholds user-controlled provider launch settings under a restrictive ceiling", () =>
  Effect.gen(function* () {
    const path = managedPolicyPath("linux")!;
    const policy = yield* read("linux", {
      [path]: JSON.stringify({ ...document, limits: { maxRuntimeMode: "auto" } }),
    });
    const codex = ProviderInstanceId.make("codex-custom");
    const acp = ProviderInstanceId.make("acp-custom");
    const stored: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        codex: { ...DEFAULT_SERVER_SETTINGS.providers.codex, binaryPath: "/custom/codex" },
      },
      providerInstances: {
        [codex]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          config: { homePath: "/custom/home", launchArgs: "--custom" },
          environment: [{ name: "NODE_OPTIONS", value: "--custom", sensitive: false }],
        },
        [acp]: { driver: ProviderDriverKind.make("acpRegistry"), enabled: true },
      },
    };
    const effective = applyManagedProviderLaunchSettings(stored, policy.summary);
    assert.equal(
      effective.providers.codex.binaryPath,
      DEFAULT_SERVER_SETTINGS.providers.codex.binaryPath,
    );
    assert.deepEqual(effective.providerInstances[codex], {
      driver: ProviderDriverKind.make("codex"),
      enabled: false,
      config: {},
    });
    assert.isFalse(effective.providerInstances[acp]?.enabled);
    assert.equal(stored.providerInstances[codex]?.environment?.length, 1);
  }),
);

it.effect("reads macOS device profiles and rejects both a profile and a file", () =>
  Effect.gen(function* () {
    const files = { [macPreferencesPath]: "plist" };
    const profile = JSON.stringify({
      Forced: [{ mcx_preference_settings: document }],
      PayloadUUID: "uuid",
    });
    assert.strictEqual(
      (yield* read("darwin", files, profile)).summary?.organization,
      document.organization,
    );
    const duplicate = yield* read(
      "darwin",
      {
        ...files,
        [managedPolicyPath("darwin")!]: JSON.stringify(document),
      },
      profile,
    ).pipe(Effect.result);
    assert.isTrue(Result.isFailure(duplicate));
    if (Result.isFailure(duplicate)) assert.include(duplicate.failure.reason, "also exists");
  }),
);

it.effect("reads Windows JSON and settings Group Policy and refuses native reader failure", () =>
  Effect.gen(function* () {
    const registry = (values: readonly { name: string; kind: string; data: string }[]) =>
      JSON.stringify({ values, subkeys: [] });
    const organization = { name: "organization", kind: "String", data: document.organization };
    const settings = { name: "Settings", kind: "String", data: JSON.stringify(document.settings) };
    const whole = { name: "Policy", kind: "String", data: JSON.stringify(document) };
    for (const values of [[whole], [organization, settings]]) {
      assert.deepEqual((yield* read("win32", {}, registry(values))).summary?.lockedSettings, [
        "enableAgentBrowserAccess",
      ]);
    }
    const ceiling = { name: "MaxRuntimeMode", kind: "String", data: "auto" };
    assert.equal(
      (yield* read("win32", {}, registry([organization, settings, ceiling]))).summary?.limits
        ?.maxRuntimeMode,
      "auto",
    );
    for (const failure of [
      read("win32", {}, registry([whole, organization])),
      read("win32", {}, "", 1),
      read("win32", { [managedPolicyPath("win32")!]: JSON.stringify(document) }, registry([whole])),
    ]) {
      const result = yield* failure.pipe(Effect.result);
      assert.isTrue(Result.isFailure(result));
      if (Result.isFailure(result)) assert.strictEqual(result.failure.source, windowsPolicySource);
    }
  }),
);

it.effect("keeps a stand-alone telemetry limit without locking user settings", () =>
  Effect.gen(function* () {
    const loaded = yield* fromDocument("test", {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { telemetry: false },
    });
    assert.deepEqual(loaded.summary.limits, { telemetry: false });
    assert.deepEqual(loaded.summary.lockedSettings, []);
    const invalid = yield* fromDocument("test", {
      ...document,
      limits: { telemetry: "false" },
    }).pipe(Effect.result);
    assert.isTrue(Result.isFailure(invalid));
  }),
);

const registryFixtureValue = (name: string, data: string | number, kind = "String") => ({
  name,
  kind,
  data,
});

it.effect(
  "reads native provider policy alongside other limits and keeps whole policy forms working",
  () =>
    Effect.gen(function* () {
      const providers = {
        allowedDrivers: ["claudeAgent"],
        instances: {
          claudeAgent: {
            locked: true,
            binaryPath: "C:/Managed/claude.exe",
            launchArgs: "--model mock",
            environment: [{ name: "MOCK_PROVIDER_MODE", value: "managed" }],
          },
        },
      };
      const full = { ...document, limits: { maxRuntimeMode: "auto", telemetry: false, providers } };
      const native = (
        group: number,
        checkboxes = [
          registryFixtureValue("CLAUDEAGENT", 1, "DWord"),
          registryFixtureValue("codex", 0, "DWord"),
        ],
      ) =>
        JSON.stringify({
          values: [
            registryFixtureValue("Organization", document.organization),
            registryFixtureValue("MaxRuntimeMode", "auto"),
            registryFixtureValue("Telemetry", 0, "DWord"),
            registryFixtureValue("AllowedDrivers", group, "DWord"),
            registryFixtureValue("ProviderInstances", JSON.stringify(providers.instances)),
            registryFixtureValue("Settings", JSON.stringify(document.settings)),
          ],
          subkeys: [{ name: "allowedDRIVERS", values: checkboxes }],
        });
      const registry = yield* read("win32", {}, native(1));
      assert.deepEqual<unknown>(registry.installed?.document, full);
      assert.equal(
        (yield* read("win32", {}, native(0))).summary?.limits?.providers?.allowedDrivers,
        undefined,
      );
      assert.isTrue(Result.isFailure(yield* read("win32", {}, native(1, [])).pipe(Effect.result)));
      assert.isTrue(
        Result.isFailure(
          yield* read("win32", {}, native(1, [registryFixtureValue("claudeAgent", "1")])).pipe(
            Effect.result,
          ),
        ),
      );
      assert.isTrue(
        Result.isFailure(
          yield* read("win32", {}, native(1, [registryFixtureValue("unknown", 0, "DWord")])).pipe(
            Effect.result,
          ),
        ),
      );
      assert.isTrue(Result.isFailure(yield* read("win32", {}, native(2)).pipe(Effect.result)));

      const whole = JSON.stringify({
        values: [registryFixtureValue("Policy", JSON.stringify(full))],
        subkeys: [],
      });
      const mac = JSON.stringify({ Forced: [{ mcx_preference_settings: full }] });
      for (const equivalent of [
        yield* read("win32", {}, whole),
        yield* read("darwin", { [macPreferencesPath]: "plist" }, mac),
      ]) {
        assert.deepEqual<unknown>(equivalent.installed?.document, full);
        assert.equal(equivalent.installed?.fingerprint, registry.installed?.fingerprint);
      }
      assert.notInclude(JSON.stringify(registry.summary), "C:/Managed/claude.exe");
    }),
);

it.effect(
  "validates Windows environment names without regard to case and rejects Claude permission overrides",
  () =>
    Effect.gen(function* () {
      const path = managedPolicyPath("win32")!;
      const duplicate = {
        ...document,
        limits: {
          providers: {
            instances: {
              codex: {
                locked: true,
                environment: [
                  { name: "MOCK_MODE", value: "first" },
                  { name: "mock_mode", value: "second" },
                ],
              },
            },
          },
        },
      };
      assert.isTrue(
        Result.isFailure(
          yield* read("win32", { [path]: JSON.stringify(duplicate) }).pipe(Effect.result),
        ),
      );
      const policy = yield* fromDocument("test", {
        ...document,
        limits: {
          maxRuntimeMode: "auto",
          providers: {
            instances: {
              claudeAgent: { locked: true, launchArgs: "--permission-mode=bypassPermissions" },
            },
          },
        },
      }).pipe(Effect.result);
      assert.isTrue(Result.isFailure(policy));
    }),
);
