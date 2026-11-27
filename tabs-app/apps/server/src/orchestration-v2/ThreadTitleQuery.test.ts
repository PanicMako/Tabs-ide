import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetThreadTitlesInput,
  THREAD_TITLE_LOOKUP_LIMIT,
  ThreadId,
} from "@tabs/contracts";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import { readThreadTitles } from "./ThreadTitleQuery.ts";

it.effect("reads only requested live and archived conversation titles", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY, title TEXT NOT NULL, archived_at TEXT, deleted_at TEXT
    )`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('live', 'Current', NULL, NULL),
      ('archived', 'Archived', 'yesterday', NULL),
      ('deleted', 'Deleted', NULL, 'yesterday'),
      ('unrequested', 'Unrequested', NULL, NULL)`;
    assert.deepEqual(
      yield* readThreadTitles({
        threadIds: ["live", "archived", "deleted", "unknown", "live"].map(ThreadId.makeUnsafe),
      }),
      { live: "Current", archived: "Archived" },
    );
    assert.deepEqual(yield* readThreadTitles({ threadIds: [] }), {});
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it("bounds the wire query and requires orchestration read access", () => {
  const check = Schema.is(OrchestrationV2GetThreadTitlesInput);
  const ids = Array.from({ length: THREAD_TITLE_LOOKUP_LIMIT }, (_, index) => `thread-${index}`);
  assert.isTrue(check({ threadIds: ids }));
  assert.isFalse(check({ threadIds: [...ids, "overflow"] }));
  assert.strictEqual(
    requiredScopeForRpcMethod(ORCHESTRATION_V2_WS_METHODS.getThreadTitles),
    AuthOrchestrationReadScope,
  );
});
