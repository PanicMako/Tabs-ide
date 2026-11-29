import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { pathKey } from "../workspace/TaskFolderLayout.ts";
import { canonicalPath, toPosix } from "./gitEvidence.ts";
import { isInside } from "./usage.ts";

/** Deleted threads can still have durable work, including side-chat teardown. */
export const readThreadWorktreeRuntimeState = Effect.fn(
  "WorkspaceCleanup.readThreadWorktreeRuntimeState",
)(function* (checkout: string) {
  const sql = yield* SqlClient.SqlClient;
  const outstanding = yield* sql<{ path: string; failed: number }>`
      SELECT json_extract(t.payload_json, '$.worktreePath') AS path,
             MAX(e.status = 'failed') AS failed
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_effect_outbox e ON e.thread_id = t.thread_id
      WHERE e.status NOT IN ('succeeded', 'cancelled')
        AND json_extract(t.payload_json, '$.worktreePath') IS NOT NULL
      GROUP BY path
    `;
  const states = yield* Effect.promise(() =>
    Promise.all(
      outstanding.map(async ({ path, failed }) => ({
        path: toPosix(pathKey(await canonicalPath(path))),
        failed,
      })),
    ),
  );
  const related = states.filter(({ path }) => isInside(checkout, path));
  if (related.some(({ failed }) => failed)) return "failed" as const;
  return related.length > 0 ? ("pending" as const) : ("clear" as const);
});
