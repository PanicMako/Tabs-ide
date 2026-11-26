import type { MessageId, OrchestrationThreadActivity } from "@tabs/contracts";
import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "../../session-logic";
import { visibleChatTimeline } from "./visibleChatTimeline";

const createdAt = "2026-11-25T12:00:00.000Z";

function work(id: string, tone: "tool" | "error" | "info"): TimelineEntry {
  return { kind: "work", id, createdAt, entry: { id, createdAt, tone, label: id } };
}

function message(id: string, role: "user" | "assistant"): TimelineEntry {
  return {
    kind: "message",
    id,
    createdAt,
    message: { id: id as MessageId, role, text: id, createdAt, streaming: false },
  };
}

describe("visibleChatTimeline", () => {
  const entries = [
    message("prompt", "user"),
    message("intermediate", "assistant"),
    work("successful", "tool"),
    work("running", "tool"),
    work("failed", "error"),
    work("approval", "info"),
    message("response", "assistant"),
    message("next-prompt", "user"),
    message("next-response", "assistant"),
  ];
  const activities = [
    { id: "successful", kind: "tool.completed", tone: "tool" },
  ] as OrchestrationThreadActivity[];

  it("retains running steps when hiding successes and always shows errors and approvals", () => {
    expect(
      visibleChatTimeline(entries, activities, "hideSuccessful").map((entry) => entry.id),
    ).toEqual([
      "prompt",
      "intermediate",
      "running",
      "failed",
      "approval",
      "response",
      "next-prompt",
      "next-response",
    ]);
    expect(visibleChatTimeline(entries, activities, "hideAll").map((entry) => entry.id)).toEqual([
      "prompt",
      "intermediate",
      "failed",
      "approval",
      "response",
      "next-prompt",
      "next-response",
    ]);
  });

  it("keeps one assistant response per turn in Zen and allows an unfiltered timeline", () => {
    expect(visibleChatTimeline(entries, activities, "zen").map((entry) => entry.id)).toEqual([
      "prompt",
      "failed",
      "approval",
      "response",
      "next-prompt",
      "next-response",
    ]);
    expect(visibleChatTimeline(entries, activities, "showAll")).toBe(entries);
  });
});
