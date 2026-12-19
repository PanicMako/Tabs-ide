import type { WebContents } from "electron";

interface ExtensionHostWindow {
  readonly webContents: WebContents;
  isDestroyed(): boolean;
  on(event: "closed", listener: () => void): unknown;
  removeListener(event: "closed", listener: () => void): unknown;
}

/**
 * A workbench has its own WebContents even when several projects share the
 * same BrowserWindow. Utility processes and extension locks follow that
 * workbench, while embedded browser views still use the real parent window.
 */
export function createNativeCodeHostWindows<Event>(
  Emitter: new () => { event: Event; fire(value: unknown): void; dispose(): void },
  reloadReason: number,
) {
  const onWillLoadWindow = new Emitter();
  const onBeforeCloseWindow = new Emitter();
  const onDidDestroyWindow = new Emitter();
  const windows = new Map<number, { id: number; win: ExtensionHostWindow }>();
  const cleanups = new Map<number, () => void>();

  function unregister(id: number) {
    cleanups.get(id)?.();
  }

  function register(win: ExtensionHostWindow, cleanup: () => void) {
    const { webContents } = win;
    const id = webContents.id;
    unregister(id);
    const window = { id, win };
    const onWillLoad = new Emitter();
    const onDidClose = new Emitter();
    const onDidDestroy = new Emitter();
    const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      // Changing workspaces creates another view. A new document in this
      // view is a reload, including recovery after a renderer crash.
      onWillLoadWindow.fire({ window, reason: reloadReason });
      onWillLoad.fire({ reason: reloadReason });
    };
    // A crash invalidates the renderer's locks immediately, but the same
    // WebContents can load a replacement renderer without re-registering.
    const rendererGone = () => onDidDestroyWindow.fire(window);
    const close = () => {
      if (!cleanups.delete(id)) return;
      win.removeListener("closed", close);
      webContents.removeListener("destroyed", close);
      webContents.removeListener("render-process-gone", rendererGone);
      webContents.removeListener("did-start-navigation", navigate);
      onBeforeCloseWindow.fire(window);
      onDidClose.fire(undefined);
      onDidDestroyWindow.fire(window);
      onDidDestroy.fire(undefined);
      onDidClose.dispose();
      onDidDestroy.dispose();
      onWillLoad.dispose();
      windows.delete(id);
      cleanup();
    };
    windows.set(id, window);
    cleanups.set(id, close);
    win.on("closed", close);
    webContents.on("destroyed", close);
    webContents.on("render-process-gone", rendererGone);
    webContents.on("did-start-navigation", navigate);
    return {
      onDidClose: onDidClose.event,
      onDidDestroy: onDidDestroy.event,
      onWillLoad: onWillLoad.event,
    };
  }

  return {
    windows: windows as ReadonlyMap<number, { id: number; win: ExtensionHostWindow }>,
    windowsService: {
      onDidDestroyWindow: onDidDestroyWindow.event,
      getWindowById: (id: number) => windows.get(id),
    },
    onWillLoadWindow: onWillLoadWindow.event,
    onBeforeCloseWindow: onBeforeCloseWindow.event,
    register,
    unregister,
    dispose() {
      for (const close of cleanups.values()) close();
      onWillLoadWindow.dispose();
      onBeforeCloseWindow.dispose();
      onDidDestroyWindow.dispose();
    },
  };
}
