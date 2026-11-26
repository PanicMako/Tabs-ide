import {
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
  WorkflowHook,
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunReference,
  WorkflowRunStatus,
  WorkflowSignalResult,
  WorkflowStep,
  WorkflowStoreEntry,
  WorkflowWithdrawResult,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/unstable/ai";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const WORKFLOW_TOOL_NAME = "t3_workflow";
export const WORKFLOW_READ_ACTIONS = ["list", "read", "questions", "store"] as const;

// Wait names, channels and store keys match exactly, including spaces.
const ExactName = Schema.String.check(
  Schema.makeFilter((name: string) => name.trim().length > 0, { expected: "a non-blank string" }),
);

function visibleOutsideThreads(): boolean {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope?.thread === undefined && scope?.client !== undefined;
}

const WorkflowTool = Tool.make(WORKFLOW_TOOL_NAME, {
  description:
    "Manage registered durable workflows in this Tabs environment. Start with workflow, input and idempotencyKey. List by status or tag. Read a run and its steps. List open questions by kind or read hook paths. Read store entries by key prefix, set a key to value, or delete a key. Signal a runId and wait or a workflow and channel with value and an optional retryable signalId. Withdraw a question, resume a paused run, or cancel a run.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...WORKFLOW_READ_ACTIONS,
      "hooks",
      "start",
      "signal",
      "resume",
      "cancel",
      "withdraw",
      "store_set",
      "store_delete",
    ]),
    workflow: Schema.optionalKey(TrimmedNonEmptyString),
    input: Schema.optionalKey(Schema.Json),
    idempotencyKey: Schema.optionalKey(TrimmedNonEmptyString),
    runId: Schema.optionalKey(TrimmedNonEmptyString),
    status: Schema.optionalKey(WorkflowRunStatus),
    tag: Schema.optionalKey(ExactName),
    kind: Schema.optionalKey(ExactName),
    wait: Schema.optionalKey(ExactName),
    key: Schema.optionalKey(ExactName),
    channel: Schema.optionalKey(ExactName),
    value: Schema.optionalKey(Schema.Json),
    signalId: Schema.optionalKey(TrimmedNonEmptyString),
    reason: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({
    run: Schema.optionalKey(WorkflowRun),
    steps: Schema.optionalKey(Schema.Array(WorkflowStep)),
    references: Schema.optionalKey(Schema.Array(WorkflowRunReference)),
    runs: Schema.optionalKey(Schema.Array(WorkflowRun)),
    questions: Schema.optionalKey(Schema.Array(WorkflowQuestion)),
    hooks: Schema.optionalKey(Schema.Array(WorkflowHook)),
    entries: Schema.optionalKey(Schema.Array(WorkflowStoreEntry)),
    delivery: Schema.optionalKey(WorkflowSignalResult),
    withdrawal: Schema.optionalKey(WorkflowWithdrawResult),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    Crypto.Crypto,
  ],
})
  .annotate(Tool.Title, "Workflow runs")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, visibleOutsideThreads);

export const WorkflowToolkit = Toolkit.make(WorkflowTool);
