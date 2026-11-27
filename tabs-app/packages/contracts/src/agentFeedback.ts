import * as Schema from "effect/Schema";

import { ThreadId, TurnItemId } from "./baseSchemas.ts";

export const AgentFeedbackMode = Schema.Literals(["off", "on-request"]);
export const AgentFeedbackKind = Schema.Literals([
  "bug",
  "confusing",
  "missing_capability",
  "wrong_docs",
  "other",
]);
const FeedbackText = Schema.String.check(Schema.isMaxLength(300));
export const AgentFeedbackReport = Schema.Struct({
  kind: AgentFeedbackKind,
  subject: FeedbackText,
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText,
});
export type AgentFeedbackReport = typeof AgentFeedbackReport.Type;

export const AgentFeedbackConversation = Schema.Array(
  Schema.Struct({
    role: Schema.Literals(["user", "assistant"]),
    text: Schema.String.check(Schema.isMaxLength(1000)),
  }),
).check(Schema.isMaxLength(8));

export const AgentFeedbackStatus = Schema.Literals([
  "pending",
  "submitting",
  "sent",
  "declined",
  "cancelled",
]);
export type AgentFeedbackStatus = typeof AgentFeedbackStatus.Type;

export const AgentFeedbackCard = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  report: AgentFeedbackReport,
  conversation: Schema.optionalKey(AgentFeedbackConversation),
  feedbackStatus: AgentFeedbackStatus,
});
export type AgentFeedbackCard = typeof AgentFeedbackCard.Type;

export const AgentFeedbackAnswerInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  answer: Schema.Literals(["send", "decline"]),
  includeConversation: Schema.optionalKey(Schema.Boolean),
});
export type AgentFeedbackAnswerInput = typeof AgentFeedbackAnswerInput.Type;

export class AgentFeedbackRequestError extends Schema.TaggedError<AgentFeedbackRequestError>()(
  "AgentFeedbackRequestError",
  {
    reason: Schema.Literals([
      "not_found",
      "already_answered",
      "feedback_off",
      "delivery_failed",
      "record_failed",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_found":
        return "This feedback request no longer exists on this thread.";
      case "already_answered":
        return "This feedback request was already answered.";
      case "feedback_off":
        return "Agent feedback is off.";
      case "delivery_failed":
        return "Tabs could not confirm delivery of the report.";
      case "record_failed":
        return "Tabs could not record your answer.";
    }
  }
}
