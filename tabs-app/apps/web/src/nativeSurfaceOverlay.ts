import { useEffect, useRef } from "react";

const BLOCKING_NATIVE_SURFACE_OVERLAY_SELECTORS = [
  "[data-slot='menu-positioner']",
  "[data-slot='study-project-deck']",
  "[data-slot='notification-history-panel']",
  "[data-slot='popover-positioner']",
  "[data-slot='dialog-backdrop']",
  "[data-slot='dialog-popup']",
  "[data-slot='alert-dialog-backdrop']",
  "[data-slot='alert-dialog-popup']",
  "[data-slot='command-dialog-backdrop']",
  "[data-slot='command-dialog-popup']",
  "[data-slot='code-resize-overlay']",
  "[data-slot='quick-actions-overlay']",
  "[data-slot='workspace-tour-overlay']",
] as const;

const SETTINGS_LAYER_SELECTOR = "[data-slot='settings-layer'][data-open]";
const BLOCKING_OVERLAY_SELECTOR = BLOCKING_NATIVE_SURFACE_OVERLAY_SELECTORS.join(", ");

/**
 * Native WebContentsViews sit above renderer CSS, so modal overlays that must
 * remain readable or interactive temporarily suspend the active native surface.
 * Toast notifications render in a dedicated topmost WebContentsView and do not
 * suspend native surfaces. The interactive renderer-owned history panel does.
 */
export const NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR = `${BLOCKING_OVERLAY_SELECTOR}, ${SETTINGS_LAYER_SELECTOR}`;

const CAPTURE_BUDGET_MS = 32;

function containsBlockingOverlay(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.matches(NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR) ||
      node.querySelector(NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR) !== null)
  );
}

export function isNativeSurfaceBlockingOverlaySlot(
  slot: string,
  _options?: { interactive?: boolean },
): boolean {
  return BLOCKING_NATIVE_SURFACE_OVERLAY_SELECTORS.some(
    (selector) => selector === `[data-slot='${slot}']`,
  );
}

export function shouldSuspendNativeSurfaceForOverlay(
  surfaceReady: boolean,
  overlayOpen: boolean,
): boolean {
  return surfaceReady && overlayOpen;
}

export interface NativeSurfaceOverlaySuspensionOptions {
  enabled: boolean;
  surfaceReady: boolean;
  onSuspend: () => void;
  onResume: () => void | Promise<void>;
  debounceMs?: number;
  /** The native host already hides this surface while opaque Settings is open. */
  ignoreSettingsLayer?: boolean;
  captureBackdrop?: () => Promise<string | null>;
  backdropHost?: { current: HTMLElement | null };
}

function nextFrames(count: number): Promise<void> {
  if (typeof requestAnimationFrame !== "function") return Promise.resolve();
  return new Promise((resolve) => {
    const step = (remaining: number) => {
      if (remaining <= 0) return resolve();
      requestAnimationFrame(() => step(remaining - 1));
    };
    step(count);
  });
}

/**
 * Shared hook to consolidate debounced MutationObserver checks for genuine
 * blocking overlays (menus, dialogs, command palette).
 */
export function useNativeSurfaceOverlaySuspension({
  enabled,
  surfaceReady,
  onSuspend,
  onResume,
  debounceMs = 0,
  ignoreSettingsLayer = false,
  captureBackdrop,
  backdropHost,
}: NativeSurfaceOverlaySuspensionOptions): void {
  const captureRef = useRef(captureBackdrop);
  captureRef.current = captureBackdrop;
  const hostRef = useRef(backdropHost);
  hostRef.current = backdropHost;
  const onSuspendRef = useRef(onSuspend);
  onSuspendRef.current = onSuspend;
  const onResumeRef = useRef(onResume);
  onResumeRef.current = onResume;
  const surfaceReadyRef = useRef(surfaceReady);
  surfaceReadyRef.current = surfaceReady;
  const scheduleSyncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const selector = ignoreSettingsLayer
      ? BLOCKING_OVERLAY_SELECTOR
      : NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR;
    let blocked = false;
    let suspended = false;
    let generation = 0;
    let backdrop: HTMLImageElement | null = null;
    let backdropSize: { width: number; height: number } | null = null;
    let sizeObserver: ResizeObserver | null = null;
    const clearBackdrop = () => {
      sizeObserver?.disconnect();
      sizeObserver = null;
      backdrop?.remove();
      backdrop = null;
      backdropSize = null;
    };
    // A snapshot only stands in for the page at the size it was taken. Once the
    // host is resized (device preset, rotation, window resize), drop it rather
    // than show pixels that no longer match the frame.
    const watchHostSize = (host: HTMLElement) => {
      sizeObserver?.disconnect();
      if (typeof ResizeObserver === "undefined") return;
      sizeObserver = new ResizeObserver(() => {
        if (!backdropSize || !backdrop) return;
        const { width, height } = host.getBoundingClientRect();
        if (
          Math.abs(width - backdropSize.width) > 1 ||
          Math.abs(height - backdropSize.height) > 1
        ) {
          clearBackdrop();
        }
      });
      sizeObserver.observe(host);
    };
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let captureTimer: ReturnType<typeof setTimeout> | undefined;

    const syncOverlayVisibility = () => {
      debounceTimer = null;
      const settingsCoveringSurface =
        ignoreSettingsLayer && document.querySelector(SETTINGS_LAYER_SELECTOR) !== null;
      const overlayElement = settingsCoveringSurface ? null : document.querySelector(selector);
      const shouldSuspend = shouldSuspendNativeSurfaceForOverlay(
        surfaceReadyRef.current,
        overlayElement !== null,
      );

      if (shouldSuspend === blocked) {
        return;
      }

      blocked = shouldSuspend;
      const current = ++generation;
      clearTimeout(captureTimer);
      if (shouldSuspend) {
        const suspend = () => {
          if (current !== generation || suspended) return;
          clearTimeout(captureTimer);
          suspended = true;
          onSuspendRef.current();
        };
        const capture = captureRef.current;
        const host = hostRef.current?.current;
        if (!host || !capture) {
          suspend();
          return;
        }

        // Give a fast capture time to paint before hiding the native surface. A slow capture
        // can arrive after suspension but never holds an overlay behind the native view.
        captureTimer = setTimeout(suspend, CAPTURE_BUDGET_MS);
        const { width, height } = host.getBoundingClientRect();
        void (async () => {
          try {
            const source = await capture();
            if (!source || current !== generation) return;
            const image = new Image();
            image.src = source;
            image.alt = "";
            image.setAttribute("aria-hidden", "true");
            image.draggable = false;
            image.className = "pointer-events-none absolute left-0 top-0 select-none";
            image.dataset.slot = "native-surface-backdrop";
            await image.decode();
            if (current !== generation) return;
            const bounds = host.getBoundingClientRect();
            if (
              width <= 0 ||
              height <= 0 ||
              Math.abs(bounds.width - width) > 1 ||
              Math.abs(bounds.height - height) > 1
            )
              return;
            image.style.width = `${width}px`;
            image.style.height = `${height}px`;
            clearBackdrop();
            host.append(image);
            backdrop = image;
            backdropSize = { width, height };
            watchHostSize(host);
          } catch {
            // A failed backdrop can be omitted; the overlay remains interactive.
          } finally {
            suspend();
          }
        })();
      } else if (suspended) {
        suspended = false;
        // Keep the captured pixels until the native view has reattached and
        // composited a frame, so closing a menu never flashes the empty host.
        void Promise.resolve(onResumeRef.current())
          .then(() => nextFrames(2))
          .finally(() => {
            if (current === generation) clearBackdrop();
          });
      } else clearBackdrop();
    };

    const scheduleSync = () => {
      if (debounceTimer !== null) return;
      debounceTimer = setTimeout(syncOverlayVisibility, debounceMs);
    };

    if (typeof document === "undefined" || !document.body) {
      return;
    }
    scheduleSyncRef.current = scheduleSync;
    scheduleSync();

    const observer = new MutationObserver((records) => {
      if (
        records.some((record) => {
          if (record.type === "attributes") {
            return (
              record.attributeName === "data-slot" ||
              (record.target as Element).getAttribute("data-slot") === "settings-layer"
            );
          }
          return (
            Array.from(record.addedNodes).some(containsBlockingOverlay) ||
            Array.from(record.removedNodes).some(containsBlockingOverlay)
          );
        })
      )
        scheduleSync();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-open", "data-slot"],
    });

    return () => {
      scheduleSyncRef.current = null;
      ++generation;
      clearTimeout(captureTimer);
      clearBackdrop();
      observer.disconnect();
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    };
  }, [enabled, debounceMs, ignoreSettingsLayer]);
  useEffect(() => scheduleSyncRef.current?.(), [surfaceReady]);
}
