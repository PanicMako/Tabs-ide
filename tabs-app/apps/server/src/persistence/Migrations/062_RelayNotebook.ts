import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

/** Relay: the project notebook (to-dos, reminders, context, notes) shared with agents. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS relay_items (
      item_id TEXT PRIMARY KEY,
      project_id TEXT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      tags_json TEXT NOT NULL,
      due_at TEXT,
      fired_at TEXT,
      external_key TEXT,
      url TEXT,
      author TEXT NOT NULL,
      thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_relay_items_project ON relay_items(project_id)`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_relay_items_pending_reminders
    ON relay_items(due_at) WHERE fired_at IS NULL AND status = 'open'
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_relay_items_external
    ON relay_items(COALESCE(project_id, ''), external_key) WHERE external_key IS NOT NULL
  `;
});
