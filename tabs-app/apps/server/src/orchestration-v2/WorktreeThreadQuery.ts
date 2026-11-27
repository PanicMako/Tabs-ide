import {
  OrchestrationV2GetShellSnapshotError,
  ThreadId,
  type OrchestrationV2GetWorktreeThreadIdsInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export const readWorktreeThreadIds = Effect.fn("WorktreeThreadQuery.read")(function* ({
  worktreePath,
}: OrchestrationV2GetWorktreeThreadIdsInput) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string }>`
    SELECT thread_id
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL
      AND json_extract(payload_json, '$.worktreePath') = ${worktreePath}
    ORDER BY thread_id
  `.pipe(
    Effect.mapError(
      (cause) =>
        new OrchestrationV2GetShellSnapshotError({
          message: "Failed to load the worktree's threads",
          cause,
        }),
    ),
  );
  return { threadIds: rows.map(({ thread_id }) => ThreadId.make(thread_id)) };
});
