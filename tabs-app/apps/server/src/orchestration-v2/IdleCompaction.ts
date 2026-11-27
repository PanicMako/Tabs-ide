import {
  IDLE_COMPACTION_TEXT,
  isListedThreadLineage,
  resolveClaudeIdleCompaction,
  resolveProviderInstanceEnabled,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ServerSettings,
} from "@tabs/contracts";
import { modelSelectionsEqual } from "@tabs/shared/model";
import * as DateTime from "effect/DateTime";

/**
 * Start this long before the cache expires: enough for the session to resume
 * and send the compaction while the cache is still warm.
 */
export const IDLE_COMPACTION_LEAD_MS = 2 * 60_000;

// Claude Code uses this threshold for its resume compaction suggestion.
const IDLE_COMPACTION_MIN_CONTEXT_TOKENS = 200_000;

export interface IdleCompactionCandidate {
  readonly thread: OrchestrationV2ThreadProjection["thread"];
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ThreadProjection["messages"][number];
  readonly providerThread: OrchestrationV2ThreadProjection["providerThreads"][number];
  readonly usage: OrchestrationV2ProviderTurnTokenUsage;
}

export const allowsWarmIdleCompaction = (
  settings: ServerSettings,
  instanceId: IdleCompactionCandidate["thread"]["providerInstanceId"],
) => {
  if (resolveClaudeIdleCompaction(settings, instanceId) !== "beforeCacheExpires") return false;
  const instance = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]
    : undefined;
  return instance === undefined
    ? settings.providers.claudeAgent.enabled
    : resolveProviderInstanceEnabled(instance);
};

export const latestIdleCompactionRun = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  runs.reduce<OrchestrationV2Run | null>(
    (latest, run) =>
      (run.status !== "cancelled" || run.startedAt !== null) &&
      (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );

export interface IdleCompactionWindow {
  readonly runId: OrchestrationV2ThreadProjection["runs"][number]["id"];
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * When an idle Claude thread should compact, or null when it should not. The
 * window ends when the prompt cache of Claude's last request expires; compacting
 * after that pays a full uncached read.
 */
export function idleCompactionWindow(
  { thread, run, message, providerThread, usage }: IdleCompactionCandidate,
  nowMs: number,
): IdleCompactionWindow | null {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  if (run.status !== "completed" || run.completedAt === null) return null;

  // Never compact a compaction, so one idle spell compacts at most once.
  if (message.text.trim().toLowerCase() === IDLE_COMPACTION_TEXT) return null;
  if (providerThread.pendingBackgroundTasks?.some((task) => task.taskId.length > 0)) return null;

  // The thread's current selection receives the /compact, so it must still be this Claude session.
  if (
    providerThread.driver !== "claudeAgent" ||
    providerThread.id !== thread.activeProviderThreadId ||
    providerThread.id !== run.providerThreadId ||
    !providerThread.nativeThreadRef?.nativeId ||
    providerThread.status === "archived" ||
    providerThread.status === "closed" ||
    providerThread.status === "error" ||
    run.activeAttemptId === null ||
    providerThread.appThreadId !== thread.id ||
    providerThread.ownerNodeId !== null ||
    providerThread.contextStartRunId !== thread.contextStartRunId ||
    run.contextStartRunId !== thread.contextStartRunId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    run.providerInstanceId !== thread.providerInstanceId ||
    thread.modelSelection.instanceId !== thread.providerInstanceId ||
    !modelSelectionsEqual(thread.modelSelection, run.modelSelection)
  ) {
    return null;
  }

  if (usage.usedTokens < IDLE_COMPACTION_MIN_CONTEXT_TOKENS) return null;

  // A request served fully from cache reports no lifetime, so the expiry is unknown: skip.
  const endMs = usage.promptCacheExpiresAt ? Date.parse(usage.promptCacheExpiresAt) : Number.NaN;
  // Claude reports five-minute and one-hour caches. Reject an invalid deadline
  // before it can occupy a worker slot far beyond the lifetime of a real cache.
  if (!Number.isFinite(endMs) || nowMs >= endMs || endMs - nowMs > 60 * 60_000) return null;
  return { runId: run.id, startMs: endMs - IDLE_COMPACTION_LEAD_MS, endMs };
}
