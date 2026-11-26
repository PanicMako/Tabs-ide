import { describe, expect, it } from "vitest";

import { resolveSnoozePresets, selectedSnoozeTime } from "./snoozePresets";

describe("resolveSnoozePresets", () => {
  it("offers relative, tomorrow, and next-week wake times", () => {
    const now = new Date(2026, 8, 1, 10, 30, 0, 0);
    const presets = resolveSnoozePresets(now);
    expect(presets.map((preset) => preset.id)).toEqual([
      "after:60",
      "after:180",
      "at:today:18:00",
      "at:tomorrow:09:00",
      "at:monday:09:00",
    ]);
    expect(Date.parse(presets[0]!.snoozedUntil) - now.getTime()).toBe(60 * 60 * 1_000);
    expect(presets.every((preset) => Date.parse(preset.snoozedUntil) > now.getTime())).toBe(true);
  });

  it("omits this evening once it is past", () => {
    const presets = resolveSnoozePresets(new Date(2026, 8, 1, 18, 30, 0, 0));
    expect(presets.some((preset) => preset.id === "at:today:18:00")).toBe(false);
  });
  it("deduplicates by wake minute, starts delays when chosen, and keeps the shown calendar time", () => {
    const now = new Date(2026, 8, 1, 8, 30, 20);
    const presets = resolveSnoozePresets(now, [
      { kind: "after", minutes: 30 },
      { kind: "at", day: "today", time: "09:00" },
      { kind: "at", day: "friday", time: "09:00" },
    ]);
    expect(presets.map((preset) => preset.id)).toEqual(["after:30", "at:friday:09:00"]);
    const choice = new Date(2026, 8, 1, 8, 31, 0);
    expect(selectedSnoozeTime(presets[0]!, choice)).toBe(
      new Date(2026, 8, 1, 9, 1, 0).toISOString(),
    );
    expect(selectedSnoozeTime(presets[1]!, choice)).toBe(
      new Date(2026, 8, 4, 9, 0, 0).toISOString(),
    );
    expect(selectedSnoozeTime(presets[1]!, new Date(2026, 8, 4, 9, 1, 0))).toBeNull();
  });
});
