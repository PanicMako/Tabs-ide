import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ClientSettings,
  type NativeApi,
  type ServerConfig,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { applyServerSettingsPatch } from "@tabs/shared/serverSettings";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { environmentApi, remoteEnvironmentConfigsAtom } from "../connection/environmentApiRegistry";
import { ensureNativeApi } from "../nativeApi";
import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom, serverConfigAtom } from "../state/settings";
import { updateEnvironmentModelPreferences } from "./useEnvironmentModelPreferences";

vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../nativeApi", () => ({ ensureNativeApi: vi.fn() }));
vi.mock("../state/settings", async () => {
  const { Atom } = await import("@tabs/client-runtime/state");
  const { appAtomRegistry } = await import("../state/atomRegistry");
  const { DEFAULT_CLIENT_SETTINGS } = await import("@tabs/contracts/settings");
  const clientSettingsAtom = Atom.make(DEFAULT_CLIENT_SETTINGS).pipe(Atom.keepAlive);
  return {
    clientSettingsAtom,
    serverConfigAtom: Atom.make<ServerConfig | null>(null).pipe(Atom.keepAlive),
    hydrateClientSettings: vi.fn(),
    updateClientSettings: (update: (settings: ClientSettings) => ClientSettings) =>
      appAtomRegistry.update(clientSettingsAtom, update),
  };
});
vi.mock("../connection/environmentApiRegistry", async () => {
  const { Atom } = await import("@tabs/client-runtime/state");
  const { appAtomRegistry } = await import("../state/atomRegistry");
  const remoteEnvironmentConfigsAtom = Atom.make<ReadonlyMap<string, ServerConfig>>(new Map()).pipe(
    Atom.keepAlive,
  );
  return {
    environmentApi: vi.fn(),
    remoteEnvironmentConfigsAtom,
    applyRemoteSettingsFields: (
      id: string,
      expected: ServerConfig["settings"],
      fields: Partial<ServerConfig["settings"]>,
    ) => {
      appAtomRegistry.update(remoteEnvironmentConfigsAtom, (current) => {
        const config = current.get(id);
        if (config?.settings !== expected) return current;
        return new Map(current).set(id, { ...config, settings: { ...expected, ...fields } });
      });
    },
  };
});

const primaryId = EnvironmentId.make("primary-test");
const remoteId = EnvironmentId.make("remote-test");
const provider = ProviderInstanceId.make("codex");
const legacy = {
  ...DEFAULT_CLIENT_SETTINGS,
  favorites: [{ provider, model: "global-favorite" }],
  providerModelPreferences: {
    [provider]: {
      hiddenModels: ["hidden"],
      modelOrder: ["legacy"],
      favoriteModels: ["legacy"],
      favoritesFirst: true,
    },
  },
};

function fakeServer(environmentId: EnvironmentId, supportsPreferences: boolean) {
  let settings = DEFAULT_SERVER_SETTINGS;
  const getConfig = vi.fn(
    async () =>
      ({
        settings,
        environment: {
          environmentId,
          capabilities: supportsPreferences ? { modelPreferences: true } : {},
        },
      }) as ServerConfig,
  );
  const updateSettings = vi.fn(
    async (patch: ServerSettingsPatch) => (settings = applyServerSettingsPatch(settings, patch)),
  );
  const api = { server: { getConfig, updateSettings } } as unknown as NativeApi;
  return { api, getConfig, updateSettings };
}

describe("environment model preference writes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    appAtomRegistry.set(clientSettingsAtom, legacy);
    appAtomRegistry.set(serverConfigAtom, null);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
  });

  it("queues edits against the remote owner and preserves the other settings", async () => {
    const primary = fakeServer(primaryId, true);
    const remote = fakeServer(remoteId, true);
    vi.mocked(ensureNativeApi).mockReturnValue(primary.api);
    vi.mocked(environmentApi).mockResolvedValue(remote.api);
    appAtomRegistry.set(serverConfigAtom, await primary.getConfig());
    appAtomRegistry.set(
      remoteEnvironmentConfigsAtom,
      new Map([[remoteId, await remote.getConfig()]]),
    );

    const toggle = () =>
      updateEnvironmentModelPreferences(remoteId, (preferences) => ({
        provider,
        setModelFavorite: {
          model: "new",
          favorite: !preferences[provider]?.favoriteModels?.includes("new"),
        },
      }));
    expect(await Promise.all([toggle(), toggle()])).toEqual([true, true]);

    expect(primary.updateSettings).not.toHaveBeenCalled();
    expect(remote.updateSettings).toHaveBeenNthCalledWith(1, {
      migrateModelPreferences: {
        favorites: legacy.favorites,
        providerModelPreferences: legacy.providerModelPreferences,
      },
      updateProviderModelPreference: {
        provider,
        setModelFavorite: { model: "new", favorite: true },
      },
    });
    expect(remote.updateSettings).toHaveBeenNthCalledWith(2, {
      updateProviderModelPreference: {
        provider,
        setModelFavorite: { model: "new", favorite: false },
      },
    });
    expect((await remote.getConfig()).settings.providerModelPreferences).toEqual(
      legacy.providerModelPreferences,
    );
    expect(appAtomRegistry.get(clientSettingsAtom)).toBe(legacy);
  });

  it("keeps edits backed by client storage for a server without model preferences", async () => {
    const older = fakeServer(remoteId, false);
    vi.mocked(environmentApi).mockResolvedValue(older.api);
    appAtomRegistry.set(
      remoteEnvironmentConfigsAtom,
      new Map([[remoteId, await older.getConfig()]]),
    );

    expect(
      await updateEnvironmentModelPreferences(remoteId, () => ({
        provider,
        modelOrder: [],
        favoritesFirst: false,
      })),
    ).toBe(true);

    expect(older.updateSettings).not.toHaveBeenCalled();
    expect(appAtomRegistry.get(clientSettingsAtom)).toMatchObject({
      favorites: legacy.favorites,
      providerModelPreferences: {
        [provider]: { hiddenModels: ["hidden"], modelOrder: [], favoriteModels: ["legacy"] },
      },
    });
  });
});
