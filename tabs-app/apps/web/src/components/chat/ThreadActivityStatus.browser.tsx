import type { MessageId } from "@tabs/contracts";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";
import type { TimelineEntry } from "../../session-logic";
import { ThreadActivityStatus } from "./ThreadActivityStatus";

const createdAt = "2026-11-25T12:00:00.000Z";
const reply: TimelineEntry = {
  id: "reply",
  kind: "message",
  createdAt,
  message: {
    id: "reply" as MessageId,
    role: "assistant",
    text: "An intermediate response.",
    createdAt,
    streaming: false,
  },
};
const step: TimelineEntry = {
  id: "step",
  kind: "work",
  createdAt,
  entry: { id: "step", label: "Inspecting project files", tone: "tool", createdAt },
};

it("starts silently, announces approvals and completion, and reads only intermediate messages", async () => {
  const view = await render(
    <ThreadActivityStatus status="working" level="messages" entries={[reply]} />,
  );
  try {
    const [status, detail] = Array.from(document.querySelectorAll('[role="status"]'));
    expect(status?.textContent).toBe("");
    expect(detail?.textContent).toBe("");
    await view.rerender(
      <ThreadActivityStatus
        status="needs-approval"
        requestId="approval"
        level="messages"
        entries={[reply, step]}
      />,
    );
    await expect.poll(() => status?.textContent).toBe("Needs approval");
    await expect.poll(() => detail?.textContent).toBe("An intermediate response.");
    await view.rerender(
      <ThreadActivityStatus
        status={null}
        outcome="completed"
        level="messages"
        entries={[reply, step]}
      />,
    );
    await expect.poll(() => status?.textContent).toBe("Done");
  } finally {
    await view.unmount();
  }
});
