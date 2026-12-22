import { applyOrchestrationV2ProjectionEvent } from "@tabs/client-runtime/state/orchestrationV2Projection";
import type { PeerThreadSnapshot } from "@tabs/contracts";

import {
  getPeerThreadSnapshot,
  PeerThreadAccessError,
  streamPeerThread,
  type ReadableThreadTarget,
} from "../../connection/peerLinks";

type Snapshot = typeof PeerThreadSnapshot.Type;
export type LinkedThreadReadState =
  | { readonly phase: "loading"; readonly snapshot: null }
  | { readonly phase: "connecting" | "live"; readonly snapshot: Snapshot }
  | { readonly phase: "recovering"; readonly snapshot: Snapshot | null; readonly error: unknown }
  | { readonly phase: "denied"; readonly snapshot: null; readonly error: PeerThreadAccessError }
  | { readonly phase: "hidden"; readonly snapshot: null };

export const loadingLinkedThread = { phase: "loading", snapshot: null } as const;

export function readLinkedThread(
  target: ReadableThreadTarget,
  publish: (state: LinkedThreadReadState) => void,
  dependencies = { snapshot: getPeerThreadSnapshot, stream: streamPeerThread },
) {
  let state: LinkedThreadReadState = loadingLinkedThread;
  let attempt: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 750;
  let disposed = false;

  const set = (next: LinkedThreadReadState) => {
    state = next;
    publish(next);
  };

  const stop = () => {
    attempt?.abort();
    attempt = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const deny = (error: PeerThreadAccessError) => {
    if (disposed) return;
    stop();
    set({ phase: "denied", snapshot: null, error });
  };

  function connect() {
    if (disposed) return;
    stop();
    const controller = new AbortController();
    attempt = controller;
    if (state.phase === "denied") set(loadingLinkedThread);
    void run(controller);
  }

  async function run(controller: AbortController) {
    try {
      const verified = await dependencies.snapshot(target, controller.signal);
      if (controller.signal.aborted) return;
      if (
        verified.projection.thread.id !== target.threadId ||
        verified.projection.thread.deletedAt !== null
      ) {
        deny(new PeerThreadAccessError("This link does not have access to that thread."));
        return;
      }
      if (verified.isTagHidden) {
        set({ phase: "hidden", snapshot: null });
        return;
      }
      // Keep the current transcript until the replacement stream sends its own snapshot.
      set({ phase: "connecting", snapshot: state.snapshot ?? verified });
      await dependencies.stream(target, controller.signal, (update) => {
        if (controller.signal.aborted || update.type !== "thread") return;
        const { item } = update;
        if (item.kind === "snapshot") {
          if (
            item.projection.thread.id !== target.threadId ||
            item.projection.thread.deletedAt !== null
          ) {
            deny(new PeerThreadAccessError("This link does not have access to that thread."));
            return;
          }
          backoff = 750;
          set({
            phase: "live",
            snapshot: {
              snapshotSequence: item.snapshotSequence,
              projection: item.projection,
              historyCursor: item.historyCursor ?? null,
              latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null,
              hasMoreHistory: item.hasMoreHistory ?? false,
              ...(item.payloadBudgetExceeded === undefined
                ? {}
                : { payloadBudgetExceeded: item.payloadBudgetExceeded }),
              canOperate: verified.canOperate && update.canOperate,
            },
          });
        } else if (
          item.kind === "event" &&
          item.event.threadId === target.threadId &&
          state.phase === "live" &&
          item.sequence > state.snapshot.snapshotSequence
        ) {
          const projection = applyOrchestrationV2ProjectionEvent(
            state.snapshot.projection,
            item.event,
          );
          if (projection?.thread.deletedAt) {
            deny(new PeerThreadAccessError("This link does not have access to that thread."));
          } else if (projection !== null) {
            set({
              phase: "live",
              snapshot: { ...state.snapshot, projection, snapshotSequence: item.sequence },
            });
          }
        }
      });
      recover(new Error("Live updates ended."));
    } catch (error) {
      recover(error);
    }

    function recover(error: unknown) {
      if (controller.signal.aborted) return;
      if (error instanceof PeerThreadAccessError) {
        deny(error);
        return;
      }
      // A phone stream can end because this specific thread was unshared.
      // Hide its last copy immediately until the server confirms the grant again.
      set({
        phase: "recovering",
        snapshot: "sharedPhone" in target ? null : state.snapshot,
        error,
      });
      timer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15_000);
    }
  }

  connect();
  return {
    retry: connect,
    deny,
    dispose() {
      disposed = true;
      stop();
    },
  };
}
