// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { execFileSync } from "node:child_process";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  TaskFolderError,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type TaskFolder,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import { ProjectStoreV2, ProjectStoreV2Error } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { GitWorkflowService } from "./GitWorkflowService.ts";
import { assertCheckoutIdle } from "./sharedCheckoutGuard.ts";

const now = "2026-12-01T00:00:00.000Z";
const projectId = ProjectId.make("project");
const instanceId = ProviderInstanceId.make("codex");
const project = (
  workspaceRoot: string,
  id = projectId,
  tracked: ReadonlyArray<string> = [],
): OrchestrationProjectShell => ({
  id,
  title: id,
  workspaceRoot,
  trackedFolders: tracked.map((folder, index) => ({ name: `folder-${index}`, path: folder })),
  defaultModelSelection: null,
  scripts: [],
  createdAt: now,
  updatedAt: now,
});

function thread(
  title: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = ThreadId.make(title);
  return {
    id,
    title,
    projectId,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestRunId: null,
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: DateTime.makeUnsafe(now),
    updatedAt: DateTime.makeUnsafe(now),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

interface Fixture {
  threads: readonly OrchestrationV2ThreadShell[];
  projects?: readonly OrchestrationProjectShell[];
  taskFolder?: TaskFolder;
  headPath?: (cwd: string) => string | null;
  fail?: "threads" | "projects" | "folders";
}

function check(cwd: string, input: Fixture) {
  const heads: string[] = [];
  const projects: ProjectId[] = [];
  const folders: string[] = [];
  const services = Layer.mergeAll(
    Layer.mock(GitWorkflowService)({
      headPath: (folder) =>
        Effect.sync(() => {
          heads.push(folder);
          return input.headPath?.(folder) ?? null;
        }),
    }),
    Layer.mock(ThreadManagementService)({
      getShellSnapshot: (options) => {
        expect(options).toEqual({ activityCandidatesOnly: true });
        if (input.fail === "threads") {
          return Effect.fail(
            new OrchestratorProjectionError({ threadId: ThreadId.make("broken") }),
          );
        }
        return Effect.succeed({
          schemaVersion: 2,
          snapshotSequence: 1,
          threads: input.threads.filter((t) => t.archivedAt === null),
          archivedThreads: input.threads.filter((t) => t.archivedAt !== null),
        });
      },
    }),
    Layer.mock(ProjectStoreV2)({
      listShells: (options) => {
        if (input.fail === "projects") {
          return Effect.fail(
            new ProjectStoreV2Error({ operation: "list-projects", cause: "unavailable" }),
          );
        }
        projects.push(...(options?.projectIds ?? []));
        return Effect.succeed((input.projects ?? []).filter((p) => projects.includes(p.id)));
      },
    }),
    Layer.mock(TaskFolders)({
      findByPath: (id, folder) => {
        folders.push(folder);
        if (input.fail === "folders") {
          return Effect.fail(new TaskFolderError({ operation: "read", detail: "unavailable" }));
        }
        const task = input.taskFolder;
        return Effect.succeed(
          task && id === task.projectId && folder === task.projectPath ? task : null,
        );
      },
    }),
    NodeServices.layer,
  );
  return assertCheckoutIdle("switchRef", cwd).pipe(
    Effect.match({ onSuccess: () => null, onFailure: (error) => error }),
    Effect.map((error) => ({ error, heads, projects, folders })),
    Effect.provide(services),
  );
}

const scoped = (run: (fs: FileSystem.FileSystem, root: string) => Effect.Effect<void, unknown>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temp = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-checkout-guard-" });
    yield* run(fs, yield* fs.realPath(temp));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

function gitHead(cwd: string) {
  try {
    return execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

describe("shared checkout guard", () => {
  it.effect(
    "skips idle, queued and deleted threads without probing paths or listing projects",
    () =>
      Effect.gen(function* () {
        const result = yield* check("/repo", {
          threads: [
            thread("idle", { worktreePath: "/repo", activityRunStatus: null, status: "idle" }),
            thread("queued", { activityRunStatus: null, status: "queued" }),
            thread("deleted", { deletedAt: DateTime.makeUnsafe(now) }),
          ],
        });
        expect(result).toEqual({ error: null, heads: [], projects: [], folders: [] });
      }),
  );

  it.effect.each(["preparing", "starting", "running", "waiting"] as const)(
    "protects an archived %s thread and names only affected threads",
    (activityRunStatus) =>
      Effect.gen(function* () {
        const other = ProjectId.make("other");
        const result = yield* check("/repo/src", {
          threads: [
            thread("on hold", { archivedAt: DateTime.makeUnsafe(now), activityRunStatus }),
            thread("idle", { projectId: other, activityRunStatus: null }),
            thread("separate", { worktreePath: "/worktrees/a" }),
          ],
          projects: [project("/repo"), project("/repo", other)],
          headPath: (folder) =>
            folder.startsWith("/repo") ? "/repo/.git/HEAD" : "/repo/.git/worktrees/a/HEAD",
        });
        expect(result.error).toMatchObject({
          _tag: "GitCommandError",
          operation: "switchRef",
          command: "git checkout",
          cwd: "/repo/src",
        });
        expect(result.error?.detail).toContain("'on hold' is still working");
        expect(result.error?.detail).not.toContain("'separate'");
        expect(result.projects).toEqual([projectId]);
      }),
  );

  it.effect("deduplicates threads and bounds the list of names in the error", () =>
    Effect.gen(function* () {
      const first = thread("first");
      const result = yield* check("/repo", {
        threads: [first, first, thread("second"), thread("third")],
        projects: [project("/repo")],
      });
      expect(result.error?.detail).toContain("'first', 'second' and 1 more");
      expect(result.error?.detail).not.toContain("'third'");
    }),
  );

  it.effect("checks each distinct HEAD once when threads share a worktree", () =>
    Effect.gen(function* () {
      const result = yield* check("/repo/src", {
        threads: ["one", "two"].map((title) => thread(title, { worktreePath: "/repo/lib" })),
        headPath: () => "/repo/.git/HEAD",
      });
      expect(result.error?.detail).toContain("'one' and 'two' are still working");
      expect(result.heads).toEqual(["/repo/src", "/repo/lib"]);
      expect(result.projects).toEqual([]);
      expect(result.folders).toEqual([]);
    }),
  );

  it.effect(
    "protects sibling checkout roots in a task folder without blocking the source repository",
    () =>
      Effect.gen(function* () {
        const taskFolder: TaskFolder = {
          root: "/jobs/one",
          anchor: "/",
          projectRoot: "/shop",
          projectPath: "/jobs/one/shop",
          projectId,
          threadId: ThreadId.make("work"),
          branch: "try",
          projectIsWorktree: false,
          repositories: [
            {
              name: "api",
              repositoryPath: "/api",
              worktreePath: "/jobs/one/api",
              baseRef: "release",
            },
          ],
        };
        const fixture = {
          taskFolder,
          threads: [thread("work", { worktreePath: taskFolder.projectPath })],
          headPath: (folder: string) =>
            folder.startsWith("/jobs/one/api") ? "/api/.git/worktrees/one/HEAD" : null,
        };
        expect((yield* check("/jobs/one/api/src", fixture)).error?.detail).toContain("'work'");
        expect((yield* check("/api", fixture)).error).toBeNull();
      }),
  );

  it.effect("compares Windows paths by drive and folder, including tracked subdirectories", () =>
    Effect.gen(function* () {
      const result = yield* check("C:\\repo\\src", {
        projects: [project("D:\\app", projectId, ["C:/repo-other", "c:/REPO/lib"])],
        threads: [thread("editing")],
        headPath: (folder) => (/^c:[\\/]repo[\\/]/i.test(folder) ? "C:\\repo\\.git\\HEAD" : null),
      });
      expect(result.error?.detail).toContain("'editing'");
    }),
  );

  it.effect("does not probe network paths or resolve their host", () =>
    Effect.gen(function* () {
      const unc = "\\\\host\\folder";
      const result = yield* check(unc, {
        threads: [thread("network", { worktreePath: "//HOST/folder/" })],
      });
      expect(result.error?.detail).toContain("'network'");
      expect(result.heads).toEqual([]);
      const local = yield* check("/workspace", {
        threads: [thread("other")],
        projects: [project(unc, projectId, ["//host/other"])],
      });
      expect(local.error).toBeNull();
      expect(local.heads.every((folder) => !/^[\\/]{2}/u.test(folder))).toBe(true);
    }),
  );

  it.effect.each(["threads", "projects", "folders"] as const)(
    "refuses an unchecked switch when the %s index is unavailable",
    (fail) =>
      Effect.gen(function* () {
        const result = yield* check("/repo", {
          threads: [thread("working", { worktreePath: fail === "folders" ? "/jobs/task" : null })],
          projects: [project("/repo")],
          fail,
        });
        expect(result.error?._tag).toBe("GitCommandError");
        expect(result.error?.detail).toContain("try again");
        expect(result.error?.detail).not.toContain("unavailable");
      }),
  );

  it.effect(
    "checks real Git HEADs for a nested project, a distinct repo, a symlink and a linked worktree",
    () =>
      scoped((fs, root) =>
        Effect.gen(function* () {
          const repo = path.join(root, "repo");
          const child = path.join(repo, "child");
          const sub = path.join(repo, "src");
          const alias = path.join(root, "alias");
          const linked = path.join(repo, "linked");
          for (const dir of [sub, child, linked]) yield* fs.makeDirectory(dir, { recursive: true });
          for (const cwd of [repo, child])
            execFileSync("git", ["init", "-q", "-b", "fixture"], { cwd });
          // Independent HEAD, shared object store. No checkout or repository copy.
          const metadata = path.join(repo, ".git", "worktrees", "linked");
          yield* fs.makeDirectory(metadata, { recursive: true });
          yield* fs.writeFileString(path.join(metadata, "commondir"), "../..\n");
          yield* fs.writeFileString(path.join(metadata, "HEAD"), "ref: refs/heads/other\n");
          yield* fs.writeFileString(
            path.join(metadata, "gitdir"),
            path.join(linked, ".git") + "\n",
          );
          yield* fs.writeFileString(path.join(linked, ".git"), "gitdir: " + metadata + "\n");
          expect(gitHead(linked)?.replaceAll("/", path.sep)).toBe(path.join(metadata, "HEAD"));
          expect(gitHead(repo)).toBe(gitHead(sub));
          if (process.platform !== "win32") yield* fs.symlink(sub, alias);
          const dirs = process.platform === "win32" ? [sub] : [sub, alias];
          for (const folder of dirs) {
            const direct = yield* check(repo, {
              threads: [thread("nested", { worktreePath: folder })],
              headPath: gitHead,
            });
            expect(direct.error?.detail).toContain("'nested'");
            const tracked = yield* check(repo, {
              threads: [thread("tracked")],
              projects: [project(root, projectId, [folder])],
              headPath: gitHead,
            });
            expect(tracked.error?.detail).toContain("'tracked'");
            const reverse = yield* check(folder, {
              threads: [thread("root")],
              projects: [project(repo)],
              headPath: gitHead,
            });
            expect(reverse.error?.detail).toContain("'root'");
          }
          for (const worktreePath of [child, linked]) {
            const result = yield* check(repo, {
              threads: [thread("independent", { worktreePath })],
              headPath: gitHead,
            });
            expect(result.error).toBeNull();
          }
        }),
      ),
  );

  it.effect(
    "discovers child repositories added since the last project sync and respects ignored ones",
    () =>
      scoped((fs, root) =>
        Effect.gen(function* () {
          const repo = path.join(root, "new-repository");
          const ignored = path.join(root, "ignored-repository");
          for (const cwd of [repo, ignored]) {
            yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
            execFileSync("git", ["init", "-q", "-b", "fixture"], { cwd });
          }
          yield* fs.writeFileString(
            path.join(root, "tabs.json"),
            JSON.stringify({ ignoreRepositories: ["ignored-repository"] }),
          );
          const fixture = {
            projects: [project(root)],
            threads: [thread("editing workspace")],
            headPath: gitHead,
          };
          expect((yield* check(path.join(repo, "src"), fixture)).error?.detail).toContain(
            "'editing workspace'",
          );
          expect((yield* check(ignored, fixture)).error).toBeNull();
        }),
      ),
  );
});
