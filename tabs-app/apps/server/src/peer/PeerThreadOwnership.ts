import type { AuthSessionId } from "@tabs/contracts";
import { ThreadId } from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export class PeerThreadOwnershipError extends Schema.TaggedError<PeerThreadOwnershipError>()(
  "PeerThreadOwnershipError",
  { reason: Schema.Literals(["owned", "storage"]) },
) {}

interface ShareRemoval {
  readonly sessionId: AuthSessionId;
  readonly threadId: ThreadId;
}

export class PeerThreadOwnership extends Context.Service<
  PeerThreadOwnership,
  {
    /** Reserve a server-issued thread ID for this link before launch. Safe to retry. */
    readonly grant: (
      sessionId: AuthSessionId,
      threadId: ThreadId,
    ) => Effect.Effect<void, PeerThreadOwnershipError>;
    readonly allows: (
      sessionId: AuthSessionId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, PeerThreadOwnershipError>;
    readonly canRead: (
      sessionId: AuthSessionId,
      threadId: ThreadId,
      sharedOnly?: boolean,
    ) => Effect.Effect<boolean, PeerThreadOwnershipError>;
    readonly share: (
      sessionId: AuthSessionId,
      threadId: ThreadId,
      enabled: boolean,
    ) => Effect.Effect<void, PeerThreadOwnershipError>;
    readonly list: (
      sessionId: AuthSessionId,
      sharedOnly?: boolean,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, PeerThreadOwnershipError>;
    readonly subscribeShareRemovals: Effect.Effect<
      PubSub.Subscription<ShareRemoval>,
      never,
      Scope.Scope
    >;
  }
>()("tabs/peer/PeerThreadOwnership") {}

export const layer = Layer.effect(
  PeerThreadOwnership,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const removals = yield* PubSub.unbounded<ShareRemoval>();
    const storageError = () => new PeerThreadOwnershipError({ reason: "storage" });

    const allows = (sessionId: AuthSessionId, threadId: ThreadId) =>
      sql<{ readonly granted: number }>`
        SELECT 1 AS granted
        FROM peer_thread_ownership
        WHERE session_id = ${sessionId} AND thread_id = ${threadId}
      `.pipe(
        Effect.map((rows) => rows.length === 1),
        Effect.mapError(storageError),
      );

    const grant = (sessionId: AuthSessionId, threadId: ThreadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
            INSERT INTO peer_thread_ownership (thread_id, session_id)
            VALUES (${threadId}, ${sessionId})
            ON CONFLICT(thread_id) DO NOTHING
          `.pipe(Effect.mapError(storageError));
            if (!(yield* allows(sessionId, threadId))) {
              return yield* new PeerThreadOwnershipError({ reason: "owned" });
            }
          }),
        )
        .pipe(Effect.catchTag("SqlError", () => storageError()));

    const canRead = (sessionId: AuthSessionId, threadId: ThreadId, sharedOnly = false) =>
      sql<{ readonly granted: number }>`
        SELECT 1 AS granted FROM peer_thread_ownership
        WHERE ${sharedOnly ? 0 : 1} AND session_id = ${sessionId} AND thread_id = ${threadId}
        UNION
        SELECT 1 AS granted FROM peer_thread_readers
        WHERE session_id = ${sessionId} AND thread_id = ${threadId}
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(storageError),
      );

    const share = (sessionId: AuthSessionId, threadId: ThreadId, enabled: boolean) =>
      (enabled
        ? sql`
        INSERT INTO peer_thread_readers (session_id, thread_id)
        VALUES (${sessionId}, ${threadId})
        ON CONFLICT(session_id, thread_id) DO NOTHING
      `
        : sql`
        DELETE FROM peer_thread_readers
        WHERE session_id = ${sessionId} AND thread_id = ${threadId}
      `
      ).pipe(
        Effect.mapError(storageError),
        Effect.andThen(enabled ? Effect.void : PubSub.publish(removals, { sessionId, threadId })),
        Effect.asVoid,
      );

    const list = (sessionId: AuthSessionId, sharedOnly = false) =>
      sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM peer_thread_ownership
        WHERE ${sharedOnly ? 0 : 1} AND session_id = ${sessionId}
        UNION
        SELECT thread_id
        FROM peer_thread_readers
        WHERE session_id = ${sessionId}
      `.pipe(
        Effect.map((rows) => rows.map(({ thread_id }) => ThreadId.makeUnsafe(thread_id))),
        Effect.mapError(storageError),
      );

    return PeerThreadOwnership.of({
      allows,
      canRead,
      grant,
      share,
      list,
      subscribeShareRemovals: PubSub.subscribe(removals),
    });
  }),
);
