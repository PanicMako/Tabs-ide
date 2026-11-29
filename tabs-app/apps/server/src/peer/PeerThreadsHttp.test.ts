import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  EnvironmentId,
  EnvironmentPeerThreadsHttpApi,
  PEER_RECEIVE_THREAD_ACTION_PATH,
  PEER_RECEIVE_THREAD_PATH,
  PEER_RECEIVE_THREADS_PATH,
  PeerThreadManifest,
  PeerThreadSnapshot,
  ProjectId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Etag from "effect/unstable/http/Etag";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import * as HttpApi from "effect/unstable/httpapi/HttpApi";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import { describe, expect, it } from "vitest";

import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { layerAuthenticatedAuth } from "../auth/http.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "./PeerLinks.ts";
import { PeerThreadOwnership } from "./PeerThreadOwnership.ts";
import { layer } from "./PeerThreadsHttp.ts";

class PeerThreadsTestApi extends HttpApi.make("environment").add(EnvironmentPeerThreadsHttpApi) {}

const now = DateTime.makeUnsafe("2026-11-28T10:00:00.000Z");
const sessionId = AuthSessionId.makeUnsafe("peer-session");
const projectId = ProjectId.makeUnsafe("project-1");
const rootThreadId = ThreadId.makeUnsafe("thread-root");
const hiddenThreadId = ThreadId.makeUnsafe("thread-hidden");
const childThreadId = ThreadId.makeUnsafe("thread-child");
const unsharedThreadId = ThreadId.makeUnsafe("thread-unshared");

function makeShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? rootThreadId;
  return {
    id,
    projectId,
    title: "Root conversation",
    status: "idle",
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    providerInstanceId: "openai" as any,
    modelSelection: { instanceId: "openai" as any, model: "gpt-5" },
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    tags: ["feature"],
    createdBy: "user",
    creationSource: "web",
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

function makeProjection(thread: OrchestrationV2AppThread): OrchestrationV2ThreadProjection {
  return {
    thread,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
}

async function callPeerThreadsRoute(input: {
  readonly path: string;
  readonly method?: string;
  readonly body?: unknown;
  readonly scopes?: readonly any[];
  readonly hideTaggedThreads?: boolean;
  readonly hiddenThreadTags?: readonly string[];
  readonly shells?: Record<string, OrchestrationV2ThreadShell>;
  readonly ownedIds?: readonly ThreadId[];
  readonly readableIds?: readonly ThreadId[];
}) {
  const shells = input.shells ?? {
    [rootThreadId]: makeShell(),
    [hiddenThreadId]: makeShell({
      id: hiddenThreadId,
      title: "Hidden conversation",
      tags: ["internal"],
    }),
    [childThreadId]: makeShell({
      id: childThreadId,
      title: "Child subagent",
      tags: [],
      lineage: {
        parentThreadId: hiddenThreadId,
        relationshipToParent: "subagent",
        rootThreadId: hiddenThreadId,
      },
    }),
    [unsharedThreadId]: makeShell({
      id: unsharedThreadId,
      title: "Unshared thread",
    }),
  };
  const ownedSet = new Set(input.ownedIds ?? [rootThreadId]);
  const readableSet = new Set(input.readableIds ?? [rootThreadId]);

  const settings = ServerSettings.layerTest({
    linkedEnvironmentsEnabled: true,
    hideTaggedThreads: input.hideTaggedThreads ?? true,
    hiddenThreadTags: (input.hiddenThreadTags ?? ["internal", "wip"]) as any,
  });

  const deps = Layer.mergeAll(
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("local-test-env")),
    }),
    Layer.mock(EnvironmentAuth)({
      authenticateHttpRequest: () =>
        Effect.succeed({
          sessionId,
          method: "bearer-access-token",
          subject: PEER_LINK_SUBJECT,
          scopes: input.scopes ?? [AuthPeerReadScope, AuthPeerOperateScope],
          expiresAt: now,
        }),
      listSessions: () => Effect.succeed([]),
    }),
    Layer.mock(PeerThreadOwnership)({
      list: () => Effect.succeed(Array.from(ownedSet)),
      allows: (_session: any, threadId: ThreadId) => Effect.succeed(ownedSet.has(threadId)),
      canRead: (_session: any, threadId: ThreadId) =>
        Effect.succeed(readableSet.has(threadId) || ownedSet.has(threadId)),
      grant: () => Effect.void,
      share: () => Effect.void,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id: ThreadId) => Effect.succeed(shells[id] ?? null),
      getThreadSnapshotWindow: (id: ThreadId) => {
        const shell = shells[id];
        if (!shell) return Effect.succeed(null as any);
        const appThread = { ...shell } as unknown as OrchestrationV2AppThread;
        return Effect.succeed({
          thread: appThread,
          projection: makeProjection(appThread),
          latestLocalTurnOrdinal: 0,
          hasMoreHistory: false,
          historyCursor: null,
          snapshotSequence: 1,
        });
      },
      interruptThread: () => Effect.succeed({ type: "no_active_run" } as any),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () =>
        Effect.succeed([
          {
            id: projectId,
            title: "Test Project",
            updatedAt: "2026-11-28T10:00:00.000Z",
            createdAt: "2026-11-28T10:00:00.000Z",
            archivedAt: null,
            deletedAt: null,
            defaultModelSelection: null,
            scripts: [],
            workspaceRoot: "/workspace",
          },
        ]),
      get: () =>
        Effect.succeed(
          Option.some({
            id: projectId,
            title: "Test Project",
            updatedAt: "2026-11-28T10:00:00.000Z",
            createdAt: "2026-11-28T10:00:00.000Z",
            archivedAt: null,
            deletedAt: null,
            defaultModelSelection: null,
            scripts: [],
            workspaceRoot: "/workspace",
            customInstructions: "",
          } as any),
        ),
    }),
    Layer.mock(PeerLinks)({
      resolve: () => Effect.die(new Error("not implemented in test")),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
    Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
    FetchHttpClient.layer,
    settings,
  );
  const requestContext = await Effect.runPromise(Effect.scoped(Layer.build(deps)));

  const routes = HttpApiBuilder.layer(PeerThreadsTestApi).pipe(
    Layer.provide(layer),
    Layer.provide(layerAuthenticatedAuth),
    Layer.provide(deps),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });

  try {
    const response = await handler(
      new Request(`https://peer.example${input.path}`, {
        method: input.method ?? "GET",
        headers: {
          accept: "application/json",
          ...(input.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
      }),
      requestContext,
    );
    const text = await response.text();
    const body = text ? JSON.parse(text) : null;
    return { response, body };
  } finally {
    await dispose();
  }
}

describe("PeerThreadsHttp", () => {
  it("exposes isTagHidden flag on receiveList without leaking raw tags, parentThreadId, or hidden tag names", async () => {
    const { response, body } = await callPeerThreadsRoute({
      path: PEER_RECEIVE_THREADS_PATH,
      hideTaggedThreads: true,
      hiddenThreadTags: ["internal", "wip"],
      ownedIds: [rootThreadId, hiddenThreadId],
    });

    expect(response.status).toBe(200);
    const manifest = body as typeof PeerThreadManifest.Type;
    expect(manifest.canOperate).toBe(true);
    expect((manifest as any).hiddenThreadTags).toBeUndefined();
    expect(manifest.threads).toHaveLength(2);

    const rootSummary = manifest.threads.find((t) => t.threadId === rootThreadId);
    expect(rootSummary).toBeDefined();
    expect(rootSummary?.isTagHidden).toBe(false);
    expect(rootSummary?.isSubagent).toBe(false);
    expect(rootSummary?.isSideChat).toBe(false);
    expect((rootSummary as any)?.tags).toBeUndefined();
    expect((rootSummary as any)?.parentThreadId).toBeUndefined();
    expect((rootSummary as any)?.delegatedFrom).toBeUndefined();

    const hiddenSummary = manifest.threads.find((t) => t.threadId === hiddenThreadId);
    expect(hiddenSummary).toBeDefined();
    expect(hiddenSummary?.isTagHidden).toBe(true);
    expect(hiddenSummary?.isSubagent).toBe(false);
    expect(hiddenSummary?.isSideChat).toBe(false);
    expect((hiddenSummary as any)?.tags).toBeUndefined();
    expect((hiddenSummary as any)?.parentThreadId).toBeUndefined();
  });

  it("exposes isTagHidden as false when hideTaggedThreads is false", async () => {
    const { response, body } = await callPeerThreadsRoute({
      path: PEER_RECEIVE_THREADS_PATH,
      hideTaggedThreads: false,
      hiddenThreadTags: ["internal"],
      ownedIds: [hiddenThreadId],
    });

    expect(response.status).toBe(200);
    const manifest = body as typeof PeerThreadManifest.Type;
    expect(manifest.threads).toHaveLength(1);
    expect(manifest.threads[0]?.isTagHidden).toBe(false);
  });

  it("evaluates inherited tag hiding server-side for child subagents when child is shared", async () => {
    // Child has no tags of its own, but parent (hiddenThreadId) has tag 'internal'.
    // Both are shared with this session.
    const { response, body } = await callPeerThreadsRoute({
      path: PEER_RECEIVE_THREADS_PATH,
      hideTaggedThreads: true,
      hiddenThreadTags: ["internal"],
      ownedIds: [childThreadId],
    });

    expect(response.status).toBe(200);
    const manifest = body as typeof PeerThreadManifest.Type;
    expect(manifest.threads).toHaveLength(1);
    const childSummary = manifest.threads[0];
    expect(childSummary?.threadId).toBe(childThreadId);
    expect(childSummary?.isTagHidden).toBe(true);
    expect(childSummary?.isSubagent).toBe(true);
    expect((childSummary as any)?.tags).toBeUndefined();
    expect((childSummary as any)?.parentThreadId).toBeUndefined();
  });

  it("preserves strict thread-level auth: shared ancestors do NOT confer child read access or operations", async () => {
    // Session has read and operate access ONLY to rootThreadId, NOT childThreadId.
    // childThreadId's parent is rootThreadId.
    const shells = {
      [rootThreadId]: makeShell(),
      [childThreadId]: makeShell({
        id: childThreadId,
        title: "Child subagent",
        lineage: {
          parentThreadId: rootThreadId,
          relationshipToParent: "subagent",
          rootThreadId,
        },
      }),
    };

    // 1. Read attempt on child must fail with 400 missing
    const readResult = await callPeerThreadsRoute({
      path: `${PEER_RECEIVE_THREAD_PATH}?threadId=${childThreadId}`,
      shells,
      readableIds: [rootThreadId],
      ownedIds: [rootThreadId],
    });

    expect(readResult.response.status).toBe(400);
    expect(readResult.body).toMatchObject({
      _tag: "PeerThreadError",
      reason: "missing",
    });

    // 2. Action attempt on child must fail with 400 missing (or denied)
    const actionResult = await callPeerThreadsRoute({
      path: PEER_RECEIVE_THREAD_ACTION_PATH,
      method: "POST",
      body: {
        type: "stop",
        commandId: "cmd-1",
        threadId: childThreadId,
      },
      shells,
      readableIds: [rootThreadId],
      ownedIds: [rootThreadId],
    });

    expect(actionResult.response.status).toBe(400);
    expect(actionResult.body).toMatchObject({
      _tag: "PeerThreadError",
      reason: "missing",
    });
  });

  it("exposes isTagHidden on receiveSnapshot without leaking hidden tag names", async () => {
    // 1. Visible root snapshot
    const visibleResult = await callPeerThreadsRoute({
      path: `${PEER_RECEIVE_THREAD_PATH}?threadId=${rootThreadId}`,
      hideTaggedThreads: true,
      hiddenThreadTags: ["internal"],
      readableIds: [rootThreadId],
      ownedIds: [rootThreadId],
    });

    expect(visibleResult.response.status).toBe(200);
    const visibleSnapshot = visibleResult.body as typeof PeerThreadSnapshot.Type;
    expect(visibleSnapshot.isTagHidden).toBe(false);
    expect(visibleSnapshot.canOperate).toBe(true);
    expect((visibleSnapshot as any).hiddenThreadTags).toBeUndefined();

    // 2. Hidden root snapshot (if authorized to read)
    const hiddenResult = await callPeerThreadsRoute({
      path: `${PEER_RECEIVE_THREAD_PATH}?threadId=${hiddenThreadId}`,
      hideTaggedThreads: true,
      hiddenThreadTags: ["internal"],
      readableIds: [hiddenThreadId],
      ownedIds: [hiddenThreadId],
    });

    expect(hiddenResult.response.status).toBe(200);
    const hiddenSnapshot = hiddenResult.body as typeof PeerThreadSnapshot.Type;
    expect(hiddenSnapshot.isTagHidden).toBe(true);
    expect((hiddenSnapshot as any).hiddenThreadTags).toBeUndefined();
  });

  it("respects older peers: schema decodes manifest and snapshot without isTagHidden", () => {
    const olderManifest = {
      threads: [
        {
          threadId: rootThreadId,
          title: "Legacy thread",
          status: "idle",
          updatedAt: "2026-11-28T10:00:00.000Z",
          projectTitle: "Legacy Project",
        },
      ],
      projects: [{ projectId, title: "Legacy Project" }],
      canOperate: true,
    };
    const decodedManifest = Schema.decodeUnknownSync(Schema.toCodecJson(PeerThreadManifest))(
      olderManifest,
    );
    expect(decodedManifest.threads[0]?.isTagHidden).toBeUndefined();
    expect(decodedManifest.threads[0]?.isSubagent).toBeUndefined();

    const olderSnapshot = {
      snapshotSequence: 1,
      projection: {
        updatedAt: "2026-11-28T10:00:00.000Z",
        thread: {
          id: rootThreadId,
          projectId,
          title: "Root conversation",
          status: "idle",
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          providerInstanceId: "openai",
          modelSelection: { instanceId: "openai", model: "gpt-5" },
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId,
          },
          forkedFrom: null,
          activeProviderThreadId: null,
          latestRunId: null,
          activeRunId: null,
          pendingRuntimeRequest: null,
          latestVisibleMessage: null,
          latestUserMessageAt: null,
          hasActionableProposedPlan: false,
          itemCount: 0,
          visibleItemCount: 0,
          createdAt: "2026-11-28T10:00:00.000Z",
          updatedAt: "2026-11-28T10:00:00.000Z",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          deletedAt: null,
          createdBy: "user",
          creationSource: "web",
        },
        runs: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
        messages: [],
        plans: [],
        turnItems: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        contextTransfers: [],
        visibleTurnItems: [],
      },
      historyCursor: null,
      hasMoreHistory: false,
      latestLocalTurnOrdinal: null,
      canOperate: false,
    };
    const decodedSnapshot = Schema.decodeUnknownSync(Schema.toCodecJson(PeerThreadSnapshot))(
      olderSnapshot,
    );
    expect(decodedSnapshot.isTagHidden).toBeUndefined();
  });
});
