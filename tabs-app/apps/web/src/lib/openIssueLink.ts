import type { EnvironmentId, IssueRef, IssueScopeRef, ProjectId } from "@tabs/contracts";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { parseGitLabIssuePath } from "@tabs/shared/threadIssueLinks";
import type { Project } from "../types";

type IssueLinkProject = Project & { environmentId: EnvironmentId };

export interface IssueLinkOrigin {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export interface IssueLinkTarget {
  readonly tracker: IssueRef["tracker"];
  readonly host: string;
  readonly scope: string;
  readonly url: string;
}

export function parseIssueLink(value: string): IssueLinkTarget | null {
  if (value.length > 4096) return null;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password) return null;
  const gitlab = parseGitLabIssuePath(url.pathname);
  if (gitlab) return { tracker: "gitlab", host: url.host, scope: gitlab.scope, url: url.href };
  if (url.port) return null;
  if (url.hostname === "linear.app") {
    const match = /^\/[a-z0-9_-]+\/issue\/([a-z0-9_-]+)-[1-9]\d*(?:\/[^/]+)?\/?$/i.exec(
      url.pathname,
    );
    return match?.[1]
      ? { tracker: "linear", host: url.hostname, scope: match[1], url: url.href }
      : null;
  }
  const match = /^\/([a-z0-9-]+\/[a-z0-9_.-]+)\/issues\/[1-9]\d*\/?$/i.exec(url.pathname);
  return match?.[1]
    ? { tracker: "github", host: url.hostname, scope: match[1], url: url.href }
    : null;
}

export async function resolveIssueLink(
  target: IssueLinkTarget,
  origin: IssueLinkOrigin,
  projects: readonly Project[],
  resolve: (project: IssueLinkProject, target: IssueLinkTarget) => Promise<IssueRef | null>,
  knownTrackers: (project: IssueLinkProject) => readonly IssueScopeRef[],
): Promise<{ readonly project: IssueLinkProject; readonly issue: IssueRef } | null> {
  const expectedRepository = `${target.host}/${target.scope.toLowerCase()}`;
  const candidates = projects.filter((project): project is IssueLinkProject => {
    if (project.environmentId !== origin.environmentId) return false;
    if (project.id === origin.projectId) return true;
    if (
      knownTrackers({ ...project, environmentId: origin.environmentId }).some((tracker) =>
        matchesIssueTracker(tracker, target),
      )
    )
      return true;
    if (target.tracker === "linear") return true;
    if (!project.repositoryIdentity) return false;
    const identity = project.repositoryIdentity;
    const targetRepository = new URL(target.url).hostname + "/" + target.scope.toLowerCase();
    return [
      identity.canonicalKey,
      identity.origin?.canonicalKey,
      normalizeGitRemoteUrl(identity.locator.remoteUrl),
    ].some(
      (value) =>
        value?.toLowerCase() === expectedRepository ||
        (target.tracker === "gitlab" && value?.toLowerCase() === targetRepository),
    );
  });
  const priority = (project: IssueLinkProject) => {
    if (project.id === origin.projectId) return 2;
    return knownTrackers(project).some((tracker) => matchesIssueTracker(tracker, target)) ? 1 : 0;
  };
  candidates.sort((left, right) => priority(right) - priority(left));
  for (const project of candidates) {
    const issue = await resolve(project, target);
    if (issue) return { project, issue };
  }
  return null;
}

export function matchesIssueTracker(tracker: IssueScopeRef, target: IssueLinkTarget): boolean {
  return (
    tracker.tracker === target.tracker &&
    tracker.host.toLowerCase() === target.host &&
    tracker.scope.toLowerCase() === target.scope.toLowerCase()
  );
}

type IssueLinkHost = (target: IssueLinkTarget, origin: IssueLinkOrigin) => Promise<boolean>;
let host: IssueLinkHost | null = null;

export function registerIssueLinkHost(handler: IssueLinkHost): () => void {
  host = handler;
  return () => {
    if (host === handler) host = null;
  };
}

type IssueLinkEvent = {
  readonly target?: EventTarget | null;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly button?: number;
};

export function openIssueLinkFromEvent(
  url: string,
  event?: IssueLinkEvent | null,
): Promise<boolean> | null {
  if (
    host === null ||
    !event ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    (event.button ?? 0) !== 0 ||
    !(event.target instanceof Element)
  )
    return null;
  const context = event.target.closest<HTMLElement>("[data-issue-environment][data-issue-project]");
  const projectId = context?.dataset.issueProject as ProjectId | undefined;
  const environmentId = context?.dataset.issueEnvironment as EnvironmentId | undefined;
  const target = projectId && environmentId ? parseIssueLink(url) : null;
  return target && projectId && environmentId ? host(target, { projectId, environmentId }) : null;
}
