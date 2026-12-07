import { useAtomValue } from "@effect/atom-react";
import { Outlet, createFileRoute, useMatch, useParams } from "@tanstack/react-router";

import { ComposerDictationIndicator } from "../components/chat/ComposerDictationIndicator";
import { PullRequestLinkHost } from "../components/git/PullRequestLinkHost";
import { WorkspaceShell } from "../components/WorkspaceShell";
import { SidebarProvider } from "../components/ui/sidebar";
import { TeammatesHost } from "../components/teammates/TeammatesHost";
import { WorkflowsDialog } from "../components/workflows/WorkflowsDialog";
import { toastManager } from "../components/ui/toast";
import { useWindowControlsInset } from "../hooks/useWindowControlsInset";
import { useT } from "../i18n/I18nProvider";
import { projectsAtom } from "../state/threads";
import { useWorkspaceActiveProjectId } from "../state/workspaceShell";
import { m, msg } from "../i18n/messages";
import { isPopoutMode, isConversationPopout } from "../lib/utils";

function ChatRouteLayout() {
  const t = useT();
  const linkedConversation = useMatch({
    from: "/_chat/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
    shouldThrow: false,
  });
  const titlebar = useWindowControlsInset(12, 32);
  const { environmentId } = useParams({ strict: false });
  const projectId = useWorkspaceActiveProjectId();
  const projects = useAtomValue(projectsAtom);
  const activeEnvironmentId =
    environmentId ?? projects.find((project) => project.id === projectId)?.environmentId;
  if (isPopoutMode()) {
    return (
      <SidebarProvider defaultOpen={false}>
        <div className="flex h-dvh w-full min-h-0 min-w-0 flex-1 flex-col bg-background">
          {isConversationPopout && (
            <div
              data-slot="conversation-popout-titlebar"
              className="drag-region flex shrink-0 items-center justify-end border-b border-border/60 px-3"
              style={titlebar.style}
            >
              <button
                className="no-drag rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
      <WorkspaceShell
        agentsContent={linkedConversation ? null : <Outlet />}
        settingsContent={<Outlet />}
        linkedConversationContent={linkedConversation ? <Outlet /> : undefined}
      />
      <ComposerDictationIndicator />
      <TeammatesHost environmentId={activeEnvironmentId} />
      <PullRequestLinkHost />
      <WorkflowsDialog />
    </SidebarProvider>
  );
}

export const Route = createFileRoute("/_chat")({
  component: ChatRouteLayout,
});
