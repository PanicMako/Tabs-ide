import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { peekTimelineReadingPosition } from "../ChatView.logic";
import type { AssistantCitationListHandle } from "./AssistantCitationSource";

const OVERSCAN = 8;
export const MIN_VIRTUAL_TIMELINE_SIZE = 72;

export interface VirtualTimelineScrollOptions {
  align?: "start" | "center" | "end" | "auto";
  offsetPx?: number;
  animated?: boolean;
  onMounted?: () => void;
}

export function useVirtualTimelineWindow({
  enabled,
  restore,
  root,
  viewport,
  rowIds,
  pinnedRowIds = [],
  threadKey,
  estimateSize,
  onVirtualLayout,
}: {
  enabled: boolean;
  restore: boolean;
  root: RefObject<HTMLDivElement | null>;
  viewport: HTMLDivElement | null;
  rowIds: readonly string[];
  pinnedRowIds?: readonly string[];
  threadKey?: string | undefined;
  estimateSize: (index: number) => number;
  onVirtualLayout?: () => void;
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
  const indexByIdRef = useRef(indexById);
  indexByIdRef.current = indexById;
  const rowIdsRef = useRef(rowIds);
  rowIdsRef.current = rowIds;
  const estimateSizeRef = useRef(estimateSize);
  estimateSizeRef.current = estimateSize;
  const onVirtualLayoutRef = useRef(onVirtualLayout);
  onVirtualLayoutRef.current = onVirtualLayout;

  const positionListenersRef = useRef(new Map<string, Set<() => void>>());
  const globalListenersRef = useRef(new Map<string, Set<() => void>>());
  const lastTotalSizeRef = useRef(-1);
  const notifyFrameRef = useRef<number | null>(null);

  const emitVirtualChange = useCallback(() => {
    if (notifyFrameRef.current !== null) return;
    if (typeof requestAnimationFrame === "undefined") return;
    notifyFrameRef.current = requestAnimationFrame(() => {
      notifyFrameRef.current = null;
      onVirtualLayoutRef.current?.();
      for (const callbacks of positionListenersRef.current.values()) {
        for (const callback of callbacks) callback();
      }
      for (const signal of ["totalSize", "headerSize"]) {
        const callbacks = globalListenersRef.current.get(signal);
        if (callbacks) {
          for (const callback of callbacks) callback();
        }
      }
    });
  }, []);

  useEffect(
    () => () => {
      if (notifyFrameRef.current !== null) {
        cancelAnimationFrame(notifyFrameRef.current);
        notifyFrameRef.current = null;
      }
    },
    [],
  );

  const getItemKey = useCallback((index: number) => rowIds[index]!, [rowIds]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indices = defaultRangeExtractor(range);
      const seen = new Set(indices);
      const pushId = (id: string | undefined) => {
        if (id === undefined) return;
        const index = indexById.get(id);
        if (index !== undefined && !seen.has(index)) {
          seen.add(index);
          indices.push(index);
        }
      };
      for (const id of retained) pushId(id);
      for (const id of pinnedRowIds) pushId(id);
      pushId(restoreRow);
      return indices.toSorted((left, right) => left - right);
    },
    [indexById, pinnedRowIds, retained, restoreRow],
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
    onChange: (instance) => {
      const nextTotal = instance.getTotalSize();
      if (nextTotal !== lastTotalSizeRef.current) {
        lastTotalSizeRef.current = nextTotal;
        emitVirtualChange();
      }
    },
  });

  const listRef = useRef(list);
  listRef.current = list;

  useLayoutEffect(() => {
    if (!enabled) return;
    emitVirtualChange();
  }, [emitVirtualChange, enabled, rowIds, scrollMargin]);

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
    if (typeof ResizeObserver === "undefined") return;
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

  const activeOffsetScrollCancelRef = useRef<(() => void) | null>(null);
  const activeRowScrollCancelRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      activeOffsetScrollCancelRef.current?.();
      activeRowScrollCancelRef.current?.();
    },
    [],
  );

  const citationListHandleRef = useRef<AssistantCitationListHandle | null>(null);
  citationListHandleRef.current = useMemo<AssistantCitationListHandle | null>(() => {
    if (!enabled || !viewport) return null;
    return {
      getScrollableNode: () => viewport,
      getState: () => ({
        scroll: viewport.scrollTop,
        indexByKey: (key: string) => indexByIdRef.current.get(key),
        sizeAtIndex: (index: number) =>
          listRef.current.measurementsCache[index]?.size ?? estimateSizeRef.current(index),
        listenToPosition: (key: string, callback: () => void) => {
          let listeners = positionListenersRef.current.get(key);
          if (!listeners) {
            listeners = new Set();
            positionListenersRef.current.set(key, listeners);
          }
          listeners.add(callback);
          return () => {
            listeners?.delete(callback);
            if (listeners?.size === 0) positionListenersRef.current.delete(key);
          };
        },
        listen: (signal: string, callback: () => void) => {
          if (signal === "scroll") {
            viewport.addEventListener("scroll", callback, { passive: true });
            return () => viewport.removeEventListener("scroll", callback);
          }
          let listeners = globalListenersRef.current.get(signal);
          if (!listeners) {
            listeners = new Set();
            globalListenersRef.current.set(signal, listeners);
          }
          listeners.add(callback);
          return () => {
            listeners?.delete(callback);
            if (listeners?.size === 0) globalListenersRef.current.delete(signal);
          };
        },
      }),
      scrollToOffset: ({ offset, animated }) => {
        activeOffsetScrollCancelRef.current?.();
        const maxOffset = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        const target = Math.max(0, Math.min(maxOffset, offset));
        if (!animated) {
          viewport.scrollTop = target;
          return new Promise<void>((resolve) => {
            const frame = requestAnimationFrame(() => {
              activeOffsetScrollCancelRef.current = null;
              resolve();
            });
            activeOffsetScrollCancelRef.current = () => {
              cancelAnimationFrame(frame);
              resolve();
            };
          });
        }
        return new Promise<void>((resolve) => {
          let done = false;
          let frame: number | null = null;
          let stableFrames = 0;
          let lastTop = viewport.scrollTop;
          const finish = () => {
            if (done) return;
            done = true;
            if (frame !== null) cancelAnimationFrame(frame);
            viewport.removeEventListener("scrollend", finish);
            window.clearTimeout(timer);
            if (activeOffsetScrollCancelRef.current === finish) {
              activeOffsetScrollCancelRef.current = null;
            }
            resolve();
          };
          activeOffsetScrollCancelRef.current = finish;
          const timer = window.setTimeout(finish, 750);
          viewport.addEventListener("scrollend", finish, { once: true });
          viewport.scrollTo({ top: target, behavior: "smooth" });
          const check = () => {
            if (done) return;
            const currentTop = viewport.scrollTop;
            if (Math.abs(currentTop - target) <= 1) {
              finish();
              return;
            }
            if (Math.abs(currentTop - lastTop) < 0.5) {
              stableFrames += 1;
              if (stableFrames >= 4) {
                finish();
                return;
              }
            } else {
              stableFrames = 0;
            }
            lastTop = currentTop;
            frame = requestAnimationFrame(check);
          };
          frame = requestAnimationFrame(check);
        });
      },
    };
  }, [enabled, viewport]);

  const scrollToRowIndex = useCallback(
    (index: number, options: VirtualTimelineScrollOptions = {}) => {
      activeRowScrollCancelRef.current?.();
      if (!viewport || index < 0 || index >= rowIdsRef.current.length) return;
      const rowId = rowIdsRef.current[index];
      if (!rowId) return;
      const align = options.align ?? "start";
      const offsetPx = options.offsetPx ?? 0;
      const animated = options.animated ?? false;

      let cancelled = false;
      let frame: number | null = null;
      let settledNotified = false;
      let attempts = 0;
      const cancel = () => {
        if (cancelled) return;
        cancelled = true;
        if (frame !== null) cancelAnimationFrame(frame);
        viewport.removeEventListener("wheel", cancelOnUser);
        viewport.removeEventListener("pointerdown", cancelOnUser);
        viewport.removeEventListener("touchmove", cancelOnUser);
        viewport.removeEventListener("keydown", cancelOnUser);
        if (activeRowScrollCancelRef.current === cancel) {
          activeRowScrollCancelRef.current = null;
        }
      };
      const cancelOnUser = () => cancel();
      activeRowScrollCancelRef.current = cancel;
      viewport.addEventListener("wheel", cancelOnUser, { passive: true });
      viewport.addEventListener("pointerdown", cancelOnUser, { passive: true });
      viewport.addEventListener("touchmove", cancelOnUser, { passive: true });
      viewport.addEventListener("keydown", cancelOnUser);

      const initialPair = listRef.current.getOffsetForIndex(index, align);
      const initialTarget = initialPair ? Math.max(0, initialPair[0] - offsetPx) : undefined;
      if (initialTarget !== undefined) {
        viewport.scrollTo({
          top: initialTarget,
          behavior: animated ? "smooth" : "auto",
        });
      } else {
        listRef.current.scrollToIndex(index, {
          align,
          behavior: animated ? "smooth" : "auto",
        });
      }

      const startedAt = performance.now();
      let lastScrollTop = viewport.scrollTop;
      let stableWhileScrolling = 0;

      const tick = () => {
        if (cancelled) return;
        attempts += 1;
        const mounted = root.current?.querySelector<HTMLElement>(
          `[data-timeline-row-id="${CSS.escape(rowId)}"]`,
        );
        if (animated && performance.now() - startedAt < 750) {
          const currentTop = viewport.scrollTop;
          const reached = initialTarget !== undefined && Math.abs(currentTop - initialTarget) <= 2;
          const stopped = Math.abs(currentTop - lastScrollTop) < 0.5;
          lastScrollTop = currentTop;
          stableWhileScrolling = stopped ? stableWhileScrolling + 1 : 0;
          if (!reached && stableWhileScrolling < 4) {
            frame = requestAnimationFrame(tick);
            return;
          }
        }
        if (mounted) {
          const rowRect = mounted.getBoundingClientRect();
          const viewportRect = viewport.getBoundingClientRect();
          if (align === "start") {
            const actualOffset = rowRect.top - viewportRect.top;
            if (Math.abs(actualOffset - offsetPx) > 1.5) {
              viewport.scrollTop += actualOffset - offsetPx;
            }
          } else if (align === "center") {
            if (rowRect.bottom <= viewportRect.top || rowRect.top >= viewportRect.bottom) {
              const target =
                viewport.scrollTop +
                (rowRect.top - viewportRect.top) -
                Math.max(0, (viewport.clientHeight - rowRect.height) / 2);
              viewport.scrollTop = Math.max(0, target);
            }
          }
          if (!settledNotified) {
            settledNotified = true;
            options.onMounted?.();
          }
          // Let newly exposed surrounding virtual items finish measuring for up to 3 frames.
          if (attempts < 4) {
            frame = requestAnimationFrame(tick);
            return;
          }
          cancel();
          return;
        }
        if (attempts < 12) {
          const nextPair = listRef.current.getOffsetForIndex(index, align);
          if (nextPair) {
            const nextTarget = Math.max(0, nextPair[0] - offsetPx);
            if (Math.abs(viewport.scrollTop - nextTarget) > 2) {
              viewport.scrollTop = nextTarget;
            }
          }
          frame = requestAnimationFrame(tick);
        } else {
          cancel();
        }
      };

      frame = requestAnimationFrame(tick);
    },
    [root, viewport],
  );

  return {
    list,
    citationListHandleRef,
    scrollToRowIndex,
  };
}
