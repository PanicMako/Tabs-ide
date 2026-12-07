import { useEffect, useState } from "react";

export interface TourRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
}

/** The first visible element matching `selector`, or null. */
export function findTourTarget(selector: string): HTMLElement | null {
  if (!selector || typeof document === "undefined") return null;
  try {
    return (
      [...document.querySelectorAll<HTMLElement>(selector)].find((element) => isVisible(element)) ??
      null
    );
  } catch {
    return null;
  }
}

function measure(selector: string | null): TourRect | null {
  if (!selector) return null;
  const target = findTourTarget(selector);
  if (!target) return null;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function sameRect(a: TourRect | null, b: TourRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * Live viewport rectangles for several selectors. Re-measures on DOM changes, resize and
 * scroll (coalesced to one frame) so labels and spotlights follow the real controls.
 */
export function useTourTargets<K extends string>(
  selectors: Readonly<Record<K, string | null>>,
  enabled = true,
): Readonly<Record<K, TourRect | null>> {
  const key = JSON.stringify(selectors);
  const [rects, setRects] = useState<Record<K, TourRect | null>>(
    () =>
      Object.fromEntries(Object.keys(selectors).map((id) => [id, null])) as Record<
        K,
        TourRect | null
      >,
  );
  useEffect(() => {
    const entries = Object.entries(JSON.parse(key)) as Array<[K, string | null]>;
    if (!enabled || typeof window === "undefined") {
      setRects(Object.fromEntries(entries.map(([id]) => [id, null])) as Record<K, TourRect | null>);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      setRects((previous) => {
        let changed = false;
        const next = {} as Record<K, TourRect | null>;
        for (const [id, selector] of entries) {
          const rect = measure(selector);
          next[id] = rect;
          if (!sameRect(previous[id] ?? null, rect)) changed = true;
        }
        return changed || Object.keys(previous).length !== entries.length ? next : previous;
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, { passive: true, capture: true });
    // Layout can settle without DOM mutations (fonts, transitions); a slow poll catches it.
    const poll = window.setInterval(schedule, 500);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      window.clearInterval(poll);
    };
  }, [key, enabled]);
  return rects;
}

export function useTourTarget(selector: string | null, enabled = true): TourRect | null {
  return useTourTargets({ target: selector }, enabled).target;
}
