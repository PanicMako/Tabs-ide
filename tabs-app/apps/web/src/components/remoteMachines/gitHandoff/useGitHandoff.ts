import { useAtomValue } from "@effect/atom-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { threadPullRequestsOf, visibleThreadPullRequests } from "@tabs/shared/threadPullRequests";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import {
  environmentApi,
  getPrimaryEnvironmentId,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { useEnvironmentKind } from "~/connection/environmentKind";
import { useConfirm } from "~/hooks/useConfirm";
import { gitStatusQueryOptions, invalidateGitQueries } from "~/lib/gitReactQuery";
import { randomUUID } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { projectsAtom } from "~/state/threads";
import type { Thread } from "~/types";
import { toastManager } from "../../ui/toast";
import {
  explainHandoffError,
  pullRequestNumber,
  repositoryRemoteUrls,
  type HandoffAction,
  type HandoffProblem,
} from "./handoffModel";

/* Session memory for what each action reported, so closing a popover keeps the real result on
   screen. Keyed per thread branch; nothing here is invented. */
interface Session {
  readonly busy: HandoffAction | null;
  readonly problems: Readonly<Partial<Record<HandoffAction, HandoffProblem>>>;
  readonly pushed: boolean;
  readonly pr: { readonly url: string; readonly number: number | null } | null;
  readonly fetchedTo: string | null;
}
const EMPTY_SESSION: Session = {
  busy: null,
  problems: {},
  pushed: false,
  pr: null,
  fetchedTo: null,
};
const sessions = new Map<string, Session>();
const listeners = new Set<() => void>();
function patchSession(key: string, patch: Partial<Session>) {
  sessions.set(key, { ...(sessions.get(key) ?? EMPTY_SESSION), ...patch });
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export type FetchBlocker = "tabs-remote" | "no-local-project" | "not-pushed" | "local-changes";

/**
 * Everything the Git handoff button shows and does, read from the real Git and thread APIs.
 * Fetching a branch to this Mac exists only for T3 remotes (the server accepts t3/ branches
 * only); push and pull request work on any environment that runs the stacked git action.
 */
export function useGitHandoff(thread: Thread | undefined, environmentId: string | undefined) {
  const queryClient = useQueryClient();
  const kind = useEnvironmentKind(environmentId);
  const isT3 = kind === "t3";
  const branch = thread?.branch ?? null;
  const cwd = thread?.worktreePath ?? null;
  const available = Boolean(thread && environmentId && branch && cwd);
  const key = `${environmentId ?? ""}:${thread?.id ?? ""}:${branch ?? ""}`;
  const session = useSyncExternalStore(
    subscribe,
    () => sessions.get(key) ?? EMPTY_SESSION,
    () => EMPTY_SESSION,
  );
  const { confirm, confirmDialog } = useConfirm();
  const asking = useRef(false);

  const machine = useAtomValue(
    remoteEnvironmentConfigsAtom,
    (configs) =>
      (environmentId ? configs.get(environmentId)?.environment.label : undefined) ??
      "the other machine",
  );
  const allowPullRequests = useAtomValue(
    remoteEnvironmentConfigsAtom,
    (configs) =>
      !isT3 ||
      (environmentId !== undefined &&
        configs.get(environmentId)?.environment.capabilities.pullRequests === true),
  );
  const running = Boolean(thread?.sidebarWork?.running || thread?.activeRunId);

  /* Branch state on the machine that holds the work. */
  const refs = useQuery({
    queryKey: ["remote-machines", "git", "refs", environmentId, cwd, branch],
    enabled: available,
    staleTime: 10_000,
    queryFn: async () => {
      const api = await environmentApi(environmentId!);
      const result = await api.vcs.listRefs({ cwd: cwd!, query: branch!, refKind: "local" });
      return result.refs.find((ref) => ref.name === branch && ref.current) ?? null;
    },
  });
  const status = useQuery({
    ...gitStatusQueryOptions(available && !isT3 ? cwd : null, environmentId),
  });

  /* Matching projects on this Mac, for fetching. */
  const projects = useAtomValue(projectsAtom);
  const primary = getPrimaryEnvironmentId();
  const project = projects.find(
    (candidate) => candidate.id === thread?.projectId && candidate.environmentId === environmentId,
  );
  const { origin, upstream } = repositoryRemoteUrls(project?.repositoryIdentity);
  const matchingKeys = [origin, upstream].flatMap((url) =>
    url ? [normalizeGitRemoteUrl(url)] : [],
  );
  const localProjects = useMemo(
    () =>
      projects.filter((candidate) => {
        const identity = candidate.repositoryIdentity;
        return (
          (candidate.environmentId === primary || candidate.environmentId === undefined) &&
          identity &&
          [identity.canonicalKey, identity.origin?.canonicalKey].some(
            (value) => value && matchingKeys.includes(value),
          )
        );
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projects, primary, matchingKeys.join("|")],
  );
  const localProject = localProjects[0] ?? null;
  const canFetchHere = isT3 && Boolean(branch?.startsWith("t3/"));

  const localStatus = useQuery({
    ...gitStatusQueryOptions(
      canFetchHere && localProject ? localProject.cwd : null,
      primary ?? undefined,
    ),
  });
  const localRefs = useQuery({
    queryKey: ["remote-machines", "git", "local-has-branch", localProject?.cwd, branch],
    enabled: canFetchHere && Boolean(localProject && primary && branch),
    staleTime: 10_000,
    queryFn: async () => {
      const api = await environmentApi(primary!);
      const result = await api.vcs.listRefs({
        cwd: localProject!.cwd,
        query: branch!,
        refKind: "remote",
      });
      return result.refs.some(
        (ref) => ref.isRemote === true && (ref.name === branch || ref.name.endsWith(`/${branch}`)),
      );
    },
  });

  /* Derived state. */
  const ahead = status.data?.aheadCount ?? null;
  const hasUpstream = refs.data?.upstreamRef != null || status.data?.hasUpstream === true;
  /* New commits after a push put the branch back to "not pushed"; the session flag only bridges
     the moment before the status query catches up (and T3 machines, where no count exists). */
  const noUnpushed = ahead === null || ahead === 0;
  const pushed = (session.pushed || hasUpstream) && noUnpushed;
  const linked = thread ? visibleThreadPullRequests(threadPullRequestsOf(thread))[0] : undefined;
  const prUrl = session.pr?.url ?? linked?.url ?? status.data?.pr?.url ?? null;
  const prNumber = session.pr
    ? session.pr.number
    : linked
      ? linked.number
      : (status.data?.pr?.number ?? null);
  const pr = useMemo(
    () => (prUrl ? { url: prUrl, number: prNumber ?? null } : null),
    [prUrl, prNumber],
  );
  const onThisMac = localRefs.data === true || session.fetchedTo !== null;
  const fetchBlocker: FetchBlocker | null = !canFetchHere
    ? "tabs-remote"
    : !localProject
      ? "no-local-project"
      : !pushed
        ? "not-pushed"
        : localStatus.data?.hasWorkingTreeChanges
          ? "local-changes"
          : null;

  /* Until the first answers arrive "not pushed" would be a guess, so the controls wait. */
  const loading =
    available &&
    (refs.isPending ||
      (!isT3 && status.isPending) ||
      (canFetchHere && Boolean(localProject) && localRefs.isPending));

  const next: HandoffAction | null = !pushed
    ? "push"
    : allowPullRequests && !pr
      ? "pr"
      : canFetchHere && !onThisMac
        ? "fetch"
        : null;

  const run = useCallback(
    async (action: HandoffAction) => {
      if (!thread || !environmentId || !branch || !cwd) return;
      patchSession(key, {
        busy: action,
        problems: { ...(sessions.get(key) ?? EMPTY_SESSION).problems, [action]: undefined },
      });
      try {
        const api = await environmentApi(environmentId);
        if (action === "fetch") {
          const refsNow = await api.vcs.listRefs({
            cwd,
            query: branch,
            refKind: "local",
            refresh: true,
          });
          const ref = refsNow.refs.find((c) => c.name === branch && c.current);
          if (!refsNow.isRepo || !ref)
            throw new Error("The T3 worktree is no longer on this branch.");
          const upstreamRef = ref.upstreamRef;
          const remoteUrl = upstreamRef?.startsWith("refs/remotes/origin/")
            ? origin
            : upstreamRef?.startsWith("refs/remotes/upstream/")
              ? upstream
              : !upstreamRef
                ? (origin ?? upstream)
                : null;
          if (!remoteUrl)
            throw new Error(
              "This branch needs an origin or upstream remote to be fetched locally.",
            );
          const published =
            upstreamRef?.replace(/^refs\/remotes\/(?:origin|upstream)\//, "") ?? branch;
          if (published !== branch)
            throw new Error("This T3 branch tracks a different branch on its Git remote.");
          if (!localProject) throw new Error("No matching project on this Mac.");
          await ensureNativeApi().git.fetch({
            cwd: localProject.cwd,
            branchHandoff: { branch, remoteUrl },
          });
          patchSession(key, { fetchedTo: localProject.name });
          await Promise.allSettled([invalidateGitQueries(queryClient), localRefs.refetch()]);
          patchSession(key, { busy: null });
          toastManager.add({
            type: "success",
            title: "Branch is on this Mac",
            description: `${branch} in ${localProject.name}`,
          });
          return;
        }
        const result = await api.git.runStackedAction({
          actionId: randomUUID(),
          cwd,
          action: action === "push" ? "commit_push" : "commit_push_pr",
          commitMessage: "Apply changes from Tabs",
          projectId: thread.projectId,
          threadId: thread.id,
        });
        const url = result.pr.url;
        patchSession(key, {
          pushed: true,
          ...(action === "pr" && url
            ? { pr: { url, number: result.pr.number ?? pullRequestNumber(url) } }
            : {}),
        });
        /* Keep "Working" up until the refreshed Git state is in, so the next step is right. */
        await Promise.allSettled([invalidateGitQueries(queryClient), refs.refetch()]);
        patchSession(key, { busy: null });
        toastManager.add({
          type: "success",
          title: action === "push" ? "Branch pushed" : "Pull request ready",
          description: branch,
          ...(url && /^https?:\/\//i.test(url)
            ? {
                actionProps: {
                  children: "View PR",
                  onClick: () =>
                    void ensureNativeApi()
                      .shell.openExternal(url)
                      .catch(() => undefined),
                },
              }
            : {}),
        });
      } catch (error) {
        patchSession(key, {
          busy: null,
          problems: {
            ...(sessions.get(key) ?? EMPTY_SESSION).problems,
            [action]: explainHandoffError(action, error, machine, branch),
          },
        });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [thread, environmentId, branch, cwd, key, origin, upstream, localProject, machine, queryClient],
  );

  /** Push and pull requests publish work, so they ask first. Fetching only reads. */
  const start = useCallback(
    async (action: HandoffAction) => {
      if ((sessions.get(key) ?? EMPTY_SESSION).busy || asking.current) return;
      if (action !== "fetch") {
        asking.current = true;
        const ok = await confirm(
          action === "push"
            ? `Push ${branch} from ${machine} to GitHub?\n\nAnything not yet committed on ${machine} is committed first, then the branch is published.`
            : `Push ${branch} from ${machine} and open a pull request?\n\nThe branch is published to GitHub and a pull request is created for it.`,
        );
        asking.current = false;
        if (!ok) return;
      }
      await run(action);
    },
    [branch, confirm, key, machine, run],
  );

  const openPr = useCallback(() => {
    if (!pr || !/^https?:\/\//i.test(pr.url)) return;
    void ensureNativeApi()
      .shell.openExternal(pr.url)
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: "Could not open the pull request",
          description: String(error),
        }),
      );
  }, [pr]);

  return {
    available,
    loading,
    isT3,
    machine,
    branch: branch ?? "",
    running,
    allowPullRequests,
    ahead,
    pushed,
    pr,
    onThisMac,
    fetchedTo: session.fetchedTo,
    canFetchHere,
    fetchBlocker,
    localProject,
    busy: session.busy,
    problems: session.problems,
    next,
    start,
    openPr,
    confirmDialog,
  };
}

export type GitHandoff = ReturnType<typeof useGitHandoff>;
