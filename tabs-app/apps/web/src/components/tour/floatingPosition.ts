import { useCallback, useRef, useState, type CSSProperties, type PointerEvent } from "react";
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
export function useFloatingPosition(key: string, fallback: CornerPosition = { x: 1, y: 1 }) {
  const ref = useRef<HTMLElement>(null);
  const attach = useCallback((node: HTMLElement | null) => {
    ref.current = node;
  }, []);
  const [position, setPosition] = useState<CornerPosition>(() => readStoredPosition(key, fallback));
  const [drag, setDrag] = useState<CornerPosition | null>(null);
  const pointer = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);
  const suppressClick = useRef(false);

  const commit = useCallback(
    (next: CornerPosition) => {
      setPosition(next);
      saveStoredPosition(key, next);
      setDrag(null);
    },
    [key],
  );

  // The card and pill share a spot within the same caption-safe layer. All input
  // deltas below are in CSS pixels. Read layout only for an actual move.
  const dragBy = useCallback(
    (phase: "move" | "end", dx: number, dy: number) => {
      const node = ref.current;
      const layer = node?.parentElement;
      if (!node || !layer) return;
      const view = { width: layer.clientWidth, height: layer.clientHeight };
      const size = { width: node.offsetWidth, height: node.offsetHeight };
      const at = placeBox(position, size, view);
      const next = positionForOffset({ left: at.left + dx, top: at.top + dy }, size, view);
      const result = {
        x: view.width <= size.width + 2 * MARGIN ? position.x : next.x,
        y: view.height <= size.height + 2 * MARGIN ? position.y : next.y,
      };
      if (phase === "move") setDrag(result);
      else commit(result);
    },
    [commit, position],
  );

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const control = (event.target as Element).closest("button, a, input, [role='menuitem']");
    if (control && control !== event.currentTarget) return;
    suppressClick.current = false;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const move = (event: PointerEvent<HTMLElement>, phase: "move" | "end") => {
    const start = pointer.current;
    if (!start || event.pointerId !== start.id) return;
    if (phase === "end") pointer.current = null;
    const zoom = event.currentTarget.currentCSSZoom || 1;
    const dx = (event.clientX - start.x) / zoom;
    const dy = (event.clientY - start.y) / zoom;
    if (!start.moving && !isDragGesture(dx, dy)) return;
    start.moving = true;
    suppressClick.current = phase === "end";
    dragBy(phase, dx, dy);
  };

  const onPointerCancel = (event: PointerEvent<HTMLElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    setDrag(null);
  };

  const nudge = (key: string) => {
    const delta = {
      ArrowLeft: [-NUDGE, 0],
      ArrowRight: [NUDGE, 0],
      ArrowUp: [0, -NUDGE],
      ArrowDown: [0, NUDGE],
    }[key];
    if (key === "Home") commit(fallback);
    else if (delta) dragBy("end", delta[0]!, delta[1]!);
    else return false;
    return true;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    suppressClick.current = false;
    if (event.altKey && nudge(event.key)) event.preventDefault();
  };

  // Percentage offsets use the layer and percentage translations use the card
  // itself. The two together preserve the free-space ratio on resize, zoom and
  // disclosure animations without a measure/render loop.
  const { x, y } = drag ?? position;
  return {
    ref,
    attach,
    docked: position.x === 1 && position.y === 1,
    dragging: drag !== null,
    style: {
      "--tour-x": x,
      "--tour-y": y,
    } as CSSProperties,
    handleProps: {
      onPointerDown,
      onPointerMove: (event: PointerEvent<HTMLElement>) => move(event, "move"),
      onPointerUp: (event: PointerEvent<HTMLElement>) => move(event, "end"),
      onPointerCancel,
      onLostPointerCapture: onPointerCancel,
      onKeyDown,
    },
    wasDrag: () => suppressClick.current,
    dragBy,
    nudge,
  };
}
