import { lazy, Suspense, useId, useMemo, useState } from "react";
import type {
  ReviewDiffFileStat,
  TaskFolder,
  ThreadId,
  WorkspaceFolder,
  WorkspaceTaskFolderInput,
} from "@tabs/contracts";
import { normalizeProjectPathForComparison } from "@tabs/shared/path";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Columns2Icon,
  GitForkIcon,
  GitPullRequestIcon,
  PlusIcon,
  RotateCcw,
  Rows2Icon,
  WrapTextIcon,
} from "lucide-react";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { useEnvironmentKind } from "~/connection/environmentKind";
import { useAtomValue } from "@effect/atom-react";
import { visibleThreadPullRequests, threadPullRequestsOf } from "@tabs/shared/threadPullRequests";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import { threadsAtom } from "~/state/threads";
import { taskFolderQueryKey, useTaskFolderRepositories } from "./useTaskFolderRepositories";
import { useTheme } from "~/hooks/useTheme";
import { gitBranchReviewQueries, gitDiffQueryOptions } from "~/lib/gitReactQuery";
import { projectWorkspaceFoldersQueryOptions } from "~/lib/projectReactQuery";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { CompanionEmpty } from "./CompanionChrome";
import { CompanionState } from "./CompanionState";
import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { summarizeLineChanges } from "~/components/git/changeBreakdownCounts";
import { PullRequestChangeBreakdownStat } from "~/components/git/PullRequestChangeBreakdown";
import { getRenderablePatch } from "~/lib/diffRendering";
import { CompanionDiffLayout, diffFileStats } from "./CompanionDiffLayouts";
const TurnDiff = lazy(() => import("~/components/DiffPanel"));
const views = [
  ["working", "Working tree"],
  ["branch", "Branch"],
  ["turns", "By agent turn"],
] as const;
const allBranchChanges = "branch-range";

function AddTaskFolderRepository({
  environmentId,
  taskTarget,
  taskScope,
  taskFolder,
  onAdded,
}: {
  environmentId: string | undefined;
  taskTarget: WorkspaceTaskFolderInput;
  taskScope: string;
  taskFolder: TaskFolder;
  onAdded: (cwd: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [addedAliases, setAddedAliases] = useState<ReadonlySet<string>>(new Set());
  const queryClient = useQueryClient();
  const listOptions = projectWorkspaceFoldersQueryOptions({
    projectId: taskTarget.projectId,
    environmentId,
  });
  const folders = useQuery({ ...listOptions, enabled: open });
  const add = useMutation({
    scope: { id: taskScope },
    mutationFn: async ({ path }: WorkspaceFolder) => {
      const api = await environmentApi(environmentId);
      return api.workspace.addTaskFolderRepository({ ...taskTarget, repositoryPath: path });
    },
    onSuccess: async (updatedTaskFolder) => {
      const queryKey = taskFolderQueryKey(taskScope);
      // A folder read started before the repository was added could return the old folder.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, updatedTaskFolder);
    },
  });
  const includedPaths = new Set(
    [
      taskFolder.projectRoot,
      ...taskFolder.repositories.map(({ repositoryPath }) => repositoryPath),
    ].map(normalizeProjectPathForComparison),
  );
  const available =
    folders.data?.folders.filter(({ state, worktreeEligible, path }) => {
      const key = normalizeProjectPathForComparison(path);
      return (
        state === "git" &&
        worktreeEligible !== false &&
        !includedPaths.has(key) &&
        !addedAliases.has(key)
      );
    }) ?? [];
  const addRepository = (folder: WorkspaceFolder) => {
    add.mutate(folder, {
      onSuccess: (updatedTaskFolder) => {
        const key = normalizeProjectPathForComparison(folder.path);
        const exact = updatedTaskFolder.repositories.find(
          ({ repositoryPath }) => normalizeProjectPathForComparison(repositoryPath) === key,
        );
        if (exact) {
          onAdded(exact.worktreePath);
          return;
        }

        // Discovered folders may display an alias for the repository's canonical path.
        const previousCheckouts = new Set(
          taskFolder.repositories.map(({ worktreePath }) => worktreePath),
        );
        const [first, second] = updatedTaskFolder.repositories.filter(
          ({ worktreePath }) => !previousCheckouts.has(worktreePath),
        );
        if (first && !second) {
          setAddedAliases((aliases) => new Set([...aliases, key]));
          onAdded(first.worktreePath);
        }
      },
    });
  };

  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger render={<Button size="xs" variant="outline" />}>
          <PlusIcon aria-hidden="true" />
          Add repository
        </MenuTrigger>
        <MenuPopup align="start" className="max-w-80">
          {add.isPending ? (
            <MenuItem disabled>Adding {add.variables.name}…</MenuItem>
          ) : folders.isError ? (
            <MenuItem onClick={() => void folders.refetch()} closeOnClick={false}>
              Could not load repositories. Retry
            </MenuItem>
          ) : folders.isPending ? (
            <MenuItem disabled>Loading repositories…</MenuItem>
          ) : available.length === 0 ? (
            <MenuItem disabled>No other repositories available</MenuItem>
          ) : (
            available.map((folder) => (
              <MenuItem
                key={folder.path}
                onClick={() => addRepository(folder)}
                className="flex-col items-start gap-0"
              >
                <span className="max-w-full truncate">{folder.name}</span>
                <span
                  className="max-w-full truncate text-xs text-muted-foreground"
                  title={folder.path}
                >
                  {folder.path}
                </span>
              </MenuItem>
            ))
          )}
        </MenuPopup>
      </Menu>
      <span role="status" className="text-xs text-muted-foreground">
        {add.isPending
          ? `Adding ${add.variables.name}…`
          : add.isSuccess
            ? `Added ${add.variables.name}.`
            : ""}
      </span>
      {add.isError && (
        <p role="alert" className="basis-full text-xs text-destructive">
          Could not add {add.variables.name}. {add.error.message}
        </p>
      )}
    </>
  );
}

export function CompanionDiffPanel({ threadId }: { threadId?: ThreadId | null | undefined }) {
  const queryClient = useQueryClient();
  const {
    target,
    environmentId,
    taskTarget,
    taskScope,
    taskFolderQuery,
    taskFolder,
    repositories,
  } = useTaskFolderRepositories(threadId);
  const isT3 = useEnvironmentKind(environmentId) === "t3";
  const [view, setView] = useState<(typeof views)[number][0]>("working");
  const [repositorySelection, setRepositorySelection] = useState<{
    scope: string;
    cwd: string;
  } | null>(null);
  const [commitSelection, setCommitSelection] = useState<{ scope: string; sha: string } | null>(
    null,
  );
  const tabsId = useId();
  const [split, setSplit] = useState(false);
  const { resolvedTheme } = useTheme();
  const [wrap, setWrap] = useState(true);
  const selectedRepository =
    (repositorySelection?.scope === taskScope
      ? repositories.find((repository) => repository.cwd === repositorySelection.cwd)
      : undefined) ?? repositories[0];
  const cwd = taskFolder
    ? (selectedRepository?.cwd ?? null)
    : !taskTarget || taskFolder === null
      ? (target?.cwd ?? null)
      : null;
  const pullRequests = useAtomValue(threadsAtom, (threads) => {
    const thread = threads.find(
      (entry) => entry.id === target?.threadId && entry.environmentId === environmentId,
    );
    return thread ? visibleThreadPullRequests(threadPullRequestsOf(thread)) : [];
  });
  const ownedPullRequests = selectedRepository
    ? pullRequests.filter(
        (link) =>
          link.repositoryPath === selectedRepository.path &&
          parseChangeRequestUrl(link.url) !== null,
      )
    : [];
  const canReview = !isT3 && view !== "turns" && cwd !== null;
  const baseRef = selectedRepository?.baseRef;
  const scope = JSON.stringify([environmentId, cwd, baseRef]);
  const reviewQueries = gitBranchReviewQueries({
    cwd: !isT3 && view === "branch" ? cwd : null,
    environmentId,
    baseRef,
  });
  const branchPreview = useQuery(reviewQueries.preview);
  const branchCommits = useQuery(reviewQueries.commits);
  const selectedCommit =
    view === "branch" && commitSelection?.scope === scope
      ? branchCommits.data?.commits.find((commit) => commit.sha === commitSelection.sha)
      : undefined;
  const patch = useQuery({
    ...gitDiffQueryOptions({
      cwd,
      path: view === "working" ? "." : null,
      commit: selectedCommit?.sha ?? null,
      environmentId,
      filesOnly: true,
    }),
    enabled: canReview && (view === "working" || selectedCommit !== undefined),
  });
  const showingBranchRange = view === "branch" && !selectedCommit;
  const commitIsEmpty = selectedCommit && patch.data?.stats.filesChanged === 0;
  const gitPatch = commitIsEmpty ? undefined : patch.data?.patch;
  const activePatch = showingBranchRange ? branchPreview.data?.diff : gitPatch;
  const activeQuery = showingBranchRange ? branchPreview : patch;
  // Older hosts return the full patch. Newer hosts return the complete file list first.
  const manifest = activePatch
    ? undefined
    : showingBranchRange
      ? branchPreview.data?.files
      : patch.data?.files;
  const fileQueryKey = [
    "environment",
    environmentId ?? "primary",
    "git",
    "companion-file",
    cwd,
    showingBranchRange ? (baseRef ?? "default") : null,
    view,
    selectedCommit?.sha ?? null,
  ] as const;
  const loadFilePatch = async (stat: ReviewDiffFileStat) => {
    if (!cwd) throw new Error("No repository is selected.");
    const api = await environmentApi(environmentId);
    const file = { path: stat.path, previousPath: stat.previousPath };
    if (showingBranchRange) {
      const result = await api.review.getDiffPreview({
        cwd,
        ...(baseRef ? { baseRef } : {}),
        file: { ...file, sourceKind: "branch-range" },
      });
      const source = result.sources.find((candidate) => candidate.kind === "branch-range");
      return { patch: source?.diff ?? "", truncated: source?.truncated ?? false };
    }
    const result = await api.git.diff({
      cwd,
      ...(selectedCommit ? { commit: selectedCommit.sha } : {}),
      file,
    });
    return { patch: result.patch, truncated: false };
  };
  const refresh = () => {
    void activeQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: fileQueryKey });
    if (view === "branch") void branchCommits.refetch();
  };
  const renderable = useMemo(
    () => getRenderablePatch(activePatch, `companion-diff:${resolvedTheme}`),
    [activePatch, resolvedTheme],
  );
  const branchStats = showingBranchRange ? branchPreview.data?.files : undefined;
  const branchTruncated = showingBranchRange && branchPreview.data?.truncated;
  const patchStats = showingBranchRange ? undefined : patch.data?.stats;
  const totals = useMemo(() => {
    const files =
      manifest ??
      branchStats ??
      (renderable?.kind === "files" ? diffFileStats(renderable.files) : null);
    if (!files) return null;
    const { breakdown, additions, deletions } = summarizeLineChanges(files);
    const complete =
      branchStats !== undefined ||
      (!branchTruncated &&
        (!patchStats ||
          (additions === patchStats.insertions && deletions === patchStats.deletions)));
    return {
      files: files.length,
      additions,
      deletions,
      breakdown: complete ? breakdown : undefined,
    };
  }, [branchStats, branchTruncated, manifest, patchStats, renderable]);
  if (isT3) {
    return (
      <DiffWorkerPoolProvider>
        <Suspense
          fallback={<CompanionState kind="loading">Loading checkpoint diff...</CompanionState>}
        >
          <TurnDiff mode="sidebar" />
        </Suspense>
      </DiffWorkerPoolProvider>
    );
  }
  if (target)
    return (
      <div className="companion-workspace cd-diff-surface">
        <div className="cd-diff-toolbar" role="group" aria-label="Changes">
          <div className="cd-diff-source" role="tablist" aria-label="Changes source">
            {views.map(([value, label], index) => (
              <button
                key={value}
                type="button"
                id={`${tabsId}-${value}`}
                role="tab"
                aria-controls={`${tabsId}-panel`}
                aria-selected={view === value}
                tabIndex={view === value ? 0 : -1}
                onClick={() => setView(value)}
                onKeyDown={(event) => {
                  let nextIndex: number;
                  switch (event.key) {
                    case "ArrowLeft":
                      nextIndex = (index + views.length - 1) % views.length;
                      break;
                    case "ArrowRight":
                      nextIndex = (index + 1) % views.length;
                      break;
                    case "Home":
                      nextIndex = 0;
                      break;
                    case "End":
                      nextIndex = views.length - 1;
                      break;
                    default:
                      return;
                  }
                  event.preventDefault();
                  const nextView = views[nextIndex]?.[0];
                  if (nextView) {
                    setView(nextView);
                    document.getElementById(`${tabsId}-${nextView}`)?.focus();
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {canReview && (
            <div className="cd-diff-toggles">
              {totals && (
                <span className="cd-diff-summary" aria-live="polite">
                  {totals.files} {totals.files === 1 ? "file" : "files"}
                  <PullRequestChangeBreakdownStat
                    reference={null}
                    additions={totals.additions}
                    deletions={totals.deletions}
                    breakdown={totals.breakdown}
                    className="text-[11px]"
                  />
                </span>
              )}
              <div className="cd-seg" role="group" aria-label="Diff layout">
                <button
                  type="button"
                  aria-pressed={!split}
                  aria-label="One column"
                  title="One column: removed and added lines together"
                  onClick={() => setSplit(false)}
                >
                  <Rows2Icon aria-hidden="true" size={13} />
                </button>
                <button
                  type="button"
                  aria-pressed={split}
                  aria-label="Side by side"
                  title="Side by side: before on the left, after on the right"
                  onClick={() => setSplit(true)}
                >
                  <Columns2Icon aria-hidden="true" size={13} />
                </button>
              </div>
              <button
                type="button"
                className="cd-seg-toggle"
                aria-pressed={wrap}
                aria-label="Wrap long lines"
                title={wrap ? "Long lines wrap to fit" : "Long lines scroll sideways"}
                onClick={() => setWrap(!wrap)}
              >
                <WrapTextIcon aria-hidden="true" size={13} />
              </button>
              <button
                type="button"
                aria-label="Refresh changes"
                title="Refresh changes"
                className="cd-icon"
                disabled={activeQuery.isFetching}
                onClick={refresh}
              >
                <RotateCcw
                  size={14}
                  className={
                    activeQuery.isFetching ? "animate-spin motion-reduce:animate-none" : ""
                  }
                />
              </button>
            </div>
          )}
        </div>
        <div
          id={`${tabsId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-${view}`}
          className="flex min-h-0 flex-1 flex-col"
        >
          {view !== "turns" && (taskFolder || (canReview && view === "branch")) && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2">
              {selectedRepository &&
                (repositories.length > 1 ? (
                  <Select
                    value={selectedRepository.cwd}
                    onValueChange={(value) => {
                      if (!value) return;
                      setRepositorySelection({ cwd: value, scope: taskScope });
                      setCommitSelection(null);
                    }}
                  >
                    <SelectTrigger
                      size="xs"
                      aria-label="Changes repository"
                      className="w-auto min-w-0 max-w-full"
                      title={selectedRepository.path}
                    >
                      <GitForkIcon aria-hidden="true" className="size-3.5" />
                      <SelectValue>{selectedRepository.name}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup className="max-w-96">
                      {repositories.map((repository) => (
                        <SelectItem key={repository.cwd} value={repository.cwd}>
                          <span className="block truncate" title={repository.path}>
                            {repository.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <span
                    className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                    title={selectedRepository.path}
                  >
                    <GitForkIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="truncate">{selectedRepository.name}</span>
                  </span>
                ))}
              {ownedPullRequests.map((link) => (
                <a
                  key={link.url}
                  href={link.url}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  aria-label={`Open pull request ${link.number} for ${selectedRepository?.name}`}
                  title={link.snapshot?.title ?? link.repository}
                >
                  <GitPullRequestIcon aria-hidden="true" className="size-3.5" />#{link.number}
                </a>
              ))}
              {canReview && view === "branch" && (
                <>
                  <Select
                    value={selectedCommit?.sha ?? allBranchChanges}
                    onValueChange={(value) =>
                      setCommitSelection(
                        value && value !== allBranchChanges ? { sha: value, scope } : null,
                      )
                    }
                  >
                    <SelectTrigger
                      size="xs"
                      aria-label="Branch diff scope"
                      className="w-auto min-w-0 max-w-full"
                    >
                      <SelectValue>
                        {selectedCommit
                          ? selectedCommit.subject || selectedCommit.sha.slice(0, 7)
                          : (branchPreview.data?.title ?? "All branch changes")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup className="max-w-96">
                      <SelectItem value={allBranchChanges}>All branch changes</SelectItem>
                      {branchCommits.data?.commits.map((commit) => (
                        <SelectItem key={commit.sha} value={commit.sha}>
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate" title={commit.subject}>
                              {commit.subject || "Untitled commit"}
                            </span>
                            <span className="shrink-0 font-mono text-xs text-muted-foreground">
                              {commit.sha.slice(0, 7)}
                            </span>
                            <time
                              dateTime={commit.committedAt}
                              className="shrink-0 text-xs text-muted-foreground"
                            >
                              {new Date(commit.committedAt).toLocaleDateString()}
                            </time>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {branchCommits.error ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      Could not load branch commits.
                    </p>
                  ) : branchCommits.isPending ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      Loading branch commits…
                    </p>
                  ) : branchCommits.data?.truncated ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      Showing the latest {branchCommits.data.commits.length}{" "}
                      {branchCommits.data.commits.length === 1 ? "commit" : "commits"}.
                    </p>
                  ) : branchCommits.data?.commits.length === 0 ? (
                    <p role="status" className="text-xs text-muted-foreground">
                      No commits on this branch.
                    </p>
                  ) : null}
                </>
              )}
              {taskTarget && taskFolder && (
                <AddTaskFolderRepository
                  key={taskScope}
                  environmentId={environmentId}
                  taskTarget={taskTarget}
                  taskScope={taskScope}
                  taskFolder={taskFolder}
                  onAdded={(cwd) => {
                    setRepositorySelection({ cwd, scope: taskScope });
                    setCommitSelection(null);
                  }}
                />
              )}
            </div>
          )}
          {showingBranchRange && branchPreview.data?.truncated && (
            <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">
              The branch diff exceeds the preview limit.
            </p>
          )}
          <DiffWorkerPoolProvider>
            {view === "turns" ? (
              <Suspense
                fallback={<CompanionState kind="loading">Loading turn changes...</CompanionState>}
              >
                <TurnDiff mode="sidebar" />
              </Suspense>
            ) : cwd === null ? (
              taskFolderQuery.error ? (
                <CompanionState
                  kind="error"
                  action={
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void taskFolderQuery.refetch()}
                    >
                      Retry
                    </Button>
                  }
                >
                  Could not load the task folder repositories.
                </CompanionState>
              ) : taskFolderQuery.isPending ? (
                <CompanionState kind="loading">Loading task repositories...</CompanionState>
              ) : (
                <CompanionEmpty kind="diff" title="No repositories">
                  This task folder has no Git checkouts.
                </CompanionEmpty>
              )
            ) : activeQuery.error ? (
              <CompanionState
                kind="error"
                title="Could not load changes"
                action={
                  <Button size="sm" variant="outline" onClick={refresh}>
                    Retry
                  </Button>
                }
              >
                {activeQuery.error.message}
              </CompanionState>
            ) : activeQuery.isPending ? (
              <CompanionState kind="loading">Loading changes...</CompanionState>
            ) : manifest && manifest.length > 0 ? (
              <CompanionDiffLayout
                key={JSON.stringify(fileQueryKey)}
                manifest={manifest}
                loader={{
                  key: fileQueryKey,
                  immutable: Boolean(selectedCommit),
                  load: loadFilePatch,
                }}
                options={{ split, wrap, theme: resolvedTheme, cwd }}
              />
            ) : !renderable ? (
              <CompanionEmpty kind="diff" title="All clear">
                {view === "branch"
                  ? selectedCommit
                    ? "No file changes in this commit."
                    : "No changes to review on this branch."
                  : "There are no tracked changes in the working tree. New files appear in the Git workspace."}
              </CompanionEmpty>
            ) : renderable.kind === "raw" ? (
              <div className="companion-content">
                <p role="alert" className="companion-note">
                  {renderable.reason}
                </p>
                <pre className="whitespace-pre-wrap font-mono text-xs">{renderable.text}</pre>
              </div>
            ) : (
              <CompanionDiffLayout
                key={scope}
                files={renderable.files}
                options={{ split, wrap, theme: resolvedTheme, cwd }}
              />
            )}
          </DiffWorkerPoolProvider>
        </div>
      </div>
    );
  return (
    <CompanionEmpty kind="diff" title="Choose a repository">
      Open a project to inspect its changes.
    </CompanionEmpty>
  );
}
