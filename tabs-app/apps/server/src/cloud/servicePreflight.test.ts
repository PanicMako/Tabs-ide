import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/unstable/cli";

import { servicePreflightCommand } from "../cli/servicePreflight.ts";
import { migrationManifest } from "../persistence/Migrations.ts";
import { runServicePreflight } from "./servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

function seedLedger(filename: string, migrations: ReadonlyArray<readonly [number, string]>) {
  const db = new NodeSqlite.DatabaseSync(filename);
  try {
    db.exec("CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT)");
    const insert = db.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?)");
    for (const [id, name] of migrations) insert.run(id, name);
  } finally {
    db.close();
  }
}

const makeFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-service-preflight-" });
  return {
    fs,
    databasePath: path.join(directory, "statev2.sqlite"),
    legacyPath: path.join(directory, "state.sqlite"),
  };
});

const preflight = (databasePath: string, launcherProtocol: number = SERVICE_LAUNCHER_PROTOCOL) =>
  runServicePreflight({ databasePath, launcherProtocol, version: "1.2.3" });

const ready = {
  status: "ready",
  version: "1.2.3",
  launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
};

it.layer(NodeServices.layer)("service preflight", (it) => {
  for (const launcherProtocol of [1, 2]) {
    it.effect(`blocks legacy launcher protocol ${launcherProtocol}`, () =>
      Effect.gen(function* () {
        const { databasePath } = yield* makeFixture;
        expect(yield* preflight(databasePath, launcherProtocol)).toEqual({
          status: "blocked",
          version: "1.2.3",
          reason:
            "This release requires a newer Tabs service launcher. Update it on the server machine.",
        });
      }),
    );
  }

  it.effect("accepts a fresh installation without creating its database", () =>
    Effect.gen(function* () {
      const { fs, databasePath, legacyPath } = yield* makeFixture;
      expect(yield* preflight(databasePath)).toEqual(ready);
      expect(yield* fs.exists(databasePath)).toBe(false);
      expect(yield* fs.exists(legacyPath)).toBe(false);
    }),
  );

  it.effect("accepts an existing SQLite database without a migration ledger", () =>
    Effect.gen(function* () {
      const { databasePath } = yield* makeFixture;
      new NodeSqlite.DatabaseSync(databasePath).close();
      expect(yield* preflight(databasePath)).toEqual(ready);
    }),
  );

  it.effect("accepts the current and recognized legacy migration histories", () =>
    Effect.gen(function* () {
      const { databasePath, legacyPath } = yield* makeFixture;
      seedLedger(legacyPath, [[41, "ThreadSummaryTimeline"]]);
      expect(yield* preflight(databasePath)).toEqual(ready);
      seedLedger(databasePath, migrationManifest);
      expect(yield* preflight(databasePath)).toEqual(ready);
    }),
  );

  it.effect("accepts a V2 preview that startup can reconcile without rewriting it", () =>
    Effect.gen(function* () {
      const { fs, databasePath } = yield* makeFixture;
      seedLedger(databasePath, [
        ...migrationManifest.filter(([id]) => id < 53),
        [53, "OrchestrationV2"],
      ]);
      const before = yield* fs.readFile(databasePath);
      expect(yield* preflight(databasePath)).toEqual(ready);
      expect(yield* fs.readFile(databasePath)).toEqual(before);
    }),
  );

  it.effect("rejects a newer migration on the staged CLI path with a JSON result", () =>
    Effect.gen(function* () {
      const { fs, databasePath } = yield* makeFixture;
      const newerId = Math.max(...migrationManifest.map(([id]) => id)) + 1;
      seedLedger(databasePath, [[newerId, "FromNewerBuild"]]);
      const before = yield* fs.readFile(databasePath);
      yield* Command.runWith(servicePreflightCommand, { version: "1.2.3" })([
        "--database-path",
        databasePath,
        "--launcher-protocol",
        String(SERVICE_LAUNCHER_PROTOCOL),
      ]);
      const lines = yield* TestConsole.logLines;
      expect(lines).toHaveLength(1);
      expect(JSON.parse(String(lines[0]))).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining(`${newerId}: FromNewerBuild`),
      });
      expect(yield* fs.readFile(databasePath)).toEqual(before);
    }).pipe(Effect.provide(TestConsole.layer)),
  );

  it.effect("reads committed migrations from a running server's WAL", () =>
    Effect.gen(function* () {
      const { databasePath } = yield* makeFixture;
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(databasePath)),
        (db) => Effect.sync(() => db.close()),
      );
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY, name TEXT)");
      db.prepare("INSERT INTO effect_sql_migrations VALUES (?, ?)").run(41, "ConflictingMigration");
      expect(yield* preflight(databasePath)).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining("41: ConflictingMigration"),
      });
    }),
  );

  it.effect("checks the database startup would import if no V2 file exists", () =>
    Effect.gen(function* () {
      const { fs, databasePath, legacyPath } = yield* makeFixture;
      seedLedger(legacyPath, [[41, "OtherMigrationUsingId41"]]);
      expect(yield* preflight(databasePath)).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining("41: OtherMigrationUsingId41"),
      });
      expect(yield* fs.exists(databasePath)).toBe(false);
      seedLedger(databasePath, migrationManifest);
      expect(yield* preflight(databasePath)).toEqual(ready);
    }),
  );

  it.effect("rejects an unreadable database", () =>
    Effect.gen(function* () {
      const { fs, databasePath } = yield* makeFixture;
      yield* fs.writeFileString(databasePath, "invalid SQLite");
      expect(yield* preflight(databasePath)).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining("Could not read"),
      });
    }),
  );
});
