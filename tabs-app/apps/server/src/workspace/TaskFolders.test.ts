import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { GitCommandError, ProjectId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ServerConfig } from "../config.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { layerFromPath } from "../persistence/Sqlite.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import * as TaskFolders from "./TaskFolders.ts";

const runGit = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function initRepository(cwd: string) {
  await fs.mkdir(cwd, { recursive: true });
  runGit(cwd, "init", "--initial-branch=main");
  runGit(cwd, "config", "user.email", "test@example.invalid");
  runGit(cwd, "config", "user.name", "Task Folder Test");
  runGit(cwd, "config", "commit.gpgSign", "false");
  runGit(cwd, "config", "core.hooksPath", path.join(cwd, ".git", "unused-hooks"));
  await fs.writeFile(path.join(cwd, "readme.md"), "initial content\n");
  runGit(cwd, "add", "readme.md");
  runGit(cwd, "commit", "-m", "initial commit");
}

const projectId = ProjectId.make("task-folder-project");
const threadId = ThreadId.make("task-folder-thread");
const key = { projectId, threadId };

describe("task folders", () => {
  let directory: string;
  let project: string;

  beforeEach(async () => {
    directory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "tabs-task-folder-test-")),
    );
    project = path.join(directory, "project");
  });

  afterEach(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  const runtime = (options?: { failAfterCheckout?: string; dirtyCheckout?: boolean }) => {
    const config = ServerConfig.layerTest(project, path.join(directory, "tabs-home"));
    const driver = GitVcsDriver.layer.pipe(Layer.provideMerge(config));
    const facade = Layer.effect(
      GitWorkflowService,
      Effect.map(GitVcsDriver.GitVcsDriver, (service): GitWorkflowService["Service"] =>
        GitWorkflowService.of({
          createWorktree: (input, checkoutOptions) =>
            service.createWorktree(input, checkoutOptions).pipe(
              Effect.tap(() =>
                options?.failAfterCheckout && input.path === options.failAfterCheckout
                  ? Effect.gen(function* () {
                      if (options.dirtyCheckout) {
                        yield* Effect.promise(() =>
                          fs.writeFile(path.join(options.failAfterCheckout!, "draft.md"), "keep"),
                        );
                      }
                      return yield* new GitCommandError({
                        operation: "createWorktree",
                        command: "test",
                        cwd: input.cwd,
                        detail: "Checkout finalized with an error",
                      });
                    })
                  : Effect.void,
              ),
            ),
          listLocalBranchNames: service.listLocalBranchNames,
          remoteExists: service.remoteExists,
          remoteBranchExists: service.remoteBranchExists,
          fetchRemote: service.fetchRemote,
          resolveRemoteTrackingCommit: service.resolveRemoteTrackingCommit,
          removeWorktree: service.removeWorktree,
        } as GitWorkflowService["Service"]),
      ),
    ).pipe(Layer.provideMerge(driver));
    const store = TaskFolderStore.layer.pipe(
      Layer.provide(layerFromPath(path.join(directory, "task-folders.sqlite"))),
    );
    return TaskFolders.layer.pipe(
      Layer.provide(Layer.mergeAll(facade, store, VcsProcess.layer)),
      Layer.provide(NodeServices.layer),
    );
  };

  const run = <A, E>(
    effect: Effect.Effect<A, E, TaskFolders.TaskFolders>,
    options?: Parameters<typeof runtime>[0],
  ) => Effect.runPromise(effect.pipe(Effect.provide(runtime(options))));
  const call = <A, E>(
    f: (service: TaskFolders.TaskFolders["Service"]) => Effect.Effect<A, E>,
    options?: Parameters<typeof runtime>[0],
  ) => run(Effect.flatMap(TaskFolders.TaskFolders, f), options);

  it("prefers branches over same-named tags for the project and each linked repository", async () => {
    const linked = path.join(project, "services", "api");
    for (const source of [project, linked]) {
      await initRepository(source);
      runGit(source, "tag", "release");
      runGit(source, "commit", "--allow-empty", "-m", "branch only");
      runGit(source, "branch", "release");
    }
    const folder = await call((service) =>
      service.create({
        project: { id: projectId, workspaceRoot: project },
        threadId,
        branch: "preview",
        baseRef: "release",
        repositoryPaths: [linked],
      }),
    );
    expect(folder.baseRef).toBe("release");
    for (const checkout of [folder.projectPath, path.join(folder.projectPath, "services", "api")]) {
      expect(runGit(checkout, "log", "-1", "--format=%s")).toBe("branch only");
    }
  });

  it("keeps relative paths, independent branch bases, and durable project and thread ownership", async () => {
    const nested = path.join(project, "packages", "api");
    const outside = path.join(directory, "sdk");
    await initRepository(project);
    await initRepository(nested);
    await initRepository(outside);
    runGit(project, "branch", "integration");
    runGit(nested, "branch", "task");
    runGit(outside, "branch", "integration");

    const input = {
      project: {
        id: projectId,
        workspaceRoot: project,
        trackedFolders: [{ name: "SDK", path: outside }],
      },
      threadId,
      branch: "task",
      baseRef: "integration",
      repositoryPaths: [nested, outside],
    };
    const folder = await call((service) => service.create(input));
    const api = path.join(folder.projectPath, "packages", "api");
    const sdk = path.join(folder.root, "sdk");
    expect(folder).toMatchObject({
      baseRef: "integration",
      branch: "task-2",
      anchor: directory,
      projectPath: path.join(folder.root, "project"),
      projectIsWorktree: true,
      repositories: expect.arrayContaining([
        expect.objectContaining({ worktreePath: api, baseRef: "main" }),
        expect.objectContaining({ worktreePath: sdk, baseRef: "integration" }),
      ]),
    });
    for (const checkout of [folder.projectPath, api, sdk]) {
      expect(runGit(checkout, "branch", "--show-current")).toBe("task-2");
    }
    for (const source of [project, nested, outside]) {
      expect(runGit(source, "branch", "--show-current")).toBe("main");
    }
    await fs.writeFile(path.join(api, "readme.md"), "isolated change");
    expect(await fs.readFile(path.join(nested, "readme.md"), "utf8")).toBe("initial content\n");
    expect(await call((service) => service.find(key))).toEqual(folder);
    expect(await call((service) => service.findByPath(projectId, folder.projectPath))).toEqual(
      folder,
    );
    expect(
      await call((service) => service.findByPath(ProjectId.make("other"), folder.projectPath)),
    ).toBeNull();
    expect(await call((service) => service.create(input))).toEqual(folder);
    await expect(
      call((service) => service.create({ ...input, branch: "different" })),
    ).rejects.toThrow("already has a different task folder");
  });

  it.skipIf(process.platform === "win32")(
    "shares only ordinary project files and repairs a missing checkout without touching its siblings",
    async () => {
      const api = path.join(project, "sources", "api");
      const web = path.join(project, "web");
      const excluded = path.join(project, "sources", "deeper", "unselected");
      const outside = path.join(directory, "outside");
      for (const source of [api, web, excluded, outside]) await initRepository(source);
      await fs.writeFile(path.join(project, "readme.md"), "shared content");
      await fs.symlink(outside, path.join(project, "unapproved"), "dir");
      const folder = await call((service) =>
        service.create({
          project: { id: projectId, workspaceRoot: project },
          threadId,
          branch: "task",
          repositoryPaths: [api, web],
        }),
      );
      const apiCheckout = path.join(folder.projectPath, "sources", "api");
      const webCheckout = path.join(folder.projectPath, "web");
      expect(folder.projectIsWorktree).toBe(false);
      expect(await fs.readlink(path.join(folder.projectPath, "readme.md"))).toBe(
        path.join(project, "readme.md"),
      );
      await expect(fs.lstat(path.join(folder.projectPath, "unapproved"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        fs.lstat(path.join(folder.projectPath, "sources", "deeper", "unselected")),
      ).rejects.toMatchObject({ code: "ENOENT" });

      await fs.writeFile(path.join(webCheckout, "readme.md"), "keep dirty checkout");
      await fs.rm(apiCheckout, { recursive: true });
      expect(await call((service) => service.restore(key))).toEqual(folder);
      expect(runGit(apiCheckout, "branch", "--show-current")).toBe("task");
      expect(await fs.readFile(path.join(webCheckout, "readme.md"), "utf8")).toBe(
        "keep dirty checkout",
      );
      await expect(call((service) => service.remove(key))).rejects.toThrow("uncommitted files");
      expect(await call((service) => service.find(key))).toEqual(folder);
      expect(runGit(apiCheckout, "branch", "--show-current")).toBe("task");
      expect(await fs.readFile(path.join(webCheckout, "readme.md"), "utf8")).toBe(
        "keep dirty checkout",
      );

      await fs.writeFile(path.join(webCheckout, "readme.md"), "initial content\n");
      const expectedWorktreePaths = [apiCheckout, webCheckout];
      expect(
        await call((service) => service.remove({ ...key, expectedWorktreePaths: [apiCheckout] })),
      ).toBe(false);
      const notes = path.join(folder.projectPath, "task-notes.txt");
      await fs.writeFile(notes, "keep local notes");
      await expect(
        call((service) => service.remove({ ...key, expectedWorktreePaths })),
      ).rejects.toThrow("files that need to be kept or moved");
      expect(await fs.readFile(notes, "utf8")).toBe("keep local notes");
      expect(runGit(apiCheckout, "branch", "--show-current")).toBe("task");
      expect(runGit(webCheckout, "branch", "--show-current")).toBe("task");
      await fs.unlink(notes);
      await call((service) => service.remove({ ...key, expectedWorktreePaths }));
      await expect(fs.lstat(folder.root)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await call((service) => service.find(key))).toEqual(folder);
      expect(await call((service) => service.restore(key))).toEqual(folder);
      expect(runGit(webCheckout, "branch", "--show-current")).toBe("task");
      await call((service) => service.remove({ ...key, forget: true }));
      expect(await call((service) => service.find(key))).toBeNull();
      expect(runGit(web, "branch", "--list", "task")).toBe("task");
    },
  );

  it.skipIf(process.platform === "win32")(
    "rolls back the earlier worktree and its unused branch when a later checkout collides",
    async () => {
      const child = path.join(project, "child");
      await initRepository(project);
      await fs.writeFile(child, "earlier branch reserves this path");
      runGit(project, "add", "child");
      runGit(project, "commit", "-m", "file occupies child path");
      await fs.unlink(child);
      await initRepository(child);

      await expect(
        call((service) =>
          service.create({
            project: { id: projectId, workspaceRoot: project },
            threadId,
            branch: "task",
            repositoryPaths: [child],
          }),
        ),
      ).rejects.toThrow("occupied by a file or link");
      expect(await call((service) => service.find(key))).toBeNull();
      expect(runGit(project, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(
        1,
      );
      expect(runGit(project, "branch", "--list", "task")).toBe("");
      expect(runGit(child, "branch", "--list", "task")).toBe("");
    },
  );

  it("rejects paths outside project approvals and leaves unapproved commands unrun", async () => {
    const child = path.join(project, "child");
    const outside = path.join(directory, "outside");
    await initRepository(child);
    await initRepository(outside);
    const input = { project: { id: projectId, workspaceRoot: project }, threadId, branch: "task" };

    await expect(
      call((service) => service.create({ ...input, repositoryPaths: [outside] })),
    ).rejects.toThrow("not an available project Git repository");
    await fs.writeFile(
      path.join(project, "t3.json"),
      JSON.stringify({
        worktreeLayout: { create: "touch layout-ran", remove: "touch layout-removed" },
      }),
    );
    await expect(
      call((service) =>
        service.create({ ...input, repositoryPaths: [child], projectCommands: true }),
      ),
    ).rejects.toThrow("Review and approve");
    await expect(fs.lstat(path.join(project, "layout-ran"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(runGit(child, "branch", "--list", "task")).toBe("");
  });

  it.skipIf(process.platform === "win32")(
    "runs only the current approved layout and reruns it on restore",
    async () => {
      await initRepository(project);
      const source = { id: projectId, workspaceRoot: project };
      const config = path.join(project, "t3.json");
      const command = [
        'if git show-ref --verify --quiet "refs/heads/$T3_WORKTREE_BRANCH"; then',
        'git worktree add "$T3_WORKTREE_PROJECT_PATH" "$T3_WORKTREE_BRANCH";',
        'else git worktree add -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH" "$T3_WORKTREE_BASE"; fi',
      ].join(" ");
      const remove = 'printf "%s" "$T3_WORKTREE_BRANCH" > layout-removed';
      await fs.writeFile(config, JSON.stringify({ worktreeLayout: { create: command, remove } }));
      const input = {
        project: source,
        threadId,
        branch: "task",
        baseRef: "main",
        repositoryPaths: [],
      };

      expect((await call((service) => service.layoutCommands(source))).commands).toEqual([
        { kind: "create", command, approved: false },
        { kind: "remove", command: remove, approved: false },
      ]);
      await call((service) =>
        service.approveLayoutCommands(source, [
          { kind: "create", command },
          { kind: "remove", command: remove },
        ]),
      );
      await expect(call((service) => service.create(input))).rejects.toThrow("cannot run");
      expect(runGit(project, "branch", "--list", "task")).toBe("");
      await fs.writeFile(
        config,
        JSON.stringify({ worktreeLayout: { create: command + " ", remove } }),
      );
      await expect(
        call((service) => service.create({ ...input, projectCommands: true })),
      ).rejects.toThrow("Review and approve");
      await expect(
        call((service) => service.approveLayoutCommands(source, [{ kind: "create", command }])),
      ).rejects.toThrow("commands changed");
      await fs.writeFile(config, JSON.stringify({ worktreeLayout: { create: command, remove } }));
      const folder = await call((service) => service.create({ ...input, projectCommands: true }));
      expect(runGit(folder.projectPath, "branch", "--show-current")).toBe("task");
      await call((service) => service.remove({ ...key, projectCommands: true }));
      expect(await fs.readFile(path.join(project, "layout-removed"), "utf8")).toBe("task");
      expect(await call((service) => service.restore(key, true))).toEqual(folder);
      expect(runGit(folder.projectPath, "branch", "--show-current")).toBe("task");

      await call((service) =>
        service.approveLayoutCommands(source, [{ kind: "remove", command: null }]),
      );
      await fs.unlink(path.join(project, "layout-removed"));
      await call((service) => service.remove({ ...key, projectCommands: true }));
      await expect(fs.lstat(path.join(project, "layout-removed"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("adds discovered and registered repositories on the saved branch without touching existing work", async () => {
    const api = path.join(project, "api");
    const sdk = path.join(directory, "sdk");
    const tools = path.join(project, "tools");
    const late = path.join(tools, "late");
    const outside = path.join(directory, "outside");
    const unapproved = path.join(directory, "unapproved");
    for (const source of [api, sdk, outside, unapproved]) await initRepository(source);
    await fs.mkdir(tools);
    const input = {
      project: {
        id: projectId,
        workspaceRoot: project,
        trackedFolders: [
          { name: "SDK", path: sdk },
          { name: "Outside", path: outside },
        ],
      },
      threadId,
      branch: "task",
      repositoryPaths: [api, sdk],
    };
    runGit(api, "branch", "task");
    runGit(outside, "branch", "task-2");
    const folder = await call((service) => service.create(input));
    const apiCheckout = path.join(folder.projectPath, "api");
    const lateCheckout = path.join(folder.projectPath, "tools", "late");
    const outsideCheckout = path.join(folder.root, "outside");
    await fs.writeFile(path.join(apiCheckout, "readme.md"), "dirty existing checkout");
    await initRepository(late);
    const withLate = await call((service) =>
      service.addRepository({ ...input, repositoryPath: late }),
    );
    expect(withLate).toMatchObject({ root: folder.root, anchor: directory, branch: "task-2" });
    expect(withLate.repositories).toHaveLength(3);
    const [updated, repeated] = await Promise.all([
      call((service) => service.addRepository({ ...input, repositoryPath: outside })),
      call((service) => service.addRepository({ ...input, repositoryPath: outside })),
    ]);
    expect(repeated).toEqual(updated);
    expect(updated.repositories).toHaveLength(4);
    expect(updated.repositories.at(-1)).toMatchObject({
      name: "Outside",
      repositoryPath: outside,
      worktreePath: outsideCheckout,
    });
    expect(runGit(lateCheckout, "branch", "--show-current")).toBe("task-2");
    expect(runGit(outsideCheckout, "branch", "--show-current")).toBe("task-2");
    expect(runGit(outside, "branch", "--show-current")).toBe("main");
    expect(await fs.readFile(path.join(apiCheckout, "readme.md"), "utf8")).toBe(
      "dirty existing checkout",
    );
    await expect(
      call((service) => service.addRepository({ ...input, repositoryPath: unapproved })),
    ).rejects.toThrow("not an available project Git repository");
    expect(await call((service) => service.find(key))).toEqual(updated);
    expect(await call((service) => service.create(input))).toEqual(updated);
    expect(await call((service) => service.restore(key))).toEqual(updated);
  });

  it("rejects additions outside the existing layout or over task files", async () => {
    const api = path.join(project, "api");
    const web = path.join(project, "web");
    const outside = path.join(directory, "outside");
    for (const source of [project, api, web, outside]) await initRepository(source);
    const input = {
      project: {
        id: projectId,
        workspaceRoot: project,
        trackedFolders: [{ name: "Outside", path: outside }],
      },
      threadId,
      branch: "task",
      repositoryPaths: [api],
    };
    const folder = await call((service) => service.create(input));
    const occupied = path.join(folder.projectPath, "web");
    await fs.mkdir(occupied);
    await fs.writeFile(path.join(occupied, "draft.md"), "keep");
    await expect(
      call((service) => service.addRepository({ ...input, repositoryPath: web })),
    ).rejects.toThrow("already holds files");
    await expect(
      call((service) => service.addRepository({ ...input, repositoryPath: outside })),
    ).rejects.toThrow("outside this task folder's layout");
    expect(await fs.readFile(path.join(occupied, "draft.md"), "utf8")).toBe("keep");
    expect(await call((service) => service.find(key))).toEqual(folder);
    for (const source of [web, outside])
      expect(runGit(source, "branch", "--list", "task")).toBe("");
  });

  it("rolls back a failed checkout and recovers a pending checkout with new files on read", async () => {
    const api = path.join(project, "api");
    const web = path.join(project, "web");
    for (const source of [api, web]) await initRepository(source);
    const input = {
      project: { id: projectId, workspaceRoot: project },
      threadId,
      branch: "task",
      repositoryPaths: [api],
    };
    const folder = await call((service) => service.create(input));
    const webCheckout = path.join(folder.projectPath, "web");
    const addWeb = (service: TaskFolders.TaskFolders["Service"]) =>
      service.addRepository({ ...input, repositoryPath: web });
    await expect(call(addWeb, { failAfterCheckout: webCheckout })).rejects.toThrow(
      "Could not check out web",
    );
    expect(await call((service) => service.find(key))).toEqual(folder);
    await expect(fs.lstat(webCheckout)).rejects.toMatchObject({ code: "ENOENT" });
    expect(runGit(web, "branch", "--list", "task")).toBe("");

    await expect(
      call(addWeb, { failAfterCheckout: webCheckout, dirtyCheckout: true }),
    ).rejects.toThrow("Could not check out web");
    const recovered = await call((service) => service.findByPath(projectId, folder.projectPath));
    expect(recovered?.repositories).toHaveLength(2);
    expect(await call((service) => service.find(key))).toEqual(recovered);
    expect(await call(addWeb)).toEqual(recovered);
    expect(await fs.readFile(path.join(webCheckout, "draft.md"), "utf8")).toBe("keep");
    expect(runGit(webCheckout, "branch", "--show-current")).toBe("task");
  });
});
