import {
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
  type TextGeneratorConfig,
  type TextGeneratorKind,
  type TextGeneratorModel,
} from "@tabs/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ensureNativeApi } from "./nativeApi";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "./providerInstances";

export interface TextGeneratorPreset {
  readonly id: "ollama" | "openai" | "openrouter" | "anthropic" | "custom";
  readonly label: string;
  readonly kind: TextGeneratorKind;
  /** Empty for a custom server, whose URL the user enters. */
  readonly baseUrl: string;
}

export const TEXT_GENERATOR_PRESETS: ReadonlyArray<TextGeneratorPreset> = [
  {
    id: "ollama",
    label: "Ollama",
    kind: "openaiCompatible",
    baseUrl: "http://localhost:11434/v1",
  },
  { id: "openai", label: "OpenAI", kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1" },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openaiCompatible",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    kind: "openaiCompatible",
    baseUrl: "",
  },
];

const BUILT_IN_DRIVER_IDS = [
  "codex",
  "claudeAgent",
  "cursor",
  "copilot",
  "grok",
  "opencode",
  "kilo",
  "droid",
  "antigravity",
  "muse",
  "pi",
  "fx",
] as const;

export function textGeneratorDisplayName(config: TextGeneratorConfig): string {
  if (config.label) return config.label;
  const preset = TEXT_GENERATOR_PRESETS.find(
    (candidate) => candidate.baseUrl === config.baseUrl && candidate.kind === config.kind,
  );
  if (preset) return preset.label;
  try {
    return new URL(config.baseUrl).host;
  } catch {
    return config.baseUrl;
  }
}

/**
 * The service a text generator reaches, which picks its picker icon. It stands in for the driver
 * kind in picker entries only, so generators of one service share an icon and get instance badges.
 */
export function textGeneratorBrand(config: Pick<TextGeneratorConfig, "kind" | "baseUrl">) {
  if (config.kind === "anthropic") return ProviderDriverKind.make("anthropic");
  let url: URL | null = null;
  try {
    url = new URL(config.baseUrl);
  } catch {
    // Invalid URLs fall back to the generic OpenAI-compatible brand.
  }
  const host = url?.hostname ?? "";
  if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) {
    return ProviderDriverKind.make("openrouter");
  }
  if (host === "api.openai.com") return ProviderDriverKind.make("openai");
  if (url?.port === "11434" || host.includes("ollama")) return ProviderDriverKind.make("ollama");
  return ProviderDriverKind.make("openaiCompatible");
}

/**
 * A new text generator id. Selections name a text generator by the same id as a provider
 * instance, so it must not match a configured instance, a driver's default instance, or
 * another text generator.
 */
export function nextTextGeneratorId(
  base: string,
  settings: Pick<ServerSettings, "providerInstances" | "textGenerators">,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId">>,
): ProviderInstanceId {
  const taken = new Set<string>([
    ...Object.keys(settings.providerInstances),
    ...Object.keys(settings.textGenerators),
    ...providers.map((provider) => provider.instanceId),
    ...BUILT_IN_DRIVER_IDS,
  ]);
  let id = base;
  for (let suffix = 2; taken.has(id); suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return ProviderInstanceId.make(id);
}

type ModelsCacheEntry =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly models: ReadonlyArray<TextGeneratorModel> }
  | { readonly status: "error"; readonly error: string };

const modelsCache = new Map<string, ModelsCacheEntry>();
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) listener();
}

function cacheKeyFor(id: ProviderInstanceId, config: TextGeneratorConfig): string {
  return JSON.stringify([id, config.kind, config.baseUrl, config.apiKey]);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchModelsFor(
  id: ProviderInstanceId,
  config: TextGeneratorConfig,
  refresh = false,
): Promise<ModelsCacheEntry> {
  const key = cacheKeyFor(id, config);
  modelsCache.set(key, { status: "loading" });
  notifyListeners();
  try {
    const result = await ensureNativeApi().server.listTextGeneratorModels({
      id,
      ...(refresh ? { refresh: true } : {}),
    });
    const entry: ModelsCacheEntry = { status: "ready", models: result.models };
    modelsCache.set(key, entry);
    notifyListeners();
    return entry;
  } catch (error) {
    const entry: ModelsCacheEntry = { status: "error", error: formatError(error) };
    modelsCache.set(key, entry);
    notifyListeners();
    return entry;
  }
}

/**
 * Has open pickers ask the server again. Needed after a saved key changes: clients only see the
 * redaction marker, so the cache key does not change with it.
 */
export function rereadTextGeneratorModels(
  id: ProviderInstanceId,
  config?: TextGeneratorConfig,
): void {
  if (config) {
    modelsCache.delete(cacheKeyFor(id, config));
  } else {
    for (const key of [...modelsCache.keys()]) {
      if (key.startsWith(`[${JSON.stringify(id)},`)) modelsCache.delete(key);
    }
  }
  notifyListeners();
}

/**
 * Asks the API for its model list again, skipping the server's cache, then has open pickers
 * read it. Resolves to the model count, or the error to show.
 */
export async function refreshTextGeneratorModels(
  id: ProviderInstanceId,
  config?: TextGeneratorConfig,
): Promise<{ readonly count: number } | { readonly error: string }> {
  try {
    const result = await ensureNativeApi().server.listTextGeneratorModels({ id, refresh: true });
    if (config) {
      modelsCache.set(cacheKeyFor(id, config), { status: "ready", models: result.models });
    } else {
      rereadTextGeneratorModels(id);
    }
    notifyListeners();
    return { count: result.models.length };
  } catch (error) {
    return { error: formatError(error) };
  }
}

/** Lists the models unsaved settings reach, to check them before saving. */
export async function checkTextGeneratorConfig(
  id: ProviderInstanceId,
  config: TextGeneratorConfig,
): Promise<{ readonly models: ReadonlyArray<TextGeneratorModel> } | { readonly error: string }> {
  try {
    const result = await ensureNativeApi().server.listTextGeneratorModels({ id, config });
    return { models: result.models };
  } catch (error) {
    return { error: formatError(error) };
  }
}

/**
 * Has a saved generator's model answer a tiny prompt. Some APIs list models without checking the
 * key, so only this proves the key, endpoint, and model together. Resolves to the error, if any.
 */
export async function testTextGeneratorModel(
  id: ProviderInstanceId,
  model: string,
): Promise<string | null> {
  try {
    await ensureNativeApi().server.listTextGeneratorModels({ id, test: true, model });
    return null;
  } catch (error) {
    return formatError(error);
  }
}

/** A saved text generator's model list, shared with the pickers. */
export function useTextGeneratorModels(
  id: ProviderInstanceId,
  config: TextGeneratorConfig,
): ModelsCacheEntry {
  const key = cacheKeyFor(id, config);
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    listeners.add(bump);
    if (!modelsCache.has(key)) {
      void fetchModelsFor(id, config);
    }
    return () => {
      listeners.delete(bump);
    };
  }, [bump, config, id, key]);

  return modelsCache.get(key) ?? { status: "loading" };
}

function toProviderModel(model: TextGeneratorModel): ServerProviderModel {
  return { slug: model.id, name: model.name, isCustom: false, capabilities: null };
}

/** Picker stand-in for a text generator. */
function textGeneratorSnapshot(
  id: ProviderInstanceId,
  config: TextGeneratorConfig,
  entry: ModelsCacheEntry | undefined,
  selectedModels: ReadonlyArray<string>,
): ServerProvider {
  const discovered = entry?.status === "ready" ? entry.models.map(toProviderModel) : [];
  const missing = [...new Set(selectedModels)]
    .filter((slug) => !discovered.some((model) => model.slug === slug))
    .map(
      (slug): ServerProviderModel => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
      }),
    );
  const failure = entry?.status === "error" ? entry.error : undefined;
  return {
    instanceId: id,
    driver: textGeneratorBrand(config),
    displayName: textGeneratorDisplayName(config),
    supportsTextGeneration: true,
    enabled: config.enabled,
    installed: true,
    version: null,
    status: failure === undefined ? "ready" : "error",
    ...(failure === undefined ? {} : { message: failure }),
    auth: { status: "unknown" },
    checkedAt: new Date(0).toISOString(),
    models: [...discovered, ...missing],
    slashCommands: [],
    skills: [],
  };
}

/**
 * The environment's text generation providers plus its enabled text generators, for the pickers
 * that may write text. Text generators replace a provider instance with the same id, as the
 * server does. Selections listed in `selections` keep their model while the list loads.
 */
export function useTextGenerationTargets(input: {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selections: ReadonlyArray<ModelSelection | null | undefined>;
}): {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
} {
  const { settings } = input;
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const generators = useMemo(
    () =>
      (Object.entries(settings.textGenerators) as Array<[ProviderInstanceId, TextGeneratorConfig]>)
        .filter(([, config]) => config.enabled)
        .map(([id, config]) => ({ id, config, key: cacheKeyFor(id, config) })),
    [settings.textGenerators],
  );

  useEffect(() => {
    listeners.add(bump);
    for (const { id, config, key } of generators) {
      if (!modelsCache.has(key)) {
        void fetchModelsFor(id, config);
      }
    }
    return () => {
      listeners.delete(bump);
    };
  }, [bump, generators]);

  const generatorProviders = generators.map(({ id, config, key }) =>
    textGeneratorSnapshot(
      id,
      config,
      modelsCache.get(key),
      input.selections.flatMap((selection) =>
        selection?.instanceId === id && selection.model ? [selection.model] : [],
      ),
    ),
  );
  const providers = input.providers.filter(
    (provider) => !Object.hasOwn(settings.textGenerators, provider.instanceId),
  );
  return {
    providers: [...providers, ...generatorProviders],
    entries: [
      ...sortProviderInstanceEntries(
        applyProviderInstanceSettings(deriveProviderInstanceEntries(providers), settings),
      ),
      ...deriveProviderInstanceEntries(generatorProviders),
    ],
  };
}
