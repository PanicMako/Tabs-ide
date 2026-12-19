import type { NativeApi, NativeComputerState } from "@tabs/contracts";
import { create } from "zustand";
import { getPrimaryEnvironmentId } from "../connection/environmentApiRegistry";
import { appAtomRegistry } from "../state/atomRegistry";
import { threadsAtom } from "../state/threads";
import type { Thread } from "../types";
import { nativeWindowScope, notifyWindowAccessChanged } from "./nativeWindowHandoff";
import type { SurfaceLocation } from "./threadSurfaceAttachment";

type NativeComputerRequest = NativeApi["server"]["nativeComputer"];

export interface PhysicalInputEntry {
  location: SurfaceLocation;
  activity: "checking_foreground" | "needs_foreground" | "foreground";
}

interface PhysicalInputState {
  entries: Record<string, PhysicalInputEntry>;
}

export const usePhysicalInputStore = create<PhysicalInputState>(() => ({ entries: {} }));

const POLL_MS = 1_500;
// The server grants physical input to at most one agent at a time.
let offscreen: { key: string; stop: () => void } | undefined;

interface StopTarget {
  readonly selector: string;
  readonly request: NativeComputerRequest;
  pending?: Promise<"stopped" | "changed">;
}

// Keep control handles out of the observable title-bar state. A new approval
// must replace the handle even if its activity and conversation are identical.
const stopTargets = new WeakMap<PhysicalInputEntry, StopTarget>();

/** The indicator, background watcher and navigation must agree on one owner.
 * Legacy unscoped threads can belong only to the primary desktop. */
export function physicalInputOwner(threads: readonly Thread[], location: SurfaceLocation) {
  const primary = getPrimaryEnvironmentId();
  const environmentId = location.environmentId ?? primary;
  const matches = (thread: Thread) =>
    thread.id === location.threadId && thread.projectId === location.projectId;
  const owner = threads.find((thread) => matches(thread) && thread.environmentId === environmentId);
  if (owner || (environmentId !== primary && environmentId !== "primary")) return owner;
  return threads.find((thread) => matches(thread) && thread.environmentId === undefined);
}

function setEntry(key: string, entry?: PhysicalInputEntry, target?: StopTarget) {
  usePhysicalInputStore.setState((state) => {
    const previous = state.entries[key];
    const handle = previous && stopTargets.get(previous);
    const same = handle?.selector === target?.selector && handle?.request === target?.request;
    if (same && previous?.activity === entry?.activity) return state;
    const entries = { ...state.entries };
    if (entry && target) {
      stopTargets.set(entry, same && handle ? handle : target);
      entries[key] = entry;
    } else delete entries[key];
    return { entries };
  });
}

/** Stop the displayed grant immediately. Never resolve a replacement from the active chat. */
export async function stopPhysicalInput(entry: PhysicalInputEntry) {
  const key = nativeWindowScope(entry.location);
  const current = () => {
    const live = usePhysicalInputStore.getState().entries[key];
    return live && stopTargets.get(live);
  };
  const target = stopTargets.get(entry);
  if (!target || target !== current()) return "changed" as const;
  if (target.pending) return target.pending;
  const { request, selector } = target;
  const { threadId } = entry.location;
  const stop = async () => {
    // Send Stop first. If the reply was lost, check once without replaying it.
    const state = await request({ op: "revoke", threadId, selector }).catch(() =>
      request({ op: "status", threadId }),
    );
    if (state.grant?.selector === selector) throw new Error("Window access could not be stopped.");
    if (current() === target) {
      if (offscreen?.key === key) offscreen.stop();
      else setEntry(key);
    }
    notifyWindowAccessChanged(key);
    return state.grant ? ("changed" as const) : ("stopped" as const);
  };
  target.pending = stop().finally(() => {
    delete target.pending;
  });
  return target.pending;
}

/** Activity of an agent that is using physical input or holds a foreground window. */
export function physicalInputActivity(
  state: Pick<NativeComputerState, "grant" | "activity">,
): PhysicalInputEntry["activity"] | undefined {
  if (state.grant?.mode !== "agent") return undefined;
  return state.activity === "checking_foreground" ||
    state.activity === "needs_foreground" ||
    state.activity === "foreground"
    ? state.activity
    : undefined;
}

/**
 * The active pane already samples status. After a pane is hidden or unmounted,
 * the shell still knows when its thread is working, even before the first input.
 * Keep one watch for the approved grant and do no network work between turns.
 */
export function publishPhysicalInput(
  location: SurfaceLocation,
  state: NativeComputerState,
  request: NativeComputerRequest,
  view: { visible: boolean; running: boolean; available: boolean },
) {
  const key = nativeWindowScope(location);
  const { grant } = state;
  const approved = grant?.mode === "agent" && grant.foreground;
  if (offscreen?.key === key || approved) offscreen?.stop();
  const target = approved ? { selector: grant.selector, request } : undefined;
  const show = (activity: PhysicalInputEntry["activity"] | undefined) =>
    activity ? setEntry(key, { location, activity }, target) : setEntry(key);
  const working =
    view.running ||
    state.lastAction?.state === "running" ||
    state.lastAction?.state === "verifying";
  show(approved && view.available && working ? physicalInputActivity(state) : undefined);
  if (!approved || view.visible) return;

  let running: boolean | undefined;
  let version = 0;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pause = () => {
    version++;
    running = false;
    clearTimeout(timer);
    show(undefined);
  };
  const stop = () => {
    pause();
    unsubscribe();
    offscreen = undefined;
  };
  const tick = async () => {
    const current = version;
    reading = true;
    try {
      const next = await request({ op: "status", threadId: location.threadId });
      if (current !== version) return;
      const live = next.grant;
      if (
        live?.mode !== "agent" ||
        !live.foreground ||
        live.selector !== grant.selector ||
        live.takeoverId !== grant.takeoverId ||
        live.window.id !== grant.window.id ||
        live.window.pid !== grant.window.pid
      ) {
        stop();
        return;
      }
      show(physicalInputActivity(next));
    } catch {
      if (current === version) show(undefined);
    } finally {
      reading = false;
      if (running) timer = setTimeout(tick, POLL_MS);
    }
  };
  const sync = () => {
    if (offscreen?.stop !== stop) return;
    const thread = physicalInputOwner(appAtomRegistry.get(threadsAtom), location);
    if (!thread || thread.archivedAt) {
      stop();
      return;
    }
    // Shell updates continue after detail subscriptions end. A cached
    // latestTurn can still show the last run as active in a hidden thread.
    const active =
      thread.sidebarWork?.running ??
      (thread.session?.status === "running" || thread.latestTurn?.state === "running");
    if (running === active) return;
    if (!active) return pause();
    running = true;
    if (!reading) timer = setTimeout(tick, POLL_MS);
  };
  const unsubscribe = appAtomRegistry.subscribe(threadsAtom, sync);
  offscreen = { key, stop };
  sync();
}
