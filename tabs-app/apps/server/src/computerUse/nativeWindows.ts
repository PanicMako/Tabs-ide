import { createHash, randomUUID } from "node:crypto";
import {
  NativeComputerRefusal,
  type NativeComputerCommand,
  type NativeComputerState,
  type NativeWindowChoice,
  type NativeWindowFrame,
  type NativeWindowGrant,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  DEFAULT_MAX_NODES,
  MAX_MAX_NODES,
  MAX_TEXT_PAGE,
  pngDimensions,
  type AppComputerRequest,
  type AttachedAppSelector,
  type ComputerRequest,
  type NativeActionGuard,
  type Target,
} from "./commands.ts";
import { ComputerUseError } from "./ComputerUseError.ts";
import {
  fieldTextPage,
  type RuntimeSnapshot,
  type RuntimeSuccess,
  type TextPage,
} from "./runtimeResponse.ts";
import { hasIncompleteTree, parseComputerTreeText } from "./treeText.ts";
import { readControl } from "./controlMatch.ts";
import { sameObservation, sameWindowLayout, verificationState } from "./verification.ts";
import { checkWaitCondition, type WaitCondition } from "./treeQuery.ts";
import { observeImageChange, observeUntil } from "./observeUntil.ts";
import { saveWindowImage, withWindowCapture } from "./windowCapture.ts";
import {
  compareWindowImages,
  controlRegion,
  imagePoint,
  imageRegion,
  prepareChangedWindowImage,
  prepareWindowImage,
  sameVisualTarget,
  type ImageReference,
} from "./windowImage.ts";

type Invoke = (
  request: ComputerRequest,
  signal?: AbortSignal,
) => Effect.Effect<RuntimeSuccess, ComputerUseError>;

/** A controller lookup can outlive a stop, grant replacement or provider restart. */
export interface DesktopTaskProbe {
  readonly newTask: symbol;
  readonly phase: "begin" | "check" | "activate";
}

type Observation = {
  snapshot: RuntimeSnapshot;
  maxNodes: number;
  presented?: boolean;
  visible?: Set<number>;
  subtree?: boolean;
  capture?: symbol;
  image?: ImageReference;
};

export interface NativeResult extends RuntimeSuccess {
  readonly textPage?: TextPage;
  readonly selectionId?: string;
  /** Only the action which consumed this observation sees it. It never leaves the service. */
  readonly before?: Observation;
  /** Control indexes from the exact read that satisfied the postcondition. */
  readonly verifiedIndexes?: ReadonlySet<number>;
}

type Grant = {
  view: NativeWindowGrant;
  capabilities?: NativeComputerState["capabilities"];
  controller: AbortController;
  activity?: NativeComputerState["activity"];
  continuationId?: string;
  observation?: Observation;
  /** A private field read never publishes an actionable observation. */
  selection?: { readonly id: string; readonly targetHash: string; readonly fieldHash: string };
  lastAction?: NativeComputerState["lastAction"];
  handoff?: {
    baseline?: HandoffObservation;
    returned?: ReturnType<typeof describeHandoff>;
    meaning?: string;
  };
};

type WindowWait = {
  readonly action: { readonly operation: "snapshot"; readonly state: "verifying" };
  started: boolean;
};

type HandoffObservation = {
  stateHash: string;
  truncated: boolean;
  layoutHash: string | undefined;
  controlHashes: ReadonlyMap<string, string>;
  maxNodes: number;
};

const fail = (code: string, message: string) => new ComputerUseError({ code, message });
const isRefusal = Schema.is(NativeComputerRefusal);
const refusalHint = (code: string | undefined) => (isRefusal(code) ? { reason: code } : {});
const paused = (dispatched = false) =>
  fail(
    "user_turn",
    dispatched
      ? "The user has control or window access changed. Input may already have landed. Do not repeat it. After control returns, observe the current state."
      : "The user has control or window access changed. Wait for control to return, then take a fresh snapshot.",
  );
// Keep the recovery advice narrow even after a private cursor has expired.
const selectionPrefix = "selection:";
const stale = (id?: string) =>
  fail(
    "stale_observation",
    id?.startsWith(selectionPrefix)
      ? "A selection ID can only page that selection with computer_read_text and selectionOnly=true. Do not read the rest of the window."
      : "Take a fresh computer_snapshot of the attached window before acting.",
  );
const readOnly = () =>
  fail(
    "read_only",
    "This window is read-only. You can inspect it and view inline images. Input and saving screenshots are blocked. Do not use another controller. Only the user can grant control.",
  );

// Desktop diagnostics may contain document text. A picker request must
// never suggest inspecting the whole window when selection review fails.
function reviewFailure(error: ComputerUseError) {
  switch (error.code) {
    case "user_turn":
      return fail(error.code, "Access changed. Choose the window again.");
    case "window_busy":
      return fail(error.code, "This window is already attached to a thread.");
    case "window_stale":
    case "stale_observation":
    case "focus_changed":
      return fail(error.code, "The window or selection changed. Select the text again.");
    case "sensitive_field":
    case "app_blocked":
      return fail(error.code, "Protected text cannot be shared.");
    case "selection_too_long":
      return fail(error.code, "Select a shorter passage of up to 10,000 UTF-16 units.");
    case "permission_denied":
      return fail(error.code, "The app denied access to the selection.");
    default:
      return fail(
        "selection_unavailable",
        "Tabs couldn’t verify a selection. Select text in one supported field and try again.",
      );
  }
}

const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

function windowStateHash(snapshot: RuntimeSnapshot) {
  return hashText(
    JSON.stringify([snapshot.treeText, snapshot.elements, snapshot.focusedElementIndex]),
  );
}

// Retain fingerprints of the rendered controls. The fresh snapshot is the only
// source of control labels and values that the agent sees during handoff.
function controlHashes(snapshot: RuntimeSnapshot) {
  const fingerprints = new Map<string, { index: number; hash: string }>();
  const ambiguous = new Set<string>();
  for (const { index, lines } of parseComputerTreeText(snapshot.treeText).elements) {
    const token = snapshot.elements?.[index - 1];
    if (!token) continue;
    const key = hashText(token);
    if (fingerprints.has(key)) ambiguous.add(key);
    const [first, ...rest] = lines;
    const hash = hashText([first?.replace(/^\s*\d+ /u, ""), ...rest].join("\n"));
    fingerprints.set(key, { index, hash });
  }
  for (const key of ambiguous) fingerprints.delete(key);
  return fingerprints;
}

function describeHandoff(baseline: HandoffObservation | undefined, snapshot: RuntimeSnapshot) {
  if (!baseline || baseline.truncated || snapshot.truncated) {
    return {
      stateHash: undefined,
      message: baseline
        ? "The handoff view was incomplete. Inspect the current window before acting."
        : "No starting observation was available for the user handoff.",
      changedControls: [],
    };
  }
  const stateHash = windowStateHash(snapshot);
  const layoutHash = windowLayoutHash(snapshot);
  const layout = baseline.layoutHash && layoutHash && baseline.layoutHash !== layoutHash;
  const changed = stateHash !== baseline.stateHash;
  const message = layout
    ? "The accessible layout changed while the user had control."
    : changed
      ? "The observable window state changed while the user had control."
      : "The last accessibility observation and the current one match.";
  return {
    stateHash,
    message,
    changedControls: changed
      ? [...controlHashes(snapshot)]
          .filter(([key, { hash }]) => baseline.controlHashes.get(key) !== hash)
          .map(([, { index }]) => index)
      : [],
  };
}

function windowLayoutHash(snapshot: RuntimeSnapshot) {
  return snapshot.elements && hashText(JSON.stringify(snapshot.elements));
}

function referencedIndexes(request: ComputerRequest): number[] {
  const targets: Target[] =
    request.op === "drag"
      ? [request.from, request.to]
      : "target" in request
        ? [request.target]
        : [];
  return [
    ...targets.flatMap((target) => (target.kind === "element" ? [target.index] : [])),
    ...("elementIndex" in request && request.elementIndex !== undefined
      ? [request.elementIndex]
      : []),
    ...(request.op === "snapshot" && request.rootElementIndex !== undefined
      ? [request.rootElementIndex]
      : []),
  ];
}

function requiresObservation(request: ComputerRequest): boolean {
  if (request.op === "readText") return request.elementIndex !== undefined;
  if (request.op === "snapshot") return request.rootElementIndex !== undefined;
  return request.op !== "focusApp" && request.op !== "windowFrame";
}

function checkBeforeInput(snapshot: RuntimeSnapshot, expected: WaitCondition) {
  const condition = snapshot.truncated
    ? "incomplete"
    : checkWaitCondition(snapshot.treeText, expected, snapshot.window);
  if (condition === "incomplete") {
    return fail(
      "stale_observation",
      "A partial view cannot establish the starting state. No input was sent. Retry unreadable controls with a fresh snapshot, raise maxNodes for a large tree, or use an exact control for clipped text.",
    );
  }
  return condition
    ? fail(
        "invalid_argument",
        "The requested condition already holds. No input was sent. Inspect the current state before deciding whether to act.",
      )
    : undefined;
}

export class NativeWindows {
  private readonly grants = new Map<string, Grant>();
  private foregroundReviewId = randomUUID();
  private readonly pendingAttachments = new Map<
    string,
    { controller: AbortController; foreground: boolean }
  >();
  // Keep no window content. A fresh request can probe a controller without
  // clearing Stop. Only that request can activate it after provider acceptance.
  private readonly released = new Map<string, symbol | undefined>();

  constructor(
    private readonly invoke: Invoke,
    private readonly gate: Semaphore.Semaphore,
  ) {}

  private state(threadId: string): NativeComputerState {
    const grant = this.grants.get(threadId);
    const handoff = grant?.handoff;
    const incompleteView = grant?.lastAction
      ? grant.lastAction.operation === "snapshot" &&
        grant.lastAction.state === "observed" &&
        grant.observation?.snapshot.truncated
      : handoff &&
        !grant?.continuationId &&
        (grant?.view.mode === "user"
          ? !handoff.baseline || handoff.baseline.truncated
          : !handoff.returned?.stateHash);
    return {
      grant: grant?.view ?? null,
      ...(incompleteView ? { incompleteView: true } : {}),
      ...(grant?.capabilities ? { capabilities: grant.capabilities } : {}),
      ...(grant?.activity ? { activity: grant.activity } : {}),
      ...(grant?.lastAction ? { lastAction: grant.lastAction } : {}),
    };
  }

  private assertAvailable(threadId: string, window: NativeWindowChoice, foreground: boolean) {
    for (const [owner, { view }] of this.grants) {
      if (owner === threadId) continue;
      if (view.window.id === window.id)
        return fail("window_busy", "This window is already attached to another thread.");
      if (foreground && view.foreground && view.mode === "agent")
        return fail(
          "pointer_busy",
          "Another thread has physical input. Take back or revoke its access first.",
        );
    }
    return undefined;
  }

  control(
    input: NativeComputerCommand,
    authorize: Effect.Effect<void, ComputerUseError> = Effect.void,
  ): Effect.Effect<NativeComputerState, ComputerUseError> {
    const { threadId, op } = input;
    return Effect.gen({ self: this }, function* () {
      const existing = this.grants.get(threadId);
      if (op === "status") {
        const state = this.state(threadId);
        // Ordinary polling never requests a continuation. Once the agent has already
        // started work, a late reconnection must not queue the task again.
        if (
          input.returnFor &&
          existing?.continuationId &&
          existing.view.mode === "agent" &&
          !existing.lastAction &&
          !existing.observation &&
          existing.view.selector === input.returnFor.selector &&
          existing.view.takeoverId === input.returnFor.takeoverId
        )
          return { ...state, continuationId: existing.continuationId };
        return state;
      }
      if (
        (op === "take" || op === "revoke") &&
        input.selector !== undefined &&
        existing?.view.selector !== input.selector
      )
        return yield* fail("window_stale", "The attached window changed before this action.");
      if (op === "revoke") yield* this.revokeThread(threadId, "stop");
      if (op === "take") {
        this.pendingAttachments.get(threadId)?.controller.abort();
        this.pendingAttachments.delete(threadId);
        if (!existing)
          return yield* this.gate.withPermits(1)(Effect.sync(() => this.state(threadId)));
        existing.controller.abort();
        const captureBefore = existing.view.mode === "agent";
        const maxNodes = existing.observation?.maxNodes ?? DEFAULT_MAX_NODES;
        if (captureBefore) existing.handoff = {};
        delete existing.activity;
        delete existing.lastAction;
        delete existing.observation;
        delete existing.selection;
        delete existing.continuationId;
        const controller = new AbortController();
        existing.controller = controller;
        existing.view = { ...existing.view, mode: "user", takeoverId: randomUUID() };

        // Cancel input before waiting for the gate. Capture only once the packet has released it.
        return yield* this.gate.withPermits(1)(
          Effect.gen({ self: this }, function* () {
            const current = () =>
              this.grants.get(threadId) === existing && existing.controller === controller;
            if (captureBefore && current()) {
              const windowId = existing.view.window.id;
              const observed = yield* this.observeHandoff(
                windowId,
                maxNodes,
                controller.signal,
              ).pipe(
                Effect.timeout("1500 millis"),
                Effect.catch(() => Effect.succeed(undefined)),
              );
              const snapshot = observed?.snapshot;
              if (current() && snapshot?.window.key === windowId) {
                existing.handoff = {
                  baseline: {
                    truncated: snapshot.truncated,
                    layoutHash: windowLayoutHash(snapshot),
                    stateHash: windowStateHash(snapshot),
                    controlHashes: new Map(
                      [...controlHashes(snapshot)].map(([key, { hash }]) => [key, hash]),
                    ),
                    maxNodes,
                  },
                };
              }
            }
            return this.state(threadId);
          }),
        );
      }
      if (op === "revoke") {
        return yield* this.gate.withPermits(1)(Effect.sync(() => this.state(threadId)));
      }
      if (op === "reveal") {
        yield* authorize;
        return yield* this.gate.withPermits(1)(
          Effect.gen({ self: this }, function* () {
            if (
              !existing ||
              this.grants.get(threadId) !== existing ||
              existing.view.selector !== input.selector
            )
              return yield* fail(
                "window_stale",
                "This window attachment has expired. Select the window again.",
              );
            yield* this.invoke({
              op: "focusApp",
              app: { kind: "window", id: existing.view.window.id },
            });
            return this.state(threadId);
          }),
        );
      }
      if (op === "resume") {
        yield* authorize;
        return yield* this.resume(input, existing);
      }

      // Register the request before the asynchronous settings and thread
      // checks. Stop, disable and archive must invalidate even a first grant.
      // Another composer can change access before its notification arrives.
      // A stale approval must not even interrupt a newer, pending operation.
      if (op === "attach" && input.foreground) {
        // An older picker has no way to prove its approval came after Stop.
        // Never let a missing review bypass the check or cancel a newer request.
        if (!input.foregroundReviewId)
          return yield* fail(
            "background_unavailable",
            "Physical input requires a current window review. Refresh the list and choose again.",
          );
        if (
          input.foregroundReviewId !== this.foregroundReviewId ||
          !input.reviewedWindow ||
          input.replaces === undefined
        )
          return yield* fail(
            "window_stale",
            "Window access changed. Refresh the list and review physical input again.",
          );
      }
      if (
        (op === "attach" || op === "attachReadOnly") &&
        input.replaces !== undefined &&
        (input.replaces?.selector !== existing?.view.selector ||
          input.replaces?.takeoverId !== existing?.view.takeoverId ||
          existing?.view.mode === "user")
      )
        return yield* fail(
          "window_stale",
          "Window access changed. Review the window and permissions again.",
        );
      if (op === "reviewSelection" && (existing || this.pendingAttachments.has(threadId)))
        return yield* fail(
          "window_busy",
          "End the current window access before sharing a selection.",
        );
      const pending = new AbortController();
      if (op !== "list") {
        this.pendingAttachments.get(threadId)?.controller.abort();
        this.pendingAttachments.set(threadId, {
          controller: pending,
          foreground: op === "attach" && input.foreground,
        });
      }
      // Capture this before listing. The keyboard shortcut can arrive during discovery.
      const foregroundReviewId = this.foregroundReviewId;
      const listOrAttach = this.gate.withPermits(1)(
        Effect.gen({ self: this }, function* () {
          if (op !== "list" && this.pendingAttachments.get(threadId)?.controller !== pending)
            return yield* paused();
          const listed = yield* this.invoke({ op: "listWindows" }, pending.signal);
          const windows = listed.windows ?? [];
          const capabilities = listed.permissions?.capabilities;
          if (existing && capabilities) existing.capabilities = capabilities;
          if (op === "list")
            return {
              ...this.state(threadId),
              windows,
              ...(capabilities?.foregroundInput ? { foregroundReviewId } : {}),
              ...(capabilities ? { capabilities } : {}),
            };
          if (
            this.pendingAttachments.get(threadId)?.controller !== pending ||
            this.grants.get(threadId) !== existing ||
            existing?.view.mode === "user"
          )
            return yield* paused();
          const windowId = op === "attach" ? input.windowId : input.reviewedWindow.id;
          const foreground = op === "attach" && input.foreground;
          const window = windows.find(({ id }) => id === windowId);
          const reviewed = input.reviewedWindow;
          if (!window || (reviewed && !Equal.equals(reviewed, window)))
            return yield* fail(
              "window_stale",
              "This window closed or changed since you selected it. Refresh the list and choose again.",
            );
          if (foreground && !capabilities?.foregroundInput)
            return yield* fail(
              "background_unavailable",
              "Physical input is unavailable in this desktop session.",
            );
          const error = this.assertAvailable(threadId, window, foreground);
          if (error) return yield* error;
          if (op === "reviewSelection") {
            // No grant, provider route, cursor or observation is created.
            // Approval adds a static copy of this exact preview to the draft.
            const { fieldText } = yield* this.inspectSelection(window.id, pending.signal, {
              start: 0,
              maxCharacters: MAX_TEXT_PAGE,
              reviewedWindow: window,
            });
            if (pending.signal.aborted) return yield* paused();
            return { grant: null, selectionPreview: { windowId, text: fieldText.selectedText } };
          }
          existing?.controller.abort();
          this.released.delete(threadId);
          this.grants.set(threadId, {
            capabilities,
            view: {
              window,
              selector: `window:${randomUUID()}`,
              foreground,
              ...(op === "attachReadOnly" ? { readOnly: true as const } : {}),
              mode: "agent",
            },
            controller: new AbortController(),
          });
          return this.state(threadId);
        }),
      );
      return yield* authorize.pipe(
        Effect.andThen(
          op === "reviewSelection"
            ? listOrAttach.pipe(
                Effect.mapError((error) =>
                  reviewFailure(pending.signal.aborted ? paused() : error),
                ),
              )
            : listOrAttach,
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (this.pendingAttachments.get(threadId)?.controller === pending)
              this.pendingAttachments.delete(threadId);
          }),
        ),
      );
    });
  }

  private observeHandoff(windowId: string, maxNodes: number, signal: AbortSignal) {
    return this.invoke(
      {
        op: "snapshot",
        app: { kind: "window", id: windowId },
        maxNodes,
        native: { foreground: false },
      },
      signal,
    );
  }

  private resume(input: Extract<NativeComputerCommand, { op: "resume" }>, grant?: Grant) {
    const { threadId, selector, takeoverId } = input;
    const staleHandoff = () =>
      fail("window_stale", "The attached window or its control changed before control returned.");
    // Older senders can omit these fields. A thread ID alone must never
    // end a newer takeover or bypass verification while input drains.
    if (!grant || !selector || !takeoverId) return Effect.fail(staleHandoff());
    const matchesGeneration = () =>
      this.grants.get(threadId) === grant &&
      grant.view.selector === selector &&
      grant.view.takeoverId === takeoverId;
    const matchesTakeover = () => matchesGeneration() && grant.view.mode === "user";
    const resume = Effect.gen({ self: this }, function* () {
      if (!matchesGeneration()) return yield* staleHandoff();
      if (grant.view.mode === "agent") {
        const { continuationId } = grant;
        return { ...this.state(threadId), ...(continuationId ? { continuationId } : {}) };
      }

      const meaning = input.meaning?.trim();
      const baseline = grant.handoff?.baseline;
      const windowId = grant.view.window.id;
      const { snapshot } = yield* this.observeHandoff(
        windowId,
        baseline?.maxNodes ?? DEFAULT_MAX_NODES,
        grant.controller.signal,
      ).pipe(
        Effect.mapError((error) =>
          matchesTakeover()
            ? fail(
                error.code,
                error.code === "permission_denied"
                  ? "Check Tabs accessibility permissions, then choose Return to agent again."
                  : "Could not verify the attached window. Make sure it’s visible, then choose Return to agent again.",
              )
            : staleHandoff(),
        ),
      );
      if (!matchesTakeover() || snapshot?.window.key !== windowId) return yield* staleHandoff();
      const returned = describeHandoff(baseline, snapshot);
      const continuationId =
        (baseline && returned.stateHash && baseline.stateHash !== returned.stateHash) || meaning
          ? randomUUID()
          : undefined;

      const error = this.assertAvailable(threadId, grant.view.window, grant.view.foreground);
      if (error) return yield* error;
      grant.handoff = { ...(meaning ? { meaning } : {}), returned };
      // Only a new agent snapshot may authorize actions after the handoff.
      grant.controller.abort();
      grant.controller = new AbortController();
      grant.view = { ...grant.view, mode: "agent" };
      if (continuationId) grant.continuationId = continuationId;
      return { ...this.state(threadId), ...(continuationId ? { continuationId } : {}) };
    });
    return this.gate.withPermits(1)(resume);
  }

  windowAccess(threadId: string, probe?: DesktopTaskProbe) {
    const grant = this.grants.get(threadId);
    if (grant) return grant.view.mode === "user" ? "paused" : "tabs";
    if (this.pendingAttachments.has(threadId)) return "paused";
    if (!this.released.has(threadId)) return undefined;
    if (!probe) return "released";
    if (probe.phase === "begin") this.released.set(threadId, probe.newTask);
    else if (this.released.get(threadId) !== probe.newTask) return "released";
    if (probe.phase === "activate") this.released.delete(threadId);
    return undefined;
  }

  revokeThread(threadId: string, reason: "stop" | "archive" = "archive") {
    return Effect.sync(() => {
      if (reason === "archive") this.released.delete(threadId);
      else if (
        this.grants.has(threadId) ||
        this.pendingAttachments.has(threadId) ||
        this.released.has(threadId)
      )
        this.released.set(threadId, undefined);
      this.pendingAttachments.get(threadId)?.controller.abort();
      this.pendingAttachments.delete(threadId);
      this.grants.get(threadId)?.controller.abort();
      this.grants.delete(threadId);
    });
  }

  revokeAll(scope: "all" | "physical" = "all") {
    return Effect.sync(() => {
      this.foregroundReviewId = randomUUID();
      let withdrawn = false;
      if (scope === "all") {
        for (const threadId of this.released.keys()) this.released.set(threadId, undefined);
      }
      // The global shortcut can arrive before an approval finishes, during a
      // handoff, or while a drag owns the gate. Interrupt before waiting for
      // any native work. Preserve unrelated inspection and background grants.
      for (const [threadId, pending] of this.pendingAttachments) {
        if (scope === "physical" && !pending.foreground) continue;
        withdrawn = true;
        pending.controller.abort();
        this.pendingAttachments.delete(threadId);
        if (!this.grants.has(threadId)) this.released.set(threadId, undefined);
      }
      for (const [threadId, grant] of this.grants) {
        if (scope === "physical" && !grant.view.foreground) continue;
        withdrawn = true;
        this.released.set(threadId, undefined);
        grant.controller.abort();
        this.grants.delete(threadId);
      }
      return withdrawn;
    });
  }

  signal(threadId: string) {
    return this.grants.get(threadId)?.controller.signal;
  }

  get(threadId: string) {
    return this.grants.get(threadId)?.view;
  }

  /** The note may narrow what the user wants to share. Let the agent see it
   * before asking for a snapshot, without copying it into toolbar status. */
  agentGrant(threadId: string) {
    const grant = this.grants.get(threadId);
    const note = grant?.handoff?.meaning;
    return grant?.view.mode === "agent" && grant.continuationId && note
      ? { ...grant.view, userDemonstration: note }
      : grant?.view;
  }

  /** A return can wake an idle thread only until the agent first uses the window. */
  hasPendingReturn(threadId: string, receipt: string) {
    const grant = this.grants.get(threadId);
    return (
      grant?.view.mode === "agent" &&
      grant.continuationId === receipt &&
      !grant.lastAction &&
      !grant.observation
    );
  }

  /** A partial view only authorizes references it actually showed. Pages can be combined. */
  markPresented(threadId: string, observationId: string, indexes?: readonly number[]) {
    const current = this.grants.get(threadId)?.observation;
    if (current?.snapshot.id !== observationId || current.presented) return;
    if (indexes || current.subtree) {
      const visible = (current.visible ??= new Set<number>());
      const shown =
        indexes ??
        parseComputerTreeText(current.snapshot.treeText).elements.map(({ index }) => index);
      for (const index of shown) visible.add(index);
    } else {
      current.presented = true;
      delete current.visible;
    }
  }

  /** Reuse the exact observation for a page. Never re-enumerate and reuse its old indexes. */
  cached(app: AttachedAppSelector, threadId: string, observationId: string | undefined) {
    return this.gate.withPermits(1)(
      Effect.suspend(() => {
        const grant = this.grants.get(threadId);
        if (!grant || grant.view.selector !== app.selector)
          return Effect.fail(stale(observationId));
        if (grant.view.mode !== "agent") return Effect.fail(paused());
        const observed = grant.observation;
        if (!observed || observed.snapshot.id !== observationId)
          return Effect.fail(stale(observationId));
        return Effect.succeed(observed.snapshot);
      }),
    );
  }

  /** Keep a delayed outcome distinct from a completed no-op. On interruption the
   * input already happened. Only settle this check if it still owns the status. */
  beginVerification(threadId: string, snapshot: RuntimeSnapshot) {
    return Effect.acquireRelease(
      Effect.sync(() => {
        const grant = this.grants.get(threadId);
        if (!grant?.lastAction || grant.observation?.snapshot !== snapshot) return;
        const pending = { operation: grant.lastAction.operation, state: "verifying" } as const;
        grant.lastAction = pending;
        return () => {
          if (grant.lastAction === pending)
            grant.lastAction = { operation: pending.operation, state: "unverified" };
        };
      }),
      (settle) => Effect.sync(() => settle?.()),
    ).pipe(Effect.asVoid);
  }

  recordVerification(
    threadId: string,
    snapshot: RuntimeSnapshot,
    state: "verified" | "unchanged" | "unverified",
  ) {
    const grant = this.grants.get(threadId);
    if (
      !grant?.lastAction ||
      grant.observation?.snapshot !== snapshot ||
      grant.lastAction.operation === "snapshot" ||
      grant.lastAction.operation === "readText" ||
      grant.lastAction.operation === "screenshot"
    )
      return;
    grant.lastAction = { ...grant.lastAction, state };
  }

  waitForCondition(
    app: AttachedAppSelector,
    threadId: string,
    condition: WaitCondition,
    timeoutMs: number,
  ) {
    return Effect.suspend(() => {
      // A temporarily missing window has no observation ID to guard the next sample.
      // Track the same pending action from the first gated read through settlement.
      const wait: WindowWait = {
        action: { operation: "snapshot", state: "verifying" },
        started: false,
      };
      return observeUntil(
        (previous) =>
          this.run({ op: "snapshot", app, maxNodes: 600 }, threadId, previous?.id, false, {
            followUp: !!previous,
            wait,
          }).pipe(Effect.map((response) => response.snapshot)),
        condition,
        timeoutMs,
        this.signal(threadId),
      ).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            const grant = this.grants.get(threadId);
            if (grant?.lastAction !== wait.action) return;
            grant.lastAction = {
              operation: "snapshot",
              ...refusalHint(Option.getOrUndefined(Exit.findErrorOption(exit))?.code),
              state:
                Exit.isSuccess(exit) && exit.value.matched
                  ? "verified"
                  : Exit.isFailure(exit) && Exit.hasFails(exit)
                    ? "failed"
                    : "unverified",
            };
          }),
        ),
      );
    });
  }

  capture(
    app: AttachedAppSelector,
    threadId: string,
    observationId: string | undefined,
    options: {
      readonly region?: NativeWindowFrame;
      readonly imageId?: string;
      readonly elementIndex?: number;
      readonly previous?: ImageReference;
      readonly waitForChange?: {
        readonly imageId: string;
        readonly timeoutMs: number;
        readonly stable?: boolean;
      };
      readonly save?: boolean;
      readonly followUp?: boolean;
    },
  ) {
    return Effect.suspend(() => {
      const capture = Symbol();
      const wait = options.waitForChange;
      const grant = this.grants.get(threadId);
      if (options.save && grant?.view.selector === app.selector && grant.view.readOnly)
        return Effect.fail(readOnly());
      // A zoom or standalone wait consumes the current clickable image.
      // After input only the private starting image can be compared.
      const sourceId = wait?.imageId ?? options.imageId;
      const source =
        sourceId === undefined
          ? undefined
          : options.followUp
            ? options.previous
            : grant?.observation?.image;
      if (
        sourceId !== undefined &&
        (!source ||
          source.imageId !== sourceId ||
          grant?.view.selector !== app.selector ||
          grant.observation?.snapshot.id !== observationId)
      )
        return Effect.fail(stale(observationId));
      const baseline = wait ? source : undefined;
      const zoom =
        options.imageId !== undefined && source && options.region
          ? imageRegion(source, options.region)
          : undefined;
      if (options.imageId !== undefined && (!zoom || options.elementIndex !== undefined || wait))
        return Effect.fail(
          fail(
            "invalid_argument",
            "With imageId pass one region inside the last PNG in pixels. Omit elementIndex.",
          ),
        );
      const previous = baseline ?? options.previous;
      // A read-only wait keeps its original control. After input the new observation
      // can have entirely different indexes, so only the rectangle carries forward.
      const elementIndex = options.followUp
        ? undefined
        : (source?.control?.index ?? options.elementIndex);
      if (
        elementIndex !== undefined &&
        (!Number.isSafeInteger(elementIndex) || elementIndex < 1 || (options.region && !zoom))
      )
        return Effect.fail(
          fail(
            "invalid_argument",
            "Pass one positive elementIndex or a window-local region, never both.",
          ),
        );
      let compared = false;
      const confirmation = wait?.stable
        ? { candidate: [] as readonly string[], sawChange: false }
        : undefined;
      const sample = withWindowCapture(
        (path) =>
          this.run(
            {
              op: "screenshot",
              app,
              path,
              ...(elementIndex !== undefined ? { elementIndex, maxNodes: DEFAULT_MAX_NODES } : {}),
            },
            threadId,
            observationId,
            false,
            {
              followUp: options.followUp,
              ...(source && !options.followUp ? { captureSource: source, watching: !!wait } : {}),
              capture,
            },
          ),
        (bytes, path, result) =>
          Effect.gen({ self: this }, function* () {
            const grant = this.grants.get(threadId);
            const observed = grant?.observation;
            if (
              !grant ||
              !observed ||
              grant.view.selector !== app.selector ||
              observed.snapshot.id !== observationId ||
              observed.capture !== capture
            ) {
              return yield* stale();
            }
            const signal = grant.controller.signal;
            const frame = observed.snapshot.window.frame;
            const bounds =
              elementIndex === undefined
                ? undefined
                : controlRegion(frame, result.action?.controlFrame);
            if (
              elementIndex !== undefined &&
              (!bounds || (source?.control && !Equal.equals(bounds, source.control.region)))
            )
              return yield* fail(
                "stale_observation",
                "The control has no confirmed visible bounds. Take a fresh snapshot before requesting a close-up.",
              );
            if (zoom && source) {
              const size = pngDimensions(bytes);
              if (size?.width !== source.sourceWidth || size.height !== source.sourceHeight)
                return yield* fail(
                  "stale_observation",
                  "The image size changed. Take a fresh screenshot before zooming.",
                );
            }
            const region = zoom ?? bounds ?? options.region;
            const prepared = yield* Effect.tryPromise({
              try: (cancel) => {
                const abort = AbortSignal.any([signal, cancel]);
                return baseline
                  ? prepareChangedWindowImage(bytes, baseline, abort, confirmation)
                  : prepareWindowImage(bytes, frame, region, abort);
              },
              catch: () =>
                signal.aborted
                  ? paused()
                  : fail(
                      "screenshot_failed",
                      "Could not prepare the image. Check the window size and requested region.",
                    ),
            });
            if (signal.aborted) return yield* paused();
            if (!prepared) {
              if (grant.observation !== observed || observed.capture !== capture)
                return yield* stale();
              compared = true;
              return undefined;
            }
            const { reference, image } = prepared;
            if (options.save) {
              // Even the file a caller saves must contain only the region they requested.
              yield* saveWindowImage(path, image.data);
            }
            if (
              this.grants.get(threadId) !== grant ||
              grant.observation !== observed ||
              grant.view.mode !== "agent" ||
              observed.capture !== capture
            ) {
              return yield* stale();
            }
            observed.image =
              elementIndex !== undefined && bounds
                ? { ...reference, control: { index: elementIndex, region: bounds } }
                : reference;
            const changes = previous && compareWindowImages(previous, reference);
            return {
              ...(options.save ? { path } : {}),
              observationId: observed.snapshot.id,
              width: image.width,
              height: image.height,
              screenshot: changes ? { ...image, changes } : image,
              note: grant.view.readOnly
                ? "This window is read-only. Use this observationId and screenshot.imageId to zoom or watch for changes."
                : grant.view.foreground
                  ? "For pixel input pass this observationId and screenshot.imageId with coordinates in this PNG. Without imageId use window-local units."
                  : "Only accessibility input is allowed. Use this observationId and screenshot.imageId to zoom or watch for changes.",
            };
          }),
        options.save,
      );
      const read =
        wait && grant
          ? observeImageChange(sample, wait.timeoutMs, grant.controller.signal)
          : sample.pipe(
              Effect.flatMap((result) => (result ? Effect.succeed(result) : Effect.fail(stale()))),
            );
      return read.pipe(
        Effect.mapError((error) =>
          error.code === "wait_timeout" && confirmation?.sawChange
            ? fail(
                "wait_timeout",
                "The screenshot region changed but did not settle. Check a fresh snapshot or a smaller crop. Do not repeat input.",
              )
            : error,
        ),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            const current = this.grants.get(threadId);
            if (current?.observation?.capture !== capture) return;
            delete current.observation.capture;
            const code = Option.getOrUndefined(Exit.findErrorOption(exit))?.code;
            if (!options.followUp)
              current.lastAction = {
                operation: "screenshot",
                ...refusalHint(code),
                state: Exit.isSuccess(exit)
                  ? "observed"
                  : code === "wait_timeout"
                    ? compared && !confirmation?.sawChange
                      ? "unchanged"
                      : "unverified"
                    : "failed",
              };
          }),
        ),
      );
    });
  }

  /** Inspect the focused selection without returning a snapshot or the rest of the field.
   * Both reads run under the same gate. Retain only a fingerprint for page continuity. */
  private readSelection(
    grant: Grant,
    request: Extract<AppComputerRequest, { op: "readText" }>,
    selectionId: string | undefined,
    signal: AbortSignal,
  ): Effect.Effect<NativeResult, ComputerUseError> {
    return Effect.gen({ self: this }, function* () {
      const previous = grant.selection;
      const changed = () =>
        fail("stale_observation", "The selected text changed. No text was returned.");
      if (!request.selectionOnly)
        return yield* fail("invalid_argument", "A whole field requires an observed elementIndex.");
      if (
        selectionId !== undefined ? !previous || previous.id !== selectionId : request.start !== 0
      )
        return yield* changed();
      // A rejected read must not leave a cursor that can come back to life
      // when the user restores an old selection.
      delete grant.selection;
      const { targetHash, page, fieldText } = yield* this.inspectSelection(
        grant.view.window.id,
        signal,
        {
          start: request.start,
          maxCharacters: request.maxCharacters,
          ...(selectionId && previous ? { expectedTarget: previous.targetHash } : {}),
        },
      );
      // A bridge can reuse a control ID after changing its text or range.
      // PowerShell may serialize the same properties in a different order.
      const { selectedText, selection, fieldLength } = fieldText;
      const fieldHash = hashText(
        JSON.stringify([selectedText, selection.start, selection.end, fieldLength]),
      );
      if (selectionId !== undefined && previous?.fieldHash !== fieldHash) return yield* changed();
      const id = selectionId ?? selectionPrefix + randomUUID();
      grant.selection = { id, targetHash, fieldHash };
      return { ok: true as const, textPage: page, selectionId: id };
    });
  }

  /** Called with the desktop gate held for the whole discovery and field read. */
  private inspectSelection(
    windowId: string,
    signal: AbortSignal,
    options: {
      start: number;
      maxCharacters: number;
      expectedTarget?: string;
      reviewedWindow?: NativeWindowChoice;
    },
  ) {
    return Effect.gen({ self: this }, function* () {
      const app = { kind: "window" as const, id: windowId };
      // Discovery must be complete, including when the editor is past the default first page.
      const maxNodes = MAX_MAX_NODES;
      const reviewed = options.reviewedWindow;
      const discovery: NativeActionGuard = {
        foreground: false,
        selectionScope: reviewed ? "review" : "focused",
      };
      const { snapshot } = yield* this.invoke(
        { op: "snapshot", app, maxNodes, native: discovery },
        signal,
      );
      if (signal.aborted) return yield* paused();
      if (!snapshot || snapshot.window.key !== app.id)
        return yield* fail("window_stale", "The attached window could not be verified.");
      if (
        reviewed &&
        (snapshot.app.pid !== reviewed.pid ||
          snapshot.window.title !== reviewed.title ||
          !Equal.equals(snapshot.window.frame, reviewed.frame))
      )
        return yield* fail("window_stale", "The chosen window changed during the read.");
      const index = snapshot.selectionElementIndex;
      const references = snapshot.elements ?? [];
      const token = index ? references[index - 1] : undefined;
      // macOS can mark both the AXWindow and its focused child. The root
      // window is never a text field. Keep all competing children ambiguous.
      const { elements, footer } = parseComputerTreeText(snapshot.treeText);
      const root = elements[0];
      const windowRoot =
        root?.index === 1 && root.depth === 0 && readControl(root).role.split("/")[0] === "window";
      const focused = elements.filter(
        (element) =>
          !(windowRoot && element === root) && readControl(element).states.has("focused"),
      );
      // Switching to Tabs can clear the editor's keyboard focus without
      // collapsing the highlight. Only a local, user-reviewed copy may use
      // that range. A competing focus claim always blocks the read.
      const inactive =
        reviewed &&
        focused.length === 0 &&
        (snapshot.focusedElementIndex === null ||
          (windowRoot && snapshot.focusedElementIndex === 1));
      if (
        snapshot.truncated ||
        hasIncompleteTree(footer) ||
        snapshot.elementCount !== elements.length ||
        !index ||
        !Number.isSafeInteger(index) ||
        index < 1 ||
        typeof token !== "string" ||
        !token ||
        elements[index - 1]?.index !== index ||
        (windowRoot && index === 1) ||
        references.length !== elements.length ||
        references.some((reference, i) => i !== index - 1 && reference !== null) ||
        (!inactive &&
          (focused.length !== 1 ||
            focused[0]?.index !== index ||
            snapshot.focusedElementIndex !== index))
      )
        return yield* fail(
          "unsupported_capability",
          "The app did not identify a single focused field. No text was returned. Ask the user to select the text in the attached window.",
        );
      const native: NativeActionGuard = {
        ...discovery,
        frame: snapshot.window.frame,
        title: snapshot.window.title,
        ...(snapshot.display !== undefined ? { display: snapshot.display } : {}),
        ...(snapshot.scale !== undefined ? { scale: snapshot.scale } : {}),
        elements: { [index]: token },
        ...(inactive ? {} : { focused: token }),
      };
      const targetHash = hashText(JSON.stringify(native));
      if (options.expectedTarget !== undefined && options.expectedTarget !== targetHash)
        return yield* fail("stale_observation", "The selected field changed during the read.");
      const request = {
        op: "readText",
        app,
        elementIndex: index,
        maxNodes,
        native,
        selectionOnly: true,
        start: options.start,
        maxCharacters: options.maxCharacters,
      } as const;
      const { fieldText } = yield* this.invoke(request, signal);
      if (signal.aborted) return yield* paused();
      const page = fieldTextPage(fieldText, request);
      if (page instanceof ComputerUseError) return yield* page;
      if (!fieldText || !("selectedText" in fieldText))
        return yield* fail("unsupported_capability", "No selection was returned.");
      return { targetHash, page, fieldText };
    });
  }

  run(
    request: AppComputerRequest & { app: AttachedAppSelector },
    threadId: string,
    observationId?: string,
    reportHandoff = false,
    options?: {
      imageId?: string | undefined;
      followUp?: boolean | undefined;
      capture?: symbol;
      captureSource?: ImageReference;
      watching?: boolean;
      expect?: WaitCondition;
      expectImageChange?: boolean;
      wait?: WindowWait;
    },
  ): Effect.Effect<NativeResult, ComputerUseError> {
    return Effect.gen({ self: this }, function* () {
      const grant = this.grants.get(threadId);
      if (!grant || grant.view.selector !== request.app.selector)
        return yield* fail(
          "window_grant_required",
          "Attach this window in the thread’s Desktop window menu and use its selector from computer_list_apps.",
        );
      if (grant.view.mode === "user") return yield* paused();
      // New actions must remain unavailable to inspection grants by default.
      // Only the managed capture path can choose a temporary image destination.
      const mutates =
        request.op !== "snapshot" &&
        request.op !== "readText" &&
        request.op !== "screenshot" &&
        request.op !== "windowFrame";
      if (grant.view.readOnly && (mutates || (request.op === "screenshot" && !options?.capture)))
        return yield* readOnly();
      const signal = grant.controller.signal;
      return yield* this.gate.withPermits(1)(
        Effect.gen({ self: this }, function* () {
          if (signal.aborted) return yield* paused();
          if (options?.wait?.started && grant.lastAction !== options.wait.action)
            return yield* stale();
          const before = grant.observation;
          const observation = before?.snapshot;
          const indexes = referencedIndexes(request);
          const needed = requiresObservation(request);
          // A caller can omit the ID for a fresh read. Never silently turn
          // a selection cursor or an expired ID into a wider window read.
          const scopedSnapshot = request.op === "snapshot" && observationId !== undefined;
          if (
            (needed || scopedSnapshot || options?.followUp) &&
            (!observation || observation.id !== observationId)
          )
            return yield* stale(observationId);
          if (options?.expect) {
            if (!observation || before?.subtree)
              return yield* fail(
                "stale_observation",
                "Verify the starting state with a full window snapshot. No input was sent.",
              );
            const refusal = checkBeforeInput(observation, options.expect);
            if (refusal) return yield* refusal;
          }
          if (request.op === "screenshot" && before && options?.capture) {
            // Only the first sample consumes the image. Later samples must still
            // own this capture. Another screenshot or snapshot ends the wait.
            if (
              options.captureSource &&
              before.image !== options.captureSource &&
              before.capture !== options.capture
            )
              return yield* stale();
            // A failed or slower earlier capture can never restore an old clickable image.
            delete before.image;
            before.capture = options.capture;
          }
          const foreground = "foreground" in request && request.foreground === true;
          if (foreground && !grant.view.foreground)
            return yield* fail(
              "foreground_denied",
              "The user granted accessibility control only. Ask them to allow physical input in the Desktop window menu.",
            );
          if (request.op === "focusApp")
            return yield* fail(
              "foreground_denied",
              "Ask the user to bring the attached window to the front.",
            );
          const image = options?.imageId === undefined ? undefined : before?.image;
          if (options?.imageId !== undefined && (!image || image.imageId !== options.imageId)) {
            return yield* fail(
              "stale_observation",
              "Use the latest screenshot.imageId for this observation or take a new snapshot with includeImage=true.",
            );
          }
          const imagePoints: Extract<Target, { kind: "point" }>[] = [];
          let dispatch: AppComputerRequest = request;
          if (image) {
            if (!foreground)
              return yield* fail(
                "foreground_denied",
                "Image coordinates require approved foreground input.",
              );
            const map = (target: Target) => {
              if (target.kind === "element") return target;
              imagePoints.push(target);
              return imagePoint(image, target);
            };
            if (request.op === "drag") {
              const from = map(request.from);
              const to = map(request.to);
              if (!from || !to)
                return yield* fail(
                  "invalid_argument",
                  "Drag coordinates must be inside the image.",
                );
              dispatch = { ...request, from, to };
            } else if ("target" in request) {
              const target = map(request.target);
              if (!target)
                return yield* fail("invalid_argument", "Coordinates must be inside the image.");
              dispatch = { ...request, target };
            }
            if (!imagePoints.length)
              return yield* fail("invalid_argument", "Only pass imageId with image coordinates.");
          }
          if (image?.control) indexes.push(image.control.index);
          const elements: Record<string, string> = {};
          const observedElements = observation?.elements ?? [];
          for (const index of indexes) {
            if (before?.visible && !before.visible.has(index))
              return yield* fail(
                "stale_observation",
                "This element was outside the returned view. Read its page or query the control before acting.",
              );
            const token = observedElements[index - 1];
            if (!token || observedElements.indexOf(token) !== observedElements.lastIndexOf(token))
              return yield* fail(
                "stale_observation",
                "This element has no unique native reference. Take a fresh snapshot or use a supported point action.",
              );
            elements[index] = token;
          }
          const usesFocus =
            request.op === "key" || (request.op === "type" && request.elementIndex === undefined);
          const focusedIndex = observation?.focusedElementIndex;
          const focused =
            usesFocus && focusedIndex ? observedElements[focusedIndex - 1] : undefined;
          if (usesFocus) {
            const hidden = focusedIndex && before?.visible && !before.visible.has(focusedIndex);
            // A subtree can carry full-window references, but only the rendered branch
            // is available for paging. Never suggest a page that cannot reveal focus.
            const outsideSubtree =
              hidden &&
              before?.subtree &&
              !parseComputerTreeText(before.snapshot.treeText).elements.some(
                ({ index }) => index === focusedIndex,
              );
            if (!focusedIndex || outsideSubtree)
              return yield* fail(
                "stale_observation",
                "No focused control was found in this view. No input was sent. Take a fresh computer_snapshot of the full window without filters or rootElementIndex. Raise maxNodes if the tree was incomplete.",
              );
            if (
              !focused ||
              observedElements.indexOf(focused) !== observedElements.lastIndexOf(focused)
            )
              return yield* fail(
                "stale_observation",
                "The focused control has no unique native reference. No input was sent. Take a fresh computer_snapshot and confirm focus before continuing.",
              );
            if (hidden)
              return yield* fail(
                "stale_observation",
                `The focused control was omitted. No input was sent. Call computer_snapshot with the same app and observationId. Set startElementIndex=${focusedIndex} without filters or rootElementIndex. Check the focused control before continuing.`,
              );
          }
          const guard: NativeActionGuard = {
            foreground,
            ...(needed && observation
              ? {
                  frame: observation.window.frame,
                  title: observation.window.title,
                  ...(observation.display === undefined ? {} : { display: observation.display }),
                  ...(observation.scale === undefined ? {} : { scale: observation.scale }),
                }
              : {}),
            ...(indexes.length > 0 ? { elements } : {}),
            ...(image?.control ? { imageElementIndex: image.control.index } : {}),
            ...(focused ? { focused } : {}),
          };
          // Preserve a larger observed tree across a subtree, mutation or wait. Otherwise
          // the default limit can drop the very control the agent just operated on.
          if (
            before &&
            (needed || options?.wait || options?.followUp) &&
            "maxNodes" in dispatch &&
            (dispatch.maxNodes ?? DEFAULT_MAX_NODES) < before.maxNodes
          )
            dispatch = { ...dispatch, maxNodes: before.maxNodes };
          // A click can expand a list beyond the original read limit. When
          // polling exhausts that limit, widen the next observation once.
          // Missing branches below the limit are read failures, not size hints.
          if (
            dispatch.op === "snapshot" &&
            (options?.wait || options?.followUp) &&
            before?.snapshot.truncated &&
            before.snapshot.elementCount >= before.maxNodes &&
            dispatch.maxNodes < MAX_MAX_NODES
          )
            dispatch = { ...dispatch, maxNodes: MAX_MAX_NODES };
          const windowId = grant.view.window.id;
          const operation =
            request.op === "windowFrame" || options?.followUp ? undefined : request.op;
          let dispatched = false;
          const uncertain = (code: string | undefined) =>
            dispatched &&
            (code === undefined || code === "accessibility_error" || code === "input_unverified");
          const response = yield* Effect.gen({ self: this }, function* () {
            if (operation) {
              // A late resume or reconnect must not supply a second continuation
              // once the agent has begun using the returned window.
              delete grant.continuationId;
              if (mutates || operation === "snapshot") delete grant.selection;
              if (options?.wait) {
                options.wait.started = true;
                grant.lastAction = options.wait.action;
              } else {
                grant.lastAction = {
                  operation,
                  state: options?.watching ? "verifying" : "running",
                };
              }
            }
            if (operation && (mutates || grant.activity !== "needs_foreground"))
              grant.activity = foreground ? "checking_foreground" : "background";
            const app = { kind: "window", id: windowId } as const;
            if (request.op === "readText" && request.elementIndex === undefined)
              return yield* this.readSelection(grant, request, observationId, signal);
            if (options?.expect && before) {
              // A delayed result can arrive while the model is thinking. Recheck under
              // the same input lock without replacing the indexes or image the agent saw.
              const { snapshot } = yield* this.invoke(
                {
                  op: "snapshot",
                  app,
                  maxNodes: before.maxNodes,
                  native: { ...guard, foreground: false },
                },
                signal,
              ).pipe(
                Effect.mapError((error) => fail(error.code, `No input was sent. ${error.message}`)),
              );
              if (signal.aborted) return yield* paused();
              if (!snapshot || !sameWindowLayout(before.snapshot, snapshot))
                return yield* fail(
                  "stale_observation",
                  "The window changed before the check. No input was sent. Take a fresh snapshot.",
                );
              const refusal = checkBeforeInput(snapshot, options.expect);
              if (refusal) return yield* refusal;
            }
            if (image) {
              const matches = yield* withWindowCapture(
                (path) =>
                  this.invoke(
                    {
                      op: "screenshot",
                      app,
                      path,
                      native: { ...guard, foreground: false },
                      ...(image.control
                        ? {
                            elementIndex: image.control.index,
                            maxNodes: before?.maxNodes ?? DEFAULT_MAX_NODES,
                          }
                        : {}),
                    },
                    signal,
                  ),
                (bytes, _path, result) => {
                  if (
                    image.control &&
                    (!observation ||
                      !Equal.equals(
                        controlRegion(observation.window.frame, result.action?.controlFrame),
                        image.control.region,
                      ))
                  )
                    return Effect.succeed(false);
                  return Effect.tryPromise({
                    try: (cancel) =>
                      sameVisualTarget(
                        image,
                        bytes,
                        imagePoints,
                        AbortSignal.any([signal, cancel]),
                        options?.expectImageChange ? "crop" : "target",
                      ),
                    catch: () =>
                      fail(
                        "screenshot_failed",
                        "Could not recheck the visual target. No input was sent.",
                      ),
                  });
                },
              );
              if (!matches || before?.image !== image)
                return yield* fail(
                  "stale_observation",
                  options?.expectImageChange
                    ? "The watched crop already changed. No input was sent. Inspect a fresh image or narrow the crop."
                    : "The image changed at the target. No input was sent. Take a fresh snapshot with includeImage=true.",
                );
              if (signal.aborted) return yield* paused();
            }
            dispatched = mutates;
            const response = yield* this.invoke({ ...dispatch, app, native: guard }, signal);
            if (request.op !== "readText") return response;
            const page = fieldTextPage(response.fieldText, request);
            if (page instanceof ComputerUseError) return yield* page;
            const reading: NativeResult = { ok: true, textPage: page };
            return reading;
          }).pipe(
            Effect.flatMap((result) =>
              result.snapshot && result.snapshot.window.key !== windowId
                ? fail(
                    "window_stale",
                    "The runtime could not confirm the selected window. Attach it again.",
                  )
                : Effect.succeed(result),
            ),
            Effect.onExit((exit) =>
              Effect.sync(() => {
                // Takeover, revocation and replacement abort this dispatch's control generation.
                if (signal.aborted) return;
                const code = Option.getOrUndefined(Exit.findErrorOption(exit))?.code;
                if (operation && !options?.wait && (!options?.capture || Exit.isFailure(exit))) {
                  grant.lastAction = {
                    operation,
                    ...refusalHint(code),
                    state: Exit.isFailure(exit)
                      ? uncertain(code)
                        ? "unverified"
                        : "failed"
                      : !mutates
                        ? "observed"
                        : verificationState(
                            exit.value.action,
                            observation &&
                              exit.value.snapshot &&
                              sameObservation(observation, exit.value.snapshot),
                          ),
                  };
                }
                // Input may have landed before an error or interruption.
                if (
                  mutates ||
                  code === "window_stale" ||
                  code === "stale_observation" ||
                  code === "element_not_found" ||
                  code === "focus_changed"
                )
                  delete grant.observation;
                if (Exit.isFailure(exit)) {
                  if (foreground && code === "focus_changed") grant.activity = "needs_foreground";
                  else if (operation) delete grant.activity;
                } else if (foreground) {
                  const delivery = exit.value.action?.delivery;
                  if (delivery === "foreground" || delivery === "background")
                    grant.activity = delivery;
                  else delete grant.activity;
                }
              }),
            ),
            Effect.mapError((error) => {
              if (signal.aborted) return paused(dispatched);
              return uncertain(error.code)
                ? fail(
                    error.code,
                    "The desktop did not confirm whether input landed. Do not repeat it. Take a fresh snapshot and check the result.",
                  )
                : error;
            }),
          );
          if (signal.aborted) return yield* paused(dispatched);
          if (response.snapshot) {
            // A new opaque observation ID prevents two runtimes' millisecond IDs from colliding.
            const snapshot = { ...response.snapshot, id: randomUUID() };
            const subtree = request.op === "snapshot" && request.rootElementIndex !== undefined;
            grant.observation = {
              snapshot,
              maxNodes:
                "maxNodes" in dispatch
                  ? (dispatch.maxNodes ?? DEFAULT_MAX_NODES)
                  : DEFAULT_MAX_NODES,
              ...(subtree ? { subtree: true, visible: new Set<number>() } : {}),
            };
            const handoff =
              reportHandoff && request.op === "snapshot" && !subtree ? grant.handoff : undefined;
            if (!handoff)
              return { ...response, snapshot, ...(mutates && before ? { before } : {}) };
            // The previous turn can still be active when the continuation is queued.
            // Keep the last correction available until the next takeover or revocation.
            const returned = handoff.returned ?? describeHandoff(handoff.baseline, snapshot);
            const comparable = returned.stateHash !== undefined && !snapshot.truncated;
            const controls = returned.changedControls.slice(0, 8);
            const message = [
              returned.message,
              !comparable
                ? ""
                : returned.stateHash !== windowStateHash(snapshot)
                  ? "The window changed again after control returned. Use the current snapshot."
                  : controls.length > 0
                    ? `New or changed current controls include ${controls.join(", ")}.`
                    : "",
            ]
              .filter(Boolean)
              .join(" ");
            return {
              ...response,
              snapshot,
              handoff: message,
              ...(handoff.meaning ? { userDemonstration: handoff.meaning } : {}),
            };
          }
          return response;
        }),
      );
    });
  }
}
