import type { AgentFeedbackCard, AgentFeedbackTrace } from "@tabs/contracts";

import { m, type MessageResolver } from "../i18n/messages";

const seconds = (ms: number) => `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)} s`;

/** The trace that Send transmits: the outline, or with conversation included, its scrubbed text too. */
export function feedbackCardTrace(
  feedback: Pick<AgentFeedbackCard, "trace" | "conversationTrace">,
  includeConversation: boolean,
): AgentFeedbackTrace | undefined {
  return includeConversation && feedback.conversationTrace !== undefined
    ? feedback.conversationTrace
    : feedback.trace;
}

/** One line per trace entry, plus the scrubbed message text when included. */
export function feedbackTraceLines(
  trace: AgentFeedbackTrace,
  t: MessageResolver = m,
): ReadonlyArray<{ readonly key: string; readonly line: string; readonly text?: string }> {
  return trace.entries.map((entry, index) => {
    const what =
      entry.type === "tool"
        ? [
            entry.tool ?? "tool",
            entry.outcome,
            entry.durationMs === undefined ? undefined : seconds(entry.durationMs),
          ]
            .filter((part) => part !== undefined)
            .join(" · ")
        : (() => {
            const count = entry.length ?? 0;
            const speaker = t(entry.type === "user" ? "You" : "Agent");
            return count === 1
              ? t("{speaker} · 1 character", { speaker })
              : t("{speaker} · {count} characters", { speaker, count });
          })();
    return {
      key: `${index}`,
      line: t("Turn {turn} · {what}", { turn: entry.turn, what }),
      ...(entry.text === undefined ? {} : { text: entry.text }),
    };
  });
}

// Counted back to the oldest turn with text, so a newer turn without any is still inside it.
const textSpan = (trace: AgentFeedbackTrace) => {
  const withText = trace.entries.filter((entry) => entry.text !== undefined);
  return withText.length === 0
    ? 0
    : trace.turns - Math.min(...withText.map((entry) => entry.turn)) + 1;
};

/** What the trace holds, in one line. */
export function feedbackTraceSummary(trace: AgentFeedbackTrace, t: MessageResolver = m): string {
  const turnsLabel =
    trace.turns === 1 ? t("1 recent turn") : t("{turns} recent turns", { turns: trace.turns });
  const span = textSpan(trace);
  const textLabel =
    span === 0
      ? t("no message text")
      : span === 1
        ? t("message text of the last turn")
        : t("message text of the last {textTurns} turns", { textTurns: span });
  return trace.truncated
    ? t("Outline of {turnsLabel}, {textLabel}, shortened to fit", { turnsLabel, textLabel })
    : t("Outline of {turnsLabel}, {textLabel}", { turnsLabel, textLabel });
}

/** What the conversation opt-in adds: the scrubbed text of the turns the problem spans. */
export function feedbackConversationHint(
  trace: AgentFeedbackTrace,
  t: MessageResolver = m,
): string {
  const span = textSpan(trace);
  return span === 1
    ? t("Adds the scrubbed text of your messages and the agent's replies in the last turn.")
    : t(
        "Adds the scrubbed text of your messages and the agent's replies in the last {textTurns} turns.",
        { textTurns: span },
      );
}
