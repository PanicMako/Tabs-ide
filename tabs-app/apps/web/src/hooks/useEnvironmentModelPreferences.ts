import { useAtomValue } from "@effect/atom-react";
import type {
  ModelPreferences,
  NativeApi,
  ProviderModelPreferencePatch,
  ServerConfig,
  ServerSettings,
} from "@tabs/contracts";
import {
  applyProviderModelPreferencePatch,
  modelPreferencesMigrationPatch,
  resolveModelPreferences,
} from "@tabs/shared/serverSettings";
import { useCallback } from "react";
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
  return resolveModelPreferences(
    owningConfig(environmentId, primary, remote)?.settings ?? null,
    client,
  );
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
      const saved = await api.server.updateSettings({
        ...(migration ? { migrateModelPreferences: migration } : {}),
        updateProviderModelPreference: buildUpdate(preferences.providerModelPreferences),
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
