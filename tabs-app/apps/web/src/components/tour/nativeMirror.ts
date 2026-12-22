import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type {
  TourChecklistOverlayEvent,
  TourChecklistOverlayHead,
  TourChecklistOverlayState,
} from "@tabs/contracts";

/** How long to wait for the native overlay before showing the page's own copy instead. */
const NATIVE_TIMEOUT_MS = 1_500;

function overlayBridge() {
  if (typeof window === "undefined") return null;
  const bridge = window.desktopBridge;
  if (!bridge || bridge.isPopout === true) return null;
  if (typeof bridge.syncTourChecklist !== "function") return null;
  if (typeof bridge.onTourChecklistEvent !== "function") return null;
  return bridge as typeof bridge & {
    syncTourChecklist: NonNullable<typeof bridge.syncTourChecklist>;
    onTourChecklistEvent: NonNullable<typeof bridge.onTourChecklistEvent>;
  };
}

function cssZoom(): number {
  return parseFloat(document.documentElement.style.zoom) || 1;
}

/** The app's stylesheets, so the overlay renders the card exactly as the page would. */
export function readOverlayHead(): TourChecklistOverlayHead {
  const stylesheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .map((link) => link.href)
    .filter(Boolean);
  const styles = [...document.querySelectorAll<HTMLStyleElement>("style")].map(
    (style) => style.textContent ?? "",
  );
  const key = [
    stylesheets.join("|"),
    styles.length,
    styles.reduce((size, text) => size + text.length, 0),
  ].join(":");
  return { key, stylesheets, styles };
}

/** Attributes on <html> that carry the theme (class, data-*, zoom, lang, dir). */
export function readRootAttributes(): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const { name, value } of document.documentElement.attributes) {
    if (name === "class" || name === "style" || name === "lang" || name === "dir")
      attributes[name] = value;
    else if (name.startsWith("data-")) attributes[name] = value;
  }
  return attributes;
}

/** Numbers every button so a click in the overlay can be replayed on the real one. */
export function tagControls(node: HTMLElement): HTMLElement[] {
  const controls = [
    ...(node.matches("button") ? [node] : []),
    ...node.querySelectorAll<HTMLElement>("button"),
  ];
  controls.forEach((control, index) => {
    const ref = String(index);
    if (control.getAttribute("data-tour-ref") !== ref) control.setAttribute("data-tour-ref", ref);
  });
  return controls;
}

/**
 * Shows the checklist above Code and Browser. Those tools are native views stacked over the
 * page, so no page element can cover them. When the desktop app offers the native overlay,
 * the page's card stays mounted but invisible (it is still the real, interactive one) and
 * its markup and position are mirrored into the overlay every frame it changes. Input in the
 * overlay is replayed here: clicks on the matching button, Escape, and drags.
 *
 * Returns "page" when the page should paint the card itself (web build, popouts, or the
 * overlay failed), "native" when the overlay paints it, and "pending" while deciding.
 */
export function useNativeMirror(
  nodeRef: RefObject<HTMLElement | null>,
  /** Changes whenever the mirrored element is swapped (card ↔ pill). */
  nodeKey: string,
  handlers: {
    readonly onEscape: () => void;
    readonly onDrag: (phase: "move" | "end", dx: number, dy: number) => void;
    readonly onNudge: (key: string) => void;
  },
  enabled: boolean,
): "page" | "native" | "pending" {
  const [mode, setMode] = useState<"page" | "native" | "pending">(() =>
    enabled && overlayBridge() ? "pending" : "page",
  );
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  // The overlay keeps its stylesheets across card ↔ pill swaps; only resend them on change.
  const sentHead = useRef("");

  useEffect(() => {
    const bridge = enabled && overlayBridge();
    if (!bridge) return;
    return bridge.onTourChecklistEvent((event: TourChecklistOverlayEvent) => {
      const node = nodeRef.current;
      if (event.type === "click") {
        if (!node) return;
        tagControls(node)[event.ref]?.click();
      } else if (event.type === "key") {
        if (event.key === "Escape") handlersRef.current.onEscape();
        else handlersRef.current.onNudge(event.key);
      } else {
        const zoom = cssZoom();
        handlersRef.current.onDrag(event.phase, event.dx / zoom, event.dy / zoom);
      }
    });
  }, [enabled, nodeRef]);

  useEffect(() => {
    const bridge = enabled && overlayBridge();
    const node = nodeRef.current;
    if (!bridge || !node) return;
    let disposed = false;
    let frame = 0;
    let lastHtml = "";
    let lastRoot = "";
    let lastBounds = "";
    let inFlight = false;
    let again = false;
    // A drag or an animated disclosure can update the card every frame. Only
    // collect the application's stylesheets when the document head changes.
    let cachedHead: TourChecklistOverlayHead | undefined;
    const fallback = window.setTimeout(() => {
      if (!disposed) setMode((current) => (current === "pending" ? "page" : current));
    }, NATIVE_TIMEOUT_MS);

    const publish = () => {
      frame = 0;
      if (disposed) return;
      if (inFlight) {
        again = true;
        return;
      }
      tagControls(node);
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const bounds = {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
      const head = (cachedHead ??= readOverlayHead());
      const root = readRootAttributes();
      const rootKey = JSON.stringify(root);
      const html = node.outerHTML;
      // Page zoom can change the native bounds even if the measured CSS rect is unchanged.
      const boundsKey = [
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        window.devicePixelRatio,
      ].join(",");
      if (
        head.key === sentHead.current &&
        html === lastHtml &&
        rootKey === lastRoot &&
        boundsKey === lastBounds
      )
        return;
      const state: TourChecklistOverlayState = {
        bounds,
        ...(head.key !== sentHead.current ? { head } : {}),
        ...(html !== lastHtml ? { html } : {}),
        ...(rootKey !== lastRoot ? { rootAttributes: root } : {}),
      };
      inFlight = true;
      void bridge
        .syncTourChecklist(state)
        .then((shown) => {
          if (disposed) return;
          if (shown) {
            sentHead.current = head.key;
            lastHtml = html;
            lastRoot = rootKey;
            lastBounds = boundsKey;
          }
          setMode(shown ? "native" : "page");
        })
        .catch(() => {
          if (!disposed) setMode("page");
        })
        .finally(() => {
          inFlight = false;
          if (again && !disposed) {
            again = false;
            schedule();
          }
        });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(publish);
    };

    publish();
    const nodeObserver = new MutationObserver(schedule);
    nodeObserver.observe(node, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    // Theme, zoom and stylesheet changes.
    const rootObserver = new MutationObserver((changes) => {
      if (changes.some((change) => change.target !== document.documentElement)) {
        cachedHead = undefined;
      }
      schedule();
    });
    rootObserver.observe(document.documentElement, { attributes: true });
    rootObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    window.addEventListener("resize", schedule);
    window.addEventListener("tabs-zoom-change", schedule);
    return () => {
      disposed = true;
      window.clearTimeout(fallback);
      if (frame) cancelAnimationFrame(frame);
      nodeObserver.disconnect();
      rootObserver.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("tabs-zoom-change", schedule);
    };
  }, [enabled, nodeRef, nodeKey]);

  // Hide the overlay when the checklist leaves the screen (tour ended, palette open...).
  useLayoutEffect(() => {
    const bridge = enabled && overlayBridge();
    if (!bridge) return;
    const hide = () => {
      sentHead.current = "";
      void bridge.syncTourChecklist(null).catch(() => undefined);
    };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, [enabled]);

  return enabled ? mode : "page";
}
