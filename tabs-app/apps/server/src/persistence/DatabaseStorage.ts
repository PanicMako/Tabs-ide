import { DatabaseReclaimError, type DatabaseStorageStatus } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

export const DATABASE_RECLAIM_PAGES_PER_REQUEST = 128;

export function makeDatabaseStorage(sql: SqlClient.SqlClient) {
  const inspect = Effect.gen(function* () {
    const [layout] = yield* sql<{
      readonly databaseBytes: number;
      readonly freePages: number;
      readonly pageSize: number;
      readonly autoVacuum: number;
    }>`
      SELECT page_count * page_size AS databaseBytes,
             freelist_count AS freePages,
             page_size AS pageSize,
             auto_vacuum AS autoVacuum
      FROM pragma_page_count(), pragma_freelist_count(), pragma_page_size(), pragma_auto_vacuum()
    `;
    return layout;
  });

  const changes = (mayReclaim: boolean) =>
    Stream.fromEffect(
      inspect.pipe(
        Effect.map((layout): DatabaseStorageStatus | null =>
          layout
            ? {
                databaseBytes: layout.databaseBytes,
                reclaimableBytes: layout.freePages * layout.pageSize,
                incrementalVacuumEnabled: layout.autoVacuum === 2,
                canReclaim: mayReclaim && layout.autoVacuum === 2,
              }
            : null,
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Database storage inspection failed", { cause }).pipe(Effect.as(null)),
        ),
      ),
    ).pipe(
      Stream.repeat(Schedule.spaced("30 seconds")),
      Stream.changesWith(
        (previous, next) =>
          previous?.databaseBytes === next?.databaseBytes &&
          previous?.reclaimableBytes === next?.reclaimableBytes &&
          previous?.incrementalVacuumEnabled === next?.incrementalVacuumEnabled &&
          previous?.canReclaim === next?.canReclaim,
      ),
    );

  const reclaim = Effect.gen(function* () {
    const layout = yield* inspect;
    if (layout?.autoVacuum !== 2) {
      return yield* new DatabaseReclaimError({
        reason: "This database does not support incremental space reclamation.",
      });
    }
    const pages = Math.min(DATABASE_RECLAIM_PAGES_PER_REQUEST, layout.freePages);
    if (pages === 0) return;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // node:sqlite steps once for this PRAGMA. Stay in one bounded transaction
        // so each page does not require its own commit.
        for (let page = 0; page < pages; page++) {
          yield* sql`PRAGMA incremental_vacuum(1)`;
        }
      }),
    );
  }).pipe(
    Effect.catchTag("SqlError", (cause) =>
      Effect.logWarning("Database space reclamation failed", { cause }).pipe(
        Effect.andThen(
          Effect.fail(
            new DatabaseReclaimError({ reason: "Could not reclaim database space. Try again." }),
          ),
        ),
      ),
    ),
    Effect.withSpan("DatabaseStorage.reclaim"),
  );

  return { changes, reclaim };
}
