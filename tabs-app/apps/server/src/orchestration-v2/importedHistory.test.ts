import { ThreadId } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import { importedMessageEvents } from "./importedHistory.ts";

describe("importedMessageEvents", () => {
  it("builds run-less message and turn-item events for user, assistant, and reasoning entries", () => {
    const threadId = ThreadId.makeUnsafe("thread:import:deadbeef");
    const userEvents = importedMessageEvents({
      prefix: "thread-import:v1",
      threadId,
      index: 0,
      message: { role: "user", text: "Hello", createdAt: "2026-01-01T00:00:00.000Z" },
    });
    expect(userEvents).toHaveLength(2);
    expect(userEvents[0]?.type).toBe("message.updated");
    expect(userEvents[1]?.type).toBe("turn-item.updated");

    const reasoningEvents = importedMessageEvents({
      prefix: "thread-import:v1",
      threadId,
      index: 1,
      message: { role: "reasoning", text: "Thinking", createdAt: "2026-01-01T00:00:01.000Z" },
    });
    expect(reasoningEvents).toHaveLength(1);
    expect(reasoningEvents[0]?.type).toBe("turn-item.updated");
  });
});
