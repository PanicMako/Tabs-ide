import * as nodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadHandoffError,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type Project,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { PeerLinks } from "../PeerLinks.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as PeerHandoffTransport from "./PeerHandoffTransport.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";
import * as ThreadHandoffStore from "./ThreadHandoffStore.ts";

const localEnvId = EnvironmentId.make("env-local");
const peerOperateId = EnvironmentId.make("env-peer-op");
const peerReadId = EnvironmentId.make("env-peer-ro");
const projectId = ProjectId.make("project-1");
const peerProjectId = ProjectId.make("project-peer-1");
const scratchProjectId = ProjectId.make("project-scratch");

const makeFixture = (options?: {
  readonly isScratch?: boolean;
  readonly multiRepo?: boolean;
  readonly runs?: Array<OrchestrationV2Run>;
  readonly messages?: Array<OrchestrationV2ConversationMessage>;
  readonly subagents?: Array<OrchestrationV2Subagent>;
  readonly peerProjects?: Array<{
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
    readonly canonicalKey?: string | null;
  }>;
  readonly importHandler?: (input: unknown) => Effect.Effect<
    {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly created: boolean;
      readonly runId: RunId | null;
    },
    ThreadHandoffError
  >;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-thread-handoff-" });
    const repoRoot = nodePath.join(root, "repo");
    const scratchRoot = nodePath.join(root, "scratch");
    const scratchThreadDir = nodePath.join(scratchRoot, "note-folder");
    yield* fileSystem.makeDirectory(repoRoot, { recursive: true });
    yield* fileSystem.makeDirectory(scratchThreadDir, { recursive: true });
    yield* fileSystem.writeFileString(
      nodePath.join(scratchThreadDir, "notes.md"),
      "scratch notes\n",
    );

    const isScratch = options?.isScratch ?? false;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread-1");
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: isScratch ? scratchProjectId : projectId,
      title: "Fix handoff flow",
      providerInstanceId: ProviderInstanceId.makeUnsafe("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.makeUnsafe("codex"),
        model: "gpt-5",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: isScratch ? null : "main",
      worktreePath: isScratch ? scratchThreadDir : repoRoot,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: null,
      historyOrigin: "native",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    const runs = options?.runs ?? [];
    const messages = options?.messages ?? [];
    const subagents = options?.subagents ?? [];
    const dispatchedCommands: Array<unknown> = [];
    const receiptsSeen = new Set<string>();
    const discardedUploads: Array<string> = [];
    const importedPayloads: Array<unknown> = [];
    const childSubagent = options?.subagents?.find((subagent) => subagent.childThreadId !== null);
    const childThread = childSubagent?.childThreadId
      ? ({
          ...thread,
          id: childSubagent.childThreadId,
          worktreePath: nodePath.join(repoRoot, "worker"),
          branch: "worker-branch",
        } as OrchestrationV2AppThread)
      : null;

    const activeProject: Project = {
      id: isScratch ? scratchProjectId : projectId,
      title: isScratch ? "No project" : "Repo",
      workspaceRoot: isScratch ? scratchRoot : repoRoot,
      defaultModelSelection: null,
      scripts: [],
      trackedFolders: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    } as unknown as Project;

    const peerProjects = options?.peerProjects ?? [
      {
        id: peerProjectId,
        title: "Repo Peer",
        workspaceRoot: "/peer/repo",
        canonicalKey: "github.com/acme/repo",
      },
    ];

    const layer = ThreadHandoff.layer.pipe(
      Layer.provideMerge(ThreadHandoffStore.layerMemory),
      Layer.provideMerge(
        Layer.succeed(PeerHandoffTransport.PeerHandoffTransport, {
          listProjects: () => Effect.succeed({ projects: peerProjects }),
          prepareUpload: () =>
            Effect.succeed({
              attachmentId: "pending-00000000-0000-0000-0000-000000000001-bin",
              relativeUrl: "/api/attachments/upload/tok",
              expiresAt: Date.now() + 60_000,
            }),
          uploadBytes: () => Effect.void,
          discardUpload: (_env, attachmentId) =>
            Effect.sync(() => void discardedUploads.push(attachmentId)),
          importThread: (_env, input) =>
            Effect.sync(() => void importedPayloads.push(input)).pipe(
              Effect.flatMap(() =>
                options?.importHandler
                  ? options.importHandler(input)
                  : Effect.succeed({
                      threadId: ThreadId.make("thread:import:dest"),
                      projectId: input.scratch
                        ? scratchProjectId
                        : (input.projectId ?? peerProjectId),
                      created: true,
                      runId: null,
                    }),
              ),
            ),
          hasInboundThread: () => Effect.succeed(false),
        }),
      ),
      Layer.provideMerge(
        Layer.mock(PeerLinks)({
          list: Effect.succeed([
            {
              environmentId: peerOperateId,
              label: "Workstation",
              access: "operate",
              status: "reachable",
            } as never,
            {
              environmentId: peerReadId,
              label: "Viewer",
              access: "read",
              status: "reachable",
            } as never,
          ]),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(ThreadManagementService.ThreadManagementService, {
          getThreadShell: (id: ThreadId) => Effect.succeed(id === threadId ? thread : null),
          getThreadRecords: (id: ThreadId) =>
            id === threadId
              ? Effect.succeed({ thread, runs, messages, subagents } as never)
              : Effect.fail(new Error("Thread not found") as never),
          listProjectThreads: () => Effect.succeed(childThread ? [thread, childThread] : [thread]),
          dispatch: (cmd: unknown) => Effect.sync(() => void dispatchedCommands.push(cmd)) as never,
          streamDomainEvents: Stream.empty,
        } as never),
      ),
      Layer.provideMerge(
        Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({
          insertIfAbsent: (receipt) =>
            Effect.sync(() => {
              if (receiptsSeen.has(receipt.commandId)) return false;
              receiptsSeen.add(receipt.commandId);
              return true;
            }),
        }),
      ),
      Layer.provideMerge(
        Layer.mock(ProjectService.ProjectService)({
          getById: (id: ProjectId) =>
            Effect.succeed(id === activeProject.id ? Option.some(activeProject) : Option.none()),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
          scratchRoot: Effect.succeed(Option.some(scratchRoot)),
          ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
          folderForThread: () => Effect.succeed(Option.none()),
          namedProjectsRoot: root,
          createNamedProject: () => Effect.die("unused"),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed({ canonicalKey: "github.com/acme/repo" } as never),
        }),
      ),
      Layer.provideMerge(
        Layer.mock(TaskFolders.TaskFolders)({
          findByWorkspacePath: () =>
            Effect.succeed(
              options?.multiRepo
                ? ({ repositories: [{ name: "a" }, { name: "b" }] } as never)
                : null,
            ),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(HandoffGit.HandoffGit, {
          canPack: () => Effect.succeed(true),
          pack: (input) =>
            Effect.gen(function* () {
              const bundlePath = nodePath.join(root, "fake.bundle");
              yield* fileSystem.writeFileString(bundlePath, "bundle-bytes");
              return {
                bundlePath,
                bundleBytes: 12,
                branch: "main",
                tip: "abc123",
                snapshot: "def456",
                baseRemoteUrl: null,
                lfs: false,
                extras: (input.extras ?? []).map((extra) => ({
                  branch: extra.branch,
                  commit: "worker-commit",
                  uncommitted: false,
                })),
              };
            }).pipe(Effect.orDie),
          apply: () => Effect.die("unused"),
        }),
      ),
      Layer.provideMerge(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(localEnvId),
        }),
      ),
      Layer.provideMerge(VcsProcess.layer),
      Layer.provideMerge(NodeServices.layer),
    );

    return {
      threadId,
      scratchThreadDir,
      runs,
      messages,
      subagents,
      dispatchedCommands,
      discardedUploads,
      importedPayloads,
      layer,
      now,
    };
  });

describe("ThreadHandoff", () => {
  it.live(
    "computes peer project matching, ambiguous choices, read-only reason, and multi-repo refusal",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // 1. Canonical key single match + read-only explanation.
          const fx = yield* makeFixture();
          const res = yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            return yield* handoff.options({ threadId: fx.threadId });
          }).pipe(Effect.provide(fx.layer));

          expect(res.scratch).toBeUndefined();
          expect(res.options).toEqual([
            {
              environmentId: peerOperateId,
              label: "Workstation",
              projectId: peerProjectId,
              reason: null,
            },
            {
              environmentId: peerReadId,
              label: "Viewer",
              projectId: null,
              reason:
                "This link only allows reading threads. Re-link with Operate access to move here.",
            },
          ]);

          // 2. Multiple matching projects require selection.
          const secondPeerProject = ProjectId.make("project-peer-2");
          const multiFx = yield* makeFixture({
            peerProjects: [
              {
                id: peerProjectId,
                title: "Clone 1",
                workspaceRoot: "/peer/clone1",
                canonicalKey: "github.com/acme/repo",
              },
              {
                id: secondPeerProject,
                title: "Clone 2",
                workspaceRoot: "/peer/clone2",
                canonicalKey: "github.com/acme/repo",
              },
            ],
          });
          const multiRes = yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            return yield* handoff.options({ threadId: multiFx.threadId });
          }).pipe(Effect.provide(multiFx.layer));
          expect(multiRes.options[0]?.projectSelectionRequired).toBe(true);
          expect(multiRes.options[0]?.projectChoices?.map((c) => c.id)).toEqual([
            peerProjectId,
            secondPeerProject,
          ]);

          // 3. Multi-repo task folder refuses handoff.
          const mrFx = yield* makeFixture({ multiRepo: true });
          const mrRes = yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            return yield* handoff.options({ threadId: mrFx.threadId });
          }).pipe(Effect.provide(mrFx.layer));
          expect(mrRes.options[0]?.reason).toMatch(/multiple repositories/i);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live(
    "queues mid-turn handoff on propose+start, cancels on user follow-up, and completes after turn ends",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const activeRun: OrchestrationV2Run = {
            id: RunId.make("run-1"),
            threadId: ThreadId.make("thread-1"),
            status: "running",
          } as unknown as OrchestrationV2Run;

          const fx = yield* makeFixture({ runs: [activeRun], isScratch: true });
          yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            const store = yield* ThreadHandoffStore.ThreadHandoffStore;

            const proposed = yield* handoff.propose({
              threadId: fx.threadId,
              runId: activeRun.id,
              nodeId: NodeId.make("node-1"),
              input: { environmentId: peerOperateId, continuationPrompt: "keep testing" },
            });
            expect(proposed.state).toBe("proposed");
            const requests = yield* store.listRequests(fx.threadId);
            expect(requests).toHaveLength(1);
            const reqId = requests[0]!.id;

            // Starting while turn runs enters `pending`.
            const pending = yield* handoff.start({
              threadId: fx.threadId,
              environmentId: peerOperateId,
              turnItemId: reqId,
            });
            expect(pending.state).toBe("pending");
            expect(fx.scratchThreadDir).toBeDefined();

            // A user message arriving after `acceptedAt` cancels the pending handoff on settle.
            fx.messages.push({
              id: MessageId.make("msg-after"),
              threadId: fx.threadId,
              role: "user",
              text: "Wait, stay here!",
              createdAt: DateTime.add(now, { seconds: 30 }),
            } as unknown as OrchestrationV2ConversationMessage);
            (activeRun as { status: string }).status = "completed";
            yield* handoff.settle(fx.threadId);
            expect(yield* store.getHandoff(fx.threadId)).toBeNull();
            expect(
              yield* FileSystem.FileSystem.pipe(
                Effect.flatMap((fs) => fs.exists(fx.scratchThreadDir)),
              ),
            ).toBe(true);

            // Re-start when idle: departs immediately and deletes source scratch folder once.
            fx.messages.length = 0;
            const departed = yield* handoff.start({
              threadId: fx.threadId,
              environmentId: peerOperateId,
            });
            expect(departed.state).toBe("departed");
            if (departed.state === "departed") {
              expect(departed.threadId).toBe(ThreadId.make("thread:import:dest"));
            }
            expect(
              yield* FileSystem.FileSystem.pipe(
                Effect.flatMap((fs) => fs.exists(fx.scratchThreadDir)),
              ),
            ).toBe(false);
          }).pipe(Effect.provide(fx.layer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live(
    "recovers confirmingImport after lost reply and refuses fenced or subagent-busy moves",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let failFirstImport = true;
          const fx = yield* makeFixture({
            importHandler: (input) => {
              if (failFirstImport) {
                failFirstImport = false;
                return Effect.fail(
                  new ThreadHandoffError({ reason: "failed", message: "network timeout" }),
                );
              }
              return Effect.succeed({
                threadId: ThreadId.make("thread:import:recovered"),
                projectId: (input as { projectId?: ProjectId }).projectId ?? peerProjectId,
                created: false,
                runId: null,
              });
            },
          });

          yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            const store = yield* ThreadHandoffStore.ThreadHandoffStore;

            // First import fails transiently -> stays departing with confirmingImport: true.
            const err = yield* Effect.flip(
              handoff.start({ threadId: fx.threadId, environmentId: peerOperateId }),
            );
            expect(err.reason).toBe("failed");
            const stored = yield* store.getHandoff(fx.threadId);
            expect(stored?.state).toBe("departing");
            if (stored?.state === "departing") {
              expect(stored.confirmingImport).toBe(true);
              expect(stored.sentBundle?.attachmentId).toBeDefined();
            }

            // Sweep/settle finishes recovery idempotently without discarding or re-packing.
            yield* handoff.settle(fx.threadId);
            const settled = yield* store.getHandoff(fx.threadId);
            expect(settled?.state).toBe("departed");
            expect(fx.discardedUploads).toHaveLength(0);

            // Fenced thread cannot list options or move until adopted.
            yield* store.setImportedMetadata(fx.threadId, {
              linkOrigin: {
                sessionId: "sess-1" as never,
                label: "Laptop",
                access: "operate",
              },
            });
            const fencedErr = yield* Effect.flip(
              handoff.propose({
                threadId: fx.threadId,
                runId: null,
                nodeId: null,
                input: {},
              }),
            );
            expect(fencedErr.reason).toBe("refused");

            yield* handoff.adopt({ threadId: fx.threadId });
            expect((yield* store.getImportedMetadata(fx.threadId))?.linkOrigin?.adopted).toBe(true);
          }).pipe(Effect.provide(fx.layer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.live("resends completed subagent branch metadata after an import failure", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let failFirstImport = true;
        const childThreadId = ThreadId.make("thread-child-completed");
        const fx = yield* makeFixture({
          subagents: [
            {
              id: NodeId.make("sub-completed"),
              threadId: ThreadId.make("thread-1"),
              runId: null,
              parentNodeId: NodeId.make("node-parent"),
              origin: "app_owned",
              status: "completed",
              childThreadId,
              prompt: "done",
              title: "Worker",
              model: null,
              result: "done",
            } as unknown as OrchestrationV2Subagent,
          ],
          importHandler: () => {
            if (failFirstImport) {
              failFirstImport = false;
              return Effect.fail(new ThreadHandoffError({ reason: "failed", message: "offline" }));
            }
            return Effect.succeed({
              threadId: ThreadId.make("thread:import:recovered-branches"),
              projectId: peerProjectId,
              created: false,
              runId: null,
            });
          },
        });
        yield* Effect.gen(function* () {
          const handoff = yield* ThreadHandoff.ThreadHandoff;
          const store = yield* ThreadHandoffStore.ThreadHandoffStore;
          yield* Effect.flip(
            handoff.start({ threadId: fx.threadId, environmentId: peerOperateId }),
          );
          const state = yield* store.getHandoff(fx.threadId);
          expect(state?.state).toBe("departing");
          if (state?.state === "departing") {
            expect(state.sentSubagentBranches).toHaveLength(1);
            expect(state.sentSubagentBranches?.[0]?.branch).toMatch(/^t3code\/moved\//);
            expect(state.sentSubagentBranches?.[0]?.commit).toBe("worker-commit");
          }
          yield* handoff.settle(fx.threadId);
          expect(fx.importedPayloads).toHaveLength(2);
          expect(fx.importedPayloads[1]).toMatchObject({
            subagentBranches: [{ commit: "worker-commit" }],
          });
        }).pipe(Effect.provide(fx.layer));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.live(
    "refuses moving while a subagent is still running and wakes agent on request decline",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fx = yield* makeFixture({
            subagents: [
              {
                id: NodeId.make("sub-1"),
                threadId: ThreadId.make("thread-1"),
                runId: null,
                parentNodeId: NodeId.make("node-1"),
                origin: "app_owned",
                status: "running",
                childThreadId: null,
                prompt: "working",
                title: "Worker",
                model: null,
                result: null,
              } as unknown as OrchestrationV2Subagent,
            ],
          });

          yield* Effect.gen(function* () {
            const handoff = yield* ThreadHandoff.ThreadHandoff;
            const store = yield* ThreadHandoffStore.ThreadHandoffStore;

            const subagentErr = yield* Effect.flip(
              handoff.start({ threadId: fx.threadId, environmentId: peerOperateId }),
            );
            expect(subagentErr.reason).toBe("refused");
            expect(subagentErr.message).toMatch(/subagents/i);

            // Propose and decline -> updates card status and wakes idle agent via message.dispatch.
            const reqId = TurnItemId.makeUnsafe("turn-item:handoff:req-decline");
            const now = yield* DateTime.now;
            yield* store.upsertRequest({
              id: reqId,
              threadId: fx.threadId,
              runId: null,
              nodeId: null,
              environmentId: peerOperateId,
              label: "Workstation",
              handoffStatus: "pending",
              createdAt: now,
              updatedAt: now,
            });
            yield* handoff.cancel({ threadId: fx.threadId, turnItemId: reqId });
            const reqs = yield* store.listRequests(fx.threadId);
            expect(reqs[0]?.handoffStatus).toBe("declined");
            expect(fx.dispatchedCommands.length).toBe(1);
          }).pipe(Effect.provide(fx.layer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
