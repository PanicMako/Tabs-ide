import * as Schema from "effect/Schema";

export const StorageCategory = Schema.Literals(["logs", "browser-artifacts"]);
export const StorageCandidate = Schema.Struct({
  id: Schema.String,
  category: StorageCategory,
  name: Schema.String,
  bytes: Schema.Number,
  modifiedAt: Schema.Number,
});
export const StorageInventory = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({
      id: StorageCategory,
      bytes: Schema.Number,
      reclaimableBytes: Schema.Number,
    }),
  ),
  totalBytes: Schema.Number,
  reclaimableBytes: Schema.Number,
  candidates: Schema.Array(StorageCandidate),
  warnings: Schema.Array(Schema.String),
});
export type StorageInventory = typeof StorageInventory.Type;
export const StorageCleanupReportEntry = Schema.Struct({
  kind: Schema.Literals(["worktree", "browser-artifacts", "logs"]),
  outcome: Schema.Literals(["removed", "kept", "failed"]),
  reason: Schema.String,
  path: Schema.NullOr(Schema.String),
  files: Schema.NullOr(Schema.Number),
  bytes: Schema.NullOr(Schema.Number),
});
export type StorageCleanupReportEntry = typeof StorageCleanupReportEntry.Type;

export const StorageCleanupReport = Schema.Struct({
  trigger: Schema.Literals(["automatic", "manual"]),
  startedAt: Schema.String,
  finishedAt: Schema.String,
  entries: Schema.Array(StorageCleanupReportEntry),
  counts: Schema.Struct({ removed: Schema.Number, kept: Schema.Number, failed: Schema.Number }),
  omittedCount: Schema.Number,
  bytesFreed: Schema.Number,
  limitReached: Schema.Boolean,
});
export type StorageCleanupReport = typeof StorageCleanupReport.Type;

export const DatabaseStorageStatus = Schema.Struct({
  /** Size of the database page image. SQLite applies it to the main file at checkpoint. */
  databaseBytes: Schema.Number,
  /** Free pages currently held inside the database. */
  reclaimableBytes: Schema.Number,
  incrementalVacuumEnabled: Schema.Boolean,
  compactCommand: Schema.optionalKey(Schema.String),
  canReclaim: Schema.optionalKey(Schema.Boolean),
  reclaimFailure: Schema.optionalKey(Schema.String),
});
export type DatabaseStorageStatus = typeof DatabaseStorageStatus.Type;

export class DatabaseReclaimError extends Schema.TaggedError<DatabaseReclaimError>()(
  "DatabaseReclaimError",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}

export const StorageCleanInput = Schema.Struct({ ids: Schema.Array(Schema.String) });
export const StorageCleanResult = Schema.Struct({
  deletedBytes: Schema.Number,
  deletedCount: Schema.Number,
  errors: Schema.Array(Schema.String),
});
export type StorageCleanResult = typeof StorageCleanResult.Type;
export const ManagedWorktree = Schema.Struct({
  path: Schema.String,
  branch: Schema.NullOr(Schema.String),
  head: Schema.String,
  main: Schema.Boolean,
  locked: Schema.Boolean,
  prunable: Schema.Boolean,
  dirty: Schema.Boolean,
  ignored: Schema.Boolean,
  protected: Schema.Boolean,
  threadCount: Schema.Number,
  settledThreadCount: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
export const WorktreeInventory = Schema.Array(ManagedWorktree);
export type ManagedWorktree = typeof ManagedWorktree.Type;
