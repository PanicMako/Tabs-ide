import type {
  IssueCommentsPage,
  IssueEvent,
  IssueListEntry,
  IssueReaction,
  IssueScopeRef,
  IssueState,
  IssueTemplate,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  ForgejoComment,
  ForgejoLabel,
  ForgejoUser,
} from "../pullRequest/forgejoPullRequestJson.ts";

export const ForgejoIssue = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  html_url: Schema.String,
  user: Schema.NullOr(ForgejoUser),
  state: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
  closed_at: Schema.optional(Schema.NullOr(Schema.String)),
  assignees: Schema.optional(Schema.NullOr(Schema.Array(ForgejoUser))),
  labels: Schema.optional(Schema.NullOr(Schema.Array(ForgejoLabel))),
  comments: Schema.optional(Schema.Int),
  is_locked: Schema.optional(Schema.Boolean),
  /** Present on a row that is really a pull request, which the issue listing also returns. */
  pull_request: Schema.optional(Schema.NullOr(Schema.Unknown)),
});

/** One row of `/issues/{index}/timeline`, which is a comment with a type and a subject. */
export const ForgejoTimelineEntry = Schema.Struct({
  id: Schema.Int,
  type: Schema.String,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  user: Schema.optional(Schema.NullOr(ForgejoUser)),
  created_at: Schema.String,
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
  assignee: Schema.optional(Schema.NullOr(ForgejoUser)),
  removed_assignee: Schema.optional(Schema.Boolean),
  new_title: Schema.optional(Schema.NullOr(Schema.String)),
  label: Schema.optional(Schema.NullOr(ForgejoLabel)),
  ref_issue: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        number: Schema.Int,
        html_url: Schema.String,
        /** Where the citing issue or pull request lives, which need not be this repository. */
        repository: Schema.optional(Schema.NullOr(Schema.Struct({ full_name: Schema.String }))),
        pull_request: Schema.optional(Schema.NullOr(Schema.Unknown)),
      }),
    ),
  ),
});

export const ForgejoIssueTemplate = Schema.Struct({
  file_name: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  about: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  content: Schema.optional(Schema.NullOr(Schema.String)),
  labels: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  assignees: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
});

export const ForgejoIssueConfig = Schema.Struct({
  blank_issues_enabled: Schema.optional(Schema.Boolean),
});

function toIsoUtc(value: string): string {
  return Option.match(DateTime.make(value), { onNone: () => value, onSome: DateTime.formatIso });
}

const OPEN: IssueState = { category: "open", name: "Open" };
const CLOSED: IssueState = { category: "closed", name: "Closed" };

/** Forgejo has exactly the two states and records no reason for a close. */
export const ISSUE_STATES: ReadonlyArray<IssueState> = [OPEN, CLOSED];

export function forgejoIssueSummary(
  issue: typeof ForgejoIssue.Type,
  scope: IssueScopeRef,
): IssueListEntry {
  return {
    ...scope,
    key: String(issue.number),
    displayKey: `#${issue.number}`,
    title: issue.title,
    url: issue.html_url,
    state: issue.state === "closed" ? CLOSED : OPEN,
    createdAt: toIsoUtc(issue.created_at),
    updatedAt: toIsoUtc(issue.updated_at),
    labels: (issue.labels ?? []).map((label) => label.name),
    assignees: (issue.assignees ?? []).flatMap((user) => (user.login ? [user.login] : [])),
  };
}

export function forgejoIssueComment(
  comment: typeof ForgejoComment.Type,
  reactions?: ReadonlyArray<IssueReaction>,
): IssueCommentsPage["comments"][number] {
  return {
    id: String(comment.id),
    author: comment.user?.login || "Deleted account",
    body: comment.body,
    createdAt: toIsoUtc(comment.created_at),
    ...(reactions === undefined ? {} : { reactions: [...reactions] }),
  };
}

/** Null for a timeline entry with no kind in the shared vocabulary, which is dropped. */
export function forgejoIssueEvent(
  entry: typeof ForgejoTimelineEntry.Type,
  scope: IssueScopeRef,
): IssueEvent | null {
  const createdAt = DateTime.make(entry.created_at);
  if (Option.isNone(createdAt)) return null;
  const isoCreatedAt = DateTime.formatIso(createdAt.value);
  const event = (
    kind: IssueEvent["kind"],
    detail: string | null = null,
    referenceUrl?: string,
  ): IssueEvent => ({
    id: String(entry.id),
    kind,
    actor: entry.user?.login || null,
    createdAt: isoCreatedAt,
    detail,
    ...(referenceUrl ? { referenceUrl } : {}),
  });
  switch (entry.type) {
    case "close":
      return event("closed");
    case "reopen":
      return event("reopened");
    case "assignees":
      return event(
        entry.removed_assignee ? "unassigned" : "assigned",
        entry.assignee?.login || null,
      );
    case "change_title":
      return event("renamed", entry.new_title || null);
    case "label":
      // Forgejo writes `1` into the body of a labelling and nothing into a removal.
      return event(entry.body === "1" ? "labeled" : "unlabeled", entry.label?.name || null);
    case "issue_ref":
    case "commit_ref":
    case "comment_ref":
    case "pull_ref": {
      if (!entry.ref_issue) return event("referenced");
      const repo = entry.ref_issue.repository?.full_name?.trim();
      const label =
        repo && repo.toLowerCase() !== scope.scope.toLowerCase()
          ? `${repo}#${entry.ref_issue.number}`
          : `#${entry.ref_issue.number}`;
      const referenceUrl = entry.ref_issue.html_url.trim() || undefined;
      return event("referenced", label, referenceUrl);
    }
    default:
      return null;
  }
}

/** Only markdown templates carry a body; a YAML form is a questionnaire this cannot flatten. */
export function forgejoIssueTemplate(
  template: typeof ForgejoIssueTemplate.Type,
): IssueTemplate | null {
  const key = template.file_name.trim();
  if (key.length === 0 || !/\.md$/i.test(key)) return null;
  return {
    key,
    name: template.name?.trim() || key,
    about: template.about ?? "",
    title: template.title ?? "",
    body: (template.content ?? "").slice(0, 65_536),
    labels: (template.labels ?? []).map((label) => label.trim()).filter(Boolean),
    assignees: (template.assignees ?? []).map((assignee) => assignee.trim()).filter(Boolean),
  };
}
