import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

export const WINDOW_FULLSCREEN_CHANNEL = "desktop:window-fullscreen";

export function publishWindowFullscreen(window: BrowserWindow): void {
  const publish = () => {
    if (!window.isDestroyed()) {
      window.webContents.send(WINDOW_FULLSCREEN_CHANNEL, window.isFullScreen());
    }
  };
  // Preload is already listening at did-finish-load, including after a reload in full screen.
  window.webContents.on("did-finish-load", publish);
  window.on("enter-full-screen", publish);
  window.on("leave-full-screen", publish);
}

export function resolveWindowControlsOverlay(isDark: boolean) {
  // This is the native hit target, independent of the taller Tabs header and renderer zoom.
  return { color: "#00000000", symbolColor: isDark ? "#cfcfcf" : "#202020", height: 36 };
}

export function resolveDesktopTitleBarOptions(
  platform: NodeJS.Platform,
  isDark: boolean,
): Pick<
  BrowserWindowConstructorOptions,
  "titleBarStyle" | "trafficLightPosition" | "titleBarOverlay"
> {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 18 },
      titleBarOverlay: true,
    };
  }
  if (platform === "win32") {
    return { titleBarStyle: "hidden", titleBarOverlay: resolveWindowControlsOverlay(isDark) };
  }
  return { titleBarStyle: "default" };
}

export function updateWindowControlsOverlay(
  platform: NodeJS.Platform,
  windows: Iterable<{
    isDestroyed(): boolean;
    setTitleBarOverlay(options: ReturnType<typeof resolveWindowControlsOverlay>): void;
  } | null>,
  isDark: boolean,
): void {
  if (platform !== "win32") return;
  for (const window of windows) {
    if (window && !window.isDestroyed())
      window.setTitleBarOverlay(resolveWindowControlsOverlay(isDark));
  }
}
