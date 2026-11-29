import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointScope,
  ProviderThreadId,
  RunId,
  TaskFolderError,
  ThreadId,
  type TaskFolder,
} from "@tabs/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Base64Url from "@tabs/shared/encoding/Base64Url";
import * as KeyedLock from "@tabs/shared/KeyedLock";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { parseTurnDiffFilesFromNumstat } from "../checkpointing/Diffs.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as IdAllocator from "./IdAllocator.ts";

const CHECKPOINT_REFS_PREFIX = "refs/t3/orchestration-v2/checkpoints";
const ROOT_CHECKPOINT_SCOPE_NAME = "root";

export class CheckpointRootScopePrepareError extends Schema.TaggedError<CheckpointRootScopePrepareError>()(
  "CheckpointRootScopePrepareError",
  {
    threadId: ThreadId,
    runId: RunId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to prepare root checkpoint scope for run ${this.runId}.`;
  }
}

// The provider turn waits on the baseline, so a workspace too slow for this starts without one.
// It bounds only the snapshot: waiting on the lock lets an in-flight capture finish the same ref.
const BASELINE_CAPTURE_BUDGET = "5 seconds";

export class CheckpointScopeEnsureError extends Schema.TaggedError<CheckpointScopeEnsureError>()(
  "CheckpointScopeEnsureError",
  {
    scopeId: CheckpointScopeId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ensure checkpoint scope ${this.scopeId}.`;
  }
}

export class CheckpointBaselineCaptureError extends Schema.TaggedError<CheckpointBaselineCaptureError>()(
  "CheckpointBaselineCaptureError",
  {
    scopeId: CheckpointScopeId,
    ordinalWithinScope: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to capture checkpoint baseline ${this.ordinalWithinScope} for scope ${this.scopeId}.`;
  }
}

export class CheckpointCaptureError extends Schema.TaggedError<CheckpointCaptureError>()(
  "CheckpointCaptureError",
  {
    scopeId: CheckpointScopeId,
    parentCheckpointId: Schema.optional(CheckpointId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to capture checkpoint for scope ${this.scopeId}.`;
  }
}

export class CheckpointRestoreError extends Schema.TaggedError<CheckpointRestoreError>()(
  "CheckpointRestoreError",
  {
    scopeId: CheckpointScopeId,
    checkpointId: CheckpointId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to restore checkpoint ${this.checkpointId} for scope ${this.scopeId}.`;
  }
}

export class CheckpointDeleteStaleRefsError extends Schema.TaggedError<CheckpointDeleteStaleRefsError>()(
  "CheckpointDeleteStaleRefsError",
  {
    scopeId: CheckpointScopeId,
    checkpointIds: Schema.Array(CheckpointId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to delete stale checkpoint refs for scope ${this.scopeId}.`;
  }
}

export const CheckpointServiceV2Error = Schema.Union([
  CheckpointRootScopePrepareError,
  CheckpointScopeEnsureError,
  CheckpointBaselineCaptureError,
  CheckpointCaptureError,
  CheckpointRestoreError,
  CheckpointDeleteStaleRefsError,
]);
export type CheckpointServiceV2Error = typeof CheckpointServiceV2Error.Type;

const isCheckpointRestoreError = Schema.is(CheckpointRestoreError);

export interface CheckpointServiceV2Shape {
  readonly prepareRootRunScope: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly rootNodeId: NodeId;
    readonly providerThreadId: ProviderThreadId;
    readonly cwd: string;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<OrchestrationV2CheckpointScope, CheckpointServiceV2Error>;
  readonly ensureScope: (
    scope: OrchestrationV2CheckpointScope,
  ) => Effect.Effect<OrchestrationV2CheckpointScope, CheckpointServiceV2Error>;
  readonly captureBaseline: (input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly ordinalWithinScope: number;
  }) => Effect.Effect<void, CheckpointServiceV2Error>;
  readonly materializeBaselineCheckpoint: (input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly ordinalWithinScope: number;
    /** Records a missing checkpoint without touching git, for side chats sharing a parent's worktree. */
    readonly forceMissing?: boolean;
  }) => Effect.Effect<OrchestrationV2Checkpoint, CheckpointServiceV2Error>;
  readonly capture: (input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly runId: RunId | null;
    readonly nodeId: NodeId;
    readonly ordinalWithinScope: number;
    readonly appRunOrdinal: number | null;
    readonly capturedAt: DateTime.Utc;
    readonly forceMissing?: boolean;
  }) => Effect.Effect<OrchestrationV2Checkpoint, CheckpointServiceV2Error>;
  readonly restore: (input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly checkpoint: OrchestrationV2Checkpoint;
  }) => Effect.Effect<void, CheckpointServiceV2Error>;
  readonly restoreTask: <A, E, V>(input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly checkpoint: OrchestrationV2Checkpoint;
    readonly projectId: TaskFolder["projectId"];
    readonly validate: (folder: TaskFolder) => Effect.Effect<void, V>;
    readonly rewind: Effect.Effect<A, E>;
  }) => Effect.Effect<A, CheckpointRestoreError | E | V>;
  readonly deleteStaleRefs: (input: {
    readonly scope: OrchestrationV2CheckpointScope;
    readonly checkpoints: ReadonlyArray<OrchestrationV2Checkpoint>;
  }) => Effect.Effect<void, CheckpointServiceV2Error>;
}

export class CheckpointServiceV2 extends Context.Service<
  CheckpointServiceV2,
  CheckpointServiceV2Shape
>()("t3/orchestration-v2/CheckpointService/CheckpointServiceV2") {}

export function checkpointRefForScopeOrdinal(input: {
  readonly scopeId: CheckpointScopeId;
  readonly ordinalWithinScope: number;
}): CheckpointRef {
  const scopeKey = NodeCrypto.createHash("sha256").update(input.scopeId).digest("hex").slice(0, 32);
  return CheckpointRef.make(
    `${CHECKPOINT_REFS_PREFIX}/${Base64Url.encode(scopeKey)}/ordinal/${input.ordinalWithinScope}`,
  );
}

type RepositoryCheckpoint = NonNullable<OrchestrationV2Checkpoint["repositories"]>[number];

function taskCheckouts(folder: TaskFolder) {
  return [
    ...(folder.projectIsWorktree
      ? [
          {
            name: NodePath.basename(folder.projectRoot),
            repositoryPath: folder.projectRoot,
            worktreePath: folder.projectPath,
          },
        ]
      : []),
    ...folder.repositories,
  ].map(({ name, repositoryPath, worktreePath }) => ({
    name,
    repositoryPath,
    checkoutPath: worktreePath,
    pathPrefix: NodePath.relative(folder.projectPath, worktreePath).split(NodePath.sep).join("/"),
  }));
}

function nestedCheckoutPaths(cwd: string, checkouts: ReadonlyArray<{ checkoutPath: string }>) {
  return checkouts.flatMap((checkout) => {
    const relative = NodePath.relative(cwd, checkout.checkoutPath);
    return relative &&
      relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative)
      ? [relative.split(NodePath.sep).join("/")]
      : [];
  });
}

function taskCheckpointRef(scopeId: CheckpointScopeId, repositoryPath: string, ordinal: number) {
  const key = NodeCrypto.createHash("sha256").update(repositoryPath).digest("hex").slice(0, 32);
  const base = checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: ordinal });
  return CheckpointRef.make(
    `${base.replace(/\/ordinal\/\d+$/, "")}/repositories/${key}/ordinal/${ordinal}`,
  );
}

function checkpointIdForScopeOrdinal(
  idAllocator: IdAllocator.IdAllocatorV2Shape,
  input: {
    readonly scopeId: CheckpointScopeId;
    readonly ordinalWithinScope: number;
  },
) {
  return idAllocator.allocate.checkpoint({
    checkpointScopeId: input.scopeId,
    name: String(input.ordinalWithinScope),
  });
}

function makeRootRunScope(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2Shape;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly providerThreadId: ProviderThreadId;
  readonly cwd: string;
  readonly createdAt: DateTime.Utc;
}) {
  return Effect.gen(function* () {
    const scopeId = yield* input.idAllocator.allocate.checkpointScope({
      threadId: input.threadId,
      name: ROOT_CHECKPOINT_SCOPE_NAME,
    });
    return {
      id: scopeId,
      threadId: input.threadId,
      runId: input.runId,
      nodeId: input.rootNodeId,
      parentScopeId: null,
      providerThreadId: input.providerThreadId,
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: input.cwd,
      createdAt: input.createdAt,
    } satisfies OrchestrationV2CheckpointScope;
  });
}

function makeCheckpoint(input: {
  readonly id: CheckpointId;
  readonly scope: OrchestrationV2CheckpointScope;
  readonly runId: RunId | null;
  readonly nodeId: NodeId;
  readonly parentCheckpointId: CheckpointId | null;
  readonly ordinalWithinScope: number;
  readonly appRunOrdinal: number | null;
  readonly ref: CheckpointRef;
  readonly status: OrchestrationV2Checkpoint["status"];
  readonly files: OrchestrationV2Checkpoint["files"];
  readonly repositories?: OrchestrationV2Checkpoint["repositories"];
  readonly capturedAt: DateTime.Utc;
}): OrchestrationV2Checkpoint {
  return {
    id: input.id,
    threadId: input.scope.threadId,
    scopeId: input.scope.id,
    runId: input.runId,
    nodeId: input.nodeId,
    parentCheckpointId: input.parentCheckpointId,
    ordinalWithinScope: input.ordinalWithinScope,
    appRunOrdinal: input.appRunOrdinal,
    ref: input.ref,
    status: input.status,
    files: input.files,
    ...(input.repositories !== undefined ? { repositories: input.repositories } : {}),
    capturedAt: input.capturedAt,
  };
}

export const layer: Layer.Layer<
  CheckpointServiceV2,
  never,
  CheckpointStore.CheckpointStore | IdAllocator.IdAllocatorV2
> = Layer.effect(
  CheckpointServiceV2,
  Effect.gen(function* () {
    const checkpointStore = yield* CheckpointStore.CheckpointStore;
    const taskFolders = yield* Effect.serviceOption(TaskFolders.TaskFolders);
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const workspaceLocks = yield* KeyedLock.make<string>();
    const withWorkspaceLock = <A, E, R>(cwd: string, effect: Effect.Effect<A, E, R>) =>
      workspaceLocks.withLock(cwd, effect);

    const isGitCheckpointable = (cwd: string) =>
      checkpointStore.isGitRepository(cwd).pipe(Effect.orElseSucceed(() => false));

    const ensureScope: CheckpointServiceV2Shape["ensureScope"] = (scope) => Effect.succeed(scope);

    const findTask = (cwd: string) =>
      taskFolders._tag === "Some"
        ? taskFolders.value.findByWorkspacePath(cwd)
        : Effect.succeed(null);

    const captureTask = (
      task: TaskFolder,
      scopeId: CheckpointScopeId,
      ordinal: number,
      mode: "baseline" | "capture" | "lookup",
    ) => {
      const checkouts = taskCheckouts(task);
      return Effect.forEach(
        checkouts,
        (checkout) =>
          Effect.gen(function* () {
            const ref = taskCheckpointRef(scopeId, checkout.repositoryPath, ordinal);
            const cwd = checkout.checkoutPath;
            if (!(yield* isGitCheckpointable(cwd))) return null;
            const exists = yield* checkpointStore.hasCheckpointRef({ cwd, checkpointRef: ref });
            if (mode === "lookup" && !exists) return null;
            if (mode === "capture" || (mode === "baseline" && !exists)) {
              const excludedPaths = nestedCheckoutPaths(cwd, checkouts);
              yield* checkpointStore.captureCheckpoint({ cwd, checkpointRef: ref, excludedPaths });
            }
            const previous = taskCheckpointRef(
              scopeId,
              checkout.repositoryPath,
              Math.max(0, ordinal - 1),
            );
            const previousRef =
              ordinal > 0 &&
              (yield* checkpointStore.hasCheckpointRef({ cwd, checkpointRef: previous }))
                ? previous
                : null;
            return { ...checkout, ref, previousRef } satisfies RepositoryCheckpoint;
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("task checkpoint repository unavailable", {
                cwd: checkout.checkoutPath,
                scopeId,
                ordinal,
                cause: String(cause),
              }).pipe(Effect.as(null)),
            ),
          ),
        { concurrency: 4 },
      ).pipe(Effect.map((results) => results.filter((entry) => entry !== null)));
    };

    const captureBaseline: CheckpointServiceV2Shape["captureBaseline"] = (input) =>
      withWorkspaceLock(
        input.scope.cwd,
        Effect.gen(function* () {
          const task = yield* findTask(input.scope.cwd);
          if (task) {
            yield* captureTask(task, input.scope.id, input.ordinalWithinScope, "baseline").pipe(
              Effect.timeout(BASELINE_CAPTURE_BUDGET),
            );
            return;
          }
          if (!(yield* isGitCheckpointable(input.scope.cwd))) {
            return;
          }

          const checkpointRef = checkpointRefForScopeOrdinal({
            scopeId: input.scope.id,
            ordinalWithinScope: input.ordinalWithinScope,
          });
          const exists = yield* checkpointStore.hasCheckpointRef({
            cwd: input.scope.cwd,
            checkpointRef,
          });
          if (exists) {
            return;
          }

          yield* checkpointStore
            .captureCheckpoint({
              cwd: input.scope.cwd,
              checkpointRef,
            })
            .pipe(Effect.timeout(BASELINE_CAPTURE_BUDGET));
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new CheckpointBaselineCaptureError({
              scopeId: input.scope.id,
              ordinalWithinScope: input.ordinalWithinScope,
              cause,
            }),
        ),
      );

    const materializeBaselineCheckpoint: CheckpointServiceV2Shape["materializeBaselineCheckpoint"] =
      (input) =>
        withWorkspaceLock(
          input.scope.cwd,
          Effect.gen(function* () {
            const checkpointRef = checkpointRefForScopeOrdinal({
              scopeId: input.scope.id,
              ordinalWithinScope: input.ordinalWithinScope,
            });
            const checkpointId = yield* checkpointIdForScopeOrdinal(idAllocator, {
              scopeId: input.scope.id,
              ordinalWithinScope: input.ordinalWithinScope,
            });
            const task = input.forceMissing ? null : yield* findTask(input.scope.cwd);
            const repositories = task
              ? yield* captureTask(task, input.scope.id, input.ordinalWithinScope, "lookup")
              : undefined;
            const checkpointable =
              input.forceMissing === true ? false : yield* isGitCheckpointable(input.scope.cwd);
            const available =
              repositories !== undefined
                ? repositories.length > 0
                : checkpointable
                  ? yield* checkpointStore
                      .hasCheckpointRef({
                        cwd: input.scope.cwd,
                        checkpointRef,
                      })
                      .pipe(
                        Effect.catch((cause) =>
                          Effect.logWarning("orchestration V2 baseline ref lookup failed", {
                            scopeId: input.scope.id,
                            checkpointRef,
                            cause: String(cause),
                          }).pipe(Effect.as(false)),
                        ),
                      )
                  : false;
            return makeCheckpoint({
              id: checkpointId,
              scope: input.scope,
              runId: null,
              nodeId: input.scope.nodeId,
              parentCheckpointId: null,
              ordinalWithinScope: input.ordinalWithinScope,
              appRunOrdinal: null,
              ref:
                repositories?.find((repository) => repository.pathPrefix === "")?.ref ??
                checkpointRef,
              status: available ? "ready" : "missing",
              files: [],
              repositories,
              capturedAt: input.scope.createdAt,
            });
          }),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new CheckpointCaptureError({
                scopeId: input.scope.id,
                cause,
              }),
          ),
        );

    const capture: CheckpointServiceV2Shape["capture"] = (input) =>
      withWorkspaceLock(
        input.scope.cwd,
        Effect.gen(function* () {
          const checkpointId = yield* checkpointIdForScopeOrdinal(idAllocator, {
            scopeId: input.scope.id,
            ordinalWithinScope: input.ordinalWithinScope,
          });
          const parentCheckpointId =
            input.ordinalWithinScope > 0
              ? yield* checkpointIdForScopeOrdinal(idAllocator, {
                  scopeId: input.scope.id,
                  ordinalWithinScope: input.ordinalWithinScope - 1,
                })
              : null;
          const checkpointRef = checkpointRefForScopeOrdinal({
            scopeId: input.scope.id,
            ordinalWithinScope: input.ordinalWithinScope,
          });
          const previousCheckpointRef = checkpointRefForScopeOrdinal({
            scopeId: input.scope.id,
            ordinalWithinScope: Math.max(0, input.ordinalWithinScope - 1),
          });

          const task = input.forceMissing ? null : yield* findTask(input.scope.cwd);
          if (task) {
            const repositories = yield* captureTask(
              task,
              input.scope.id,
              input.ordinalWithinScope,
              "capture",
            );
            const files = yield* Effect.forEach(
              repositories,
              (repository) =>
                repository.previousRef === null
                  ? Effect.succeed([])
                  : checkpointStore
                      .diffCheckpoints({
                        cwd: repository.repositoryPath,
                        fromCheckpointRef: repository.previousRef,
                        toCheckpointRef: repository.ref,
                        fallbackFromToHead: false,
                        ignoreWhitespace: false,
                        format: "numstat",
                      })
                      .pipe(
                        Effect.map((diff) =>
                          parseTurnDiffFilesFromNumstat(diff).map((file) => ({
                            ...file,
                            kind: "modified" as const,
                            path: repository.pathPrefix
                              ? `${repository.pathPrefix}/${file.path}`
                              : file.path,
                          })),
                        ),
                        Effect.orElseSucceed(() => []),
                      ),
              { concurrency: 4 },
            );
            return makeCheckpoint({
              id: checkpointId,
              scope: input.scope,
              runId: input.runId,
              nodeId: input.nodeId,
              parentCheckpointId,
              ordinalWithinScope: input.ordinalWithinScope,
              appRunOrdinal: input.appRunOrdinal,
              ref:
                repositories.find((repository) => repository.pathPrefix === "")?.ref ??
                checkpointRef,
              status:
                repositories.length > 0 && repositories.length === taskCheckouts(task).length
                  ? "ready"
                  : "error",
              files: files.flat(),
              repositories,
              capturedAt: input.capturedAt,
            });
          }

          if (input.forceMissing === true || !(yield* isGitCheckpointable(input.scope.cwd))) {
            return makeCheckpoint({
              id: checkpointId,
              scope: input.scope,
              runId: input.runId,
              nodeId: input.nodeId,
              parentCheckpointId,
              ordinalWithinScope: input.ordinalWithinScope,
              appRunOrdinal: input.appRunOrdinal,
              ref: checkpointRef,
              status: "missing",
              files: [],
              capturedAt: input.capturedAt,
            });
          }

          const captured = yield* checkpointStore
            .captureCheckpoint({
              cwd: input.scope.cwd,
              checkpointRef,
            })
            .pipe(
              Effect.as(true),
              Effect.catch((cause) =>
                Effect.logWarning("orchestration V2 checkpoint capture failed", {
                  scopeId: input.scope.id,
                  checkpointRef,
                  cause: String(cause),
                }).pipe(Effect.as(false)),
              ),
            );

          if (!captured) {
            return makeCheckpoint({
              id: checkpointId,
              scope: input.scope,
              runId: input.runId,
              nodeId: input.nodeId,
              parentCheckpointId,
              ordinalWithinScope: input.ordinalWithinScope,
              appRunOrdinal: input.appRunOrdinal,
              ref: checkpointRef,
              status: "error",
              files: [],
              capturedAt: input.capturedAt,
            });
          }

          const previousExists = yield* checkpointStore
            .hasCheckpointRef({
              cwd: input.scope.cwd,
              checkpointRef: previousCheckpointRef,
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("orchestration V2 previous checkpoint ref lookup failed", {
                  scopeId: input.scope.id,
                  checkpointRef: previousCheckpointRef,
                  cause: String(cause),
                }).pipe(Effect.as(false)),
              ),
            );
          const files = previousExists
            ? yield* checkpointStore
                .diffCheckpoints({
                  cwd: input.scope.cwd,
                  fromCheckpointRef: previousCheckpointRef,
                  toCheckpointRef: checkpointRef,
                  fallbackFromToHead: false,
                  ignoreWhitespace: false,
                  format: "numstat",
                })
                .pipe(
                  Effect.map((diff) =>
                    parseTurnDiffFilesFromNumstat(diff).map((file) => ({
                      path: file.path,
                      kind: "modified",
                      additions: file.additions,
                      deletions: file.deletions,
                    })),
                  ),
                  Effect.catch((cause) =>
                    Effect.logWarning("orchestration V2 checkpoint diff summary failed", {
                      scopeId: input.scope.id,
                      checkpointRef,
                      cause: String(cause),
                    }).pipe(Effect.as([])),
                  ),
                )
            : [];

          return makeCheckpoint({
            id: checkpointId,
            scope: input.scope,
            runId: input.runId,
            nodeId: input.nodeId,
            parentCheckpointId,
            ordinalWithinScope: input.ordinalWithinScope,
            appRunOrdinal: input.appRunOrdinal,
            ref: checkpointRef,
            status: "ready",
            files,
            capturedAt: input.capturedAt,
          });
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new CheckpointCaptureError({
              scopeId: input.scope.id,
              cause,
            }),
        ),
      );

    const restore: CheckpointServiceV2Shape["restore"] = (input) =>
      withWorkspaceLock(
        input.scope.cwd,
        Effect.gen(function* () {
          if (input.checkpoint.status !== "ready") {
            return yield* new CheckpointRestoreError({
              scopeId: input.scope.id,
              checkpointId: input.checkpoint.id,
              cause: `Checkpoint status is ${input.checkpoint.status}.`,
            });
          }

          const restored = yield* checkpointStore.restoreCheckpoint({
            cwd: input.scope.cwd,
            checkpointRef: input.checkpoint.ref,
            fallbackToHead: false,
          });
          if (!restored) {
            return yield* new CheckpointRestoreError({
              scopeId: input.scope.id,
              checkpointId: input.checkpoint.id,
              cause: "Checkpoint ref is unavailable.",
            });
          }
        }),
      ).pipe(
        Effect.mapError((cause) =>
          isCheckpointRestoreError(cause)
            ? cause
            : new CheckpointRestoreError({
                scopeId: input.scope.id,
                checkpointId: input.checkpoint.id,
                cause,
              }),
        ),
      );

    const restoreTask: CheckpointServiceV2Shape["restoreTask"] = (input) => {
      const failure = (cause: unknown) =>
        new CheckpointRestoreError({
          scopeId: input.scope.id,
          checkpointId: input.checkpoint.id,
          cause,
        });
      if (taskFolders._tag === "None") return Effect.fail(failure("Task folders are unavailable."));
      const key = { projectId: input.projectId, threadId: input.scope.threadId };
      return taskFolders.value
        .withRestoredFolder(key, (folder) =>
          withWorkspaceLock(
            input.scope.cwd,
            Effect.gen(function* () {
              if (input.scope.cwd !== folder.projectPath || input.checkpoint.status !== "ready") {
                return yield* failure(
                  "The checkpoint does not belong to the thread's task folder.",
                );
              }
              yield* input.validate(folder);
              const checkouts = taskCheckouts(folder);
              const targets = yield* Effect.forEach(
                input.checkpoint.repositories ?? [],
                (repository) =>
                  Effect.gen(function* () {
                    const checkout = checkouts.find(
                      (entry) =>
                        entry.repositoryPath === repository.repositoryPath &&
                        entry.checkoutPath === repository.checkoutPath,
                    );
                    if (
                      !checkout ||
                      repository.ref !==
                        taskCheckpointRef(
                          input.scope.id,
                          checkout.repositoryPath,
                          input.checkpoint.ordinalWithinScope,
                        )
                    ) {
                      return yield* failure("The checkpoint does not match a registered checkout.");
                    }
                    const target = {
                      cwd: checkout.checkoutPath,
                      checkpointRef: repository.ref,
                      excludedPaths: nestedCheckoutPaths(checkout.checkoutPath, checkouts),
                    };
                    if (
                      !(yield* checkpointStore
                        .hasCheckpointRef(target)
                        .pipe(Effect.mapError(failure)))
                    ) {
                      return yield* failure(`The checkpoint for ${checkout.name} is unavailable.`);
                    }
                    return target;
                  }),
              );
              if (
                targets.length === 0 ||
                new Set(targets.map(({ cwd }) => cwd)).size !== targets.length
              ) {
                return yield* failure(
                  "The task checkpoint does not contain distinct repository snapshots.",
                );
              }

              const backups: CheckpointStore.RestoreCheckpointInput[] = [];
              const changed: CheckpointStore.RestoreCheckpointInput[] = [];
              return yield* Effect.gen(function* () {
                for (const target of targets) {
                  const backup = {
                    ...target,
                    checkpointRef: CheckpointRef.make(
                      target.checkpointRef.replace("/ordinal/", "/pre-rewind/"),
                    ),
                  };
                  if (
                    yield* checkpointStore.hasCheckpointRef(backup).pipe(Effect.mapError(failure))
                  ) {
                    return yield* failure(
                      `An earlier rewind left a recovery snapshot at ${backup.checkpointRef}.`,
                    );
                  }
                  yield* checkpointStore.captureCheckpoint(backup).pipe(Effect.mapError(failure));
                  backups.push(backup);
                }
                yield* Effect.forEach(targets, (target, index) =>
                  Effect.gen(function* () {
                    changed.push(backups[index]!);
                    if (
                      !(yield* checkpointStore
                        .restoreCheckpoint(target)
                        .pipe(Effect.mapError(failure)))
                    ) {
                      return yield* failure(`The checkpoint at ${target.cwd} is unavailable.`);
                    }
                  }),
                ).pipe(Effect.uninterruptible);
                return yield* input.rewind;
              }).pipe(
                Effect.onExit((exit) =>
                  Effect.gen(function* () {
                    const retained = new Set<CheckpointRef>();
                    if (Exit.isFailure(exit)) {
                      for (const backup of changed.toReversed()) {
                        const recovery = yield* Effect.exit(
                          checkpointStore.restoreCheckpoint(backup),
                        );
                        if (Exit.isFailure(recovery) || !recovery.value) {
                          retained.add(backup.checkpointRef);
                          yield* Effect.logWarning(
                            "Task checkpoint rewind could not restore the recovery snapshot",
                            {
                              cwd: backup.cwd,
                              recoveryRef: backup.checkpointRef,
                            },
                          );
                        }
                      }
                    }
                    for (const backup of backups) {
                      if (!retained.has(backup.checkpointRef)) {
                        yield* checkpointStore
                          .deleteCheckpointRefs({
                            cwd: backup.cwd,
                            checkpointRefs: [backup.checkpointRef],
                          })
                          .pipe(Effect.ignore);
                      }
                    }
                  }),
                ),
              );
            }),
          ),
        )
        .pipe(
          Effect.mapError((error) => (error instanceof TaskFolderError ? failure(error) : error)),
        );
    };

    const deleteStaleRefs: CheckpointServiceV2Shape["deleteStaleRefs"] = (input) =>
      withWorkspaceLock(
        input.scope.cwd,
        Effect.gen(function* () {
          const byRepository = new Map<string, CheckpointRef[]>();
          for (const checkpoint of input.checkpoints) {
            const references = checkpoint.repositories ?? [
              { repositoryPath: input.scope.cwd, ref: checkpoint.ref },
            ];
            for (const { repositoryPath, ref } of references) {
              const list = byRepository.get(repositoryPath) ?? [];
              list.push(ref);
              byRepository.set(repositoryPath, list);
            }
          }
          for (const [cwd, checkpointRefs] of byRepository) {
            yield* checkpointStore.deleteCheckpointRefs({ cwd, checkpointRefs });
          }
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new CheckpointDeleteStaleRefsError({
              scopeId: input.scope.id,
              checkpointIds: input.checkpoints.map((checkpoint) => checkpoint.id),
              cause,
            }),
        ),
      );

    return CheckpointServiceV2.of({
      prepareRootRunScope: (input) =>
        makeRootRunScope({ ...input, idAllocator }).pipe(
          Effect.mapError(
            (cause) =>
              new CheckpointRootScopePrepareError({
                threadId: input.threadId,
                runId: input.runId,
                cause,
              }),
          ),
        ),
      ensureScope,
      captureBaseline,
      materializeBaselineCheckpoint,
      capture,
      restore,
      restoreTask,
      deleteStaleRefs,
    } satisfies CheckpointServiceV2Shape);
  }),
);
