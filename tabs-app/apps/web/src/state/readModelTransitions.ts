import { threadTriageRevision } from "./threadTriageRevision";
import { threadUsageLimit } from "@tabs/client-runtime/state/usage-limit-recovery";
import { threadModelHistory } from "@tabs/client-runtime/state/thread-model-history";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  ProjectId,
  type OrchestrationV2OlderSettledThreadsPage,
  type OrchestrationV2OlderSettledCursor,
  type OrchestrationV2OlderSettledCount,
  type PlanId,
  type ProviderKind,
  ThreadId,
  TurnId,
  type OrchestrationReadModel,
  type OrchestrationSessionStatus,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ShellThreadStatus,
  isListedThreadLineage,
} from "@tabs/contracts";
import { resolveModelSlugForProvider } from "@tabs/shared/model";
import { supersededAssistantReplies } from "@tabs/shared/orchestrationV2Timeline";
import { legacySocketOrigin } from "../connection/legacySocket";
import { formatSavedThreadTitle } from "../truncateTitle";
import { type ChatMessage, type Project, type Thread, type QueuedRunItem } from "../types";
import {
  activitiesFromTurnItems,
  liveApprovalActivities,
  mergeTurnItemActivities,
} from "./turnItemActivities";

function toIsoDate(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === "string") return val;
  if (val instanceof Date) return val.toISOString();
  if (DateTime.isDateTime(val)) return DateTime.formatIso(val);
  if (typeof (val as any).toISOString === "function") return (val as any).toISOString();
  return String(val);
}

// ── State ────────────────────────────────────────────────────────────

export interface OlderSettledPagingState {
  generation: number;
  before: string;
  counts: ReadonlyArray<OrchestrationV2OlderSettledCount>;
  countRevision: number;
  countsRevision: number;
  changes: Readonly<Record<string, number>>;
  pages: Readonly<
    Record<
      string,
      { cursor: OrchestrationV2OlderSettledCursor | null; loading: boolean; error: string | null }
    >
  >;
}

export interface EnvironmentSnapshotMeta {
  olderSettled?: OlderSettledPagingState | undefined;
  snapshotSequence: number;
  updatedAt: string;
  initialized: boolean;
}

const SavedProjectLayout = Schema.Array(
  Schema.Struct({ environmentId: EnvironmentId, id: ProjectId, expanded: Schema.Boolean }),
);

interface OfflineProjectPosition {
  index: number;
  environmentId: EnvironmentId;
  id: ProjectId;
  expanded: boolean;
}

export interface AppState {
  projects: Project[];
  threads: Thread[];
  threadsHydrated: boolean;
  environmentSnapshots?: Record<string, EnvironmentSnapshotMeta> | undefined;
  /** Layout only. Offline projects have no live rows, paths or conversation data. */
  offlineProjectPositions?: readonly OfflineProjectPosition[] | undefined;
}

const PERSISTED_STATE_KEY = "tabs:renderer-state:v9";
const LEGACY_PERSISTED_STATE_KEYS = [
  "tabs:renderer-state:v8",
  "tabs:renderer-state:v7",
  "tabs:renderer-state:v6",
  "tabs:renderer-state:v5",
  "tabs:renderer-state:v4",
  "tabs:renderer-state:v3",
  "codething:renderer-state:v4",
  "codething:renderer-state:v3",
  "codething:renderer-state:v2",
  "codething:renderer-state:v1",
] as const;

const initialState: AppState = {
  projects: [],
  threads: [],
  threadsHydrated: false,
};
const persistedExpandedProjectKeys = new Set<string>();
const persistedProjectOrder = new Map<string, number>();

function persistedProjectKey(environmentId: EnvironmentId | undefined, cwd: string): string {
  return JSON.stringify([environmentId ?? "legacy", cwd]);
}

function persistedProjectIndex(project: Pick<Project, "environmentId" | "cwd">) {
  return (
    persistedProjectOrder.get(persistedProjectKey(project.environmentId, project.cwd)) ??
    persistedProjectOrder.get(project.cwd)
  );
}

function initialProjectExpansion(environmentId: EnvironmentId | undefined, cwd: string): boolean {
  const scoped = persistedProjectKey(environmentId, cwd);
  if (persistedProjectOrder.has(scoped)) return persistedExpandedProjectKeys.has(scoped);
  if (persistedProjectOrder.has(cwd)) return persistedExpandedProjectKeys.has(cwd);
  return true;
}

// ── Persist helpers ──────────────────────────────────────────────────

export function readPersistedAppState(): AppState {
  if (typeof window === "undefined") return initialState;
  persistedExpandedProjectKeys.clear();
  persistedProjectOrder.clear();
  try {
    const raw =
      window.localStorage.getItem(PERSISTED_STATE_KEY) ??
      window.localStorage.getItem("tabs:renderer-state:v8");
    if (!raw) return initialState;
    const parsed = JSON.parse(raw) as {
      projectLayout?: unknown;
      expandedProjectCwds?: string[];
      projectOrderCwds?: string[];
      expandedProjectKeys?: string[];
      projectOrderKeys?: string[];
    };
    if (Schema.is(SavedProjectLayout)(parsed.projectLayout)) {
      const positions = parsed.projectLayout.map(({ environmentId, id, expanded }, index) => ({
        environmentId,
        id,
        expanded,
        index,
      }));
      return positions.length
        ? { ...initialState, offlineProjectPositions: positions }
        : initialState;
    }
    // Older layouts were keyed by directory. Resolve them as machines first connect.
    for (const key of parsed.expandedProjectKeys ?? parsed.expandedProjectCwds ?? []) {
      if (typeof key === "string" && key.length > 0) {
        persistedExpandedProjectKeys.add(key);
      }
    }
    for (const key of parsed.projectOrderKeys ?? parsed.projectOrderCwds ?? []) {
      if (typeof key === "string" && key.length > 0 && !persistedProjectOrder.has(key)) {
        persistedProjectOrder.set(key, persistedProjectOrder.size);
      }
    }
    return { ...initialState };
  } catch {
    return initialState;
  }
}

let legacyKeysCleanedUp = false;

function* projectLayoutRows(state: AppState) {
  const positions = state.offlineProjectPositions ?? [];
  let liveIndex = 0;
  let offlineIndex = 0;
  while (liveIndex < state.projects.length || offlineIndex < positions.length) {
    const position = positions[offlineIndex];
    const fromOffline =
      position &&
      (position.index <= liveIndex + offlineIndex || liveIndex >= state.projects.length);
    yield fromOffline ? positions[offlineIndex++]! : state.projects[liveIndex++]!;
  }
}

export function persistAppState(state: AppState): void {
  if (typeof window === "undefined") return;
  try {
    // Keep slots for machines still connecting. A local snapshot may arrive and
    // be persisted several times before another machine comes back online.
    const scoped = state.projects.every((project) => project.environmentId !== undefined);
    window.localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify(
        scoped
          ? {
              projectLayout: Array.from(
                projectLayoutRows(state),
                ({ environmentId, id, expanded }) => ({
                  environmentId,
                  id,
                  expanded,
                }),
              ),
            }
          : {
              expandedProjectKeys: state.projects
                .filter((project) => project.expanded)
                .map((project) => persistedProjectKey(project.environmentId, project.cwd)),
              projectOrderKeys: state.projects.map((project) =>
                persistedProjectKey(project.environmentId, project.cwd),
              ),
            },
      ),
    );
    if (!legacyKeysCleanedUp) {
      legacyKeysCleanedUp = true;
      for (const legacyKey of LEGACY_PERSISTED_STATE_KEYS) {
        window.localStorage.removeItem(legacyKey);
      }
    }
  } catch {
    // Ignore quota/storage errors to avoid breaking chat UX.
  }
}

// ── Pure helpers ──────────────────────────────────────────────────────

function updateThread(
  threads: Thread[],
  threadId: ThreadId,
  updater: (t: Thread) => Thread,
  environmentId?: EnvironmentId,
): Thread[] {
  let changed = false;
  const next = threads.map((t) => {
    if (t.id !== threadId || (environmentId !== undefined && t.environmentId !== environmentId)) {
      return t;
    }
    const updated = updater(t);
    if (updated !== t) changed = true;
    return updated;
  });
  return changed ? next : threads;
}

function mapProjectsFromReadModel(
  incoming: OrchestrationReadModel["projects"],
  previous: Project[],
  environmentId?: EnvironmentId,
): Project[] {
  const previousById = new Map(previous.map((project) => [project.id, project] as const));
  const previousByCwd = new Map(previous.map((project) => [project.cwd, project] as const));
  const previousOrderById = new Map(previous.map((project, index) => [project.id, index] as const));
  const previousOrderByCwd = new Map(
    previous.map((project, index) => [project.cwd, index] as const),
  );
  const usePersistedOrder = previous.length === 0;

  const mappedProjects = incoming.map((project) => {
    const existing = previousById.get(project.id) ?? previousByCwd.get(project.workspaceRoot);
    return {
      id: project.id,
      environmentId: environmentId ?? existing?.environmentId,
      name: project.title,
      cwd: project.workspaceRoot,
      repositoryIdentity:
        project.repositoryIdentity === undefined
          ? existing?.repositoryIdentity
          : project.repositoryIdentity,
      defaultModelSelection:
        existing?.defaultModelSelection ??
        (project.defaultModelSelection
          ? {
              ...project.defaultModelSelection,
              model: resolveModelSlugForProvider(
                project.defaultModelSelection.instanceId,
                project.defaultModelSelection.model,
              ),
            }
          : null),
      defaultThreadEnvMode: project.defaultThreadEnvMode ?? existing?.defaultThreadEnvMode ?? null,
      faviconPath: project.faviconPath ?? existing?.faviconPath ?? null,
      projectIcon: project.projectIcon ?? existing?.projectIcon ?? null,
      expanded: existing?.expanded ?? initialProjectExpansion(environmentId, project.workspaceRoot),
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      scripts: project.scripts.map((script) => ({ ...script })),
    } satisfies Project;
  });

  return mappedProjects
    .map((project, incomingIndex) => {
      const previousIndex =
        previousOrderById.get(project.id) ?? previousOrderByCwd.get(project.cwd);
      const persistedIndex = usePersistedOrder ? persistedProjectIndex(project) : undefined;
      const orderIndex =
        previousIndex ??
        persistedIndex ??
        (usePersistedOrder ? persistedProjectOrder.size : previous.length) + incomingIndex;
      return { project, incomingIndex, orderIndex };
    })
    .toSorted((a, b) => {
      const byOrder = a.orderIndex - b.orderIndex;
      if (byOrder !== 0) return byOrder;
      return a.incomingIndex - b.incomingIndex;
    })
    .map((entry) => entry.project);
}

function toLegacySessionStatus(
  status: OrchestrationSessionStatus,
): "connecting" | "ready" | "running" | "error" | "closed" {
  switch (status) {
    case "starting":
      return "connecting";
    case "running":
      return "running";
    case "error":
      return "error";
    case "ready":
    case "interrupted":
      return "ready";
    case "idle":
    case "stopped":
      return "closed";
  }
}

function toLegacySessionStatusFromV2(
  status: OrchestrationV2ShellThreadStatus,
): "connecting" | "ready" | "running" | "error" | "closed" {
  switch (status) {
    case "preparing":
    case "starting":
    case "queued":
      return "connecting";
    case "running":
    case "waiting":
      return "running";
    case "failed":
      return "error";
    case "interrupted":
      return "ready";
    case "completed":
    case "cancelled":
    case "rolled_back":
    case "idle":
      return "closed";
  }
}

function toLegacyOrchestrationStatusFromV2(
  status: OrchestrationV2ShellThreadStatus,
): OrchestrationSessionStatus {
  switch (status) {
    case "preparing":
    case "starting":
    case "queued":
      return "starting";
    case "running":
    case "waiting":
      return "running";
    case "failed":
      return "error";
    case "interrupted":
      return "interrupted";
    case "completed":
    case "cancelled":
    case "rolled_back":
    case "idle":
      return "idle";
  }
}

function toLegacyProvider(providerName: string | null): ProviderKind {
  // Preserve the actual driver slug (codex, claudeAgent, cursor, grok, opencode,
  // …). Typed as the closed `ProviderKind` for legacy callers, but the runtime
  // value carries the real provider so the composer routes/locks correctly.
  return (providerName ?? "codex") as ProviderKind;
}

function resolveWsHttpOrigin(environmentId?: EnvironmentId): string | null {
  if (typeof window === "undefined") return "";
  const directOrigin = legacySocketOrigin(environmentId);
  if (directOrigin !== undefined) return directOrigin;
  const bridgeWsUrl = window.desktopBridge?.getWsUrl?.();
  const envWsUrl = import.meta.env.VITE_WS_URL as string | undefined;
  const wsCandidate =
    typeof bridgeWsUrl === "string" && bridgeWsUrl.length > 0
      ? bridgeWsUrl
      : typeof envWsUrl === "string" && envWsUrl.length > 0
        ? envWsUrl
        : null;
  if (!wsCandidate) return window.location.origin;
  try {
    const wsUrl = new URL(wsCandidate);
    const protocol =
      wsUrl.protocol === "wss:" ? "https:" : wsUrl.protocol === "ws:" ? "http:" : wsUrl.protocol;
    return `${protocol}//${wsUrl.host}`;
  } catch {
    return window.location.origin;
  }
}

function attachmentPreview(attachmentId: string, environmentId?: EnvironmentId) {
  const origin = resolveWsHttpOrigin(environmentId);
  return origin === null
    ? {}
    : { previewUrl: `${origin}/attachments/${encodeURIComponent(attachmentId)}` };
}

// ── Pure state transition functions ────────────────────────────────────

// A shell snapshot replaces only its owner's projects. Keep the positions of other
// machines in the list, including machines which are still waiting to reconnect.
function mergeEnvironmentProjects(
  state: AppState,
  environmentId: EnvironmentId | undefined,
  incoming: Project[] | null,
): Pick<AppState, "projects" | "offlineProjectPositions"> {
  if (!environmentId) return { projects: incoming ?? [], offlineProjectPositions: undefined };
  const projects: Project[] = [];
  const positions = state.offlineProjectPositions ?? [];
  // First snapshots arrive in arbitrary order. Insert this owner's sorted rows
  // around the rows already on screen without reordering any of those rows.
  if (
    incoming &&
    persistedProjectOrder.size &&
    state.projects.length &&
    !positions.length &&
    !state.environmentSnapshots?.[environmentId]?.initialized &&
    !state.projects.some((project) => project.environmentId === environmentId)
  ) {
    let next = 0;
    for (const project of state.projects) {
      const rank = persistedProjectIndex(project) ?? Infinity;
      while (
        next < incoming.length &&
        (persistedProjectIndex(incoming[next]!) ?? Infinity) < rank
      ) {
        projects.push(incoming[next++]!);
      }
      projects.push(project);
    }
    return { projects: [...projects, ...incoming.slice(next)] };
  }
  const pending = new Map(incoming?.map((project) => [project.id, project]));
  const offline: OfflineProjectPosition[] = [];
  for (const row of projectLayoutRows(state)) {
    if (row.environmentId === environmentId && incoming !== null) {
      const replacement = pending.get(row.id);
      if (replacement) {
        projects.push({ ...replacement, expanded: row.expanded });
        pending.delete(row.id);
      }
    } else if ("index" in row || row.environmentId === environmentId) {
      offline.push({
        index: projects.length + offline.length,
        id: row.id,
        environmentId: "index" in row ? row.environmentId : environmentId,
        expanded: row.expanded,
      });
    } else {
      projects.push(row);
    }
  }
  return {
    projects: [...projects, ...pending.values()],
    offlineProjectPositions: offline.length ? offline : undefined,
  };
}

export function removeEnvironmentReadModel(
  state: AppState,
  environmentId: EnvironmentId,
  layout: "retain" | "forget" = "retain",
): AppState {
  const environmentSnapshots = { ...state.environmentSnapshots };
  delete environmentSnapshots[environmentId];
  return {
    ...state,
    ...mergeEnvironmentProjects(state, environmentId, layout === "forget" ? [] : null),
    threads: state.threads.filter((thread) => thread.environmentId !== environmentId),
    environmentSnapshots,
  };
}

export function syncServerReadModel(
  state: AppState,
  readModel: OrchestrationReadModel,
  environmentId?: EnvironmentId,
): AppState {
  const previousProjects = environmentId
    ? state.projects.filter((project) => project.environmentId === environmentId)
    : state.projects;
  const previousThreads = environmentId
    ? state.threads.filter((thread) => thread.environmentId === environmentId)
    : state.threads;
  const environmentProjects = mapProjectsFromReadModel(
    readModel.projects.filter((project) => project.deletedAt === null),
    previousProjects,
    environmentId,
  );
  const existingThreadById = new Map(previousThreads.map((thread) => [thread.id, thread] as const));
  const environmentThreads = readModel.threads
    .filter((thread) => thread.deletedAt === null)
    .map((thread) => {
      const existing = existingThreadById.get(thread.id);
      return {
        id: thread.id,
        environmentId: environmentId ?? existing?.environmentId,
        codexThreadId: null,
        projectId: thread.projectId,
        title: formatSavedThreadTitle(thread.title),
        modelSelection: {
          ...thread.modelSelection,
          model: resolveModelSlugForProvider(
            thread.modelSelection.instanceId,
            thread.modelSelection.model,
          ),
        },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        session: thread.session
          ? {
              provider: toLegacyProvider(thread.session.providerName),
              status: toLegacySessionStatus(thread.session.status),
              orchestrationStatus: thread.session.status,
              activeTurnId: thread.session.activeTurnId ?? undefined,
              createdAt: thread.session.updatedAt,
              updatedAt: thread.session.updatedAt,
              ...(thread.session.lastError ? { lastError: thread.session.lastError } : {}),
            }
          : null,
        messages: thread.messages.map((message) => {
          const attachments = message.attachments?.map((attachment) =>
            attachment.type === "image"
              ? {
                  ...attachment,
                  type: "image" as const,
                  ...attachmentPreview(attachment.id, environmentId),
                }
              : {
                  ...attachment,
                  type: "file" as const,
                },
          );
          const normalizedMessage: ChatMessage = {
            id: message.id,
            role: message.role,
            text: message.text,
            createdAt: message.createdAt,
            streaming: message.streaming,
            ...(message.streaming ? {} : { completedAt: message.updatedAt }),
            ...(attachments && attachments.length > 0 ? { attachments } : {}),
          };
          return normalizedMessage;
        }),
        proposedPlans: thread.proposedPlans.map((proposedPlan) => ({
          id: proposedPlan.id,
          turnId: proposedPlan.turnId,
          planMarkdown: proposedPlan.planMarkdown,
          implementedAt: proposedPlan.implementedAt,
          implementationThreadId: proposedPlan.implementationThreadId,
          createdAt: proposedPlan.createdAt,
          updatedAt: proposedPlan.updatedAt,
        })),
        error: thread.session?.lastError ?? null,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        latestTurn: thread.latestTurn,
        lastVisitedAt: existing?.lastVisitedAt ?? thread.updatedAt,
        archivedAt: thread.archivedAt,
        settledOverride: thread.settledOverride,
        settledAt: thread.settledAt,
        unsettledAt: thread.unsettledAt ?? null,
        snoozedUntil: thread.snoozedUntil ?? null,
        snoozedAt: thread.snoozedAt ?? null,
        pinnedAt: thread.pinnedAt ?? null,
        pinOrderKey: thread.pinOrderKey ?? null,
        linkedPullRequest: thread.linkedPullRequest ?? null,
        linkedIssue: thread.linkedIssue ?? null,
        ...(thread.issueLinks === undefined ? {} : { issueLinks: thread.issueLinks }),
        pullRequests: thread.pullRequests ? thread.pullRequests.map((link) => ({ ...link })) : [],
        titleRegeneration: thread.titleRegeneration ?? null,
        branch: thread.branch,
        worktreePath: thread.worktreePath,
        turnDiffSummaries: thread.checkpoints.map((checkpoint) => ({
          turnId: checkpoint.turnId,
          completedAt: checkpoint.completedAt,
          status: checkpoint.status,
          assistantMessageId: checkpoint.assistantMessageId ?? undefined,
          checkpointTurnCount: checkpoint.checkpointTurnCount,
          checkpointRef: checkpoint.checkpointRef,
          files: checkpoint.files.map((file) => ({ ...file })),
        })),
        activities: thread.activities.map((activity) => ({ ...activity })),
      };
    });
  const threads = environmentId
    ? [
        ...state.threads.filter((thread) => thread.environmentId !== environmentId),
        ...environmentThreads,
      ]
    : environmentThreads;
  return {
    ...state,
    ...mergeEnvironmentProjects(state, environmentId, environmentProjects),
    threads,
    threadsHydrated: true,
  };
}

export function markThreadVisited(
  state: AppState,
  threadId: ThreadId,
  visitedAt?: string,
  environmentId?: EnvironmentId,
): AppState {
  const at = visitedAt ?? new Date().toISOString();
  const visitedAtMs = Date.parse(at);
  const threads = updateThread(
    state.threads,
    threadId,
    (thread) => {
      const previousVisitedAtMs = thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : NaN;
      if (
        Number.isFinite(previousVisitedAtMs) &&
        Number.isFinite(visitedAtMs) &&
        previousVisitedAtMs >= visitedAtMs
      ) {
        return thread;
      }
      return { ...thread, lastVisitedAt: at };
    },
    environmentId,
  );
  return threads === state.threads ? state : { ...state, threads };
}

export function markThreadUnread(
  state: AppState,
  threadId: ThreadId,
  environmentId?: EnvironmentId,
): AppState {
  const threads = updateThread(
    state.threads,
    threadId,
    (thread) => {
      if (!thread.latestTurn?.completedAt) return thread;
      const latestTurnCompletedAtMs = Date.parse(thread.latestTurn.completedAt);
      if (Number.isNaN(latestTurnCompletedAtMs)) return thread;
      const unreadVisitedAt = new Date(latestTurnCompletedAtMs - 1).toISOString();
      if (thread.lastVisitedAt === unreadVisitedAt) return thread;
      return { ...thread, lastVisitedAt: unreadVisitedAt };
    },
    environmentId,
  );
  return threads === state.threads ? state : { ...state, threads };
}

export function toggleProject(
  state: AppState,
  projectId: Project["id"],
  environmentId?: EnvironmentId,
): AppState {
  return {
    ...state,
    projects: state.projects.map((p) =>
      p.id === projectId && (environmentId === undefined || p.environmentId === environmentId)
        ? { ...p, expanded: !p.expanded }
        : p,
    ),
  };
}

export function setProjectExpanded(
  state: AppState,
  projectId: Project["id"],
  expanded: boolean,
  environmentId?: EnvironmentId,
): AppState {
  let changed = false;
  const projects = state.projects.map((p) => {
    if (
      p.id !== projectId ||
      (environmentId !== undefined && p.environmentId !== environmentId) ||
      p.expanded === expanded
    )
      return p;
    changed = true;
    return { ...p, expanded };
  });
  return changed ? { ...state, projects } : state;
}

export function reorderProjects(
  state: AppState,
  draggedProjectId: Project["id"],
  targetProjectId: Project["id"],
  draggedEnvironmentId?: EnvironmentId,
  targetEnvironmentId?: EnvironmentId,
): AppState {
  if (
    draggedProjectId === targetProjectId &&
    (draggedEnvironmentId === undefined || draggedEnvironmentId === targetEnvironmentId)
  )
    return state;
  const draggedIndex = state.projects.findIndex(
    (project) =>
      project.id === draggedProjectId &&
      (draggedEnvironmentId === undefined || project.environmentId === draggedEnvironmentId),
  );
  const targetIndex = state.projects.findIndex(
    (project) =>
      project.id === targetProjectId &&
      (targetEnvironmentId === undefined || project.environmentId === targetEnvironmentId),
  );
  if (draggedIndex < 0 || targetIndex < 0) return state;
  const projects = [...state.projects];
  const [draggedProject] = projects.splice(draggedIndex, 1);
  if (!draggedProject) return state;
  projects.splice(targetIndex, 0, draggedProject);
  return { ...state, projects };
}

export function setError(
  state: AppState,
  threadId: ThreadId,
  error: string | null,
  environmentId?: EnvironmentId,
): AppState {
  const threads = updateThread(
    state.threads,
    threadId,
    (t) => {
      if (t.error === error) return t;
      return { ...t, error };
    },
    environmentId,
  );
  return threads === state.threads ? state : { ...state, threads };
}

export function setThreadBranch(
  state: AppState,
  threadId: ThreadId,
  branch: string | null,
  worktreePath: string | null,
  environmentId?: EnvironmentId,
): AppState {
  const threads = updateThread(
    state.threads,
    threadId,
    (t) => {
      if (t.branch === branch && t.worktreePath === worktreePath) return t;
      const cwdChanged = t.worktreePath !== worktreePath;
      return {
        ...t,
        branch,
        worktreePath,
        ...(cwdChanged ? { session: null } : {}),
      };
    },
    environmentId,
  );
  return threads === state.threads ? state : { ...state, threads };
}

function mapProjectsFromV2Shells(
  incoming: ReadonlyArray<OrchestrationProjectShell>,
  previous: Project[],
  environmentId?: EnvironmentId,
): Project[] {
  const previousById = new Map(previous.map((project) => [project.id, project] as const));
  const previousByCwd = new Map(previous.map((project) => [project.cwd, project] as const));
  const previousOrderById = new Map(previous.map((project, index) => [project.id, index] as const));
  const previousOrderByCwd = new Map(
    previous.map((project, index) => [project.cwd, index] as const),
  );
  const usePersistedOrder = previous.length === 0;

  const mappedProjects = incoming.map((project) => {
    const existing = previousById.get(project.id) ?? previousByCwd.get(project.workspaceRoot);
    return {
      id: project.id,
      environmentId: environmentId ?? existing?.environmentId,
      name: project.title,
      title: project.title,
      cwd: project.workspaceRoot,
      repositoryIdentity:
        project.repositoryIdentity === undefined
          ? existing?.repositoryIdentity
          : project.repositoryIdentity,
      defaultModelSelection:
        existing?.defaultModelSelection ??
        (project.defaultModelSelection
          ? {
              ...project.defaultModelSelection,
              model: resolveModelSlugForProvider(
                project.defaultModelSelection.instanceId,
                project.defaultModelSelection.model,
              ),
            }
          : null),
      defaultThreadEnvMode: project.defaultThreadEnvMode ?? existing?.defaultThreadEnvMode ?? null,
      faviconPath: project.faviconPath ?? existing?.faviconPath ?? null,
      projectIcon: project.projectIcon ?? existing?.projectIcon ?? null,
      expanded: existing?.expanded ?? initialProjectExpansion(environmentId, project.workspaceRoot),
      createdAt: toIsoDate(project.createdAt),
      updatedAt: toIsoDate(project.updatedAt),
      scripts: project.scripts.map((script) => ({ ...script })),
    } satisfies Project;
  });

  return mappedProjects
    .map((project, incomingIndex) => {
      const previousIndex =
        previousOrderById.get(project.id) ?? previousOrderByCwd.get(project.cwd);
      const persistedIndex = usePersistedOrder ? persistedProjectIndex(project) : undefined;
      const orderIndex =
        previousIndex ??
        persistedIndex ??
        (usePersistedOrder ? persistedProjectOrder.size : previous.length) + incomingIndex;
      return { project, incomingIndex, orderIndex };
    })
    .toSorted((a, b) => {
      const byOrder = a.orderIndex - b.orderIndex;
      if (byOrder !== 0) return byOrder;
      return a.incomingIndex - b.incomingIndex;
    })
    .map((entry) => entry.project);
}

type ChatAttachmentInput = {
  readonly type: string;
  readonly id: string;
} & Record<string, unknown>;

function mapChatAttachments(
  attachments: ReadonlyArray<ChatAttachmentInput> | undefined,
  environmentId?: EnvironmentId,
): ChatMessage["attachments"] {
  return attachments?.map((attachment) =>
    attachment.type === "image"
      ? {
          ...attachment,
          type: "image" as const,
          ...attachmentPreview(attachment.id, environmentId),
        }
      : {
          ...attachment,
          type: "file" as const,
        },
  ) as ChatMessage["attachments"];
}

type AssistantTurnItem = Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>;

function messageTurnItemMetadata(
  row: OrchestrationV2ProjectedTurnItem | undefined,
  liveReplies?: ReturnType<typeof supersededAssistantReplies>,
  canForkResponse?: (item: AssistantTurnItem) => boolean,
): Pick<ChatMessage, "inputIntent" | "assistantPhase" | "supersededReply" | "forkSource"> {
  if (row === undefined) return {};
  const { item } = row;
  if (item.type === "user_message" && item.inputIntent !== undefined) {
    return { inputIntent: item.inputIntent };
  }
  if (item.type === "assistant_message") {
    // A bounded page can omit later output. An explicit rejection from the
    // server takes precedence over an inference from the loaded rows.
    const supersededReply =
      row.supersededReply === false ? false : (liveReplies?.get(item.id) ?? row.supersededReply);
    return {
      ...(item.phase === undefined ? {} : { assistantPhase: item.phase }),
      ...(supersededReply === undefined ? {} : { supersededReply }),
      ...(row.visibility !== "synthetic" &&
      item.status === "completed" &&
      !item.streaming &&
      !supersededReply &&
      item.runId !== null &&
      (canForkResponse?.(item) ?? true)
        ? { forkSource: { threadId: row.sourceThreadId, runId: item.runId } }
        : {}),
    };
  }
  return {};
}

/**
 * The conversation a fork carries over from its source thread, as chat messages in order.
 * Only inherited user and assistant turn items count; the fork's own messages come from the
 * projection's messages and are skipped here by id.
 */
export function inheritedConversationMessages(
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  ownMessageIds: ReadonlySet<string>,
  canForkResponse?: (item: AssistantTurnItem) => boolean,
  environmentId?: EnvironmentId,
  modelHistory?: ReturnType<typeof threadModelHistory>,
): ChatMessage[] {
  const out: ChatMessage[] = [];
  const seen = new Set<string>();
  for (const row of visibleTurnItems) {
    if (row.visibility !== "inherited") continue;
    const item = row.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    if (ownMessageIds.has(item.messageId) || seen.has(item.messageId)) continue;
    seen.add(item.messageId);
    const streaming = item.type === "assistant_message" ? item.streaming : false;
    const attachments = mapChatAttachments(
      item.attachments as ReadonlyArray<ChatAttachmentInput> | undefined,
      environmentId,
    );
    out.push({
      id: item.messageId,
      role: item.type === "user_message" ? "user" : "assistant",
      text: item.text,
      ...messageTurnItemMetadata(row, undefined, canForkResponse),
      ...(modelHistory?.get(item.messageId) ?? {
        ...(row.sourceModelSelection ? { modelSelection: row.sourceModelSelection } : {}),
        ...(item.type === "user_message" && item.modelSwitch
          ? { modelSwitch: item.modelSwitch }
          : {}),
      }),
      ...(item.type === "user_message" && item.freshContext ? { freshContext: true } : {}),
      createdAt: toIsoDate(item.startedAt ?? item.updatedAt),
      streaming,
      ...(streaming ? {} : { completedAt: toIsoDate(item.completedAt ?? item.updatedAt) }),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    } as ChatMessage);
  }
  return out;
}

function mapProposedPlans(
  projection: OrchestrationV2ThreadProjection,
  createdAt: string,
  updatedAt: string,
): Thread["proposedPlans"] {
  const visiblePlans = new Map<
    PlanId,
    Extract<OrchestrationV2TurnItem, { type: "proposed_plan" }>
  >();
  for (const { item } of projection.visibleTurnItems ?? []) {
    if (item.type === "proposed_plan") visiblePlans.set(item.planId, item);
  }

  const plans: Thread["proposedPlans"] = [];
  for (const artifact of projection.plans) {
    const item = visiblePlans.get(artifact.id);
    visiblePlans.delete(artifact.id);
    if (artifact.detailInTurnItem && artifact.kind === "proposed_plan" && !item) continue;
    const legacy = artifact as typeof artifact & {
      implementedAt?: unknown;
      implementationThreadId?: ThreadId | null;
      createdAt?: unknown;
      updatedAt?: unknown;
    };
    plans.push({
      id: artifact.id,
      turnId: null,
      planMarkdown:
        artifact.kind === "proposed_plan"
          ? (item?.markdown ?? artifact.markdown)
          : (artifact.explanation ?? ""),
      implementedAt: legacy.implementedAt ? toIsoDate(legacy.implementedAt) : null,
      implementationThreadId: legacy.implementationThreadId ?? null,
      createdAt: toIsoDate(legacy.createdAt ?? item?.startedAt ?? item?.updatedAt ?? createdAt),
      updatedAt: toIsoDate(legacy.updatedAt ?? item?.updatedAt ?? updatedAt),
    });
  }

  // Inherited plans and older pages can carry their full text only as a visible turn item.
  for (const item of visiblePlans.values()) {
    plans.push({
      id: item.planId,
      historyOnly: true,
      turnId: null,
      planMarkdown: item.markdown,
      implementedAt: null,
      implementationThreadId: null,
      createdAt: toIsoDate(item.startedAt ?? item.updatedAt),
      updatedAt: toIsoDate(item.updatedAt),
    });
  }
  return plans;
}

function mapThreadFromV2Shell(
  shell: OrchestrationV2ThreadShell,
  existing?: Thread,
  environmentId?: EnvironmentId,
): Thread {
  const createdAtIso = toIsoDate(shell.createdAt);
  const updatedAtIso = toIsoDate(shell.updatedAt);
  return {
    id: shell.id,
    isSubagent: shell.lineage.relationshipToParent === "subagent",
    isSideChat: shell.lineage.sideChat === true,
    isTeammate: shell.lineage.teammate === true,
    parentThreadId: shell.lineage.parentThreadId ?? null,
    environmentId: environmentId ?? existing?.environmentId,
    codexThreadId: null,
    projectId: shell.projectId,
    title: formatSavedThreadTitle(shell.title),
    tags: shell.tags ?? [],
    delegatedFrom:
      shell.delegatedFrom === undefined ? existing?.delegatedFrom : shell.delegatedFrom,
    modelSelection: {
      ...shell.modelSelection,
      model: resolveModelSlugForProvider(
        shell.modelSelection.instanceId,
        shell.modelSelection.model,
      ),
    },
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    session: {
      provider: toLegacyProvider(shell.providerInstanceId),
      status: toLegacySessionStatusFromV2(shell.status),
      orchestrationStatus: toLegacyOrchestrationStatusFromV2(shell.status),
      activeTurnId: undefined,
      createdAt: updatedAtIso,
      updatedAt: updatedAtIso,
      ...(shell.lastError ? { lastError: shell.lastError } : {}),
    },
    messages: existing?.messages ?? [],
    visibleItemCount: shell.visibleItemCount,
    triageRevision: threadTriageRevision(shell),
    proposedPlans: existing?.proposedPlans ?? [],
    error: shell.lastError ?? null,
    usageLimit: threadUsageLimit(shell),
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
    autoSettleDisabledAt: shell.autoSettleDisabledAt ? toIsoDate(shell.autoSettleDisabledAt) : null,
    sidebarWork: {
      pendingRequest: shell.pendingRuntimeRequest
        ? {
            approval: shell.pendingRuntimeRequest.kind !== "user_input",
            createdAt: toIsoDate(shell.pendingRuntimeRequest.createdAt),
          }
        : null,
      failed: shell.status === "failed",
      running:
        shell.activityRunStatus != null ||
        (shell.pendingBackgroundTasks?.length ?? 0) > 0 ||
        shell.status === "preparing" ||
        shell.status === "starting" ||
        shell.status === "running" ||
        shell.status === "waiting",
      needsAttention:
        shell.pendingRuntimeRequest !== null ||
        shell.status === "failed" ||
        shell.status === "interrupted" ||
        (shell.interactionMode === "plan" &&
          shell.hasActionableProposedPlan &&
          shell.activityRunStatus == null),
      lastSentAt: shell.latestUserAuthoredMessageAt
        ? toIsoDate(shell.latestUserAuthoredMessageAt)
        : shell.latestRunRequestedAt
          ? toIsoDate(shell.latestRunRequestedAt)
          : null,
      lastCompletedAt: shell.latestRunCompletedAt ? toIsoDate(shell.latestRunCompletedAt) : null,
    },
    latestTurn: existing?.latestTurn ?? null,
    pendingBackgroundTasks: shell.pendingBackgroundTasks,
    lastVisitedAt: existing?.lastVisitedAt ?? updatedAtIso,
    archivedAt: shell.archivedAt ? toIsoDate(shell.archivedAt) : null,
    settledOverride: shell.settledOverride ?? null,
    settledAt: shell.settledAt ? toIsoDate(shell.settledAt) : null,
    unsettledAt: shell.unsettledAt ? toIsoDate(shell.unsettledAt) : null,
    snoozedUntil: shell.snoozedUntil ? toIsoDate(shell.snoozedUntil) : null,
    snoozedAt: shell.snoozedAt ? toIsoDate(shell.snoozedAt) : null,
    pinnedAt: shell.pinnedAt ? toIsoDate(shell.pinnedAt) : null,
    pinOrderKey: shell.pinOrderKey ?? null,
    activeOrderKey: shell.activeOrderKey ?? null,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    linkedIssue: shell.linkedIssue ?? null,
    ...(shell.issueLinks === undefined ? {} : { issueLinks: shell.issueLinks }),
    ...(shell.handoff === undefined ? {} : { handoff: shell.handoff }),
    ...(shell.linkOrigin === undefined ? {} : { linkOrigin: shell.linkOrigin }),
    pullRequests: shell.pullRequests ? shell.pullRequests.map((link) => ({ ...link })) : [],
    titleRegeneration: existing?.titleRegeneration ?? null,
    branch: shell.branch ?? null,
    worktreePath: shell.worktreePath ?? null,
    turnDiffSummaries: existing?.turnDiffSummaries ?? [],
    activities: existing?.activities ?? [],
    queuedRuns: existing?.queuedRuns ?? [],
    goal: shell.goal ?? null,
    activeRunId: shell.activeRunId,
    activeRunUserMessageId: existing?.activeRunUserMessageId ?? null,
  };
}

export function syncV2ShellSnapshot(
  state: AppState,
  snapshot: OrchestrationV2ShellSnapshot,
  environmentId?: EnvironmentId,
): AppState {
  const previousProjects = environmentId
    ? state.projects.filter((project) => project.environmentId === environmentId)
    : state.projects;
  const previousThreads = environmentId
    ? state.threads.filter((thread) => thread.environmentId === environmentId)
    : state.threads;

  const environmentProjects = mapProjectsFromV2Shells(
    snapshot.projects,
    previousProjects,
    environmentId,
  );

  const existingThreadById = new Map(previousThreads.map((thread) => [thread.id, thread] as const));
  const allShellThreads = [...snapshot.threads, ...(snapshot.archivedThreads ?? [])];
  // A new snapshot starts a fresh paging generation. Retaining omitted rows here
  // can resurrect conversations deleted while the client was disconnected.
  const environmentThreads = allShellThreads.map((shell) =>
    mapThreadFromV2Shell(shell, existingThreadById.get(shell.id), environmentId),
  );

  const threads = environmentId
    ? [
        ...state.threads.filter((thread) => thread.environmentId !== environmentId),
        ...environmentThreads,
      ]
    : environmentThreads;

  const envKey = (environmentId ?? "primary") as string;
  const environmentSnapshots = {
    ...state.environmentSnapshots,
    [envKey]: {
      snapshotSequence: snapshot.snapshotSequence,
      updatedAt: new Date().toISOString(),
      initialized: true,
      olderSettled:
        snapshot.olderSettled === undefined
          ? undefined
          : {
              generation: snapshot.snapshotSequence,
              before: snapshot.olderSettled.before,
              counts: snapshot.olderSettled.counts,
              countRevision: 0,
              countsRevision: 0,
              changes: {},
              pages: {},
            },
    },
  };

  return {
    ...state,
    ...mergeEnvironmentProjects(state, environmentId, environmentProjects),
    threads,
    threadsHydrated: true,
    environmentSnapshots,
  };
}

export function appendOlderSettledThreads(
  state: AppState,
  olderThreads: ReadonlyArray<OrchestrationV2ThreadShell>,
  environmentId?: EnvironmentId,
): AppState {
  const previousThreads = environmentId
    ? state.threads.filter((thread) => thread.environmentId === environmentId)
    : state.threads;
  const existingThreadById = new Map(previousThreads.map((thread) => [thread.id, thread] as const));
  const newThreads = olderThreads.map((shell) =>
    mapThreadFromV2Shell(shell, existingThreadById.get(shell.id), environmentId),
  );
  const newThreadIds = new Set(newThreads.map((t) => t.id));
  const mergedEnvironmentThreads = [
    ...previousThreads.filter((t) => !newThreadIds.has(t.id)),
    ...newThreads,
  ];
  const threads = environmentId
    ? [
        ...state.threads.filter((thread) => thread.environmentId !== environmentId),
        ...mergedEnvironmentThreads,
      ]
    : mergedEnvironmentThreads;

  return {
    ...state,
    threads,
  };
}

export function mergeV2ProjectEnrichment(
  state: AppState,
  snapshot: OrchestrationV2ShellSnapshot,
  environmentId?: EnvironmentId,
): AppState {
  const previousProjects = environmentId
    ? state.projects.filter((project) => project.environmentId === environmentId)
    : state.projects;

  const enrichedProjects = mapProjectsFromV2Shells(
    snapshot.projects,
    previousProjects,
    environmentId,
  );

  const enrichedById = new Map(enrichedProjects.map((p) => [p.id, p] as const));
  const projects = state.projects.map((p) => {
    if (environmentId !== undefined && p.environmentId !== environmentId) {
      return p;
    }
    const enriched = enrichedById.get(p.id);
    return enriched ?? p;
  });

  for (const enriched of enrichedProjects) {
    if (
      !projects.some(
        (p) =>
          p.id === enriched.id &&
          (environmentId === undefined || p.environmentId === environmentId),
      )
    ) {
      projects.push(enriched);
    }
  }

  const envKey = (environmentId ?? "primary") as string;
  const prevMeta = state.environmentSnapshots?.[envKey];
  const environmentSnapshots = {
    ...state.environmentSnapshots,
    [envKey]: {
      ...prevMeta,
      snapshotSequence: Math.max(snapshot.snapshotSequence, prevMeta?.snapshotSequence ?? 0),
      updatedAt: new Date().toISOString(),
      initialized: true,
    },
  };

  return {
    ...state,
    projects,
    environmentSnapshots,
  };
}

export function applyShellStreamItem(
  state: AppState,
  item: OrchestrationV2ShellStreamItem,
  environmentId?: EnvironmentId,
): AppState {
  const previousMeta = state.environmentSnapshots?.[(environmentId ?? "primary") as string];
  if ("sequence" in item && previousMeta && item.sequence <= previousMeta.snapshotSequence)
    return state;
  const envKey = (environmentId ?? "primary") as string;
  const updateSequence = (
    sequence: number,
  ): Record<string, EnvironmentSnapshotMeta> | undefined => {
    const prev = state.environmentSnapshots?.[envKey];
    if (!prev) return state.environmentSnapshots;
    let countMayChange = false;
    if (prev.olderSettled) {
      const before = prev.olderSettled.before;
      if (item.kind === "thread.updated") {
        const existing = state.threads.find(
          (thread) =>
            thread.id === item.thread.id &&
            (environmentId === undefined || thread.environmentId === environmentId),
        );
        const incomingOlder =
          isListedThreadLineage(item.thread.lineage) &&
          item.thread.archivedAt === null &&
          item.thread.settledOverride === "settled" &&
          item.thread.settledAt !== null &&
          toIsoDate(item.thread.settledAt) < before;
        countMayChange = existing
          ? incomingOlder !== isOlderSettledClientThread(existing, before)
          : isListedThreadLineage(item.thread.lineage) && toIsoDate(item.thread.createdAt) < before;
      } else if (item.kind === "thread.removed") {
        const existing = state.threads.find(
          (thread) =>
            thread.id === item.threadId &&
            (environmentId === undefined || thread.environmentId === environmentId),
        );
        countMayChange = !existing || isOlderSettledClientThread(existing, before);
      } else countMayChange = item.kind === "project.removed";
    }
    return {
      ...state.environmentSnapshots,
      [envKey]: {
        ...prev,
        snapshotSequence: Math.max(prev.snapshotSequence, sequence),
        updatedAt: new Date().toISOString(),
        ...(prev.olderSettled === undefined
          ? {}
          : {
              olderSettled: {
                ...prev.olderSettled,
                countRevision: prev.olderSettled.countRevision + (countMayChange ? 1 : 0),
                changes:
                  item.kind === "thread.updated" || item.kind === "thread.removed"
                    ? {
                        ...prev.olderSettled.changes,
                        [`thread:${item.kind === "thread.updated" ? item.thread.id : item.threadId}`]:
                          sequence,
                      }
                    : item.kind === "project.removed"
                      ? { ...prev.olderSettled.changes, [`project:${item.projectId}`]: sequence }
                      : prev.olderSettled.changes,
              },
            }),
      },
    };
  };

  const getSnapshotUpdate = (sequence: number) => {
    const updated = updateSequence(sequence);
    return updated !== undefined ? { environmentSnapshots: updated } : {};
  };

  switch (item.kind) {
    case "synchronized":
      return state;
    case "snapshot":
      if (item.resolvedRepositoryIdentityRoots !== undefined) {
        return mergeV2ProjectEnrichment(state, item.snapshot, environmentId);
      }
      return syncV2ShellSnapshot(state, item.snapshot, environmentId);
    case "project.updated": {
      const existingIndex = state.projects.findIndex(
        (p) =>
          p.id === item.project.id &&
          (environmentId === undefined || p.environmentId === environmentId),
      );
      const mapped = mapProjectsFromV2Shells(
        [item.project],
        existingIndex >= 0 ? [state.projects[existingIndex]!] : [],
        environmentId,
      )[0]!;
      const projects =
        existingIndex >= 0
          ? state.projects.map((p, idx) => (idx === existingIndex ? mapped : p))
          : [...state.projects, mapped];
      return { ...state, projects, ...getSnapshotUpdate(item.sequence) };
    }
    case "project.removed": {
      const projects = state.projects.filter(
        (p) =>
          !(
            p.id === item.projectId &&
            (environmentId === undefined || p.environmentId === environmentId)
          ),
      );
      const layout =
        environmentId && state.offlineProjectPositions
          ? mergeEnvironmentProjects(
              state,
              environmentId,
              projects.filter((p) => p.environmentId === environmentId),
            )
          : { projects };
      return {
        ...state,
        ...layout,
        threads: state.threads.filter(
          (thread) =>
            !(
              thread.projectId === item.projectId &&
              (environmentId === undefined || thread.environmentId === environmentId)
            ),
        ),
        ...getSnapshotUpdate(item.sequence),
      };
    }
    case "thread.updated": {
      const existing = state.threads.find(
        (t) =>
          t.id === item.thread.id &&
          (environmentId === undefined || t.environmentId === environmentId),
      );
      const mapped = mapThreadFromV2Shell(item.thread, existing, environmentId);
      const threads = existing
        ? state.threads.map((t) =>
            t.id === item.thread.id &&
            (environmentId === undefined || t.environmentId === environmentId)
              ? mapped
              : t,
          )
        : [...state.threads, mapped];
      return { ...state, threads, ...getSnapshotUpdate(item.sequence) };
    }
    case "thread.removed": {
      const threads = state.threads.filter(
        (t) =>
          !(
            t.id === item.threadId &&
            (environmentId === undefined || t.environmentId === environmentId)
          ),
      );
      return {
        ...state,
        threads,
        ...getSnapshotUpdate(item.sequence),
      };
    }
  }
}

export function applyThreadProjection(
  state: AppState,
  projection: OrchestrationV2ThreadProjection,
  environmentId?: EnvironmentId,
  environmentKind: "tabs" | "t3" = "tabs",
): AppState {
  const existing = state.threads.find(
    (t) =>
      t.id === projection.thread.id &&
      (environmentId === undefined || t.environmentId === environmentId),
  );
  const updatedAtIso = toIsoDate(projection.updatedAt);
  const createdAtIso = toIsoDate(projection.thread.createdAt);

  // A message only belongs in the conversation once its run has started. A queued run's message
  // is waiting (it lives in `queuedRuns`), and one removed from the queue before it started was
  // never sent. Showing either made a scheduled or deleted message look as if it had gone out.
  const waitingMessageIds = new Set(
    (projection.runs ?? [])
      .filter(
        (run) => run.status === "queued" || (run.status === "cancelled" && run.startedAt == null),
      )
      .map((run) => run.userMessageId),
  );
  const freshMessageIds = new Set(
    (projection.runs ?? [])
      .filter((run) => run.contextStartRunId === run.id)
      .map((run) => run.userMessageId),
  );
  const messageTurnItems = new Map<string, OrchestrationV2ProjectedTurnItem>();
  for (const row of projection.visibleTurnItems ?? []) {
    if (row.item.type === "user_message" || row.item.type === "assistant_message") {
      messageTurnItems.set(row.item.messageId, row);
    }
  }
  const liveSupersededReplies = supersededAssistantReplies(
    projection.turnItems ?? [],
    projection.attempts ?? [],
    projection.nodes ?? [],
  );
  const runStatuses = new Map((projection.runs ?? []).map((run) => [run.id, run.status]));
  const sessionCapabilities = new Map(
    (projection.providerSessions ?? []).map((session) => [session.id, session.capabilities]),
  );
  const providerCapabilities = new Map(
    (projection.providerThreads ?? []).map((thread) => [
      thread.id,
      thread.providerSessionId === null
        ? undefined
        : sessionCapabilities.get(thread.providerSessionId),
    ]),
  );
  const canForkResponse = (item: AssistantTurnItem): boolean => {
    const status = item.runId === null ? undefined : runStatuses.get(item.runId);
    if (
      status === "preparing" ||
      status === "queued" ||
      status === "starting" ||
      status === "running" ||
      status === "rolled_back"
    ) {
      return false;
    }
    const capabilities =
      item.providerThreadId === null ? undefined : providerCapabilities.get(item.providerThreadId);
    // Inherited and older responses can outlive their provider records.
    return (
      capabilities === undefined ||
      capabilities.context.supportsFullThreadHandoff ||
      (capabilities.threads.canForkThread &&
        capabilities.threads.canForkFromTurn &&
        capabilities.identity.nativeThreadIds === "strong")
    );
  };
  const modelHistory = threadModelHistory(projection);
  const ownMessages: ChatMessage[] = projection.messages
    .filter((message) => !waitingMessageIds.has(message.id))
    .map((message) => {
      const attachments = mapChatAttachments(message.attachments, environmentId);
      return {
        id: message.id,
        ...(message.runId === null ? {} : { runId: message.runId }),
        role: message.role,
        text: message.text,
        ...messageTurnItemMetadata(
          messageTurnItems.get(message.id),
          liveSupersededReplies,
          canForkResponse,
        ),
        ...modelHistory.get(message.id),
        ...(freshMessageIds.has(message.id) ? { freshContext: true } : {}),
        createdAt: toIsoDate(message.createdAt),
        streaming: message.streaming,
        ...(message.streaming
          ? {}
          : {
              completedAt: toIsoDate(message.updatedAt),
            }),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      };
    });
  // A fork or side chat starts from another thread's conversation. The server sends that history
  // only as inherited turn items, so without this the fork opens looking empty.
  const mappedMessages: ChatMessage[] = [
    ...inheritedConversationMessages(
      projection.visibleTurnItems ?? [],
      new Set(ownMessages.map((message) => message.id)),
      canForkResponse,
      environmentId,
      modelHistory,
    ),
    ...ownMessages,
  ];

  const queuedRuns: QueuedRunItem[] = (projection.runs ?? [])
    .filter((r) => r.status === "queued")
    .sort((a, b) => {
      const posA = a.queuePosition ?? a.ordinal;
      const posB = b.queuePosition ?? b.ordinal;
      return posA - posB;
    })
    .map((r) => {
      const msg = projection.messages.find((m) => m.id === r.userMessageId);
      const attachments = msg?.attachments?.map((attachment) =>
        attachment.type === "image"
          ? {
              ...attachment,
              type: "image" as const,
              ...attachmentPreview(attachment.id, environmentId),
            }
          : {
              ...attachment,
              type: "file" as const,
            },
      );
      return {
        id: r.id,
        ordinal: r.ordinal,
        userMessageId: r.userMessageId,
        text: msg?.text ?? "",
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        scheduledFor: r.scheduledFor ? toIsoDate(r.scheduledFor) : null,
        queuePosition: r.queuePosition ?? null,
        queueHeld: r.queueHeld ?? false,
        createdAt: toIsoDate(r.requestedAt),
      };
    });

  const activeRun = (projection.runs ?? []).find(
    (r) =>
      r.status === "running" ||
      r.status === "starting" ||
      r.status === "preparing" ||
      r.status === "waiting",
  );
  const activeRunId = activeRun?.id ?? null;
  const activeRunUserMessageId = activeRun?.userMessageId ?? null;
  const stockT3 = environmentKind === "t3";
  const completedStockRunIds = stockT3
    ? new Set(projection.runs.filter((run) => run.status === "completed").map((run) => run.id))
    : undefined;
  const stockAssistantsByRun = stockT3
    ? new Map(
        ownMessages.flatMap((message) =>
          message.role === "assistant" && message.runId
            ? [[message.runId, message.id] as const]
            : [],
        ),
      )
    : undefined;

  const updatedThread: Thread = {
    id: projection.thread.id,
    goal:
      projection.providerThreads?.find(
        (providerThread) => providerThread.id === projection.thread.activeProviderThreadId,
      )?.goal ?? null,
    environmentId: environmentId ?? existing?.environmentId,
    codexThreadId: null,
    projectId: projection.thread.projectId,
    title: formatSavedThreadTitle(projection.thread.title),
    tags: projection.thread.tags ?? existing?.tags ?? [],
    delegatedFrom:
      projection.thread.delegatedFrom === undefined
        ? existing?.delegatedFrom
        : projection.thread.delegatedFrom,
    modelSelection: {
      ...projection.thread.modelSelection,
      model: resolveModelSlugForProvider(
        projection.thread.modelSelection.instanceId,
        projection.thread.modelSelection.model,
      ),
    },
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    session: existing?.session ?? null,
    messages: mappedMessages,
    visibleItemCount: existing?.visibleItemCount,
    triageRevision: existing?.triageRevision,
    proposedPlans: mapProposedPlans(projection, createdAtIso, updatedAtIso),
    error: existing?.error ?? null,
    usageLimit: existing?.usageLimit ?? null,
    createdAt: createdAtIso,
    updatedAt: updatedAtIso,
    ...(existing?.sidebarWork ? { sidebarWork: existing.sidebarWork } : {}),
    latestTurn: existing?.latestTurn ?? null,
    pendingBackgroundTasks: existing?.pendingBackgroundTasks,
    lastVisitedAt: existing?.lastVisitedAt ?? updatedAtIso,
    archivedAt: projection.thread.archivedAt ? toIsoDate(projection.thread.archivedAt) : null,
    isSubagent: projection.thread.lineage?.relationshipToParent === "subagent",
    isSideChat: projection.thread.lineage?.sideChat === true,
    isTeammate: projection.thread.lineage?.teammate === true,
    parentThreadId: projection.thread.lineage?.parentThreadId ?? null,
    autoSettleDisabledAt: projection.thread.autoSettleDisabledAt
      ? toIsoDate(projection.thread.autoSettleDisabledAt)
      : null,
    settledOverride: projection.thread.settledOverride ?? null,
    settledAt: projection.thread.settledAt ? toIsoDate(projection.thread.settledAt) : null,
    unsettledAt: projection.thread.unsettledAt ? toIsoDate(projection.thread.unsettledAt) : null,
    snoozedUntil: projection.thread.snoozedUntil ? toIsoDate(projection.thread.snoozedUntil) : null,
    snoozedAt: projection.thread.snoozedAt ? toIsoDate(projection.thread.snoozedAt) : null,
    pinnedAt: projection.thread.pinnedAt ? toIsoDate(projection.thread.pinnedAt) : null,
    pinOrderKey: projection.thread.pinOrderKey ?? null,
    activeOrderKey: projection.thread.activeOrderKey ?? null,
    linkedPullRequest: projection.thread.linkedPullRequest ?? null,
    linkedIssue: projection.thread.linkedIssue ?? null,
    ...(projection.thread.issueLinks === undefined
      ? {}
      : { issueLinks: projection.thread.issueLinks }),
    ...(projection.thread.handoff === undefined ? {} : { handoff: projection.thread.handoff }),
    ...(projection.thread.linkOrigin === undefined
      ? {}
      : { linkOrigin: projection.thread.linkOrigin }),
    pullRequests: projection.thread.pullRequests
      ? projection.thread.pullRequests.map((link) => ({ ...link }))
      : [],
    titleRegeneration: existing?.titleRegeneration ?? null,
    branch: projection.thread.branch ?? null,
    worktreePath: projection.thread.worktreePath ?? null,
    turnDiffSummaries: projection.checkpoints
      .filter(
        (cp) =>
          !stockT3 ||
          (cp.appRunOrdinal !== null &&
            cp.runId !== null &&
            completedStockRunIds?.has(cp.runId) &&
            (cp.status === "ready" || cp.status === "missing")),
      )
      .map((cp) => ({
        turnId: (cp as any).turnId ?? TurnId.makeUnsafe(cp.id),
        completedAt: toIsoDate(cp.capturedAt),
        status: cp.status,
        assistantMessageId:
          stockT3 && cp.runId !== null
            ? stockAssistantsByRun?.get(cp.runId)
            : ((cp as any).assistantMessageId ?? undefined),
        checkpointTurnCount: stockT3
          ? (cp.appRunOrdinal ?? undefined)
          : ((cp as any).checkpointTurnCount ?? cp.ordinalWithinScope),
        checkpointRef: cp.ref,
        files: cp.files.map((f) => ({ ...f })),
        ...(cp.repositories
          ? {
              repositories: cp.repositories.map(
                ({ name, repositoryPath, pathPrefix, checkoutPath }) => ({
                  name: name || repositoryPath.split(/[\\/]/).at(-1) || "Repository",
                  pathPrefix,
                  checkoutPath,
                }),
              ),
            }
          : {}),
      })),
    // Tool calls, commands and errors live in the projection's turn items, not its messages.
    activities: mergeTurnItemActivities(existing?.activities, [
      ...activitiesFromTurnItems(
        (projection.visibleTurnItems ?? []).map((row) => row.item as Record<string, unknown>),
        new Set(
          (projection.runtimeRequests ?? [])
            .filter(
              (request) =>
                request.kind === "user_input" &&
                request.status === "pending" &&
                request.responseCapability.type !== "not_resumable",
            )
            .map((request) => request.id),
        ),
      ),
      ...liveApprovalActivities(
        projection.runtimeRequests ?? [],
        projection.turnItems ?? [],
        projection.thread.id,
      ),
    ]),
    queuedRuns,
    activeRunId,
    activeRunUserMessageId,
  };

  const threads = existing
    ? state.threads.map((t) => (t === existing ? updatedThread : t))
    : [...state.threads, updatedThread];
  return { ...state, threads };
}

export function olderSettledPageState(
  state: AppState,
  environmentId: EnvironmentId,
  projectId: ProjectId,
) {
  const history = state.environmentSnapshots?.[environmentId]?.olderSettled;
  if (!history) return null;
  return (
    history.pages[projectId] ?? {
      cursor: { settledAt: history.before },
      loading: false,
      error: null,
    }
  );
}

export function updateOlderSettledPageState(
  state: AppState,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  generation: number,
  update: { loading: boolean; error: string | null },
): AppState {
  const meta = state.environmentSnapshots?.[environmentId];
  const history = meta?.olderSettled;
  const page = olderSettledPageState(state, environmentId, projectId);
  if (!meta || !history || history.generation !== generation || !page) return state;
  return {
    ...state,
    environmentSnapshots: {
      ...state.environmentSnapshots,
      [environmentId]: {
        ...meta,
        olderSettled: {
          ...history,
          pages: { ...history.pages, [projectId]: { ...page, ...update } },
        },
      },
    },
  };
}

export function applyOlderSettledPage(
  state: AppState,
  input: {
    environmentId: EnvironmentId;
    projectId: ProjectId;
    generation: number;
    cursor: OrchestrationV2OlderSettledCursor;
    page: OrchestrationV2OlderSettledThreadsPage;
    limit: number;
  },
): AppState {
  const { environmentId, projectId, generation, cursor, page, limit } = input;
  const meta = state.environmentSnapshots?.[environmentId];
  const history = meta?.olderSettled;
  const current = olderSettledPageState(state, environmentId, projectId);
  if (
    !meta ||
    !history ||
    history.generation !== generation ||
    !current ||
    JSON.stringify(current.cursor) !== JSON.stringify(cursor)
  )
    return state;
  if (page.snapshotSequence < generation)
    return updateOlderSettledPageState(state, environmentId, projectId, generation, {
      loading: false,
      error: "History changed while loading. Retry older tasks.",
    });
  const next = appendOlderSettledThreads(
    state,
    page.threads.filter(
      (thread) =>
        !(
          history.changes[`project:${thread.projectId}`] !== undefined &&
          !state.projects.some(
            (project) => project.id === thread.projectId && project.environmentId === environmentId,
          )
        ) &&
        Math.max(
          history.changes[`thread:${thread.id}`] ?? 0,
          history.changes[`project:${thread.projectId}`] ?? 0,
        ) <= page.snapshotSequence,
    ),
    environmentId,
  );
  const last = page.threads.at(-1);
  const nextCursor =
    page.threads.length >= limit && last?.settledAt != null
      ? { settledAt: toIsoDate(last.settledAt), threadId: last.id }
      : null;
  return {
    ...next,
    environmentSnapshots: {
      ...next.environmentSnapshots,
      [environmentId]: {
        ...meta,
        olderSettled: {
          ...history,
          pages: {
            ...history.pages,
            [projectId]: { cursor: nextCursor, loading: false, error: null },
          },
        },
      },
    },
  };
}

export function applyOlderSettledCounts(
  state: AppState,
  environmentId: EnvironmentId,
  generation: number,
  revision: number,
  counts: ReadonlyArray<OrchestrationV2OlderSettledCount>,
): AppState {
  const meta = state.environmentSnapshots?.[environmentId];
  const history = meta?.olderSettled;
  if (!meta || !history || history.generation !== generation || history.countRevision !== revision)
    return state;
  return {
    ...state,
    environmentSnapshots: {
      ...state.environmentSnapshots,
      [environmentId]: { ...meta, olderSettled: { ...history, counts, countsRevision: revision } },
    },
  };
}

export function isOlderSettledClientThread(thread: Thread, before: string): boolean {
  return (
    thread.isSubagent !== true &&
    thread.isSideChat !== true &&
    thread.archivedAt === null &&
    thread.settledOverride === "settled" &&
    thread.settledAt != null &&
    thread.settledAt < before
  );
}
