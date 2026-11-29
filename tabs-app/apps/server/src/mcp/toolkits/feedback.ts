import { AgentFeedbackRequestInput, OrchestratorMcpFailure } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/unstable/ai";

import { AGENT_FEEDBACK_TOOL_NAME, AgentFeedback } from "../../feedback/AgentFeedback.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import { readMutationCaller } from "../threadAccess.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";

export const FeedbackToolkit = Toolkit.make(
  Tool.make(AGENT_FEEDBACK_TOOL_NAME, {
    description:
      "When the user asks you to report a problem with Tabs, show a feedback report for their approval. Describe Tabs behavior in your own words. Never quote the user, code, files, or secrets. A report opens a card where the user approves it and chooses whether to include the conversation of the `turns` you set, so never paste the conversation into the report. If the user did not ask, set userRequested to false. It only works when Automatic agent feedback is enabled, and sends only a category and registered Tabs tool name.",
    parameters: AgentFeedbackRequestInput,
    success: Schema.Struct({ status: Schema.Literals(["awaiting_approval", "sent"]) }),
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      AgentFeedback,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService,
    ],
  }).annotate(Tool.Destructive, false),
);

export const feedbackHandlers = FeedbackToolkit.toLayer({
  t3_feedback: (input) =>
    Effect.gen(function* () {
      const { scope } = yield* readMutationCaller();
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        AGENT_FEEDBACK_TOOL_NAME,
      );
      const feedback = yield* AgentFeedback;
      return yield* feedback.request(thread, input);
    }),
});
