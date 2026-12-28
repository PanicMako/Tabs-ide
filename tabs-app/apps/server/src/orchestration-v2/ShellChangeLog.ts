import type { ApplicationStoredEvent, ThreadId } from "@tabs/contracts";

import { isSubagentTranscriptEvent, type ShellApplicationEvent } from "./ShellStream.ts";

// A changed row costs about as much as a snapshot row. Keep one batch of recent aggregates.
const MAX_CHANGED_AGGREGATES = 50;

type ProjectChange = Extract<ShellApplicationEvent, { readonly aggregateKind: "project" }>;

interface ThreadChange {
  readonly threadId: ThreadId;
  readonly sequence: number;
  readonly subagentSequence: number;
  readonly subagentCreatedSequence: number;
}

type ShellChange = ProjectChange | ThreadChange;

export interface ShellChanges {
  readonly throughSequence: number;
  readonly changes: ReadonlyArray<ShellChange>;
}

/**
 * Holds the last change per aggregate from committed publications. An eviction, gap, or
 * out-of-order publication advances the oldest cursor for which coverage can be proven.
 */
export function makeShellChangeLog(maxChanges = MAX_CHANGED_AGGREGATES) {
  const changes = new Map<string, ShellChange>();
  let head: number | undefined;
  let coveredAfter = Number.POSITIVE_INFINITY;

  const recordThread = (
    stored: Extract<ApplicationStoredEvent, { readonly event: unknown }>,
    previous: ShellChange | undefined,
  ): ThreadChange => {
    const { event, sequence } = stored;
    const prior = previous !== undefined && !("aggregateKind" in previous) ? previous : undefined;
    return {
      threadId: event.threadId,
      sequence,
      subagentSequence: isSubagentTranscriptEvent(event)
        ? (prior?.subagentSequence ?? 0)
        : sequence,
      subagentCreatedSequence:
        event.type === "thread.created" && event.payload.lineage.relationshipToParent === "subagent"
          ? sequence
          : (prior?.subagentCreatedSequence ?? 0),
    };
  };

  return {
    record(events: ReadonlyArray<ApplicationStoredEvent>): void {
      for (const stored of events) {
        if (head === undefined) {
          coveredAfter = stored.sequence - 1;
        } else if (stored.sequence !== head + 1) {
          coveredAfter = Math.max(coveredAfter, stored.sequence - 1, head);
          if (stored.sequence <= head) continue;
        }
        head = stored.sequence;
        const key =
          "aggregateKind" in stored
            ? `project:${stored.aggregateId}`
            : `thread:${stored.event.threadId}`;
        const previous = changes.get(key);
        changes.delete(key);
        changes.set(
          key,
          "aggregateKind" in stored
            ? {
                aggregateKind: stored.aggregateKind,
                aggregateId: stored.aggregateId,
                type: stored.type,
                sequence: stored.sequence,
              }
            : recordThread(stored, previous),
        );
        if (changes.size > maxChanges) {
          const oldest = changes.entries().next().value;
          if (oldest !== undefined) {
            changes.delete(oldest[0]);
            coveredAfter = Math.max(coveredAfter, oldest[1].sequence);
          }
        }
      }
    },

    changesAfter(afterSequence: number): ShellChanges | undefined {
      if (head === undefined || afterSequence < coveredAfter || afterSequence > head) {
        return undefined;
      }
      return {
        throughSequence: head,
        changes: [...changes.values()].filter((change) => change.sequence > afterSequence),
      };
    },
  };
}

/** Match the shell's ordinary transcript filter while retaining only aggregate references. */
export function shellReplayFromChanges(
  changes: ShellChanges["changes"],
  afterSequence: number,
  subagentThreadIds: Set<string>,
): ReadonlyArray<ShellApplicationEvent> {
  return changes
    .flatMap((change): ReadonlyArray<ShellApplicationEvent> => {
      if ("aggregateKind" in change) return [change];
      if (change.subagentCreatedSequence > afterSequence) subagentThreadIds.add(change.threadId);
      const sequence = subagentThreadIds.has(change.threadId)
        ? change.subagentSequence
        : change.sequence;
      return sequence > afterSequence ? [{ sequence, event: { threadId: change.threadId } }] : [];
    })
    .sort((left, right) => left.sequence - right.sequence);
}
