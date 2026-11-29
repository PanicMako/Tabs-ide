import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { ManagedProjectFolders } from "./ManagedProjectFolders.ts";
import * as Promotion from "./ScratchThreadPromotion.ts";

const scratchId = ProjectId.make("scratch");
const branch = "keep-this-branch";
const providerInstanceId = ProviderInstanceId.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread");
const now = DateTime.makeUnsafe("2026-01-04T00:00:00.000Z");

function creation(id: string, folder: string | null, parent?: ThreadId) {
  const threadId = ThreadId.make(id);
  const payload: OrchestrationV2AppThread = {
    id: threadId,
    projectId: scratchId,
    title: `Title for ${id}`,
    createdBy: "user",
    creationSource: "web",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch,
    worktreePath: folder,
    activeProviderThreadId: providerThreadId,
    lineage: {
      parentThreadId: parent ?? null,
      rootThreadId: parent ?? threadId,
      relationshipToParent: parent ? "fork" : null,
      ...(parent ? { sideChat: true } : {}),
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: parent ? now : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  return {
    id: EventId.make(`created:${id}`),
    type: "thread.created" as const,
    threadId,
    providerInstanceId,
    occurredAt: now,
    payload,
  };
}

function withScratch<A, E, R>(
  run: (input: { scratch: string; folder: string }) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-promote-thread-" });
    const scratch = path.join(home, "scratch");
    const folder = path.join(scratch, "dedicated");
    yield* fs.makeDirectory(folder, { recursive: true });
    const layers = Promotion.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          RuntimeLayer.layerEventSink,
          ProjectStore.layer,
          ProjectionStore.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ManagedProjectFolders)({
            scratchRoot: Effect.succeed(Option.some(scratch)),
            namedProjectsRoot: path.join(home, "projects"),
          }),
          Layer.mock(ScheduledTaskService)({ notifyProjectChanged: Effect.void }),
        ),
      ),
      Layer.provideMerge(SqlitePersistence.layerMemory),
    );
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json,
          scripts_json, created_at, updated_at, deleted_at
        ) VALUES (
          ${scratchId}, 'No project', ${scratch}, NULL,
          '[]', ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, NULL
        )
      `;
      return yield* run({ scratch, folder });
    }).pipe(Effect.provide(layers));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

const saveSchedule = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO scheduled_tasks (
      task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
      workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
      created_by, creation_source, created_at, updated_at, last_run_status, run_count
    ) VALUES (
      'schedule', 'title', 'prompt', 0, '{}', ${scratchId}, ${threadId},
      '{}', '{}', 'full-access', 'default', 'user', 'web',
      ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, 'never', 0
    )
  `;
});

it.effect(
  "promotes the whole folder once and keeps the branch, lineage and provider conversation",
  () =>
    withScratch(({ folder }) =>
      Effect.gen(function* () {
        const eventSink = yield* EventSinkV2;
        const threads = yield* ProjectionStore.ProjectionStoreV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const promotion = yield* Promotion.ScratchThreadPromotion;
        const sql = yield* SqlClient.SqlClient;
        const active = creation("active", folder);
        const archived = creation("archived", folder, active.threadId);
        const unrelated = creation("unrelated", null);
        yield* eventSink.write({ events: [active, archived, unrelated] });
        yield* saveSchedule(archived.threadId);

        const results = yield* Effect.all(
          [promotion.promote(active), promotion.promote(archived)],
          { concurrency: 2 },
        );
        const projectId = results[0].projectId;
        assert.equal(results[1].projectId, projectId);
        assert.isTrue(projectId !== scratchId);
        assert.equal(Option.getOrThrow(yield* projects.get(projectId)).workspaceRoot, folder);
        for (const original of [active, archived]) {
          const moved = yield* threads.getThread(original.threadId);
          assert.deepEqual(moved, {
            ...original.payload,
            projectId,
            worktreePath: null,
            updatedAt: moved.updatedAt,
          });
        }
        assert.equal((yield* threads.getThread(unrelated.threadId)).projectId, scratchId);
        const [schedule] = yield* sql<{
          project_id: ProjectId;
        }>`SELECT project_id FROM scheduled_tasks`;
        assert.equal(schedule?.project_id, projectId);
        const events = yield* sql<{ event_type: string }>`
        SELECT event_type FROM orchestration_events
        WHERE command_id = ${`server:project-from-thread:${projectId}`} ORDER BY sequence
      `;
        assert.deepEqual(
          events.map(({ event_type }) => event_type),
          ["project.created", "thread.metadata-updated", "thread.metadata-updated"],
        );

        const late = creation("late", folder);
        yield* Effect.flip(
          eventSink.commitCommand({
            commandId: CommandId.make("late"),
            commandType: "thread.create",
            threadId: late.threadId,
            acceptedAt: now,
            events: [late],
            effects: [],
          }),
        );
        assert.instanceOf(
          yield* Effect.flip(threads.getThread(late.threadId)),
          ProjectionStore.ProjectionStoreThreadNotFoundError,
        );
      }),
    ),
);

it.effect("rejects shared, external, missing, linked and managed task folders", () =>
  withScratch(({ scratch, folder }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const eventSink = yield* EventSinkV2;
      const promotion = yield* Promotion.ScratchThreadPromotion;
      const sql = yield* SqlClient.SqlClient;
      const link = path.join(scratch, "linked");
      const missing = path.join(scratch, "missing");
      yield* fs.symlink(path.dirname(scratch), link);
      const samples = [
        creation("shared", scratch),
        creation("external", path.dirname(scratch)),
        creation("missing", missing),
        creation("linked", link),
        creation("managed", folder),
      ];
      yield* eventSink.write({ events: samples });
      yield* sql`
        INSERT INTO task_folders (thread_id, project_id, root, project_path, state, record_json)
        VALUES ('managed', ${scratchId}, ${folder}, ${folder}, 'removed', '{}')
      `;
      for (const sample of samples) {
        const error = yield* Effect.flip(promotion.promote(sample));
        assert.match(error.message, /folder/);
      }
      const projects = yield* sql<{
        project_id: ProjectId;
      }>`SELECT project_id FROM projection_projects`;
      assert.deepEqual(
        projects.map(({ project_id }) => project_id),
        [scratchId],
      );
    }),
  ),
);

it.effect(
  "rolls back project creation, schedule reassignment and thread ownership on a failed commit",
  () =>
    withScratch(({ folder }) =>
      Effect.gen(function* () {
        const eventSink = yield* EventSinkV2;
        const threads = yield* ProjectionStore.ProjectionStoreV2;
        const promotion = yield* Promotion.ScratchThreadPromotion;
        const sql = yield* SqlClient.SqlClient;
        const active = creation("active", folder);
        yield* eventSink.write({ events: [active] });
        yield* saveSchedule(active.threadId);
        yield* sql`
        CREATE TRIGGER fail_move BEFORE UPDATE ON orchestration_v2_projection_threads
        BEGIN SELECT RAISE(ABORT, 'test abort'); END
      `;

        yield* Effect.flip(promotion.promote(active));
        assert.equal((yield* threads.getThread(active.threadId)).projectId, scratchId);
        const [schedule] = yield* sql<{
          project_id: ProjectId;
        }>`SELECT project_id FROM scheduled_tasks`;
        assert.equal(schedule?.project_id, scratchId);
        const events = yield* sql<{
          event_type: string;
        }>`SELECT event_type FROM orchestration_events`;
        assert.deepEqual(
          events.map(({ event_type }) => event_type),
          ["thread.created"],
        );

        yield* sql`DROP TRIGGER fail_move`;
        const result = yield* promotion.promote(active);
        assert.notEqual(result.projectId, scratchId);
      }),
    ),
);

it.effect("refuses the entire promotion while a sibling has queued work", () =>
  withScratch(({ folder }) =>
    Effect.gen(function* () {
      const eventSink = yield* EventSinkV2;
      const promotion = yield* Promotion.ScratchThreadPromotion;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const active = creation("active", folder);
      const sibling = creation("sibling", folder);
      const run: OrchestrationV2Run = {
        id: RunId.make("queued"),
        threadId: sibling.threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection: sibling.payload.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("queued-message"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "queued",
        queuePosition: 1,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      yield* eventSink.write({
        events: [
          active,
          sibling,
          {
            id: EventId.make("run"),
            type: "run.created",
            threadId: sibling.threadId,
            runId: run.id,
            occurredAt: now,
            payload: run,
          },
        ],
      });
      const error = yield* Effect.flip(promotion.promote(active));
      assert.match(error.message, /sibling.*still working/);
      assert.isTrue(Option.isNone(yield* projects.findActiveByWorkspaceRoot(folder)));
    }),
  ),
);
