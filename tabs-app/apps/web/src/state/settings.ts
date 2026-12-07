import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  isBuiltInBrowserProfileId,
  type ResolvedKeybindingsConfig,
  type ServerConfig,
  type ServerConfigUpdatedPayload,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import {
  type ClientSettings,
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
} from "@tabs/contracts/settings";
import { Atom } from "@tabs/client-runtime/state";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { setEnvironmentThemes, refreshTheme } from "../hooks/useTheme";
import { adoptDefaultThemeFromServerConfig } from "../hooks/useDefaultTheme";
import { applyUserTheme } from "../userTheme";
import { ensureNativeApi } from "../nativeApi";
import { isSystemDefaultDeviceId } from "../speech/microphoneOrder";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@tabs/shared/keybindings";
import { appAtomRegistry } from "./atomRegistry";
import {
  LEGACY_WORKSPACE_DETAILS_STORAGE_KEY,
  migrateWorkspaceDetailItems,
  resolveWorkspaceDetailsVisibility,
} from "../components/chat/workspaceDetails";

const CLIENT_SETTINGS_STORAGE_KEY = "tabs:client-settings:v1";
const StoredClientSettings = ClientSettingsSchema.mapFields((fields) => ({
  ...fields,
  voiceMicrophone: Schema.optionalKey(Schema.Unknown),
}));

export const serverConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
  Atom.withLabel("tabs-server-config"),
  Atom.keepAlive,
);

export const serverSettingsAtom = Atom.make((get): ServerSettings => {
  const loaded = get(serverConfigAtom)?.settings;
  if (!loaded) return DEFAULT_SERVER_SETTINGS;
  const mergedProviders = {
    ...DEFAULT_SERVER_SETTINGS.providers,
    ...loaded.providers,
  };
  const anyEnabled = Object.values(mergedProviders).some((p) => p && p.enabled !== false);
  if (!anyEnabled && mergedProviders.codex) {
    mergedProviders.codex = {
      ...mergedProviders.codex,
      enabled: true,
    };
  }
  return {
    ...loaded,
    providers: mergedProviders,
  };
}).pipe(Atom.withLabel("tabs-server-settings"));

export const keybindingsAtom = Atom.make((get): ResolvedKeybindingsConfig => {
  const loaded = get(serverConfigAtom)?.keybindings;
  return loaded && loaded.length > 0
    ? loaded
    : (DEFAULT_RESOLVED_KEYBINDINGS as ResolvedKeybindingsConfig);
}).pipe(Atom.withLabel("tabs-keybindings"));

export const clientSettingsAtom = Atom.make<ClientSettings>(DEFAULT_CLIENT_SETTINGS).pipe(
  Atom.withLabel("tabs-client-settings"),
  Atom.keepAlive,
);

const deletingBrowserProfileIds = new Set<string>();

export function beginBrowserProfileDeletion(profileId: string): (() => void) | undefined {
  if (deletingBrowserProfileIds.has(profileId)) return;
  deletingBrowserProfileIds.add(profileId);
  return () => {
    deletingBrowserProfileIds.delete(profileId);
  };
}

export function isBrowserProfileAvailable(profileId: string): boolean {
  return (
    !deletingBrowserProfileIds.has(profileId) &&
    (isBuiltInBrowserProfileId(profileId) ||
      appAtomRegistry.get(clientSettingsAtom).browserProfiles.some(({ id }) => id === profileId))
  );
}

const workspaceDetailsVisibilityAtom = Atom.make((get) =>
  resolveWorkspaceDetailsVisibility(get(clientSettingsAtom)),
);

export function useWorkspaceDetailsVisibility() {
  return useAtomValue(workspaceDetailsVisibilityAtom);
}

let clientSettingsHydrated = false;
let refreshServerConfigPromise: Promise<ServerConfig | null> | null = null;

export function setServerConfig(config: ServerConfig) {
  appAtomRegistry.set(serverConfigAtom, config);
  setEnvironmentThemes(config.environmentThemes ?? []);
  applyUserTheme(config.settings?.userTheme);
  adoptDefaultThemeFromServerConfig(config);
}

export function applyServerConfigUpdate(payload: ServerConfigUpdatedPayload) {
  if (payload.environmentThemes) setEnvironmentThemes(payload.environmentThemes);
  if (payload.settings) applyUserTheme(payload.settings.userTheme);
  let nextConfig: ServerConfig | null = null;
  appAtomRegistry.update(serverConfigAtom, (config) => {
    if (config === null) return config;
    nextConfig = {
      ...config,
      providers: payload.providers,
      ...(payload.settings ? { settings: payload.settings } : {}),
      ...(payload.environmentThemes ? { environmentThemes: payload.environmentThemes } : {}),
      ...(payload.usageLimitSources ? { usageLimitSources: payload.usageLimitSources } : {}),
    };
    return nextConfig;
  });
  if (nextConfig) {
    adoptDefaultThemeFromServerConfig(nextConfig);
  }
}

export function patchServerSettings(
  patch: ServerSettingsPatch,
  merge: (current: ServerSettings) => ServerSettings,
) {
  appAtomRegistry.update(serverConfigAtom, (config) =>
    config === null ? config : { ...config, settings: merge(config.settings) },
  );
}

export function rollbackServerSettings(previousSettings: ServerSettings) {
  appAtomRegistry.update(serverConfigAtom, (config) =>
    config === null ? config : { ...config, settings: previousSettings },
  );
}

function syncDesktopLanguagePreference(language: string): void {
  if (typeof window === "undefined") return;
  void Promise.resolve(window.desktopBridge?.setLanguagePreference?.(language)).catch(
    () => undefined,
  );
}

export function rollbackClientSettings(previousSettings: ClientSettings) {
  appAtomRegistry.set(clientSettingsAtom, previousSettings);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.diffColorScheme = previousSettings.diffColorScheme;
  }
  syncDesktopLanguagePreference(previousSettings.language);
  try {
    setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, previousSettings, ClientSettingsSchema);
  } catch (error) {
    console.error("[CLIENT_SETTINGS] rollback persist failed", error);
  }
}

export type SettingsSaveStatus = "idle" | "pending" | "saving" | "saved" | "failed";

export interface SettingsPersistenceState {
  status: SettingsSaveStatus;
  error?: string | null;
  lastSavedAt?: number | null;
  failedPatch?: Record<string, any> | null;
  retry?: (() => Promise<boolean>) | null;
}

export const settingsPersistenceAtom = Atom.make<SettingsPersistenceState>({
  status: "idle",
  error: null,
  lastSavedAt: null,
  failedPatch: null,
  retry: null,
}).pipe(Atom.withLabel("tabs-settings-persistence"), Atom.keepAlive);

export function setSettingsPersistence(state: SettingsPersistenceState) {
  appAtomRegistry.set(settingsPersistenceAtom, state);
}

export function updateSettingsPersistence(
  updater: (prev: SettingsPersistenceState) => SettingsPersistenceState,
) {
  appAtomRegistry.update(settingsPersistenceAtom, updater);
}

export function useSettingsPersistence(): SettingsPersistenceState {
  return useAtomValue(settingsPersistenceAtom);
}

export function isClientSettingsHydrated(): boolean {
  return clientSettingsHydrated;
}

export function hydrateClientSettings(force = false) {
  if (clientSettingsHydrated && !force) return;
  clientSettingsHydrated = true;
  try {
    const stored = getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, StoredClientSettings);
    const { voiceMicrophone, ...persisted } = stored ?? {
      ...DEFAULT_CLIENT_SETTINGS,
      voiceMicrophone: undefined,
    };
    let settings = persisted;
    if (settings.voiceMicrophones.length === 0 && typeof voiceMicrophone === "string") {
      const deviceId = voiceMicrophone.trim();
      if (!isSystemDefaultDeviceId(deviceId)) {
        settings = {
          ...settings,
          voiceMicrophones: [{ kind: "device", deviceId, label: "" }, { kind: "default" }],
        };
      }
    }
    if (typeof window !== "undefined") {
      if (settings.threadDetailsItems === undefined) {
        try {
          const legacy = window.localStorage.getItem(LEGACY_WORKSPACE_DETAILS_STORAGE_KEY);
          if (legacy !== null) {
            const threadDetailsItems = migrateWorkspaceDetailItems(settings, JSON.parse(legacy));
            if (threadDetailsItems !== undefined) {
              settings = { ...settings, threadDetailsItems };
              setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
            }
          }
        } catch (error) {
          console.error("[CLIENT_SETTINGS] workspace details migration failed", error);
        }
      }
      const desktopLanguage = window.desktopBridge?.getLanguagePreference?.();
      if (typeof desktopLanguage === "string" && desktopLanguage.trim().length > 0) {
        if (settings.language !== desktopLanguage) {
          settings = { ...settings, language: desktopLanguage };
          setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
        }
      } else if (stored?.language) {
        syncDesktopLanguagePreference(stored.language);
      }
    }
    appAtomRegistry.set(clientSettingsAtom, settings);
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.diffColorScheme = settings.diffColorScheme;
    }
    if (settings.aiProvider && typeof window !== "undefined") {
      void window.desktopBridge?.setAiProvider?.(settings.aiProvider);
    }
  } catch (error) {
    console.error("[CLIENT_SETTINGS] hydrate failed", error);
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
  }
}

export function updateClientSettings(update: (current: ClientSettings) => ClientSettings) {
  hydrateClientSettings();
  appAtomRegistry.update(clientSettingsAtom, (current) => {
    const next = update(current);
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.diffColorScheme = next.diffColorScheme;
    }
    if (next.diffColorScheme && next.diffColorScheme !== current.diffColorScheme) {
      refreshTheme();
    }
    if (next.language !== current.language) {
      syncDesktopLanguagePreference(next.language);
    }
    if (
      next.aiProvider &&
      next.aiProvider !== current.aiProvider &&
      typeof window !== "undefined"
    ) {
      void window.desktopBridge?.setAiProvider?.(next.aiProvider);
    }
    try {
      setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, next, ClientSettingsSchema);
    } catch (error) {
      console.error("[CLIENT_SETTINGS] persist failed", error);
    }
    return next;
  });
}

export function refreshServerConfig(): Promise<ServerConfig | null> {
  if (refreshServerConfigPromise) return refreshServerConfigPromise;
  refreshServerConfigPromise = ensureNativeApi()
    .server.getConfig()
    .then((config) => {
      if (config) {
        setServerConfig(config);
      }
      return config;
    })
    .catch((error) => {
      console.warn("[SERVER_CONFIG] refresh failed", error);
      return null;
    })
    .finally(() => {
      refreshServerConfigPromise = null;
    });
  return refreshServerConfigPromise;
}

export function useServerConfig(): ServerConfig | null {
  const config = useAtomValue(serverConfigAtom);
  useEffect(() => {
    void refreshServerConfig();
  }, []);
  return config;
}

export function useServerSettings(): ServerSettings {
  return useAtomValue(serverSettingsAtom);
}

export function useKeybindings(): ResolvedKeybindingsConfig {
  return useAtomValue(keybindingsAtom);
}

export function useClientSettings(): ClientSettings {
  const settings = useAtomValue(clientSettingsAtom);
  useEffect(() => {
    hydrateClientSettings();
  }, []);
  return settings;
}

if (typeof window !== "undefined") {
  hydrateClientSettings();
}
