import type { EnvironmentTheme, ServerConfig } from "@tabs/contracts";
import {
  DEFAULT_DARK_THEME_ID,
  RETIRED_THEME_REPLACEMENTS,
  THEME_DEFINITIONS,
  type ThemeId,
  type ThemePreference,
} from "../lib/themes";
import {
  getThemePreferenceAppearance,
  hasLocalAppearancePreference,
  setAppearanceModePreference,
  setThemePreference,
  type ThemePreferenceMode,
} from "./useTheme";

const APPLIED_STORAGE_KEY_PREFIX = "tabs:default-theme-applied:v1:";
const APPLIED_APPEARANCE_STORAGE_KEY_PREFIX = "tabs:default-appearance-applied:v1:";

/**
 * Identity of one environment-default application. A timestamp distinguishes
 * `t3 theme set` re-applying the theme already set (which must act) from the
 * same setting re-arriving in a config snapshot or restart (which must not).
 */
export function defaultThemeGeneration(input: {
  readonly defaultTheme: string;
  readonly defaultThemeSetAt: string;
}): string | null {
  if (input.defaultThemeSetAt) return `set:${input.defaultThemeSetAt}`;
  if (input.defaultTheme) return `value:${input.defaultTheme}`;
  return null;
}

/**
 * Whether `defaultTheme` still owns the client's appearance mode, or
 * `defaultAppearance` was set with or after it.
 */
export function themeSetsOwnMode(input: {
  readonly defaultThemeSetAt: string;
  readonly defaultAppearance: string;
  readonly defaultAppearanceSetAt: string;
}): boolean {
  return input.defaultAppearance === "" || input.defaultAppearanceSetAt < input.defaultThemeSetAt;
}

export function defaultThemeToApply(input: {
  readonly defaultTheme: string;
  readonly defaultThemeSetAt: string;
  readonly appliedGeneration: string | null;
  readonly hasLocalPreference: boolean;
}): { readonly record: string; readonly theme: string | null } | null {
  const generation = defaultThemeGeneration(input);
  if (generation === null) return null;
  if (generation === input.appliedGeneration) return null;
  // An un-timestamped default stays silent on devices that already have a
  // local choice; a timestamped `set` acts regardless.
  if (
    input.appliedGeneration === null &&
    input.defaultThemeSetAt === "" &&
    input.hasLocalPreference
  ) {
    return { record: generation, theme: null };
  }
  return { record: generation, theme: input.defaultTheme };
}

export function resolveDefaultThemeId(
  defaultTheme: string,
  environmentThemes: ReadonlyArray<EnvironmentTheme>,
): ThemePreference | null {
  if (defaultTheme === "" || defaultTheme === "system") return "system";
  if (defaultTheme === "light") return "tabs-light";
  if (defaultTheme === "dark") return DEFAULT_DARK_THEME_ID;
  const retired = RETIRED_THEME_REPLACEMENTS[defaultTheme];
  if (retired) return retired;
  if (defaultTheme in THEME_DEFINITIONS) return defaultTheme as ThemeId;
  if (defaultTheme.startsWith("environment:")) {
    const id = defaultTheme.slice("environment:".length);
    return environmentThemes.some((theme) => theme.id === id)
      ? (defaultTheme as ThemePreference)
      : null;
  }
  return environmentThemes.some((theme) => theme.id === defaultTheme)
    ? (`environment:${defaultTheme}` as ThemePreference)
    : null;
}

function readAppliedGeneration(storageKey: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function writeAppliedGeneration(storageKey: string, generation: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(storageKey, generation);
  } catch {
    // Best-effort tracking; local preference persistence remains intact.
  }
}

function isAppearanceMode(value: string): value is ThemePreferenceMode {
  return value === "light" || value === "dark" || value === "system";
}

function adoptDefaultTheme(
  environmentId: string,
  settings: ServerConfig["settings"],
  environmentThemes: ReadonlyArray<EnvironmentTheme>,
  hadLocalPreference: boolean,
): void {
  const storageKey = `${APPLIED_STORAGE_KEY_PREFIX}${environmentId}`;
  const decision = defaultThemeToApply({
    defaultTheme: settings.defaultTheme,
    defaultThemeSetAt: settings.defaultThemeSetAt,
    appliedGeneration: readAppliedGeneration(storageKey),
    hasLocalPreference: hadLocalPreference,
  });
  if (!decision) return;
  if (decision.theme === null) {
    writeAppliedGeneration(storageKey, decision.record);
    return;
  }

  const resolved = resolveDefaultThemeId(decision.theme, environmentThemes);
  if (resolved === null) {
    // Wait until a published environment theme finishes streaming in before
    // recording the generation as handled.
    return;
  }

  const ownMode = themeSetsOwnMode(settings);
  const updateAppearanceMode =
    ownMode && (resolved === "system" || getThemePreferenceAppearance(resolved) !== null);
  if (setThemePreference(resolved, { updateAppearanceMode })) {
    writeAppliedGeneration(storageKey, decision.record);
  }
}

function adoptDefaultAppearance(
  environmentId: string,
  settings: ServerConfig["settings"],
  hadLocalPreference: boolean,
): void {
  const { defaultAppearance, defaultAppearanceSetAt } = settings;
  if (defaultAppearance === "" || !isAppearanceMode(defaultAppearance)) return;
  const storageKey = `${APPLIED_APPEARANCE_STORAGE_KEY_PREFIX}${environmentId}`;
  const decision = defaultThemeToApply({
    defaultTheme: defaultAppearance,
    defaultThemeSetAt: defaultAppearanceSetAt,
    appliedGeneration: readAppliedGeneration(storageKey),
    hasLocalPreference: hadLocalPreference,
  });
  if (!decision) return;
  if (decision.theme === null) {
    writeAppliedGeneration(storageKey, decision.record);
    return;
  }
  if (setAppearanceModePreference(defaultAppearance)) {
    writeAppliedGeneration(storageKey, decision.record);
  }
}

/**
 * Adopts environment-level `defaultTheme` and `defaultAppearance` when a
 * config snapshot arrives with no local preference yet, or when a new
 * timestamped generation is asserted by the environment.
 */
export function adoptDefaultThemeFromServerConfig(config: {
  readonly environment?: ServerConfig["environment"] | undefined;
  readonly settings?: ServerConfig["settings"] | undefined;
  readonly environmentThemes?: ServerConfig["environmentThemes"] | undefined;
}): void {
  const environmentId = config.environment?.environmentId ?? null;
  if (!environmentId || !config.settings) return;
  const hadLocalPreference = hasLocalAppearancePreference();
  adoptDefaultTheme(
    environmentId,
    config.settings,
    config.environmentThemes ?? [],
    hadLocalPreference,
  );
  adoptDefaultAppearance(environmentId, config.settings, hadLocalPreference);
}
