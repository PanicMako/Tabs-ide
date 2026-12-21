import { describe, expect, it } from "vitest";
import { derivePendingApprovals, deriveWorkLogEntries } from "../session-logic";
import { ProviderSessionId, RuntimeRequestId, ProviderTurnId } from "@tabs/contracts";
import {
  TURN_ITEM_ACTIVITY_ID_PREFIX,
  activitiesFromTurnItems,
  mergeTurnItemActivities,
  liveApprovalActivities,
  withoutActiveLimitError,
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

it("keeps a waiting question out of the closed log until its request arrives", () => {
  const question = {
    id: "item-ask",
    type: "user_input_request",
    requestId: "question-1",
    status: "waiting",
    startedAt: command.startedAt,
    updatedAt: command.updatedAt,
    questions: [],
  };
  expect(activitiesFromTurnItems([question], new Set())).toEqual([]);
  expect(activitiesFromTurnItems([question], new Set(["question-1"]))).toMatchObject([
    { kind: "user-input.requested" },
  ]);
  expect(activitiesFromTurnItems([{ ...question, status: "cancelled" }], new Set())).toMatchObject([
    { kind: "user-input.resolved" },
  ]);
});

describe("live approvals", () => {
  const req = {
    id: RuntimeRequestId.make("req-1"),
    kind: "command",
    providerTurnId: ProviderTurnId.make("turn-1"),
    status: "pending",
    responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
  } as const;
  const base = {
    threadId: "thread",
    providerTurnId: req.providerTurnId,
    nativeItemRef: { nativeId: "tool", driver: "claudeAgent" },
  };
  const item = {
    ...base,
    id: "a",
    type: "approval_request",
    requestKind: req.kind,
    requestId: req.id,
    prompt: "Check the checkout",
    startedAt: command.startedAt,
    options: [{ decision: "decline", label: "No" }],
  };
  it("forwards the exact live command and provider options once, without counting the proposal as work", () => {
    const tool = { ...command, ...base, status: "running" };
    const items = [tool, item];
    const activities = [
      ...activitiesFromTurnItems(items),
      ...liveApprovalActivities([req], items, "thread"),
    ];
    expect(derivePendingApprovals(activities)).toMatchObject([
      {
        requestId: req.id,
        requestKind: "command",
        detail: item.prompt,
        command: command.input,
        options: item.options,
      },
    ]);
    expect(deriveWorkLogEntries(activities, undefined)).toEqual([]);
    expect(derivePendingApprovals(mergeTurnItemActivities(activities, []))).toEqual([]);
  });
  it("does not answer requests from forks, stale turns, dead sessions or closed prompts", () => {
    for (const stale of [
      { ...req, status: "resolved" as const },
      { ...req, status: "expired" as const },
      { ...req, providerTurnId: null },
      { ...req, responseCapability: { type: "not_resumable" as const, reason: "offline" } },
    ]) {
      expect(liveApprovalActivities([stale], [item], "thread")).toEqual([]);
    }
    expect(liveApprovalActivities([req], [item], "other")).toEqual([]);
    expect(liveApprovalActivities([req], [], "thread")).toEqual([]);
    expect(
      liveApprovalActivities([req], [{ ...item, requestKind: "file-change" }], "thread"),
    ).toEqual([]);
  });
  it.each(["file-change", "file-read", "permission", "mcp-elicitation"] as const)(
    "keeps %s approval details",
    (kind) => {
      expect(
        derivePendingApprovals(
          liveApprovalActivities(
            [{ ...req, kind }],
            [{ ...item, requestKind: kind, appName: "Notes" }],
            "thread",
          ),
        ),
      ).toMatchObject([{ requestKind: kind, appName: "Notes" }]);
    },
  );
});

describe("activitiesFromTurnItems", () => {
  it("retains a skipped desktop outcome when the work log is restored from JSON", () => {
    const activities = activitiesFromTurnItems([
      {
        ...failedRead,
        status: "completed",
        toolName: "t3-code.computer_type",
        toolNonExecutionKind: "declined",
        input: { text: "PRIVATE_TEXT" },
      },
    ]);
    const cached = JSON.parse(JSON.stringify(activities)) as typeof activities;
    for (const rows of [activities, cached]) {
      expect(deriveWorkLogEntries(rows, undefined)[0]?.label).toBe("Skipped text");
      expect(JSON.stringify(rows)).not.toContain("PRIVATE");
    }
  });

  it("does not imply that a failed desktop gesture sent no input", () => {
    for (const status of ["failed", "completed"]) {
      const [entry] = deriveWorkLogEntries(
        activitiesFromTurnItems([
          {
            ...failedRead,
            status,
            title: "Drag PRIVATE_LABEL",
            toolName: "t3-code.computer_drag",
            nativeItemRef: { driver: "codex", strength: "strong", nativeId: "desktop" },
            outputOmitted: true,
            output: { isError: true },
          },
        ]),
        undefined,
      );
      expect(entry).toMatchObject({
        tone: "error",
        label: "Could not confirm a drag",
        detail: "Tabs · Check the window before trying again",
      });
    }
  });

  it("shows the observed outcome of a desktop action without any desktop contents", () => {
    const item = {
      ...failedRead,
      title: "Send PRIVATE_TEXT",
      status: "completed",
      toolName: "t3-code.computer_type",
      nativeItemRef: { driver: "codex", strength: "strong", nativeId: "desktop" },
      input: { text: "PRIVATE_TEXT", app: "PRIVATE_HANDLE" },
      outputOmitted: true,
      output: {
        computerUse: {
          delivery: "background",
          verificationState: "verified",
          capture: "unavailable",
        },
      },
    };
    const activities = activitiesFromTurnItems([item]);
    expect(JSON.stringify(activities)).not.toContain("PRIVATE");
    expect(deriveWorkLogEntries(activities, undefined)[0]).toMatchObject({
      toolName: item.toolName,
      label: "Sent text",
      detail: "Tabs · Background · Verified · Image unavailable",
      toolSurface: "computer",
    });
    const unchanged = { delivery: "foreground", verificationState: "unchanged" };
    const [entry] = deriveWorkLogEntries(
      activitiesFromTurnItems([{ ...item, output: { computerUse: unchanged } }]),
      undefined,
    );
    expect(entry?.detail).toBe("Tabs · Physical input · No change observed");
    for (const patch of [
      { toolName: "computer_type" },
      { outputOmitted: false },
      { output: { ...item.output, tree: "PRIVATE_LABEL" } },
      { nativeItemRef: null },
      { nativeItemRef: { driver: "codex", strength: "weak" } },
      { status: "failed" },
      { toolNonExecutionKind: "declined" },
      { toolSource: { key: "mcp:custom", kind: "integration", name: "Custom" } },
    ]) {
      const serialized = JSON.stringify(activitiesFromTurnItems([{ ...item, ...patch }]));
      expect(serialized).not.toContain("Verified");
      expect(serialized).not.toContain("PRIVATE");
    }
  });

  it("keeps historical desktop inputs, generated titles, errors and images out of the work log", () => {
    for (const toolName of [
      "t3-code.computer_wait",
      "mcp__t3-code__computer_snapshot",
      "computer-use.click",
      "node_repl.js",
      "cua_repl.js",
      "cua_repl.js_reset",
      "cua_repl.turn_ended",
    ]) {
      const items = ["running", "failed", "completed", "cancelled"].map((status, ordinal) => ({
        ...failedRead,
        ordinal,
        id: status,
        status,
        toolName,
        title: "Inspect PRIVATE_WINDOW",
        input: { code: "PRIVATE_CODE", key: "PRIVATE_KEY", path: "PRIVATE_PATH" },
        output: { tree: "PRIVATE_TREE", screenshot: "PRIVATE_IMAGE", error: "PRIVATE_ERROR" },
      }));
      const activities = activitiesFromTurnItems(items);
      const entries = deriveWorkLogEntries(activities, undefined);
      expect(entries).toHaveLength(4);
      expect(JSON.stringify(activities)).not.toContain("PRIVATE");
      expect(entries[1]?.tone).toBe("error");
      expect(entries[3]?.label).toContain("Cancelled");
    }
  });

  it("keeps an unclassified legacy REPL private without claiming desktop use", () => {
    const activity = activitiesFromTurnItems([
      {
        ...failedRead,
        nativeItemRef: { driver: "codex" },
        status: "running",
        toolName: "node_repl.js",
        input: { code: "PRIVATE_CODE" },
        title: "PRIVATE_TITLE",
      },
    ]);
    expect(activity[0]?.summary).toBe("Running JavaScript");
    expect(activity[0]?.payload).not.toHaveProperty("toolSurface");
    expect(JSON.stringify(activity)).not.toContain("PRIVATE");
  });

  it("distinguishes a provider's native app and browser steps from Tabs window actions", () => {
    const source = { name: "Finder", key: "native-app:com.apple.finder", kind: "computer" };
    const item = {
      ...failedRead,
      status: "completed",
      title: "Read PRIVATE_LABEL",
      toolName: "cua_repl.js",
      nativeItemRef: { driver: "codex" },
      toolSurface: "computer",
      toolSource: {
        ...source,
        icon: { _tag: "website", pageUrl: "https://example.com/PRIVATE_PATH" },
      },
      outputOmitted: true,
      output: { computerUse: { verificationState: "verified" } },
    };
    const activities = activitiesFromTurnItems([
      item,
      {
        ...item,
        id: "browser-step",
        ordinal: item.ordinal + 1,
        toolSurface: "browser",
        toolSource: { name: "Chrome", key: "browser-use:chrome", kind: "integration" },
      },
    ]);
    expect(activities[0]?.payload).toMatchObject({ toolSource: source, toolSurface: "computer" });
    const entries = deriveWorkLogEntries(activities, undefined);
    expect(entries[0]).toMatchObject({ label: "Used desktop controls", detail: "Codex · Finder" });
    expect(entries[1]).toMatchObject({ label: "Used browser controls", detail: "Codex · Chrome" });
    expect(JSON.stringify(entries)).not.toContain("Verified");
    expect(JSON.stringify(entries)).not.toContain("PRIVATE");
    expect(JSON.stringify(activities)).not.toContain("PRIVATE");
  });

  it("does not count an automatic Codex Stop hook as an application action", () => {
    const end = {
      ...failedRead,
      status: "completed",
      nativeItemRef: { driver: "codex" },
      toolName: "cua_repl.turn_ended",
      title: "PRIVATE_TITLE",
      output: {},
    };
    expect(activitiesFromTurnItems([end, { ...end, status: "running" }])).toEqual([]);
    const [failure] = activitiesFromTurnItems([{ ...end, output: { isError: true } }]);
    expect(failure).toMatchObject({ tone: "error", summary: "Failed to end the control session" });
    const [reset] = activitiesFromTurnItems([{ ...end, toolName: "cua_repl.js_reset" }]);
    expect(reset?.summary).toBe("Reset the control session");
    expect(JSON.stringify([failure, reset])).not.toContain("PRIVATE");
  });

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

  it("suppresses only the matching run's active usage error, keeping older and unrelated failures", () => {
    const failure = { class: "usage_limit", message: "Limit reached" };
    const errors = activitiesFromTurnItems(
      ["old", "new", "new"].map((runId, i) => ({
        id: "err-" + i,
        type: "error",
        runId,
        status: "failed",
        ordinal: i,
        updatedAt: "2026-11-14T07:30:00.000Z",
        failure: i === 2 ? { ...failure, class: "provider_error" } : failure,
      })),
    );
    expect(withoutActiveLimitError(errors, { runId: "new", error: failure.message })).toEqual([
      errors[0],
      errors[2],
    ]);
    expect(withoutActiveLimitError(errors, null)).toBe(errors);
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
