// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import {
  MessageId,
  ContextHandoffId,
  ProviderInstanceId,
  type OrchestrationV2ThreadProjection,
} from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import { modelSwitchSince } from "./modelSwitch.ts";

const instanceId = ProviderInstanceId.make("codex");
const selection = (model: string) => ({ instanceId, model });
const run = (
  message: string,
  ordinal: number,
  model: string,
  status: OrchestrationV2ThreadProjection["runs"][number]["status"] = "completed",
) =>
  ({
    ordinal,
    status,
    completedAt: null,
    contextHandoffId: null,
    userMessageId: MessageId.make(message),
    modelSelection: selection(model),
  }) as OrchestrationV2ThreadProjection["runs"][number];
const shown = (...messages: ReadonlyArray<string>) =>
  messages.map((message) => ({
    type: "user_message",
    messageId: MessageId.make(message),
    inputIntent: "turn_start",
    status: "completed",
    text: message,
    attachments: [],
  })) as unknown as OrchestrationV2ThreadProjection["turnItems"];

describe("modelSwitchSince", () => {
  it("measures from the latest run whose message is in the timeline", () => {
    // B failed before it started; its message shows "a -> b", so the next one must show "b -> a".
    expect(
      modelSwitchSince(
        {
          runs: [
            run("first", 1, "a"),
            run("failed", 2, "b", "failed"),
            run("queued", 3, "c", "queued"),
            run("undone", 4, "d", "rolled_back"),
          ],
          turnItems: shown("first", "failed", "queued", "undone"),
        },
        selection("a"),
      ),
    ).toEqual({ modelSwitch: { from: selection("b"), to: selection("a") } });
  });

  it("records nothing for a first run or an unchanged selection", () => {
    expect(modelSwitchSince({ runs: [], turnItems: [] }, selection("a"))).toEqual({});
    // A fork's first message compares with the run it forked from.
    expect(modelSwitchSince({ runs: [], turnItems: [] }, selection("a"), selection("b"))).toEqual({
      modelSwitch: { from: selection("b"), to: selection("a") },
    });
    expect(
      modelSwitchSince({ runs: [run("first", 1, "a")], turnItems: shown("first") }, selection("a")),
    ).toEqual({});
  });

  it("chains after a handoff and ignores bare compaction, queued prompts and async answers", () => {
    const hidden = shown("/compact", "queued", "async-answer:one").map((item) =>
      item.type === "user_message" && item.text === "queued"
        ? { ...item, status: "pending" as const, inputIntent: "queued_turn" as const }
        : item,
    );
    const state = {
      runs: [
        run("first", 1, "a"),
        { ...run("wake", 2, "b"), contextHandoffId: ContextHandoffId.make("handoff") },
        run("/compact", 3, "c"),
        run("queued", 4, "d"),
        run("async-answer:one", 5, "e"),
      ],
      turnItems: [...shown("first"), ...hidden],
    };
    const next = { ...selection("b"), instanceId: ProviderInstanceId.make("codex-work") };
    expect(modelSwitchSince(state, next)).toEqual({
      modelSwitch: { from: selection("b"), to: next },
    });
  });
  it("keeps a compact-looking prompt with attachments and detects an effort change", () => {
    const prompt = shown("/compact")[0]!;
    if (prompt.type !== "user_message") throw new Error("expected prompt");
    const state = {
      runs: [run("/compact", 1, "gpt")],
      turnItems: [
        {
          ...prompt,
          attachments: [
            {
              type: "image" as const,
              id: "image",
              name: "test.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
        },
      ],
    };
    const next = { ...selection("gpt"), options: [{ id: "reasoningEffort", value: "high" }] };
    expect(modelSwitchSince(state, next)).toEqual({
      modelSwitch: { from: selection("gpt"), to: next },
    });
  });
});
