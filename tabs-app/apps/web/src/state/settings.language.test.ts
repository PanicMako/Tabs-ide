import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";

import { appAtomRegistry } from "./atomRegistry";
import {
  clientSettingsAtom,
  hydrateClientSettings,
  rollbackClientSettings,
  updateClientSettings,
} from "./settings";

describe("durable per-device language preference", () => {
  let store: Record<string, string> = {};
  const getLanguagePreference = vi.fn<() => string | null>(() => null);
  const setLanguagePreference = vi.fn<(language: string) => Promise<void>>(() => Promise.resolve());

  const mockStorage = {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };

  beforeAll(() => {
    (globalThis as any).localStorage = mockStorage;
    (globalThis as any).window = {
      localStorage: mockStorage,
      desktopBridge: {
        getLanguagePreference,
        setLanguagePreference,
      },
    };
    (globalThis as any).document = {
      documentElement: {
        dataset: {},
      },
    };
  });

  afterAll(() => {
    delete (globalThis as any).localStorage;
    delete (globalThis as any).window;
    delete (globalThis as any).document;
  });

  beforeEach(() => {
    mockStorage.clear();
    getLanguagePreference.mockReset().mockReturnValue(null);
    setLanguagePreference.mockReset().mockResolvedValue(undefined);
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
  });

  it("hydrates durable language from desktopBridge even when localStorage is empty", () => {
    getLanguagePreference.mockReturnValue("ja");

    hydrateClientSettings(true);

    expect(appAtomRegistry.get(clientSettingsAtom).language).toBe("ja");
    expect(JSON.parse(store["tabs:client-settings:v1"]!).language).toBe("ja");
  });

  it("backfills existing localStorage language into desktopBridge when desktop storage is unset", () => {
    mockStorage.setItem(
      "tabs:client-settings:v1",
      JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, language: "fr" }),
    );

    hydrateClientSettings(true);

    expect(appAtomRegistry.get(clientSettingsAtom).language).toBe("fr");
    expect(setLanguagePreference).toHaveBeenCalledWith("fr");
  });

  it("syncs language updates and rollbacks to desktopBridge", () => {
    hydrateClientSettings(true);

    updateClientSettings((curr) => ({ ...curr, language: "de" }));
    expect(setLanguagePreference).toHaveBeenCalledWith("de");

    rollbackClientSettings({ ...DEFAULT_CLIENT_SETTINGS, language: "es" });
    expect(setLanguagePreference).toHaveBeenCalledWith("es");
  });
});
