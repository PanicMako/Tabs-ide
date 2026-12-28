import { assert, expect, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AuthSessionId,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_PROTOCOL_VERSION,
  PreviewTabId,
  ProjectId,
  ThreadId,
  UsageLimitSourceId,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ApplicationStoredEvent,
} from "@tabs/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";
import { RpcSerialization, RpcServer } from "effect/unstable/rpc";
import WebSocket from "ws";

import type { SessionCredentialChange } from "./auth/SessionStore.ts";
import { figmaCanvasJournal } from "./mcp/toolkits/figmaCanvas/journal.ts";
import { resolveAttachmentPathById } from "./attachmentStore.ts";
import * as Config from "./config.ts";
import { makeShellChangeLog } from "./orchestration-v2/ShellChangeLog.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import {
  hasCompatibleOrchestrationProtocol,
  persistChatAttachments,
  readOwnedFigmaCanvasResult,
  resolveAvailableEditorsForConfig,
  serveSessionWebSocket,
  SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT,
  shouldUseBoundedThreadSnapshot,
  subscribeOrchestrationV2Shell,
  subscribeOrchestrationV2Thread,
  withLateEditorConfig,
} from "./ws.ts";

it.effect.each([
  { mode: "replay", highWater: 2, payloadBytes: 1, contiguous: true },
  { mode: "changed rows", highWater: 1_500, payloadBytes: 1, contiguous: true },
  {
    mode: "changed rows over the byte budget",
    highWater: 2,
    payloadBytes: 9_000_000,
    contiguous: true,
  },
  { mode: "snapshot", highWater: 1_500, payloadBytes: 1, contiguous: false },
])("resumes a shell with $mode", ({ mode, highWater, payloadBytes, contiguous }) =>
  Effect.gen(function* () {
    const Threads = yield* Effect.promise(
      () => import("./orchestration-v2/ThreadManagementService.ts"),
    );
    const Events = yield* Effect.promise(() => import("./persistence/OrchestrationEventStore.ts"));
    const Projects = yield* Effect.promise(() => import("./orchestration-v2/ProjectStore.ts"));
    const Project = yield* Effect.promise(() => import("./project/ProjectService.ts"));
    const Enrichment = yield* Effect.promise(() => import("./project/ProjectEnrichmentService.ts"));
    const changes = makeShellChangeLog();
    const projectId = ProjectId.make("removed-project");
    const event = (sequence: number) =>
      ({
        sequence,
        aggregateKind: "project",
        aggregateId: projectId,
        type: "project.deleted",
      }) as ApplicationStoredEvent;
    changes.record(
      Array.from({ length: highWater }, (_, index) => event(index + 1)).filter(
        (stored) => contiguous || stored.sequence !== 2,
      ),
    );
    const loaded = {
      deltaReplay: false,
      snapshot: false,
      liveAfter: undefined as number | undefined,
    };
    const enrichment = yield* PubSub.unbounded<never>();
    const dependencies = Layer.mergeAll(
      SqlitePersistence.layerMemory,
      Layer.mock(Threads.ThreadManagementService)({
        getShellSnapshot: () =>
          Effect.sync(() => {
            loaded.snapshot = true;
            return {
              schemaVersion: 1,
              snapshotSequence: highWater,
              threads: [],
              archivedThreads: [],
            };
          }),
      }),
      Layer.mock(Events.OrchestrationEventStore)({
        latestApplicationSequence: Effect.succeed(highWater),
        getReplayStats: () =>
          Effect.succeed({ eventCount: highWater, rawPayloadBytes: payloadBytes }),
        shellChangesAfter: (afterSequence) =>
          Effect.sync(() => changes.changesAfter(afterSequence)),
        readApplicationEvents: () =>
          Stream.suspend(() => {
            loaded.deltaReplay = true;
            return Stream.make(event(highWater));
          }),
        streamProjectedApplicationEvents: ({ afterSequence, project }) =>
          Stream.suspend(() => {
            loaded.liveAfter = afterSequence;
            return Stream.make(project(event(highWater + 1)));
          }),
      }),
      Layer.mock(Projects.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
      Layer.mock(Project.ProjectService)({}),
      Layer.mock(Enrichment.ProjectEnrichmentService)({
        subscribeChanges: PubSub.subscribe(enrichment),
      }),
    );
    const stream = yield* subscribeOrchestrationV2Shell({
      afterSequence: 0,
      requestCompletionMarker: true,
    }).pipe(Effect.provide(dependencies));
    const items = yield* stream.pipe(Stream.take(3), Stream.runCollect);
    expect(items).toMatchObject([
      mode === "snapshot"
        ? { kind: "snapshot", snapshot: { snapshotSequence: highWater } }
        : { kind: "project.removed", sequence: highWater, projectId },
      { kind: "synchronized" },
      { kind: "project.removed", sequence: highWater + 1, projectId },
    ]);
    expect(loaded.deltaReplay).toBe(mode === "replay");
    expect(loaded.snapshot).toBe(mode === "snapshot");
    expect(loaded.liveAfter).toBe(highWater);
  }).pipe(Effect.scoped),
);

it("accepts only the current orchestration protocol before websocket RPC setup", () => {
  assert.isTrue(
    hasCompatibleOrchestrationProtocol(
      new URL(`https://host.test/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}`),
    ),
  );
  assert.isFalse(hasCompatibleOrchestrationProtocol(new URL("https://host.test/ws")));
  assert.isFalse(
    hasCompatibleOrchestrationProtocol(
      new URL(`https://host.test/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION - 1}`),
    ),
  );
});

const attachmentLayer = Config.ServerConfig.layerTest(process.cwd(), {
  prefix: "tabs-queued-attachments-",
}).pipe(Layer.provideMerge(NodeServices.layer));

const queuedAttachments = {
  threadId: ThreadId.make("attachment-thread"),
  messageId: MessageId.make("queued-message"),
  attachments: [
    {
      type: "file",
      name: "prompt.TXT",
      mimeType: "text/plain",
      dataUrl: "data:text/plain;charset=utf-8;base64,QUJD",
      sizeBytes: 3,
      source: { _tag: "pasted-text" },
    },
    {
      type: "image",
      name: "preview.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AQID",
      sizeBytes: 3,
      source: {
        kind: "snap-shot",
        capturedAt: "2026-08-24T11:00:00.000Z",
        appName: "Editor",
        windowTitle: "Draft",
      },
    },
  ],
} as const;

const readQueuedAttachment = Effect.fn(function* (attachmentId: string) {
  const { attachmentsDir } = yield* Config.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = resolveAttachmentPathById({ attachmentsDir, attachmentId });
  if (!path) throw new Error("Queued attachment cannot be resolved by ID");
  return Array.from(yield* fileSystem.readFile(path));
});

it.effect("resolves queued attachments by ID and preserves their types and sources", () =>
  Effect.gen(function* () {
    const saved = yield* persistChatAttachments(queuedAttachments);
    expect(yield* readQueuedAttachment(saved[0]!.id)).toEqual([65, 66, 67]);
    expect(yield* readQueuedAttachment(saved[1]!.id)).toEqual([1, 2, 3]);
    for (const [index, attachment] of queuedAttachments.attachments.entries()) {
      expect(saved[index]).toMatchObject({
        name: attachment.name,
        type: attachment.type,
        mimeType: attachment.mimeType,
        source: attachment.source,
        sizeBytes: attachment.sizeBytes,
      });
      expect(saved[index]).not.toHaveProperty("dataUrl");
    }
  }).pipe(Effect.provide(attachmentLayer)),
);

it.effect("retries queued attachments in place and keeps earlier bytes after an edit", () =>
  Effect.gen(function* () {
    const original = yield* persistChatAttachments(queuedAttachments);
    expect(yield* persistChatAttachments(queuedAttachments)).toEqual(original);
    const [file, image] = queuedAttachments.attachments;
    const wrapped = yield* persistChatAttachments({
      ...queuedAttachments,
      attachments: [
        { ...file, dataUrl: "data:text/plain;base64,QU JD" },
        { ...image, dataUrl: "data:image/png;base64,AQ\nID" },
      ],
    });
    expect(wrapped).toEqual(original);
    const edited = yield* persistChatAttachments({
      ...queuedAttachments,
      attachments: [
        { ...file, dataUrl: "data:text/plain;base64,REVG" },
        { ...image, dataUrl: "data:image/png;base64,BAUG" },
      ],
    });
    expect(edited[0]!.id).not.toBe(original[0]!.id);
    expect(edited[1]!.id).not.toBe(original[1]!.id);
    expect(yield* readQueuedAttachment(original[0]!.id)).toEqual([65, 66, 67]);
    expect(yield* readQueuedAttachment(original[1]!.id)).toEqual([1, 2, 3]);
    expect(yield* readQueuedAttachment(edited[0]!.id)).toEqual([68, 69, 70]);
    expect(yield* readQueuedAttachment(edited[1]!.id)).toEqual([4, 5, 6]);
  }).pipe(Effect.provide(attachmentLayer)),
);

it.effect("rejects malformed queued attachments without writing them", () =>
  Effect.gen(function* () {
    const [file, image] = queuedAttachments.attachments;
    for (const attachment of [
      { ...file, dataUrl: "data:;base64,QUJD" },
      { ...image, dataUrl: "data:image/jpeg;base64,AQID" },
      { ...file, sizeBytes: 4 },
    ]) {
      const error = yield* persistChatAttachments({
        ...queuedAttachments,
        attachments: [attachment],
      }).pipe(Effect.flip);
      expect(error._tag).toBe("PersistChatAttachmentsError");
    }
    const { attachmentsDir } = yield* Config.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    expect(yield* fileSystem.readDirectory(attachmentsDir)).toEqual([]);
  }).pipe(Effect.provide(attachmentLayer)),
);

it("keeps full thread snapshot fallback unless the client opts into bounded history", () => {
  assert.isFalse(shouldUseBoundedThreadSnapshot({}));
  assert.isFalse(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: false }));
  assert.isTrue(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: true }));
});

it("signing out a phone closes all its live RPC sockets and leaves other devices connected", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.unbounded<SessionCredentialChange>();
        const server = yield* Layer.build(
          NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }),
        );
        const address = Context.get(server, HttpServer.HttpServer).address;
        if (address._tag !== "TcpAddress") throw new Error("Expected a TCP listener.");
        const route = HttpRouter.add(
          "GET",
          "/ws",
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            const sessionId = AuthSessionId.make(request.cookies.session!);
            const subscription = yield* PubSub.subscribe(changes);
            const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
            yield* protocol
              .run((id) => protocol.send(id, { _tag: "Pong" }))
              .pipe(Effect.forkScoped);
            return yield* serveSessionWebSocket({ sessionId }, subscription, httpEffect);
          }).pipe(Effect.provide(RpcSerialization.layerJson)),
        );
        yield* Layer.build(
          HttpRouter.serve(route, { disableLogger: true, disableListenLog: true }),
        ).pipe(Effect.provide(server));

        const url = `ws://127.0.0.1:${address.port}/ws?orchestrationProtocol=2`;
        const connect = (id: string) =>
          new WebSocket(url, { headers: { cookie: `session=${id}` } });
        const clients = [connect("phone"), connect("phone"), connect("laptop")] as const;
        const signal = AbortSignal.timeout(3_000);
        try {
          yield* Effect.promise(() =>
            Promise.all(clients.map((socket) => once(socket, "open", { signal }))),
          );
          const closed = clients.slice(0, 2).map((socket) => once(socket, "close", { signal }));
          yield* PubSub.publish(changes, {
            type: "clientRemoved",
            sessionId: AuthSessionId.make("phone"),
          });
          yield* Effect.promise(() => Promise.all(closed));
          const pong = once(clients[2], "message", { signal });
          clients[2].send(JSON.stringify({ _tag: "Ping" }));
          const [reply] = yield* Effect.promise(() => pong);
          expect(JSON.parse(String(reply))).toEqual({ _tag: "Pong" });
        } finally {
          for (const socket of clients) socket.terminate();
        }
      }),
    ),
  );
});

it.effect("refuses an upgrade revoked during setup and interrupts an expired session", () =>
  Effect.gen(function* () {
    const sessionId = AuthSessionId.make("phone");
    const changes = yield* PubSub.unbounded<SessionCredentialChange>();
    const subscription = yield* PubSub.subscribe(changes);
    yield* PubSub.publish(changes, { type: "clientRemoved", sessionId });
    const blocked = yield* serveSessionWebSocket(
      { sessionId },
      subscription,
      Effect.die("A revoked socket must not upgrade"),
    );
    expect(blocked.status).toBe(401);

    const expiresAt = DateTime.add(yield* DateTime.now, { seconds: 10 });
    const interrupted = yield* Deferred.make<void>();
    const socket = Effect.never.pipe(
      Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      Effect.as(HttpServerResponse.empty()),
    );
    const fiber = yield* serveSessionWebSocket({ sessionId, expiresAt }, subscription, socket).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust(Duration.seconds(9));
    expect(yield* Deferred.isDone(interrupted)).toBe(false);
    yield* TestClock.adjust(Duration.seconds(1));
    expect(yield* Deferred.isDone(interrupted)).toBe(true);
    yield* Fiber.join(fiber);
    const expired = yield* serveSessionWebSocket(
      { sessionId, expiresAt },
      subscription,
      Effect.die("An expired socket must not upgrade"),
    );
    expect(expired.status).toBe(401);
  }).pipe(Effect.scoped),
);

it.effect("releases the socket and its session subscription on server shutdown", () =>
  Effect.gen(function* () {
    const sessionId = AuthSessionId.make("phone");
    const expiresAt = DateTime.add(yield* DateTime.now, { days: 30 });
    const changes = yield* PubSub.unbounded<SessionCredentialChange>();
    const opened = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const socket = Deferred.succeed(opened, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          Effect.as(HttpServerResponse.empty()),
        );
        yield* serveSessionWebSocket({ sessionId, expiresAt }, subscription, socket).pipe(
          Effect.forkScoped,
        );
        yield* Deferred.await(opened);
      }),
    );
    expect(yield* Deferred.isDone(interrupted)).toBe(true);
    yield* PubSub.publish(changes, { type: "clientRemoved", sessionId });
    expect(yield* PubSub.size(changes)).toBe(0);
  }),
);

it("reads a verified Figma receipt only for its journal owner", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "tabs-figma-receipt-rpc-"));
  const environmentId = EnvironmentId.make("desktop");
  const threadId = ThreadId.make("figma-thread");
  const projectId = ProjectId.make("figma-project");
  const operationId = "1a".repeat(32);
  const target = {
    projectId,
    tabId: PreviewTabId.make("custom-figma"),
    profileId: "work",
    hostKey: "desktop-work",
    attachmentId: "dd056428-88b4-4cb7-96c5-97503c89f805",
    mainFileKey: "design-main",
    fileKey: "design-branch",
    nodeId: "1:2",
  };
  const receipt = {
    target,
    frameNodeId: "2:3",
    textNodeId: "2:4",
    verifiedAt: "2026-11-26T00:00:00.000Z",
  };
  const journal = figmaCanvasJournal(stateDir, operationId);
  const read = (owner = { environmentId, projectId }, input = { operationId, threadId }) =>
    Effect.runPromise(readOwnedFigmaCanvasResult(stateDir, owner, input));
  const assertUnavailable = (result: Promise<unknown>) =>
    expect(result).rejects.toThrow("The saved Figma frame is unavailable in this thread.");
  try {
    await assertUnavailable(read());
    await journal.reserve({ environmentId, threadId }, target, "designer@example.com");
    await assertUnavailable(read());
    await journal.saveReceipt(receipt);
    assert.deepEqual(await read(), receipt);
    await assertUnavailable(read({ environmentId: EnvironmentId.make("other"), projectId }));
    await assertUnavailable(read({ environmentId, projectId: ProjectId.make("other") }));
    await assertUnavailable(read(undefined, { operationId, threadId: ThreadId.make("other") }));

    const otherOperationId = "2b".repeat(32);
    const mismatched = figmaCanvasJournal(stateDir, otherOperationId);
    await mismatched.reserve({ environmentId, threadId }, target, "designer@example.com");
    await mismatched.saveReceipt({ ...receipt, target: { ...target, profileId: "personal" } });
    await assertUnavailable(read(undefined, { operationId: otherOperationId, threadId }));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

it.effect("does not block server config when editor discovery never resolves", () =>
  Effect.gen(function* () {
    const discoveryInterrupted = yield* Deferred.make<void>();
    const responseFiber = yield* resolveAvailableEditorsForConfig(
      Effect.never.pipe(
        Effect.onInterrupt(() => Deferred.succeed(discoveryInterrupted, undefined)),
      ),
    ).pipe(Effect.forkChild);

    yield* TestClock.adjust(Duration.seconds(5));

    const availableEditors = yield* Fiber.join(responseFiber);
    yield* Deferred.await(discoveryInterrupted);
    assert.deepEqual(availableEditors, []);
  }),
);

it.effect("gives up on editors after the short snapshot budget when late updates follow", () =>
  Effect.gen(function* () {
    const responseFiber = yield* resolveAvailableEditorsForConfig(
      Effect.never,
      SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT,
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust(SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT);
    assert.deepEqual(yield* Fiber.join(responseFiber), []);
  }),
);

// Only the fields the late-editor fold reads or rewrites.
const snapshotConfig = (fields: Partial<ServerConfig>) =>
  ({ availableEditors: [], settings: {}, ...fields }) as unknown as ServerConfig;

const settingsUpdated = (settings: object): ServerConfigStreamEvent => ({
  version: 1,
  type: "settingsUpdated",
  payload: { settings: settings as ServerConfig["settings"] },
});

it.effect("resends late editors without rolling back updates already sent", () =>
  Effect.gen(function* () {
    const settingsSent = yield* Deferred.make<void>();
    const events = yield* withLateEditorConfig(
      snapshotConfig({ settings: { enableProviderUpdateChecks: true } as never }),
      Stream.make(settingsUpdated({ enableProviderUpdateChecks: false })),
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        // Holds the late snapshot until the settings change has gone out.
        resolveFileManagerRevealKind: () =>
          Deferred.await(settingsSent).pipe(Effect.as("file-explorer" as const)),
      },
    ).pipe(
      Stream.tap((event) =>
        event.type === "settingsUpdated" ? Deferred.succeed(settingsSent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );

    const [first, second] = Array.from(events);
    assert.equal(events.length, 2);
    assert.equal(first?.type, "settingsUpdated");
    assert.equal(second?.type, "snapshot");
    if (second?.type === "snapshot") {
      assert.deepEqual(second.config.availableEditors, ["file-manager"]);
      assert.equal(second.config.shellRevealInFileManagerKind, "file-explorer");
      assert.deepEqual(second.config.settings, { enableProviderUpdateChecks: false } as never);
    }
  }),
);

it.effect("retains the latest quota readings when a slow editor scan sends a second snapshot", () =>
  Effect.gen(function* () {
    const sent = yield* Deferred.make<void>();
    const sources = [
      {
        id: UsageLimitSourceId.make("budget"),
        kind: "http",
        label: "Team",
        checkedAt: "2026-10-01T00:00:00.000Z",
        accounts: [],
        quotaAccounts: [],
      },
    ] as const;
    const update: ServerConfigStreamEvent = {
      version: 1,
      type: "usageLimitSourcesUpdated",
      payload: { sources },
    };
    const events = yield* withLateEditorConfig(
      snapshotConfig({ usageLimitSources: [] }),
      Stream.make(update),
      {
        resolveAvailableEditors: () => Deferred.await(sent).pipe(Effect.as(["vscode"])),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
      },
    ).pipe(
      Stream.tap((event) =>
        event.type === "usageLimitSourcesUpdated" ? Deferred.succeed(sent, undefined) : Effect.void,
      ),
      Stream.runCollect,
    );
    const [, late] = Array.from(events);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") assert.deepEqual(late.config.usageLimitSources, sources);
  }),
);

it.effect("sends no late snapshot when the scan matches the snapshot", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["vscode"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["vscode"]),
        resolveFileManagerRevealKind: () => Effect.succeed(undefined),
      },
    ).pipe(Stream.runCollect);

    assert.equal(events.length, 0);
  }),
);

it.effect("resends a file manager reveal kind that missed the snapshot", () =>
  Effect.gen(function* () {
    const events = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: () => Effect.succeed("file-explorer"),
      },
    ).pipe(Stream.runCollect);

    const [late] = Array.from(events);
    assert.equal(events.length, 1);
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }),
);

// The real launcher on Windows over a filesystem whose probes park until
// released, like a host too busy to finish discovery inside the snapshot timeout.
const makeParkedWindowsLauncher = Effect.gen(function* () {
  const parkedProbes = yield* Queue.unbounded<void>();
  const release = yield* Deferred.make<void>();
  const launcher = yield* ExternalLauncher.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          stat: () =>
            Queue.offer(parkedProbes, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as({ type: "File" } as FileSystem.File.Info),
            ),
        }),
        Path.layer,
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("unexpected spawn")),
        ),
      ),
    ),
  );
  const onWindows = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostProcessPlatform, "win32"),
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { PATH: "C:\\t3-late-editors-test", PATHEXT: ".EXE" },
          }),
        ),
      ),
    );
  return {
    editors: {
      resolveAvailableEditors: () => onWindows(launcher.resolveAvailableEditors()),
      resolveFileManagerRevealKind: () => onWindows(launcher.resolveFileManagerRevealKind()),
    },
    probeParked: Queue.take(parkedProbes),
    releaseProbes: Deferred.succeed(release, undefined),
  };
});

it.effect("recovers editors after a real scan outlasts the config timeout", () =>
  Effect.gen(function* () {
    const { editors, probeParked, releaseProbes } = yield* makeParkedWindowsLauncher;

    const snapshotFiber = yield* resolveAvailableEditorsForConfig(
      editors.resolveAvailableEditors(),
    ).pipe(Effect.forkChild);
    yield* probeParked;
    yield* TestClock.adjust(Duration.seconds(5));
    const snapshotEditors = yield* Fiber.join(snapshotFiber);
    assert.deepEqual(snapshotEditors, []);

    const lateFiber = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: snapshotEditors }),
      Stream.empty,
      editors,
    ).pipe(Stream.runCollect, Effect.forkChild);
    yield* releaseProbes;

    const [late] = Array.from(yield* Fiber.join(lateFiber));
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.availableEditors.includes("vscode"), true);
    }
  }).pipe(Effect.scoped),
);

it.effect("recovers a reveal kind whose real probe outlasts the config timeout", () =>
  Effect.gen(function* () {
    const { editors, probeParked, releaseProbes } = yield* makeParkedWindowsLauncher;

    // The snapshot's bounded probe timed out: file manager, but no reveal kind.
    const lateFiber = yield* withLateEditorConfig(
      snapshotConfig({ availableEditors: ["file-manager"] }),
      Stream.empty,
      {
        resolveAvailableEditors: () => Effect.succeed(["file-manager"]),
        resolveFileManagerRevealKind: editors.resolveFileManagerRevealKind,
      },
    ).pipe(Stream.runCollect, Effect.forkChild);
    yield* probeParked;
    yield* TestClock.adjust(Duration.seconds(6));
    yield* releaseProbes;

    const [late] = Array.from(yield* Fiber.join(lateFiber));
    assert.equal(late?.type, "snapshot");
    if (late?.type === "snapshot") {
      assert.equal(late.config.shellRevealInFileManagerKind, "file-explorer");
    }
  }).pipe(Effect.scoped),
);

it.effect("only deduplicates live RPC bodies for clients that support versioned recovery", () =>
  Effect.gen(function* () {
    const Threads = yield* Effect.promise(
      () => import("./orchestration-v2/ThreadManagementService.ts"),
    );
    const Events = yield* Effect.promise(() => import("./persistence/OrchestrationEventStore.ts"));
    const body = "Unicode 🌍\n".repeat(1000);
    const base = { id: "item", threadId: "thread", updatedAt: "2026-10-29T00:00:00.000Z" };
    const records = [
      {
        sequence: 1,
        event: { ...base, type: "message.updated", payload: { id: "message", text: body } },
      },
      {
        sequence: 2,
        event: {
          ...base,
          type: "turn-item.updated",
          payload: { ...base, type: "assistant_message", messageId: "message", text: body },
        },
      },
    ];
    const dependencies = Layer.mergeAll(
      Layer.mock(Threads.ThreadManagementService)({
        ensureLegacyTranscript: () => Effect.void,
        streamStoredEventsFrom: () => Stream.fromIterable(records as never),
      }),
      Layer.mock(Events.OrchestrationEventStore)({
        latestAgentSequence: () => Effect.succeed(0),
        getAgentReplayStats: () =>
          Effect.succeed({ eventCount: 0, rawPayloadBytes: 0, hasCreateEvent: false }),
        readAgentEvents: () => Stream.empty,
      }),
    );
    for (const flags of [
      {},
      { acceptDedupedBodies: true },
      { acceptDedupedBodies: true, acceptVersionedLiveBodies: true },
    ]) {
      const stream = yield* subscribeOrchestrationV2Thread({
        threadId: "thread" as never,
        afterSequence: 0,
        ...flags,
      }).pipe(Effect.provide(dependencies));
      const items = yield* Stream.runCollect(stream);
      const last = Array.from(items).at(-1)!;
      assert.strictEqual(last.kind, "event");
      if (last.kind !== "event" || last.event.type !== "turn-item.updated")
        throw new Error("Missing reply event");
      assert.deepEqual<unknown>(last.event.payload, {
        ...records[1]!.event.payload,
        ...("acceptVersionedLiveBodies" in flags
          ? { text: "", textOmitted: true, bodySourceSequence: 1 }
          : {}),
      });
    }
  }),
);
