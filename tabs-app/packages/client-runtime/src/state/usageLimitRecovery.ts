// Recovery rules adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import type { OrchestrationV2ThreadShell } from "@tabs/contracts";
import { usageLimitNoticeResetAt } from "@tabs/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

// Shell deltas can arrive as wire ISO strings or decoded Effect timestamps.
function epoch(value: DateTime.Utc | string): number {
  return typeof value === "string" ? Date.parse(value) : DateTime.toEpochMillis(value);
}

export function threadUsageLimit(shell: OrchestrationV2ThreadShell) {
  if (
    shell.status !== "failed" ||
    shell.lastErrorClass !== "usage_limit" ||
    !shell.latestRunId ||
    shell.deletedAt != null ||
    shell.archivedAt != null
  )
    return null;
  return {
    runId: shell.latestRunId,
    instanceId: shell.providerInstanceId,
    error: shell.lastError ?? null,
    stoppedAtMs: epoch(shell.latestRunCompletedAt ?? shell.latestRunRequestedAt ?? shell.updatedAt),
    resetAt: shell.usageLimitResetAt ?? null,
    recovery: shell.limitRecovery ?? null,
    snoozedUntilMs: shell.snoozedUntil == null ? null : epoch(shell.snoozedUntil),
    blocked: shell.pendingRuntimeRequest != null || shell.settledOverride === "settled",
  };
}
export type ThreadUsageLimit = NonNullable<ReturnType<typeof threadUsageLimit>>;

/** Use the server's retry deadline only while it is armed for this exact failure. */
export function usageLimitActions(limit: ThreadUsageLimit, nowMs: number) {
  const { runId, stoppedAtMs, snoozedUntilMs, recovery } = limit;
  const resetAt = usageLimitNoticeResetAt({ ...limit, nowMs });
  const resetMs = resetAt === null ? NaN : Date.parse(resetAt);
  const valid = resetMs > stoppedAtMs;
  const matched = valid && recovery?.runId === runId && recovery.resetAt === resetAt;
  const resumes = matched && recovery.autoResume;
  const snoozed =
    matched && recovery.snooze === true && snoozedUntilMs === resetMs && resetMs > nowMs;
  const otherSnooze = !snoozed && snoozedUntilMs !== null && snoozedUntilMs > nowMs;
  const displayAt =
    resumes && otherSnooze && snoozedUntilMs > resetMs
      ? new Date(snoozedUntilMs).toISOString()
      : resetAt;
  const next = [resetMs, snoozedUntilMs].filter((ms): ms is number => ms !== null && ms > nowMs);
  return {
    resumes,
    snoozed,
    otherSnooze,
    resetAt: valid ? resetAt : null,
    resetPassed: valid && resetMs <= nowMs,
    displayAt: valid ? displayAt : null,
    retry: valid && resetAt !== limit.resetAt,
    nextDeadlineMs: next.length ? Math.min(...next) : null,
    canSchedule: !limit.blocked && valid,
  };
}
