import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { useCallback, useMemo } from "react";
import { useAtomValue } from "@effect/atom-react";
import { environmentApi } from "../connection/environmentApiRegistry";
import { newCommandId } from "../lib/utils";
import {
  composerDraftActions,
  createScopedComposerDraftActions,
  useDraftThread,
} from "../state/composerDrafts";
import { setThreadBranchInAtoms } from "../state/readModel";
import { appAtomRegistry } from "../state/atomRegistry";
import { projectsAtom, threadsAtom } from "../state/threads";
import {
  resolveDraftEnvModeAfterBranchChange,
  resolveEffectiveEnvMode,
} from "../components/BranchToolbar.logic";
import { toastManager } from "../components/ui/toast";

/** The card and composer share the same guard and machine-scoped workspace update. */
export function useThreadWorkspaceContext(threadId: ThreadId, environmentId?: EnvironmentId) {
  const threads = useAtomValue(threadsAtom);
  const projects = useAtomValue(projectsAtom);
  const setThreadBranchAction = setThreadBranchInAtoms;
  const draftThread = useDraftThread(threadId, environmentId);
  const { setDraftThreadContext } = useMemo(
    () => (environmentId ? createScopedComposerDraftActions(environmentId) : composerDraftActions),
    [environmentId],
  );

  const serverThread = threads.find(
    (thread) =>
      thread.id === threadId &&
      (environmentId === undefined || thread.environmentId === environmentId),
  );
  const activeProjectId = serverThread?.projectId ?? draftThread?.projectId ?? null;
  const activeProject = projects.find(
    (project) =>
      project.id === activeProjectId &&
      (environmentId === undefined || project.environmentId === environmentId),
  );
  const activeThreadId = serverThread?.id ?? (draftThread ? threadId : undefined);
  const workspace = serverThread ?? draftThread;
  const activeThreadBranch = workspace?.branch ?? null;
  const activeWorktreePath = workspace?.worktreePath ?? null;
  const branchCwd = activeWorktreePath ?? activeProject?.cwd ?? null;
  const hasServerThread = serverThread !== undefined;
  const effectiveEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread,
    draftThreadEnvMode: draftThread?.envMode,
  });

  const prepareBranchChange = useCallback(async () => {
    // The menu may have stayed open across a new turn, a move or a profile switch.
    const current = appAtomRegistry
      .get(threadsAtom)
      .find(
        (thread) =>
          thread.id === activeThreadId && thread.environmentId === activeProject?.environmentId,
      );
    if (
      !activeProject ||
      !activeThreadId ||
      (hasServerThread && !current) ||
      (current &&
        (current.projectId !== activeProject.id || current.worktreePath !== activeWorktreePath))
    ) {
      toastManager.add({
        type: "warning",
        title: "This workspace has changed",
        description: "Reopen the branch picker to use the current checkout.",
      });
      return false;
    }
    if (current?.activeRunId || current?.sidebarWork?.running) {
      toastManager.add({
        type: "warning",
        title: "This thread is still working",
        description: "Wait for the turn to finish or stop it before changing the checkout.",
      });
      return false;
    }
    return true;
  }, [activeProject, activeThreadId, activeWorktreePath, hasServerThread]);

  const setThreadBranch = useCallback(
    async (branch: string | null, worktreePath: string | null) => {
      if (!activeThreadId) return false;
      if (hasServerThread) {
        try {
          const api = await environmentApi(activeProject?.environmentId);
          await api.orchestration.dispatchCommand({
            type: "thread.metadata.update",
            commandId: newCommandId(),
            threadId: activeThreadId,
            expectedWorktreePath: activeWorktreePath,
            branch,
            worktreePath,
          });
          setThreadBranchAction(activeThreadId, branch, worktreePath, environmentId);
          return true;
        } catch (err) {
          toastManager.add({
            type: "error",
            title: "Cannot update branch metadata",
            description: err instanceof Error ? err.message : String(err),
          });
        }
        return false;
      }

      const nextDraftEnvMode = resolveDraftEnvModeAfterBranchChange({
        nextWorktreePath: worktreePath,
        currentWorktreePath: activeWorktreePath,
        effectiveEnvMode,
      });
      setDraftThreadContext(threadId, {
        branch,
        worktreePath,
        envMode: nextDraftEnvMode,
      });
      return true;
    },
    [
      activeProject?.environmentId,
      activeThreadId,
      activeWorktreePath,
      effectiveEnvMode,
      environmentId,
      hasServerThread,
      setDraftThreadContext,
      setThreadBranchAction,
      threadId,
    ],
  );

  return {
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
  };
}
