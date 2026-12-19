import {
  NativeWindowChoice,
  NativeWindowFrame,
  type NativeComputerCapabilities,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import type { DiffableSnapshot } from "./treeDiff.ts";
import {
  invalidFieldText,
  MAX_MAX_NODES,
  MAX_SELECTION_FIELD_LENGTH,
  MAX_TYPE_LENGTH,
  MAX_TEXT_PAGE,
  type ComputerRequest,
} from "./commands.ts";
import { ComputerUseError } from "./ComputerUseError.ts";

const RuntimeAppInfo = Schema.Struct({
  name: Schema.String,
  bundleId: Schema.NullOr(Schema.String),
  pid: Schema.Int,
  active: Schema.optionalKey(Schema.Boolean),
  hidden: Schema.optionalKey(Schema.Boolean),
});
export type RuntimeAppInfo = typeof RuntimeAppInfo.Type;

const index = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_MAX_NODES }));
const RuntimeSnapshot = Schema.Struct({
  id: Schema.String,
  app: RuntimeAppInfo,
  window: Schema.Struct({ title: Schema.String, key: Schema.String, frame: NativeWindowFrame }),
  treeText: Schema.String,
  elementCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_MAX_NODES })),
  focusedElementIndex: Schema.NullOr(index),
  /** Only a selection-scoped discovery may identify one selected field after checking the whole window. */
  selectionElementIndex: Schema.optionalKey(Schema.NullOr(index)),
  truncated: Schema.Boolean,
  elements: Schema.optionalKey(
    Schema.Array(Schema.NullOr(Schema.String)).check(Schema.isMaxLength(MAX_MAX_NODES)),
  ),
  scale: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  display: Schema.optionalKey(Schema.String),
});
export type RuntimeSnapshot = typeof RuntimeSnapshot.Type;

const RuntimeAction = Schema.Struct({
  /** Screen-space bounds verified by the native runtime around an element capture. */
  controlFrame: Schema.optionalKey(NativeWindowFrame),
  path: Schema.Literals(["accessibility", "synthetic"]),
  detail: Schema.String,
  fallbackReason: Schema.optionalKey(Schema.String),
  /** `background` means the app was not raised and the real pointer did not move. */
  delivery: Schema.optionalKey(Schema.Literals(["background", "foreground"])),
  /** Present when the runtime read the target back after writing it. */
  verification: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals(["verified", "unverified"]),
      detail: Schema.String,
    }),
  ),
});
export type RuntimeAction = typeof RuntimeAction.Type;

// Reject malformed native identities, visibility and action receipts before
// they can authorize input or appear verified. Field reads are checked against
// the requested scope and exact UTF-16 range by fieldTextPage below.
const Observation = Schema.Struct({
  snapshot: Schema.optionalKey(RuntimeSnapshot),
  action: Schema.optionalKey(RuntimeAction),
  /** Focus of the selected window. Never inferred from the app or input grant. */
  frontmost: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  windows: Schema.optionalKey(Schema.Array(NativeWindowChoice)),
  frame: Schema.optionalKey(NativeWindowFrame),
  app: Schema.optionalKey(RuntimeAppInfo),
  apps: Schema.optionalKey(Schema.Array(RuntimeAppInfo)),
});
const validObservation = Schema.is(Observation);
type Observation = typeof Observation.Type;

type SelectionRange = { readonly start: number; readonly end: number };

export interface RuntimeSuccess extends Observation {
  readonly ok: true;
  /** Native offsets are UTF-16 and end-exclusive. Selection replies omit the surrounding value. */
  readonly fieldText?:
    | { readonly value: string; readonly selection?: SelectionRange }
    | {
        readonly selectedText: string;
        readonly selection: SelectionRange;
        readonly fieldLength: number;
      };
  readonly handoff?: string;
  readonly userDemonstration?: string;
  readonly permissions?: {
    readonly accessibility: boolean;
    readonly capabilities?: NativeComputerCapabilities;
    readonly screenRecording: "granted" | "denied" | "unknown";
  };
}

export interface RuntimeFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type RuntimeResponse = RuntimeSuccess | RuntimeFailure;

export interface TextPage {
  readonly text: string;
  readonly scope: "selection" | "field";
  readonly start: number;
  readonly totalCharacters: number;
  readonly nextStart?: number;
}

/** Only one bounded page leaves the native controller. Never widen a missing selection. */
export function fieldTextPage(
  field: RuntimeSuccess["fieldText"],
  { selectionOnly, start, maxCharacters }: Extract<ComputerRequest, { op: "readText" }>,
): TextPage | ComputerUseError {
  let text: string;
  if (selectionOnly) {
    const range = field?.selection;
    if (
      !field ||
      typeof field !== "object" ||
      !("selectedText" in field) ||
      "value" in field ||
      typeof field.selectedText !== "string" ||
      field.selectedText.length > MAX_TYPE_LENGTH ||
      invalidFieldText(field.selectedText) ||
      !Number.isInteger(field.fieldLength) ||
      field.fieldLength > MAX_SELECTION_FIELD_LENGTH ||
      !range ||
      !Number.isInteger(range.start) ||
      !Number.isInteger(range.end) ||
      range.start < 0 ||
      range.end <= range.start ||
      range.end > field.fieldLength ||
      range.end - range.start !== field.selectedText.length
    ) {
      return new ComputerUseError({
        code: "unsupported_capability",
        message: "No current text selection could be verified. No text was returned.",
      });
    }
    text = field.selectedText;
  } else {
    if (
      !field ||
      typeof field !== "object" ||
      !("value" in field) ||
      "selectedText" in field ||
      typeof field.value !== "string" ||
      field.value.length > MAX_TYPE_LENGTH ||
      invalidFieldText(field.value)
    ) {
      return new ComputerUseError({
        code: "unsupported_capability",
        message: "The app did not provide a complete, readable field value.",
      });
    }
    text = field.value;
  }
  // Model-facing offsets count Unicode code points, so a page cannot split a surrogate pair.
  const characters = Array.from(text);
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    start > characters.length ||
    !Number.isInteger(maxCharacters) ||
    maxCharacters < 1 ||
    maxCharacters > MAX_TEXT_PAGE
  ) {
    return new ComputerUseError({
      code: "invalid_argument",
      message: "Use a valid page size and zero or the previous nextStart for this field.",
    });
  }
  const end = start + maxCharacters;
  return {
    text: characters.slice(start, end).join(""),
    scope: selectionOnly ? "selection" : "field",
    start,
    totalCharacters: characters.length,
    ...(end < characters.length ? { nextStart: end } : {}),
  };
}

/** osascript prints the script's return value as the last line; warnings may precede it. */
export function parseRuntimeResponse(stdout: string, stderr = ""): RuntimeResponse {
  const line = stdout
    .trim()
    .split("\n")
    .findLast((candidate) => candidate.startsWith("{"));
  if (line !== undefined) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "ok" in parsed &&
        ((parsed.ok === true && validObservation(parsed)) ||
          (parsed.ok === false &&
            "code" in parsed &&
            typeof parsed.code === "string" &&
            "message" in parsed &&
            typeof parsed.message === "string"))
      )
        return parsed as RuntimeResponse;
    } catch {
      // Fall through to the generic failure below.
    }
  }
  return {
    ok: false,
    code: "accessibility_error",
    message:
      line || stderr.trim()
        ? "The desktop runtime did not return a valid result."
        : "The desktop runtime returned no result.",
  };
}

// Exception text, stderr and even the names of available accessibility actions
// can contain content from a different window. Only a fixed vocabulary crosses
// the runtime boundary on failure. Unknown replies after input stay uncertain.
const runtimeMessages: Readonly<Record<string, string>> = {
  accessibility_error: "The desktop runtime could not confirm the result.",
  action_not_supported: "The control does not support that action.",
  app_blocked: "This app cannot be controlled by Tabs.",
  app_not_found: "The app is unavailable.",
  background_unavailable: "This action is unavailable in the background.",
  element_not_clickable: "The control has no visible target. Check that it is on screen.",
  element_not_enabled: "The control is disabled.",
  element_not_found: "The control is no longer in the window.",
  focus_changed: "The window or field lost focus.",
  focus_unconfirmed: "Tabs could not confirm which control has focus.",
  input_busy: "The mouse or keyboard was already in use.",
  input_unverified: "The app did not confirm input. Check the result before repeating it.",
  invalid_argument: "The desktop runtime could not use those arguments.",
  permission_denied: "The desktop denied access.",
  screenshot_failed: "The window could not be captured. Check computer_permissions.",
  selection_too_long: "Select a shorter passage of up to 10,000 UTF-16 units.",
  sensitive_field: "Protected control. Access to this field is blocked.",
  stale_observation: "The window layout, document or control changed.",
  target_occluded: "The intended target is covered or outside the window.",
  unsupported_capability: "This app or desktop session does not support the requested operation.",
  user_turn: "The user has control. Wait until they return it.",
  value_not_settable: "Tabs could not safely edit this field.",
  window_grant_required: "Ask the user to attach the intended window.",
  window_not_found: "The selected window is unavailable.",
  window_stale: "Tabs could not confirm the selected window.",
};

export function runtimeFailure({ code }: Pick<RuntimeFailure, "code">): ComputerUseError {
  const reason = Object.hasOwn(runtimeMessages, code) ? code : "accessibility_error";
  const message = [runtimeMessages[reason], failureAdvice(reason)].filter(Boolean).join(" ");
  return new ComputerUseError({ code: reason, message });
}

export function toDiffable(session: string, snapshot: RuntimeSnapshot): DiffableSnapshot {
  return {
    session,
    pid: snapshot.app.pid,
    windowKey: snapshot.window.key,
    snapshotId: snapshot.id,
    treeText: snapshot.treeText,
  };
}

/** Hints appended to a failure so the agent knows the next safe step. */
export function failureAdvice(code: string): string {
  switch (code) {
    case "permission_denied":
      return "Call computer_permissions for this desktop. On macOS, the user can review access in System Settings > Privacy & Security.";
    case "stale_observation":
    case "element_not_found":
      return "Call computer_snapshot again and use the new observation and indexes.";
    case "window_stale":
      return "Check whether the same window is still open. Ask the user to attach it again if its identity changed.";
    case "app_not_found":
    case "window_not_found":
      return "Check computer_list_apps. Use only the selector for the attached window. If the window closed, ask the user to attach it again.";
    case "target_occluded":
    case "focus_changed":
      return "Use computer_snapshot to check what changed before sending more input. Ask the user to bring the selected window forward if necessary.";
    case "input_busy":
      return "Wait until the user has finished using the keyboard or pointer. Call computer_snapshot before acting.";
    case "focus_unconfirmed":
      return "Check focus with computer_snapshot. For text entry, use the confirmed field’s elementIndex. If focus is unclear, ask the user to take over.";
    case "element_not_enabled":
      return "If the app is still working, use computer_wait with enabled and the control label.";
    case "sensitive_field":
      return "Do not retry. The user must enter secrets themselves.";
    case "app_blocked":
      return "Do not retry. The user must handle this app.";
    case "background_unavailable":
      return "Use an accessibility action, or ask the user to allow physical input and bring the selected window to the front.";
    case "action_not_supported":
      return "Choose a supported accessibility action for this control.";
    case "value_not_settable":
      return "Check the field in computer_snapshot before another edit. If accessibility cannot edit it, ask the user to enter the text.";
    default:
      return "";
  }
}
