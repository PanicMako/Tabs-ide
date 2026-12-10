import {
  IsoDateTime,
  MessageId,
  OrchestrationThreadSearchSource,
  type OrchestrationSearchThreadsInput,
  type OrchestrationSearchThreadsResult,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as SqlSchema from "effect/unstable/sql/SqlSchema";

/** Carries no query text: search input is user content. */
export class ThreadSearchError extends Schema.TaggedError<ThreadSearchError>()(
  "ThreadSearchError",
  {
    operation: Schema.Literals(["query", "decode"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Thread search ${this.operation} failed.`;
  }
}

const SearchRequest = Schema.Struct({
  pattern: Schema.String,
  limit: Schema.Int,
  projectId: Schema.optionalKey(ProjectId),
  archived: Schema.optionalKey(Schema.Boolean),
});
const SearchRow = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  threadTitle: Schema.String,
  source: OrchestrationThreadSearchSource,
  matchText: Schema.String,
  messageCreatedAt: Schema.NullOr(IsoDateTime),
  messageId: MessageId,
  sourceItemId: Schema.NullOr(TurnItemId),
});

function escapeLikePattern(value: string): string {
  return value.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_");
}

function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

/** At most 240 characters, centred near the first match. */
function buildSearchSnippet(text: string, query: string): string {
  const normalizedText = text.replace(/\s+/g, " ").trim();
  if (normalizedText.length <= 240) {
    return normalizedText;
  }
  const normalizedQuery = foldAsciiCase(query.replace(/\s+/g, " ").trim());
  const matchIndex = foldAsciiCase(normalizedText).indexOf(normalizedQuery);
  const bodyLength = 236;
  const idealStart = Math.max(0, matchIndex - 72);
  const start = Math.min(idealStart, normalizedText.length - bodyLength);
  const end = Math.min(normalizedText.length, start + bodyLength);
  return `${start > 0 ? "…" : ""}${normalizedText.slice(start, end)}${
    end < normalizedText.length ? "…" : ""
  }`;
}

/**
 * Searches titles and finished user and assistant messages of V2 threads in
 * active projects, with optional archive scope. Legacy V1 transcripts enter
 * the search after import.
 */
export class ThreadSearch extends Context.Service<
  ThreadSearch,
  {
    readonly search: (
      input: OrchestrationSearchThreadsInput,
    ) => Effect.Effect<OrchestrationSearchThreadsResult, ThreadSearchError>;
  }
>()("t3/orchestration-v2/ThreadSearch") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const visibleThreads = (projectId: string | undefined, archived: boolean | undefined) => sql`
    threads.deleted_at IS NULL
    AND ${archived ? sql`threads.archived_at IS NOT NULL` : sql`threads.archived_at IS NULL`}
    AND json_extract(threads.payload_json, '$.lineage.sideChat') IS NOT 1
    AND json_extract(threads.payload_json, '$.lineage.teammate') IS NOT 1
    AND projects.deleted_at IS NULL
    ${projectId === undefined ? sql`` : sql`AND threads.project_id = ${projectId}`}
  `;

  const searchTitles = SqlSchema.findAll({
    Request: SearchRequest,
    Result: Schema.Struct({ threadId: ThreadId, projectId: ProjectId, title: Schema.String }),
    execute: ({ pattern, limit, projectId, archived }) => sql`
      SELECT
        threads.thread_id AS "threadId", threads.project_id AS "projectId",
        threads.title AS title
      FROM orchestration_v2_projection_threads AS threads
      INNER JOIN projection_projects AS projects ON projects.project_id = threads.project_id
      WHERE ${visibleThreads(projectId, archived)}
        AND threads.title LIKE ${pattern} ESCAPE '!'
      ORDER BY threads.updated_at DESC, threads.thread_id ASC
      LIMIT ${limit}
    `,
  });

  // One best match per thread: user messages outrank assistant ones, then the
  // newest message wins. Threads order by match kind, then recency.
  const searchRows = SqlSchema.findAll({
    Request: SearchRequest,
    Result: SearchRow,
    execute: ({ pattern, limit, projectId, archived }) => sql`
      WITH candidate AS (
        SELECT
          threads.thread_id,
          threads.project_id,
          threads.title AS thread_title,
          messages.role,
          json_extract(messages.payload_json, '$.text') AS match_text,
          messages.created_at AS message_created_at,
          messages.message_id,
          threads.updated_at AS thread_updated_at
        FROM orchestration_v2_projection_messages AS messages
        INNER JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = messages.thread_id
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        WHERE ${visibleThreads(projectId, archived)}
          AND messages.streaming = 0
          AND messages.role IN ('user', 'assistant')
          AND json_extract(messages.payload_json, '$.text') LIKE ${pattern} ESCAPE '!'
      ),
      ranked AS (
        SELECT
          thread_id,
          project_id,
          thread_title,
          role AS source,
          match_text,
          message_created_at,
          message_id,
          CASE role WHEN 'user' THEN 0 ELSE 1 END AS match_rank,
          thread_updated_at,
          ROW_NUMBER() OVER (
            PARTITION BY thread_id
            ORDER BY
              CASE role WHEN 'user' THEN 0 ELSE 1 END ASC,
              message_created_at DESC,
              message_id ASC
          ) AS thread_match_rank
        FROM candidate
      )
      SELECT
        thread_id AS "threadId",
        project_id AS "projectId",
        thread_title AS "threadTitle",
        source,
        match_text AS "matchText",
        message_created_at AS "messageCreatedAt",
        message_id AS "messageId",
        (
          SELECT item.turn_item_id FROM orchestration_v2_projection_turn_items AS item
          WHERE item.thread_id = ranked.thread_id
            AND item.type IN ('user_message', 'assistant_message')
            AND json_extract(item.payload_json, '$.messageId') = ranked.message_id
          ORDER BY item.ordinal DESC LIMIT 1
        ) AS "sourceItemId"
      FROM ranked
      WHERE thread_match_rank = 1
      ORDER BY match_rank ASC, thread_updated_at DESC, thread_id ASC
      LIMIT ${limit}
    `,
  });

  const search: ThreadSearch["Service"]["search"] = Effect.fn("ThreadSearch.search")(
    function* (input) {
      const request = {
        ...input,
        pattern: `%${escapeLikePattern(input.query)}%`,
        limit: input.limit ?? 50,
      };
      const mapError = (cause: unknown) =>
        new ThreadSearchError({
          operation: Schema.isSchemaError(cause) ? "decode" : "query",
          cause,
        });
      const rows = yield* searchRows(request).pipe(Effect.mapError(mapError));
      const titleMatches = input.includeTitles
        ? yield* searchTitles(request).pipe(Effect.mapError(mapError))
        : undefined;
      return {
        matches: rows.map((row) => ({
          threadId: row.threadId,
          projectId: row.projectId,
          threadTitle: row.threadTitle,
          source: row.source,
          snippet: buildSearchSnippet(row.matchText, input.query),
          messageCreatedAt: row.messageCreatedAt,
          messageId: row.messageId,
          ...(row.sourceItemId ? { sourceItemId: row.sourceItemId } : {}),
        })),
        ...(titleMatches ? { titleMatches } : {}),
      };
    },
  );

  return ThreadSearch.of({ search });
});

export const layer = Layer.effect(ThreadSearch, make);
