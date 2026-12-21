import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as nodePath from "node:path";

import {
  TaskFolderError,
  WORKSPACE_FOLDERS_MAX,
  type ProjectId,
  type ProjectTrackedFolder,
  type TaskFolder,
  type TaskFolderRepository,
  type WorktreeSubmodules,
  type WorktreeLayoutCommandKind,
  type WorkspaceApproveLayoutCommandsInput,
  type WorkspaceLayoutCommandsResult,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { branchStartPoint } from "../git/branchRefs.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { GitVcsDriver, type CreateWorktreeProgress } from "../vcs/GitVcsDriver.ts";
import { VcsProcess } from "../vcs/VcsProcess.ts";
import { parseWorktrees, verifyWorktreeRemovalSafety } from "../workspaceMaintenance.ts";
import { resolveWorktreesDirectory } from "../worktreesDirectory.ts";
import {
  allocateTaskRoot,
  mirrorPlainProject,
  pathKey,
  prepareTaskDirectory,
  verifyTaskDirectoryContents,
  relativeWithin,
  removeTaskDirectory,
  requireVacantTaskDirectory,
  sharedAncestor,
} from "./TaskFolderLayout.ts";
import {
  TaskFolderStore,
  type PendingAddition,
  type TaskFolderCheckout,
  type TaskFolderKey,
  type TaskFolderRecord,
} from "./TaskFolderStore.ts";
import { listWorkspaceFolders, readWorkspaceWorktreeLayout } from "./WorkspaceFolders.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

interface TaskProject {
  readonly id: ProjectId;
  readonly workspaceRoot: string;
  readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder> | undefined;
}

export interface CreateTaskFolderInput {
  readonly project: TaskProject;
  readonly threadId: TaskFolderKey["threadId"];
  readonly repositoryPaths: ReadonlyArray<string>;
  readonly branch: string;
  readonly baseRef?: string | undefined;
  readonly projectStart?: { readonly refName: string; readonly baseRefName: string } | undefined;
  readonly worktreesDirectory?: string | undefined;
  readonly startFromOrigin?: boolean | undefined;
  readonly submodules?: WorktreeSubmodules | undefined;
  readonly projectProgress?: CreateWorktreeProgress | undefined;
  readonly projectCommands?: boolean | undefined;
}

export interface AddTaskFolderRepositoryInput {
  readonly project: TaskProject;
  readonly threadId: TaskFolderKey["threadId"];
  readonly repositoryPath: string;
  readonly startFromOrigin?: boolean | undefined;
}

export class TaskFolders extends Context.Service<
  TaskFolders,
  {
    readonly create: (input: CreateTaskFolderInput) => Effect.Effect<TaskFolder, TaskFolderError>;
    readonly addRepository: (
      input: AddTaskFolderRepositoryInput,
    ) => Effect.Effect<TaskFolder, TaskFolderError>;
    readonly find: (key: TaskFolderKey) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly findByPath: (
      projectId: ProjectId,
      projectPath: string,
    ) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly findByWorkspacePath: (
      projectPath: string,
    ) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly layoutCommands: (
      project: TaskProject,
    ) => Effect.Effect<WorkspaceLayoutCommandsResult, TaskFolderError>;
    readonly approveLayoutCommands: (
      project: TaskProject,
      approvals: WorkspaceApproveLayoutCommandsInput["approvals"],
    ) => Effect.Effect<WorkspaceLayoutCommandsResult, TaskFolderError>;
    readonly restore: (
      key: TaskFolderKey,
      projectCommands?: boolean,
    ) => Effect.Effect<TaskFolder | null, TaskFolderError>;
    readonly withRestoredFolder: <A, E>(
      key: TaskFolderKey,
      use: (folder: TaskFolder) => Effect.Effect<A, E>,
    ) => Effect.Effect<A, E | TaskFolderError>;
    readonly remove: (
      input: TaskFolderKey & {
        readonly forget?: boolean;
        readonly discard?: boolean;
        readonly expectedWorktreePaths?: readonly string[];
        readonly projectCommands?: boolean;
      },
    ) => Effect.Effect<boolean, TaskFolderError>;
  }
>()("tabs/workspace/TaskFolders") {}

type Operation = TaskFolderError["operation"];
const failure = (operation: Operation, detail: string) =>
  new TaskFolderError({ operation, detail });
const fsEffect = <A>(operation: Operation, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => failure(operation, error instanceof Error ? error.message : String(error)),
  });
const gitFailure = (operation: Operation, detail: string) =>
  Effect.mapError(() => failure(operation, detail));
const threadLease = <A, E>(key: TaskFolderKey, effect: Effect.Effect<A, E>) =>
  withWorkspaceLease(`task-folder:${key.threadId}`, effect);
const layoutKinds = ["create", "remove"] as const;
const layoutHash = (command: string) => createHash("sha256").update(command).digest("hex");
const layoutLease = <A, E>(projectRoot: string, effect: Effect.Effect<A, E>) =>
  withWorkspaceLease(`task-layout:${pathKey(projectRoot)}`, effect);
const toRepository = ({
  name,
  repositoryPath,
  worktreePath,
  baseRef,
}: TaskFolderCheckout): TaskFolderRepository => ({ name, repositoryPath, worktreePath, baseRef });

const make = Effect.gen(function* () {
  const store = yield* TaskFolderStore;
  const git = yield* GitWorkflowService;
  const driver = yield* GitVcsDriver;
  const processes = yield* VcsProcess;
  const { worktreesDir } = yield* ServerConfig;
  const effectPath = yield* Path.Path;

  const layoutCommandsAt = Effect.fn("TaskFolders.layoutCommandsAt")(function* (
    projectId: ProjectId,
    projectRoot: string,
    operation: Operation,
  ) {
    const layout = yield* fsEffect(operation, () => readWorkspaceWorktreeLayout(projectRoot));
    if (layout === null) return { commands: [] };
    const approved = yield* store.layoutApprovalHashes({ projectId, projectRoot });
    return {
      commands: layoutKinds.flatMap((kind) => {
        const command = layout[kind];
        if (command === undefined) return [];
        return [{ kind, command, approved: approved.get(kind) === layoutHash(command) }];
      }),
    };
  });

  const layoutCommands: TaskFolders["Service"]["layoutCommands"] = Effect.fn(
    "TaskFolders.layoutCommands",
  )(function* (project) {
    const projectRoot = yield* fsEffect("read", () => fs.realpath(project.workspaceRoot));
    return yield* layoutCommandsAt(project.id, projectRoot, "read");
  });

  const approveLayoutCommands: TaskFolders["Service"]["approveLayoutCommands"] = (
    project,
    approvals,
  ) =>
    fsEffect("approve", () => fs.realpath(project.workspaceRoot)).pipe(
      Effect.flatMap((projectRoot) =>
        layoutLease(
          projectRoot,
          Effect.gen(function* () {
            const layout = yield* fsEffect("approve", () =>
              readWorkspaceWorktreeLayout(projectRoot),
            );
            const seen = new Set<WorktreeLayoutCommandKind>();
            for (const { kind, command } of approvals) {
              if (seen.has(kind) || (command !== null && layout?.[kind] !== command)) {
                return yield* failure(
                  "approve",
                  "The worktree layout commands changed. Review the current commands and try again.",
                );
              }
              seen.add(kind);
            }
            yield* store.setLayoutApprovalHashes(
              { projectId: project.id, projectRoot },
              approvals.map(({ kind, command }) => ({
                kind,
                hash: command === null ? null : layoutHash(command),
              })),
            );
            return yield* layoutCommandsAt(project.id, projectRoot, "approve");
          }),
        ),
      ),
    );

  const runLayoutCommand = (
    record: TaskFolderRecord,
    kind: WorktreeLayoutCommandKind,
    operation: "create" | "restore" | "remove",
    permitted: boolean,
    beforeRun: Effect.Effect<void, TaskFolderError> = Effect.void,
  ) => {
    const { folder } = record;
    return layoutLease(
      folder.projectRoot,
      Effect.gen(function* () {
        const { projectRoot, root, projectPath, projectId, branch } = folder;
        if (
          pathKey(yield* fsEffect(operation, () => fs.realpath(projectRoot))) !==
          pathKey(projectRoot)
        ) {
          return yield* failure(operation, "The registered project folder has moved.");
        }
        const initialLayout = yield* fsEffect(operation, () =>
          readWorkspaceWorktreeLayout(projectRoot),
        );
        if (initialLayout?.[kind] === undefined) return false;
        yield* beforeRun;
        const layout = yield* fsEffect(operation, () => readWorkspaceWorktreeLayout(projectRoot));
        const command = layout?.[kind];
        if (command === undefined) return false;
        const refused = (detail: string) =>
          operation === "create"
            ? Effect.fail(failure(operation, detail))
            : Effect.logInfo(detail, { threadId: folder.threadId }).pipe(Effect.as(false));
        if (!permitted) {
          return yield* refused(
            "This connection cannot run the project's worktree layout command. Use a connection that can operate the terminal.",
          );
        }
        const approved = yield* store.layoutApprovalHashes({ projectId, projectRoot });
        if (approved.get(kind) !== layoutHash(command)) {
          return yield* refused(
            "Review and approve the current worktree layout command in the project's settings.",
          );
        }
        const parent =
          pathKey(root) === pathKey(projectPath) ? root : nodePath.dirname(projectPath);
        if (
          !(yield* fsEffect(operation, () =>
            prepareTaskDirectory(root, kind === "create" ? parent : root, kind === "create"),
          ))
        ) {
          return false;
        }
        if (kind === "create") yield* store.setLayoutStarted(folder);
        const onWindows = process.platform === "win32";
        const commandEnv = {
          GIT_DIR: undefined,
          GIT_COMMON_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
          GIT_OBJECT_DIRECTORY: undefined,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
          T3_PROJECT_ROOT: projectRoot,
          T3_WORKTREE_ROOT: root,
          T3_WORKTREE_PROJECT_PATH: projectPath,
          T3_WORKTREE_BRANCH: branch,
          T3_WORKTREE_BASE: record.requestedBase ?? folder.baseRef ?? "",
          T3_WORKTREE_REPOSITORIES: folder.repositories
            .map(({ repositoryPath }) => repositoryPath)
            .join("\n"),
        };
        const result = yield* processes
          .run({
            operation: `TaskFolders.layout.${kind}`,
            command: onWindows
              ? nodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe")
              : "/bin/sh",
            args: onWindows ? ["/d", "/s", "/c", command] : ["-c", command],
            cwd: projectRoot,
            env: commandEnv,
            timeoutMs: 10 * 60_000,
            maxOutputBytes: 32 * 1024,
            allowNonZeroExit: true,
          })
          .pipe(
            Effect.mapError((error) =>
              failure(
                operation,
                `The project's worktree layout ${kind} command failed. ${error.message}`,
              ),
            ),
          );
        if (result.exitCode !== 0) {
          return yield* failure(
            operation,
            `The project's worktree layout ${kind} command exited with status ${result.exitCode}.`,
          );
        }
        return true;
      }),
    );
  };

  const runGit = (
    operation: Operation,
    cwd: string,
    args: ReadonlyArray<string>,
    detail: string,
    allowNonZeroExit = false,
  ) =>
    driver
      .execute({ operation: `TaskFolders.${operation}`, cwd, args, allowNonZeroExit })
      .pipe(gitFailure(operation, detail));

  const repositoryIdentity = Effect.fn("TaskFolders.repositoryIdentity")(function* (
    operation: Operation,
    cwd: string,
  ) {
    const result = yield* runGit(
      operation,
      cwd,
      [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--git-common-dir",
        "--show-superproject-working-tree",
      ],
      `Could not identify the Git repository at ${cwd}.`,
    );
    const [top, common, superproject] = result.stdout.trimEnd().split(/\r?\n/);
    if (
      top === undefined ||
      common === undefined ||
      superproject ||
      pathKey(top) !== pathKey(cwd)
    ) {
      return yield* failure(
        operation,
        `Only independent Git repository roots can be checked out: ${cwd}.`,
      );
    }
    return yield* fsEffect(operation, () => fs.realpath(common));
  });

  const resolveCommit = Effect.fn("TaskFolders.resolveCommit")(function* (
    operation: Operation,
    cwd: string,
    ref: string,
  ) {
    const startPoint = yield* branchStartPoint(cwd, ref, (root, name) =>
      runGit(
        operation,
        root,
        ["show-ref", "--verify", "--quiet", `refs/heads/${name}`],
        `Could not identify branch ${name} in ${root}.`,
        true,
      ).pipe(Effect.map((result) => result.exitCode === 0)),
    );
    const result = yield* runGit(
      operation,
      cwd,
      ["rev-parse", "--verify", "--end-of-options", `${startPoint}^{commit}`],
      `Could not resolve ${ref} in ${cwd}.`,
      true,
    );
    return result.exitCode === 0 ? result.stdout.trim() : null;
  });

  const checkoutStart = Effect.fn("TaskFolders.checkoutStart")(function* (
    operation: Operation,
    cwd: string,
    isProject: boolean,
    input: Pick<CreateTaskFolderInput, "baseRef" | "projectStart" | "startFromOrigin">,
  ) {
    const preferred = isProject
      ? (input.projectStart?.refName ?? input.baseRef ?? "HEAD")
      : input.baseRef;
    let baseRef = preferred || "HEAD";
    let commit = preferred ? yield* resolveCommit(operation, cwd, preferred) : null;
    if (!isProject && commit === null && preferred?.startsWith("refs/remotes/")) {
      baseRef = preferred.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/");
      commit = yield* resolveCommit(operation, cwd, baseRef);
    }
    if (!isProject && (commit === null || preferred === "HEAD")) {
      const defaultBranch = yield* driver
        .resolveDefaultBranchName(cwd, "origin")
        .pipe(gitFailure(operation, `Could not read the default branch of ${cwd}.`));
      const currentBranch = yield* runGit(
        operation,
        cwd,
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        `Could not read the current branch of ${cwd}.`,
        true,
      );
      baseRef =
        defaultBranch ?? (currentBranch.exitCode === 0 ? currentBranch.stdout.trim() : "HEAD");
      commit = yield* resolveCommit(operation, cwd, baseRef);
      if (commit === null && defaultBranch !== null) {
        baseRef = `refs/remotes/origin/${defaultBranch}`;
        commit = yield* resolveCommit(operation, cwd, baseRef);
      }
      if (commit === null) {
        baseRef = "HEAD";
        commit = yield* resolveCommit(operation, cwd, baseRef);
      }
    }
    if (commit === null) {
      return yield* failure(operation, `Git base ${baseRef} has no commit in ${cwd}.`);
    }
    if (input.startFromOrigin && !(isProject && input.projectStart)) {
      const remote = yield* git
        .remoteExists({ cwd, remoteName: "origin" })
        .pipe(gitFailure(operation, `Could not read the origin remote of ${cwd}.`));
      let branch = baseRef.replace(/^(?:refs\/heads\/|refs\/remotes\/origin\/|origin\/)/, "");
      if (remote && branch === "HEAD") {
        const currentBranch = yield* runGit(
          operation,
          cwd,
          ["symbolic-ref", "--quiet", "--short", "HEAD"],
          `Could not read the current branch of ${cwd}.`,
          true,
        );
        branch = currentBranch.exitCode === 0 ? currentBranch.stdout.trim() : "";
      }
      if (remote && branch) {
        yield* git
          .fetchRemote({ cwd, remoteName: "origin", refName: branch })
          .pipe(gitFailure(operation, `Could not fetch origin/${branch} in ${cwd}.`));
        const remoteRef = `refs/remotes/origin/${branch}`;
        const remoteCommit = yield* resolveCommit(operation, cwd, remoteRef);
        if (remoteCommit !== null) {
          commit = remoteCommit;
          baseRef = remoteRef;
        }
      }
    }
    return {
      startCommit: commit,
      baseRef: (isProject && input.projectStart?.baseRefName) || baseRef,
    };
  });

  const selectRepositories = Effect.fn("TaskFolders.selectRepositories")(function* (
    operation: Operation,
    project: TaskProject,
    repositoryPaths: ReadonlyArray<string>,
  ) {
    if (repositoryPaths.some((candidate) => !nodePath.isAbsolute(candidate))) {
      return yield* failure(
        operation,
        "Selected repositories must use their registered absolute paths.",
      );
    }
    const projectRoot = yield* fsEffect(operation, () => fs.realpath(project.workspaceRoot));
    const { folders, projectIsRepository } = yield* listWorkspaceFolders(
      project.workspaceRoot,
      project.trackedFolders,
    ).pipe(gitFailure(operation, "Could not read the project's repositories."));
    const available = new Map(folders.map((folder) => [pathKey(folder.path), folder]));
    const configured = new Map<string, ProjectTrackedFolder>();
    for (const key of new Set(repositoryPaths.map(pathKey))) {
      const folder = available.get(key);
      if (folder?.state !== "git" || folder.worktreeEligible === false) {
        return yield* failure(
          operation,
          `The selected path is not an available project Git repository: ${key}.`,
        );
      }
      const canonical = yield* fsEffect(operation, () => fs.realpath(folder.path));
      if (
        (folder.discovered
          ? relativeWithin(projectRoot, canonical) === null
          : pathKey(canonical) !== key) ||
        pathKey(canonical) === pathKey(projectRoot)
      ) {
        return yield* failure(operation, `The registered location of ${folder.name} has changed.`);
      }
      configured.set(pathKey(canonical), { name: folder.name, path: canonical });
    }
    return { projectRoot, projectIsRepository, configured: [...configured.values()] };
  });

  const plan = Effect.fn("TaskFolders.plan")(function* (input: CreateTaskFolderInput) {
    if (input.repositoryPaths.length > WORKSPACE_FOLDERS_MAX) {
      return yield* failure("plan", `Select between 1 and ${WORKSPACE_FOLDERS_MAX} repositories.`);
    }
    const { projectRoot, projectIsRepository, configured } = yield* selectRepositories(
      "plan",
      input.project,
      input.repositoryPaths,
    );
    const anchor = sharedAncestor(
      projectRoot,
      configured.map((folder) => folder.path),
    );
    if (anchor === null) {
      return yield* failure(
        "plan",
        "The selected repositories do not share a drive with the project.",
      );
    }
    const candidates = [
      ...(projectIsRepository ? [{ name: nodePath.basename(projectRoot), path: projectRoot }] : []),
      ...configured,
    ];
    const first = candidates[0];
    if (!first)
      return yield* failure("plan", "Select at least one Git repository for the task folder.");
    const validatedBranch = yield* runGit(
      "plan",
      first.path,
      ["check-ref-format", "--branch", input.branch],
      "Enter a valid Git branch name for the task folder.",
      true,
    );
    if (validatedBranch.exitCode !== 0 || validatedBranch.stdout.trim() !== input.branch) {
      return yield* failure("plan", "Enter a valid Git branch name for the task folder.");
    }
    const repos = yield* Effect.forEach(
      candidates,
      (candidate) =>
        Effect.gen(function* () {
          const cwd = candidate.path;
          const commonGitDirectory = yield* repositoryIdentity("plan", cwd);
          const isProject = cwd === projectRoot;
          const start = yield* checkoutStart("plan", cwd, isProject, input);
          const names = yield* git
            .listLocalBranchNames(cwd)
            .pipe(gitFailure("plan", `Could not read branch names in ${cwd}.`));
          return { ...candidate, ...start, commonGitDirectory, names };
        }),
      { concurrency: 4 },
    );
    if (new Set(repos.map((repo) => pathKey(repo.commonGitDirectory))).size !== repos.length) {
      return yield* failure("plan", "Select only one checkout of each Git repository.");
    }
    const names = repos.flatMap((repo) => repo.names);
    const branch = Array.from({ length: 50 }, (_, i) =>
      i === 0 ? input.branch : `${input.branch}-${i + 1}`,
    ).find(
      (candidate) =>
        !names.some(
          (name) =>
            name === candidate ||
            name.startsWith(candidate + "/") ||
            candidate.startsWith(name + "/"),
        ),
    );
    if (branch === undefined) {
      return yield* failure(
        "plan",
        `No branch based on ${input.branch} is available across the selected repositories.`,
      );
    }
    const directory = resolveWorktreesDirectory(
      input.worktreesDirectory ?? "",
      worktreesDir,
      effectPath,
    );
    if (directory === null)
      return yield* failure("plan", "Choose an absolute local worktree storage folder.");
    const root = yield* fsEffect("plan", () => allocateTaskRoot(directory));
    const projectPath = nodePath.join(root, nodePath.relative(anchor, projectRoot));
    const checkouts = repos
      .map(
        ({ path, name, commonGitDirectory, startCommit, baseRef }): TaskFolderCheckout => ({
          name,
          repositoryPath: path,
          worktreePath: nodePath.join(root, nodePath.relative(anchor, path)),
          commonGitDirectory,
          startCommit,
          baseRef,
        }),
      )
      .sort((left, right) => left.worktreePath.length - right.worktreePath.length);
    const primary = checkouts.find((checkout) => checkout.worktreePath === projectPath);
    const folder: TaskFolder = {
      root,
      anchor,
      projectId: input.project.id,
      threadId: input.threadId,
      projectRoot,
      projectPath,
      branch,
      projectIsWorktree: projectIsRepository === true,
      ...(primary ? { baseRef: primary.baseRef } : {}),
      repositories: checkouts
        .filter((checkout) => checkout.worktreePath !== projectPath)
        .map(toRepository),
    };
    return {
      folder,
      checkouts,
      requestedBranch: input.branch,
      requestedBase: input.baseRef ?? null,
      requestedPaths: [...new Set(input.repositoryPaths.map(pathKey))],
    } satisfies TaskFolderRecord;
  });

  const registration = Effect.fn("TaskFolders.registration")(function* (
    operation: Operation,
    checkout: TaskFolderCheckout,
  ) {
    const cwd = checkout.repositoryPath;
    const canonical = yield* fsEffect(operation, () => fs.realpath(cwd));
    if (
      pathKey(canonical) !== pathKey(cwd) ||
      pathKey(yield* repositoryIdentity(operation, cwd)) !== pathKey(checkout.commonGitDirectory)
    ) {
      return yield* failure(operation, `The checkout source has changed: ${cwd}.`);
    }
    const result = yield* runGit(
      operation,
      cwd,
      ["worktree", "list", "--porcelain", "-z"],
      `Could not verify Git worktree registration for ${checkout.name}.`,
    );
    if (result.stdoutTruncated)
      return yield* failure(operation, "Git worktree inventory was too large.");
    return parseWorktrees(result.stdout).find(
      (entry) => pathKey(entry.path) === pathKey(checkout.worktreePath),
    );
  });

  const ensureCheckout = Effect.fn("TaskFolders.ensureCheckout")(function* (
    record: TaskFolderRecord,
    checkout: TaskFolderCheckout,
    options?: CreateTaskFolderInput,
  ) {
    const operation = options ? "create" : "restore";
    const { root, branch, projectPath } = record.folder;
    const target = checkout.worktreePath;
    const exists = yield* fsEffect(operation, () => prepareTaskDirectory(root, target, false));
    const registered = yield* registration(operation, checkout);
    if (registered?.main || (registered && options && registered.branch !== branch)) {
      return yield* failure(operation, `Unexpected checkout registered at ${target}.`);
    }
    if (registered && exists && !registered.prunable) {
      const common = yield* repositoryIdentity(operation, target);
      if (pathKey(common) !== pathKey(checkout.commonGitDirectory)) {
        return yield* failure(operation, `The worktree at ${target} has been replaced.`);
      }
      return;
    }
    if (registered && !exists) {
      yield* fsEffect(operation, () => verifyWorktreeRemovalSafety(checkout.repositoryPath));
      yield* runGit(
        operation,
        checkout.repositoryPath,
        ["worktree", "remove", "--force", "--", target],
        `Could not remove stale checkout registration at ${target}.`,
      );
    }
    const ownedBranch = yield* resolveCommit(
      operation,
      checkout.repositoryPath,
      `refs/heads/${branch}`,
    );
    if (
      options ? ownedBranch !== null && ownedBranch !== checkout.startCommit : ownedBranch === null
    ) {
      return yield* failure(
        operation,
        options
          ? `Branch ${branch} was created outside the task folder.`
          : `Branch ${branch} is missing in ${checkout.name}.`,
      );
    }
    const parent = pathKey(root) === pathKey(target) ? root : nodePath.dirname(target);
    yield* fsEffect(operation, () => prepareTaskDirectory(root, parent, true));
    yield* git
      .createWorktree(
        {
          cwd: checkout.repositoryPath,
          path: target,
          refName: ownedBranch === null ? checkout.startCommit : branch,
          ...(ownedBranch === null ? { newRefName: branch, baseRefName: checkout.baseRef } : {}),
        },
        {
          submodules: options?.submodules ?? "none",
          ...(target === projectPath && options?.projectProgress
            ? { progress: options.projectProgress }
            : {}),
        },
      )
      .pipe(gitFailure(operation, `Could not check out ${checkout.name} at ${target}.`));
  });

  const removeCheckout = Effect.fn("TaskFolders.removeCheckout")(function* (
    record: TaskFolderRecord,
    checkout: TaskFolderCheckout,
    discard: boolean,
  ) {
    const { root, branch } = record.folder;
    const target = checkout.worktreePath;
    const registered = yield* registration("remove", checkout);
    if (registered === undefined) return false;
    const exists = yield* fsEffect("remove", () => prepareTaskDirectory(root, target, false));
    if (registered.main || registered.locked) {
      return yield* failure("remove", `Git worktree at ${target} is protected.`);
    }
    if (exists) {
      const common = yield* repositoryIdentity("remove", target);
      if (pathKey(common) !== pathKey(checkout.commonGitDirectory)) {
        return yield* failure("remove", `The worktree at ${target} has been replaced.`);
      }
      const ignored = yield* runGit(
        "remove",
        target,
        ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
        `Could not inspect ignored files in ${checkout.name}.`,
      );
      if (ignored.stdout !== "" || ignored.stdoutTruncated) {
        return yield* failure("remove", `The worktree ${checkout.name} contains ignored files.`);
      }
    }
    yield* fsEffect("remove", () => verifyWorktreeRemovalSafety(checkout.repositoryPath));
    if (exists) {
      yield* git
        .removeWorktree({ cwd: checkout.repositoryPath, path: target, force: false })
        .pipe(
          gitFailure(
            "remove",
            `Could not remove ${checkout.name}. Its worktree may contain uncommitted files.`,
          ),
        );
    } else {
      yield* runGit(
        "remove",
        checkout.repositoryPath,
        ["worktree", "remove", "--force", "--", target],
        `Could not remove stale checkout registration at ${target}.`,
      );
    }
    if (discard && registered.branch === branch && registered.head === checkout.startCommit) {
      yield* runGit(
        "remove",
        checkout.repositoryPath,
        ["update-ref", "-d", `refs/heads/${branch}`, checkout.startCommit],
        `Could not remove the unused task branch in ${checkout.name}.`,
      );
    }
    return true;
  });

  const additionOperation = "add-repository";

  const publishAddition = Effect.fn("TaskFolders.publishAddition")(function* (
    record: TaskFolderRecord,
    addition: PendingAddition,
  ) {
    const { pendingAddition: _, ...saved } = record;
    const updated = {
      ...saved,
      checkouts: [...saved.checkouts, addition.checkout].sort(
        (left, right) => left.worktreePath.length - right.worktreePath.length,
      ),
      folder: {
        ...saved.folder,
        repositories: [...saved.folder.repositories, toRepository(addition.checkout)],
      },
    };
    yield* store.saveAddition(updated, addition.id);
    return updated;
  });

  const inspectAddition = Effect.fn("TaskFolders.inspectAddition")(function* (
    record: TaskFolderRecord,
    addition: PendingAddition,
  ) {
    const { checkout } = addition;
    const target = checkout.worktreePath;
    const registered = yield* registration(additionOperation, checkout);
    if (registered === undefined) return "missing" as const;
    if (registered.main || registered.branch !== record.folder.branch) {
      return yield* failure(additionOperation, `Unexpected checkout registered at ${target}.`);
    }
    if (
      !(yield* fsEffect(additionOperation, () =>
        prepareTaskDirectory(record.folder.root, target, false),
      ))
    ) {
      return "stale" as const;
    }
    const common = yield* repositoryIdentity(additionOperation, target);
    if (pathKey(common) !== pathKey(checkout.commonGitDirectory) || registered.prunable) {
      return yield* failure(additionOperation, `The worktree at ${target} has been replaced.`);
    }
    return "ready" as const;
  });

  const rollBackAddition = Effect.fn("TaskFolders.rollBackAddition")(function* (
    record: TaskFolderRecord,
    addition: PendingAddition,
    status: "missing" | "stale" | "ready",
  ) {
    if (status !== "missing") {
      yield* removeCheckout(record, addition.checkout, !addition.existingBranch);
    }
    const { pendingAddition: _, ...saved } = record;
    yield* store.saveAddition(saved, addition.id);
    return saved;
  });

  // A restart can leave a reservation after Git has created the checkout or before it started.
  const recoverAddition = Effect.fn("TaskFolders.recoverAddition")(function* (
    record: TaskFolderRecord,
    options?: { readonly publishOnly: boolean },
  ) {
    const addition = record.pendingAddition;
    if (addition === undefined) return record;
    const status = yield* inspectAddition(record, addition);
    if (status === "ready") return yield* publishAddition(record, addition);
    if (options?.publishOnly) return record;
    return yield* rollBackAddition(record, addition, status);
  });

  const addRepository: TaskFolders["Service"]["addRepository"] = (input) => {
    const key = { projectId: input.project.id, threadId: input.threadId };
    return threadLease(
      key,
      Effect.gen(function* () {
        const existing = yield* store.get(key);
        if (existing?.state !== "ready") {
          return yield* failure(additionOperation, "This thread has no active task folder.");
        }
        const { projectRoot, configured } = yield* selectRepositories(
          additionOperation,
          input.project,
          [input.repositoryPath],
        );
        if (pathKey(projectRoot) !== pathKey(existing.record.folder.projectRoot)) {
          return yield* failure(additionOperation, "The registered project folder has moved.");
        }
        const record = yield* recoverAddition(existing.record);
        const { folder } = record;
        const repository = configured[0]!;
        if (
          folder.repositories.some(
            (entry) => pathKey(entry.repositoryPath) === pathKey(repository.path),
          )
        ) {
          return folder;
        }
        if (folder.repositories.length >= WORKSPACE_FOLDERS_MAX) {
          return yield* failure(
            additionOperation,
            `A task folder can include at most ${WORKSPACE_FOLDERS_MAX} repositories.`,
          );
        }
        const relative = relativeWithin(folder.anchor, repository.path);
        if (relative === null || relative === "") {
          return yield* failure(
            additionOperation,
            `${repository.name} is outside this task folder's layout. Start a new task folder to include it.`,
          );
        }
        const target = nodePath.join(folder.root, relative);
        if (
          [folder.projectPath, ...record.checkouts.map(({ worktreePath }) => worktreePath)].some(
            (path) => relativeWithin(target, path) !== null,
          )
        ) {
          return yield* failure(
            additionOperation,
            `${repository.name} overlaps an existing checkout.`,
          );
        }
        if (
          !(yield* fsEffect(additionOperation, () =>
            prepareTaskDirectory(folder.root, folder.projectPath, false),
          ))
        ) {
          return yield* failure(
            additionOperation,
            "Restore the task folder before adding a repository.",
          );
        }
        yield* fsEffect(additionOperation, () => requireVacantTaskDirectory(folder.root, target));
        const commonGitDirectory = yield* repositoryIdentity(additionOperation, repository.path);
        if (
          record.checkouts.some(
            (checkout) => pathKey(checkout.commonGitDirectory) === pathKey(commonGitDirectory),
          )
        ) {
          return yield* failure(
            additionOperation,
            `${repository.name} already has a checkout in this task folder.`,
          );
        }
        const branchCommit = yield* resolveCommit(
          additionOperation,
          repository.path,
          `refs/heads/${folder.branch}`,
        );
        const { baseRef, startCommit } = yield* checkoutStart(
          additionOperation,
          repository.path,
          false,
          {
            baseRef: record.requestedBase ?? undefined,
            startFromOrigin: branchCommit === null && input.startFromOrigin === true,
          },
        );
        const checkout = {
          name: repository.name,
          repositoryPath: repository.path,
          worktreePath: target,
          commonGitDirectory,
          startCommit: branchCommit ?? startCommit,
          baseRef,
        } satisfies TaskFolderCheckout;
        if ((yield* registration(additionOperation, checkout)) !== undefined) {
          return yield* failure(
            additionOperation,
            `A Git worktree is already registered at ${target}.`,
          );
        }
        const addition: PendingAddition = {
          id: randomUUID(),
          checkout,
          existingBranch: branchCommit !== null,
        };
        return yield* Effect.uninterruptible(
          Effect.gen(function* () {
            yield* store.saveAddition({ ...record, pendingAddition: addition }, null);
            return yield* Effect.gen(function* () {
              yield* fsEffect(additionOperation, async () => {
                await prepareTaskDirectory(folder.root, nodePath.dirname(target), true);
                await requireVacantTaskDirectory(folder.root, target);
              });
              yield* git
                .createWorktree(
                  {
                    cwd: repository.path,
                    path: target,
                    refName: addition.existingBranch ? folder.branch : checkout.startCommit,
                    ...(!addition.existingBranch
                      ? { newRefName: folder.branch, baseRefName: baseRef }
                      : {}),
                  },
                  { submodules: "none" },
                )
                .pipe(
                  gitFailure(
                    additionOperation,
                    `Could not check out ${repository.name} on ${folder.branch} at ${target}.`,
                  ),
                );
              if ((yield* inspectAddition(record, addition)) !== "ready") {
                return yield* failure(
                  additionOperation,
                  `Could not verify the checkout of ${repository.name} at ${target}.`,
                );
              }
              const updated = yield* publishAddition(record, addition);
              return updated.folder;
            }).pipe(
              Effect.onError(() =>
                inspectAddition(record, addition).pipe(
                  Effect.flatMap((status) => rollBackAddition(record, addition, status)),
                  Effect.catch((error) =>
                    Effect.logWarning("Task folder repository recovery requires attention", {
                      error,
                      threadId: key.threadId,
                    }),
                  ),
                ),
              ),
            );
          }),
        );
      }),
    );
  };

  const layOut = Effect.fn("TaskFolders.layOut")(function* (
    record: TaskFolderRecord,
    options?: CreateTaskFolderInput,
    projectCommands = false,
  ) {
    const operation = options ? "create" : "restore";
    let usedLayout = false;
    if (options || (projectCommands && record.layoutManaged)) {
      const paths = new Set([
        record.folder.projectPath,
        ...record.checkouts.map(({ worktreePath }) => worktreePath),
      ]);
      const present = yield* Effect.forEach([...paths], (target) =>
        fsEffect(operation, () => prepareTaskDirectory(record.folder.root, target, false)),
      );
      if (options || present.includes(false)) {
        const run = runLayoutCommand(record, "create", operation, projectCommands);
        usedLayout = yield* options
          ? run
          : run.pipe(
              Effect.catch((error) =>
                Effect.logWarning("Restoring task folder with ordinary worktrees", { error }).pipe(
                  Effect.as(false),
                ),
              ),
            );
      }
    }
    for (const checkout of record.checkouts) yield* ensureCheckout(record, checkout, options);
    if (!record.folder.projectIsWorktree) {
      if (usedLayout) {
        if (
          !(yield* fsEffect(operation, () =>
            prepareTaskDirectory(record.folder.root, record.folder.projectPath, false),
          ))
        ) {
          return yield* failure(
            operation,
            "The worktree layout command did not create the task project folder.",
          );
        }
      } else if (
        !record.layoutStarted ||
        !(yield* fsEffect(operation, () =>
          prepareTaskDirectory(record.folder.root, record.folder.projectPath, false),
        ))
      ) {
        yield* fsEffect(operation, () => mirrorPlainProject(record.folder));
      }
    }
    yield* store.setState(record.folder, "ready");
    return record.folder;
  });

  const takeDown = Effect.fn("TaskFolders.takeDown")(function* (
    record: TaskFolderRecord,
    discard: boolean,
    projectCommands: boolean,
  ) {
    if (record.layoutStarted && projectCommands) {
      const validateClean = Effect.gen(function* () {
        for (const checkout of record.checkouts) {
          const target = checkout.worktreePath;
          if (
            !(yield* fsEffect("remove", () =>
              prepareTaskDirectory(record.folder.root, target, false),
            ))
          )
            continue;
          const registered = yield* registration("remove", checkout);
          if (
            !registered ||
            registered.main ||
            registered.prunable ||
            registered.locked ||
            registered.branch !== record.folder.branch ||
            pathKey(yield* repositoryIdentity("remove", target)) !==
              pathKey(checkout.commonGitDirectory)
          )
            return yield* failure("remove", `The worktree at ${target} has changed.`);
          const nested = record.checkouts.flatMap(({ worktreePath }) => {
            const relative = relativeWithin(target, worktreePath);
            return relative ? [`:(exclude,literal)${relative.split(nodePath.sep).join("/")}`] : [];
          });
          const evidence = yield* runGit(
            "remove",
            target,
            [
              "status",
              "--porcelain=v1",
              "-z",
              "--untracked-files=all",
              "--ignored",
              "--",
              ".",
              ...nested,
            ],
            `Could not inspect ${checkout.name} before running the layout command.`,
          );
          if (evidence.stdout !== "" || evidence.stdoutTruncated) {
            return yield* failure(
              "remove",
              `The worktree ${checkout.name} contains local or ignored files.`,
            );
          }
        }
      });
      const run = runLayoutCommand(
        record,
        "remove",
        "remove",
        true,
        discard ? Effect.void : validateClean,
      );
      yield* discard
        ? run.pipe(
            Effect.catch((error) =>
              Effect.logWarning("Task folder layout rollback requires attention", { error }),
            ),
          )
        : run;
    }
    const removed: TaskFolderCheckout[] = [];
    const takeDownFolder = Effect.gen(function* () {
      for (const checkout of record.checkouts.toReversed()) {
        if (yield* removeCheckout(record, checkout, discard)) removed.push(checkout);
      }
      yield* fsEffect("remove", () => removeTaskDirectory(record.folder));
    });
    yield* takeDownFolder.pipe(
      Effect.onError(() => {
        if (discard || removed.length === 0) return Effect.void;
        return Effect.gen(function* () {
          for (const checkout of removed.toReversed()) yield* ensureCheckout(record, checkout);
          if (!record.folder.projectIsWorktree) {
            yield* fsEffect("restore", () => mirrorPlainProject(record.folder));
          }
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Task folder removal recovery requires attention", {
              error,
              threadId: record.folder.threadId,
            }),
          ),
        );
      }),
    );
  });

  const restoreSavedFolder = Effect.fn("TaskFolders.restoreSavedFolder")(function* (
    key: TaskFolderKey,
    projectCommands = false,
  ) {
    const existing = yield* store.get(key);
    if (existing === null) return null;
    if (existing.state === "creating") {
      return yield* failure(
        "restore",
        "The previous task folder creation must finish before restore.",
      );
    }
    const record = yield* recoverAddition(existing.record);
    return yield* layOut(record, undefined, projectCommands);
  });

  const restore: TaskFolders["Service"]["restore"] = (key, projectCommands) =>
    threadLease(key, restoreSavedFolder(key, projectCommands));

  const withRestoredFolder: TaskFolders["Service"]["withRestoredFolder"] = (key, use) =>
    threadLease(
      key,
      Effect.gen(function* () {
        const folder = yield* restoreSavedFolder(key);
        if (folder === null) {
          return yield* failure("restore", "The thread does not have a restorable task folder.");
        }
        return yield* use(folder);
      }),
    );

  const create: TaskFolders["Service"]["create"] = (input) => {
    const key = { projectId: input.project.id, threadId: input.threadId };
    return threadLease(
      key,
      Effect.gen(function* () {
        const existing = yield* store.get(key);
        const record = existing?.record ?? (yield* plan(input));
        if (existing !== null) {
          const wantedPaths = new Set(input.repositoryPaths.map(pathKey));
          if (
            record.requestedBranch !== input.branch ||
            record.requestedBase !== (input.baseRef ?? null) ||
            record.requestedPaths.length !== wantedPaths.size ||
            !record.requestedPaths.every((repository) => wantedPaths.has(repository))
          ) {
            return yield* failure("create", "This thread already has a different task folder.");
          }
          if (existing.state === "ready") return (yield* recoverAddition(record)).folder;
          if (existing.state === "removed")
            return yield* layOut(record, undefined, input.projectCommands);
        } else if (!(yield* store.reserve(record))) {
          return yield* failure("create", "A task folder is already associated with this thread.");
        }
        return yield* layOut(record, input, input.projectCommands).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              : store.get(key).pipe(
                  Effect.flatMap((updated) =>
                    takeDown(updated?.record ?? record, true, input.projectCommands === true),
                  ),
                  Effect.andThen(store.forget(key)),
                  Effect.catch((error) =>
                    Effect.logWarning("Task folder rollback requires attention", {
                      error,
                      threadId: key.threadId,
                    }),
                  ),
                ),
          ),
        );
      }),
    );
  };

  const remove: TaskFolders["Service"]["remove"] = (input) =>
    threadLease(
      input,
      Effect.uninterruptible(
        Effect.gen(function* () {
          const existing = yield* store.get(input);
          if (existing === null) return false;
          if (input.expectedWorktreePaths) {
            const expected = new Set(input.expectedWorktreePaths.map(pathKey));
            if (
              existing.state !== "ready" ||
              existing.record.pendingAddition !== undefined ||
              existing.record.checkouts.length !== expected.size ||
              existing.record.checkouts.some(
                (checkout) => !expected.has(pathKey(checkout.worktreePath)),
              )
            ) {
              return false;
            }
            yield* fsEffect("remove", () =>
              verifyTaskDirectoryContents(existing.record.folder, input.expectedWorktreePaths!),
            );
          }
          const record = yield* recoverAddition(existing.record);
          yield* takeDown(
            record,
            input.discard === true || existing.state === "creating",
            input.projectCommands === true,
          );
          if (input.forget) yield* store.forget(input);
          else yield* store.setState(input, "removed");
          return true;
        }),
      ),
    );

  type StoredTaskFolder = Effect.Success<ReturnType<TaskFolderStore["Service"]["get"]>>;
  const readFolder = (read: Effect.Effect<StoredTaskFolder, TaskFolderError>) =>
    Effect.gen(function* () {
      const saved = yield* read;
      if (saved === null || saved.state === "creating") return null;
      if (saved.state !== "ready" || saved.record.pendingAddition === undefined) {
        return saved.record.folder;
      }
      return yield* threadLease(
        saved.record.folder,
        Effect.gen(function* () {
          const current = yield* read;
          if (current === null || current.state === "creating") return null;
          if (current.state !== "ready") return current.record.folder;
          const record = yield* recoverAddition(current.record, { publishOnly: true }).pipe(
            Effect.orElseSucceed(() => current.record),
          );
          return record.folder;
        }),
      );
    });

  return TaskFolders.of({
    layoutCommands,
    approveLayoutCommands,
    create,
    addRepository,
    restore,
    withRestoredFolder,
    remove,
    find: (key) => readFolder(store.get(key)),
    findByPath: (projectId, projectPath) => readFolder(store.getByPath(projectId, projectPath)),
    findByWorkspacePath: (projectPath) => readFolder(store.getByWorkspacePath(projectPath)),
  });
});

export const layer = Layer.effect(TaskFolders, make);
