import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  editTrackedFolders,
  listWorkspaceFolders,
  scanWorkspaceFolders,
  trackedWorkspaceExtraRoots,
} from "./WorkspaceFolders.ts";

describe("workspace repository discovery", () => {
  let temp: string;
  let root: string;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "tabs-workspace-folders-"));
    root = path.join(temp, "project");
    await fs.mkdir(root);
  });

  afterEach(async () => {
    await fs.rm(temp, { recursive: true, force: true });
  });

  const makeRepository = (directory: string) =>
    fs.mkdir(path.join(directory, ".git"), { recursive: true });
  const list = () => Effect.runPromise(listWorkspaceFolders(root));
  const linkDirectory = (target: string, link: string) =>
    fs.symlink(target, link, process.platform === "win32" ? "junction" : "dir");

  it("discovers child repositories and one level of wrappers on each read", async () => {
    await makeRepository(root);
    await makeRepository(path.join(root, "web"));
    await makeRepository(path.join(root, "web", "nested"));
    await makeRepository(path.join(root, "src", "api"));
    await makeRepository(path.join(root, "src", "extra", "third-level"));
    await makeRepository(path.join(root, ".hidden", "hidden-repo"));
    await makeRepository(path.join(root, "node_modules", "package"));
    await makeRepository(path.join(root, "legacy-submodule"));
    await fs.mkdir(path.join(root, "linked-worktree"));
    await fs.writeFile(
      path.join(root, "linked-worktree", ".git"),
      "gitdir: ../.git/worktrees/test",
    );
    await fs.writeFile(
      path.join(root, ".gitmodules"),
      '[submodule "legacy"]\n\tpath = legacy-submodule\n',
    );

    expect((await list()).folders).toEqual([
      {
        name: "api",
        path: path.join(root, "src", "api"),
        state: "git",
        discovered: true,
      },
      { name: "web", path: path.join(root, "web"), state: "git", discovered: true },
    ]);

    await fs.rm(path.join(root, "web"), { recursive: true });
    await makeRepository(path.join(root, "ui"));
    expect((await list()).folders.map((folder) => folder.name)).toEqual(["api", "ui"]);
  });

  it("reads the first JSONC manifest, deduplicates aliases, and stays inside the project", async () => {
    const api = path.join(root, "sources", "nested", "api");
    const outside = path.join(temp, "outside");
    await makeRepository(api);
    await makeRepository(outside);
    await makeRepository(path.join(root, "plain-child"));
    await linkDirectory(api, path.join(root, "alias"));
    await linkDirectory(outside, path.join(root, "escape"));
    await fs.writeFile(
      path.join(root, "a.code-workspace"),
      `{
        // Only local repositories with their own history are listed.
        "folders": [
          { "path": "sources/nested/api", "name": "Backend" },
          { "path": "alias", "name": "Duplicate" },
          { "path": "escape" },
          { "path": "../outside" },
          { "path": "." },
          { "path": "missing" },
        ],
      }`,
    );
    await fs.writeFile(
      path.join(root, "z.code-workspace"),
      '{"folders":[{"path":"plain-child","name":"Wrong manifest"}]}',
    );

    expect((await list()).folders.map(({ name }) => name)).toEqual(["Backend", "plain-child"]);
  });

  it("uses tabs.json exclusions before t3.json and excludes ignored subtrees", async () => {
    await makeRepository(path.join(root, "vendor", "big"));
    await makeRepository(path.join(root, "web"));
    await fs.writeFile(path.join(root, "t3.json"), '{"ignoreRepositories":["web"]}');
    expect((await list()).folders.map(({ name }) => name)).toEqual(["big"]);

    await fs.writeFile(path.join(root, "tabs.json"), '{"ignoreRepositories":["vendor"]}');
    expect((await list()).folders.map(({ name }) => name)).toEqual(["web"]);

    await fs.writeFile(path.join(root, "tabs.json"), '{"ignoreRepositories":["."]}');
    expect((await list()).folders).toEqual([]);
  });

  it("reports an unreadable project root with a typed error", async () => {
    const failure = await Effect.runPromise(
      Effect.flip(listWorkspaceFolders(path.join(root, "missing"))),
    );
    expect(failure).toMatchObject({
      _tag: "WorkspaceFoldersError",
      operation: "list",
      detail: "Could not read the project folder.",
    });
  });

  it("offers outside manifest paths only to an operator and never includes them in discovery", async () => {
    const outside = path.join(temp, "outside");
    const unavailable = path.join(temp, "unavailable");
    const plain = path.join(root, "documents");
    await makeRepository(outside);
    await makeRepository(path.join(root, "web"));
    await fs.mkdir(plain);
    await linkDirectory(outside, path.join(root, "escape"));
    const manifest = path.join(root, "project.code-workspace");
    await fs.writeFile(
      manifest,
      JSON.stringify({
        folders: [
          { path: "../outside", name: "External repository" },
          { path: "../unavailable" },
          { path: "documents" },
          { path: "escape", name: "Escaping link" },
          { path: "..", name: "Parent" },
        ],
      }),
    );

    const operator = await Effect.runPromise(scanWorkspaceFolders(root, true));
    expect(operator.codeWorkspaceFile).toBe(manifest);
    expect(operator.folders).toEqual([
      {
        name: "External repository",
        path: outside,
        isGitRepository: false,
        source: "code-workspace",
      },
      { name: "unavailable", path: unavailable, isGitRepository: false, source: "code-workspace" },
      { name: "documents", path: plain, isGitRepository: false, source: "code-workspace" },
      { name: "web", path: path.join(root, "web"), isGitRepository: true, source: "child" },
    ]);
    expect((await Effect.runPromise(scanWorkspaceFolders(root, false))).folders).toEqual(
      operator.folders.slice(2),
    );
    expect((await list()).folders.map(({ name }) => name)).toEqual(["web"]);
  });

  it("shows tracked folder state without rediscovering aliases or removing missing folders", async () => {
    const repository = path.join(root, "api");
    const plain = path.join(temp, "notes");
    await makeRepository(repository);
    await fs.mkdir(plain);
    await linkDirectory(repository, path.join(root, "alias"));
    const tracked = await editTrackedFolders({
      workspaceRoot: root,
      current: [],
      additions: [
        { path: path.join(root, "alias"), name: "API" },
        { path: repository, name: "Duplicate" },
        { path: plain, name: "Notes" },
      ],
    });
    const listTracked = () => Effect.runPromise(listWorkspaceFolders(root, tracked));
    expect((await listTracked()).folders).toEqual([
      { path: await fs.realpath(repository), name: "API", state: "git" },
      { path: await fs.realpath(plain), name: "Notes", state: "plain" },
    ]);
    expect(
      await trackedWorkspaceExtraRoots(root, [
        ...tracked,
        { path: await fs.realpath(temp), name: "Ancestor" },
        { path: await fs.realpath(root), name: "Root" },
        { path: await fs.realpath(plain), name: "Duplicate" },
      ]),
    ).toEqual([await fs.realpath(plain)]);

    await fs.rm(repository, { recursive: true });
    await linkDirectory(plain, repository);
    expect((await listTracked()).folders.map(({ state }) => state)).toEqual(["missing", "plain"]);
    await fs.rm(plain, { recursive: true });
    expect(await trackedWorkspaceExtraRoots(root, tracked)).toEqual([]);
    await fs.mkdir(plain);
    await fs.rm(root, { recursive: true });
    expect((await listTracked()).folders.map(({ state }) => state)).toEqual(["missing", "plain"]);
  });
});
