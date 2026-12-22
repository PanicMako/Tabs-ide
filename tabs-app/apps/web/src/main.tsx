import React from "react";
import { createRoot } from "react-dom/client";
import { isElectron } from "./env";
import { StartupShell } from "./StartupShell";
import { activateStartupSplash, updateStartupSplash } from "./lib/startupSplashLifecycle";
import { installScrollingIndicator } from "./lib/scrollingIndicator";
import { handleZoomMenuAction, initializeZoom } from "./state/zoom";
import "./localFonts.css";
import "./index.css";

activateStartupSplash();
initializeZoom();
installScrollingIndicator();
// Register for every app window, including diagnostics popouts and recovery.
const removeZoomMenuListener = window.desktopBridge?.onMenuAction(handleZoomMenuAction);
if (import.meta.hot) import.meta.hot.dispose(() => removeZoomMenuListener?.());
const rootEl = document.getElementById("root")!;
rootEl.removeAttribute("style");
rootEl.className = "h-dvh w-full overflow-hidden";
let pairing: Promise<React.ReactElement | null> | undefined;
const loadApplication = async () => {
  if (!isElectron && /^\/pair\/?$/.test(window.location.pathname)) {
    // Redeem the one-time code once, before the router or primary socket starts.
    const screen = await (pairing ??= import("./browserPairing").then((module) =>
      module.prepareBrowserPairing(),
    ));
    if (screen) {
      updateStartupSplash({ ready: true });
      return screen;
    }
  }
  if (!isElectron && /^\/phone\/?$/.test(window.location.pathname)) {
    // A shared phone never boots the workspace, catalog, or primary WebSocket.
    const { SharedPhoneThreads } = await import("./components/chat/SharedPhoneThreads");
    updateStartupSplash({ ready: true });
    return <SharedPhoneThreads />;
  }
  if (new URLSearchParams(window.location.search).get("data-recovery") === "1") {
    const { default: DataRecoveryScreen } =
      await import("./components/settings/DataRecoveryScreen");
    const error = await window.desktopBridge?.getBackendStartupError?.();
    updateStartupSplash({ ready: true });
    return (
      <DataRecoveryScreen error={error ?? "Tabs paused startup to protect your saved data."} />
    );
  }
  const { startup } = await import("./appStartup");
  const app = await startup;
  // Standalone popouts have no workspace hydration gate.
  const { isPopoutMode } = await import("./lib/utils");
  if (isPopoutMode()) updateStartupSplash({ ready: true });
  return app;
};
createRoot(rootEl).render(
  <React.StrictMode>
    <StartupShell loadApplication={loadApplication} />
  </React.StrictMode>,
);
