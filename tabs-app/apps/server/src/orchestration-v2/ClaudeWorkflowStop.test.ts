import { NodeId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vitest";

import { makeClaudeWorkflowStop } from "./ClaudeWorkflowStop.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import type { ProviderAdapterV2SessionRuntime } from "./ProviderAdapter.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";

const threadId = ThreadId.make("parent-thread");
const subagentId = NodeId.make("workflow");
const providerThread = {
  id: "provider-thread",
  providerSessionId: "session",
  appThreadId: threadId,
  providerInstanceId: "work-claude",
  driver: "claudeAgent",
};
const task = {
  id: subagentId,
  threadId,
  runId: "launch-run",
  providerThreadId: null,
  providerInstanceId: providerThread.providerInstanceId,
  driver: "claudeAgent",
  status: "running",
  origin: "provider_native",
  workflow: { phases: [], agents: [] },
  nativeTaskRef: { driver: "claudeAgent", nativeId: "native-task", strength: "strong" },
};

function fixture(overrides?: {
  readonly deleted?: boolean;
  readonly taskThreadId?: ThreadId;
  readonly runtimeInstanceId?: string;
}) {
  const stopTask = vi.fn(() => Effect.void);
  const runtime = {
    instanceId: overrides?.runtimeInstanceId ?? providerThread.providerInstanceId,
    driver: "claudeAgent",
    providerSessionId: providerThread.providerSessionId,
    stopTask,
  } as unknown as ProviderAdapterV2SessionRuntime;
  const get = vi.fn(() => Effect.succeed(Option.some(runtime)));
  const records = {
    thread: { deletedAt: overrides?.deleted ? "deleted" : null },
    subagents: [{ ...task, threadId: overrides?.taskThreadId ?? threadId }],
    runs: [{ id: task.runId, providerThreadId: providerThread.id }],
    providerThreads: [providerThread],
  };
  const layer = Layer.merge(
    Layer.mock(OrchestratorV2)({
      getThreadRecords: (() =>
        Effect.succeed(records)) as OrchestratorV2["Service"]["getThreadRecords"],
    }),
    Layer.mock(ProviderSessionManagerV2)({ get }),
  );
  return {
    get,
    stopTask,
    run: () =>
      makeClaudeWorkflowStop.pipe(
        Effect.flatMap((stop) => stop({ threadId, subagentId })),
        Effect.result,
        Effect.provide(layer),
        Effect.runPromise,
      ),
  };
}

describe("Claude workflow Stop", () => {
  it("uses the task launch run to find the owning provider thread and stops only the selected task", async () => {
    const { run, get, stopTask } = fixture();
    expect((await run())._tag).toBe("Success");
    expect(get).toHaveBeenCalledExactlyOnceWith(providerThread.providerSessionId);
    expect(stopTask).toHaveBeenCalledExactlyOnceWith({ providerThread, taskId: "native-task" });
  });

  it("refuses deleted parent threads and tasks from a different parent", async () => {
    for (const overrides of [
      { deleted: true },
      { taskThreadId: ThreadId.make("another-thread") },
    ]) {
      const { run, get, stopTask } = fixture(overrides);
      expect((await run())._tag).toBe("Failure");
      expect(get).not.toHaveBeenCalled();
      expect(stopTask).not.toHaveBeenCalled();
    }
  });

  it("refuses a live runtime from a different Claude instance", async () => {
    const { run, stopTask } = fixture({ runtimeInstanceId: "personal-claude" });
    expect((await run())._tag).toBe("Failure");
    expect(stopTask).not.toHaveBeenCalled();
  });
});
