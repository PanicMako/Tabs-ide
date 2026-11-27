import {
  pullRequestHostOf,
  type EnvironmentId,
  type ProjectId,
  type PullRequestRef,
} from "@tabs/contracts";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import {
  canonicalRepositoryKey,
  sourceControlRepositorySelector,
} from "@tabs/shared/sourceControl";
import type { Project } from "../types";

export interface PullRequestLinkOrigin {
  readonly environmentId?: EnvironmentId | undefined;
  readonly projectId?: ProjectId | undefined;
}

export interface PullRequestLinkTarget {
  readonly environmentId: EnvironmentId;
  readonly projectName: string;
  readonly reference: PullRequestRef & { readonly host: string };
  readonly url: string;
}

export function resolvePullRequestLinkTarget(
  url: string,
  projects: readonly Pick<Project, "id" | "name" | "environmentId" | "repositoryIdentity">[],
  origin?: PullRequestLinkOrigin,
  preferredProjectId?: ProjectId | null,
): PullRequestLinkTarget | null {
  const parsedUrl = URL.parse(url);
  if (!parsedUrl || parsedUrl.username || parsedUrl.password) return null;
  const linksByProvider = new Map<string, ReturnType<typeof parseChangeRequestUrl>>();
  const candidates: PullRequestLinkTarget[] = [];
  for (const project of projects) {
    const { environmentId, repositoryIdentity: identity } = project;
    if (!environmentId || (origin?.environmentId && environmentId !== origin.environmentId))
      continue;
    if (!identity?.provider) continue;
    const provider = identity.provider;
    if (!linksByProvider.has(provider)) {
      linksByProvider.set(provider, parseChangeRequestUrl(url, provider));
    }
    const link = linksByProvider.get(provider);
    if (!link) continue;
    const canonicalKey = canonicalRepositoryKey(identity.canonicalKey.toLowerCase());
    if (canonicalKey !== canonicalRepositoryKey(`${link.host}/${link.repository}`)) continue;
    if (provider === "forgejo") {
      const webHost = identity.webUrl ? URL.parse(identity.webUrl)?.host.toLowerCase() : undefined;
      if ((webHost ?? pullRequestHostOf(identity, "forgejo")) !== link.authority) continue;
    }
    const repository = sourceControlRepositorySelector(identity);
    if (!repository) continue;
    candidates.push({
      environmentId,
      projectName: project.name,
      reference: {
        projectId: project.id,
        host:
          provider === "azure-devops"
            ? pullRequestHostOf(identity, provider)
            : (link.authority ?? link.host),
        repository,
        number: link.number,
      },
      url,
    });
  }
  const preferred = origin?.projectId ?? preferredProjectId;
  return (
    candidates.find((candidate) => candidate.reference.projectId === preferred) ??
    candidates[0] ??
    null
  );
}

type PullRequestLinkHost = (url: string, origin?: PullRequestLinkOrigin) => boolean;
type CompanionPullRequestLinkHost = (target: PullRequestLinkTarget) => boolean;

let linkHost: PullRequestLinkHost | null = null;
let companionHost: CompanionPullRequestLinkHost | null = null;

export function registerPullRequestLinkHost(host: PullRequestLinkHost): () => void {
  linkHost = host;
  return () => {
    if (linkHost === host) linkHost = null;
  };
}

export function registerCompanionPullRequestLinkHost(
  host: CompanionPullRequestLinkHost,
): () => void {
  companionHost = host;
  return () => {
    if (companionHost === host) companionHost = null;
  };
}

export function openLinkedPullRequestInCompanion(target: PullRequestLinkTarget): boolean {
  return companionHost?.(target) ?? false;
}

export function openPullRequestLink(url: string, origin?: PullRequestLinkOrigin): boolean {
  return linkHost?.(url, origin) ?? false;
}

export function pullRequestLinkOrigin(
  target?: EventTarget | null,
): PullRequestLinkOrigin | undefined {
  if (typeof Element === "undefined" || !(target instanceof Element)) return undefined;
  const context = target.closest<HTMLElement>("[data-issue-environment][data-issue-project]");
  if (!context) return undefined;
  return {
    environmentId: context.dataset.issueEnvironment as EnvironmentId | undefined,
    projectId: context.dataset.issueProject as ProjectId | undefined,
  };
}
