/**
 * MigrationsLive - Migration runner with inline loader
 *
 * Uses Migrator.make with fromRecord to define migrations inline.
 * All migrations are statically imported - no dynamic file system loading.
 *
 * Migrations run automatically when the MigrationLayer is provided,
 * ensuring the database schema is always up-to-date before the application starts.
 */

import * as Migrator from "effect/unstable/sql/Migrator";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

// Import all migrations statically
import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProviderSessionRuntimeInstanceId.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAt.ts";
import Migration0019 from "./Migrations/019_BackfillLegacyEventUpdatedAt.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0037 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
import Migration0038 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_AuthSessionClientConnection.ts";
import Migration0042 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
import Migration0043 from "./Migrations/043_ProjectionThreadsUnsettledAt.ts";
import Migration0044 from "./Migrations/044_CatchUpThreadLifecycle.ts";
import Migration0045 from "./Migrations/045_ProjectionThreadPullRequests.ts";
import Migration0046 from "./Migrations/046_ProjectionProjectsAutoPull.ts";
import Migration0047 from "./Migrations/047_ProjectionProjectIcon.ts";
import Migration0048 from "./Migrations/048_ProjectionThreadBranchPullRequest.ts";
import Migration0049 from "./Migrations/049_ProjectionThreadsActiveOrderKey.ts";
import Migration0050 from "./Migrations/050_ProjectionThreadMessageContext.ts";
import Migration0051 from "./Migrations/051_ProjectionThreadTitleState.ts";
import Migration0052 from "./Migrations/052_PullRequestFilesViewed.ts";
import Migration0053 from "./Migrations/053_ProjectionThreadsAutoSettleDisabledAt.ts";
import Migration0054 from "./Migrations/054_OrchestrationV2.ts";
import Migration0055 from "./Migrations/055_RemoveRedundantProjectionIndexes.ts";
import Migration0056 from "./Migrations/056_ScheduledTaskWebhooks.ts";
import Migration0057 from "./Migrations/057_WebhookRelayDeliveries.ts";
import Migration0058 from "./Migrations/058_ProjectionCompatibilityRepairs.ts";
import Migration0059 from "./Migrations/059_OrchestrationV2CancellationIntents.ts";
import Migration0060 from "./Migrations/060_PullRequestReviewGuides.ts";
import Migration0061 from "./Migrations/061_Teammates.ts";
import Migration0062 from "./Migrations/062_RelayNotebook.ts";
import Migration0063 from "./Migrations/063_DurableWorkflows.ts";
import Migration0064 from "./Migrations/064_ProjectionProjectsTrackedFolders.ts";
import Migration0065 from "./Migrations/065_TaskFolders.ts";
import Migration0066 from "./Migrations/066_LayoutCommandApprovals.ts";
import Migration0067 from "./Migrations/067_PeerThreadOwnership.ts";
import Migration0068 from "./Migrations/068_PeerWorkflowTurns.ts";
import Migration0069 from "./Migrations/069_PeerThreadReaders.ts";
import Migration0070 from "./Migrations/070_McpAppModelContext.ts";
import Migration0071 from "./Migrations/071_IdleCompactionCandidateIndex.ts";
import Migration0072 from "./Migrations/072_IssueTrackerAccounts.ts";
import Migration0073 from "./Migrations/073_IssueTrackerAdditionalScopes.ts";
import Migration0074 from "./Migrations/074_AutomaticAgentFeedbackClaims.ts";
import Migration0075 from "./Migrations/075_ReviewWorkspace.ts";
import Migration0076 from "./Migrations/076_ProviderPendingTasksIndex.ts";
import Migration0077 from "./Migrations/077_ThreadHandoff.ts";

/**
 * Migration loader with all migrations defined inline.
 *
 * Key format: "{id}_{name}" where:
 * - id: numeric migration ID (determines execution order)
 * - name: descriptive name for the migration
 *
 * Uses Migrator.fromRecord which parses the key format and
 * returns migrations sorted by ID.
 */
export const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProviderSessionRuntimeInstanceId", Migration0017],
  [18, "ProjectionThreadsArchivedAt", Migration0018],
  [19, "BackfillLegacyEventUpdatedAt", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceIdV2", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "AuthSessionClientConnection", Migration0041],
  [42, "ProjectionThreadLinkedPullRequest", Migration0042],
  [43, "ProjectionThreadsUnsettledAt", Migration0043],
  [44, "CatchUpThreadLifecycle", Migration0044],
  [45, "ProjectionThreadPullRequests", Migration0045],
  [46, "ProjectionProjectsAutoPull", Migration0046],
  [47, "ProjectionProjectIcon", Migration0047],
  [48, "ProjectionThreadBranchPullRequest", Migration0048],
  [49, "ProjectionThreadsActiveOrderKey", Migration0049],
  [50, "ProjectionThreadMessageContext", Migration0050],
  [51, "ProjectionThreadTitleState", Migration0051],
  [52, "PullRequestFilesViewed", Migration0052],
  [53, "ProjectionThreadsAutoSettleDisabledAt", Migration0053],
  [54, "OrchestrationV2", Migration0054],
  [55, "RemoveRedundantProjectionIndexes", Migration0055],
  [56, "ScheduledTaskWebhooks", Migration0056],
  [57, "WebhookRelayDeliveries", Migration0057],
  [58, "ProjectionCompatibilityRepairs", Migration0058],
  [59, "OrchestrationV2CancellationIntents", Migration0059],
  [60, "PullRequestReviewGuides", Migration0060],
  [61, "Teammates", Migration0061],
  [62, "RelayNotebook", Migration0062],
  [63, "DurableWorkflows", Migration0063],
  [64, "ProjectionProjectsTrackedFolders", Migration0064],
  [65, "TaskFolders", Migration0065],
  [66, "LayoutCommandApprovals", Migration0066],
  [67, "PeerThreadOwnership", Migration0067],
  [68, "PeerWorkflowTurns", Migration0068],
  [69, "PeerThreadReaders", Migration0069],
  [70, "McpAppModelContext", Migration0070],
  [71, "IdleCompactionCandidateIndex", Migration0071],
  [72, "IssueTrackerAccounts", Migration0072],
  [73, "IssueTrackerAdditionalScopes", Migration0073],
  [74, "AutomaticAgentFeedbackClaims", Migration0074],
  [75, "ReviewWorkspace", Migration0075],
  [76, "ProviderPendingTasksIndex", Migration0076],
  [77, "ThreadHandoff", Migration0077],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Migration 58 repairs these Tabs V1 histories and preserves their recorded names.
export const legacyMigrationNames: ReadonlyMap<number, string> = new Map([
  [41, "ThreadSummaryTimeline"],
  [44, "ClearAutomaticProjectModelDefaults"],
  [45, "ProjectionProjectsAutoPull"],
  [46, "RepairAutomaticSettlementTimestamps"],
]);

export function isReviewWorkspacePreviewMigrationHistory(
  history: ReadonlyArray<{ readonly migration_id: number; readonly name: string }>,
): boolean {
  const last = history.at(-1);
  return (
    history.length === 62 &&
    last?.migration_id === 62 &&
    last.name === "ReviewWorkspace" &&
    history.slice(0, -1).every(({ migration_id, name }, index) => {
      const expected = migrationManifest[index];
      return (
        expected?.[0] === migration_id &&
        (expected[1] === name || legacyMigrationNames.get(migration_id) === name)
      );
    })
  );
}

// A development build put RelayNotebook after AutomaticAgentFeedbackClaims.
// The migrations were identical to this build, but IDs 62 through 74 rotated.
const combinedDevelopmentManifest = [
  ...migrationManifest.filter(([id]) => id < 62),
  ...migrationManifest
    .filter(([id]) => id > 62 && id <= 74)
    .map(([id, name]) => [id - 1, name] as const),
  [74, "RelayNotebook"] as const,
];

export function isCombinedDevelopmentMigrationHistory(
  history: ReadonlyArray<{ readonly migration_id: number; readonly name: string }>,
): boolean {
  // Require a complete prefix of the known ledger, including the first moved ID.
  return (
    history.length >= 62 &&
    history.every(({ migration_id, name }, index) => {
      const expected = combinedDevelopmentManifest[index];
      return (
        expected?.[0] === migration_id &&
        (expected[1] === name || legacyMigrationNames.get(migration_id) === name)
      );
    })
  );
}

const reconcileCombinedDevelopmentMigrations = Effect.fn("reconcileCombinedDevelopmentMigrations")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const tables =
          yield* sql`SELECT name FROM sqlite_master WHERE name = 'effect_sql_migrations'`;
        if (tables.length === 0) return [];
        const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
        if (!isCombinedDevelopmentMigrationHistory(history)) return [];

        const relayWasApplied = history.at(-1)?.name === "RelayNotebook";
        if (relayWasApplied) {
          yield* sql`UPDATE effect_sql_migrations SET migration_id = -74 WHERE migration_id = 74`;
        } else {
          yield* Migration0062;
        }
        // Move the existing records in descending order to respect the unique ID
        // constraint and preserve their original timestamps.
        const movedRecords = history
          .filter(({ migration_id }) => migration_id >= 62 && migration_id < 74)
          .toReversed();
        for (const { migration_id } of movedRecords) {
          yield* sql`UPDATE effect_sql_migrations SET migration_id = ${migration_id + 1}
          WHERE migration_id = ${migration_id}`;
        }
        if (relayWasApplied) {
          yield* sql`UPDATE effect_sql_migrations SET migration_id = 62 WHERE migration_id = -74`;
        } else {
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (62, 'RelayNotebook')`;
        }
        return relayWasApplied ? [] : ([[62, "RelayNotebook"]] as const);
      }),
    );
  },
);

export const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

/**
 * Migrator run function - no schema dumping needed
 * Uses the base Migrator.make without platform dependencies
 */
const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

/**
 * Run all pending migrations.
 *
 * Creates the migrations tracking table (effect_sql_migrations) if it doesn't exist,
 * then runs any migrations with ID greater than the latest recorded migration.
 *
 * Returns array of [id, name] tuples for migrations that were run.
 *
 * @returns Effect containing array of executed migrations
 */
export const runMigrations = ({ toMigrationInclusive }: RunMigrationsOptions = {}) =>
  Effect.gen(function* () {
    yield* Effect.log(
      toMigrationInclusive === undefined
        ? "Running all migrations..."
        : `Running migrations 1 through ${toMigrationInclusive}...`,
    );
    const reconciled =
      toMigrationInclusive === undefined || toMigrationInclusive >= 54
        ? yield* reconcileV2PreviewMigration()
        : [];
    const combinedReconciled =
      toMigrationInclusive === undefined || toMigrationInclusive >= 62
        ? yield* reconcileCombinedDevelopmentMigrations()
        : [];
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`SELECT name FROM sqlite_master WHERE name = 'effect_sql_migrations'`;
    let repairReviewWorkspace = false;
    if (tables.length > 0) {
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      repairReviewWorkspace =
        (toMigrationInclusive === undefined || toMigrationInclusive >= 62) &&
        isReviewWorkspacePreviewMigrationHistory(history);
      const names = new Map<number, string>(migrationManifest);
      const divergent = history.flatMap(({ migration_id, name }) => {
        if (repairReviewWorkspace && migration_id === 62) return [];
        const expected = names.get(migration_id);
        return expected !== undefined && expected !== name
          ? [`${migration_id}:${name} (this build: ${expected})`]
          : [];
      });
      if (divergent.length > 0) {
        yield* Effect.logWarning("Recorded migration history diverges from this build").pipe(
          Effect.annotateLogs({ divergent }),
        );
      }
    }
    const migrate = run({ loader: makeMigrationLoader(toMigrationInclusive) });
    const pending = yield* repairReviewWorkspace
      ? sql.withTransaction(
          Effect.gen(function* () {
            // The review preview used 62 before Relay Notebook shipped. Keep its tables
            // and let the canonical migrations run, including the idempotent migration 75.
            const removed = yield* sql`DELETE FROM effect_sql_migrations
              WHERE migration_id = 62 AND name = 'ReviewWorkspace'
              RETURNING migration_id`;
            const executed = yield* migrate;
            if (removed.length > 0 && !executed.some(([id]) => id === 62)) {
              return yield* new Migrator.MigrationError({
                kind: "Failed",
                message: "Could not replay the review preview migration ledger.",
              });
            }
            return executed;
          }),
        )
      : migrate;
    const executedMigrations = [...reconciled, ...combinedReconciled, ...pending];
    yield* Effect.log("Migrations ran successfully").pipe(
      Effect.annotateLogs({ migrations: executedMigrations.map(([id, name]) => `${id}_${name}`) }),
    );
    return executedMigrations;
  });

/**
 * Layer that runs migrations when the layer is built.
 *
 * Use this to ensure migrations run before your application starts.
 * Migrations are run automatically - no separate script is needed.
 *
 * @example
 * ```typescript
 * import { MigrationsLive } from "@acme/db/Migrations"
 * import * as SqliteClient from "@acme/db/SqliteClient"
 *
 * // Migrations run automatically when SqliteClient is provided
 * const AppLayer = MigrationsLive.pipe(
 *   Layer.provideMerge(SqliteClient.layer({ filename: "database.sqlite" }))
 * )
 * ```
 */
export const MigrationsLive = Layer.effectDiscard(runMigrations());
