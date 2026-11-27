import { NodeId, RunId, ThreadId } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vitest";
import { EffectOutboxV2, type OrchestrationEffectV2 } from "./EffectOutbox.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import type { ProviderAdapterV2SessionRuntime } from "./ProviderAdapter.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { makeSubagentStop } from "./SubagentStop.ts";

const threadId = ThreadId.make("parent");
const subagentId = NodeId.make("selected");
const runId = RunId.make("launch");
const startedAt = DateTime.makeUnsafe("2026-11-27T00:00:00Z");
const input = { threadId, subagentId, runId, startedAt };
const providerThread = {
  id: "launch-provider-thread",
  providerSessionId: "launch-session",
  appThreadId: threadId,
  providerInstanceId: "work-claude",
  driver: "claudeAgent",
  nativeThreadRef: { driver: "claudeAgent", strength: "strong", nativeId: "native-thread" },
};
const task = {
  id: subagentId,
  threadId,
  runId,
  startedAt,
  status: "running",
  origin: "provider_native",
  providerInstanceId: providerThread.providerInstanceId,
  providerThreadId: "read-only-child-transcript",
  driver: "claudeAgent",
  nativeTaskRef: { driver: "claudeAgent", strength: "strong", nativeId: "selected-native-task" },
};

function fixture(options?: {
  readonly task?: Partial<typeof task> & { childThreadId?: ThreadId };
  readonly runtime?: Partial<ProviderAdapterV2SessionRuntime>;
  readonly effects?: readonly OrchestrationEffectV2[];
  readonly missingRuntime?: boolean;
}) {
  const stopSubagent = vi.fn(() => Effect.void);
  const dispatch = vi.fn(() => Effect.succeed({ sequence: 1, storedEvents: [] }));
  const runtime = {
    instanceId: providerThread.providerInstanceId,
    providerSessionId: providerThread.providerSessionId,
    driver: providerThread.driver,
    stopSubagent,
    ...options?.runtime,
  } as unknown as ProviderAdapterV2SessionRuntime;
  const get = vi.fn(() =>
    Effect.succeed(options?.missingRuntime ? Option.none() : Option.some(runtime)),
  );
  const records = {
    thread: { deletedAt: null },
    subagents: [{ ...task, ...options?.task }],
    runs: [{ id: runId, threadId, providerThreadId: providerThread.id }],
    providerThreads: [providerThread],
  };
  const listByCommandId = vi.fn(() => Effect.succeed(options?.effects ?? []));
  const layer = Layer.mergeAll(
    Layer.mock(OrchestratorV2)({
      getThreadRecords: (() =>
        Effect.succeed(records)) as OrchestratorV2["Service"]["getThreadRecords"],
      dispatch,
    }),
    Layer.mock(ProviderSessionManagerV2)({ get }),
    Layer.mock(EffectOutboxV2)({ listByCommandId }),
  );
  return {
    dispatch,
    get,
    stopSubagent,
    run: (target = input) =>
      makeSubagentStop.pipe(
        Effect.flatMap((stop) => stop(target)),
        Effect.result,
        Effect.provide(layer),
        Effect.runPromise,
      ),
  };
}

describe("individual Stop requests", () => {
  it("routes the native task through its launch run and owning session", async () => {
    const { run, get, stopSubagent, dispatch } = fixture();
    expect((await run())._tag).toBe("Success");
    expect(get).toHaveBeenCalledExactlyOnceWith(providerThread.providerSessionId);
    expect(stopSubagent).toHaveBeenCalledExactlyOnceWith({
      providerThread,
      task,
      taskId: task.nativeTaskRef.nativeId,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects weak and stale native task identity before a runtime lookup", async () => {
    const weak = fixture({
      task: { nativeTaskRef: { ...task.nativeTaskRef, strength: "weak" } },
    });
    expect(await weak.run()).toMatchObject({ _tag: "Failure", failure: { reason: "unavailable" } });
    expect(weak.get).not.toHaveBeenCalled();
    const stale = fixture();
    expect(await stale.run({ ...input, startedAt: DateTime.makeUnsafe(0) })).toMatchObject({
      _tag: "Failure",
      failure: { reason: "not-running" },
    });
    expect(stale.get).not.toHaveBeenCalled();
  });

  it("rejects a missing owning runtime and a runtime from another provider instance", async () => {
    for (const config of [
      { missingRuntime: true },
      { runtime: { instanceId: "wrong-instance" } as ProviderAdapterV2SessionRuntime },
    ]) {
      const { run, stopSubagent } = fixture(config);
      expect(await run()).toMatchObject({ _tag: "Failure", failure: { reason: "unavailable" } });
      expect(stopSubagent).not.toHaveBeenCalled();
    }
  });

  it("surfaces a recorded child interrupt failure after managed Stop dispatch", async () => {
    const { run, dispatch, get } = fixture({
      task: { origin: "app_owned", childThreadId: ThreadId.make("child") },
      effects: [
        {
          status: "failed",
          request: { type: "provider-turn.interrupt" },
          lastError: "Adapter interrupt failed.",
        } as OrchestrationEffectV2,
      ],
    });
    expect(await run()).toMatchObject({ _tag: "Failure", failure: { reason: "stop-failed" } });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "subagent.stop",
        parentThreadId: threadId,
        subagentId,
        threadId: "child",
      }),
    );
    expect(get).not.toHaveBeenCalled();
  });
});
