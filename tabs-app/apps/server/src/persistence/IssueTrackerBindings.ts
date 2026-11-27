import type { IssueTrackerAccountId, ProjectId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type LinearAccountKey = IssueTrackerAccountId | "default";

interface LinearBindingRow {
  readonly projectId: ProjectId;
  readonly accountId: LinearAccountKey;
  readonly scope: string;
  readonly teamId: string;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const select = sql<LinearBindingRow>`
    SELECT project_id AS "projectId", account_id AS "accountId", team_key AS "scope",
      team_id AS "teamId"
    FROM linear_issue_project_bindings
  `;
  return {
    list: select,
    listForAccount: (accountId: LinearAccountKey) => sql<LinearBindingRow>`
      ${select} WHERE account_id = ${accountId}
    `,
    forProject: (projectId: ProjectId) =>
      sql<LinearBindingRow>`${select} WHERE project_id = ${projectId}`.pipe(
        Effect.map((rows) => rows[0]),
      ),
    set: ({ accountId, projectId, scope, teamId }: LinearBindingRow) => sql`
      INSERT INTO linear_issue_project_bindings (project_id, account_id, team_key, team_id)
      VALUES (${projectId}, ${accountId}, ${scope}, ${teamId})
      ON CONFLICT (project_id) DO UPDATE SET
        account_id = excluded.account_id, team_key = excluded.team_key, team_id = excluded.team_id
    `,
    unbind: (projectId: ProjectId, accountId: LinearAccountKey) => sql`
      DELETE FROM linear_issue_project_bindings
      WHERE project_id = ${projectId} AND account_id = ${accountId}
    `,
    listAccounts: sql<{ readonly accountId: LinearAccountKey }>`
      SELECT account_id AS "accountId" FROM linear_issue_accounts ORDER BY created_at, account_id
    `.pipe(Effect.map((rows) => rows.map(({ accountId }) => accountId))),
    addAccount: (accountId: LinearAccountKey, createdAt: string) => sql`
      INSERT INTO linear_issue_accounts (account_id, created_at) VALUES (${accountId}, ${createdAt})
      ON CONFLICT (account_id) DO NOTHING
    `,
    removeAccount: (accountId: LinearAccountKey) => sql`
      DELETE FROM linear_issue_accounts WHERE account_id = ${accountId}
    `,
  };
});
