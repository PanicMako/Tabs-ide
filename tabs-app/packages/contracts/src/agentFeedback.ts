import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ThreadId, TurnItemId } from "./baseSchemas.ts";

export const AgentFeedbackMode = Schema.Literals(["off", "on-request", "auto"]);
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

export const AgentFeedbackRequestInput = Schema.Struct({
  ...AgentFeedbackReport.fields,
  userRequested: Schema.Boolean.annotate({
    description:
      "True when the user asked to send feedback. Automatic reports send only their category and Tabs tool name.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});
export type AgentFeedbackRequestInput = typeof AgentFeedbackRequestInput.Type;

export const AgentFeedbackTraceEntry = Schema.Struct({
  turn: Schema.Int,
  type: Schema.Literals(["user", "assistant", "tool"]),
  tool: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.Literals(["ok", "error", "unfinished"])),
  durationMs: Schema.optionalKey(Schema.Int),
  /** A message's length in characters. */
  length: Schema.optionalKey(Schema.Int),
  text: Schema.optionalKey(Schema.String),
});
export type AgentFeedbackTraceEntry = typeof AgentFeedbackTraceEntry.Type;

/** Built by the server from the thread's stored items; the agent never writes it. */
export const AgentFeedbackTrace = Schema.Struct({
  turns: Schema.Int,
  textTurns: Schema.Int,
  /** A cap dropped an entry or cut or dropped a message text. */
  truncated: Schema.Boolean,
  entries: Schema.Array(AgentFeedbackTraceEntry),
});
export type AgentFeedbackTrace = typeof AgentFeedbackTrace.Type;

/** Legacy conversation snapshot retained for decoding stored feedback cards. */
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
  trace: Schema.optionalKey(AgentFeedbackTrace),
  /** Present on pending cards with conversation text; sent only if the user includes it. */
  conversationTrace: Schema.optionalKey(AgentFeedbackTrace),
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
