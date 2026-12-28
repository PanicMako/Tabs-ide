import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export interface GuestShareSessionRecord {
  readonly shareId: string;
  readonly expiresAt: number;
  readonly browserBinding: string | null;
  readonly revokedAt: number | null;
}

export interface GuestShareSessionStoreShape {
  readonly cleanupExpired: (now: number, limit?: number) => Effect.Effect<void, unknown>;
  readonly create: (shareId: string, expiresAt: number) => Effect.Effect<void, unknown>;
  readonly get: (shareId: string) => Effect.Effect<GuestShareSessionRecord | null, unknown>;
  readonly bindBrowser: (
    shareId: string,
    binding: string,
    now: number,
  ) => Effect.Effect<boolean, unknown>;
  readonly revoke: (shareId: string, now: number) => Effect.Effect<void, unknown>;
}

export class GuestShareSessionStore extends Context.Service<
  GuestShareSessionStore,
  GuestShareSessionStoreShape
>()("tabs/guest/GuestShareSessionStore") {}

export const layer = Layer.effect(
  GuestShareSessionStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
        CREATE TABLE IF NOT EXISTS guest_share_sessions (
          share_id TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL,
          browser_binding TEXT,
          revoked_at INTEGER
        )
      `;

    return {
      cleanupExpired: (now: number, limit = 100) =>
        sql`
            DELETE FROM guest_share_sessions
            WHERE share_id IN (
              SELECT share_id FROM guest_share_sessions
              WHERE expires_at <= ${now}
              ORDER BY expires_at ASC
              LIMIT ${Math.max(1, Math.min(500, Math.floor(limit)))}
            )
          `.pipe(Effect.asVoid),
      create: (shareId: string, expiresAt: number) =>
        sql`INSERT INTO guest_share_sessions (share_id, expires_at) VALUES (${shareId}, ${expiresAt})`.pipe(
          Effect.asVoid,
        ),
      get: (shareId: string) =>
        sql<GuestShareSessionRecord>`
            SELECT share_id AS shareId, expires_at AS expiresAt,
              browser_binding AS browserBinding, revoked_at AS revokedAt
            FROM guest_share_sessions WHERE share_id = ${shareId}
          `.pipe(Effect.map((rows) => rows[0] ?? null)),
      bindBrowser: (shareId: string, binding: string, now: number) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
                UPDATE guest_share_sessions SET browser_binding = ${binding}
                WHERE share_id = ${shareId} AND expires_at > ${now}
                  AND revoked_at IS NULL AND (browser_binding IS NULL OR browser_binding = ${binding})
              `;
            const rows = yield* sql<{ readonly browserBinding: string | null }>`
                SELECT browser_binding AS browserBinding FROM guest_share_sessions
                WHERE share_id = ${shareId} AND expires_at > ${now} AND revoked_at IS NULL
              `;
            return rows[0]?.browserBinding === binding;
          }),
        ),
      revoke: (shareId: string, now: number) =>
        sql`UPDATE guest_share_sessions SET revoked_at = ${now} WHERE share_id = ${shareId} AND revoked_at IS NULL`.pipe(
          Effect.asVoid,
        ),
    } satisfies GuestShareSessionStoreShape;
  }),
);
