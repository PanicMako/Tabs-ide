import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeScopes,
  type AuthEnvironmentScope,
  AuthPhoneSharedThreadsScope,
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  EnvironmentAuthHttpApi,
  EnvironmentId,
  EnvironmentPeerThreadsHttpApi,
  PEER_RECEIVE_THREAD_ACTION_PATH,
  PEER_RECEIVE_THREAD_PATH,
  PEER_RECEIVE_THREAD_STREAM_PATH,
  PEER_RECEIVE_THREAD_HISTORY_PATH,
  PEER_RECEIVE_THREAD_ITEM_PATH,
  PEER_THREAD_SHARES_PATH,
  PEER_THREADS_PATH,
  RuntimeRequestId,
  PEER_RECEIVE_THREADS_PATH,
  PeerThreadManifest,
  PeerThreadSnapshot,
  ProjectId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Etag from "effect/unstable/http/Etag";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import * as HttpApi from "effect/unstable/httpapi/HttpApi";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import { describe, expect, it } from "vitest";

import { EnvironmentAuth, layer as authLayer } from "../auth/EnvironmentAuth.ts";
import { layer as authRoutes, layerAuthenticatedAuth } from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import { layerMemory } from "../persistence/Sqlite.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { encodeThreadHistoryCursor } from "../orchestration-v2/threadHistoryPaging.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "./PeerLinks.ts";
import { layer as ownershipLayer, PeerThreadOwnership } from "./PeerThreadOwnership.ts";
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

function threadDependencies(
  shells: Record<string, OrchestrationV2ThreadShell>,
  actions: unknown[] = [],
  visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = [],
) {
  return Layer.mergeAll(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      ensureLegacyTranscript: () => Effect.void,
      streamStoredEventsFrom: () => Stream.never,
      getTurnItem: () => Effect.succeed({ item: null }),
      sendToThread: (input) =>
        Effect.sync(() => {
          actions.push(input);
          return {} as ThreadManagement.ThreadManagementSendResult;
        }),
      dispatch: (input) =>
        Effect.sync(() => {
          actions.push(input);
          return { sequence: 1, storedEvents: [] };
        }),
      getThreadShell: (id: ThreadId) => Effect.succeed(shells[id] ?? null),
      getThreadSnapshotWindow: (id: ThreadId) => {
        const shell = shells[id];
        if (!shell) return Effect.succeed(null as any);
        const appThread = { ...shell } as unknown as OrchestrationV2AppThread;
        return Effect.succeed({
          thread: appThread,
          projection: { ...makeProjection(appThread), visibleTurnItems },
          latestLocalTurnOrdinal: 0,
          hasMoreHistory: false,
          historyCursor: null,
          snapshotSequence: 1,
        });
      },
      interruptThread: (input) =>
        Effect.sync(() => {
          actions.push(input);
          return { type: "no_active_run" } as const;
        }),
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
  );
}

async function callPeerThreadsRoute(input: {
  readonly path: string;
  readonly method?: string;
  readonly body?: unknown;
  readonly scopes?: readonly AuthEnvironmentScope[];
  readonly origin?: string;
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
    Layer.mock(SessionStore)({ cookieName: "test-cookie", phoneCookieName: "phone-cookie" }),
    threadDependencies(shells),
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
          ...(input.origin ? { origin: input.origin } : {}),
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
  it("keeps explicitly shared peer threads read-only and rejects peer browser origins", async () => {
    const shared = { ownedIds: [], readableIds: [rootThreadId] };
    const snapshot = await callPeerThreadsRoute({
      ...shared,
      path: `${PEER_RECEIVE_THREAD_PATH}?threadId=${rootThreadId}`,
    });
    expect(snapshot.body).toMatchObject({ canOperate: false });
    const stop = await callPeerThreadsRoute({
      ...shared,
      path: PEER_RECEIVE_THREAD_ACTION_PATH,
      method: "POST",
      body: { type: "stop", threadId: rootThreadId, commandId: "stop" },
    });
    expect(stop.body).toMatchObject({ reason: "missing" });
    const browser = await callPeerThreadsRoute({
      path: PEER_RECEIVE_THREADS_PATH,
      origin: "https://peer.example",
    });
    expect(browser.body).toMatchObject({ reason: "denied" });
  });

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
    expect(rootSummary?.projectId).toBe(projectId);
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
    expect(decodedManifest.threads[0]?.projectId).toBeUndefined();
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

class PhoneTestApi extends HttpApi.make("environment").add(
  EnvironmentAuthHttpApi,
  EnvironmentPeerThreadsHttpApi,
) {}

const phoneScope = [AuthPhoneSharedThreadsScope] as const;
const machine = "https://machine.example";

const phoneFixture = Effect.gen(function* () {
  const shells = {
    [rootThreadId]: makeShell(),
    [unsharedThreadId]: makeShell({ id: unsharedThreadId, title: "Private thread" }),
  };
  const actions: unknown[] = [];
  const rows: OrchestrationV2ProjectedTurnItem[] = [];
  const deps = Layer.mergeAll(
    authLayer,
    ownershipLayer,
    threadDependencies(shells, actions, rows),
    ServerSettings.layerTest({ linkedEnvironmentsEnabled: false }),
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("machine")),
    }),
  ).pipe(
    Layer.provideMerge(layerMemory),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-phone-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(deps);
  const routes = HttpApiBuilder.layer(PhoneTestApi).pipe(
    Layer.provide(authRoutes),
    Layer.provide(layer),
    Layer.provide(layerAuthenticatedAuth),
    Layer.provide(Layer.succeedContext(context)),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(dispose));
  const auth = Context.get(context, EnvironmentAuth);
  const admin = yield* auth.issueSession({ scopes: AuthAdministrativeScopes });
  const partial = yield* auth.issueSession({ scopes: ["access:write", "orchestration:read"] });
  const client =
    (headers: Record<string, string>, proxyHost?: string) =>
    (path: string, body?: unknown, extraHeaders?: Record<string, string>) =>
      handler(
        new Request((proxyHost ? "http://127.0.0.1:3773" : machine) + path, {
          headers: {
            ...headers,
            ...(proxyHost
              ? {
                  host: proxyHost,
                  "x-forwarded-host": proxyHost,
                  "x-forwarded-proto": "https",
                  "sec-fetch-site": "same-origin",
                }
              : {}),
            ...(body === undefined
              ? {}
              : {
                  "content-type": "application/json",
                  origin: proxyHost ? `https://${proxyHost}` : machine,
                }),
            ...extraHeaders,
          },
          ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        }),
        context,
      );
  const desktop = client({ authorization: `Bearer ${admin.token}` });
  const restricted = client({ authorization: `Bearer ${partial.token}` });
  const pair = async (label: string, proxyHost?: string) => {
    const response = await desktop("/api/auth/pairing-token", { scopes: phoneScope, label });
    expect(response.status).toBe(200);
    const { credential } = (await response.json()) as { credential: string };
    const exchange = await client({}, proxyHost)("/api/auth/browser-session", { credential });
    expect(exchange.status).toBe(200);
    expect(await exchange.json()).toMatchObject({
      scopes: phoneScope,
      sessionMethod: "browser-session-cookie",
    });
    const issued = exchange.headers.getSetCookie();
    const cookie = issued.find((value) => value.startsWith("t3_phone_"))!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(issued).toContainEqual(expect.stringMatching(/^t3_session[^=]*=;.*Max-Age=0/));
    const phone = client({ cookie: cookie.split(";")[0]! }, proxyHost);
    const shares = await desktop(`${PEER_THREAD_SHARES_PATH}?threadId=${rootThreadId}`);
    const readers = (await shares.json()) as Array<{
      sessionId: string;
      label: string;
      phone?: boolean;
    }>;
    const reader = readers.find((item) => item.label === label);
    expect(reader).toMatchObject({ phone: true, owned: false, canRead: false });
    const sessionId = reader!.sessionId;
    const share = (enabled: boolean) =>
      desktop(PEER_THREAD_SHARES_PATH, { sessionId, threadId: rootThreadId, enabled });
    return { phone, sessionId, share };
  };
  return { pair, desktop, restricted, shells, actions, rows };
});

function withPhoneFixture(use: (fixture: Effect.Success<typeof phoneFixture>) => Promise<void>) {
  return Effect.runPromise(
    Effect.scoped(Effect.flatMap(phoneFixture, (fixture) => Effect.promise(() => use(fixture)))),
  );
}

describe("shared phone sessions", () => {
  it("clears the restricted cookie when the browser explicitly pairs for broader access", async () =>
    withPhoneFixture(async ({ pair, desktop }) => {
      const { phone } = await pair("Phone");
      const grant = await desktop("/api/auth/pairing-token", { scopes: ["orchestration:read"] });
      const { credential } = (await grant.json()) as { credential: string };
      const response = await phone("/api/auth/browser-session", { credential });
      expect(response.status).toBe(200);
      const cookies = response.headers.getSetCookie();
      const ordinary = cookies.find((value) => value.startsWith("t3_session"));
      expect(ordinary).toContain("HttpOnly");
      expect(ordinary).toContain("Secure");
      expect(cookies).toContainEqual(expect.stringMatching(/^t3_phone_[^=]+=;.*Max-Age=0/));
      const session = await phone("/api/auth/session", undefined, {
        cookie: ordinary!.split(";")[0]!,
      });
      expect(await session.json()).toMatchObject({
        authenticated: true,
        scopes: ["orchestration:read"],
      });
    }));

  it("does not include an unshared fork parent's messages in snapshots, history or live updates", () =>
    withPhoneFixture(async ({ pair, rows }) => {
      const { phone, share } = await pair("Phone");
      expect((await share(true)).status).toBe(200);
      for (const sourceThreadId of [unsharedThreadId, rootThreadId]) {
        const sourceItemId = TurnItemId.make(`item-${sourceThreadId}`);
        rows.push({
          position: rows.length,
          visibility: sourceThreadId === rootThreadId ? "local" : "inherited",
          sourceThreadId,
          sourceItemId,
          item: {
            id: sourceItemId,
            type: "command_execution",
            threadId: sourceThreadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: sourceThreadId === rootThreadId ? "Shared" : "Private",
            input: "command",
            output: "output",
            exitCode: 0,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      const expected = {
        projection: { visibleTurnItems: [{ sourceThreadId: rootThreadId, position: 0 }] },
        historyCursor: null,
        hasMoreHistory: false,
      };
      const snapshot = await phone(`${PEER_RECEIVE_THREAD_PATH}?threadId=${rootThreadId}`);
      expect(await snapshot.json()).toMatchObject(expected);
      const cursor = encodeThreadHistoryCursor({
        snapshotSequence: 1,
        sourceThreadId: rootThreadId,
        sourceItemId: rows[1]!.sourceItemId,
        position: 1,
      });
      const history = await phone(
        `${PEER_RECEIVE_THREAD_HISTORY_PATH}?threadId=${rootThreadId}&cursor=${cursor}`,
      );
      expect(await history.json()).toMatchObject({
        items: [],
        nextCursor: null,
        hasMoreHistory: false,
      });
      const live = await phone(`${PEER_RECEIVE_THREAD_STREAM_PATH}?threadId=${rootThreadId}`);
      const reader = live.body!.getReader();
      try {
        const { value } = await reader.read();
        expect(JSON.parse(new TextDecoder().decode(value))).toMatchObject({ item: expected });
      } finally {
        await reader.cancel();
      }
    }));

  it.each(["machine.tailnet.ts.net", "machine.tailnet.ts.net:8443"])(
    "verifies the public HTTPS origin behind a loopback Tailscale Serve proxy at %s",
    async (host) =>
      withPhoneFixture(async ({ pair, actions }) => {
        const { phone, share } = await pair("Phone", host);
        expect((await share(true)).status).toBe(200);
        const stop = { type: "stop", commandId: "stop", threadId: rootThreadId };
        for (const origin of [
          `http://${host}`,
          "https://other.tailnet.ts.net",
          "https://machine.tailnet.ts.net:9999",
          "null",
          "",
        ]) {
          const denied = await phone(PEER_RECEIVE_THREAD_ACTION_PATH, stop, { origin });
          expect(denied.status).toBe(401);
        }
        expect(actions).toEqual([]);
        expect((await phone(PEER_RECEIVE_THREAD_ACTION_PATH, stop)).status).toBe(200);
        expect(actions).toHaveLength(1);
      }),
  );

  it("requires a machine administrator and cannot issue a mixed, unscoped, or broader grant", async () =>
    withPhoneFixture(async ({ pair, desktop, restricted }) => {
      for (const scopes of [
        [],
        [...phoneScope, "orchestration:read"],
        [...phoneScope, ...phoneScope],
      ]) {
        expect((await desktop("/api/auth/pairing-token", { scopes })).status).toBe(400);
      }
      expect((await restricted("/api/auth/pairing-token", { scopes: phoneScope })).status).toBe(
        403,
      );
      const { phone, sessionId } = await pair("Phone");
      expect(
        (
          await restricted(PEER_THREAD_SHARES_PATH, {
            threadId: rootThreadId,
            sessionId,
            enabled: true,
          })
        ).status,
      ).toBe(403);
      expect(await (await phone("/api/auth/session")).json()).toMatchObject({
        authenticated: true,
        scopes: phoneScope,
      });
      for (const response of [
        await phone("/api/auth/pairing-token", {}),
        await phone("/api/auth/pairing-token", { scopes: AuthAdministrativeScopes }),
        await phone("/api/auth/websocket-ticket", {}),
        await phone("/api/auth/clients"),
        await phone(`${PEER_THREAD_SHARES_PATH}?threadId=${rootThreadId}`),
        await phone(`${PEER_THREADS_PATH}?environmentId=other`),
        await phone(PEER_RECEIVE_THREADS_PATH, undefined, {
          origin: "https://other.example",
        }),
        await phone(PEER_RECEIVE_THREADS_PATH, undefined, { "sec-fetch-site": "cross-site" }),
      ])
        expect(response.status).toBe(401);
    }));

  it("can operate only the selected conversation and keeps other phones isolated", async () =>
    withPhoneFixture(async ({ pair, shells, actions }) => {
      const { phone, share } = await pair("Phone");
      const other = await pair("Other");
      const list = async () => (await phone(PEER_RECEIVE_THREADS_PATH)).json();
      expect(await list()).toEqual({ canOperate: false, projects: [], threads: [] });
      expect((await share(true)).status).toBe(200);
      expect(await list()).toEqual({
        canOperate: false,
        projects: [],
        threads: [expect.objectContaining({ threadId: rootThreadId, projectId })],
      });
      expect(await (await other.phone(PEER_RECEIVE_THREADS_PATH)).json()).toMatchObject({
        threads: [],
      });
      const path = `${PEER_RECEIVE_THREAD_PATH}?threadId=${rootThreadId}`;
      expect((await other.phone(path)).status).toBe(400);
      const snapshot = await phone(path);
      expect(snapshot.headers.get("cache-control")).toContain("no-store");
      expect(await snapshot.json()).toMatchObject({
        canOperate: true,
        projection: { thread: { id: rootThreadId } },
      });
      expect(
        (await phone(`${PEER_RECEIVE_THREAD_ITEM_PATH}?threadId=${rootThreadId}&itemId=unknown`))
          .status,
      ).toBe(200);
      for (const route of [
        PEER_RECEIVE_THREAD_PATH,
        PEER_RECEIVE_THREAD_STREAM_PATH,
        PEER_RECEIVE_THREAD_HISTORY_PATH,
        PEER_RECEIVE_THREAD_ITEM_PATH,
      ]) {
        const denied = await phone(
          `${route}?threadId=${unsharedThreadId}&cursor=unknown&itemId=unknown`,
        );
        expect(await denied.json()).toMatchObject({ reason: "missing" });
      }
      const send = {
        type: "send",
        threadId: rootThreadId,
        commandId: "first",
        text: "hello",
      };
      const stop = { type: "stop", threadId: rootThreadId, commandId: "second" };
      const requestId = RuntimeRequestId.make("request");
      const approve = {
        type: "approve",
        threadId: rootThreadId,
        commandId: "third",
        requestId,
        decision: "accept",
      };
      const answer = {
        type: "answer",
        threadId: rootThreadId,
        commandId: "fourth",
        requestId,
        answers: { query: "yes" },
      };
      const action = (input: unknown) => phone(PEER_RECEIVE_THREAD_ACTION_PATH, input);
      expect(
        (
          await phone(PEER_RECEIVE_THREAD_ACTION_PATH, send, {
            origin: "https://other.example",
          })
        ).status,
      ).toBe(401);
      for (const input of [send, stop, approve, answer]) {
        expect((await action({ ...input, threadId: unsharedThreadId })).status).toBe(400);
      }
      expect(
        (
          await action({
            type: "launch",
            commandId: "create",
            projectId,
            title: "New",
            text: "Hello",
          })
        ).status,
      ).toBe(400);
      shells[rootThreadId] = makeShell({ runtimeMode: "full-access" });
      expect((await action(send)).status).toBe(400);
      shells[rootThreadId] = makeShell({
        pendingRuntimeRequest: { id: requestId, kind: "command", createdAt: now },
      });
      expect((await action({ ...approve, requestId: "wrong" })).status).toBe(400);
      expect((await action(answer)).status).toBe(400);
      expect(actions).toEqual([]);
      for (const input of [send, stop, approve]) expect((await action(input)).status).toBe(200);
      shells[rootThreadId] = makeShell({
        pendingRuntimeRequest: { id: requestId, kind: "user_input", createdAt: now },
      });
      expect((await action({ ...answer, answers: { query: { file: "/private" } } })).status).toBe(
        400,
      );
      expect((await action({ ...answer, answers: { query: "x".repeat(100_001) } })).status).toBe(
        400,
      );
      expect((await action(answer)).status).toBe(200);
      expect(actions).toHaveLength(4);
      expect((await share(false)).status).toBe(200);
      expect(await list()).toMatchObject({ threads: [] });
      expect((await phone(path)).status).toBe(400);
      expect((await action(stop)).status).toBe(400);
      expect(actions).toHaveLength(4);
    }));

  it.each(["unshare", "revoke"])(
    "closes an idle phone stream immediately on %s",
    async (operation) =>
      withPhoneFixture(async ({ pair, desktop }) => {
        const { phone, share, sessionId } = await pair("Phone");
        expect((await share(true)).status).toBe(200);
        const response = await phone(`${PEER_RECEIVE_THREAD_STREAM_PATH}?threadId=${rootThreadId}`);
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        try {
          const { value } = await reader.read();
          expect(JSON.parse(new TextDecoder().decode(value))).toMatchObject({
            type: "thread",
            canOperate: true,
            item: { kind: "snapshot" },
          });
          const ended = reader.read();
          const changed =
            operation === "revoke"
              ? await desktop("/api/auth/clients/revoke", { sessionId })
              : await share(false);
          expect(changed.status).toBe(200);
          expect((await ended).done).toBe(true);
          expect((await phone(PEER_RECEIVE_THREADS_PATH)).status).toBe(
            operation === "revoke" ? 401 : 200,
          );
          if (operation === "revoke") {
            expect((await share(true)).status).toBe(400);
            const replacement = await pair("Phone");
            expect(replacement.sessionId).not.toBe(sessionId);
            expect(await (await replacement.phone(PEER_RECEIVE_THREADS_PATH)).json()).toMatchObject(
              {
                threads: [],
              },
            );
          }
        } finally {
          await reader.cancel();
        }
      }),
    5_000,
  );
});
