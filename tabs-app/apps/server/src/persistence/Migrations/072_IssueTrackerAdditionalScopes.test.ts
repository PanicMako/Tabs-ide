import { assert, it } from "@effect/vitest";
import { IssueTrackerAccountId, ProjectId } from "@tabs/contracts";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as IssueTrackerBindings from "../IssueTrackerBindings.ts";
import { runMigrations } from "../Migrations.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layer({ filename: ":memory:" })));

layer("072_IssueTrackerAdditionalScopes", (it) => {
  it.effect(
    "keeps one-team bindings and stores, replaces, and validates additional verified teams",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 71 });
        yield* sql`INSERT INTO linear_issue_accounts (account_id, created_at) VALUES ('default', '2026-11-28T00:00:00.000Z')`;
        yield* sql`
        INSERT INTO linear_issue_project_bindings (project_id, account_id, team_key, team_id)
        VALUES ('web', 'default', 'ENG', 'team-eng')
      `;
        yield* runMigrations({ toMigrationInclusive: 72 });

        const bindings = yield* IssueTrackerBindings.make;
        const projectId = ProjectId.make("web");
        const single = {
          projectId,
          accountId: "default" as const,
          scope: "ENG",
          teamId: "team-eng",
          additionalTeams: [],
        };
        assert.deepStrictEqual(yield* bindings.forProject(projectId), single);

        const multi = {
          ...single,
          additionalTeams: [
            { scope: "OPS", teamId: "team-ops" },
            { scope: "DOCS", teamId: "team-docs" },
          ],
        };
        yield* bindings.set(multi);
        assert.deepStrictEqual(yield* bindings.forProject(projectId), multi);

        yield* bindings.set(single);
        assert.deepStrictEqual(yield* bindings.forProject(projectId), single);

        const otherAccount = IssueTrackerAccountId.make("6f37f294-e735-4322-9af2-750b8fe86510");
        yield* sql`INSERT INTO linear_issue_accounts (account_id, created_at) VALUES (${otherAccount}, '2026-11-28T00:00:00.000Z')`;
        yield* sql`
        INSERT INTO linear_issue_project_bindings (project_id, account_id, team_key, team_id, additional_teams)
        VALUES ('other', ${otherAccount}, 'OPS', 'team-ops', 'invalid')
      `;
        assert.deepStrictEqual(yield* bindings.forProject(projectId), single);
        assert.strictEqual(Result.isFailure(yield* Effect.result(bindings.list)), true);
      }),
  );
});
