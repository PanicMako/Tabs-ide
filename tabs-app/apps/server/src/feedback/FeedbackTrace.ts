import type {
  AgentFeedbackTrace,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@tabs/contracts";
import { resolveT3McpToolId, T3_MCP_TOOL_NAMES } from "@tabs/shared/t3McpToolPresentation";
import { deriveDisplayedUserMessageState } from "@tabs/shared/userPromptText";
import * as DateTime from "effect/DateTime";

import { scrubFeedbackText } from "./scrubFeedback.ts";

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const MAX_ENTRIES = 80;
const MAX_TEXT_CHARS = 1_000;
// Keeps one `agent.feedback` event compact.
const FEEDBACK_TRACE_MAX_BYTES = 16_000;

export const FEEDBACK_TRACE_ITEM_TYPES = [
  "user_message",
  "assistant_message",
  "dynamic_tool",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "subagent",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

// Claude and Codex namespace or mark tools from other MCP servers; other harnesses name them
// like built-ins, so there every tool that is not T3's could be one.
const BUILT_IN_TOOLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "claudeAgent",
    new Set(["Bash", "Edit", "Glob", "Grep", "Read", "WebFetch", "WebSearch", "Write"]),
  ],
  ["codex", new Set(["apply_patch", "exec_command", "read_file", "update_plan", "write_stdin"])],
]);
/** Every tool from the user's other MCP servers, whose names describe their setup. */
const OTHER_TOOL = "mcp";

const T3_PREFIX = /^(?:mcp__t3[-_]?code(?:[-_]direct)?__|t3[-_]?code(?:[-_]direct)?[.:/])/iu;

export const DEFAULT_T3_FEEDBACK_TOOLS: ReadonlyArray<string> = [
  ...new Set([
    ...T3_MCP_TOOL_NAMES,
    "t3_feedback",
    "t3_workflow",
    "teammate",
    "teammate_look",
    "computer_permissions",
    "computer_list_apps",
    "computer_focus_app",
    "computer_snapshot",
    "computer_read_text",
    "computer_click",
    "computer_type",
    "computer_key",
    "computer_scroll",
    "computer_drag",
    "computer_right_click",
    "computer_secondary_action",
    "computer_set_value",
    "computer_wait",
    "computer_screenshot",
  ]),
];

type Entry = AgentFeedbackTrace["entries"][number];

/** The bare name of a registered Tabs/T3 tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `t3-code-<thread>_`, underscores and all: the longest name wins.
  if (!/^t3-code-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

const toolName = (
  item: OrchestrationV2TurnItem,
  t3Tools: ReadonlyArray<string>,
  driver: string | undefined,
): string => {
  if (item.type === "command_execution") return "shell";
  if (item.type !== "dynamic_tool") return item.type;
  const name = item.toolName ?? "";
  const t3 = resolveT3ToolName(name, t3Tools);
  if (t3 !== undefined) return t3;
  return driver !== undefined &&
    item.toolSource?.kind !== "integration" &&
    BUILT_IN_TOOLS.get(driver)?.has(name) === true
    ? name
    : OTHER_TOOL;
};

const outcome = (item: OrchestrationV2TurnItem): NonNullable<Entry["outcome"]> => {
  if (item.status === "failed") return "error";
  if (item.status !== "completed") return "unfinished";
  return item.type === "command_execution" &&
    ((item.exitCode ?? 0) !== 0 || item.outputIndicatesFailure === true)
    ? "error"
    : "ok";
};

const bytes = (trace: AgentFeedbackTrace) => Buffer.byteLength(JSON.stringify(trace));

/** Started turns outlined for a report spanning `turns`. No more than the entry cap could fit. */
export const feedbackTraceWindow = (turns: number) =>
  Math.min(Math.max(FEEDBACK_TRACE_TURNS, Math.max(1, Math.trunc(turns))), MAX_ENTRIES);

/** Runs belonging to the owning thread that actually started and were not rolled back. */
export const isTraceableFeedbackRun = (
  run: Pick<OrchestrationV2Run, "startedAt" | "status"> & {
    readonly threadId?: ThreadId;
  },
  threadId: ThreadId,
) =>
  (run.threadId === undefined || run.threadId === threadId) &&
  run.startedAt != null &&
  run.status !== "rolled_back";

const isUserAuthoredMessage = (
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>,
) => {
  if (item.createdBy !== undefined && item.createdBy !== "user") return false;
  if (item.senderThreadId !== undefined) return false;
  const trimmed = item.text.trim().toLowerCase();
  if ((item.attachments?.length ?? 0) === 0 && (trimmed === "/compact" || trimmed === "/logout")) {
    return false;
  }
  return true;
};

const isDeletedItem = (item: OrchestrationV2TurnItem) =>
  (item as { readonly deletedAt?: unknown }).deletedAt != null;

/**
 * The outline of the last few started turns: who spoke and which tools ran, with no text, input,
 * or output. With `withText`, also the scrubbed message text of the last `turns` of them.
 */
export const buildFeedbackTrace = (input: {
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly turns: number;
  readonly withText: boolean;
  readonly sensitive: ReadonlyArray<string>;
  readonly t3Tools: ReadonlyArray<string>;
  readonly driverOf: (run: OrchestrationV2Run) => string | undefined;
  readonly submittingRunId: OrchestrationV2Run["id"];
  readonly scanTruncated?: boolean;
}): AgentFeedbackTrace => {
  const window = feedbackTraceWindow(input.turns);
  const started = input.runs
    .filter((run) => isTraceableFeedbackRun(run, input.threadId))
    .toSorted((a, b) => a.ordinal - b.ordinal);
  const runs = started.slice(-window);
  const firstTextTurn = input.withText ? runs.length - input.turns + 1 : Infinity;
  const turnOf = new Map(runs.map((run, index) => [run.id, { turn: index + 1, run }] as const));
  // The `t3_feedback` call making this report is still running; listed, it reads as a hung call.
  const submitting = (item: OrchestrationV2TurnItem) =>
    item.runId === input.submittingRunId &&
    item.type === "dynamic_tool" &&
    outcome(item) === "unfinished" &&
    resolveT3ToolName(item.toolName ?? "", input.t3Tools) === "t3_feedback";
  // Asked for more turns than the window holds, in a thread long enough to have them.
  let truncated =
    input.scanTruncated === true || (input.turns > window && started.length >= window);
  const ordered = input.items
    .filter(
      (item) =>
        item.parentItemId === null &&
        (item.threadId === undefined || item.threadId === input.threadId) &&
        !isDeletedItem(item) &&
        item.runId !== null &&
        turnOf.has(item.runId) &&
        !submitting(item) &&
        (item.type !== "user_message" || isUserAuthoredMessage(item)),
    )
    .map((item) => ({ item, ...turnOf.get(item.runId!)! }))
    .toSorted((a, b) => a.turn - b.turn || a.item.ordinal - b.item.ordinal);

  const entries: Array<Entry> = [];
  for (const { item, turn, run } of ordered) {
    if (item.type === "user_message" || item.type === "assistant_message") {
      const rawText =
        item.type === "user_message"
          ? deriveDisplayedUserMessageState(item.text).visibleText
          : item.text;
      const length = rawText.length;
      const message: Entry = {
        turn,
        type: item.type === "user_message" ? "user" : "assistant",
        length,
      };
      if (turn >= firstTextTurn) {
        const { text, cut } = scrubFeedbackText(rawText, input.sensitive, MAX_TEXT_CHARS);
        if (cut) truncated = true;
        entries.push({ ...message, text });
      } else {
        entries.push(message);
      }
      continue;
    }
    const startedAt = item.startedAt;
    const completedAt = item.completedAt;
    const durationMs =
      startedAt !== null && completedAt !== null
        ? Math.max(0, DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt))
        : undefined;
    entries.push({
      turn,
      type: "tool",
      tool: toolName(item, input.t3Tools, input.driverOf(run)),
      outcome: outcome(item),
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
  }

  // Tool calls go first, oldest first, so the messages of every turn stay.
  while (entries.length > MAX_ENTRIES) {
    const tool = entries.findIndex((entry) => entry.type === "tool");
    entries.splice(tool === -1 ? 0 : tool, 1);
    truncated = true;
  }
  const trace = (): AgentFeedbackTrace => ({
    turns: runs.length,
    textTurns: new Set(entries.filter((entry) => entry.text !== undefined).map((e) => e.turn)).size,
    truncated,
    entries,
  });
  while (bytes(trace()) > FEEDBACK_TRACE_MAX_BYTES) {
    truncated = true;
    const withText = entries.findIndex((entry) => entry.text !== undefined);
    if (withText === -1) entries.shift();
    else {
      const { text: _dropped, ...rest } = entries[withText]!;
      entries[withText] = rest;
    }
  }
  return trace();
};
