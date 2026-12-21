import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderId,
  type UsageLimitSourceConfig,
  UsageLimitSourceId,
  ServerSettingsPatch,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@tabs/contracts";
import { assert, it } from "@effect/vitest";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { Effect, Exit, FileSystem, Layer, Option, Schema, Stream } from "effect";
import * as PlatformError from "effect/PlatformError";
import { vi } from "vitest";
import { ServerConfig } from "./config";
import { providerAccountVersions } from "./provider/ProviderAccountEdit.ts";
import {
  redactServerSettingsForClient,
  SECRET_REDACTED,
  ServerSettingsLive,
  ServerSettingsService,
} from "./serverSettings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";

const keytarMock = vi.hoisted(() => ({
  deletePassword: vi.fn(async () => true),
  getPassword: vi.fn(async (): Promise<string | null> => null),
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
      assert.equal(settings.enableUsageAnalytics, raw !== "{ malformed");
      assert.equal(yield* fs.readFileString(config.settingsPath), raw);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves legacy model names only for the corresponding enabled-only default", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const customModels = ["lab", { slug: "gateway/team", name: "Studio" }];
      const legacy = { customModels, binaryPath: "/other" };
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          providers: { codex: legacy, claudeAgent: legacy, cursor: legacy },
          providerInstances: {
            codex: { driver: "codex", enabled: false },
            claudeAgent: { driver: "claudeAgent", enabled: true, config: {} },
            other: { driver: "codex", enabled: true },
            cursor: { driver: "codex", enabled: false },
          },
        }),
      );
      const service = yield* ServerSettingsService;
      const settings = yield* service.getSettings;
      const entry = (id: string) => settings.providerInstances[ProviderInstanceId.make(id)];
      assert.deepEqual(entry("codex"), {
        driver: ProviderDriverKind.make("codex"),
        enabled: false,
        config: { customModels },
      });
      assert.deepEqual(entry("claudeAgent")?.config, {});
      assert.isUndefined(entry("other")?.config);
      assert.isUndefined(entry("cursor")?.config);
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

// Adapted from T3 Code's settings regression tests. Copyright (c) 2026 T3 Tools Inc. MIT license.
it.layer(NodeServices.layer)("provider configuration credentials", (it) => {
  it.effect(
    "restores account, environment and quota secrets after a failed replace or delete",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let target: string | undefined;
        const failing = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            target === to
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                )
              : fs.rename(from, to),
        });
        yield* Effect.gen(function* () {
          const service = yield* ServerSettingsService;
          const id = ProviderInstanceId.make("write_failure");
          const quota = UsageLimitSourceId.make("quota");
          const source = {
            kind: "http",
            url: "https://quota.test",
            managementKey: "quota-kept",
            enabled: true,
          } as const;
          const account = (key: string) => ({
            driver: ProviderDriverKind.make("antigravity"),
            config: { apiKey: "config-" + key },
            environment: [{ name: "API_KEY", sensitive: true, value: "env-" + key }],
          });
          yield* service.updateProviderInstance(
            { operation: "create", instanceId: id, instance: account("kept") },
            { usageLimitSources: { [quota]: source } },
          );
          target = (yield* ServerConfig).settingsPath;
          for (const mutation of [
            { operation: "upsert", instanceId: id, instance: account("new") },
            { operation: "remove", instanceId: id },
          ] as const) {
            const result = yield* service
              .updateProviderInstance(mutation, {
                usageLimitSources: {
                  [quota]:
                    mutation.operation === "remove"
                      ? null
                      : { ...source, managementKey: "quota-new" },
                },
              })
              .pipe(Effect.result);
            assert.equal(result._tag, "Failure");
            const settings = yield* service.getSettings;
            assert.equal(settings.usageLimitSources[quota]?.managementKey, "quota-kept");
            const saved = settings.providerInstances[id];
            assert.deepEqual(saved?.config, { apiKey: "config-kept" });
            assert.equal(saved?.environment?.[0]?.value, "env-kept");
            assert.notInclude(yield* fs.readFileString(target), "-kept");
          }
        }).pipe(
          Effect.provide(
            makeServerSettingsLayer().pipe(
              Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, failing)),
            ),
          ),
        );
      }),
  );

  it.effect.each([
    ["preserves", true, "", "last-inline-test-token"],
    ["replaces", false, "replacement-test-token", "replacement-test-token"],
    ["clears", false, "", ""],
  ] as const)(
    "%s the effective inline secret when environment names repeat",
    ([, redacted, value, expected]) =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const instanceId = ProviderInstanceId.make("personal");
        const variable = (value: string) => ({ name: "API_TOKEN", sensitive: true, value });
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            providerInstances: {
              personal: {
                driver: "codex",
                environment: [variable("first-test-token"), variable("last-inline-test-token")],
                config: {},
              },
            },
          }),
        );
        const view = redactServerSettingsForClient(yield* service.getSettings).providerInstances[
          instanceId
        ]!;
        const next = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            ...view,
            displayName: "Renamed",
            environment: redacted ? view.environment! : [variable(value)],
          },
        });
        assert.equal(next.providerInstances[instanceId]?.environment?.[0]?.value, expected);
        assert.notInclude(yield* fs.readFileString(settingsPath), "-test-token");
        const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
        const after = yield* ServerSettingsService.use((s) => s.getSettings).pipe(
          Effect.provideContext(reloaded),
        );
        assert.equal(after.providerInstances[instanceId]?.environment?.[0]?.value, expected);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("only returns public reference fields from generic configuration", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const instanceId = ProviderInstanceId.make("lab");
      const reference = { provider: SecretProviderId.make("vault"), reference: "op://v/i/f" };
      for (const [input, expected] of [
        [{ ...reference, password: "never-show" }, reference],
        [{ literal: "never-show" }, ""],
      ] as const) {
        const next = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: { driver: ProviderDriverKind.make("droid"), config: { apiKey: input } },
        });
        assert.deepEqual(
          redactServerSettingsForClient(next).providerInstances[instanceId]?.config,
          { apiKey: expected },
        );
        const fs = yield* FileSystem.FileSystem;
        assert.notInclude(
          yield* fs.readFileString((yield* ServerConfig).settingsPath),
          "never-show",
        );
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect(
    "isolates the default and named accounts, keeping the key out of files and client snapshots",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath, secretsDir } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ProviderInstanceId.make("antigravity");
        const work = ProviderInstanceId.make("work");
        const driver = ProviderDriverKind.make("antigravity");
        const initial = yield* service.updateSettings({
          providers: {
            antigravity: { apiKey: "default-token" },
            copilot: { token: "github-token", byokApiKey: "byok-token" },
            droid: { apiKey: "factory-token" },
            kilo: { serverPassword: "kilo-token" },
            openrouter: { apiKey: "router-token" },
            opencode: { serverPassword: "server-token" },
          },
          providerInstances: {
            [id]: { driver, config: { apiKey: "explicit-token" } },
            [work]: { driver, config: { apiKey: "work-token", future: 42 } },
          },
        });
        const client = redactServerSettingsForClient(initial);
        const raw = yield* fs.readFileString(settingsPath);
        for (const secret of [
          "default",
          "github",
          "byok",
          "factory",
          "kilo",
          "router",
          "server",
          "explicit",
          "work",
        ]) {
          assert.include(JSON.stringify(initial), secret + "-token");
          assert.notInclude(JSON.stringify(client), secret + "-token");
          assert.notInclude(raw, secret + "-token");
        }
        assert.equal(client.providers.antigravity.apiKey, SECRET_REDACTED);
        assert.deepEqual(client.providerInstances[work]?.config, {
          apiKey: SECRET_REDACTED,
          future: 42,
        });
        const renamed = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: work,
          instance: { ...client.providerInstances[work]!, displayName: "Studio" },
        });
        assert.deepEqual(renamed.providerInstances[work]?.config, {
          apiKey: "work-token",
          future: 42,
        });
        const previous = yield* fs.readDirectory(secretsDir);
        const reference = { provider: SecretProviderId.make("work"), reference: "op://V/I/F" };
        const linked = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: work,
          instance: { driver, config: { apiKey: reference } },
        });
        assert.deepEqual(redactServerSettingsForClient(linked).providerInstances[work]?.config, {
          apiKey: reference,
        });
        assert.lengthOf(yield* fs.readDirectory(secretsDir), previous.length - 1);
        yield* service.updateProviderInstance({ operation: "remove", instanceId: id });
        assert.lengthOf(yield* fs.readDirectory(secretsDir), previous.length - 2);
        const after = yield* service.getSettings;
        assert.equal(after.providers.antigravity.apiKey, "default-token");
        assert.deepEqual(after.providerInstances[work]?.config, { apiKey: reference });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "migrates literal credentials from a trusted file, keeps a masked echo and clears it explicitly",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const id = ProviderInstanceId.make("lab");
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({
            projectSettingsFolded: true,
            providers: { openrouter: { apiKey: "first-literal" } },
            providerInstances: {
              lab: { driver: "droid", config: { apiKey: "second-literal", extra: "retained" } },
            },
          }),
        );
        const loaded = yield* service.getSettings;
        assert.equal(loaded.providers.openrouter.apiKey, "first-literal");
        assert.deepEqual(loaded.providerInstances[id]?.config, {
          apiKey: "second-literal",
          extra: "retained",
        });
        assert.notInclude(yield* fs.readFileString(settingsPath), "-literal");
        const echoed = yield* service.updateSettings({
          providers: { openrouter: { apiKey: SECRET_REDACTED } },
          providerInstances: redactServerSettingsForClient(loaded).providerInstances,
        });
        assert.equal(echoed.providers.openrouter.apiKey, "first-literal");
        assert.deepEqual(echoed.providerInstances[id]?.config, {
          apiKey: "second-literal",
          extra: "retained",
        });
        const cleared = yield* service.updateSettings({
          providers: { openrouter: { apiKey: "" } },
        });
        assert.equal(cleared.providers.openrouter.apiKey, "");
        const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
        const after = yield* ServerSettingsService.use((s) => s.getSettings).pipe(
          Effect.provideContext(reloaded),
        );
        assert.deepEqual(after.providerInstances[id]?.config, {
          apiKey: "second-literal",
          extra: "retained",
        });
        assert.equal(after.providers.openrouter.apiKey, "");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "does not transfer a retained credential, reference, quota key or generator key to a different destination",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const url = "https://one.test/api",
          changed = "https://two.test/api";
        const hub = UsageLimitSourceId.make("hub"),
          id = ProviderInstanceId.make("studio");
        const ref = { provider: SecretProviderId.make("main"), reference: "op://v/i/f" };
        const driver = ProviderDriverKind.make("openrouter");
        const generator = {
          kind: "anthropic" as const,
          baseUrl: url,
          enabled: true,
          apiKey: "text-token",
        };
        const initial = yield* service.updateSettings({
          providers: { opencode: { serverUrl: url, serverPassword: "first-token" } },
          providerInstances: { [id]: { driver, config: { apiKey: ref, baseUrl: url } } },
          usageLimitSources: {
            [hub]: { kind: "cliproxy", url, managementKey: "hub-token", enabled: true },
          },
          textGenerators: { [id]: generator },
        });
        const echo = redactServerSettingsForClient(initial);
        const same = yield* service.updateSettings({
          providers: { opencode: { serverUrl: "https://ONE.test:443/api/" } },
          textGenerators: { [id]: { ...echo.textGenerators[id]!, baseUrl: url + "/" } },
          usageLimitSources: { [hub]: { ...echo.usageLimitSources[hub]!, url: url + "/" } },
        });
        assert.equal(same.providers.opencode.serverPassword, "first-token");
        assert.equal(same.textGenerators[id]?.apiKey, "text-token");
        assert.equal(same.usageLimitSources[hub]?.managementKey, "hub-token");
        const moved = yield* service.updateSettings({
          providers: { opencode: { serverUrl: changed } },
          providerInstances: { [id]: { driver, config: { apiKey: ref, baseUrl: changed } } },
          usageLimitSources: { [hub]: { ...echo.usageLimitSources[hub]!, url: changed } },
          textGenerators: { [id]: { ...echo.textGenerators[id]!, baseUrl: changed } },
        });
        assert.equal(moved.providers.opencode.serverPassword, "");
        assert.deepEqual(moved.providerInstances[id]?.config, { apiKey: "", baseUrl: changed });
        assert.equal(moved.usageLimitSources[hub]?.managementKey, "");
        assert.equal(moved.textGenerators[id]?.apiKey, "");
        const replaced = yield* service.updateSettings({
          providers: { opencode: { serverUrl: url, serverPassword: "new-token" } },
        });
        assert.equal(replaced.providers.opencode.serverPassword, "new-token");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "only consults a legacy default credential for that enabled default and respects a clear",
    () =>
      Effect.gen(function* () {
        keytarMock.getPassword.mockResolvedValue("legacy-key");
        const service = yield* ServerSettingsService;
        const id = ProviderInstanceId.make("studio");
        const named = yield* service.updateProviderInstance({
          operation: "create",
          instanceId: id,
          instance: { driver: ProviderDriverKind.make("droid"), enabled: true, config: {} },
        });
        assert.deepEqual(named.providerInstances[id]?.config, {});
        const loaded = yield* service.updateSettings({ providers: { droid: { enabled: true } } });
        assert.equal(loaded.providers.droid.apiKey, "legacy-key");
        const cleared = yield* service.updateSettings({ providers: { droid: { apiKey: "" } } });
        assert.equal(cleared.providers.droid.apiKey, "");
        const changed = yield* service.updateSettings({
          providers: { openrouter: { enabled: true, baseUrl: "https://different.test/v1" } },
        });
        assert.equal(changed.providers.openrouter.apiKey, "");
        assert.equal(changed.providers.droid.apiKey, "");
        const restored = yield* service.updateSettings({
          providers: { openrouter: { baseUrl: "https://openrouter.ai/api/v1" } },
        });
        assert.equal(restored.providers.openrouter.apiKey, "");
      }).pipe(
        Effect.ensuring(Effect.sync(() => keytarMock.getPassword.mockResolvedValue(null))),
        Effect.provide(makeServerSettingsLayer()),
      ),
  );
});

it.layer(NodeServices.layer)("usage limit source credentials", (it) => {
  const hub = UsageLimitSourceId.make("hub");
  const quota = UsageLimitSourceId.make("quota");
  const url = "https://quota.test/usage?team=a";
  const source = { kind: "http", url, enabled: true, managementKey: "quota-fixture" } as const;
  const provider = SecretProviderId.make("work");
  const reference = { provider, reference: "op://Private/Quota/key" };
  const reload = Effect.gen(function* () {
    const reloaded = yield* Layer.build(Layer.fresh(ServerSettingsLive));
    return yield* ServerSettingsService.use((service) => service.getSettings).pipe(
      Effect.provideContext(reloaded),
    );
  });

  it.effect("checks new or changed source URLs without discarding unrelated legacy settings", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const legacy = { ...source, kind: "cliproxy", url: "legacy-hub", managementKey: "" } as const;
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({ usageLimitSources: { [hub]: legacy } }),
      );
      const initial = yield* service.updateSettings({ usageLimitSources: { [quota]: source } });
      assert.deepEqual(initial.usageLimitSources[hub], legacy);
      for (const invalid of [
        { ...source, url: "ftp://example.test" },
        { ...source, url: "https://user:password@example.test" },
        { ...source, url: "https://example.test?access_token=private-fixture" },
        { ...source, kind: "cliproxy" as const, url: "https://user:password@example.test" },
      ]) {
        const error = yield* service
          .updateSettings({ usageLimitSources: { [quota]: invalid } })
          .pipe(Effect.flip);
        assert.equal(error.operation, "normalize");
        assert.notInclude(JSON.stringify(error), invalid.url);
      }
      assert.deepEqual((yield* reload).usageLimitSources, initial.usageLimitSources);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "never replaces a current key with a duplicate legacy slot or rewrites an unchanged file",
    () =>
      Effect.gen(function* () {
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const legacyName = "usage-limit-source-aHVi";
        const raw = JSON.stringify({
          usageLimitSources: {
            [hub]: { kind: "cliproxy", url: "https://hub.test", managementKey: SECRET_REDACTED },
          },
        });
        yield* fs.writeFileString(settingsPath, raw);
        for (const value of ["current-fixture", "stale-fixture"]) {
          yield* secrets.set(legacyName, new TextEncoder().encode(value));
          assert.equal((yield* reload).usageLimitSources[hub]?.managementKey, "current-fixture");
          assert.isTrue(Option.isNone(yield* secrets.get(legacyName)));
          assert.equal(yield* fs.readFileString(settingsPath), raw);
        }
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps legacy CLIProxy keys and moves inline keys out of the settings file", () =>
    Effect.gen(function* () {
      const { settingsPath } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const service = yield* ServerSettingsService;
      yield* secrets.set("usage-limit-source-aHVi", new TextEncoder().encode("legacy-fixture"));
      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({
          usageLimitSources: {
            [hub]: { kind: "cliproxy", url: "https://hub.test", managementKey: SECRET_REDACTED },
            [quota]: source,
          },
        }),
      );
      const loaded = yield* service.getSettings;
      assert.equal(loaded.usageLimitSources[hub]?.managementKey, "legacy-fixture");
      assert.deepEqual(loaded.usageLimitSources[quota], source);
      assert.notInclude(yield* fs.readFileString(settingsPath), "-fixture");
      const client = redactServerSettingsForClient(loaded);
      assert.notInclude(JSON.stringify(client), "-fixture");
      assert.equal(client.usageLimitSources[quota]?.managementKey, SECRET_REDACTED);
      yield* service.updateSettings({ continueThreadsAfterServerUpdate: false });
      yield* service.updateSettings({
        usageLimitSources: { [hub]: client.usageLimitSources[hub]! },
      });
      assert.deepEqual((yield* reload).usageLimitSources, loaded.usageLimitSources);
      const raw = yield* fs.readFileString(settingsPath);
      yield* fs.writeFileString(
        settingsPath,
        raw.replace("hub.test", "other.test").replace("team=a", "team=b"),
      );
      const edited = yield* reload;
      assert.equal(edited.usageLimitSources[hub]?.managementKey, "");
      assert.equal(edited.usageLimitSources[quota]?.managementKey, SECRET_REDACTED);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "distinguishes a missing or empty saved HTTP token from an intentionally public source",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { secretsDir } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const save = (managementKey: string) =>
          service.updateSettings({ usageLimitSources: { [quota]: { ...source, managementKey } } });
        yield* save(source.managementKey);
        const [filename] = yield* fs.readDirectory(secretsDir);
        const name = filename!.replace(/\.bin$/, "");
        yield* secrets.remove(name);
        assert.equal((yield* reload).usageLimitSources[quota]?.managementKey, SECRET_REDACTED);
        yield* secrets.set(name, new Uint8Array());
        assert.equal(
          (yield* save(SECRET_REDACTED)).usageLimitSources[quota]?.managementKey,
          SECRET_REDACTED,
        );
        yield* save("");
        assert.deepEqual((yield* reload).usageLimitSources[quota], {
          ...source,
          managementKey: "",
        });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "rolls back legacy and inline quota migrations when saving the settings file fails",
    () =>
      Effect.gen(function* () {
        const { settingsPath, secretsDir } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const legacyName = "usage-limit-source-aHVi";
        const legacy = new TextEncoder().encode("legacy-fixture");
        const raw = JSON.stringify({
          usageLimitSources: {
            [hub]: { kind: "cliproxy", url: "https://hub.test", managementKey: SECRET_REDACTED },
            [quota]: source,
          },
        });
        yield* secrets.set(legacyName, legacy);
        yield* fs.writeFileString(settingsPath, raw);
        const failing = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            to === settingsPath
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                  }),
                )
              : fs.rename(from, to),
        });
        const error = yield* reload.pipe(
          Effect.provideService(FileSystem.FileSystem, failing),
          Effect.flip,
        );
        assert.equal(error.operation, "write-file");
        assert.equal(yield* fs.readFileString(settingsPath), raw);
        assert.deepEqual(yield* fs.readDirectory(secretsDir), [legacyName + ".bin"]);
        assert.deepEqual(Option.getOrThrow(yield* secrets.get(legacyName)), legacy);
        const recovered = yield* reload;
        assert.equal(recovered.usageLimitSources[hub]?.managementKey, "legacy-fixture");
        assert.deepEqual(recovered.usageLimitSources[quota], source);
        assert.isTrue(Option.isNone(yield* secrets.get(legacyName)));
        assert.notInclude(yield* fs.readFileString(settingsPath), "-fixture");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "keeps a migrated key when a management panel URL becomes its equivalent hub base",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const { settingsPath } = yield* ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const panel = {
          ...source,
          kind: "cliproxy",
          url: "https://hub.test/team/management.html#/usage",
        } as const;
        yield* fs.writeFileString(
          settingsPath,
          JSON.stringify({ usageLimitSources: { [hub]: panel } }),
        );
        const echo = redactServerSettingsForClient(yield* service.getSettings).usageLimitSources[
          hub
        ]!;
        const save = (url: string) =>
          service.updateSettings({ usageLimitSources: { [hub]: { ...echo, url } } });
        const normalized = yield* save("https://HUB.test:443/team/v0/management/");
        assert.equal(normalized.usageLimitSources[hub]?.url, "https://hub.test/team");
        assert.equal(normalized.usageLimitSources[hub]?.managementKey, panel.managementKey);
        const moved = yield* save("https://hub.test/different");
        assert.equal(moved.usageLimitSources[hub]?.managementKey, "");
        assert.equal((yield* reload).usageLimitSources[hub]?.managementKey, "");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("rotates, replaces and deletes quota keys without reviving an old slot", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const { settingsPath, secretsDir } = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const save = (managementKey: string | typeof reference) =>
        service.updateSettings({ usageLimitSources: { [quota]: { ...source, managementKey } } });
      yield* save(source.managementKey);
      yield* save("rotated-fixture");
      assert.equal(
        (yield* save(SECRET_REDACTED)).usageLimitSources[quota]?.managementKey,
        "rotated-fixture",
      );
      assert.notInclude(yield* fs.readFileString(settingsPath), "-fixture");
      const linked = yield* save(reference);
      assert.deepEqual(
        redactServerSettingsForClient(linked).usageLimitSources[quota]?.managementKey,
        reference,
      );
      assert.isEmpty(yield* fs.readDirectory(secretsDir));
      yield* save(SECRET_REDACTED);
      yield* service.updateSettings({ continueThreadsAfterServerUpdate: false });
      assert.deepEqual((yield* reload).usageLimitSources[quota]?.managementKey, reference);
      yield* save("next-fixture");
      assert.equal((yield* save("")).usageLimitSources[quota]?.managementKey, "");
      assert.isEmpty(yield* fs.readDirectory(secretsDir));
      yield* save("final-fixture");
      yield* service.updateSettings({ usageLimitSources: { [quota]: null } });
      assert.isEmpty((yield* reload).usageLimitSources);
      assert.isEmpty(yield* fs.readDirectory(secretsDir));
      assert.equal((yield* save(SECRET_REDACTED)).usageLimitSources[quota]?.managementKey, "");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("binds both saved keys and references to the source kind and full HTTP endpoint", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const { secretsDir } = yield* ServerConfig;
      const save = (entry: UsageLimitSourceConfig) =>
        service.updateSettings({ usageLimitSources: { [quota]: entry } });
      for (const key of [source.managementKey, reference]) {
        for (const changed of [
          { kind: "cliproxy" as const },
          { url: "https://quota.test/usage?team=b" },
          { url: "https://quota.test/usage/?team=a" },
          { url: "https://other.test/usage?team=a" },
        ]) {
          const initial = yield* save({ ...source, managementKey: key });
          const echo = redactServerSettingsForClient(initial).usageLimitSources[quota]!;
          const same = yield* save({ ...echo, url: "https://QUOTA.test:443/usage?team=a" });
          assert.deepEqual(same.usageLimitSources[quota]?.managementKey, key);
          const moved = yield* save({ ...echo, ...changed });
          assert.equal(moved.usageLimitSources[quota]?.managementKey, "");
          if (moved.usageLimitSources[quota]?.kind === "http")
            assert.isFalse(moved.usageLimitSources[quota]?.enabled);
          assert.isEmpty(yield* fs.readDirectory(secretsDir));
        }
      }
      yield* save({ ...source, managementKey: reference });
      const moved = yield* save({ ...source, kind: "cliproxy", managementKey: SECRET_REDACTED });
      assert.equal(moved.usageLimitSources[quota]?.managementKey, "");
      yield* save({ ...source, managementKey: reference });
      const replacement = { ...reference, reference: "op://Private/Other/key" };
      const changed = yield* save({ ...source, kind: "cliproxy", managementKey: replacement });
      assert.deepEqual(changed.usageLimitSources[quota]?.managementKey, replacement);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("unsets references to a deleted provider even when a client echoes a marker", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      yield* service.updateSettings(
        Schema.decodeUnknownSync(ServerSettingsPatch)({
          secretProviders: {
            [provider]: { kind: "one_password", label: "Work", config: { account: "work" } },
          },
          usageLimitSources: {
            [hub]: { ...source, kind: "cliproxy", managementKey: reference },
            [quota]: { ...source, managementKey: reference },
          },
        }),
      );
      yield* service.updateSettings({
        secretProviders: { [provider]: null },
        usageLimitSources: { [quota]: { ...source, managementKey: SECRET_REDACTED } },
      });
      const after = yield* reload;
      assert.equal(after.usageLimitSources[quota]?.managementKey, "");
      assert.isFalse(after.usageLimitSources[quota]?.enabled);
      assert.equal(after.usageLimitSources[hub]?.managementKey, "");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("does not pair an earlier destination with a later key for a slow subscriber", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const changes = yield* service.subscribeChanges;
      yield* service.updateSettings({ usageLimitSources: { [quota]: source } });
      yield* service.updateSettings({
        usageLimitSources: {
          [quota]: { ...source, url: "https://other.test", managementKey: "replacement-fixture" },
        },
      });
      const first = Option.getOrThrow(yield* Stream.runHead(changes));
      assert.deepEqual(first.usageLimitSources[quota], source);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});

it.layer(NodeServices.layer)("editing one provider account", (it) => {
  const id = ProviderInstanceId.make("work");
  const driver = ProviderDriverKind.make("droid");
  const base = { operation: "edit", instanceId: id, target: "instance", driver } as const;

  it.effect(
    "keeps unrelated writes and future fields while checking the account under the lock",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const initial = yield* service.updateProviderInstance({
          operation: "create",
          instanceId: id,
          instance: {
            driver,
            displayName: "Work",
            accentColor: "#aaaaaa",
            config: { future: true, apiKey: "one", enabled: false, binaryPath: "/old" },
            environment: [{ name: "USER_TOKEN", value: "hidden", sensitive: true }],
          },
        });
        const version = providerAccountVersions(initial)[id]!;
        const unrelated = yield* service.updateSettings({
          providers: { codex: { homePath: "/codex" } },
        });
        assert.equal(providerAccountVersions(unrelated)[id], version);
        const updated = yield* service.updateProviderInstance({
          ...base,
          version,
          changes: {
            displayName: "Team",
            accentColor: null,
            config: { binaryPath: "/new" },
            enabled: true,
          },
        });
        const entry = updated.providerInstances[id]!;
        assert.deepEqual(entry.config, { future: true, apiKey: "one", binaryPath: "/new" });
        assert.equal(entry.displayName, "Team");
        assert.isUndefined(entry.accentColor);
        assert.isTrue(entry.enabled);
        assert.equal(entry.environment?.[0]?.value, "hidden");
        assert.equal(updated.providers.codex.homePath, "/codex");
        const refreshed = providerAccountVersions(updated)[id]!;
        const saved = yield* service.updateProviderInstance({
          ...base,
          version: refreshed,
          changes: { config: { apiKey: "two" } },
        });
        assert.notEqual(refreshed, providerAccountVersions(saved)[id]);
        assert.deepEqual(
          redactServerSettingsForClient(updated),
          redactServerSettingsForClient(saved),
        );
        for (const mutation of [
          { ...base, version: refreshed, changes: { config: { apiKey: "" } } },
          { operation: "removeIfUnchanged", instanceId: id, driver, version: refreshed },
          {
            ...base,
            version: providerAccountVersions(saved)[id]!,
            driver: ProviderDriverKind.make("codex"),
            changes: { displayName: "Other" },
          },
        ] as const) {
          const error = yield* service.updateProviderInstance(mutation).pipe(Effect.flip);
          assert.equal(error.operation, "edit-provider-instance");
        }
        const after = yield* service.getSettings;
        assert.deepEqual(after.providerInstances[id]?.config, {
          future: true,
          apiKey: "two",
          binaryPath: "/new",
        });
        const removed = yield* service.updateProviderInstance({
          operation: "removeIfUnchanged",
          instanceId: id,
          driver,
          version: providerAccountVersions(saved)[id]!,
        });
        assert.isUndefined(removed.providerInstances[id]);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "admits only one concurrent writer and rejects invalid fields, masks and mixed patches",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsService;
        const initial = yield* service.updateProviderInstance({
          operation: "create",
          instanceId: id,
          instance: { driver, config: { future: true } },
        });
        const version = providerAccountVersions(initial)[id]!;
        for (const changes of [
          { config: { future: false } },
          { config: { constructor: "x" } },
          { config: { apiKey: SECRET_REDACTED } },
          { config: { binaryPath: ["bad"] } },
          { environment: [{ name: "RENAMED", value: "", sensitive: true, valueRedacted: true }] },
          { environment: [1, 2].map(() => ({ name: "SAME", value: "", sensitive: true })) },
        ]) {
          const result = yield* service
            .updateProviderInstance({ ...base, version, changes })
            .pipe(Effect.flip);
          assert.equal(result.operation, "edit-provider-instance");
        }
        const mixed = yield* service
          .updateProviderInstance(
            { ...base, version, changes: { displayName: "Invalid" } },
            { providerInstances: {} },
          )
          .pipe(Effect.flip);
        assert.equal(mixed.operation, "edit-provider-instance");
        const results = yield* Effect.all(
          ["One", "Two"].map((displayName) =>
            service
              .updateProviderInstance({ ...base, version, changes: { displayName } })
              .pipe(Effect.result),
          ),
          { concurrency: "unbounded" },
        );
        assert.equal(results.filter((result) => result._tag === "Success").length, 1);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("updates a built-in in place and never mistakes an explicit override for it", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const instanceId = ProviderInstanceId.make("droid");
      const initial = yield* service.getSettings;
      const defaults = { ...base, instanceId, target: "default" } as const;
      const changed = yield* service.updateProviderInstance({
        ...defaults,
        version: providerAccountVersions(initial)[instanceId]!,
        changes: { config: { apiKey: "one", binaryPath: "/new" } },
      });
      assert.equal(changed.providers.droid.apiKey, "one");
      assert.isUndefined(changed.providerInstances[instanceId]);
      const reset = yield* service.updateProviderInstance({
        ...defaults,
        version: providerAccountVersions(changed)[instanceId]!,
        changes: { config: { apiKey: null, binaryPath: null } },
      });
      assert.equal(reset.providers.droid.apiKey, "");
      assert.equal(
        reset.providers.droid.binaryPath,
        DEFAULT_SERVER_SETTINGS.providers.droid.binaryPath,
      );
      const override = yield* service.updateProviderInstance({
        operation: "create",
        instanceId,
        instance: { driver, config: { apiKey: "other" } },
      });
      const version = providerAccountVersions(override)[instanceId]!;
      yield* service
        .updateProviderInstance({ ...defaults, version, changes: { enabled: true } })
        .pipe(Effect.flip);
      yield* service
        .updateProviderInstance({ operation: "removeIfUnchanged", instanceId, driver, version })
        .pipe(Effect.flip);
      const after = yield* service.updateProviderInstance({
        ...base,
        instanceId,
        version,
        changes: { displayName: "New" },
      });
      assert.deepEqual(after.providerInstances[instanceId]?.config, { apiKey: "other" });
      assert.equal(after.providers.droid.apiKey, "");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});

it.layer(NodeServices.layer)("provider account identifiers", (it) => {
  it.effect("allows prototype-like slugs without treating inherited members as accounts", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsService;
      const driver = ProviderDriverKind.make("codex");
      for (const text of ["constructor", "toString", "valueOf"]) {
        const instanceId = ProviderInstanceId.make(text);
        const added = yield* service.updateProviderInstance({
          operation: "create",
          instanceId,
          instance: { driver, enabled: false },
        });
        const version = providerAccountVersions(added)[instanceId]!;
        assert.isString(version);
        const edited = yield* service.updateProviderInstance({
          operation: "edit",
          target: "instance",
          instanceId,
          driver,
          version,
          changes: { displayName: "Studio" },
        });
        assert.equal(edited.providerInstances[instanceId]?.displayName, "Studio");
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});
