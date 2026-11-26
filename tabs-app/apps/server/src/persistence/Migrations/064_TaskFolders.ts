import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE task_folders (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      root TEXT NOT NULL UNIQUE,
      project_path TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('creating', 'ready', 'removed')),
      record_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE UNIQUE INDEX task_folders_by_project_path ON task_folders (project_id, project_path)`;
});
