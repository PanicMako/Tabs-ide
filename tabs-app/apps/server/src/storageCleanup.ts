import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProviderSessionJson,
  StorageCleanupReport,
  type StorageCleanupReportEntry,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type {
  OrchestrationV2ThreadShell,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
  TerminalSummary,
  WorktreeCleanupRules,
} from "@tabs/contracts";
import { resolveWorktreeCleanup } from "@tabs/shared/projectSettings";
import { makeDrainableWorker } from "@tabs/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { writeFileStringAtomically } from "./atomicWrite.ts";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { threadHasQueuedTurnStart } from "./orchestration-v2/ThreadSettlementService.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";

const decodeCleanupThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeCleanupSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);

const DAY_MS = 86_400_000;
const REPORT_ENTRY_LIMIT = 100;
const WORKTREE_REMOVAL_LIMIT = 16;
export const STORAGE_FILE_REMOVAL_LIMIT = 512;
const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(StorageCleanupReport));

export class StorageCleanup extends Context.Service<
  StorageCleanup,
  {
    readonly runNow: Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly reports: Stream.Stream<StorageCleanupReport | null>;
  }
>()("tabs/StorageCleanup") {}

function cleanupErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message || "Cleanup could not complete this operation.").slice(0, 500);
}

const worktreeCleanupEnabled = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

function anyWorktreePolicy(
  settings: ServerSettings,
  predicate: (rules: WorktreeCleanupRules) => boolean,
): boolean {
  return (
    predicate(resolveWorktreeCleanup(settings, null)) ||
    Object.keys(settings.projectSettingsOverrides).some((projectId) =>
      predicate(resolveWorktreeCleanup(settings, projectId as ProjectId)),
    )
  );
}

function sameProjectWorktreePolicies(left: ServerSettings, right: ServerSettings): boolean {
  return [
    ...new Set([
      ...Object.keys(left.projectSettingsOverrides),
      ...Object.keys(right.projectSettingsOverrides),
    ]),
  ].every((projectId) =>
    Equal.equals(
      left.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
      right.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
    ),
  );
}

/** Live sessions keep their cwd even when no turn is currently running. */
export function storageCleanupThreadIdle(thread: OrchestrationV2ThreadShell, now: number): boolean {
  return (
    thread.branch !== null &&
    thread.worktreePath !== null &&
    thread.activeRunId === null &&
    (thread.status === "idle" || thread.status === "failed") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now)
  );
}

/** PR metadata refreshes must not reset the inactivity clock. */
export function storageCleanupActivityAt(thread: OrchestrationV2ThreadShell): number {
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );
}

export const cleanExpiredStorageFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (input: {
  kind: "logs" | "browser-artifacts";
  root: string;
  days: number | null;
  now: number;
  removed: { files: number; bytes: number };
  getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
}) {
  const { kind, root, days, now, removed, getSettings } = input;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (days === null) return { limitReached: false, reason: "Retention is disabled." };
  if (!(yield* fs.exists(root))) {
    return { limitReached: false, reason: "No storage directory exists." };
  }
  const realRoot = yield* fs.realPath(root);
  if (realRoot !== path.resolve(root) || isFilesystemRoot(realRoot, path)) {
    return { limitReached: false, reason: "The storage directory is linked or unsafe." };
  }

  const logs = kind === "logs";
  const cutoff = now - days * DAY_MS;
  let policyChanged = false;
  const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
    directory: string,
  ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
    if ((yield* fs.realPath(directory)) !== directory) return;
    for (const name of yield* fs.readDirectory(directory)) {
      if (removed.files >= STORAGE_FILE_REMOVAL_LIMIT || policyChanged) return;
      const target = path.join(directory, name);
      yield* Effect.gen(function* () {
        if ((yield* fs.realPath(target)) !== target) return;
        const stat = yield* fs.stat(target);
        if (stat.type === "Directory" && logs) {
          yield* visit(target);
          return;
        }
        const modified = Option.getOrNull(stat.mtime)?.getTime();
        if (
          stat.type !== "File" ||
          Option.getOrNull(stat.nlink) !== 1 ||
          (logs && !/\.(?:log|ndjson)\.\d+$/.test(name)) ||
          modified === undefined ||
          modified >= cutoff
        )
          return;

        const current = (yield* getSettings).storageCleanup;
        if ((logs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days) {
          policyChanged = true;
          return;
        }
        if ((yield* fs.realPath(target)) !== target) return;
        const latest = yield* fs.stat(target);
        if (
          latest.type !== "File" ||
          latest.dev !== stat.dev ||
          !Equal.equals(latest.ino, stat.ino) ||
          Option.getOrNull(latest.nlink) !== 1 ||
          latest.size !== stat.size ||
          Option.getOrNull(latest.mtime)?.getTime() !== modified
        )
          return;
        yield* fs.remove(target);
        removed.files++;
        removed.bytes += Number(latest.size);
      }).pipe(
        Effect.catchTag("PlatformError", (error) =>
          error.reason._tag === "NotFound" ? Effect.void : Effect.fail(error),
        ),
      );
    }
  });
  yield* visit(realRoot);
  return {
    limitReached: removed.files >= STORAGE_FILE_REMOVAL_LIMIT,
    reason: policyChanged
      ? "Retention changed during cleanup."
      : removed.files > 0
        ? logs
          ? "Removed expired rotated logs."
          : "Removed expired browser artifacts."
        : "No expired files were eligible.",
  };
});

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const taskFolders = yield* Effect.serviceOption(TaskFolders.TaskFolders);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };

  const inside = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  const hasTerminal = (worktreePath: string) =>
    [...liveTerminals.values()]
      .flatMap((entries) => [...entries.values()])
      .some((terminal) => {
        if (terminal.status !== "starting" && terminal.status !== "running") return false;
        const cwd = path.resolve(terminal.cwd);
        const terminalWorktree = terminal.worktreePath ? path.resolve(terminal.worktreePath) : null;
        return (
          (terminalWorktree !== null &&
            (terminalWorktree === worktreePath || inside(worktreePath, terminalWorktree))) ||
          cwd === worktreePath ||
          inside(worktreePath, cwd)
        );
      });

  const readThreads = Effect.fn("StorageCleanup.readThreads")(function* () {
    const active = yield* projections.getShellSnapshot();
    const archived = yield* projections.getShellSnapshot({ location: "archive" });
    const projects = yield* projectStore.listShells();
    return { projects, threads: [...active.threads, ...archived.threads] };
  });

  // Local threads under another project need not have a worktreePath of their own.
  const containsProjectRoot = Effect.fn("StorageCleanup.containsProjectRoot")(function* (
    worktreePath: string,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    for (const project of projects) {
      const projectPath = path.resolve(project.workspaceRoot);
      if (projectPath === worktreePath || inside(worktreePath, projectPath)) return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (realPath === worktreePath || inside(worktreePath, realPath)) return true;
    }
    return false;
  });

  const inspectCheckout = Effect.fn("StorageCleanup.inspectCheckout")(function* (
    cwd: string,
    branch: string,
    nestedCheckouts: readonly string[],
    task: boolean,
  ) {
    if ((yield* fs.stat(path.join(cwd, ".git"))).type !== "File") return null;
    const status = yield* git.statusDetailsLocal(cwd);
    if (!status.isRepo || status.branch !== branch) return null;
    const exclusions = nestedCheckouts.map(
      (nested) => `:(exclude,literal)${path.relative(cwd, nested).split(path.sep).join("/")}`,
    );
    if (status.hasWorkingTreeChanges) {
      if (exclusions.length === 0) return null;
      const tracked = yield* git.execute({
        operation: "StorageCleanup.trackedChanges",
        cwd,
        args: ["status", "--porcelain", "-z", "--untracked-files=no"],
        maxOutputBytes: 64 * 1024,
      });
      const untracked = yield* git.execute({
        operation: "StorageCleanup.untrackedFiles",
        cwd,
        args: ["ls-files", "--others", "--exclude-standard", "-z", "--", ".", ...exclusions],
        maxOutputBytes: 64 * 1024,
      });
      if (
        tracked.stdout ||
        tracked.stdoutTruncated ||
        untracked.stdout ||
        untracked.stdoutTruncated
      )
        return null;
    }
    const ignored = yield* git.execute({
      operation: "StorageCleanup.ignoredFiles",
      cwd,
      args: [
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
        "-z",
        ...(exclusions.length > 0 ? ["--", ".", ...exclusions] : []),
      ],
      maxOutputBytes: 64 * 1024,
    });
    // TaskFolders.remove refuses ignored files. A single worktree keeps its existing dependency exception.
    if (
      ignored.stdoutTruncated ||
      ignored.stdout
        .split("\0")
        .some((entry) => entry !== "" && (task || !/(^|\/)node_modules\/$/.test(entry)))
    )
      return null;
    return (yield* git.resolveCommit({ cwd, revision: "HEAD" })).commitSha;
  });

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
    record: (entry: StorageCleanupReportEntry) => void,
    markLimitReached: () => void,
  ) {
    if (!anyWorktreePolicy(serverSettings, worktreeCleanupEnabled)) {
      record({
        kind: "worktree",
        outcome: "kept",
        reason: "Worktree cleanup rules are disabled.",
        path: null,
        files: null,
        bytes: null,
      });
      return;
    }
    const roots: Array<string> = [];
    for (const directory of managedWorktreesDirectories(
      serverSettings,
      config.worktreesDir,
      path,
    )) {
      // An unmounted drive only skips its own worktrees.
      const root = yield* fs.exists(directory).pipe(
        Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
        Effect.orElseSucceed(() => null),
      );
      if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
    }
    if (roots.length === 0) {
      record({
        kind: "worktree",
        outcome: "kept",
        reason: "No managed worktree directory is available.",
        path: null,
        files: null,
        bytes: null,
      });
      return;
    }
    // A task folder must go through its owner and be cleaned as a whole.
    const taskRoots = (yield* sql<{ readonly root: string }>`SELECT root FROM task_folders`).map(
      (entry) => path.resolve(entry.root),
    );
    const hasDeleteRule = anyWorktreePolicy(serverSettings, (rules) => rules.worktreeOnDelete);
    const deletedRows = hasDeleteRule
      ? yield* sql<{ payload_json: string; workspaceRoot: string }>`
          SELECT t.payload_json, p.workspace_root AS "workspaceRoot"
          FROM orchestration_v2_projection_threads t
          JOIN projection_projects p ON p.project_id = t.project_id
          WHERE t.deleted_at IS NOT NULL
        `
      : [];
    const deletedThreads = (yield* Effect.forEach(deletedRows, (row) =>
      decodeCleanupThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, workspaceRoot: row.workspaceRoot })),
      ),
    )).filter(
      (thread) =>
        thread.worktreePath !== null &&
        thread.branch !== null &&
        resolveWorktreeCleanup(serverSettings, thread.projectId).worktreeOnDelete,
    );
    const snapshot = yield* readThreads();
    const refreshedDefaultRefs = new Map<string, Set<string>>();
    const groups = new Map<string, typeof snapshot.threads>();
    for (const thread of snapshot.threads) {
      if (thread.worktreePath !== null) {
        const key = path.resolve(thread.worktreePath);
        const group = groups.get(key);
        if (group) {
          group.push(thread);
        } else {
          groups.set(key, [thread]);
        }
      }
    }
    let shared = 0;
    for (const [worktreePath, group] of groups) {
      if (
        group.length > 1 &&
        group.some((thread) =>
          worktreeCleanupEnabled(resolveWorktreeCleanup(serverSettings, thread.projectId)),
        ) &&
        (yield* fs.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)))
      ) {
        shared++;
      }
    }
    if (shared > 0) {
      record({
        kind: "worktree",
        outcome: "kept",
        reason: `${shared} worktree(s) are shared by multiple conversations.`,
        path: null,
        files: null,
        bytes: null,
      });
    }
    const candidates = [
      ...[...groups.values()].flatMap((group) => (group.length === 1 ? [group[0]!] : [])),
      ...deletedThreads.filter((thread) => !groups.has(path.resolve(thread.worktreePath!))),
    ];
    let removed = 0;
    for (const thread of candidates) {
      if (removed >= WORKTREE_REMOVAL_LIMIT) {
        markLimitReached();
        break;
      }
      const settings = resolveWorktreeCleanup(serverSettings, thread.projectId);
      if (!worktreeCleanupEnabled(settings)) continue;
      const worktreePath = path.resolve(thread.worktreePath!);
      const deleted = "workspaceRoot" in thread;
      const project = deleted
        ? { workspaceRoot: thread.workspaceRoot }
        : snapshot.projects.find((entry) => entry.id === thread.projectId);
      const report = (outcome: StorageCleanupReportEntry["outcome"], reason: string) =>
        record({ kind: "worktree", outcome, reason, path: worktreePath, files: null, bytes: null });
      yield* Effect.gen(function* () {
        if (!(yield* fs.exists(worktreePath))) return;
        if (
          project === undefined ||
          (!deleted && !storageCleanupThreadIdle(thread, now)) ||
          hasTerminal(worktreePath)
        ) {
          report("kept", "The worktree is active or its project is unavailable.");
          return;
        }
        // Roots are canonical, so compare canonical paths. A symlinked parent
        // (a linked drive) is fine; a symlinked worktree directory is not.
        const realPath = yield* fs.realPath(worktreePath);
        const realParent = yield* fs.realPath(path.dirname(worktreePath));
        if (
          realPath !== path.join(realParent, path.basename(worktreePath)) ||
          !roots.some((root) => inside(root, realPath))
        ) {
          report("kept", "The path is linked or outside the managed worktree directories.");
          return;
        }
        const taskRoot = taskRoots.find((root) => root === realPath || inside(root, realPath));
        const taskService = Option.getOrNull(taskFolders);
        const task =
          taskRoot && taskService
            ? yield* taskService.findByPath(thread.projectId, worktreePath)
            : null;
        if (
          taskRoot &&
          (!task ||
            task.threadId !== thread.id ||
            task.root !== taskRoot ||
            task.projectPath !== worktreePath ||
            !roots.some((root) => inside(root, taskRoot)))
        ) {
          report("kept", "The task folder ownership or paths could not be verified.");
          return;
        }
        const guardedPath = task?.root ?? worktreePath;
        if (
          (yield* containsProjectRoot(guardedPath, [project, ...snapshot.projects])) ||
          hasTerminal(guardedPath)
        ) {
          report("kept", "A project or running terminal uses this path.");
          return;
        }
        const checkouts = task
          ? [
              ...(task.projectIsWorktree
                ? [{ repositoryPath: task.projectRoot, worktreePath: task.projectPath }]
                : []),
              ...task.repositories,
            ]
          : [{ repositoryPath: project.workspaceRoot, worktreePath }];
        if (checkouts.length === 0) {
          report("kept", "The task folder has no managed checkouts.");
          return;
        }
        const remove = Effect.gen(function* () {
          const inspect = (checkout: (typeof checkouts)[number]) =>
            inspectCheckout(
              checkout.worktreePath,
              thread.branch!,
              checkouts
                .map((other) => other.worktreePath)
                .filter((other) => inside(checkout.worktreePath, other)),
              task !== null,
            );
          const heads: string[] = [];
          for (const checkout of checkouts) {
            if (
              task &&
              ((!inside(guardedPath, checkout.worktreePath) &&
                guardedPath !== checkout.worktreePath) ||
                (yield* fs.realPath(checkout.worktreePath)) !== checkout.worktreePath)
            )
              return;
            const head = yield* inspect(checkout);
            if (head === null) return;
            heads.push(head);
          }
          const old =
            !deleted &&
            settings.worktreeAfterDays !== null &&
            storageCleanupActivityAt(thread) < now - settings.worktreeAfterDays * DAY_MS;
          let eligible = deleted || old;
          if (!eligible && (settings.worktreeUnchanged || settings.worktreeOnMerge)) {
            for (const [index, checkout] of checkouts.entries()) {
              const repositoryCwd = path.resolve(checkout.repositoryPath);
              const remote = yield* git.resolvePrimaryRemoteName(repositoryCwd);
              const branch = yield* git.resolveDefaultBranchName(repositoryCwd, remote);
              if (branch === null) return;
              const defaultRef = `refs/remotes/${remote}/${branch}`;
              const refreshed = refreshedDefaultRefs.get(repositoryCwd) ?? new Set<string>();
              if (!refreshed.has(defaultRef)) {
                yield* git.fetchRemoteTrackingBranch({
                  cwd: repositoryCwd,
                  remoteName: remote,
                  remoteBranch: branch,
                });
                refreshed.add(defaultRef);
                refreshedDefaultRefs.set(repositoryCwd, refreshed);
              }
              const base = yield* git.resolveCommit({
                cwd: checkout.worktreePath,
                revision: defaultRef,
              });
              const ancestor = yield* git.execute({
                operation: "StorageCleanup.integratedBranch",
                cwd: checkout.worktreePath,
                args: ["merge-base", "--is-ancestor", heads[index]!, base.commitSha],
                allowNonZeroExit: true,
              });
              if (ancestor.exitCode !== 0) return;
              const unchanged = settings.worktreeUnchanged;
              if (!unchanged && settings.worktreeOnMerge && thread.branch !== null) {
                const pullRequest = yield* gitManager.branchPullRequest(
                  { cwd: checkout.worktreePath, branch: thread.branch },
                  { refresh: true },
                );
                if (pullRequest?.state !== "merged") return;
              }
            }
            eligible = true;
          }
          if (!eligible) return "The worktree does not meet the configured cleanup rules.";
          // Re-read after Git/host calls so a queued turn, resumed session or new
          // thread sharing this path cancels the removal.
          const latestSnapshot = yield* readThreads();
          if (yield* containsProjectRoot(guardedPath, [project, ...latestSnapshot.projects]))
            return;
          const latest = latestSnapshot.threads.filter(
            (entry) =>
              entry.worktreePath !== null &&
              (path.resolve(entry.worktreePath) === guardedPath ||
                inside(guardedPath, path.resolve(entry.worktreePath))),
          );
          if (hasTerminal(guardedPath)) return;
          if (deleted) {
            if (
              latest.length > 0 ||
              !resolveWorktreeCleanup(yield* settingsService.getSettings, thread.projectId)
                .worktreeOnDelete
            )
              return;
            // V2 deletion queues durable cleanup. Do not remove its checkout until
            // every effect has finished successfully or was explicitly cancelled.
            const pendingCleanup = yield* sql`
              SELECT 1 FROM orchestration_v2_effect_outbox
              WHERE thread_id = ${thread.id} AND status NOT IN ('succeeded', 'cancelled') LIMIT 1
            `;
            if (pendingCleanup.length > 0) return;
          } else if (
            latest.length !== 1 ||
            latest[0]!.id !== thread.id ||
            !storageCleanupThreadIdle(latest[0]!, now) ||
            storageCleanupActivityAt(latest[0]!) !== storageCleanupActivityAt(thread)
          )
            return;
          // Sessions can outlive their run and can be shared across app threads.
          const sessionRows = yield* sql<{ payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_provider_sessions
            WHERE status != 'stopped'
          `;
          const sessions = yield* Effect.forEach(sessionRows, (row) =>
            decodeCleanupSession(row.payload_json),
          );
          if (
            sessions.some((session) => {
              const cwd = path.resolve(session.cwd);
              return cwd === guardedPath || inside(guardedPath, cwd);
            })
          )
            return;
          for (const [index, checkout] of checkouts.entries()) {
            if ((yield* inspect(checkout)) !== heads[index]) return;
          }
          const current = resolveWorktreeCleanup(
            yield* settingsService.getSettings,
            thread.projectId,
          );
          if (
            Object.keys(settings).some(
              (key) =>
                current[key as keyof typeof settings] !== settings[key as keyof typeof settings],
            )
          )
            return;
          if (task && taskService) {
            const removed = yield* taskService.remove({
              projectId: task.projectId,
              threadId: task.threadId,
              expectedWorktreePaths: checkouts.map((checkout) => checkout.worktreePath),
              projectCommands: true,
            });
            if (!removed) return;
          } else {
            yield* git.removeWorktree({
              cwd: project.workspaceRoot,
              path: worktreePath,
              force: false,
            });
          }
          removed++;
          report("removed", task ? "Removed the task folder." : "Removed the worktree.");
          for (const checkout of checkouts)
            yield* gitManager.invalidateStatus(checkout.repositoryPath);
          // Preserve branch and path: ProviderTurnStartService recreates the checkout
          // from that branch when the thread is resumed.
          yield* Effect.logInfo(
            task ? "storage cleanup removed task folder" : "storage cleanup removed worktree",
            { threadId: thread.id },
          );
          return null;
        });
        const nestedLeases = task
          ? [...new Set([guardedPath, ...checkouts.map(({ worktreePath }) => worktreePath)])]
              .filter((target) => target !== worktreePath)
              .sort()
          : [];
        const reason = yield* nestedLeases.reduceRight(
          (effect, target) => withWorkspaceLease(target, effect),
          remove,
        );
        if (reason !== null) {
          report("kept", reason ?? "The checkout is in use, changed, or could not be verified.");
        }
      }).pipe(
        (effect) => withWorkspaceLease(worktreePath, effect),
        Effect.catch((error) => {
          report("failed", cleanupErrorMessage(error));
          return Effect.logDebug("storage cleanup skipped worktree", {
            threadId: thread.id,
            error,
          });
        }),
      );
    }
  });

  const reportPath = path.join(config.stateDir, "storage-cleanup-report.json");
  const savedReport = yield* fs.exists(reportPath).pipe(
    Effect.flatMap((exists) =>
      exists
        ? fs.readFileString(reportPath).pipe(Effect.flatMap(decodeReport))
        : Effect.succeed(null),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Could not read storage cleanup report", { error }).pipe(Effect.as(null)),
    ),
  );
  const reportRef = yield* SubscriptionRef.make<StorageCleanupReport | null>(savedReport);

  const sweep = Effect.fn("StorageCleanup.sweep")(function* (
    trigger: StorageCleanupReport["trigger"],
  ) {
    const now = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const counts = { removed: 0, kept: 0, failed: 0 };
    const entries: StorageCleanupReportEntry[] = [];
    let bytesFreed = 0;
    let limitReached = false;
    const markLimitReached = () => {
      limitReached = true;
    };
    const record = (entry: StorageCleanupReportEntry) => {
      counts[entry.outcome]++;
      bytesFreed += entry.bytes ?? 0;
      if (entry.kind !== "worktree" || entries.length < REPORT_ENTRY_LIMIT - 2) {
        entries.push(entry);
        return;
      }
      // Keep failures and successful removals visible when many worktrees are retained.
      const replaceIndex =
        entry.outcome === "kept" ? -1 : entries.findIndex((item) => item.outcome === "kept");
      if (replaceIndex >= 0) entries[replaceIndex] = entry;
    };
    yield* cleanWorktrees(serverSettings, now, record, markLimitReached).pipe(
      Effect.catch((error) => {
        record({
          kind: "worktree",
          outcome: "failed",
          reason: cleanupErrorMessage(error),
          path: null,
          files: null,
          bytes: null,
        });
        return Effect.logWarning("worktree cleanup failed", { error });
      }),
    );
    if (entries.length === 0) {
      record({
        kind: "worktree",
        outcome: "kept",
        reason: "No managed worktrees were eligible for cleanup.",
        path: null,
        files: null,
        bytes: null,
      });
    }
    for (const category of [
      { kind: "logs", root: config.logsDir, days: settings.logsAfterDays },
      {
        kind: "browser-artifacts",
        root: config.browserArtifactsDir,
        days: settings.browserArtifactsAfterDays,
      },
    ] as const) {
      const removed = { files: 0, bytes: 0 };
      const result = yield* cleanExpiredStorageFiles({
        ...category,
        now,
        removed,
        getSettings: settingsService.getSettings,
      }).pipe(Effect.result);
      if (result._tag === "Failure") {
        yield* Effect.logWarning("storage file cleanup failed", {
          category: category.kind,
          error: result.failure,
        });
      } else if (result.success.limitReached) {
        markLimitReached();
      }
      record({
        kind: category.kind,
        outcome: result._tag === "Failure" ? "failed" : removed.files > 0 ? "removed" : "kept",
        reason:
          result._tag === "Failure" ? cleanupErrorMessage(result.failure) : result.success.reason,
        path: null,
        ...removed,
      });
    }
    const report: StorageCleanupReport = {
      trigger,
      startedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      entries,
      counts,
      bytesFreed,
      omittedCount: counts.removed + counts.kept + counts.failed - entries.length,
      limitReached,
    };
    yield* writeFileStringAtomically({
      filePath: reportPath,
      contents: JSON.stringify(report),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not save storage cleanup report", { error }),
      ),
    );
    yield* SubscriptionRef.set(reportRef, report);
    return report;
  });

  const automaticQueued = yield* Ref.make(false);
  const manualRun = yield* Ref.make<Deferred.Deferred<
    StorageCleanupReport,
    ServerSettingsError
  > | null>(null);
  const automaticSweep = Effect.gen(function* () {
    yield* Ref.set(automaticQueued, false);
    // Leave the last completed run visible when no retention rules apply.
    const settings = yield* settingsService.getSettings;
    if (
      settings.storageCleanup.logsAfterDays === null &&
      settings.storageCleanup.browserArtifactsAfterDays === null &&
      !anyWorktreePolicy(settings, worktreeCleanupEnabled)
    )
      return;
    yield* sweep("automatic");
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logWarning("storage cleanup failed", { cause }),
    ),
  );
  const worker = yield* makeDrainableWorker((trigger: "automatic" | "manual") =>
    trigger === "automatic"
      ? automaticSweep
      : sweep("manual").pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Ref.getAndSet(manualRun, null).pipe(
              Effect.flatMap((completion) =>
                completion ? Deferred.done(completion, exit).pipe(Effect.asVoid) : Effect.void,
              ),
            ),
          ),
        ),
  );

  const requestSweep = Effect.uninterruptible(
    Ref.getAndSet(automaticQueued, true).pipe(
      Effect.flatMap((queued) => (queued ? Effect.void : worker.enqueue("automatic"))),
    ),
  );
  const runNow = Effect.gen(function* () {
    const next = yield* Deferred.make<StorageCleanupReport, ServerSettingsError>();
    const completion = yield* Effect.uninterruptible(
      Ref.modify(manualRun, (current) => [current ?? next, current ?? next]).pipe(
        Effect.tap((current) => (current === next ? worker.enqueue("manual") : Effect.void)),
      ),
    );
    return yield* Deferred.await(completion);
  });

  const start = Effect.fn("StorageCleanup.start")(function* () {
    const unsubscribe = yield* terminals.subscribeMetadata((event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") {
          liveTerminals.clear();
          for (const terminal of event.terminals) noteTerminal(terminal);
        } else if (event.type === "upsert") {
          noteTerminal(event.terminal);
        } else {
          const threadTerminals = liveTerminals.get(event.threadId);
          threadTerminals?.delete(event.terminalId);
          if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
        }
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const changes = yield* settingsService.subscribeChanges;
    const events = engine.streamDomainEvents;
    let lastSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      requestSweep.pipe(
        Effect.andThen(worker.drain),
        Effect.repeat(Schedule.spaced("1 hour")),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        if (
          Equal.equals(settings.storageCleanup, lastSettings.storageCleanup) &&
          Equal.equals(settings.worktreeCleanup, lastSettings.worktreeCleanup) &&
          sameProjectWorktreePolicies(settings, lastSettings)
        )
          return Effect.void;
        lastSettings = settings;
        return requestSweep;
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) =>
        (event.type === "thread.deleted" || event.type === "provider-session.updated") &&
        anyWorktreePolicy(lastSettings, (rules) => rules.worktreeOnDelete)
          ? requestSweep
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  yield* start();
  return StorageCleanup.of({ runNow, reports: SubscriptionRef.changes(reportRef) });
});

export const layer = Layer.effect(StorageCleanup, make);
