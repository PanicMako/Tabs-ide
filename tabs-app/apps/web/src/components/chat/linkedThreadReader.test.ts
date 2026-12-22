import {
  EnvironmentId,
  ThreadId,
  type PeerThreadLiveUpdate,
  type PeerThreadSnapshot,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { PeerThreadAccessError, type ReadableThreadTarget } from "../../connection/peerLinks";
import { readLinkedThread, type LinkedThreadReadState } from "./linkedThreadReader";

const target = {
  environmentId: EnvironmentId.makeUnsafe("peer"),
  threadId: ThreadId.makeUnsafe("thread"),
};
const threadId = target.threadId;

function snapshot(
  title: string,
  snapshotSequence: number,
  options?: { hidden?: boolean; canOperate?: boolean },
) {
  return {
    projection: { thread: { id: threadId, title, deletedAt: null } },
    snapshotSequence,
    historyCursor: null,
    latestLocalTurnOrdinal: null,
    hasMoreHistory: false,
    canOperate: options?.canOperate ?? false,
    isTagHidden: options?.hidden ?? false,
  } as typeof PeerThreadSnapshot.Type;
}

function streams(source: ReadableThreadTarget = target) {
  const states: LinkedThreadReadState[] = [];
  const streamCalls: Array<{
    readonly signal: AbortSignal;
    readonly snapshot: (title: string, sequence: number, canOperate?: boolean) => void;
    readonly update: (value: PeerThreadLiveUpdate) => void;
    readonly end: () => void;
    readonly reject: (error: Error) => void;
  }> = [];
  const dependencies = {
    snapshot:
      vi.fn<
        (
          scope: ReadableThreadTarget,
          signal?: AbortSignal,
        ) => Promise<typeof PeerThreadSnapshot.Type>
      >(),
    stream: vi.fn(
      (
        _: ReadableThreadTarget,
        signal: AbortSignal,
        update: (value: PeerThreadLiveUpdate) => void,
      ) =>
        new Promise<void>((end, reject) => {
          streamCalls.push({
            signal,
            update,
            end,
            reject,
            snapshot: (title, sequence, canOperate = false) => {
              const value = snapshot(title, sequence);
              update({
                type: "thread",
                canOperate,
                item: {
                  kind: "snapshot",
                  snapshotSequence: sequence,
                  projection: value.projection,
                },
              });
            },
          });
        }),
    ),
  };
  return {
    dependencies,
    streamCalls,
    state: () => states.at(-1),
    start: () => readLinkedThread(source, (state) => states.push(state), dependencies),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("clears phone content immediately on stream closure while rechecking the grant", async () => {
  const f = streams({ sharedPhone: true, threadId });
  f.dependencies.snapshot
    .mockResolvedValueOnce(snapshot("Private", 1, { canOperate: true }))
    .mockRejectedValueOnce(new PeerThreadAccessError("No longer shared"));
  const reader = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    f.streamCalls[0]!.snapshot("Private", 2, true);
    expect(f.state()?.snapshot?.canOperate).toBe(true);
    f.streamCalls[0]!.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state()).toMatchObject({ phase: "recovering", snapshot: null });
    await vi.advanceTimersByTimeAsync(750);
    expect(f.state()).toMatchObject({ phase: "denied", snapshot: null });
  } finally {
    reader.dispose();
  }
});

it("keeps the most recent live transcript through a stream close and failed revalidation", async () => {
  const f = streams();
  f.dependencies.snapshot
    .mockResolvedValueOnce(snapshot("Initial", 1))
    .mockRejectedValueOnce(new Error("Source offline"))
    .mockResolvedValueOnce(snapshot("Verified", 3));
  const reader = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state()).toMatchObject({ phase: "connecting" });
    f.streamCalls[0]!.snapshot("Last live", 2);
    f.streamCalls[0]!.end();
    await vi.advanceTimersByTimeAsync(750);
    expect(f.dependencies.stream).toHaveBeenCalledOnce();
    expect(f.state()).toMatchObject({
      phase: "recovering",
      snapshot: { projection: { thread: { title: "Last live" } } },
    });

    reader.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.dependencies.snapshot).toHaveBeenCalledTimes(3);
    expect(f.state()).toMatchObject({
      phase: "connecting",
      snapshot: { projection: { thread: { title: "Last live" } } },
    });
    f.streamCalls[1]!.update({
      type: "thread",
      canOperate: true,
      item: { kind: "event", sequence: 4, event: { threadId } },
    } as PeerThreadLiveUpdate);
    expect(f.state()?.phase).toBe("connecting");
    f.streamCalls[1]!.snapshot("Recovered", 5, true);
    expect(f.state()).toMatchObject({
      phase: "live",
      snapshot: { projection: { thread: { title: "Recovered" } }, canOperate: false },
    });
  } finally {
    reader.dispose();
  }
});

it("drops all cached rows and stops retries when a later HTTP snapshot denies access", async () => {
  const f = streams();
  f.dependencies.snapshot
    .mockResolvedValueOnce(snapshot("Initial", 1))
    .mockRejectedValueOnce(new PeerThreadAccessError("The share ended."));
  const reader = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    f.streamCalls[0]!.snapshot("Last live", 2);
    f.streamCalls[0]!.end();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(f.dependencies.snapshot).toHaveBeenCalledTimes(2);
    expect(f.state()).toMatchObject({ phase: "denied", snapshot: null });
    f.streamCalls[0]!.snapshot("Late output", 8);
    expect(f.state()?.snapshot).toBeNull();
  } finally {
    reader.dispose();
  }
});

it("also drops the snapshot on explicit stream denial and permits a fresh manual recheck", async () => {
  const f = streams();
  f.dependencies.snapshot
    .mockResolvedValueOnce(snapshot("Initial", 1))
    .mockResolvedValueOnce(snapshot("Hidden", 2, { hidden: true }));
  const reader = f.start();
  try {
    await vi.advanceTimersByTimeAsync(0);
    f.streamCalls[0]!.reject(new PeerThreadAccessError("The link was revoked."));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state()).toMatchObject({ phase: "denied", snapshot: null });
    reader.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state()).toEqual({ phase: "hidden", snapshot: null });
    expect(f.dependencies.stream).toHaveBeenCalledOnce();
  } finally {
    reader.dispose();
  }
});

it("aborts and ignores late stream events when the reader is disposed", async () => {
  const f = streams();
  f.dependencies.snapshot.mockResolvedValueOnce(snapshot("Initial", 1));
  const reader = f.start();
  await vi.advanceTimersByTimeAsync(0);
  const previous = f.state();
  reader.dispose();
  expect(f.streamCalls[0]!.signal.aborted).toBe(true);
  f.streamCalls[0]!.snapshot("Late output", 2);
  f.streamCalls[0]!.end();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.state()).toBe(previous);
  expect(f.dependencies.snapshot).toHaveBeenCalledOnce();
});
