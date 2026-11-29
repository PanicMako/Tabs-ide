import {
  CommandId,
  EventId,
  type OrchestrationV2DomainEvent,
  type ProjectCreateFromThreadInput,
  type ProjectCreateFromThreadResult,
  ProjectId,
  type ThreadId,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { planProjectCommand } from "../orchestration-v2/ProjectCommands.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { ManagedProjectFolders } from "./ManagedProjectFolders.ts";
import { withProjectWorkspaceLock } from "./projectWorkspaceLock.ts";

export class ScratchThreadPromotionError extends Schema.TaggedError<ScratchThreadPromotionError>()(
  "ScratchThreadPromotionError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export class ScratchThreadPromotion extends Context.Service<
  ScratchThreadPromotion,
  {
    readonly promote: (
      input: ProjectCreateFromThreadInput,
    ) => Effect.Effect<ProjectCreateFromThreadResult, ScratchThreadPromotionError>;
  }
>()("tabs/project/ScratchThreadPromotion") {}

const invalidFolder = () =>
  new ScratchThreadPromotionError({
    message: "Only a No project thread with its own folder can become a project.",
  });
const threadMissing = () => new ScratchThreadPromotionError({ message: "Thread not found." });
const groupChanged = () =>
  new ScratchThreadPromotionError({
    message: "The threads in this folder changed. Try creating the project again.",
  });

function orderedThreadIds(group: ReadonlyArray<{ id: ThreadId; parent: ThreadId | null }>) {
  const parents = new Map(group.map(({ id, parent }) => [id, parent]));
  const depth = (id: ThreadId) => {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null | undefined = id;
    while (current && parents.has(current) && !seen.has(current)) {
      seen.add(current);
      current = parents.get(current);
    }
    return seen.size;
  };
  // Deletion can lock a parent and its side chats in one command.
  return [...parents.keys()]
    .map((id) => ({ id, depth: depth(id) }))
    .toSorted((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
    .map(({ id }) => id);
}

const make = Effect.gen(function* () {
  const managedFolders = yield* ManagedProjectFolders;
  const projects = yield* ProjectStoreV2;
  const threads = yield* ProjectionStoreV2;
  const commands = yield* ThreadCommandExecutor;
  const eventSink = yield* EventSinkV2;
  const scheduledTasks = yield* ScheduledTaskService;
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;

  const readTarget = Effect.fnUntraced(function* (threadId: ThreadId, scratchRoot: string) {
    const thread = yield* threads
      .getThread(threadId)
      .pipe(
        Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.fail(threadMissing())),
      );
    if (thread.deletedAt !== null) return yield* threadMissing();
    const project = Option.getOrUndefined(yield* projects.get(thread.projectId));
    if (!project) return yield* invalidFolder();
    const scratch = project.workspaceRoot === scratchRoot;
    const folder = scratch ? thread.worktreePath : project.workspaceRoot;
    if (
      folder === null ||
      path.resolve(folder) !== folder ||
      path.dirname(folder) !== scratchRoot ||
      (!scratch && thread.worktreePath !== null)
    ) {
      return yield* invalidFolder();
    }
    return { thread, folder, scratch };
  });

  const folderThreads = (projectId: ProjectId, folder: string) =>
    sql<{ id: ThreadId; parent: ThreadId | null }>`
      SELECT thread_id AS id,
             json_extract(payload_json, '$.lineage.parentThreadId') AS parent
      FROM orchestration_v2_projection_threads
      WHERE project_id = ${projectId} AND deleted_at IS NULL
        AND json_extract(payload_json, '$.worktreePath') = ${folder}
    `;

  const validateDirectory = Effect.fnUntraced(function* (scratchRoot: string, folder: string) {
    yield* Effect.gen(function* () {
      const realRoot = yield* fs.realPath(scratchRoot);
      const realFolder = yield* fs.realPath(folder);
      const info = yield* fs.stat(realFolder);
      if (info.type !== "Directory" || realFolder !== path.join(realRoot, path.basename(folder))) {
        return yield* invalidFolder();
      }
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ScratchThreadPromotionError({
            message: "The thread needs an existing, dedicated folder inside No project.",
            cause,
          }),
      ),
    );
  });

  const promote = Effect.fn("ScratchThreadPromotion.promote")(
    function* ({ threadId }: ProjectCreateFromThreadInput) {
      const scratchRoot = Option.getOrUndefined(yield* managedFolders.scratchRoot);
      if (!scratchRoot) return yield* invalidFolder();
      const initial = yield* readTarget(threadId, scratchRoot);
      yield* validateDirectory(scratchRoot, initial.folder);
      const sourceProjectId = initial.thread.projectId;
      const folder = initial.folder;
      const ids = orderedThreadIds(
        initial.scratch ? yield* folderThreads(sourceProjectId, folder) : [],
      );
      if (!ids.includes(threadId)) ids.push(threadId);
      const lockedIds = new Set(ids);

      const commit = eventSink
        .commitThreadProjectPromotion(
          Effect.gen(function* () {
            const target = yield* readTarget(threadId, scratchRoot);
            if (target.folder !== folder) return yield* groupChanged();
            if (!target.scratch) {
              // A second click or simultaneous request observes the first transaction's result.
              const [promotion] = yield* sql`
              SELECT 1 FROM orchestration_events
              WHERE aggregate_kind = 'project' AND stream_id = ${target.thread.projectId}
                AND event_type = 'project.created'
                AND json_extract(metadata_json, '$.promotedFromProjectId') IS NOT NULL
              LIMIT 1
            `;
              if (promotion === undefined) return yield* invalidFolder();
              return { projectId: target.thread.projectId, schedulesMoved: false };
            }
            if (target.thread.projectId !== sourceProjectId) return yield* groupChanged();
            const members = yield* folderThreads(sourceProjectId, folder);
            if (members.length !== ids.length || members.some(({ id }) => !lockedIds.has(id))) {
              return yield* groupChanged();
            }
            // Managed task folders retain checkout and cleanup ownership, even if removed.
            const [taskFolder] = yield* sql`
            SELECT 1 FROM task_folders
            WHERE thread_id IN ${sql.in(ids)} OR project_path = ${folder} OR root = ${folder}
            LIMIT 1
          `;
            if (taskFolder !== undefined) {
              return yield* new ScratchThreadPromotionError({
                message: "A managed task folder cannot become a project.",
              });
            }
            yield* validateDirectory(scratchRoot, folder);
            const owner = Option.getOrUndefined(yield* projects.findActiveByWorkspaceRoot(folder));
            if (owner) {
              return yield* new ScratchThreadPromotionError({
                message: "This folder already belongs to a project.",
              });
            }
            const projectId = ProjectId.make(yield* crypto.randomUUIDv4);
            const commandId = CommandId.make(`server:project-from-thread:${projectId}`);
            const now = yield* DateTime.now;
            const project = planProjectCommand({
              command: {
                type: "project.create",
                commandId,
                projectId,
                title: target.thread.title,
                workspaceRoot: folder,
              },
              state: { project: undefined, workspaceOwner: undefined },
              eventId: EventId.make(yield* crypto.randomUUIDv4),
              now,
            });
            if (Result.isFailure(project)) return yield* project.failure;

            const events: OrchestrationV2DomainEvent[] = [];
            for (const id of ids) {
              const records = yield* threads.getThreadRecords(id, ["runs", "runtimeRequests"], {
                turnItemTypes: [],
              });
              if (
                records.runs.some(
                  ({ status }) =>
                    status === "preparing" ||
                    status === "queued" ||
                    status === "starting" ||
                    status === "running" ||
                    status === "waiting",
                ) ||
                records.runtimeRequests.some(({ status }) => status === "pending")
              ) {
                return yield* new ScratchThreadPromotionError({
                  message: `"${records.thread.title}" is still working. Finish or stop it first.`,
                });
              }
              events.push({
                id: EventId.make(yield* crypto.randomUUIDv4),
                type: "thread.metadata-updated",
                threadId: id,
                providerInstanceId: records.thread.providerInstanceId,
                occurredAt: now,
                payload: { ...records.thread, projectId, worktreePath: null, updatedAt: now },
              });
            }
            const moved = yield* sql`
            UPDATE scheduled_tasks SET project_id = ${projectId}
            WHERE project_id = ${sourceProjectId} AND thread_id IN ${sql.in(ids)}
            RETURNING task_id
          `;
            return {
              projectId,
              projectEvent: {
                ...project.success,
                metadata: { promotedFromProjectId: sourceProjectId },
              },
              threadEvents: events,
              schedulesMoved: moved.length > 0,
            };
          }),
        )
        .pipe(
          Effect.tap(({ schedulesMoved }) =>
            schedulesMoved ? scheduledTasks.notifyProjectChanged : Effect.void,
          ),
          Effect.map(({ projectId }) => ({ projectId })),
          Effect.uninterruptible,
        );
      return yield* withWorkspaceLease(
        folder,
        withProjectWorkspaceLock(
          folder,
          ids.reduceRight((effect, id) => commands.withLock(id, effect), commit),
        ),
      );
    },
    Effect.mapError((cause) =>
      cause instanceof ScratchThreadPromotionError
        ? cause
        : new ScratchThreadPromotionError({
            message: "Could not create a project from this thread. Try again.",
            cause,
          }),
    ),
  );

  return ScratchThreadPromotion.of({ promote });
});

export const layer = Layer.effect(ScratchThreadPromotion, make);
