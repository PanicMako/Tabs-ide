import { EnvironmentId, ThreadId, type DesktopBrowserLink } from "@tabs/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";

import {
  connectedEnvironmentApi,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
} from "../../connection/environmentApiRegistry";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useSettings } from "../../hooks/useSettings";
import { useT } from "../../i18n/I18nProvider";
import { openPullRequestLink } from "../../lib/openPullRequestLink";
import { closeSettingsLayer, useSettingsLayerStore } from "../../lib/settingsLayerStore";
import { createScopedComposerDraftActions } from "../../state/composerDrafts";
import { useCompanionSurfaceStore } from "../../stores/companionSurfaceStore";
import { useRightPanelStore } from "../../stores/rightPanelStore";
import { enqueuePromptLink } from "../promptLinks/promptLinkInbox";
import { toastManager } from "../ui/toast";
import {
  consumeDesktopBrowserMaximize,
  desktopHtmlFilePath,
  desktopWebAddress,
  getDesktopHtmlGrant,
  listenForDesktopBrowserLinks,
  requestDesktopBrowserMaximize,
} from "./desktopBrowserLinks";

function showingBrowser(scope: string) {
  const panel = useRightPanelStore.getState();
  if (
    useSettingsLayerStore.getState().open ||
    panel.choosingSurface ||
    panel.activeTab !== "browser"
  )
    return false;
  return Array.from(document.querySelectorAll<HTMLElement>("[data-companion-browser-scope]")).some(
    (element) =>
      element.dataset.companionBrowserScope === scope && element.getClientRects().length > 0,
  );
}

export function DesktopBrowserLinkReceiver({ ready }: { readonly ready: boolean }) {
  const { handleNewThread } = useHandleNewThread();
  const navigate = useNavigate();
  const params = useParams({ from: "/_chat/$environmentId/$threadId", shouldThrow: false });
  const openPullRequests = useSettings((settings) => settings.pullRequestLinksOpenInApp);
  const t = useT();

  const reportFailure = useEffectEvent(() => {
    toastManager.add({ type: "error", title: t("Could not open the link") });
  });

  const receive = useEffectEvent(async (link: DesktopBrowserLink) => {
    const primary = getPrimaryEnvironmentId();
    const api = primary ? connectedEnvironmentApi(primary) : null;
    if (!primary || !api) throw new Error("The local environment is unavailable.");
    const primaryEnvironmentId = EnvironmentId.makeUnsafe(primary);
    const primaryStillConnected = () =>
      getPrimaryEnvironmentId() === primary && connectedEnvironmentApi(primary) === api;

    const url = link.kind === "web" ? desktopWebAddress(link.url) : null;
    if (link.kind === "web") {
      if (!url) throw new Error("Could not read the web address.");
      if (enqueuePromptLink(url) || (openPullRequests && openPullRequestLink(url))) return;
    }
    const filePath = link.kind === "html" ? desktopHtmlFilePath(link.filePath) : null;
    if (link.kind === "html" && !filePath) throw new Error("Could not read the HTML file path.");
    const desktopHtml = filePath ? { environmentId: primaryEnvironmentId, filePath } : undefined;
    if (desktopHtml) await getDesktopHtmlGrant(desktopHtml, primaryEnvironmentId);

    const surface = desktopHtml ? { desktopHtml } : { url: url! };
    const thread = params
      ? {
          environmentId: EnvironmentId.makeUnsafe(params.environmentId),
          threadId: ThreadId.makeUnsafe(params.threadId),
        }
      : null;
    if (thread && (!desktopHtml || thread.environmentId === primary) && primaryStillConnected()) {
      const scope = `${thread.environmentId}:${thread.threadId}`;
      if (showingBrowser(scope)) {
        useCompanionSurfaceStore.getState().open(scope, "browser", surface);
        return;
      }
    }

    if (!primaryStillConnected()) throw new Error("The local environment changed.");
    const { projectId } = await api.projects.ensureScratch();
    if (!primaryStillConnected()) throw new Error("The local environment changed.");
    const threadId = await handleNewThread(projectId, {
      environmentId: primaryEnvironmentId,
      initialPrompt: "",
      skipNavigation: true,
    });
    if (!threadId) throw new Error("Could not create a scratch conversation.");

    const scope = `${primary}:${threadId}`;
    const tabs = useCompanionSurfaceStore.getState();
    const id = tabs.open(scope, "browser", {
      ...surface,
      desktopScratchProject: { environmentId: primaryEnvironmentId, projectId },
    });
    requestDesktopBrowserMaximize(primaryEnvironmentId, threadId);
    try {
      if (!primaryStillConnected()) throw new Error("The local environment changed.");
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: primaryEnvironmentId, threadId },
      });
      if (useSettingsLayerStore.getState().open) closeSettingsLayer();
      const panel = useRightPanelStore.getState();
      panel.openPanel("browser");
      panel.setMaximized(true);
    } catch (error) {
      consumeDesktopBrowserMaximize(primaryEnvironmentId, threadId);
      tabs.close(scope, id);
      createScopedComposerDraftActions(primaryEnvironmentId).clearDraftThread(threadId);
      throw error;
    }
  });

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!ready || !bridge?.takePendingBrowserLinks || !bridge.onBrowserLinksPending) return;
    return listenForDesktopBrowserLinks({
      take: bridge.takePendingBrowserLinks,
      subscribe: bridge.onBrowserLinksPending,
      connected: (notify) =>
        onEnvironmentApiRegistryEvent((event) => {
          if (event.type === "connected" && event.primary) notify();
        }),
      canDrain: () => {
        const primary = getPrimaryEnvironmentId();
        return primary !== null && connectedEnvironmentApi(primary) !== null;
      },
      receive,
      reportFailure,
    });
  }, [ready]);

  return null;
}
