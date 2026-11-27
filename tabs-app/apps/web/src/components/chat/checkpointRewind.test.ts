import { CommandId, ThreadId, type EnvironmentApi } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { checkpointRewindTargets, waitForCheckpointRewind } from "./checkpointRewind";

const threadId = ThreadId.make("thread");
const requestId = CommandId.make("rewind");
const firstRun = {
  id: "first",
  ordinal: 1,
  status: "completed",
  userMessageId: "first-message",
  startedAt: "2026-05-01T00:00:00Z",
  providerThreadId: "provider",
  activeAttemptId: "attempt",
};
const baseline = {
  id: "baseline",
  scopeId: "root",
  ordinalWithinScope: 0,
  appRunOrdinal: null,
  status: "missing",
};
const projection = {
  thread: {
    id: threadId,
    activeProviderThreadId: "provider",
    modelSelection: { instanceId: "codex" },
  },
  providerThreads: [{ id: "provider", providerInstanceId: "codex", providerSessionId: "session" }],
  providerTurns: [{ providerThreadId: "provider", runAttemptId: "attempt", id: "turn" }],
  providerSessions: [],
  attempts: [],
  checkpointScopes: [{ id: "root", kind: "root_run", advancesAppRunCount: true }],
  checkpoints: [
    baseline,
    { ...baseline, id: "prior-run", appRunOrdinal: 1, status: "ready" },
    { ...baseline, id: "stale", appRunOrdinal: 2, status: "stale" },
  ],
  runs: [
    firstRun,
    {
      ...firstRun,
      id: "removed",
      ordinal: 2,
      status: "rolled_back",
      userMessageId: "removed-message",
    },
    { ...firstRun, id: "latest", ordinal: 3, userMessageId: "latest-message" },
  ],
} as unknown as NonNullable<Parameters<typeof checkpointRewindTargets>[0]>;

it("uses the preceding visible run across an ordinal gap and offers the missing baseline for conversation-only rewind", () => {
  const targets = [...checkpointRewindTargets(projection)];
  expect(targets.map(([messageId, { checkpoint }]) => [messageId, checkpoint.id])).toEqual([
    ["first-message", "baseline"],
    ["latest-message", "prior-run"],
  ]);
});

it.each([undefined, "The provider could not rewind."])(
  "waits past the dispatch receipt and handles completion with failure %s",
  async (failure) => {
    type Orchestration = EnvironmentApi["orchestration"];
    type Observer = Parameters<Orchestration["subscribeThread"]>[1];
    let observer: Observer = () => {};
    const unsubscribe = vi.fn();
    const api: Pick<Orchestration, "dispatchCommand" | "subscribeThread"> = {
      dispatchCommand: vi.fn(async () => ({ sequence: 1 })),
      subscribeThread: (_input, callback) => {
        observer = callback;
        return unsubscribe;
      },
    };
    const send = (rollbackPending: boolean) =>
      observer({
        kind: "snapshot",
        projection: {
          ...projection,
          thread: {
            ...projection.thread,
            rollbackRequestId: requestId,
            rollbackPending,
            ...(failure && !rollbackPending
              ? { rollbackFailure: { requestId, message: failure } }
              : {}),
          },
        },
      } as Parameters<Observer>[0]);
    const target = [...checkpointRewindTargets(projection).values()][0]!;
    const result = waitForCheckpointRewind({
      api,
      threadId,
      target,
      requestId,
      restoreFiles: false,
    });
    send(true);
    await Promise.resolve();
    expect(unsubscribe).not.toHaveBeenCalled();
    send(false);
    if (failure) await expect(result).rejects.toThrow(failure);
    else await expect(result).resolves.toBeUndefined();
    expect(api.dispatchCommand).toHaveBeenCalledWith({
      type: "checkpoint.rollback",
      commandId: requestId,
      threadId,
      scopeId: "root",
      checkpointId: "baseline",
      restoreFiles: false,
    });
    expect(unsubscribe).toHaveBeenCalledOnce();
  },
);
