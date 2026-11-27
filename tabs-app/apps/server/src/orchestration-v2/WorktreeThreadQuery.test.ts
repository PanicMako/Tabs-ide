import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { readWorktreeThreadIds } from "./WorktreeThreadQuery.ts";

it.effect("reads every live thread at exactly the supplied worktree path", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, archived_at TEXT, deleted_at TEXT
    )`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('active', '{"worktreePath":"/worktrees/task"}', NULL, NULL),
      ('archived', '{"worktreePath":"/worktrees/task"}', 'yesterday', NULL),
      ('off-shell', '{"worktreePath":"/worktrees/task","lineage":{"sideChat":true}}', NULL, NULL),
      ('deleted', '{"worktreePath":"/worktrees/task"}', NULL, 'yesterday'),
      ('different-case', '{"worktreePath":"/worktrees/Task"}', NULL, NULL),
      ('nested', '{"worktreePath":"/worktrees/task/sub"}', NULL, NULL),
      ('local', '{"worktreePath":null}', NULL, NULL)`;

    assert.deepEqual(yield* readWorktreeThreadIds({ worktreePath: "/worktrees/task" }), {
      threadIds: ["active", "archived", "off-shell"],
    });
    assert.deepEqual(yield* readWorktreeThreadIds({ worktreePath: "/worktrees/missing" }), {
      threadIds: [],
    });
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
