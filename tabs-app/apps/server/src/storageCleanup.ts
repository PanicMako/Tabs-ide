import { OrchestrationV2AppThreadJson, OrchestrationV2ProviderSessionJson } from "@tabs/contracts";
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
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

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
  ) {
    if (!anyWorktreePolicy(serverSettings, worktreeCleanupEnabled)) return;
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
    if (roots.length === 0) return;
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
    const candidates = [
      ...[...groups.values()].flatMap((group) => (group.length === 1 ? [group[0]!] : [])),
      ...deletedThreads.filter((thread) => !groups.has(path.resolve(thread.worktreePath!))),
    ];
    for (const thread of candidates) {
      const settings = resolveWorktreeCleanup(serverSettings, thread.projectId);
      if (!worktreeCleanupEnabled(settings)) continue;
      const worktreePath = path.resolve(thread.worktreePath!);
      const deleted = "workspaceRoot" in thread;
      const project = deleted
        ? { workspaceRoot: thread.workspaceRoot }
        : snapshot.projects.find((entry) => entry.id === thread.projectId);
      if (
        project === undefined ||
        (!deleted && !storageCleanupThreadIdle(thread, now)) ||
        hasTerminal(worktreePath)
      )
        continue;
      yield* Effect.gen(function* () {
        if (!(yield* fs.exists(worktreePath))) return;
        // Roots are canonical, so compare canonical paths. A symlinked parent
        // (a linked drive) is fine; a symlinked worktree directory is not.
        const realPath = yield* fs.realPath(worktreePath);
        const realParent = yield* fs.realPath(path.dirname(worktreePath));
        if (realPath !== path.join(realParent, path.basename(worktreePath))) return;
        if (!roots.some((root) => inside(root, realPath))) return;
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
        )
          return;
        const guardedPath = task?.root ?? worktreePath;
        if (yield* containsProjectRoot(guardedPath, [project, ...snapshot.projects])) return;
        if (hasTerminal(guardedPath)) return;
        const checkouts = task
          ? [
              ...(task.projectIsWorktree
                ? [{ repositoryPath: task.projectRoot, worktreePath: task.projectPath }]
                : []),
              ...task.repositories,
            ]
          : [{ repositoryPath: project.workspaceRoot, worktreePath }];
        if (checkouts.length === 0) return;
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
          if (!eligible) return;
          // Re-read after Git/host calls so a queued turn, resumed session or new
          // thread sharing this path cancels the removal.
          const latestSnapshot = yield* readThreads();
          if (yield* containsProjectRoot(guardedPath, [project, ...latestSnapshot.projects]))
            return;
          const latest = latestSnapshot.threads.filter(
            (entry) =>
              entry.worktreePath !== null &&
              (path.resolve(entry.worktreePath) === guardedPath ||
                (task !== null && inside(guardedPath, path.resolve(entry.worktreePath)))),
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
          for (const checkout of checkouts)
            yield* gitManager.invalidateStatus(checkout.repositoryPath);
          // Preserve branch and path: ProviderTurnStartService recreates the checkout
          // from that branch when the thread is resumed.
          yield* Effect.logInfo(
            task ? "storage cleanup removed task folder" : "storage cleanup removed worktree",
            { threadId: thread.id },
          );
        });
        const nestedLeases = task
          ? [...new Set([guardedPath, ...checkouts.map(({ worktreePath }) => worktreePath)])]
              .filter((target) => target !== worktreePath)
              .sort()
          : [];
        yield* nestedLeases.reduceRight(
          (effect, target) => withWorkspaceLease(target, effect),
          remove,
        );
      }).pipe(
        (effect) => withWorkspaceLease(worktreePath, effect),
        Effect.catch((error) =>
          Effect.logDebug("storage cleanup skipped worktree", { threadId: thread.id, error }),
        ),
      );
    }
  });

  const cleanFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (
    root: string,
    days: number | null,
    now: number,
    rotatedLogs: boolean,
  ) {
    if (days === null || !(yield* fs.exists(root))) return;
    const realRoot = yield* fs.realPath(root);
    if (realRoot !== path.resolve(root)) return;
    const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
      directory: string,
    ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
      for (const name of yield* fs.readDirectory(directory)) {
        const target = path.join(directory, name);
        if ((yield* fs.realPath(target)) !== target || !inside(realRoot, target)) continue;
        const stat = yield* fs.stat(target);
        if (stat.type === "Directory" && rotatedLogs) {
          yield* visit(target);
        } else if (stat.type === "File" && (!rotatedLogs || /\.(?:log|ndjson)\.\d+$/.test(name))) {
          const modified = Option.getOrNull(stat.mtime);
          if (modified !== null && modified.getTime() < now - days * DAY_MS) {
            const current = (yield* settingsService.getSettings).storageCleanup;
            if ((rotatedLogs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days)
              return;
            yield* fs.remove(target);
          }
        }
      }
    });
    yield* visit(realRoot);
  });

  const sweep = Effect.fn("StorageCleanup.sweep")(function* () {
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const now = yield* Clock.currentTimeMillis;
    yield* cleanWorktrees(serverSettings, now).pipe(
      Effect.catch((error) => Effect.logWarning("worktree cleanup failed", { error })),
    );
    yield* cleanFiles(
      config.browserArtifactsDir,
      settings.browserArtifactsAfterDays,
      now,
      false,
    ).pipe(
      Effect.catch((error) => Effect.logWarning("browser artifact cleanup failed", { error })),
    );
    yield* cleanFiles(config.logsDir, settings.logsAfterDays, now, true).pipe(
      Effect.catch((error) => Effect.logWarning("rotated log cleanup failed", { error })),
    );
  });
  const worker = yield* makeDrainableWorker(() =>
    sweep().pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => Effect.logWarning("storage cleanup failed", { cause }),
      ),
    ),
  );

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
      worker
        .enqueue(undefined)
        .pipe(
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
        return worker.enqueue(undefined);
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) =>
        (event.type === "thread.deleted" || event.type === "provider-session.updated") &&
        anyWorktreePolicy(lastSettings, (rules) => rules.worktreeOnDelete)
          ? worker.enqueue(undefined)
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  return { start, drain: worker.drain };
});
