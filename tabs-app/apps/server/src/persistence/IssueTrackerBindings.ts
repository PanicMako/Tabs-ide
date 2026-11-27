import { TrimmedNonEmptyString, type IssueTrackerAccountId, type ProjectId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export type LinearAccountKey = IssueTrackerAccountId | "default";

export interface LinearTeamBinding {
  readonly scope: string;
  readonly teamId: string;
}

export interface LinearBindingRow {
  readonly projectId: ProjectId;
  readonly accountId: LinearAccountKey;
  readonly scope: string;
  readonly teamId: string;
  readonly additionalTeams: readonly LinearTeamBinding[];
}

interface RawLinearBindingRow {
  readonly projectId: ProjectId;
  readonly accountId: LinearAccountKey;
  readonly scope: string;
  readonly teamId: string;
  readonly additionalTeams: string;
}

const AdditionalTeamSchema = Schema.Struct({
  scope: TrimmedNonEmptyString,
  teamId: TrimmedNonEmptyString,
});
const AdditionalTeamsJson = Schema.fromJsonString(Schema.Array(AdditionalTeamSchema));
const decodeAdditionalTeams = Schema.decodeUnknownEffect(AdditionalTeamsJson);
const encodeAdditionalTeams = Schema.encodeEffect(AdditionalTeamsJson);

export function linearBindingTeams(
  binding: Pick<LinearBindingRow, "scope" | "teamId" | "additionalTeams">,
): readonly LinearTeamBinding[] {
  return [{ scope: binding.scope, teamId: binding.teamId }, ...binding.additionalTeams];
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const select = sql<RawLinearBindingRow>`
    SELECT project_id AS "projectId", account_id AS "accountId", team_key AS "scope",
      team_id AS "teamId", additional_teams AS "additionalTeams"
    FROM linear_issue_project_bindings
  `;
  const decodeRows = (rows: readonly RawLinearBindingRow[]) =>
    Effect.forEach(rows, ({ additionalTeams, ...row }) =>
      decodeAdditionalTeams(additionalTeams).pipe(
        Effect.map((decoded): LinearBindingRow => ({ ...row, additionalTeams: decoded })),
      ),
    );
  return {
    list: select.pipe(Effect.flatMap(decodeRows)),
    listForAccount: (accountId: LinearAccountKey) =>
      sql<RawLinearBindingRow>`
        ${select} WHERE account_id = ${accountId}
      `.pipe(Effect.flatMap(decodeRows)),
    forProject: (projectId: ProjectId) =>
      sql<RawLinearBindingRow>`${select} WHERE project_id = ${projectId}`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map((rows) => rows[0]),
      ),
    set: ({
      accountId,
      projectId,
      scope,
      teamId,
      additionalTeams = [],
    }: Omit<LinearBindingRow, "additionalTeams"> & {
      readonly additionalTeams?: readonly LinearTeamBinding[];
    }) =>
      encodeAdditionalTeams(additionalTeams).pipe(
        Effect.flatMap(
          (encoded) => sql`
            INSERT INTO linear_issue_project_bindings (
              project_id, account_id, team_key, team_id, additional_teams
            )
            VALUES (${projectId}, ${accountId}, ${scope}, ${teamId}, ${encoded})
            ON CONFLICT (project_id) DO UPDATE SET
              account_id = excluded.account_id,
              team_key = excluded.team_key,
              team_id = excluded.team_id,
              additional_teams = excluded.additional_teams
          `,
        ),
      ),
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
