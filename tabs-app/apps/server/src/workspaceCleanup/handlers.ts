import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import {
  DEFAULT_WORKSPACE_CLEANUP_RULES,
  WorkspaceCompatibilityError,
  type ProjectId,
  type ThreadId,
  type WorkspaceCleanupThreadWorktreeInput,
  type WorkspaceCleanupThreadWorktreeResult,
} from "@tabs/contracts";
import { resolveWorktreeCleanup } from "@tabs/shared/projectSettings";
import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Settings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../worktreesDirectory.ts";
import { pathKey } from "../workspace/TaskFolderLayout.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import { verifyWorktreeRemovalSafety, parseWorktrees } from "../workspaceMaintenance.ts";
import { classifyWorktree } from "./classification.ts";
import {
  canonicalPath,
  gatherEvidence,
  resolveDefaultRef,
  runGit,
  toPosix,
  worktreeId,
} from "./gitEvidence.ts";
import { listRuns } from "./history.ts";
import { applyCleanup, scanWorktrees, type WorkspaceCleanupDeps } from "./service.ts";
import { EMPTY_USAGE, isInside, usageFor } from "./usage.ts";
import { readThreadWorktreeRuntimeState } from "./threadWorktree.ts";

const PULL_REQUEST_TIMEOUT_MS = 4_000;
const HISTORY_FILE = "workspace-cleanup-history.json";
const workspaceKey = (target: string) => toPosix(pathKey(target));
const kept = (detail: string) => ({ status: "kept", detail }) as const;

const cleanupError = (operation: string) => (error: unknown) =>
  new WorkspaceCompatibilityError({
    operation,
    detail: error instanceof Error ? error.message : String(error),
  });

const time = (value: string | null) => {
  const parsed = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const listWorktrees: WorkspaceCleanupDeps["listWorktrees"] = async (cwd) => {
  const listed = await runGit(cwd, ["worktree", "list", "--porcelain", "-z"]);
  if (listed.code !== 0) throw new Error("Could not list worktrees for this project.");
  return parseWorktrees(listed.stdout);
};

const verifyRemoval = (cwd: string) => Effect.tryPromise(() => verifyWorktreeRemovalSafety(cwd));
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

  const readUsage = Effect.fn("WorkspaceCleanup.readUsage")(function* (normalize = toPosix) {
    const threadRows = yield* sql<{
      threadId: ThreadId;
      worktreePath: string | null;
      settledAt: string | null;
      activityAt: string | null;
      busy: number;
    }>`
      SELECT thread_id AS "threadId",
             json_extract(payload_json, '$.worktreePath') AS "worktreePath",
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
    const canon = (target: string) => canonicalPath(target).then(normalize);
    return yield* Effect.promise(async () => ({
      threads: await Promise.all(
        threadRows.flatMap((row) =>
          row.worktreePath
            ? [
                canon(row.worktreePath).then((resolved) => ({
                  threadId: row.threadId,
                  busy: Boolean(row.busy),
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

  const taskFolderContainsCheckout = Effect.fn("WorkspaceCleanup.taskFolderContainsCheckout")(
    function* (checkout: string) {
      const roots = yield* sql<{ root: string }>`SELECT root FROM task_folders`;
      const canonicalRoots = yield* Effect.promise(() =>
        Promise.all(roots.map(({ root }) => canonicalPath(root))),
      );
      return canonicalRoots.some((root) => {
        const ancestor = workspaceKey(root);
        return isInside(ancestor, checkout) || isInside(checkout, ancestor);
      });
    },
  );

  const removeCheckout = Effect.fn("WorkspaceCleanup.removeCheckout")(function* (
    cwd: string,
    worktreePath: string,
    force: boolean,
  ) {
    yield* Effect.tryPromise(async () => {
      const removed = await runGit(
        cwd,
        ["worktree", "remove", ...(force ? ["--force"] : []), "--", worktreePath],
        60_000,
      );
      if (removed.code !== 0) throw new Error("Git refused to remove the worktree.");
    });
    yield* gitManager.invalidateStatus(cwd);
  });

  const readOwner = Effect.fn("WorkspaceCleanup.readThreadWorktreeOwner")(function* (
    input: WorkspaceCleanupThreadWorktreeInput,
  ) {
    const [thread] = yield* sql<{
      projectId: ProjectId;
      worktreePath: string | null;
      branch: string | null;
    }>`
      SELECT project_id AS "projectId",
             json_extract(payload_json, '$.worktreePath') AS "worktreePath",
             json_extract(payload_json, '$.branch') AS branch
      FROM orchestration_v2_projection_threads
      WHERE thread_id = ${input.threadId}
        AND (deleted_at IS NOT NULL) = ${input.checkoutId === undefined ? 0 : 1}
    `;
    if (thread?.worktreePath !== input.worktreePath || !thread.branch) return null;
    const project = yield* projects.getShell(thread.projectId);
    if (Option.isNone(project)) return null;
    return { projectId: thread.projectId, cwd: project.value.workspaceRoot, branch: thread.branch };
  });

  const readUsageBlock = Effect.fn("WorkspaceCleanup.readThreadWorktreeUsageBlock")(function* (
    input: WorkspaceCleanupThreadWorktreeInput,
    checkout: string,
  ) {
    if (yield* taskFolderContainsCheckout(checkout)) {
      return "This checkout belongs to a managed task folder.";
    }
    const index = yield* readUsage(workspaceKey);
    const preview = input.checkoutId === undefined;
    const owner = index.threads.find(({ threadId }) => threadId === input.threadId);
    if (preview && (owner?.busy || owner?.path !== checkout)) {
      return "The thread is busy or its workspace changed.";
    }
    const usage = usageFor(
      {
        ...index,
        threads: index.threads.filter(({ threadId }) => !(preview && threadId === input.threadId)),
      },
      checkout,
    );
    if (usage.openThreads + usage.settledThreads > 0) return "Another thread uses this worktree.";
    if (usage.projectRoot) return "A project is rooted in this worktree.";
    if (usage.runningTerminals > 0) return "A terminal is running in this worktree.";
    if (usage.liveSessions > 0) return "An agent session is still using this worktree.";
    return null;
  });

  const readManagedRoots = (serverSettings: Effect.Success<typeof settings.getSettings>) =>
    Effect.promise(async () => {
      const roots = await Promise.all(
        managedWorktreesDirectories(serverSettings, config.worktreesDir, path).map(canonicalPath),
      );
      return roots.filter((root) => !isFilesystemRoot(root, path));
    });

  const ownsPath = (roots: readonly string[], checkout: string) =>
    roots.some((root) => workspaceKey(root) !== checkout && isInside(workspaceKey(root), checkout));

  const readRuntimeState = (checkout: string) =>
    readThreadWorktreeRuntimeState(checkout).pipe(Effect.provideService(SqlClient.SqlClient, sql));

  const threadWorktree = Effect.fn("WorkspaceCleanup.threadWorktree")(function* (
    input: WorkspaceCleanupThreadWorktreeInput,
  ) {
    if (!path.isAbsolute(input.worktreePath)) return kept("The worktree path is not absolute.");
    const requestedPath = path.resolve(input.worktreePath);
    const [realPath, parent] = yield* Effect.promise(() =>
      Promise.all([canonicalPath(requestedPath), canonicalPath(path.dirname(requestedPath))]),
    );
    const checkout = workspaceKey(realPath);
    if (workspaceKey(path.join(parent, path.basename(requestedPath))) !== checkout) {
      return kept("The worktree path is a symbolic link.");
    }
    const apply = input.checkoutId !== undefined;

    if (apply) {
      if (!(yield* readOwner(input))) return kept("The deleted thread's workspace changed.");
      // The delete command queues terminal and provider cleanup. Wait outside the
      // workspace lease so cleanup can finish before the final safety checks.
      const runtime = yield* readRuntimeState(checkout).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("150 millis"),
          until: (state) => state !== "pending",
        }),
        Effect.timeoutOption("4 seconds"),
      );
      if (Option.getOrNull(runtime) !== "clear") {
        return kept("Runtime cleanup for this worktree has not finished successfully.");
      }
    }

    const inspectAndRemove = Effect.gen(function* (): Effect.fn.Return<
      WorkspaceCleanupThreadWorktreeResult,
      unknown
    > {
      const owner = yield* readOwner(input);
      if (!owner) return kept("Could not verify the thread's worktree ownership.");
      const serverSettings = yield* settings.getSettings;
      if (resolveWorktreeCleanup(serverSettings, owner.projectId).worktreeOnDelete) {
        return kept("Automatic worktree cleanup is enabled for this project.");
      }
      const scratchRoot = yield* Effect.promise(() =>
        canonicalPath(path.join(config.baseDir, "scratch")),
      );
      const projectRoot = yield* Effect.promise(() => canonicalPath(owner.cwd));
      if (workspaceKey(projectRoot) === workspaceKey(scratchRoot)) {
        return kept("This worktree belongs to the Scratch project.");
      }
      const managed = yield* readManagedRoots(serverSettings);
      if (!ownsPath(managed, checkout)) {
        return kept("The checkout is outside the managed worktree directories.");
      }
      const preliminaryBlock = yield* readUsageBlock(input, checkout);
      if (preliminaryBlock) return kept(preliminaryBlock);
      const entries = yield* Effect.tryPromise(() => listWorktrees(owner.cwd));
      const entry = entries.find(({ path: registered }) => workspaceKey(registered) === checkout);
      if (!entry || !entry.head || entry.branch !== owner.branch) {
        return kept("The checkout is no longer registered to this project and branch.");
      }
      const checkoutId = worktreeId(
        JSON.stringify([input.threadId, owner.projectId, owner.cwd, entry.path, entry.branch]),
        entry.head,
      );
      if (apply && checkoutId !== input.checkoutId) {
        return kept("The checkout changed after you opened the delete dialog.");
      }
      yield* verifyRemoval(owner.cwd);
      const evidence = yield* Effect.tryPromise(async () =>
        gatherEvidence(entry, {
          defaultRef: await resolveDefaultRef(owner.cwd),
          managedRoots: managed,
          usage: EMPTY_USAGE,
          lookupPullRequest: async () => null,
          includeDisk: false,
        }),
      );
      const classification = classifyWorktree(
        { ...evidence, managed: true },
        DEFAULT_WORKSPACE_CLEANUP_RULES,
        Date.now(),
      );
      // The user's explicit choice replaces the age/merge trigger only.
      const unsafe = classification.reasons.find(({ kind }) => kind === "block" || kind === "risk");
      if (unsafe) return kept(unsafe.detail);
      const currentRegistration = yield* Effect.tryPromise(async () => {
        const [registered, location, projectGitDir] = await Promise.all([
          listWorktrees(owner.cwd),
          runGit(entry.path, [
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
            "HEAD",
          ]),
          runGit(owner.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
        ]);
        if (location.code !== 0 || projectGitDir.code !== 0) return false;
        const [root, gitDir, head] = location.stdout.trimEnd().split(/\r?\n/);
        return (
          !!root &&
          !!gitDir &&
          workspaceKey(root) === checkout &&
          workspaceKey(gitDir) === workspaceKey(projectGitDir.stdout.trimEnd()) &&
          head === entry.head &&
          registered.some(
            (current) =>
              current.path === entry.path &&
              current.head === entry.head &&
              current.branch === entry.branch &&
              !current.main &&
              !current.locked,
          )
        );
      });
      if (!currentRegistration) return kept("The checkout's Git registration changed.");
      if (!apply) {
        if ((yield* readRuntimeState(checkout)) !== "clear") {
          return kept("Runtime cleanup for this worktree is still outstanding.");
        }
        return { status: "ready", checkoutId };
      }

      // Recheck durable occupancy, runtime and ownership after the Git reads.
      const currentOwner = yield* readOwner(input);
      if (
        currentOwner?.cwd !== owner.cwd ||
        currentOwner.projectId !== owner.projectId ||
        currentOwner.branch !== owner.branch ||
        workspaceKey(yield* Effect.promise(() => canonicalPath(requestedPath))) !== checkout
      ) {
        return kept("The thread's workspace ownership changed.");
      }
      const currentSettings = yield* settings.getSettings;
      if (
        resolveWorktreeCleanup(currentSettings, owner.projectId).worktreeOnDelete ||
        !ownsPath(yield* readManagedRoots(currentSettings), checkout)
      ) {
        return kept("Worktree cleanup settings changed.");
      }
      const runtime = yield* readRuntimeState(checkout);
      if (runtime !== "clear")
        return kept("Runtime cleanup for this worktree is still outstanding.");
      const block = yield* readUsageBlock(input, checkout);
      if (block) return kept(block);
      yield* removeCheckout(owner.cwd, entry.path, false).pipe(Effect.uninterruptible);
      return { status: "removed" };
    });
    if (!apply) return yield* inspectAndRemove;
    return yield* [...new Set([requestedPath, realPath])]
      .toSorted()
      .reduceRight((effect, target) => withWorkspaceLease(target, effect), inspectAndRemove);
  });

  const makeDeps = Effect.fn("WorkspaceCleanup.makeDeps")(function* () {
    const serverSettings = yield* settings.getSettings;
    const deps: WorkspaceCleanupDeps = {
      listWorktrees,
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
              const resolved = workspaceKey(
                yield* Effect.promise(() => canonicalPath(worktreePath)),
              );
              if (yield* taskFolderContainsCheckout(resolved)) {
                return yield* Effect.fail(new Error("This checkout belongs to a task folder."));
              }
              yield* verifyRemoval(cwd);
              yield* removeCheckout(cwd, worktreePath, force);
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
    threadWorktree: (input: WorkspaceCleanupThreadWorktreeInput) =>
      threadWorktree(input).pipe(Effect.mapError(cleanupError("workspaceCleanup.threadWorktree"))),
    history: (input: { readonly limit?: number | undefined }) =>
      Effect.tryPromise(() =>
        listRuns(path.join(config.stateDir, HISTORY_FILE), input.limit ?? 20),
      ).pipe(Effect.mapError(cleanupError("workspaceCleanup.history"))),
  };
});
