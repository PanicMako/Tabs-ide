import { execFile } from "node:child_process";
import * as nodePath from "node:path";
import { promisify } from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  PEER_HANDOFF_DISCARD_UPLOAD_PATH,
  PEER_HANDOFF_IMPORT_PATH,
  PEER_HANDOFF_PREPARE_UPLOAD_PATH,
  PEER_HANDOFF_PROJECTS_PATH,
  PEER_RECEIVE_THREAD_PATH,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type ModelSelection,
  type PeerLink,
  type Project,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Etag from "effect/unstable/http/Etag";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it } from "@effect/vitest";

import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../config.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import { layerAttachmentUploadRoute } from "../../http.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpSessionRegistryTestkit from "../../mcp/McpSessionRegistry.testkit.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as threadAccess from "../../mcp/threadAccess.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import { importedMessageEvents } from "../../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "../../orchestration-v2/ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ManagedPolicy } from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import type { ProviderInstance } from "../../provider/ProviderDriver.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "../PeerLinks.ts";
import * as PeerThreadOwnership from "../PeerThreadOwnership.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as PeerHandoffHttp from "./PeerHandoffHttp.ts";
import * as PeerHandoffTransport from "./PeerHandoffTransport.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";
import * as ThreadHandoffStore from "./ThreadHandoffStore.ts";

const execFileAsync = promisify(execFile);

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.promise(async () => {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Handoff Test",
        GIT_AUTHOR_EMAIL: "handoff@tabs.test",
        GIT_COMMITTER_NAME: "Handoff Test",
        GIT_COMMITTER_EMAIL: "handoff@tabs.test",
      },
    });
    return stdout.trim();
  });

const envA = EnvironmentId.make("env-host-a");
const envB = EnvironmentId.make("env-host-b");
const envReadOnly = EnvironmentId.make("env-host-ro");
const tokenOperate = "e2e-operate-token";
const tokenOtherOperate = "e2e-other-operate-token";
const tokenReadOnly = "e2e-readonly-token";
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection: ModelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
};

const makeProviderLayers = () => {
  const orchestrationAdapter = {
    instanceId: modelSelection.instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("sessions not needed for E2E fixture"),
  } as ProviderAdapterV2Shape;
  const providerInstance = {
    instanceId: modelSelection.instanceId,
    driverKind: driver,
    continuationIdentity: {
      driverKind: driver,
      continuationKey: "codex:e2e",
    },
    displayName: "Codex E2E",
    enabled: true,
    snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
    orchestrationAdapter,
    textGeneration: {} as ProviderInstance["textGeneration"],
  } satisfies ProviderInstance;

  return Layer.mergeAll(
    Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
      getInstance: (id) => Effect.succeed(id === providerInstanceId ? providerInstance : undefined),
      listInstances: Effect.succeed([providerInstance]),
      listUnavailable: Effect.succeed([]),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.never,
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed([]),
    }),
  );
};

interface HostFixture {
  readonly run: <A, E, R>(effect: Effect.Effect<A, E, R>) => Promise<A>;
  readonly httpHandler?: (request: Request, ctx: Context.Context<never>) => Promise<Response>;
  readonly dispose: () => Promise<void>;
  readonly projectId: ProjectId;
}

const buildHostFixture = Effect.fn("ThreadHandoffE2E.buildHost")(function* (options: {
  readonly envId: EnvironmentId;
  readonly rootDir: string;
  readonly repoRoot: string;
  readonly canonicalKey: string;
  readonly peerLinks?: ReadonlyArray<{
    readonly link: PeerLink;
    readonly baseUrl: string;
    readonly bearerToken: string;
  }>;
  readonly peerFetch?: typeof globalThis.fetch;
  readonly exposeInboundHttp?: boolean;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const stateDir = nodePath.join(options.rootDir, "state");
  const attachmentsDir = nodePath.join(options.rootDir, "attachments");
  const secretsDir = nodePath.join(options.rootDir, "secrets");
  const worktreesDir = nodePath.join(options.rootDir, "worktrees");
  const scratchRoot = nodePath.join(options.rootDir, "scratch");
  for (const dir of [stateDir, attachmentsDir, secretsDir, worktreesDir, scratchRoot]) {
    yield* fileSystem.makeDirectory(dir, { recursive: true });
  }

  const baseConfig = yield* Effect.gen(function* () {
    return yield* ServerConfig.ServerConfig;
  }).pipe(Effect.provide(ServerConfig.layerTest(options.rootDir, { prefix: `${options.envId}-` })));
  const configLayer = ServerConfig.layer({
    ...baseConfig,
    stateDir,
    attachmentsDir,
    secretsDir,
    worktreesDir,
  });

  const now = yield* DateTime.now;
  const projectId = ProjectId.make(`project:${options.envId}`);
  const scratchProjectId = ProjectId.make(`scratch:${options.envId}`);
  const projects: Array<Project> = [
    {
      id: projectId,
      title: "Repo Alpha",
      workspaceRoot: options.repoRoot,
      defaultModelSelection: modelSelection,
      scripts: [],
      trackedFolders: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    } as unknown as Project,
    {
      id: scratchProjectId,
      title: "No project",
      workspaceRoot: scratchRoot,
      defaultModelSelection: null,
      scripts: [],
      trackedFolders: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    } as unknown as Project,
  ];

  const layerGitVcsDriver = GitVcsDriver.layer.pipe(
    Layer.provide(VcsProcess.layer),
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  const layerVcs = Layer.mergeAll(
    layerGitVcsDriver,
    VcsDriverRegistry.layer.pipe(
      Layer.provideMerge(layerGitVcsDriver),
      Layer.provide(VcsProcess.layer),
      Layer.provide(configLayer),
      Layer.provide(NodeServices.layer),
    ),
    VcsProcess.layer,
  );
  const layerCheckpoint = CheckpointStore.layer.pipe(Layer.provide(layerVcs));
  const layerProjectService = Layer.succeed(ProjectService.ProjectService, {
    snapshot: Effect.succeed({ snapshotSequence: 1, projects }),
    getById: (id: ProjectId) =>
      Effect.succeed(Option.fromUndefinedOr(projects.find((p) => p.id === id))),
  } as never);
  const layerRepoIdentity = Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
    resolve: (cwd: string) =>
      Effect.succeed(
        cwd === options.repoRoot || cwd.startsWith(worktreesDir)
          ? ({ canonicalKey: options.canonicalKey } as never)
          : null,
      ),
  });
  const layerManagedFolders = Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
    scratchRoot: Effect.succeed(Option.some(scratchRoot)),
    ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
    folderForThread: (input: { readonly threadId: ThreadId }) =>
      Effect.succeed(Option.some(nodePath.join(scratchRoot, input.threadId))),
    namedProjectsRoot: options.rootDir,
    createNamedProject: () => Effect.die("unused"),
  });

  const peerLinkMap = new Map<EnvironmentId, PeerLink>(
    (options.peerLinks ?? []).map((entry) => [entry.link.environmentId, entry.link]),
  );
  const peerResolvedMap = new Map(
    (options.peerLinks ?? []).map((entry) => [
      entry.link.environmentId,
      {
        link: entry.link,
        origin: entry.baseUrl,
        token: Redacted.make(entry.bearerToken),
      },
    ]),
  );
  const layerPeerLinks = Layer.succeed(PeerLinks, {
    list: Effect.sync(() => [...peerLinkMap.values()]),
    get: (id: EnvironmentId) => Effect.sync(() => peerLinkMap.get(id) ?? null),
    resolve: (id: EnvironmentId) =>
      Effect.sync(() => {
        const entry = peerResolvedMap.get(id);
        return entry ?? null;
      }),
  } as never);

  const sessionOperate = {
    sessionId: AuthSessionId.make(`session-operate-${options.envId}`),
    subject: PEER_LINK_SUBJECT,
    method: "bearer-access-token" as const,
    scopes: [AuthPeerReadScope, AuthPeerOperateScope],
    issuedAt: now,
    expiresAt: DateTime.add(now, { hours: 1 }),
    revokedAt: null,
  };
  const sessionOtherOperate = {
    ...sessionOperate,
    sessionId: AuthSessionId.make(`session-other-${options.envId}`),
  };
  const sessionReadOnly = {
    ...sessionOperate,
    sessionId: AuthSessionId.make(`session-readonly-${options.envId}`),
    scopes: [AuthPeerReadScope],
  };

  const layerEnvAuth = Layer.succeed(EnvironmentAuth, {
    authenticateHttpRequest: (request: {
      readonly headers: Record<string, string | undefined>;
    }) => {
      const auth = request.headers.authorization;
      if (auth === `Bearer ${tokenOperate}`) return Effect.succeed(sessionOperate);
      if (auth === `Bearer ${tokenOtherOperate}`) return Effect.succeed(sessionOtherOperate);
      if (auth === `Bearer ${tokenReadOnly}`) return Effect.succeed(sessionReadOnly);
      return Effect.fail({ _tag: "ServerAuthInvalidCredentialError" } as never);
    },
    listSessions: () =>
      Effect.succeed([
        {
          sessionId: sessionOperate.sessionId,
          token: "",
          method: "bearer-access-token" as const,
          subject: PEER_LINK_SUBJECT,
          scopes: sessionOperate.scopes,
          client: { label: "Peer Workstation", platform: "darwin" },
        },
      ]),
  } as never);

  const layerBase = Layer.mergeAll(
    configLayer,
    NodeServices.layer,
    NodeCrypto.layer,
    SqlitePersistence.layerMemory,
    ServerSettingsService.layerTest({
      ...DEFAULT_SERVER_SETTINGS,
      linkedEnvironmentsEnabled: true,
    }),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(options.envId),
    } as never),
    Layer.succeed(ManagedPolicy, {
      managedSettings: null,
      peerLinksDisabled: false,
      cloudConnectDisabled: false,
    } as never),
    layerEnvAuth,
    layerPeerLinks,
    layerProjectService,
    layerRepoIdentity,
    layerManagedFolders,
    layerVcs,
    layerCheckpoint,
    makeProviderLayers(),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      headPath: () => Effect.succeed(null),
      pruneWorktrees: () => Effect.void,
      createWorktree: () => Effect.succeed({} as never),
    }),
    Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
      resolveLink: () => Effect.die("unused"),
    }),
    Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
    Layer.mock(SecretRequests.SecretRequests)({}),
    McpSessionRegistryTestkit.layer,
  );

  const layerTaskFolders = TaskFolders.layer.pipe(Layer.provide(TaskFolderStore.layer));

  const layerCore = Layer.mergeAll(
    RuntimeLayer.layer,
    RuntimeLayer.layerEventInfrastructure,
    RuntimeLayer.layerEventSink,
    CommandReceiptStore.layerFromApplicationReceipts.pipe(
      Layer.provide(RuntimeLayer.layerEventInfrastructure),
    ),
    ProjectStore.layer,
    ProjectionStore.layer,
    EffectOutbox.layer,
    ThreadCommandExecutor.layer,
    ThreadHandoffStore.layer,
    PendingUploadOwners.layer,
    PeerThreadOwnership.layer,
    ServerSecretStore.layer,
    layerTaskFolders,
    TaskFolderStore.layer,
    ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
  ).pipe(Layer.provideMerge(layerBase));

  const fetchLayer =
    options.peerFetch !== undefined
      ? Layer.succeed(
          FetchHttpClient.Fetch,
          Object.assign(options.peerFetch, { preconnect: () => {} }),
        )
      : FetchHttpClient.layer;

  const layerHandoffDeps = Layer.mergeAll(HandoffGit.layer, PeerHandoffTransport.layerHttp).pipe(
    Layer.provideMerge(fetchLayer),
    Layer.provideMerge(layerCore),
  );

  const layerImportDeps = Layer.mergeAll(ThreadImportService.layer, HandoffImport.layer).pipe(
    Layer.provideMerge(layerHandoffDeps),
  );

  const layerServices = Layer.mergeAll(ThreadHandoff.layer, OrchestratorMcpService.layer).pipe(
    Layer.provideMerge(layerImportDeps),
    Layer.provideMerge(NodeServices.layer),
  );

  const memoMap = Layer.makeMemoMapUnsafe();
  const runtime = ManagedRuntime.make(Layer.orDie(layerServices), { memoMap });

  // Seed project rows in ProjectStoreV2 so Orchestrator thread.create validates project existence.
  yield* Effect.promise(() =>
    runtime.runPromise(
      Effect.flatMap(ProjectStore.ProjectStoreV2, (projectStore) =>
        Effect.forEach(projects, (proj) =>
          projectStore.apply({
            sequence: 0,
            eventId: EventId.make(`seed:${proj.id}`),
            aggregateKind: "project",
            aggregateId: proj.id,
            occurredAt: DateTime.formatIso(now),
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId: proj.id,
              title: proj.title,
              workspaceRoot: proj.workspaceRoot,
              defaultModelSelection: proj.defaultModelSelection,
              scripts: [],
              createdAt: DateTime.formatIso(now),
              updatedAt: DateTime.formatIso(now),
            },
          }),
        ),
      ),
    ),
  );

  let httpHandler:
    | ((request: Request, ctx: Context.Context<never>) => Promise<Response>)
    | undefined;
  let disposeHttp: (() => Promise<void>) | undefined;
  if (options.exposeInboundHttp) {
    const httpLayer = Layer.mergeAll(PeerHandoffHttp.layerRoutes, layerAttachmentUploadRoute).pipe(
      Layer.provideMerge(layerServices),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
    );
    const web = HttpRouter.toWebHandler(
      Layer.orDie(httpLayer) as unknown as Layer.Layer<never, never, never>,
      { memoMap, disableLogger: true },
    );
    httpHandler = web.handler;
    disposeHttp = web.dispose;
  }

  return {
    run: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      (runtime as ManagedRuntime.ManagedRuntime<R, never>).runPromise(effect),
    ...(httpHandler !== undefined ? { httpHandler } : {}),
    dispose: async () => {
      await disposeHttp?.();
      await runtime.dispose();
    },
    projectId,
  } satisfies HostFixture;
});

const seedThreadWithHistory = (
  projectId: ProjectId,
  threadId: ThreadId,
  worktreePath: string,
  branch: string | null,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const events = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-create-${threadId}`),
      createdBy: "user",
      creationSource: "web",
      threadId,
      projectId,
      title: "Two-host handoff thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch,
      worktreePath,
    });

    const userEvents = importedMessageEvents({
      prefix: "e2e-seed",
      threadId,
      index: 0,
      message: {
        role: "user",
        text: "Fix the race condition on Host A",
        createdAt: nowIso,
      },
    });
    const assistantEvents = importedMessageEvents({
      prefix: "e2e-seed",
      threadId,
      index: 1,
      message: {
        role: "assistant",
        text: "Identified lock ordering issue.",
        createdAt: nowIso,
      },
    });

    yield* events.write({
      events: [...userEvents, ...assistantEvents],
    });
  });

describe("ThreadHandoff end-to-end two-host fixture", () => {
  it.live(
    "moves a real git worktree thread end-to-end, enforces server/MCP fences until adopted, recovers dropped import responses, cancels pending on follow-up, and enforces peer auth",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-handoff-e2e-" });
          const originGit = nodePath.join(root, "origin.git");
          const repoA = nodePath.join(root, "host-a", "repo");
          const repoB = nodePath.join(root, "host-b", "repo");
          const hostARoot = nodePath.join(root, "host-a");
          const hostBRoot = nodePath.join(root, "host-b");
          const canonicalKey = "github.com/tabs/e2e-alpha";

          yield* fs.makeDirectory(originGit, { recursive: true });
          yield* fs.makeDirectory(hostARoot, { recursive: true });
          yield* fs.makeDirectory(hostBRoot, { recursive: true });

          // Initialize shared bare origin and two host clones.
          yield* git(originGit, "init", "--bare", "-b", "main");
          yield* git(hostARoot, "clone", originGit, "repo");
          yield* fs.writeFileString(nodePath.join(repoA, ".gitignore"), "ignored.txt\n");
          yield* fs.writeFileString(nodePath.join(repoA, "tracked.txt"), "v1\n");
          yield* git(repoA, "add", ".gitignore", "tracked.txt");
          yield* git(repoA, "commit", "-m", "initial commit");
          yield* git(repoA, "push", "-u", "origin", "main");
          yield* git(hostBRoot, "clone", originGit, "repo");

          const hostB = yield* buildHostFixture({
            envId: envB,
            rootDir: hostBRoot,
            repoRoot: repoB,
            canonicalKey,
            exposeInboundHttp: true,
          });

          let dropImportResponseOnce = false;
          const peerFetch: typeof globalThis.fetch = Object.assign(
            async (input: string | URL | Request, init?: RequestInit) => {
              const url =
                typeof input === "string"
                  ? input
                  : input instanceof URL
                    ? input.toString()
                    : input.url;
              const request = input instanceof Request ? input : new Request(url, init);
              const response = await hostB.httpHandler!(request, Context.empty());
              if (dropImportResponseOnce && url.includes(PEER_HANDOFF_IMPORT_PATH)) {
                dropImportResponseOnce = false;
                return new Response(
                  JSON.stringify({ reason: "failed", message: "Simulated mid-import drop" }),
                  { status: 502, headers: { "content-type": "application/json" } },
                );
              }
              return response;
            },
            { preconnect: () => {} },
          );

          const now = yield* DateTime.now;
          const expiresAt = DateTime.add(now, { days: 7 });
          const linkB = {
            environmentId: envB,
            label: "Host B",
            urls: ["https://host-b.local"] as const,
            access: "operate" as const,
            linkedAt: now,
            expiresAt,
            status: "reachable" as const,
          };
          const linkReadOnly = {
            environmentId: envReadOnly,
            label: "Host ReadOnly",
            urls: ["https://host-ro.local"] as const,
            access: "read" as const,
            linkedAt: now,
            expiresAt,
            status: "reachable" as const,
          };

          const hostA = yield* buildHostFixture({
            envId: envA,
            rootDir: hostARoot,
            repoRoot: repoA,
            canonicalKey,
            peerLinks: [
              { link: linkB, baseUrl: "https://host-b.local", bearerToken: tokenOperate },
              { link: linkReadOnly, baseUrl: "https://host-ro.local", bearerToken: tokenReadOnly },
            ],
            peerFetch,
          });

          try {
            // 1. Seed a branch worktree on Host A with committed, dirty, untracked, and ignored files.
            const sourceThreadId = ThreadId.make("thread-e2e-source-1");
            const sourceWorktree = nodePath.join(hostARoot, "worktrees", "wt-source-1");
            yield* git(repoA, "worktree", "add", "-b", "feature/e2e", sourceWorktree, "main");
            yield* fs.writeFileString(nodePath.join(sourceWorktree, "committed.txt"), "ahead\n");
            yield* git(sourceWorktree, "add", "committed.txt");
            yield* git(sourceWorktree, "commit", "-m", "local feature commit");
            yield* fs.writeFileString(nodePath.join(sourceWorktree, "tracked.txt"), "dirty edit\n");
            yield* fs.writeFileString(
              nodePath.join(sourceWorktree, "untracked.txt"),
              "untracked\n",
            );
            yield* fs.writeFileString(nodePath.join(sourceWorktree, "ignored.txt"), "secret-env\n");

            yield* Effect.promise(() =>
              hostA.run(
                seedThreadWithHistory(
                  hostA.projectId,
                  sourceThreadId,
                  sourceWorktree,
                  "feature/e2e",
                ),
              ),
            );

            // Check options: Host B is eligible; ReadOnly host has reason explained.
            const opts = yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) =>
                  h.options({ threadId: sourceThreadId }),
                ),
              ),
            );
            const optB = opts.options.find((o) => o.environmentId === envB);
            const optRo = opts.options.find((o) => o.environmentId === envReadOnly);
            expect(optB?.reason).toBeNull();
            expect(optB?.projectId).toBe(hostB.projectId);
            expect(optRo?.reason).not.toBeNull();
            expect(optRo?.projectId).toBeNull();

            // Execute full move to Host B.
            const movedState = yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) =>
                  h.start({
                    threadId: sourceThreadId,
                    environmentId: envB,
                    projectId: hostB.projectId,
                  }),
                ),
              ),
            );
            expect(movedState.state).toBe("departed");
            if (movedState.state !== "departed") {
              throw new Error(`Expected departed state, got ${movedState.state}`);
            }
            const destThreadId = movedState.threadId;

            // Verify Host A projection reflects departed receipt.
            const hostAProjection = yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ProjectionStore.ProjectionStoreV2, (p) =>
                  p.getThreadProjection(sourceThreadId),
                ),
              ),
            );
            expect(hostAProjection?.thread.handoff?.state).toBe("departed");
            if (hostAProjection?.thread.handoff?.state === "departed") {
              expect(hostAProjection.thread.handoff.threadId).toBe(destThreadId);
            }

            // Verify Host B imported thread, clamped runtimeMode, set linkOrigin, and transferred all git files.
            const hostBProjection = yield* Effect.promise(() =>
              hostB.run(
                Effect.flatMap(ProjectionStore.ProjectionStoreV2, (p) =>
                  p.getThreadProjection(destThreadId),
                ),
              ),
            );
            expect(hostBProjection).not.toBeNull();
            expect(hostBProjection!.thread.runtimeMode).toBe("approval-required");
            expect(hostBProjection!.thread.linkOrigin).toBeDefined();
            expect(hostBProjection!.thread.linkOrigin?.adopted).toBeUndefined();
            expect(hostBProjection!.messages.length).toBeGreaterThanOrEqual(2);

            const destWorktree = hostBProjection!.thread.worktreePath!;
            expect(yield* fs.readFileString(nodePath.join(destWorktree, "committed.txt"))).toBe(
              "ahead\n",
            );
            expect(yield* fs.readFileString(nodePath.join(destWorktree, "tracked.txt"))).toBe(
              "dirty edit\n",
            );
            expect(yield* fs.readFileString(nodePath.join(destWorktree, "untracked.txt"))).toBe(
              "untracked\n",
            );
            expect(yield* fs.exists(nodePath.join(destWorktree, "ignored.txt"))).toBe(false);

            // 2. Verify server-side fences on Host A (departed) and Host B (fenced before adopt).
            const hostATurnExit = yield* Effect.promise(() =>
              hostA.run(
                Effect.exit(
                  Effect.flatMap(Orchestrator.OrchestratorV2, (o) =>
                    o.dispatch({
                      type: "message.dispatch",
                      commandId: CommandId.make("cmd-blocked-src"),
                      createdBy: "user",
                      creationSource: "web",
                      threadId: sourceThreadId,
                      messageId: MessageId.make("msg-blocked-src"),
                      text: "Should be blocked on departed source",
                      attachments: [],
                      modelSelection,
                      dispatchMode: { type: "queue_after_active" },
                    }),
                  ),
                ),
              ),
            );
            expect(hostATurnExit._tag).toBe("Failure");

            const hostBMutateModeExit = yield* Effect.promise(() =>
              hostB.run(
                Effect.exit(
                  Effect.flatMap(Orchestrator.OrchestratorV2, (o) =>
                    o.dispatch({
                      type: "thread.runtime-mode.set",
                      commandId: CommandId.make("cmd-blocked-mode"),
                      threadId: destThreadId,
                      runtimeMode: "full-access",
                    }),
                  ),
                ),
              ),
            );
            expect(hostBMutateModeExit._tag).toBe("Failure");

            const hostBTurnExit = yield* Effect.promise(() =>
              hostB.run(
                Effect.exit(
                  Effect.flatMap(Orchestrator.OrchestratorV2, (o) =>
                    o.dispatch({
                      type: "message.dispatch",
                      commandId: CommandId.make("cmd-blocked-dest"),
                      createdBy: "user",
                      creationSource: "web",
                      threadId: destThreadId,
                      messageId: MessageId.make("msg-blocked-dest"),
                      text: "Should be blocked while fenced",
                      attachments: [],
                      modelSelection,
                      dispatchMode: { type: "queue_after_active" },
                    }),
                  ),
                ),
              ),
            );
            expect(hostBTurnExit._tag).toBe("Failure");

            // MCP fences: Host B fenced thread blocked from mutating tools & cross-thread send.
            const fencedThreadScope = {
              environmentId: envB,
              capabilities: new Set(["orchestration"] as const),
              issuedAt: Date.now(),
              requestNamespace: "e2e-fenced",
              thread: {
                threadId: destThreadId,
                providerInstanceId,
                providerSessionId: "sess-dest",
              },
              client: undefined,
            };
            const mcpFencedWriteExit = yield* Effect.promise(() =>
              hostB.run(
                Effect.exit(
                  threadAccess
                    .readWritableThread(destThreadId)
                    .pipe(
                      Effect.provideService(
                        McpInvocationContext.McpInvocationContext,
                        fencedThreadScope,
                      ),
                    ),
                ),
              ),
            );
            expect(mcpFencedWriteExit._tag).toBe("Failure");

            const mcpFencedSendExit = yield* Effect.promise(() =>
              hostB.run(
                Effect.exit(
                  Effect.flatMap(OrchestratorMcpService.OrchestratorMcpService, (mcp) =>
                    mcp.sendToThread(fencedThreadScope, {
                      threadId: destThreadId,
                      message: "Blocked self-send",
                    }),
                  ),
                ),
              ),
            );
            expect(mcpFencedSendExit._tag).toBe("Failure");

            // Onward move while fenced is also refused.
            const onwardWhileFencedExit = yield* Effect.promise(() =>
              hostB.run(
                Effect.exit(
                  Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) =>
                    h.start({
                      threadId: destThreadId,
                      environmentId: envA,
                      projectId: hostA.projectId,
                    }),
                  ),
                ),
              ),
            );
            expect(onwardWhileFencedExit._tag).toBe("Failure");

            // Adopt on Host B -> lifts fence!
            yield* Effect.promise(() =>
              hostB.run(
                Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) =>
                  h.adopt({ threadId: destThreadId }),
                ),
              ),
            );
            const adoptedProjection = yield* Effect.promise(() =>
              hostB.run(
                Effect.flatMap(ProjectionStore.ProjectionStoreV2, (p) =>
                  p.getThreadProjection(destThreadId),
                ),
              ),
            );
            expect(adoptedProjection?.thread.linkOrigin?.adopted).toBe(true);

            // Now runtime-mode.set to full-access succeeds on Host B!
            yield* Effect.promise(() =>
              hostB.run(
                Effect.flatMap(Orchestrator.OrchestratorV2, (o) =>
                  o.dispatch({
                    type: "thread.runtime-mode.set",
                    commandId: CommandId.make("cmd-adopted-mode"),
                    threadId: destThreadId,
                    runtimeMode: "full-access",
                  }),
                ),
              ),
            );

            // 3. Interruption & crash recovery (`confirmingImport`): drop POST import response once.
            const recoveryThreadId = ThreadId.make("thread-e2e-recovery-2");
            const recoveryWorktree = nodePath.join(hostARoot, "worktrees", "wt-recovery-2");
            yield* git(
              repoA,
              "worktree",
              "add",
              "-b",
              "feature/recovery",
              recoveryWorktree,
              "main",
            );
            yield* fs.writeFileString(
              nodePath.join(recoveryWorktree, "recovery.txt"),
              "recover me\n",
            );
            yield* git(recoveryWorktree, "add", "recovery.txt");
            yield* git(recoveryWorktree, "commit", "-m", "recovery commit");

            yield* Effect.promise(() =>
              hostA.run(
                seedThreadWithHistory(
                  hostA.projectId,
                  recoveryThreadId,
                  recoveryWorktree,
                  "feature/recovery",
                ),
              ),
            );

            dropImportResponseOnce = true;
            const interruptedExit = yield* Effect.promise(() =>
              hostA.run(
                Effect.exit(
                  Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) =>
                    h.start({
                      threadId: recoveryThreadId,
                      environmentId: envB,
                      projectId: hostB.projectId,
                    }),
                  ),
                ),
              ),
            );
            expect(interruptedExit._tag).toBe("Failure");

            const stuckState = yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ThreadHandoffStore.ThreadHandoffStore, (s) =>
                  s.getHandoff(recoveryThreadId),
                ),
              ),
            );
            expect(stuckState?.state).toBe("departing");
            if (stuckState?.state === "departing") {
              expect(stuckState.confirmingImport).toBe(true);
            }

            const expectedRecoveryDestId = ThreadImportService.importedThreadId({
              environmentId: envA,
              threadId: recoveryThreadId,
              handoffId: stuckState!.handoffId,
            });
            const bRecoveredBeforeSettle = yield* Effect.promise(() =>
              hostB.run(
                Effect.flatMap(ProjectionStore.ProjectionStoreV2, (p) =>
                  p.getThreadProjection(expectedRecoveryDestId),
                ),
              ),
            );
            expect(bRecoveredBeforeSettle).not.toBeNull();

            // Recovery sweep / settle confirms destination exists and finishes transition cleanly.
            yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ThreadHandoff.ThreadHandoff, (h) => h.settle(recoveryThreadId)),
              ),
            );
            const recoveredState = yield* Effect.promise(() =>
              hostA.run(
                Effect.flatMap(ThreadHandoffStore.ThreadHandoffStore, (s) =>
                  s.getHandoff(recoveryThreadId),
                ),
              ),
            );
            expect(recoveredState?.state).toBe("departed");

            // 4. Auth, Origin, Scope, and Ownership rejections against Host B HTTP.
            const handler = hostB.httpHandler!;
            const evilOriginRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://host-b.local${PEER_HANDOFF_PROJECTS_PATH}`, {
                  headers: {
                    authorization: `Bearer ${tokenOperate}`,
                    origin: "https://evil.example",
                  },
                }),
                Context.empty(),
              ),
            );
            expect(evilOriginRes.status).toBe(403);

            const readOnlyPrepareRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://host-b.local${PEER_HANDOFF_PREPARE_UPLOAD_PATH}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${tokenReadOnly}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    name: "x.tar",
                    mimeType: "application/x-tar",
                    sizeBytes: 4,
                  }),
                }),
                Context.empty(),
              ),
            );
            expect(readOnlyPrepareRes.status).toBe(403);

            const readOnlyImportRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://host-b.local${PEER_HANDOFF_IMPORT_PATH}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${tokenReadOnly}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({}),
                }),
                Context.empty(),
              ),
            );
            expect(readOnlyImportRes.status).toBe(403);

            // Ownership: upload as session 1, try discarding as session 2 -> refused.
            const prepRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://host-b.local${PEER_HANDOFF_PREPARE_UPLOAD_PATH}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${tokenOperate}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({
                    name: "bundle.tar",
                    mimeType: "application/x-tar",
                    sizeBytes: 10,
                  }),
                }),
                Context.empty(),
              ),
            );
            expect(prepRes.status).toBe(200);
            const prepJson = (yield* Effect.promise(() => prepRes.json())) as {
              attachmentId: string;
            };

            const wrongOwnerDiscardRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://host-b.local${PEER_HANDOFF_DISCARD_UPLOAD_PATH}`, {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${tokenOtherOperate}`,
                    "content-type": "application/json",
                  },
                  body: JSON.stringify({ attachmentId: prepJson.attachmentId }),
                }),
                Context.empty(),
              ),
            );
            expect(wrongOwnerDiscardRes.status).toBe(403);

            // PeerThreadOwnership rejects unrelated thread query on inbound read route.
            const nonOwnedRes = yield* Effect.promise(() =>
              handler(
                new Request(
                  `https://host-b.local${PEER_RECEIVE_THREAD_PATH.replace(":threadId", "non-owned-thread")}`,
                  {
                    headers: { authorization: `Bearer ${tokenOperate}` },
                  },
                ),
                Context.empty(),
              ),
            );
            expect(nonOwnedRes.status).toBe(404);

            // 5. Pending mid-turn handoff cancels when a new user follow-up arrives after acceptedAt.
            const pendingThreadId = ThreadId.make("thread-e2e-pending-3");
            const pendingWorktree = nodePath.join(hostARoot, "worktrees", "wt-pending-3");
            yield* git(repoA, "worktree", "add", "-b", "feature/pending", pendingWorktree, "main");
            yield* Effect.promise(() =>
              hostA.run(
                Effect.gen(function* () {
                  const orchestrator = yield* Orchestrator.OrchestratorV2;
                  const events = yield* EventSink.EventSinkV2;
                  const tNow = yield* DateTime.now;
                  yield* orchestrator.dispatch({
                    type: "thread.create",
                    commandId: CommandId.make("cmd-create-pending-3"),
                    createdBy: "user",
                    creationSource: "web",
                    threadId: pendingThreadId,
                    projectId: hostA.projectId,
                    title: "Pending handoff thread",
                    modelSelection,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: "feature/pending",
                    worktreePath: pendingWorktree,
                  });
                  const activeRunId = RunId.make("run-pending-3");
                  const activeNodeId = NodeId.make("node-pending-3");
                  const providerThreadId = ProviderThreadId.make("pth-pending-3");
                  const activeRun = {
                    id: activeRunId,
                    threadId: pendingThreadId,
                    ordinal: 1,
                    providerInstanceId,
                    modelSelection,
                    providerThreadId,
                    userMessageId: MessageId.make("msg-pending-init-3"),
                    rootNodeId: activeNodeId,
                    activeAttemptId: null,
                    status: "running" as const,
                    queuePosition: null,
                    requestedAt: tNow,
                    startedAt: tNow,
                    completedAt: null,
                    checkpointId: null,
                    contextHandoffId: null,
                  };
                  yield* events.write({
                    events: [
                      {
                        id: EventId.make("evt-run-active-3"),
                        type: "run.created",
                        threadId: pendingThreadId,
                        providerInstanceId,
                        occurredAt: tNow,
                        payload: activeRun,
                      },
                    ],
                  });

                  const handoff = yield* ThreadHandoff.ThreadHandoff;
                  const store = yield* ThreadHandoffStore.ThreadHandoffStore;
                  const proposeRes = yield* handoff.propose({
                    threadId: pendingThreadId,
                    runId: activeRunId,
                    nodeId: activeNodeId,
                    input: {
                      environmentId: envB,
                      projectId: hostB.projectId,
                      continuationPrompt: "keep checking on host B",
                    },
                  });
                  expect(proposeRes.state).toBe("proposed");
                  const requests = yield* store.listRequests(pendingThreadId);
                  expect(requests.length).toBeGreaterThanOrEqual(1);
                  const reqRecord = requests[0]!;

                  const pendingState = yield* handoff.start({
                    threadId: pendingThreadId,
                    turnItemId: reqRecord.id,
                    environmentId: envB,
                    projectId: hostB.projectId,
                  });
                  expect(pendingState.state).toBe("pending");

                  // Mark run completed and append user follow-up after acceptedAt, then settle.
                  const followUpIso = DateTime.formatIso(DateTime.add(tNow, { seconds: 5 }));
                  const followUpEvents = importedMessageEvents({
                    prefix: "e2e-followup",
                    threadId: pendingThreadId,
                    index: 0,
                    message: {
                      role: "user",
                      text: "Wait, keep working here!",
                      createdAt: followUpIso,
                    },
                  });
                  const doneAt = DateTime.add(tNow, { seconds: 4 });
                  yield* events.write({
                    events: [
                      {
                        id: EventId.make("evt-run-done-3"),
                        type: "run.updated",
                        threadId: pendingThreadId,
                        providerInstanceId,
                        occurredAt: doneAt,
                        payload: {
                          ...activeRun,
                          status: "completed",
                          completedAt: doneAt,
                        },
                      },
                      ...followUpEvents,
                    ],
                  });

                  yield* handoff.settle(pendingThreadId);
                  const hAfter = yield* store.getHandoff(pendingThreadId);
                  const projAfterCancel = yield* Effect.flatMap(
                    ProjectionStore.ProjectionStoreV2,
                    (p) => p.getThreadProjection(pendingThreadId),
                  );
                  expect(hAfter).toBeNull();
                  expect(projAfterCancel?.thread.handoff).toBeUndefined();
                  const updatedReq = projAfterCancel?.handoffRequests?.find(
                    (r) => r.id === reqRecord.id,
                  );
                  expect(updatedReq?.handoffStatus).toBe("accepted");
                }),
              ),
            );
          } finally {
            yield* Effect.promise(async () => {
              await hostA.dispose();
              await hostB.dispose();
            });
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
