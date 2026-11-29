import { Outlet, createFileRoute } from "@tanstack/react-router";

import { ComposerDictationIndicator } from "../components/chat/ComposerDictationIndicator";
import { PullRequestLinkHost } from "../components/git/PullRequestLinkHost";
import { WorkspaceShell } from "../components/WorkspaceShell";
import { SidebarProvider } from "../components/ui/sidebar";
import { TeammatesHost } from "../components/teammates/TeammatesHost";
import { WorkflowsDialog } from "../components/workflows/WorkflowsDialog";
import { toastManager } from "../components/ui/toast";
import { useT } from "../i18n/I18nProvider";
import { m, msg } from "../i18n/messages";
import { isPopoutMode, isConversationPopout } from "../lib/utils";

function ChatRouteLayout() {
  const t = useT();
  if (isPopoutMode()) {
    return (
      <SidebarProvider defaultOpen={false}>
        <div className="flex h-dvh w-full min-h-0 min-w-0 flex-1 flex-col bg-background">
          {isConversationPopout && (
            <div className="drag-region flex h-8 shrink-0 items-center justify-end border-b border-border/60 px-3">
              <button
                className="no-drag rounded-control px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  const route = window.location.hash
                    ? window.location.hash.slice(1)
                    : window.location.pathname;
                  void window.desktopBridge
                    ?.dockConversation?.(route.split("?")[0]!)
                    .catch((error: unknown) => {
                      toastManager.add({
                        type: "error",
                        title: m(msg("Could not dock conversation")),
                        description: String(error),
                      });
                    });
                }}
              >
                {t("Dock conversation")}
              </button>
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col">
            <Outlet />
          </div>
          <ComposerDictationIndicator />
          <WorkflowsDialog />
          <PullRequestLinkHost />
        </div>
      </SidebarProvider>
    );
  }

  return (
    <SidebarProvider defaultOpen={false}>
      <WorkspaceShell agentsContent={<Outlet />} settingsContent={<Outlet />} />
      <ComposerDictationIndicator />
      <TeammatesHost />
      <PullRequestLinkHost />
      <WorkflowsDialog />
    </SidebarProvider>
  );
}

export const Route = createFileRoute("/_chat")({
  component: ChatRouteLayout,
});
