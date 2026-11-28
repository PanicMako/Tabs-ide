import { RunId, type MessageId, type OrchestrationThreadActivity } from "@tabs/contracts";
import { describe, expect, it } from "vitest";
import type { TimelineEntry } from "../../session-logic";
import { visibleChatTimeline } from "./visibleChatTimeline";

const createdAt = "2026-11-25T12:00:00.000Z";

function work(id: string, tone: "tool" | "error" | "info"): TimelineEntry {
  return { kind: "work", id, createdAt, entry: { id, createdAt, tone, label: id } };
}

function message(
  id: string,
  role: "user" | "assistant",
  runId?: RunId,
  inputIntent?: "steer" | "promoted_queued_to_steer",
): Extract<TimelineEntry, { kind: "message" }> {
  return {
    kind: "message",
    id,
    createdAt,
    message: {
      id: id as MessageId,
      role,
      text: id,
      createdAt,
      streaming: false,
      ...(runId === undefined ? {} : { runId }),
      ...(inputIntent === undefined ? {} : { inputIntent }),
    },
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

  it("keeps the last reply for a settled run and hides partial replies while a run is live", () => {
    const finished = RunId.make("finished");
    const active = RunId.make("live");
    const turns = [
      message("prompt", "user"),
      message("work in progress", "assistant", finished),
      message("steer", "user"),
      message("final", "assistant", finished),
      message("next", "user"),
      message("partial", "assistant", active),
      work("failure", "error"),
    ];
    expect(visibleChatTimeline(turns, [], "zen", { runId: active }).map(({ id }) => id)).toEqual([
      "prompt",
      "steer",
      "final",
      "next",
      "failure",
    ]);
    expect(visibleChatTimeline(turns, [], "zen", { runId: null }).map(({ id }) => id)).toEqual([
      "prompt",
      "steer",
      "final",
      "next",
      "failure",
    ]);
    expect(visibleChatTimeline(turns, [], "zen").map(({ id }) => id)).toEqual([
      "prompt",
      "steer",
      "final",
      "next",
      "partial",
      "failure",
    ]);
  });

  it.each(["hideSuccessful", "hideAll", "zen"] as const)(
    "keeps rendered HTML in %s",
    (visibility) => {
      const artifact: TimelineEntry = {
        kind: "work",
        id: "successful",
        createdAt,
        entry: {
          id: "successful",
          createdAt,
          tone: "tool",
          label: "Rendered HTML",
          htmlRender: { attachmentId: "chart-html", title: "Chart", height: 420 },
        },
      };
      expect(visibleChatTimeline([artifact], activities, visibility)).toEqual([artifact]);
    },
  );

  it.each(["steer", "promoted_queued_to_steer"] as const)(
    "keeps an adjacent answer to a %s while the main response is active",
    (intent) => {
      const run = RunId.make("steered-run");
      const prompt = message("prompt", "user");
      const steer = message("steer", "user", run, intent);
      const answer = message("answer", "assistant", run);
      const main = message("main", "assistant", run);
      const unrelatedWork = work("command", "tool");
      expect(visibleChatTimeline([prompt, steer, answer, main], [], "zen", { runId: run })).toEqual(
        [prompt, steer, answer],
      );
      expect(visibleChatTimeline([prompt, steer, answer, main], [], "zen")).toEqual([
        prompt,
        steer,
        answer,
        main,
      ]);
      expect(visibleChatTimeline([prompt, steer, answer, unrelatedWork, main], [], "zen")).toEqual([
        prompt,
        steer,
        main,
      ]);
    },
  );

  it("preserves an explicit final answer across a superseding steer", () => {
    const run = RunId.make("superseded-run");
    const prompt = message("prompt", "user");
    const commentary = message("working", "assistant", run);
    const originalAnswer = message("original answer", "assistant", run);
    originalAnswer.message.assistantPhase = "final_answer";
    const steer = message("steer", "user", run, "steer");
    const main = message("later answer", "assistant", run);
    const timeline = [prompt, commentary, originalAnswer, steer, main];

    expect(visibleChatTimeline(timeline, [], "zen", { runId: run })).toEqual([
      prompt,
      originalAnswer,
      steer,
    ]);
    expect(visibleChatTimeline(timeline, [], "zen")).toEqual([prompt, originalAnswer, steer, main]);
  });

  it("shows the recovered unphased reply and hides superseded commentary in Zen", () => {
    const run = RunId.make("superseded-run");
    const prompt = message("prompt", "user");
    const answer = message("older answer", "assistant", run);
    answer.message.supersededReply = true;
    const cutOff = message("cut off", "assistant", run);
    cutOff.message.supersededReply = false;
    const steer = message("steer", "user", run, "steer");
    const main = message("later answer", "assistant", run);
    const entries = [prompt, answer, cutOff, steer, main];

    expect(visibleChatTimeline(entries, [], "zen", { runId: run })).toEqual([
      prompt,
      answer,
      steer,
    ]);
    expect(visibleChatTimeline(entries, [], "zen")).toEqual([prompt, answer, steer, main]);
    expect(visibleChatTimeline([prompt, cutOff], [], "zen")).toEqual([prompt]);
    expect(visibleChatTimeline(entries, [], "showAll")).toBe(entries);
  });
});
