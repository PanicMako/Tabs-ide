import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE peer_thread_readers (
      session_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      PRIMARY KEY (session_id, thread_id)
    )
  `;
});
