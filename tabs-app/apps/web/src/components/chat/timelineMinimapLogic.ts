const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
// Relative to the timeline viewport so endpoint previews centered on their strip fit above and below.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

// Strips are 2px tall; centers 4px apart or closer merge into one bar once layout rounds positions.
const TIMELINE_MINIMAP_MIN_MARK_SPACING = 5;

/** Strips that fit the measured rail; past that, neighbouring items share one. */
export function resolveTimelineMinimapMarkCount(itemCount: number, railHeight: number): number {
  if (railHeight <= 0) return itemCount;
  const capacity = Math.floor(railHeight / TIMELINE_MINIMAP_MIN_MARK_SPACING) + 1;
  return Math.min(itemCount, Math.max(2, capacity));
}

/** The strip nearest the item's own position on the rail. */
export function resolveTimelineMinimapMarkIndex(
  itemIndex: number,
  itemCount: number,
  markCount: number,
): number {
  if (markCount >= itemCount) return itemIndex;
  return Math.round((itemIndex / (itemCount - 1)) * (markCount - 1));
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

export function resolveTimelineMinimapVisibleRange(state: {
  readonly startBuffered: number | null | undefined;
  readonly endBuffered: number | null | undefined;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}) {
  let start: number | null = null;
  let end: number | null = null;
  if (state.startBuffered == null || state.endBuffered == null || state.startBuffered < 0) {
    return { start, end };
  }
  const bottom = state.scroll + state.scrollLength;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const top = state.positionAtIndex(index);
    const height = state.sizeAtIndex(index);
    if (
      top != null &&
      Number.isFinite(top) &&
      top < bottom &&
      top + Math.max(1, height != null && Number.isFinite(height) ? height : 1) > state.scroll
    ) {
      start ??= index;
      end = index;
    }
  }
  return { start, end };
}

/** A turn spans its user message up to the next one, so a long reply keeps its strip lit. */
export function isTimelineMinimapTurnVisible(
  turnStartRowIndex: number,
  nextTurnStartRowIndex: number | undefined,
  visibleStart: number | null | undefined,
  visibleEnd: number | null | undefined,
): boolean {
  return (
    visibleStart != null &&
    visibleEnd != null &&
    turnStartRowIndex <= visibleEnd &&
    (nextTurnStartRowIndex === undefined || nextTurnStartRowIndex > visibleStart)
  );
}

export function resolveTimelineMinimapCurrentIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  const { rowIndices, visibleStart, visibleEnd } = input;
  if (visibleStart == null || visibleEnd == null) return null;
  // The turn starts are sorted. Prefer the first visible user message.
  let low = 0;
  let high = rowIndices.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rowIndices[middle]! < visibleStart) low = middle + 1;
    else high = middle;
  }
  if (low < rowIndices.length && rowIndices[low]! <= visibleEnd) return low;
  return low > 0 ? low - 1 : null;
}

export function resolveTimelineMinimapHasPersistentGutter(sideGutter: number): boolean {
  return sideGutter >= TIMELINE_MINIMAP_PERSISTENT_GUTTER;
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 32;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapHitStrip(measuredSideGutter: number) {
  const sideGutter = Number.isFinite(measuredSideGutter)
    ? Math.max(0, Math.floor(measuredSideGutter))
    : 0;
  if (sideGutter < TIMELINE_MINIMAP_HIT_STRIP_LEFT + TIMELINE_MINIMAP_NAVIGATION_REACH) {
    // Keep a hover target in the gutter, to the left of the sidebar restore handle.
    return { left: 0, width: Math.min(8, sideGutter) };
  }
  return {
    left: TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    width: Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      sideGutter - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  };
}

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

export function observeResize(
  targets: Element | ReadonlyArray<Element>,
  callback: ResizeObserverCallback,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(callback);
  const elements = Array.isArray(targets) ? targets : [targets];
  for (const element of elements) {
    observer.observe(element);
  }
  return () => observer.disconnect();
}
