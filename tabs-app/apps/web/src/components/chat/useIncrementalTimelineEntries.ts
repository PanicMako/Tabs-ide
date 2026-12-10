import { useLayoutEffect, useMemo, useRef } from "react";
import {
  compareTimelineEntryTime,
  timelineMessageEntries,
  timelinePlanEntries,
  timelineTaskEntries,
  timelineWorkEntries,
  type TimelineEntry,
} from "../../session-logic";

export interface TimelineInput {
  messages: Parameters<typeof timelineMessageEntries>[0];
  plans?: Parameters<typeof timelinePlanEntries>[0] | undefined;
  work: Parameters<typeof timelineWorkEntries>[0];
  tasks: Parameters<typeof timelineTaskEntries>[0];
}

function sameRow(previous: TimelineEntry, next: TimelineEntry): boolean {
  if (previous.id !== next.id || previous.createdAt !== next.createdAt) return false;
  switch (next.kind) {
    case "message":
      return previous.kind === next.kind && previous.message === next.message;
    case "proposed-plan":
      return previous.kind === next.kind && previous.proposedPlan === next.proposedPlan;
    case "work":
      return previous.kind === next.kind && previous.entry === next.entry;
    case "tasks":
      return previous.kind === next.kind && previous.tasks === next.tasks;
  }
}

function reuseRows(
  previous: readonly TimelineEntry[] | undefined,
  next: readonly TimelineEntry[],
): readonly TimelineEntry[] {
  if (!previous) return next;
  let changed = previous.length !== next.length;
  const byId = new Map(previous.map((row) => [row.id, row]));
  const entries = next.map((row, index) => {
    const old = byId.get(row.id);
    const entry = old && sameRow(old, row) ? old : row;
    changed ||= entry !== previous[index];
    return entry;
  });
  return changed ? entries : previous;
}

/** Preserve stable objects and the sorted order when only the body of existing entries changes. */
export function updateTimelineEntries(
  previous: readonly TimelineEntry[] | null,
  lists: readonly (readonly TimelineEntry[])[],
): readonly TimelineEntry[] {
  const next = lists.flat();
  if (!previous || next.length !== previous.length) return next.sort(compareTimelineEntryTime);
  const keyed = new Map(next.map((row) => [`${row.kind}:${row.id}`, row]));
  if (keyed.size !== next.length) return next.sort(compareTimelineEntryTime);
  // Equal timestamps sort by the input order, so only reuse order when ties agree as well.
  const nextTies = new Map<TimelineEntry, number>();
  next.forEach((row, index) => nextTies.set(row, index));
  let changed = false;
  const entries: TimelineEntry[] = [];
  for (const row of previous) {
    const entry = keyed.get(`${row.kind}:${row.id}`);
    const prior = entries.at(-1);
    if (
      !entry ||
      entry.createdAt !== row.createdAt ||
      (prior?.createdAt === entry.createdAt && nextTies.get(prior)! > nextTies.get(entry)!)
    )
      return next.sort(compareTimelineEntryTime);
    keyed.delete(`${row.kind}:${row.id}`);
    changed ||= row !== entry;
    entries.push(entry);
  }
  return changed ? entries : previous;
}

export function useIncrementalTimelineEntries(scope: string | null, input: TimelineInput) {
  const committed = useRef<{
    scope: string | null;
    lists: readonly (readonly TimelineEntry[])[];
    entries: readonly TimelineEntry[];
  } | null>(null);
  const messages = useMemo(() => timelineMessageEntries(input.messages), [input.messages]);
  const plans = useMemo(() => timelinePlanEntries(input.plans ?? []), [input.plans]);
  const work = useMemo(() => timelineWorkEntries(input.work), [input.work]);
  const tasks = useMemo(() => timelineTaskEntries(input.tasks), [input.tasks]);

  const next = useMemo(() => {
    const previous = committed.current?.scope === scope ? committed.current : null;
    const lists = [messages, plans, work, tasks].map((list, index) =>
      reuseRows(previous?.lists[index], list),
    );
    const entries = updateTimelineEntries(previous?.entries ?? null, lists);
    return { scope, lists, entries };
  }, [scope, messages, plans, work, tasks]);

  useLayoutEffect(() => {
    committed.current = next;
  }, [next]);
  return next.entries;
}
