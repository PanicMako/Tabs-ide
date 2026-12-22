import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthPhoneSharedThreadsScope,
  type AuthClientSession,
  type AuthEnvironmentScope,
  type AuthSessionId,
  CommandId,
  type EnvironmentId,
  EnvironmentHttpApi,
  EnvironmentAuthenticatedPrincipal,
  MessageId,
  OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
  PeerThreadSnapshot,
  OrchestrationV2ThreadHistoryPage,
  PEER_RECEIVE_THREAD_ACTION_PATH,
  PEER_RECEIVE_THREAD_HISTORY_PATH,
  PEER_RECEIVE_THREAD_ITEM_PATH,
  PEER_RECEIVE_THREAD_PATH,
  PEER_RECEIVE_THREAD_STREAM_PATH,
  PEER_RECEIVE_THREADS_PATH,
  PeerThreadAction,
  PeerThreadError,
  PeerThreadIds,
  PeerThreadLiveUpdate,
  PeerThreadManifest,
  type PeerThreadSummary,
  ProviderRequestKind,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import { resolveProjectSettings } from "@tabs/shared/projectSettings";
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpEffect from "effect/unstable/http/HttpEffect";
import * as HttpServerRequest from "effect/unstable/http/HttpServerRequest";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { SessionStore } from "../auth/SessionStore.ts";
import { requireEnvironmentScope } from "../auth/http.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { buildBoundedThreadStreamSnapshot } from "../orchestration-v2/ThreadStream.ts";
import {
  decodeThreadHistoryCursor,
  selectHistoryPageFromCursor,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
  OLDER_THREAD_USER_TURN_LIMIT,
} from "../orchestration-v2/threadHistoryPaging.ts";
import { projectThreadProjectionForWire } from "../orchestration-v2/WireProjection.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { subscribeOrchestrationV2Thread } from "../ws.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "./PeerLinks.ts";
import { requirePeerSession } from "./PeerLinksHttp.ts";
import { PeerThreadOwnership } from "./PeerThreadOwnership.ts";

const error = (reason: PeerThreadError["reason"], message: string) =>
  new PeerThreadError({ reason, message });
const missing = () => error("missing", "This link does not have access to that thread.");
const failed = (message: string) => () => error("failed", message);
const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeader(response, "cache-control", "no-store")),
);
const STREAM_CONTENT_TYPE = "application/x-ndjson";
const STREAM_HEADERS = { "cache-control": "no-store, no-transform" };
const encoder = new TextEncoder();
const encodeUpdate = Schema.encodeEffect(Schema.toCodecJson(PeerThreadLiveUpdate));
const isPhoneAnswer = Schema.is(
  Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Array(Schema.String)])),
);

const heartbeat = Stream.fromSchedule(Schedule.spaced("10 seconds")).pipe(
  Stream.map(() => ({ type: "heartbeat" }) satisfies PeerThreadLiveUpdate),
);

interface ThreadClient {
  readonly sessionId: AuthSessionId;
  readonly phone: boolean;
  readonly canLaunch: boolean;
}

const isSharedPhone = (session: AuthClientSession) =>
  session.method === "browser-session-cookie" &&
  session.scopes.length === 1 &&
  session.scopes[0] === AuthPhoneSharedThreadsScope;

// A fork's visible timeline starts with inherited rows and a synthetic marker
// from its parent. Sharing the fork must not share the parent's transcript.
function phoneTimeline(projection: OrchestrationV2ThreadProjection) {
  const local = projection.visibleTurnItems.filter(
    (row) =>
      row.visibility === "local" &&
      row.sourceThreadId === projection.thread.id &&
      row.item.threadId === projection.thread.id,
  );
  if (local.length === projection.visibleTurnItems.length) return projection.visibleTurnItems;
  return local.map((row, position) => ({ ...row, position }));
}

function phoneSnapshot(snapshot: Extract<OrchestrationV2ThreadStreamItem, { kind: "snapshot" }>) {
  const visibleTurnItems = phoneTimeline(snapshot.projection);
  if (visibleTurnItems === snapshot.projection.visibleTurnItems) return snapshot;
  // Reaching the inherited prefix means no older local rows remain.
  return {
    ...snapshot,
    projection: { ...snapshot.projection, visibleTurnItems },
    hasMoreHistory: false,
    historyCursor: null,
  };
}

const allowThreadClient = Effect.fn("peerThreads.allowThreadClient")(function* (
  access: "read" | "operate",
) {
  const principal = yield* EnvironmentAuthenticatedPrincipal;
  // Authentication has already checked the cookie, exclusive scope and browser origin.
  if (principal.scopes.has(AuthPhoneSharedThreadsScope)) {
    return { sessionId: principal.sessionId, phone: true, canLaunch: false };
  }
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) {
    return yield* error("denied", "Linked threads accept direct server connections.");
  }
  const peer = yield* requirePeerSession(access);
  return {
    sessionId: peer.sessionId,
    phone: false,
    canLaunch: peer.scopes.has(AuthPeerOperateScope),
  };
});

export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "peerThreads", (handlers) =>
  Effect.gen(function* () {
    const links = yield* PeerLinks;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const ownership = yield* PeerThreadOwnership;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    const fetchPeer = yield* FetchHttpClient.Fetch;
    const environment = yield* ServerEnvironment;
    const localEnvironmentId = yield* environment.getEnvironmentId;

    const getHiddenThreadTags = Effect.gen(function* () {
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(failed("Could not load peer settings.")),
      );
      return new Set(current.hideTaggedThreads ? current.hiddenThreadTags : []);
    });

    const computeIsTagHidden = (
      startThread: OrchestrationV2ThreadShell,
      hiddenTags: ReadonlySet<string>,
    ) =>
      Effect.gen(function* () {
        if (hiddenTags.size === 0) return false;
        let current: OrchestrationV2ThreadShell | null = startThread;
        const visited = new Set<string>();
        while (current && visited.size < 64) {
          if (visited.has(current.id)) break;
          visited.add(current.id);
          if (current.tags?.some((tag) => hiddenTags.has(tag))) {
            return true;
          }
          const followsParent: boolean =
            current.lineage?.relationshipToParent === "subagent" ||
            current.lineage?.sideChat === true;
          const nextId: ThreadId | undefined = followsParent
            ? (current.lineage?.parentThreadId ?? undefined)
            : current.delegatedFrom?.environmentId === localEnvironmentId
              ? current.delegatedFrom.threadId
              : undefined;
          if (!nextId) break;
          current = yield* threads.getThreadShell(nextId).pipe(Effect.orElseSucceed(() => null));
        }
        return false;
      });

    const relay = <A>(
      environmentId: EnvironmentId,
      path: string,
      schema: Schema.Decoder<A>,
      input: { readonly query?: Readonly<Record<string, string>>; readonly body?: unknown } = {},
    ) =>
      Effect.gen(function* () {
        const peer = yield* links.resolve(environmentId);
        if (input.body !== undefined && peer.link.access !== "operate") {
          return yield* error("denied", "This link can only read threads.");
        }
        const url = new URL(path, peer.origin);
        if (input.query) url.search = new URLSearchParams(input.query).toString();
        const response = yield* Effect.tryPromise({
          try: (signal) =>
            fetchPeer(url, {
              method: input.body === undefined ? "GET" : "POST",
              headers: {
                authorization: `Bearer ${Redacted.value(peer.token)}`,
                ...(input.body === undefined ? {} : { "content-type": "application/json" }),
              },
              ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
              cache: "no-store",
              redirect: "error",
              signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
            }),
          catch: () => error("unreachable", `${peer.link.label} did not answer.`),
        });
        if (response.status === 401 || response.status === 403) {
          return yield* error("denied", "The peer refused this request. Check its link access.");
        }
        if (response.status === 404) {
          return yield* error(
            "incompatible",
            "The peer does not support linked threads. Update Tabs on that machine.",
          );
        }
        const body = yield* Effect.tryPromise({
          try: () => response.json() as Promise<unknown>,
          catch: () => error("incompatible", "The peer returned an unsupported response."),
        });
        if (!response.ok) {
          const refused = Schema.decodeUnknownOption(PeerThreadError)(body);
          return yield* Option.isSome(refused)
            ? refused.value
            : error("failed", "The peer could not complete the request.");
        }
        return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(schema))(body).pipe(
          Effect.mapError(() =>
            error("incompatible", "The peer returned an unsupported response."),
          ),
        );
      });

    const loadThread = Effect.fn("peerThreads.loadThread")(function* (threadId: ThreadId) {
      const thread = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not load the linked thread.")));
      if (thread === null || thread.deletedAt !== null) return yield* missing();
      return thread;
    });

    const owns = (sessionId: AuthSessionId, threadId: ThreadId) =>
      ownership
        .allows(sessionId, threadId)
        .pipe(Effect.mapError(failed("Could not verify linked thread access.")));

    const verifyRead = Effect.fn("peerThreads.verifyRead")(function* (
      client: ThreadClient,
      threadId: ThreadId,
    ) {
      const granted = yield* ownership
        .canRead(client.sessionId, threadId, client.phone)
        .pipe(Effect.mapError(failed("Could not verify linked thread access.")));
      if (!granted) return yield* missing();
      return yield* loadThread(threadId);
    });

    const pairedReaders = Effect.map(auth.listSessions(), (sessions) =>
      sessions.filter(
        (session) =>
          isSharedPhone(session) ||
          (session.subject === PEER_LINK_SUBJECT &&
            session.method === "bearer-access-token" &&
            session.scopes.includes(AuthPeerReadScope)),
      ),
    ).pipe(Effect.mapError(failed("Could not load paired clients.")));

    const list = Effect.fn("peerThreads.list")(function* (client: ThreadClient) {
      const ids = yield* ownership
        .list(client.sessionId, client.phone)
        .pipe(Effect.mapError(failed("Could not load linked thread access.")));
      if (ids.length === 0 && !client.canLaunch) {
        return { canOperate: false, threads: [], projects: [] } satisfies PeerThreadManifest;
      }
      const projectShells = yield* projects
        .listShells()
        .pipe(Effect.mapError(failed("Could not load peer projects.")));
      const byId = new Map(projectShells.map((project) => [project.id, project]));
      const owned = yield* Effect.forEach(ids, (id) => threads.getThreadShell(id), {
        concurrency: 8,
      }).pipe(Effect.mapError(failed("Could not load linked threads.")));
      const hiddenTags = yield* getHiddenThreadTags;
      const validThreads = owned.filter(
        (thread): thread is OrchestrationV2ThreadShell =>
          thread !== null && thread.deletedAt === null,
      );
      const threadSummaries = yield* Effect.forEach(
        validThreads,
        (thread) =>
          Effect.gen(function* () {
            const isTagHidden = yield* computeIsTagHidden(thread, hiddenTags);
            return {
              threadId: thread.id,
              title: thread.title,
              status: thread.status,
              updatedAt: thread.updatedAt,
              projectId: thread.projectId,
              projectTitle: byId.get(thread.projectId)?.title ?? "Project",
              isTagHidden,
              isSubagent: thread.lineage?.relationshipToParent === "subagent",
              isSideChat: thread.lineage?.sideChat === true,
            } satisfies PeerThreadSummary;
          }),
        { concurrency: 8 },
      );
      return {
        canOperate: client.canLaunch,
        projects: client.canLaunch
          ? projectShells.map(({ id, title }) => ({ projectId: id, title }))
          : [],
        threads: threadSummaries.toSorted(
          (left, right) => right.updatedAt.epochMilliseconds - left.updatedAt.epochMilliseconds,
        ),
      } satisfies PeerThreadManifest;
    });

    const bounded = Effect.fn("peerThreads.bounded")(function* (
      threadId: ThreadId,
      phone: boolean,
    ) {
      const snapshot = yield* threads
        .getThreadSnapshotWindow(threadId, {
          rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
          userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
        })
        .pipe(Effect.mapError(failed("Could not load linked thread history.")));
      const item = buildBoundedThreadStreamSnapshot(snapshot);
      const { kind: _kind, ...data } = phone ? phoneSnapshot(item) : item;
      return {
        ...data,
        historyCursor: data.historyCursor ?? null,
        latestLocalTurnOrdinal: data.latestLocalTurnOrdinal ?? null,
        hasMoreHistory: data.hasMoreHistory ?? false,
      };
    });

    const historyPage = Effect.fn("peerThreads.historyPage")(function* (
      threadId: ThreadId,
      cursor: string,
      phone: boolean,
    ) {
      const invalid = () =>
        error("failed", "This history position is no longer available. Reopen the thread.");
      const decoded = yield* Effect.try({
        try: () => decodeThreadHistoryCursor(cursor),
        catch: invalid,
      });
      if (decoded.st !== threadId) return yield* invalid();
      const snapshot = yield* threads
        .getThreadSnapshotWindow(threadId, {
          rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
          userTurnLimit: OLDER_THREAD_USER_TURN_LIMIT,
          anchorItemId: TurnItemId.makeUnsafe(decoded.si),
          anchorThreadId: threadId,
        })
        .pipe(Effect.mapError(failed("Could not load linked thread history.")));
      const projection = projectThreadProjectionForWire(snapshot.projection);
      const page = yield* Effect.try({
        try: () =>
          selectHistoryPageFromCursor({
            items: phone ? phoneTimeline(projection) : projection.visibleTurnItems,
            cursor,
            snapshotSequence: snapshot.snapshotSequence,
          }),
        catch: invalid,
      });
      return {
        snapshotSequence: snapshot.snapshotSequence,
        items: page.items,
        nextCursor: page.nextCursor,
        hasMoreHistory: page.hasMoreHistory,
      };
    });

    const checkAccess = (
      request: HttpServerRequest.HttpServerRequest,
      sessionId: AuthSessionId,
      scope: AuthEnvironmentScope,
    ) =>
      auth.authenticateHttpRequest(request).pipe(
        Effect.map((current) => current.sessionId === sessionId && current.scopes.includes(scope)),
        Effect.orElseSucceed(() => false),
      );

    // Sessions and explicit shares can end while a stream is idle.
    const stopWhenDenied = (access: Effect.Effect<boolean>) =>
      access.pipe(
        Effect.repeat({ schedule: Schedule.spaced("10 seconds"), until: (allowed) => !allowed }),
      );

    const receiveStream = Effect.fn("peerThreads.receiveStream")(function* (
      client: ThreadClient,
      threadId: ThreadId,
    ) {
      const { sessionId, phone } = client;
      const sessions = yield* SessionStore;
      // Subscribe before checking the share to catch removals during stream setup.
      const sessionChanges = yield* sessions.subscribeChanges;
      const removals = phone ? yield* ownership.subscribeShareRemovals : undefined;
      yield* verifyRead(client, threadId);
      const canOperate = phone || (client.canLaunch && (yield* owns(sessionId, threadId)));
      if (phone) {
        yield* Effect.acquireRelease(sessions.markConnected(sessionId), () =>
          sessions.markDisconnected(sessionId),
        );
      }
      const request = yield* HttpServerRequest.HttpServerRequest;
      const items = yield* subscribeOrchestrationV2Thread({
        threadId,
        acceptBoundedSnapshot: true,
      }).pipe(Effect.mapError(failed("Could not subscribe to the linked thread.")));
      const hasAccess = checkAccess(
        request,
        sessionId,
        phone ? AuthPhoneSharedThreadsScope : AuthPeerReadScope,
      ).pipe(
        Effect.flatMap((valid) =>
          valid ? ownership.canRead(sessionId, threadId, phone) : Effect.succeed(false),
        ),
        Effect.orElseSucceed(() => false),
      );
      const revoked = PubSub.take(sessionChanges).pipe(
        Effect.repeat({
          until: (change) => change.type === "clientRemoved" && change.sessionId === sessionId,
        }),
      );
      const unshared = removals
        ? PubSub.take(removals).pipe(
            Effect.repeat({
              until: (change) => change.sessionId === sessionId && change.threadId === threadId,
            }),
          )
        : Effect.never;
      const stream = items.pipe(
        Stream.map(
          (item) =>
            ({
              type: "thread",
              canOperate,
              item: phone && item.kind === "snapshot" ? phoneSnapshot(item) : item,
            }) satisfies PeerThreadLiveUpdate,
        ),
        Stream.merge(heartbeat, { haltStrategy: "left" }),
        Stream.mapEffect((update) =>
          hasAccess.pipe(
            Effect.flatMap((allowed) =>
              allowed
                ? encodeUpdate(update).pipe(
                    Effect.mapError(failed("Could not encode linked activity.")),
                  )
                : Effect.fail(missing()),
            ),
          ),
        ),
        Stream.map((update) => encoder.encode(JSON.stringify(update) + "\n")),
        Stream.interruptWhen(Effect.raceFirst(stopWhenDenied(hasAccess), revoked)),
        Stream.interruptWhen(unshared),
        Stream.catchCause(() => Stream.empty),
      );
      return HttpServerResponse.stream(stream, {
        contentType: STREAM_CONTENT_TYPE,
        headers: STREAM_HEADERS,
      });
    });

    const relayStream = Effect.fn("peerThreads.relayStream")(function* (
      sessionId: AuthSessionId,
      query: typeof import("@tabs/contracts").PeerThreadRef.Type,
    ) {
      const peer = yield* links.resolve(query.environmentId);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(PEER_RECEIVE_THREAD_STREAM_PATH, peer.origin);
      url.searchParams.set("threadId", query.threadId);
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchPeer(url, {
            headers: {
              authorization: `Bearer ${Redacted.value(peer.token)}`,
              accept: STREAM_CONTENT_TYPE,
            },
            cache: "no-store",
            redirect: "error",
            signal,
          }),
        catch: () => error("unreachable", `${peer.link.label} did not answer.`),
      }).pipe(
        Effect.timeout("15 seconds"),
        Effect.catchTag("TimeoutError", failed(`${peer.link.label} did not answer.`)),
      );
      if (!response.ok || !response.body) {
        const body = yield* Effect.tryPromise({
          try: () => response.json() as Promise<unknown>,
          catch: () => undefined,
        }).pipe(
          Effect.timeoutOption("2 seconds"),
          Effect.orElseSucceed(() => Option.none()),
        );
        const refused = Option.isSome(body)
          ? Schema.decodeUnknownOption(PeerThreadError)(body.value)
          : Option.none();
        return yield* Option.isSome(refused)
          ? refused.value
          : error("unreachable", "The peer could not open a linked thread stream.");
      }
      const body = response.body;
      const allowed = checkAccess(request, sessionId, AuthOrchestrationReadScope);
      return HttpServerResponse.stream(
        Stream.fromReadableStream({
          evaluate: () => body,
          onError: () => error("unreachable", "The linked thread stream closed."),
        }).pipe(
          Stream.interruptWhen(stopWhenDenied(allowed)),
          Stream.catchCause(() => Stream.empty),
        ),
        { contentType: STREAM_CONTENT_TYPE, headers: STREAM_HEADERS },
      );
    });

    const action = Effect.fn("peerThreads.action")(function* (
      client: ThreadClient,
      input: PeerThreadAction,
    ) {
      const { sessionId, phone } = client;
      if (phone && input.type === "launch") {
        return yield* error("denied", "Phones can only control explicitly shared threads.");
      }
      const key = createHash("sha256")
        .update(JSON.stringify([sessionId, input.type, input.commandId]))
        .digest("hex");
      const commandId = CommandId.makeUnsafe(`peer-thread:${key}`);
      const messageId = MessageId.makeUnsafe(commandId);
      if (input.type === "launch") {
        const project = yield* projects
          .get(input.projectId)
          .pipe(Effect.mapError(failed("Could not load the peer project.")));
        if (Option.isNone(project))
          return yield* error("missing", "The peer project is unavailable.");
        const current = yield* settings.getSettings.pipe(
          Effect.mapError(failed("Could not load the peer settings.")),
        );
        const defaults = resolveProjectSettings(current, input.projectId, project.value).settings;
        const modelSelection = defaults.defaultModelSelection;
        if (modelSelection === null) {
          return yield* error("failed", "Set a default model for this project on the peer.");
        }
        const threadId = ThreadId.makeUnsafe(commandId);
        yield* ownership
          .grant(sessionId, threadId)
          .pipe(Effect.mapError(failed("Could not reserve the linked thread.")));
        yield* launches
          .launch({
            commandId,
            threadId,
            projectId: input.projectId,
            title: input.title,
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { messageId, text: input.text, attachments: [] },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.mapError(failed("Could not start the linked thread.")));
        return { threadId };
      }

      const { threadId } = input;
      if (!phone && !(yield* owns(sessionId, threadId))) return yield* missing();
      const shell = yield* phone ? verifyRead(client, threadId) : loadThread(threadId);
      if (input.type === "stop") {
        yield* threads
          .interruptThread({ projectId: shell.projectId, commandId, threadId })
          .pipe(Effect.mapError(failed("Could not stop the linked thread.")));
        return { threadId };
      }
      if ((phone || input.type === "send") && shell.runtimeMode !== "approval-required") {
        return yield* error(
          "denied",
          "Change the thread to approval-required access before responding remotely.",
        );
      }
      if (input.type === "send") {
        yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: input.text,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.mapError(failed("Could not send to the linked thread.")));
        return { threadId };
      }
      const pending = shell.pendingRuntimeRequest;
      if (
        phone &&
        input.type === "answer" &&
        (!isPhoneAnswer(input.answers) || JSON.stringify(input.answers).length > 100_000)
      ) {
        return yield* error("denied", "Send short text answers or selected options only.");
      }
      if (
        phone &&
        (pending?.id !== input.requestId ||
          (input.type === "approve"
            ? !Schema.is(ProviderRequestKind)(pending.kind)
            : pending.kind !== "user_input"))
      ) {
        return yield* error("denied", "This request is no longer awaiting that response.");
      }
      yield* threads
        .dispatch({
          type: "runtime-request.respond",
          commandId,
          threadId,
          requestId: input.requestId,
          ...(input.type === "approve" ? { decision: input.decision } : { answers: input.answers }),
        })
        .pipe(
          Effect.mapError(failed("The request could not be answered. It may have already closed.")),
        );
      return { threadId };
    });

    return handlers
      .handle("list", ({ query }) =>
        Effect.gen(function* () {
          const session = yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          yield* noStore;
          const manifest = yield* relay(
            query.environmentId,
            PEER_RECEIVE_THREADS_PATH,
            PeerThreadManifest,
          );
          return session.scopes.has(AuthOrchestrationOperateScope)
            ? manifest
            : { ...manifest, canOperate: false, projects: [] };
        }),
      )
      .handle("stream", ({ query }) =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.flatMap((session) => relayStream(session.sessionId, query)),
        ),
      )
      .handle("receiveStream", ({ query }) =>
        Effect.gen(function* () {
          const client = yield* allowThreadClient("read");
          return yield* receiveStream(client, query.threadId);
        }),
      )
      .handle("snapshot", ({ query }) =>
        Effect.gen(function* () {
          const session = yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          yield* noStore;
          const snapshot = yield* relay(
            query.environmentId,
            PEER_RECEIVE_THREAD_PATH,
            PeerThreadSnapshot,
            {
              query: { threadId: query.threadId },
            },
          );
          return session.scopes.has(AuthOrchestrationOperateScope)
            ? snapshot
            : { ...snapshot, canOperate: false };
        }),
      )
      .handle("history", ({ query }) =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.andThen(noStore),
          Effect.andThen(
            relay(
              query.environmentId,
              PEER_RECEIVE_THREAD_HISTORY_PATH,
              OrchestrationV2ThreadHistoryPage,
              {
                query: { threadId: query.threadId, cursor: query.cursor },
              },
            ),
          ),
        ),
      )
      .handle("item", ({ query }) =>
        requireEnvironmentScope(AuthOrchestrationReadScope).pipe(
          Effect.andThen(noStore),
          Effect.andThen(
            relay(
              query.environmentId,
              PEER_RECEIVE_THREAD_ITEM_PATH,
              OrchestrationV2GetTurnItemResult,
              {
                query: { threadId: query.threadId, itemId: query.itemId },
              },
            ),
          ),
        ),
      )
      .handle("action", ({ payload }) =>
        requireEnvironmentScope(AuthOrchestrationOperateScope).pipe(
          Effect.andThen(noStore),
          Effect.andThen(
            relay(payload.environmentId, PEER_RECEIVE_THREAD_ACTION_PATH, PeerThreadIds, {
              body: payload.action,
            }),
          ),
        ),
      )
      .handle("shares", ({ query }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          yield* noStore;
          yield* loadThread(query.threadId);
          const sessions = yield* pairedReaders;
          return yield* Effect.forEach(sessions, (session) =>
            Effect.gen(function* () {
              const phone = isSharedPhone(session);
              const [owned, canRead] = yield* Effect.all([
                phone ? Effect.succeed(false) : owns(session.sessionId, query.threadId),
                ownership
                  .canRead(session.sessionId, query.threadId, phone)
                  .pipe(Effect.mapError(failed("Could not read thread shares."))),
              ]);
              return {
                sessionId: session.sessionId,
                label: session.client.label ?? (phone ? "Phone" : "Linked environment"),
                ...(phone ? { phone: true as const } : {}),
                expiresAt: session.expiresAt,
                owned,
                canRead,
              };
            }),
          );
        }),
      )
      .handle("changeShare", ({ payload }) =>
        Effect.gen(function* () {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          yield* noStore;
          yield* loadThread(payload.threadId);
          const sessions = yield* pairedReaders;
          const client = sessions.find((session) => session.sessionId === payload.sessionId);
          if (!client) {
            return yield* error("missing", "This paired session has ended.");
          }
          if (payload.enabled && isSharedPhone(client)) {
            yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          }
          yield* ownership
            .share(payload.sessionId, payload.threadId, payload.enabled)
            .pipe(Effect.mapError(failed("Could not save linked thread access.")));
          return { updated: true };
        }),
      )
      .handle("receiveList", () =>
        allowThreadClient("read").pipe(
          Effect.tap(() => noStore),
          Effect.flatMap(list),
        ),
      )
      .handle("receiveSnapshot", ({ query }) =>
        Effect.gen(function* () {
          const client = yield* allowThreadClient("read");
          yield* noStore;
          const thread = yield* verifyRead(client, query.threadId);
          const snapshot = yield* bounded(query.threadId, client.phone);
          const hiddenTags = yield* getHiddenThreadTags;
          const isTagHidden = yield* computeIsTagHidden(thread, hiddenTags);
          const canOperate =
            client.phone || (client.canLaunch && (yield* owns(client.sessionId, query.threadId)));
          return { ...snapshot, canOperate, isTagHidden };
        }),
      )
      .handle("receiveHistory", ({ query }) =>
        allowThreadClient("read").pipe(
          Effect.tap(() => noStore),
          Effect.tap((client) => verifyRead(client, query.threadId)),
          Effect.flatMap((client) => historyPage(query.threadId, query.cursor, client.phone)),
        ),
      )
      .handle("receiveItem", ({ query }) =>
        allowThreadClient("read").pipe(
          Effect.tap(() => noStore),
          Effect.flatMap((client) => verifyRead(client, query.threadId)),
          Effect.andThen(
            threads
              .getTurnItem(query)
              .pipe(Effect.mapError(failed("Could not open the linked activity."))),
          ),
        ),
      )
      .handle("receiveAction", ({ payload }) =>
        allowThreadClient("operate").pipe(
          Effect.tap(() => noStore),
          Effect.flatMap((client) => action(client, payload)),
        ),
      );
  }),
);
