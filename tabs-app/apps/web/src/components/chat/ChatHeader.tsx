import { useAtomValue } from "@effect/atom-react";
import { ThreadSurfaceSwitch } from "./ThreadSurfaceSwitch";
import type { ThreadSurface } from "~/stores/threadSurfaceStore";
import { threadsAtom } from "../../state/threads";
import { useWorkspaceActionsState, type WorkspaceActionSection } from "./workspaceActionsState";
import { GitCompanionIcon, WorkspaceWallpaperIcon } from "../WorkspaceToolMarks";
import { DockUfoIcon } from "../DockUfoIcon";
import { AssistantBubbleIcon } from "../AssistantBubbleIcon";
import "./workspace-actions.css";
import { useThreadWorkspaceContext } from "../../hooks/useThreadWorkspaceContext";
import { createPortal } from "react-dom";
import { selectWorkspaceBranch } from "../workspaceBranchSelection";
import { EnvironmentId } from "@tabs/contracts";
import {
  type EditorId,
  type GitWatchedBranchStatus,
  type ProjectId,
  type ProjectScript,
  type ResolvedKeybindingsConfig,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@tabs/contracts";
import { type ReactNode, memo, useState, useCallback, useMemo, useRef, useEffect } from "react";
import {
  SquareMenuIcon,
  GaugeIcon,
  GitBranchIcon,
  DiffIcon,
  Maximize2Icon,
  Minimize2Icon,
  ExternalLinkIcon,
  PanelRightIcon,
  PanelBottomIcon,
  XIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  GitMergeIcon,
  SearchIcon,
  PlayIcon,
  DownloadIcon,
  Telescope,
  Loader2,
  Pin,
  PencilIcon,
} from "lucide-react";
import { useCheckoutPullRequest } from "../../hooks/useCheckoutPullRequest";
import { WorkspacePullRequests } from "./WorkspacePullRequests";
import GitActionsControl from "../GitActionsControl";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Toggle } from "../ui/toggle";
import { SidebarTrigger } from "../ui/sidebar";
import { OpenInPicker } from "./OpenInPicker";
import { useVcs } from "~/state/vcs";
import { cn, isConversationPopout, newCommandId } from "~/lib/utils";
import { normalizeThreadRenameTitle } from "../Sidebar.logic";
import { readModelStateAtom } from "../../state/readModel";
import { appAtomRegistry } from "../../state/atomRegistry";
import { useRightPanelStore } from "~/stores/rightPanelStore";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  gitBranchesQueryOptions,
  gitCreateWorktreeMutationOptions,
  gitWatchedBranchesQueryOptions,
  invalidateGitQueries,
} from "~/lib/gitReactQuery";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import type { ServerProvider as OvermindProviderOption } from "@tabs/contracts";
import { WorkspaceAgentsEmpty } from "./WorkspaceAgentsEmpty";
import { WorkspaceUsagePane } from "./WorkspaceUsagePane";
import { WorkspaceDetailsMenu } from "./WorkspaceDetailsMenu";
import { WorkspaceContextUsage } from "./WorkspaceContextUsage";
import { WorkspaceServers } from "./WorkspaceServers";
import { useWorkspaceDetailsVisibility } from "../../state/settings";
import { WorkspaceLookPane } from "./WorkspaceLookPane";
import type { ContextWindowSnapshot } from "~/lib/contextWindow";
import { toastManager } from "~/components/ui/toast";
import { environmentApi, remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { useEnvironmentKind } from "~/connection/environmentKind";
import { PullRequestDiffStat, WorkingTreeChangeBreakdown } from "../git/PullRequestChangeBreakdown";
import { gitWorkspaceScopeKey } from "~/components/git/gitApiContext";
import {
  loadPinnedBranches,
  togglePinnedBranch,
  MAX_PINNED_BRANCHES,
} from "~/components/git/pinnedBranches";
import { useScopedStateStore } from "~/state/scopedStateStore";
import { workspaceShellActions } from "~/state/workspaceShell";
import { T3GitHandoff } from "./T3GitHandoff";

interface ChatHeaderProps {
  workspaceActionsContainer?: HTMLElement | null | undefined;
  onWorkspaceActionsOpenChange?: ((open: boolean) => void) | undefined;
  workspaceControls?: ReactNode;
  agentWorkflow?: ReactNode;
  /** Latest context-window snapshot for the conversation, shown in the Agents pane. */
  contextUsage?: ContextWindowSnapshot | null | undefined;
  onCompactContext?: (() => void) | undefined;
  onFreshSession?: (() => void) | undefined;
  compactDisabled?: boolean | undefined;
  compactDisabledReason?: string | null | undefined;
  /** Seeds the composer with an Overmind goal before the conversation exists. */
  onStartOvermind?: ((goal: string) => void) | undefined;
  /** Providers Overmind sub-tasks may run on. */
  overmindProviders?: ReadonlyArray<OvermindProviderOption> | undefined;
  /** The composer's model, which leads sub-agents and Overmind plans. */
  overmindLead?: { readonly instanceId: string; readonly model: string } | null | undefined;
  scriptManagement?: ReactNode;
  scripts?: ReadonlyArray<ProjectScript> | undefined;
  onRunScript?: ((script: ProjectScript) => void) | undefined;
  projectId?: ProjectId | undefined;
  activeThreadId: ThreadId;
  threadEnvironmentId?: string | undefined;
  pullRequestLinks?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  activeThreadTitle: string;
  activeProjectName: string | undefined;
  activeProjectFavicon?: ProjectFaviconProject | null | undefined;
  isGitRepo: boolean;
  openInCwd: string | null;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  terminalToggleShortcutLabel: string | null;
  diffToggleShortcutLabel: string | null;
  gitCwd: string | null;
  environmentId?: string | undefined;
  diffOpen: boolean;
  routedRightPanelOpen?: boolean | undefined;
  onToggleTerminal: () => void;
  onToggleDiff: () => void;
  onToggleRightPanel?: (() => void) | undefined;
  hideCompanionToggle?: boolean | undefined;
  rightPanelShortcutLabel?: string | null | undefined;
  isSplitActive?: boolean | undefined;
  isActivePane?: boolean | undefined;
  isMaximized?: boolean | undefined;
  onToggleMaximize?: (() => void) | undefined;
  onClosePane?: (() => void) | undefined;
  /** Chat UI or the agent CLI; the switch is hidden without `onSurfaceChange`. */
  surface?: ThreadSurface | undefined;
  onSurfaceChange?: ((surface: ThreadSurface) => void) | undefined;
  surfaceAttention?: boolean | undefined;
  surfaceShortcutLabel?: string | null | undefined;
}

/** Branch picker + checkout + worktree-creation with search, ahead/behind, pull, merge, and divergence */
function BranchSelectorControl({
  projectId,
  threadId,
  gitCwd,
  environmentId,
  currentBranch,
  isGitRepo,
  aheadCount,
  behindCount,
  hasUpstream,
  onOpenDivergence,
}: {
  projectId?: ProjectId | undefined;
  threadId: ThreadId;
  gitCwd: string | null;
  environmentId?: string | undefined;
  currentBranch: string | null;
  isGitRepo: boolean;
  aheadCount?: number | undefined;
  behindCount?: number | undefined;
  hasUpstream?: boolean | undefined;
  onOpenDivergence?: (() => void) | undefined;
}) {
  const workspaceContext = useThreadWorkspaceContext(
    threadId,
    environmentId === undefined ? undefined : EnvironmentId.make(environmentId),
  );
  const queryClient = useQueryClient();
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const branchRowRef = useRef<HTMLDivElement | null>(null);
  const [newWorktreeOpen, setNewWorktreeOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [search, setSearch] = useState("");
  const [isMerging, setIsMerging] = useState(false);
  const [mergingBranch, setMergingBranch] = useState<string | null>(null);

  const gitScopeKey = useMemo(
    () => (gitCwd ? gitWorkspaceScopeKey(environmentId, gitCwd) : ""),
    [environmentId, gitCwd],
  );

  const [pinnedBranches, setPinnedBranches] = useState<string[]>(() =>
    loadPinnedBranches(gitScopeKey),
  );

  useEffect(() => {
    setPinnedBranches(loadPinnedBranches(gitScopeKey));
  }, [gitScopeKey]);

  useEffect(() => {
    const handler = (e: Event) => {
      const custom = e as CustomEvent<{ gitScopeKey: string; branches: string[] }>;
      if (custom.detail?.gitScopeKey === gitScopeKey && Array.isArray(custom.detail.branches)) {
        setPinnedBranches(custom.detail.branches);
      }
    };
    window.addEventListener("tabs:pinned-branches-changed", handler);
    return () => window.removeEventListener("tabs:pinned-branches-changed", handler);
  }, [gitScopeKey]);

  const handlePinBranch = useCallback(
    (branchName: string) => {
      const res = togglePinnedBranch(gitScopeKey, pinnedBranches, branchName);
      if (res.action === "limit_reached") {
        toastManager.add({
          type: "warning",
          title: `Maximum ${MAX_PINNED_BRANCHES} branches can be pinned`,
          description: `Unpin a branch first to pin '${branchName}'.`,
        });
        return;
      }
      setPinnedBranches(res.branches);
      if (res.action === "pinned") {
        toastManager.add({
          type: "success",
          title: `Pinned '${branchName}' for divergence (${res.branches.length}/${MAX_PINNED_BRANCHES})`,
        });
      } else {
        toastManager.add({
          type: "info",
          title: `Unpinned '${branchName}'`,
        });
      }
    },
    [gitScopeKey, pinnedBranches],
  );

  const watchedBranchesQuery = useQuery({
    ...gitWatchedBranchesQueryOptions(gitCwd, [], environmentId),
    enabled: Boolean(gitCwd && isGitRepo),
  });
  const watchedBranches = watchedBranchesQuery.data?.branches ?? [];

  const watchedBranchesMap = useMemo(() => {
    const map = new Map<string, GitWatchedBranchStatus>();
    for (const b of watchedBranches) {
      map.set(b.name, b);
    }
    return map;
  }, [watchedBranches]);

  const pinnedBranchStatuses = useMemo(() => {
    return pinnedBranches.map((bName) => {
      const norm = bName.trim();
      const stat = watchedBranches.find((w) => w.name === norm);
      const isCurrent = Boolean(currentBranch && currentBranch === norm);
      const behind = stat?.behindCount ?? 0;
      const ahead = stat?.aheadCount ?? 0;
      return { branchName: bName, status: stat, isCurrent, behind, ahead };
    });
  }, [pinnedBranches, watchedBranches, currentBranch]);

  const { data: branchData } = useQuery(gitBranchesQueryOptions(gitCwd, environmentId));
  const branches = branchData?.branches ?? [];

  const filteredBranches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? branches.filter((b) => b.name.toLowerCase().includes(q)) : branches;
  }, [branches, search]);

  const checkoutMutation = useMutation({
    mutationFn: async (branchName: string) => {
      const branch = branches.find((candidate) => candidate.name === branchName);
      if (!branch || !workspaceContext.activeProject)
        throw new Error("This workspace branch is no longer available.");
      if (
        !workspaceContext.hasServerThread &&
        workspaceContext.effectiveEnvMode === "worktree" &&
        !workspaceContext.activeWorktreePath
      ) {
        const base =
          workspaceContext.activeThreadBranch?.startsWith("refs/remotes/") && branch.isRemote
            ? `refs/remotes/${branch.name}`
            : branch.name;
        return (await workspaceContext.setThreadBranch(base, null)) ? branch.name : null;
      }
      return selectWorkspaceBranch({
        branch,
        projectCwd: workspaceContext.activeProject.cwd,
        activeWorktreePath: workspaceContext.activeWorktreePath,
        environmentId,
        prepare: workspaceContext.prepareBranchChange,
        setThreadBranch: workspaceContext.setThreadBranch,
      });
    },
    onSettled: () => invalidateGitQueries(queryClient),
  });

  const pullMutation = useMutation({
    mutationFn: async () => {
      if (!gitCwd) throw new Error("Git pull is unavailable.");
      if (!(await workspaceContext.prepareBranchChange())) return false;
      const api = await environmentApi(environmentId);
      await api.git.pull({ cwd: gitCwd });
      return true;
    },
    onSettled: () => invalidateGitQueries(queryClient),
  });

  const worktreeMutation = useMutation(
    gitCreateWorktreeMutationOptions({ queryClient, environmentId }),
  );

  const handleCheckout = useCallback(
    (branch: string) => {
      checkoutMutation.mutate(branch, {
        onSuccess: (selectedBranch) => {
          if (selectedBranch) {
            setBranchMenuOpen(false);
            toastManager.add({ type: "success", title: `Switched to branch '${selectedBranch}'` });
          }
        },
        onError: (err) => {
          toastManager.add({
            type: "error",
            title: "Checkout failed",
            description: err instanceof Error ? err.message : "An error occurred.",
          });
        },
      });
    },
    [checkoutMutation],
  );

  const handlePull = useCallback(() => {
    pullMutation.mutate(undefined, {
      onSuccess: (pulled) => {
        if (!pulled) return;
        toastManager.add({ type: "success", title: "Pulled latest changes from upstream" });
      },
      onError: (err) => {
        toastManager.add({
          type: "error",
          title: "Pull failed",
          description: err instanceof Error ? err.message : "An error occurred.",
        });
      },
    });
  }, [pullMutation]);

  const handleMergeBranch = useCallback(
    async (targetName: string) => {
      if (!gitCwd || isMerging) return;
      setIsMerging(true);
      setMergingBranch(targetName);
      try {
        if (!(await workspaceContext.prepareBranchChange())) return;
        const api = await environmentApi(environmentId);
        await api.git.merge({ cwd: gitCwd, branch: targetName });
        await invalidateGitQueries(queryClient);
        toastManager.add({
          type: "success",
          title: `Merged '${targetName}' into '${currentBranch ?? "HEAD"}'`,
        });
      } catch (err) {
        toastManager.add({
          type: "error",
          title: "Merge failed",
          description: err instanceof Error ? err.message : "An error occurred.",
        });
      } finally {
        setIsMerging(false);
        setMergingBranch(null);
      }
    },
    [
      gitCwd,
      environmentId,
      currentBranch,
      queryClient,
      workspaceContext.prepareBranchChange,
      isMerging,
    ],
  );

  const handleCreateWorktree = useCallback(() => {
    const name = newBranchName.trim();
    if (!name || !gitCwd) return;
    worktreeMutation.mutate(
      { cwd: gitCwd, branch: currentBranch ?? "main", newBranch: name, environmentId },
      {
        onSuccess: () => {
          setNewWorktreeOpen(false);
          setNewBranchName("");
          toastManager.add({ type: "success", title: `Worktree created for '${name}'` });
        },
        onError: (err) => {
          toastManager.add({
            type: "error",
            title: "Worktree creation failed",
            description: err instanceof Error ? err.message : "An error occurred.",
          });
        },
      },
    );
  }, [newBranchName, gitCwd, currentBranch, worktreeMutation, environmentId]);

  const displayBranch = !isGitRepo ? "No repository" : (currentBranch ?? "Reading…");

  const showDivergence =
    isGitRepo && hasUpstream && ((aheadCount ?? 0) > 0 || (behindCount ?? 0) > 0);
  const hasBehind = (behindCount ?? 0) > 0;

  return (
    <div className="workspace-branch-card space-y-3">
      {/* Branch row: picker + pull button + divergence shortcut */}
      <div ref={branchRowRef} className="flex w-full items-center gap-1">
        <Menu
          open={branchMenuOpen}
          onOpenChange={(open) => {
            setBranchMenuOpen(open);
            if (!open) setSearch("");
          }}
        >
          <MenuTrigger
            render={
              <button
                type="button"
                disabled={!isGitRepo || branches.length === 0}
                className="surface-control flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40 group data-[popup-open]:bg-accent data-[popup-open]:text-foreground"
              />
            }
          >
            {checkoutMutation.isPending ? (
              <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <GitBranchIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            )}
            <span className="flex-1 truncate text-left text-xs font-medium font-mono">
              {displayBranch}
            </span>
            {/* Ahead/behind badges */}
            {showDivergence && (
              <span
                className={cn(
                  "flex shrink-0 items-center gap-1 font-[family-name:var(--font-ui-meta)] text-[11px] tabular-nums",
                  (aheadCount ?? 0) > 0 && hasBehind ? "text-warning" : "text-foreground",
                )}
              >
                {(aheadCount ?? 0) > 0 && (
                  <span className="flex items-center gap-0.5 text-amber-500 font-semibold">
                    <ArrowUpIcon className="size-2.5" />
                    {aheadCount}
                  </span>
                )}
                {hasBehind && (
                  <span className="flex items-center gap-0.5 text-sky-500 font-semibold">
                    <ArrowDownIcon className="size-2.5" />
                    {behindCount}
                  </span>
                )}
              </span>
            )}
            {isGitRepo && branches.length > 0 && (
              <ChevronDownIcon
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground opacity-60 transition-transform duration-150 group-data-[popup-open]:rotate-180"
              />
            )}
          </MenuTrigger>

          <MenuPopup
            anchor={branchRowRef}
            align="start"
            side="bottom"
            sideOffset={4}
            className="workspace-branch-picker w-(--anchor-width) p-0 overflow-hidden shadow-2xl border border-border/80 rounded-xl bg-popover/95 backdrop-blur-md"
          >
            {/* Search bar */}
            <div className="flex items-center gap-2 border-b border-border/60 px-2.5 py-1.5 bg-muted/20">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                autoFocus
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search branches…"
                aria-label="Search branches"
                className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/50 py-0.5"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="size-4 flex items-center justify-center text-muted-foreground hover:text-foreground rounded"
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>

            {/* New worktree — prominent top CTA */}
            <div className="border-b border-border/60 p-1 bg-accent/20">
              <MenuItem
                onClick={() => {
                  setSearch("");
                  setNewWorktreeOpen(true);
                }}
                className="gap-2 rounded-md bg-primary/10 text-primary hover:bg-primary/20 font-medium py-1.5"
              >
                <FolderGit2Icon className="size-3.5 shrink-0 text-primary" />
                <span className="flex-1 text-xs">New worktree…</span>
              </MenuItem>
            </div>

            {/* Branch list */}
            <div className="max-h-56 overflow-y-auto p-1 divide-y divide-border/20">
              {filteredBranches.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">No branches found</p>
              ) : (
                filteredBranches.map((b) => {
                  const wbStat = watchedBranchesMap.get(b.name);
                  const isThisPinned = pinnedBranches.some((p) => p === b.name);
                  return (
                    <div
                      key={b.name}
                      className={cn(
                        "workspace-branch-result group/item flex items-center gap-1.5 rounded-md px-2 py-1.5 transition-colors hover:bg-accent/40",
                        b.current && "bg-accent/30 font-medium",
                      )}
                    >
                      <button
                        type="button"
                        disabled={b.current || checkoutMutation.isPending}
                        aria-label={`Switch to ${b.name}`}
                        onClick={() => handleCheckout(b.name)}
                        className="flex flex-1 items-center gap-2 min-w-0 text-left disabled:cursor-default"
                      >
                        {checkoutMutation.isPending && checkoutMutation.variables === b.name ? (
                          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
                        ) : (
                          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground group-hover/item:text-foreground" />
                        )}
                        <span className="flex-1 truncate text-xs font-mono">{b.name}</span>
                        {b.current && (
                          <span className="flex items-center gap-1 text-[10px] text-primary shrink-0">
                            <CheckIcon className="size-3" />
                            <span>current</span>
                          </span>
                        )}
                      </button>

                      {/* Divergence stats relative to HEAD if available */}
                      {wbStat && (wbStat.behindCount > 0 || wbStat.aheadCount > 0) && (
                        <span
                          className={cn(
                            "flex items-center gap-1 font-[family-name:var(--font-ui-meta)] text-[11px] tabular-nums shrink-0",
                            wbStat.behindCount > 0 && wbStat.aheadCount > 0
                              ? "text-warning"
                              : "text-foreground",
                          )}
                        >
                          {wbStat.behindCount > 0 && (
                            <span
                              className="flex items-center text-amber-500 font-semibold"
                              title={`${wbStat.behindCount} commits behind ${b.name}`}
                            >
                              <ArrowDownIcon className="size-2.5" />
                              {wbStat.behindCount}
                            </span>
                          )}
                          {wbStat.aheadCount > 0 && (
                            <span
                              className="flex items-center text-emerald-500 font-semibold"
                              title={`${wbStat.aheadCount} commits ahead of ${b.name}`}
                            >
                              <ArrowUpIcon className="size-2.5" />
                              {wbStat.aheadCount}
                            </span>
                          )}
                        </span>
                      )}

                      {/* Pin branch for divergence tracking */}
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePinBranch(b.name);
                              }}
                              aria-label={
                                isThisPinned
                                  ? `Unpin ${b.name}`
                                  : `Pin ${b.name} for comparison (${pinnedBranches.length}/${MAX_PINNED_BRANCHES})`
                              }
                              className={cn(
                                "size-6 shrink-0 rounded flex items-center justify-center transition",
                                isThisPinned
                                  ? "text-sky-500 hover:bg-sky-500/20 opacity-100"
                                  : "opacity-0 group-hover/item:opacity-60 hover:!opacity-100 hover:bg-accent text-muted-foreground hover:text-foreground focus-visible:opacity-100",
                              )}
                            />
                          }
                        >
                          <Pin className={cn("size-3", isThisPinned && "fill-sky-500")} />
                        </TooltipTrigger>
                        <TooltipPopup side="left">
                          {isThisPinned
                            ? `Pinned (${pinnedBranches.length}/${MAX_PINNED_BRANCHES}) — click to unpin`
                            : `Pin ${b.name} for divergence tracking (${pinnedBranches.length}/${MAX_PINNED_BRANCHES})`}
                        </TooltipPopup>
                      </Tooltip>

                      {/* Quick Merge into current branch button */}
                      {!b.current && (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                disabled={isMerging}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleMergeBranch(b.name);
                                }}
                                aria-label={`Merge ${b.name} into ${currentBranch ?? "current branch"}`}
                                className={cn(
                                  "size-6 shrink-0 rounded flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition focus-visible:opacity-100",
                                  isMerging && mergingBranch === b.name
                                    ? "opacity-100"
                                    : "opacity-0 group-hover/item:opacity-60 hover:!opacity-100",
                                )}
                              />
                            }
                          >
                            {isMerging && mergingBranch === b.name ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <GitMergeIcon className="size-3" />
                            )}
                          </TooltipTrigger>
                          <TooltipPopup side="left">
                            Merge {b.name} into {currentBranch ?? "HEAD"}
                          </TooltipPopup>
                        </Tooltip>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </MenuPopup>
        </Menu>

        {/* Pull button — shown when behind upstream */}
        {isGitRepo && hasUpstream && hasBehind && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  disabled={pullMutation.isPending}
                  onClick={handlePull}
                  aria-label={`Pull ${behindCount} commit${behindCount === 1 ? "" : "s"} from upstream`}
                  className="surface-control flex size-8 shrink-0 items-center justify-center rounded-lg text-sky-500 hover:bg-sky-500/10 transition-colors disabled:opacity-40"
                />
              }
            >
              {pullMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <DownloadIcon className="size-3.5" />
              )}
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              Pull {behindCount} commit{behindCount === 1 ? "" : "s"} from upstream
            </TooltipPopup>
          </Tooltip>
        )}

        {/* Divergence Space shortcut button */}
        {isGitRepo && onOpenDivergence && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onOpenDivergence}
                  aria-label="Open Divergence space in Git view"
                  className="surface-control flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent/40 transition-colors"
                />
              }
            >
              <Telescope className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">Open Divergence space</TooltipPopup>
          </Tooltip>
        )}
      </div>

      {/* Pinned branches divergence banners (up to 4) */}
      {isGitRepo && pinnedBranchStatuses.length > 0 && (
        <div className="space-y-1">
          {pinnedBranchStatuses.map(({ branchName, isCurrent, behind, ahead }) => (
            <div
              key={branchName}
              className={cn(
                "workspace-pinned-branch flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs transition-colors",
                behind > 0
                  ? "text-amber-600 dark:text-amber-400"
                  : ahead > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : isCurrent
                      ? "text-sky-600 dark:text-sky-400"
                      : "text-muted-foreground",
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Pin className="size-3 shrink-0 fill-current opacity-80" />
                <span className="truncate text-[10px] leading-tight font-mono">
                  {isCurrent ? (
                    <span>
                      Current branch (<strong>{branchName}</strong>)
                    </span>
                  ) : (
                    <>
                      vs <strong>{branchName}</strong>:
                      {behind > 0 && (
                        <span className="text-amber-500 font-semibold ml-1">+{behind} behind</span>
                      )}
                      {ahead > 0 && (
                        <span className="text-emerald-500 font-normal ml-1">+{ahead} ahead</span>
                      )}
                      {behind === 0 && ahead === 0 && (
                        <span className="text-emerald-500 font-medium ml-1">✓ Synced</span>
                      )}
                    </>
                  )}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {!isCurrent && behind > 0 && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={isMerging}
                    onClick={() => void handleMergeBranch(branchName)}
                    className="h-5 px-1.5 text-[10px] shrink-0 gap-1 text-amber-600 dark:text-amber-400"
                  >
                    {isMerging && mergingBranch === branchName ? (
                      <Loader2 className="size-2.5 animate-spin" />
                    ) : (
                      <>
                        <GitMergeIcon className="size-2.5" />
                        Merge
                      </>
                    )}
                  </Button>
                )}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={() => handlePinBranch(branchName)}
                        aria-label={`Unpin ${branchName}`}
                        className="size-5 rounded flex items-center justify-center opacity-60 hover:opacity-100 hover:bg-accent transition-colors"
                      />
                    }
                  >
                    <XIcon className="size-2.5" />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">Unpin branch</TooltipPopup>
                </Tooltip>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* New worktree dialog */}
      <Dialog open={newWorktreeOpen} onOpenChange={setNewWorktreeOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Create worktree</DialogTitle>
              <DialogDescription>
                Creates a new Git worktree from <strong>{currentBranch ?? "HEAD"}</strong> with a
                fresh branch.
              </DialogDescription>
            </DialogHeader>
            <div className="px-6 pb-2">
              <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                New branch name
              </label>
              <input
                type="text"
                autoFocus
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateWorktree();
                }}
                placeholder="e.g. feature/my-feature"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50"
              />
            </div>
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => setNewWorktreeOpen(false)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!newBranchName.trim() || worktreeMutation.isPending}
                onClick={handleCreateWorktree}
              >
                {worktreeMutation.isPending ? "Creating…" : "Create worktree"}
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

export const ChatHeader = memo(function ChatHeader({
  workspaceActionsContainer,
  onWorkspaceActionsOpenChange,
  workspaceControls,
  agentWorkflow,
  contextUsage,
  onCompactContext,
  onFreshSession,
  compactDisabled,
  compactDisabledReason,
  onStartOvermind,
  overmindProviders,
  overmindLead,
  scriptManagement,
  scripts,
  onRunScript,
  projectId,
  activeThreadId,
  threadEnvironmentId,
  pullRequestLinks = [],
  activeThreadTitle,
  activeProjectName,
  activeProjectFavicon,
  isGitRepo,
  openInCwd,
  keybindings,
  availableEditors,
  terminalAvailable,
  terminalOpen,
  terminalToggleShortcutLabel,
  diffToggleShortcutLabel,
  gitCwd,
  environmentId,
  diffOpen,
  routedRightPanelOpen,
  onToggleTerminal,
  onToggleDiff,
  onToggleRightPanel,
  hideCompanionToggle,
  rightPanelShortcutLabel,
  isSplitActive = false,
  isActivePane = true,
  isMaximized = false,
  onToggleMaximize,
  onClosePane,
  surface = "chat",
  onSurfaceChange,
  surfaceAttention = false,
  surfaceShortcutLabel,
}: ChatHeaderProps) {
  const owningEnvironment = threadEnvironmentId ?? environmentId;
  const isT3 = useEnvironmentKind(owningEnvironment) === "t3";
  const t3Thread = useAtomValue(threadsAtom, (threads) =>
    isT3
      ? threads.find(
          (thread) => thread.id === activeThreadId && thread.environmentId === owningEnvironment,
        )
      : undefined,
  );
  const canOpenT3PullRequests = useAtomValue(
    remoteEnvironmentConfigsAtom,
    (configs) =>
      isT3 &&
      owningEnvironment !== undefined &&
      configs.get(owningEnvironment)?.environment.capabilities.pullRequests === true,
  );
  const persistedConversation = useAtomValue(threadsAtom, (threads) =>
    threads.some(
      (thread) => thread.id === activeThreadId && thread.environmentId === environmentId,
    ),
  );
  const workspaceKey = JSON.stringify([
    environmentId ?? "primary",
    activeThreadId,
    projectId ?? openInCwd ?? activeThreadId,
  ]);
  const legacyWorkspaceKey = JSON.stringify([
    environmentId ?? "primary",
    projectId ?? openInCwd ?? activeThreadId,
  ]);
  const savedOpen = useWorkspaceActionsState(
    (state) => state.entries[workspaceKey]?.open ?? state.entries[legacyWorkspaceKey]?.open,
  );
  const storeIsOpen = useRightPanelStore((s) => s.isOpen);
  const effectiveRightPanelOpen = Boolean(routedRightPanelOpen || storeIsOpen);
  const workspaceOpen =
    !isT3 &&
    (savedOpen ??
      (!effectiveRightPanelOpen &&
        !isSplitActive &&
        typeof window !== "undefined" &&
        window.innerWidth >= 1440));
  const {
    usage: showUsage,
    context: showContext,
    environment: showEnvironment,
    openIn: showEditor,
    scripts: showScripts,
    branch: showBranch,
    gitActions: showGitActions,
    changes: showChanges,
    servers: showServers,
  } = useWorkspaceDetailsVisibility();
  const tabOrder: WorkspaceActionSection[] = showUsage
    ? ["git", "run", "agents", "usage", "look"]
    : ["git", "run", "agents", "look"];
  const savedSection = useWorkspaceActionsState(
    (state) => state.entries[workspaceKey]?.section ?? state.entries[legacyWorkspaceKey]?.section,
  );
  // A saved tab can be gone (hidden, or removed in an update); fall back to the default.
  const section: WorkspaceActionSection =
    savedSection && tabOrder.includes(savedSection) ? savedSection : isGitRepo ? "git" : "run";
  const setWorkspaceOpen = useCallback(
    (value: boolean | ((old: boolean) => boolean)) =>
      useWorkspaceActionsState
        .getState()
        .update(workspaceKey, { open: typeof value === "function" ? value(workspaceOpen) : value }),
    [workspaceKey, workspaceOpen],
  );
  const setSection = (value: WorkspaceActionSection) =>
    useWorkspaceActionsState.getState().update(workspaceKey, { section: value });
  useEffect(() => {
    onWorkspaceActionsOpenChange?.(workspaceOpen);
  }, [workspaceOpen, onWorkspaceActionsOpenChange]);
  const workspaceCardRef = useRef<HTMLDivElement | null>(null);
  const workspaceTriggerRef = useRef<HTMLButtonElement | null>(null);

  const activeThreadKey = JSON.stringify([environmentId, activeThreadId]);
  const [editingThreadKey, setEditingThreadKey] = useState<string | null>(null);
  const isEditingTitle = editingThreadKey === activeThreadKey;
  const [editingTitle, setEditingTitle] = useState("");
  const headerInputRef = useRef<HTMLInputElement | null>(null);
  const headerCommittedRef = useRef(false);

  useEffect(() => {
    if (isEditingTitle) {
      headerInputRef.current?.focus();
      headerInputRef.current?.select();
    }
  }, [isEditingTitle]);

  const commitHeaderRename = useCallback(async () => {
    if (headerCommittedRef.current) return;
    headerCommittedRef.current = true;
    setEditingThreadKey(null);

    const normalized = normalizeThreadRenameTitle(editingTitle, activeThreadTitle);
    if (normalized.status === "empty") {
      toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
      return;
    }
    if (normalized.status === "unchanged") {
      return;
    }

    const previousTitle = activeThreadTitle;
    appAtomRegistry.update(readModelStateAtom, (state) => ({
      ...state,
      threads: state.threads.map((t) =>
        t.id === activeThreadId && t.environmentId === environmentId
          ? { ...t, title: normalized.title }
          : t,
      ),
    }));

    try {
      const api = await environmentApi(environmentId);
      await api.orchestration.dispatchCommand({
        type: "thread.metadata.update",
        commandId: newCommandId(),
        threadId: activeThreadId,
        title: normalized.title,
      });
    } catch (error) {
      appAtomRegistry.update(readModelStateAtom, (state) => ({
        ...state,
        threads: state.threads.map((t) =>
          t.id === activeThreadId &&
          t.environmentId === environmentId &&
          t.title === normalized.title
            ? { ...t, title: previousTitle }
            : t,
        ),
      }));
      toastManager.add({
        type: "error",
        title: "Failed to rename thread",
        description: error instanceof Error ? error.message : "An error occurred.",
      });
    }
  }, [editingTitle, activeThreadTitle, activeThreadId, environmentId]);

  useEffect(() => {
    if (!workspaceOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (
          (e.target instanceof Element && e.target.closest('[role="menu"]')) ||
          document.querySelector('[role="dialog"], [role="menu"][data-open]')
        )
          return;
        setWorkspaceOpen(false);
        workspaceTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [workspaceOpen, setWorkspaceOpen]);

  const vcs = useVcs(isT3 ? null : gitCwd, environmentId);
  const pullRequest = useCheckoutPullRequest(
    !isT3 && isGitRepo ? gitCwd : null,
    vcs.status?.branch ?? null,
    environmentId,
  );
  const checkoutPr = pullRequest.data?.pullRequest ?? vcs.status?.pr;
  const storeToggle = useRightPanelStore((s) => s.toggleOpen);
  const handleToggleRightPanel = onToggleRightPanel ?? (() => storeToggle());

  const handleOpenGitDivergence = useCallback(() => {
    if (gitCwd) {
      const gitScopeKey = gitWorkspaceScopeKey(environmentId, gitCwd);
      useScopedStateStore.getState().updateGitState(gitScopeKey, { panel: "divergence" });
      if (projectId) {
        workspaceShellActions.setActiveTool(projectId, "git");
      }
    }
  }, [projectId, environmentId, gitCwd]);

  const formattedProjectName = activeProjectName || null;

  const workspaceCard = (
    <section
      id={`workspace-card-${activeThreadId}`}
      aria-label="Workspace actions"
      className="workspace-actions-layout"
    >
      <div className="workspace-action-capsule workspace-action-identity">
        <span className="workspace-action-project-icon">
          {activeProjectFavicon ? (
            <ProjectFavicon project={activeProjectFavicon} className="size-5" />
          ) : (
            <FolderGit2Icon className="size-5" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{activeProjectName}</p>
          <p className="truncate text-[11px] text-muted-foreground" title={openInCwd ?? undefined}>
            {openInCwd ?? "Path unavailable"}
          </p>
        </div>
        {showEditor && openInCwd && availableEditors.includes("file-manager") && (
          <button
            type="button"
            aria-label="Open project folder"
            className="workspace-action-icon-button"
            onClick={() => {
              void environmentApi(environmentId)
                .then((api) => api.shell.openInEditor(openInCwd, "file-manager"))
                .catch((error) =>
                  toastManager.add({
                    type: "error",
                    title: "Could not open project folder",
                    description: String(error),
                  }),
                );
            }}
          >
            <FolderOpenIcon className="size-4" />
          </button>
        )}
        <WorkspaceDetailsMenu />
        <button
          type="button"
          aria-label="Close workspace card"
          className="workspace-action-icon-button"
          onClick={() => {
            setWorkspaceOpen(false);
            workspaceTriggerRef.current?.focus();
          }}
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div
        className="workspace-action-capsule workspace-action-tabs"
        role="tablist"
        aria-label="Workspace sections"
      >
        {(
          [
            { id: "git", label: "Git", Icon: GitCompanionIcon },
            { id: "run", label: "Run", Icon: DockUfoIcon },
            { id: "agents", label: "Agents", Icon: AssistantBubbleIcon },
            { id: "usage", label: "Usage", Icon: GaugeIcon },
            { id: "look", label: "Look", Icon: WorkspaceWallpaperIcon },
          ] as const
        )
          .filter(({ id }) => id !== "usage" || showUsage)
          .map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`workspace-tab-${activeThreadId}-${id}`}
              aria-label={label}
              title={label}
              aria-selected={section === id}
              aria-controls={`workspace-pane-${activeThreadId}-${id}`}
              onClick={() => setSection(id)}
              onKeyDown={(event) => {
                const order = tabOrder;
                const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (!offset && event.key !== "Home" && event.key !== "End") return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? order[0]!
                    : event.key === "End"
                      ? order[order.length - 1]!
                      : order[(order.indexOf(id) + offset + order.length) % order.length]!;
                setSection(next);
                document.getElementById(`workspace-tab-${activeThreadId}-${next}`)?.focus();
              }}
              tabIndex={section === id ? 0 : -1}
            >
              <Icon className="size-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
      </div>
      <div
        hidden={section !== "run"}
        role="tabpanel"
        id={`workspace-pane-${activeThreadId}-run`}
        aria-labelledby={`workspace-tab-${activeThreadId}-run`}
        className="workspace-action-pane workspace-action-run"
      >
        <div
          role="group"
          aria-label="Workspace context"
          className="workspace-context space-y-1 pb-3"
        >
          {showEnvironment && workspaceControls}
          {showEditor && (
            <OpenInPicker
              keybindings={keybindings}
              availableEditors={availableEditors}
              openInCwd={openInCwd}
              showEditorName
              displayMode="panel"
            />
          )}
        </div>
        {showScripts && scriptManagement && (
          <div className="pb-3" aria-label="Manage project scripts">
            {scriptManagement}
          </div>
        )}
        {showScripts && !!scripts?.length && onRunScript && (
          <div
            role="group"
            aria-label="Project scripts"
            className="my-2 max-h-48 space-y-1 overflow-y-auto"
          >
            {scripts.map((script) => (
              <button
                type="button"
                key={script.id}
                title={`Run ${script.name}`}
                aria-label={`Run ${script.name}`}
                onClick={() => onRunScript(script)}
                className="surface-control flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
              >
                <PlayIcon aria-hidden="true" className="size-3 shrink-0" />
                <span className="truncate">{script.name}</span>
              </button>
            ))}
          </div>
        )}
        {showServers && section === "run" && (
          <WorkspaceServers
            threadId={activeThreadId}
            environmentId={threadEnvironmentId ?? environmentId}
            projectId={projectId}
          />
        )}
      </div>
      {/* Git section */}
      <div
        hidden={section !== "git"}
        role="tabpanel"
        id={`workspace-pane-${activeThreadId}-git`}
        aria-labelledby={`workspace-tab-${activeThreadId}-git`}
        className="workspace-action-pane"
      >
        <div role="group" aria-label="Version control" className="workspace-git space-y-2">
          {/* Branch selector + pull + divergence */}
          {showBranch && (
            <BranchSelectorControl
              projectId={projectId}
              threadId={activeThreadId}
              gitCwd={gitCwd}
              environmentId={environmentId}
              currentBranch={vcs.status?.branch ?? null}
              isGitRepo={isGitRepo}
              aheadCount={vcs.status?.aheadCount}
              behindCount={vcs.status?.behindCount}
              hasUpstream={vcs.status?.hasUpstream}
              onOpenDivergence={handleOpenGitDivergence}
            />
          )}

          {showBranch && (checkoutPr || pullRequestLinks.length > 0) && (
            <WorkspacePullRequests
              links={pullRequestLinks}
              cwd={isGitRepo ? gitCwd : null}
              projectId={projectId}
              summary={checkoutPr ?? undefined}
              details={pullRequest.data?.pullRequest}
              unavailable={pullRequest.isError || pullRequest.isPlaceholderData}
              environmentId={environmentId}
            />
          )}

          {showChanges && (
            <WorkingTreeChangeBreakdown workingTree={vcs.status?.workingTree}>
              <button
                type="button"
                disabled={!isGitRepo}
                className="surface-control flex h-8 w-full items-center gap-2 rounded-lg px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40"
                onClick={() => {
                  if (!diffOpen) onToggleDiff();
                }}
              >
                <DiffIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                <span className="flex-1 text-left">Changes</span>
                {vcs.status?.workingTree && (
                  <PullRequestDiffStat
                    additions={vcs.status.workingTree.insertions}
                    deletions={vcs.status.workingTree.deletions}
                    className="gap-2 text-[11px] font-medium"
                  />
                )}
              </button>
            </WorkingTreeChangeBreakdown>
          )}

          {/* Divergence Space shortcut link */}
          {showChanges && isGitRepo && (
            <button
              type="button"
              onClick={handleOpenGitDivergence}
              className="flex h-7 w-full items-center justify-between rounded-lg px-2 text-[11px] text-muted-foreground hover:bg-accent/40 hover:text-foreground transition-colors group"
            >
              <span className="flex items-center gap-1.5">
                <Telescope className="size-3 text-primary shrink-0" />
                <span>Divergence space</span>
              </span>
              <span className="text-[10px] text-muted-foreground/60 group-hover:text-muted-foreground font-sans">
                Compare all →
              </span>
            </button>
          )}
          {/* Commit & Push */}
          {showGitActions && (
            <div className="flex w-full">
              <GitActionsControl
                gitCwd={gitCwd}
                activeThreadId={activeThreadId}
                environmentId={environmentId}
              />
            </div>
          )}
        </div>
      </div>
      <div
        hidden={section !== "agents"}
        role="tabpanel"
        id={`workspace-pane-${activeThreadId}-agents`}
        aria-labelledby={`workspace-tab-${activeThreadId}-agents`}
        className="workspace-action-pane workspace-action-agents"
      >
        {showContext ? (
          <WorkspaceContextUsage
            context={contextUsage}
            onCompact={onCompactContext}
            onFreshSession={onFreshSession}
            compactDisabled={compactDisabled}
            compactDisabledReason={compactDisabledReason}
          />
        ) : null}
        {agentWorkflow ?? (
          <WorkspaceAgentsEmpty
            onStartOvermind={onStartOvermind}
            providers={overmindProviders}
            lead={overmindLead ?? null}
          />
        )}
      </div>

      {showUsage && (
        <div
          hidden={section !== "usage"}
          role="tabpanel"
          id={`workspace-pane-${activeThreadId}-usage`}
          aria-labelledby={`workspace-tab-${activeThreadId}-usage`}
          className="workspace-action-pane workspace-action-usage"
        >
          <WorkspaceUsagePane workspaceKey={workspaceKey} />
        </div>
      )}
      <div
        hidden={section !== "look"}
        role="tabpanel"
        id={`workspace-pane-${activeThreadId}-look`}
        aria-labelledby={`workspace-tab-${activeThreadId}-look`}
        className="workspace-action-pane workspace-action-look"
      >
        <WorkspaceLookPane />
      </div>

      {vcs.error && (
        <p role="status" className="mt-2 text-[10px] text-muted-foreground">
          Git status temporarily unavailable.
        </p>
      )}
    </section>
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="chat-thread-header-row flex min-w-0 items-center justify-between gap-2">
        <div className="chat-thread-header-title flex min-w-0 items-center gap-2 overflow-hidden">
          <SidebarTrigger className="size-7 shrink-0 md:hidden" />
          {isSplitActive && (
            <span
              className={cn(
                "size-2 shrink-0 rounded-full transition-colors",
                isActivePane ? "bg-primary shadow-xs" : "bg-muted-foreground/30",
              )}
              title={isActivePane ? "Active thread pane" : "Inactive pane — click to activate"}
            />
          )}
          {isEditingTitle ? (
            <div
              className="flex min-w-0 items-center gap-1.5 rounded-lg border border-border bg-background py-0.5 pl-2 pr-1 focus-within:border-foreground/40 focus-within:ring-2 focus-within:ring-ring/40"
              onClick={(event) => event.stopPropagation()}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) void commitHeaderRename();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                headerCommittedRef.current = true;
                setEditingThreadKey(null);
              }}
            >
              <input
                ref={headerInputRef}
                type="text"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitHeaderRename();
                  }
                }}
                className="h-6 w-44 min-w-0 flex-1 border-none bg-transparent p-0 text-sm font-semibold text-foreground focus:outline-none focus:ring-0"
                aria-label="Rename thread"
              />
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    headerCommittedRef.current = true;
                    setEditingThreadKey(null);
                  }}
                  aria-label="Cancel rename"
                  title="Cancel (Esc)"
                  className="flex size-5 items-center justify-center rounded-md text-muted-foreground/70 hover:bg-muted/80 hover:text-foreground transition active:scale-95 cursor-pointer"
                >
                  <XIcon className="size-3 stroke-[2.5]" />
                </button>
                <button
                  type="button"
                  disabled={editingTitle.trim().length === 0}
                  onClick={(event) => {
                    event.stopPropagation();
                    void commitHeaderRename();
                  }}
                  aria-label="Confirm rename"
                  title="Save (Enter)"
                  className={cn(
                    "flex size-5 items-center justify-center rounded-md transition active:scale-95 cursor-pointer",
                    editingTitle.trim().length === 0
                      ? "opacity-30 cursor-not-allowed text-muted-foreground"
                      : "bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs",
                  )}
                >
                  <CheckIcon className="size-3 stroke-[2.5]" />
                </button>
              </div>
            </div>
          ) : (
            <div className="group/title flex items-center gap-1.5 min-w-0">
              <h2
                onDoubleClick={() => {
                  headerCommittedRef.current = false;
                  setEditingTitle(activeThreadTitle);
                  setEditingThreadKey(activeThreadKey);
                }}
                className={cn(
                  "min-w-0 truncate text-sm font-semibold tracking-tight cursor-pointer hover:underline decoration-muted-foreground/40 underline-offset-2",
                  isSplitActive && !isActivePane
                    ? "text-muted-foreground font-normal"
                    : "text-foreground",
                )}
                title={`${activeThreadTitle} (double-click to rename)`}
              >
                {activeThreadTitle}
              </h2>
              <button
                type="button"
                aria-label="Rename thread"
                title="Rename thread"
                onClick={() => {
                  headerCommittedRef.current = false;
                  setEditingTitle(activeThreadTitle);
                  setEditingThreadKey(activeThreadKey);
                }}
                className="opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100 p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-opacity shrink-0"
              >
                <PencilIcon className="size-3" />
              </button>
            </div>
          )}
          {!isSplitActive && formattedProjectName && (
            <span
              className="chat-thread-project-name hidden min-w-0 truncate font-sans text-xs text-muted-foreground/50 sm:inline"
              title={activeProjectName}
            >
              · {formattedProjectName}
            </span>
          )}
          {!isSplitActive && !isGitRepo && activeProjectName && (
            <span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">
              No Git
            </span>
          )}
        </div>
        <div className="chat-thread-header-actions flex min-w-0 shrink-0 items-center gap-1.5">
          {owningEnvironment &&
            t3Thread?.worktreePath &&
            t3Thread.branch?.startsWith("t3/") &&
            (t3Thread.sidebarWork?.lastCompletedAt ||
              (t3Thread.latestTurn && t3Thread.latestTurn.state !== "running")) &&
            !t3Thread.sidebarWork?.running &&
            !t3Thread.activeRunId && (
              <T3GitHandoff
                key={`${owningEnvironment}:${t3Thread.id}`}
                branch={t3Thread.branch}
                cwd={t3Thread.worktreePath}
                environmentId={owningEnvironment}
                thread={t3Thread}
                allowPullRequests={canOpenT3PullRequests}
              />
            )}
          {!isConversationPopout &&
            persistedConversation &&
            environmentId &&
            window.desktopBridge?.openPopoutWindow && (
              <button
                type="button"
                className="surface-control flex size-9 items-center justify-center rounded-xl text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                aria-label="Pop out conversation"
                title="Pop out conversation"
                onClick={() =>
                  void window.desktopBridge!.openPopoutWindow!({
                    url: `/${encodeURIComponent(environmentId)}/${encodeURIComponent(activeThreadId)}?conversationPopout=true`,
                    title: activeThreadTitle,
                    width: 840,
                    height: 760,
                  }).catch((error: unknown) =>
                    toastManager.add({
                      type: "error",
                      title: "Could not open conversation window",
                      description: String(error),
                    }),
                  )
                }
              >
                <ExternalLinkIcon aria-hidden="true" className="size-4" />
              </button>
            )}

          {!isT3 && onSurfaceChange && (
            <ThreadSurfaceSwitch
              surface={surface}
              onChange={onSurfaceChange}
              attention={surfaceAttention}
              shortcutLabel={surfaceShortcutLabel}
            />
          )}
          {!isT3 && activeProjectName && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    ref={workspaceTriggerRef}
                    type="button"
                    aria-label="Toggle workspace actions"
                    aria-expanded={workspaceOpen}
                    aria-controls={`workspace-card-${activeThreadId}`}
                    onClick={() => setWorkspaceOpen((open) => !open)}
                    className={cn(
                      "surface-control flex size-9 items-center justify-center rounded-xl text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      workspaceOpen && "bg-accent text-accent-foreground shadow-2xs",
                    )}
                  >
                    <SquareMenuIcon aria-hidden="true" className="size-4" />
                  </button>
                }
              />
              <TooltipPopup side="bottom">
                {workspaceOpen ? "Hide workspace actions" : "Workspace actions"}
              </TooltipPopup>
            </Tooltip>
          )}
          {isT3 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Toggle
                    className="surface-control size-9 shrink-0 rounded-lg"
                    pressed={diffOpen}
                    onPressedChange={onToggleDiff}
                    aria-label="Toggle checkpoint diff"
                  >
                    <DiffIcon aria-hidden="true" className="size-3.5" />
                  </Toggle>
                }
              />
              <TooltipPopup side="bottom">
                {diffToggleShortcutLabel
                  ? `Checkpoint diff (${diffToggleShortcutLabel})`
                  : "Checkpoint diff"}
              </TooltipPopup>
            </Tooltip>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Toggle
                    className="size-9 rounded-lg border border-border/80 bg-background hover:bg-accent/40 hover:border-border text-foreground transition-colors shrink-0 p-0 shadow-2xs data-pressed:bg-accent data-pressed:text-accent-foreground data-pressed:border-border"
                    pressed={terminalOpen}
                    onPressedChange={onToggleTerminal}
                    aria-label="Toggle terminal drawer"
                    disabled={!terminalAvailable}
                  >
                    <PanelBottomIcon className="size-4" />
                  </Toggle>
                }
              />
              <TooltipPopup side="bottom">
                {!terminalAvailable
                  ? "Terminal is unavailable until this thread has an active project."
                  : terminalToggleShortcutLabel
                    ? `Toggle terminal drawer (${terminalToggleShortcutLabel})`
                    : "Toggle terminal drawer"}
              </TooltipPopup>
            </Tooltip>
          )}

          {!isT3 && !hideCompanionToggle && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Toggle
                    className="size-9 rounded-lg border border-border/80 bg-background hover:bg-accent/40 hover:border-border text-foreground transition-none shrink-0 p-0 shadow-2xs active:bg-accent data-pressed:bg-accent data-pressed:text-accent-foreground data-pressed:border-border cursor-pointer"
                    pressed={effectiveRightPanelOpen}
                    onPressedChange={handleToggleRightPanel}
                    aria-label="Toggle companion side panel"
                  >
                    <PanelRightIcon className="size-3.5" />
                  </Toggle>
                }
              />
              <TooltipPopup side="bottom">
                {rightPanelShortcutLabel
                  ? `Toggle companion side panel (${rightPanelShortcutLabel})`
                  : "Toggle companion side panel (Browser, Files, Terminal, Diffs, PRs)"}
              </TooltipPopup>
            </Tooltip>
          )}

          {isSplitActive && (
            <div className="flex items-center gap-1 border-l border-border/60 pl-1.5 ml-0.5">
              {onToggleMaximize && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={isMaximized ? "Restore split layout" : "Maximize pane"}
                        onClick={onToggleMaximize}
                        className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
                      >
                        {isMaximized ? (
                          <Minimize2Icon className="size-3.5" />
                        ) : (
                          <Maximize2Icon className="size-3.5" />
                        )}
                      </button>
                    }
                  />
                  <TooltipPopup side="bottom">
                    {isMaximized ? "Restore split layout" : "Maximize pane"}
                  </TooltipPopup>
                </Tooltip>
              )}
              {onClosePane && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`Close ${activeThreadTitle}`}
                        onClick={onClosePane}
                        className="flex size-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/20 hover:text-destructive transition-colors"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    }
                  />
                  <TooltipPopup side="bottom">Close pane</TooltipPopup>
                </Tooltip>
              )}
            </div>
          )}
        </div>
      </div>
      {activeProjectName &&
        workspaceOpen &&
        (workspaceActionsContainer ? (
          createPortal(workspaceCard, workspaceActionsContainer)
        ) : (
          <div ref={workspaceCardRef} className="workspace-actions-floating">
            {workspaceCard}
          </div>
        ))}
    </div>
  );
});
