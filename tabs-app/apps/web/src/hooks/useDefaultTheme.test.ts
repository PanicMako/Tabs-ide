import { describe, expect, it } from "vitest";
import {
  adoptDefaultThemeFromServerConfig,
  defaultThemeGeneration,
  defaultThemeToApply,
  resolveDefaultThemeId,
  themeSetsOwnMode,
} from "./useDefaultTheme";
import {
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  readAppearanceModePreference,
  readThemePreference,
} from "./useTheme";
import { DEFAULT_SERVER_SETTINGS } from "@tabs/contracts";

function installMockLocalStorage(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial };
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (key) => (key in store ? store[key]! : null),
    setItem: (key, value) => {
      store[key] = String(value);
    },
    removeItem: (key) => {
      delete store[key];
    },
    clear: () => {
      for (const key of Object.keys(store)) delete store[key];
    },
    key: (index) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
  return store;
}

describe("defaultThemeGeneration", () => {
  it("keeps empty string and empty timestamp silent", () => {
    expect(defaultThemeGeneration({ defaultTheme: "", defaultThemeSetAt: "" })).toBeNull();
  });

  it("treats empty string with a timestamp as an explicit stock-theme generation", () => {
    expect(
      defaultThemeGeneration({ defaultTheme: "", defaultThemeSetAt: "2026-10-01T00:00:00Z" }),
    ).toBe("set:2026-10-01T00:00:00Z");
  });

  it("distinguishes two sets of the same value by timestamp", () => {
    expect(
      defaultThemeGeneration({
        defaultTheme: "dracula",
        defaultThemeSetAt: "2026-10-01T00:00:00Z",
      }),
    ).not.toBe(
      defaultThemeGeneration({
        defaultTheme: "dracula",
        defaultThemeSetAt: "2026-10-02T00:00:00Z",
      }),
    );
  });

  it("falls back to value generation when timestamp is absent", () => {
    expect(defaultThemeGeneration({ defaultTheme: "dracula", defaultThemeSetAt: "" })).toBe(
      "value:dracula",
    );
  });
});

describe("defaultThemeToApply", () => {
  it("ignores already-applied generation even if the user changed theme locally later", () => {
    expect(
      defaultThemeToApply({
        defaultTheme: "dracula",
        defaultThemeSetAt: "2026-10-01T00:00:00Z",
        appliedGeneration: "set:2026-10-01T00:00:00Z",
        hasLocalPreference: true,
      }),
    ).toBeNull();
  });

  it("re-applies on a new timestamp even when local preference exists and theme name matches", () => {
    expect(
      defaultThemeToApply({
        defaultTheme: "dracula",
        defaultThemeSetAt: "2026-10-02T00:00:00Z",
        appliedGeneration: "set:2026-10-01T00:00:00Z",
        hasLocalPreference: true,
      }),
    ).toEqual({ record: "set:2026-10-02T00:00:00Z", theme: "dracula" });
  });

  it("applies stock reset when empty theme arrives with a timestamp", () => {
    expect(
      defaultThemeToApply({
        defaultTheme: "",
        defaultThemeSetAt: "2026-10-02T00:00:00Z",
        appliedGeneration: "set:2026-10-01T00:00:00Z",
        hasLocalPreference: true,
      }),
    ).toEqual({ record: "set:2026-10-02T00:00:00Z", theme: "" });
  });

  it("preserves local preference and records value generation on legacy un-timestamped defaults", () => {
    expect(
      defaultThemeToApply({
        defaultTheme: "dracula",
        defaultThemeSetAt: "",
        appliedGeneration: null,
        hasLocalPreference: true,
      }),
    ).toEqual({ record: "value:dracula", theme: null });
  });

  it("applies un-timestamped default on a fresh device with no local preference", () => {
    expect(
      defaultThemeToApply({
        defaultTheme: "dracula",
        defaultThemeSetAt: "",
        appliedGeneration: null,
        hasLocalPreference: false,
      }),
    ).toEqual({ record: "value:dracula", theme: "dracula" });
  });
});

describe("themeSetsOwnMode", () => {
  const theme = "2026-10-01T00:00:02.000Z";
  const set = (defaultAppearance: string, defaultAppearanceSetAt: string) =>
    themeSetsOwnMode({ defaultThemeSetAt: theme, defaultAppearance, defaultAppearanceSetAt });

  it("gives precedence to whichever timestamp is newer", () => {
    expect(set("", "")).toBe(true);
    expect(set("dark", "2026-10-01T00:00:01.000Z")).toBe(true);
    expect(set("dark", theme)).toBe(false);
    expect(set("dark", "2026-10-01T00:00:03.000Z")).toBe(false);
  });
});

describe("resolveDefaultThemeId & adoptDefaultThemeFromServerConfig", () => {
  it("adopts environment theme + appearance on a fresh device and respects local overrides later", () => {
    const store = installMockLocalStorage();
    adoptDefaultThemeFromServerConfig({
      environment: { environmentId: "env-1", label: "Workstation" } as never,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultTheme: "dracula",
        defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
        defaultAppearance: "dark",
        defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
      },
      environmentThemes: [],
    });

    expect(store[THEME_STORAGE_KEY]).toBe("dracula");
    expect(store[THEME_APPEARANCE_MODE_STORAGE_KEY]).toBe("dark");
    expect(readThemePreference()).toBe("dracula");
    expect(readAppearanceModePreference()).toBe("dark");
  });

  it("waits to resolve published environment themes until environmentThemes includes them", () => {
    const store = installMockLocalStorage();
    const configBase = {
      environment: { environmentId: "env-2", label: "Remote" } as never,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultTheme: "team-ocean",
        defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
        defaultAppearance: "light" as const,
        defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
      },
    };

    adoptDefaultThemeFromServerConfig({ ...configBase, environmentThemes: [] });
    expect(store[THEME_STORAGE_KEY]).toBeUndefined();
    expect(store[THEME_APPEARANCE_MODE_STORAGE_KEY]).toBe("light");

    adoptDefaultThemeFromServerConfig({
      ...configBase,
      environmentThemes: [
        {
          id: "team-ocean",
          name: "Team Ocean",
          appearance: "light",
          accent: "#0070f3",
          canvas: "#f5f8ff",
          colors: {},
        },
      ],
    });
    expect(store[THEME_STORAGE_KEY]).toBe("environment:team-ocean");
    expect(resolveDefaultThemeId("environment:team-ocean", [])).toBeNull();
  });

  it("preserves an existing older device record when receiving un-timestamped defaults", () => {
    const store = installMockLocalStorage({ [THEME_STORAGE_KEY]: "solarized-light" });
    adoptDefaultThemeFromServerConfig({
      environment: { environmentId: "env-3", label: "Legacy" } as never,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultTheme: "dracula",
        defaultThemeSetAt: "",
        defaultAppearance: "",
        defaultAppearanceSetAt: "",
      },
      environmentThemes: [],
    });

    expect(store[THEME_STORAGE_KEY]).toBe("solarized-light");
    expect(readAppearanceModePreference()).toBe("light");
  });
});
