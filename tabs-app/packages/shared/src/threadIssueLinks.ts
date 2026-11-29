import type { IssueLink, IssueRef } from "@tabs/contracts";
import { normalizeGitRemoteUrl } from "./git.ts";
import { TANSTACK_SOURCE_HOST, canonicalRepositoryKey } from "./sourceControl.ts";

export const AZURE_DEVOPS_ISSUE_HOST = "dev.azure.com";

function azureDevOpsScope(organization: string, project: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/i.test(organization)) return null;
  if (
    !project ||
    project.length > 128 ||
    project.trim() !== project ||
    project.startsWith("@") ||
    project.startsWith("-") ||
    project === "." ||
    project === ".." ||
    /[\u0000-\u001f\u007f/\\]/u.test(project)
  )
    return null;
  return `${organization}/${project}`;
}

function decodedAzureScope(organization: string, project: string): string | null {
  try {
    return azureDevOpsScope(organization, decodeURIComponent(project));
  } catch {
    return null;
  }
}

/** Azure Boards scopes are projects, even when the Git project selects a particular repository. */
export function azureDevOpsIssueScopeFromRemote(remoteUrl: string): string | null {
  const remote = canonicalRepositoryKey(normalizeGitRemoteUrl(remoteUrl));
  const match = /^dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/[^/]+$/i.exec(remote);
  return match?.[1] && match[2] ? decodedAzureScope(match[1], match[2]) : null;
}

export function parseAzureDevOpsIssueUrl(url: URL): { scope: string; key: string } | null {
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const modern = url.hostname === AZURE_DEVOPS_ISSUE_HOST;
  const legacy = /^([a-z0-9][a-z0-9-]{0,49})\.visualstudio\.com$/i.exec(url.hostname);
  if (!modern && !legacy) return null;
  const match = modern
    ? /^\/([^/]+)\/([^/]+)\/_workitems\/edit\/([1-9]\d{0,9})\/?$/i.exec(url.pathname)
    : /^\/(?:defaultcollection\/)?([^/]+)\/_workitems\/edit\/([1-9]\d{0,9})\/?$/i.exec(
        url.pathname,
      );
  const organization = modern ? match?.[1] : legacy?.[1];
  const project = modern ? match?.[2] : match?.[1];
  const key = modern ? match?.[3] : match?.[2];
  const scope = organization && project ? decodedAzureScope(organization, project) : null;
  return scope && key ? { scope, key } : null;
}

export function parseTanStackSourceIssueUrl(url: URL): { scope: string; key: string } | null {
  if (
    url.protocol !== "https:" ||
    url.host !== TANSTACK_SOURCE_HOST ||
    url.username ||
    url.password
  )
    return null;
  const match = /^\/(?:@|%40)([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/issues\/([1-9]\d{0,11})\/?$/iu.exec(
    url.pathname,
  );
  const [, owner, name, key] = match ?? [];
  return owner && name && key && owner !== "." && owner !== ".." && name !== "." && name !== ".."
    ? { scope: `${owner}/${name}`, key }
    : null;
}

/** GitLab issue URLs use a separator after the full namespace, including subgroups. */
export function parseGitLabIssuePath(pathname: string): { scope: string; key: string } | null {
  const match = /^\/(.+)\/-\/issues\/([1-9]\d{0,11})\/?$/.exec(pathname);
  return match?.[1] && match[2] && isGitLabProjectPath(match[1])
    ? { scope: match[1], key: match[2] }
    : null;
}

export function isGitLabProjectPath(value: string): boolean {
  return /^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)+$/i.test(value);
}

export function isForgejoHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "codeberg.org" ||
    host.split(".").includes("forgejo") ||
    host.split(".").includes("gitea")
  );
}

export function isForgejoRepositorySlug(value: string): boolean {
  const segments = value.split("/");
  return (
    segments.length === 2 &&
    segments.every(
      (segment) => segment.length > 0 && segment !== "." && segment !== ".." && !/\s/.test(segment),
    )
  );
}

export function parseForgejoIssuePath(
  pathname: string,
  basePath = "",
): { scope: string; key: string } | null {
  const normalizedBase = basePath.replace(/^\/+|\/+$/g, "");
  let relative = pathname;
  if (normalizedBase.length > 0) {
    const prefix = `/${normalizedBase}/`;
    if (!relative.toLowerCase().startsWith(prefix.toLowerCase())) return null;
    relative = relative.slice(prefix.length - 1);
  }
  const match = /^\/([^/\s]+)\/([^/\s]+)\/issues\/([1-9]\d{0,11})\/?$/.exec(relative);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const scope = `${match[1]}/${match[2]}`;
  return isForgejoRepositorySlug(scope) ? { scope, key: match[3] } : null;
}

export interface ThreadIssueLinks {
  readonly linkedIssue?: IssueRef | null;
  readonly issueLinks?: readonly IssueLink[];
}

// projectId selects the local tracker connection. The tracker identity is shared across
// project tabs that point to the same repository or team.
export function sameThreadIssue(left: IssueRef | null | undefined, right: IssueRef): boolean {
  return (
    left?.tracker === right.tracker &&
    left.host.toLowerCase() === right.host.toLowerCase() &&
    left.scope.toLowerCase() === right.scope.toLowerCase() &&
    left.key.toLowerCase() === right.key.toLowerCase()
  );
}

export function threadIssueIdentity(ref: IssueRef): string {
  return JSON.stringify([
    ref.tracker,
    ref.host.toLowerCase(),
    ref.scope.toLowerCase(),
    ref.key.toLowerCase(),
  ]);
}

export function threadIssueLinksOf(thread: {
  readonly linkedIssue?: IssueRef | null | undefined;
  readonly issueLinks?: readonly IssueLink[] | undefined;
}): readonly IssueLink[] {
  return thread.issueLinks ?? (thread.linkedIssue ? [{ ref: thread.linkedIssue }] : []);
}

export function replacePrimaryThreadIssue(
  thread: Parameters<typeof threadIssueLinksOf>[0],
  replacement: IssueRef | null,
): ThreadIssueLinks {
  const links = threadIssueLinksOf(thread);
  const previous = thread.linkedIssue;
  if (replacement && previous && sameThreadIssue(previous, replacement)) {
    return {
      linkedIssue: replacement,
      ...(thread.issueLinks === undefined
        ? {}
        : {
            issueLinks: links.map((link) =>
              sameThreadIssue(link.ref, previous) ? { ...link, ref: replacement } : link,
            ),
          }),
    };
  }
  const existing = replacement
    ? links.find((link) => sameThreadIssue(link.ref, replacement))
    : undefined;
  const others = links.filter(
    (link) =>
      !(previous && sameThreadIssue(link.ref, previous)) &&
      !(replacement && sameThreadIssue(link.ref, replacement)),
  );
  return {
    linkedIssue: replacement,
    issueLinks: replacement ? [{ ...existing, ref: replacement }, ...others] : others,
  };
}
