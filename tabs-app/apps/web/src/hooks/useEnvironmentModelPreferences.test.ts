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
import {
  catalogPreferences,
  updateEnvironmentModelPreferences,
} from "./useEnvironmentModelPreferences";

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

  it("resolves aliases within an account and writes only touched rows to capable hosts", async () => {
    const other = ProviderInstanceId.make("codex_home");
    const model = (slug: string, aliases: string[]) => ({
      slug,
      name: slug,
      aliases,
      isCustom: false,
      capabilities: null,
    });
    const providers = [
      { instanceId: provider, models: [model("flash", ["carbon"]), model("carbon", ["default"])] },
      { instanceId: other, models: [model("flash", ["default"])] },
    ];
    const stored = {
      favorites: [
        { provider, model: "default" },
        { provider, model: "carbon" },
        { provider: other, model: "default" },
      ],
      providerModelPreferences: legacy.providerModelPreferences,
    };
    const catalog = catalogPreferences(providers, stored);
    expect(catalog.providerModelPreferences[provider]?.favoriteModels).toEqual([
      "legacy",
      "carbon",
    ]);
    expect(catalog.providerModelPreferences[other]?.favoriteModels).toEqual(["flash"]);

    const remote = fakeServer(remoteId, true);
    vi.mocked(environmentApi).mockResolvedValue(remote.api);
    await remote.updateSettings({ ...stored });
    const config = await remote.getConfig();
    const stale = {
      ...config,
      providers,
      environment: {
        ...config.environment,
        capabilities: { modelPreferences: true, modelPreferenceOperations: true },
      },
    } as unknown as ServerConfig;
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map([[remoteId, stale]]));
    await remote.updateSettings({ setModelsHidden: [{ provider, model: "mobile", hidden: true }] });
    expect(
      await updateEnvironmentModelPreferences(remoteId, (prefs) => ({
        provider,
        setModelFavorite: {
          model: "carbon",
          favorite: !prefs[provider]?.favoriteModels?.includes("carbon"),
        },
        hiddenModels: ["new"],
        modelOrder: ["carbon"],
      })),
    ).toBe(true);
    expect(remote.updateSettings).toHaveBeenLastCalledWith({
      setModelFavorites: [
        { provider, model: "carbon", favorite: false },
        { provider, model: "default", favorite: false },
      ],
      setModelsHidden: [
        { provider, model: "hidden", hidden: false },
        { provider, model: "new", hidden: true },
      ],
      setProviderModelOrder: { provider, modelOrder: ["carbon"] },
    });
    const saved = (await remote.getConfig()).settings;
    expect(saved.providerModelPreferences?.[provider]?.hiddenModels).toEqual(["mobile", "new"]);
    expect(saved.favorites).toEqual([{ provider: other, model: "default" }]);
    expect(
      await updateEnvironmentModelPreferences(remoteId, () => ({
        provider,
        setModelFavorite: { model: "carbon", favorite: true },
      })),
    ).toBe(true);
    expect((await remote.getConfig()).settings.favorites).toEqual([
      { provider: other, model: "default" },
      { provider, model: "carbon" },
    ]);
    expect(appAtomRegistry.get(clientSettingsAtom)).toBe(legacy);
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
