import * as Path from "node:path";
import { WebContentsView, type BrowserWindow, type WebContents } from "electron";
import type { TourChecklistOverlayEvent, TourChecklistOverlayState } from "@tabs/contracts";
import type { NativeViewStackCoordinator } from "./nativeViewStackCoordinator";

export const TOUR_CHECKLIST_SYNC_CHANNEL = "desktop:tour-checklist:sync";
export const TOUR_CHECKLIST_INPUT_CHANNEL = "desktop:tour-checklist:input";
export const TOUR_CHECKLIST_EVENT_CHANNEL = "desktop:tour-checklist:event";
export const TOUR_CHECKLIST_CONTENT_CHANNEL = "desktop:tour-checklist:content";

const MAX_HTML_LENGTH = 512 * 1024;
const MAX_STYLE_TEXT = 16 * 1024 * 1024;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validates a renderer payload; returns null for anything malformed. */
export function readTourChecklistState(raw: unknown): TourChecklistOverlayState | null {
  if (!raw || typeof raw !== "object") return null;
  const state = raw as Partial<TourChecklistOverlayState>;
  const bounds = state.bounds;
  if (
    !bounds ||
    !finite(bounds.x) ||
    !finite(bounds.y) ||
    !finite(bounds.width) ||
    !finite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  )
    return null;
  if (
    state.html !== undefined &&
    (typeof state.html !== "string" || state.html.length > MAX_HTML_LENGTH)
  )
    return null;
  if (state.head !== undefined) {
    const { key, stylesheets, styles } = state.head;
    if (
      typeof key !== "string" ||
      !Array.isArray(stylesheets) ||
      !Array.isArray(styles) ||
      !stylesheets.every((href) => typeof href === "string") ||
      !styles.every((text) => typeof text === "string") ||
      styles.reduce((size, text) => size + text.length, 0) > MAX_STYLE_TEXT
    )
      return null;
  }
  if (
    state.rootAttributes !== undefined &&
    (typeof state.rootAttributes !== "object" ||
      state.rootAttributes === null ||
      !Object.values(state.rootAttributes).every((value) => typeof value === "string"))
  )
    return null;
  return state as TourChecklistOverlayState;
}

export function readTourChecklistEvent(raw: unknown): TourChecklistOverlayEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const event = raw as Partial<Record<string, unknown>>;
  if (event.type === "click" && Number.isInteger(event.ref) && (event.ref as number) >= 0)
    return { type: "click", ref: event.ref as number };
  if (event.type === "key" && typeof event.key === "string" && event.key.length <= 32)
    return { type: "key", key: event.key };
  if (
    event.type === "drag" &&
    (event.phase === "move" || event.phase === "end") &&
    finite(event.dx) &&
    finite(event.dy)
  )
    return { type: "drag", phase: event.phase, dx: event.dx, dy: event.dy };
  return null;
}

/**
 * Hosts the Workspace Tour checklist in its own transparent native view, stacked above the
 * Code and Browser views (which a page element can never cover). The page keeps the real,
 * interactive checklist hidden and mirrors its markup here; clicks, keys and drags are sent
 * back to the page, so all behaviour stays in one place.
 */
export class TourChecklistOverlay {
  private view: WebContentsView | null = null;
  private window: BrowserWindow | null = null;
  private loading: Promise<void> | null = null;
  private pageUrl: string | null = null;
  private syncRevision = 0;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly coordinator: NativeViewStackCoordinator,
    /** The overlay page, served from the same origin as the app (fonts, images, styles). */
    private readonly resolvePageUrl: (window: BrowserWindow) => string | null,
  ) {}

  public async sync(raw: unknown): Promise<boolean> {
    if (raw === null) {
      this.syncRevision++;
      this.view?.setVisible(false);
      return true;
    }
    const state = readTourChecklistState(raw);
    const window = this.getWindow();
    if (!state || !window || window.isDestroyed()) return false;
    const pageUrl = this.resolvePageUrl(window);
    if (!pageUrl) return false;
    if (this.view && (this.window !== window || this.pageUrl !== pageUrl)) this.destroy();
    if (!this.view) {
      const view = new WebContentsView({
        webPreferences: {
          preload: Path.join(__dirname, "notificationPreload.js"),
          sandbox: true,
          contextIsolation: true,
        },
      });
      this.view = view;
      this.window = window;
      this.pageUrl = pageUrl;
      view.setBackgroundColor("#00000000");
      view.setVisible(false);
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-navigate", (event) => event.preventDefault());
      this.coordinator.setTourChecklistView(view);
      this.loading = view.webContents.loadURL(pageUrl);
    }
    const loading = this.loading;
    const revision = ++this.syncRevision;
    try {
      await loading;
    } catch {
      if (this.loading === loading) this.destroy();
      return false;
    }
    const view = this.view;
    if (
      this.syncRevision !== revision ||
      this.loading !== loading ||
      !view ||
      view.webContents.isDestroyed()
    )
      return true;
    const [width = 0, height = 0] = window.getContentSize();
    if (width <= 0 || height <= 0) return false;
    // Renderer bounds are CSS pixels, while Electron positions child views in DIPs.
    const zoom = window.webContents.getZoomFactor();
    if (view.webContents.getZoomFactor() !== zoom) view.webContents.setZoomFactor(zoom);
    const viewWidth = Math.min(width, Math.ceil(state.bounds.width * zoom));
    const viewHeight = Math.min(height, Math.ceil(state.bounds.height * zoom));
    view.setBounds({
      x: Math.max(0, Math.min(Math.round(state.bounds.x * zoom), width - viewWidth)),
      y: Math.max(0, Math.min(Math.round(state.bounds.y * zoom), height - viewHeight)),
      width: viewWidth,
      height: viewHeight,
    });
    if (state.head || state.html !== undefined || state.rootAttributes) {
      view.webContents.send(TOUR_CHECKLIST_CONTENT_CHANNEL, {
        head: state.head,
        html: state.html,
        rootAttributes: state.rootAttributes,
      });
    }
    view.setVisible(true);
    this.coordinator.ensureTopmost();
    return true;
  }

  public input(sender: WebContents, raw: unknown): void {
    const window = this.window;
    const view = this.view;
    const event = readTourChecklistEvent(raw);
    if (!event || !view || sender !== view.webContents || !window || window.isDestroyed()) return;
    const zoom = window.webContents.getZoomFactor();
    // Screen pointer deltas are in DIPs. The page moves the checklist in CSS pixels.
    const rendererEvent =
      event.type === "drag" ? { ...event, dx: event.dx / zoom, dy: event.dy / zoom } : event;
    window.webContents.send(TOUR_CHECKLIST_EVENT_CHANNEL, rendererEvent);
    // Keep typing going to whatever had focus (Code, Browser, the app) after a click.
    if (event.type !== "drag" || event.phase === "end")
      this.coordinator.restoreLastFocusedWebContents();
  }

  public destroy(): void {
    this.coordinator.setTourChecklistView(null);
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
    this.window = null;
    this.loading = null;
    this.pageUrl = null;
  }
}
