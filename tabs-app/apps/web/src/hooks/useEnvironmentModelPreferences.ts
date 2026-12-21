import { useAtomValue } from "@effect/atom-react";
import type {
  ModelPreferences,
  NativeApi,
  ProviderModelPreferencePatch,
  ServerConfig,
  ServerSettings,
  ServerSettingsPatch,
  ServerProvider,
} from "@tabs/contracts";
import {
  applyProviderModelPreferencePatch,
  modelPreferencesMigrationPatch,
  resolveModelPreferences,
} from "@tabs/shared/serverSettings";
import { useCallback, useMemo } from "react";
import { toastManager } from "../components/ui/toast";
import {
  applyRemoteSettingsFields,
  environmentApi,
  environmentConfig,
  onEnvironmentApiRegistryEvent,
  remoteEnvironmentConfigsAtom,
} from "../connection/environmentApiRegistry";
import { ensureNativeApi } from "../nativeApi";
import { appAtomRegistry } from "../state/atomRegistry";
import {
  clientSettingsAtom,
  hydrateClientSettings,
  serverConfigAtom,
  updateClientSettings,
  useClientSettings,
} from "../state/settings";

function owningConfig(
  environmentId: string | undefined,
  primary: ServerConfig | null,
  remote: ReadonlyMap<string, ServerConfig>,
): ServerConfig | null {
  if (
    !environmentId ||
    environmentId === "primary" ||
    primary?.environment.environmentId === environmentId
  ) {
    return primary;
  }
  return remote.get(environmentId) ?? null;
}

export function useEnvironmentModelPreferences(environmentId?: string) {
  const primary = useAtomValue(serverConfigAtom);
  const remote = useAtomValue(remoteEnvironmentConfigsAtom);
  const client = useClientSettings();
  const config = owningConfig(environmentId, primary, remote);
  return useMemo(() => {
    const saved = resolveModelPreferences(config?.settings ?? null, client);
    return config?.environment.capabilities.modelPreferenceOperations
      ? catalogPreferences(config.providers, saved)
      : saved;
  }, [config, client]);
}

// Older catalogs saved some stars under an alias (for example "default").
// Prefer an exact slug on this instance, even when another row claims it as an alias.
const modelNames = new WeakMap<ServerProvider["models"], Map<string, string>>();
function slugFor(models: ServerProvider["models"], name: string) {
  let names = modelNames.get(models);
  if (!names) {
    names = new Map(models.map((model) => [model.slug, model.slug]));
    for (const model of models) {
      for (const alias of model.aliases ?? []) {
        if (!names.has(alias)) names.set(alias, model.slug);
      }
    }
    modelNames.set(models, names);
  }
  return names.get(name) ?? name;
}

type Catalog = ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>;

function savedStars(saved: ModelPreferences, provider: ProviderModelPreferencePatch["provider"]) {
  return new Set([
    ...(saved.providerModelPreferences[provider]?.favoriteModels ?? []),
    ...saved.favorites.filter((row) => row.provider === provider).map((row) => row.model),
  ]);
}

/** Merge the two saved star formats for display only. Pins are local and independent. */
export function catalogPreferences(providers: Catalog, saved: ModelPreferences): ModelPreferences {
  const providerModelPreferences = { ...saved.providerModelPreferences };
  for (const { instanceId, models } of providers) {
    const stars = savedStars(saved, instanceId);
    if (!stars.size) continue;
    const current = providerModelPreferences[instanceId];
    providerModelPreferences[instanceId] = {
      hiddenModels: current?.hiddenModels ?? [],
      modelOrder: current?.modelOrder ?? [],
      ...current,
      favoriteModels: [...new Set([...stars].map((name) => slugFor(models, name)))],
    };
  }
  return { ...saved, providerModelPreferences };
}

function preferenceOperations(
  providers: Catalog,
  saved: ModelPreferences,
  update: ProviderModelPreferencePatch,
): ServerSettingsPatch {
  const { provider, setModelFavorite, setModelHidden, hiddenModels, modelOrder, favoritesFirst } =
    update;
  const stars = new Set<string>();
  if (setModelFavorite) {
    stars.add(setModelFavorite.model);
    const models = providers.find((row) => row.instanceId === provider)?.models;
    if (!setModelFavorite.favorite && models) {
      for (const name of savedStars(saved, provider)) {
        if (slugFor(models, name) === setModelFavorite.model) stars.add(name);
      }
    }
  }
  // A filtered bulk action should never restore a row changed on a second device.
  const hidden = new Map<string, boolean>();
  if (hiddenModels) {
    const before = new Set(saved.providerModelPreferences[provider]?.hiddenModels);
    const after = new Set(hiddenModels);
    for (const model of before) if (!after.has(model)) hidden.set(model, false);
    for (const model of after) if (!before.has(model)) hidden.set(model, true);
  }
  if (setModelHidden) hidden.set(setModelHidden.model, setModelHidden.hidden);
  return {
    ...(setModelFavorite
      ? {
          setModelFavorites: [...stars].map((model) => ({
            provider,
            model,
            favorite: setModelFavorite.favorite,
          })),
        }
      : {}),
    ...(hidden.size
      ? { setModelsHidden: [...hidden].map(([model, hidden]) => ({ provider, model, hidden })) }
      : {}),
    ...(modelOrder ? { setProviderModelOrder: { provider, modelOrder } } : {}),
    ...(favoritesFirst !== undefined
      ? { updateProviderModelPreference: { provider, favoritesFirst } }
      : {}),
  };
}

const writeQueues = new WeakMap<NativeApi, Promise<void>>();

function queueWrite(api: NativeApi, write: () => Promise<void>): Promise<void> {
  const pending = (writeQueues.get(api) ?? Promise.resolve()).then(write);
  const settled = pending.catch(() => undefined);
  writeQueues.set(api, settled);
  void settled.then(() => {
    if (writeQueues.get(api) === settled) writeQueues.delete(api);
  });
  return pending;
}

function applyResult(config: ServerConfig, saved: ServerSettings) {
  const id = config.environment.environmentId;
  appAtomRegistry.update(serverConfigAtom, (primary) => {
    if (primary?.environment.environmentId !== id || primary.settings !== config.settings)
      return primary;
    return {
      ...primary,
      settings: {
        ...primary.settings,
        favorites: saved.favorites,
        providerModelPreferences: saved.providerModelPreferences,
      },
    };
  });
  applyRemoteSettingsFields(id, config.settings, {
    favorites: saved.favorites,
    providerModelPreferences: saved.providerModelPreferences,
  });
}

function currentConfig(environmentId: string | undefined) {
  return owningConfig(
    environmentId,
    appAtomRegistry.get(serverConfigAtom),
    appAtomRegistry.get(remoteEnvironmentConfigsAtom),
  );
}

/** Seed unset fields for each connected environment, using the server's guarded migration patch. */
export function startModelPreferencesMigration(): () => void {
  hydrateClientSettings();
  return onEnvironmentApiRegistryEvent((event) => {
    if (event.type !== "connected") return;
    const target = event.primary ? undefined : event.environmentId;
    void queueWrite(event.api, async () => {
      const config = currentConfig(target) ?? environmentConfig(event.environmentId);
      if (config?.environment.capabilities.modelPreferences !== true) return;
      const migration = modelPreferencesMigrationPatch(
        config.settings,
        appAtomRegistry.get(clientSettingsAtom),
      );
      if (!migration) return;
      applyResult(
        config,
        await event.api.server.updateSettings({ migrateModelPreferences: migration }),
      );
    }).catch((error) => console.warn("Could not migrate model preferences", error));
  });
}

type BuildPreferenceUpdate = (
  preferences: ModelPreferences["providerModelPreferences"],
) => ProviderModelPreferencePatch;

export async function updateEnvironmentModelPreferences(
  environmentId: string | undefined,
  buildUpdate: BuildPreferenceUpdate,
): Promise<boolean> {
  try {
    hydrateClientSettings();
    const isPrimary =
      !environmentId ||
      environmentId === "primary" ||
      currentConfig(undefined)?.environment.environmentId === environmentId;
    const api = isPrimary ? ensureNativeApi() : await environmentApi(environmentId);
    await queueWrite(api, async () => {
      const config = currentConfig(environmentId) ?? (await api.server.getConfig());
      const client = appAtomRegistry.get(clientSettingsAtom);
      if (config.environment.capabilities.modelPreferences !== true) {
        updateClientSettings((current) => ({
          ...current,
          providerModelPreferences: applyProviderModelPreferencePatch(
            current.providerModelPreferences,
            buildUpdate(current.providerModelPreferences),
          ),
        }));
        return;
      }
      const preferences = resolveModelPreferences(config.settings, client);
      const migration = modelPreferencesMigrationPatch(config.settings, client);
      const supportsOperations = config.environment.capabilities.modelPreferenceOperations === true;
      const view = supportsOperations
        ? catalogPreferences(config.providers, preferences)
        : preferences;
      const update = buildUpdate(view.providerModelPreferences);
      const saved = await api.server.updateSettings({
        ...(migration ? { migrateModelPreferences: migration } : {}),
        ...(supportsOperations
          ? preferenceOperations(config.providers, preferences, update)
          : { updateProviderModelPreference: update }),
      });
      applyResult(config, saved);
    });
    return true;
  } catch {
    toastManager.add({
      type: "error",
      title: "Model preferences not saved",
      description: "Try updating the model preferences again.",
    });
    return false;
  }
}

export function useUpdateEnvironmentModelPreferences(environmentId?: string) {
  return useCallback(
    (buildUpdate: BuildPreferenceUpdate) =>
      updateEnvironmentModelPreferences(environmentId, buildUpdate),
    [environmentId],
  );
}
