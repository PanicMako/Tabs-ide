import type { IssueLink, IssueRef } from "@tabs/contracts";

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
