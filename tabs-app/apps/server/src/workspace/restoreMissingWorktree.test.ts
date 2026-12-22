import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  GitCommandError,
  ProjectId,
  ThreadId,
  type Project,
  type TaskFolder,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as ServerConfig from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { makePrepareTurnWorkspace } from "./restoreMissingWorktree.ts";
import { TaskFolders } from "./TaskFolders.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

type Turn = Parameters<Effect.Success<typeof makePrepareTurnWorkspace>>[0];
const projectId = ProjectId.make("restore-project");
const threadId = ThreadId.make("restore-thread");
const branch = "release-candidate";

describe("turn workspace recovery", () => {
  let baseDir: string;
  let workspaceRoot: string;
  let worktreePath: string;

  beforeEach(async () => {
    baseDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "tabs-turn-restore-")));
    workspaceRoot = path.join(baseDir, "project");
    worktreePath = path.join(baseDir, "worktrees", "project", "tabs-123");
    await fs.mkdir(workspaceRoot);
  });

  afterEach(async () => {
    await fs.rm(baseDir, { recursive: true, force: true });
  });

  const simulateCheckout = async (folder: string) => {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, ".git"), "simulated checkout");
  };

  const fixture = (
    options: {
      readonly task?: TaskFolder;
      readonly published?: ReadonlyArray<string>;
      readonly tracking?: { readonly remote: string; readonly merge: string };
      readonly local?: boolean;
      readonly checkedOutBranch?: string;
      readonly failAfterCheckout?: boolean;
      readonly previousDirectory?: string;
      readonly setupExitCodes?: Array<number | null>;
      readonly asyncSetup?: Promise<{ exitCode: number; durationMs: number }>;
      readonly unrelatedRepository?: boolean;
      readonly stopDuringSetup?: boolean;
    } = {},
  ) => {
    const project: Project = {
      id: projectId,
      title: "Test project",
      workspaceRoot,
      scripts: [],
      defaultModelSelection: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
    };
    const turn: Turn = {
      thread: {
        id: threadId,
        projectId,
        worktreePath,
        branch,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      policy: { runtimeMode: "full-access", interactionMode: "default", cwd: worktreePath },
      manualCompaction: false,
    };
    const createWorktree = vi.fn<GitWorkflowService["Service"]["createWorktree"]>((input) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => simulateCheckout(input.path!));
        if (options.failAfterCheckout)
          return yield* new GitCommandError({
            operation: "worktree",
            command: "git worktree add",
            cwd: workspaceRoot,
            detail: "hook failed",
          });
        return { worktree: { path: input.path!, refName: branch } };
      }),
    );
    const restore = vi.fn<TaskFolders["Service"]["restore"]>(() =>
      Effect.promise(async () => {
        const folder = options.task;
        if (!folder) return null;
        if (folder.projectIsWorktree) await simulateCheckout(folder.projectPath);
        else await fs.mkdir(folder.projectPath, { recursive: true });
        for (const repository of folder.repositories)
          await simulateCheckout(repository.worktreePath);
        return folder;
      }),
    );
    const headPath = vi.fn(() => Effect.succeed(null));
    const pruneWorktrees = vi.fn(() => Effect.void);
    const setup = vi.fn<ProjectSetupScriptRunner["Service"]["runForThread"]>((input) =>
      // The real runner also opens a terminal under this lease.
      withWorkspaceLease(
        input.worktreePath,
        Effect.sync(() => {
          const exitCode = options.setupExitCodes?.length ? options.setupExitCodes.shift()! : 0;
          return {
            status: "started" as const,
            scriptId: "setup",
            scriptName: "setup",
            scriptCommand: "setup",
            terminalId: "terminal",
            cwd: worktreePath,
            async: options.asyncSetup !== undefined,
            completion: options.asyncSetup
              ? Effect.promise(() => options.asyncSetup!)
              : options.stopDuringSetup
                ? Effect.interrupt
                : Effect.succeed({ exitCode, durationMs: 1 }),
          };
        }),
      ),
    );
    const findByPath = vi.fn(() => Effect.succeed(options.task ?? null));
    const layers = Layer.mergeAll(
      ServerConfig.layerTest(workspaceRoot, baseDir).pipe(Layer.provide(NodeServices.layer)),
      ServerSettings.layerTest({
        previousWorktreesDirectories: options.previousDirectory ? [options.previousDirectory] : [],
      }),
      NodeServices.layer,
      Layer.mock(GitWorkflowService)({
        headPath,
        pruneWorktrees,
        createWorktree,
        branchStatus: () =>
          Effect.succeed({ isRepo: true, refName: options.checkedOutBranch ?? branch }),
        listLocalBranchNames: () => Effect.succeed(options.local === false ? [] : [branch]),
        remoteBranchExists: ({ remoteName, refName }) =>
          Effect.succeed(options.published?.includes(remoteName) === true && refName === branch),
      }),
      Layer.mock(GitVcsDriver)({
        readConfigValue: (_, key) =>
          Effect.succeed(
            (key === `branch.${branch}.remote`
              ? options.tracking?.remote
              : key === `branch.${branch}.merge`
                ? options.tracking?.merge
                : undefined) ?? null,
          ),
        execute: ({ cwd, args }) =>
          Effect.succeed({
            exitCode: 0,
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
            stdout:
              args[0] === "remote"
                ? "origin\nupstream\n"
                : (options.unrelatedRepository && cwd === worktreePath
                    ? worktreePath
                    : workspaceRoot) + "\n",
          } as never),
      }),
      Layer.mock(ProjectService)({ getById: () => Effect.succeed(Option.some(project)) }),
      Layer.mock(TaskFolders)({ findByPath, restore }),
      Layer.mock(ProjectSetupScriptRunner)({ runForThread: setup }),
    );
    const run = (input = turn) =>
      Effect.gen(function* () {
        return yield* (yield* makePrepareTurnWorkspace)(input);
      }).pipe(Effect.scoped, Effect.provide(layers));
    return { run, turn, headPath, pruneWorktrees, createWorktree, setup, restore, findByPath };
  };

  it("restores an existing local branch and runs setup once across concurrent side chats", async () => {
    const { run, turn, createWorktree, setup, pruneWorktrees } = fixture();
    const sideChat = { ...turn, thread: { ...turn.thread, id: ThreadId.make("side-chat") } };
    await Effect.runPromise(Effect.all([run(), run(sideChat)], { concurrency: 2 }));
    expect(pruneWorktrees).toHaveBeenCalledExactlyOnceWith({ cwd: workspaceRoot });
    expect(createWorktree).toHaveBeenCalledExactlyOnceWith({
      cwd: workspaceRoot,
      refName: branch,
      path: worktreePath,
    });
    expect(setup).toHaveBeenCalledOnce();
    expect(setup).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath,
        projectCwd: workspaceRoot,
        projectId,
        observeCompletion: {},
      }),
    );
  });

  it("recovers the exact remote tracking branch under a previous managed root", async () => {
    const previousDirectory = path.join(baseDir, "old");
    worktreePath = path.join(previousDirectory, "project", "checkout");
    const { run, createWorktree } = fixture({
      local: false,
      published: ["upstream"],
      previousDirectory,
    });
    await Effect.runPromise(run());
    expect(createWorktree).toHaveBeenCalledExactlyOnceWith({
      cwd: workspaceRoot,
      path: worktreePath,
      refName: `refs/remotes/upstream/${branch}`,
      newRefName: branch,
    });
  });

  it("uses a verified upstream when multiple remotes publish the same branch", async () => {
    const { run, createWorktree } = fixture({
      local: false,
      published: ["origin", "upstream"],
      tracking: { remote: "upstream", merge: `refs/heads/${branch}` },
    });
    await Effect.runPromise(run());
    expect(createWorktree).toHaveBeenCalledExactlyOnceWith({
      cwd: workspaceRoot,
      path: worktreePath,
      refName: `refs/remotes/upstream/${branch}`,
      newRefName: branch,
    });
  });

  it.each([undefined, { remote: "upstream", merge: "refs/heads/other" }])(
    "refuses ambiguous tracking branches without a matching upstream (%o)",
    async (tracking) => {
      const { run, createWorktree, pruneWorktrees } = fixture({
        local: false,
        published: ["origin", "upstream"],
        ...(tracking ? { tracking } : {}),
      });
      expect(await Effect.runPromise(Effect.flip(run()))).toMatchObject({ kind: "protected" });
      expect(pruneWorktrees).not.toHaveBeenCalled();
      expect(createWorktree).not.toHaveBeenCalled();
    },
  );

  it("never substitutes a different branch when the original has disappeared", async () => {
    const { run, createWorktree, setup, pruneWorktrees } = fixture({ local: false });
    expect(await Effect.runPromise(Effect.flip(run()))).toMatchObject({ kind: "protected" });
    expect(createWorktree).not.toHaveBeenCalled();
    expect(pruneWorktrees).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  it.each(["outside", "traversal", "nested", "symlink", "dangling", "unc"])(
    "rejects an unsafe recovery target (%s) before Git changes anything",
    async (scenario) => {
      const parent = path.dirname(worktreePath);
      if (scenario === "outside") worktreePath = path.join(baseDir, "other", "project", "checkout");
      if (scenario === "nested") worktreePath = path.join(parent, "nested", "checkout");
      if (scenario === "traversal")
        worktreePath = parent + path.sep + ".." + path.sep + "project" + path.sep + "checkout";
      if (scenario === "unc") worktreePath = "//example.invalid/share/checkout";
      if (scenario === "symlink" || scenario === "dangling") {
        await fs.mkdir(path.dirname(parent), { recursive: true });
        await fs.symlink(
          scenario === "symlink" ? workspaceRoot : path.join(baseDir, "missing"),
          parent,
          "dir",
        );
      }
      const { run, createWorktree, setup, pruneWorktrees } = fixture();
      expect(await Effect.runPromise(Effect.flip(run()))).toMatchObject({ kind: "protected" });
      expect(pruneWorktrees).not.toHaveBeenCalled();
      expect(createWorktree).not.toHaveBeenCalled();
      expect(setup).not.toHaveBeenCalled();
    },
  );

  it("reuses an empty directory without replacing it", async () => {
    await fs.mkdir(worktreePath, { recursive: true });
    const original = await fs.stat(worktreePath);
    const { run, createWorktree, setup } = fixture();
    await Effect.runPromise(run());
    expect(createWorktree).toHaveBeenCalledOnce();
    expect(setup).toHaveBeenCalledOnce();
    expect((await fs.stat(worktreePath)).ino).toBe(original.ino);
  });

  it("manual compaction leaves dependency folders untouched", async () => {
    await fs.mkdir(path.join(worktreePath, "node_modules"), { recursive: true });
    const { run, turn, createWorktree, setup } = fixture();
    expect(
      await Effect.runPromise(Effect.flip(run({ ...turn, manualCompaction: true }))),
    ).toMatchObject({ kind: "compact" });
    expect(await fs.readdir(worktreePath)).toEqual(["node_modules"]);
    expect(createWorktree).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
  });

  it("preserves files in a checkout that lost its Git metadata", async () => {
    await fs.mkdir(worktreePath, { recursive: true });
    const draft = path.join(worktreePath, "draft");
    await fs.writeFile(draft, "keep me");
    const { run, createWorktree } = fixture();
    expect(await Effect.runPromise(Effect.flip(run()))).toMatchObject({ kind: "protected" });
    expect(await fs.readFile(draft, "utf8")).toBe("keep me");
    expect(createWorktree).not.toHaveBeenCalled();
  });

  it.each([1, null])("retries a failed blocking setup after restart (%s)", async (exitCode) => {
    const first = fixture({ setupExitCodes: [exitCode] });
    expect(await Effect.runPromise(Effect.flip(first.run()))).toMatchObject({ kind: "setup" });
    const afterRestart = fixture();
    await Effect.runPromise(afterRestart.run());
    await Effect.runPromise(afterRestart.run());
    expect(afterRestart.createWorktree).not.toHaveBeenCalled();
    expect(afterRestart.setup).toHaveBeenCalledOnce();
  });

  it("starts an async setup once and allows a second turn before it finishes", async () => {
    const gate = Promise.withResolvers<{ exitCode: number; durationMs: number }>();
    const { run, setup } = fixture({ asyncSetup: gate.promise });
    try {
      await Effect.runPromise(run());
      await Effect.runPromise(run());
      expect(setup).toHaveBeenCalledOnce();
    } finally {
      gate.resolve({ exitCode: 0, durationMs: 1 });
    }
  });

  it("resumes pending setup following an interrupted turn without repeating checkout", async () => {
    const stopped = fixture({ stopDuringSetup: true });
    expect((await Effect.runPromiseExit(stopped.run()))._tag).toBe("Failure");
    const retry = fixture();
    await Effect.runPromise(retry.run());
    expect(retry.createWorktree).not.toHaveBeenCalled();
    expect(retry.setup).toHaveBeenCalledOnce();
  });

  it("preserves setup for a checkout left behind by a failing hook", async () => {
    const first = fixture({ failAfterCheckout: true });
    expect(await Effect.runPromise(Effect.flip(first.run()))).toMatchObject({ kind: "restore" });
    expect(first.setup).not.toHaveBeenCalled();
    const retry = fixture();
    await Effect.runPromise(retry.run());
    expect(retry.createWorktree).not.toHaveBeenCalled();
    expect(retry.setup).toHaveBeenCalledOnce();
  });

  it.each([{ checkedOutBranch: "other" }, { unrelatedRepository: true }])(
    "verifies checkout identity before executing setup (%o)",
    async (options) => {
      const { run, setup } = fixture(options);
      expect(await Effect.runPromise(Effect.flip(run()))).toMatchObject({ kind: "protected" });
      expect(setup).not.toHaveBeenCalled();
    },
  );

  const task = (projectIsWorktree: boolean): TaskFolder => ({
    projectId,
    threadId: ThreadId.make("owning-thread"),
    projectRoot: workspaceRoot,
    projectPath: worktreePath,
    projectIsWorktree,
    root: baseDir,
    anchor: baseDir,
    branch,
    repositories: [
      {
        name: "other",
        repositoryPath: path.join(baseDir, "other"),
        worktreePath: path.join(baseDir, "other-checkout"),
        baseRef: "trunk",
      },
    ],
  });

  it.each([true, false])(
    "restores only a missing secondary checkout without setup (project checkout %s)",
    async (isGit) => {
      if (isGit) await simulateCheckout(worktreePath);
      else await fs.mkdir(worktreePath, { recursive: true });
      const folder = task(isGit);
      const { run, turn, headPath, restore, setup, createWorktree } = fixture({ task: folder });
      expect(
        await Effect.runPromise(Effect.flip(run({ ...turn, manualCompaction: true }))),
      ).toMatchObject({ kind: "compact" });
      expect(restore).not.toHaveBeenCalled();
      expect(await Effect.runPromise(run())).toEqual({ refreshPolicy: true });
      expect(headPath).toHaveBeenCalledWith(folder.repositories[0]!.worktreePath);
      expect(restore).toHaveBeenCalledExactlyOnceWith(
        { projectId, threadId: folder.threadId },
        true,
      );
      expect(setup).not.toHaveBeenCalled();
      expect(createWorktree).not.toHaveBeenCalled();
    },
  );

  it("sets up a restored plain task root using the active thread and the folder's owner", async () => {
    const folder = task(false);
    const { run, turn, restore, setup, findByPath } = fixture({ task: folder });
    const prepared = { ...turn, checkoutInfo: { trackedRoots: [], task: folder } };
    expect(await Effect.runPromise(run(prepared))).toEqual({ refreshPolicy: true });
    expect(await Effect.runPromise(run(prepared))).toEqual({ refreshPolicy: false });
    expect(findByPath).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledExactlyOnceWith({ projectId, threadId: folder.threadId }, true);
    expect(setup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ threadId, worktreePath }),
    );
  });

  it.each(["requested", "effective", "plan", "ceiling"])(
    "does not execute project commands outside full access (%s)",
    async (restriction) => {
      const folder = task(true);
      const { run, turn, restore, setup } = fixture({ task: folder });
      await Effect.runPromise(
        run({
          ...turn,
          thread: {
            ...turn.thread,
            ...(restriction === "requested" ? { runtimeMode: "approval-required" } : {}),
          },
          policy: {
            ...turn.policy,
            ...(restriction === "effective" ? { runtimeMode: "approval-required" } : {}),
            ...(restriction === "plan" ? { interactionMode: "plan" } : {}),
            ...(restriction === "ceiling" ? { maxRuntimeMode: "approval-required" } : {}),
          },
        }),
      );
      expect(restore).toHaveBeenCalledExactlyOnceWith(
        { projectId, threadId: folder.threadId },
        false,
      );
      expect(setup).not.toHaveBeenCalled();
    },
  );

  it("recreates only an immediate child of the No project directory", async () => {
    workspaceRoot = path.join(baseDir, "scratch");
    worktreePath = path.join(workspaceRoot, "original-thread");
    const { run, turn, createWorktree, setup } = fixture();
    await Effect.runPromise(run({ ...turn, thread: { ...turn.thread, branch: null } }));
    expect((await fs.stat(worktreePath)).isDirectory()).toBe(true);
    expect(createWorktree).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
    const outside = path.join(baseDir, "unrelated");
    expect(
      await Effect.runPromise(
        Effect.flip(
          run({
            ...turn,
            thread: { ...turn.thread, branch: null, worktreePath: outside },
          }),
        ),
      ),
    ).toMatchObject({ kind: "protected" });
  });

  it("leases the actual runtime checkout and tracked roots for a regular project", async () => {
    const { run, turn, headPath, createWorktree } = fixture();
    const extra = path.join(baseDir, "additional");
    const nested = path.join(workspaceRoot, "nested");
    await Effect.runPromise(
      run({
        ...turn,
        thread: { ...turn.thread, worktreePath: null, branch: null },
        policy: { ...turn.policy, cwd: workspaceRoot, extraRoots: [extra] },
        checkoutInfo: { trackedRoots: [extra, nested, "//host.invalid/share"] },
      }),
    );
    expect(headPath).toHaveBeenCalledWith(workspaceRoot);
    expect(headPath).toHaveBeenCalledWith(extra);
    expect(headPath).toHaveBeenCalledWith(nested);
    expect(headPath).toHaveBeenCalledTimes(3);
    expect(createWorktree).not.toHaveBeenCalled();
  });
});
