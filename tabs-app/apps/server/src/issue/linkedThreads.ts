import { IssueLinkedThreadsResult, IssueOperationError, type IssueRef } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const decodeResult = Schema.decodeUnknownEffect(IssueLinkedThreadsResult);

export const listLinkedIssueThreads = Effect.fn("listLinkedIssueThreads")(
  function* (issue: IssueRef) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      id: string;
      projectId: string;
      title: string;
      archivedAt: string | null;
      settled: number;
    }>`
    SELECT thread.thread_id AS id, thread.project_id AS "projectId", thread.title,
      thread.archived_at AS "archivedAt",
      (json_extract(thread.payload_json, '$.settledOverride') IS 'settled' OR
        (json_extract(thread.payload_json, '$.settledOverride') IS NOT 'active'
          AND json_extract(thread.payload_json, '$.settledAt') IS NOT NULL)) AS settled
    FROM orchestration_v2_projection_threads AS thread
    INNER JOIN projection_projects AS project ON project.project_id = thread.project_id
    WHERE thread.deleted_at IS NULL AND project.deleted_at IS NULL
      AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
      AND EXISTS (
        SELECT 1
        FROM json_each(COALESCE(
          json_extract(thread.payload_json, '$.issueLinks'),
          json_array(json_object('ref', json_extract(thread.payload_json, '$.linkedIssue')))
        )) AS link
        WHERE json_extract(link.value, '$.ref.tracker') = ${issue.tracker}
          AND json_extract(link.value, '$.ref.host') = ${issue.host} COLLATE NOCASE
          AND json_extract(link.value, '$.ref.scope') = ${issue.scope} COLLATE NOCASE
          AND json_extract(link.value, '$.ref.key') = ${issue.key} COLLATE NOCASE
      )
    ORDER BY thread.updated_at DESC, thread.thread_id ASC
  `;
    return yield* decodeResult({
      threads: rows.map(({ settled, ...thread }) => ({ ...thread, settled: settled === 1 })),
    });
  },
  Effect.mapError(
    () => new IssueOperationError({ detail: "Could not load linked conversations." }),
  ),
);
