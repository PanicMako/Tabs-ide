import * as path from "node:path";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ThreadId,
  type OrchestrationProjectShell,
} from "@tabs/contracts";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { vi } from "vitest";
import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Settings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { gatherEvidence, runGit } from "./gitEvidence.ts";
import { makeWorkspaceCleanupHandlers } from "./handlers.ts";
import { pathKey } from "../workspace/TaskFolderLayout.ts";
import { readThreadWorktreeRuntimeState } from "./threadWorktree.ts";

vi.mock("./gitEvidence.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gitEvidence.ts")>()),
  runGit: vi.fn(),
  gatherEvidence: vi.fn(async () => ({
    managed: true,
    main: false,
    locked: false,
    missing: false,
    projectRoot: false,
    detached: false,
    error: null,
    branchMerged: true,
    pullRequest: null,
    lastCommitAt: null,
    lastThreadActivityAt: null,
    dirty: false,
    dirtyFileCount: 0,
    ignoredFiles: false,
    unpushedCommits: 0,
    openThreads: 0,
    settledThreads: 0,
    liveSessions: 0,
    runningTerminals: 0,
    lastTerminalActivityAt: null,
    diskBytes: null,
  })),
}));
vi.mock("../workspaceMaintenance.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspaceMaintenance.ts")>()),
  verifyWorktreeRemovalSafety: async () => {},
}));

const home = path.resolve("/tabs-thread-worktree-test");
const trees = path.join(home, "trees");
const checkout = path.join(trees, "task");
const repository = path.join(home, "project");
const gitDir = path.join(repository, ".git");
const input = { threadId: ThreadId.make("owner"), worktreePath: checkout };
const project: OrchestrationProjectShell = {
  id: ProjectId.make("project"),
  title: "Project",
  workspaceRoot: repository,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
};

const withFixture = Effect.fnUntraced(function* (options: { automatic?: boolean } = {}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE orchestration_v2_projection_threads (
    thread_id TEXT PRIMARY KEY, project_id TEXT, payload_json TEXT, archived_at TEXT, deleted_at TEXT
  )`;
  yield* sql`CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, status TEXT)`;
  yield* sql`CREATE TABLE orchestration_v2_projection_runtime_requests (thread_id TEXT, status TEXT)`;
  yield* sql`CREATE TABLE orchestration_v2_projection_provider_sessions (status TEXT, payload_json TEXT)`;
  yield* sql`CREATE TABLE orchestration_v2_effect_outbox (thread_id TEXT, status TEXT)`;
  yield* sql`CREATE TABLE task_folders (root TEXT)`;
  const payload = JSON.stringify({ worktreePath: checkout, branch: "task" });
  yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
    (${input.threadId}, ${project.id}, ${payload}, 'yesterday', NULL)`;

  let head = "preview-head";
  const removals: string[][] = [];
  vi.mocked(runGit)
    .mockReset()
    .mockImplementation(async (cwd, args) => {
      if (args[0] === "worktree" && args[1] === "list") {
        return {
          code: 0,
          stdout:
            `worktree ${repository}\0HEAD main-head\0branch refs/heads/main\0\0` +
            `worktree ${checkout}\0HEAD ${head}\0branch refs/heads/task\0\0`,
        };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        removals.push([cwd, ...args]);
        return { code: 0, stdout: "" };
      }
      if (args.includes("--show-toplevel"))
        return { code: 0, stdout: `${checkout}\n${gitDir}\n${head}\n` };
      if (args.includes("--git-common-dir")) return { code: 0, stdout: `${gitDir}\n` };
      return { code: 1, stdout: "" };
    });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: {
      ...DEFAULT_SERVER_SETTINGS.storageCleanup,
      worktreeOnDelete: options.automatic ?? false,
    },
  };
  const api = yield* makeWorkspaceCleanupHandlers.pipe(
    Effect.provide(
      Layer.mergeAll(
        Path.layer,
        Layer.succeed(ServerConfig.ServerConfig, {
          baseDir: home,
          worktreesDir: trees,
          stateDir: home,
        } as ServerConfig.ServerConfigShape),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          getShell: () => Effect.succeed(Option.some(project)),
          listShells: () => Effect.succeed([project]),
        }),
        Layer.mock(Settings.ServerSettingsService)({ getSettings: Effect.succeed(settings) }),
        Layer.mock(TerminalManager.TerminalManager)({ list: () => Effect.succeed([]) }),
        Layer.mock(GitManager.GitManager)({ invalidateStatus: () => Effect.void }),
      ),
    ),
  );
  return {
    sql,
    api,
    payload,
    removals,
    changeHead: () => {
      head = "new-head";
    },
    markDeleted: sql`UPDATE orchestration_v2_projection_threads SET deleted_at = 'today'
      WHERE thread_id = ${input.threadId}`,
  };
});

const db = NodeSqliteClient.layer({ filename: ":memory:" });

it.effect("removes only the previewed archived thread's checkout after conversation deletion", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture();
    const preview = yield* fixture.api.threadWorktree(input);
    if (preview.status !== "ready") throw new Error(JSON.stringify(preview));
    const apply = { ...input, checkoutId: preview.checkoutId };
    expect((yield* fixture.api.threadWorktree(apply)).status).toBe("kept");
    yield* fixture.markDeleted;
    yield* fixture.sql`INSERT INTO orchestration_v2_effect_outbox VALUES (${input.threadId}, 'succeeded')`;
    expect(yield* fixture.api.threadWorktree(apply)).toEqual({ status: "removed" });
    expect(fixture.removals).toEqual([[repository, "worktree", "remove", "--", checkout]]);
  }).pipe(Effect.provide(db)),
);

it.effect("keeps a checkout if an archived/off-shell thread joins or its Git HEAD changes", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture();
    const preview = yield* fixture.api.threadWorktree(input);
    if (preview.status !== "ready") throw new Error(JSON.stringify(preview));
    const apply = { ...input, checkoutId: preview.checkoutId };
    yield* fixture.markDeleted;
    const gather = vi.mocked(gatherEvidence);
    const clean = gather.getMockImplementation()!;
    gather.mockImplementationOnce(async (...args) => {
      await Effect.runPromise(fixture.sql`INSERT INTO orchestration_v2_projection_threads VALUES
        ('off-shell', ${project.id}, ${fixture.payload}, 'today', NULL)`);
      return clean(...args);
    });
    expect(yield* fixture.api.threadWorktree(apply)).toEqual({
      status: "kept",
      detail: "Another thread uses this worktree.",
    });
    yield* fixture.sql`UPDATE orchestration_v2_projection_threads SET deleted_at = 'today'`;
    fixture.changeHead();
    expect(yield* fixture.api.threadWorktree(apply)).toEqual({
      status: "kept",
      detail: "The checkout changed after you opened the delete dialog.",
    });
    expect(fixture.removals).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("keeps runtime requests and task folders out of the opt-in path", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture();
    yield* fixture.sql`INSERT INTO orchestration_v2_projection_runtime_requests VALUES (${input.threadId}, 'pending')`;
    expect(yield* fixture.api.threadWorktree(input)).toEqual({
      status: "kept",
      detail: "The thread is busy or its workspace changed.",
    });
    yield* fixture.sql`DELETE FROM orchestration_v2_projection_runtime_requests`;
    const preview = yield* fixture.api.threadWorktree(input);
    if (preview.status !== "ready") throw new Error(JSON.stringify(preview));
    yield* fixture.markDeleted;
    yield* fixture.sql`INSERT INTO task_folders VALUES (${checkout})`;
    expect(yield* fixture.api.threadWorktree({ ...input, checkoutId: preview.checkoutId })).toEqual(
      {
        status: "kept",
        detail: "This checkout belongs to a managed task folder.",
      },
    );
    expect(fixture.removals).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("keeps a checkout while deleted threads still have outstanding runtime cleanup", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture();
    const preview = yield* fixture.api.threadWorktree(input);
    if (preview.status !== "ready") throw new Error(JSON.stringify(preview));
    yield* fixture.markDeleted;
    yield* fixture.sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('side-chat', ${project.id}, ${fixture.payload}, NULL, 'today')`;
    yield* fixture.sql`INSERT INTO orchestration_v2_effect_outbox VALUES ('side-chat', 'running')`;
    expect(yield* readThreadWorktreeRuntimeState(pathKey(checkout).replaceAll("\\", "/"))).toBe(
      "pending",
    );
    yield* fixture.sql`UPDATE orchestration_v2_effect_outbox SET status = 'failed'`;
    expect(yield* fixture.api.threadWorktree({ ...input, checkoutId: preview.checkoutId })).toEqual(
      {
        status: "kept",
        detail: "Runtime cleanup for this worktree has not finished successfully.",
      },
    );
    expect(fixture.removals).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("keeps local changes made after the preview", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture();
    const preview = yield* fixture.api.threadWorktree(input);
    if (preview.status !== "ready") throw new Error(JSON.stringify(preview));
    const gather = vi.mocked(gatherEvidence);
    const clean = gather.getMockImplementation()!;
    gather.mockImplementationOnce(async (...args) => ({
      ...(await clean(...args)),
      dirty: true,
      dirtyFileCount: 1,
    }));
    yield* fixture.markDeleted;
    const result = yield* fixture.api.threadWorktree({ ...input, checkoutId: preview.checkoutId });
    expect(result.status === "kept" && result.detail).toContain("uncommitted changes");
    expect(fixture.removals).toEqual([]);
  }).pipe(Effect.provide(db)),
);

it.effect("keeps the manual option unavailable when the project's delete cleanup is active", () =>
  Effect.gen(function* () {
    const fixture = yield* withFixture({ automatic: true });
    expect(yield* fixture.api.threadWorktree(input)).toEqual({
      status: "kept",
      detail: "Automatic worktree cleanup is enabled for this project.",
    });
    expect(fixture.removals).toEqual([]);
  }).pipe(Effect.provide(db)),
);
