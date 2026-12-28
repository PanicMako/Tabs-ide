import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_handoff_state (
      thread_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      handoff_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS thread_handoff_pending_idx
    ON thread_handoff_state (updated_at, thread_id)
    WHERE state IN ('pending', 'departing')
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_handoff_requests (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      handoff_status TEXT NOT NULL,
      request_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS thread_handoff_requests_thread_idx
    ON thread_handoff_requests (thread_id, created_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_handoff_imported_metadata (
      thread_id TEXT PRIMARY KEY,
      link_origin_json TEXT,
      moved_subagent_branches_json TEXT,
      updated_at TEXT NOT NULL
    )
  `;
});
