/**
 * ServerSettings - Server-authoritative settings service.
 *
 * Owns persistence, validation, and change notification of settings that affect
 * server-side behavior (binary paths, streaming mode, env mode, custom models,
 * text generation model selection).
 *
 * Follows the same pattern as `keybindings.ts`: JSON file + Cache + PubSub +
 * Semaphore + FileSystem.watch for concurrency and external edit detection.
 *
 * @module ServerSettings
 */
import { createHash } from "node:crypto";
import { secretProviderDefinitions } from "./secrets/secretProviderDefinitions.ts";
import {
  CLOUD_SPEECH_CREDENTIAL_STORED,
  PROVIDER_SECRET_REDACTED,
  normalizeCredentialAddress as credentialAddress,
  type CloudSpeechKeyInput,
  type CloudSpeechProvider,
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  isSecretReference,
  withIdleCompaction,
  ModelSelection,
  ProjectId,
  ProjectScript,
  ProjectSettingsOverrides,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type TextGeneratorConfig,
  type UsageLimitSourceConfig,
  type UsageLimitSourceId,
  type ProviderInstanceMutation,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  ResponseStreamingMode,
  ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  SOURCE_CONTROL_HOST_PROVIDERS,
  textGeneratorForSelection,
} from "@tabs/contracts";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { writeFileStringAtomically } from "./atomicWrite.ts";
import { resolveSymlinkTarget } from "@tabs/shared/symlink";
import * as ServerConfig from "./config.ts";
import { type DeepPartial, deepMerge } from "@tabs/shared/Struct";
import { fromJsonStringPretty, fromLenientJson } from "@tabs/shared/schemaJson";
import {
  applyServerSettingsPatch,
  deriveLegacyProjectOverrides,
  isModelSelectionProviderEnabled,
} from "@tabs/shared/serverSettings";
import { validateBitbucketAccountEmail } from "@tabs/shared/sourceControl";
import { normalizeHttpQuotaEndpoint, normalizeHubEndpoint } from "@tabs/shared/usageLimits";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import {
  credentialReads,
  planProviderCredentials,
  redactProviderConfig,
  withProviderCredentials,
} from "./provider/ProviderConfigSecrets.ts";
import {
  applyCheckedAccountChange,
  checkedAccountMutation,
  defaultAccountPatch,
} from "./provider/ProviderAccountEdit.ts";
import type { ProviderSecretName } from "./provider/ProviderSecretStore.ts";
import { ManagedPolicy } from "./policy/ManagedPolicy.ts";
import { disallowedDriverReason, disallowedSelectionReason } from "./policy/managedProviders.ts";
import { applyManagedProviderLaunchSettings } from "./policy/runtimeModeLimit.ts";

export { resolveSourceControlWriterModelSelection } from "@tabs/shared/serverSettings";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);
const encodeServerSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(ServerSettings));
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Fold the legacy in-config `enabled` flag into the envelope-level
 * `ProviderInstanceConfig.enabled` and strip it from the config blob, so
 * explicit provider instances carry exactly one enabled flag. Old settings
 * files can hold both flags with conflicting values; an explicit false on
 * either side wins so a user's disable is never silently undone. Runs on
 * every load and update — the file converges on the next write.
 */
const foldProviderInstanceEnabledFlags = (settings: ServerSettings): ServerSettings => {
  let changed = false;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    const config = instance.config;
    // Older builds saved an enabled-only default while its models stayed in
    // providers. Never inherit launch paths or credentials into an overlay.
    if (
      config === undefined &&
      instanceId === instance.driver &&
      Object.hasOwn(settings.providers, instanceId)
    ) {
      const legacy = settings.providers[instanceId as keyof ServerSettings["providers"]];
      if (legacy.customModels.length > 0) {
        providerInstances[instanceId] = {
          ...instance,
          config: { customModels: legacy.customModels },
        };
        changed = true;
        continue;
      }
    }
    // Only fold boolean flags: a malformed `enabled` (e.g. `"false"`) must
    // stay in the blob so driver schema validation flags it instead of the
    // fold silently repairing the config.
    if (
      config === null ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      typeof (config as { readonly enabled?: unknown }).enabled !== "boolean"
    ) {
      providerInstances[instanceId] = instance;
      continue;
    }
    const { enabled: configEnabled, ...restConfig } = config as Record<string, unknown> & {
      readonly enabled: boolean;
    };
    const resolved =
      instance.enabled === false || configEnabled === false
        ? false
        : (instance.enabled ?? configEnabled);
    changed = true;
    providerInstances[instanceId] = {
      ...instance,
      enabled: resolved,
      config: restConfig,
    } satisfies ProviderInstanceConfig;
  }
  if (!changed) {
    return settings;
  }
  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
  };
};

// The two legacy defaults shipped with a literal name. Let them follow the driver's
// label again, without changing named accounts or overriding a later explicit edit.
// Like enabled flags, the marker is persisted with the next settings write.
function migrateProviderDisplayNames(settings: ServerSettings): ServerSettings {
  if (settings.providerDisplayNamesMigrated) return settings;
  const providerInstances = { ...settings.providerInstances };
  for (const [driver, label] of [
    ["cursor", "Cursor"],
    ["grok", "Grok"],
  ] as const) {
    const id = ProviderInstanceId.make(driver);
    const instance = providerInstances[id];
    if (instance?.driver !== driver || instance.displayName !== label) continue;
    const { displayName: _legacyName, ...rest } = instance;
    providerInstances[id] = rest;
  }
  return { ...settings, providerInstances, providerDisplayNamesMigrated: true };
}

const normalizeIdleCompaction = (settings: ServerSettings): ServerSettings =>
  settings.idleCompaction !== undefined || settings.compactIdleThreads !== false
    ? withIdleCompaction(settings, globalIdleCompaction(settings))
    : settings;

const normalizeServerSettings = (
  settings: ServerSettings,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  encodeServerSettings(settings).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map(foldProviderInstanceEnabledFlags),
    Effect.map(normalizeIdleCompaction),
    Effect.map((next) => ({ ...next, ...deriveLegacyProjectOverrides(next) })),
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath: "<memory>",
          operation: "normalize",
          cause,
        }),
    ),
  );

function providerEnvironmentSecretName(input: {
  readonly instanceId: string;
  readonly name: string;
}): string {
  return `provider-env-${Buffer.from(input.instanceId, "utf8").toString("base64url")}-${Buffer.from(input.name, "utf8").toString("base64url")}`;
}

/**
 * On disk a hub key or source-control token is replaced by this marker and the
 * real value lives in the secret store, mirroring provider environment
 * secrets. A client that sends the marker back means "keep what you have".
 */
export const SECRET_REDACTED = PROVIDER_SECRET_REDACTED;

function textGeneratorSecretName(generatorId: string): string {
  return `text-generator-${Buffer.from(generatorId, "utf8").toString("base64url")}`;
}

function usageLimitSourceEndpoint(source: UsageLimitSourceConfig): string | null {
  return source.kind === "cliproxy"
    ? normalizeHubEndpoint(source.url)
    : normalizeHttpQuotaEndpoint(source.url);
}

// Include the destination so a hand-edited URL cannot redirect a saved key.
// Use the same address as the collector, including a reverse proxy's path.
function usageLimitSourceSecretName(sourceId: string, source: UsageLimitSourceConfig): string {
  const destination = usageLimitSourceEndpoint(source) ?? source.url;
  const digest = createHash("sha256")
    .update(JSON.stringify([sourceId, source.kind, destination]))
    .digest("hex");
  return `usage-limit-key-${digest}`;
}

type LegacySourceControlSettings = Pick<ServerSettings, "bitbucket" | "gitcafe">;

function sourceControlSecretSlot<K extends keyof LegacySourceControlSettings>(
  provider: K,
  field: keyof LegacySourceControlSettings[K],
  secretName: string,
) {
  return {
    provider,
    field,
    secretName,
    read: (settings: LegacySourceControlSettings) => settings[provider][field] as string,
    write: (settings: LegacySourceControlSettings, value: string) => {
      settings[provider] = { ...settings[provider], [field]: value };
    },
  };
}

// Keep the secret-store names stable for existing installations. Public fields such as
// Bitbucket's account email go through the ordinary settings path.
const SOURCE_CONTROL_SECRET_SLOTS = [
  sourceControlSecretSlot("bitbucket", "accessToken", "bitbucket-access-token"),
  sourceControlSecretSlot("bitbucket", "apiToken", "bitbucket-api-token"),
  sourceControlSecretSlot("gitcafe", "token", "gitcafe-token"),
  sourceControlSecretSlot("gitcafe", "stagingToken", "gitcafe-staging-token"),
];

function copySourceControlSettings(settings: ServerSettings) {
  const { github, "tanstack-source": tanstackSource } = settings.sourceControlHosts;
  return {
    bitbucket: settings.bitbucket,
    gitcafe: settings.gitcafe,
    sourceControlHosts: {
      github: { ...github, tokens: { ...github.tokens } },
      "tanstack-source": { ...tanstackSource, tokens: { ...tanstackSource.tokens } },
    },
  };
}

function sourceControlSecretSlots(settings: ServerSettings, previous?: ServerSettings) {
  return [
    ...SOURCE_CONTROL_SECRET_SLOTS,
    ...SOURCE_CONTROL_HOST_PROVIDERS.flatMap((provider) => {
      const hosts = new Set([
        ...Object.keys(settings.sourceControlHosts[provider].tokens),
        ...Object.keys(previous?.sourceControlHosts[provider].tokens ?? {}),
      ]);
      return Array.from(hosts, (host) => ({
        provider,
        field: "tokens",
        // A hostname may exceed the secret store's filesystem component limit once encoded.
        secretName: `source-control-${provider}-${createHash("sha256").update(host).digest("hex")}`,
        read: (settings: ServerSettings) =>
          settings.sourceControlHosts[provider].tokens[host] ?? "",
        write: (settings: ReturnType<typeof copySourceControlSettings>, value: string) => {
          const tokens = settings.sourceControlHosts[provider].tokens;
          if (value) tokens[host] = value;
          else delete tokens[host];
        },
      }));
    }),
  ];
}

export const cloudSpeechSecretName = (provider: CloudSpeechProvider) => `cloud-speech-${provider}`;

interface CloudSpeechKeyUpdate extends CloudSpeechKeyInput {
  readonly provider: CloudSpeechProvider;
}

function withCloudSpeechKey(
  settings: ServerSettings,
  update: CloudSpeechKeyUpdate,
): ServerSettings {
  const { provider, key } = update;
  return {
    ...settings,
    cloudSpeechCredentials: {
      ...settings.cloudSpeechCredentials,
      [provider]: Redacted.isRedacted(key) ? CLOUD_SPEECH_CREDENTIAL_STORED : (key ?? ""),
    },
  };
}

const redactSecret = (value: string) => (value.length > 0 ? SECRET_REDACTED : "");

function redactProviderEnvironmentVariable(
  variable: ProviderInstanceEnvironmentVariable,
): ProviderInstanceEnvironmentVariable {
  if (!variable.sensitive) {
    const { valueRedacted: _omit, ...rest } = variable;
    return rest;
  }
  // A secret reference is not itself a secret: it is stored and shown as written.
  if (typeof variable.value !== "string") return variable;
  return {
    ...variable,
    value: "",
    ...(variable.value.length > 0 || variable.valueRedacted ? { valueRedacted: true } : {}),
  };
}

const secretProviderConfigGuards = new Map(
  secretProviderDefinitions.definitions.map((definition) => [
    definition.kind as string,
    Schema.is(definition.configSchema),
  ]),
);

// A newer kind's config may hold credentials this build cannot recognize, so it never leaves the server.
function withoutUnknownSecretProviderConfigs(
  secretProviders: ServerSettings["secretProviders"],
): ServerSettings["secretProviders"] {
  return Object.fromEntries(
    Object.entries(secretProviders).map(([id, entry]) => {
      if (secretProviderConfigGuards.has(entry.kind)) return [id, entry];
      const { config: _config, ...envelope } = entry;
      return [id, envelope];
    }),
  ) as ServerSettings["secretProviders"];
}

// Rejects a kind this server has not loaded rather than storing a config it cannot check.
function ensureSecretProviderWritesAllowed(
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  for (const [id, entry] of Object.entries(patch.secretProviders ?? {})) {
    if (entry === null) continue;
    const isConfig = secretProviderConfigGuards.get(entry.kind);
    const problem =
      isConfig === undefined
        ? `Unsupported secret provider kind: ${entry.kind}.`
        : isConfig(entry.config)
          ? undefined
          : `Invalid ${entry.kind} config for secret provider ${id}.`;
    if (problem !== undefined) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-secret-provider",
          cause: new Error(problem),
        }),
      );
    }
  }
  return Effect.void;
}

export function redactServerSettingsForClient(input: ServerSettings): ServerSettings {
  const settings = redactProviderConfig(input);
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId,
      instance.environment
        ? {
            ...instance,
            environment: instance.environment.map(redactProviderEnvironmentVariable),
          }
        : instance,
    ]),
  );
  // A reference identifies the saved field in a vault. Only literal keys are secret.
  const usageLimitSources = Object.fromEntries(
    Object.entries(settings.usageLimitSources).map(([id, source]) => [
      id,
      {
        ...source,
        managementKey:
          typeof source.managementKey === "string"
            ? redactSecret(source.managementKey)
            : source.managementKey,
      },
    ]),
  );
  const textGenerators = Object.fromEntries(
    Object.entries(settings.textGenerators).map(([id, generator]) => [
      id,
      {
        ...generator,
        apiKey:
          typeof generator.apiKey === "string" ? redactSecret(generator.apiKey) : generator.apiKey,
      },
    ]),
  );
  const sourceControl = copySourceControlSettings(settings);
  for (const slot of sourceControlSecretSlots(settings)) {
    slot.write(sourceControl, redactSecret(slot.read(settings)));
  }
  return {
    ...settings,
    providerInstances,
    usageLimitSources,
    textGenerators,
    ...sourceControl,
    secretProviders: withoutUnknownSecretProviderConfigs(settings.secretProviders),
  };
}

export function applyProviderInstanceMutation(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
): ServerSettings {
  if (checkedAccountMutation(mutation))
    return applyCheckedAccountChange(settings, settings, mutation) ?? settings;
  const providerInstances = { ...settings.providerInstances };
  if (mutation.operation === "upsert" || mutation.operation === "create") {
    providerInstances[mutation.instanceId] = mutation.instance;
  } else {
    delete providerInstances[mutation.instanceId];
  }
  return { ...settings, providerInstances };
}

function checkedAccountUpdate(
  current: ServerSettings,
  effective: ServerSettings,
  mutation: Extract<ProviderInstanceMutation, { operation: "edit" | "removeIfUnchanged" }>,
  patch: ServerSettingsPatch,
  settingsPath: string,
) {
  const next =
    Object.keys(patch).length === 0 && applyCheckedAccountChange(current, effective, mutation);
  return next
    ? Effect.succeed(next)
    : Effect.fail(
        new ServerSettingsError({
          operation: "edit-provider-instance",
          settingsPath,
          providerInstanceId: mutation.instanceId,
        }),
      );
}

function ensureProviderInstanceMutationAllowed(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (
    mutation.operation === "create" &&
    Object.hasOwn(settings.providerInstances, mutation.instanceId)
  ) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "create-provider-instance",
        providerInstanceId: mutation.instanceId,
      }),
    );
  }
  return Effect.void;
}

export class ServerSettingsService extends Context.Service<
  ServerSettingsService,
  {
    /** Start the settings runtime and attach file watching. */
    readonly start: Effect.Effect<void, ServerSettingsError>;

    /** Await settings runtime readiness. */
    readonly ready: Effect.Effect<void, ServerSettingsError>;

    /** Metadata for the settings policy loaded at startup. */
    readonly managedPolicy?: ManagedPolicySummary;

    /** Read the current settings. */
    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;

    /** Patch settings and persist. Cloud speech keys enter through the dedicated HTTP handler. */
    readonly updateSettings: (
      patch: ServerSettingsPatch,
      cloudSpeechKey?: CloudSpeechKeyUpdate,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    /** Apply a patch and one provider-instance mutation against the same latest settings snapshot. */
    readonly updateProviderInstance: (
      mutation: ProviderInstanceMutation,
      patch?: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    /** Run an effect against a settings snapshot while settings writes are paused. */
    readonly withSettingsSnapshot: <A, E, R>(
      use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ServerSettingsError, R>;

    /**
     * Observe the effective settings and subsequent commits in write order.
     * Provider environment secrets are not materialized for observers.
     * The callback runs synchronously under the write lock and must only
     * update in-memory state or enqueue work.
     */
    readonly observeCommits?: (
      observe: (settings: ServerSettings) => void,
    ) => Effect.Effect<void, ServerSettingsError, Scope.Scope>;

    /** Stream of settings change events. */
    readonly streamChanges: Stream.Stream<ServerSettings>;

    /**
     * Acquire a settings change subscription synchronously in the current
     * fiber. Use this before reading a snapshot when changes between the
     * snapshot and a lazily started stream must not be lost.
     */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("t3/serverSettings/ServerSettingsService") {
  /** @deprecated Import and use `layerTest` from this module. */
  static readonly layerTest = (overrides: DeepPartial<ServerSettings> = {}) => layerTest(overrides);
}

const makeCommitObservers = (
  writeSemaphore: Semaphore.Semaphore,
  getSettings: Effect.Effect<ServerSettings, ServerSettingsError>,
) => {
  const observers = new Set<(settings: ServerSettings) => void>();
  const observeCommits: NonNullable<ServerSettingsService["Service"]["observeCommits"]> = (
    observe,
  ) =>
    Effect.acquireRelease(
      writeSemaphore.withPermit(
        Effect.map(getSettings, (settings) => {
          observe(settings);
          observers.add(observe);
        }),
      ),
      () =>
        Effect.sync(() => {
          observers.delete(observe);
        }),
    );
  const notifyCommit = (settings: ServerSettings) =>
    Effect.sync(() => {
      for (const observe of observers) observe(settings);
    });
  return { observeCommits, notifyCommit };
};

const makeTest = (overrides: DeepPartial<ServerSettings> = {}) =>
  Effect.gen(function* () {
    const { automaticGitFetchInterval, providerHealthRefreshInterval, ...overridesForMerge } =
      overrides;
    const merged = deepMerge(DEFAULT_SERVER_SETTINGS, overridesForMerge);
    const initialSettings = yield* normalizeServerSettings({
      ...merged,
      ...(automaticGitFetchInterval !== undefined
        ? { automaticGitFetchInterval: automaticGitFetchInterval as Duration.Duration }
        : {}),
      ...(providerHealthRefreshInterval !== undefined
        ? { providerHealthRefreshInterval: providerHealthRefreshInterval as Duration.Duration }
        : {}),
    });
    const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
    const writeSemaphore = yield* Semaphore.make(1);
    const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(resolveTextGenerationProvider));
    const { observeCommits, notifyCommit } = makeCommitObservers(
      writeSemaphore,
      Ref.get(currentSettingsRef),
    );

    const updateTestSettings = (
      update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
    ): Effect.Effect<ServerSettings, ServerSettingsError> =>
      writeSemaphore.withPermits(1)(
        Ref.get(currentSettingsRef).pipe(
          Effect.flatMap(update),
          Effect.flatMap(normalizeServerSettings),
          Effect.tap((nextSettings) =>
            Ref.set(currentSettingsRef, nextSettings).pipe(
              Effect.andThen(notifyCommit(nextSettings)),
              Effect.uninterruptible,
            ),
          ),
          Effect.map(resolveTextGenerationProvider),
        ),
      );

    return {
      start: Effect.void,
      ready: Effect.void,
      getSettings,
      updateSettings: (patch, cloudSpeechKey) =>
        updateTestSettings((currentSettings) => {
          const next = applyServerSettingsPatch(currentSettings, patch);
          return Effect.succeed(cloudSpeechKey ? withCloudSpeechKey(next, cloudSpeechKey) : next);
        }),
      updateProviderInstance: (mutation, patch = {}) =>
        updateTestSettings((currentSettings) =>
          Effect.gen(function* () {
            if (checkedAccountMutation(mutation))
              return yield* checkedAccountUpdate(
                currentSettings,
                currentSettings,
                mutation,
                patch,
                "test settings",
              );
            yield* ensureProviderInstanceMutationAllowed(
              currentSettings,
              mutation,
              "test settings",
            );
            const patched = applyServerSettingsPatch(currentSettings, patch);
            return applyProviderInstanceMutation(patched, mutation);
          }),
        ),
      withSettingsSnapshot: (use) =>
        writeSemaphore.withPermits(1)(getSettings.pipe(Effect.flatMap(use))),
      observeCommits,
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    } satisfies ServerSettingsService["Service"];
  });

export const layerTest = (overrides: DeepPartial<ServerSettings> = {}) =>
  Layer.effect(ServerSettingsService, makeTest(overrides));

// Keep existing explicit delivery preferences, including immediate token streaming.
const PersistedResponseStreamingMode = ResponseStreamingMode;
const ServerSettingsJson = fromLenientJson(
  Schema.Struct({
    ...ServerSettings.fields,
    responseStreamingMode: PersistedResponseStreamingMode.pipe(
      Schema.withDecodingDefault(Effect.succeed("token" as const)),
    ),
    projectSettingsOverrides: Schema.Record(
      ProjectId,
      Schema.Struct({
        ...ProjectSettingsOverrides.fields,
        responseStreamingMode: Schema.optionalKey(PersistedResponseStreamingMode),
      }),
    ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  }),
);
const decodeServerSettingsJsonExit = Schema.decodeUnknownExit(ServerSettingsJson);
const decodeStoredChoices = Schema.decodeUnknownOption(fromLenientJson(Schema.Unknown));
const PersistedOptionalProviderSettings = Schema.Struct({
  providers: Schema.optionalKey(
    Schema.Struct({
      cursor: Schema.optionalKey(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })),
      grok: Schema.optionalKey(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })),
      opencode: Schema.optionalKey(Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) })),
    }),
  ),
});
const decodePersistedOptionalProviderSettingsJsonExit = Schema.decodeUnknownExit(
  fromLenientJson(PersistedOptionalProviderSettings),
);

function restoreUsedProviders(
  settings: ServerSettings,
  persisted: typeof PersistedOptionalProviderSettings.Type,
  providerHistory: ReadonlyArray<{
    readonly providerName: string;
    readonly providerInstanceId: string | null;
  }>,
): ServerSettings {
  const usedProviders = new Set(providerHistory.map(({ providerName }) => providerName));
  const usedProviderInstances = new Set(
    providerHistory.map(
      ({ providerName, providerInstanceId }) => providerInstanceId ?? providerName,
    ),
  );
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId,
      instance.enabled === undefined &&
      (instance.driver === "cursor" ||
        instance.driver === "grok" ||
        instance.driver === "opencode") &&
      usedProviderInstances.has(instanceId)
        ? { ...instance, enabled: true }
        : instance,
    ]),
  );

  return {
    ...settings,
    providers: {
      ...settings.providers,
      cursor: {
        ...settings.providers.cursor,
        enabled: persisted.providers?.cursor?.enabled ?? usedProviders.has("cursor"),
      },
      grok: {
        ...settings.providers.grok,
        enabled: persisted.providers?.grok?.enabled ?? usedProviders.has("grok"),
      },
      opencode: {
        ...settings.providers.opencode,
        enabled: persisted.providers?.opencode?.enabled ?? usedProviders.has("opencode"),
      },
    },
    providerInstances,
  };
}

const ACP_REGISTRY_DRIVER = ProviderDriverKind.make("acpRegistry");

/** ACP Registry instances reject every application text-generation operation. */
function selectionSupportsTextGeneration(
  settings: ServerSettings,
  selection: ModelSelection,
): boolean {
  return settings.providerInstances[selection.instanceId]?.driver !== ACP_REGISTRY_DRIVER;
}

function resolveTextGenerationProvider(
  settings: ServerSettings,
  policy?: ManagedPolicySummary,
): ServerSettings {
  if (settings.textGenerationModelSelection === null) {
    return settings;
  }
  return settings.textGenerationModelSelection &&
    isModelSelectionProviderEnabled(settings, settings.textGenerationModelSelection) &&
    selectionSupportsTextGeneration(settings, settings.textGenerationModelSelection) &&
    (policy?.limits?.providers?.allowedDrivers === undefined ||
      (textGeneratorForSelection(settings, settings.textGenerationModelSelection.instanceId) ===
        undefined &&
        disallowedSelectionReason(
          policy,
          settings,
          settings.textGenerationModelSelection.instanceId,
        ) === undefined))
    ? settings
    : fallbackTextGenerationProvider(settings, policy);
}

function fallbackTextGenerationProvider(
  settings: ServerSettings,
  policy?: ManagedPolicySummary,
): ServerSettings {
  // Same precedence as isModelSelectionProviderEnabled: an explicit provider
  // instance wins over the legacy providers map, which decodes to defaults
  // (codex enabled) when the Providers UI has only written providerInstances.
  const fallbackEntry = Object.entries(settings.providers).find(([driver, provider]) => {
    const instance = settings.providerInstances[ProviderInstanceId.make(driver)];
    return (
      (policy?.limits?.providers?.allowedDrivers === undefined ||
        instance?.driver !== ACP_REGISTRY_DRIVER) &&
      disallowedDriverReason(policy, instance?.driver ?? driver) === undefined &&
      (instance === undefined ? provider.enabled : resolveProviderInstanceEnabled(instance))
    );
  });
  const fallback = fallbackEntry ? ProviderDriverKind.make(fallbackEntry[0]) : undefined;
  if (!fallback) {
    return policy?.limits?.providers?.allowedDrivers === undefined
      ? settings
      : { ...settings, textGenerationModelSelection: null };
  }

  return {
    ...settings,
    textGenerationModelSelection: {
      instanceId: ProviderInstanceId.make(fallback),
      model:
        DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[fallback] ??
        DEFAULT_MODEL_BY_PROVIDER[fallback] ??
        DEFAULT_TEXT_GENERATION_MODEL,
    } satisfies ModelSelection,
  };
}

// Values under these keys are compared as a whole — never stripped field-by-field.
const ATOMIC_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "favorites",
  "providerModelPreferences",
  "backgroundActivity",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "sourceControlWriterModelSelection",
  "speechPostProcessingModelSelection",
  "textGenerationModelSelection",
  "pullRequestMergeMethod",
]);

// Preserve both enabled states because provider history cannot recover a new opt-in.
const PERSISTED_SERVER_SETTINGS_DEFAULTS = {
  ...DEFAULT_SERVER_SETTINGS,
  providers: {
    ...DEFAULT_SERVER_SETTINGS.providers,
    cursor: { ...DEFAULT_SERVER_SETTINGS.providers.cursor, enabled: undefined },
    grok: { ...DEFAULT_SERVER_SETTINGS.providers.grok, enabled: undefined },
    opencode: { ...DEFAULT_SERVER_SETTINGS.providers.opencode, enabled: undefined },
  },
};

function stripDefaultServerSettings(current: unknown, defaults: unknown): unknown | undefined {
  if (Array.isArray(current) || Array.isArray(defaults)) {
    return Equal.equals(current, defaults) ? undefined : current;
  }

  if (
    current !== null &&
    defaults !== null &&
    typeof current === "object" &&
    typeof defaults === "object"
  ) {
    const currentRecord = current as Record<string, unknown>;
    const defaultsRecord = defaults as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(currentRecord)) {
      if (ATOMIC_SETTINGS_KEYS.has(key)) {
        if (!Equal.equals(currentRecord[key], defaultsRecord[key])) {
          next[key] = currentRecord[key];
        }
      } else {
        const stripped = stripDefaultServerSettings(currentRecord[key], defaultsRecord[key]);
        if (stripped !== undefined) {
          next[key] = stripped;
        }
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  return Object.is(current, defaults) ? undefined : current;
}

const decodeProjectScriptsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ProjectScript)),
);
const decodeModelSelectionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(ModelSelection)),
);

interface LegacyProjectSettingsRow {
  readonly projectId: string;
  readonly defaultModelSelection: string | null;
  readonly defaultThreadEnvMode: string | null;
  readonly autoPull: number;
  readonly scripts: string;
}

/**
 * One-time fold of the legacy per-project fields into `projectSettingsOverrides`:
 * the three `project*Overrides` maps and the settings columns on the project
 * aggregate. Keys already present in the generic record win. Marked with
 * `projectSettingsFolded` so a later reset in the UI survives restarts.
 */
function foldLegacyProjectSettings(
  settings: ServerSettings,
  rows: ReadonlyArray<LegacyProjectSettingsRow>,
): ServerSettings {
  if (settings.projectSettingsFolded) return settings;
  // Nothing to fold yet (fresh install): leave the marker off so the file
  // stays sparse, and check again on the next load.
  if (
    rows.length === 0 &&
    Object.keys(settings.projectAgentBrowserAccessOverrides).length === 0 &&
    Object.keys(settings.projectAutoPullOverrides).length === 0 &&
    Object.keys(settings.projectScriptOverrides).length === 0
  ) {
    return settings;
  }
  const entries: Record<string, ProjectSettingsOverrides> = {
    ...settings.projectSettingsOverrides,
  };
  const set = <K extends keyof ProjectSettingsOverrides>(
    projectId: string,
    key: K,
    value: ProjectSettingsOverrides[K] | undefined,
  ) => {
    if (value === undefined) return;
    const entry = entries[projectId] ?? {};
    if (Object.hasOwn(entry, key)) return;
    entries[projectId] = { ...entry, [key]: value };
  };
  for (const [projectId, value] of Object.entries(settings.projectAgentBrowserAccessOverrides)) {
    set(projectId, "enableAgentBrowserAccess", value);
  }
  for (const [projectId, value] of Object.entries(settings.projectAutoPullOverrides)) {
    set(projectId, "defaultAutoPull", value);
  }
  // A stored null meant "reset to machine defaults", which is now plain
  // inheritance; the project's own aggregate scripts must not resurface.
  const resetScripts = new Set<string>();
  for (const [projectId, value] of Object.entries(settings.projectScriptOverrides)) {
    if (value === null) resetScripts.add(projectId);
    else set(projectId, "defaultProjectScripts", value);
  }
  for (const row of rows) {
    const model = decodeModelSelectionJson(row.defaultModelSelection ?? "null");
    if (Option.isSome(model) && model.value !== null) {
      set(row.projectId, "defaultModelSelection", model.value);
    }
    if (row.defaultThreadEnvMode === "local" || row.defaultThreadEnvMode === "worktree") {
      set(row.projectId, "defaultThreadEnvMode", row.defaultThreadEnvMode);
    }
    if (row.autoPull === 1) set(row.projectId, "defaultAutoPull", true);
    const scripts = decodeProjectScriptsJson(row.scripts);
    if (Option.isSome(scripts) && scripts.value.length > 0 && !resetScripts.has(row.projectId)) {
      set(row.projectId, "defaultProjectScripts", scripts.value);
    }
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => Object.keys(entry).length > 0),
  );
  return {
    ...settings,
    projectSettingsOverrides,
    projectSettingsFolded: true,
    ...deriveLegacyProjectOverrides({ projectSettingsOverrides }),
  };
}

interface StoredSettings {
  readonly settings: ServerSettings;
  readonly choices: ReadonlySet<string>;
  readonly trusted: boolean;
}

const make = Effect.gen(function* () {
  const {
    settings: managed,
    providers: managedProviders,
    summary: managedPolicy,
  } = yield* ManagedPolicy;
  const effectiveSettings = (stored: StoredSettings, materialized = stored.settings) => {
    const settings = applyManagedProviderLaunchSettings(
      managed.effective(materialized, stored.choices),
      managedPolicy,
    );
    return resolveTextGenerationProvider(
      managedProviders?.apply(settings, stored.choices) ?? settings,
      managedPolicy,
    );
  };
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const sql = yield* SqlClient.SqlClient;
  const writeSemaphore = yield* Semaphore.make(1);
  const cacheKey = "settings" as const;
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const readConfigExists = fs.exists(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "check-exists",
          cause,
        }),
    ),
  );

  const readRawConfig = fs.readFileString(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "read-file",
          cause,
        }),
    ),
  );

  const writeSettingsAtomically = Effect.fnUntraced(
    function* (settings: ServerSettings, choices: ReadonlySet<string>) {
      const sparse = stripDefaultServerSettings(settings, PERSISTED_SERVER_SETTINGS_DEFAULTS) ?? {};
      const choicesKept = managed.keepExplicitChoices(sparse, settings, choices);
      const sparseSettingsJson = yield* encodeServerSettingsJson(
        managedProviders === undefined
          ? choicesKept
          : managedProviders.keepExplicitChoices(choicesKept, settings, choices),
      );

      return yield* writeFileStringAtomically({
        filePath: settingsPath,
        contents: `${sparseSettingsJson}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
    },
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          cause,
        }),
    ),
  );

  /**
   * Moves source-control tokens from hand-edited settings into the secret store. If the
   * store is unavailable, keep the inline value and retry on the next load.
   */
  const moveInlineSourceControlTokens = (settings: ServerSettings) =>
    Effect.gen(function* () {
      const sourceControl = copySourceControlSettings(settings);
      let moved = false;
      for (const slot of sourceControlSecretSlots(settings)) {
        const value = slot.read(settings);
        if (value.length === 0 || value === SECRET_REDACTED) continue;
        const stored = yield* secretStore.set(slot.secretName, textEncoder.encode(value)).pipe(
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("failed to move a source control token into the secret store", {
              provider: slot.provider,
              field: slot.field,
            }).pipe(Effect.as(false)),
          ),
        );
        if (!stored) continue;
        slot.write(sourceControl, SECRET_REDACTED);
        moved = true;
      }
      return moved ? { ...settings, ...sourceControl } : settings;
    });

  const readUsageLimitKey = (secretName: string) =>
    secretStore
      .get(secretName)
      .pipe(
        Effect.mapError(
          (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
        ),
      );

  const planUsageLimitKeys = (current: ServerSettings, next: ServerSettings) => {
    const changes: SecretChange[] = [];
    const previous = new Map(Object.entries(current.usageLimitSources));
    const usageLimitSources = Object.fromEntries(
      Object.entries(next.usageLimitSources).map(([id, source]) => {
        const prior = previous.get(id);
        const secretName = usageLimitSourceSecretName(id, source);
        const moved =
          prior && prior !== source && usageLimitSourceSecretName(id, prior) !== secretName;
        // A legacy client can echo a reference as the redacted marker too.
        let key =
          source.managementKey === SECRET_REDACTED
            ? (prior?.managementKey ?? "")
            : source.managementKey;
        if (moved && Equal.equals(key, prior.managementKey)) key = "";
        if (
          isSecretReference(key) &&
          Object.hasOwn(current.secretProviders, key.provider) &&
          !Object.hasOwn(next.secretProviders, key.provider)
        ) {
          key = "";
        }

        if (typeof key === "string" && key.length > 0) {
          if (key !== SECRET_REDACTED) {
            changes.push({ kind: "write", secretName, value: textEncoder.encode(key) });
          }
          if (!moved) previous.delete(id);
          key = SECRET_REDACTED;
        }
        // A public endpoint is an explicit choice. Removing a vault or moving
        // a saved token must not start sending anonymous requests by default.
        const pause = source.kind === "http" && key === "" && source.managementKey !== "";
        return [id, { ...source, managementKey: key, enabled: pause ? false : source.enabled }];
      }),
    );
    for (const [id, source] of previous) {
      if (source.managementKey !== SECRET_REDACTED) continue;
      changes.push({
        kind: "remove",
        operation: "remove-stale-secret",
        secretName: usageLimitSourceSecretName(id, source),
      });
    }
    return { settings: { ...next, usageLimitSources }, changes };
  };

  // Before HTTP sources, CLIProxy keys were stored by id alone. Move them once
  // in the same transaction as any inline keys, never as a fallback on a read.
  const migrateUsageLimitKeys = (settings: ServerSettings) =>
    Effect.gen(function* () {
      const planned = planUsageLimitKeys(settings, settings);
      const movedInlineKeys = planned.changes.length > 0;
      for (const [id, source] of Object.entries(settings.usageLimitSources)) {
        if (source.kind !== "cliproxy") continue;
        const legacyName = `usage-limit-source-${Buffer.from(id, "utf8").toString("base64url")}`;
        if (legacyName.length + ".bin".length > 255) continue;
        const legacy = yield* readUsageLimitKey(legacyName);
        if (Option.isNone(legacy)) continue;
        const secretName = usageLimitSourceSecretName(id, source);
        if (
          source.managementKey === SECRET_REDACTED &&
          Option.isNone(yield* readUsageLimitKey(secretName))
        ) {
          planned.changes.push({ kind: "write", secretName, value: legacy.value });
        }
        planned.changes.push({
          kind: "remove",
          operation: "remove-stale-secret",
          secretName: legacyName,
        });
      }
      return { ...planned, movedInlineKeys };
    });

  const loadSettingsFromDisk = Effect.gen(function* () {
    let settings = DEFAULT_SERVER_SETTINGS;
    let choices = managed.storedChoices(undefined);
    let persisted: typeof PersistedOptionalProviderSettings.Type = {};
    // A file that failed to decode must stay on disk for the user to repair;
    // the fold below only writes when it started from the file's real contents.
    let settingsFileTrusted = true;

    if (yield* readConfigExists) {
      const raw = yield* readRawConfig;
      const decoded = decodeServerSettingsJsonExit(raw);
      const persistedSettings = decodePersistedOptionalProviderSettingsJsonExit(raw);
      if (persistedSettings._tag === "Success") {
        persisted = persistedSettings.value;
      }
      if (decoded._tag === "Failure" || persistedSettings._tag === "Failure") {
        settingsFileTrusted = false;
        // A malformed file can contain an explicit opt-out. Do not restart
        // work or send analytics until it has been repaired.
        settings = {
          ...settings,
          continueThreadsAfterServerUpdate: false,
          enableUsageAnalytics: false,
        };
        // Parse errors can contain settings values, including pasted credentials.
        yield* Effect.logWarning("failed to parse settings.json, using defaults", {
          path: settingsPath,
        });
      } else {
        settings = decoded.value;
        if (managedPolicy !== undefined) {
          const rawSettings = Option.getOrUndefined(decodeStoredChoices(raw));
          choices = managed.storedChoices(rawSettings);
          if (managedProviders !== undefined) {
            choices = managedProviders.storedChoices(rawSettings, choices);
          }
        }
      }
    }

    const providerHistory = yield* sql<{
      readonly providerName: string;
      readonly providerInstanceId: string | null;
    }>`
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM projection_thread_sessions
      WHERE provider_name IN ('cursor', 'grok', 'opencode')
      UNION
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM provider_session_runtime
      WHERE provider_name IN ('cursor', 'grok', 'opencode')
    `.pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "read-provider-history",
            cause,
          }),
      ),
    );

    const legacyProjectRows =
      settings.projectSettingsFolded || !settingsFileTrusted
        ? []
        : yield* sql<LegacyProjectSettingsRow>`
          SELECT
            project_id AS "projectId",
            default_model_selection_json AS "defaultModelSelection",
            default_thread_env_mode AS "defaultThreadEnvMode",
            auto_pull AS "autoPull",
            scripts_json AS "scripts"
          FROM projection_projects
          WHERE deleted_at IS NULL
        `.pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-project-settings",
                  cause,
                }),
            ),
          );

    const loaded = migrateProviderDisplayNames(
      normalizeIdleCompaction(
        foldProviderInstanceEnabledFlags(
          restoreUsedProviders(settings, persisted, providerHistory),
        ),
      ),
    );
    if (!settingsFileTrusted) return { settings: loaded, choices, trusted: false };
    const folded = foldLegacyProjectSettings(loaded, legacyProjectRows);
    const migrated = yield* moveInlineSourceControlTokens(folded);
    // Only migrate a trusted file. A write failure rolls back the private
    // slots and leaves inline values recoverable in the original file.
    const usage = yield* migrateUsageLimitKeys(migrated);
    const planned = planProviderCredentials(usage.settings, usage.settings);
    if (planned.changes.length > 0 || usage.changes.length > 0) {
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const rollback = yield* applyProviderEnvironmentSecretChanges([
            ...planned.changes,
            ...usage.changes,
          ]);
          if (migrated !== loaded || usage.movedInlineKeys || planned.changes.length > 0) {
            yield* writeSettingsAtomically(planned.settings, choices).pipe(
              Effect.tapError(() => rollback),
            );
          }
        }),
      );
      return { settings: planned.settings, choices, trusted: true };
    }
    if (migrated !== loaded) yield* writeSettingsAtomically(migrated, choices);
    return { settings: migrated, choices, trusted: settingsFileTrusted } satisfies StoredSettings;
  });

  // A failed read is not kept: the next read retries instead of replaying the failure.
  const settingsCache = yield* Cache.makeWith<typeof cacheKey, StoredSettings, ServerSettingsError>(
    () => loadSettingsFromDisk,
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const getSettingsFromCache = Cache.get(settingsCache, cacheKey);
  const { observeCommits, notifyCommit } = makeCommitObservers(
    writeSemaphore,
    getSettingsFromCache.pipe(Effect.map((stored) => effectiveSettings(stored))),
  );

  // Coalesce concurrent Keychain lookups during discovery. Cache misses briefly
  // so an installation with no legacy entries pays no cost on a hot read.
  const legacyCredentials = yield* Cache.makeWith<ProviderSecretName, string, never>(
    (key) =>
      Effect.tryPromise(async () => {
        const { getProviderSecret } = await import("./provider/ProviderSecretStore.ts");
        return (await getProviderSecret(key)) ?? "";
      }).pipe(Effect.orElseSucceed(() => "")),
    {
      capacity: 8,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) && !exit.value ? Duration.seconds(15) : Duration.zero,
    },
  );

  const materializeProviderEnvironmentSecrets = (
    settings: ServerSettings,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    Effect.gen(function* () {
      const providerInstances: Record<string, ProviderInstanceConfig> = {
        ...settings.providerInstances,
      };
      for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
        if (!instance.environment) continue;
        const environment: ProviderInstanceEnvironmentVariable[] = [];
        for (const variable of instance.environment) {
          if (!variable.sensitive || !variable.valueRedacted) {
            environment.push(variable);
            continue;
          }
          const secret = yield* secretStore
            .get(providerEnvironmentSecretName({ instanceId, name: variable.name }))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ServerSettingsError({
                    settingsPath,
                    operation: "read-secret",
                    providerInstanceId: instanceId,
                    environmentVariable: variable.name,
                    cause,
                  }),
              ),
            );
          environment.push({
            ...variable,
            value: Option.isSome(secret) ? textDecoder.decode(secret.value) : "",
          });
        }
        providerInstances[instanceId] = {
          ...instance,
          environment,
        } satisfies ProviderInstanceConfig;
      }
      const usageLimitSources: Record<string, UsageLimitSourceConfig> = {
        ...settings.usageLimitSources,
      };
      for (const [sourceId, source] of Object.entries(settings.usageLimitSources)) {
        if (source.managementKey !== SECRET_REDACTED) continue;
        const secret = yield* readUsageLimitKey(usageLimitSourceSecretName(sourceId, source));
        const key = Option.isSome(secret) ? textDecoder.decode(secret.value) : "";
        usageLimitSources[sourceId] = {
          ...source,
          // The collector refuses unresolved credentials. An empty string
          // would silently turn a missing bearer token into public access.
          managementKey: !key && source.kind === "http" ? SECRET_REDACTED : key,
        };
      }
      const textGenerators: Record<string, TextGeneratorConfig> = {};
      for (const [generatorId, generator] of Object.entries(settings.textGenerators)) {
        if (generator.apiKey !== SECRET_REDACTED) {
          textGenerators[generatorId] = generator;
          continue;
        }
        const secret = yield* secretStore
          .get(textGeneratorSecretName(generatorId))
          .pipe(
            Effect.mapError(
              (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
            ),
          );
        textGenerators[generatorId] = {
          ...generator,
          apiKey: Option.isSome(secret) ? textDecoder.decode(secret.value) : "",
        };
      }
      const sourceControl = copySourceControlSettings(settings);
      for (const slot of sourceControlSecretSlots(settings)) {
        if (slot.read(settings) !== SECRET_REDACTED) continue;
        const secret = yield* secretStore
          .get(slot.secretName)
          .pipe(
            Effect.mapError(
              (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
            ),
          );
        slot.write(sourceControl, Option.isSome(secret) ? textDecoder.decode(secret.value) : "");
      }
      const values = new Map<string, string>();
      for (const slot of credentialReads(settings)) {
        const stored = yield* secretStore
          .get(slot.secretName)
          .pipe(
            Effect.mapError(
              (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
            ),
          );
        // Only the historical default may use a legacy Keychain entry. A
        // cleared slot contains zero bytes and suppresses this fallback.
        const value = Option.isSome(stored)
          ? textDecoder.decode(stored.value)
          : slot.legacyKey && slot.value !== SECRET_REDACTED
            ? yield* Cache.get(legacyCredentials, slot.legacyKey)
            : "";
        values.set(slot.secretName, value);
      }
      return withProviderCredentials(
        {
          ...settings,
          providerInstances: providerInstances as ServerSettings["providerInstances"],
          usageLimitSources: usageLimitSources as ServerSettings["usageLimitSources"],
          textGenerators: textGenerators as ServerSettings["textGenerators"],
          ...sourceControl,
        },
        values,
      );
    });

  const materializeEffectiveSettings = (stored: StoredSettings) =>
    materializeProviderEnvironmentSecrets(stored.settings).pipe(
      Effect.map((materialized) => effectiveSettings(stored, materialized)),
    );

  type SecretChange = {
    readonly secretName: string;
    readonly providerInstanceId?: string;
    readonly environmentVariable?: string;
  } & (
    | { readonly kind: "write"; readonly value: Uint8Array }
    | { readonly kind: "remove"; readonly operation: "remove-secret" | "remove-stale-secret" }
  );

  const persistProviderEnvironmentSecrets = (current: ServerSettings, next: ServerSettings) =>
    Effect.sync(() => {
      const providerInstances: Record<string, ProviderInstanceConfig> = {
        ...next.providerInstances,
      };
      const changes: SecretChange[] = [];

      const nextSecretKeys = new Set<string>();
      for (const [instanceId, instance] of Object.entries(next.providerInstances)) {
        if (!instance.environment) continue;
        const environment: ProviderInstanceEnvironmentVariable[] = [];
        for (const variable of instance.environment) {
          const secretName = providerEnvironmentSecretName({ instanceId, name: variable.name });
          if (!variable.sensitive) {
            changes.push({
              kind: "remove",
              secretName,
              operation: "remove-secret",
              providerInstanceId: instanceId,
              environmentVariable: variable.name,
            });
            environment.push(redactProviderEnvironmentVariable(variable));
            continue;
          }

          if (typeof variable.value !== "string") {
            changes.push({
              kind: "remove",
              secretName,
              operation: "remove-secret",
              providerInstanceId: instanceId,
              environmentVariable: variable.name,
            });
            environment.push(variable);
            continue;
          }

          nextSecretKeys.add(secretName);
          // Match the provider environment's last-value-wins behavior for duplicate names.
          const previous = variable.valueRedacted
            ? current.providerInstances[ProviderInstanceId.make(instanceId)]?.environment?.findLast(
                (entry) => entry.name === variable.name,
              )
            : undefined;
          const inlineValue =
            previous?.sensitive &&
            !previous.valueRedacted &&
            typeof previous.value === "string" &&
            previous.value.length > 0
              ? previous.value
              : undefined;
          const value = inlineValue ?? variable.value;
          if (!variable.valueRedacted || inlineValue !== undefined) {
            if (value.length > 0) {
              changes.push({
                kind: "write",
                secretName,
                value: textEncoder.encode(value),
                providerInstanceId: instanceId,
                environmentVariable: variable.name,
              });
              environment.push({ ...variable, value: "", valueRedacted: true });
            } else {
              changes.push({
                kind: "remove",
                secretName,
                operation: "remove-secret",
                providerInstanceId: instanceId,
                environmentVariable: variable.name,
              });
              const { valueRedacted: _omit, ...rest } = variable;
              environment.push(rest);
            }
            continue;
          }

          environment.push(redactProviderEnvironmentVariable(variable));
        }
        providerInstances[instanceId] = {
          ...instance,
          environment,
        } satisfies ProviderInstanceConfig;
      }

      for (const [instanceId, instance] of Object.entries(current.providerInstances)) {
        for (const variable of instance.environment ?? []) {
          if (!variable.sensitive) continue;
          const secretName = providerEnvironmentSecretName({ instanceId, name: variable.name });
          if (nextSecretKeys.has(secretName)) continue;
          changes.push({
            kind: "remove",
            secretName,
            operation: "remove-stale-secret",
            providerInstanceId: instanceId,
            environmentVariable: variable.name,
          });
        }
      }

      const usage = planUsageLimitKeys(current, next);
      changes.push(...usage.changes);

      const textGenerators: Record<string, TextGeneratorConfig> = {};
      for (const [generatorId, generator] of Object.entries(next.textGenerators)) {
        const secretName = textGeneratorSecretName(generatorId);
        const previous = textGeneratorForSelection(current, ProviderInstanceId.make(generatorId));
        if (typeof generator.apiKey !== "string") {
          if (
            previous &&
            typeof previous.apiKey !== "string" &&
            previous.apiKey.provider === generator.apiKey.provider &&
            previous.apiKey.reference === generator.apiKey.reference &&
            credentialAddress(previous.baseUrl) !== credentialAddress(generator.baseUrl)
          ) {
            textGenerators[generatorId] = { ...generator, apiKey: "" };
            continue;
          }
          // A secret reference is not stored in the local secret store; remove any prior literal.
          const prevApiKey = previous?.apiKey;
          if (typeof prevApiKey === "string" && prevApiKey.length > 0) {
            changes.push({ kind: "remove", secretName, operation: "remove-secret" });
          }
          textGenerators[generatorId] = generator;
          continue;
        }
        let value = generator.apiKey;
        if (value === SECRET_REDACTED) {
          const savedKey =
            credentialAddress(previous?.baseUrl) === credentialAddress(generator.baseUrl)
              ? previous?.apiKey
              : "";
          if (savedKey === SECRET_REDACTED) {
            textGenerators[generatorId] = generator;
            continue;
          }
          value = typeof savedKey === "string" ? savedKey : "";
        }
        if (value.length === 0) {
          changes.push({ kind: "remove", secretName, operation: "remove-secret" });
          textGenerators[generatorId] = { ...generator, apiKey: "" };
          continue;
        }
        changes.push({
          kind: "write",
          secretName,
          value: textEncoder.encode(value),
        });
        textGenerators[generatorId] = { ...generator, apiKey: SECRET_REDACTED };
      }
      for (const generatorId of Object.keys(current.textGenerators)) {
        if (generatorId in next.textGenerators) continue;
        changes.push({
          kind: "remove",
          secretName: textGeneratorSecretName(generatorId),
          operation: "remove-stale-secret",
        });
      }

      const sourceControl = copySourceControlSettings(next);
      for (const slot of sourceControlSecretSlots(next, current)) {
        const requested = slot.read(next);
        // A client marker keeps the current slot. If it still holds an inline
        // value, move it into the secret store as part of this transaction.
        const value = requested === SECRET_REDACTED ? slot.read(current) : requested;
        if (value === SECRET_REDACTED) continue;
        if (value.length === 0) {
          if (slot.read(current).length > 0) {
            changes.push({
              kind: "remove",
              secretName: slot.secretName,
              operation: "remove-secret",
            });
          }
          slot.write(sourceControl, "");
          continue;
        }
        changes.push({
          kind: "write",
          secretName: slot.secretName,
          value: textEncoder.encode(value),
        });
        slot.write(sourceControl, SECRET_REDACTED);
      }

      return {
        settings: {
          ...next,
          providerInstances: providerInstances as ServerSettings["providerInstances"],
          usageLimitSources: usage.settings.usageLimitSources,
          textGenerators: textGenerators as ServerSettings["textGenerators"],
          ...sourceControl,
        },
        changes,
      };
    });

  const rollbackProviderEnvironmentSecretWrites = (
    writes: ReadonlyArray<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }>,
  ) =>
    Effect.forEach(
      writes.toReversed(),
      (write) =>
        (Option.isSome(write.previousValue)
          ? secretStore.set(write.secretName, write.previousValue.value)
          : secretStore.remove(write.secretName)
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to roll back provider environment secret", {
              providerInstanceId: write.providerInstanceId,
              environmentVariable: write.environmentVariable,
              cause,
            }),
          ),
        ),
      { discard: true },
    );

  const applyProviderEnvironmentSecretChanges = (changes: ReadonlyArray<SecretChange>) => {
    const applied: Array<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }> = [];
    const rollback = Effect.suspend(() => rollbackProviderEnvironmentSecretWrites(applied));
    return Effect.forEach(
      changes,
      (change) =>
        Effect.gen(function* () {
          const previousValue = yield* secretStore.get(change.secretName).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-secret",
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
          // A store operation may mutate before reporting an error (for example chmod after rename).
          applied.push({ ...change, previousValue });
          yield* (
            change.kind === "write"
              ? secretStore.set(change.secretName, change.value)
              : secretStore.remove(change.secretName)
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: change.kind === "write" ? "write-secret" : change.operation,
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
        }),
      { discard: true },
    ).pipe(
      Effect.tapError(() => rollback),
      Effect.as(rollback),
    );
  };

  const updateAndPersistSettings = (
    patch: ServerSettingsPatch,
    update: (
      current: ServerSettings,
      stored: StoredSettings,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>,
    cloudSpeechKey?: CloudSpeechKeyUpdate,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        // A disk edit can reach this write before the debounced watcher sees it.
        const stored = yield* managedPolicy === undefined
          ? getSettingsFromCache
          : loadSettingsFromDisk;
        const current = stored.settings;
        if (managedPolicy !== undefined && !stored.trusted) {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "read-file",
            cause: new Error("Repair settings.json before writing managed settings."),
          });
        }

        let updated = yield* update(current, stored);
        if (patch.usageLimitSources) {
          const usageLimitSources = { ...updated.usageLimitSources };
          for (const [id, source] of Object.entries(patch.usageLimitSources)) {
            if (source === null) continue;
            const prior = current.usageLimitSources[id as UsageLimitSourceId];
            if (prior?.kind === source.kind && prior.url === source.url) continue;
            const url = usageLimitSourceEndpoint(source);
            if (url === null) {
              return yield* new ServerSettingsError({
                settingsPath,
                operation: "normalize",
                cause: new Error("Invalid usage limit source URL."),
              });
            }
            usageLimitSources[id as UsageLimitSourceId] = { ...source, url };
          }
          updated = { ...updated, usageLimitSources };
        }
        if (cloudSpeechKey !== undefined) {
          const { key } = cloudSpeechKey;
          if (isSecretReference(key)) {
            const providers = effectiveSettings(stored).secretProviders;
            const config = Object.hasOwn(providers, key.provider)
              ? providers[key.provider]
              : undefined;
            if (
              !config ||
              !secretProviderDefinitions.find(config.kind)?.isReference(key.reference)
            ) {
              return yield* new ServerSettingsError({ settingsPath, operation: "write-secret" });
            }
          }
          updated = withCloudSpeechKey(updated, cloudSpeechKey);
        }
        if (managed.lockedPaths.length > 0) {
          const vetted = managed.vetWrite(current, yield* normalizeServerSettings(updated), patch);
          if ("locked" in vetted) {
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "write-managed-setting",
              managedSetting: vetted.locked,
              ...(managedPolicy === undefined ? {} : { managedBy: managedPolicy.organization }),
            });
          }
          updated = vetted.settings;
        }
        let choices = managed.recordChoices(stored.choices, patch);
        if (managedProviders !== undefined) {
          const shown = effectiveSettings(stored);
          const vetted = managedProviders.vetWrite(current, updated, shown);
          if ("locked" in vetted) {
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "write-managed-setting",
              managedSetting: vetted.locked,
              ...(managedPolicy === undefined ? {} : { managedBy: managedPolicy.organization }),
            });
          }
          updated = vetted.settings;
          choices = managedProviders.recordChoices(patch, shown, choices);
        }
        if (managedPolicy?.limits?.providers?.allowedDrivers !== undefined) {
          for (const [id, instance] of Object.entries(updated.providerInstances)) {
            if (disallowedDriverReason(managedPolicy, instance.driver) === undefined) continue;
            const previous = current.providerInstances[ProviderInstanceId.make(id)];
            if (
              resolveProviderInstanceEnabled(instance) &&
              (previous?.driver !== instance.driver || !resolveProviderInstanceEnabled(previous))
            ) {
              return yield* new ServerSettingsError({
                settingsPath,
                operation: "write-managed-setting",
                managedSetting: `providerInstances.${id}.enabled`,
                managedBy: managedPolicy.organization,
              });
            }
          }
          for (const driver of Object.keys(updated.providers) as Array<
            keyof ServerSettings["providers"]
          >) {
            if (
              updated.providers[driver].enabled &&
              !current.providers[driver].enabled &&
              disallowedDriverReason(managedPolicy, driver) !== undefined
            ) {
              return yield* new ServerSettingsError({
                settingsPath,
                operation: "write-managed-setting",
                managedSetting: `providers.${driver}.enabled`,
                managedBy: managedPolicy.organization,
              });
            }
          }
        }
        const accountCredentials = planProviderCredentials(current, updated, patch);
        const persisted = yield* persistProviderEnvironmentSecrets(
          current,
          accountCredentials.settings,
        );
        persisted.changes.push(...accountCredentials.changes);
        const next = yield* normalizeServerSettings(persisted.settings);
        if (cloudSpeechKey !== undefined) {
          const { provider, key } = cloudSpeechKey;
          // An empty slot clears the literal and prevents a legacy read if settings are lost.
          persisted.changes.push({
            kind: "write",
            secretName: cloudSpeechSecretName(provider),
            value: Redacted.isRedacted(key)
              ? textEncoder.encode(Redacted.value(key))
              : new Uint8Array(),
          });
        }
        return yield* Effect.uninterruptibleMask(() =>
          Effect.gen(function* () {
            const rollbackSecretChanges = yield* applyProviderEnvironmentSecretChanges(
              persisted.changes,
            );
            const materializedExit = yield* Effect.exit(
              materializeProviderEnvironmentSecrets(next),
            );
            if (Exit.isFailure(materializedExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(materializedExit.cause);
            }
            const writeExit = yield* Effect.exit(writeSettingsAtomically(next, choices));
            if (Exit.isFailure(writeExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(writeExit.cause);
            }
            const nextStored: StoredSettings = { settings: next, choices, trusted: true };
            yield* Cache.set(settingsCache, cacheKey, nextStored);
            yield* notifyCommit(effectiveSettings(nextStored));
            // Publish the secrets from this commit. A slow subscriber must not
            // read a later key with an earlier destination.
            const resolved = effectiveSettings(nextStored, materializedExit.value);
            yield* emitChange(resolved);
            return resolved;
          }),
        );
      }),
    );

  const withSettingsSnapshot: ServerSettingsService["Service"]["withSettingsSnapshot"] = (use) =>
    writeSemaphore.withPermits(1)(
      getSettingsFromCache.pipe(Effect.flatMap(materializeEffectiveSettings), Effect.flatMap(use)),
    );

  const revalidateAndEmit = writeSemaphore.withPermits(1)(
    Effect.gen(function* () {
      yield* Cache.invalidate(settingsCache, cacheKey);
      const settings = yield* getSettingsFromCache;
      yield* notifyCommit(effectiveSettings(settings)).pipe(
        Effect.andThen(materializeEffectiveSettings(settings)),
        Effect.flatMap(emitChange),
        Effect.uninterruptible,
      );
    }),
  );

  const watchFileChanges = (filePath: string) => {
    const directory = pathService.dirname(filePath);
    const fileName = pathService.basename(filePath);
    const resolvedFilePath = pathService.resolve(filePath);
    return fs
      .watch(directory)
      .pipe(
        Stream.filter(
          (event) =>
            event.path === fileName ||
            event.path === filePath ||
            pathService.resolve(directory, event.path) === resolvedFilePath,
        ),
      );
  };

  const startWatcher = Effect.gen(function* () {
    const settingsDir = pathService.dirname(settingsPath);

    yield* fs.makeDirectory(settingsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "prepare-directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));

    // A symlinked settings file is rewritten in its destination's directory,
    // which a watch on the link's directory never sees. The link is resolved
    // again whenever it changes, so repointing it moves the watch along.
    const watchLinkTarget = Effect.gen(function* () {
      const linkTargetPath = yield* resolveSymlinkTarget(settingsPath).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
      if (linkTargetPath === pathService.resolve(settingsPath)) {
        return Option.none<string>();
      }
      yield* fs
        .makeDirectory(pathService.dirname(linkTargetPath), { recursive: true })
        .pipe(Effect.ignore({ log: true }));
      return Option.some(linkTargetPath);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

    const initialLinkTarget = yield* watchLinkTarget;
    const linkTargetEvents = Stream.make(initialLinkTarget).pipe(
      Stream.concat(watchFileChanges(settingsPath).pipe(Stream.mapEffect(() => watchLinkTarget))),
      Stream.changes,
      Stream.switchMap(
        Option.match({
          onNone: () => Stream.empty,
          onSome: (linkTargetPath) =>
            watchFileChanges(linkTargetPath).pipe(Stream.ignore({ log: true })),
        }),
      ),
    );

    // Debounce watch events so the file is fully written before we read it.
    // Editors emit multiple events per save (truncate, write, rename) and
    // `fs.watch` can fire before the content has been flushed to disk.
    const debouncedSettingsEvents = Stream.merge(
      watchFileChanges(settingsPath),
      linkTargetEvents,
    ).pipe(Stream.debounce(Duration.millis(100)));

    yield* Stream.runForEach(debouncedSettingsEvents, () => revalidateAndEmitSafely).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(watcherScope),
      Effect.asVoid,
    );
  });

  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const startup = startWatcher.pipe(
      Effect.andThen(
        writeSemaphore.withPermit(
          Cache.invalidate(settingsCache, cacheKey).pipe(
            Effect.andThen(getSettingsFromCache),
            Effect.flatMap((stored) => notifyCommit(effectiveSettings(stored))),
          ),
        ),
      ),
    );

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  const ensureBitbucketSettingsPatchValid = (patch: ServerSettingsPatch) => {
    const email = patch.bitbucket?.email;
    if (email === undefined) {
      return Effect.void;
    }
    const validation = validateBitbucketAccountEmail(email);
    if (validation.valid) {
      return Effect.void;
    }
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "normalize",
        cause: new Error(validation.error ?? "Invalid Bitbucket account email."),
      }),
    );
  };

  return {
    start,
    ready: Deferred.await(startedDeferred),
    ...(managedPolicy === undefined ? {} : { managedPolicy }),
    getSettings: getSettingsFromCache.pipe(Effect.flatMap(materializeEffectiveSettings)),
    updateSettings: (patch, cloudSpeechKey) =>
      updateAndPersistSettings(
        patch,
        (current) =>
          ensureSecretProviderWritesAllowed(patch, settingsPath).pipe(
            Effect.andThen(ensureBitbucketSettingsPatchValid(patch)),
            Effect.as(applyServerSettingsPatch(current, patch)),
          ),
        cloudSpeechKey,
      ),
    updateProviderInstance: (mutation, patch = {}) =>
      updateAndPersistSettings(
        checkedAccountMutation(mutation) ? defaultAccountPatch(mutation) : patch,
        (current, stored) =>
          Effect.gen(function* () {
            if (checkedAccountMutation(mutation)) {
              return yield* checkedAccountUpdate(
                current,
                yield* materializeEffectiveSettings(stored),
                mutation,
                patch,
                settingsPath,
              );
            }
            yield* ensureProviderInstanceMutationAllowed(current, mutation, settingsPath);
            const patched = applyServerSettingsPatch(current, patch);
            return applyProviderInstanceMutation(patched, mutation);
          }),
      ),
    withSettingsSnapshot,
    observeCommits,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies ServerSettingsService["Service"];
});

export const layer = Layer.effect(ServerSettingsService, make);
export const ServerSettingsLive = layer;
