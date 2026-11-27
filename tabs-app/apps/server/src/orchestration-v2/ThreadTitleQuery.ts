import {
  OrchestrationV2GetShellSnapshotError,
  type OrchestrationV2GetThreadTitlesInput,
  type ThreadId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export const readThreadTitles = Effect.fn("ThreadTitleQuery.read")(function* ({
  threadIds,
}: OrchestrationV2GetThreadTitlesInput) {
  if (threadIds.length === 0) return {};
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ thread_id: ThreadId; title: string }>`
    SELECT thread_id, title
    FROM orchestration_v2_projection_threads
    WHERE thread_id IN ${sql.in([...new Set(threadIds)])} AND deleted_at IS NULL
  `.pipe(
    Effect.mapError(
      (cause) =>
        new OrchestrationV2GetShellSnapshotError({
          message: "Failed to load conversation titles",
          cause,
        }),
    ),
  );
  return Object.fromEntries(rows.map(({ thread_id, title }) => [thread_id, title]));
});
