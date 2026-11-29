import type { ThreadId } from "@tabs/contracts";
import { useQuery } from "@tanstack/react-query";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { useEnvironmentKind } from "~/connection/environmentKind";
import { useActiveProjectTarget } from "~/hooks/useActiveProjectTarget";

export const taskFolderQueryKey = (scope: string) => ["workspace", "task-folder", scope] as const;

export function useTaskFolderRepositories(threadId?: ThreadId | null) {
  const target = useActiveProjectTarget(threadId);
  const environmentId = target?.environmentId ?? undefined;
  const isT3 = useEnvironmentKind(environmentId) === "t3";
  const taskTarget =
    !isT3 && target?.threadId && target.cwd !== target.projectCwd
      ? { projectId: target.projectId, threadId: target.threadId }
      : null;
  const taskScope = JSON.stringify([
    environmentId,
    taskTarget?.projectId,
    taskTarget?.threadId,
    target?.cwd,
  ]);
  const taskFolderQuery = useQuery({
    queryKey: taskFolderQueryKey(taskScope),
    queryFn: async () => {
      if (!taskTarget) return null;
      const api = await environmentApi(environmentId);
      return api.workspace.taskFolder(taskTarget);
    },
    enabled: taskTarget !== null,
    retry: false,
  });
  const taskFolder = taskFolderQuery.data;
  const repositories = taskFolder
    ? [
        ...(taskFolder.projectIsWorktree
          ? [
              {
                name: target?.projectName ?? "Project",
                path: taskFolder.projectRoot,
                cwd: taskFolder.projectPath,
                baseRef: taskFolder.baseRef,
              },
            ]
          : []),
        ...taskFolder.repositories.map((repository) => ({
          name: repository.name,
          path: repository.repositoryPath,
          cwd: repository.worktreePath,
          baseRef: repository.baseRef,
        })),
      ]
    : [];
  return {
    target,
    environmentId,
    taskTarget,
    taskScope,
    taskFolderQuery,
    taskFolder,
    repositories,
  };
}
