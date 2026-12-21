import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderId,
  ServerSettingsPatch,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@tabs/contracts";
import { assert, it } from "@effect/vitest";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { Effect, Exit, FileSystem, Layer, Option, Schema } from "effect";
import { vi } from "vitest";
import { ServerConfig } from "./config";
import {
  redactServerSettingsForClient,
  SECRET_REDACTED,
  ServerSettingsLive,
  ServerSettingsService,
} from "./serverSettings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";

const keytarMock = vi.hoisted(() => ({
  deletePassword: vi.fn(async () => true),
  getPassword: vi.fn(async () => null),
  setPassword: vi.fn(async () => undefined),
}));

import * as SqlitePersistence from "./persistence/Sqlite.ts";

vi.mock("keytar", () => ({ default: keytarMock }));

const makeServerSettingsLayer = () =>
  ServerSettingsLive.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(SqlitePersistence.layerConfig),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "tabs-server-settings-test-",
        }),
      ),
    ),
  );

it.layer(NodeServices.layer)("server settings", (it) => {
  it.effect.each([
    ["{}", true],
    ['{"continueThreadsAfterServerUpdate":false}', false],
    ["{ malformed", false],
  ] as const)("reads the restart continuation setting from %s", ([raw, expected]) =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      assert.isTrue((yield* service.getSettings).continueThreadsAfterServerUpdate);
      yield* fs.writeFileString(config.settingsPath, raw);
      const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
      const settings = yield* ServerSettingsService.use((current) => current.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.equal(settings.continueThreadsAfterServerUpdate, expected);
      assert.equal(yield* fs.readFileString(config.settingsPath), raw);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("resets only original built-in names, once, on the next settings write", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const cursor = ProviderInstanceId.make("cursor");
      const grok = ProviderInstanceId.make("grok");
      const extra = ProviderInstanceId.make("cursor-work");
      const raw = JSON.stringify({
        projectSettingsFolded: true,
        providerInstances: {
          [cursor]: {
            driver: "cursor",
            displayName: "Cursor",
            enabled: false,
            config: { binaryPath: "/custom" },
          },
          [grok]: { driver: "grok", displayName: "Grok" },
          [extra]: { driver: "cursor", displayName: "Cursor", accentColor: "#4499dd" },
        },
      });
      yield* fs.writeFileString(settingsPath, raw);
      const service = yield* ServerSettingsService;
      const loaded = yield* service.getSettings;
      assert.isTrue(loaded.providerDisplayNamesMigrated);
      assert.deepEqual(loaded.providerInstances[cursor], {
        driver: ProviderDriverKind.make("cursor"),
        enabled: false,
        config: { binaryPath: "/custom" },
      });
      assert.isUndefined(loaded.providerInstances[grok]?.displayName);
      assert.equal(loaded.providerInstances[extra]?.displayName, "Cursor");
      assert.equal(yield* fs.readFileString(settingsPath), raw);

      yield* service.updateSettings({ continueThreadsAfterServerUpdate: false });
      const saved = JSON.parse(yield* fs.readFileString(settingsPath));
      assert.isTrue(saved.providerDisplayNamesMigrated);
      assert.isUndefined(saved.providerInstances[cursor].displayName);
      yield* service.updateProviderInstance({
        operation: "upsert",
        instanceId: cursor,
        instance: { ...loaded.providerInstances[cursor]!, displayName: "Cursor" },
      });
      const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
      const after = yield* ServerSettingsService.use((current) => current.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.equal(after.providerInstances[cursor]?.displayName, "Cursor");
      assert.equal(after.providerInstances[extra]?.accentColor, "#4499dd");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves custom names and other drivers on legacy built-in IDs", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const providerInstances = {
        cursor: { driver: "cursor", displayName: "My Cursor" },
        grok: { driver: "other", displayName: "Grok" },
      };
      yield* fs.writeFileString(settingsPath, JSON.stringify({ providerInstances }));
      const service = yield* ServerSettingsService;
      assert.deepEqual((yield* service.getSettings).providerInstances, providerInstances);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("decodes nested settings patches", () =>
    Effect.sync(() => {
      const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);

      assert.deepEqual(decodePatch({ providers: { codex: { binaryPath: "/tmp/codex" } } }), {
        providers: { codex: { binaryPath: "/tmp/codex" } },
      });

      assert.deepEqual(
        decodePatch({
          textGenerationModelSelection: {
            options: [{ id: "fastMode", value: false }],
          },
        }),
        {
          textGenerationModelSelection: {
            // Legacy object option payloads decode to the canonical
            // `ProviderOptionSelections` array shape.
            options: [{ id: "fastMode", value: false }],
          },
        },
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists per-host visibility overrides and restores defaults on reset", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      assert.deepEqual((yield* settings.getSettings).offeredSourceControlProviders, {});
      yield* settings.updateSettings({ offeredSourceControlProviders: { github: false } });
      yield* settings.updateSettings({
        offeredSourceControlProviders: { bitbucket: false, "future-host": true },
      });
      const reloaded = yield* Layer.build(ServerSettingsLive);
      const saved = yield* ServerSettingsService.use((service) => service.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.deepEqual(saved.offeredSourceControlProviders, {
        github: false,
        bitbucket: false,
        "future-host": true,
      });

      yield* settings.updateSettings({ offeredSourceControlProviders: {} });
      assert.deepEqual((yield* settings.getSettings).offeredSourceControlProviders, {});
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists personal commit generation preferences across service reloads", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      yield* settings.updateSettings({
        commitDraftSource: "local",
        commitDraftLocalModel: "qwen3:0.6b",
      });
      const reloaded = yield* Layer.build(ServerSettingsLive);
      const saved = yield* ServerSettingsService.use((service) => service.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.strictEqual(saved.commitDraftSource, "local");
      assert.strictEqual(saved.commitDraftLocalModel, "qwen3:0.6b");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "serializes simultaneous catalog edits from different devices and persists their union",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const provider = ProviderInstanceId.make("codex_work");
        yield* Effect.all(
          [
            service.updateSettings({
              setModelsHidden: [{ provider, model: "mobile", hidden: true }],
              setModelFavorites: [{ provider, model: "shared", favorite: true }],
            }),
            service.updateSettings({
              setModelsHidden: [{ provider, model: "desktop", hidden: true }],
              setProviderModelOrder: { provider, modelOrder: ["shared", "other"] },
            }),
          ],
          { concurrency: "unbounded" },
        );
        const reloaded = yield* Layer.build(ServerSettingsLive);
        const saved = yield* ServerSettingsService.use((settings) => settings.getSettings).pipe(
          Effect.provideContext(reloaded),
        );
        assert.deepEqual(saved.favorites, [{ provider, model: "shared" }]);
        const prefs = saved.providerModelPreferences?.[provider];
        assert.deepEqual(prefs?.favoriteModels, ["shared"]);
        assert.deepEqual(prefs?.modelOrder, ["shared", "other"]);
        assert.deepEqual([...(prefs?.hiddenModels ?? [])].toSorted(), ["desktop", "mobile"]);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps empty model preferences authoritative after settings reload", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const codex = ProviderInstanceId.make("codex");
      const legacy = {
        favorites: [{ provider: codex, model: "starred" }],
        providerModelPreferences: {
          [codex]: { hiddenModels: ["other"], modelOrder: [], favoritesFirst: true },
        },
      };
      yield* settings.updateSettings({ migrateModelPreferences: legacy });
      yield* settings.updateSettings({ favorites: [], providerModelPreferences: {} });
      const reloaded = yield* Layer.build(ServerSettingsLive);
      const saved = yield* ServerSettingsService.use((service) =>
        service.updateSettings({ migrateModelPreferences: legacy }),
      ).pipe(Effect.provideContext(reloaded));
      assert.deepEqual(saved.favorites, []);
      assert.deepEqual(saved.providerModelPreferences, {});
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/usr/local/bin/codex",
            homePath: "/Users/julius/.codex",
          },
          claudeAgent: {
            binaryPath: "/usr/local/bin/claude",
            customModels: ["claude-custom"],
          },
        },
        textGenerationModelSelection: {
          instanceId: "codex" as ProviderInstanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection!.model,
          options: [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: true },
          ],
        },
      });

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "/Users/julius/.codex",
        shadowHomePath: "",
        launchArgs: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/usr/local/bin/claude",
        homePath: "",
        customModels: ["claude-custom"],
        launchArgs: "",
        autoCompactWindow: "",
        idleCompaction: "default",
      });
      // Option selections are merged by id under the canonical array shape,
      // so reasoningEffort is preserved and fastMode is updated.
      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: "codex" as ProviderInstanceId,
        model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection!.model,
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "fastMode", value: false },
        ],
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("replaces text generation selection when provider or model changes", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: "codex" as ProviderInstanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection!.model,
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: "claudeAgent" as ProviderInstanceId,
          model: "claude-sonnet-4-5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: "claudeAgent" as ProviderInstanceId,
        model: "claude-sonnet-4-5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("clears stale text generation options when a full selection omits them", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: "codex" as ProviderInstanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection!.model,
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: "codex" as ProviderInstanceId,
          model: "gpt-5.4",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: "codex" as ProviderInstanceId,
        model: "gpt-5.4",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims provider path settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "  /opt/homebrew/bin/codex  ",
            homePath: "   ",
          },
          claudeAgent: {
            binaryPath: "  /opt/homebrew/bin/claude  ",
          },
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "",
        shadowHomePath: "",
        launchArgs: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/claude",
        homePath: "",
        customModels: [],
        launchArgs: "",
        autoCompactWindow: "",
        idleCompaction: "default",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("defaults blank binary paths to provider executables", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "   ",
          },
          claudeAgent: {
            binaryPath: "",
          },
        },
      });

      assert.equal(next.providers.codex.binaryPath, "codex");
      assert.equal(next.providers.claudeAgent.binaryPath, "claude");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("writes only non-default server settings to disk", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsService;
      const serverConfig = yield* ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
      });

      assert.equal(next.providers.codex.binaryPath, "/opt/homebrew/bin/codex");

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.deepEqual(JSON.parse(raw), {
        providerDisplayNamesMigrated: true,
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
          cursor: {
            enabled: false,
          },
          grok: {
            enabled: false,
          },
          opencode: {
            enabled: false,
          },
        },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "keeps Bitbucket tokens in the secret store and tells clients only that one is set",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverConfig = yield* ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;

        const saved = yield* serverSettings.updateSettings({
          bitbucket: { email: "me@example.com", accessToken: "bb-access", apiToken: "bb-api" },
        });
        assert.deepEqual(saved.bitbucket, {
          email: "me@example.com",
          accessToken: "bb-access",
          apiToken: "bb-api",
        });

        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.equal(raw.includes("bb-access"), false);
        assert.equal(raw.includes("bb-api"), false);
        assert.equal(raw.includes("me@example.com"), true);

        const forClient = redactServerSettingsForClient(saved).bitbucket;
        assert.equal(forClient.email, "me@example.com");
        assert.equal(forClient.accessToken.includes("bb-access"), false);
        assert.equal(forClient.apiToken.includes("bb-api"), false);
        assert.isAbove(forClient.accessToken.length, 0);
        assert.isAbove(forClient.apiToken.length, 0);

        const cleared = yield* serverSettings.updateSettings({ bitbucket: { accessToken: "" } });
        assert.equal(cleared.bitbucket.accessToken, "");
        assert.equal(cleared.bitbucket.apiToken, "bb-api");
        assert.isTrue(Option.isNone(yield* secrets.get("bitbucket-access-token")));

        // Updating and clearing email independently preserves the stored API token secret.
        const emailUpdated = yield* serverSettings.updateSettings({
          bitbucket: { email: "  updated@example.com  " },
        });
        assert.equal(emailUpdated.bitbucket.email, "updated@example.com");
        assert.equal(emailUpdated.bitbucket.apiToken, "bb-api");

        const emailCleared = yield* serverSettings.updateSettings({ bitbucket: { email: "" } });
        assert.equal(emailCleared.bitbucket.email, "");
        assert.equal(emailCleared.bitbucket.apiToken, "bb-api");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "rejects invalid or header-unsafe Bitbucket email patches without overwriting existing settings",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsService;

        yield* serverSettings.updateSettings({
          bitbucket: { email: "me@example.com", apiToken: "bb-api" },
        });

        for (const badEmail of [
          "not-an-email",
          "mü@example.com",
          "a b@example.com",
          "a\nb@x.com",
        ]) {
          const exit = yield* Effect.exit(
            serverSettings.updateSettings({ bitbucket: { email: badEmail } }),
          );
          assert.isTrue(Exit.isFailure(exit));
        }

        const current = yield* serverSettings.getSettings;
        assert.equal(current.bitbucket.email, "me@example.com");
        assert.equal(current.bitbucket.apiToken, "bb-api");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("loads an older GitCafe settings file with only the original token", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* service.getSettings;
      yield* fs.writeFileString(settingsPath, '{"gitcafe":{"token":"old-cafe-token"}}');

      const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
      const settings = yield* ServerSettingsService.use((current) => current.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.deepEqual(settings.gitcafe, { token: "old-cafe-token", stagingToken: "" });
      assert.deepEqual(settings.sourceControlHosts, DEFAULT_SERVER_SETTINGS.sourceControlHosts);
      assert.isTrue(Option.isSome(yield* secrets.get("gitcafe-token")));
      assert.notInclude(yield* fs.readFileString(settingsPath), "old-cafe-token");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "preserves the legacy GitCafe slot and stores, masks, and clears host tokens independently",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverConfig = yield* ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;

        const saved = yield* serverSettings.updateSettings({ gitcafe: { token: "cafe-secret" } });
        assert.equal(saved.gitcafe.token, "cafe-secret");
        assert.equal(saved.gitcafe.stagingToken, "");

        const configured = yield* serverSettings.updateSettings({
          gitcafe: { stagingToken: "staging-secret" },
        });
        assert.deepEqual(configured.gitcafe, {
          token: "cafe-secret",
          stagingToken: "staging-secret",
        });
        assert.isTrue(Option.isSome(yield* secrets.get("gitcafe-token")));
        assert.isTrue(Option.isSome(yield* secrets.get("gitcafe-staging-token")));

        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.isFalse(raw.includes("cafe-secret"));
        assert.isFalse(raw.includes("staging-secret"));
        const forClient = redactServerSettingsForClient(configured).gitcafe;
        assert.equal(forClient.token, SECRET_REDACTED);
        assert.equal(forClient.stagingToken, SECRET_REDACTED);

        // The marker keeps the saved token; an empty token removes it.
        const kept = yield* serverSettings.updateSettings({ gitcafe: forClient });
        assert.deepEqual(kept.gitcafe, configured.gitcafe);
        const cleared = yield* serverSettings.updateSettings({ gitcafe: { token: "" } });
        assert.deepEqual(cleared.gitcafe, { token: "", stagingToken: "staging-secret" });
        assert.isTrue(Option.isNone(yield* secrets.get("gitcafe-token")));
        assert.isTrue(Option.isSome(yield* secrets.get("gitcafe-staging-token")));
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("redacts and persists provider-scoped host tokens, including encoded references", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const { secretsDir, settingsPath } = yield* ServerConfig;
      const reference = encodeStoredReference({
        provider: SecretProviderId.make("team"),
        reference: "op://workspace/source/token",
      });
      const stored = yield* service.updateSettings({
        sourceControlHosts: {
          github: {
            hosts: { "Git.Example": { account: "work" } },
            tokens: { "Git.Example": "github-secret", "git.example:8443": "port-secret" },
          },
          "tanstack-source": { tokens: { "git.example": reference } },
        },
      });
      const client = redactServerSettingsForClient(stored).sourceControlHosts;
      assert.deepEqual(client, {
        github: {
          hosts: { "git.example": { account: "work" } },
          tokens: { "git.example": SECRET_REDACTED, "git.example:8443": SECRET_REDACTED },
        },
        "tanstack-source": { hosts: {}, tokens: { "git.example": SECRET_REDACTED } },
      });
      const raw = yield* fs.readFileString(settingsPath);
      assert.notInclude(raw, "github-secret");
      assert.notInclude(raw, "port-secret");
      assert.notInclude(raw, "op://workspace/source/token");
      assert.lengthOf(yield* fs.readDirectory(secretsDir), 3);

      const echoed = yield* service.updateSettings({ sourceControlHosts: client });
      assert.deepEqual(echoed.sourceControlHosts, stored.sourceControlHosts);
      yield* service.updateSettings({
        sourceControlHosts: { github: { tokens: { " Git.Example. ": null } } },
      });
      assert.lengthOf(yield* fs.readDirectory(secretsDir), 2);

      const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
      const settings = yield* ServerSettingsService.use((current) => current.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.deepEqual(settings.sourceControlHosts, {
        github: {
          hosts: { "git.example": { account: "work" } },
          tokens: { "git.example:8443": "port-secret" },
        },
        "tanstack-source": { hosts: {}, tokens: { "git.example": reference } },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("moves inline tokens to bounded secret slots when loading settings", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig;
      const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}:8443`;
      yield* service.getSettings;
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          sourceControlHosts: {
            github: { tokens: { [` ${host.toUpperCase()} `]: "inline-secret" } },
          },
        }),
      );

      const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
      const settings = yield* ServerSettingsService.use((current) => current.getSettings).pipe(
        Effect.provideContext(reloaded),
      );
      assert.deepEqual(settings.sourceControlHosts.github.tokens, { [host]: "inline-secret" });
      assert.notInclude(yield* fs.readFileString(settingsPath), "inline-secret");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});
