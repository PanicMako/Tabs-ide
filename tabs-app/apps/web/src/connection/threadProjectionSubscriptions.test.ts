import {
  EnvironmentId,
  ThreadId,
  type NativeApi,
  type OrchestrationV2ThreadProjection,
} from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import {
  preloadThreadProjection,
  subscribeThreadProjection,
} from "./threadProjectionSubscriptions";
import { loadCachedThreadProjection, saveCachedThreadProjection } from "./threadProjectionCache";

vi.mock("./threadProjectionCache", { spy: true });

function createConnection() {
  const stop = vi.fn();
  const subscribeThread = vi.fn<NativeApi["orchestration"]["subscribeThread"]>(
    (_input, _callback) => stop,
  );
  const api = { orchestration: { subscribeThread } } as unknown as NativeApi;
  return { api, subscribeThread, stop };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("passes a prefetched projection to the chat over the same socket subscription", () => {
  vi.useFakeTimers();
  const { api, subscribeThread, stop } = createConnection();
  const threadId = ThreadId.makeUnsafe("selected");
  const projection = { thread: { id: threadId } } as OrchestrationV2ThreadProjection;
  preloadThreadProjection(api, threadId);
  subscribeThread.mock.calls[0]![1]({ kind: "snapshot", snapshotSequence: 1, projection });

  const receive = vi.fn();
  const release = subscribeThreadProjection(api, threadId, receive);
  expect(receive).toHaveBeenCalledExactlyOnceWith(projection, null);
  expect(subscribeThread).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(stop).not.toHaveBeenCalled();
  release();
  expect(stop).toHaveBeenCalledOnce();
});

it("caps abandoned selections and removes their subscriptions after the idle timeout", () => {
  vi.useFakeTimers();
  const { api, subscribeThread, stop } = createConnection();
  for (const id of ["first", "second", "third"]) {
    preloadThreadProjection(api, ThreadId.makeUnsafe(id));
  }
  expect(subscribeThread).toHaveBeenCalledTimes(3);
  expect(stop).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(stop).toHaveBeenCalledTimes(3);
});

it("paints the saved transcript and confirms the live cursor before publishing it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("indexedDB", {});
  const { api, subscribeThread } = createConnection();
  const threadId = ThreadId.makeUnsafe("cached-thread");
  const environmentId = EnvironmentId.makeUnsafe("cache-env");
  const projection = { thread: { id: threadId } } as OrchestrationV2ThreadProjection;
  vi.mocked(loadCachedThreadProjection).mockResolvedValue({ snapshotSequence: 25, projection });
  vi.mocked(saveCachedThreadProjection).mockResolvedValue(undefined);
  const receive = vi.fn();
  const onCachedProjection = vi.fn();
  const release = subscribeThreadProjection(api, threadId, receive, false, {
    environmentId,
    onCachedProjection,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(onCachedProjection).toHaveBeenCalledExactlyOnceWith(projection);
  expect(receive).not.toHaveBeenCalled();
  expect(subscribeThread.mock.calls[0]?.[0]).toEqual({
    threadId,
    afterSequence: 25,
    requestCompletionMarker: true,
    acceptBoundedSnapshot: true,
  });
  subscribeThread.mock.calls[0]![1]({ kind: "synchronized" });
  expect(receive).toHaveBeenCalledExactlyOnceWith(projection, null);
  release();
});
