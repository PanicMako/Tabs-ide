// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { createHash } from "node:crypto";

import type { OrchestrationV2AppThread, Project, TaskFolder } from "@tabs/contracts";
import { isNetworkPath } from "@tabs/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config.ts";
import { acquireTurnCheckoutLeases } from "../git/checkoutLease.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import type { ProviderAdapterV2RuntimePolicy } from "../orchestration-v2/ProviderAdapter.ts";
import type { TurnCheckoutInfo } from "../orchestration-v2/RuntimePolicy.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "../worktreesDirectory.ts";
import { TaskFolders } from "./TaskFolders.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

export class WorktreeRecoveryError extends Schema.TaggedError<WorktreeRecoveryError>()(
  "WorktreeRecoveryError",
  {
    kind: Schema.Literals(["restore", "compact", "setup", "protected"]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

type TurnWorkspace = {
  readonly thread: Pick<
    OrchestrationV2AppThread,
    "id" | "projectId" | "worktreePath" | "branch" | "runtimeMode" | "interactionMode"
  >;
  readonly policy: ProviderAdapterV2RuntimePolicy;
  readonly manualCompaction: boolean;
  readonly checkoutInfo?: TurnCheckoutInfo | undefined;
};

const protectedPath = () =>
  new WorktreeRecoveryError({
    kind: "protected",
    message: "Tabs couldn't verify this workspace. Restore the original checkout before retrying.",
  });

const missingForCompact = () =>
  new WorktreeRecoveryError({
    kind: "compact",
    message: "This thread's worktree was removed. Send a message to recreate it before compacting.",
  });

// Only trust an exact, normalized managed-root/repository/checkout location.
// Git follows ancestor links, including when the target no longer exists.
function makeManagedPathCheck(fs: FileSystem.FileSystem, path: Path.Path) {
  const physical = (
    folder: string,
  ): Effect.Effect<string, PlatformError.PlatformError | WorktreeRecoveryError> =>
    fs.realPath(folder).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound" && path.dirname(folder) !== folder,
        () =>
          Effect.gen(function* () {
            // A dangling symlink is not a vacant path.
            const link = yield* Effect.result(fs.readLink(folder));
            if (link._tag === "Success") return yield* protectedPath();
            if (link.failure.reason._tag !== "NotFound") return yield* link.failure;
            return path.join(yield* physical(path.dirname(folder)), path.basename(folder));
          }),
      ),
    );
  return Effect.fn("restoreMissingWorktree.verifyLocation")(function* (
    folder: string,
    directories: ReadonlyArray<string>,
    depth: number,
  ) {
    if (!path.isAbsolute(folder) || path.resolve(folder) !== folder || isNetworkPath(folder))
      return yield* protectedPath();
    const target = yield* physical(folder);
    for (const directory of directories) {
      if (isNetworkPath(directory) || !path.isAbsolute(directory)) continue;
      const root = yield* physical(directory);
      if (isFilesystemRoot(root, path)) continue;
      const relative = path.relative(root, target);
      const parts = relative.split(path.sep);
      if (
        !path.isAbsolute(relative) &&
        parts.length === depth &&
        parts.every((part) => part !== "" && part !== ".." && part.toLowerCase() !== ".git")
      )
        return;
    }
    return yield* protectedPath();
  });
}

export const makePrepareTurnWorkspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitWorkflowService;
  const projects = yield* ProjectService;
  const tasks = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders));
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const scripts = Option.getOrUndefined(yield* Effect.serviceOption(ProjectSetupScriptRunner));
  const driver = Option.getOrUndefined(yield* Effect.serviceOption(GitVcsDriver));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));

  // The branch may have been pushed to a fork. Only trust an exact tracking
  // ref, with an explicit upstream when multiple remotes publish the name.
  // A deleted branch typically has no remaining branch.* configuration.
  const publishedBranch = Effect.fn("restoreMissingWorktree.publishedBranch")(function* (
    cwd: string,
    branch: string,
  ) {
    if (driver === undefined || branch === "HEAD") return yield* protectedPath();
    const { stdout, stdoutTruncated } = yield* driver.execute({
      operation: "restoreMissingWorktree.remotes",
      cwd,
      args: ["remote"],
    });
    if (stdoutTruncated) return yield* protectedPath();
    const remotes = stdout.split(/\r?\n/u).filter(Boolean);
    const candidates = yield* Effect.filter(
      remotes,
      (remoteName) => git.remoteBranchExists({ cwd, remoteName, refName: branch }),
      { concurrency: 4 },
    );
    const [remote, merge] = yield* Effect.all(
      [
        driver.readConfigValue(cwd, `branch.${branch}.remote`),
        driver.readConfigValue(cwd, `branch.${branch}.merge`),
      ],
      { concurrency: 2 },
    );
    if (remote !== null || merge !== null) {
      if (remote !== null && candidates.includes(remote) && merge === `refs/heads/${branch}`)
        return `refs/remotes/${remote}/${branch}`;
    } else if (candidates.length === 1) {
      return `refs/remotes/${candidates[0]}/${branch}`;
    }
    return yield* new WorktreeRecoveryError({
      kind: "protected",
      message:
        candidates.length > 1
          ? "Several remotes have this branch. Restore the correct branch in the project and try again."
          : "This thread's branch is missing. Restore the branch in the project and try again.",
    });
  });

  const addCheckout = Effect.fn("restoreMissingWorktree.addCheckout")(function* (
    cwd: string,
    worktreePath: string,
    branch: string,
  ) {
    const local = (yield* git.listLocalBranchNames(cwd)).includes(branch);
    const refName = local ? branch : yield* publishedBranch(cwd, branch);
    yield* git.pruneWorktrees({ cwd });
    yield* git.createWorktree({
      cwd,
      path: worktreePath,
      refName,
      ...(local ? {} : { newRefName: branch }),
    });
  });

  // A retained checkout can be replaced between turns. A matching branch
  // name alone must never authorize the project's script in a different repo.
  const commonDirectory = Effect.fn("restoreMissingWorktree.commonDirectory")(function* (
    cwd: string,
  ) {
    if (driver === undefined || path === undefined) return yield* protectedPath();
    const { stdout, stdoutTruncated } = yield* driver.execute({
      operation: "restoreMissingWorktree.commonDirectory",
      cwd,
      args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    });
    const directory = stdout.trimEnd();
    if (stdoutTruncated || !path.isAbsolute(directory) || isNetworkPath(directory))
      return yield* protectedPath();
    return yield* fs.realPath(directory);
  });

  const setup = Effect.fn("restoreMissingWorktree.setup")(
    function* (threadId: string, project: Project, worktreePath: string, marker: string) {
      if (scripts === undefined)
        return yield* new WorktreeRecoveryError({
          kind: "setup",
          message: "Workspace setup is unavailable. Retry the message when setup is available.",
        });
      const result = yield* scripts.runForThread({
        threadId,
        projectId: project.id,
        projectCwd: project.workspaceRoot,
        worktreePath,
        project,
        observeCompletion: {},
      });
      if (result.status === "started" && result.completion !== undefined) {
        if (result.async) {
          yield* result.completion.pipe(
            Effect.tap(({ exitCode }) =>
              exitCode === 0
                ? Effect.void
                : Effect.logWarning("Background worktree setup failed", { threadId, exitCode }),
            ),
            Effect.forkDetach,
          );
        } else {
          const { exitCode } = yield* result.completion;
          if (exitCode !== 0)
            return yield* new WorktreeRecoveryError({
              kind: "setup",
              message:
                exitCode === null
                  ? "The setup terminal closed before setup finished. Retry the message to run setup again."
                  : `Workspace setup exited with code ${exitCode}. Check the setup terminal and retry the message.`,
            });
        }
      }
      yield* fs.remove(marker, { force: true });
    },
    Effect.mapError((cause) =>
      cause instanceof WorktreeRecoveryError
        ? cause
        : new WorktreeRecoveryError({
            kind: "setup",
            message: "Workspace setup failed. Check the setup terminal and retry the message.",
            cause,
          }),
    ),
  );

  const prepare = Effect.fn("restoreMissingWorktree.prepare")(function* (
    input: TurnWorkspace,
    worktreePath: string,
    task: TaskFolder | null,
  ) {
    const { thread, policy, manualCompaction } = input;
    const { branch, projectId } = thread;
    if (isNetworkPath(worktreePath)) return yield* protectedPath();
    const present = yield* fs.exists(worktreePath);
    if (path === undefined || config === undefined) {
      // Lightweight replay runtimes can use existing checkouts, but have no
      // configured storage in which to authorize a new one.
      if (!present && branch !== null) {
        const failure = manualCompaction ? missingForCompact() : protectedPath();
        return yield* failure;
      }
      return;
    }
    const verifyLocation = makeManagedPathCheck(fs, path);
    const projectForThread = Effect.gen(function* () {
      const project = yield* projects.getById(projectId);
      if (Option.isNone(project)) return yield* protectedPath();
      return project.value;
    });
    if (branch === null) {
      if (present) return;
      const project = yield* projectForThread;
      const root = path.resolve(config.baseDir, "scratch");
      if (path.dirname(worktreePath) !== path.resolve(project.workspaceRoot))
        return yield* protectedPath();
      yield* verifyLocation(worktreePath, [root], 1);
      yield* fs.makeDirectory(worktreePath, { recursive: true });
      return;
    }

    const checkoutPresent = (folder: string) => fs.exists(path.join(folder, ".git"));
    const primaryMissing =
      !present || (task?.projectIsWorktree !== false && !(yield* checkoutPresent(worktreePath)));
    const missing =
      primaryMissing ||
      (task !== null &&
        (yield* Effect.forEach(
          task.repositories,
          ({ worktreePath }) => checkoutPresent(worktreePath),
          { concurrency: 8 },
        )).includes(false));
    if (manualCompaction) {
      if (missing) return yield* missingForCompact();
      return;
    }
    const projectCommands =
      thread.runtimeMode === "full-access" &&
      thread.interactionMode === "default" &&
      policy.runtimeMode === "full-access" &&
      policy.interactionMode === "default" &&
      (policy.maxRuntimeMode === undefined || policy.maxRuntimeMode === "full-access");
    const markerDir = path.join(config.stateDir, "pending-worktree-setup");
    const key = createHash("sha256")
      .update(JSON.stringify([projectId, path.resolve(worktreePath), branch]))
      .digest("hex");
    const marker = path.join(markerDir, key);
    const pending = projectCommands && (yield* fs.exists(marker));
    if (!missing && !pending) return;
    const project = yield* projectForThread;

    if (task === null) {
      const locations =
        settings === undefined
          ? { worktreesDirectory: "", previousWorktreesDirectories: [] }
          : yield* settings.getSettings;
      yield* verifyLocation(
        worktreePath,
        managedWorktreesDirectories(locations, config.worktreesDir, path),
        2,
      );
      if (primaryMissing && present && (yield* fs.readDirectory(worktreePath)).length > 0) {
        return yield* new WorktreeRecoveryError({
          kind: "protected",
          message:
            "The worktree folder still contains files. Move them somewhere safe before retrying.",
        });
      }
    }
    // Record before checkout so a failed hook, Stop, or server restart cannot
    // leave a surviving checkout without its setup. Side chats share this marker.
    const runSetup = projectCommands && (primaryMissing || pending);
    if (runSetup && !pending) {
      yield* fs.makeDirectory(markerDir, { recursive: true });
      yield* fs.writeFileString(marker, "");
    }
    const restore = Effect.gen(function* () {
      if (task !== null && tasks !== undefined) {
        // The task service verifies its saved root and every repository's Git
        // registration. Revalidate before retrying pending setup as well.
        const restored = yield* tasks.restore(
          { projectId: task.projectId, threadId: task.threadId },
          projectCommands && missing,
        );
        if (restored?.projectPath !== worktreePath || !(yield* fs.exists(worktreePath)))
          return yield* protectedPath();
      } else if (missing) {
        yield* addCheckout(project.workspaceRoot, worktreePath, branch);
      }
    });
    yield* restore.pipe(
      Effect.onError(() => {
        if (!runSetup || pending) return Effect.void;
        const retained =
          task?.projectIsWorktree === false
            ? fs.exists(worktreePath)
            : checkoutPresent(worktreePath);
        return retained.pipe(
          Effect.flatMap((exists) => (exists ? Effect.void : fs.remove(marker, { force: true }))),
          Effect.ignore({ log: true }),
        );
      }),
    );
    if (task?.projectIsWorktree !== false && (primaryMissing || pending)) {
      if (!(yield* checkoutPresent(worktreePath))) return yield* protectedPath();
      const status = yield* git.branchStatus(worktreePath);
      if (!status.isRepo || status.refName !== branch) return yield* protectedPath();
      if (task === null) {
        const [original, recovered] = yield* Effect.all(
          [commonDirectory(project.workspaceRoot), commonDirectory(worktreePath)],
          { concurrency: 2 },
        );
        if (path.relative(original, recovered) !== "") return yield* protectedPath();
      }
    }
    return {
      refreshPolicy: missing && task !== null,
      pending: runSetup ? { project, marker } : undefined,
    };
  });

  return Effect.fn("restoreMissingWorktree.prepareTurnWorkspace")(
    function* (input: TurnWorkspace) {
      const { thread, policy } = input;
      const { worktreePath } = thread;
      const task =
        worktreePath !== null && thread.branch !== null && tasks !== undefined
          ? input.checkoutInfo?.task === undefined
            ? yield* tasks.findByPath(thread.projectId, worktreePath)
            : input.checkoutInfo.task
          : null;
      if (task !== null && task.projectPath !== worktreePath) return yield* protectedPath();
      const roots = [
        ...(policy.cwd ? [policy.cwd] : []),
        ...(worktreePath ? [worktreePath] : []),
        ...(policy.extraRoots ?? []),
        ...(input.checkoutInfo?.trackedRoots ?? []),
        ...(task?.repositories.map((repository) => repository.worktreePath) ?? []),
      ];
      // Held until the caller's turn-start scope closes. This includes any
      // missing tracked repositories the initial runtime policy could not see.
      yield* acquireTurnCheckoutLeases(
        roots.filter((root) => !isNetworkPath(root)),
        git,
      );
      if (worktreePath === null) return { refreshPolicy: false };
      const prepared = yield* withWorkspaceLease(
        path?.resolve(worktreePath) ?? worktreePath,
        prepare(input, worktreePath, task),
      );
      // Opening the setup terminal takes its own workspace lease.
      if (prepared?.pending !== undefined)
        yield* setup(thread.id, prepared.pending.project, worktreePath, prepared.pending.marker);
      return { refreshPolicy: prepared?.refreshPolicy ?? false };
    },
    Effect.mapError((cause) =>
      cause instanceof WorktreeRecoveryError
        ? cause
        : new WorktreeRecoveryError({
            kind: "restore",
            message:
              "Tabs couldn't restore this worktree. Check that its branch is available and retry the message.",
            cause,
          }),
    ),
  );
});
