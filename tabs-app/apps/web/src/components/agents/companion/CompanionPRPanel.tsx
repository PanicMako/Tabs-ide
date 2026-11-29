import "~/components/git/GitToolV2.css";
import type { ThreadId } from "@tabs/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CompanionEmpty } from "./CompanionChrome";
import { CompanionState } from "./CompanionState";
import { memo, useState } from "react";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import { newCommandId } from "~/lib/utils";
import { GitForkIcon } from "lucide-react";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Button } from "~/components/ui/button";
import { useTaskFolderRepositories } from "./useTaskFolderRepositories";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { PRsPanel } from "~/components/git/PRsPanel";
import { GitApiProvider, gitWorkspaceScopeKey } from "~/components/git/gitApiContext";

import { toastManager } from "~/components/ui/toast";
import { CreatePRModal } from "~/components/git/gitModals";
import {
  gitStatusQueryOptions,
  gitBranchesQueryOptions,
  invalidateGitQueries,
} from "~/lib/gitReactQuery";
import { toGitUserFacingErrorMessage } from "~/lib/gitErrorMessages";

export const CompanionPRPanel = memo(function CompanionPRPanel({
  threadId,
}: {
  threadId?: ThreadId | null | undefined;
}) {
  const {
    target,
    environmentId,
    taskTarget,
    taskScope,
    taskFolderQuery,
    taskFolder,
    repositories,
  } = useTaskFolderRepositories(threadId);
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<{ scope: string; cwd: string } | null>(null);
  const selectedRepository =
    repositories.find(
      (repository) => selection?.scope === taskScope && selection.cwd === repository.cwd,
    ) ?? repositories[0];
  const cwd = taskFolder
    ? (selectedRepository?.cwd ?? null)
    : !taskTarget || taskFolder === null
      ? (target?.cwd ?? null)
      : null;
  const [creatingAt, setCreatingAt] = useState<string | null>(null);
  const status = useQuery(gitStatusQueryOptions(cwd, environmentId));
  const branches = useQuery(gitBranchesQueryOptions(cwd, environmentId));

  const apiQuery = useQuery({
    queryKey: ["companion-git-api", environmentId ?? null],
    queryFn: () => environmentApi(environmentId),
    enabled: cwd !== null,
  });

  if (taskTarget && taskFolderQuery.isPending) {
    return (
      <CompanionState kind="loading">Loading task repositories…</CompanionState>
    );
  }
  if (taskTarget && taskFolderQuery.isError) {
    return (
      <CompanionState
        kind="error"
        title="Could not load the task repositories"
        action={
          <Button size="sm" variant="outline" onClick={() => void taskFolderQuery.refetch()}>
            Retry
          </Button>
        }
      >
        {toGitUserFacingErrorMessage(taskFolderQuery.error)}
      </CompanionState>
    );
  }

  if (!target || !cwd) {
    return (
      <CompanionEmpty kind="pr" title="Pick a repository">
        Open a project to browse and create pull requests.
      </CompanionEmpty>
    );
  }

  // Pull requests come from the host and do not need git status first: the list starts loading
  // at once and the branch name fills in when status arrives.
  if (apiQuery.isPending)
    return (
      <CompanionState kind="loading">Loading repository...</CompanionState>
    );
  const error = apiQuery.error;
  if (error)
    return (
      <CompanionState
        kind="error"
        title="Could not open the repository"
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void apiQuery.refetch();
              void status.refetch();
            }}
          >
            Retry
          </Button>
        }
      >
        {toGitUserFacingErrorMessage(error)}
      </CompanionState>
    );
  const api = apiQuery.data ?? null;
  const branchName = status.isPending ? "" : (status.data?.branch ?? "Detached HEAD");
  const scopeKey = gitWorkspaceScopeKey(environmentId, cwd);
  const creationScope = JSON.stringify([scopeKey, target.threadId]);

  return (
    <div className="companion-workspace companion-pr">
      <div className="git-tool-v2 flex min-h-0 flex-1 flex-col overflow-auto">
        {selectedRepository && (
          <div className="shrink-0 px-3 py-2">
            <Select
              value={selectedRepository.cwd}
              onValueChange={(value) => {
                if (!value) return;
                setCreatingAt(null);
                setSelection({ scope: taskScope, cwd: value });
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label="Pull request repository"
                className="w-auto max-w-full"
                title={selectedRepository.path}
              >
                <GitForkIcon aria-hidden="true" className="size-3.5" />
                <SelectValue>{selectedRepository.name}</SelectValue>
              </SelectTrigger>
              <SelectPopup className="max-w-96">
                {repositories.map((repository) => (
                  <SelectItem key={repository.cwd} value={repository.cwd}>
                    <span className="truncate" title={repository.path}>
                      {repository.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        )}
        <GitApiProvider key={scopeKey} api={api} scopeKey={scopeKey}>
          <PRsPanel
            compact
            cwd={cwd}
            projectId={target.projectId}
            environmentId={environmentId}
            separateRepository={
              selectedRepository !== undefined && selectedRepository.path !== target.projectCwd
            }
            branchName={branchName}
            onOpenCreatePR={() => {
              setCreatingAt(creationScope);
            }}
          />
          {creatingAt === creationScope && (
            <>
              <CreatePRModal
                currentBranch={branchName}
                branches={branches.data?.branches ?? []}
                cwd={cwd}
                onClose={() => setCreatingAt(null)}
                onCreate={async (pr) => {
                  if (!api) return;
                  try {
                    const { pullRequest } = await api.git.createPullRequest({
                      cwd,
                      title: pr.title,
                      body: pr.body,
                      headBranch: pr.head,
                      baseBranch: pr.base,
                      draft: pr.draft,
                    });
                    setCreatingAt(null);
                    if (
                      taskFolder &&
                      selectedRepository &&
                      target.threadId &&
                      pr.head === taskFolder.branch
                    ) {
                      const key = parseChangeRequestUrl(pullRequest.url);
                      if (key?.number === pullRequest.number) {
                        await api.orchestration
                          .dispatchCommand({
                            type: "thread.pull-request.link",
                            commandId: newCommandId(),
                            threadId: target.threadId,
                            ...key,
                            url: pullRequest.url,
                            repositoryPath: selectedRepository.path,
                            expectedWorkspace: {
                              projectId: target.projectId,
                              worktreePath: taskFolder.projectPath,
                              branch: taskFolder.branch,
                            },
                            source: "created",
                          })
                          .catch((error: unknown) => {
                            toastManager.add({
                              type: "warning",
                              title: "Pull request created. Could not link it to the thread.",
                              description: toGitUserFacingErrorMessage(error),
                            });
                          });
                      }
                    }
                    await invalidateGitQueries(queryClient);
                    toastManager.add({ type: "success", title: "Pull request created" });
                  } catch (error) {
                    toastManager.add({
                      type: "error",
                      title: "Pull request creation failed",
                      description: toGitUserFacingErrorMessage(error),
                    });
                  }
                }}
              />
            </>
          )}
        </GitApiProvider>
      </div>
    </div>
  );
});
