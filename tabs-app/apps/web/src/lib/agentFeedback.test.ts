import { describe, expect, it } from "vitest";

import {
  feedbackCardTrace,
  feedbackConversationHint,
  feedbackTraceLines,
  feedbackTraceSummary,
} from "./agentFeedback";

describe("agentFeedback helpers", () => {
  it("formats outline and conversation trace summaries, lines, and hints", () => {
    const trace = {
      turns: 2,
      textTurns: 1,
      truncated: false,
      entries: [
        { turn: 1, type: "user" as const, length: 5, text: "Hello" },
        {
          turn: 2,
          type: "tool" as const,
          tool: "t3_thread_read",
          outcome: "error" as const,
          durationMs: 1_500,
        },
      ],
    };

    expect(feedbackTraceLines(trace)).toEqual([
      { key: "0", line: "Turn 1 · You · 5 characters", text: "Hello" },
      { key: "1", line: "Turn 2 · t3_thread_read · error · 1.5 s" },
    ]);

    const older = {
      turns: 5,
      textTurns: 1,
      truncated: false,
      entries: [
        { turn: 4, type: "user" as const, length: 1, text: "A" },
        { turn: 5, type: "tool" as const, tool: "shell", outcome: "ok" as const },
      ],
    };
    expect(feedbackTraceSummary(older)).toBe(
      "Outline of 5 recent turns, message text of the last 2 turns",
    );
    expect(feedbackConversationHint(older)).toBe(
      "Adds the scrubbed text of your messages and the agent's replies in the last 2 turns.",
    );
    expect(feedbackTraceLines(older)[0]?.line).toBe("Turn 4 · You · 1 character");
  });

  it("picks outline vs conversation trace based on consent and marks truncated summaries", () => {
    const outline = { turns: 1, textTurns: 0, truncated: true, entries: [] };
    const conversationTrace = { turns: 1, textTurns: 1, truncated: true, entries: [] };
    expect(feedbackCardTrace({ trace: outline, conversationTrace }, false)).toBe(outline);
    expect(feedbackCardTrace({ trace: outline, conversationTrace }, true)).toBe(conversationTrace);
    expect(feedbackTraceSummary(outline)).toBe(
      "Outline of 1 recent turn, no message text, shortened to fit",
    );
  });
});
