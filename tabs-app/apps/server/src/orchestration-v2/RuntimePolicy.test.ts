import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  type TaskFolder,
  ThreadId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { unmanagedSettings } from "../policy/managedSettings.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

// Grok's instance offers no Auto-accept edits; the Codex instance advertises no
// restriction.
const grokInstanceId = ProviderInstanceId.make("grok");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [ProviderInstanceId.make("codex-work"), ["auto-accept-edits", "auto"]],
  [ProviderInstanceId.make("codex-read"), ["approval-required"]],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: ProviderDriverKind.make(instanceId.startsWith("codex-") ? "codex" : instanceId),
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const makeRuntimeTestLayer = (
  workspaceRoot = "/project-root",
  trackedFolders: ProjectStore.ProjectRow["trackedFolders"] = [],
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeed(
            Option.some({
              projectId,
              title: "Project",
              workspaceRoot,
              defaultModelSelection: null,
              defaultThreadEnvMode: null,
              autoPull: false,
              faviconPath: null,
              projectIcon: null,
              scripts: [],
              trackedFolders,
              createdAt: "2026-06-21T00:00:00.000Z",
              updatedAt: "2026-06-21T00:00:00.000Z",
              deletedAt: null,
            }),
          ),
      }),
    ),
  );

it.layer(
  makeRuntimeTestLayer().pipe(
    Layer.provide(
      Layer.succeed(ManagedPolicy, {
        settings: unmanagedSettings,
        summary: {
          organization: "Example",
          lockedSettings: [],
          limits: { maxRuntimeMode: "auto-accept-edits" },
        },
      }),
    ),
  ),
)("managed runtime policy", (it) => {
  it.effect("refuses old broad threads and providers without verified native controls", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const old = makeThread({ now, worktreePath: null, runtimeMode: "full-access" });
      const refused = yield* Effect.flip(policy.resolve({ thread: old, modelSelection }));
      assert.include(refused.message, "Example limits agent access");

      const thread = { ...old, runtimeMode: "auto-accept-edits" as const };
      const allowed = yield* policy.resolve({ thread, modelSelection });
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
      const unsupported = yield* Effect.flip(
        policy.resolve({
          thread,
          modelSelection: { instanceId: grokInstanceId, model: "grok" },
        }),
      );
      assert.include(unsupported.message, "cannot enforce");
    }),
  );
});

it.layer(makeRuntimeTestLayer())("RuntimePolicyV2", (it) => {
  it.effect("uses the project root for local-checkout threads", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolved = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: null }),
        modelSelection,
      });
      assert.equal(resolved.cwd, "/project-root");
    }),
  );

  it.effect("prefers a provisioned worktree over the project root", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolved = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: "/project-worktree" }),
        modelSelection,
      });
      assert.equal(resolved.cwd, "/project-worktree");
    }),
  );

  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(
        yield* modeFor(ProviderInstanceId.make("codex-read"), "full-access"),
        "approval-required",
      );
      assert.equal(yield* modeFor(ProviderInstanceId.make("codex-work"), "auto"), "auto");
      const denied = yield* modeFor(ProviderInstanceId.make("codex-work"), "full-access").pipe(
        Effect.flip,
      );
      assert.include(denied.message, "Choose an available permission mode");
      // A provider that advertises no restriction runs every mode as stored.
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );
});

it.live(
  "applies tracked roots to the local checkout and keeps single-repo worktrees isolated",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const temporary = yield* Effect.acquireRelease(
          Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "tabs-runtime-roots-"))),
          (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
        );
        const base = yield* Effect.promise(() => fs.realpath(temporary));
        const workspaceRoot = path.join(base, "project");
        const sibling = path.join(base, "sibling");
        const nested = path.join(workspaceRoot, "nested");
        yield* Effect.promise(() =>
          Promise.all([fs.mkdir(nested, { recursive: true }), fs.mkdir(sibling)]),
        );
        const layer = makeRuntimeTestLayer(workspaceRoot, [
          { path: sibling, name: "Sibling" },
          { path: nested, name: "Nested" },
        ]);
        const resolved = yield* Effect.gen(function* () {
          const policy = yield* RuntimePolicy.RuntimePolicyV2;
          const now = yield* DateTime.now;
          const local = yield* policy.resolve({
            thread: makeThread({ now, worktreePath: null }),
            modelSelection,
          });
          const startup = yield* policy.resolve({
            thread: makeThread({ now, worktreePath: null }),
            modelSelection,
            includeCheckoutInfo: true,
          });
          const worktree = yield* policy.resolve({
            thread: makeThread({ now, worktreePath: "/worktree" }),
            modelSelection,
            includeCheckoutInfo: true,
          });
          return { local, startup, worktree };
        }).pipe(Effect.provide(layer));
        assert.deepEqual(resolved.local.extraRoots, [sibling]);
        assert.isUndefined(resolved.local.checkoutInfo);
        assert.deepEqual(resolved.startup.extraRoots, [sibling]);
        assert.deepEqual(resolved.startup.checkoutInfo?.trackedRoots, [sibling, nested]);
        assert.deepEqual(resolved.worktree.checkoutInfo?.trackedRoots, []);
        assert.isUndefined(resolved.worktree.extraRoots);
      }),
    ),
);

it.live("resolves the latest task-folder repositories when the thread starts another turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const temporary = yield* Effect.acquireRelease(
        Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "tabs-runtime-task-roots-"))),
        (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
      );
      const root = yield* Effect.promise(() => fs.realpath(temporary));
      const projectPath = path.join(root, "project");
      const worktreePath = path.join(root, "sibling");
      yield* Effect.promise(() => Promise.all([fs.mkdir(projectPath), fs.mkdir(worktreePath)]));
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: projectPath });
      let folder: TaskFolder = {
        projectId,
        threadId: thread.id,
        root,
        anchor: "/workspace",
        projectRoot: "/workspace/project",
        projectPath,
        branch: "task",
        projectIsWorktree: true,
        repositories: [],
      };
      const layer = makeRuntimeTestLayer().pipe(
        Layer.provide(
          Layer.mock(TaskFolders.TaskFolders)({
            findByPath: () => Effect.sync(() => folder),
          }),
        ),
      );

      yield* Effect.gen(function* () {
        const policy = yield* RuntimePolicy.RuntimePolicyV2;
        assert.isUndefined((yield* policy.resolve({ thread, modelSelection })).extraRoots);
        folder = {
          ...folder,
          repositories: [
            {
              name: "Sibling",
              repositoryPath: "/workspace/sibling",
              worktreePath,
              baseRef: "main",
            },
          ],
        };
        const startup = yield* policy.resolve({
          thread,
          modelSelection,
          includeCheckoutInfo: true,
        });
        assert.deepEqual(startup.extraRoots, [worktreePath]);
        assert.deepEqual(startup.checkoutInfo?.task, folder);
      }).pipe(Effect.provide(layer));
    }),
  ),
);
