import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  clampUnit,
  isDragGesture,
  readStoredPosition,
  saveStoredPosition,
  type CornerPosition,
} from "../../lib/cornerPosition";

const MARGIN = 12;
const NUDGE = 24;

interface Box {
  readonly width: number;
  readonly height: number;
}

function viewport() {
  return {
    width: typeof innerWidth === "number" ? innerWidth : 0,
    height: typeof innerHeight === "number" ? innerHeight : 0,
  };
}

/** Top-left pixel offset for a normalized position; the box always stays inside the window. */
export function placeBox(position: CornerPosition, box: Box, view = viewport()) {
  const freeWidth = Math.max(0, view.width - box.width - MARGIN * 2);
  const freeHeight = Math.max(0, view.height - box.height - MARGIN * 2);
  return {
    left: MARGIN + clampUnit(position.x) * freeWidth,
    top: MARGIN + clampUnit(position.y) * freeHeight,
  };
}

/** Normalized position for a top-left pixel offset, clamped to the window. */
export function positionForOffset(
  offset: { readonly left: number; readonly top: number },
  box: Box,
  view = viewport(),
): CornerPosition {
  const freeWidth = Math.max(0, view.width - box.width - MARGIN * 2);
  const freeHeight = Math.max(0, view.height - box.height - MARGIN * 2);
  return {
    x: freeWidth === 0 ? 1 : clampUnit((offset.left - MARGIN) / freeWidth),
    y: freeHeight === 0 ? 1 : clampUnit((offset.top - MARGIN) / freeHeight),
  };
}

/**
 * A floating element the person can drag anywhere in the window. The spot is saved as a
 * 0..1 position (so it survives window resizes) and shared by every element using `key`.
 * Pointer drags move it; a press without movement is still a click; arrow keys nudge it.
 */
export function useFloatingPosition<T extends HTMLElement>(
  key: string,
  fallback: CornerPosition = { x: 1, y: 1 },
) {
  const ref = useRef<T>(null);
  const [position, setPosition] = useState<CornerPosition>(() => readStoredPosition(key, fallback));
  const [box, setBox] = useState<Box>({ width: 0, height: 0 });
  const [dragOffset, setDragOffset] = useState<{ left: number; top: number } | null>(null);
  const [, setViewportTick] = useState(0);
  const suppressClick = useRef(false);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const next = { width: node.offsetWidth, height: node.offsetHeight };
      setBox((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  });

  useEffect(() => {
    const onResize = () => setViewportTick((tick) => tick + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const commit = useCallback(
    (next: CornerPosition) => {
      setPosition(next);
      saveStoredPosition(key, next);
    },
    [key],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      const node = ref.current;
      if (!node) return;
      // Buttons inside a drag handle (other than the handle itself) keep working normally.
      const control = (event.target as Element).closest("button, a, input, [role='menuitem']");
      if (control && control !== event.currentTarget) return;
      const start = { x: event.clientX, y: event.clientY };
      const rect = node.getBoundingClientRect();
      const origin = { left: rect.left, top: rect.top };
      const size = { width: rect.width, height: rect.height };
      let dragging = false;
      suppressClick.current = false;
      const move = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - start.x;
        const dy = moveEvent.clientY - start.y;
        if (!dragging && !isDragGesture(dx, dy)) return;
        dragging = true;
        const view = viewport();
        setDragOffset({
          left: Math.min(Math.max(MARGIN, origin.left + dx), view.width - size.width - MARGIN),
          top: Math.min(Math.max(MARGIN, origin.top + dy), view.height - size.height - MARGIN),
        });
      };
      const end = (endEvent: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        if (!dragging) return;
        suppressClick.current = true;
        commit(
          positionForOffset(
            {
              left: origin.left + endEvent.clientX - start.x,
              top: origin.top + endEvent.clientY - start.y,
            },
            size,
          ),
        );
        setDragOffset(null);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    },
    [commit],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!event.altKey) return;
      const delta = {
        ArrowLeft: [-NUDGE, 0],
        ArrowRight: [NUDGE, 0],
        ArrowUp: [0, -NUDGE],
        ArrowDown: [0, NUDGE],
      }[event.key];
      if (!delta) return;
      event.preventDefault();
      const at = placeBox(position, box);
      commit(positionForOffset({ left: at.left + delta[0]!, top: at.top + delta[1]! }, box));
    },
    [box, commit, position],
  );

  /**
   * A drag that happens somewhere else (the native overlay above Code and Browser), given as
   * the pointer's offset from where the drag began.
   */
  const externalDrag = useRef<{
    origin: { left: number; top: number };
    size: Box;
  } | null>(null);
  const dragBy = useCallback(
    (phase: "move" | "end", dx: number, dy: number) => {
      const node = ref.current;
      if (!externalDrag.current) {
        if (!node) return;
        const rect = node.getBoundingClientRect();
        externalDrag.current = {
          origin: { left: rect.left, top: rect.top },
          size: { width: rect.width, height: rect.height },
        };
      }
      const { origin, size } = externalDrag.current;
      const view = viewport();
      const offset = {
        left: Math.min(Math.max(MARGIN, origin.left + dx), view.width - size.width - MARGIN),
        top: Math.min(Math.max(MARGIN, origin.top + dy), view.height - size.height - MARGIN),
      };
      if (phase === "move") {
        setDragOffset(offset);
        return;
      }
      externalDrag.current = null;
      commit(positionForOffset(offset, size));
      setDragOffset(null);
    },
    [commit],
  );

  /** Call at the top of the element's click handler; true means the press was a drag. */
  const wasDrag = useCallback(() => {
    const dragged = suppressClick.current;
    suppressClick.current = false;
    return dragged;
  }, []);

  const placed = dragOffset ?? placeBox(position, box);
  return {
    ref,
    position,
    dragging: dragOffset !== null,
    style: { left: placed.left, top: placed.top, right: "auto", bottom: "auto" } as const,
    handleProps: { onPointerDown, onKeyDown },
    wasDrag,
    dragBy,
  };
}
