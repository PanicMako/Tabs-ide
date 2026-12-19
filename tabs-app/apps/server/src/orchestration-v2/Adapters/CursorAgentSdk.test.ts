import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vitest";

import * as ProviderEventLoggers from "../../provider/ProviderEventLoggers.ts";
import * as CursorAgentSdk from "./CursorAgentSdk.ts";

const cursorSdkMock = vi.hoisted(() => {
  const closeExecutionOrder: Array<string> = [];
  const runOperations: Array<string> = [];
  const updates: unknown[] = [];
  const writes: unknown[] = [];
  const listMessages = vi.fn(async (): Promise<unknown[]> => []);
  let agentCloseFailure: unknown;
  let staleRunActive = false;
  const runWait = vi.fn(async () => ({
    id: "run-cursor-agent-sdk-test",
    requestId: "request-cursor-agent-sdk-test",
    status: "finished",
    result: "ok",
    model: { id: "default" },
    durationMs: 1,
  }));
  const runCancel = vi.fn(async () => {});
  const agentClose = vi.fn(() => {
    closeExecutionOrder.push("sdk:agent.close");
    if (agentCloseFailure !== undefined) {
      throw agentCloseFailure;
    }
  });
  const send = vi.fn(
    async (
      _message: unknown,
      options: { readonly onDelta?: (input: { readonly update: unknown }) => Promise<void> },
    ) => {
      runOperations.push("run.start");
      if (staleRunActive) {
        throw new Error("Agent agent-cursor-agent-sdk-test already has active run");
      }
      for (const update of updates.splice(0)) await options.onDelta?.({ update });
      await options.onDelta?.({
        update: {
          type: "assistant-message-chunk",
          text: "hello",
        },
      });
      return {
        id: "run-cursor-agent-sdk-test",
        agentId: "agent-cursor-agent-sdk-test",
        wait: runWait,
        cancel: runCancel,
      };
    },
  );
  const create = vi.fn(async () => ({
    agentId: "agent-cursor-agent-sdk-test",
    send,
    close: agentClose,
  }));
  const resume = vi.fn(async () => ({
    agentId: "agent-cursor-agent-sdk-test",
    send,
    close: agentClose,
  }));
  const listRuns = vi.fn(async () => {
    runOperations.push("agent.listRuns");
    return {
      items: staleRunActive ? [{ id: "run-stale", status: "running" }] : [],
    };
  });
  const cancelRun = vi.fn(async () => {
    runOperations.push("agent.cancelRun");
    staleRunActive = false;
  });

  return {
    agentClose,
    cancelRun,
    closeExecutionOrder,
    create,
    listRuns,
    resume,
    runOperations,
    runCancel,
    runWait,
    updates,
    writes,
    listMessages,
    send,
    setAgentCloseFailure: (failure: unknown) => {
      agentCloseFailure = failure;
    },
    setStaleRunActive: (active: boolean) => {
      staleRunActive = active;
    },
  };
});

vi.mock("../../provider/cursorSdk.ts", () => ({
  loadCursorSdk: () => ({
    Agent: {
      create: cursorSdkMock.create,
      resume: cursorSdkMock.resume,
      listRuns: cursorSdkMock.listRuns,
      cancelRun: cursorSdkMock.cancelRun,
      messages: {
        list: cursorSdkMock.listMessages,
      },
    },
  }),
}));

const layerTest = CursorAgentSdk.layer.pipe(
  Layer.provide(
    Layer.succeed(ProviderEventLoggers.ProviderEventLoggers, {
      native: {
        filePath: "cursor-agent-sdk-test.log",
        write: (event: unknown) =>
          Effect.sync(() => {
            cursorSdkMock.writes.push(event);
            if (
              typeof event === "object" &&
              event !== null &&
              Reflect.get(Reflect.get(event, "event"), "payload")?.type === "agent.close"
            ) {
              cursorSdkMock.closeExecutionOrder.push("protocol:agent.close");
            }
          }),
        close: () => Effect.void,
      },
      canonical: undefined,
    }),
  ),
  Layer.provide(NodeServices.layer),
);

describe("CursorAgentSdkRunner", () => {
  it.effect("keeps desktop calls and replayed screen data out of live diagnostics", () =>
    Effect.gen(function* () {
      const update = {
        type: "tool-call-completed",
        modelCallId: "native-model-call",
        callId: "desktop",
        toolCall: {
          type: "mcp",
          args: {
            providerIdentifier: "t3-code",
            toolName: "computer_type",
            args: { text: "private-keystrokes" },
          },
          result: {
            status: "success",
            value: { content: [{ type: "text", text: "private-window" }] },
          },
        },
      };
      cursorSdkMock.writes.length = 0;
      cursorSdkMock.updates.push(update);
      cursorSdkMock.listMessages.mockResolvedValueOnce([{ content: "private-replay" }]);
      cursorSdkMock.runWait.mockResolvedValueOnce({
        id: "run-desktop",
        requestId: "request-desktop",
        status: "finished",
        result: "private-readback",
        model: { id: "default" },
        durationMs: 1,
      });
      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "create",
        options: { model: { id: "default" }, mode: "agent", local: { cwd: process.cwd() } },
        threadId: ThreadId.make("thread-cursor-desktop-test"),
        providerSessionId: ProviderSessionId.make("provider-cursor-desktop-test"),
      });
      const updates: unknown[] = [];
      const run = yield* session.send({
        message: "private-desktop-prompt",
        onDelta: (delta) =>
          Effect.sync(() => {
            updates.push(delta);
          }),
      });
      assert.equal((yield* run.wait).result, "private-readback");
      assert.include(JSON.stringify(yield* session.listMessages), "private-replay");
      assert.deepEqual(updates[0], update);
      const logged = JSON.stringify(cursorSdkMock.writes);
      assert.include(logged, "tool-call-completed");
      assert.include(logged, "finished");
      assert.include(logged, "agent.messages");
      assert.notInclude(logged, "private-");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("leaves a resumed agent alone when its next send succeeds", () =>
    Effect.gen(function* () {
      cursorSdkMock.runOperations.length = 0;
      cursorSdkMock.setStaleRunActive(false);

      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "resume",
        agentId: "agent-cursor-agent-sdk-test",
        options: { model: { id: "default" }, mode: "agent", local: { cwd: process.cwd() } },
        threadId: ThreadId.make("thread-cursor-agent-sdk-normal-resume-test"),
        providerSessionId: ProviderSessionId.make(
          "provider-session-cursor-agent-sdk-normal-resume-test",
        ),
      });
      const run = yield* session.send({ message: "continue" });
      yield* run.wait;

      assert.deepStrictEqual(cursorSdkMock.runOperations, ["run.start"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("retries a resumed send after cancelling its abandoned local run", () =>
    Effect.gen(function* () {
      cursorSdkMock.runOperations.length = 0;
      cursorSdkMock.listRuns.mockClear();
      cursorSdkMock.cancelRun.mockClear();
      cursorSdkMock.setStaleRunActive(true);

      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "resume",
        agentId: "agent-cursor-agent-sdk-test",
        options: { model: { id: "default" }, mode: "agent", local: { cwd: process.cwd() } },
        threadId: ThreadId.make("thread-cursor-agent-sdk-stale-run-test"),
        providerSessionId: ProviderSessionId.make(
          "provider-session-cursor-agent-sdk-stale-run-test",
        ),
      });
      assert.deepStrictEqual(cursorSdkMock.runOperations, []);
      const run = yield* session.send({ message: "continue" });
      yield* run.wait;

      assert.deepStrictEqual(cursorSdkMock.runOperations, [
        "run.start",
        "agent.listRuns",
        "agent.cancelRun",
        "run.start",
      ]);
      assert.deepStrictEqual(cursorSdkMock.listRuns.mock.calls[0], [
        "agent-cursor-agent-sdk-test",
        { runtime: "local", cwd: process.cwd(), limit: 1 },
      ]);
      assert.deepStrictEqual(cursorSdkMock.cancelRun.mock.calls[0], [
        "run-stale",
        {
          runtime: "local",
          cwd: process.cwd(),
        },
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("logs agent.close before invoking the Cursor SDK", () =>
    Effect.gen(function* () {
      cursorSdkMock.agentClose.mockClear();
      cursorSdkMock.closeExecutionOrder.length = 0;
      cursorSdkMock.setAgentCloseFailure(undefined);

      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "create",
        options: {
          model: { id: "default" },
          mode: "agent",
          local: {
            cwd: process.cwd(),
          },
        },
        threadId: ThreadId.make("thread-cursor-agent-sdk-close-order-test"),
        providerSessionId: ProviderSessionId.make(
          "provider-session-cursor-agent-sdk-close-order-test",
        ),
      });

      cursorSdkMock.closeExecutionOrder.length = 0;
      yield* session.close;

      assert.deepStrictEqual(cursorSdkMock.closeExecutionOrder, [
        "protocol:agent.close",
        "sdk:agent.close",
      ]);
      assert.equal(cursorSdkMock.agentClose.mock.calls.length, 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("logs agent.close even when the Cursor SDK close fails", () =>
    Effect.gen(function* () {
      cursorSdkMock.agentClose.mockClear();
      cursorSdkMock.closeExecutionOrder.length = 0;
      const closeFailure = new Error("agent close failed");
      cursorSdkMock.setAgentCloseFailure(closeFailure);

      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "create",
        options: {
          model: { id: "default" },
          mode: "agent",
          local: {
            cwd: process.cwd(),
          },
        },
        threadId: ThreadId.make("thread-cursor-agent-sdk-close-failure-test"),
        providerSessionId: ProviderSessionId.make(
          "provider-session-cursor-agent-sdk-close-failure-test",
        ),
      });

      cursorSdkMock.closeExecutionOrder.length = 0;
      const error = yield* Effect.flip(session.close);

      assert.instanceOf(error, CursorAgentSdk.CursorAgentSdkRunnerError);
      assert.equal(error.method, "agent.close");
      assert.strictEqual(error.cause, closeFailure);
      assert.deepStrictEqual(cursorSdkMock.closeExecutionOrder, [
        "protocol:agent.close",
        "sdk:agent.close",
      ]);
      assert.equal(cursorSdkMock.agentClose.mock.calls.length, 1);
      cursorSdkMock.setAgentCloseFailure(undefined);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("surfaces interaction callback failures through run.wait", () =>
    Effect.gen(function* () {
      cursorSdkMock.create.mockClear();
      cursorSdkMock.runWait.mockClear();
      cursorSdkMock.send.mockClear();

      const runner = yield* CursorAgentSdk.CursorAgentSdkRunner;
      const session = yield* runner.open({
        operation: "create",
        options: {
          model: { id: "default" },
          mode: "agent",
          local: {
            cwd: process.cwd(),
            autoReview: false,
            sandboxOptions: { enabled: false },
            enableAgentRetries: true,
          },
        },
        threadId: ThreadId.make("thread-cursor-agent-sdk-test"),
        providerSessionId: ProviderSessionId.make("provider-session-cursor-agent-sdk-test"),
      });

      const callbackFailure = new Error("delta callback failed");
      const run = yield* session.send({
        message: "hello",
        onDelta: () => Effect.fail(callbackFailure),
      });

      const error = yield* Effect.flip(run.wait);

      assert.instanceOf(error, CursorAgentSdk.CursorAgentSdkRunnerError);
      assert.equal(error.method, "run.wait");
      assert.strictEqual(error.cause, callbackFailure);
      assert.equal(cursorSdkMock.create.mock.calls.length, 1);
      assert.equal(cursorSdkMock.send.mock.calls.length, 1);
      assert.equal(cursorSdkMock.runWait.mock.calls.length, 1);
    }).pipe(Effect.provide(layerTest)),
  );
});
