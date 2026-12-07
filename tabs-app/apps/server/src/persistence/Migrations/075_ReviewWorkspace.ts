import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pull_request_review_evidence (
      project_id TEXT NOT NULL, host TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL,
      id TEXT NOT NULL, head_sha TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      created_at TEXT NOT NULL, base64 TEXT NOT NULL,
      PRIMARY KEY (project_id, host, repository, number, id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pull_request_review_workflows (
      project_id TEXT NOT NULL, host TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL,
      id TEXT NOT NULL, created_at TEXT NOT NULL, version INTEGER NOT NULL, run_json TEXT NOT NULL, scheduled_at TEXT,
      PRIMARY KEY (project_id, host, repository, number, id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_pull_request_review_workflows_due
    ON pull_request_review_workflows(scheduled_at) WHERE scheduled_at IS NOT NULL
  `;
});
