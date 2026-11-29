import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE peer_thread_ownership (
      thread_id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX peer_thread_ownership_by_session ON peer_thread_ownership (session_id)
  `;
});
