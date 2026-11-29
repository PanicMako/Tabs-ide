import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import { makeDatabaseStorage, DATABASE_RECLAIM_PAGES_PER_REQUEST } from "./DatabaseStorage.ts";
import * as SqlitePersistence from "./Sqlite.ts";

it.effect("bounds incremental reclaim and leaves retained rows intact", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-database-storage-" });
    const databasePath = path.join(directory, "statev2.sqlite");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const storage = makeDatabaseStorage(sql);
      yield* sql`CREATE TABLE storage_probe(id INTEGER PRIMARY KEY, data BLOB)`;
      yield* sql`INSERT INTO storage_probe VALUES (1, x'01'), (2, randomblob(1048576))`;
      yield* sql`DELETE FROM storage_probe WHERE id = 2`;
      yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      const fileBefore = yield* fs.stat(databasePath);

      const before = Option.getOrThrow(yield* Stream.runHead(storage.changes(true)));
      const readOnly = Option.getOrThrow(yield* Stream.runHead(storage.changes(false)));
      const [page] = yield* sql<{ page_size: number }>`PRAGMA page_size`;
      assert.isNotNull(before);
      assert.equal(before?.incrementalVacuumEnabled, true);
      assert.equal(before?.canReclaim, true);
      assert.equal(readOnly?.canReclaim, false);

      yield* storage.reclaim;

      const after = Option.getOrThrow(yield* Stream.runHead(storage.changes(true)));
      assert.isNotNull(after);
      assert.equal(
        (before?.reclaimableBytes ?? 0) - (after?.reclaimableBytes ?? 0),
        DATABASE_RECLAIM_PAGES_PER_REQUEST * (page?.page_size ?? 0),
      );
      assert.isBelow(after?.databaseBytes ?? Infinity, before?.databaseBytes ?? 0);
      assert.deepEqual([...(yield* sql`SELECT id FROM storage_probe`)], [{ id: 1 }]);
      yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      const fileAfter = yield* fs.stat(databasePath);
      assert.isTrue(fileAfter.size < fileBefore.size);
    }).pipe(Effect.provide(SqlitePersistence.layerFromPath(databasePath)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("still reports storage for a legacy database and rejects online reclaim", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA auto_vacuum = NONE`;
    yield* sql`CREATE TABLE legacy_probe(data BLOB)`;
    yield* sql`INSERT INTO legacy_probe VALUES (randomblob(65536))`;
    yield* sql`DELETE FROM legacy_probe`;
    const storage = makeDatabaseStorage(sql);

    const status = Option.getOrThrow(yield* Stream.runHead(storage.changes(true)));
    assert.equal(status?.incrementalVacuumEnabled, false);
    assert.equal(status?.canReclaim, false);
    assert.isAbove(status?.reclaimableBytes ?? 0, 0);
    assert.equal((yield* Effect.flip(storage.reclaim))._tag, "DatabaseReclaimError");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
