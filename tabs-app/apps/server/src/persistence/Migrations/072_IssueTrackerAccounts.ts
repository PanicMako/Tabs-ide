import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE linear_issue_accounts (
      account_id TEXT PRIMARY KEY NOT NULL,
      created_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE linear_issue_project_bindings (
      project_id TEXT PRIMARY KEY NOT NULL,
      account_id TEXT NOT NULL REFERENCES linear_issue_accounts(account_id) ON DELETE CASCADE,
      team_key TEXT NOT NULL,
      team_id TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX linear_issue_project_bindings_account_idx
    ON linear_issue_project_bindings(account_id)
  `;
});
