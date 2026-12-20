import { useCheckoutPullRequest } from "../hooks/useCheckoutPullRequest";
import { useVcsBranch } from "../hooks/useVcsBranch";
import { useQuery } from "@tanstack/react-query";
import { gitStatusQueryOptions } from "../lib/gitReactQuery";
import { useCompanionSurfaceStore } from "../stores/companionSurfaceStore";
import { useRightPanelStore } from "../stores/rightPanelStore";
import { useThreadWorkspaceContext } from "../hooks/useThreadWorkspaceContext";
import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { FolderIcon, GitForkIcon, GitPullRequestIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EnvMode } from "./BranchToolbar.logic";
import { BranchToolbarBranchSelector } from "./BranchToolbarBranchSelector";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import type { Project } from "../types";
import { BranchToolbarEnvironmentSelector } from "./BranchToolbarEnvironmentSelector";
import { WorkspaceModeSwitch } from "./chat/composer/WorkspaceModeSwitch";
import { cn } from "../lib/utils";

const envModeItems = [
  { value: "local", label: "Current checkout" },
  { value: "worktree", label: "New worktree" },
] as const;

interface BranchToolbarProps {
  threadId: ThreadId;
  environmentId?: EnvironmentId | undefined;
  onEnvModeChange: (mode: EnvMode) => void;
  envLocked: boolean;
  separateWorktrees?: boolean;
  showGitControls?: boolean;
  showWorkspaceMode?: boolean;
  worktreeRepositories?: ReactNode;
  showMachineSelector?: boolean;
  onMachineChange?: (project: Project) => Promise<void>;
  onCheckoutPullRequestRequest?: (reference: string) => void;
  onComposerFocusRequest?: () => void;
  /** "studio" is the Labs composer look: plain choices instead of dropdowns. */
  look?: "classic" | "studio";
}

export default function BranchToolbar({
  threadId,
  environmentId,
  onEnvModeChange,
  envLocked,
  separateWorktrees = false,
  showGitControls = true,
  showWorkspaceMode = showGitControls,
  worktreeRepositories,
  showMachineSelector = true,
  onMachineChange,
  onCheckoutPullRequestRequest,
  onComposerFocusRequest,
  look = "classic",
}: BranchToolbarProps) {
  const {
    projects,
    activeProject,
    activeThreadId,
    activeThreadBranch,
    activeWorktreePath,
    branchCwd,
    hasServerThread,
    effectiveEnvMode,
    prepareBranchChange,
    setThreadBranch,
  } = useThreadWorkspaceContext(threadId, environmentId);
  const status = useQuery(
    gitStatusQueryOptions(showGitControls ? branchCwd : null, activeProject?.environmentId),
  );
  const liveBranch = useVcsBranch(showGitControls ? branchCwd : null, activeProject?.environmentId);
  const checkoutBranch = liveBranch === null ? (status.data?.branch ?? null) : liveBranch.refName;
  const pullRequest = useCheckoutPullRequest(
    showGitControls ? branchCwd : null,
    checkoutBranch,
    activeProject?.environmentId,
  );
  const checkoutPr =
    pullRequest.data?.pullRequest ??
    (status.data?.branch === checkoutBranch ? status.data?.pr : undefined);
  if (!activeThreadId || !activeProject) return null;

  if (!showGitControls && !showWorkspaceMode)
    return showMachineSelector ? (
      <BranchToolbarEnvironmentSelector
        project={activeProject}
        projects={projects}
        locked={envLocked || separateWorktrees || hasServerThread}
        onChange={onMachineChange}
      />
    ) : null;

  return (
    <div
      data-chat-workspace-controls="true"
      data-look={look}
      className={cn(
        "flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1",
        // Studio reads branch first, then where it runs.
        look === "studio" ? "flex-row-reverse py-1" : "px-3 py-2",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {showMachineSelector ? (
          <BranchToolbarEnvironmentSelector
            project={activeProject}
            projects={projects}
            locked={envLocked || separateWorktrees || hasServerThread}
            onChange={onMachineChange}
          />
        ) : null}
        {separateWorktrees ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <GitForkIcon aria-hidden="true" className="size-3.5" />
            Separate worktrees
          </span>
        ) : showWorkspaceMode && look === "studio" ? (
          <WorkspaceModeSwitch
            mode={effectiveEnvMode}
            locked={envLocked || Boolean(activeWorktreePath)}
            inWorktree={Boolean(activeWorktreePath)}
            onChange={onEnvModeChange}
          />
        ) : showWorkspaceMode ? (
          envLocked || activeWorktreePath ? (
            <span className="inline-flex items-center gap-1 border border-transparent px-[calc(--spacing(3)-1px)] text-sm font-medium text-muted-foreground/70 sm:text-xs">
              {activeWorktreePath ? (
                <>
                  <GitForkIcon className="size-3" />
                  Worktree
                </>
              ) : (
                <>
                  <FolderIcon className="size-3" />
                  Current checkout
                </>
              )}
            </span>
          ) : (
            <Select
              value={effectiveEnvMode}
              onValueChange={(value) => onEnvModeChange(value as EnvMode)}
              items={envModeItems}
            >
              <SelectTrigger
                aria-label="Workspace mode"
                variant="ghost"
                size="xs"
                className="font-medium"
              >
                {effectiveEnvMode === "worktree" ? (
                  <GitForkIcon className="size-3" />
                ) : (
                  <FolderIcon className="size-3" />
                )}
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="local">
                  <span className="inline-flex items-center gap-1.5">
                    <FolderIcon className="size-3" />
                    Current checkout
                  </span>
                </SelectItem>
                <SelectItem value="worktree">
                  <span className="inline-flex items-center gap-1.5">
                    <GitForkIcon className="size-3" />
                    New worktree
                  </span>
                </SelectItem>
              </SelectPopup>
            </Select>
          )
        ) : null}
        {worktreeRepositories}
      </div>

      {showGitControls ? (
        <div className="flex min-w-0 items-center gap-1">
          {checkoutPr && (
            <button
              type="button"
              title={checkoutPr.title}
              aria-label={`Open pull request #${checkoutPr.number}`}
              className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => {
                const url = checkoutPr?.url;
                if (!url) return;
                const scope = `${environmentId ?? activeProject.environmentId ?? "local"}:${threadId ?? activeProject.id ?? "projectless"}`;
                const workspace = useCompanionSurfaceStore.getState().workspaces[scope];
                const existingTab = workspace?.tabs.find(
                  (tab) => tab.kind === "browser" && tab.url === url,
                );
                if (existingTab) {
                  useCompanionSurfaceStore.getState().activate(scope, existingTab.id);
                } else {
                  useCompanionSurfaceStore.getState().open(scope, "browser", {
                    url,
                    title: checkoutPr.title
                      ? `PR #${checkoutPr.number}: ${checkoutPr.title}`
                      : `PR #${checkoutPr.number}`,
                  });
                }
                useRightPanelStore.getState().openPanel("browser");
              }}
            >
              <GitPullRequestIcon className="size-3" aria-hidden="true" />
              {checkoutPr.number}
            </button>
          )}
          <BranchToolbarBranchSelector
            environmentId={activeProject.environmentId}
            activeProjectCwd={activeProject.cwd}
            activeThreadBranch={activeThreadBranch}
            activeWorktreePath={activeWorktreePath}
            branchCwd={branchCwd}
            effectiveEnvMode={separateWorktrees ? "worktree" : effectiveEnvMode}
            envLocked={envLocked}
            onSetThreadBranch={setThreadBranch}
            onPrepareBranchChange={prepareBranchChange}
            look={look}
            {...(onCheckoutPullRequestRequest ? { onCheckoutPullRequestRequest } : {})}
            {...(onComposerFocusRequest ? { onComposerFocusRequest } : {})}
          />
        </div>
      ) : null}
    </div>
  );
}
