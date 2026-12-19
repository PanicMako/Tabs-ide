import * as Schema from "effect/Schema";
import { MessageId, ThreadId } from "./baseSchemas.ts";

export const NativeWindowFrame = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type NativeWindowFrame = typeof NativeWindowFrame.Type;

export const NativeComputerCapabilities = Schema.Struct({
  session: Schema.Literals(["macos", "windows", "x11", "wayland", "headless", "unsupported"]),
  windowSelection: Schema.Boolean,
  accessibilityActions: Schema.Boolean,
  windowCapture: Schema.Boolean,
  foregroundInput: Schema.Boolean,
  details: Schema.String,
  maturity: Schema.optionalKey(Schema.Literals(["stable", "preview"])),
  maturityNote: Schema.optionalKey(Schema.String),
});
export type NativeComputerCapabilities = typeof NativeComputerCapabilities.Type;

/** What the server can see about desktop control availability and platform permissions. */
export const ComputerUsePermissionStatus = Schema.Struct({
  /** False when computer use is unavailable on the current platform. */
  platformSupported: Schema.Boolean,
  /** False if the desktop runtime could not load or report its permissions. */
  runtimeAvailable: Schema.Boolean,
  accessibility: Schema.Boolean,
  /** Inferred, because macOS has no direct query a child process can make. */
  screenRecording: Schema.Literals(["granted", "denied", "unknown"]),
  capabilities: Schema.optionalKey(NativeComputerCapabilities),
  /** "preview" when this platform's control has not been verified on a live desktop. */
  maturity: Schema.optionalKey(Schema.Literals(["stable", "preview"])),
  /** User-facing explanation of the maturity, shown beside the capability. */
  maturityNote: Schema.optionalKey(Schema.String),
});
export type ComputerUsePermissionStatus = typeof ComputerUsePermissionStatus.Type;

export const NativeWindowChoice = Schema.Struct({
  id: Schema.String,
  app: Schema.String,
  title: Schema.String,
  pid: Schema.Number,
  frame: NativeWindowFrame,
});
export type NativeWindowChoice = typeof NativeWindowChoice.Type;

export const NativeWindowGrant = Schema.Struct({
  window: NativeWindowChoice,
  selector: Schema.String,
  mode: Schema.Literals(["agent", "user"]),
  foreground: Schema.Boolean,
  /** Present only for inspection grants. An ordinary grant also permits accessibility input. */
  readOnly: Schema.optionalKey(Schema.Literal(true)),
  /** Identifies the latest user takeover and stays valid when control returns to the agent. */
  takeoverId: Schema.optionalKey(Schema.String),
});
export type NativeWindowGrant = typeof NativeWindowGrant.Type;

// Pickers send null for an empty thread, or the exact grant they showed.
// Older clients can still request background access without the precondition.
const ReplacedWindowGrant = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({ selector: Schema.String, takeoverId: Schema.optionalKey(Schema.String) }),
  ),
);

export const NativeComputerCommand = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("status"),
    threadId: ThreadId,
    /** Recover only the receipt for a specific return whose reply was lost. */
    returnFor: Schema.optionalKey(
      Schema.Struct({ selector: Schema.String, takeoverId: Schema.String }),
    ),
  }),
  Schema.Struct({ op: Schema.Literal("list"), threadId: ThreadId }),
  /** A single local read for the user to review. Never grants agent access. */
  Schema.Struct({
    op: Schema.Literal("reviewSelection"),
    threadId: ThreadId,
    reviewedWindow: NativeWindowChoice,
  }),
  // A distinct operation ensures older servers reject inspection requests
  // instead of stripping an unknown flag and granting control.
  Schema.Struct({
    op: Schema.Literal("attachReadOnly"),
    threadId: ThreadId,
    reviewedWindow: NativeWindowChoice,
    replaces: ReplacedWindowGrant,
  }),
  Schema.Struct({
    op: Schema.Literal("attach"),
    threadId: ThreadId,
    windowId: Schema.String,
    /** Recheck the choice shown to the user before replacing an existing grant. */
    reviewedWindow: Schema.optionalKey(NativeWindowChoice),
    foreground: Schema.Boolean,
    /** Required with reviewedWindow and replaces for physical input. Legacy requests
     * decode so the server can explain how to review the window again. */
    foregroundReviewId: Schema.optionalKey(Schema.String),
    replaces: ReplacedWindowGrant,
  }),
  Schema.Struct({ op: Schema.Literal("reveal"), threadId: ThreadId, selector: Schema.String }),
  Schema.Struct({
    op: Schema.Literal("take"),
    threadId: ThreadId,
    selector: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    op: Schema.Literal("resume"),
    threadId: ThreadId,
    /** Both IDs are required for a verified return. Legacy requests decode to a stale-handoff error. */
    selector: Schema.optionalKey(Schema.String),
    takeoverId: Schema.optionalKey(Schema.String),
    meaning: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(320))),
  }),
  Schema.Struct({
    op: Schema.Literal("revoke"),
    threadId: ThreadId,
    selector: Schema.optionalKey(Schema.String),
  }),
]);
export type NativeComputerCommand = typeof NativeComputerCommand.Type;

/** Only these recovery hints may reach the toolbar. Native errors can contain window text. */
export const NativeComputerRefusal = Schema.Literals([
  "input_busy",
  "focus_unconfirmed",
  "target_occluded",
  "sensitive_field",
  "permission_denied",
  "window_stale",
  "stale_observation",
  "element_not_enabled",
]);
export type NativeComputerRefusal = typeof NativeComputerRefusal.Type;

export const NativeComputerState = Schema.Struct({
  grant: Schema.NullOr(NativeWindowGrant),
  /** Desktop-only status for one accepted Codex request. Confers no window access. */
  codexCheck: Schema.optionalKey(
    Schema.Struct({
      messageId: MessageId,
      status: Schema.Literals(["connected", "unverified"]),
    }),
  ),
  /** The last observation or handoff was partial. Contains no window data. */
  incompleteView: Schema.optionalKey(Schema.Boolean),
  /** Runtime activity for the current attached grant. */
  activity: Schema.optionalKey(
    Schema.Literals(["background", "checking_foreground", "needs_foreground", "foreground"]),
  ),
  /** No screen content, input arguments, or user-entered text in the activity indicator. */
  lastAction: Schema.optionalKey(
    Schema.Struct({
      operation: Schema.Literals([
        "snapshot",
        "readText",
        "screenshot",
        "click",
        "type",
        "key",
        "drag",
        "setValue",
        "secondaryAction",
        "scroll",
      ]),
      state: Schema.Literals([
        "running",
        "verifying",
        "observed",
        "verified",
        "unverified",
        "unchanged",
        "failed",
      ]),
      reason: Schema.optionalKey(NativeComputerRefusal),
    }),
  ),
  /** Returned by a verified resume when there is a step to continue. */
  continuationId: Schema.optionalKey(Schema.String),
  /** Only in the direct reply to reviewSelection, never in a grant or status update. */
  selectionPreview: Schema.optionalKey(
    Schema.Struct({
      windowId: Schema.String,
      text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10_000)),
    }),
  ),
  windows: Schema.optionalKey(Schema.Array(NativeWindowChoice)),
  /** Only returned alongside the window list, never in a grant or provider observation. */
  foregroundReviewId: Schema.optionalKey(Schema.String),
  capabilities: Schema.optionalKey(NativeComputerCapabilities),
});
export type NativeComputerState = typeof NativeComputerState.Type;

export class NativeComputerError extends Schema.TaggedError<NativeComputerError>()(
  "NativeComputerError",
  { code: Schema.String, message: Schema.String },
) {}
