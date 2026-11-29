import * as Schema from "effect/Schema";
import { RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { IssueRef } from "./issue.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const PEER_WORKFLOW_START_PATH = "/api/links/workflow/start";
export const PEER_WORKFLOW_RESULT_PATH = "/api/links/workflow/result";
export const PEER_WORKFLOW_INTERRUPT_PATH = "/api/links/workflow/interrupt";

export const PeerWorkflowStartInput = Schema.Struct({
  key: TrimmedNonEmptyString,
  origin: Schema.Struct({
    runId: TrimmedNonEmptyString,
    workflow: TrimmedNonEmptyString,
    step: TrimmedNonEmptyString,
  }),
  title: TrimmedNonEmptyString,
  prompt: Schema.String,
  outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  model: Schema.optional(ModelSelection),
  project: Schema.optional(TrimmedNonEmptyString),
  thread: Schema.optional(ThreadId),
  issue: Schema.optional(
    Schema.Union([IssueRef, Schema.Struct({ project: Schema.String, url: Schema.String })]),
  ),
  launch: Schema.optional(
    Schema.Struct({
      workspace: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
      runtimeMode: Schema.optional(RuntimeMode),
      interactionMode: Schema.optional(ProviderInteractionMode),
    }),
  ),
});
export type PeerWorkflowStartInput = typeof PeerWorkflowStartInput.Type;

export const PeerWorkflowTurn = Schema.Struct({
  threadId: ThreadId,
  turnId: RunId,
});
export type PeerWorkflowTurn = typeof PeerWorkflowTurn.Type;

export const PeerWorkflowAgentResult = Schema.Struct({
  ending: Schema.Literals(["completed", "failed", "stopped"]),
  detail: Schema.String,
  reply: Schema.String,
  output: Schema.optional(Schema.Json),
});

export const PeerWorkflowResult = Schema.Union([
  PeerWorkflowAgentResult,
  Schema.Struct({ ending: Schema.Literal("pending") }),
]);

export const PeerWorkflowInterruptResult = Schema.Literals(["stopped", "ended"]);

export class PeerWorkflowError extends Schema.TaggedError<PeerWorkflowError>()(
  "PeerWorkflowError",
  { message: TrimmedNonEmptyString },
  { httpApiStatus: 422 },
) {}
