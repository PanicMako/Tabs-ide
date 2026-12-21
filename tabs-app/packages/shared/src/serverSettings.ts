import type { ModelPreferences, ProviderModelPreferencePatch } from "@tabs/contracts/settings";
import {
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  withIdleCompaction,
  isProviderDriverKind,
  isProviderAvailable,
  resolveProviderInstanceEnabled,
  isProviderTextGenerationCapable,
  normalizeSourceControlHost,
  type ModelSelection,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  type ProjectSettingsOverrides,
  type ProviderDriverKind,
  ProviderInstanceId,
  RuntimeMode,
  type ServerProvider,
  ServerSettings,
  type ServerSettingsPatch,
  SOURCE_CONTROL_HOST_PROVIDERS,
  textGeneratorForSelection,
} from "@tabs/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { deepMerge } from "./Struct.ts";
import { fromLenientJson } from "./schemaJson.ts";
import { createModelSelection } from "./model.ts";
import {
  getBackgroundActivityBaseProfile,
  normalizeBackgroundActivitySettings,
  normalizeServerBackgroundActivitySettings,
  resolveBackgroundActivitySettings,
} from "./backgroundActivitySettings.ts";

/** RuntimeMode literals are ordered from Supervised to Full access. */
export function runtimeModeExceeds(mode: RuntimeMode, ceiling: RuntimeMode | undefined): boolean {
  return (
    ceiling !== undefined &&
    RuntimeMode.literals.indexOf(mode) > RuntimeMode.literals.indexOf(ceiling)
  );
}

export function capRuntimeMode(mode: RuntimeMode, ceiling: RuntimeMode | undefined): RuntimeMode {
  return ceiling !== undefined && runtimeModeExceeds(mode, ceiling) ? ceiling : mode;
}

const ServerSettingsJson = fromLenientJson(ServerSettings);
const decodeServerSettingsJson = Schema.decodeUnknownOption(ServerSettingsJson);

/** @deprecated Read `resolveProjectSettings(...).settings.enableAgentBrowserAccess`. */
export function resolveProjectAgentBrowserAccess(
  settings: Pick<
    ServerSettings,
    "enableAgentBrowserAccess" | "projectAgentBrowserAccessOverrides" | "projectSettingsOverrides"
  >,
  projectId: ProjectId,
): boolean {
  return (
    settings.projectSettingsOverrides[projectId]?.enableAgentBrowserAccess ??
    settings.projectAgentBrowserAccessOverrides[projectId] ??
    settings.enableAgentBrowserAccess
  );
}

/** @deprecated Read `resolveProjectSettings(...).settings.defaultAutoPull`. */
export function resolveProjectAutoPull(
  settings: Pick<
    ServerSettings,
    "defaultAutoPull" | "projectAutoPullOverrides" | "projectSettingsOverrides"
  >,
  projectId: ProjectId,
  legacyAutoPull: boolean | undefined,
): boolean {
  // Existing opt-ins stay enabled until explicitly overridden or reset.
  return (
    settings.projectSettingsOverrides[projectId]?.defaultAutoPull ??
    settings.projectAutoPullOverrides[projectId] ??
    (legacyAutoPull === true || settings.defaultAutoPull)
  );
}

type LegacyProviderSettings = ServerSettings["providers"][keyof ServerSettings["providers"]];

const getLegacyProviderSettings = (
  settings: ServerSettings,
  provider: ProviderDriverKind,
): LegacyProviderSettings | undefined =>
  (settings.providers as Record<string, LegacyProviderSettings | undefined>)[provider];

export function isModelSelectionProviderEnabled(
  settings: ServerSettings,
  selection: ModelSelection | null | undefined,
): boolean {
  if (!selection || !selection.instanceId) {
    return false;
  }
  const generator = textGeneratorForSelection(settings, selection.instanceId);
  if (generator !== undefined) {
    return generator.enabled;
  }
  const instanceConfig = settings.providerInstances[selection.instanceId];
  if (instanceConfig !== undefined) {
    return resolveProviderInstanceEnabled(instanceConfig);
  }

  return (
    isProviderDriverKind(selection.instanceId) &&
    getLegacyProviderSettings(settings, selection.instanceId)?.enabled === true
  );
}

/** Transcript cleanup follows the text generation model unless a usable dedicated model is set. */
export function resolveSpeechPostProcessingModelSelection(
  settings: ServerSettings,
  providers?: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const selection = settings.speechPostProcessingModelSelection;
  if (!selection || !isModelSelectionProviderEnabled(settings, selection)) {
    return settings.textGenerationModelSelection;
  }
  if (providers === undefined || textGeneratorForSelection(settings, selection.instanceId)) {
    return selection;
  }
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return provider?.enabled === true &&
    isProviderAvailable(provider) &&
    isProviderTextGenerationCapable(provider)
    ? selection
    : settings.textGenerationModelSelection;
}

export function resolveSourceControlWriterModelSelection(
  settings: ServerSettings,
  providers?: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const selection = settings.sourceControlWriterModelSelection;
  if (!selection || !isModelSelectionProviderEnabled(settings, selection)) {
    return settings.textGenerationModelSelection;
  }
  if (providers === undefined) {
    return selection;
  }

  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return provider?.enabled === true &&
    isProviderAvailable(provider) &&
    isProviderTextGenerationCapable(provider)
    ? selection
    : settings.textGenerationModelSelection;
}

export interface PersistedServerObservabilitySettings {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
  readonly otlpLogsUrl: string | undefined;
}

function normalizePersistedServerSettingString(
  value: string | null | undefined,
): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function extractPersistedServerObservabilitySettings(input: {
  readonly observability?: {
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
    readonly otlpLogsUrl?: string;
  };
}): PersistedServerObservabilitySettings {
  return {
    otlpTracesUrl: normalizePersistedServerSettingString(input.observability?.otlpTracesUrl),
    otlpMetricsUrl: normalizePersistedServerSettingString(input.observability?.otlpMetricsUrl),
    otlpLogsUrl: normalizePersistedServerSettingString(input.observability?.otlpLogsUrl),
  };
}

export function parsePersistedServerObservabilitySettings(
  raw: string,
): PersistedServerObservabilitySettings {
  const decoded = decodeServerSettingsJson(raw);
  if (Option.isSome(decoded)) {
    return extractPersistedServerObservabilitySettings(decoded.value);
  }
  return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined, otlpLogsUrl: undefined };
}

function shouldReplaceTextGenerationModelSelection(
  patch: ServerSettingsPatch["textGenerationModelSelection"] | undefined,
): boolean {
  return Boolean(patch && (patch.instanceId !== undefined || patch.model !== undefined));
}

function mergeModelSelectionOptionsById(input: {
  current: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
  patch: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }> | undefined;
}): Array<{ id: string; value: string | boolean }> | undefined {
  if (input.patch === undefined) {
    return input.current ? [...input.current] : undefined;
  }
  if (input.patch.length === 0) {
    return undefined;
  }

  const merged = new Map((input.current ?? []).map((selection) => [selection.id, selection.value]));
  for (const selection of input.patch) {
    merged.set(selection.id, selection.value);
  }
  return [...merged.entries()].map(([id, value]) => ({ id, value }));
}

/** Upsert each patched entry; `null` removes it. Entries the patch omits are untouched. */
function mergeSettingsEntries<Value>(
  current: Readonly<Record<string, Value>>,
  patch: Readonly<Record<string, Value | null>>,
): Record<string, Value> {
  const next = new Map(Object.entries(current));
  for (const [id, config] of Object.entries(patch)) {
    if (config === null) {
      next.delete(id);
    } else {
      next.set(id, config);
    }
  }
  return Object.fromEntries(next);
}

function mergeSourceControlHosts(
  current: ServerSettings["sourceControlHosts"],
  patch: NonNullable<ServerSettingsPatch["sourceControlHosts"]>,
): ServerSettings["sourceControlHosts"] {
  const next = { ...current };
  for (const provider of SOURCE_CONTROL_HOST_PROVIDERS) {
    const providerPatch = patch[provider];
    if (providerPatch === undefined) continue;
    const hosts = { ...current[provider].hosts };
    const tokens = { ...current[provider].tokens };

    for (const [key, patch] of Object.entries(providerPatch.hosts ?? {})) {
      const host = normalizeSourceControlHost(key);
      if (host === null) continue;
      if (patch === null) {
        delete hosts[host];
        continue;
      }
      const entry = { ...hosts[host] };
      if (patch.enabled === null) delete entry.enabled;
      else if (patch.enabled !== undefined) entry.enabled = patch.enabled;
      if (patch.account !== undefined) {
        const account = patch.account?.trim();
        if (account) entry.account = account;
        else delete entry.account;
      }
      hosts[host] = entry;
    }

    for (const [key, value] of Object.entries(providerPatch.tokens ?? {})) {
      const host = normalizeSourceControlHost(key);
      if (host === null) continue;
      const token = value?.trim();
      if (token) tokens[host] = token;
      else delete tokens[host];
    }

    next[provider] = { hosts, tokens };
  }
  return next;
}

/**
 * Derived views of `projectSettingsOverrides` for clients that still read
 * the legacy per-key maps. Recomputed on every patch and load so they
 * cannot drift from the generic record.
 */
export function deriveLegacyProjectOverrides(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
): Pick<
  ServerSettings,
  "projectAgentBrowserAccessOverrides" | "projectAutoPullOverrides" | "projectScriptOverrides"
> {
  const projectAgentBrowserAccessOverrides: Record<string, boolean> = {};
  const projectAutoPullOverrides: Record<string, boolean> = {};
  const projectScriptOverrides: Record<string, ServerSettings["defaultProjectScripts"] | null> = {};
  for (const [projectId, entry] of Object.entries(settings.projectSettingsOverrides)) {
    if (entry.enableAgentBrowserAccess !== undefined) {
      projectAgentBrowserAccessOverrides[projectId] = entry.enableAgentBrowserAccess;
    }
    if (entry.defaultAutoPull !== undefined) {
      projectAutoPullOverrides[projectId] = entry.defaultAutoPull;
    }
    if (entry.defaultProjectScripts !== undefined) {
      projectScriptOverrides[projectId] = entry.defaultProjectScripts;
    }
  }
  return { projectAgentBrowserAccessOverrides, projectAutoPullOverrides, projectScriptOverrides };
}

/**
 * Rewrite a patch that still uses the legacy per-key project maps into
 * entries of `projectSettingsOverrides`, so older clients keep editing the
 * values the server actually reads. `null` in a legacy map clears that one
 * override.
 */
function translateLegacyProjectOverridePatch(
  current: Pick<ServerSettings, "projectSettingsOverrides">,
  patch: ServerSettingsPatch,
): ServerSettingsPatch {
  const {
    projectAgentBrowserAccessOverrides,
    projectAutoPullOverrides,
    projectScriptOverrides,
    ...rest
  } = patch;
  if (
    projectAgentBrowserAccessOverrides === undefined &&
    projectAutoPullOverrides === undefined &&
    projectScriptOverrides === undefined
  ) {
    return patch;
  }
  const currentEntries: Readonly<Record<string, ProjectSettingsOverrides>> =
    current.projectSettingsOverrides;
  const entries = new Map<string, ProjectSettingsOverrides | null>(
    Object.entries(rest.projectSettingsOverrides ?? {}),
  );
  // A canonical entry in the same patch is the newer representation; a legacy
  // map must not resurrect a key that entry deliberately omits.
  const canonicalProjectIds = new Set(Object.keys(rest.projectSettingsOverrides ?? {}));
  const applyKey = <K extends ProjectScopedServerSettingKey>(
    map: Readonly<Record<string, ProjectSettingsOverrides[K] | null>> | undefined,
    key: K,
  ) => {
    if (map === undefined) return;
    for (const [projectId, value] of Object.entries(map)) {
      if (canonicalProjectIds.has(projectId)) continue;
      const entry: ProjectSettingsOverrides = {
        ...(entries.get(projectId) ?? currentEntries[projectId]),
      };
      if (value === null || value === undefined) {
        delete entry[key];
      } else {
        entry[key] = value;
      }
      entries.set(projectId, Object.keys(entry).length === 0 ? null : entry);
    }
  };
  applyKey(projectAgentBrowserAccessOverrides, "enableAgentBrowserAccess");
  applyKey(projectAutoPullOverrides, "defaultAutoPull");
  applyKey(projectScriptOverrides, "defaultProjectScripts");
  return {
    ...rest,
    projectSettingsOverrides: Object.fromEntries(entries),
  } as ServerSettingsPatch;
}

export function applyServerSettingsPatch(
  current: ServerSettings,
  rawPatch: ServerSettingsPatch,
): ServerSettings {
  const patch = translateLegacyProjectOverridePatch(current, rawPatch);
  const selectionPatch = patch.textGenerationModelSelection;
  const {
    automaticGitFetchInterval,
    providerHealthRefreshInterval,
    backgroundActivityProfile,
    backgroundActivity,
    worktreeCleanup: worktreeCleanupPatch,
    // Merged per entry below; its `null` removals must not reach deepMerge.
    usageLimitSources: usageLimitSourcesPatch,
    textGenerators: textGeneratorsPatch,
    secretProviders: secretProvidersPatch,
    sourceControlHosts: sourceControlHostsPatch,
    usagePriceOverrides: usagePriceOverridesPatch,
    usageModelAliases: usageModelAliasesPatch,
    usageModelFilter: usageModelFilterPatch,
    // Entry replacement: deepMerge would keep keys the client meant to clear.
    projectSettingsOverrides: projectSettingsOverridesPatch,
    // Replaced whole, so a reset or a removed color does not survive a merge.
    userTheme: userThemePatch,
    // Replaced whole, so a cleared role override does not survive a merge.
    subagentModels: subagentModelsPatch,
    // Replaced whole: a deleted or reordered command must not survive a merge.
    terminalQuickCommands: terminalQuickCommandsPatch,
    hiddenThreadTags: hiddenThreadTagsPatch,
    favorites,
    providerModelPreferences,
    updateProviderModelPreference,
    setModelFavorites,
    setModelsHidden,
    setProviderModelOrder,
    migrateModelPreferences,
    // Already translated into `projectSettingsOverrides` above; the legacy
    // maps are derived views and must never be merged directly.
    projectAgentBrowserAccessOverrides: _legacyBrowserAccess,
    projectAutoPullOverrides: _legacyAutoPull,
    // Handle defaultThreadEnvMode explicitly to prevent null leaking into deepMerge
    defaultThreadEnvMode: defaultThreadEnvModePatch,
    idleCompaction,
    compactIdleThreads,
    ...patchForMerge
  } = patch;
  const currentBackgroundActivity = normalizeServerBackgroundActivitySettings(current);
  const backgroundActivityPatch =
    backgroundActivityProfile !== undefined
      ? {
          schemaVersion: 1 as const,
          profile:
            automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
              ? ("custom" as const)
              : backgroundActivityProfile,
          ...(automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
            ? { baseProfile: backgroundActivityProfile }
            : {}),
          overrides: {
            ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
            ...(providerHealthRefreshInterval !== undefined
              ? { providerHealthRefreshInterval }
              : {}),
          },
        }
      : automaticGitFetchInterval !== undefined || providerHealthRefreshInterval !== undefined
        ? {
            schemaVersion: 1 as const,
            profile: "custom" as const,
            baseProfile: getBackgroundActivityBaseProfile(currentBackgroundActivity),
            overrides: {
              ...(currentBackgroundActivity.profile === "custom"
                ? currentBackgroundActivity.overrides
                : {}),
              ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
              ...(providerHealthRefreshInterval !== undefined
                ? { providerHealthRefreshInterval }
                : {}),
            },
          }
        : undefined;
  const next = deepMerge(current, patchForMerge);
  const initialModelPreferences =
    providerModelPreferences ??
    current.providerModelPreferences ??
    migrateModelPreferences?.providerModelPreferences ??
    null;
  const initialFavorites =
    favorites ?? current.favorites ?? migrateModelPreferences?.favorites ?? null;
  const preferences = updateProviderModelPreference
    ? applyProviderModelPreferencePatch(initialModelPreferences, updateProviderModelPreference)
    : initialModelPreferences;
  // Older Tabs clients write a single star. Keep both representations in step
  // when they edit a row that a newer client may also have starred.
  const singleStar = updateProviderModelPreference?.setModelFavorite;
  const stars = singleStar
    ? [
        { provider: updateProviderModelPreference.provider, ...singleStar },
        ...(setModelFavorites ?? []),
      ]
    : setModelFavorites;
  const nextWithReplacementsBase = {
    ...next,
    ...(patch.offeredSourceControlProviders &&
    Object.keys(patch.offeredSourceControlProviders).length === 0
      ? { offeredSourceControlProviders: {} }
      : {}),
    favorites: applyFavoriteChanges(initialFavorites, stars),
    providerModelPreferences: applyModelOperations(
      preferences,
      setModelFavorites,
      setModelsHidden,
      setProviderModelOrder,
    ),
    ...(userThemePatch !== undefined ? { userTheme: userThemePatch } : {}),
    ...(subagentModelsPatch !== undefined ? { subagentModels: subagentModelsPatch } : {}),
    ...(terminalQuickCommandsPatch !== undefined
      ? { terminalQuickCommands: terminalQuickCommandsPatch }
      : {}),
    ...(hiddenThreadTagsPatch !== undefined ? { hiddenThreadTags: hiddenThreadTagsPatch } : {}),
    ...(defaultThreadEnvModePatch !== undefined
      ? { defaultThreadEnvMode: defaultThreadEnvModePatch ?? "local" }
      : {}),
    ...(worktreeCleanupPatch === undefined
      ? {}
      : {
          worktreeCleanup:
            worktreeCleanupPatch?.mode === "custom"
              ? {
                  mode: "custom" as const,
                  rules: {
                    worktreeAfterDays: next.storageCleanup.worktreeAfterDays,
                    worktreeOnMerge: next.storageCleanup.worktreeOnMerge,
                    worktreeOnDelete: next.storageCleanup.worktreeOnDelete,
                    worktreeUnchanged: next.storageCleanup.worktreeUnchanged,
                    ...(current.worktreeCleanup?.mode === "custom"
                      ? current.worktreeCleanup.rules
                      : {}),
                    ...worktreeCleanupPatch.rules,
                  },
                }
              : worktreeCleanupPatch,
        }),
    ...(backgroundActivity !== undefined
      ? {
          backgroundActivity: {
            ...deepMerge(currentBackgroundActivity, backgroundActivity),
            ...(backgroundActivity.overrides !== undefined
              ? { overrides: backgroundActivity.overrides }
              : {}),
          },
        }
      : { backgroundActivity: currentBackgroundActivity }),
    ...(backgroundActivity === undefined && backgroundActivityPatch !== undefined
      ? { backgroundActivity: backgroundActivityPatch }
      : {}),
    ...(patch.providerInstances !== undefined
      ? { providerInstances: patch.providerInstances }
      : {}),
    ...(patch.worktreesDirectory !== undefined &&
    patch.worktreesDirectory !== current.worktreesDirectory
      ? {
          previousWorktreesDirectories: [
            ...current.previousWorktreesDirectories.filter(
              (directory) => directory !== patch.worktreesDirectory,
            ),
            ...(current.worktreesDirectory !== "" &&
            !current.previousWorktreesDirectories.includes(current.worktreesDirectory)
              ? [current.worktreesDirectory]
              : []),
          ],
        }
      : {}),
    ...(projectSettingsOverridesPatch !== undefined
      ? {
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(
              mergeSettingsEntries(current.projectSettingsOverrides, projectSettingsOverridesPatch),
            ).filter(([, entry]) => Object.keys(entry).length > 0),
          ),
        }
      : {}),
    ...(patch.defaultModelSelection !== undefined
      ? { defaultModelSelection: patch.defaultModelSelection }
      : {}),
    ...(patch.defaultProjectScripts !== undefined
      ? { defaultProjectScripts: patch.defaultProjectScripts }
      : {}),
    ...(secretProvidersPatch !== undefined
      ? { secretProviders: mergeSettingsEntries(current.secretProviders, secretProvidersPatch) }
      : {}),
    ...(sourceControlHostsPatch !== undefined
      ? {
          sourceControlHosts: mergeSourceControlHosts(
            current.sourceControlHosts,
            sourceControlHostsPatch,
          ),
        }
      : {}),
    ...(usageLimitSourcesPatch !== undefined
      ? {
          usageLimitSources: mergeSettingsEntries(
            current.usageLimitSources,
            usageLimitSourcesPatch,
          ),
        }
      : {}),
    ...(textGeneratorsPatch !== undefined
      ? {
          textGenerators: mergeSettingsEntries(current.textGenerators, textGeneratorsPatch),
        }
      : {}),
    ...(usagePriceOverridesPatch !== undefined
      ? {
          usagePriceOverrides: mergeSettingsEntries(
            current.usagePriceOverrides,
            usagePriceOverridesPatch,
          ),
        }
      : {}),
    ...(usageModelAliasesPatch !== undefined
      ? {
          usageModelAliases: mergeSettingsEntries(
            current.usageModelAliases,
            usageModelAliasesPatch,
          ),
        }
      : {}),
    ...(usageModelFilterPatch !== undefined ? { usageModelFilter: usageModelFilterPatch } : {}),
    ...(patch.sourceControlWriterModelSelection !== undefined
      ? { sourceControlWriterModelSelection: patch.sourceControlWriterModelSelection }
      : {}),
    ...(patch.speechPostProcessingModelSelection !== undefined
      ? { speechPostProcessingModelSelection: patch.speechPostProcessingModelSelection }
      : {}),
    ...(automaticGitFetchInterval !== undefined ? { automaticGitFetchInterval } : {}),
    ...(providerHealthRefreshInterval !== undefined ? { providerHealthRefreshInterval } : {}),
  };
  const currentCompaction = globalIdleCompaction(current);
  const nextCompaction =
    idleCompaction ??
    (typeof compactIdleThreads === "string"
      ? compactIdleThreads
      : compactIdleThreads === true
        ? "beforeCacheExpires"
        : compactIdleThreads === false && currentCompaction === "beforeCacheExpires"
          ? "onReturn"
          : undefined);
  const normalizedBackgroundActivity = normalizeBackgroundActivitySettings(
    nextWithReplacementsBase.backgroundActivity,
  );
  const resolvedBackgroundActivity = resolveBackgroundActivitySettings(
    normalizedBackgroundActivity,
  );
  const nextWithReplacements = {
    ...(nextCompaction === undefined
      ? nextWithReplacementsBase
      : withIdleCompaction(nextWithReplacementsBase, nextCompaction)),
    ...deriveLegacyProjectOverrides(nextWithReplacementsBase),
    backgroundActivity: normalizedBackgroundActivity,
    automaticGitFetchInterval: resolvedBackgroundActivity.automaticGitFetchInterval,
    providerHealthRefreshInterval: resolvedBackgroundActivity.providerHealthRefreshInterval,
    backgroundActivityProfile: resolvedBackgroundActivity.profile,
  };
  if (!selectionPatch) {
    return nextWithReplacements;
  }

  const fallbackSelection = current.textGenerationModelSelection ??
    DEFAULT_SERVER_SETTINGS.textGenerationModelSelection ?? {
      instanceId: "codex" as ProviderInstanceId,
      model: "gpt-5.4-mini",
      options: [],
    };
  const instanceId = selectionPatch.instanceId ?? fallbackSelection.instanceId;
  const model = selectionPatch.model ?? fallbackSelection.model;
  const options = shouldReplaceTextGenerationModelSelection(selectionPatch)
    ? selectionPatch.options
    : mergeModelSelectionOptionsById({
        current: fallbackSelection.options,
        patch: selectionPatch.options,
      });

  return {
    ...nextWithReplacements,
    textGenerationModelSelection: createModelSelection(instanceId, model, options),
  };
}

type FavoriteChanges = ServerSettingsPatch["setModelFavorites"];
type VisibilityChanges = ServerSettingsPatch["setModelsHidden"];

function applyFavoriteChanges(initial: ServerSettings["favorites"], changes: FavoriteChanges) {
  if (!changes?.length) return initial;
  const key = (provider: string, model: string) => JSON.stringify([provider, model]);
  const rows = new Map((initial ?? []).map((row) => [key(row.provider, row.model), row]));
  for (const { provider, model, favorite } of changes) {
    if (favorite) rows.set(key(provider, model), { provider, model });
    else rows.delete(key(provider, model));
  }
  return [...rows.values()];
}

// Group rows once so a bulk edit of a large catalog does not copy all of the
// user's hidden models for every row. Each change is scoped by instance ID.
function applyModelOperations(
  initial: ServerSettings["providerModelPreferences"],
  stars: FavoriteChanges,
  visibility: VisibilityChanges,
  order: ServerSettingsPatch["setProviderModelOrder"],
): ServerSettings["providerModelPreferences"] {
  if (!stars?.length && !visibility?.length && !order) return initial;
  const updated = { ...initial };
  const edits = new Map<ProviderInstanceId, { hidden: Set<string>; favorite: Set<string> }>();
  function edit(provider: ProviderInstanceId) {
    let entry = edits.get(provider);
    if (!entry) {
      const current = Object.hasOwn(updated, provider) ? updated[provider] : undefined;
      entry = {
        hidden: new Set(current?.hiddenModels),
        favorite: new Set(current?.favoriteModels),
      };
      edits.set(provider, entry);
    }
    return entry;
  }
  for (const { provider, model, favorite } of stars ?? []) {
    const set = edit(provider).favorite;
    if (favorite) set.add(model);
    else set.delete(model);
  }
  for (const { provider, model, hidden } of visibility ?? []) {
    const set = edit(provider).hidden;
    if (hidden) set.add(model);
    else set.delete(model);
  }
  if (order) edit(order.provider);
  for (const [provider, { hidden, favorite }] of edits) {
    const current = Object.hasOwn(updated, provider) ? updated[provider] : undefined;
    const modelOrder =
      provider === order?.provider ? [...new Set(order.modelOrder)] : (current?.modelOrder ?? []);
    if (!hidden.size && !favorite.size && !modelOrder.length && !current?.favoritesFirst) {
      delete updated[provider];
      continue;
    }
    updated[provider] = {
      modelOrder,
      hiddenModels: [...hidden],
      ...(favorite.size ? { favoriteModels: [...favorite] } : {}),
      ...(current?.favoritesFirst ? { favoritesFirst: true } : {}),
    };
  }
  return updated;
}

export function resolveModelPreferences(
  settings: Pick<ServerSettings, keyof ModelPreferences> | null,
  legacy: ModelPreferences,
): ModelPreferences {
  return {
    favorites: settings?.favorites ?? legacy.favorites,
    providerModelPreferences: settings?.providerModelPreferences ?? legacy.providerModelPreferences,
  };
}

export function modelPreferencesMigrationPatch(
  settings: Pick<ServerSettings, keyof ModelPreferences>,
  legacy: ModelPreferences,
): ServerSettingsPatch["migrateModelPreferences"] {
  const favorites =
    settings.favorites == null && legacy.favorites.length > 0 ? legacy.favorites : undefined;
  const providerModelPreferences =
    settings.providerModelPreferences == null &&
    Object.keys(legacy.providerModelPreferences).length > 0
      ? legacy.providerModelPreferences
      : undefined;
  return favorites === undefined && providerModelPreferences === undefined
    ? undefined
    : {
        ...(favorites === undefined ? {} : { favorites }),
        ...(providerModelPreferences === undefined ? {} : { providerModelPreferences }),
      };
}

export function applyProviderModelPreferencePatch(
  preferences: ModelPreferences["providerModelPreferences"] | null,
  patch: ProviderModelPreferencePatch,
): ModelPreferences["providerModelPreferences"] {
  const { provider, hiddenModels, modelOrder, favoritesFirst, setModelHidden, setModelFavorite } =
    patch;
  const { [provider]: current, ...otherProviders } = preferences ?? {};
  const currentHidden = hiddenModels ?? current?.hiddenModels ?? [];
  const currentFavorites = current?.favoriteModels;
  const nextHidden = setModelHidden
    ? updateModelList(currentHidden, setModelHidden.model, setModelHidden.hidden)
    : currentHidden;
  const nextFavorites = setModelFavorite
    ? updateModelList(currentFavorites ?? [], setModelFavorite.model, setModelFavorite.favorite)
    : currentFavorites;
  const nextOrder = modelOrder ?? current?.modelOrder ?? [];
  const nextFavoritesFirst =
    favoritesFirst === false ? undefined : (favoritesFirst ?? current?.favoritesFirst);
  if (
    nextHidden.length === 0 &&
    nextOrder.length === 0 &&
    (nextFavorites?.length ?? 0) === 0 &&
    nextFavoritesFirst !== true
  )
    return otherProviders;
  return {
    ...otherProviders,
    [provider]: {
      hiddenModels: nextHidden,
      modelOrder: nextOrder,
      ...(nextFavoritesFirst === undefined ? {} : { favoritesFirst: nextFavoritesFirst }),
      ...(nextFavorites === undefined || (setModelFavorite && nextFavorites.length === 0)
        ? {}
        : { favoriteModels: nextFavorites }),
    },
  };
}

function updateModelList(models: ReadonlyArray<string>, model: string, include: boolean) {
  if (!include) return models.filter((item) => item !== model);
  return models.includes(model) ? models : [...models, model];
}
