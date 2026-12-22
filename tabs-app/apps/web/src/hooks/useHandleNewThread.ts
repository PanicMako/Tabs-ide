import { type EnvironmentId, type ProjectId, ThreadId } from "@tabs/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useCallback } from "react";
import { useSettings } from "./useSettings";
import { type DraftThreadEnvMode, type DraftThreadState } from "../composerDraftStore";
import { createScopedComposerDraftActions, useDraftThread } from "../state/composerDrafts";
import { appAtomRegistry } from "../state/atomRegistry";
import { projectScopeAtom } from "../state/customerProfiles";
import { projectsAtom, threadsAtom } from "../state/threads";
import { workspaceShellActions } from "../state/workspaceShell";
import { useAtomValue } from "@effect/atom-react";
import { newThreadId } from "../lib/utils";

export function useHandleNewThread() {
  const defaultRuntimeMode = useSettings((settings) => settings.defaultRuntimeMode);
  const projects = useAtomValue(projectsAtom);
  const navigate = useNavigate();
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const routeEnvironmentId = useParams({
    strict: false,
    select: (params) => (params.environmentId as EnvironmentId | undefined) ?? null,
  });
  const draft = useDraftThread(routeThreadId, routeEnvironmentId);
  const scope = useAtomValue(projectScopeAtom);
  const activeDraftThread =
    draft && scope.allows(routeEnvironmentId ?? undefined, draft.projectId) ? draft : null;

  const activeThread = useAtomValue(threadsAtom, (threads) =>
    threads.find(
      (thread) => thread.id === routeThreadId && thread.environmentId === routeEnvironmentId,
    ),
  );

  const handleNewThread = useCallback(
    (
      projectId: ProjectId,
      options?: {
        branch?: string | null;
        worktreePath?: string | null;
        envMode?: DraftThreadEnvMode;
        environmentId?: EnvironmentId | undefined;
        /** Seed a separate draft so a pending project draft is preserved. */
        initialPrompt?: string;
        // When true, create/select the draft thread WITHOUT navigating the app to
        // its `/$threadId` route. The Code-tab side chat uses this so starting a
        // new chat there stays in the Code tab instead of being thrown into the
        // Agents tab (a thread route force-switches the active tool to "agents").
        skipNavigation?: boolean;
      },
    ): Promise<ThreadId | null> => {
      const projectEnvironmentId =
        options?.environmentId ??
        projects.find((project) => project.id === projectId)?.environmentId;
      // A picker or an asynchronous command may still hold a callback from
      // before the user switched profiles. Check before claiming any draft.
      if (
        !projectEnvironmentId ||
        !appAtomRegistry.get(projectScopeAtom).allows(projectEnvironmentId, projectId)
      )
        return Promise.resolve(null);
      const {
        clearDraftThread,
        clearProjectDraftThreadId,
        getDraftThread,
        getDraftThreadByProjectId,
        applyStickyState,
        setDraftThreadContext,
        setProjectDraftThreadId,
        setPrompt,
      } = createScopedComposerDraftActions(projectEnvironmentId);
      const hasBranchOption = options?.branch !== undefined;
      const hasWorktreePathOption = options?.worktreePath !== undefined;
      const hasEnvModeOption = options?.envMode !== undefined;
      const initialPrompt = options?.initialPrompt;
      const storedDraftThread =
        initialPrompt === undefined ? getDraftThreadByProjectId(projectId) : null;
      const latestActiveDraftThread: DraftThreadState | null = routeThreadId
        ? getDraftThread(routeThreadId)
        : null;
      if (storedDraftThread) {
        workspaceShellActions.rememberThread(projectId, storedDraftThread.threadId);
        return (async () => {
          if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
            setDraftThreadContext(storedDraftThread.threadId, {
              ...(hasBranchOption ? { branch: options?.branch ?? null } : {}),
              ...(hasWorktreePathOption ? { worktreePath: options?.worktreePath ?? null } : {}),
              ...(hasEnvModeOption ? { envMode: options?.envMode } : {}),
            });
          }
          setProjectDraftThreadId(projectId, storedDraftThread.threadId);
          if (options?.skipNavigation || routeThreadId === storedDraftThread.threadId) {
            return storedDraftThread.threadId;
          }
          if (projectEnvironmentId) {
            await navigate({
              to: "/$environmentId/$threadId",
              params: {
                environmentId: projectEnvironmentId,
                threadId: storedDraftThread.threadId,
              },
            });
          }
          return storedDraftThread.threadId;
        })();
      }

      if (initialPrompt === undefined) clearProjectDraftThreadId(projectId);

      if (
        initialPrompt === undefined &&
        latestActiveDraftThread &&
        routeThreadId &&
        latestActiveDraftThread.projectId === projectId
      ) {
        workspaceShellActions.rememberThread(projectId, routeThreadId);
        if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
          setDraftThreadContext(routeThreadId, {
            ...(hasBranchOption ? { branch: options?.branch ?? null } : {}),
            ...(hasWorktreePathOption ? { worktreePath: options?.worktreePath ?? null } : {}),
            ...(hasEnvModeOption ? { envMode: options?.envMode } : {}),
          });
        }
        setProjectDraftThreadId(projectId, routeThreadId);
        return Promise.resolve(routeThreadId);
      }

      const threadId = newThreadId();
      if (initialPrompt === undefined) workspaceShellActions.rememberThread(projectId, threadId);
      const createdAt = new Date().toISOString();
      return (async () => {
        setProjectDraftThreadId(projectId, threadId, {
          createdAt,
          branch: options?.branch ?? null,
          worktreePath: options?.worktreePath ?? null,
          envMode: options?.envMode ?? "local",
          runtimeMode: defaultRuntimeMode,
          ...(initialPrompt === undefined ? {} : { trackAsProjectDraft: false }),
        });
        applyStickyState(threadId);
        if (initialPrompt !== undefined) setPrompt(threadId, initialPrompt);

        if (options?.skipNavigation) {
          return threadId;
        }
        try {
          await navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: projectEnvironmentId, threadId },
          });
        } catch (error) {
          if (initialPrompt !== undefined) clearDraftThread(threadId);
          throw error;
        }
        return threadId;
      })();
    },
    [defaultRuntimeMode, navigate, projects, routeThreadId],
  );

  return {
    activeDraftThread,
    activeThread,
    handleNewThread,
    projects,
    routeThreadId,
  };
}
