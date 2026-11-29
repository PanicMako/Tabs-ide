import { describe, expect, it } from "vitest";
import * as DateTime from "effect/DateTime";
import { idleCompactionWindow, type IdleCompactionCandidate } from "./IdleCompaction";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function records(
  overrides: {
    thread?: Record<string, unknown>;
    run?: Record<string, unknown>;
    usage?: Record<string, unknown>;
    messageText?: string;
    providerThread?: Record<string, unknown>;
  } = {},
): IdleCompactionCandidate {
  const run = {
    id: "run-1",
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe(NOW - 600_000),
    completedAt: DateTime.makeUnsafe(NOW - 300_000),
    userMessageId: "msg-1",
    providerThreadId: "pt-1",
    activeAttemptId: "attempt-1",
    modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet" },
    providerInstanceId: "claudeAgent",
    ...overrides.run,
  };
  return {
    thread: {
      id: "thread-1",
      deletedAt: null,
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      snoozedUntil: null,
      lineage: { relationshipToParent: "root" },
      activeProviderThreadId: "pt-1",
      providerInstanceId: "claudeAgent",
      modelSelection: run.modelSelection,
      ...overrides.thread,
    },
    run,
    message: { id: "msg-1", text: overrides.messageText ?? "please refactor" },
    providerThread: {
      id: "pt-1",
      appThreadId: "thread-1",
      ownerNodeId: null,
      driver: "claudeAgent",
      providerInstanceId: "claudeAgent",
      nativeThreadRef: { nativeId: "native-1" },
      status: "active",
      ...overrides.providerThread,
    },
    usage: {
      usedTokens: 200_000,
      promptCacheExpiresAt: iso(NOW + 30 * 60_000),
      updatedAt: iso(NOW - 300_000),
      ...overrides.usage,
    },
  } as never;
}

describe("idleCompactionWindow", () => {
  it("opens two minutes before the cache expires and closes when it does", () => {
    expect(idleCompactionWindow(records(), NOW)).toEqual({
      runId: "run-1",
      startMs: NOW + 28 * 60_000,
      endMs: NOW + 30 * 60_000,
    });
  });

  it("skips small contexts and unknown or expired caches", () => {
    expect(idleCompactionWindow(records({ usage: { usedTokens: 199_999 } }), NOW)).toBeNull();
    expect(
      idleCompactionWindow(records({ usage: { promptCacheExpiresAt: undefined } }), NOW),
    ).toBeNull();
    expect(
      idleCompactionWindow(records({ usage: { promptCacheExpiresAt: iso(NOW - 1) } }), NOW),
    ).toBeNull();
    expect(
      idleCompactionWindow(records({ usage: { promptCacheExpiresAt: iso(NOW + 3_600_001) } }), NOW),
    ).toBeNull();
  });

  it("skips threads that are archived, settled, snoozed, deleted or not top-level", () => {
    for (const thread of [
      { archivedAt: DateTime.makeUnsafe(NOW) },
      { deletedAt: DateTime.makeUnsafe(NOW) },
      { settledAt: DateTime.makeUnsafe(NOW) },
      { settledOverride: "settled" },
      { snoozedUntil: DateTime.makeUnsafe(NOW + 60_000) },
      { lineage: { relationshipToParent: "subagent" } },
      { lineage: { relationshipToParent: "root", sideChat: true } },
    ])
      expect(idleCompactionWindow(records({ thread }), NOW)).toBeNull();
  });

  it("waits for a finished run and never compacts a compaction", () => {
    expect(idleCompactionWindow(records({ run: { status: "running" } }), NOW)).toBeNull();
    expect(idleCompactionWindow(records({ run: { completedAt: null } }), NOW)).toBeNull();
    expect(idleCompactionWindow(records({ messageText: " /Compact " }), NOW)).toBeNull();
  });

  it("leaves Claude background work alone", () => {
    expect(
      idleCompactionWindow(
        records({ providerThread: { pendingBackgroundTasks: [{ taskId: "shell-1" }] } }),
        NOW,
      ),
    ).toBeNull();
  });

  it("only compacts a thread that is still on its Claude session", () => {
    for (const providerThread of [
      { driver: "codex" },
      { appThreadId: "another-thread" },
      { ownerNodeId: "another-node" },
      { nativeThreadRef: null },
      { contextStartRunId: "previous-context" },
    ]) {
      expect(idleCompactionWindow(records({ providerThread }), NOW)).toBeNull();
    }
    expect(
      idleCompactionWindow(records({ thread: { providerInstanceId: "work" } }), NOW),
    ).toBeNull();
    expect(
      idleCompactionWindow(
        records({
          thread: { modelSelection: { instanceId: "claudeAgent", model: "claude-opus" } },
        }),
        NOW,
      ),
    ).toBeNull();
    expect(
      idleCompactionWindow(records({ thread: { activeProviderThreadId: "pt-2" } }), NOW),
    ).toBeNull();
  });
});
