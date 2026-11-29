import { ThreadId, TurnItemId, type AgentFeedbackCard as Feedback } from "@tabs/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { deriveWorkLogEntries } from "../../session-logic";
import { activityFromTurnItem } from "../../state/turnItemActivities";
import { AgentFeedbackCard } from "./AgentFeedbackCard";

vi.mock("../../connection/environmentApiRegistry", () => ({
  environmentApi: vi.fn(() => {
    throw new Error("Review should not issue a request.");
  }),
  isPrimaryEnvironment: (id: string) => id === "primary",
}));

const threadId = ThreadId.make("thread-feedback");
const turnItemId = TurnItemId.make("turn-item:feedback-request:run-1");
const traceFeedback: Feedback = {
  threadId,
  turnItemId,
  report: { kind: "bug", subject: "Tabs work log", expected: "A row", actual: "", workaround: "" },
  trace: {
    turns: 2,
    textTurns: 0,
    truncated: false,
    entries: [
      { turn: 1, type: "user", length: 28 },
      { turn: 2, type: "tool", tool: "shell", outcome: "error" },
    ],
  },
  conversationTrace: {
    turns: 2,
    textTurns: 1,
    truncated: false,
    entries: [
      { turn: 1, type: "user", length: 28, text: "Private conversation preview" },
      { turn: 2, type: "tool", tool: "shell", outcome: "error" },
    ],
  },
  feedbackStatus: "pending",
};
const legacyFeedback: Feedback = {
  threadId,
  turnItemId,
  report: { kind: "bug", subject: "Tabs work log", expected: "A row", actual: "", workaround: "" },
  conversation: [{ role: "user", text: "Private legacy preview" }],
  feedbackStatus: "pending",
};

describe("AgentFeedbackCard", () => {
  it("renders the report, outline summary, review actions and an unchecked conversation choice", () => {
    const html = renderToStaticMarkup(
      <AgentFeedbackCard environmentId="primary" feedback={traceFeedback} threadId={threadId} />,
    );
    expect(html).toContain("Tabs work log");
    expect(html).toContain("Outline of 2 recent turns, no message text");
    expect(html).toContain("Later");
    expect(html).toContain("Don&#x27;t send");
    expect(html).toContain("Include the conversation preview");
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain('data-checked=""');
    expect(html).not.toContain("Private conversation preview");
  });

  it("hides the response actions and conversation text when viewing a fork, remote environment or settled card", () => {
    for (const markup of [
      <AgentFeedbackCard
        key="fork"
        environmentId="primary"
        feedback={traceFeedback}
        threadId={ThreadId.make("fork")}
      />,
      <AgentFeedbackCard
        key="remote"
        environmentId="remote"
        feedback={traceFeedback}
        threadId={threadId}
      />,
      <AgentFeedbackCard
        key="declined"
        environmentId="primary"
        feedback={{
          threadId,
          turnItemId,
          report: traceFeedback.report,
          ...(traceFeedback.trace ? { trace: traceFeedback.trace } : {}),
          feedbackStatus: "declined",
        }}
        threadId={threadId}
      />,
    ]) {
      const html = renderToStaticMarkup(markup);
      expect(html).not.toContain("Include the conversation preview");
      expect(html).not.toContain("Private conversation preview");
      expect(html).not.toContain("Don&#x27;t send");
    }
  });

  it("preserves stored legacy feedback cards without a trace", () => {
    const pendingHtml = renderToStaticMarkup(
      <AgentFeedbackCard environmentId="primary" feedback={legacyFeedback} threadId={threadId} />,
    );
    expect(pendingHtml).toContain("Include the conversation preview");
    expect(pendingHtml).not.toContain("Private legacy preview");

    const sentHtml = renderToStaticMarkup(
      <AgentFeedbackCard
        environmentId="primary"
        feedback={{ ...legacyFeedback, feedbackStatus: "sent" }}
        threadId={threadId}
      />,
    );
    expect(sentHtml).toContain("Sent");
    expect(sentHtml).toContain("Private legacy preview");
  });

  it("projects feedback independently from provider question activities", () => {
    const activity = activityFromTurnItem({
      ...traceFeedback,
      id: turnItemId,
      type: "feedback_request",
      status: "completed",
    });
    expect(activity?.kind).toBe("agent-feedback.request");
    expect(deriveWorkLogEntries(activity ? [activity] : [], undefined)[0]?.agentFeedback).toEqual(
      traceFeedback,
    );
  });
});
