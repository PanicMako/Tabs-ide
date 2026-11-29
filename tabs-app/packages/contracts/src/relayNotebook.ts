import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/**
 * Relay: the project's notebook that people and agents share. Items are to-dos, reminders,
 * context the agent should know, and notes. People write to it from the Relay view or by
 * texting `@relay ...` in a chat; agents read and write it through the `relay` MCP tool.
 *
 * (Not to be confused with `relay.ts`, which is the cloud transport relay.)
 */

export const RelayItemId = TrimmedNonEmptyString.pipe(Schema.brand("RelayItemId"));
export type RelayItemId = typeof RelayItemId.Type;

export const RELAY_ITEM_KINDS = ["todo", "reminder", "context", "note"] as const;
export const RelayItemKind = Schema.Literals(RELAY_ITEM_KINDS);
export type RelayItemKind = typeof RelayItemKind.Type;

export const RelayItemStatus = Schema.Literals(["open", "done"]);
export type RelayItemStatus = typeof RelayItemStatus.Type;

export const RelayItemAuthor = Schema.Literals(["user", "agent"]);
export type RelayItemAuthor = typeof RelayItemAuthor.Type;

export const RELAY_TITLE_MAX_LENGTH = 300;
export const RELAY_BODY_MAX_LENGTH = 20_000;
export const RELAY_TAG_MAX = 8;
/** Mutations per `relayNotebook.apply` / `relay` tool call. */
export const RELAY_MAX_OPS = 100;

const RelayTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(RELAY_TITLE_MAX_LENGTH));
const RelayBody = Schema.String.check(Schema.isMaxLength(RELAY_BODY_MAX_LENGTH));
const RelayTag = TrimmedNonEmptyString.check(Schema.isMaxLength(40));
const RelayTags = Schema.Array(RelayTag).check(Schema.isMaxLength(RELAY_TAG_MAX));
/** A stable key from the outside world, e.g. `github:owner/repo#123`; writes upsert on it. */
const RelayExternalKey = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const RelayUrl = TrimmedNonEmptyString.check(Schema.isMaxLength(2_048));

export const RelayItem = Schema.Struct({
  id: RelayItemId,
  /** Null: a personal item that shows in every project. */
  projectId: Schema.NullOr(ProjectId),
  kind: RelayItemKind,
  title: RelayTitle,
  body: Schema.String,
  status: RelayItemStatus,
  pinned: Schema.Boolean,
  tags: Schema.Array(Schema.String),
  /** Reminders: when to nudge. Other kinds may carry a due date too. */
  dueAt: Schema.NullOr(IsoDateTime),
  /** Set once the reminder has been delivered. */
  firedAt: Schema.NullOr(IsoDateTime),
  externalKey: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  author: RelayItemAuthor,
  /** The chat it came from, so Relay can jump back to it. */
  threadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
});
export type RelayItem = typeof RelayItem.Type;

export const RelayItemCreate = Schema.Struct({
  op: Schema.Literal("create"),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  kind: RelayItemKind,
  title: RelayTitle,
  body: Schema.optional(RelayBody),
  pinned: Schema.optional(Schema.Boolean),
  tags: Schema.optional(RelayTags),
  dueAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  externalKey: Schema.optional(Schema.NullOr(RelayExternalKey)),
  url: Schema.optional(Schema.NullOr(RelayUrl)),
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type RelayItemCreate = typeof RelayItemCreate.Type;

export const RelayItemUpdate = Schema.Struct({
  op: Schema.Literal("update"),
  id: RelayItemId,
  kind: Schema.optional(RelayItemKind),
  title: Schema.optional(RelayTitle),
  body: Schema.optional(RelayBody),
  status: Schema.optional(RelayItemStatus),
  pinned: Schema.optional(Schema.Boolean),
  tags: Schema.optional(RelayTags),
  dueAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  url: Schema.optional(Schema.NullOr(RelayUrl)),
});
export type RelayItemUpdate = typeof RelayItemUpdate.Type;

export const RelayItemDelete = Schema.Struct({
  op: Schema.Literal("delete"),
  id: RelayItemId,
});
export type RelayItemDelete = typeof RelayItemDelete.Type;

/** Puts back an item exactly as it was (undo of a delete or an edit). */
export const RelayItemRestore = Schema.Struct({
  op: Schema.Literal("restore"),
  item: RelayItem,
});
export type RelayItemRestore = typeof RelayItemRestore.Type;

export const RelayOp = Schema.Union([
  RelayItemCreate,
  RelayItemUpdate,
  RelayItemDelete,
  RelayItemRestore,
]);
export type RelayOp = typeof RelayOp.Type;

export class RelayNotebookError extends Schema.TaggedError<RelayNotebookError>()(
  "RelayNotebookError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

// ---------------------------------------------------------------- RPC payloads

export const RelayNotebookListInput = Schema.Struct({});
export type RelayNotebookListInput = typeof RelayNotebookListInput.Type;

export const RelayNotebookSnapshot = Schema.Struct({
  /** Every live item, newest first. Done items are kept for 30 days. */
  items: Schema.Array(RelayItem),
  /** Reminders delivered since the server started, oldest first. Toast each once per client. */
  fired: Schema.Array(RelayItemId),
});
export type RelayNotebookSnapshot = typeof RelayNotebookSnapshot.Type;

export const RelayNotebookApplyInput = Schema.Struct({
  ops: Schema.Array(RelayOp).check(Schema.isMaxLength(RELAY_MAX_OPS)),
});
export type RelayNotebookApplyInput = typeof RelayNotebookApplyInput.Type;

export const RelayAppliedOp = Schema.Struct({
  op: Schema.Literals(["created", "updated", "deleted", "restored"]),
  /** The item after the change. */
  item: RelayItem,
  /** The item before the change, for undo. Null when it was created. */
  previous: Schema.NullOr(RelayItem),
});
export type RelayAppliedOp = typeof RelayAppliedOp.Type;

export const RelayNotebookApplyResult = Schema.Struct({
  applied: Schema.Array(RelayAppliedOp),
});
export type RelayNotebookApplyResult = typeof RelayNotebookApplyResult.Type;

export const RelayNotebookDelegateInput = Schema.Struct({
  projectId: ProjectId,
  text: Schema.String.check(Schema.isMaxLength(8000)),
  modelSelection: Schema.optional(ModelSelection),
});
export type RelayNotebookDelegateInput = typeof RelayNotebookDelegateInput.Type;

export const RelayNotebookDelegateResult = Schema.Struct({ threadId: ThreadId });
export type RelayNotebookDelegateResult = typeof RelayNotebookDelegateResult.Type;
