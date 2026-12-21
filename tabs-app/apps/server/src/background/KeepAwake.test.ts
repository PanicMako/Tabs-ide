// Provider work cases adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ServerSettings as ServerSettingsSchema,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/unstable/process";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Statement from "effect/unstable/sql/Statement";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.hasProviderWork", () => {
  it.effect("defers updates for queued, active and waiting runs and releases on termination", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = DateTime.formatIso(yield* DateTime.now);
      const states = {
        preparing: true,
        queued: true,
        starting: true,
        running: true,
        waiting: true,
        completed: false,
        failed: false,
        interrupted: false,
        cancelled: false,
        rolled_back: false,
      } satisfies Record<OrchestrationV2Run["status"], boolean>;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES ('run', 'thread', 1, 'codex', 'queued', ${at}, '{}')
      `;
      for (const [status, busy] of Object.entries(states)) {
        yield* sql`UPDATE orchestration_v2_projection_runs SET status = ${status}`;
        expect(yield* KeepAwake.hasProviderWork, status).toBe(busy);
      }
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("checks pending agent work, ignoring stale rosters and unattended monitors", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES ('provider', 'thread', 'claudeAgent', 'idle', ${at}, 'malformed')
      `;
      expect(yield* KeepAwake.hasProviderWork).toBe(false);
      const setTasks = (tasks: ReadonlyArray<unknown>) => sql`
        UPDATE orchestration_v2_projection_provider_threads
        SET payload_json = ${JSON.stringify({ pendingBackgroundTasks: tasks })}
      `;
      yield* setTasks([null, "malformed", { kind: "monitor" }, { kind: "command" }]);
      expect(yield* KeepAwake.hasProviderWork).toBe(false);
      for (const task of [
        { taskId: "legacy" },
        { kind: "background_task" },
        { kind: "subagent" },
        { kind: "monitor", awaited: true },
        { kind: "command", awaited: true },
      ]) {
        yield* setTasks([task]);
        expect(yield* KeepAwake.hasProviderWork).toBe(true);
      }
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, deleted_at, payload_json
        ) VALUES ('thread', 'p', 'Deleted', 'claudeAgent', 'full-access', 'default',
                  ${at}, ${at}, ${at}, '{}')
      `;
      expect(yield* KeepAwake.hasProviderWork).toBe(false);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("uses both recovery indexes so an idle check skips old run and roster payloads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const statements: string[] = [];
      const record: Statement.Transformer = (statement) => {
        statements.push(statement.compile()[0]);
        return Effect.succeed(statement);
      };
      yield* KeepAwake.hasProviderWork.pipe(
        Effect.provideService(Statement.CurrentTransformer, record),
      );
      expect(statements).toHaveLength(1);
      const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${statements[0]}`);
      const detail = plan.map((row) => row.detail).join("\n");
      expect(detail).toContain("orchestration_v2_projection_runs_recovery_idx");
      expect(detail).toContain("orchestration_v2_projection_provider_threads_pending_tasks_idx");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("tracks provider roster changes across unrelated streaming output", () =>
    Effect.gen(function* () {
      const events = yield* OrchestrationEventStore.OrchestrationEventStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const signals = yield* Queue.unbounded<boolean>();
      yield* (yield* KeepAwake.activeWork(KeepAwake.hasProviderWork)).pipe(
        Stream.runForEach((busy) => Queue.offer(signals, busy)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(signals)).toBe(false);
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-1");
      const providerEvent = (pending: boolean): OrchestrationV2DomainEvent => ({
        id: EventId.make(pending ? "started" : "finished"),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: ProviderThreadId.make("provider-thread"),
          appThreadId: threadId,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          driver: ProviderDriverKind.make("claudeAgent"),
          providerSessionId: null,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          pendingBackgroundTasks: pending ? [{ kind: "subagent", taskId: "worker" }] : [],
        },
      });
      const started = providerEvent(true);
      const created = yield* events.appendAgentEvents({
        events: [
          {
            id: EventId.make("large-tool-output"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("large-command"),
              type: "command_execution",
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Build",
              input: "x".repeat(9 * 1024 * 1024),
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
          started,
        ],
      });
      yield* projections.apply(started);
      yield* events.publishCommitted(created);
      expect(yield* Queue.take(signals)).toBe(true);
      const finished = providerEvent(false);
      const updated = yield* events.appendAgentEvents({ events: [finished] });
      yield* projections.apply(finished);
      yield* events.publishCommitted(updated);
      expect(yield* Queue.take(signals)).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.merge(OrchestrationEventStore.layer, ProjectionStore.layer).pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
        ),
      ),
    ),
  );
});

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("KeepAwake.inhibitorCommand", () => {
  it("runs PowerShell by its System32 path on Windows", () => {
    expect(
      KeepAwake.inhibitorCommand("win32", 1, false, { SYSTEMROOT: String.raw`D:\Windows` })
        ?.command,
    ).toBe(String.raw`D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`);
  });

  it("uses caffeinate on darwin, systemd-inhibit on linux, powershell.exe on WSL, and undefined elsewhere", () => {
    expect(KeepAwake.inhibitorCommand("darwin", 42, false, {})).toEqual({
      command: "sh",
      args: ["-c", 'echo && exec caffeinate -i -w "$0"', "42"],
      stdin: "ignore",
    });
    expect(KeepAwake.inhibitorCommand("linux", 42, false, {})?.command).toBe("systemd-inhibit");
    expect(KeepAwake.inhibitorCommand("linux", 42, true, {})).toMatchObject({
      command: "powershell.exe",
      stdin: "pipe",
    });
    expect(KeepAwake.inhibitorCommand("freebsd", 42, false, {})).toBeUndefined();
  });
});

describe("KeepAwake.layer", () => {
  it.effect("acquires inhibitor on active run and releases after grace or shutdown", () =>
    Effect.gen(function* () {
      const spawnerEvents = yield* Queue.unbounded<"spawned" | "released">();
      const spawner = ChildProcessSpawner.make(() =>
        Effect.gen(function* () {
          const release = yield* Deferred.make<void>();
          yield* Queue.offer(spawnerEvents, "spawned");
          yield* Effect.addFinalizer(() =>
            Deferred.succeed(release, undefined).pipe(
              Effect.andThen(Queue.offer(spawnerEvents, "released")),
            ),
          );
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1234),
            exitCode: Deferred.await(release).pipe(Effect.as(ChildProcessSpawner.ExitCode(0))),
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.succeed(new TextEncoder().encode("\n")),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          });
        }),
      );

      const fsLayer = FileSystem.layerNoop({
        readFileString: () => Effect.succeed("Linux"),
      });

      const persistenceLayer = SqlitePersistence.layerMemory;
      const eventStoreLayer = OrchestrationEventStore.layer.pipe(
        Layer.provideMerge(persistenceLayer),
      );

      const baseDeps = Layer.mergeAll(
        eventStoreLayer,
        ServerSettings.ServerSettingsService.layerTest({ keepAwakeWhileAgentsWork: true }),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        fsLayer,
        Layer.succeed(HostProcessPlatform, "darwin"),
        Layer.succeed(HostProcessEnvironment, {}),
      );

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore.OrchestrationEventStore;
        const layerScope = yield* Scope.make();

        yield* Layer.buildWithScope(KeepAwake.layer, layerScope);

        // No active run yet.
        yield* Effect.yieldNow;
        expect(yield* Queue.size(spawnerEvents)).toBe(0);

        const threadId = ThreadId.make("thread-1");
        const runId = RunId.make("run-1");
        const providerInstanceId = ProviderInstanceId.make("codex");
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);
        const makeRun = (
          id: RunId,
          ordinal: number,
          status: OrchestrationV2Run["status"],
        ): OrchestrationV2Run => ({
          id,
          threadId,
          ordinal,
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make(`msg-${ordinal}`),
          rootNodeId: null,
          activeAttemptId: RunAttemptId.make(`attempt-${ordinal}`),
          status,
          queuePosition: null,
          requestedAt: now,
          startedAt: status === "running" ? now : null,
          completedAt: status === "completed" ? now : null,
          checkpointId: null,
          contextHandoffId: null,
        });

        // Insert an active run and publish run.created.
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status,
            requested_at, completed_at, payload_json
          ) VALUES (
            ${runId}, ${threadId}, 1, 'codex', NULL, 'running', ${nowIso}, NULL, '{}'
          )
        `;
        const created = yield* events.appendAgentEvents({
          commandId: CommandId.make("cmd-1"),
          events: [
            {
              id: EventId.make("evt-1"),
              type: "run.created",
              threadId,
              runId,
              providerInstanceId,
              occurredAt: now,
              payload: makeRun(runId, 1, "running"),
            },
          ],
        });
        yield* events.publishCommitted(created);

        expect(yield* Queue.take(spawnerEvents)).toBe("spawned");

        // Mark run completed and publish run.updated -> should release after 60s grace.
        yield* sql`
          UPDATE orchestration_v2_projection_runs
          SET status = 'completed'
          WHERE run_id = ${runId}
        `;
        const updated = yield* events.appendAgentEvents({
          commandId: CommandId.make("cmd-2"),
          events: [
            {
              id: EventId.make("evt-2"),
              type: "run.updated",
              threadId,
              runId,
              providerInstanceId,
              occurredAt: now,
              payload: makeRun(runId, 1, "completed"),
            },
          ],
        });
        yield* events.publishCommitted(updated);

        yield* Effect.yieldNow;
        yield* TestClock.adjust("65 seconds");
        expect(yield* Queue.take(spawnerEvents)).toBe("released");

        // Start a second run, then shut down the layer scope immediately -> releases immediately.
        const runId2 = RunId.make("run-2");
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status,
            requested_at, completed_at, payload_json
          ) VALUES (
            ${runId2}, ${threadId}, 2, 'codex', NULL, 'running', ${nowIso}, NULL, '{}'
          )
        `;
        const created2 = yield* events.appendAgentEvents({
          commandId: CommandId.make("cmd-3"),
          events: [
            {
              id: EventId.make("evt-3"),
              type: "run.created",
              threadId,
              runId: runId2,
              providerInstanceId,
              occurredAt: now,
              payload: makeRun(runId2, 2, "running"),
            },
          ],
        });
        yield* events.publishCommitted(created2);
        expect(yield* Queue.take(spawnerEvents)).toBe("spawned");

        yield* Scope.close(layerScope, Exit.void);
        expect(yield* Queue.take(spawnerEvents)).toBe("released");
      }).pipe(Effect.provide(baseDeps));
    }),
  );

  it.effect(
    "defaults keepAwakeWhileAgentsWork to true for old settings and skips spawning when disabled",
    () =>
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownSync(ServerSettingsSchema)({});
        expect(decoded.keepAwakeWhileAgentsWork).toBe(true);

        const spawnerEvents = yield* Queue.unbounded<"spawned">();
        const spawner = ChildProcessSpawner.make(() =>
          Queue.offer(spawnerEvents, "spawned").pipe(
            Effect.andThen(
              Effect.succeed(
                ChildProcessSpawner.makeHandle({
                  pid: ChildProcessSpawner.ProcessId(1234),
                  exitCode: Effect.never,
                  isRunning: Effect.succeed(true),
                  kill: () => Effect.void,
                  stdin: Sink.drain,
                  stdout: Stream.empty,
                  stderr: Stream.empty,
                  all: Stream.empty,
                  getInputFd: () => Sink.drain,
                  getOutputFd: () => Stream.empty,
                  unref: Effect.succeed(Effect.void),
                }),
              ),
            ),
          ),
        );

        const persistenceLayer = SqlitePersistence.layerMemory;
        const eventStoreLayer = OrchestrationEventStore.layer.pipe(
          Layer.provideMerge(persistenceLayer),
        );
        const baseDeps = Layer.mergeAll(
          eventStoreLayer,
          ServerSettings.ServerSettingsService.layerTest({ keepAwakeWhileAgentsWork: false }),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          FileSystem.layerNoop({}),
          Layer.succeed(HostProcessPlatform, "darwin"),
          Layer.succeed(HostProcessEnvironment, {}),
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nowIso = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, provider_thread_id, status,
            requested_at, completed_at, payload_json
          ) VALUES (
            'run-disabled', 'thread-1', 1, 'codex', NULL, 'running', ${nowIso}, NULL, '{}'
          )
        `;
          const layerScope = yield* Scope.make();
          yield* Layer.buildWithScope(KeepAwake.layer, layerScope);
          yield* Effect.yieldNow;
          expect(yield* Queue.size(spawnerEvents)).toBe(0);
          yield* Scope.close(layerScope, Exit.void);
        }).pipe(Effect.provide(baseDeps));
      }),
  );
});
