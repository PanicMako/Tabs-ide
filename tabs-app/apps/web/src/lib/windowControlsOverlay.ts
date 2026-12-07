type TitlebarRect = { x: number; y: number; width: number; height: number };

export interface WindowControlsOverlay extends EventTarget {
  readonly visible: boolean;
  getTitlebarAreaRect(): TitlebarRect;
}

export interface WindowControlsInsets {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export const noWindowControls: WindowControlsInsets = { left: 0, right: 0, bottom: 0 };
const lastGeometry = new WeakMap<
  WindowControlsOverlay,
  { rect: TitlebarRect; viewportWidth: number; insets: WindowControlsInsets }
>();

export function windowControlsFallback(
  platform: "mac" | "windows" | "other",
): WindowControlsInsets {
  // The native controls stay the same size while app zoom changes CSS pixels.
  // These bounds cover startup at the smallest zoom until Electron reports the geometry.
  if (platform === "mac") return { left: 128, right: 0, bottom: 72 };
  if (platform === "windows") return { left: 0, right: 224, bottom: 58 };
  return noWindowControls;
}

export function readWindowControlsInsets(
  viewportWidth: number,
  overlay: WindowControlsOverlay | undefined,
  fallback: WindowControlsInsets,
  fullscreen?: boolean,
): WindowControlsInsets {
  if (fullscreen || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return noWindowControls;
  }
  if (!overlay) return fallback;
  const previous = lastGeometry.get(overlay);
  const interim = previous?.insets ?? fallback;
  if (!overlay.visible) {
    return fullscreen === undefined && previous ? noWindowControls : interim;
  }
  const rect = overlay.getTitlebarAreaRect();
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.x < 0 ||
    rect.x >= viewportWidth ||
    rect.y < 0 ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    rect.x + rect.width > viewportWidth + 1
  )
    return interim;
  // A resize can notify the page before Electron sends the new titlebar rectangle.
  // Reusing the old width against the new viewport invents a caption-sized gap.
  if (
    previous &&
    viewportWidth !== previous.viewportWidth &&
    rect.x === previous.rect.x &&
    rect.y === previous.rect.y &&
    rect.width === previous.rect.width &&
    rect.height === previous.rect.height
  )
    return previous.insets;

  const insets = {
    left: Math.ceil(rect.x),
    right: Math.ceil(Math.max(0, viewportWidth - rect.x - rect.width)),
    bottom: Math.ceil(rect.y + rect.height),
  };
  lastGeometry.set(overlay, { rect, viewportWidth, insets });
  return insets;
}

export function subscribeWindowControlsGeometry(
  overlay: WindowControlsOverlay | undefined,
  viewport: EventTarget,
  onChange: () => void,
): () => void {
  overlay?.addEventListener("geometrychange", onChange);
  viewport.addEventListener("resize", onChange);
  viewport.addEventListener("tabs-zoom-change", onChange);
  return () => {
    overlay?.removeEventListener("geometrychange", onChange);
    viewport.removeEventListener("resize", onChange);
    viewport.removeEventListener("tabs-zoom-change", onChange);
  };
}
