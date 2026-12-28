import type { OrchestrationV2ThreadShell } from "@tabs/contracts";
import { DateTime } from "effect";

/** Ignore renames, tag edits and visits, which do not change the work or triage decision. */
export function threadTriageRevision(thread: OrchestrationV2ThreadShell): string {
  return JSON.stringify([
    thread.projectId,
    thread.latestRunId,
    thread.activeRunId,
    thread.status,
    thread.itemCount,
    thread.pendingRuntimeRequest?.id ?? null,
    thread.settledOverride,
    thread.pinOrderKey ?? null,
    thread.activeOrderKey ?? null,
    ...[
      thread.archivedAt,
      thread.deletedAt,
      thread.settledAt,
      thread.unsettledAt,
      thread.snoozedAt,
      thread.snoozedUntil,
      thread.pinnedAt,
    ].map((time) =>
      time == null
        ? null
        : typeof time === "string"
          ? Date.parse(time)
          : DateTime.toEpochMillis(time),
    ),
  ]);
}
