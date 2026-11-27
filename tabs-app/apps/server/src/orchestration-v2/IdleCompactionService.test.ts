import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { IdleCompactionCandidate } from "./IdleCompaction.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.parse("2026-01-01T12:00:00.000Z");

function completedThread(expiresInMs: number): IdleCompactionCandidate {
  const modelSelection = { instanceId: "claudeAgent", model: "claude-sonnet" };
  return {
    thread: {
      id: "thread-1",
      projectId: "project-1",
      deletedAt: null,
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      snoozedUntil: null,
      lineage: { relationshipToParent: "root" },
      activeProviderThreadId: "pt-1",
      providerInstanceId: "claudeAgent",
      modelSelection,
    },
    run: {
      id: "run-1",
      ordinal: 1,
      status: "completed",
      startedAt: DateTime.makeUnsafe(NOW - 60_000),
      completedAt: DateTime.makeUnsafe(NOW - 1_000),
      userMessageId: "msg-1",
      providerThreadId: "pt-1",
      providerInstanceId: "claudeAgent",
      activeAttemptId: "attempt-1",
      modelSelection,
    },
    message: { id: "msg-1", text: "refactor the parser" },
    providerThread: {
      id: "pt-1",
      appThreadId: "thread-1",
      ownerNodeId: null,
      driver: "claudeAgent",
      providerInstanceId: "claudeAgent",
      nativeThreadRef: { nativeId: "native-1" },
      status: "active",
    },
    usage: {
      usedTokens: 200_000,
      promptCacheExpiresAt: iso(NOW + expiresInMs),
      updatedAt: iso(NOW - 1_000),
    },
  } as never;
}

const run = (input: {
  mode: "off" | "beforeCacheExpires";
  expiresInMs: number;
  becameBusy?: boolean;
}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const dispatched: unknown[] = [];
    const records = completedThread(input.expiresInMs);
    let reads = 0;
    const orchestrator = {
      streamDomainEvents: Stream.make({
        type: "run.updated",
        threadId: "thread-1",
        payload: { id: "run-1", status: "completed" },
      }),
      dispatchIdleCompaction: (command: unknown, check: Effect.Effect<boolean>) =>
        Effect.gen(function* () {
          if (yield* check) dispatched.push(command);
        }),
    };
    const projections = {
      getIdleCompactionCandidate: () =>
        Effect.sync(() => (++reads > 1 && input.becameBusy ? null : records)),
    };
    const settings = {
      getSettings: Effect.succeed({
        providers: { claudeAgent: { enabled: true, idleCompaction: input.mode } },
        providerInstances: {},
      }),
    };
    yield* Effect.gen(function* () {
      const service = yield* IdleCompactionService.make;
      yield* service.start();
      yield* TestClock.adjust("1 second");
    }).pipe(
      Effect.provideService(Orchestrator.OrchestratorV2, orchestrator as never),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, projections as never),
      Effect.provideService(ServerSettings.ServerSettingsService, settings as never),
      Effect.scoped,
    );
    return dispatched;
  });

describe("IdleCompactionService", () => {
  it.effect("sends /compact once the cache is close to expiring", () =>
    Effect.gen(function* () {
      const dispatched = (yield* run({ mode: "beforeCacheExpires", expiresInMs: 60_000 })) as Array<
        Record<string, unknown>
      >;
      assert.strictEqual(dispatched.length, 1);
      assert.strictEqual(dispatched[0]?.text, "/compact");
      assert.strictEqual(dispatched[0]?.commandId, "server:idle-compact:thread-1:run-1");
      assert.strictEqual(dispatched[0]?.createdBy, "agent");
    }),
  );

  it.effect("waits while the cache is still comfortably warm", () =>
    Effect.gen(function* () {
      const dispatched = yield* run({ mode: "beforeCacheExpires", expiresInMs: 30 * 60_000 });
      assert.deepStrictEqual(dispatched, []);
    }),
  );

  it.effect("does nothing when the instance is not set to compact", () =>
    Effect.gen(function* () {
      const dispatched = yield* run({ mode: "off", expiresInMs: 60_000 });
      assert.deepStrictEqual(dispatched, []);
    }),
  );

  it.effect("skips a candidate that became busy before dispatch", () =>
    Effect.gen(function* () {
      const dispatched = yield* run({
        mode: "beforeCacheExpires",
        expiresInMs: 60_000,
        becameBusy: true,
      });
      assert.deepStrictEqual(dispatched, []);
    }),
  );
});
