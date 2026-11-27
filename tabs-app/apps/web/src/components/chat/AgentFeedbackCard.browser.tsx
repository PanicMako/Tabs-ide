import "../../index.css";
import { ThreadId, TurnItemId, type AgentFeedbackCard as Feedback } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AgentFeedbackCard } from "./AgentFeedbackCard";

const answer = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../connection/environmentApiRegistry", () => ({
  environmentApi: async () => ({ server: { answerAgentFeedbackRequest: answer } }),
  isPrimaryEnvironment: (id: string) => id === "primary",
}));

const threadId = ThreadId.make("feedback-thread");
const turnItemId = TurnItemId.make("feedback-item");
const feedback: Feedback = {
  threadId,
  turnItemId,
  report: { kind: "bug", subject: "Tabs work log", expected: "A row", actual: "", workaround: "" },
  conversation: [{ role: "user", text: "Scrubbed preview" }],
  feedbackStatus: "pending",
};

it.each([false, true])("requires Send and respects preview consent (%s)", async (include) => {
  answer.mockClear();
  const view = await render(
    <AgentFeedbackCard environmentId="primary" threadId={threadId} feedback={feedback} />,
  );
  try {
    const preview = page.getByRole("checkbox", { name: "Include the conversation preview" });
    const summary = page.getByText("Feedback for Tabs", { exact: false }).first();
    await expect.element(preview).not.toBeChecked();
    await preview.click();
    await expect.element(page.getByText("Scrubbed preview")).toBeVisible();
    await page.getByRole("button", { name: "Later" }).click();
    await expect.element(summary).toHaveFocus();
    expect(answer).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect.element(preview).not.toBeChecked();
    if (include) await preview.click();
    expect(answer).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => answer.mock.calls.length).toBe(1);
    expect(answer).toHaveBeenCalledWith({
      threadId,
      turnItemId,
      answer: "send",
      ...(include ? { includeConversation: true } : {}),
    });
    await expect.element(page.getByRole("status")).toHaveTextContent("Sent");
  } finally {
    await view.unmount();
  }
});
