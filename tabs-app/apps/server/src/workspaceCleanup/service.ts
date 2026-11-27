// Adapted from Orca (MIT, (c) 2026 Lovecast Inc.) — src/main/workspaces/cleanup/workspace-cleanup-runner.ts
import { randomUUID } from "node:crypto";
import type {
  TaskFolder,
  WorkspaceCleanupApplyInput,
  WorkspaceCleanupItem,
  WorkspaceCleanupOutcome,
  WorkspaceCleanupPullRequestState,
  WorkspaceCleanupRun,
  WorkspaceCleanupScanInput,
  WorkspaceCleanupScanResult,
} from "@tabs/contracts";
import { classifyWorktree } from "./classification.ts";
import { mapWithConcurrency } from "./concurrency.ts";
import {
  canonicalPath,
  diskUsageBytes,
  gatherEvidence,
  resolveDefaultRef,
  worktreeId,
  toPosix,
  type WorktreeEntry,
} from "./gitEvidence.ts";
import { appendRun } from "./history.ts";
import { isInside, usageFor, type WorkspaceUsageIndex } from "./usage.ts";
import { verifyTaskDirectoryContents } from "../workspace/TaskFolderLayout.ts";

/** Parallel git processes per scan page. Each worktree already runs ~7 reads of its own. */
export const SCAN_CONCURRENCY = 4;

export interface WorkspaceCleanupDeps {
  readonly listWorktrees: (cwd: string) => Promise<ReadonlyArray<WorktreeEntry>>;
  readonly readUsage: () => Promise<WorkspaceUsageIndex>;
  readonly readTaskFolders?: () => Promise<
    ReadonlyArray<{ root: string; folder: TaskFolder | null }>
  >;
  readonly removeTaskFolder?: (
    folder: TaskFolder,
    worktrees: readonly string[],
    validate: () => Promise<boolean>,
  ) => Promise<void>;
  readonly managedRoots: ReadonlyArray<string>;
  readonly lookupPullRequest: (
    worktreePath: string,
    branch: string,
  ) => Promise<WorkspaceCleanupPullRequestState | null>;
  /** Removes through git and the workspace lease; `force` only after a per-item confirm. */
  readonly removeWorktree: (input: { cwd: string; path: string; force: boolean }) => Promise<void>;
  readonly historyFile: string;
  readonly now: () => number;
}

const noPullRequest = async () => null;

type Candidate = { path: string; entry: WorktreeEntry } | { path: string; folder: TaskFolder };

async function prepare(deps: WorkspaceCleanupDeps, cwd: string, includePullRequests: boolean) {
  const [entries, usage, defaultRef, managedRoots, taskFolders] = await Promise.all([
    deps.listWorktrees(cwd),
    deps.readUsage(),
    resolveDefaultRef(cwd),
    Promise.all(deps.managedRoots.map(canonicalPath)),
    deps.readTaskFolders?.() ?? [],
  ]);
  const candidates = new Map<string, Candidate>();
  for (const entry of entries) {
    if (entry.main) continue;
    const registered = taskFolders.find(({ root }) => isInside(toPosix(root), toPosix(entry.path)));
    if (!registered) candidates.set(entry.path, { path: entry.path, entry });
    else if (registered.folder)
      candidates.set(registered.root, { path: registered.root, folder: registered.folder });
  }
  return {
    entries: [...candidates.values()].toSorted((a, b) => a.path.localeCompare(b.path)),
    context: {
      defaultRef,
      managedRoots,
      usage,
      includeDisk: true,
      lookupPullRequest: includePullRequests ? deps.lookupPullRequest : noPullRequest,
    },
  };
}

function taskCheckouts(folder: TaskFolder) {
  return [
    ...(folder.projectIsWorktree
      ? [
          {
            name: folder.projectRoot,
            repositoryPath: folder.projectRoot,
            worktreePath: folder.projectPath,
          },
        ]
      : []),
    ...folder.repositories,
  ];
}

async function evaluate(
  entry: WorktreeEntry,
  context: Awaited<ReturnType<typeof prepare>>["context"],
  rules: WorkspaceCleanupScanInput["rules"],
  now: number,
): Promise<WorkspaceCleanupItem> {
  const evidence = await gatherEvidence(entry, context);
  const { verdict, reasons } = classifyWorktree(evidence, rules, now);
  return {
    id: worktreeId(entry.path, entry.head),
    path: entry.path,
    branch: entry.branch,
    head: entry.head,
    verdict,
    reasons,
    evidence,
  };
}

async function evaluateCandidate(
  deps: WorkspaceCleanupDeps,
  candidate: Candidate,
  context: Awaited<ReturnType<typeof prepare>>["context"],
  rules: WorkspaceCleanupScanInput["rules"],
  now: number,
): Promise<WorkspaceCleanupItem> {
  if ("entry" in candidate) return evaluate(candidate.entry, context, rules, now);
  const { folder } = candidate;
  const checkouts = taskCheckouts(folder);
  const usage = usageFor(context.usage, toPosix(await canonicalPath(folder.root)));
  const members = await mapWithConcurrency(checkouts, 1, async (checkout) => {
    const [entries, defaultRef] = await Promise.all([
      deps.listWorktrees(checkout.repositoryPath),
      resolveDefaultRef(checkout.repositoryPath),
    ]);
    const entry = entries.find(({ path }) => path === checkout.worktreePath);
    if (!entry || entry.branch !== folder.branch) {
      throw new Error(`The registered task checkout changed at ${checkout.worktreePath}.`);
    }
    const evidence = await gatherEvidence(entry, {
      ...context,
      defaultRef,
      includeDisk: false,
      taskNestedPaths: checkouts
        .filter(
          (other) =>
            other !== checkout &&
            isInside(toPosix(checkout.worktreePath), toPosix(other.worktreePath)),
        )
        .map((other) => other.worktreePath),
      protectAllIgnoredFiles: true,
    });
    const classification = classifyWorktree(
      {
        ...evidence,
        ...usage,
        dirty: evidence.dirty || evidence.ignoredFiles,
      },
      { ...rules, keepIfDirty: true },
      now,
    );
    return { entry, evidence, classification };
  }).catch(() => []);
  const reasons: WorkspaceCleanupItem["reasons"][number][] = members.flatMap((member, index) =>
    member.classification.reasons.map((reason) => ({
      ...reason,
      detail: `${checkouts[index]?.name ?? "Repository"} · ${reason.detail}`,
    })),
  );
  let invalid =
    members.length !== checkouts.length ||
    members.length === 0 ||
    !context.managedRoots.some(
      (root) => root !== folder.root && isInside(toPosix(root), toPosix(folder.root)),
    );
  try {
    await verifyTaskDirectoryContents(
      folder,
      checkouts.map(({ worktreePath }) => worktreePath),
    );
  } catch (error) {
    invalid = true;
    reasons.push({
      kind: "block",
      code: "inspection-failed",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  if (!deps.removeTaskFolder || invalid) {
    reasons.push({
      kind: "block",
      code: "inspection-failed",
      detail: "All task folder checkouts must be available for cleanup.",
    });
  }
  const verdict =
    invalid ||
    !deps.removeTaskFolder ||
    members.some(({ classification }) => classification.verdict === "keep")
      ? "keep"
      : members.some(({ classification }) => classification.verdict === "confirm")
        ? "confirm"
        : "safe";
  const head = members.map(({ entry }) => `${entry.path}\0${entry.head}`).join("\0");
  const times = members.flatMap(({ evidence }) =>
    evidence.lastCommitAt === null ? [] : [evidence.lastCommitAt],
  );
  return {
    id: worktreeId(folder.root, head),
    path: folder.root,
    branch: folder.branch,
    head: members[0]?.entry.head ?? "",
    taskFolderRepositories: checkouts.map(({ worktreePath }) => worktreePath),
    verdict,
    reasons,
    evidence: {
      ...usage,
      main: false,
      managed: members.length > 0 && members.every(({ evidence }) => evidence.managed),
      locked: members.some(({ evidence }) => evidence.locked),
      missing: invalid,
      detached: false,
      error: invalid ? "One or more task checkouts could not be inspected." : null,
      branchMerged:
        members.length > 0 && members.every(({ evidence }) => evidence.branchMerged === true)
          ? true
          : null,
      pullRequest: null,
      lastCommitAt: times.length > 0 ? Math.max(...times) : null,
      dirty: members.some(({ evidence }) => evidence.dirty),
      dirtyFileCount: members.reduce((sum, { evidence }) => sum + evidence.dirtyFileCount, 0),
      ignoredFiles: members.some(({ evidence }) => evidence.ignoredFiles),
      unpushedCommits: members.reduce((sum, { evidence }) => sum + evidence.unpushedCommits, 0),
      diskBytes: context.includeDisk ? await diskUsageBytes(folder.root) : null,
    },
  };
}

/** One page of the scan. The caller loops on `nextOffset`, rendering pages as they arrive. */
export async function scanWorktrees(
  deps: WorkspaceCleanupDeps,
  input: WorkspaceCleanupScanInput,
): Promise<WorkspaceCleanupScanResult> {
  const { entries, context } = await prepare(deps, input.cwd, input.includePullRequests);
  const page = entries.slice(input.offset, input.offset + input.limit);
  const now = deps.now();
  const items = await mapWithConcurrency(page, SCAN_CONCURRENCY, (entry) =>
    evaluateCandidate(deps, entry, context, input.rules, now),
  );
  const end = input.offset + page.length;
  return {
    items,
    total: entries.length,
    nextOffset: end < entries.length ? end : null,
    scannedAt: now,
  };
}

/**
 * Re-evaluates every selection from scratch: the preview the user saw is never trusted. A
 * checkout whose HEAD moved, or that gained work or an active user, is skipped, not removed.
 */
export async function applyCleanup(
  deps: WorkspaceCleanupDeps,
  input: WorkspaceCleanupApplyInput,
): Promise<WorkspaceCleanupRun> {
  const { entries, context } = await prepare(deps, input.cwd, true);
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const outcomes: WorkspaceCleanupOutcome[] = [];
  const seen = new Set<string>();
  for (const selection of input.selections) {
    if (seen.has(selection.path)) continue;
    seen.add(selection.path);
    const skipped = (detail: string, item?: WorkspaceCleanupItem): WorkspaceCleanupOutcome => ({
      id: selection.id,
      path: selection.path,
      branch: item?.branch ?? null,
      status: "skipped",
      forced: false,
      bytes: null,
      detail,
    });
    const entry = byPath.get(selection.path);
    if (!entry) {
      outcomes.push(skipped("No longer a worktree of this repository."));
      continue;
    }
    try {
      const item = await evaluateCandidate(deps, entry, context, input.rules, deps.now());
      if (item.id !== selection.id) {
        outcomes.push(skipped("The checkout changed since the preview. Scan again.", item));
        continue;
      }
      if (item.verdict === "keep") {
        const why = item.reasons.find(
          (reason) => reason.kind === "block" || reason.kind === "keep",
        );
        outcomes.push(skipped(why?.detail ?? "Kept by the cleanup rules.", item));
        continue;
      }
      if (item.verdict === "confirm" && !selection.confirmed) {
        outcomes.push(skipped("Needs your confirmation because work could be lost.", item));
        continue;
      }
      // git refuses to remove a checkout with uncommitted work; only a confirmed item may be forced.
      const force = "entry" in entry && item.evidence.dirty && selection.confirmed;
      if (!input.dryRun) {
        if ("folder" in entry) {
          if (!deps.removeTaskFolder) throw new Error("Task folder cleanup is unavailable.");
          await deps.removeTaskFolder(
            entry.folder,
            taskCheckouts(entry.folder).map(({ worktreePath }) => worktreePath),
            async () => {
              const rechecked = await evaluateCandidate(
                deps,
                entry,
                { ...context, usage: await deps.readUsage(), includeDisk: false },
                input.rules,
                deps.now(),
              );
              return (
                rechecked.id === selection.id &&
                (rechecked.verdict === "safe" ||
                  (rechecked.verdict === "confirm" && selection.confirmed))
              );
            },
          );
        } else {
          await deps.removeWorktree({ cwd: input.cwd, path: entry.path, force });
        }
      }
      outcomes.push({
        id: item.id,
        path: item.path,
        branch: item.branch,
        status: input.dryRun ? "would-remove" : "removed",
        forced: force && !input.dryRun,
        bytes: item.evidence.diskBytes,
        detail: null,
      });
    } catch (cause) {
      outcomes.push({
        ...skipped(cause instanceof Error ? cause.message : String(cause)),
        status: "failed",
      });
    }
  }
  const run: WorkspaceCleanupRun = {
    id: randomUUID(),
    at: deps.now(),
    cwd: input.cwd,
    dryRun: input.dryRun,
    outcomes,
    reclaimedBytes: outcomes
      .filter((outcome) => outcome.status === "removed")
      .reduce((total, outcome) => total + (outcome.bytes ?? 0), 0),
  };
  if (!input.dryRun && outcomes.some((outcome) => outcome.status !== "skipped"))
    await appendRun(deps.historyFile, run).catch(() => undefined);
  return run;
}
