import { assert, expect, it } from "@effect/vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EnvironmentId,
  ORCHESTRATION_PROTOCOL_VERSION,
  PreviewTabId,
  ProjectId,
  ThreadId,
  UsageLimitSourceId,
  type ServerConfig,
  type ServerConfigStreamEvent,
} from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcessSpawner } from "effect/unstable/process";

import { figmaCanvasJournal } from "./mcp/toolkits/figmaCanvas/journal.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import {
  hasCompatibleOrchestrationProtocol,
  readOwnedFigmaCanvasResult,
  resolveAvailableEditorsForConfig,
  SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT,
  shouldUseBoundedThreadSnapshot,
  subscribeOrchestrationV2Thread,
  withLateEditorConfig,
} from "./ws.ts";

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

it("keeps full thread snapshot fallback unless the client opts into bounded history", () => {
  assert.isFalse(shouldUseBoundedThreadSnapshot({}));
  assert.isFalse(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: false }));
  assert.isTrue(shouldUseBoundedThreadSnapshot({ acceptBoundedSnapshot: true }));
});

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
