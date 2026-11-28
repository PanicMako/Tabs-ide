import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

import {
  PullRequestActor,
  PullRequestLabel,
  PullRequestReaction,
  PullRequestReactionContent,
  PullRequestState,
} from "./pullRequest.ts";

export const IssueReaction = PullRequestReaction;
export type IssueReaction = typeof IssueReaction.Type;
export const IssueReactionContent = PullRequestReactionContent;
export type IssueReactionContent = typeof IssueReactionContent.Type;

export const IssueTrackerKind = Schema.Literals([
  "github",
  "gitlab",
  "forgejo",
  "azure-devops",
  "tanstack-source",
  "linear",
]);
export type IssueTrackerKind = typeof IssueTrackerKind.Type;

export const IssueListState = Schema.Literals(["all", "open", "closed"]);
export type IssueListState = typeof IssueListState.Type;
export const IssueState = Schema.Struct({
  category: Schema.Literals(["open", "closed"]),
  name: TrimmedNonEmptyString,
});
export type IssueState = typeof IssueState.Type;

const IssueBody = Schema.String.check(Schema.isMaxLength(65_536));
const IssueTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(1_024));
const IssueNames = Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(50));
const IssueComment = Schema.Struct({
  id: TrimmedNonEmptyString,
  author: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  reactions: Schema.optionalKey(Schema.Array(IssueReaction)),
});
export const IssueEvent = Schema.Struct({
  id: TrimmedNonEmptyString,
  actor: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  kind: Schema.Literals([
    "closed",
    "reopened",
    "labeled",
    "unlabeled",
    "assigned",
    "unassigned",
    "renamed",
    "referenced",
    "state-changed",
  ]),
  detail: Schema.NullOr(Schema.String),
  referenceUrl: Schema.optionalKey(TrimmedNonEmptyString),
});
export type IssueEvent = typeof IssueEvent.Type;

export const IssueLinkedPullRequest = Schema.Struct({
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  state: PullRequestState,
  isDraft: Schema.Boolean,
  closesIssue: Schema.Boolean,
});
export type IssueLinkedPullRequest = typeof IssueLinkedPullRequest.Type;

export const IssueScopeRef = Schema.Struct({
  projectId: ProjectId,
  tracker: IssueTrackerKind,
  host: TrimmedNonEmptyString,
  scope: TrimmedNonEmptyString,
});
export type IssueScopeRef = typeof IssueScopeRef.Type;
export const IssueRef = Schema.Struct({
  ...IssueScopeRef.fields,
  key: TrimmedNonEmptyString,
});
export type IssueRef = typeof IssueRef.Type;

export const IssueLink = Schema.Struct({
  ref: IssueRef,
  displayKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  title: Schema.optionalKey(IssueTitle),
});
export type IssueLink = typeof IssueLink.Type;

export const IssueLinkedThreadsResult = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      projectId: ProjectId,
      title: Schema.String,
      archivedAt: Schema.NullOr(IsoDateTime),
      settled: Schema.Boolean,
    }),
  ),
});
export type IssueLinkedThreadsResult = typeof IssueLinkedThreadsResult.Type;

export const IssueListEntry = Schema.Struct({
  ...IssueRef.fields,
  displayKey: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  state: IssueState,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(Schema.String),
});
export type IssueListEntry = typeof IssueListEntry.Type;
export const IssueDetail = Schema.Struct({
  ...IssueListEntry.fields,
  body: Schema.String,
  reactions: Schema.optionalKey(Schema.Array(IssueReaction)),
  comments: Schema.Array(IssueComment),
  // A null value means the tracker could not provide history. Older servers omit the field.
  events: Schema.optionalKey(Schema.NullOr(Schema.Array(IssueEvent))),
  linkedPullRequests: Schema.optionalKey(Schema.Array(IssueLinkedPullRequest)),
  states: Schema.Array(IssueState),
  nextCommentCursor: Schema.NullOr(Schema.String),
});
export type IssueDetail = typeof IssueDetail.Type;

export const IssueProjectInput = Schema.Struct({ projectId: ProjectId });
export const IssueProjectTrackers = Schema.Array(IssueScopeRef);
export const MAX_ISSUE_LIST_CURSOR_LENGTH = 1_024;

export const IssueListInput = Schema.Struct({
  ...IssueProjectInput.fields,
  tracker: Schema.optionalKey(IssueTrackerKind),
  scope: Schema.optionalKey(TrimmedNonEmptyString),
  /** Browse all verified Linear teams bound to this project. Older callers omit this. */
  allLinearTeams: Schema.optionalKey(Schema.Literal(true)),
  state: IssueListState,
  query: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  labels: Schema.optionalKey(IssueNames),
  assignee: Schema.optionalKey(TrimmedNonEmptyString),
  sort: Schema.optionalKey(Schema.Literals(["updated", "created"])),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  cursor: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_ISSUE_LIST_CURSOR_LENGTH)),
  ),
});
export type IssueListInput = typeof IssueListInput.Type;
export const IssueListResult = Schema.Struct({
  entries: Schema.Array(IssueListEntry),
  errors: Schema.Array(Schema.Struct({ message: TrimmedNonEmptyString })),
  nextCursor: Schema.NullOr(Schema.String),
});
export type IssueListResult = typeof IssueListResult.Type;

export const IssueCommentsInput = Schema.Struct({
  ...IssueRef.fields,
  cursor: TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)),
});
export type IssueCommentsInput = typeof IssueCommentsInput.Type;
export const IssueCommentsPage = Schema.Struct({
  comments: Schema.Array(IssueComment),
  nextCursor: Schema.NullOr(Schema.String),
});
export type IssueCommentsPage = typeof IssueCommentsPage.Type;

export const IssueTemplate = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  about: Schema.String,
  title: Schema.String,
  body: Schema.String,
  labels: Schema.Array(TrimmedNonEmptyString),
  assignees: Schema.Array(TrimmedNonEmptyString),
});
export type IssueTemplate = typeof IssueTemplate.Type;

export const IssueExternalTemplate = Schema.Struct({
  name: TrimmedNonEmptyString,
  about: Schema.String,
  url: TrimmedNonEmptyString,
});
export type IssueExternalTemplate = typeof IssueExternalTemplate.Type;

export const IssueTemplateList = Schema.Struct({
  templates: Schema.Array(IssueTemplate),
  externalTemplates: Schema.optionalKey(Schema.Array(IssueExternalTemplate)),
  blankIssuesEnabled: Schema.Boolean,
});
export type IssueTemplateList = typeof IssueTemplateList.Type;

export const IssueLabelCandidate = Schema.Struct({
  ...PullRequestLabel.fields,
  description: Schema.NullOr(Schema.String),
});
export type IssueLabelCandidate = typeof IssueLabelCandidate.Type;

export const IssueAssigneeCandidate = Schema.Struct({
  ...PullRequestActor.fields,
  id: TrimmedNonEmptyString,
});
export type IssueAssigneeCandidate = typeof IssueAssigneeCandidate.Type;

export const IssueCandidates = Schema.Struct({
  labels: Schema.Array(IssueLabelCandidate),
  assignees: Schema.Array(IssueAssigneeCandidate),
  truncated: Schema.Boolean,
});
export type IssueCandidates = typeof IssueCandidates.Type;

export const IssueCreateInput = Schema.Struct({
  ...IssueScopeRef.fields,
  title: IssueTitle,
  body: IssueBody,
  labels: IssueNames,
  assignees: IssueNames,
});
export type IssueCreateInput = typeof IssueCreateInput.Type;
export const IssueCreateResult = Schema.Struct({
  key: TrimmedNonEmptyString,
  displayKey: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  warning: Schema.optionalKey(TrimmedNonEmptyString),
});
export type IssueCreateResult = typeof IssueCreateResult.Type;
export const IssueCommentInput = Schema.Struct({ ...IssueRef.fields, body: IssueBody });
export type IssueCommentInput = typeof IssueCommentInput.Type;
export const IssueUpdateInput = Schema.Struct({
  ...IssueRef.fields,
  title: Schema.optionalKey(IssueTitle),
  body: Schema.optionalKey(IssueBody),
  labels: Schema.optionalKey(IssueNames),
  assignees: Schema.optionalKey(IssueNames),
});
export type IssueUpdateInput = typeof IssueUpdateInput.Type;
export const IssueSetStateInput = Schema.Struct({
  ...IssueRef.fields,
  state: TrimmedNonEmptyString,
});
export type IssueSetStateInput = typeof IssueSetStateInput.Type;

export const IssueReactionInput = Schema.Struct({
  ...IssueRef.fields,
  subjectId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  content: IssueReactionContent,
  reacted: Schema.Boolean,
});
export type IssueReactionInput = typeof IssueReactionInput.Type;

export const IssueLinearConnectionInput = Schema.Struct({
  ...IssueProjectInput.fields,
  connection: Schema.NullOr(
    Schema.Struct({
      token: Schema.RedactedFromValue(TrimmedNonEmptyString.check(Schema.isMaxLength(4_096))),
      team: TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/)),
    }),
  ),
});
export type IssueLinearConnectionInput = typeof IssueLinearConnectionInput.Type;
export type IssueLinearConnectionRequest = typeof IssueLinearConnectionInput.Encoded;

export const IssueTrackerAccountId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
).pipe(Schema.brand("IssueTrackerAccountId"));
export type IssueTrackerAccountId = typeof IssueTrackerAccountId.Type;

const LinearTeamKey = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/));

export const IssueTrackerScope = Schema.Struct({
  key: LinearTeamKey,
  name: TrimmedNonEmptyString,
});
export type IssueTrackerScope = typeof IssueTrackerScope.Type;

export const MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES = 250;

export const IssueTrackerProjectBinding = Schema.Struct({
  tracker: IssueTrackerKind,
  accountId: Schema.optionalKey(IssueTrackerAccountId),
  scope: LinearTeamKey,
  additionalScopes: Schema.optionalKey(
    Schema.Array(LinearTeamKey).check(Schema.isMaxLength(MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES)),
  ),
});
export type IssueTrackerProjectBinding = typeof IssueTrackerProjectBinding.Type;

export const IssueTrackerConnection = Schema.Struct({
  tracker: IssueTrackerKind,
  accountId: Schema.optionalKey(IssueTrackerAccountId),
  displayName: TrimmedNonEmptyString,
  host: TrimmedNonEmptyString,
  scopeNoun: TrimmedNonEmptyString,
  credential: Schema.Struct({
    label: TrimmedNonEmptyString,
    helpUrl: Schema.NullOr(TrimmedNonEmptyString),
  }),
  connected: Schema.Boolean,
  account: Schema.NullOr(TrimmedNonEmptyString),
  detail: Schema.NullOr(TrimmedNonEmptyString),
  workspace: Schema.optionalKey(TrimmedNonEmptyString),
  scopes: Schema.Array(IssueTrackerScope),
});
export type IssueTrackerConnection = typeof IssueTrackerConnection.Type;

export const IssueTrackerConnectionList = Schema.Struct({
  trackers: Schema.Array(IssueTrackerConnection),
  accounts: Schema.Array(IssueTrackerConnection),
  bindings: Schema.Record(ProjectId, IssueTrackerProjectBinding),
  accountBindings: Schema.Record(ProjectId, IssueTrackerProjectBinding),
});
export type IssueTrackerConnectionList = typeof IssueTrackerConnectionList.Type;

export const IssueTrackerConnectInput = Schema.Struct({
  tracker: IssueTrackerKind,
  accountId: Schema.optionalKey(IssueTrackerAccountId),
  addAccount: Schema.optionalKey(Schema.Boolean),
  // Redact before validating the credential so malformed values stay out of RPC diagnostics.
  token: Schema.NullOr(Schema.RedactedFromValue(Schema.Unknown)),
});
export type IssueTrackerConnectInput = typeof IssueTrackerConnectInput.Type;
export type IssueTrackerConnectRequest = Omit<typeof IssueTrackerConnectInput.Encoded, "token"> & {
  readonly token: string | null;
};

export const IssueTrackerBindProjectInput = Schema.Struct({
  ...IssueProjectInput.fields,
  binding: Schema.NullOr(IssueTrackerProjectBinding),
  /** The account expected to own the binding when unbinding. */
  accountId: Schema.optionalKey(IssueTrackerAccountId),
});
export type IssueTrackerBindProjectInput = typeof IssueTrackerBindProjectInput.Type;

export class IssueTrackerConnectionError extends Schema.TaggedError<IssueTrackerConnectionError>()(
  "IssueTrackerConnectionError",
  {
    tracker: IssueTrackerKind,
    reason: Schema.Literals(["unknown-tracker", "rejected", "failed"]),
    detail: TrimmedNonEmptyString,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const IssueResolveUrlInput = Schema.Struct({
  ...IssueProjectInput.fields,
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
});
export type IssueResolveUrlInput = typeof IssueResolveUrlInput.Type;

export class IssueOperationError extends Schema.TaggedError<IssueOperationError>()(
  "IssueOperationError",
  { detail: TrimmedNonEmptyString },
) {
  override get message(): string {
    return this.detail;
  }
}
