import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import packageJson from "../../package.json" with { type: "json" };
import { legacyDatabasePath } from "../persistence/initializeV2Database.ts";
import { findIncompatibleMigration } from "../persistence/Sqlite.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";

export type ServicePreflightResult =
  | {
      readonly status: "ready";
      readonly version: string;
      readonly launcherProtocol: typeof SERVICE_LAUNCHER_PROTOCOL;
    }
  | {
      readonly status: "blocked";
      readonly version: string;
      readonly reason: string;
    };

export const runServicePreflight = Effect.fn("runServicePreflight")(function* (input: {
  /** Older servers always pass this flag when invoking a staged preflight. */
  readonly databasePath: string;
  readonly launcherProtocol: number;
  readonly version?: string;
}): Effect.fn.Return<ServicePreflightResult, never, FileSystem.FileSystem | Path.Path> {
  const version = input.version ?? packageJson.version;
  if (input.launcherProtocol !== SERVICE_LAUNCHER_PROTOCOL) {
    return {
      status: "blocked",
      version,
      reason:
        "This release requires a newer Tabs service launcher. Update it on the server machine.",
    };
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const inspected = yield* Effect.gen(function* () {
    const primaryExists = yield* fs.exists(input.databasePath);
    const filename = primaryExists
      ? input.databasePath
      : legacyDatabasePath(path, input.databasePath);
    if (!primaryExists && !(yield* fs.exists(filename))) return undefined;
    return yield* findIncompatibleMigration().pipe(
      Effect.provide(NodeSqliteClient.layer({ filename, readonly: true })),
    );
  }).pipe(Effect.result);

  if (Result.isFailure(inspected)) {
    return {
      status: "blocked",
      version,
      reason: "Could not read the workspace database to verify this Tabs release supports it.",
    };
  }
  const migration = inspected.success;
  if (migration !== undefined) {
    return {
      status: "blocked",
      version,
      reason: `This Tabs release does not support workspace migration ${migration.migration_id}: ${migration.name}.`,
    };
  }

  return { status: "ready", version, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL };
});

export function decodeServicePreflightResult(value: unknown): ServicePreflightResult | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    record.status === "ready" &&
    record.launcherProtocol === SERVICE_LAUNCHER_PROTOCOL &&
    typeof record.version === "string"
  ) {
    return {
      status: "ready",
      version: record.version,
      launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
    };
  }
  if (
    record.status === "blocked" &&
    typeof record.version === "string" &&
    typeof record.reason === "string"
  ) {
    return { status: "blocked", version: record.version, reason: record.reason };
  }
  return undefined;
}
