import type { BrowserWindow, WebContents, WebContentsView } from "electron";

export interface NativeViewStackCoordinatorOptions {
  getWindow: () => BrowserWindow | null;
}

/**
 * NativeViewStackCoordinator ensures deterministic child-view stacking
 * order across all native WebContentsViews attached to the window's contentView.
 *
 * Layers:
 * - Bottom: Active tool surfaces (CodeHost sessions, BrowserHost sessions, comparisons)
 * - Middle: Automation and transient modal surfaces
 * - Top: Tour mascot and the Workspace Tour checklist
 * - Topmost: Notification overlay view
 *
 * Invariant: The notification overlay view is ALWAYS at the highest index in
 * `window.contentView.children`, preventing native tool surfaces from ever
 * covering application notifications or requiring native view detaches.
 */
export class NativeViewStackCoordinator {
  private readonly getWindow: () => BrowserWindow | null;
  private tourMascotView: WebContentsView | null = null;
  private tourChecklistView: WebContentsView | null = null;
  private notificationOverlayView: WebContentsView | null = null;
  private readonly toolViews = new Set<WebContentsView>();
  private readonly automationViews = new Set<WebContentsView>();
  private readonly focusHandlers = new Map<WebContents, () => void>();
  private lastFocusedWebContents: WebContents | null = null;
  private trackedWindow: BrowserWindow | null = null;
  private toolViewsSuspended = false;
  private suspendedViews: WebContentsView[] = [];

  constructor(options: NativeViewStackCoordinatorOptions) {
    this.getWindow = options.getWindow;
  }

  /**
   * Attach or activate a tool view (Code session, Browser session, etc.)
   * ensuring it is positioned below the notification overlay.
   */
  public attachToolView(view: WebContentsView): void {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    this.trackWindowFocus(window);
    this.trackViewFocus(view);
    this.toolViews.add(view);
    if (this.toolViewsSuspended) {
      if (!this.suspendedViews.includes(view)) this.suspendedViews.push(view);
      return;
    }

    const children = window.contentView.children;
    const overlay = this.notificationOverlayView;

    if (!children.includes(view)) {
      if (overlay && children.includes(overlay)) {
        const overlayIndex = children.indexOf(overlay);
        window.contentView.addChildView(view, overlayIndex);
      } else {
        window.contentView.addChildView(view);
      }
    }
    this.ensureTopmost();
  }

  /**
   * Detach a tool view from the window's contentView.
   */
  public detachToolView(view: WebContentsView): void {
    this.toolViews.delete(view);
    this.suspendedViews = this.suspendedViews.filter((candidate) => candidate !== view);
    this.untrackViewFocus(view);
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    if (window.contentView.children.includes(view)) {
      window.contentView.removeChildView(view);
    }
  }

  /**
   * Attach an automation or transient surface (e.g. screenshot capture)
   * below the notification overlay.
   */
  public attachAutomationView(view: WebContentsView, index = 0): void {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    this.trackWindowFocus(window);
    this.trackViewFocus(view);
    this.automationViews.add(view);
    if (this.toolViewsSuspended) {
      if (!this.suspendedViews.includes(view)) this.suspendedViews.splice(index, 0, view);
      return;
    }
    const children = window.contentView.children;
    const overlay = this.notificationOverlayView;

    if (!children.includes(view)) {
      if (overlay && children.includes(overlay)) {
        const targetIndex = Math.min(index, children.indexOf(overlay));
        window.contentView.addChildView(view, targetIndex);
      } else {
        window.contentView.addChildView(view, index);
      }
    }

    this.ensureTopmost();
  }

  /**
   * Detach an automation view.
   */
  public detachAutomationView(view: WebContentsView): void {
    this.automationViews.delete(view);
    this.suspendedViews = this.suspendedViews.filter((candidate) => candidate !== view);
    this.untrackViewFocus(view);
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    if (window.contentView.children.includes(view)) {
      window.contentView.removeChildView(view);
    }
  }

  /** Keep native tools behind renderer-owned quit dialogs and close animations.
   * Detach rather than destroy so cancellation preserves loaded pages and editors.
   */
  public setToolViewsSuspended(suspended: boolean): void {
    if (this.toolViewsSuspended === suspended) return;
    this.toolViewsSuspended = suspended;
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    if (suspended) {
      this.suspendedViews = window.contentView.children.filter(
        (view) =>
          this.toolViews.has(view as WebContentsView) ||
          this.automationViews.has(view as WebContentsView),
      ) as WebContentsView[];
      for (const view of this.suspendedViews) {
        window.contentView.removeChildView(view);
      }
      window.webContents.focus();
      return;
    }

    const views = this.suspendedViews;
    this.suspendedViews = [];
    for (const view of views) {
      if (view.webContents.isDestroyed()) continue;
      if (this.toolViews.has(view)) this.attachToolView(view);
      else if (this.automationViews.has(view))
        this.attachAutomationView(view, window.contentView.children.length);
    }
    this.ensureTopmost();
  }

  /**
   * Set or update the dedicated notification overlay view.
   * Calling this guarantees the notification view is placed topmost.
   */
  public setNotificationOverlayView(view: WebContentsView): void {
    this.notificationOverlayView = view;
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    // In Electron, addChildView reorders an already-attached child view to the top
    window.contentView.addChildView(view);
  }

  /**
   * Remove the notification overlay view from contentView.
   */
  public removeNotificationOverlayView(): void {
    const view = this.notificationOverlayView;
    this.notificationOverlayView = null;
    if (!view) return;

    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;

    if (window.contentView.children.includes(view)) {
      window.contentView.removeChildView(view);
    }
  }

  /**
   * Get the registered notification overlay view.
   */
  public getNotificationOverlayView(): WebContentsView | null {
    return this.notificationOverlayView;
  }

  /**
   * Re-asserts that the notification overlay view sits at the highest index in
   * `contentView.children`.
   */
  public ensureTopmost(): void {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;
    const children = window.contentView.children;
    const overlays = [
      this.tourMascotView,
      this.tourChecklistView,
      this.notificationOverlayView,
    ].filter((view): view is WebContentsView => view !== null && children.includes(view));
    if (
      overlays.some((view, index) => children[children.length - overlays.length + index] !== view)
    ) {
      for (const view of overlays) window.contentView.addChildView(view);
    }
  }

  public setTourMascotView(view: WebContentsView | null): void {
    const window = this.getWindow();
    if (window && !window.isDestroyed()) {
      if (this.tourMascotView && window.contentView.children.includes(this.tourMascotView)) {
        window.contentView.removeChildView(this.tourMascotView);
      }
      if (view) window.contentView.addChildView(view);
    }
    this.tourMascotView = view;
    this.ensureTopmost();
  }

  /** The Workspace Tour checklist: above every tool surface, below notifications. */
  public setTourChecklistView(view: WebContentsView | null): void {
    const window = this.getWindow();
    if (window && !window.isDestroyed()) {
      if (this.tourChecklistView && window.contentView.children.includes(this.tourChecklistView)) {
        window.contentView.removeChildView(this.tourChecklistView);
      }
      if (view) window.contentView.addChildView(view);
    }
    this.tourChecklistView = view;
    this.ensureTopmost();
  }

  /**
   * Check if a specific view is currently topmost.
   */
  public isTopmost(view: WebContentsView): boolean {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return false;
    const children = window.contentView.children;
    return children.length > 0 && children[children.length - 1] === view;
  }

  /** Restore focus to the renderer or native surface that owned it before the overlay was used. */
  public restoreLastFocusedWebContents(): boolean {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return false;
    this.trackWindowFocus(window);

    const target = this.lastFocusedWebContents;
    if (target && !target.isDestroyed()) {
      target.focus();
      return true;
    }

    if (!window.webContents.isDestroyed()) {
      window.webContents.focus();
      return true;
    }
    return false;
  }

  private trackWindowFocus(window: BrowserWindow): void {
    if (this.trackedWindow === window) return;
    if (this.trackedWindow) {
      this.untrackWebContents(this.trackedWindow.webContents);
    }
    this.trackedWindow = window;
    this.trackWebContents(window.webContents);
    if (window.webContents.isFocused()) {
      this.lastFocusedWebContents = window.webContents;
    }
  }

  private trackViewFocus(view: WebContentsView): void {
    this.trackWebContents(view.webContents);
    if (view.webContents.isFocused()) {
      this.lastFocusedWebContents = view.webContents;
    }
  }

  private trackWebContents(contents: WebContents): void {
    if (this.focusHandlers.has(contents)) return;
    const handler = () => {
      if (this.toolViewsSuspended && contents !== this.trackedWindow?.webContents) {
        this.trackedWindow?.webContents.focus();
        return;
      }
      this.lastFocusedWebContents = contents;
    };
    this.focusHandlers.set(contents, handler);
    contents.on("focus", handler);
  }

  private untrackViewFocus(view: WebContentsView): void {
    this.untrackWebContents(view.webContents);
  }

  private untrackWebContents(contents: WebContents): void {
    const handler = this.focusHandlers.get(contents);
    if (!handler) return;
    contents.removeListener("focus", handler);
    this.focusHandlers.delete(contents);
    if (this.lastFocusedWebContents === contents) {
      this.lastFocusedWebContents = null;
    }
  }

  /**
   * Clean up all references.
   */
  public destroy(): void {
    this.setTourMascotView(null);
    this.setTourChecklistView(null);
    this.removeNotificationOverlayView();
    for (const [contents, handler] of this.focusHandlers) {
      if (!contents.isDestroyed()) {
        contents.removeListener("focus", handler);
      }
    }
    this.focusHandlers.clear();
    this.lastFocusedWebContents = null;
    this.trackedWindow = null;
    this.toolViews.clear();
    this.automationViews.clear();
    this.suspendedViews = [];
    this.toolViewsSuspended = false;
  }
}
