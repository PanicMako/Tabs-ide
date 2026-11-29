import type { ThreadId } from "@tabs/contracts";
import type { SidebarProjectSortOrder, SidebarThreadSortOrder } from "@tabs/contracts/settings";
import type { Thread } from "../types";
import { cn } from "../lib/utils";
import { isSettled, isSnoozed } from "../state/threadLifecycle";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  findLatestProposedPlan,
  hasActionableProposedPlan,
  isLatestTurnSettled,
} from "../session-logic";

export const THREAD_SELECTION_SAFE_SELECTOR = "[data-thread-item], [data-thread-selection-safe]";
export type SidebarNewThreadEnvMode = "local" | "worktree";
type SidebarProject = {
  id: string;
  name: string;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
};
type SidebarThreadSortInput = Pick<Thread, "createdAt" | "updatedAt" | "messages">;

export interface ThreadStatusPill {
  label:
    | "Goal"
    | "Working"
    | "Connecting"
    | "Completed"
    | "Pending Approval"
    | "Awaiting Input"
    | "Plan Ready";
  colorClass: string;
  dotClass: string;
  pulse: boolean;
}

const THREAD_STATUS_PRIORITY: Record<ThreadStatusPill["label"], number> = {
  "Pending Approval": 5,
  "Awaiting Input": 4,
  Working: 3,
  Goal: 3,
  Connecting: 3,
  "Plan Ready": 2,
  Completed: 1,
};

type ThreadStatusInput = Pick<
  Thread,
  "interactionMode" | "latestTurn" | "lastVisitedAt" | "proposedPlans" | "session" | "goal"
>;

export function isThreadWorking(thread: Pick<Thread, "session" | "latestTurn">): boolean {
  if (thread.session?.status === "running" || thread.session?.status === "connecting") {
    return true;
  }
  if (thread.session?.orchestrationStatus === "running") {
    return true;
  }
  if (thread.latestTurn?.state === "running") {
    return true;
  }
  if (thread.latestTurn && !isLatestTurnSettled(thread.latestTurn, thread.session)) {
    return true;
  }
  return false;
}

function sidebarThreadNeedsAttention(thread: Thread): boolean {
  return (
    thread.sidebarWork?.needsAttention ??
    (Boolean(thread.error) ||
      derivePendingApprovals(thread.activities).length > 0 ||
      derivePendingUserInputs(thread.activities).length > 0)
  );
}

export function sidebarThreadIsWorking(thread: Thread): boolean {
  return (
    (thread.sidebarWork?.running ?? isThreadWorking(thread)) && !sidebarThreadNeedsAttention(thread)
  );
}

export const EMPTY_SIDEBAR_WORKING_THREADS: ReadonlyMap<ThreadId, number> = new Map();
const WORKING_EXIT_GRACE_MS = 2_000;
const STALE_WORK_MS = 60_000;

/** A run can settle just before its continuation starts. Hold placement briefly. */
export function updateSidebarWorkingThreads(
  previous: ReadonlyMap<ThreadId, number>,
  threads: readonly Thread[],
  now: number,
): ReadonlyMap<ThreadId, number> {
  const working = new Map<ThreadId, number>();
  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      thread.pinnedAt ||
      isSnoozed(thread, now) ||
      isSettled(thread, thread.updatedAt ?? thread.createdAt) ||
      sidebarThreadNeedsAttention(thread)
    )
      continue;

    if (thread.sidebarWork?.running ?? isThreadWorking(thread)) {
      working.set(thread.id, Infinity);
      continue;
    }
    const prior = previous.get(thread.id);
    if (prior === undefined) continue;
    const completedAt = Date.parse(thread.sidebarWork?.lastCompletedAt ?? "");
    if (completedAt + STALE_WORK_MS <= now) continue;
    const deadline = prior === Infinity ? now + WORKING_EXIT_GRACE_MS : prior;
    if (deadline > now) working.set(thread.id, deadline);
  }
  return working.size === previous.size &&
    [...working].every(([id, deadline]) => previous.get(id) === deadline)
    ? previous
    : working;
}

export function hasUnseenCompletion(thread: ThreadStatusInput): boolean {
  if (isThreadWorking(thread)) return false;
  if (!thread.latestTurn?.completedAt) return false;
  if (thread.latestTurn.state && thread.latestTurn.state !== "completed") return false;
  const completedAt = Date.parse(thread.latestTurn.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!thread.lastVisitedAt) return true;

  const lastVisitedAt = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAt)) return true;
  return completedAt > lastVisitedAt;
}

export function shouldClearThreadSelectionOnMouseDown(target: HTMLElement | null): boolean {
  if (target === null) return true;
  return !target.closest(THREAD_SELECTION_SAFE_SELECTOR);
}

export function resolveSidebarNewThreadEnvMode(input: {
  requestedEnvMode?: SidebarNewThreadEnvMode;
  defaultEnvMode: SidebarNewThreadEnvMode;
}): SidebarNewThreadEnvMode {
  return input.requestedEnvMode ?? input.defaultEnvMode;
}

export function resolveThreadRowClassName(input: {
  isActive: boolean;
  isSelected: boolean;
}): string {
  // Rows are plain at rest; only hover/selected paints an inset control-radius background.
  const baseClassName =
    "h-7 w-full translate-x-0 cursor-pointer justify-start px-2 text-left select-none [font-family:var(--font-row,var(--font-sans))] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

  if (input.isSelected && input.isActive) {
    return cn(
      baseClassName,
      "bg-foreground/12 text-foreground font-medium hover:bg-foreground/14 hover:text-foreground",
    );
  }

  if (input.isSelected) {
    return cn(
      baseClassName,
      "bg-foreground/9 text-foreground hover:bg-foreground/11 hover:text-foreground",
    );
  }

  if (input.isActive) {
    return cn(
      baseClassName,
      "bg-foreground/7 text-foreground font-medium hover:bg-foreground/9 hover:text-foreground",
    );
  }

  return cn(baseClassName, "text-muted-foreground hover:bg-foreground/6 hover:text-foreground");
}

export function resolveThreadStatusPill(input: {
  thread: ThreadStatusInput;
  hasPendingApprovals: boolean;
  hasPendingUserInput: boolean;
}): ThreadStatusPill | null {
  const { hasPendingApprovals, hasPendingUserInput, thread } = input;

  if (hasPendingApprovals) {
    return {
      label: "Pending Approval",
      colorClass: "text-amber-600 dark:text-amber-300/90",
      dotClass: "bg-amber-500 dark:bg-amber-300/90",
      pulse: false,
    };
  }

  if (hasPendingUserInput) {
    return {
      label: "Awaiting Input",
      colorClass: "text-indigo-600 dark:text-indigo-300/90",
      dotClass: "bg-indigo-500 dark:bg-indigo-300/90",
      pulse: false,
    };
  }

  if (thread.session?.status === "running") {
    return {
      label: thread.goal?.status === "active" ? "Goal" : "Working",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
    };
  }

  if (thread.session?.status === "connecting") {
    return {
      label: "Connecting",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
    };
  }

  const hasPlanReadyPrompt =
    !hasPendingUserInput &&
    thread.interactionMode === "plan" &&
    isLatestTurnSettled(thread.latestTurn, thread.session) &&
    hasActionableProposedPlan(
      findLatestProposedPlan(thread.proposedPlans, thread.latestTurn?.turnId ?? null),
    );
  if (hasPlanReadyPrompt) {
    return {
      label: "Plan Ready",
      colorClass: "text-violet-600 dark:text-violet-300/90",
      dotClass: "bg-violet-500 dark:bg-violet-300/90",
      pulse: false,
    };
  }

  if (hasUnseenCompletion(thread)) {
    return {
      label: "Completed",
      colorClass: "text-emerald-600 dark:text-emerald-300/90",
      dotClass: "bg-emerald-500 dark:bg-emerald-300/90",
      pulse: false,
    };
  }

  return null;
}

export function resolveProjectStatusIndicator(
  statuses: ReadonlyArray<ThreadStatusPill | null>,
): ThreadStatusPill | null {
  let highestPriorityStatus: ThreadStatusPill | null = null;

  for (const status of statuses) {
    if (status === null) continue;
    if (
      highestPriorityStatus === null ||
      THREAD_STATUS_PRIORITY[status.label] > THREAD_STATUS_PRIORITY[highestPriorityStatus.label]
    ) {
      highestPriorityStatus = status;
    }
  }

  return highestPriorityStatus;
}

export function getVisibleThreadsForProject(input: {
  threads: readonly Thread[];
  activeThreadId: Thread["id"] | undefined;
  isThreadListExpanded: boolean;
  previewLimit: number;
}): {
  hasHiddenThreads: boolean;
  visibleThreads: Thread[];
} {
  const { activeThreadId, isThreadListExpanded, previewLimit, threads } = input;
  const hasHiddenThreads = threads.length > previewLimit;

  if (!hasHiddenThreads || isThreadListExpanded) {
    return {
      hasHiddenThreads,
      visibleThreads: [...threads],
    };
  }

  const previewThreads = threads.slice(0, previewLimit);
  if (!activeThreadId || previewThreads.some((thread) => thread.id === activeThreadId)) {
    return {
      hasHiddenThreads: true,
      visibleThreads: previewThreads,
    };
  }

  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  if (!activeThread) {
    return {
      hasHiddenThreads: true,
      visibleThreads: previewThreads,
    };
  }

  const visibleThreadIds = new Set([...previewThreads, activeThread].map((thread) => thread.id));

  return {
    hasHiddenThreads: true,
    visibleThreads: threads.filter((thread) => visibleThreadIds.has(thread.id)),
  };
}

function toSortableTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function getLatestUserMessageTimestamp(thread: SidebarThreadSortInput): number {
  let latestUserMessageTimestamp: number | null = null;

  for (const message of thread.messages) {
    if (message.role !== "user") continue;
    const messageTimestamp = toSortableTimestamp(message.createdAt);
    if (messageTimestamp === null) continue;
    latestUserMessageTimestamp =
      latestUserMessageTimestamp === null
        ? messageTimestamp
        : Math.max(latestUserMessageTimestamp, messageTimestamp);
  }

  if (latestUserMessageTimestamp !== null) {
    return latestUserMessageTimestamp;
  }

  return toSortableTimestamp(thread.updatedAt ?? thread.createdAt) ?? Number.NEGATIVE_INFINITY;
}

function getThreadSortTimestamp(
  thread: SidebarThreadSortInput,
  sortOrder: SidebarThreadSortOrder | Exclude<SidebarProjectSortOrder, "manual">,
): number {
  if (sortOrder === "created_at") {
    return toSortableTimestamp(thread.createdAt) ?? Number.NEGATIVE_INFINITY;
  }
  return getLatestUserMessageTimestamp(thread);
}

export function sortThreadsForSidebar<
  T extends Pick<Thread, "id" | "createdAt" | "updatedAt" | "messages">,
>(threads: readonly T[], sortOrder: SidebarThreadSortOrder): T[] {
  return threads.toSorted((left, right) => {
    const rightTimestamp = getThreadSortTimestamp(right, sortOrder);
    const leftTimestamp = getThreadSortTimestamp(left, sortOrder);
    const byTimestamp =
      rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
    if (byTimestamp !== 0) return byTimestamp;
    return right.id.localeCompare(left.id);
  });
}

export function getFallbackThreadIdAfterDelete<
  T extends Pick<Thread, "id" | "projectId" | "createdAt" | "updatedAt" | "messages">,
>(input: {
  threads: readonly T[];
  deletedThreadId: T["id"];
  sortOrder: SidebarThreadSortOrder;
  deletedThreadIds?: ReadonlySet<T["id"]>;
}): T["id"] | null {
  const { deletedThreadId, deletedThreadIds, sortOrder, threads } = input;
  const deletedThread = threads.find((thread) => thread.id === deletedThreadId);
  if (!deletedThread) {
    return null;
  }

  return (
    sortThreadsForSidebar(
      threads.filter(
        (thread) =>
          thread.projectId === deletedThread.projectId &&
          thread.id !== deletedThreadId &&
          !deletedThreadIds?.has(thread.id),
      ),
      sortOrder,
    )[0]?.id ?? null
  );
}

export function getProjectSortTimestamp(
  project: SidebarProject,
  projectThreads: readonly SidebarThreadSortInput[],
  sortOrder: Exclude<SidebarProjectSortOrder, "manual">,
): number {
  if (projectThreads.length > 0) {
    return projectThreads.reduce(
      (latest, thread) => Math.max(latest, getThreadSortTimestamp(thread, sortOrder)),
      Number.NEGATIVE_INFINITY,
    );
  }

  if (sortOrder === "created_at") {
    return toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY;
  }
  return toSortableTimestamp(project.updatedAt ?? project.createdAt) ?? Number.NEGATIVE_INFINITY;
}

export function sortProjectsForSidebar<TProject extends SidebarProject, TThread extends Thread>(
  projects: readonly TProject[],
  threads: readonly TThread[],
  sortOrder: SidebarProjectSortOrder,
): TProject[] {
  if (sortOrder === "manual") {
    return [...projects];
  }

  const threadsByProjectId = new Map<string, TThread[]>();
  for (const thread of threads) {
    const existing = threadsByProjectId.get(thread.projectId) ?? [];
    existing.push(thread);
    threadsByProjectId.set(thread.projectId, existing);
  }

  return [...projects].toSorted((left, right) => {
    const rightTimestamp = getProjectSortTimestamp(
      right,
      threadsByProjectId.get(right.id) ?? [],
      sortOrder,
    );
    const leftTimestamp = getProjectSortTimestamp(
      left,
      threadsByProjectId.get(left.id) ?? [],
      sortOrder,
    );
    const byTimestamp =
      rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
    if (byTimestamp !== 0) return byTimestamp;
    return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
  });
}

/**
 * Pinned projects first, each group keeping its own order. Pins are ignored in manual order,
 * where the user is already deciding exactly where every project goes.
 */
export function pinProjectsFirst<TProject extends { readonly id: string }>(
  projects: readonly TProject[],
  pinnedIds: readonly string[],
): TProject[] {
  if (pinnedIds.length === 0) return [...projects];
  const pinned = new Set(pinnedIds);
  return [
    ...projects.filter((project) => pinned.has(project.id)),
    ...projects.filter((project) => !pinned.has(project.id)),
  ];
}

/** Adds or removes a project from the pinned list without reordering the others. */
export function togglePinnedProject(pinnedIds: readonly string[], projectId: string): string[] {
  return pinnedIds.includes(projectId)
    ? pinnedIds.filter((id) => id !== projectId)
    : [...pinnedIds, projectId];
}

export function normalizeThreadRenameTitle(
  newTitle: string,
  originalTitle: string,
): { status: "empty" } | { status: "unchanged" } | { status: "valid"; title: string } {
  const trimmed = newTitle.trim();
  if (trimmed.length === 0) {
    return { status: "empty" };
  }
  if (trimmed === originalTitle) {
    return { status: "unchanged" };
  }
  return { status: "valid", title: trimmed };
}

type SidebarTreeThread = Pick<
  Thread,
  "id" | "environmentId" | "isSubagent" | "parentThreadId" | "createdAt"
>;

export interface SidebarThreadTree<T extends SidebarTreeThread> {
  /** Threads shown at the top level, in the order given. */
  readonly roots: readonly T[];
  /** Direct sub-threads per parent id, oldest first so they read in plan order. */
  readonly childrenByParent: ReadonlyMap<T["id"], readonly T[]>;
}

const MAX_SIDEBAR_THREAD_DEPTH = 6;

/**
 * Nests delegated sub-threads under the thread that created them. A
 * sub-thread whose parent is not in `threads` (archived, in another project,
 * not loaded yet) stays at the top level so it never disappears.
 */
export function buildSidebarThreadTree<T extends SidebarTreeThread>(
  threads: readonly T[],
): SidebarThreadTree<T> {
  const key = (id: T["id"], environmentId: T["environmentId"]) => `${environmentId ?? ""}:${id}`;
  const present = new Set(threads.map((thread) => key(thread.id, thread.environmentId)));
  const childrenByParent = new Map<T["id"], T[]>();
  const roots: T[] = [];
  for (const thread of threads) {
    const parentId = thread.isSubagent === true ? thread.parentThreadId : null;
    if (
      parentId == null ||
      parentId === thread.id ||
      !present.has(key(parentId as T["id"], thread.environmentId))
    ) {
      roots.push(thread);
      continue;
    }
    const siblings = childrenByParent.get(parentId as T["id"]);
    if (siblings) siblings.push(thread);
    else childrenByParent.set(parentId as T["id"], [thread]);
  }
  // A parent cycle would leave its members unreachable from any root; surface them.
  const reachable = new Set<T["id"]>();
  const walk = (thread: T, depth: number) => {
    if (reachable.has(thread.id) || depth > MAX_SIDEBAR_THREAD_DEPTH) return;
    reachable.add(thread.id);
    for (const child of childrenByParent.get(thread.id) ?? []) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);
  for (const thread of threads) {
    if (!reachable.has(thread.id)) {
      roots.push(thread);
      walk(thread, 0);
    }
  }
  for (const [parentId, children] of childrenByParent) {
    childrenByParent.set(
      parentId,
      children.toSorted((left, right) => {
        const byCreated = left.createdAt.localeCompare(right.createdAt);
        return byCreated !== 0 ? byCreated : left.id.localeCompare(right.id);
      }),
    );
  }
  return { roots, childrenByParent };
}

/** Every descendant of `threadId`, depth-first in display order. */
export function listSidebarDescendants<T extends SidebarTreeThread>(
  tree: SidebarThreadTree<T>,
  threadId: T["id"],
): T[] {
  const out: T[] = [];
  const seen = new Set<T["id"]>([threadId]);
  const visit = (id: T["id"], depth: number) => {
    if (depth > MAX_SIDEBAR_THREAD_DEPTH) return;
    for (const child of tree.childrenByParent.get(id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      visit(child.id, depth + 1);
    }
  };
  visit(threadId, 0);
  return out;
}
