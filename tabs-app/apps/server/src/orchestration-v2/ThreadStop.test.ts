import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { OrchestrationEffectRequestV2, layer as layerOutbox } from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { makeSubagentStop } from "./SubagentStop.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapterV2Shape;
const layerDatabase = SqlitePersistence.layerMemory;
// No effect worker: runs stay unstarted, so Stop ends them without a provider.
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "thread-stop" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

const encodeEffectRequest = Schema.encodeSync(Schema.fromJsonString(OrchestrationEffectRequestV2));

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

/** Delegates `task` from the parent's latest run and returns the child thread. */
const delegate = (parentThreadId: ThreadId, task: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${task}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    return projection.subagents.find((candidate) => candidate.prompt === task)!.childThreadId!;
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

it.effect("Stop ends watches, holds queues, and stops the delegated tasks under the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const parentThreadId = ThreadId.make("thread:stop-parent");
    yield* createWatchingThread(parentThreadId, 1);
    yield* send(parentThreadId, "first", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, "child task");
    // The parent owns its pull requests; a delegated task cannot watch one.
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(childThreadId, 2))));
    const grandchildThreadId = yield* delegate(childThreadId, "grandchild task");
    yield* send(childThreadId, "child follow-up", "queue_after_active");

    // The run that delegated the child ends before the run the user stops, so
    // only a Stop that covers earlier runs keeps the stopped child from waking it.
    const now = yield* DateTime.now;
    const firstRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-parent:first-run-completed"),
      type: "run.updated",
      threadId: parentThreadId,
      runId: firstRun.id,
      occurredAt: now,
      payload: { ...firstRun, status: "completed", completedAt: now },
    });
    yield* send(parentThreadId, "second", "start_immediately");
    const secondRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;

    const stopCommandId = CommandId.make("stop-parent");
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: stopCommandId,
      threadId: parentThreadId,
      runId: secondRun.id,
      holdQueue: true,
    });

    assert.deepEqual(yield* threadState(parentThreadId), {
      runs: ["completed", "interrupted"],
      watched: [],
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.equal(parent.subagents[0]?.completionDelivery?.state, "disposed");
    const effects = yield* sql<{ readonly effect_type: string }>`
      SELECT effect_type FROM orchestration_v2_effect_outbox WHERE command_id = ${stopCommandId}
    `;
    assert.include(
      effects.map((row) => row.effect_type),
      "delegated-tasks.stop",
    );

    // What the delegated-tasks.stop effect runs once the Stop commits.
    yield* threads.stopDelegatedTasks({ threadId: parentThreadId, commandId: stopCommandId });
    assert.deepEqual(yield* threadState(childThreadId), {
      runs: ["interrupted", "queued:held"],
      watched: [],
    });
    assert.deepEqual((yield* threadState(grandchildThreadId)).runs, ["interrupted"]);

    // A retried effect stops nothing twice.
    yield* threads.stopDelegatedTasks({ threadId: parentThreadId, commandId: stopCommandId });
    assert.deepEqual((yield* threadState(childThreadId)).runs, ["interrupted", "queued:held"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([false, true])(
  "admission of a delegated restart with parent Stop recorded: %s",
  (stop) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parentId = ThreadId.make("thread:stop-parent-before-delegated-restart");
      yield* createWatchingThread(parentId, 4);
      yield* send(parentId, "delegate", "start_immediately");
      const childId = yield* delegate(parentId, "recoverable child");
      const parent = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;
      const child = (yield* orchestrator.getThreadProjection(childId)).runs[0]!;
      if (stop) {
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop-parent-before-delegated-restart"),
          threadId: parentId,
          runId: parent.id,
          holdQueue: true,
        });
      }
      // Restart interrupts the child before the parent's Stop effect reaches it.
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:delegated-restart-reconcile"),
        type: "run.updated",
        threadId: childId,
        runId: child.id,
        occurredAt: now,
        payload: { ...child, status: "cancelled", completedAt: now },
      });
      const before = yield* orchestrator.getThreadProjection(childId);
      assert.isFalse(before.turnItems.some((item) => item.type === "run_interrupt_request"));

      const messageId = MessageId.make("message:stale-delegated-restart");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("stale-delegated-restart"),
        threadId: childId,
        messageId,
        text: "Continue where you left off.",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "start_immediately" },
        restartContinuationOfRunId: child.id,
      });
      const after = yield* orchestrator.getThreadProjection(childId);
      assert.lengthOf(after.runs, stop ? 1 : 2);
      assert.equal(
        after.messages.some((message) => message.id === messageId),
        !stop,
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "thread.stop ends an idle thread's watches and accepts a thread with nothing to stop",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:stop-idle");
      yield* createWatchingThread(threadId, 3);

      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-idle"),
        threadId,
      });
      assert.deepEqual(yield* threadState(threadId), { runs: [], watched: [] });

      const again = yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-idle-again"),
        threadId,
      });
      assert.lengthOf(again.storedEvents, 0);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a run Stop reached cannot delegate or start a watch, even after it ends", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-barrier");
    yield* createWatchingThread(threadId, 4);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = { ...(yield* orchestrator.getThreadProjection(threadId)).runs[0]!, startedAt: now };
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:running"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "running" },
    });
    // A queued message the user cancelled does not count as the latest run.
    yield* send(threadId, "queued", "queue_after_active");
    const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel-queued"),
      threadId,
      runId: queued.id,
    });
    // Stop reached the run, but its provider has not stopped it yet.
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:interrupt-request"),
      type: "turn-item.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("turn-item:stop-barrier:interrupt-request"),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId!,
        providerThreadId: run.providerThreadId!,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1_000,
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: "Stop",
      },
    });

    assert.isTrue(Exit.isFailure(yield* Effect.exit(delegate(threadId, "late task"))));
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 5))));

    // A slow watch_pull_request call can land after the stopped run ended.
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:interrupted"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "interrupted", completedAt: now },
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 5))));
    assert.deepEqual(yield* threadState(threadId), {
      runs: ["interrupted", "cancelled"],
      watched: [4],
    });

    // The user can still stop and restart a watch by hand.
    for (const watching of [false, true]) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`manual-watch:${watching}`),
        threadId,
        ...pullRequest(4),
        watching,
      });
    }
    assert.deepEqual((yield* threadState(threadId)).watched, [4]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "Force stop settles the selected run and leaves its successor and outbox lease alone",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:force-stop-target");
      yield* createWatchingThread(threadId, 36);
      yield* send(threadId, "first", "start_immediately");
      yield* send(threadId, "next", "queue_after_active");
      const [first, next] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      const at = DateTime.formatIso(yield* DateTime.now);
      for (const run of [first!, next!]) {
        yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          ${`force-stop-test:${run.id}`}, 'command:force-stop-test', ${threadId},
          'provider-runtime.continue',
          ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: run.id })},
          'running', 1, ${at}, ${at}, ${at}
        )
      `;
      }

      assert.deepEqual(yield* threads.forceStopThread({ threadId, runId: first!.id }), {
        outcome: "released",
        sharedWithThreadIds: [],
      });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs.find((run) => run.id === first!.id)?.status, "interrupted");
      assert.isTrue(
        stopped.turnItems.some(
          (item) => item.runId === first!.id && item.type === "run_interrupt_result",
        ),
      );
      const rows = yield* sql<{ readonly effect_id: string; readonly status: string }>`
      SELECT effect_id, status FROM orchestration_v2_effect_outbox
      WHERE command_id = 'command:force-stop-test'
    `;
      const statuses = new Map(rows.map((row) => [row.effect_id, row.status]));
      assert.equal(statuses.get(`force-stop-test:${first!.id}`), "cancelled");
      assert.equal(statuses.get(`force-stop-test:${next!.id}`), "running");
      yield* orchestrator.resumeQueuedRuns;
      const successor = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === next!.id,
      );
      assert.equal(successor?.status, "starting");
      const refused = yield* Effect.flip(threads.forceStopThread({ threadId, runId: first!.id }));
      assert.equal(refused.reason, "superseded");
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find((run) => run.id === next!.id)
          ?.status,
        "starting",
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("Force stop settles a running turn that will never report a terminal event", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:force-stop-running-turn");
    yield* createWatchingThread(threadId, 37);
    yield* send(threadId, "first", "start_immediately");
    const projection = yield* orchestrator.getThreadProjection(threadId);
    const run = projection.runs[0]!;
    const attempt = projection.attempts[0]!;
    const node = projection.nodes.find((candidate) => candidate.id === run.rootNodeId)!;
    const now = yield* DateTime.now;
    const turnId = ProviderTurnId.make("turn:force-stop-running");
    const base = { threadId, runId: run.id, occurredAt: now };
    yield* projections.apply({
      ...base,
      id: EventId.make("event:force-stop-running:run"),
      type: "run.updated",
      payload: { ...run, status: "running", startedAt: now },
    });
    yield* projections.apply({
      ...base,
      id: EventId.make("event:force-stop-running:attempt"),
      type: "run-attempt.updated",
      payload: { ...attempt, status: "running", providerTurnId: turnId, startedAt: now },
    });
    yield* projections.apply({
      ...base,
      id: EventId.make("event:force-stop-running:node"),
      type: "node.updated",
      payload: { ...node, status: "running", providerTurnId: turnId, startedAt: now },
    });
    yield* projections.apply({
      ...base,
      id: EventId.make("event:force-stop-running:turn"),
      type: "provider-turn.updated",
      payload: {
        id: turnId,
        providerThreadId: run.providerThreadId!,
        nodeId: node.id,
        runAttemptId: attempt.id,
        ordinal: 1,
        nativeTurnRef: null,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });
    const at = DateTime.formatIso(now);
    const target = {
      providerSessionId: ProviderSessionId.make("session:force-stop-running"),
      providerThreadId: run.providerThreadId!,
      providerTurnId: turnId,
    };
    for (const request of [
      { type: "provider-turn.interrupt", ...target },
      {
        type: "provider-turn.restart",
        ...target,
        runId: RunId.make("run:successor"),
        interruptedAttemptId: attempt.id,
      },
    ] as const) {
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          ${`effect:force-stop:${request.type}`}, 'command:force-stop-running', ${threadId},
          ${request.type}, ${encodeEffectRequest(request)}, 'running', 1, ${at}, ${at}, ${at}
        )
      `;
    }
    yield* threads.forceStopThread({ threadId, runId: run.id });
    const effects = yield* sql<{ readonly effect_type: string; readonly status: string }>`
      SELECT effect_type, status FROM orchestration_v2_effect_outbox
      WHERE command_id = 'command:force-stop-running'
    `;
    const statuses = new Map(effects.map((effect) => [effect.effect_type, effect.status]));
    assert.equal(statuses.get("provider-turn.interrupt"), "cancelled");
    assert.equal(statuses.get("provider-turn.restart"), "running");
    const stopped = yield* orchestrator.getThreadProjection(threadId);
    assert.equal(stopped.runs[0]?.status, "interrupted");
    assert.equal(stopped.attempts[0]?.status, "interrupted");
    assert.equal(
      stopped.nodes.find((candidate) => candidate.id === node.id)?.status,
      "interrupted",
    );
    assert.equal(stopped.providerTurns.find((turn) => turn.id === turnId)?.status, "interrupted");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("thread.stop keeps a restart continuation of the stopped run from starting", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:stop-restart");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    // A server restart cut the run before its provider started; its continuation is pending.
    yield* projections.apply({
      id: EventId.make("event:stop-restart:cancelled"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "cancelled", startedAt: null, completedAt: now },
    });
    const at = DateTime.formatIso(now);
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      ) VALUES (
        ${`effect:restart-continuation:${run.id}`}, 'command:restart', ${threadId},
        'provider-runtime.continue',
        ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: run.id })},
        'pending', 0, ${at}, ${at}, ${at}
      )
    `;

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-restart"),
      threadId,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("restart-continuation"),
      threadId,
      messageId: MessageId.make("message:restart-continuation"),
      text: "Continue.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
      restartContinuationOfRunId: run.id,
    });
    assert.deepEqual(yield* threadState(threadId), { runs: ["cancelled"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["thread.stop", "run.interrupt"] as const)(
  "a successful %s blocks a newer restart continuation when completion timestamps tie",
  (stopType) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:stop-resumed-queue");
      yield* createWatchingThread(threadId, 12);
      yield* send(threadId, "first", "start_immediately");
      yield* send(threadId, "queued", "queue_after_active");
      const now = yield* DateTime.now;
      const [first, queued] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.isDefined(first);
      assert.isDefined(queued);
      for (const run of [first!, queued!]) {
        yield* projections.apply({
          id: EventId.make(`event:stop-resumed-queue:hold:${run.id}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload:
            run.id === first!.id
              ? { ...run, status: "completed", completedAt: now }
              : { ...run, queueHeld: true },
        });
      }
      // A later turn runs ahead of the held queue, then recovery cancels it.
      yield* send(threadId, "restart source", "start_immediately");
      const source = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* projections.apply({
        id: EventId.make("event:stop-resumed-queue:restart-cancelled"),
        type: "run.updated",
        threadId,
        runId: source.id,
        occurredAt: now,
        payload: { ...source, status: "cancelled", startedAt: now, completedAt: now },
      });
      const at = DateTime.formatIso(now);
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          ${`effect:restart-continuation:${source.id}`}, 'command:restart', ${threadId},
          'provider-runtime.continue',
          ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: source.id })},
          'pending', 0, ${at}, ${at}, ${at}
        )
      `;
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-older-queue"),
        threadId,
      });
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id === queued!.id,
        )?.status,
        "starting",
      );
      yield* orchestrator.dispatch(
        stopType === "thread.stop"
          ? { type: "thread.stop", commandId: CommandId.make("stop-resumed-queue"), threadId }
          : {
              type: "run.interrupt",
              commandId: CommandId.make("stop-resumed-queue"),
              threadId,
              runId: queued!.id,
              holdQueue: true,
            },
      );
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      const interrupted = stopped.runs.find((run) => run.id === queued!.id)!;
      assert.equal(interrupted.status, "interrupted");
      assert.equal(DateTime.toEpochMillis(interrupted.completedAt!), DateTime.toEpochMillis(now));
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("restart-after-stop"),
        threadId,
        messageId: MessageId.make("message:restart-after-stop"),
        text: "Continue.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: source.id,
      });
      assert.deepEqual(yield* threadState(threadId), {
        runs: ["completed", "interrupted", "cancelled"],
        watched: [],
      });
    }).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(TestClock.layer())))),
);

it.effect("a delegated task that cannot be stopped fails the walk after its siblings stop", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parentThreadId = ThreadId.make("thread:stop-partial");
    yield* createWatchingThread(parentThreadId, 6);
    yield* send(parentThreadId, "work", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, "stoppable task");
    const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
    // A task whose thread is gone, listed before the one that can stop.
    yield* projections.apply({
      id: EventId.make("event:stop-partial:missing-task"),
      type: "subagent.updated",
      threadId: parentThreadId,
      runId: task.runId!,
      nodeId: NodeId.make("node:stop-partial:missing"),
      providerInstanceId: instanceId,
      occurredAt: yield* DateTime.now,
      payload: {
        ...task,
        id: NodeId.make("node:stop-partial:missing"),
        childThreadId: ThreadId.make("thread:stop-partial:missing"),
        startedAt: DateTime.subtract(task.startedAt!, { hours: 1 }),
      },
    });

    const walked = yield* Effect.exit(
      threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("stop-partial"),
      }),
    );
    assert.isTrue(Exit.isFailure(walked));
    assert.deepEqual((yield* threadState(childThreadId)).runs, ["interrupted"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("thread.stop on a finished thread refuses a late agent watch", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-finished");
    yield* createWatchingThread(threadId, 9);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-finished:completed"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", startedAt: now, completedAt: now },
    });

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-finished"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 10))));
    assert.deepEqual(yield* threadState(threadId), { runs: ["completed"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("thread.stop marks a turn it cannot interrupt so a late agent watch is refused", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-lost-session");
    yield* createWatchingThread(threadId, 11);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    // The turn is running, but its provider session is gone, so the interrupt fails.
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:running"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "running", startedAt: now },
    });
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:turn"),
      type: "provider-turn.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make("provider-turn:stop-lost-session"),
        providerThreadId: run.providerThreadId!,
        nodeId: run.rootNodeId!,
        runAttemptId: run.activeAttemptId!,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-lost-session"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 12))));
    assert.deepEqual(yield* threadState(threadId), { runs: ["running"], watched: [] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "individual managed Stop interrupts only the selected child and disposes only its wake",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const stop = yield* makeSubagentStop;
      const parent = ThreadId.make("thread:individual-stop-parent");
      yield* createWatchingThread(parent, 10);
      yield* send(parent, "coordinate", "start_immediately");
      const selected = yield* delegate(parent, "selected");
      const sibling = yield* delegate(parent, "sibling");
      const { subagents } = yield* orchestrator.getThreadRecords(parent, ["subagents"]);
      const task = subagents.find((entry) => entry.childThreadId === selected)!;
      const input = {
        threadId: parent,
        subagentId: task.id,
        runId: task.runId,
        startedAt: task.startedAt,
      };

      const forged = yield* Effect.result(stop({ ...input, threadId: sibling }));
      assert.equal(forged._tag, "Failure");
      const stale = yield* Effect.result(stop({ ...input, runId: RunId.make("stale") }));
      assert.equal(stale._tag, "Failure");
      assert.deepEqual((yield* threadState(selected)).runs, ["starting"]);

      yield* stop(input);
      assert.deepEqual((yield* threadState(selected)).runs, ["interrupted"]);
      assert.deepEqual((yield* threadState(sibling)).runs, ["starting"]);
      assert.deepEqual(yield* threadState(parent), { runs: ["starting"], watched: [10] });
      const after = yield* orchestrator.getThreadRecords(parent, ["subagents"]);
      assert.equal(
        after.subagents.find((entry) => entry.id === task.id)?.completionDelivery?.state,
        "disposed",
      );
      assert.isUndefined(
        after.subagents.find((entry) => entry.childThreadId === sibling)?.completionDelivery,
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layerTest,
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
          layerOutbox.pipe(Layer.provide(layerDatabase)),
        ),
      ),
    ),
);
