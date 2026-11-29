export type IssueGroupId = "today" | "week" | "earlier";

export interface IssueGroup<T> {
  readonly id: IssueGroupId;
  readonly label: string;
  readonly items: readonly T[];
}

const LABELS: Record<IssueGroupId, string> = {
  today: "Today",
  week: "This week",
  earlier: "Earlier",
};

/** The group a timestamp falls in: today, the six days before it, or earlier. */
export function issueGroupOf(iso: string, now: number = Date.now()): IssueGroupId {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "earlier";
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  if (time >= startOfToday.getTime()) return "today";
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - 6);
  return time >= startOfWeek.getTime() ? "week" : "earlier";
}

/**
 * Splits items into Today / This week / Earlier, keeping their order inside each group and
 * leaving out groups with nothing in them. Pass `now` to make it deterministic.
 */
export function groupIssuesByRecency<T>(
  items: readonly T[],
  timeOf: (item: T) => string,
  now: number = Date.now(),
): IssueGroup<T>[] {
  const buckets: Record<IssueGroupId, T[]> = { today: [], week: [], earlier: [] };
  for (const item of items) buckets[issueGroupOf(timeOf(item), now)].push(item);
  return (Object.keys(LABELS) as IssueGroupId[])
    .filter((id) => buckets[id].length > 0)
    .map((id) => ({ id, label: LABELS[id], items: buckets[id] }));
}
