import {
  CommandId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import * as Schema from "effect/Schema";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderUserInputAnswers } from "./providerPolicy.ts";

export const PEER_REMOTE_CHILD_CREATE_PATH = "/api/links/inbound/remote-delegation/child" as const;
export const PEER_REMOTE_CHILD_STATUS_PATH = "/api/links/inbound/remote-delegation/status" as const;
export const PEER_REMOTE_CHILD_ANSWER_PATH = "/api/links/inbound/remote-delegation/answer" as const;

export const PeerRemoteChildAnswerInput = Schema.Struct({
  parentThreadId: ThreadId,
  taskId: TrimmedNonEmptyString,
  environmentId: TrimmedNonEmptyString,
  threadId: ThreadId,
  requestId: TrimmedNonEmptyString,
  runtimeRequestId: RuntimeRequestId,
  answers: ProviderUserInputAnswers,
});
export type PeerRemoteChildAnswerInput = typeof PeerRemoteChildAnswerInput.Type;

export const PeerRemoteChildAnswerResult = Schema.Struct({ replayed: Schema.Boolean });
export type PeerRemoteChildAnswerResult = typeof PeerRemoteChildAnswerResult.Type;

export const PeerRemoteChildStatusInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  threadId: ThreadId,
});
export type PeerRemoteChildStatusInput = typeof PeerRemoteChildStatusInput.Type;

export const PeerRemoteChildStatusResult = Schema.Struct({
  status: Schema.Literals([
    "running",
    "waiting",
    "completed",
    "failed",
    "cancelled",
    "interrupted",
  ]),
  result: Schema.optional(Schema.String),
  pendingRequestIds: Schema.Array(TrimmedNonEmptyString),
});
export type PeerRemoteChildStatusResult = typeof PeerRemoteChildStatusResult.Type;

export const PeerRemoteChildCreateInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
});
export type PeerRemoteChildCreateInput = typeof PeerRemoteChildCreateInput.Type;

export const PeerRemoteChildCreateResult = Schema.Struct({
  threadId: ThreadId,
  createCommandId: CommandId,
  dispatchCommandId: CommandId,
});
export type PeerRemoteChildCreateResult = typeof PeerRemoteChildCreateResult.Type;
