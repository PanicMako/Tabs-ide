import { sameThreadIssue } from "@tabs/shared/threadIssueLinks";
import type {
  EnvironmentId,
  IssueDetail,
  IssueListEntry,
  IssueRef,
  IssueScopeRef,
  IssueTrackerKind,
  ProjectId,
} from "@tabs/contracts";

export type IssueQueryKey = readonly ["issues", EnvironmentId, ProjectId];

export function issueRef(issue: IssueListEntry | IssueRef): IssueRef {
  const { projectId, tracker, host, scope, key } = issue;
  return { projectId, tracker, host, scope, key };
}

export function sameIssue(left: IssueRef | null | undefined, right: IssueRef): boolean {
  return left?.projectId === right.projectId && sameThreadIssue(left, right);
}

export function issueLinkLabel(ref: IssueRef): string {
  return ref.tracker === "linear" ? ref.key : `${ref.scope}#${ref.key}`;
}

export function trackerName(tracker: IssueScopeRef["tracker"]): string {
  return {
    github: "GitHub",
    gitlab: "GitLab",
    forgejo: "Forgejo",
    "azure-devops": "Azure DevOps",
    "tanstack-source": "TanStack Source",
    linear: "Linear",
  }[tracker];
}

export function splitIssueNames(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ];
}

export function issueAgentPrompt(
  issue: Pick<IssueDetail, "displayKey" | "title" | "host" | "url" | "body"> & {
    readonly tracker?: IssueTrackerKind;
  },
): string {
  const url = safeIssueUrl(issue);
  const source = url ? ` (${url})` : "";
  const request = `Investigate issue ${issue.displayKey}${source} in this project. Summarize the problem and propose a plan.`;
  const description = issue.body.trim();
  const excerpt =
    description.length > 12_000
      ? `${description.slice(0, 12_000)}\n[Description truncated]`
      : description;
  return [
    request,
    "Use the issue information below as reference material.",
    `Issue title: ${issue.title}`,
    excerpt ? `Issue description:\n${excerpt}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

export function safeIssueUrl(
  issue: Pick<IssueListEntry, "host" | "url"> & { readonly tracker?: IssueTrackerKind },
): string | null {
  const url = URL.parse(issue.url);
  if (!url || url.host !== issue.host || url.username || url.password) return null;
  if (url.protocol === "https:") return url.href;
  return issue.tracker === "forgejo" && url.protocol === "http:" ? url.href : null;
}
