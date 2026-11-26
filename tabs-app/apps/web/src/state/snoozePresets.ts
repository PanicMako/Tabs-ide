import { DEFAULT_SNOOZE_PRESETS, type SnoozePresetSetting } from "@tabs/contracts/settings";

export interface SnoozePreset {
  readonly id: string;
  readonly label: string;
  readonly whenLabel: string;
  readonly snoozedUntil: string;
  readonly setting: SnoozePresetSetting;
}

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function snoozePresetId(setting: SnoozePresetSetting): string {
  return setting.kind === "after"
    ? `after:${setting.minutes}`
    : `at:${setting.day}:${setting.time}`;
}

function resolvePreset(setting: SnoozePresetSetting, now: Date): SnoozePreset | null {
  const wake = new Date(now);
  let label: string;
  let showWeekday = false;
  if (setting.kind === "after") {
    const units =
      setting.minutes % 1440 === 0
        ? (["day", 1440] as const)
        : setting.minutes % 60 === 0
          ? (["hour", 60] as const)
          : (["minute", 1] as const);
    const amount = setting.minutes / units[1];
    label = `In ${amount} ${units[0]}${amount === 1 ? "" : "s"}`;
    wake.setTime(now.getTime() + setting.minutes * 60_000);
    showWeekday = wake.toDateString() !== now.toDateString();
  } else {
    const daysAhead =
      setting.day === "today"
        ? 0
        : setting.day === "tomorrow"
          ? 1
          : (weekdays.indexOf(setting.day) - now.getDay() + 7) % 7 || 7;
    const hour = Number(setting.time.slice(0, 2));
    wake.setDate(now.getDate() + daysAhead);
    wake.setHours(hour, Number(setting.time.slice(3)), 0, 0);
    if (wake.getTime() <= now.getTime()) return null;
    const weekday = wake.toLocaleDateString(undefined, { weekday: "long" });
    label =
      daysAhead === 0
        ? hour < 12
          ? "This morning"
          : hour < 17
            ? "This afternoon"
            : "This evening"
        : daysAhead === 1
          ? "Tomorrow"
          : setting.day === "monday"
            ? "Next week"
            : daysAhead === 7
              ? `Next ${weekday}`
              : weekday;
    showWeekday = label === "Next week";
  }
  const time = wake.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const whenLabel = showWeekday
    ? `${wake.toLocaleDateString(undefined, { weekday: "short" })} ${time}`
    : time;
  return {
    id: snoozePresetId(setting),
    label,
    whenLabel,
    snoozedUntil: wake.toISOString(),
    setting,
  };
}

export function resolveSnoozePresets(
  now = new Date(),
  settings = DEFAULT_SNOOZE_PRESETS,
): ReadonlyArray<SnoozePreset> {
  const seenMinutes = new Set<number>();
  const minuteOf = (preset: SnoozePreset) => Math.floor(Date.parse(preset.snoozedUntil) / 60_000);
  return settings
    .flatMap((setting) => resolvePreset(setting, now) ?? [])
    .toSorted((left, right) => minuteOf(left) - minuteOf(right))
    .filter((option) => {
      const minute = minuteOf(option);
      if (seenMinutes.has(minute)) return false;
      seenMinutes.add(minute);
      return true;
    });
}

export function selectedSnoozeTime(preset: SnoozePreset, chosenAt = new Date()): string | null {
  return preset.setting.kind === "after"
    ? new Date(chosenAt.getTime() + preset.setting.minutes * 60_000).toISOString()
    : Date.parse(preset.snoozedUntil) > chosenAt.getTime()
      ? preset.snoozedUntil
      : null;
}
