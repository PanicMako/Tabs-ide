import { TaskFolder, TaskFolderError, TaskFolderRepository } from "@tabs/contracts";
import type { ProjectId, ThreadId, WorktreeLayoutCommandKind } from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const Checkout = Schema.Struct({
  ...TaskFolderRepository.fields,
  commonGitDirectory: Schema.String,
  startCommit: Schema.String,
});
export type TaskFolderCheckout = typeof Checkout.Type;

const PendingAddition = Schema.Struct({
  id: Schema.String,
  checkout: Checkout,
  existingBranch: Schema.Boolean,
});
export type PendingAddition = typeof PendingAddition.Type;

const TaskFolderRecord = Schema.Struct({
  folder: TaskFolder,
  requestedBranch: Schema.String,
  requestedBase: Schema.NullOr(Schema.String),
  requestedPaths: Schema.Array(Schema.String),
  checkouts: Schema.Array(Checkout),
  pendingAddition: Schema.optional(PendingAddition),
  layoutStarted: Schema.optional(Schema.Boolean),
  layoutManaged: Schema.optional(Schema.Boolean),
});
export type TaskFolderRecord = typeof TaskFolderRecord.Type;

const State = Schema.Literals(["creating", "ready", "removed"]);
type State = typeof State.Type;

const Row = Schema.Struct({
  state: State,
  record_json: Schema.fromJsonString(TaskFolderRecord),
});

interface StoredTaskFolder {
  readonly state: State;
  readonly record: TaskFolderRecord;
}

export interface TaskFolderKey {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
}

interface LayoutApprovalProject {
  readonly projectId: ProjectId;
  readonly projectRoot: string;
}

interface LayoutApproval {
  readonly kind: WorktreeLayoutCommandKind;
  readonly hash: string | null;
}

export class TaskFolderStore extends Context.Service<
  TaskFolderStore,
  {
    readonly get: (key: TaskFolderKey) => Effect.Effect<StoredTaskFolder | null, TaskFolderError>;
    readonly getByPath: (
      projectId: ProjectId,
      projectPath: string,
    ) => Effect.Effect<StoredTaskFolder | null, TaskFolderError>;
    readonly getByWorkspacePath: (
      projectPath: string,
    ) => Effect.Effect<StoredTaskFolder | null, TaskFolderError>;
    readonly reserve: (record: TaskFolderRecord) => Effect.Effect<boolean, TaskFolderError>;
    readonly layoutApprovalHashes: (
      project: LayoutApprovalProject,
    ) => Effect.Effect<ReadonlyMap<WorktreeLayoutCommandKind, string>, TaskFolderError>;
    readonly setLayoutApprovalHashes: (
      project: LayoutApprovalProject,
      approvals: readonly LayoutApproval[],
    ) => Effect.Effect<void, TaskFolderError>;
    readonly setLayoutStarted: (key: TaskFolderKey) => Effect.Effect<void, TaskFolderError>;
    readonly saveAddition: (
      record: TaskFolderRecord,
      expectedAdditionId: string | null,
    ) => Effect.Effect<void, TaskFolderError>;
    readonly setState: (key: TaskFolderKey, state: State) => Effect.Effect<void, TaskFolderError>;
    readonly forget: (key: TaskFolderKey) => Effect.Effect<void, TaskFolderError>;
  }
>()("tabs/workspace/TaskFolderStore") {}

const storageError = (operation: TaskFolderError["operation"], detail: string) =>
  Effect.mapError(() => new TaskFolderError({ operation, detail }));

const readRow = Effect.fnUntraced(function* (row: unknown) {
  if (row === undefined) return null;
  const decoded = yield* Schema.decodeUnknownEffect(Row)(row);
  return { state: decoded.state, record: decoded.record_json };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const get: TaskFolderStore["Service"]["get"] = Effect.fn("TaskFolderStore.get")(
    function* (key) {
      const [row] = yield* sql`
      SELECT state, record_json FROM task_folders
      WHERE thread_id = ${key.threadId} AND project_id = ${key.projectId}
    `;
      return yield* readRow(row);
    },
    storageError("read", "Could not read the saved task folder."),
  );

  const reserve: TaskFolderStore["Service"]["reserve"] = Effect.fn("TaskFolderStore.reserve")(
    function* (record) {
      const folder = record.folder;
      const rows = yield* sql`
        INSERT INTO task_folders (thread_id, project_id, root, project_path, state, record_json)
        VALUES (${folder.threadId}, ${folder.projectId}, ${folder.root}, ${folder.projectPath}, 'creating', ${JSON.stringify(record)})
        ON CONFLICT(thread_id) DO NOTHING
        RETURNING thread_id
      `;
      return rows.length > 0;
    },
    storageError("create", "Could not reserve a record for the task folder."),
  );

  return TaskFolderStore.of({
    get,
    getByWorkspacePath: (projectPath) =>
      sql`
        SELECT state, record_json FROM task_folders
        WHERE project_path = ${projectPath} LIMIT 2
      `.pipe(
        Effect.flatMap((rows) => readRow(rows.length === 1 ? rows[0] : undefined)),
        storageError("read", "Could not read the task folder for this workspace."),
      ),
    getByPath: (projectId, projectPath) =>
      sql`
        SELECT state, record_json FROM task_folders
        WHERE project_id = ${projectId} AND project_path = ${projectPath}
      `.pipe(
        Effect.flatMap(([row]) => readRow(row)),
        storageError("read", "Could not read the saved task folder."),
      ),
    reserve,
    layoutApprovalHashes: ({ projectId, projectRoot }) =>
      sql<{ kind: WorktreeLayoutCommandKind; command_hash: string }>`
        SELECT kind, command_hash FROM layout_command_approvals
        WHERE project_id = ${projectId} AND project_root = ${projectRoot}
      `.pipe(
        Effect.map((rows) => new Map(rows.map(({ kind, command_hash }) => [kind, command_hash]))),
        storageError("approve", "Could not read the worktree layout command approvals."),
      ),
    setLayoutApprovalHashes: ({ projectId, projectRoot }, approvals) =>
      sql
        .withTransaction(
          Effect.forEach(
            approvals,
            ({ kind, hash }) =>
              hash === null
                ? sql`
                DELETE FROM layout_command_approvals
                WHERE project_id = ${projectId} AND project_root = ${projectRoot} AND kind = ${kind}
              `
                : sql`
                INSERT INTO layout_command_approvals (project_id, project_root, kind, command_hash)
                VALUES (${projectId}, ${projectRoot}, ${kind}, ${hash})
                ON CONFLICT (project_id, project_root, kind)
                DO UPDATE SET command_hash = excluded.command_hash
              `,
            { discard: true },
          ),
        )
        .pipe(storageError("approve", "Could not save the worktree layout command approvals.")),
    setLayoutStarted: (key) =>
      sql`
        UPDATE task_folders SET record_json = json_set(
          record_json, '$.layoutStarted', json('true'), '$.layoutManaged', json('true')
        )
        WHERE thread_id = ${key.threadId} AND project_id = ${key.projectId}
      `.pipe(Effect.asVoid, storageError("create", "Could not save the worktree layout status.")),
    saveAddition: (record, expectedAdditionId) =>
      sql`
        UPDATE task_folders SET record_json = ${JSON.stringify(record)}
        WHERE thread_id = ${record.folder.threadId} AND project_id = ${record.folder.projectId}
          AND state = 'ready' AND json_extract(record_json, '$.pendingAddition.id') IS ${expectedAdditionId}
        RETURNING thread_id
      `.pipe(
        Effect.flatMap((rows) =>
          rows.length === 1 ? Effect.void : Effect.fail("The task folder record changed."),
        ),
        storageError("add-repository", "Could not save the task folder repository."),
      ),
    setState: (key, state) =>
      sql`
        UPDATE task_folders SET state = ${state},
          record_json = CASE WHEN ${state} = 'removed'
            THEN json_remove(record_json, '$.layoutStarted') ELSE record_json END
        WHERE thread_id = ${key.threadId} AND project_id = ${key.projectId}
      `.pipe(Effect.asVoid, storageError("create", "Could not save the task folder state.")),
    forget: (key) =>
      sql`
        DELETE FROM task_folders WHERE thread_id = ${key.threadId} AND project_id = ${key.projectId}
      `.pipe(Effect.asVoid, storageError("remove", "Could not remove the task folder record.")),
  });
});

export const layer = Layer.effect(TaskFolderStore, make);
