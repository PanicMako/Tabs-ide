import { useAtomValue } from "@effect/atom-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GitBranchIcon } from "lucide-react";
import type { RepositoryIdentity } from "@tabs/contracts";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { environmentApi, getPrimaryEnvironmentId } from "~/connection/environmentApiRegistry";
import { invalidateGitQueries } from "~/lib/gitReactQuery";
import { randomUUID } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { projectsAtom } from "~/state/threads";
import type { Thread } from "~/types";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import GitNextStep from "../remoteMachines/gitHandoff/GitNextStep";

type Action = { kind: "push" | "pr" } | { kind: "fetch"; cwd: string };

function repositoryRemoteUrls(identity: RepositoryIdentity | null | undefined) {
  return {
    origin:
      identity?.origin?.remoteUrl ??
      (identity?.locator.remoteName === "origin" ? identity.locator.remoteUrl : null),
    upstream: identity?.locator.remoteName === "upstream" ? identity.locator.remoteUrl : null,
  };
}

function remoteGitError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (
    (typeof error === "object" &&
      error !== null &&
      "reason" in error &&
      error.reason === "authentication_failed") ||
    /authentication_failed|authentication failed|permission denied \(publickey\)|could not read username|terminal prompts disabled|not authenticated/i.test(
      message,
    )
  ) {
    return "Set up Git credentials on the T3 machine and try again.";
  }
  return message;
}

function T3GitHandoffClassic({
  branch,
  cwd,
  environmentId,
  thread,
  allowPullRequests,
}: {
  branch: string;
  cwd: string;
  environmentId: string;
  thread: Thread;
  allowPullRequests: boolean;
}) {
  const projects = useAtomValue(projectsAtom);
  const queryClient = useQueryClient();
  const primary = getPrimaryEnvironmentId();
  const project = projects.find(
    (candidate) => candidate.id === thread.projectId && candidate.environmentId === environmentId,
  );
  const { origin, upstream } = repositoryRemoteUrls(project?.repositoryIdentity);
  const matchingKeys = [origin, upstream].flatMap((url) =>
    url ? [normalizeGitRemoteUrl(url)] : [],
  );
  const localProjects = projects.filter((candidate) => {
    const identity = candidate.repositoryIdentity;
    return (
      (candidate.environmentId === primary || candidate.environmentId === undefined) &&
      identity &&
      [identity.canonicalKey, identity.origin?.canonicalKey].some(
        (key) => key && matchingKeys.includes(key),
      )
    );
  });

  const operation = useMutation({
    mutationFn: async (action: Action) => {
      const api = await environmentApi(environmentId);
      const refs = await api.vcs.listRefs({ cwd, query: branch, refKind: "local", refresh: true });
      const ref = refs.refs.find((candidate) => candidate.name === branch && candidate.current);
      if (!refs.isRepo || !ref) throw new Error("The T3 worktree is no longer on this branch.");

      if (action.kind === "fetch") {
        const upstreamRef = ref.upstreamRef;
        const remoteUrl = upstreamRef?.startsWith("refs/remotes/origin/")
          ? origin
          : upstreamRef?.startsWith("refs/remotes/upstream/")
            ? upstream
            : !upstreamRef
              ? (origin ?? upstream)
              : null;
        if (!remoteUrl)
          throw new Error("This branch needs an origin or upstream remote to be fetched locally.");
        const publishedBranch =
          upstreamRef?.replace(/^refs\/remotes\/(?:origin|upstream)\//, "") ?? branch;
        if (publishedBranch !== branch) {
          throw new Error("This T3 branch tracks a different branch on its Git remote.");
        }
        await ensureNativeApi().git.fetch({
          cwd: action.cwd,
          branchHandoff: { branch, remoteUrl },
        });
        return null;
      }

      return api.git.runStackedAction({
        actionId: randomUUID(),
        cwd,
        action: action.kind === "push" ? "commit_push" : "commit_push_pr",
        commitMessage: "Apply changes from Tabs",
        projectId: thread.projectId,
        threadId: thread.id,
      });
    },
    onSuccess: (result, action) => {
      if (action.kind === "fetch") void invalidateGitQueries(queryClient);
      const url = result?.pr.url;
      toastManager.add({
        type: "success",
        title:
          action.kind === "fetch"
            ? "Branch fetched locally"
            : action.kind === "push"
              ? "Branch pushed from T3"
              : "Pull request ready",
        description: branch,
        ...(url && /^https?:\/\//i.test(url)
          ? {
              actionProps: {
                children: "View PR",
                onClick: () =>
                  void ensureNativeApi()
                    .shell.openExternal(url)
                    .catch((error: unknown) => {
                      toastManager.add({
                        type: "error",
                        title: "Could not open the pull request",
                        description: String(error),
                      });
                    }),
              },
            }
          : {}),
      });
    },
    onError: (error, action) => {
      toastManager.add({
        type: "error",
        title:
          action.kind === "fetch"
            ? "Could not fetch branch locally"
            : action.kind === "push"
              ? "Could not push branch"
              : "Could not open a pull request",
        description: action.kind === "fetch" ? error.message : remoteGitError(error),
      });
    },
  });

  return (
    <Menu>
      <MenuTrigger
        disabled={operation.isPending}
        aria-busy={operation.isPending}
        className="surface-control flex h-8 max-w-40 items-center gap-1.5 rounded-control px-2 text-xs text-muted-foreground"
        aria-label={`Git handoff for ${branch}`}
        title={branch}
      >
        <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{branch}</span>
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => operation.mutate({ kind: "push" })}>
          <span className="flex flex-col">
            <span>Push branch</span>
            <span className="text-xs text-muted-foreground">Commit changes and push from T3</span>
          </span>
        </MenuItem>
        {allowPullRequests && (
          <MenuItem onClick={() => operation.mutate({ kind: "pr" })}>
            <span className="flex flex-col">
              <span>Open PR</span>
              <span className="text-xs text-muted-foreground">
                Commit and push from T3, then open a pull request
              </span>
            </span>
          </MenuItem>
        )}
        {localProjects.map(({ id, name, cwd: localCwd }) => (
          <MenuItem key={id} onClick={() => operation.mutate({ kind: "fetch", cwd: localCwd })}>
            <span className="flex flex-col">
              <span>Fetch branch locally</span>
              <span className="text-xs text-muted-foreground" title={localCwd}>
                {name}
              </span>
            </span>
          </MenuItem>
        ))}
        {localProjects.length === 0 && (
          <MenuItem disabled title="Add the matching Git repository as a local project.">
            Fetch branch locally
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function T3GitHandoff(props: Parameters<typeof T3GitHandoffClassic>[0]) {
  return <GitNextStep thread={props.thread} environmentId={props.environmentId} />;
}
