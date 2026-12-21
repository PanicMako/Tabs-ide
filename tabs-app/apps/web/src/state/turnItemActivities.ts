import { mcpAppFromToolOutput } from "@tabs/shared/mcpApp";
import { tokenizeCliArgs } from "@tabs/shared/cliArgs";
import { htmlRenderFromToolItem, isFailedMcpResult } from "@tabs/shared/toolOutput";
import {
  computerActivityReceipt,
  computerActivitySource,
  computerToolActivity,
  resolveT3McpToolId,
} from "@tabs/shared/t3McpToolPresentation";
/**
 * Turns the work items of a V2 thread projection into activities the timeline can render.
 *
 * The server stores these as turn items; without this step the web app copied only messages out
 * of a projection, so an agent's tool calls were in the database but never appeared in the chat.
 * The derived activities carry an id prefix so a later projection replaces them cleanly and they
 * never mix with activities from any other source.
 */

import {
  BrowserQuickActionRequestRef,
  BrowserQuickActionFileResultRef,
  BrowserWorkflowResultRef,
  DeviceAccessRequestRef,
  DeviceComparisonRequestRef,
  DeviceComparisonResultRef,
  DockPresetProposalResult,
  FigmaCanvasResultRef,
  TerminalAgentInputRef,
  ToolActivitySource,
  type OrchestrationThreadActivity,
  type OrchestrationV2RuntimeRequest,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";

export const TURN_ITEM_ACTIVITY_ID_PREFIX = "v2-item:";

/** Saved notices outlive the app-server that emitted them. Respect explicit connector overrides. */
export function withoutDisabledMcpSignIns(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  launchArgs: string | undefined,
  providerThreadId: string | null,
): ReadonlyArray<OrchestrationThreadActivity> {
  if (!launchArgs || providerThreadId === null) return activities;
  const args = tokenizeCliArgs(launchArgs);
  const disabled = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const override =
      arg === "-c" || arg === "--config" ? args[++index] : /^(?:-c|--config)=(.*)$/.exec(arg)?.[1];
    const match = /^mcp_servers\.([\w-]+)\.enabled\s*=\s*(true|false)$/.exec(override ?? "");
    const server = match?.[1];
    if (!server) continue;
    if (match[2] === "false") disabled.add(server);
    else disabled.delete(server);
  }
  if (disabled.size === 0) return activities;

  return activities.filter((activity) => {
    if (activity.kind !== "provider.mcp.sign-in") return true;
    const notice = activity.payload as ItemRecord | null | undefined;
    return (
      notice?.providerThreadId !== providerThreadId ||
      typeof notice.server !== "string" ||
      !disabled.has(notice.server)
    );
  });
}

type ItemRecord = Readonly<Record<string, unknown>>;
const isComparisonResult = Schema.is(DeviceComparisonResultRef);
const isUnverifiedScreenshot = Schema.is(
  Schema.Struct({ sha256: Schema.String, receiptKind: Schema.Literal("pageText") }),
);
const isComparisonCompletion = Schema.is(DeviceComparisonRequestRef);
const isComparisonRequest = Schema.is(DeviceAccessRequestRef);
const isBrowserResult = Schema.is(BrowserWorkflowResultRef);
const isBrowserQuickActionRequest = Schema.is(BrowserQuickActionRequestRef);
const isBrowserQuickActionFileResult = Schema.is(BrowserQuickActionFileResultRef);
const isFigmaResult = Schema.is(FigmaCanvasResultRef);
const isTerminalInput = Schema.is(TerminalAgentInputRef);
const isToolSource = Schema.is(ToolActivitySource);
const isDockPresetProposalResult = Schema.is(DockPresetProposalResult);

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const CODEX_ITEM_ID_PREFIX = "turn-item:provider:codex:native-item:";

function isCodexReasoningSummary(item: ItemRecord): boolean {
  if (typeof item.id !== "string" || !item.id.startsWith(CODEX_ITEM_ID_PREFIX)) return false;
  const nativeRef = item.nativeItemRef as ItemRecord | null | undefined;
  if (nativeRef?.driver !== "codex" || nativeRef.strength !== "strong") return false;

  // Stock T3 0.1.12 uses the same wire type for both Codex reasoning streams.
  // Its derived item ID retains the stream kind, native turn/item IDs, and part index.
  try {
    const part: unknown = JSON.parse(
      decodeURIComponent(item.id.slice(CODEX_ITEM_ID_PREFIX.length)),
    );
    if (!Array.isArray(part) || part.length !== 4) return false;
    const [turnId, nativeItemId, stream, index] = part;
    return (
      stream === "summary" &&
      typeof nativeItemId === "string" &&
      nativeItemId.length > 0 &&
      nativeItemId === nativeRef.nativeId &&
      typeof turnId === "string" &&
      turnId.length > 0 &&
      item.providerTurnId ===
        `provider-turn:provider:codex:native-turn:${encodeURIComponent(turnId)}` &&
      Number.isSafeInteger(index) &&
      index >= 0
    );
  } catch {
    return false;
  }
}

/** Tool output may be a string or structured data; show strings as-is and structures as JSON. */
function outputText(value: unknown): string | null {
  if (typeof value === "string") return text(value);
  if (value === undefined || value === null) return null;
  try {
    return text(JSON.stringify(value, null, 2));
  } catch {
    return null;
  }
}

function isoDate(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "epochMilliseconds" in value) {
    return new Date(
      Number((value as { epochMilliseconds: number }).epochMilliseconds),
    ).toISOString();
  }
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { toISOString?: unknown }).toISOString === "function"
  ) {
    return (value as { toISOString: () => string }).toISOString();
  }
  return new Date(0).toISOString();
}

function lifecycleKind(status: unknown): string {
  return status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
    ? "tool.completed"
    : "tool.updated";
}

function toActivity(
  item: ItemRecord,
  fields: {
    readonly tone: "tool" | "error" | "info";
    readonly kind: string;
    readonly summary: string;
    readonly payload: Record<string, unknown>;
  },
): OrchestrationThreadActivity {
  const id = String(item.id);
  return {
    id: `${TURN_ITEM_ACTIVITY_ID_PREFIX}${id}` as OrchestrationThreadActivity["id"],
    tone: fields.tone,
    kind: fields.kind,
    summary: fields.summary,
    payload: { toolCallId: id, status: item.status, ...fields.payload },
    turnId: null,
    sequence: typeof item.ordinal === "number" ? item.ordinal : 0,
    createdAt: isoDate(item.startedAt ?? item.updatedAt),
  } as OrchestrationThreadActivity;
}

// Only in-memory rows built from a checked turn item carry a trusted receipt.
// A serialized ID, summary or detail string cannot prove how a row was built.
const projectedDesktopRows = new WeakSet<OrchestrationThreadActivity>();

function desktopActivity(
  item: ItemRecord,
  computer: NonNullable<ReturnType<typeof computerToolActivity>>,
) {
  const output = item.output;
  const failed =
    item.status === "failed" || (item.status === "completed" && isFailedMcpResult(output));
  if (computer.cleanup && !failed) return null;
  const skipped = item.status === "declined" || item.toolNonExecutionKind !== undefined;
  const complete = item.status === "completed" && !failed && !skipped;
  const { definition, controller, inputTool } = computer;
  const [action, running, completed, object] = definition.labels;
  let title = `${complete ? completed : running} ${object}`;
  if (item.status === "cancelled") title = `Cancelled ${object}`;
  else if (item.status === "interrupted") title = `Interrupted ${object}`;
  else if (skipped) title = `Skipped ${object}`;
  // A lost reply or an interrupted gesture can leave real effects in the app.
  else if (failed && inputTool) title = `Could not confirm ${object}`;
  else if (failed) title = `Failed to ${action.toLowerCase()} ${object}`;
  const source = isToolSource(item.toolSource)
    ? computerActivitySource(item.toolSource)
    : undefined;
  const receipt =
    complete &&
    controller === "Tabs" &&
    item.outputOmitted === true &&
    output &&
    typeof output === "object" &&
    "computerUse" in output &&
    Object.keys(output).length === 1
      ? computerActivityReceipt(output.computerUse, inputTool)
      : undefined;
  const details: string[] = controller ? [controller] : [];
  if (failed && inputTool && !skipped) details.push("Check the window before trying again");
  if (source && (source.kind === "computer" || item.toolSurface === "browser")) {
    details.push(source.name);
  }
  if (receipt?.delivery === "background") details.push("Background");
  if (receipt?.delivery === "foreground") details.push("Physical input");
  if (receipt?.verificationState === "verified") details.push("Verified");
  if (receipt?.verificationState === "unchanged") details.push("No change observed");
  if (receipt?.verificationState === "unverified") details.push("Unverified");
  if (receipt?.capture === "unavailable") details.push("Image unavailable");
  if (receipt?.capture === "included" && inputTool) details.push("Image captured");
  const row = toActivity(item, {
    tone: failed ? "error" : "tool",
    kind: lifecycleKind(item.status),
    summary: title,
    payload: {
      itemType: "dynamic_tool_call",
      toolName: item.toolName,
      // Keep the fact of non-execution when rows are cached, never a raw provider reason.
      ...(skipped ? { toolNonExecutionKind: "skipped" } : {}),
      ...(definition.icon === "computer" || definition.icon === "browser"
        ? { toolSurface: definition.icon }
        : {}),
      ...(source ? { toolSource: source } : {}),
      ...(details.length ? { detail: details.join(" · ") } : {}),
    },
  });
  projectedDesktopRows.add(row);
  return row;
}

function desktopSource(payload: ItemRecord) {
  const data = payload.data as ItemRecord | undefined;
  const raw = data?.item as ItemRecord | undefined;
  const name = text(raw?.tool);
  const server = text(raw?.server);
  const metadata = {
    toolSurface: payload.toolSurface ?? raw?.toolSurface,
    toolSource: payload.toolSource ?? raw?.toolSource,
  };
  for (const toolName of [
    text(payload.toolName),
    text(raw?.toolName),
    name && server ? `${server}.${name}` : name,
  ]) {
    if (!toolName) continue;
    const source = { toolName, ...metadata };
    const computer = computerToolActivity(source);
    if (computer) return { source, computer };
  }
  const computer = computerToolActivity(metadata);
  return computer ? { source: metadata, computer } : undefined;
}

/** A provider may identify the tool only at the start or end of the call.
 * Classify the whole lifecycle before the log extracts and merges commands,
 * file paths, titles or details, including from precomputed history. */
export function projectDesktopActivities(activities: readonly OrchestrationThreadActivity[]) {
  const desktops = new Map<
    string | OrchestrationThreadActivity,
    Map<OrchestrationThreadActivity["turnId"], NonNullable<ReturnType<typeof desktopSource>>>
  >();
  const callId = (payload: ItemRecord) =>
    text(payload.toolCallId) ?? text((payload.data as ItemRecord | undefined)?.toolCallId);
  for (const activity of activities) {
    if (
      activity.kind !== "tool.started" &&
      activity.kind !== "tool.updated" &&
      activity.kind !== "tool.completed"
    )
      continue;
    const payload = activity.payload as ItemRecord | null;
    if (!payload) continue;
    const desktop = desktopSource(payload);
    if (!desktop) continue;
    const id = callId(payload) ?? activity;
    const turns = desktops.get(id);
    if (turns) turns.set(activity.turnId, desktop);
    else desktops.set(id, new Map([[activity.turnId, desktop]]));
  }
  if (!desktops.size) return activities;
  return activities.map((activity) => {
    if (
      projectedDesktopRows.has(activity) ||
      (activity.kind !== "tool.updated" && activity.kind !== "tool.completed")
    )
      return activity;
    const payload = activity.payload as ItemRecord | null;
    if (!payload) return activity;
    const id = callId(payload);
    const turns = desktops.get(id ?? activity);
    if (!turns) return activity;
    // Providers can reuse IDs between turns. Older records may lack a turn,
    // in which case keep any potentially related desktop details private.
    const desktop =
      turns.get(activity.turnId) ??
      (activity.turnId === null ? turns.values().next().value : turns.get(null));
    if (!desktop) return activity;
    const { source, computer } = desktop;
    const raw = (payload.data as ItemRecord | undefined)?.item as ItemRecord | undefined;
    const status = payload.status ?? raw?.status;
    const failed =
      activity.tone === "error" ||
      isFailedMcpResult(raw) ||
      isFailedMcpResult(raw?.result) ||
      isFailedMcpResult(payload.output);
    const safe = desktopActivity(
      {
        ...source,
        id: id ?? activity.id,
        status: failed
          ? "failed"
          : (status ?? (activity.kind === "tool.completed" ? "completed" : "running")),
        toolNonExecutionKind:
          payload.toolNonExecutionKind ?? (status === "declined" ? "declined" : undefined),
        startedAt: activity.createdAt,
      },
      computer,
    );
    return {
      ...activity,
      tone: safe?.tone ?? activity.tone,
      summary: safe?.summary ?? computer.definition.displayName,
      payload: safe?.payload ?? {},
    };
  });
}

/** One activity for a work log item, or null when there is nothing to show. */
export function activityFromTurnItem(
  item: ItemRecord,
  pendingUserInputRequests?: ReadonlySet<string>,
): OrchestrationThreadActivity | null {
  const failed = item.status === "failed";
  const title = text(item.title);

  switch (item.type) {
    case "reasoning": {
      if (!isCodexReasoningSummary(item)) return null;
      const detail = text(item.text);
      if (detail === null) return null;
      return toActivity(item, {
        tone: "info",
        kind: "reasoning.summary",
        summary: "Reasoning summary",
        payload: { detail, streaming: item.streaming === true && item.status === "running" },
      });
    }
    case "feedback_request":
      return toActivity(item, {
        tone: "info",
        kind: "agent-feedback.request",
        summary: "Feedback for Tabs",
        payload: {
          feedback: {
            threadId: item.threadId,
            turnItemId: item.id,
            report: item.report,
            ...(item.trace === undefined ? {} : { trace: item.trace }),
            ...(item.conversationTrace === undefined
              ? {}
              : { conversationTrace: item.conversationTrace }),
            ...(item.conversation === undefined ? {} : { conversation: item.conversation }),
            feedbackStatus: item.feedbackStatus,
          },
        },
      });
    case "user_input_request": {
      const requestId = text(item.requestId);
      if (!requestId || !pendingUserInputRequests) return null;
      if (pendingUserInputRequests.has(requestId)) {
        return toActivity(item, {
          tone: "info",
          kind: "user-input.requested",
          summary: "Agent asked a question",
          payload: { requestId, questions: item.questions },
        });
      }
      // The waiting item arrives just before the matching pending request.
      // Do not announce a closed question during that interval.
      if (item.status === "waiting") return null;
      const answer =
        item.questionAnswer && typeof item.questionAnswer === "object"
          ? (item.questionAnswer as ItemRecord)
          : null;
      return toActivity(
        { ...item, startedAt: item.completedAt ?? item.updatedAt },
        {
          tone: "info",
          kind: "user-input.resolved",
          summary: answer ? "Answered agent question" : "Agent question closed",
          payload: {
            requestId,
            ...(answer
              ? {
                  attachmentsByQuestionId: answer.attachmentsByQuestionId,
                  questionTextById: answer.questionTextById,
                }
              : {}),
          },
        },
      );
    }
    case "command_execution": {
      const command = text(item.input);
      const output = outputText(item.output);
      const exitCode = typeof item.exitCode === "number" ? item.exitCode : undefined;
      // The exit code outranks text in the output, which can merely mention an error.
      const failedRun =
        failed || (exitCode === undefined ? item.outputIndicatesFailure === true : exitCode !== 0);
      return toActivity(item, {
        tone: failedRun ? "error" : "tool",
        kind: lifecycleKind(item.status),
        summary: title ?? command ?? "Ran a command",
        payload: {
          itemType: "command_execution",
          ...(typeof item.threadId === "string" ? { commandThreadId: item.threadId } : {}),
          commandRunning: lifecycleKind(item.status) !== "tool.completed",
          ...(title ? { title } : {}),
          ...(output ? { detail: output } : {}),
          ...(command ? { data: { item: { command } } } : {}),
          ...(exitCode !== undefined ? { exitCode } : {}),
        },
      });
    }
    case "dynamic_tool": {
      // Old projections may still contain raw window text, scripts or images.
      const computer = computerToolActivity(item);
      if (computer) return desktopActivity(item, computer);
      const toolName = text(item.toolName);
      const dockPresetProposal =
        item.status === "completed" &&
        item.outputOmitted === true &&
        resolveT3McpToolId(toolName) === "propose_dock_presets" &&
        isDockPresetProposalResult(item.output)
          ? item.output.dockPresetProposal
          : undefined;
      const references =
        item.status === "completed" &&
        item.outputOmitted === true &&
        item.output &&
        typeof item.output === "object"
          ? (item.output as ItemRecord)
          : undefined;
      const deviceDifference = isComparisonResult(references?.deviceDifference)
        ? references.deviceDifference
        : undefined;
      const verifiedEvidenceDraft = isComparisonResult(references?.verifiedEvidenceDraft)
        ? references.verifiedEvidenceDraft
        : undefined;
      const unverifiedScreenshotDraft = isUnverifiedScreenshot(
        references?.unverifiedScreenshotDraft,
      )
        ? references.unverifiedScreenshotDraft
        : undefined;
      const deviceCompletion = isComparisonCompletion(references?.deviceCompletion)
        ? references.deviceCompletion
        : undefined;
      const deviceComparisonRequest = isComparisonRequest(references?.deviceComparisonRequest)
        ? references.deviceComparisonRequest
        : undefined;
      const browserWorkflowResult = isBrowserResult(references?.browserWorkflowResult)
        ? references.browserWorkflowResult
        : undefined;
      const browserQuickActionRequest = isBrowserQuickActionRequest(
        references?.browserQuickActionRequest,
      )
        ? references.browserQuickActionRequest
        : undefined;
      const figmaCanvasResult = isFigmaResult(references?.figmaCanvasResult)
        ? references.figmaCanvasResult
        : undefined;
      const browserQuickActionFileResult = isBrowserQuickActionFileResult(
        references?.browserQuickActionFileResult,
      )
        ? references.browserQuickActionFileResult
        : undefined;
      const terminalAgentInput = isTerminalInput(references?.terminalAgentInput)
        ? references.terminalAgentInput
        : undefined;
      const referenceOnly =
        deviceComparisonRequest ||
        deviceDifference ||
        verifiedEvidenceDraft ||
        unverifiedScreenshotDraft ||
        deviceCompletion ||
        browserWorkflowResult ||
        browserQuickActionRequest ||
        browserQuickActionFileResult ||
        figmaCanvasResult ||
        terminalAgentInput
          ? true
          : false;
      const mcpApp = item.status === "completed" ? mcpAppFromToolOutput(item.output) : undefined;
      const htmlRender =
        item.status === "completed"
          ? htmlRenderFromToolItem({ toolName, output: item.output })
          : undefined;
      const output =
        mcpApp || htmlRender || dockPresetProposal || referenceOnly
          ? undefined
          : outputText(item.output);
      const input = item.input && typeof item.input === "object" ? item.input : undefined;
      return toActivity(item, {
        tone: failed ? "error" : "tool",
        kind: lifecycleKind(item.status),
        summary: title ?? toolName ?? "Tool call",
        payload: {
          itemType: "dynamic_tool_call",
          ...(mcpApp && typeof item.threadId === "string"
            ? { mcpApp, mcpAppThreadId: item.threadId }
            : {}),
          ...(htmlRender ? { htmlRender } : {}),
          ...(dockPresetProposal ? { dockPresetProposal } : {}),
          ...(title ? { title } : {}),
          ...(toolName ? { toolName } : {}),
          ...(output ? { detail: output } : {}),
          ...(deviceDifference ? { deviceDifference } : {}),
          ...(verifiedEvidenceDraft ? { verifiedEvidenceDraft } : {}),
          ...(unverifiedScreenshotDraft ? { unverifiedScreenshotDraft } : {}),
          ...(deviceCompletion ? { deviceCompletion } : {}),
          ...(deviceComparisonRequest ? { deviceComparisonRequest } : {}),
          ...(browserWorkflowResult ? { browserWorkflowResult } : {}),
          ...(browserQuickActionRequest ? { browserQuickActionRequest } : {}),
          ...(browserQuickActionFileResult ? { browserQuickActionFileResult } : {}),
          ...(figmaCanvasResult ? { figmaCanvasResult } : {}),
          ...(terminalAgentInput ? { terminalAgentInput } : {}),
          ...(input ? { data: { item: { input } } } : {}),
        },
      });
    }
    case "file_change": {
      const fileName = text(item.fileName);
      const paths = Array.isArray(item.changes)
        ? (item.changes as ReadonlyArray<ItemRecord>).flatMap((change) => text(change.path) ?? [])
        : [];
      const files = paths.length > 0 ? paths : fileName ? [fileName] : [];
      return toActivity(item, {
        tone: failed ? "error" : "tool",
        kind: lifecycleKind(item.status),
        summary: title ?? (fileName ? `Edited ${fileName}` : "Edited files"),
        payload: {
          itemType: "file_change",
          ...(title ? { title } : {}),
          data: { changes: files.map((path) => ({ path })) },
        },
      });
    }
    case "file_search":
    case "web_search": {
      const pattern = text(item.pattern) ?? text(item.message);
      return toActivity(item, {
        tone: failed ? "error" : "tool",
        kind: lifecycleKind(item.status),
        summary: title ?? (item.type === "web_search" ? "Searched the web" : "Searched files"),
        payload: {
          itemType: item.type === "web_search" ? "web_search" : "file_search",
          ...(title ? { title } : {}),
          ...(pattern ? { detail: pattern } : {}),
        },
      });
    }
    case "system_notice": {
      const signIn = item.mcpSignIn;
      const server =
        signIn && typeof signIn === "object" && "server" in signIn ? text(signIn.server) : null;
      const providerThreadId = text(item.providerThreadId);
      return server && providerThreadId
        ? toActivity(item, {
            tone: "info",
            kind: "provider.mcp.sign-in",
            summary: title ?? `Sign in to ${server}`,
            payload: { server, providerThreadId },
          })
        : null;
    }
    case "error": {
      const failure =
        item.failure && typeof item.failure === "object" ? (item.failure as ItemRecord) : null;
      const message = text(failure?.message) ?? title ?? "The provider reported an error";
      return toActivity(item, {
        tone: "error",
        kind: "runtime.error",
        summary: message,
        payload:
          failure?.class === "usage_limit" && typeof item.runId === "string"
            ? { usageLimitRunId: item.runId }
            : { detail: message },
      });
    }
    default:
      return null;
  }
}

/** Only the failure already explained by the current banner is redundant. */
export function withoutActiveLimitError(
  activities: readonly OrchestrationThreadActivity[],
  limit: { runId: string; error: string | null } | null | undefined,
) {
  if (!limit) return activities;
  return activities.filter(
    ({ kind, summary, payload }) =>
      !(
        kind === "runtime.error" &&
        summary === limit.error &&
        payload &&
        typeof payload === "object" &&
        "usageLimitRunId" in payload &&
        payload.usageLimitRunId === limit.runId
      ),
  );
}

/** A saved or inherited tool row is not authority to answer an approval.
 * Match the current thread's live request to its own provider turn and item.
 */
export function liveApprovalActivities(
  requests: ReadonlyArray<
    Pick<
      OrchestrationV2RuntimeRequest,
      "id" | "kind" | "status" | "providerTurnId" | "responseCapability"
    >
  >,
  items: ReadonlyArray<ItemRecord>,
  threadId: string,
): OrchestrationThreadActivity[] {
  const activities: OrchestrationThreadActivity[] = [];
  for (const request of requests) {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      request.kind === "user_input" ||
      request.kind === "auth_refresh" ||
      request.kind === "dynamic_tool_call"
    )
      continue;
    const item = items.findLast(
      (row) =>
        row.type === "approval_request" &&
        row.threadId === threadId &&
        row.requestId === request.id &&
        row.requestKind === request.kind &&
        row.providerTurnId === request.providerTurnId,
    );
    if (!item) continue;
    const native = item.nativeItemRef as ItemRecord | null;
    const command =
      request.kind === "command" && native?.nativeId
        ? items.findLast(
            (row) =>
              row.type === "command_execution" &&
              row.threadId === threadId &&
              row.providerTurnId === request.providerTurnId &&
              (row.nativeItemRef as ItemRecord | null)?.nativeId === native.nativeId,
          )
        : undefined;
    activities.push(
      toActivity(item, {
        tone: "info",
        kind: "approval.requested",
        summary: "Approval requested",
        payload: {
          requestId: request.id,
          requestKind: request.kind,
          detail: item.prompt,
          command: typeof command?.input === "string" ? command.input : undefined,
          pendingCommandId: command?.id,
          appName: item.appName,
          options: item.options,
        },
      }),
    );
  }
  return activities;
}

/** Activities for every tool-related item in a projection, in the server's committed order. */
export function activitiesFromTurnItems(
  items: ReadonlyArray<ItemRecord>,
  pendingUserInputRequests?: ReadonlySet<string>,
): OrchestrationThreadActivity[] {
  const activities: OrchestrationThreadActivity[] = [];
  for (const item of items) {
    const activity = activityFromTurnItem(item, pendingUserInputRequests);
    if (activity) activities.push(activity);
  }
  return activities;
}

/** Replaces earlier derived activities with fresh ones and leaves every other activity alone. */
export function mergeTurnItemActivities(
  existing: ReadonlyArray<OrchestrationThreadActivity> | undefined,
  derived: ReadonlyArray<OrchestrationThreadActivity>,
): OrchestrationThreadActivity[] {
  const projectedRequestId = (activity: OrchestrationThreadActivity) =>
    (activity.kind === "user-input.requested" ||
      activity.kind === "user-input.resolved" ||
      activity.kind === "approval.requested" ||
      activity.kind === "approval.resolved") &&
    activity.payload &&
    typeof activity.payload === "object" &&
    "requestId" in activity.payload
      ? text(activity.payload.requestId)
      : null;
  const projectedRequests = new Set(
    derived.flatMap((activity) => projectedRequestId(activity) ?? []),
  );
  const others = (existing ?? []).filter((activity) => {
    if (String(activity.id).startsWith(TURN_ITEM_ACTIVITY_ID_PREFIX)) return false;
    const requestId = projectedRequestId(activity);
    return requestId === null || !projectedRequests.has(requestId);
  });
  return [...others, ...derived];
}
