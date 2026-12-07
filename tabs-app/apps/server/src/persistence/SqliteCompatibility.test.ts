import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/unstable/sql/Migrator";
import { migrationEntries, migrationManifest, runMigrations } from "./Migrations.ts";
import OrchestrationV2 from "./Migrations/054_OrchestrationV2.ts";
import ReviewWorkspace from "./Migrations/075_ReviewWorkspace.ts";
import {
  assertDatabaseCompatibility,
  findIncompatibleMigration,
  layerFromPath,
  SqlitePersistenceMemory,
} from "./Sqlite.ts";

it.layer(SqlitePersistenceMemory)("database compatibility", (it) => {
  it.effect("accepts the current migration ledger", () => assertDatabaseCompatibility());
  it.effect("refuses a newer migration without changing events or migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name, created_at) VALUES (99, 'FutureMigration', '2026-10-16')`;
      const before = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      const result = yield* Effect.result(assertDatabaseCompatibility());
      assert.equal(result._tag, "Failure");
      if (result._tag === "Failure") {
        assert.include(String(result.failure), "99: FutureMigration");
        assert.include(String(result.failure), "preserved");
      }
      assert.deepEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        before,
      );
      assert.deepEqual(yield* sql`SELECT * FROM orchestration_events`, []);
    }),
  );
  it.effect("rejects a different migration using an existing ID", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE effect_sql_migrations SET name = 'ForeignSchema' WHERE migration_id = 47`;
      const result = yield* Effect.result(assertDatabaseCompatibility());
      assert.equal(result._tag, "Failure");
    }),
  );
});

// Exercise the real startup layer, rather than calling the guard after migrations.
it.effect("starts a published V2 preview database and preserves its import progress", () => {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "tabs-preview-startup-"));
  const filename = Path.join(directory, "state.sqlite");
  const seed = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 52 });
    yield* Migrator.make({})({
      loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
    });
    yield* sql`INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
      VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
  return Effect.gen(function* () {
    yield* seed;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows =
        yield* sql`SELECT imported_message_count FROM orchestration_v2_legacy_imports WHERE thread_id = 'preview-thread'`;
      assert.deepEqual(rows, [{ imported_message_count: 42 }]);
      assert.deepEqual(yield* sql`SELECT name FROM effect_sql_migrations WHERE migration_id = 54`, [
        { name: "OrchestrationV2" },
      ]);
    }).pipe(Effect.provide(layerFromPath(filename).pipe(Layer.provide(NodeServices.layer))));
  }).pipe(
    Effect.ensuring(Effect.sync(() => FS.rmSync(directory, { recursive: true, force: true }))),
  );
});

it.effect("refuses a preview ledger with unexpected later migrations", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 52 });
    yield* Migrator.make({})({
      loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
    });
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (99, 'FutureMigration')`;
    const before = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
    const result = yield* Effect.result(assertDatabaseCompatibility());
    assert.equal(result._tag, "Failure");
    assert.deepEqual(yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`, before);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("reopens a review preview profile and preserves saved evidence", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 61 });
    yield* Migrator.make({})({
      loader: Migrator.fromRecord({ "62_ReviewWorkspace": ReviewWorkspace }),
    });
    yield* sql`INSERT INTO pull_request_review_evidence
      (project_id, host, repository, number, id, head_sha, kind, name, created_at, base64)
      VALUES ('project', 'github.com', 'org/repo', 1, 'preview-evidence', 'head', 'test-log',
              'fixture.log', '2026-12-05', 'b2s=')`;
    yield* assertDatabaseCompatibility();

    const original = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
    yield* sql`CREATE TRIGGER interrupt_review_upgrade
      BEFORE INSERT ON effect_sql_migrations WHEN NEW.migration_id = 75
      BEGIN SELECT RAISE(ABORT, 'Interrupted review upgrade'); END`;
    assert.isTrue(Result.isFailure(yield* Effect.result(runMigrations())));
    assert.deepEqual(
      yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
      original,
    );
    yield* sql`DROP TRIGGER interrupt_review_upgrade`;

    yield* runMigrations();
    yield* assertDatabaseCompatibility();
    assert.deepEqual(yield* runMigrations(), []);
    assert.deepEqual(
      yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
      migrationManifest.map(([migration_id, name]) => ({ migration_id, name })),
    );
    assert.deepEqual(
      yield* sql`SELECT name, base64 FROM pull_request_review_evidence WHERE id = 'preview-evidence'`,
      [{ name: "fixture.log", base64: "b2s=" }],
    );
    assert.deepEqual(yield* sql`SELECT * FROM relay_items`, []);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

for (const scenario of [
  "relay pending",
  "relay already applied",
  "partially applied with a known Tabs V1 migration name",
  "unknown later migration",
  "renumbering fails and is retried",
]) {
  it.effect(`opens the combined development ledger safely when ${scenario}`, () => {
    const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "tabs-combined-startup-"));
    const filename = Path.join(directory, "statev2.sqlite");
    const relayWasApplied = scenario === "relay already applied";
    const expectRefusal = scenario === "unknown later migration";
    const partialLegacyHistory =
      scenario === "partially applied with a known Tabs V1 migration name";
    const interruptMigration = scenario === "renumbering fails and is retried";
    const timestamp = "2026-11-29 00:00:00";
    const seed = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 61 });
      const legacySteps = Object.fromEntries(
        migrationEntries
          .filter(([id]) => id > 62 && id <= (partialLegacyHistory ? 63 : 74))
          .map(([id, name, step]) => [`${id - 1}_${name}`, step]),
      );
      if (relayWasApplied) {
        legacySteps["74_RelayNotebook"] = migrationEntries.find(([id]) => id === 62)![2];
      }
      yield* Migrator.make({})({ loader: Migrator.fromRecord(legacySteps) });
      if (partialLegacyHistory) {
        yield* sql`UPDATE effect_sql_migrations SET name = 'ThreadSummaryTimeline' WHERE migration_id = 41`;
      }
      yield* sql`UPDATE effect_sql_migrations SET created_at = ${timestamp} WHERE migration_id = 62`;
      yield* sql`INSERT INTO workflow_store (key, value_json, updated_at)
        VALUES ('saved-workflow', '{"progress":42}', ${timestamp})`;
      if (relayWasApplied) {
        yield* sql`INSERT INTO relay_items (item_id, kind, title, body, status, tags_json, author, created_at, updated_at)
          VALUES ('saved-relay', 'note', 'Original note', '', 'open', '[]', 'user', ${timestamp}, ${timestamp})`;
      }
      if (expectRefusal) {
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (74, 'UnknownMigration')`;
      }
      if (interruptMigration) {
        yield* sql`CREATE TRIGGER interrupt_legacy_migration
          BEFORE UPDATE OF migration_id ON effect_sql_migrations
          WHEN OLD.migration_id = 70
          BEGIN SELECT RAISE(ABORT, 'Interrupted renumbering'); END`;
      }
      return yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

    return Effect.gen(function* () {
      const original = yield* seed;
      yield* Effect.gen(function* () {
        const compatibility = yield* findIncompatibleMigration();
        assert.equal(compatibility?.name, expectRefusal ? "DurableWorkflows" : undefined);
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
          original,
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename, readonly: true })));
      const startup = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`,
          migrationManifest.map(([migration_id, name]) => ({
            migration_id,
            name: partialLegacyHistory && migration_id === 41 ? "ThreadSummaryTimeline" : name,
          })),
        );
        assert.deepEqual(yield* sql`SELECT value_json FROM workflow_store`, [
          { value_json: '{"progress":42}' },
        ]);
        assert.deepEqual(
          yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 63`,
          [{ created_at: timestamp }],
        );
        assert.deepEqual(
          yield* sql`SELECT title FROM relay_items`,
          relayWasApplied ? [{ title: "Original note" }] : [],
        );
      }).pipe(Effect.provide(layerFromPath(filename).pipe(Layer.provide(NodeServices.layer))));
      if (expectRefusal || interruptMigration) {
        assert.isTrue(Result.isFailure(yield* Effect.result(startup)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(
            yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
            original,
          );
          assert.deepEqual(yield* sql`SELECT value_json FROM workflow_store`, [
            { value_json: '{"progress":42}' },
          ]);
          assert.deepEqual(
            yield* sql`SELECT name FROM sqlite_master WHERE name = 'relay_items'`,
            [],
          );
          if (interruptMigration) yield* sql`DROP TRIGGER interrupt_legacy_migration`;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename })));
        if (expectRefusal) return;
      }
      yield* startup;
      yield* startup; // Reopening the upgraded profile must be safe.
    }).pipe(
      Effect.ensuring(Effect.sync(() => FS.rmSync(directory, { recursive: true, force: true }))),
    );
  });
}
