import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE layout_command_approvals (
      project_id TEXT NOT NULL,
      project_root TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('create', 'remove')),
      command_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, project_root, kind)
    )
  `;
});
