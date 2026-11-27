import { threadIssueIdentity, threadIssueLinksOf } from "@tabs/shared/threadIssueLinks";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
} from "@tabs/shared/threadPullRequests";
import {
  PullRequestLinkedThreadsResult,
  PullRequestOperationError,
  type OrchestrationV2DomainEvent,
  type ThreadId,
  type ThreadPullRequestKey,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const decodeLinkedThreads = Schema.decodeUnknownEffect(PullRequestLinkedThreadsResult);

export const listLinkedPullRequestThreads = Effect.fn("listLinkedPullRequestThreads")(
  function* (input: ThreadPullRequestKey) {
    const key = normalizeThreadPullRequestKey(input);
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      id: string;
      projectId: string;
      title: string;
      archivedAt: string | null;
      host: string | null;
      repository: string;
      number: number;
      url: string;
    }>`
      SELECT t.thread_id AS id, t.project_id AS "projectId", t.title,
        t.archived_at AS "archivedAt", json_extract(link.value, '$.host') AS host,
        json_extract(link.value, '$.repository') AS repository,
        json_extract(link.value, '$.number') AS number,
        json_extract(link.value, '$.url') AS url,
        t.updated_at AS "updatedAt"
      FROM orchestration_v2_projection_threads AS t
      JOIN json_each(t.payload_json, '$.pullRequests') AS link
      WHERE json_extract(link.value, '$.number') = ${key.number}
        AND json_extract(link.value, '$.source') != 'stack-dismissed'
        AND t.deleted_at IS NULL
        AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
      UNION ALL
      SELECT t.thread_id AS id, t.project_id AS "projectId", t.title,
        t.archived_at AS "archivedAt", NULL AS host,
        json_extract(t.payload_json, '$.linkedPullRequest.repository') AS repository,
        json_extract(t.payload_json, '$.linkedPullRequest.number') AS number,
        json_extract(t.payload_json, '$.linkedPullRequest.url') AS url,
        t.updated_at AS "updatedAt"
      FROM orchestration_v2_projection_threads AS t
      WHERE json_type(t.payload_json, '$.pullRequests') IS NULL
        AND json_type(t.payload_json, '$.linkedPullRequest') = 'object'
        AND json_extract(t.payload_json, '$.linkedPullRequest.number') = ${key.number}
        AND t.deleted_at IS NULL
        AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
      ORDER BY "updatedAt" DESC, id ASC
    `;
    const threads = rows
      .filter((row) =>
        threadPullRequestKeysEqual(
          row.host === null ? legacyThreadPullRequestKey(row) : { ...row, host: row.host },
          key,
        ),
      )
      .map(({ id, projectId, title, archivedAt }) => ({ id, projectId, title, archivedAt }));
    return yield* decodeLinkedThreads({ threads });
  },
  Effect.mapError(
    (cause) =>
      new PullRequestOperationError({
        operation: "linkedThreads",
        detail: "Could not load linked threads.",
        cause,
      }),
  ),
);

/** Classify projection changes separately from activity that only changes row order. */
export function makeLinkedThreadsChangeDetector() {
  const views = new Map<ThreadId, string | null>();
  const activeAt = new Map<ThreadId, number>();
  const rememberView = (threadId: ThreadId, view: string | null) => {
    views.delete(threadId);
    views.set(threadId, view);
    if (views.size > 4_096) {
      const oldest = views.keys().next().value;
      if (oldest !== undefined) {
        views.delete(oldest);
        activeAt.delete(oldest);
      }
    }
  };
  const newerActivity = (threadId: ThreadId, at: DateTime.Utc) => {
    const previous = activeAt.get(threadId);
    const millis = DateTime.toEpochMillis(at);
    if (previous === undefined || millis <= previous) return false;
    activeAt.set(threadId, millis);
    return true;
  };

  return (event: OrchestrationV2DomainEvent): "changed" | "reordered" | null => {
    if (!event.type.startsWith("thread.")) {
      return !views.has(event.threadId) || newerActivity(event.threadId, event.occurredAt)
        ? "reordered"
        : null;
    }
    if (!("lineage" in event.payload)) return null;
    const thread = event.payload;
    const keys =
      thread.pullRequests === undefined && thread.linkedPullRequest
        ? [threadPullRequestKeyOf(legacyThreadPullRequestKey(thread.linkedPullRequest))]
        : visibleThreadPullRequests(thread.pullRequests ?? [])
            .map(threadPullRequestKeyOf)
            .toSorted();
    const issueKeys = threadIssueLinksOf(thread)
      .map((link) => threadIssueIdentity(link.ref))
      .toSorted();
    const settled =
      thread.settledOverride === "settled" ||
      (thread.settledOverride !== "active" && thread.settledAt !== null);
    const view =
      thread.deletedAt !== null ||
      thread.lineage.sideChat ||
      (keys.length === 0 && issueKeys.length === 0)
        ? null
        : JSON.stringify([
            keys,
            issueKeys,
            thread.title,
            thread.projectId,
            thread.archivedAt !== null,
            settled,
          ]);
    const known = views.has(event.threadId) || event.type === "thread.created";
    const previous = views.get(event.threadId) ?? null;
    if (event.type === "thread.deleted") views.delete(event.threadId);
    else rememberView(event.threadId, view);
    if (view === null) activeAt.delete(event.threadId);
    if (!known || view !== previous) {
      if (view !== null) activeAt.set(event.threadId, DateTime.toEpochMillis(thread.updatedAt));
      return "changed";
    }
    return newerActivity(event.threadId, thread.updatedAt) ? "reordered" : null;
  };
}
