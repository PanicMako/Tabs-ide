import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE automatic_agent_feedback_claims (
      run_id TEXT NOT NULL REFERENCES orchestration_v2_projection_runs(run_id) ON DELETE CASCADE,
      subject TEXT NOT NULL,
      PRIMARY KEY (run_id, subject)
    )
  `;
});
