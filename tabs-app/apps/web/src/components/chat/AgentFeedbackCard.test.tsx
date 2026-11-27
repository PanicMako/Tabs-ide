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
const feedback: Feedback = {
  threadId,
  turnItemId,
  report: { kind: "bug", subject: "Tabs work log", expected: "A row", actual: "", workaround: "" },
  conversation: [{ role: "user", text: "Private conversation preview" }],
  feedbackStatus: "pending",
};

describe("AgentFeedbackCard", () => {
  it("renders the report, review actions and an unchecked conversation choice", () => {
    const html = renderToStaticMarkup(
      <AgentFeedbackCard environmentId="primary" feedback={feedback} threadId={threadId} />,
    );
    expect(html).toContain("Tabs work log");
    expect(html).toContain("Later");
    expect(html).toContain("Don&#x27;t send");
    expect(html).toContain("Include the conversation preview");
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain("Private conversation preview");
  });

  it("hides the response actions when viewing a fork, remote environment or settled card", () => {
    for (const markup of [
      <AgentFeedbackCard
        key="fork"
        environmentId="primary"
        feedback={feedback}
        threadId={ThreadId.make("fork")}
      />,
      <AgentFeedbackCard
        key="remote"
        environmentId="remote"
        feedback={feedback}
        threadId={threadId}
      />,
      <AgentFeedbackCard
        key="declined"
        environmentId="primary"
        feedback={{ ...feedback, feedbackStatus: "declined" }}
        threadId={threadId}
      />,
    ]) {
      const html = renderToStaticMarkup(markup);
      expect(html).not.toContain("Include the conversation preview");
      expect(html).not.toContain("<button");
    }
  });

  it("projects feedback independently from provider question activities", () => {
    const activity = activityFromTurnItem({
      ...feedback,
      id: turnItemId,
      type: "feedback_request",
      status: "completed",
    });
    expect(activity?.kind).toBe("agent-feedback.request");
    expect(deriveWorkLogEntries(activity ? [activity] : [], undefined)[0]?.agentFeedback).toEqual(
      feedback,
    );
  });
});
