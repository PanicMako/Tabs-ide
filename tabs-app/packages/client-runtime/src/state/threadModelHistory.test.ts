// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import {
  MessageId,
  ProviderInstanceId,
  type ServerProvider,
  type OrchestrationV2ThreadProjection,
} from "@tabs/contracts";
import { describe, expect, it } from "vitest";
import { threadModelHistory, resolveModelSwitchChange } from "./threadModelHistory.ts";
const from = ProviderInstanceId.make("codex_personal");
describe("model switch change", () => {
  const selection = (model: string, options?: Record<string, string>) => ({
    instanceId: from,
    model,
    ...(options === undefined
      ? {}
      : { options: Object.entries(options).map(([id, value]) => ({ id, value })) }),
  });
  const providers = [
    {
      instanceId: from,
      models: ["gpt", "mini"].map((slug) => ({
        slug,
        capabilities: {
          optionDescriptors: [
            { id: "serviceTier", type: "select", options: [{ id: "fast", label: "Fast" }] },
            {
              id: "thought_level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      })),
    },
  ] as unknown as ServerProvider[];

  it("shows only what changed, reading an unset effort as the default", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "high" }) },
        providers,
      ),
    ).toEqual({
      accountChanged: false,
      modelChanged: false,
      effort: { from: "Medium", to: "High" },
    });
    expect(
      resolveModelSwitchChange({ from: selection("gpt"), to: selection("mini") }, providers),
    ).toEqual({ accountChanged: false, modelChanged: true, effort: null });
  });

  it("labels the default variant sentinel when the catalog lacks the model", () => {
    expect(
      resolveModelSwitchChange(
        {
          from: selection("retired", { variant: "t3:default" }),
          to: selection("retired", { variant: "high" }),
        },
        providers,
      ),
    ).toEqual({
      accountChanged: false,
      modelChanged: false,
      effort: { from: "Default", to: "high" },
    });
  });
});

const a = { instanceId: from, model: "gpt" };
const b = { instanceId: ProviderInstanceId.make("codex_work"), model: "gpt" };
const c = { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" };
const get = (changes: Record<string, unknown>) =>
  threadModelHistory({
    thread: { lineage: {} },
    messages: [],
    runs: [],
    attempts: [],
    visibleTurnItems: [],
    ...changes,
  } as unknown as OrchestrationV2ThreadProjection);
const turn = (id: string, modelSelection: typeof a, status = "completed") => ({
  id,
  modelSelection,
  status,
  userMessageId: id,
});
const msg = (id: string, text = id) => ({ id, runId: id, text, role: "user", attachments: [] });
const id = (value: string) => MessageId.make(value);
it("shows same-model account changes but ignores service-only changes", () => {
  expect(resolveModelSwitchChange({ from: a, to: b }, [])).toEqual({
    accountChanged: true,
    modelChanged: false,
    effort: null,
  });
  expect(
    resolveModelSwitchChange(
      { from: a, to: { ...a, options: [{ id: "serviceTier", value: "fast" }] } },
      [],
    ),
  ).toBeNull();
});
it("uses historical attempts and preserves both sides of a switch across a restart", () => {
  const history = get({
    runs: [turn("m2", b)],
    attempts: [
      { rootNodeId: "n1", modelSelection: a },
      { rootNodeId: "n2", modelSelection: b },
    ],
    messages: [{ ...msg("r1"), runId: "m2", role: "assistant" }, msg("m2")],
    visibleTurnItems: [
      {
        visibility: "local",
        item: { type: "assistant_message", messageId: "r1", nodeId: "n1", runId: "m2" },
      },
      {
        visibility: "local",
        item: {
          type: "user_message",
          messageId: "m2",
          nodeId: "n2",
          runId: "m2",
          modelSwitch: { from: a, to: b },
        },
      },
    ],
  });
  expect(history.get(id("r1"))?.modelSelection).toEqual(a);
  expect(history.get(id("m2"))?.modelSwitch).toEqual({ from: a, to: b });
});
it("suppresses stored changes on hidden prompts, including inherited compaction", () => {
  const history = get({
    visibleTurnItems: [
      {
        visibility: "inherited",
        item: {
          type: "user_message",
          messageId: "c",
          text: "/compact",
          modelSwitch: { from: a, to: b },
        },
      },
      {
        visibility: "local",
        item: {
          type: "user_message",
          messageId: "q",
          text: "wait",
          inputIntent: "queued_turn",
          status: "pending",
          modelSwitch: { from: a, to: b },
        },
      },
    ],
  });
  expect(history.get(id("c"))?.modelSwitch).toBeUndefined();
  expect(history.get(id("q"))?.modelSwitch).toBeUndefined();
});
it("chains once across an old handoff, skipping compact, queued and rolled back turns", () => {
  const history = get({
    runs: [
      turn("m1", a),
      turn("q", b, "queued"),
      turn("u", c, "rolled_back"),
      turn("compact", c),
      turn("m2", b),
      turn("m3", c),
    ],
    messages: [msg("m1"), msg("q"), msg("u"), msg("compact", "/compact"), msg("m2"), msg("m3")],
    visibleTurnItems: [
      { visibility: "local", item: { type: "handoff", runId: "m2", fromModelSelections: [a] } },
    ],
  });
  expect(history.get(id("m1"))?.modelSwitch).toBeUndefined();
  expect(history.get(id("compact"))?.modelSwitch).toBeUndefined();
  expect(history.get(id("m2"))).toEqual({
    modelSelection: b,
    modelSwitch: { from: a, to: b },
    contextHandoff: true,
  });
  expect(history.get(id("m3"))?.modelSwitch).toEqual({ from: b, to: c });
});
it("keeps inherited accounts without making the parent an anchor for side chats", () => {
  const fork = {
    runs: [turn("m2", b)],
    messages: [msg("m2")],
    visibleTurnItems: [
      {
        visibility: "inherited",
        sourceModelSelection: a,
        item: { ...msg("m1"), messageId: "m1", type: "user_message" },
      },
      {
        visibility: "inherited",
        sourceModelSelection: a,
        item: { messageId: "r1", type: "assistant_message" },
      },
    ],
  };
  expect(get(fork).get(id("m2"))?.modelSwitch).toEqual({ from: a, to: b });
  const side = get({ ...fork, thread: { lineage: { sideChat: true } } });
  expect(side.get(id("r1"))?.modelSelection).toEqual(a);
  expect(side.get(id("m2"))?.modelSwitch).toBeUndefined();
});
