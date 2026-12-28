import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PeerLinkAccess } from "./peerLink.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/** Branch/ref string that preserves non-ASCII whitespace (unlike `TrimmedNonEmptyString`). */
export const ThreadHandoffGitRefName = Schema.String.check(
  Schema.makeFilter(
    (value: string) => value.replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, "").length > 0,
    {
      expected: "a non-blank git ref name",
    },
  ),
);

export const PEER_HANDOFF_PROJECTS_PATH = "/api/links/inbound/handoff/projects" as const;
export const PEER_HANDOFF_PREPARE_UPLOAD_PATH =
  "/api/links/inbound/handoff/prepare-upload" as const;
export const PEER_HANDOFF_DISCARD_UPLOAD_PATH =
  "/api/links/inbound/handoff/discard-upload" as const;
export const PEER_HANDOFF_IMPORT_PATH = "/api/links/inbound/handoff/import" as const;

export const MAX_HANDOFF_SUBAGENT_BRANCHES = 500;
export const MAX_HANDOFF_BUNDLE_BYTES = 50 * 1024 * 1024;

export const HANDOFF_BLOCKING_RUN_STATUSES = [
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
] as const;

/**
 * Access level recorded on a link-originating thread: supports both Tabs peer link access
 * ("read" | "operate") and full three-tier MCP client access ("read-only" | "approval-required" | "full-access").
 */
export const ThreadLinkOriginAccess = Schema.Union([
  PeerLinkAccess,
  Schema.Literals(["read-only", "approval-required", "full-access"]),
]);
export type ThreadLinkOriginAccess = typeof ThreadLinkOriginAccess.Type;

/**
 * The linked environment whose agent started or moved this work here: its session, label,
 * and paired access. Only `adopted` changes, once, when a user here takes over a moved thread.
 */
export const ThreadLinkOrigin = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  label: Schema.String,
  access: Schema.optional(ThreadLinkOriginAccess),
  adopted: Schema.optional(Schema.Literal(true)),
});
export type ThreadLinkOrigin = typeof ThreadLinkOrigin.Type;

/**
 * The thread in a linked environment whose agent sent this message here, and its title
 * then, for a client that cannot reach that environment.
 */
export const ThreadHandoffLinkedSender = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
});
export type ThreadHandoffLinkedSender = typeof ThreadHandoffLinkedSender.Type;

/** The git work a move sent with its import, so a retry confirms that import as sent. */
export const ThreadHandoffBundle = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  branch: Schema.NullOr(ThreadHandoffGitRefName),
  tip: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  snapshot: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type ThreadHandoffBundle = typeof ThreadHandoffBundle.Type;

/**
 * A thread moving to a linked environment. `pending` waits for the thread's turn to end;
 * `departing` takes no new runs; `departed` continues there as `threadId` and only reads here.
 */
export const ThreadHandoffState = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("pending"),
    handoffId: TrimmedNonEmptyString,
    environmentId: EnvironmentId,
    label: Schema.String,
    projectId: Schema.optional(ProjectId),
    continuationPrompt: Schema.optional(Schema.String),
    /** When the user accepted, as ISO text; a message after it keeps the thread here. */
    acceptedAt: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("departing"),
    handoffId: TrimmedNonEmptyString,
    environmentId: EnvironmentId,
    label: Schema.String,
    projectId: Schema.optional(ProjectId),
    continuationPrompt: Schema.optional(Schema.String),
    confirmingImport: Schema.optionalKey(Schema.Literal(true)),
    sentBundle: Schema.optionalKey(ThreadHandoffBundle),
    sentScratch: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    sentSubagentBranches: Schema.optionalKey(
      Schema.Array(Schema.Struct({ branch: TrimmedNonEmptyString, commit: TrimmedNonEmptyString })),
    ),
  }),
  Schema.Struct({
    state: Schema.Literal("departed"),
    handoffId: TrimmedNonEmptyString,
    environmentId: EnvironmentId,
    label: Schema.String,
    threadId: ThreadId,
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    handoffId: TrimmedNonEmptyString,
    environmentId: EnvironmentId,
    label: Schema.String,
    lastError: Schema.String,
  }),
]);
export type ThreadHandoffState = typeof ThreadHandoffState.Type;

export const ThreadHandoffRequestStatus = Schema.Literals([
  "pending",
  "accepted",
  "declined",
  "cancelled",
]);
export type ThreadHandoffRequestStatus = typeof ThreadHandoffRequestStatus.Type;

export const ThreadHandoffRequestRecord = Schema.Struct({
  id: TurnItemId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: Schema.NullOr(NodeId),
  environmentId: Schema.optional(EnvironmentId),
  label: Schema.optional(Schema.String),
  projectId: Schema.optional(ProjectId),
  continuationPrompt: Schema.optional(Schema.String),
  handoffStatus: ThreadHandoffRequestStatus,
  acceptedEnvironmentId: Schema.optional(EnvironmentId),
  acceptedLabel: Schema.optional(Schema.String),
  acceptedHandoffId: Schema.optional(TrimmedNonEmptyString),
  failure: Schema.optional(Schema.String),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
});
export type ThreadHandoffRequestRecord = typeof ThreadHandoffRequestRecord.Type;

/**
 * Moving a thread to a linked environment failed or was refused. The message
 * says why and what to do; the move itself, when one started, records it too.
 */
export class ThreadHandoffError extends Schema.TaggedError<ThreadHandoffError>()(
  "ThreadHandoffError",
  {
    reason: Schema.Literals(["not_found", "refused", "failed", "project_required"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export const ThreadHandoffProjectChoice = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  workspaceRoot: TrimmedNonEmptyString,
});
export type ThreadHandoffProjectChoice = typeof ThreadHandoffProjectChoice.Type;

export const ThreadHandoffOption = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  reason: Schema.NullOr(Schema.String),
  projectSelectionRequired: Schema.optionalKey(Schema.Boolean),
  projectChoices: Schema.optionalKey(Schema.Array(ThreadHandoffProjectChoice)),
});
export type ThreadHandoffOption = typeof ThreadHandoffOption.Type;

export const ThreadHandoffOptionsInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadHandoffOptionsInput = typeof ThreadHandoffOptionsInput.Type;

export const ThreadHandoffOptionsResult = Schema.Struct({
  options: Schema.Array(ThreadHandoffOption),
  scratch: Schema.optionalKey(Schema.Boolean),
});
export type ThreadHandoffOptionsResult = typeof ThreadHandoffOptionsResult.Type;

export const ThreadHandoffStartInput = Schema.Struct({
  threadId: ThreadId,
  environmentId: EnvironmentId,
  projectId: Schema.optional(ProjectId),
  turnItemId: Schema.optional(TurnItemId),
});
export type ThreadHandoffStartInput = typeof ThreadHandoffStartInput.Type;

export const ThreadHandoffCancelInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: Schema.optional(TurnItemId),
  handoffId: Schema.optional(TrimmedNonEmptyString),
});
export type ThreadHandoffCancelInput = typeof ThreadHandoffCancelInput.Type;

export const ThreadHandoffAdoptInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadHandoffAdoptInput = typeof ThreadHandoffAdoptInput.Type;

export const ThreadHandoffImportedMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
  createdAt: IsoDateTime,
});
export type ThreadHandoffImportedMessage = typeof ThreadHandoffImportedMessage.Type;

export const ThreadHandoffImportSource = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  handoffId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ThreadHandoffImportSource = typeof ThreadHandoffImportSource.Type;

export const ThreadHandoffImportInput = Schema.Struct({
  source: ThreadHandoffImportSource,
  projectId: Schema.optional(ProjectId),
  scratch: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  worktreePath: Schema.optional(TrimmedNonEmptyString),
  branch: Schema.optional(ThreadHandoffGitRefName),
  bundle: Schema.optional(ThreadHandoffBundle),
  subagentBranches: Schema.optional(
    Schema.Array(
      Schema.Struct({
        branch: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
        commit: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
      }),
    ).check(Schema.isMaxLength(MAX_HANDOFF_SUBAGENT_BRANCHES)),
  ),
  messages: Schema.Array(ThreadHandoffImportedMessage).check(Schema.isMaxLength(2_000)),
  continuationPrompt: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120_000))),
  pinnedAt: Schema.optional(Schema.DateTimeUtcFromString),
  pinOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ThreadHandoffImportInput = typeof ThreadHandoffImportInput.Type;

export const ThreadHandoffImportResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  created: Schema.Boolean,
  runId: Schema.NullOr(RunId),
});
export type ThreadHandoffImportResult = typeof ThreadHandoffImportResult.Type;

export const ThreadHandoffPeerProjectSummary = Schema.Struct({
  id: ProjectId,
  title: Schema.String,
  workspaceRoot: TrimmedNonEmptyString,
  canonicalKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ThreadHandoffPeerProjectSummary = typeof ThreadHandoffPeerProjectSummary.Type;

export const ThreadHandoffPeerProjectsResult = Schema.Struct({
  projects: Schema.Array(ThreadHandoffPeerProjectSummary),
});
export type ThreadHandoffPeerProjectsResult = typeof ThreadHandoffPeerProjectsResult.Type;

export const ThreadHandoffPrepareUploadInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  mimeType: Schema.Literals(["application/x-git-bundle", "application/x-tar"]),
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_HANDOFF_BUNDLE_BYTES),
  ),
});
export type ThreadHandoffPrepareUploadInput = typeof ThreadHandoffPrepareUploadInput.Type;

export const ThreadHandoffPrepareUploadResult = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  relativeUrl: TrimmedNonEmptyString,
  expiresAt: Schema.Number,
});
export type ThreadHandoffPrepareUploadResult = typeof ThreadHandoffPrepareUploadResult.Type;

export const ThreadHandoffDiscardUploadInput = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type ThreadHandoffDiscardUploadInput = typeof ThreadHandoffDiscardUploadInput.Type;

export const ThreadHandoffProposeInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId),
  projectId: Schema.optional(ProjectId),
  continuationPrompt: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120_000))),
});
export type ThreadHandoffProposeInput = typeof ThreadHandoffProposeInput.Type;

export const ThreadHandoffProposeResult = Schema.Struct({
  state: Schema.Literal("proposed"),
  environmentId: Schema.NullOr(EnvironmentId),
  label: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type ThreadHandoffProposeResult = typeof ThreadHandoffProposeResult.Type;

export const ThreadHandoffSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadHandoffSubscribeInput = typeof ThreadHandoffSubscribeInput.Type;

export const ThreadHandoffLiveSnapshot = Schema.Struct({
  threadId: ThreadId,
  handoff: Schema.NullOr(ThreadHandoffState),
  linkOrigin: Schema.NullOr(ThreadLinkOrigin),
  requests: Schema.Array(ThreadHandoffRequestRecord),
});
export type ThreadHandoffLiveSnapshot = typeof ThreadHandoffLiveSnapshot.Type;

export const ThreadHandoffMessageIdPrefix = MessageId.makeUnsafe("thread:import:0:continue");
