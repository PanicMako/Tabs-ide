// Adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ProviderThread,
} from "@tabs/contracts";

/**
 * Root provider threads another one has compacted past: resuming one would bring back the
 * history that compaction dropped, so a switch back starts a new session from a handoff instead.
 */
export function providerThreadsRetiredByCompaction(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
): ReadonlySet<OrchestrationV2ProviderThread["id"]> {
  if (
    !projection.turnItems.some((item) => item.type === "compaction" && item.status === "completed")
  )
    return new Set();
  const roots = projection.providerThreads.filter(
    (providerThread) =>
      providerThread.appThreadId === projection.thread.id &&
      providerThread.ownerNodeId === null &&
      providerThread.contextStartRunId === projection.thread.contextStartRunId,
  );
  const rootIds = new Set(roots.map((providerThread) => providerThread.id));
  // A compaction in another conversation cannot retire the current root.
  const ordinalOf = new Map(
    projection.runs.flatMap((run) =>
      run.status === "rolled_back" || run.contextStartRunId !== projection.thread.contextStartRunId
        ? []
        : [[run.id, run.ordinal] as const],
    ),
  );
  const compactedAt = new Map<OrchestrationV2ProviderThread["id"], number>();
  for (const item of projection.turnItems) {
    if (item.type !== "compaction" || item.status !== "completed") continue;
    if (item.providerThreadId === null || !rootIds.has(item.providerThreadId)) continue;
    const ordinal = item.runId === null ? undefined : ordinalOf.get(item.runId);
    if (ordinal === undefined) continue;
    compactedAt.set(
      item.providerThreadId,
      Math.max(ordinal, compactedAt.get(item.providerThreadId) ?? 0),
    );
  }
  const retired = new Set<OrchestrationV2ProviderThread["id"]>();
  for (const providerThread of roots) {
    // Imported, forked, and turn-0-rewound roots hold native history; pending reservations do not.
    const lastRunOrdinal =
      providerThread.lastRunOrdinal ?? (providerThread.nativeThreadRef === null ? null : 0);
    if (lastRunOrdinal === null) continue;
    for (const [compactedId, ordinal] of compactedAt) {
      if (compactedId !== providerThread.id && ordinal > lastRunOrdinal) {
        retired.add(providerThread.id);
        break;
      }
    }
  }
  return retired;
}
