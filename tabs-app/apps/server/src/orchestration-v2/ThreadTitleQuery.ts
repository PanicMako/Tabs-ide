import {
  OrchestrationV2GetShellSnapshotError,
  type OrchestrationV2GetThreadTitlesInput,
  type ThreadId,
  type ProjectId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const readLinkedThreads = Effect.fn("ThreadTitleQuery.read")(function* ({
  threadIds,
}: OrchestrationV2GetThreadTitlesInput) {
  if (threadIds.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ thread_id: ThreadId; title: string; project_id: ProjectId }>`
    SELECT thread_id, title, project_id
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
});

export const readThreadTitles = (input: OrchestrationV2GetThreadTitlesInput) =>
  readLinkedThreads(input).pipe(
    Effect.map((rows) =>
      Object.fromEntries(rows.map(({ thread_id, title }) => [thread_id, title])),
    ),
  );

export const readThreadLinkMetadata = (input: OrchestrationV2GetThreadTitlesInput) =>
  readLinkedThreads(input).pipe(
    Effect.map((rows) =>
      Object.fromEntries(
        rows.map(({ thread_id, title, project_id }) => [
          thread_id,
          { title, projectId: project_id },
        ]),
      ),
    ),
  );
