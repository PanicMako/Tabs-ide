import type { ToolActivitySource } from "@tabs/contracts";

export type T3McpToolLogo = "t3-code";

export interface T3McpToolPresentation {
  readonly displayName: string;
  readonly logo: T3McpToolLogo;
}

export type T3McpToolSummaryAction =
  | "capabilities"
  | "delegate"
  | "task-status"
  | "task-cancel"
  | "schedule-run"
  | "schedule-create"
  | "schedule-list"
  | "schedule-update"
  | "schedule-delete"
  | "thread-create"
  | "thread-list"
  | "thread-read"
  | "thread-send"
  | "thread-wait"
  | "thread-interrupt"
  | "workflow-stop"
  | "background-wait"
  | "thread-configuration"
  | "thread-configure"
  | "thread-fork"
  | "thread-merge"
  | "thread-search"
  | "thread-transfers"
  | "thread-organize"
  | "thread-update"
  | "queue-list"
  | "queue-read"
  | "queue-edit"
  | "queue-cancel"
  | "queue-reorder"
  | "queue-steer"
  | "question-list"
  | "question-read"
  | "question-respond"
  | "secret-request"
  | "worktree-handoff"
  | "worktree-list"
  | "worktree-status"
  | "project-list"
  | "project-read"
  | "project-create"
  | "project-update"
  | "project-delete"
  | "project-clone"
  | "environment-read"
  | "environment-update"
  | "attachment-prepare"
  | "attachment-discard"
  | "attachment-send"
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "write-pr-guides"
  | "read-pr-guide"
  | "browser"
  | "computer"
  | "device"
  | "terminal"
  | "html-preview"
  | "html-render";

export interface T3McpToolDefinition {
  readonly displayName: string;
  readonly labels: readonly [action: string, running: string, completed: string, detail: string];
  readonly icon: "t3-code" | "browser" | "computer" | "device" | "pull-request";
  readonly summaryAction: T3McpToolSummaryAction;
}

function tool(
  labels: T3McpToolDefinition["labels"],
  summaryAction: T3McpToolSummaryAction,
  icon: T3McpToolDefinition["icon"] = "t3-code",
  displayName = `${labels[0]} ${labels[3]}`,
): T3McpToolDefinition {
  return { displayName, labels, icon, summaryAction };
}

const T3_MCP_SERVER_ALIASES = new Set(["t3-code", "t3_code", "t3code"]);

function desktop(labels: T3McpToolDefinition["labels"]) {
  return tool(labels, "computer", "computer");
}

// Delivery and a verified change are separate facts. The lifecycle label describes
// the request, even when a window has not yet reflected the input.
const COMPUTER_INPUTS = {
  computer_click: desktop(["Send", "Sending", "Sent", "a click"]),
  computer_right_click: desktop(["Send", "Sending", "Sent", "a right-click"]),
  computer_drag: desktop(["Send", "Sending", "Sent", "a drag"]),
  computer_type: desktop(["Send", "Sending", "Sent", "text"]),
  computer_set_value: desktop(["Request", "Requesting", "Requested", "a field update"]),
  computer_key: desktop(["Send", "Sending", "Sent", "a key press"]),
  computer_scroll: desktop(["Send", "Sending", "Sent", "a scroll"]),
  computer_secondary_action: desktop(["Request", "Requesting", "Requested", "a control action"]),
};

const T3_MCP_TOOLS: Readonly<Record<string, T3McpToolDefinition>> = {
  ...COMPUTER_INPUTS,
  computer_permissions: desktop(["Check", "Checking", "Checked", "desktop permissions"]),
  computer_list_apps: desktop(["Check", "Checking", "Checked", "the window attachment"]),
  computer_focus_app: desktop(["Check", "Checking", "Checked", "window focus"]),
  computer_snapshot: desktop(["Inspect", "Inspecting", "Inspected", "a desktop window"]),
  computer_read_text: desktop(["Read", "Reading", "Read", "field text"]),
  computer_wait: desktop(["Wait", "Waiting", "Waited", "for a window update"]),
  computer_screenshot: desktop(["Capture", "Capturing", "Captured", "a window image"]),
  link_pull_request: tool(
    ["Link", "Linking", "Linked", "a pull request"],
    "link-pr",
    "pull-request",
  ),
  unlink_pull_request: tool(
    ["Unlink", "Unlinking", "Unlinked", "a pull request"],
    "unlink-pr",
    "pull-request",
  ),
  list_thread_pull_requests: tool(
    ["Check", "Checking", "Checked", "linked pull requests"],
    "list-prs",
    "pull-request",
  ),
  watch_pull_request: tool(
    ["Watch", "Watching", "Watching", "a pull request"],
    "watch-pr",
    "pull-request",
  ),
  unwatch_pull_request: tool(
    ["Stop watching", "Unwatching", "Stopped watching", "a pull request"],
    "unwatch-pr",
    "pull-request",
  ),
  write_pull_request_guides: tool(
    ["Write", "Writing", "Started writing", "review guides"],
    "write-pr-guides",
    "pull-request",
  ),
  read_pull_request_guide: tool(
    ["Read", "Reading", "Read", "a review guide"],
    "read-pr-guide",
    "pull-request",
  ),
  orchestrator_capabilities: tool(
    ["Get", "Getting", "Got", "orchestration capabilities"],
    "capabilities",
  ),
  delegate_task: tool(["Delegate", "Delegating", "Delegated", "a child task"], "delegate"),
  overmind_advance: tool(["Advance", "Advancing", "Advanced", "an Overmind plan"], "delegate"),
  task_status: tool(["Get", "Getting", "Got", "delegated task status"], "task-status"),
  task_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a delegated task"],
    "task-cancel",
  ),
  schedule_task: tool(
    ["Schedule", "Scheduling", "Scheduled", "a recurring task"],
    "schedule-create",
  ),
  list_scheduled_tasks: tool(["List", "Listing", "Listed", "scheduled tasks"], "schedule-list"),
  update_scheduled_task: tool(
    ["Update", "Updating", "Updated", "a scheduled task"],
    "schedule-update",
  ),
  delete_scheduled_task: tool(
    ["Delete", "Deleting", "Requested deletion of", "a scheduled task"],
    "schedule-delete",
  ),
  request_secret: tool(["Ask for", "Asking for", "Asked for", "a secret"], "secret-request"),
  create_threads: tool(["Create", "Creating", "Created", "T3 threads"], "thread-create"),
  t3_thread_start: tool(["Start", "Starting", "Started", "a Tabs thread"], "thread-create"),
  t3_thread_list: tool(["List", "Listing", "Listed", "T3 threads"], "thread-list"),
  t3_thread_read: tool(["Read", "Reading", "Read", "a Tabs thread"], "thread-read"),
  t3_thread_send: tool(["Send", "Sending", "Sent", "to a Tabs thread"], "thread-send"),
  t3_thread_wait: tool(["Wait", "Waiting", "Waited", "for a Tabs thread"], "thread-wait"),
  t3_workflow_stop: tool(
    ["Stop", "Stopping", "Requested a stop for", "a workflow"],
    "workflow-stop",
  ),
  t3_background_wait: tool(
    ["Update", "Updating", "Updated", "background waits"],
    "background-wait",
  ),
  t3_thread_interrupt: tool(
    ["Interrupt", "Interrupting", "Requested an interrupt of", "a Tabs thread"],
    "thread-interrupt",
  ),
  t3_worktree_handoff: tool(
    ["Hand off", "Handing off", "Handed off", "thread to a git worktree"],
    "worktree-handoff",
  ),
  t3_worktree_status: tool(["Get", "Getting", "Got", "thread worktree status"], "worktree-status"),
  preview_run_quick_action: tool(
    ["Run", "Running", "Ran", "a browser Quick Action"],
    "browser",
    "browser",
  ),
  device_comparison_status: tool(
    ["Check", "Checking", "Checked", "the device comparison"],
    "device",
    "device",
  ),
  device_record_comparison: tool(
    ["Prepare", "Preparing", "Updated", "the device comparison"],
    "device",
    "device",
    "Record device comparison",
  ),
  terminal_input: tool(
    ["Check", "Checking", "Updated", "a terminal input request"],
    "terminal",
    "t3-code",
    "Terminal input",
  ),
  propose_dock_presets: tool(
    ["Propose", "Proposing", "Proposed", "Dock presets"],
    "terminal",
    "t3-code",
    "Propose Dock presets",
  ),
  device_replay_demonstration: tool(
    ["Replay", "Replaying", "Replayed", "the device demonstration"],
    "device",
    "device",
  ),
  device_stop_comparison: tool(
    ["Stop", "Stopping", "Stopped", "the device comparison"],
    "device",
    "device",
  ),
  preview_workflow: tool(
    ["Track", "Tracking", "Tracked", "a browser result"],
    "browser",
    "browser",
  ),
  preview_partner_center_status: tool(
    ["Check", "Checking", "Checked", "a Microsoft Store status request"],
    "browser",
    "browser",
  ),
  preview_figma_frame: tool(
    ["Request", "Requesting", "Requested", "an editable Figma frame"],
    "browser",
    "browser",
  ),
  preview_status: tool(["Get", "Getting", "Got", "preview browser status"], "browser", "browser"),
  preview_open: tool(
    ["Open", "Opening", "Opened", "a page in the preview browser"],
    "browser",
    "browser",
  ),
  preview_navigate: tool(
    ["Navigate", "Navigating", "Navigated", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_dialog: tool(
    ["Respond", "Responding", "Responded", "to a preview browser dialog"],
    "browser",
    "browser",
  ),
  preview_snapshot: tool(
    ["Take a snapshot of", "Taking a snapshot of", "Took a snapshot of", "the preview page"],
    "browser",
    "browser",
    "Snapshot the preview page",
  ),
  preview_act: tool(["Use", "Using", "Used", "the preview browser"], "browser", "browser"),
  preview_click: tool(
    ["Click", "Clicking", "Clicked", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_press: tool(
    ["Press", "Pressing", "Pressed", "a key in the preview browser"],
    "browser",
    "browser",
  ),
  preview_type: tool(["Type", "Typing", "Typed", "in the preview browser"], "browser", "browser"),
  preview_hover: tool(
    ["Hover", "Hovering", "Hovered", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_select: tool(
    ["Choose", "Choosing", "Chose", "an option in the preview browser"],
    "browser",
    "browser",
  ),
  preview_drag: tool(
    ["Drag", "Dragging", "Dragged", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_upload: tool(
    ["Upload", "Uploading", "Uploaded", "files to the preview browser"],
    "browser",
    "browser",
  ),
  preview_scroll: tool(
    ["Scroll", "Scrolling", "Scrolled", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_resize: tool(
    ["Resize", "Resizing", "Resized", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_evaluate: tool(
    ["Evaluate", "Evaluating", "Evaluated", "script in the preview browser"],
    "browser",
    "browser",
  ),
  preview_wait_for: tool(
    ["Wait", "Waiting", "Waited", "for the preview page"],
    "browser",
    "browser",
  ),
  preview_set_appearance: tool(
    ["Set", "Setting", "Set", "preview browser appearance"],
    "browser",
    "browser",
  ),
  preview_recording_start: tool(
    ["Start", "Starting", "Started", "recording the preview browser"],
    "browser",
    "browser",
  ),
  preview_recording_stop: tool(
    ["Stop", "Stopping", "Stopped", "recording the preview browser"],
    "browser",
    "browser",
  ),
  device_list: tool(["List", "Listing", "Listed", "simulators and emulators"], "device", "device"),
  device_open: tool(
    ["Open", "Opening", "Opened", "a device in the Device panel"],
    "device",
    "device",
  ),
  device_screenshot: tool(
    ["Take a screenshot of", "Taking a screenshot of", "Took a screenshot of", "the device"],
    "device",
    "device",
  ),
  device_attach_screenshot: tool(
    ["Attach", "Attaching", "Attached", "a device screenshot"],
    "device",
    "device",
  ),
  device_close: tool(["Close", "Closing", "Closed", "a device"], "device", "device"),
  run_scheduled_task_now: tool(
    ["Run", "Running", "Requested a run of", "a scheduled task"],
    "schedule-run",
  ),
  t3_queue: tool(["Manage", "Managing", "Managed", "queued messages"], "queue-edit"),
  t3_pending_request: tool(
    ["Handle", "Handling", "Handled", "pending questions"],
    "question-respond",
  ),
  t3_queue_list: tool(["List", "Listing", "Listed", "queued messages"], "queue-list"),
  t3_queue_read: tool(["Read", "Reading", "Read", "a queued message"], "queue-read"),
  t3_queue_edit: tool(["Edit", "Editing", "Edited", "a queued message"], "queue-edit"),
  t3_queue_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a queued run"],
    "queue-cancel",
  ),
  t3_queue_reorder: tool(["Reorder", "Reordering", "Reordered", "a queued run"], "queue-reorder"),
  t3_queue_promote_to_steer: tool(
    ["Steer with", "Steering with", "Requested steering with", "a queued message"],
    "queue-steer",
  ),
  t3_pending_request_list: tool(
    ["List", "Listing", "Listed", "pending questions"],
    "question-list",
  ),
  t3_pending_request_read: tool(["Read", "Reading", "Read", "pending questions"], "question-read"),
  t3_pending_request_respond: tool(
    ["Answer", "Answering", "Answered", "pending questions"],
    "question-respond",
  ),
  t3_thread_configuration: tool(
    ["Read", "Reading", "Read", "thread configuration"],
    "thread-configuration",
  ),
  t3_thread_configure: tool(["Use", "Using", "Used", "thread model settings"], "thread-configure"),
  t3_thread_transfer: tool(["Use", "Using", "Used", "thread transfers"], "thread-fork"),
  t3_thread_fork: tool(["Fork", "Forking", "Requested a fork of", "this thread"], "thread-fork"),
  t3_thread_merge_back: tool(
    ["Merge", "Merging", "Requested a merge of", "thread context"],
    "thread-merge",
  ),
  t3_thread_search: tool(["Search", "Searching", "Searched", "thread content"], "thread-search"),
  t3_thread_transfers: tool(["Read", "Reading", "Read", "thread transfers"], "thread-transfers"),
  t3_thread_organize: tool(["Organize", "Organizing", "Organized", "a thread"], "thread-organize"),
  t3_thread_update: tool(
    ["Update", "Updating", "Updated", "Tabs thread metadata"],
    "thread-update",
  ),
  t3_thread_handoff: tool(
    ["Ask", "Asking", "Asked", "to move this thread to another environment"],
    "thread-update",
  ),
  t3_worktree_list: tool(["List", "Listing", "Listed", "workspace branches"], "worktree-list"),
  t3_preview_list: tool(["List", "Listing", "Listed", "preview tabs"], "browser", "browser"),
  t3_preview_close: tool(["Close", "Closing", "Closed", "a preview tab"], "browser", "browser"),
  t3_environment_read: tool(
    ["Read", "Reading", "Read", "environment preferences"],
    "environment-read",
  ),
  t3_environment_preferences_update: tool(
    ["Update", "Updating", "Updated", "environment preferences"],
    "environment-update",
  ),
  t3_theme_read: tool(["Read", "Reading", "Read", "the app theme"], "environment-read"),
  t3_theme_set: tool(["Restyle", "Restyling", "Restyled", "the app"], "environment-update"),
  t3_thread_launch: tool(["Launch", "Launching", "Launched", "a project thread"], "thread-create"),
  t3_project_list: tool(["List", "Listing", "Listed", "projects"], "project-list"),
  t3_project_read: tool(["Read", "Reading", "Read", "a project"], "project-read"),
  t3_project_create: tool(["Register", "Registering", "Registered", "a project"], "project-create"),
  t3_project_update: tool(["Update", "Updating", "Updated", "a project"], "project-update"),
  t3_project_delete: tool(["Delete", "Deleting", "Deleted", "a project"], "project-delete"),
  t3_project_clone: tool(["Clone", "Cloning", "Cloned", "a repository"], "project-clone"),
  t3_attachment_prepare_upload: tool(
    ["Prepare", "Preparing", "Prepared", "an attachment upload"],
    "attachment-prepare",
  ),
  t3_attachment_discard: tool(
    ["Discard", "Discarding", "Discarded", "a pending attachment"],
    "attachment-discard",
  ),
  t3_thread_send_attachments: tool(["Send", "Sending", "Sent", "attachments"], "attachment-send"),
  html_preview: tool(["Preview", "Previewing", "Previewed", "an HTML page"], "html-preview"),
  html_render: tool(["Render", "Rendering", "Rendered", "an HTML page"], "html-render"),
};

export const T3_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(T3_MCP_TOOLS));

function normalizeT3McpToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

// ACP tool prefixes vary; match loosely but require a known display-name entry.
function resolveT3McpToolName(value: string): string | null {
  const label = normalizeT3McpToolLabel(value);
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const { server, tool } = mcpMatch.groups;
    return server !== undefined &&
      tool !== undefined &&
      T3_MCP_SERVER_ALIASES.has(server.toLowerCase())
      ? tool
      : null;
  }

  const namespaceMatch = /^(?<server>t3-code|t3_code|t3code)(?:[.:/]|\s*·\s*)(?<tool>.+)$/i.exec(
    label,
  );
  if (namespaceMatch?.groups) {
    return namespaceMatch.groups.tool ?? null;
  }

  const prefixed = /^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__|[-_.:/ ])(?<tool>.+)$/i.exec(label);
  const candidate = prefixed?.groups?.tool ?? label;
  if (Object.hasOwn(T3_MCP_TOOLS, candidate)) return candidate;
  // OpenCode 2 thread prefixes can contain underscores; choose the longest known tool-name suffix.
  if (!/^t3-code-/i.test(label)) return null;
  let longest: string | null = null;
  for (const tool of Object.keys(T3_MCP_TOOLS)) {
    if (label.endsWith(`_${tool}`) && tool.length > (longest?.length ?? 0)) longest = tool;
  }
  return longest;
}

export function resolveT3McpToolId(toolName: string | null | undefined): string | null {
  const name = toolName == null ? null : resolveT3McpToolName(toolName);
  return name !== null && Object.hasOwn(T3_MCP_TOOLS, name) ? name : null;
}

type SummaryInput = Readonly<Record<string, unknown>>;

const asSummaryInput = (input: unknown): SummaryInput | undefined =>
  typeof input === "object" && input !== null ? (input as SummaryInput) : undefined;

/** Only the provider's exact Tabs namespace can attest to a built-in result.
 * ACP can infer a dotted name from a title, so a display label alone is insufficient. */
export function providerTabsMcpToolName(item: SummaryInput): string | undefined {
  const { toolName, threadId } = item;
  if (typeof toolName !== "string" || item.toolSource !== undefined) return undefined;
  const strip = (prefix: string) =>
    toolName.startsWith(prefix) ? toolName.slice(prefix.length) : undefined;
  switch (asSummaryInput(item.nativeItemRef)?.driver) {
    case "codex":
      return strip("t3-code.");
    case "claudeAgent":
    case "pi":
    case "cursor":
      return strip("mcp__t3-code__");
    case "opencode":
      return (
        strip("t3-code_") ??
        (typeof threadId === "string"
          ? strip(`t3-code-${threadId.replaceAll(/[^a-zA-Z0-9_-]/g, "_")}_`)
          : undefined)
      );
    default:
      return undefined;
  }
}

const desktopControls = desktop(["Use", "Using", "Used", "desktop controls"]);
const browserControls = tool(["Use", "Using", "Used", "browser controls"], "browser", "browser");
const resetControls = desktop(["Reset", "Resetting", "Reset", "the control session"]);
const endControls = desktop(["End", "Ending", "Ended", "the control session"]);
const javascript = tool(["Run", "Running", "Ran", "JavaScript"], "computer");

// A provider logo or favicon can contain the active page URL, credentials or pixels.
// The same sanitization applies to live projections and old cached activities.
export function computerActivitySource(source: ToolActivitySource | undefined) {
  if (!source?.icon || source.icon._tag === "native-app") return source;
  return { key: source.key, kind: source.kind, name: source.name };
}

/** Recognize sensitive desktop calls even before the provider sends its surface metadata.
 * Recognizing a name for privacy is intentionally broader than trusting its outcome. */
export function computerToolActivity(item: SummaryInput) {
  const name = typeof item.toolName === "string" ? item.toolName : "";
  const id = name.includes("computer_") ? resolveT3McpToolId(name) : null;
  const definition = id ? T3_MCP_TOOLS[id] : undefined;
  if (id && definition?.summaryAction === "computer") {
    const tabs =
      item.toolSurface === undefined &&
      asSummaryInput(item.nativeItemRef)?.strength === "strong" &&
      providerTabsMcpToolName(item) === id;
    return {
      definition,
      controller: tabs ? "Tabs" : undefined,
      inputTool: Object.hasOwn(COMPUTER_INPUTS, id),
      cleanup: false,
    } as const;
  }
  const source = asSummaryInput(item.toolSource);
  // Before unified computer use the bundled plugin shared the node_repl
  // namespace with ordinary JavaScript. Protect both until the surface is known.
  const legacy = /^(?:node_repl\.|mcp__node_repl__)(?:js|js_reset|turn_ended)$/u.test(name);
  if (
    !legacy &&
    item.toolSurface !== "computer" &&
    source?.kind !== "computer" &&
    !/^(?:computer|computer-use|unified-computer-use|cua_repl)\./u.test(name) &&
    !/^mcp__(?:computer|computer-use|unified-computer-use|cua_repl)__/u.test(name)
  )
    return undefined;
  const codex = asSummaryInput(item.nativeItemRef)?.driver === "codex";
  // This automatic Stop/Interrupt hook can run without any desktop input.
  const cleanup = codex && (name === "cua_repl.turn_ended" || name === "node_repl.turn_ended");
  const reset = codex && (name === "cua_repl.js_reset" || name === "node_repl.js_reset");
  const controls =
    item.toolSurface === "browser"
      ? browserControls
      : legacy && item.toolSurface !== "computer" && source?.kind !== "computer"
        ? javascript
        : desktopControls;
  return {
    definition: cleanup ? endControls : reset ? resetControls : controls,
    controller: codex ? "Codex" : undefined,
    inputTool: false,
    cleanup,
  } as const;
}

/** Rebuild both wire and historical receipts exclusively from enumerated values. */
export function computerActivityReceipt(value: unknown, inputTool: boolean) {
  const data = asSummaryInput(value);
  if (!data) return undefined;
  const { delivery, verificationState, capture } = data;
  const receipt = {
    ...(inputTool && (delivery === "background" || delivery === "foreground") ? { delivery } : {}),
    ...(inputTool &&
    (verificationState === "verified" ||
      verificationState === "unverified" ||
      verificationState === "unchanged")
      ? { verificationState }
      : {}),
    ...(capture === "included" || capture === "unavailable" ? { capture } : {}),
  };
  return Object.keys(receipt).length ? receipt : undefined;
}

/** Action tools present each call as the single-purpose tool its action replaced. */
const ACTION_TOOLS: Readonly<Record<string, (action: string) => string | undefined>> = {
  preview_act: (action) => `preview_${action}`,
  t3_queue: (action) => `t3_queue_${action}`,
  t3_pending_request: (action) => `t3_pending_request_${action}`,
  t3_thread_transfer: (action) =>
    ({ fork: "t3_thread_fork", merge_back: "t3_thread_merge_back", status: "t3_thread_transfers" })[
      action
    ],
};

/** Pass the call's input so an action tool resolves to the labels and summary of its action. */
export function resolveT3McpToolDefinition(
  toolName: string | null | undefined,
  input?: unknown,
): T3McpToolDefinition | null {
  const name = toolName == null ? null : resolveT3McpToolName(toolName);
  if (name === null || !Object.hasOwn(T3_MCP_TOOLS, name)) return null;
  const action = asSummaryInput(input)?.action;
  const actionTool = typeof action === "string" ? ACTION_TOOLS[name]?.(action) : undefined;
  return actionTool !== undefined && Object.hasOwn(T3_MCP_TOOLS, actionTool)
    ? T3_MCP_TOOLS[actionTool]!
    : T3_MCP_TOOLS[name]!;
}

/** Tools whose summary depends on which fields a call sets. */
const ACTION_SUMMARIES: Readonly<
  Record<string, (input: SummaryInput) => T3McpToolSummaryAction | undefined>
> = {
  t3_thread_configure: ({ modelSelection }) =>
    modelSelection === undefined ? "thread-configuration" : "thread-configure",
  schedule_task: ({ scheduledTaskId }) =>
    scheduledTaskId === undefined ? "schedule-create" : "schedule-update",
};

export function resolveT3McpSummaryAction(
  toolName: string | null | undefined,
  input: unknown,
): T3McpToolSummaryAction | null {
  const definition = resolveT3McpToolDefinition(toolName, input);
  if (definition === null) return null;
  const summarize = ACTION_SUMMARIES[resolveT3McpToolName(toolName!) ?? ""];
  const fields = asSummaryInput(input);
  return (fields && summarize?.(fields)) ?? definition.summaryAction;
}

export function resolveT3McpToolPresentation(
  toolName: string | null | undefined,
  input?: unknown,
): T3McpToolPresentation | null {
  const definition = resolveT3McpToolDefinition(toolName, input);
  return definition === null ? null : { displayName: definition.displayName, logo: "t3-code" };
}

export function resolveT3McpToolSummaryAction(
  toolName: string | null | undefined,
  input?: unknown,
): T3McpToolSummaryAction | null {
  return resolveT3McpSummaryAction(toolName, input);
}
