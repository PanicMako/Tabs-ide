import { DEFAULT_DARK_THEME_ID, type ThemePreference } from "./themes";

const APPEARANCE_ORDER: ReadonlyArray<ThemePreference> = [
  "system",
  "tabs-light",
  DEFAULT_DARK_THEME_ID,
];

const APPEARANCE_MODE_ORDER = ["system", "light", "dark"] as const;
export type AppearanceModeCycleValue = (typeof APPEARANCE_MODE_ORDER)[number];

/** Next step of the light / dark / system cycle. Any other theme starts the cycle at system. */
export function nextAppearancePreference(current: ThemePreference): ThemePreference {
  const index = APPEARANCE_ORDER.indexOf(current);
  if (index < 0) return "system";
  return APPEARANCE_ORDER[(index + 1) % APPEARANCE_ORDER.length] ?? "system";
}

/** Next step of the per-device System / Light / Dark appearance mode cycle. */
export function nextAppearanceMode(current: AppearanceModeCycleValue): AppearanceModeCycleValue {
  const index = APPEARANCE_MODE_ORDER.indexOf(current);
  if (index < 0) return "system";
  return APPEARANCE_MODE_ORDER[(index + 1) % APPEARANCE_MODE_ORDER.length] ?? "system";
}
