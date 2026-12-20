// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";

import { providerThreadsRetiredByCompaction } from "./contextBoundary.ts";

const now = DateTime.makeUnsafe("2026-12-16T00:00:00.000Z");
const instanceId = ProviderInstanceId.make("claude");

function run(
  ordinal: number,
  status: OrchestrationV2Run["status"],
  freshContext?: boolean,
): OrchestrationV2Run {
  return {
    id: RunId.make(`run-${ordinal}`),
    threadId: ThreadId.make("thread-1"),
    ordinal,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-haiku-5-5" },
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
    ...(freshContext ? { contextStartRunId: RunId.make("fresh") } : {}),
  };
}

const threadId = ThreadId.make("thread-1");
const driver = ProviderDriverKind.make("claudeAgent");

function providerThread(
  id: string,
  lastRunOrdinal: number | null,
  nativeId: string | null,
): OrchestrationV2ProviderThread {
  return {
    id: ProviderThreadId.make(id),
    driver,
    providerInstanceId: instanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: nativeId === null ? null : { driver, nativeId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: lastRunOrdinal,
    lastRunOrdinal,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
}

function compaction(ordinal: number, providerThreadId: string): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(`compaction-${ordinal}`),
    threadId,
    runId: RunId.make(`run-${ordinal}`),
    nodeId: null,
    providerThreadId: ProviderThreadId.make(providerThreadId),
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "compaction",
    driver,
  };
}

describe("providerThreadsRetiredByCompaction", () => {
  it("only retires roots older than another root's completed compaction", () => {
    const old = providerThread("old", 1, "native-old");
    const active = providerThread("active", 2, "native-active");
    const recent = providerThread("recent", 3, "native-recent");
    const retired = providerThreadsRetiredByCompaction({
      thread: { id: threadId } as OrchestrationV2ThreadProjection["thread"],
      providerThreads: [old, active, recent],
      runs: [run(1, "completed"), run(2, "completed"), run(3, "completed")],
      turnItems: [compaction(2, "active"), { ...compaction(3, "recent"), status: "failed" }],
    });
    assert.deepStrictEqual([...retired], [old.id]);
  });

  it("retires imported, forked, or turn-0-rewound roots while leaving pending reservations", () => {
    const imported = providerThread("imported", null, "native-imported");
    const pending = providerThread("pending", null, null);
    const active = providerThread("active", 1, "native-active");
    const retired = providerThreadsRetiredByCompaction({
      thread: { id: threadId } as OrchestrationV2ThreadProjection["thread"],
      providerThreads: [imported, pending, active],
      runs: [run(1, "completed")],
      turnItems: [compaction(1, "active")],
    });

    assert.deepStrictEqual([...retired], [imported.id]);
  });

  it("keeps imported or forked roots when the compaction was rolled back or in another conversation", () => {
    const imported = providerThread("imported", null, "native-imported");
    const active = providerThread("active", 2, "native-active");
    const retired = providerThreadsRetiredByCompaction({
      thread: { id: threadId } as OrchestrationV2ThreadProjection["thread"],
      providerThreads: [imported, active],
      runs: [run(1, "rolled_back"), run(2, "completed", true)],
      turnItems: [compaction(1, "active"), compaction(2, "active")],
    });

    assert.strictEqual(retired.size, 0);
  });
});
