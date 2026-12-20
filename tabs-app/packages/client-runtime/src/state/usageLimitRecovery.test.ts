// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import { ProviderInstanceId, RunId, type OrchestrationV2ThreadShell } from "@tabs/contracts";
import { expect, it } from "vitest";
import * as DateTime from "effect/DateTime";
import { threadUsageLimit, usageLimitActions } from "./usageLimitRecovery.ts";

const now = Date.parse("2026-12-20T10:00:00Z");
const resetAt = new Date(now + 60000).toISOString();
const later = new Date(now + 120000).toISOString();
const runId = RunId.make("limited");
const shell = {
  status: "failed",
  lastErrorClass: "usage_limit",
  latestRunId: runId,
  latestRunRequestedAt: DateTime.makeUnsafe(now - 5000),
  updatedAt: DateTime.makeUnsafe(now + 120000),
  providerInstanceId: ProviderInstanceId.make("my-account"),
  usageLimitResetAt: resetAt,
} as OrchestrationV2ThreadShell;
const limit = threadUsageLimit(shell)!;
it("accepts raw wire timestamps on a live shell update", () => {
  const raw = threadUsageLimit({
    ...shell,
    latestRunCompletedAt: new Date(now).toISOString(),
    snoozedUntil: resetAt,
  } as unknown as OrchestrationV2ThreadShell)!;
  expect(raw.stoppedAtMs).toBe(now);
  expect(raw.snoozedUntilMs).toBe(Date.parse(resetAt));
  expect(usageLimitActions(raw, now).canSchedule).toBe(true);
});
const recovery = { runId, resetAt, autoResume: true, snooze: true };
it("recognizes the stopped run, ignoring archived and ordinary failures", () => {
  expect(limit.instanceId).toBe("my-account");
  expect(limit.stoppedAtMs).toBe(now - 5000);
  expect(threadUsageLimit({ ...shell, status: "running" })).toBeNull();
  expect(threadUsageLimit({ ...shell, lastErrorClass: "provider_error" })).toBeNull();
  expect(threadUsageLimit({ ...shell, archivedAt: DateTime.makeUnsafe(now) })).toBeNull();
  expect(threadUsageLimit({ ...shell, settledOverride: "settled" })?.blocked).toBe(true);
});
it("shows independent resume and snooze choices and uses the later manual wake", () => {
  const active = { ...limit, recovery, snoozedUntilMs: Date.parse(resetAt) };
  expect(usageLimitActions(active, now)).toMatchObject({
    canSchedule: true,
    resumes: true,
    snoozed: true,
    displayAt: resetAt,
    nextDeadlineMs: Date.parse(resetAt),
  });
  expect(usageLimitActions({ ...active, snoozedUntilMs: Date.parse(later) }, now)).toMatchObject({
    resumes: true,
    snoozed: false,
    otherSnooze: true,
    displayAt: later,
  });
  expect(usageLimitActions(active, Date.parse(resetAt))).toMatchObject({
    resetPassed: true,
    snoozed: false,
    nextDeadlineMs: null,
  });
});
it("shows a bounded fallback only for an opted-in retry or an unexpired recovery snooze", () => {
  const refused = { ...limit, resetAt: null, recovery };
  expect(usageLimitActions(refused, now)).toMatchObject({ retry: true, displayAt: resetAt });
  const cancelled = { ...refused, recovery: { ...recovery, autoResume: false } };
  expect(usageLimitActions(cancelled, now).displayAt).toBeNull();
  expect(
    usageLimitActions({ ...cancelled, snoozedUntilMs: Date.parse(resetAt) }, now).displayAt,
  ).toBe(resetAt);
  expect(
    usageLimitActions({ ...cancelled, snoozedUntilMs: Date.parse(resetAt) }, Date.parse(resetAt))
      .displayAt,
  ).toBeNull();
  expect(
    usageLimitActions({ ...refused, recovery: { ...recovery, runId: RunId.make("old") } }, now)
      .displayAt,
  ).toBeNull();
  expect(usageLimitActions({ ...refused, resetAt: later }, now).displayAt).toBe(later);
});
it("keeps manual recovery when the reset is stale, missing or invalid and blocks pending requests", () => {
  for (const value of ["bad", null, new Date(now - 10000).toISOString()]) {
    expect(usageLimitActions({ ...limit, resetAt: value }, now).canSchedule).toBe(false);
  }
  expect(usageLimitActions({ ...limit, blocked: true }, now).canSchedule).toBe(false);
});
