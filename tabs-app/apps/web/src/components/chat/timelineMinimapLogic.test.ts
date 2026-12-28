import { describe, expect, it } from "vitest";
import {
  isTimelineMinimapTurnVisible,
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapHitStrip,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCount,
  resolveTimelineMinimapMarkIndex,
  resolveTimelineMinimapNavigationInteractive,
  resolveTimelineMinimapTopPercent,
  resolveTimelineMinimapVisibleRange,
} from "./timelineMinimapLogic";

describe("timelineMinimapLogic", () => {
  it("computes bounded rail height and evenly spaced mark percentages", () => {
    expect(resolveTimelineMinimapHeightStyle(2)).toBe("min(8px, max(4rem, calc(100% - 14.75rem)))");
    expect(resolveTimelineMinimapHeightStyle(5)).toBe(
      "min(32px, max(4rem, calc(100% - 14.75rem)))",
    );
    expect(resolveTimelineMinimapTopPercent(0, 1)).toBe(0);
    expect(resolveTimelineMinimapTopPercent(0, 5)).toBe(0);
    expect(resolveTimelineMinimapTopPercent(2, 5)).toBe(50);
    expect(resolveTimelineMinimapTopPercent(4, 5)).toBe(100);
  });

  it("groups dense items into available rail marks and maps pointer coordinates", () => {
    expect(resolveTimelineMinimapMarkCount(10, 0)).toBe(10);
    expect(resolveTimelineMinimapMarkCount(100, 20)).toBe(5);
    expect(resolveTimelineMinimapMarkIndex(0, 100, 5)).toBe(0);
    expect(resolveTimelineMinimapMarkIndex(99, 100, 5)).toBe(4);
    expect(resolveTimelineMinimapMarkIndex(3, 10, 10)).toBe(3);

    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 0,
        railTop: 100,
        railHeight: 80,
        pointerY: 140,
      }),
    ).toBeNull();
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 5,
        railTop: 100,
        railHeight: 80,
        pointerY: 140,
      }),
    ).toBe(2);
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 5,
        railTop: 100,
        railHeight: 80,
        pointerY: 50,
      }),
    ).toBe(0);
    expect(
      resolveTimelineMinimapIndexFromPointer({
        itemCount: 5,
        railTop: 100,
        railHeight: 80,
        pointerY: 250,
      }),
    ).toBe(4);
  });

  it("resolves visible row ranges, turn spans, and active turn indices", () => {
    const positions = [0, 100, 220, 340, 500];
    const sizes = [90, 110, 110, 150, 100];
    expect(
      resolveTimelineMinimapVisibleRange({
        startBuffered: 0,
        endBuffered: 4,
        scroll: 150,
        scrollLength: 200,
        positionAtIndex: (i) => positions[i],
        sizeAtIndex: (i) => sizes[i],
      }),
    ).toEqual({ start: 1, end: 3 });

    expect(isTimelineMinimapTurnVisible(0, 2, 1, 3)).toBe(true);
    expect(isTimelineMinimapTurnVisible(0, 1, 1, 3)).toBe(false);
    expect(isTimelineMinimapTurnVisible(4, undefined, 1, 3)).toBe(false);
    expect(isTimelineMinimapTurnVisible(2, undefined, 1, 3)).toBe(true);

    expect(
      resolveTimelineMinimapCurrentIndex({
        visibleStart: 2,
        visibleEnd: 4,
        rowIndices: [0, 3, 6],
      }),
    ).toBe(1);
    expect(
      resolveTimelineMinimapCurrentIndex({
        visibleStart: 1,
        visibleEnd: 2,
        rowIndices: [0, 3, 6],
      }),
    ).toBe(0);
  });

  it("adapts hit strip geometry and persistent gutter threshold to available side space", () => {
    expect(resolveTimelineMinimapHasPersistentGutter(47)).toBe(false);
    expect(resolveTimelineMinimapHasPersistentGutter(48)).toBe(true);

    expect(resolveTimelineMinimapHitStrip(10)).toEqual({ left: 0, width: 8 });
    expect(resolveTimelineMinimapHitStrip(40)).toEqual({ left: 0, width: 8 });
    expect(resolveTimelineMinimapHitStrip(50)).toEqual({ left: 32, width: 18 });
    expect(resolveTimelineMinimapHitStrip(120)).toEqual({ left: 32, width: 40 });

    expect(resolveTimelineMinimapNavigationInteractive(8)).toBe(false);
    expect(resolveTimelineMinimapNavigationInteractive(14)).toBe(true);
  });
});
