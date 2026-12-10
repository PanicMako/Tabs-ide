import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { peekTimelineReadingPosition } from "../ChatView.logic";

const OVERSCAN = 8;
export const MIN_VIRTUAL_TIMELINE_SIZE = 72;

export function useTimelineRowWindow({
  enabled,
  restore,
  root,
  viewport,
  rowIds,
  threadKey,
  estimateSize,
}: {
  enabled: boolean;
  restore: boolean;
  root: RefObject<HTMLDivElement | null>;
  viewport: HTMLDivElement | null;
  rowIds: readonly string[];
  threadKey?: string | undefined;
  estimateSize: (index: number) => number;
}) {
  const [scrollMargin, setScrollMargin] = useState(0);
  const [retained, setRetained] = useState<readonly string[]>([]);
  const initialPosition = useMemo(
    () => peekTimelineReadingPosition(threadKey ?? null),
    [threadKey],
  );
  const restoredThreadRef = useRef<string | null>(null);
  const restoreRow =
    restore && threadKey && restoredThreadRef.current !== threadKey
      ? initialPosition?.rowId
      : undefined;
  const indexById = useMemo(() => new Map(rowIds.map((id, index) => [id, index])), [rowIds]);
  const getItemKey = useCallback((index: number) => rowIds[index]!, [rowIds]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indices = defaultRangeExtractor(range);
      for (const id of retained) {
        const index = indexById.get(id);
        if (index !== undefined && !indices.includes(index)) indices.push(index);
      }
      const restoreIndex = restoreRow === undefined ? undefined : indexById.get(restoreRow);
      if (restoreIndex !== undefined && !indices.includes(restoreIndex)) indices.push(restoreIndex);
      return indices.sort((left, right) => left - right);
    },
    [indexById, retained, restoreRow],
  );

  const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rowIds.length,
    enabled,
    useFlushSync: false,
    getScrollElement: () => viewport,
    estimateSize,
    getItemKey,
    overscan: OVERSCAN,
    scrollMargin,
    rangeExtractor,
  });

  useLayoutEffect(() => {
    if (!enabled || !viewport || !root.current) return;
    const measure = () => {
      if (!root.current) return;
      const offset =
        root.current.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top +
        viewport.scrollTop -
        viewport.clientTop;
      setScrollMargin((previous) => (Math.abs(previous - offset) < 0.5 ? previous : offset));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [enabled, root, viewport]);

  useLayoutEffect(() => {
    if (!enabled || !viewport) return;
    const owner = viewport.ownerDocument;
    const rowId = (node: Node | null | undefined) => {
      const element = node instanceof Element ? node : node?.parentElement;
      const row = element?.closest<HTMLElement>("[data-timeline-row-id]");
      return row && viewport.contains(row) ? row.dataset.timelineRowId : undefined;
    };
    const keepInteractiveRows = () => {
      const selection = owner.getSelection();
      const anchor = !selection?.isCollapsed ? rowId(selection?.anchorNode) : undefined;
      const focus = anchor ? rowId(selection?.focusNode) : undefined;
      const start = anchor === undefined ? undefined : indexById.get(anchor);
      const end = focus === undefined ? undefined : indexById.get(focus);
      const range =
        start === undefined || end === undefined
          ? []
          : rowIds.slice(Math.min(start, end), Math.max(start, end) + 1);
      const focused = rowId(owner.activeElement);
      if (focused && !range.includes(focused)) range.push(focused);
      setRetained((previous) =>
        previous.length === range.length && previous.every((id, index) => id === range[index])
          ? previous
          : range,
      );
    };
    owner.addEventListener("selectionchange", keepInteractiveRows);
    owner.addEventListener("focusin", keepInteractiveRows);
    return () => {
      owner.removeEventListener("selectionchange", keepInteractiveRows);
      owner.removeEventListener("focusin", keepInteractiveRows);
    };
  }, [enabled, indexById, rowIds, viewport]);

  useLayoutEffect(() => {
    if (!threadKey || !viewport || !restore || restoredThreadRef.current === threadKey) return;
    const position = initialPosition;
    const index = position ? indexById.get(position.rowId) : undefined;
    if (!position || index === undefined) return;

    let attempts = 0;
    const place = () => {
      if (viewport.clientHeight === 0) return;
      const mounted = root.current?.querySelector<HTMLElement>(
        `[data-timeline-row-id="${CSS.escape(position.rowId)}"]`,
      );
      if (mounted) {
        viewport.scrollTop +=
          mounted.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          position.offsetWithinRow;
        restoredThreadRef.current = threadKey;
      }
      attempts += 1;
      if (attempts < 4) frame = requestAnimationFrame(place);
    };
    let frame = requestAnimationFrame(place);
    const cancel = () => cancelAnimationFrame(frame);
    const cancelForNavigation = () => {
      cancel();
      restoredThreadRef.current = threadKey;
    };
    viewport.addEventListener("pointerdown", cancelForNavigation);
    viewport.addEventListener("wheel", cancelForNavigation);
    viewport.addEventListener("keydown", cancelForNavigation);
    return () => {
      cancel();
      viewport.removeEventListener("pointerdown", cancelForNavigation);
      viewport.removeEventListener("wheel", cancelForNavigation);
      viewport.removeEventListener("keydown", cancelForNavigation);
    };
  }, [indexById, initialPosition, restore, root, scrollMargin, threadKey, viewport]);

  return list;
}
