import { ThreadId, TurnItemId } from "@tabs/contracts";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";

const database = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = it.layer(
  Layer.merge(database, McpAppModelContext.layer.pipe(Layer.provide(database))),
);

const threadId = ThreadId.make("thread-context");
const forkId = ThreadId.make("thread-context-fork");

const insertAppItem = (
  itemId: string,
  runId: string,
  runStatus: string,
  contextStartRunId?: string,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (
        ${runId},
        ${threadId},
        ${runId.length},
        'codex',
        ${runStatus},
        '2026-01-01',
        ${JSON.stringify(contextStartRunId === undefined ? {} : { contextStartRunId })}
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${itemId}, ${threadId}, ${runId}, 0, 'dynamic_tool', 'completed', '2026-01-01', '{}')
    `;
  });

const insertThreadRow = (id: ThreadId, contextStartRunId?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR REPLACE INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (
        ${id},
        'proj-1',
        'Test',
        'codex',
        'full-access',
        'default',
        '2026-01-01',
        '2026-01-01',
        ${JSON.stringify(contextStartRunId === undefined ? {} : { contextStartRunId })}
      )
    `;
  });

layer("McpAppModelContext", (it) => {
  it.effect("sends only apps still in the thread's history, including a fork's", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const store = yield* McpAppModelContext.McpAppModelContext;
      yield* insertThreadRow(threadId);
      yield* insertThreadRow(forkId);
      yield* insertAppItem("item-kept", "run-a", "completed");
      yield* insertAppItem("item-rolled-back", "run-bb", "rolled_back");
      const set = (thread: ThreadId, itemId: string, text: string) =>
        store.set({
          threadId: thread,
          itemId: TurnItemId.make(itemId),
          server: "todos",
          tool: "list_todos",
          text,
        });
      yield* set(threadId, "item-kept", "kept");
      yield* set(threadId, "item-rolled-back", "from a rolled-back run");
      yield* set(threadId, "item-deleted", "from an item that is gone");

      yield* set(forkId, "item-kept", "from the fork");
      yield* set(forkId, "item-rolled-back", "inherited before the rollback");

      const texts = (thread: ThreadId) =>
        store.forThread(thread).pipe(Effect.map((entries) => entries.map((entry) => entry.text)));
      assert.deepEqual(yield* texts(threadId), ["kept"]);
      assert.deepEqual(yield* texts(forkId), ["from the fork", "inherited before the rollback"]);

      yield* set(threadId, "item-kept", "");
      assert.deepEqual(yield* texts(threadId), []);
    }),
  );

  it.effect("drops pre-/clear MCP app notes using contextStartRunId while preserving forks", () =>
    Effect.gen(function* () {
      yield* runMigrations();
      const sql = yield* SqlClient.SqlClient;
      const store = yield* McpAppModelContext.McpAppModelContext;
      const clearedThread = ThreadId.make("thread-cleared-context");
      const preClearFork = ThreadId.make("thread-pre-clear-fork");

      yield* insertThreadRow(clearedThread, "run-clear");
      yield* insertThreadRow(preClearFork);

      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES
          ('run-before-clear', ${clearedThread}, 1, 'codex', 'completed', '2026-01-01', '{}'),
          ('run-clear', ${clearedThread}, 2, 'codex', 'completed', '2026-01-02', '{"contextStartRunId":"run-clear"}'),
          ('run-after-clear', ${clearedThread}, 3, 'codex', 'completed', '2026-01-03', '{"contextStartRunId":"run-clear"}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
        VALUES
          ('item-before-clear', ${clearedThread}, 'run-before-clear', 1, 'dynamic_tool', 'completed', '2026-01-01', '{}'),
          ('item-after-clear', ${clearedThread}, 'run-after-clear', 2, 'dynamic_tool', 'completed', '2026-01-03', '{}')
      `;

      yield* store.set({
        threadId: clearedThread,
        itemId: TurnItemId.make("item-before-clear"),
        server: "todos",
        tool: "list_todos",
        text: "stale pre-clear note",
      });
      yield* store.set({
        threadId: clearedThread,
        itemId: TurnItemId.make("item-after-clear"),
        server: "todos",
        tool: "list_todos",
        text: "fresh post-clear note",
      });
      yield* store.set({
        threadId: preClearFork,
        itemId: TurnItemId.make("item-before-clear"),
        server: "todos",
        tool: "list_todos",
        text: "forked before clear",
      });

      const entries = yield* store.forThread(clearedThread);
      assert.deepEqual(
        entries.map((entry) => entry.text),
        ["fresh post-clear note"],
      );
      const forkEntries = yield* store.forThread(preClearFork);
      assert.deepEqual(
        forkEntries.map((entry) => entry.text),
        ["forked before clear"],
      );
    }),
  );
});
