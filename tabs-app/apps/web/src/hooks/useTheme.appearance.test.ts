import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
  THEME_STORAGE_KEY,
  commitCustomTheme,
  getThemeSnapshot,
  hasLocalAppearancePreference,
  readAppearanceModePreference,
  readThemeHalves,
  readThemeHalvesRaw,
  readThemePreference,
  restoreThemeSnapshot,
  setAppearanceModePreference,
  setEnvironmentThemes,
  setThemeHalfPreference,
  setThemePreference,
  snapshotThemeState,
} from "./useTheme";
import { DEFAULT_CUSTOM_THEME, THEME_DEFINITIONS } from "../lib/themes";

function setupEnv(systemDark = false) {
  const store: Record<string, string> = {};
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

  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  (globalThis as unknown as { document: Document }).document = {
    documentElement: {
      dataset: {},
      classList: {
        add: (cls: string) => {
          classes.add(cls);
        },
        remove: (cls: string) => {
          classes.delete(cls);
        },
        toggle: (cls: string, force?: boolean) => {
          const next = force === undefined ? !classes.has(cls) : force;
          if (next) classes.add(cls);
          else classes.delete(cls);
          return next;
        },
        contains: (cls: string) => classes.has(cls),
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => attrs.delete(k),
      style: {
        setProperty: (k: string, v: string) => styleProps.set(k, v),
        removeProperty: (k: string) => styleProps.delete(k),
      },
    },
  } as unknown as Document;

  const setThemeCalls: Array<unknown> = [];
  (globalThis as unknown as { window: Window }).window = {
    matchMedia: vi.fn().mockReturnValue({
      matches: systemDark,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    desktopBridge: {
      setTheme: vi.fn((payload: unknown) => {
        setThemeCalls.push(payload);
        return Promise.resolve();
      }),
    },
  } as unknown as Window;

  return { store, classes, attrs, setThemeCalls };
}

describe("useTheme per-device appearance flow", () => {
  beforeEach(() => {
    setEnvironmentThemes([]);
  });

  it("migrates retired theme ids and infers appearanceMode when absent on older devices", () => {
    const { store } = setupEnv(false);
    store[THEME_STORAGE_KEY] = "ink";

    expect(hasLocalAppearancePreference()).toBe(true);
    expect(readThemePreference()).toBe("true-black");
    expect(store[THEME_STORAGE_KEY]).toBe("true-black");
    expect(readAppearanceModePreference()).toBe("dark");

    store[THEME_STORAGE_KEY] = "linen";
    expect(readThemePreference()).toBe("solarized-light");
    expect(readAppearanceModePreference()).toBe("light");
  });

  it("supports independent light/dark palette halves while switching System/Light/Dark", () => {
    const { classes, attrs } = setupEnv(false);
    setThemePreference("system");
    expect(getThemeSnapshot().appearanceMode).toBe("system");
    expect(attrs.get("data-theme")).toBe("tabs-monotone-light");
    expect(classes.has("dark")).toBe(false);

    setThemeHalfPreference("dark", "dracula");
    setThemeHalfPreference("light", "solarized-light");
    expect(readThemeHalves()).toEqual({ dark: "dracula", light: "solarized-light" });
    expect(attrs.get("data-theme")).toBe("solarized-light");

    setAppearanceModePreference("dark");
    expect(attrs.get("data-theme")).toBe("dracula");
    expect(classes.has("dark")).toBe(true);

    setAppearanceModePreference("light");
    expect(attrs.get("data-theme")).toBe("solarized-light");
    expect(classes.has("dark")).toBe(false);
  });

  it("preserves opposite base palette across mode changes when halves are not yet split", () => {
    const { attrs, classes, setThemeCalls } = setupEnv(false);
    setThemePreference("abyss");
    expect(readAppearanceModePreference()).toBe("dark");
    expect(attrs.get("data-theme")).toBe("abyss");

    setAppearanceModePreference("light");
    expect(attrs.get("data-theme")).toBe("tabs-monotone-light");
    expect(classes.has("dark")).toBe(false);

    // Switching back to dark recovers abyss without losing it.
    setAppearanceModePreference("dark");
    expect(attrs.get("data-theme")).toBe("abyss");
    expect(classes.has("dark")).toBe(true);

    // Switching to system sends appearanceMode: "system" to Electron/Code OSS sync.
    setAppearanceModePreference("system");
    const lastCall = setThemeCalls.at(-1) as Record<string, unknown>;
    expect(lastCall).toMatchObject({
      themeId: "tabs-monotone-light",
      preference: "abyss",
      appearanceMode: "system",
    });
  });

  it("preserves unresolved environment halves raw until published environmentThemes arrive", () => {
    const { store, attrs } = setupEnv(false);
    store[THEME_APPEARANCE_MODE_STORAGE_KEY] = "light";
    store[THEME_HALVES_STORAGE_KEY] = JSON.stringify({
      light: "environment:corp-day",
      dark: "dracula",
    });

    expect(readThemeHalves()).toEqual({ dark: "dracula" });
    expect(readThemeHalvesRaw()).toEqual({
      light: "environment:corp-day",
      dark: "dracula",
    });

    // Picking a dark half keeps the unresolved light environment half intact in storage.
    setThemeHalfPreference("dark", "abyss");
    expect(readThemeHalvesRaw()).toEqual({
      light: "environment:corp-day",
      dark: "abyss",
    });

    setEnvironmentThemes([
      {
        id: "corp-day",
        name: "Corp Day",
        appearance: "light",
        accent: "#0055ff",
        canvas: "#ffffff",
        colors: {},
      },
    ]);
    expect(readThemeHalves()).toEqual({
      light: "environment:corp-day",
      dark: "abyss",
    });
    expect(attrs.get("data-theme")).toBe("environment:corp-day");
  });

  it("handles restoreThemeSnapshot cleanly for studio cancel and explicit theme snapshots", () => {
    const { classes, attrs } = setupEnv(true);
    setThemePreference("true-black");
    const snap = snapshotThemeState();

    commitCustomTheme({
      ...DEFAULT_CUSTOM_THEME,
      baseVariant: "light",
      colors: { ...THEME_DEFINITIONS["tabs-light"].colors },
    });
    expect(classes.has("dark")).toBe(false);

    // Explicit snapshot restore overrides current appearance when snapshot theme differs from stored.
    restoreThemeSnapshot({ ...snap, theme: "tabs-light" });
    expect(attrs.get("data-theme")).toBe("tabs-light");
    expect(classes.has("dark")).toBe(false);
  });
});
