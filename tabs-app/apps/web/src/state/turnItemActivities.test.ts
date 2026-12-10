import { describe, expect, it } from "vitest";
import { deriveWorkLogEntries } from "../session-logic";
import {
  TURN_ITEM_ACTIVITY_ID_PREFIX,
  activitiesFromTurnItems,
  mergeTurnItemActivities,
  withoutDisabledMcpSignIns,
} from "./turnItemActivities";

// Shapes taken from a real OpenCode thread: a shell command that worked, and `read` calls the
// provider rejected because the model sent `path` instead of `filePath`.
const command = {
  id: "item-command",
  type: "command_execution",
  status: "completed",
  ordinal: 1000004,
  title: "pwd && git status",
  input: "pwd && git status",
  output: "/Users/me/Passes\nOn branch main",
  exitCode: 0,
  startedAt: "2026-11-14T07:22:18.329Z",
  updatedAt: "2026-11-14T07:22:19.051Z",
};
const failedRead = {
  id: "item-read",
  type: "dynamic_tool",
  status: "failed",
  ordinal: 1000005,
  title: "Read /Users/me/Passes/README.md",
  toolName: "read",
  input: { path: "/Users/me/Passes/README.md" },
  output:
    'The read tool was called with invalid arguments: SchemaError(Missing key\n  at ["filePath"]).',
  startedAt: "2026-11-14T07:22:18.994Z",
  updatedAt: "2026-11-14T07:22:18.996Z",
};

describe("withoutDisabledMcpSignIns", () => {
  const activities = activitiesFromTurnItems([
    command,
    ...[
      ["cloudflare", "codex-thread"],
      ["calendar", "codex-thread"],
      ["cloudflare", "other-thread"],
    ].map(([server, providerThreadId]) => ({
      id: `${server}-${providerThreadId}`,
      type: "system_notice",
      status: "completed",
      title: `Sign in to ${server}`,
      mcpSignIn: { server },
      providerThreadId,
    })),
  ]);

  it("omits a disabled connector's saved notice from the banner and work log activities", () => {
    const filtered = withoutDisabledMcpSignIns(
      activities,
      "--config 'mcp_servers.cloudflare.enabled = false'",
      "codex-thread",
    );
    expect(filtered).toEqual([activities[0], activities[2], activities[3]]);
    expect(deriveWorkLogEntries(filtered, undefined)).toHaveLength(3);
  });

  it("keeps the notice when a later launch override enables the connector", () => {
    expect(
      withoutDisabledMcpSignIns(
        activities,
        "-c mcp_servers.cloudflare.enabled=false --config=mcp_servers.cloudflare.enabled=true",
        "codex-thread",
      ),
    ).toBe(activities);
  });
});

describe("activitiesFromTurnItems", () => {
  it("turns commands and tool calls into work log entries the timeline can show", () => {
    const entries = deriveWorkLogEntries(activitiesFromTurnItems([command, failedRead]), undefined);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      tone: "tool",
      itemType: "command_execution",
      command: "pwd && git status",
    });
    expect(entries[0]!.detail).toContain("On branch main");
    expect(entries[1]).toMatchObject({
      tone: "error",
      itemType: "dynamic_tool_call",
      toolName: "read",
      label: "Read /Users/me/Passes/README.md",
    });
    // The provider's reason for rejecting the call is kept, so the cause is visible in the chat.
    expect(entries[1]!.detail).toContain("Missing key");
  });

  it("keeps a validated html_render artifact as a render reference", () => {
    const htmlRender = { attachmentId: "render-1", title: "Chart", height: 420 };
    const [entry] = deriveWorkLogEntries(
      activitiesFromTurnItems([
        {
          id: "render-1",
          type: "dynamic_tool",
          status: "completed",
          ordinal: 7,
          title: "Render HTML",
          toolName: "mcp__t3-code__html_render",
          output: { structuredContent: { htmlRender, message: "shown" }, content: [] },
          updatedAt: "2026-11-14T07:30:00.000Z",
        },
      ]),
      undefined,
    );
    expect(entry?.htmlRender).toEqual(htmlRender);
    expect(entry?.detail).toBeUndefined();
  });

  it("leaves legacy or unsupported html_render results as ordinary tool output", () => {
    const [entry] = deriveWorkLogEntries(
      activitiesFromTurnItems([
        {
          id: "legacy-render",
          type: "dynamic_tool",
          status: "completed",
          ordinal: 8,
          toolName: "mcp__t3-code__html_render",
          output: {
            structuredContent: {
              htmlRender: { attachmentId: "", title: "bad", height: "tall" },
            },
          },
          updatedAt: "2026-11-14T07:30:00.000Z",
        },
      ]),
      undefined,
    );
    expect(entry?.htmlRender).toBeUndefined();
    expect(entry?.detail).toContain("htmlRender");
  });

  it("keeps projected Dock preset results only for the completed Tabs proposal tool", () => {
    const dockPresetProposal = {
      projectId: "project",
      presets: [{ label: "Web", command: "bun run dev", cwd: "apps/web" }],
    };
    const item = {
      ...failedRead,
      status: "completed",
      toolName: "mcp__t3-code__propose_dock_presets",
      outputOmitted: true,
      output: { dockPresetProposal },
    };
    const derive = (candidate: Record<string, unknown>) =>
      deriveWorkLogEntries(activitiesFromTurnItems([candidate]), undefined)[0];
    expect(derive(item)?.dockPresetProposal).toEqual(dockPresetProposal);
    expect(derive(item)?.detail).toBeUndefined();
    expect(derive({ ...item, status: "failed" })?.dockPresetProposal).toBeUndefined();
    expect(
      derive({ ...item, toolName: "other.propose_dock_presets" })?.dockPresetProposal,
    ).toBeUndefined();
    expect(derive({ ...item, outputOmitted: false })?.dockPresetProposal).toBeUndefined();
  });

  it("orders entries by the server's committed order, not by arrival", () => {
    const entries = deriveWorkLogEntries(activitiesFromTurnItems([failedRead, command]), undefined);
    expect(entries.map((entry) => entry.command ?? entry.toolName)).toEqual([
      "pwd && git status",
      "read",
    ]);
  });

  it("carries verified workflow references from projected tool items into the chat work log", () => {
    const reference = { workflowId: "a".repeat(64), stage: "published" };
    const item = {
      ...failedRead,
      status: "completed",
      toolName: "t3-code.preview_workflow",
      outputOmitted: true,
      output: { browserWorkflowResult: reference },
    };
    const derive = (candidate: Record<string, unknown>) =>
      deriveWorkLogEntries(activitiesFromTurnItems([candidate]), undefined)[0];
    const entry = derive(item);
    expect(entry?.browserWorkflowResult).toEqual(reference);
    expect(entry?.detail).toBeUndefined();
    expect(derive({ ...item, outputOmitted: false })?.browserWorkflowResult).toBeUndefined();
    expect(derive({ ...item, status: "failed" })?.browserWorkflowResult).toBeUndefined();
    expect(
      derive({
        ...item,
        output: { browserWorkflowResult: { ...reference, workflowId: "../elsewhere" } },
      })?.browserWorkflowResult,
    ).toBeUndefined();
  });

  it("passes a completed Figma receipt reference to the work log without showing the ID as text", () => {
    const reference = { operationId: "a".repeat(64) };
    const item = {
      ...failedRead,
      toolName: "t3-code.preview_figma_frame",
      status: "completed",
      outputOmitted: true,
      output: { figmaCanvasResult: reference },
    };
    const derive = (candidate: Record<string, unknown>) =>
      deriveWorkLogEntries(activitiesFromTurnItems([candidate]), undefined)[0];
    const entry = derive(item);
    expect(entry?.figmaCanvasResult).toEqual(reference);
    expect(entry?.detail).toBeUndefined();
    expect(derive({ ...item, outputOmitted: false })?.figmaCanvasResult).toBeUndefined();
    expect(derive({ ...item, status: "failed" })?.figmaCanvasResult).toBeUndefined();
    expect(
      derive({ ...item, output: { figmaCanvasResult: { operationId: "other" } } })
        ?.figmaCanvasResult,
    ).toBeUndefined();
  });

  it("ignores messages, unclassified reasoning and checkpoints", () => {
    const activities = activitiesFromTurnItems([
      { id: "m", type: "assistant_message", status: "completed", ordinal: 1 },
      { id: "r", type: "reasoning", status: "completed", ordinal: 2 },
      { id: "c", type: "checkpoint", status: "completed", ordinal: 3 },
    ]);
    expect(activities).toEqual([]);
  });

  const nativeTurnId = "turn:1";
  const nativeItemId = "reasoning:1";
  const reasoningId = (stream: "summary" | "content", index = 0) =>
    `turn-item:provider:codex:native-item:${encodeURIComponent(
      JSON.stringify([nativeTurnId, nativeItemId, stream, index]),
    )}`;
  const reasoning = {
    id: reasoningId("summary"),
    type: "reasoning",
    providerTurnId: `provider-turn:provider:codex:native-turn:${encodeURIComponent(nativeTurnId)}`,
    nativeItemRef: { driver: "codex", strength: "strong", nativeId: nativeItemId },
    status: "running",
    streaming: true,
    text: "Checked the configuration.",
    ordinal: 12,
    startedAt: "2026-11-14T07:30:00.000Z",
  };

  it("updates one work step as a Codex reasoning summary streams and completes", () => {
    const activities = activitiesFromTurnItems([reasoning]);
    const [liveEntry] = deriveWorkLogEntries(activities, undefined);
    expect(liveEntry).toMatchObject({
      tone: "thinking",
      label: "Reasoning summary",
      detail: reasoning.text,
      reasoningStreaming: true,
    });

    const finalText = `${reasoning.text}\n\nVerified the worker's response.`;
    const completed = activitiesFromTurnItems([
      { ...reasoning, status: "completed", streaming: false, text: finalText },
    ]);
    const updatedEntries = deriveWorkLogEntries(
      mergeTurnItemActivities(activities, completed),
      undefined,
    );
    expect(updatedEntries).toHaveLength(1);
    expect(updatedEntries[0]).toMatchObject({
      id: liveEntry?.id,
      detail: finalText,
      reasoningStreaming: false,
    });
  });

  it("only shows reasoning text with a recognized Codex summary identity", () => {
    expect(
      activitiesFromTurnItems([
        { ...reasoning, id: reasoningId("content") },
        { ...reasoning, id: reasoningId("summary", -1) },
        { ...reasoning, id: "turn-item:provider:codex:native-item:%" },
        { ...reasoning, providerTurnId: "other-turn" },
        { ...reasoning, nativeItemRef: { ...reasoning.nativeItemRef, driver: "opencode" } },
        { ...reasoning, nativeItemRef: { ...reasoning.nativeItemRef, nativeId: "other-item" } },
        { ...reasoning, text: " " },
      ]),
    ).toEqual([]);
  });

  it("shows provider errors as error entries", () => {
    const [entry] = deriveWorkLogEntries(
      activitiesFromTurnItems([
        {
          id: "e",
          type: "error",
          status: "completed",
          ordinal: 9,
          failure: { message: "Usage limit reached" },
          updatedAt: "2026-11-14T07:30:00.000Z",
        },
      ]),
      undefined,
    );
    expect(entry).toMatchObject({ tone: "error", label: "Usage limit reached" });
  });

  it("marks a command that exited non-zero as an error", () => {
    const [entry] = deriveWorkLogEntries(
      activitiesFromTurnItems([{ ...command, exitCode: 2, output: "boom" }]),
      undefined,
    );
    expect(entry!.tone).toBe("error");
  });
});

describe("mergeTurnItemActivities", () => {
  it("replaces earlier derived activities and keeps every other activity", () => {
    const legacy = {
      id: "legacy-1",
      tone: "info",
      kind: "x",
      summary: "kept",
      payload: {},
      turnId: null,
      createdAt: "2026-11-14T00:00:00.000Z",
    };
    const first = activitiesFromTurnItems([command]);
    const merged = mergeTurnItemActivities(
      [legacy as never, ...first],
      activitiesFromTurnItems([command, failedRead]),
    );
    expect(
      merged.filter((a) => String(a.id).startsWith(TURN_ITEM_ACTIVITY_ID_PREFIX)),
    ).toHaveLength(2);
    expect(merged.some((a) => a.id === ("legacy-1" as never))).toBe(true);
  });
});
