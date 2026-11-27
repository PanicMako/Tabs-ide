import type { IssueLink, IssueRef } from "@tabs/contracts";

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
