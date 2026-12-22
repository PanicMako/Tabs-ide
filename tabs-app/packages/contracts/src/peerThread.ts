import * as Schema from "effect/Schema";

import {
  AuthSessionId,
  CommandId,
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import {
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadStreamItem,
} from "./orchestrationV2.ts";
import { ProviderUserInputAnswers } from "./providerPolicy.ts";

export const PEER_THREADS_PATH = "/api/links/threads";
export const PEER_THREAD_STREAM_PATH = "/api/links/thread/stream";
export const PEER_RECEIVE_THREAD_STREAM_PATH = "/api/links/inbound/thread/stream";

export const PEER_THREAD_PATH = "/api/links/thread";
export const PEER_THREAD_HISTORY_PATH = "/api/links/thread/history";
export const PEER_THREAD_ITEM_PATH = "/api/links/thread/item";
export const PEER_THREAD_ACTION_PATH = "/api/links/thread/action";
export const PEER_THREAD_SHARES_PATH = "/api/links/thread/shares";

export const PEER_RECEIVE_THREADS_PATH = "/api/links/inbound/threads";
export const PEER_RECEIVE_THREAD_PATH = "/api/links/inbound/thread";
export const PEER_RECEIVE_THREAD_HISTORY_PATH = "/api/links/inbound/thread/history";
export const PEER_RECEIVE_THREAD_ITEM_PATH = "/api/links/inbound/thread/item";
export const PEER_RECEIVE_THREAD_ACTION_PATH = "/api/links/inbound/thread/action";

export const PeerThreadEnvironment = Schema.Struct({ environmentId: EnvironmentId });
export const PeerThreadIds = Schema.Struct({ threadId: ThreadId });
export const PeerThreadRef = Schema.Struct({
  ...PeerThreadEnvironment.fields,
  ...PeerThreadIds.fields,
});
export type PeerThreadRef = typeof PeerThreadRef.Type;

export const PeerThreadHistoryInput = Schema.Struct({
  ...PeerThreadIds.fields,
  cursor: TrimmedNonEmptyString,
});
export const PeerThreadItemInput = Schema.Struct({
  ...PeerThreadIds.fields,
  itemId: TurnItemId,
});

export const PeerThreadHistoryRef = Schema.Struct({
  ...PeerThreadEnvironment.fields,
  ...PeerThreadHistoryInput.fields,
});
export const PeerThreadItemRef = Schema.Struct({
  ...PeerThreadEnvironment.fields,
  ...PeerThreadItemInput.fields,
});

export const PeerThreadSummary = Schema.Struct({
  ...PeerThreadIds.fields,
  title: OrchestrationV2ThreadShell.fields.title,
  status: OrchestrationV2ThreadShell.fields.status,
  updatedAt: OrchestrationV2ThreadShell.fields.updatedAt,
  projectId: Schema.optional(ProjectId),
  projectTitle: Schema.String,
  isTagHidden: Schema.optional(Schema.Boolean),
  isSubagent: Schema.optional(Schema.Boolean),
  isSideChat: Schema.optional(Schema.Boolean),
});
export type PeerThreadSummary = typeof PeerThreadSummary.Type;

export const PeerThreadManifest = Schema.Struct({
  threads: Schema.Array(PeerThreadSummary),
  projects: Schema.Array(Schema.Struct({ projectId: ProjectId, title: Schema.String })),
  canOperate: Schema.Boolean,
});
export type PeerThreadManifest = typeof PeerThreadManifest.Type;

export const PeerThreadSnapshot = Schema.Struct({
  ...OrchestrationV2ThreadBoundedSnapshot.fields,
  canOperate: Schema.Boolean,
  isTagHidden: Schema.optional(Schema.Boolean),
});

export const PeerThreadLiveUpdate = Schema.Union([
  Schema.Struct({ type: Schema.Literal("heartbeat") }),
  Schema.Struct({
    type: Schema.Literal("thread"),
    canOperate: Schema.Boolean,
    item: OrchestrationV2ThreadStreamItem,
  }),
]);
export type PeerThreadLiveUpdate = typeof PeerThreadLiveUpdate.Type;

const PeerThreadShareKey = {
  ...PeerThreadIds.fields,
  sessionId: AuthSessionId,
};

export const PeerThreadShares = Schema.Array(
  Schema.Struct({
    sessionId: AuthSessionId,
    label: TrimmedNonEmptyString,
    expiresAt: Schema.DateTimeUtc,
    canRead: Schema.Boolean,
    owned: Schema.Boolean,
    phone: Schema.optionalKey(Schema.Literal(true)),
  }),
);

export const PeerThreadShareChange = Schema.Struct({
  ...PeerThreadShareKey,
  enabled: Schema.Boolean,
});

const actionIdentity = { commandId: CommandId };
const threadActionIdentity = { ...actionIdentity, ...PeerThreadIds.fields };
const messageText = TrimmedNonEmptyString.check(Schema.isMaxLength(100_000));

export const PeerThreadAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("launch"),
    ...actionIdentity,
    projectId: ProjectId,
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
    text: messageText,
  }),
  Schema.Struct({ type: Schema.Literal("send"), ...threadActionIdentity, text: messageText }),
  Schema.Struct({ type: Schema.Literal("stop"), ...threadActionIdentity }),
  Schema.Struct({
    type: Schema.Literal("approve"),
    ...threadActionIdentity,
    requestId: RuntimeRequestId,
    decision: Schema.Literals(["accept", "decline", "cancel"]),
  }),
  Schema.Struct({
    type: Schema.Literal("answer"),
    ...threadActionIdentity,
    requestId: RuntimeRequestId,
    answers: ProviderUserInputAnswers,
  }),
]);
export type PeerThreadAction = typeof PeerThreadAction.Type;

export const PeerThreadActionInput = Schema.Struct({
  ...PeerThreadEnvironment.fields,
  action: PeerThreadAction,
});

export class PeerThreadError extends Schema.TaggedError<PeerThreadError>()(
  "PeerThreadError",
  {
    reason: Schema.Literals(["missing", "denied", "unreachable", "incompatible", "failed"]),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}
