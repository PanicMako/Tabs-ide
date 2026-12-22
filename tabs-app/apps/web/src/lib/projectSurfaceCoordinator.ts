import type { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import type { Project, Thread } from "../types";
import type { ProjectWorkspaceSettings as ProjectWorkspaceSettingsType } from "@tabs/contracts/settings";
import { composerDraftActions, createScopedComposerDraftActions } from "~/state/composerDrafts";
import {
  createDefaultProjectWorkspaceSettings,
  resolveActiveToolId,
  useWorkspaceShellStore,
} from "../workspaceShellStore";

/**
 * Sort threads by recency (updatedAt -> createdAt).
 */
export function sortProjectThreads(threads: ReadonlyArray<Thread>): Thread[] {
  if (threads.length < 2) return [...threads];
  return threads
    .map((thread) => ({ thread, time: Date.parse(thread.updatedAt ?? thread.createdAt) }))
    .sort((left, right) => {
      const byUpdate = right.time - left.time;
      // Equal or invalid timestamps fall back to creation order.
      return byUpdate || right.thread.createdAt.localeCompare(left.thread.createdAt);
    })
    .map(({ thread }) => thread);
}

/**
 * Resolve most recent non-archived thread for a project.
 */
export function resolveMostRecentThreadForProject(
  projectId: ProjectId,
  threads: ReadonlyArray<Thread>,
): Thread | null {
  let latest: Thread | null = null;
  let latestTime = -Infinity;
  for (const thread of threads) {
    if (thread.projectId !== projectId || thread.archivedAt !== null) continue;
    const time = Date.parse(thread.updatedAt ?? thread.createdAt);
    if (Number.isNaN(time)) {
      // Mixed valid and invalid dates use the history list's pairwise fallback.
      return (
        sortProjectThreads(
          threads.filter((item) => item.projectId === projectId && item.archivedAt === null),
        )[0] ?? null
      );
    }
    if (
      latest === null ||
      time > latestTime ||
      (time === latestTime && thread.createdAt.localeCompare(latest.createdAt) > 0)
    ) {
      latest = thread;
      latestTime = time;
    }
  }
  return latest;
}

/**
 * Resolve the remembered or most recent active thread for a project.
 */
export function resolveProjectAgentThread(
  projectId: ProjectId,
  threads: ReadonlyArray<Thread>,
  rememberedThreadId: ThreadId | null,
): Thread | null {
  const rememberedThread = rememberedThreadId
    ? threads.find(
        (thread) =>
          thread.id === rememberedThreadId &&
          thread.projectId === projectId &&
          thread.archivedAt === null,
      )
    : null;
  return rememberedThread ?? resolveMostRecentThreadForProject(projectId, threads);
}

/**
 * Resolve the effective Agent thread ID for a project, taking into account
 * composer drafts and remembered threads.
 */
export function resolveProjectAgentThreadId(
  projectId: ProjectId,
  threads: ReadonlyArray<Thread>,
  rememberedThreadId: ThreadId | null,
  environmentId?: EnvironmentId,
): ThreadId | null {
  const drafts = environmentId
    ? createScopedComposerDraftActions(environmentId)
    : composerDraftActions;
  if (rememberedThreadId) {
    const draft = drafts.getDraftThread(rememberedThreadId);
    if (draft && draft.projectId === projectId) {
      return rememberedThreadId;
    }
  }
  const projectDraft = drafts.getDraftThreadByProjectId(projectId);
  if (projectDraft) {
    return projectDraft.threadId;
  }
  const resolved = resolveProjectAgentThread(projectId, threads, rememberedThreadId);
  return resolved?.id ?? null;
}

/** The Agents landing route verifies remembered threads missing from a partial shell. */
export function missingRememberedProjectThread(
  projectId: ProjectId,
  environmentId: EnvironmentId | undefined,
  threads: readonly Thread[],
  rememberedThreadId: ThreadId | null,
): ThreadId | null {
  if (!environmentId || !rememberedThreadId) return null;
  const draft = createScopedComposerDraftActions(environmentId).getDraftThread(rememberedThreadId);
  if (draft?.projectId === projectId) return null;
  const loaded = threads.some(
    (thread) => thread.id === rememberedThreadId && thread.environmentId === environmentId,
  );
  return loaded ? null : rememberedThreadId;
}

export interface ResolveProjectTargetSurfaceInput {
  projectId: ProjectId;
  targetToolId?: string | undefined;
  targetThreadId?: ThreadId | null | undefined;
  projects: ReadonlyArray<Project>;
  threads: ReadonlyArray<Thread>;
  projectSettings?: ProjectWorkspaceSettingsType | undefined;
  rememberedToolId?: string | undefined;
  rememberedThreadId?: ThreadId | null | undefined;
}

export interface ResolvedProjectTargetSurface {
  projectId: ProjectId;
  toolId: string;
  toolKind: string;
  threadId: ThreadId | null;
  destination:
    | {
        to: "/$environmentId/$threadId";
        params: { environmentId: string; threadId: ThreadId };
      }
    | {
        to: "/";
      };
}

/**
 * Deterministically resolves the destination tool and route for a project surface.
 * Fallback rules:
 * - If a remembered tool was removed or hidden, resolveActiveToolId deterministically selects
 *   the first visible tool (or "agents").
 * - If the resolved tool is "agents", restores remembered or recent thread and routes to /$env/$thread.
 * - If the resolved tool is not "agents" (code, git, browser, custom tool), routes to "/".
 */
export function resolveProjectTargetSurface(
  input: ResolveProjectTargetSurfaceInput,
): ResolvedProjectTargetSurface {
  const settings =
    input.projectSettings ??
    useWorkspaceShellStore.getState().projectSettingsByProjectId[input.projectId] ??
    createDefaultProjectWorkspaceSettings();

  const candidateToolId =
    input.targetToolId ??
    input.rememberedToolId ??
    useWorkspaceShellStore.getState().session.activeToolIdByProjectId[input.projectId];

  const effectiveToolId = resolveActiveToolId(settings, candidateToolId);

  const matchedTool = settings.tools?.find((tool) => tool.id === effectiveToolId);
  const toolKind = matchedTool?.kind ?? (effectiveToolId === "agents" ? "agents" : effectiveToolId);

  if (toolKind === "agents") {
    const targetProject = input.projects.find((p) => p.id === input.projectId);
    const candidateThreadId =
      input.targetThreadId !== undefined
        ? input.targetThreadId
        : input.rememberedThreadId !== undefined
          ? input.rememberedThreadId
          : (useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[
              input.projectId
            ] ?? null);

    const environmentId = targetProject?.environmentId;
    if (
      input.targetThreadId === undefined &&
      missingRememberedProjectThread(
        input.projectId,
        environmentId,
        input.threads,
        candidateThreadId,
      )
    ) {
      return {
        projectId: input.projectId,
        toolId: effectiveToolId,
        toolKind,
        threadId: null,
        destination: { to: "/" },
      };
    }
    const threads = environmentId
      ? input.threads.filter(
          (thread) => !thread.environmentId || thread.environmentId === environmentId,
        )
      : input.threads;
    const threadId = resolveProjectAgentThreadId(
      input.projectId,
      threads,
      candidateThreadId,
      environmentId,
    );

    if (threadId && targetProject?.environmentId) {
      return {
        projectId: input.projectId,
        toolId: effectiveToolId,
        toolKind,
        threadId,
        destination: {
          to: "/$environmentId/$threadId",
          params: {
            environmentId: targetProject.environmentId,
            threadId,
          },
        },
      };
    }
  }

  return {
    projectId: input.projectId,
    toolId: effectiveToolId,
    toolKind,
    threadId: null,
    destination: {
      to: "/",
    },
  };
}

export interface ActivateProjectSurfaceOptions {
  projectId: ProjectId;
  targetToolId?: string | undefined;
  targetThreadId?: ThreadId | null | undefined;
  codeFocusedPath?: string | null | undefined;
  projects: ReadonlyArray<Project>;
  threads: ReadonlyArray<Thread>;
  navigate: (target: any) => Promise<unknown> | void;
  currentPathname?: string | undefined;
  stayOnSettings?: boolean | undefined;
}

/**
 * Module-level state tracking the latest requested project surface activation.
 * Used by route-sync effects to recognize that an in-flight navigation is deliberate
 * and belongs to a specific project surface, preventing stale route parameters from
 * clobbering destination state.
 */
let inFlightSurfaceActivation: {
  id: number;
  projectId: ProjectId;
  toolId: string;
  threadId: ThreadId | null;
  timestamp: number;
} | null = null;

let nextSurfaceActivationId = 0;

export function getInFlightSurfaceActivation() {
  return inFlightSurfaceActivation;
}

export function clearInFlightSurfaceActivation() {
  inFlightSurfaceActivation = null;
}

export function isPathTargetingThread(pathname: string, threadId: ThreadId): boolean {
  const lastSegment = pathname.split("/").filter(Boolean).at(-1);
  if (!lastSegment) return false;
  try {
    return decodeURIComponent(lastSegment) === threadId;
  } catch {
    return lastSegment === threadId;
  }
}

export function isPathAlignedWithSurfaceActivation(
  pathname: string,
  activation: NonNullable<ReturnType<typeof getInFlightSurfaceActivation>>,
): boolean {
  if (activation.toolId !== "agents") {
    return pathname === "/";
  }
  if (!activation.threadId) {
    return pathname === "/";
  }
  return isPathTargetingThread(pathname, activation.threadId);
}

/**
 * The single authoritative entry point for activating a project surface across
 * mouse tab clicks, keyboard shortcuts, project switchers, and deep link coordinators.
 */
export async function activateProjectSurface(
  options: ActivateProjectSurfaceOptions,
): Promise<ResolvedProjectTargetSurface> {
  const {
    projectId,
    targetToolId,
    targetThreadId,
    codeFocusedPath,
    projects,
    threads,
    navigate,
    currentPathname,
    stayOnSettings,
  } = options;

  const store = useWorkspaceShellStore.getState();
  const settings =
    store.projectSettingsByProjectId[projectId] ?? createDefaultProjectWorkspaceSettings();

  const surface = resolveProjectTargetSurface({
    projectId,
    targetToolId,
    targetThreadId,
    projects,
    threads,
    projectSettings: settings,
  });

  // Track activation to guard against concurrent route-sync races
  const activation = {
    id: ++nextSurfaceActivationId,
    projectId: surface.projectId,
    toolId: surface.toolId,
    threadId: surface.threadId,
    timestamp: Date.now(),
  };
  inFlightSurfaceActivation = activation;

  // Atomically commit active project, valid tool, and optional thread to store
  store.openProjectSurface(surface.projectId, surface.toolId, surface.threadId);

  if (codeFocusedPath !== undefined) {
    store.setCodeFocusedPath(surface.projectId, codeFocusedPath);
  }

  // If user is on /settings and explicitly chose to stay on settings, do not navigate away
  if (currentPathname === "/settings" && stayOnSettings) {
    if (inFlightSurfaceActivation?.id === activation.id) {
      inFlightSurfaceActivation = null;
    }
    return surface;
  }

  // Navigate to authoritative destination (either /$environmentId/$threadId or /)
  try {
    await navigate(surface.destination);
  } finally {
    if (inFlightSurfaceActivation?.id === activation.id) {
      inFlightSurfaceActivation = null;
    }
  }

  return surface;
}

/**
 * Switches to a project at once, then checks that its folder still exists. The check is a round
 * trip to the project's machine: waiting for it delayed every switch, and a slow reply to an
 * earlier click could override a later one.
 *
 * `verify` closes a project whose folder is gone and resolves to false. Its reply can arrive after
 * the user has moved on, so the workspace only navigates if they are still where this switch left
 * them.
 */
export function activateProjectThenVerify(
  options: ActivateProjectSurfaceOptions,
  verify: (projectId: ProjectId) => Promise<boolean>,
  getPathname: () => string,
): Promise<ResolvedProjectTargetSurface> {
  const activation = activateProjectSurface(options);
  const activationId = nextSurfaceActivationId;
  const settled = activation.catch(() => null);
  void Promise.all([settled, verify(options.projectId)]).then(async ([surface, exists]) => {
    if (exists || !surface || activationId !== nextSurfaceActivationId) return;
    const left = { ...surface, id: activationId, timestamp: 0 };
    if (!isPathAlignedWithSurfaceActivation(getPathname(), left)) return;
    // Closing the project moved the workspace to a neighbor or an empty tab; show that.
    const fallback = useWorkspaceShellStore.getState().session.activeProjectId;
    if (fallback) await activateProjectSurface({ ...options, projectId: fallback });
    else await options.navigate({ to: "/" });
  });
  return activation;
}
