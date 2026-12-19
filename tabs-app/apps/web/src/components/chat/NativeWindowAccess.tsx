import {
  DESKTOP_PHYSICAL_INPUT_STOPPED,
  type MessageId,
  type NativeApi,
  type NativeComputerCommand,
  type NativeComputerRefusal,
  type NativeComputerState,
  type NativeWindowChoice,
} from "@tabs/contracts";
import { nativeWindowLabel } from "@tabs/shared/nativeWindowLabel";
import { TABS_SELECTION_GUIDANCE } from "@tabs/shared/workspaceAgentAction";
import * as Equal from "effect/Equal";
import { AppWindowIcon, ArrowUpRightIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { Button } from "~/components/ui/button";
import { SelectionReview, type SelectionResult } from "~/components/browser/BrowserSelectionReview";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { SegmentedControl } from "~/components/ui/segmented-control";
import { toastManager } from "~/components/ui/toast";
import { showCustomConfirm } from "~/lib/customConfirm";
import {
  NATIVE_WINDOW_ATTACH_REQUEST_EVENT,
  NATIVE_WINDOW_UPDATED_EVENT,
  WINDOW_STOP_UNCONFIRMED,
  nativeWindowScope,
  notifyWindowAccessChanged,
  openControlChannel,
  writeNativeWindowDrag,
  type NativeWindowUpdate,
} from "~/lib/nativeWindowHandoff";
import { AGENT_HANDOFF_DESCRIPTIONS, AGENT_HANDOFF_LABELS } from "~/lib/agentHandoffLabels";
import { publishPhysicalInput } from "~/lib/agentPhysicalInputStore";
import { queueThreadContinuation } from "~/lib/queueThreadContinuation";
import { getWsTransport } from "~/wsNativeApi";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";

import {
  nativeWindowAttachmentFile,
  prepareNativeWindowDraftChange,
  requireSurfaceAttachmentSlot,
  READ_ONLY_WINDOW_GUIDANCE,
  writeSurfaceDrag,
  type SurfaceLocation,
} from "~/lib/threadSurfaceAttachment";

type NativeComputer = NativeApi["server"]["nativeComputer"];
// Both approval commands share one draft, rollback and lost-reply lifecycle.
type Operation = Exclude<NativeComputerCommand["op"], "attachReadOnly" | "reviewSelection">;
type WindowAccess = "readOnly" | "accessibility" | "physical" | "selection";
type LastAction = NonNullable<NativeComputerState["lastAction"]>;
const STATUS_REFRESH_MS = 1_000;
const CODEX_CHECK_DELAYS = [250, 500, 1_000, 2_000, 4_000];
const controllerHints = {
  plan: "Leave plan mode to use desktop controls.",
  codex: "Name the app for Codex native, or attach a window for Tabs.",
  tabs: "Choose a window for Tabs to control.",
};
const LIST_PERMISSION_DENIED =
  "Tabs needs accessibility access to list windows. Review permissions in Computer use settings, then choose Refresh windows.";
const STOP_GUIDANCE =
  "Choose Stop agent to end access, even if you remove the attachment from your draft.";

async function physicalStopHint() {
  try {
    const shortcut = await window.desktopBridge?.getPhysicalInputStopShortcut?.();
    if (shortcut) return `Press ${shortcut} from any app to stop physical input.`;
    if (shortcut === null) return "Global shortcut unavailable. Choose Stop agent in Tabs.";
  } catch {
    // Shortcut discovery is optional. Never echo an IPC error into the picker.
    return "Couldn’t check the shortcut. Choose Stop agent in Tabs.";
  }
  return undefined;
}

const actionLabels = {
  snapshot: ["Reading window controls…", "Window controls"],
  readText: ["Reading field text…", "Field text"],
  screenshot: ["Capturing the window…", "Window capture"],
  click: ["Clicking…", "Click"],
  type: ["Typing…", "Text entry"],
  key: ["Pressing a key…", "Key press"],
  drag: ["Dragging…", "Drag"],
  setValue: ["Updating a field…", "Field update"],
  secondaryAction: ["Using a control…", "Control action"],
  scroll: ["Scrolling…", "Scroll"],
} satisfies Record<LastAction["operation"], [string, string]>;

const refusalGuidance = {
  input_busy: "The keyboard or pointer was in use",
  focus_unconfirmed: "Tabs couldn’t confirm which control has focus",
  target_occluded: "Make sure the target is visible",
  sensitive_field: "Protected field. Choose My turn to handle it",
  permission_denied: "Review Tabs permissions in Settings",
  window_stale: "Check the attached window or choose it again",
  stale_observation: "The window changed since the last check",
  element_not_enabled: "The control is disabled",
} satisfies Record<NativeComputerRefusal, string>;

function actionLabel({ operation, state, reason }: LastAction, incompleteView?: boolean) {
  const [running, name] = actionLabels[operation];
  switch (state) {
    case "running":
      return running;
    case "verifying":
      if (operation === "screenshot") return "Waiting for a visual change…";
      if (operation === "snapshot") return "Waiting for the requested state…";
      return `Checking the result of the ${name.toLowerCase()}…`;
    case "observed":
      if (operation === "readText") return "Field text read";
      if (operation === "snapshot" && incompleteView)
        return "Some window controls couldn’t be read";
      return operation === "screenshot" ? "Window captured" : "Window controls read";
    case "verified":
      if (operation === "snapshot") return "Requested state found";
      return `${name} verified`;
    case "unverified":
      if (operation === "snapshot") return "Requested state not confirmed";
      if (operation === "screenshot") return "Visual change not confirmed";
      return `${name} unverified`;
    case "unchanged":
      if (operation === "screenshot") return "No visual change observed";
      return `No change after ${name.toLowerCase()}`;
    case "failed":
      return reason ? `${name} blocked. ${refusalGuidance[reason]}` : `${name} failed`;
  }
}

function windowAccessLabel(
  grant: NonNullable<NativeComputerState["grant"]>,
  busy: Operation | undefined,
  activity: NativeComputerState["activity"],
  activeAgentTurn: boolean,
) {
  if (busy === "revoke") return "Ending window access…";
  if (busy === "take") return grant.readOnly ? "Pausing window access…" : "Releasing input…";
  if (busy === "resume")
    return grant.readOnly
      ? "Checking the window before resuming read-only access…"
      : "Checking the window before returning control…";
  if (grant.mode === "user") return "You have control";
  if (grant.readOnly) return "Agent has read-only access";
  if (activity === "needs_foreground") {
    return "Agent has control. Bring this window to the front for physical input.";
  }
  if (activeAgentTurn) {
    if (activity === "checking_foreground") return "Agent is checking if this window is in front";
    if (activity === "foreground") return "Agent used physical input";
  }
  return "Agent has control";
}

function windowTitle(window: NativeWindowChoice) {
  return nativeWindowLabel(window.title) || nativeWindowLabel(window.app) || "Untitled window";
}

function windowLabel(window: NativeWindowChoice) {
  const { x, y, width, height } = window.frame;
  const geometry =
    width > 0
      ? ` · ${Math.round(width)}×${Math.round(height)} at ${Math.round(x)}, ${Math.round(y)}`
      : "";
  return `${nativeWindowLabel(window.app) || "Unknown app"} · PID ${window.pid}${geometry}`;
}

// Disambiguate against the full list so filtering cannot hide an identical sibling.
function describeWindows(windows: readonly NativeWindowChoice[]) {
  const counts = new Map<string, number>();
  const rows = windows.map((choice) => {
    const title = windowTitle(choice);
    const label = windowLabel(choice);
    const key = JSON.stringify([title, label]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { choice, title, label, key };
  });
  return rows.map(({ choice, title, label, key }) => {
    const description = counts.get(key) === 1 ? label : `${label} · ${choice.id}`;
    return { choice, title, description, search: `${title} ${description}`.toLowerCase() };
  });
}

function matchingWindow(query: string) {
  const words = query.normalize("NFC").trim().toLowerCase().split(/\s+/u);
  return ({ search }: { search: string }) => words.every((word) => search.includes(word));
}

function sameWindow(a: NativeWindowChoice, b: NativeWindowChoice) {
  return a.id === b.id && Equal.equals(a, b);
}

// The status RPC omits picker metadata. Activity and action details, on the other
// hand, belong to one control generation and must disappear when omitted.
function withPickerMetadata(current: NativeComputerState, next: NativeComputerState) {
  // A return receipt belongs only to the request that queued the continuation.
  const { continuationId: _receipt, selectionPreview: _preview, ...state } = next;
  return {
    ...(current.windows ? { windows: current.windows } : {}),
    ...(current.foregroundReviewId ? { foregroundReviewId: current.foregroundReviewId } : {}),
    ...(current.capabilities ? { capabilities: current.capabilities } : {}),
    ...state,
  };
}

function failureCode(failure: unknown) {
  return failure && typeof failure === "object" && "code" in failure ? failure.code : undefined;
}

export function NativeWindowAccess({
  enabled,
  task,
  lastComputerRequestId,
  onOpenSettings,
  location,
  isActivePane = true,
  activeAgentTurn = false,
  request,
  checkDraft,
  prepareThread,
  attachToDraft,
}: {
  enabled: boolean;
  task?: keyof typeof controllerHints | undefined;
  lastComputerRequestId?: MessageId | undefined;
  onOpenSettings?: () => void;
  location: SurfaceLocation;
  isActivePane?: boolean;
  activeAgentTurn?: boolean;
  request: NativeComputer;
  /** Recheck the receiving composer before native work and before writing to the draft. */
  checkDraft?: () => void;
  prepareThread?: () => Promise<unknown>;
  attachToDraft: (file: File) => void;
}) {
  const { threadId } = location;
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const clearDrag = useRef<() => void>(undefined);
  const [state, setState] = useState<NativeComputerState>({ grant: null });
  const [selection, setSelection] = useState<NativeWindowChoice>();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLFieldSetElement>(null);
  const [access, setAccess] = useState<WindowAccess>("accessibility");
  const [stopHint, setStopHint] = useState<string>();
  const readOnly = access === "readOnly";
  const excerpt = access === "selection";
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const [review, setReview] = useState<{
    scope: string;
    origin: string;
    selection: Promise<SelectionResult>;
    controller: AbortController;
  }>();
  const [meaning, setMeaning] = useState("");
  const [busy, setBusy] = useState<Operation>();
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [error, setError] = useState("");
  const group = useId();
  const revisions = useRef({ request: 0, control: 0, checking: 0, invalidation: 0 });
  const [refreshQueued, setRefreshQueued] = useState(false);
  const wasActive = useRef(isActivePane);
  const channelScope = nativeWindowScope(location);
  const channel = useRef<BroadcastChannel>(undefined);
  const missingReturn =
    useRef<Extract<NativeComputerCommand, { op: "status" }>["returnFor"]>(undefined);
  const wasRefreshing = useRef(false);
  const { capabilities, grant } = state;
  const codexCheck =
    lastComputerRequestId && state.codexCheck?.messageId === lastComputerRequestId
      ? state.codexCheck.status
      : undefined;
  const { mode, selector, takeoverId, window: attachedWindow } = grant ?? {};
  const attachedWindowId = attachedWindow?.id;
  const attachedWindowPid = attachedWindow?.pid;
  const windows = capabilities?.windowSelection === false ? undefined : state.windows;
  const rows = useMemo(() => describeWindows(windows ?? []), [windows]);
  const visibleRows = query ? rows.filter(matchingWindow(query)) : rows;
  const selected = selection && visibleRows.find(({ choice }) => sameWindow(choice, selection));
  const foregroundAvailable = capabilities?.foregroundInput === true && !!state.foregroundReviewId;
  const showStopHint = foregroundAvailable && access === "physical" && !!stopHint;
  // The desktop reply can arrive after the list request has settled.
  // Only the picker that displayed that list may use its shortcut.
  const physicalChoices =
    open && !excerpt && busy !== "list" && foregroundAvailable ? windows : undefined;
  useEffect(() => {
    setStopHint(undefined);
    if (!physicalChoices?.length) return;
    let current = true;
    void physicalStopHint().then((hint) => {
      if (current) setStopHint(hint);
    });
    return () => {
      current = false;
    };
  }, [physicalChoices]);
  const accessLabel = excerpt
    ? "Selected text"
    : readOnly
      ? "Read only"
      : access === "physical" && foregroundAvailable
        ? "Mouse and keyboard"
        : "Can click and edit";
  const canPick = enabled && mode !== "user" && busy === undefined && !review;
  const canApprove = canPick && !statusUnavailable && isActivePane;
  const pendingAction =
    !activeAgentTurn &&
    (state.lastAction?.state === "running" || state.lastAction?.state === "verifying");
  const lastAction =
    mode === "agent" &&
    !busy &&
    !statusUnavailable &&
    state.activity !== "needs_foreground" &&
    state.activity !== "checking_foreground"
      ? state.lastAction
      : undefined;

  function describe(choice: NativeWindowChoice) {
    return rows.find((row) => sameWindow(row.choice, choice))?.description ?? windowLabel(choice);
  }

  function clearPhysicalInput() {
    setAccess((current) => (current === "physical" ? "accessibility" : current));
  }

  function filterWindows(value: string) {
    setQuery(value);
    if (selected && !matchingWindow(value)(selected)) {
      setSelection(undefined);
      clearPhysicalInput();
    }
  }

  function openPicker() {
    if (!canPick) return false;
    if (open) return true;
    setQuery("");
    setAccess(grant?.readOnly ? "readOnly" : "accessibility");
    setSelection(undefined);
    setOpen(true);
    void send("list");
    return true;
  }

  // A one-time read never enters the grant or attachment recovery paths.
  // Discard the preview when its local picker or conversation goes away.
  const canReview = open && enabled && isActivePane && !grant && !statusUnavailable && excerpt;
  useEffect(() => () => review?.controller.abort(), [review]);
  useEffect(() => {
    if (review && (!canReview || review.scope !== channelScope)) setReview(undefined);
  }, [canReview, channelScope, review]);

  function reviewSelection() {
    if (!canPick || !canReview || !selected) return;
    const { choice, title, description } = selected;
    try {
      checkDraft?.();
      requireSurfaceAttachmentSlot(location);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Remove an attachment to continue.");
      return;
    }
    const controller = new AbortController();
    const selection = request(
      { op: "reviewSelection", threadId, reviewedWindow: choice },
      { signal: controller.signal },
    ).then(
      ({ grant, selectionPreview }): SelectionResult =>
        !grant && selectionPreview?.windowId === choice.id && selectionPreview.text
          ? { text: selectionPreview.text }
          : { error: "The window changed. Choose it again." },
      (failure: unknown): SelectionResult => {
        const code = failureCode(failure);
        if (code === "sensitive_field" || code === "app_blocked")
          return { error: "Protected text cannot be shared." };
        if (code === "selection_too_long")
          return {
            error:
              "Select a shorter passage. The limit is 10,000 characters, and some emoji count as two.",
          };
        if (code === "window_busy")
          return { error: "End the current window access before sharing a selection." };
        if (code === "permission_denied")
          return { error: "Review Tabs accessibility permissions, then try again." };
        if (code === "window_stale" || code === "stale_observation" || code === "focus_changed")
          return { error: "The window or selection changed. Select the text again." };
        return {
          error:
            "Tabs couldn’t verify a selection. Select text in one supported field and try again.",
        };
      },
    );
    setReview({ scope: channelScope, origin: `${title} · ${description}`, selection, controller });
  }

  useEffect(() => () => clearDrag.current?.(), []);
  // Hand off monitoring when this pane is hidden or removed. The location
  // object itself is recreated on each chat render, including streamed tokens.
  const syncPhysicalInput = useEffectEvent((visible: boolean) => {
    publishPhysicalInput(location, enabled ? state : { grant: null }, request, {
      visible,
      running: activeAgentTurn,
      available: !statusUnavailable,
    });
  });
  useEffect(() => {
    syncPhysicalInput(isActivePane);
  }, [
    enabled,
    activeAgentTurn,
    isActivePane,
    location.environmentId,
    location.projectId,
    request,
    state.activity,
    state.grant,
    state.lastAction?.state,
    statusUnavailable,
    threadId,
  ]);
  useEffect(() => () => syncPhysicalInput(false), []);

  useEffect(() => {
    const current = revisions.current;
    const version = ++current.request;
    current.checking = version;
    setBusy(undefined);
    if (!enabled) {
      current.control++;
      missingReturn.current = undefined;
      setRefreshQueued(false);
      clearDrag.current?.();
      setDragging(false);
      setOpen(false);
      setMeaning("");
      setError("");
    }
    void request({ op: "status", threadId }).then(
      (result) => {
        if (current.checking === version) current.checking = 0;
        if (current.request !== version) return;
        setStatusUnavailable(false);
        setState(result);
      },
      () => {
        if (current.checking === version) current.checking = 0;
        if (current.request === version) setStatusUnavailable(enabled);
      },
    );
    return () => {
      current.request++;
    };
  }, [enabled, request, threadId]);

  // A pop-out can change control even while this composer is idle or paused.
  // Never send window data, notes or grants to another renderer. A notification
  // only invalidates the view. The server is the authority for the next grant.
  function notifyControlChange() {
    notifyWindowAccessChanged(channelScope, channel.current);
  }

  const invalidateAccess = useEffectEvent(() => {
    revisions.current.invalidation++;
    if (!busy) revisions.current.request++;
    // A choice reviewed under the previous grant cannot authorize a new one.
    endWindowDrag();
    setOpen(false);
    setSelection(undefined);
    clearPhysicalInput();
    setStatusUnavailable(true);
  });
  // A desktop Stop can come from a different conversation or a pop-out.
  // Dismiss an outstanding physical approval immediately and read back the
  // grant when the backend confirms. Never infer ownership from a shortcut.
  const onDesktopStop = useEffectEvent((action: string) => {
    if (action !== "agent-stop-all" && action !== DESKTOP_PHYSICAL_INPUT_STOPPED) return;
    if (!grant?.foreground && access !== "physical") return;
    invalidateAccess();
    setRefreshQueued(true);
  });
  useEffect(() => {
    if (!enabled) return;
    const stopMenu = window.desktopBridge?.onMenuAction?.((action) => onDesktopStop(action));
    const changes = openControlChannel(channelScope);
    channel.current = changes;
    if (changes) {
      changes.onmessage = ({ data }) => {
        if (data !== "changed") return;
        invalidateAccess();
        setRefreshQueued(true);
      };
    }
    const transport = getWsTransport();
    let registering = true;
    const stopOpen = transport?.onOpen(() => {
      // onOpen also fires synchronously for an already open socket.
      if (!registering) setRefreshQueued(true);
    });
    registering = false;
    const stopClose = transport?.onClose(() => invalidateAccess());
    return () => {
      stopMenu?.();
      stopOpen?.();
      stopClose?.();
      channel.current = undefined;
      changes?.close();
    };
  }, [channelScope, enabled, request]);

  useEffect(() => {
    const activated = isActivePane && !wasActive.current;
    wasActive.current = isActivePane;
    if (!enabled || !isActivePane) return;
    if (activated) setRefreshQueued(true);
    const onFocus = () => {
      if (!document.hidden) setRefreshQueued(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, isActivePane]);

  function controlChanged(live: NativeComputerState["grant"]) {
    return live?.selector !== selector || live?.takeoverId !== takeoverId || live?.mode !== mode;
  }

  const refreshAccess = useEffectEvent(async () => {
    if (missingReturn.current) {
      // Only the composer that lost its own return reply can recover the receipt.
      await send("status");
      return;
    }
    const current = revisions.current;
    const version = ++current.request;
    current.checking = version;
    try {
      const result = await request({ op: "status", threadId });
      if (current.request !== version) return;
      const live = result.grant;
      if (
        live &&
        live.selector === selector &&
        (live.window.id !== attachedWindowId || live.window.pid !== attachedWindowPid)
      ) {
        setStatusUnavailable(true);
        return;
      }
      if (controlChanged(live)) {
        current.control++;
        endWindowDrag();
        setOpen(false);
        setError("");
      }
      applyControlState(result);
    } catch {
      if (current.request === version) setStatusUnavailable(true);
    } finally {
      if (current.checking === version) current.checking = 0;
    }
  });
  useEffect(() => {
    // Never supersede an in-flight approval or release with a background read.
    if (!refreshQueued || busy || !enabled) return;
    setRefreshQueued(false);
    void refreshAccess();
  }, [busy, enabled, refreshQueued]);

  // The user message can arrive before Codex accepts turn/start. Sample the
  // local status until its matching receipt arrives, once more on settlement.
  // No provider calls, window enumeration or idle polling.
  const pendingCodexCheck =
    enabled &&
    isActivePane &&
    !busy &&
    !open &&
    !grant &&
    !statusUnavailable &&
    !refreshQueued &&
    !codexCheck
      ? lastComputerRequestId
      : undefined;
  useEffect(() => {
    if (!pendingCodexCheck) return;
    let cancelled = false;
    let timer: number;
    const schedule = (attempt: number) => {
      const delay = CODEX_CHECK_DELAYS[attempt];
      if (delay === undefined) return;
      const current = revisions.current;
      const version = current.request;
      timer = window.setTimeout(async () => {
        // A picker action or another pane may have invalidated the status
        // between scheduling the timer and React cleaning up this effect.
        if (cancelled || version !== current.request) return;
        if (current.checking === version) {
          schedule(attempt + 1);
          return;
        }
        await refreshAccess();
        if (!cancelled && activeAgentTurn) schedule(attempt + 1);
      }, delay);
    };
    schedule(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeAgentTurn, pendingCodexCheck]);

  const openRequestedPicker = useEffectEvent(openPicker);
  useEffect(() => {
    const onAttachRequest = (event: Event) => {
      const target = (event as CustomEvent<SurfaceLocation>).detail;
      if (
        target?.threadId === threadId &&
        target.projectId === location.projectId &&
        target.environmentId === location.environmentId &&
        isActivePane &&
        openRequestedPicker()
      )
        event.preventDefault();
    };
    window.addEventListener(NATIVE_WINDOW_ATTACH_REQUEST_EVENT, onAttachRequest);
    return () => window.removeEventListener(NATIVE_WINDOW_ATTACH_REQUEST_EVENT, onAttachRequest);
  }, [isActivePane, location.environmentId, location.projectId, threadId]);
  useEffect(() => {
    const onUpdate = (event: Event) => {
      const update = (event as CustomEvent<NativeWindowUpdate>).detail;
      if (
        update?.location?.threadId !== threadId ||
        update.location.projectId !== location.projectId ||
        update.location.environmentId !== location.environmentId
      )
        return;
      channel.current?.postMessage("changed");
      revisions.current.request++;
      revisions.current.control++;
      missingReturn.current = undefined;
      clearDrag.current?.();
      setDragging(false);
      setOpen(false);
      setState((current) => withPickerMetadata(current, update.state));
      setStatusUnavailable(false);
      setBusy(undefined);
      setError("");
      setMeaning("");
    };
    window.addEventListener(NATIVE_WINDOW_UPDATED_EVENT, onUpdate);
    return () => window.removeEventListener(NATIVE_WINDOW_UPDATED_EVENT, onUpdate);
  }, [location.environmentId, location.projectId, threadId]);

  useEffect(() => {
    const canRefresh = enabled && isActivePane && mode === "agent" && busy === undefined;
    const refreshing = canRefresh && (activeAgentTurn || pendingAction);
    const settled = canRefresh && wasRefreshing.current && !activeAgentTurn;
    wasRefreshing.current = canRefresh && activeAgentTurn;
    if (!refreshing && !settled) return;

    let cancelled = false;
    let timer: number | undefined;
    const current = revisions.current;
    async function refreshStatus() {
      const version = current.request;
      try {
        if (current.checking === version) return;
        const result = await request({ op: "status", threadId });
        if (cancelled || current.request !== version) return;
        const live = result.grant;
        if (
          live &&
          (live.selector !== selector ||
            live.window.id !== attachedWindowId ||
            live.window.pid !== attachedWindowPid ||
            (live.mode === "agent" && live.takeoverId !== takeoverId))
        )
          return;

        const activity = live?.mode === "agent" ? (result.activity ?? "background") : "background";
        setStatusUnavailable(false);
        setState((previous) =>
          live?.mode === "agent" &&
          (previous.activity ?? "background") === activity &&
          previous.incompleteView === result.incompleteView &&
          previous.lastAction?.operation === result.lastAction?.operation &&
          previous.lastAction?.state === result.lastAction?.state &&
          previous.lastAction?.reason === result.lastAction?.reason
            ? previous
            : withPickerMetadata(previous, { ...result, activity }),
        );
      } catch {
        // Keep the last confirmed status and retry while the turn is active.
        if (!cancelled && current.request === version) setStatusUnavailable(true);
      } finally {
        if (!cancelled && refreshing) timer = window.setTimeout(refreshStatus, STATUS_REFRESH_MS);
      }
    }

    // Sample once more as the turn settles so a refusal between polls stays visible.
    void refreshStatus();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    activeAgentTurn,
    attachedWindowId,
    attachedWindowPid,
    busy,
    enabled,
    isActivePane,
    mode,
    pendingAction,
    request,
    selector,
    takeoverId,
    threadId,
  ]);

  function applyControlState(result: NativeComputerState) {
    const live = result.grant;
    if (live?.mode !== "user" || live.selector !== selector || live.takeoverId !== takeoverId) {
      setMeaning("");
    }
    setStatusUnavailable(false);
    setState((current) => withPickerMetadata(current, result));
  }

  async function send(
    op: Operation,
    drop?: { window: NativeWindowChoice; canAttach: () => boolean },
  ) {
    const choice = drop?.window ?? selected?.choice;
    if (op === "attach" && (!choice || !canApprove || excerpt)) return;
    const current = revisions.current;
    const version = ++current.request;
    const reviewedGeneration = current.invalidation;
    if (op === "take" || op === "revoke" || op === "attach") {
      current.control++;
      missingReturn.current = undefined;
    }
    const controlVersion = current.control;
    const returnFor =
      op === "resume" && grant?.takeoverId
        ? { selector: grant.selector, takeoverId: grant.takeoverId }
        : op === "status"
          ? missingReturn.current
          : undefined;
    const status = { op: "status" as const, threadId, ...(returnFor ? { returnFor } : {}) };
    function continueReturn(result: NativeComputerState) {
      if (!returnFor || !result.continuationId) return false;
      const { selector, takeoverId } = returnFor;
      const matchesReturn = (live: NativeComputerState["grant"]) =>
        live?.mode === "agent" && live.selector === selector && live.takeoverId === takeoverId;
      const stillCurrent = () => current.control === controlVersion;
      if (result.lastAction || !matchesReturn(result.grant) || !stillCurrent()) return false;
      queueThreadContinuation({
        id: result.continuationId,
        nativeWindowContinuation: true,
        threadId,
        environmentId: location.environmentId,
        text: [
          result.grant?.readOnly
            ? `I resumed read-only access to the attached desktop window (${selector}). ${READ_ONLY_WINDOW_GUIDANCE}`
            : `I returned control of the attached desktop window (${selector}).`,
          "Check computer_list_apps for my handoff note before inspecting the window.",
          TABS_SELECTION_GUIDANCE,
          "Otherwise take a fresh computer_snapshot with this selector and use the current state and any user demonstration it reports to continue the task. Check whether previous actions already took effect before retrying them.",
        ].join(" "),
        failedTitle: result.grant?.readOnly
          ? "Read-only window access resumed"
          : "Desktop window control was returned",
        verify: async () => {
          if (!stillCurrent()) return false;
          // A peer may stop the agent while this response is in flight, before
          // our next authoritative status read has confirmed the change.
          const generation = current.invalidation;
          const live = await request({ op: "status", threadId });
          return (
            generation === current.invalidation &&
            stillCurrent() &&
            !live.lastAction &&
            matchesReturn(live.grant)
          );
        },
      });
      return true;
    }
    let pendingControl: "attach" | "take" | "resume" | "revoke" | undefined;
    // Lost replies can still mean the server changed control.
    const changeControl = (command: NativeComputerCommand) =>
      request(command).finally(notifyControlChange);
    setBusy(op);
    setError("");
    try {
      const foreground =
        foregroundAvailable && access === "physical" && (!selection || selection.id === choice?.id);
      const checkSlot = op === "attach" ? prepareNativeWindowDraftChange(location) : undefined;
      const checkApproval = () => {
        if (current.invalidation !== reviewedGeneration)
          throw new Error("Window access changed. Review the window and permissions again.");
        checkDraft?.();
        checkSlot?.();
      };
      if (op === "attach") {
        if (drop) {
          const choice = drop.window;
          const label = `“${windowTitle(choice)}” (${describe(choice)})`;
          const approval = readOnly
            ? `Give this thread read-only access to ${label} now?`
            : `Allow this thread to click controls and edit text in ${label} now?`;
          const message = [
            approval,
            foreground && "Allow physical mouse and keyboard input while this window is in front.",
            foreground && stopHint,
            "The model may receive window text and images.",
            STOP_GUIDANCE,
          ]
            .filter(Boolean)
            .join(" ");
          if (
            !drop.canAttach() ||
            !(await showCustomConfirm(message)) ||
            !drop.canAttach() ||
            current.request !== version
          )
            return;
        }
        checkApproval();
        await prepareThread?.();
        if (current.request !== version || (drop && !drop.canAttach())) return;
        checkApproval();
      }
      const description = meaning.trim();
      let command: NativeComputerCommand;
      if (op === "attach") {
        if (!choice) return;
        const replaces = grant
          ? { selector: grant.selector, ...(takeoverId ? { takeoverId } : {}) }
          : null;
        command = readOnly
          ? { op: "attachReadOnly", threadId, reviewedWindow: choice, replaces }
          : {
              op,
              threadId,
              windowId: choice.id,
              reviewedWindow: choice,
              foreground,
              replaces,
              ...(foreground && state.foregroundReviewId
                ? { foregroundReviewId: state.foregroundReviewId }
                : {}),
            };
      } else if (op === "list" || op === "status") {
        command = op === "status" ? status : { op, threadId };
      } else {
        if (!grant) return;
        command =
          op === "resume"
            ? {
                op,
                threadId,
                selector: grant.selector,
                ...(grant.takeoverId ? { takeoverId: grant.takeoverId } : {}),
                ...(description ? { meaning: description } : {}),
              }
            : { op, threadId, selector: grant.selector };
      }
      if (op === "attach" || op === "take" || op === "resume" || op === "revoke")
        pendingControl = op;
      let result = await (pendingControl ? changeControl(command) : request(command));
      pendingControl = undefined;
      if (op === "list" && current.invalidation !== reviewedGeneration) return;
      if (
        op === "attach" &&
        current.invalidation !== reviewedGeneration &&
        current.control === controlVersion
      ) {
        // A peer may have replaced, stopped or taken over the grant before its
        // reply arrived. Neither publish nor revoke it until ownership is clear.
        const generation = current.invalidation;
        if (current.request === version) setRefreshQueued(false);
        const live = await request(status).catch(() => undefined);
        if (current.control !== controlVersion) return;
        if (!live || generation !== current.invalidation) {
          if (current.request === version) {
            setStatusUnavailable(true);
            setError("Could not confirm window access. Check access before attaching again.");
          } else toastManager.add(WINDOW_STOP_UNCONFIRMED);
          return;
        }
        if (live.grant?.mode !== "agent" || !Equal.equals(live.grant, result.grant)) {
          if (current.request === version) {
            applyControlState(live);
            setError("Window access changed. The window wasn’t added to your draft.");
          }
          return;
        }
        result = live;
      }
      if (op === "resume") continueReturn(result);
      if (op === "status" && current.request === version && returnFor) {
        missingReturn.current = undefined;
        continueReturn(result);
      }
      if (current.request !== version) {
        // A composer may have unmounted while the server was granting access.
        // Never revoke a newer selector or undo a later, explicit takeover.
        if (
          op === "attach" &&
          current.control === controlVersion &&
          result.grant &&
          result.grant.selector !== selector
        ) {
          try {
            await changeControl({ op: "revoke", threadId, selector: result.grant.selector });
          } catch {
            toastManager.add(WINDOW_STOP_UNCONFIRMED);
          }
        }
        return;
      }
      if (op === "list") {
        setStatusUnavailable(false);
        setState(result);
        if (controlChanged(result.grant)) {
          current.control++;
          endWindowDrag();
          setSelection(undefined);
          setAccess(result.grant?.readOnly ? "readOnly" : "accessibility");
          if (open || result.grant?.mode === "user") {
            setOpen(false);
            setError("Window access changed. Check access before choosing a window again.");
          }
          return;
        }
        if (
          open &&
          selection &&
          (result.capabilities?.windowSelection === false ||
            !result.windows?.some((choice) => sameWindow(choice, selection)))
        ) {
          setSelection(undefined);
          clearPhysicalInput();
          setError("The selected window changed. Choose a window again.");
        } else if (
          !result.capabilities?.foregroundInput ||
          result.foregroundReviewId !== state.foregroundReviewId
        ) {
          // A missed Stop or backend restart invalidates the prior checkbox.
          clearPhysicalInput();
        }
      } else {
        applyControlState(result);
      }
      if (op === "attach") {
        const attached = result.grant;
        if (!attached) throw new Error("Access was not granted. Refresh the list and try again.");
        try {
          if (drop && !drop.canAttach())
            throw new Error("The draft changed. Attach the window again.");
          if ((attached.readOnly === true) !== readOnly || attached.foreground !== foreground)
            throw new Error(
              "Window access did not match what you approved. Choose the window again.",
            );
          if (!choice || !sameWindow(choice, attached.window))
            throw new Error("The selected window changed. Refresh the list and choose it again.");
          checkDraft?.();
          checkSlot?.();
          attachToDraft(nativeWindowAttachmentFile(location, attached));
          setOpen(false);
        } catch (cause) {
          // The draft can fill while the grant is being issued. Never leave a new
          // grant silently active, or revoke a later attachment in its place.
          try {
            pendingControl = "revoke";
            setStatusUnavailable(true);
            const released = await changeControl({
              op: "revoke",
              threadId,
              selector: attached.selector,
            });
            pendingControl = undefined;
            if (current.request === version) applyControlState(released);
          } catch (releaseError) {
            if (current.request === version) setOpen(false);
            throw new Error(
              "Could not attach the window. Access may still be active. Choose Stop agent to end access.",
              { cause: releaseError },
            );
          }
          throw cause;
        }
      }
    } catch (cause) {
      if (current.request === version || (pendingControl && current.control === controlVersion)) {
        if (op === "status") {
          setStatusUnavailable(true);
          return;
        }
        if (op === "list") {
          setState((current) => ({ ...current, windows: [] }));
          setSelection(undefined);
          clearPhysicalInput();
          setError(
            failureCode(cause) === "permission_denied"
              ? LIST_PERMISSION_DENIED
              : "Tabs couldn’t list desktop windows. Check the connection and choose Refresh windows.",
          );
          return;
        }
        let message = cause instanceof Error ? cause.message : String(cause);
        if (pendingControl) {
          // The server may have applied the change before the reply was lost.
          // Read back ownership without replaying the command or inventing a receipt.
          if (current.request === version) {
            setStatusUnavailable(true);
            setBusy("status");
          }
          let live: NativeComputerState | undefined;
          try {
            live = await request(status);
          } catch {
            // Keep Stop available for the last known selector while disconnected.
            if (current.request === version) {
              if (pendingControl === "resume") missingReturn.current = returnFor;
              setOpen(false);
            }
          }
          if (current.request !== version) {
            // An unmounted composer must not release a grant learned only from
            // status. It could belong to a newer attachment in the original thread.
            if (current.control === controlVersion && (!live || live.grant?.mode === "agent"))
              toastManager.add(WINDOW_STOP_UNCONFIRMED);
            return;
          }
          if (live) {
            applyControlState(live);
            const changed = live.grant?.selector !== selector;
            if (op === "attach" && (changed || live.grant?.mode === "user")) {
              setOpen(false);
              if (live.grant && changed) {
                message =
                  "Window access is active. The window was not added to your draft. Choose Stop agent to end access.";
              }
            }
            if (pendingControl === "revoke" && !live.grant) {
              message =
                op === "attach"
                  ? "Could not add the window to your draft. Window access has ended."
                  : "";
            } else if (pendingControl === "take" && !changed && live.grant?.mode === "user") {
              message = "";
            } else if (
              pendingControl === "resume" &&
              !changed &&
              live.grant?.mode === "agent" &&
              live.grant.takeoverId === takeoverId
            ) {
              message = continueReturn(live)
                ? ""
                : live.grant.readOnly
                  ? "Read-only access resumed. Send a message if the task hasn’t resumed."
                  : "Control returned to the agent. Send a message if the task hasn’t resumed.";
            }
          }
        }
        setError(message);
      }
    } finally {
      if (current.request === version) {
        current.request++;
        setBusy(undefined);
      }
    }
  }

  function startWindowDrag(event: DragEvent, choice: NativeWindowChoice) {
    if (!canApprove || excerpt) {
      event.preventDefault();
      return;
    }
    clearDrag.current?.();
    clearDrag.current = writeNativeWindowDrag(event.dataTransfer, location, (canAttach) => {
      setOpen(false);
      endWindowDrag();
      return send("attach", { window: choice, canAttach });
    });
    setDragging(true);
  }

  function endWindowDrag() {
    clearDrag.current?.();
    setDragging(false);
  }

  const hintId = `${group}-controller`;
  if (!enabled && !grant) {
    if (!task || !onOpenSettings) return null;
    return (
      <div className="mb-1 flex flex-wrap items-center gap-1 text-xs">
        <span className="text-muted-foreground" id={hintId} role="status">
          Computer use is off.
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-describedby={hintId}
          onClick={onOpenSettings}
        >
          Open Computer use settings
        </Button>
      </div>
    );
  }
  const connectionHint =
    codexCheck === "unverified"
      ? "Couldn’t confirm Codex native. Attach a window to use Tabs."
      : codexCheck === "connected" && activeAgentTurn
        ? "Codex native connected. Codex handles approvals."
        : undefined;
  const hint =
    grant || statusUnavailable ? undefined : task ? controllerHints[task] : connectionHint;
  return (
    <div className="mb-1 flex flex-wrap items-center gap-1 text-xs">
      <Dialog
        open={open}
        modal={false}
        onOpenChange={(next) => {
          if (next) {
            openPicker();
            return;
          }
          if (busy === "list") {
            revisions.current.request++;
            setBusy(undefined);
          }
          setOpen(false);
          endWindowDrag();
          setError("");
        }}
      >
        <DialogTrigger
          render={<Button type="button" variant="ghost" size="xs" className="min-w-0 max-w-full" />}
          aria-label={
            grant ? `Desktop window: ${windowTitle(grant.window)}` : "Attach desktop window"
          }
          title={grant ? describe(grant.window) : "Attach a desktop window to this thread"}
          aria-describedby={hint ? hintId : undefined}
          data-native-window-selector={grant?.selector}
          draggable={Boolean(grant)}
          onDragStart={(event) =>
            writeSurfaceDrag(event, grant ? nativeWindowAttachmentFile(location, grant) : null)
          }
          disabled={!canPick}
        >
          <AppWindowIcon aria-hidden="true" />
          <span className="min-w-0 truncate" dir="auto">
            {grant ? windowTitle(grant.window) : "Desktop window"}
          </span>
        </DialogTrigger>
        <DialogPopup
          initialFocus={searchRef}
          className="max-sm:max-h-[calc(100dvh-3rem)]"
          // Keep the dragged row mounted while exposing the composer to the pointer.
          backdropClassName={dragging ? "pointer-events-none opacity-0!" : ""}
          viewportClassName={dragging ? "pointer-events-none opacity-0" : ""}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{excerpt ? "Share selected text" : "Attach a desktop window"}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="pt-0 pb-4" scrollFade={false}>
            {!grant && (
              <SegmentedControl
                aria-label="What to share"
                size="sm"
                value={excerpt ? "selection" : "window"}
                options={[
                  { value: "window", label: "Window access", disabled: !canPick },
                  { value: "selection", label: "Selected text", disabled: !canPick },
                ]}
                onValueChange={(next) => {
                  if ((next === "selection") === excerpt) return;
                  endWindowDrag();
                  setAccess(next === "selection" ? "selection" : "accessibility");
                  if (rows.length) setError("");
                }}
              />
            )}
            <DialogDescription className={grant ? undefined : "mt-2"}>
              {excerpt ? (
                "Review a copy of the highlighted text before adding it to your draft. This gives the agent no window access."
              ) : (
                <>
                  {grant
                    ? "Attaching a window replaces the current one."
                    : "Choose one window or drag it to the composer."}{" "}
                  Access starts immediately. The model may receive window text and images.{" "}
                  {STOP_GUIDANCE}
                </>
              )}
            </DialogDescription>
            <div className="mt-4 flex items-center gap-2">
              <InputGroup className="h-8.5 sm:h-8">
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" className="text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchRef}
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Search desktop windows"
                  aria-describedby={`${group}-search-help`}
                  placeholder="Search by title, app or PID"
                  value={query}
                  readOnly={busy === "attach"}
                  onChange={(event) => filterWindows(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.nativeEvent.isComposing ||
                      !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)
                    )
                      return;
                    event.preventDefault();
                    const options = listRef.current?.querySelectorAll<HTMLInputElement>(
                      'input[type="radio"]:enabled',
                    );
                    if (options?.length)
                      options[event.key === "ArrowUp" ? options.length - 1 : 0]?.focus();
                  }}
                />
                {query && (
                  <InputGroupAddon align="inline-end">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Clear search"
                      disabled={busy === "attach"}
                      onClick={() => {
                        filterWindows("");
                        searchRef.current?.focus();
                      }}
                    >
                      <XIcon aria-hidden="true" />
                    </Button>
                  </InputGroupAddon>
                )}
              </InputGroup>
              <span id={`${group}-search-help`} className="sr-only">
                Press Down to focus the results. Use the arrow keys to move and Space to select.
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Refresh windows"
                title="Refresh windows"
                disabled={busy !== undefined}
                onClick={() => void send("list")}
              >
                <RefreshCwIcon
                  aria-hidden="true"
                  className={busy === "list" ? "motion-safe:animate-spin" : undefined}
                />
              </Button>
            </div>
            <p className="mt-2 text-xs text-muted-foreground" role="status">
              {busy === "list"
                ? "Finding desktop windows…"
                : visibleRows.length > 0
                  ? `${visibleRows.length} ${visibleRows.length === 1 ? "window" : "windows"}${query ? " found" : ""}`
                  : rows.length > 0
                    ? "No windows match. Try another title, app or PID."
                    : capabilities?.windowSelection !== false && !error
                      ? "No eligible windows are available."
                      : null}
            </p>
            {visibleRows.length > 0 && busy !== "list" ? (
              <fieldset
                ref={listRef}
                disabled={!canPick}
                className="mt-2 max-h-[min(16rem,32dvh)] min-w-0 overflow-y-auto rounded-[var(--radius-control)] border border-border/60"
              >
                <legend className="sr-only">Available windows</legend>
                {visibleRows.map(({ choice, title, description }) => (
                  <label
                    key={choice.id}
                    className="group flex cursor-pointer items-center gap-3 border-b border-border/60 px-4 py-2 transition-colors last:border-b-0 hover:bg-muted/50 has-checked:bg-muted has-focus-visible:bg-muted [&[draggable=true]]:cursor-grab"
                    draggable={canApprove && !excerpt}
                    onDragStart={(event) => startWindowDrag(event, choice)}
                    onDragEnd={endWindowDrag}
                  >
                    <input
                      type="radio"
                      className="size-4 shrink-0 accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      name={group}
                      checked={selected?.choice.id === choice.id}
                      onChange={() => {
                        if (selection && selection.id !== choice.id) clearPhysicalInput();
                        setSelection(choice);
                        setError("");
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className="line-clamp-2 wrap-anywhere text-sm group-has-checked:line-clamp-none"
                        title={title}
                        dir="auto"
                      >
                        {title}
                      </span>
                      <span className="block wrap-anywhere text-xs text-muted-foreground">
                        {description}
                      </span>
                    </span>
                    {attachedWindowId === choice.id && (
                      <span className="text-xs text-muted-foreground">Attached</span>
                    )}
                  </label>
                ))}
              </fieldset>
            ) : null}
            {statusUnavailable && !error && busy !== "list" && (
              <p className="mt-2 text-sm text-destructive" role="alert">
                Tabs couldn’t check access. Choose Refresh windows before continuing.
              </p>
            )}
            {excerpt && capabilities?.windowSelection === false && busy !== "list" && (
              <p className="mt-2 text-sm text-muted-foreground" role="status">
                Window selection unavailable. {capabilities.details}
              </p>
            )}
            {capabilities && busy !== "list" && !excerpt ? (
              <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                {(!capabilities.windowSelection ||
                  !capabilities.accessibilityActions ||
                  !capabilities.windowCapture ||
                  !foregroundAvailable) && <p>{capabilities.details}</p>}
                <ul className="flex flex-wrap gap-x-3 gap-y-1">
                  {!capabilities.windowSelection && <li>Window selection unavailable</li>}
                  <li>
                    Accessibility actions{" "}
                    {capabilities.accessibilityActions ? "available" : "unavailable"}
                  </li>
                  <li>Window capture {capabilities.windowCapture ? "available" : "unavailable"}</li>
                  {!foregroundAvailable && <li>Physical input unavailable</li>}
                </ul>
              </div>
            ) : null}
            {rows.length > 0 && busy !== "list" && !excerpt ? (
              <div className="mt-3 space-y-2">
                <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <Checkbox
                    className="mt-0.5"
                    aria-labelledby={`${group}-read-only`}
                    aria-describedby={`${group}-access`}
                    checked={readOnly}
                    disabled={!canPick}
                    onCheckedChange={(checked) => setAccess(checked ? "readOnly" : "accessibility")}
                  />
                  <span>
                    <span id={`${group}-read-only`}>Read only</span>
                    <span id={`${group}-access`} className="block text-xs text-muted-foreground">
                      {readOnly
                        ? "The agent can read the whole window but cannot click, type or scroll."
                        : "Turn on to block clicks, edits and scrolling."}
                    </span>
                  </span>
                </label>
                {foregroundAvailable && (
                  <label className="flex cursor-pointer items-start gap-2 text-sm has-disabled:cursor-default has-disabled:text-muted-foreground">
                    <Checkbox
                      className="mt-0.5"
                      aria-labelledby={`${group}-physical`}
                      aria-describedby={showStopHint ? `${group}-stop` : undefined}
                      checked={access === "physical"}
                      disabled={!canPick || readOnly}
                      onCheckedChange={(checked) =>
                        setAccess(checked ? "physical" : "accessibility")
                      }
                    />
                    <span>
                      <span id={`${group}-physical`}>
                        Allow physical mouse and keyboard input while this window is in front
                      </span>
                      {showStopHint && (
                        <span
                          id={`${group}-stop`}
                          className="block scroll-mb-4 text-xs text-muted-foreground"
                          aria-live="polite"
                        >
                          {stopHint}
                        </span>
                      )}
                    </span>
                  </label>
                )}
              </div>
            ) : null}
            {error ? (
              <p className="mt-2 text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            {onOpenSettings &&
              (error === LIST_PERMISSION_DENIED || capabilities?.windowSelection === false) && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="mt-2"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                >
                  Open Computer use settings
                </Button>
              )}
          </DialogPanel>
          <DialogFooter className="shrink-0 flex-row items-center justify-end sm:flex-nowrap">
            {selected && (
              <div id={`${group}-approval`} className="min-w-0 flex-1 text-xs">
                <div className="truncate font-medium" dir="auto" title={selected.title}>
                  {selected.title}
                </div>
                <span className="sr-only">{selected.description}</span>
                <span className="text-muted-foreground">{accessLabel}</span>
              </div>
            )}
            <Button
              ref={reviewTrigger}
              type="button"
              size="sm"
              className="shrink-0"
              aria-describedby={
                selected ? `${group}-approval${showStopHint ? ` ${group}-stop` : ""}` : undefined
              }
              disabled={!canApprove || !selected}
              onClick={() => (excerpt ? reviewSelection() : void send("attach"))}
            >
              {excerpt
                ? "Review selection"
                : busy === "attach"
                  ? "Attaching…"
                  : readOnly
                    ? "Attach read-only"
                    : "Allow and attach"}
            </Button>
          </DialogFooter>
          {review && canReview && review.scope === channelScope && (
            <SelectionReview
              selection={review.selection}
              origin={review.origin}
              returnFocus={reviewTrigger}
              onClose={() => setReview(undefined)}
              onApprove={async (text) => {
                checkDraft?.();
                requireSurfaceAttachmentSlot(location);
                // Never include a title, PID, selector, or live window reference.
                attachToDraft(new File([text], "Selected text.txt", { type: "text/plain" }));
                setOpen(false);
              }}
            />
          )}
        </DialogPopup>
      </Dialog>
      {hint && (
        <span id={hintId} role="status" className="min-w-0 text-muted-foreground">
          {hint}
        </span>
      )}
      {statusUnavailable && enabled ? (
        <>
          <span className="text-muted-foreground" role="status">
            Window access unknown
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={busy !== undefined}
            onClick={() => void send("status")}
          >
            {busy === "status" ? "Checking…" : "Check access"}
          </Button>
        </>
      ) : null}
      {grant ? (
        <>
          {capabilities?.maturity === "preview" && (
            <span
              className="rounded-[var(--radius-control)] border border-border/60 px-1.5 text-muted-foreground"
              title={capabilities.maturityNote}
            >
              Preview
            </span>
          )}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Show attached window"
            title="Bring the attached window to the front"
            disabled={!enabled || busy !== undefined}
            onClick={() => void send("reveal")}
          >
            <ArrowUpRightIcon aria-hidden="true" />
          </Button>
          {!statusUnavailable && (
            <span className="text-muted-foreground" role="status" aria-atomic="true">
              <span>
                {windowAccessLabel(grant, busy, state.activity, isActivePane && activeAgentTurn)}
              </span>
              {lastAction && <span> · {actionLabel(lastAction, state.incompleteView)}</span>}
              {state.incompleteView && !busy && !state.lastAction && (
                <span>
                  {grant.mode === "user"
                    ? " · Tabs couldn’t read the whole window. Add a note to help the agent continue."
                    : activeAgentTurn
                      ? " · Tabs couldn’t compare the window."
                      : " · Tabs couldn’t compare the window. Send a message to continue."}
                </span>
              )}
            </span>
          )}
          {grant.foreground &&
            grant.mode === "agent" &&
            !statusUnavailable &&
            (!state.activity ||
              state.activity === "background" ||
              (state.activity === "foreground" && !activeAgentTurn)) && (
              <span className="text-muted-foreground">Physical input allowed</span>
            )}
          {grant.mode === "user" && (
            <Input
              aria-label="Meaning of the demonstrated window step"
              aria-description="Optional. Describe the step without including private information."
              placeholder="What did this step do? (optional)"
              className="w-56 max-w-full"
              size="sm"
              autoComplete="off"
              readOnly={statusUnavailable || busy === "resume" || busy === "revoke"}
              maxLength={320}
              value={meaning}
              onChange={(event) => setMeaning(event.currentTarget.value)}
              onKeyDown={(event) => {
                // This control is inside the chat form. Only the explicit Return button
                // should return control, and Enter here must never send a chat message.
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                }
              }}
            />
          )}
          <Button
            type="button"
            variant="outline"
            size="xs"
            title={
              grant.mode === "agent"
                ? grant.readOnly
                  ? "Pause the agent’s read-only access to this window."
                  : AGENT_HANDOFF_DESCRIPTIONS.takeOver
                : grant.readOnly
                  ? "Resume read-only access to this window."
                  : AGENT_HANDOFF_DESCRIPTIONS.returnToAgent
            }
            disabled={
              busy === "take" ||
              busy === "resume" ||
              busy === "revoke" ||
              ((!enabled || statusUnavailable) && grant.mode === "user")
            }
            onClick={() => void send(grant.mode === "agent" ? "take" : "resume")}
          >
            {grant.mode === "agent"
              ? AGENT_HANDOFF_LABELS.takeOver
              : AGENT_HANDOFF_LABELS.returnToAgent}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            title={AGENT_HANDOFF_DESCRIPTIONS.stopAgent}
            disabled={busy === "revoke"}
            onClick={() => void send("revoke")}
          >
            {AGENT_HANDOFF_LABELS.stopAgent}
          </Button>
        </>
      ) : null}
      {!open && error ? (
        <span className="text-destructive" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
