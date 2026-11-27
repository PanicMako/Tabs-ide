import { useSettingsLabsStore } from "../stores/settingsLabsStore";
import { interfaceStudyTheme } from "../lib/interfaceStudy";
import "../interface-study.css";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { evaluateThemeTokens, ensureMinContrast } from "@tabs/shared/themeDerivation";
import {
  DEFAULT_CUSTOM_THEME,
  DEFAULT_FONT_PREFERENCES,
  upgradeFontPreferences,
  resolveFontTypography,
  DEFAULT_THEME_ID,
  DEFAULT_DARK_THEME_ID,
  RETIRED_THEME_REPLACEMENTS,
  THEME_DEFINITIONS,
  getOptimalPrimaryForeground,
  type CustomThemeConfig,
  type FontPreferences,
  type ThemeId,
  type ThemePreference,
} from "../lib/themes";
import type { EnvironmentTheme } from "@tabs/contracts";

export type ThemeAppearance = "light" | "dark";
export type ThemePreferenceMode = ThemeAppearance | "system";
export type ThemeHalves = {
  readonly light?: ThemePreference;
  readonly dark?: ThemePreference;
};

export const THEME_STORAGE_KEY = "tabs:theme";
export const THEME_APPEARANCE_MODE_STORAGE_KEY = "tabs:theme-appearance-mode";
export const THEME_HALVES_STORAGE_KEY = "tabs:theme-halves:v1";
export const ENVIRONMENT_THEMES_STORAGE_KEY = "tabs:environment-themes:v1";

type ThemeSnapshot = {
  theme: ThemePreference;
  appearanceMode: ThemePreferenceMode;
  themeHalves: ThemeHalves;
  activeThemeId: ThemePreference;
  systemDark: boolean;
  revision: number;
  customConfig: CustomThemeConfig;
  fontPreferences: FontPreferences;
};

const STORAGE_KEY = THEME_STORAGE_KEY;
const CUSTOM_STORAGE_KEY = "tabs:custom-theme";
const FONT_PREFERENCES_STORAGE_KEY = "tabs:font-preferences";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

let listeners: Array<() => void> = [];
let lastSnapshot: ThemeSnapshot | null = null;
let themeRevision = 0;
let lastDesktopThemeSignature: string | null = null;
let previewThemeSyncTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPreviewThemeSync: {
  readonly themeId: string;
  readonly preference: ThemePreference;
  readonly appearanceMode: ThemePreferenceMode;
  readonly customConfig?: CustomThemeConfig;
  readonly fontPreferences: FontPreferences;
} | null = null;
let transitionCleanupFrame: number | null = null;
let environmentThemes: ReadonlyArray<EnvironmentTheme> = readCachedEnvironmentThemes();

function readCachedEnvironmentThemes(): ReadonlyArray<EnvironmentTheme> {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(ENVIRONMENT_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is EnvironmentTheme =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { id?: unknown }).id === "string",
    );
  } catch {
    return [];
  }
}

export function getEnvironmentThemes(): ReadonlyArray<EnvironmentTheme> {
  return environmentThemes.length > 0 ? environmentThemes : readCachedEnvironmentThemes();
}

export function setEnvironmentThemes(next: ReadonlyArray<EnvironmentTheme>) {
  const prev = getEnvironmentThemes();
  if (JSON.stringify(prev) === JSON.stringify(next)) return;
  environmentThemes = next;
  if (typeof localStorage !== "undefined") {
    try {
      if (next.length === 0) {
        localStorage.removeItem(ENVIRONMENT_THEMES_STORAGE_KEY);
      } else {
        localStorage.setItem(ENVIRONMENT_THEMES_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // Cache persistence is best-effort.
    }
  }
  const stored = getStoredPreference();
  const halves = readThemeHalvesRaw();
  if (
    stored.startsWith("environment:") ||
    halves.light?.startsWith("environment:") ||
    halves.dark?.startsWith("environment:")
  ) {
    applyTheme(stored, true);
  }
  emitChange();
}

function emitChange() {
  themeRevision += 1;
  lastSnapshot = null;
  for (const listener of listeners) listener();
}

function getSystemDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(MEDIA_QUERY).matches;
}

export function getStoredDiffColorScheme(): "red-green" | "blue-orange" {
  if (typeof document !== "undefined" && document.documentElement?.dataset?.diffColorScheme) {
    const ds = document.documentElement.dataset.diffColorScheme;
    if (ds === "blue-orange" || ds === "red-green") return ds;
  }
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("tabs:client-settings:v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.diffColorScheme === "blue-orange" || parsed?.diffColorScheme === "red-green") {
          return parsed.diffColorScheme;
        }
      }
    }
  } catch {}
  return "red-green";
}

export function refreshTheme() {
  applyTheme(getStoredPreference(), false);
}

export function getStoredFontPreferences(): FontPreferences {
  return upgradeFontPreferences(readStoredFontPreferences());
}

function readStoredFontPreferences(): FontPreferences {
  try {
    if (typeof localStorage !== "undefined") {
      const clientSettingsRaw = localStorage.getItem("tabs:client-settings:v1");
      const clientFontSettings: Partial<FontPreferences> = {};
      if (clientSettingsRaw) {
        try {
          const parsed = JSON.parse(clientSettingsRaw);
          if (parsed) {
            if (parsed.fontFamilySans) clientFontSettings.uiFont = parsed.fontFamilySans;
            if (parsed.fontFamilyCode) clientFontSettings.editorFont = parsed.fontFamilyCode;
            if (typeof parsed.fontSizeInterface === "number")
              clientFontSettings.fontSizeInterface = parsed.fontSizeInterface;
            if (typeof parsed.fontSizeCode === "number")
              clientFontSettings.fontSizeCode = parsed.fontSizeCode;
            if (typeof parsed.fontSizePrompt === "number")
              clientFontSettings.fontSizePrompt = parsed.fontSizePrompt;
          }
        } catch {}
      }

      const raw = localStorage.getItem(FONT_PREFERENCES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            uiFont: parsed.uiFont || clientFontSettings.uiFont || DEFAULT_FONT_PREFERENCES.uiFont,
            headingFont:
              parsed.headingFont ||
              parsed.uiFont ||
              clientFontSettings.uiFont ||
              DEFAULT_FONT_PREFERENCES.headingFont,
            ...(typeof parsed.sectionFont === "string" && parsed.sectionFont.trim()
              ? { sectionFont: parsed.sectionFont }
              : {}),
            ...(typeof parsed.supportingFont === "string" && parsed.supportingFont.trim()
              ? { supportingFont: parsed.supportingFont }
              : {}),
            editorFont:
              parsed.editorFont ||
              clientFontSettings.editorFont ||
              DEFAULT_FONT_PREFERENCES.editorFont,
            fontSizeInterface:
              clientFontSettings.fontSizeInterface ??
              parsed.fontSizeInterface ??
              DEFAULT_FONT_PREFERENCES.fontSizeInterface,
            fontSizeCode:
              clientFontSettings.fontSizeCode ??
              parsed.fontSizeCode ??
              DEFAULT_FONT_PREFERENCES.fontSizeCode,
            fontSizePrompt:
              clientFontSettings.fontSizePrompt ??
              parsed.fontSizePrompt ??
              DEFAULT_FONT_PREFERENCES.fontSizePrompt,
          };
        }
      }

      if (Object.keys(clientFontSettings).length > 0) {
        return {
          uiFont: clientFontSettings.uiFont || DEFAULT_FONT_PREFERENCES.uiFont,
          headingFont: clientFontSettings.uiFont || DEFAULT_FONT_PREFERENCES.headingFont,
          editorFont: clientFontSettings.editorFont || DEFAULT_FONT_PREFERENCES.editorFont,
          fontSizeInterface:
            clientFontSettings.fontSizeInterface ?? DEFAULT_FONT_PREFERENCES.fontSizeInterface,
          fontSizeCode: clientFontSettings.fontSizeCode ?? DEFAULT_FONT_PREFERENCES.fontSizeCode,
          fontSizePrompt:
            clientFontSettings.fontSizePrompt ?? DEFAULT_FONT_PREFERENCES.fontSizePrompt,
        };
      }
    }
    const customConfig = getStoredCustomThemeConfig();
    if (customConfig && customConfig.fonts) {
      return {
        uiFont: customConfig.fonts.uiFont || DEFAULT_FONT_PREFERENCES.uiFont,
        headingFont:
          customConfig.fonts.headingFont ||
          customConfig.fonts.uiFont ||
          DEFAULT_FONT_PREFERENCES.headingFont,
        sectionFont: customConfig.fonts.sectionFont,
        supportingFont: customConfig.fonts.supportingFont,
        editorFont: customConfig.fonts.editorFont || DEFAULT_FONT_PREFERENCES.editorFont,
        fontSizeInterface: DEFAULT_FONT_PREFERENCES.fontSizeInterface,
        fontSizeCode: DEFAULT_FONT_PREFERENCES.fontSizeCode,
        fontSizePrompt: DEFAULT_FONT_PREFERENCES.fontSizePrompt,
      };
    }
  } catch (err) {
    // Ignore JSON errors
  }
  return DEFAULT_FONT_PREFERENCES;
}

export function getStoredCustomThemeConfig(): CustomThemeConfig {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_CUSTOM_THEME;
    const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.colors && parsed.fonts) {
        return {
          baseVariant: parsed.baseVariant === "light" ? "light" : "dark",
          colors: {
            background: parsed.colors.background || DEFAULT_CUSTOM_THEME.colors.background,
            foreground: parsed.colors.foreground || DEFAULT_CUSTOM_THEME.colors.foreground,
            card: parsed.colors.card || DEFAULT_CUSTOM_THEME.colors.card,
            border: parsed.colors.border || DEFAULT_CUSTOM_THEME.colors.border,
            primary: parsed.colors.primary || DEFAULT_CUSTOM_THEME.colors.primary,
          },
          fonts: {
            uiFont: parsed.fonts.uiFont || DEFAULT_CUSTOM_THEME.fonts.uiFont,
            editorFont: parsed.fonts.editorFont || DEFAULT_CUSTOM_THEME.fonts.editorFont,
            ...(typeof parsed.fonts.headingFont === "string"
              ? { headingFont: parsed.fonts.headingFont }
              : {}),
            ...(typeof parsed.fonts.sectionFont === "string"
              ? { sectionFont: parsed.fonts.sectionFont }
              : {}),
            ...(typeof parsed.fonts.supportingFont === "string"
              ? { supportingFont: parsed.fonts.supportingFont }
              : {}),
          },
        };
      }
    }
  } catch (err) {
    // Ignore JSON errors
  }
  return DEFAULT_CUSTOM_THEME;
}

function normalizeThemePreferenceValue(
  raw: string | null | undefined,
  persistRetirement = false,
): ThemePreference | null {
  if (!raw) return null;
  if (raw === "system") return "system";
  if (raw === "light") return "tabs-light";
  if (raw === "dark") return DEFAULT_DARK_THEME_ID;
  const replacement = RETIRED_THEME_REPLACEMENTS[raw];
  if (replacement) {
    if (persistRetirement && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(STORAGE_KEY, replacement);
      } catch {
        // Best-effort migration of retired IDs.
      }
    }
    return replacement;
  }
  if (raw === "custom" || raw in THEME_DEFINITIONS) return raw as ThemeId;
  if (raw.startsWith("environment:") && raw.length > "environment:".length) {
    return raw as ThemePreference;
  }
  return null;
}

export function readThemePreference(): ThemePreference | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return normalizeThemePreferenceValue(localStorage.getItem(STORAGE_KEY), true);
  } catch {
    return null;
  }
}

function getStoredPreference(): ThemePreference {
  return readThemePreference() ?? "system";
}

export function getThemePreferenceAppearance(
  preference: ThemePreference,
  customConfig?: CustomThemeConfig,
): ThemeAppearance | null {
  if (preference === "system") return null;
  if (preference === "custom") {
    return (customConfig ?? getStoredCustomThemeConfig()).baseVariant === "light"
      ? "light"
      : "dark";
  }
  if (preference.startsWith("environment:")) {
    const published = getEnvironmentThemes().find(
      (item) => `environment:${item.id}` === preference,
    );
    return published?.appearance ?? null;
  }
  const def = THEME_DEFINITIONS[preference as ThemeId];
  return def?.baseVariant ?? null;
}

export function readAppearanceModePreference(): ThemePreferenceMode {
  if (typeof localStorage === "undefined") return "system";
  try {
    const raw = localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
    if (raw === "system" || raw === "light" || raw === "dark") {
      return raw;
    }
  } catch {
    return "system";
  }
  // Older device records only persisted `tabs:theme`. Preserve their intent by
  // inferring System for `"system"` (or unknown/missing) and Light/Dark for a palette.
  const stored = readThemePreference();
  if (!stored || stored === "system") return "system";
  return getThemePreferenceAppearance(stored) ?? "system";
}

export function resolveThemeAppearance(
  mode: ThemePreferenceMode,
  systemDark: boolean,
): ThemeAppearance {
  if (mode === "light" || mode === "dark") return mode;
  return systemDark ? "dark" : "light";
}

function parseThemeHalves(raw: string | null): ThemeHalves {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const normalizeHalf = (value: unknown): ThemePreference | undefined => {
      if (typeof value !== "string") return undefined;
      const normalized = normalizeThemePreferenceValue(value, false);
      if (!normalized || normalized === "system") return undefined;
      return normalized;
    };
    const light = normalizeHalf(record.light);
    const dark = normalizeHalf(record.dark);
    return {
      ...(light ? { light } : {}),
      ...(dark ? { dark } : {}),
    };
  } catch {
    return {};
  }
}

export function readThemeHalvesRaw(): ThemeHalves {
  if (typeof localStorage === "undefined") return {};
  try {
    return parseThemeHalves(localStorage.getItem(THEME_HALVES_STORAGE_KEY));
  } catch {
    return {};
  }
}

function resolveHalfPreference(
  candidate: ThemePreference | undefined,
  half: ThemeAppearance,
): ThemePreference | undefined {
  if (!candidate || candidate === "system") return undefined;
  if (candidate.startsWith("environment:")) {
    const published = getEnvironmentThemes().find((item) => `environment:${item.id}` === candidate);
    return published && published.appearance === half ? candidate : undefined;
  }
  if (candidate === "custom") return candidate;
  const def = THEME_DEFINITIONS[candidate as ThemeId];
  return def && def.baseVariant === half ? candidate : undefined;
}

export function readThemeHalves(): ThemeHalves {
  const raw = readThemeHalvesRaw();
  const light = resolveHalfPreference(raw.light, "light");
  const dark = resolveHalfPreference(raw.dark, "dark");
  return {
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
  };
}

export function hasLocalAppearancePreference(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    if (localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY) !== null) return true;
    if (Object.keys(readThemeHalvesRaw()).length > 0) return true;
    return readThemePreference() !== null;
  } catch {
    return false;
  }
}

export function resolveEffectiveThemeId(input: {
  readonly preference: ThemePreference;
  readonly appearanceMode: ThemePreferenceMode;
  readonly halves?: ThemeHalves;
  readonly systemDark?: boolean;
  readonly customConfig?: CustomThemeConfig;
}): ThemePreference {
  const effectiveAppearance = resolveThemeAppearance(
    input.appearanceMode,
    input.systemDark ?? getSystemDark(),
  );
  const stockFallback: ThemePreference =
    effectiveAppearance === "dark" ? "tabs-monotone" : "tabs-monotone-light";
  const halves = input.halves ?? readThemeHalves();
  const halfTheme = halves[effectiveAppearance];
  if (halfTheme) {
    return halfTheme;
  }

  if (input.preference === "system") {
    return stockFallback;
  }

  const prefAppearance = getThemePreferenceAppearance(input.preference, input.customConfig);
  if (prefAppearance === null || prefAppearance === effectiveAppearance) {
    if (input.preference.startsWith("environment:")) {
      const published = getEnvironmentThemes().find(
        (item) => `environment:${item.id}` === input.preference,
      );
      if (published) return input.preference;
      // Preserve an unresolved `environment:` preference for `applyTheme` fallback
      // unless another half explicitly matches.
      return input.preference;
    }
    if (input.preference === "custom" || input.preference in THEME_DEFINITIONS) {
      return input.preference;
    }
    return stockFallback;
  }

  return stockFallback;
}

export function resolveActiveThemeId(
  preference: ThemePreference,
  options?: {
    readonly appearanceMode?: ThemePreferenceMode;
    readonly halves?: ThemeHalves;
    readonly systemDark?: boolean;
    readonly customConfig?: CustomThemeConfig;
  },
): ThemePreference {
  if (options?.appearanceMode !== undefined) {
    return resolveEffectiveThemeId({
      preference,
      appearanceMode: options.appearanceMode,
      ...(options.halves ? { halves: options.halves } : {}),
      ...(options.systemDark !== undefined ? { systemDark: options.systemDark } : {}),
      ...(options.customConfig ? { customConfig: options.customConfig } : {}),
    });
  }
  if (preference === "system") {
    return (options?.systemDark ?? getSystemDark()) ? "tabs-monotone" : "tabs-monotone-light";
  }
  if (preference === "custom" || preference in THEME_DEFINITIONS) {
    return preference;
  }
  if (preference.startsWith("environment:")) return preference;
  return DEFAULT_THEME_ID;
}

/**
 * Applies the interface text preference without changing the root rem unit.
 * Tailwind expresses both typography and layout in rem, so assigning a 13px
 * font size to `<html>` silently scales the entire application to 81.25%.
 */
export function applyInterfaceFontSize(style: CSSStyleDeclaration, size: number): void {
  style.setProperty("--font-size-interface", `${size}px`);
  style.removeProperty("font-size");
}

export type ThemeSnapshotState = {
  readonly theme: ThemePreference;
  readonly customConfig: CustomThemeConfig;
  readonly fontPreferences: FontPreferences;
};

export function snapshotThemeState(): ThemeSnapshotState {
  return {
    theme: getStoredPreference(),
    customConfig: getStoredCustomThemeConfig(),
    fontPreferences: getStoredFontPreferences(),
  };
}

export function previewTheme(
  preference: ThemePreference,
  customConfig?: CustomThemeConfig,
  fontPreferences?: FontPreferences,
): void {
  applyTheme(preference, true, customConfig, fontPreferences, {
    deferDesktopSync: true,
    dispatchResize: false,
    ignoreAppearanceOverride: true,
  });
}

export function restoreThemeSnapshot(snapshot: ThemeSnapshotState): void {
  const ignoreAppearanceOverride = snapshot.theme !== getStoredPreference();
  applyTheme(snapshot.theme, true, snapshot.customConfig, snapshot.fontPreferences, {
    ignoreAppearanceOverride,
  });
}

export function commitCustomTheme(
  config: CustomThemeConfig,
  fontPreferences?: FontPreferences,
): void {
  const previousCustomTheme = localStorage.getItem(CUSTOM_STORAGE_KEY);
  const previousFontPreferences = localStorage.getItem(FONT_PREFERENCES_STORAGE_KEY);
  const previousTheme = localStorage.getItem(STORAGE_KEY);
  const previousAppearanceMode = localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
  const previousHalves = localStorage.getItem(THEME_HALVES_STORAGE_KEY);
  const nextMode: ThemePreferenceMode = config.baseVariant === "light" ? "light" : "dark";

  try {
    localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(config));
    if (fontPreferences) {
      localStorage.setItem(FONT_PREFERENCES_STORAGE_KEY, JSON.stringify(fontPreferences));
    }
    localStorage.setItem(STORAGE_KEY, "custom");
    localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, nextMode);
    localStorage.removeItem(THEME_HALVES_STORAGE_KEY);
  } catch (error) {
    const restoreItem = (key: string, previousValue: string | null) => {
      if (previousValue === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, previousValue);
      }
    };
    restoreItem(CUSTOM_STORAGE_KEY, previousCustomTheme);
    restoreItem(FONT_PREFERENCES_STORAGE_KEY, previousFontPreferences);
    restoreItem(STORAGE_KEY, previousTheme);
    restoreItem(THEME_APPEARANCE_MODE_STORAGE_KEY, previousAppearanceMode);
    restoreItem(THEME_HALVES_STORAGE_KEY, previousHalves);
    throw error;
  }

  applyTheme("custom", true, config, fontPreferences);
  emitChange();
}

function writeStorageRollback(
  writes: ReadonlyArray<{ readonly key: string; readonly value: string | null }>,
): boolean {
  if (typeof localStorage === "undefined") return false;
  const previous = new Map<string, string | null>();
  try {
    for (const entry of writes) {
      previous.set(entry.key, localStorage.getItem(entry.key));
    }
    for (const entry of writes) {
      if (entry.value === null) {
        localStorage.removeItem(entry.key);
      } else {
        localStorage.setItem(entry.key, entry.value);
      }
    }
    return true;
  } catch {
    for (const [key, prevValue] of previous.entries()) {
      try {
        if (prevValue === null) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, prevValue);
        }
      } catch {
        // Ignore rollback failure.
      }
    }
    return false;
  }
}

export function setThemePreference(
  next: ThemePreference | "light" | "dark",
  options: { readonly updateAppearanceMode?: boolean } = {},
): boolean {
  const normalized: ThemePreference =
    next === "light"
      ? "tabs-light"
      : next === "dark"
        ? DEFAULT_DARK_THEME_ID
        : (RETIRED_THEME_REPLACEMENTS[next] ?? next);

  const writes: Array<{ readonly key: string; readonly value: string | null }> = [
    { key: STORAGE_KEY, value: normalized },
    { key: THEME_HALVES_STORAGE_KEY, value: null },
  ];

  if (options.updateAppearanceMode !== false) {
    if (normalized === "system") {
      writes.push({ key: THEME_APPEARANCE_MODE_STORAGE_KEY, value: "system" });
    } else {
      const half = getThemePreferenceAppearance(normalized);
      if (half !== null) {
        writes.push({ key: THEME_APPEARANCE_MODE_STORAGE_KEY, value: half });
      }
    }
  }

  if (!writeStorageRollback(writes)) return false;
  applyTheme(normalized, true);
  emitChange();
  return true;
}

export function setAppearanceModePreference(nextMode: ThemePreferenceMode): boolean {
  if (!writeStorageRollback([{ key: THEME_APPEARANCE_MODE_STORAGE_KEY, value: nextMode }])) {
    return false;
  }
  applyTheme(getStoredPreference(), true);
  emitChange();
  return true;
}

export function setThemeHalfPreference(
  half: ThemeAppearance,
  nextTheme: ThemePreference | "light" | "dark",
): boolean {
  const normalized: ThemePreference =
    nextTheme === "light"
      ? "tabs-light"
      : nextTheme === "dark"
        ? DEFAULT_DARK_THEME_ID
        : (RETIRED_THEME_REPLACEMENTS[nextTheme] ?? nextTheme);

  const currentHalves = readThemeHalvesRaw();
  const nextHalves: ThemeHalves =
    normalized === "system"
      ? {
          ...(half === "light" ? {} : currentHalves.light ? { light: currentHalves.light } : {}),
          ...(half === "dark" ? {} : currentHalves.dark ? { dark: currentHalves.dark } : {}),
        }
      : {
          ...currentHalves,
          [half]: normalized,
        };

  const nextRaw = Object.keys(nextHalves).length > 0 ? JSON.stringify(nextHalves) : null;
  if (!writeStorageRollback([{ key: THEME_HALVES_STORAGE_KEY, value: nextRaw }])) {
    return false;
  }
  applyTheme(getStoredPreference(), true);
  emitChange();
  return true;
}

export function clearThemeHalvesPreference(): boolean {
  if (!writeStorageRollback([{ key: THEME_HALVES_STORAGE_KEY, value: null }])) {
    return false;
  }
  applyTheme(getStoredPreference(), true);
  emitChange();
  return true;
}

function applyTheme(
  preference: ThemePreference,
  suppressTransitions = false,
  customConfigOverride?: CustomThemeConfig,
  fontPreferencesOverride?: FontPreferences,
  options: {
    readonly deferDesktopSync?: boolean;
    readonly dispatchResize?: boolean;
    readonly ignoreAppearanceOverride?: boolean;
  } = {},
) {
  if (typeof document === "undefined") return;

  if (suppressTransitions) {
    document.documentElement?.classList?.add("no-transitions");
  }

  const fonts = fontPreferencesOverride ?? getStoredFontPreferences();
  applyFontPreferencesToDom(fonts);

  const appearanceMode = readAppearanceModePreference();
  const activeThemeId = options.ignoreAppearanceOverride
    ? resolveActiveThemeId(
        preference,
        customConfigOverride ? { customConfig: customConfigOverride } : undefined,
      )
    : resolveEffectiveThemeId({
        preference,
        appearanceMode,
        ...(customConfigOverride ? { customConfig: customConfigOverride } : {}),
      });

  const themeDef =
    !activeThemeId.startsWith("environment:") && activeThemeId !== "custom"
      ? (THEME_DEFINITIONS[activeThemeId as ThemeId] ?? THEME_DEFINITIONS[DEFAULT_THEME_ID])
      : undefined;

  let config: CustomThemeConfig;
  if (activeThemeId.startsWith("environment:")) {
    const published = getEnvironmentThemes().find(
      (item) => `environment:${item.id}` === activeThemeId,
    );
    const fallback =
      published?.appearance === "light"
        ? THEME_DEFINITIONS["tabs-light"]
        : THEME_DEFINITIONS[DEFAULT_DARK_THEME_ID];
    const colors = published?.colors ?? {};
    config = {
      baseVariant: published?.appearance ?? fallback.baseVariant,
      colors: {
        background: colors.background ?? published?.canvas ?? fallback.colors.background,
        foreground: colors.foreground ?? fallback.colors.foreground,
        card: colors.card ?? colors.cardBackground ?? fallback.colors.card,
        border: colors.border ?? fallback.colors.border,
        primary: colors.primary ?? published?.accent ?? fallback.colors.primary,
      },
      fonts,
    };
  } else if (activeThemeId === "custom") {
    config = customConfigOverride ?? getStoredCustomThemeConfig();
  } else {
    const def = themeDef ?? THEME_DEFINITIONS[DEFAULT_THEME_ID];
    config = {
      baseVariant: def.baseVariant,
      colors: {
        background: def.colors.background,
        foreground: def.colors.foreground,
        card: def.colors.card,
        border: def.colors.border,
        primary: def.colors.primary,
      },
      fonts: getStoredFontPreferences(),
    };
  }

  const originalConfig = config;
  const study = useSettingsLabsStore.getState();
  if (study.editorialSettings && !study.editorialSettingsOnly)
    config = interfaceStudyTheme(study.editorialAppearance, fonts);
  if (study.editorialSettings && !study.editorialSettingsOnly)
    document.documentElement?.setAttribute?.("data-interface-study", study.editorialAppearance);
  else document.documentElement?.removeAttribute?.("data-interface-study");
  const isDark = config.baseVariant === "dark";
  const diffColorScheme = getStoredDiffColorScheme();
  const evaluatedTokens = evaluateThemeTokens(config, diffColorScheme);

  // The app ground stays recessed when the editor uses the raised card surface.
  // Preserve an explicit background override, but do not use the editor's default.
  const background = config.tokenOverrides?.["editor.background"] || config.colors.background;
  const cardBg = evaluatedTokens["app.cardBackground"] || config.colors.card;
  const cardFg = evaluatedTokens["app.cardForeground"] || config.colors.foreground;
  const foreground = evaluatedTokens["foreground"] || config.colors.foreground;
  const border = evaluatedTokens["sideBar.border"] || config.colors.border;
  const primary = evaluatedTokens["app.primaryBackground"] || config.colors.primary;
  const primaryFg =
    config.tokenOverrides?.["app.primaryForeground"] ||
    themeDef?.colors?.primaryForeground ||
    evaluatedTokens["app.primaryForeground"] ||
    getOptimalPrimaryForeground(primary);

  const secondaryBg = evaluatedTokens["app.secondaryBackground"] || cardBg;
  const secondaryFg = evaluatedTokens["app.secondaryForeground"] || foreground;
  const accentBg = evaluatedTokens["app.accentBackground"] || cardBg;
  const accentFg = evaluatedTokens["app.accentForeground"] || foreground;
  const popoverBg = evaluatedTokens["app.popoverBackground"] || cardBg;
  const popoverFg = evaluatedTokens["app.popoverForeground"] || foreground;
  const mutedBg = evaluatedTokens["app.mutedBackground"] || cardBg;
  const mutedFg = evaluatedTokens["app.mutedForeground"] || foreground;
  const destructiveBg = evaluatedTokens["app.destructiveBackground"] || "#dc2626";
  const destructiveFg = evaluatedTokens["app.destructiveForeground"] || "#ffffff";

  document.documentElement?.classList?.toggle("dark", isDark);
  document.documentElement?.setAttribute?.("data-theme", activeThemeId);

  const style = document.documentElement?.style;
  if (style) {
    const accentWashBg = `color-mix(in srgb, ${primary} 12%, transparent)`;
    const accentWashBorder = `color-mix(in srgb, ${primary} 32%, transparent)`;

    // App shell core tokens
    style.setProperty("--background", background);
    style.setProperty("--app-chrome-background", background);
    style.setProperty("--foreground", foreground);
    style.setProperty("--card", cardBg);
    style.setProperty("--card-foreground", cardFg);
    style.setProperty("--popover", popoverBg);
    style.setProperty("--popover-foreground", popoverFg);
    style.setProperty("--muted", mutedBg);
    style.setProperty("--muted-foreground", mutedFg);
    style.setProperty("--secondary", secondaryBg);
    style.setProperty("--secondary-foreground", secondaryFg);
    style.setProperty("--accent", accentBg);
    style.setProperty("--accent-foreground", accentFg);
    style.setProperty("--border", border);
    style.setProperty("--input", border);
    style.setProperty("--ring", ensureMinContrast(primary, background, 3));
    style.setProperty("--primary", primary);
    style.setProperty("--primary-foreground", primaryFg);
    style.setProperty("--destructive", destructiveBg);
    style.setProperty("--destructive-foreground", destructiveFg);
    style.setProperty("--accent-wash-bg", accentWashBg);
    style.setProperty("--accent-wash-border", accentWashBorder);

    // Inject all evaluated token variables onto root style so components can read them
    Object.entries(evaluatedTokens).forEach(([key, val]) => {
      const cssVarName = `--vscode-${key.replace(/\./g, "-")}`;
      style.setProperty(cssVarName, val);
    });

    // Text opacity scale
    [90, 80, 60, 50, 40, 30, 20, 10].forEach((pct) => {
      style.setProperty(`--fg-${pct}`, `color-mix(in srgb, ${foreground} ${pct}%, transparent)`);
    });

    // Sidebar tokens
    style.setProperty("--sidebar-background", cardBg);
    style.setProperty("--sidebar-foreground", foreground);
    style.setProperty("--sidebar-border", border);
    style.setProperty("--sidebar-accent", accentBg);
    style.setProperty("--sidebar-accent-foreground", accentFg);
    style.setProperty("--sidebar-primary", primary);
    style.setProperty("--sidebar-primary-foreground", primaryFg);

    // Code-OSS tokens
    style.setProperty("--tabs-bg", background);
    style.setProperty("--tabs-bg-sidebar", cardBg);
    style.setProperty("--tabs-bg-elevated", cardBg);
    style.setProperty("--tabs-bg-popover", popoverBg);
    style.setProperty("--tabs-input-bg", cardBg);
    style.setProperty("--tabs-text", foreground);
    style.setProperty("--tabs-text-muted", mutedFg);
    style.setProperty("--tabs-accent", primary);
    style.setProperty("--tabs-accent-strong", primary);
    style.setProperty("--tabs-accent-soft", `color-mix(in srgb, ${primary} 15%, transparent)`);

    style.setProperty("--code-oss-bg", background);
    style.setProperty("--code-oss-bg-sidebar", cardBg);
    style.setProperty("--code-oss-bg-elevated", cardBg);
    style.setProperty("--code-oss-bg-popover", popoverBg);
    style.setProperty("--code-oss-input-bg", cardBg);
    style.setProperty("--code-oss-text", foreground);
    style.setProperty("--code-oss-text-muted", mutedFg);
    style.setProperty("--code-oss-accent", primary);
  }

  // Send the resolved palette for built-ins too. The embedded workbench must
  // share the shell's surface colors rather than a separate fallback palette.
  const desktopConfig = originalConfig;
  const desktopAppearanceMode: ThemePreferenceMode = options.ignoreAppearanceOverride
    ? config.baseVariant
    : appearanceMode;
  if (options.deferDesktopSync) {
    schedulePreviewDesktopThemeSync(
      activeThemeId,
      preference,
      desktopAppearanceMode,
      desktopConfig,
      fonts,
    );
  } else {
    cancelPreviewDesktopThemeSync();
    syncDesktopTheme(activeThemeId, preference, desktopAppearanceMode, desktopConfig, fonts);
  }

  if (
    options.dispatchResize !== false &&
    typeof window !== "undefined" &&
    typeof window.dispatchEvent === "function"
  ) {
    window.dispatchEvent(new Event("resize"));
  }

  if (suppressTransitions && typeof document !== "undefined" && document.documentElement) {
    scheduleTransitionCleanup();
  }
}

function applyFontPreferencesToDom(fonts: FontPreferences): void {
  const style = document.documentElement?.style;
  if (!style) return;

  style.setProperty("--font-sans", fonts.uiFont);
  style.setProperty("--font-display", fonts.headingFont || fonts.uiFont);
  style.setProperty("--font-mono", fonts.editorFont);
  const typography = resolveFontTypography(fonts);
  style.setProperty("--font-section", typography?.sectionFont ?? fonts.headingFont);
  style.setProperty("--font-section-weight", String(typography?.sectionWeight ?? 400));
  style.setProperty("--font-section-style", typography?.sectionStyle ?? "italic");
  style.setProperty("--font-section-transform", typography?.sectionTransform ?? "none");
  style.setProperty("--font-section-tracking", typography?.sectionTracking ?? "normal");
  style.setProperty("--font-row", typography?.rowFont ?? fonts.uiFont);
  style.setProperty("--font-row-weight", String(typography?.rowWeight ?? 500));
  style.setProperty("--font-row-tracking", typography?.rowTracking ?? "0.035em");
  style.setProperty("--font-interface-tracking", typography.interfaceTracking);
  style.setProperty("--font-controls", typography?.controlsFont ?? fonts.uiFont);
  style.setProperty("--font-ui-meta", typography.metadataFont);
  style.setProperty("--font-supporting", typography.supportingFont);
  style.setProperty("--font-supporting-style", typography.supportingStyle);
  style.setProperty("--font-supporting-weight", String(typography.supportingWeight ?? 400));
  if (typeof fonts.fontSizeInterface === "number") {
    applyInterfaceFontSize(style, fonts.fontSizeInterface);
  }
  if (typeof fonts.fontSizeCode === "number") {
    style.setProperty("--font-size-code", `${fonts.fontSizeCode}px`);
    style.setProperty("--diffs-font-size", `${fonts.fontSizeCode}px`);
  }
  if (typeof fonts.fontSizePrompt === "number") {
    style.setProperty("--font-size-prompt", `${fonts.fontSizePrompt}px`);
  }
}

function scheduleTransitionCleanup(): void {
  if (typeof requestAnimationFrame !== "function") {
    setTimeout(() => document.documentElement?.classList.remove("no-transitions"), 0);
    return;
  }

  if (transitionCleanupFrame !== null) cancelAnimationFrame(transitionCleanupFrame);
  transitionCleanupFrame = requestAnimationFrame(() => {
    transitionCleanupFrame = requestAnimationFrame(() => {
      transitionCleanupFrame = null;
      document.documentElement?.classList.remove("no-transitions");
    });
  });
}

function schedulePreviewDesktopThemeSync(
  themeId: string,
  preference: ThemePreference,
  appearanceMode: ThemePreferenceMode,
  customConfig: CustomThemeConfig | undefined,
  fontPreferences: FontPreferences,
): void {
  queuedPreviewThemeSync = {
    themeId,
    preference,
    appearanceMode,
    ...(customConfig ? { customConfig } : {}),
    fontPreferences,
  };
  if (previewThemeSyncTimer !== null) return;

  previewThemeSyncTimer = setTimeout(() => {
    previewThemeSyncTimer = null;
    flushPreviewDesktopThemeSync();
  }, 120);
}

function flushPreviewDesktopThemeSync(): void {
  if (previewThemeSyncTimer !== null) {
    clearTimeout(previewThemeSyncTimer);
    previewThemeSyncTimer = null;
  }
  const queued = queuedPreviewThemeSync;
  queuedPreviewThemeSync = null;
  if (!queued) return;
  syncDesktopTheme(
    queued.themeId,
    queued.preference,
    queued.appearanceMode,
    queued.customConfig,
    queued.fontPreferences,
  );
}

function cancelPreviewDesktopThemeSync(): void {
  if (previewThemeSyncTimer !== null) {
    clearTimeout(previewThemeSyncTimer);
    previewThemeSyncTimer = null;
  }
  queuedPreviewThemeSync = null;
}

function syncDesktopTheme(
  themeId: string,
  preference: ThemePreference,
  appearanceMode: ThemePreferenceMode,
  customConfig?: CustomThemeConfig,
  fontPreferences?: FontPreferences,
) {
  const bridge = window.desktopBridge;
  if (!bridge) {
    return;
  }

  const fonts = fontPreferences ?? getStoredFontPreferences();
  const diffColorScheme = getStoredDiffColorScheme();
  const enhancedConfig = customConfig ? { ...customConfig, diffColorScheme } : undefined;
  const payload = {
    themeId,
    preference,
    appearanceMode,
    diffColorScheme,
    fontPreferences: fonts,
    ...(enhancedConfig ? { customConfig: enhancedConfig } : {}),
  };
  const signature = JSON.stringify(payload);
  lastDesktopThemeSignature = signature;
  void bridge.setTheme(payload as any).catch(() => {
    if (lastDesktopThemeSignature === signature) {
      lastDesktopThemeSignature = null;
    }
  });
}

// Apply immediately on module load to prevent flash
if (typeof window !== "undefined") {
  applyTheme(getStoredPreference());
  useSettingsLabsStore.subscribe((state, previous) => {
    if (
      state.editorialSettings !== previous.editorialSettings ||
      state.editorialSettingsOnly !== previous.editorialSettingsOnly ||
      state.editorialAppearance !== previous.editorialAppearance
    ) {
      applyTheme(getStoredPreference(), true);
      emitChange();
    }
  });
}

/**
 * Builds a FontPreferences object from a CustomThemeConfig's font block,
 * merging with the current stored preferences to preserve size settings.
 * Call this after importing a theme to sync the font state into localStorage.
 */
export function buildFontPreferencesFromThemeConfig(config: CustomThemeConfig): FontPreferences {
  const current = getStoredFontPreferences();
  return {
    uiFont: config.fonts.uiFont || current.uiFont,
    headingFont: config.fonts.headingFont || config.fonts.uiFont || current.headingFont,
    editorFont: config.fonts.editorFont || current.editorFont,
    sectionFont: config.fonts.sectionFont,
    supportingFont: config.fonts.supportingFont,
    fontSizeInterface: current.fontSizeInterface,
    fontSizeCode: current.fontSizeCode,
    fontSizePrompt: current.fontSizePrompt,
  };
}

export function getThemeSnapshot(): ThemeSnapshot {
  const theme = getStoredPreference();
  const appearanceMode = readAppearanceModePreference();
  const themeHalves = readThemeHalves();
  const customConfig = getStoredCustomThemeConfig();
  const systemDark = getSystemDark();
  const activeThemeId = resolveEffectiveThemeId({
    preference: theme,
    appearanceMode,
    halves: themeHalves,
    systemDark,
    customConfig,
  });

  if (
    lastSnapshot &&
    lastSnapshot.theme === theme &&
    lastSnapshot.appearanceMode === appearanceMode &&
    lastSnapshot.activeThemeId === activeThemeId &&
    lastSnapshot.themeHalves.light === themeHalves.light &&
    lastSnapshot.themeHalves.dark === themeHalves.dark &&
    lastSnapshot.systemDark === systemDark &&
    lastSnapshot.revision === themeRevision
  ) {
    return lastSnapshot;
  }

  lastSnapshot = {
    theme,
    appearanceMode,
    themeHalves,
    activeThemeId,
    systemDark,
    revision: themeRevision,
    customConfig,
    fontPreferences: getStoredFontPreferences(),
  };
  return lastSnapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.push(listener);

  if (typeof window === "undefined") {
    return () => {
      listeners = listeners.filter((l) => l !== listener);
    };
  }

  // Listen for system preference changes
  const mq = typeof window.matchMedia === "function" ? window.matchMedia(MEDIA_QUERY) : null;
  const handleChange = () => {
    if (readAppearanceModePreference() === "system") {
      applyTheme(getStoredPreference(), true);
    }
    emitChange();
  };
  mq?.addEventListener?.("change", handleChange);

  // Listen for storage changes from other tabs
  const handleStorage = (e: StorageEvent) => {
    if (
      e.key === STORAGE_KEY ||
      e.key === THEME_APPEARANCE_MODE_STORAGE_KEY ||
      e.key === THEME_HALVES_STORAGE_KEY ||
      e.key === ENVIRONMENT_THEMES_STORAGE_KEY ||
      e.key === CUSTOM_STORAGE_KEY ||
      e.key === FONT_PREFERENCES_STORAGE_KEY
    ) {
      if (e.key === ENVIRONMENT_THEMES_STORAGE_KEY) {
        environmentThemes = readCachedEnvironmentThemes();
      }
      applyTheme(getStoredPreference(), true);
      emitChange();
    }
  };
  window.addEventListener("storage", handleStorage);

  return () => {
    listeners = listeners.filter((l) => l !== listener);
    mq?.removeEventListener?.("change", handleChange);
    window.removeEventListener("storage", handleStorage);
  };
}

export function useTheme() {
  const snapshot = useSyncExternalStore(subscribe, getThemeSnapshot, getThemeSnapshot);
  const { theme, appearanceMode, themeHalves, activeThemeId } = snapshot;

  const customConfig = snapshot.customConfig;
  const liveEnvironmentThemes = getEnvironmentThemes();
  const themeDef =
    activeThemeId.startsWith("environment:") || activeThemeId === "custom"
      ? undefined
      : THEME_DEFINITIONS[activeThemeId as ThemeId];
  const study = useSettingsLabsStore.getState();
  const resolvedTheme: ThemeAppearance =
    study.editorialSettings && !study.editorialSettingsOnly
      ? study.editorialAppearance
      : activeThemeId.startsWith("environment:")
        ? (liveEnvironmentThemes.find((item) => `environment:${item.id}` === activeThemeId)
            ?.appearance ?? resolveThemeAppearance(appearanceMode, snapshot.systemDark))
        : activeThemeId === "custom"
          ? customConfig.baseVariant
          : (themeDef?.baseVariant ?? resolveThemeAppearance(appearanceMode, snapshot.systemDark));

  const setTheme = useCallback(
    (
      next: ThemePreference | "light" | "dark",
      options?: { readonly updateAppearanceMode?: boolean },
    ) => {
      return setThemePreference(next, options);
    },
    [],
  );

  const setAppearanceMode = useCallback((nextMode: ThemePreferenceMode) => {
    return setAppearanceModePreference(nextMode);
  }, []);

  const setThemeHalf = useCallback(
    (half: ThemeAppearance, nextTheme: ThemePreference | "light" | "dark") => {
      return setThemeHalfPreference(half, nextTheme);
    },
    [],
  );

  const clearThemeHalves = useCallback(() => {
    return clearThemeHalvesPreference();
  }, []);

  const setCustomThemeConfig = useCallback((config: CustomThemeConfig) => {
    localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(config));
    applyTheme(getStoredPreference(), true, config);
    emitChange();
  }, []);

  const setFontPreferences = useCallback(
    (next: FontPreferences | ((prev: FontPreferences) => FontPreferences)) => {
      const current = getStoredFontPreferences();
      const updated = typeof next === "function" ? next(current) : next;
      localStorage.setItem(FONT_PREFERENCES_STORAGE_KEY, JSON.stringify(updated));
      applyFontPreferencesToDom(updated);
      emitChange();
    },
    [],
  );

  // Keep DOM in sync on mount/change
  useEffect(() => {
    applyTheme(theme);
  }, [theme, appearanceMode, activeThemeId]);

  return {
    theme,
    setTheme,
    appearanceMode,
    setAppearanceMode,
    themeHalves,
    setThemeHalf,
    clearThemeHalves,
    activeThemeId,
    themeDef,
    resolvedTheme,
    customThemeConfig: customConfig,
    setCustomThemeConfig,
    fontPreferences: snapshot.fontPreferences,
    setFontPreferences,
  } as const;
}
