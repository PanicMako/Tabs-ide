import { useCallback, useSyncExternalStore } from "react";
import { isElectron } from "../env";
import { isMacPlatform, isWindowsPlatform } from "../lib/utils";
import {
  readWindowControlsInsets,
  subscribeWindowControlsGeometry,
  windowControlsFallback,
  type WindowControlsOverlay,
} from "../lib/windowControlsOverlay";

export function useWindowControlsInset(gutter: number, minimumHeight = 0) {
  const platform =
    typeof window === "undefined"
      ? ""
      : (window.desktopBridge?.getClientPlatform?.() ?? navigator.platform);
  const kind =
    platform === "darwin" || isMacPlatform(platform)
      ? "mac"
      : isWindowsPlatform(platform)
        ? "windows"
        : "other";
  const overlay =
    !isElectron || typeof navigator === "undefined"
      ? undefined
      : (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlay })
          .windowControlsOverlay;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!isElectron || kind === "other" || typeof window === "undefined") return () => {};
      const unsubscribeGeometry = subscribeWindowControlsGeometry(overlay, window, onChange);
      const unsubscribeFullscreen = window.desktopBridge?.onWindowFullscreenChange?.(onChange);
      return () => {
        unsubscribeGeometry();
        unsubscribeFullscreen?.();
      };
    },
    [kind, overlay],
  );
  const getSnapshot = useCallback(() => {
    if (!isElectron || kind === "other" || typeof window === "undefined") return "0:0:0";
    const insets = readWindowControlsInsets(
      window.innerWidth,
      overlay,
      windowControlsFallback(kind),
      window.desktopBridge?.getWindowFullscreen?.(),
    );
    return `${insets.left}:${insets.right}:${insets.bottom}`;
  }, [kind, overlay]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => "0:0:0");
  const [left = 0, right = 0, bottom = 0] = snapshot.split(":").map(Number);
  return {
    // AppKit's rectangle includes matching margins around the traffic lights.
    macCaptionCenter: kind === "mac" && (left > 0 || right > 0) ? bottom / 2 : undefined,
    style: {
      paddingLeft: kind === "mac" ? Math.max(gutter, left) : gutter + left,
      paddingRight: kind === "mac" ? Math.max(gutter, right) : gutter + right,
      minHeight: Math.max(minimumHeight, bottom) || undefined,
    },
  };
}
