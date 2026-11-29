import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { ServerActivation } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import {
  cleanExpiredStorageFiles,
  make,
  STORAGE_FILE_REMOVAL_LIMIT,
  storageCleanupActivityAt,
  storageCleanupThreadIdle,
} from "./storageCleanup.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("V2 storage cleanup eligibility", () => {
  const candidate = () => shell({ branch: "feature", worktreePath: "/worktrees/feature" });

  it("allows an idle worktree and rejects the project checkout", () => {
    expect(storageCleanupThreadIdle(candidate(), NOW_MS)).toBe(true);
    expect(storageCleanupThreadIdle(shell(), NOW_MS)).toBe(false);
  });

  it.each(["running", "starting", "preparing", "waiting", "queued"] as const)(
    "retains a worktree while its thread is %s",
    (status) => {
      expect(storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS)).toBe(false);
    },
  );

  it("retains an active run even if the shell status is idle", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), activeRunId: RunId.make("run") }, NOW_MS),
    ).toBe(false);
  });

  it("retains a queued prompt before the new run has been projected", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), latestUserMessageAt: at(-1_000) }, NOW_MS),
    ).toBe(false);
  });

  it("uses V2 run activity instead of metadata refreshes for retention", () => {
    const thread = candidate();
    const runTime = at(-3 * DAY_MS);
    expect(
      storageCleanupActivityAt({ ...thread, latestRunCompletedAt: runTime, updatedAt: at(0) }),
    ).toBe(DateTime.toEpochMillis(runTime));
  });

  function candidateWithStatus(status: OrchestrationV2ThreadShell["status"]) {
    return { ...candidate(), status };
  }
});

const enabledRetention = {
  ...DEFAULT_SERVER_SETTINGS,
  storageCleanup: {
    ...DEFAULT_SERVER_SETTINGS.storageCleanup,
    logsAfterDays: 7,
    browserArtifactsAfterDays: 7,
  },
};

effectIt.layer(NodeServices.layer)("Storage cleanup sweeps", (it) => {
  it.effect("removes expired rotated logs and retains current, linked, and recent files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "tabs-cleanup-" })
        .pipe(Effect.flatMap(fs.realPath));
      const old = new Date(NOW_MS - 8 * DAY_MS);
      const nested = path.join(root, "provider");
      yield* fs.makeDirectory(nested);
      for (const name of ["server.log", "server.log.1", "server.log.2", "linked.ndjson.1"]) {
        const file = path.join(nested, name);
        yield* fs.writeFileString(file, "logs");
        const modified = name === "server.log.2" ? new Date(NOW_MS) : old;
        yield* fs.utimes(file, modified, modified);
      }
      yield* fs.link(path.join(nested, "linked.ndjson.1"), path.join(root, "retained"));
      yield* fs.symlink(path.join(nested, "server.log"), path.join(root, "alias.log.1"));
      const removed = { files: 0, bytes: 0 };
      yield* cleanExpiredStorageFiles({
        kind: "logs",
        root,
        days: 7,
        now: NOW_MS,
        removed,
        getSettings: Effect.succeed(enabledRetention),
      });
      expect(removed).toEqual({ files: 1, bytes: 4 });
      expect((yield* fs.readDirectory(nested)).sort()).toEqual([
        "linked.ndjson.1",
        "server.log",
        "server.log.2",
      ]);
      expect(yield* fs.readLink(path.join(root, "alias.log.1"))).toBe(
        path.join(nested, "server.log"),
      );
    }),
  );

  it.effect("bounds file reclaim and rechecks retention before removal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "tabs-cleanup-" })
        .pipe(Effect.flatMap(fs.realPath));
      const old = new Date(NOW_MS - 8 * DAY_MS);
      yield* Effect.forEach(
        Array.from({ length: STORAGE_FILE_REMOVAL_LIMIT + 1 }, (_, i) => i),
        (i) => {
          const file = path.join(root, `export-${i}.png`);
          return fs.writeFileString(file, "x").pipe(Effect.andThen(fs.utimes(file, old, old)));
        },
        { concurrency: 8, discard: true },
      );
      const removed = { files: 0, bytes: 0 };
      const result = yield* cleanExpiredStorageFiles({
        kind: "browser-artifacts",
        root,
        days: 7,
        now: NOW_MS,
        removed,
        getSettings: Effect.succeed(enabledRetention),
      });
      expect(result.limitReached).toBe(true);
      expect(removed).toEqual({
        files: STORAGE_FILE_REMOVAL_LIMIT,
        bytes: STORAGE_FILE_REMOVAL_LIMIT,
      });
      const afterPolicyChange = yield* cleanExpiredStorageFiles({
        kind: "browser-artifacts",
        root,
        days: 7,
        now: NOW_MS,
        removed: { files: 0, bytes: 0 },
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      });
      expect(afterPolicyChange.reason).toBe("Retention changed during cleanup.");
      expect(yield* fs.readDirectory(root)).toHaveLength(1);
    }),
  );

  it.effect("publishes manual results and reloads the persisted report in a new service", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs
        .makeTempDirectoryScoped({ prefix: "tabs-cleanup-report-" })
        .pipe(Effect.flatMap(fs.realPath));
      const services = Layer.mergeAll(
        ServerConfig.layerTest(root, root),
        Settings.layerTest({ storageCleanup: { logsAfterDays: 7 } }),
        Layer.mock(ProjectStore.ProjectStoreV2)({}),
        Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        NodeSqliteClient.layer({ filename: ":memory:" }),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(GitManager.GitManager)({}),
        Layer.mock(TerminalManager.TerminalManager)({
          subscribeMetadata: () => Effect.succeed(() => {}),
        }),
      );
      yield* Effect.gen(function* () {
        const { logsDir } = yield* ServerConfig.ServerConfig;
        const log = path.join(logsDir, "server.log.1");
        yield* fs.writeFileString(log, "rotated");
        yield* fs.utimes(log, new Date(0), new Date(0));
        const report = yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* make;
            expect(Option.getOrThrow(yield* Stream.runHead(service.reports))).toBeNull();
            const [finished, concurrent] = yield* Effect.all([service.runNow, service.runNow], {
              concurrency: "unbounded",
            });
            expect(finished).toBe(concurrent);
            expect(yield* Stream.runHead(service.reports)).toMatchObject({ value: finished });
            return finished;
          }),
        );
        expect(report.trigger).toBe("manual");
        expect(report.bytesFreed).toBe(7);
        expect(report.entries).toContainEqual({
          kind: "logs",
          outcome: "removed",
          reason: "Removed expired rotated logs.",
          path: null,
          files: 1,
          bytes: 7,
        });
        expect(yield* fs.exists(log)).toBe(false);
        const restored = yield* Effect.scoped(
          make.pipe(Effect.flatMap((service) => Stream.runHead(service.reports))),
        );
        expect(restored).toMatchObject({ value: report });
      }).pipe(Effect.provideService(ServerActivation, Effect.never), Effect.provide(services));
    }),
  );
});
