// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import { usageLimitRecoveryResetAt } from "@tabs/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import type { ProjectionLimitRecoveryCandidate } from "./ProjectionStore.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

const nowMs = Date.parse("2026-10-19T12:00:00.000Z");
const at = (minutes: number) => DateTime.makeUnsafe(nowMs + minutes * 60000);
const iso = (minutes: number) => DateTime.formatIso(at(minutes));
const first = RunId.make("limited");
const current = RunId.make("continued");
const candidate: ProjectionLimitRecoveryCandidate = {
  id: ThreadId.make("thread"),
  status: "failed",
  lastErrorClass: "usage_limit",
  usageLimitResetAt: iso(2),
  latestRunId: current,
  latestRunCompletedAt: at(0),
  updatedAt: at(0),
  archivedAt: null,
  settledOverride: null,
  pendingRuntimeRequest: null,
  limitRecovery: {
    requestId: CommandId.make("recover"),
    runId: first,
    resetAt: iso(-1),
    autoResume: true,
  },
  snoozedUntil: null,
};

describe("limit recovery", () => {
  it("does not arm stale failures even when a global preference changed", () => {
    const old = { ...candidate, latestRunCompletedAt: at(-7200), usageLimitResetAt: iso(-5760) };
    assert.isNull(limitRecoveryCommand(old, true, nowMs));
    assert.isNull(limitRecoveryCommand(old, true, nowMs, true));
    assert.equal(
      limitRecoveryCommand({ ...old, usageLimitResetAt: iso(-60) }, true, nowMs)?.type,
      "thread.metadata.update",
    );
  });

  it("keeps a per-thread choice only when the last continuation was refused", () => {
    assert.isNull(limitRecoveryCommand(candidate, false, nowMs));
    const retry = { ...candidate, refusedContinuationOfRunId: first };
    const arm = limitRecoveryCommand(retry, false, nowMs);
    if (arm?.type !== "thread.metadata.update") throw new Error("Expected retry");
    assert.deepEqual(arm.limitRecovery, {
      runId: current,
      resetAt: iso(2),
      autoResume: true,
      snooze: false,
    });
    assert.isNull(
      limitRecoveryCommand(
        { ...retry, limitRecovery: { ...candidate.limitRecovery!, autoResume: false } },
        false,
        nowMs,
      ),
    );
  });

  it("uses the run request time if a later metadata change has no completion timestamp", () => {
    const input = {
      ...candidate,
      latestRunCompletedAt: null,
      latestRunRequestedAt: at(0),
      updatedAt: at(5),
    };
    assert.equal(limitRecoveryCommand(input, true, nowMs)?.type, "thread.metadata.update");
  });

  it("waits for a later snooze, replays the same command and attributes the resume to the agent", () => {
    const input = {
      ...candidate,
      limitRecovery: { ...candidate.limitRecovery!, runId: current, resetAt: iso(2) },
      snoozedUntil: at(4),
    };
    assert.isNull(limitRecoveryCommand(input, false, nowMs + 120000));
    const resume = limitRecoveryCommand(input, false, nowMs + 240000);
    assert.deepEqual(resume, limitRecoveryCommand(input, false, nowMs + 360000));
    assert.include(resume, {
      type: "message.dispatch",
      createdBy: "agent",
      usageLimitRecoveryRequestId: CommandId.make("recover"),
    });
  });

  it("backs off 2, 5 and 15 minutes, stops, and accepts a later provider reset", () => {
    const runs: OrchestrationV2Run[] = [];
    const items: OrchestrationV2TurnItem[] = [];
    for (const [index, minutes] of [null, 2, 5, 15, null].entries()) {
      const run = {
        id: RunId.make("run" + index),
        rootNodeId: "node" + index,
        completedAt: at(0),
        status: "failed",
        usageLimitContinuationOfRunId: runs.at(-1)?.id,
      } as unknown as OrchestrationV2Run;
      runs.push(run);
      const error = {
        type: "error",
        status: "failed",
        runId: run.id,
        nodeId: run.rootNodeId,
        failure: { class: "usage_limit", resetAt: index === 0 ? iso(5) : iso(-1) },
      };
      items.push(error as unknown as OrchestrationV2TurnItem);
      assert.equal(
        usageLimitRecoveryResetAt(run, runs, items),
        index === 0 ? iso(5) : minutes === null ? null : iso(minutes),
      );
      if (index === 4) {
        error.failure.resetAt = iso(30);
        assert.equal(usageLimitRecoveryResetAt(run, runs, items), iso(30));
      }
    }
  });
});
