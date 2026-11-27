import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { WorkspaceCompatibilityError, type ProjectId, type ThreadId } from "@tabs/contracts";
import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Settings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { managedWorktreesDirectories } from "../worktreesDirectory.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { verifyWorktreeRemovalSafety, parseWorktrees } from "../workspaceMaintenance.ts";
import { canonicalPath, runGit, toPosix } from "./gitEvidence.ts";
import { listRuns } from "./history.ts";
import { applyCleanup, scanWorktrees, type WorkspaceCleanupDeps } from "./service.ts";
import { isInside, type WorkspaceUsageIndex } from "./usage.ts";

const PULL_REQUEST_TIMEOUT_MS = 4_000;
const HISTORY_FILE = "workspace-cleanup-history.json";

const cleanupError = (operation: string) => (error: unknown) =>
  new WorkspaceCompatibilityError({
    operation,
    detail: error instanceof Error ? error.message : String(error),
  });

const time = (value: string | null) => {
  const parsed = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** RPC handlers for `workspaceCleanup.*`, merged into the workspace compatibility group. */
export const makeWorkspaceCleanupHandlers = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* Settings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const gitManager = yield* GitManager.GitManager;
  const taskFolders = yield* Effect.serviceOption(TaskFolders.TaskFolders);
  const path = yield* Path.Path;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);

  const readUsage = Effect.fn("WorkspaceCleanup.readUsage")(function* () {
    const threadRows = yield* sql<{
      worktreePath: string | null;
      settledAt: string | null;
      activityAt: string | null;
      busy: number;
    }>`
      SELECT json_extract(payload_json, '$.worktreePath') AS "worktreePath",
             json_extract(payload_json, '$.settledAt') AS "settledAt",
             COALESCE(
               json_extract(payload_json, '$.latestRunCompletedAt'),
               json_extract(payload_json, '$.latestRunStartedAt'),
               json_extract(payload_json, '$.latestUserMessageAt'),
               json_extract(payload_json, '$.createdAt')
             ) AS "activityAt",
             (EXISTS (
               SELECT 1 FROM orchestration_v2_projection_runs r
               WHERE r.thread_id = t.thread_id AND r.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
             ) OR EXISTS (
               SELECT 1 FROM orchestration_v2_projection_runtime_requests r
               WHERE r.thread_id = t.thread_id AND r.status = 'pending'
             )) AS busy
      FROM orchestration_v2_projection_threads t WHERE deleted_at IS NULL
    `;
    const sessions = yield* sql<{ cwd: string | null }>`
      SELECT json_extract(payload_json, '$.cwd') AS cwd
      FROM orchestration_v2_projection_provider_sessions WHERE status != 'stopped'
    `;
    const projectList = yield* projects.listShells();
    const terminalList = yield* terminals.list();
    const canon = (target: string) => canonicalPath(target).then(toPosix);
    const index: WorkspaceUsageIndex = yield* Effect.promise(async () => ({
      threads: await Promise.all(
        threadRows.flatMap((row) =>
          row.worktreePath
            ? [
                canon(row.worktreePath).then((resolved) => ({
                  path: resolved,
                  settled: row.settledAt !== null && !row.busy,
                  activityAt: time(row.activityAt),
                })),
              ]
            : [],
        ),
      ),
      sessionCwds: await Promise.all(sessions.flatMap((row) => (row.cwd ? [canon(row.cwd)] : []))),
      terminals: await Promise.all(
        terminalList.map(async (terminal) => ({
          cwd: await canon(terminal.cwd),
          ...(terminal.worktreePath ? { worktreePath: await canon(terminal.worktreePath) } : {}),
          running: terminal.status === "starting" || terminal.status === "running",
          updatedAt: time(terminal.updatedAt),
        })),
      ),
      projectRoots: await Promise.all(projectList.map((project) => canon(project.workspaceRoot))),
    }));
    return index;
  });
  const readTaskFolders = Effect.fn("WorkspaceCleanup.readTaskFolders")(function* () {
    const rows = yield* sql<{
      root: string;
      project_id: ProjectId;
      thread_id: ThreadId;
      state: string;
    }>`
      SELECT root, project_id, thread_id, state FROM task_folders
    `;
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const folder =
          row.state === "ready" && taskFolders._tag === "Some"
            ? yield* taskFolders.value.find({ projectId: row.project_id, threadId: row.thread_id })
            : null;
        return { root: row.root, folder };
      }),
    );
  });

  const makeDeps = Effect.fn("WorkspaceCleanup.makeDeps")(function* () {
    const serverSettings = yield* settings.getSettings;
    const deps: WorkspaceCleanupDeps = {
      listWorktrees: async (cwd) => {
        const listed = await runGit(cwd, ["worktree", "list", "--porcelain", "-z"]);
        if (listed.code !== 0) throw new Error("Could not list worktrees for this project.");
        return parseWorktrees(listed.stdout);
      },
      readUsage: () => runPromise(readUsage()),
      readTaskFolders: () => runPromise(readTaskFolders()),
      managedRoots: managedWorktreesDirectories(serverSettings, config.worktreesDir, path),
      lookupPullRequest: (worktreePath, branch) =>
        runPromise(
          gitManager.branchPullRequest({ cwd: worktreePath, branch }).pipe(
            Effect.map((pullRequest) => pullRequest?.state ?? null),
            Effect.timeout(`${PULL_REQUEST_TIMEOUT_MS} millis`),
            Effect.orElseSucceed(() => null),
          ),
        ),
      removeWorktree: ({ cwd, path: worktreePath, force }) =>
        runPromise(
          withWorkspaceLease(
            worktreePath,
            Effect.gen(function* () {
              const taskRoots = yield* sql<{ root: string }>`SELECT root FROM task_folders`;
              const resolved = toPosix(yield* Effect.promise(() => canonicalPath(worktreePath)));
              if (taskRoots.some(({ root }) => isInside(toPosix(root), resolved))) {
                return yield* Effect.fail(new Error("This checkout belongs to a task folder."));
              }
              yield* Effect.promise(() => verifyWorktreeRemovalSafety(cwd));
              yield* Effect.tryPromise(async () => {
                const removed = await runGit(
                  cwd,
                  ["worktree", "remove", ...(force ? ["--force"] : []), "--", worktreePath],
                  60_000,
                );
                if (removed.code !== 0) throw new Error("git refused to remove the worktree.");
              });
              yield* gitManager.invalidateStatus(cwd);
            }),
          ),
        ),
      removeTaskFolder: (folder, worktrees, validate) => {
        const remove = Effect.gen(function* () {
          if (taskFolders._tag !== "Some" || !(yield* Effect.tryPromise(validate))) {
            return yield* Effect.fail(
              new Error("The task folder is no longer eligible for cleanup. Scan again."),
            );
          }
          const removed = yield* taskFolders.value.remove({
            projectId: folder.projectId,
            threadId: folder.threadId,
            expectedWorktreePaths: worktrees,
            projectCommands: true,
          });
          if (!removed)
            return yield* Effect.fail(new Error("The task folder changed. Scan again."));
          const repositories = new Set(
            folder.repositories.map(({ repositoryPath }) => repositoryPath),
          );
          if (folder.projectIsWorktree) repositories.add(folder.projectRoot);
          for (const repository of repositories) yield* gitManager.invalidateStatus(repository);
        });
        const others = [...new Set([folder.root, ...worktrees])]
          .filter((target) => target !== folder.projectPath)
          .sort();
        return runPromise(
          withWorkspaceLease(
            folder.projectPath,
            others.reduceRight((effect, target) => withWorkspaceLease(target, effect), remove),
          ),
        );
      },
      historyFile: path.join(config.stateDir, HISTORY_FILE),
      now: () => Date.now(),
    };
    return deps;
  });

  return {
    scan: (input: Parameters<typeof scanWorktrees>[1]) =>
      makeDeps().pipe(
        Effect.flatMap((deps) => Effect.tryPromise(() => scanWorktrees(deps, input))),
        Effect.mapError(cleanupError("workspaceCleanup.scan")),
      ),
    apply: (input: Parameters<typeof applyCleanup>[1]) =>
      makeDeps().pipe(
        Effect.flatMap((deps) => Effect.tryPromise(() => applyCleanup(deps, input))),
        Effect.mapError(cleanupError("workspaceCleanup.apply")),
      ),
    history: (input: { readonly limit?: number | undefined }) =>
      Effect.tryPromise(() =>
        listRuns(path.join(config.stateDir, HISTORY_FILE), input.limit ?? 20),
      ).pipe(Effect.mapError(cleanupError("workspaceCleanup.history"))),
  };
});
