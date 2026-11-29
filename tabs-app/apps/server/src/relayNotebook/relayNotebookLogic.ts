import type {
  ProjectId,
  RelayItem,
  RelayItemAuthor,
  RelayItemCreate,
  RelayItemId,
  RelayItemUpdate,
  ThreadId,
} from "@tabs/contracts";

/** Done items are kept this long so "what did I finish this week" still works. */
export const RELAY_DONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface RelayWriteContext {
  readonly now: string;
  readonly author: RelayItemAuthor;
  /** The project a write lands in when the op does not name one. */
  readonly defaultProjectId: ProjectId | null;
  /** The chat a write came from. */
  readonly threadId: ThreadId | null;
}

const cleanTags = (tags: ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  tags === undefined
    ? []
    : [...new Set(tags.map((tag) => tag.trim().replace(/^#/, "").toLowerCase()).filter(Boolean))];

export function newRelayItem(
  id: RelayItemId,
  op: RelayItemCreate,
  context: RelayWriteContext,
): RelayItem {
  return {
    id,
    projectId: op.projectId === undefined ? context.defaultProjectId : op.projectId,
    kind: op.kind,
    title: op.title,
    body: op.body ?? "",
    status: "open",
    pinned: op.pinned ?? false,
    tags: cleanTags(op.tags),
    dueAt: op.dueAt ?? null,
    firedAt: null,
    externalKey: op.externalKey ?? null,
    url: op.url ?? null,
    author: context.author,
    threadId: op.threadId === undefined ? context.threadId : op.threadId,
    createdAt: context.now,
    updatedAt: context.now,
    completedAt: null,
  };
}

/** A create that names an existing external key refreshes that item instead of duplicating it. */
export function createAsUpdate(existing: RelayItem, op: RelayItemCreate): RelayItemUpdate {
  return {
    op: "update",
    id: existing.id,
    kind: op.kind,
    title: op.title,
    ...(op.body !== undefined ? { body: op.body } : {}),
    ...(op.pinned !== undefined ? { pinned: op.pinned } : {}),
    ...(op.tags !== undefined ? { tags: op.tags } : {}),
    ...(op.dueAt !== undefined ? { dueAt: op.dueAt } : {}),
    ...(op.url !== undefined ? { url: op.url } : {}),
  };
}

export function updatedRelayItem(item: RelayItem, op: RelayItemUpdate, now: string): RelayItem {
  const status = op.status ?? item.status;
  const dueAt = op.dueAt === undefined ? item.dueAt : op.dueAt;
  // Moving a reminder re-arms it; finishing anything stops it from firing later.
  const firedAt = dueAt !== item.dueAt ? null : item.firedAt;
  return {
    ...item,
    kind: op.kind ?? item.kind,
    title: op.title ?? item.title,
    body: op.body ?? item.body,
    status,
    pinned: op.pinned ?? item.pinned,
    tags: op.tags === undefined ? item.tags : cleanTags(op.tags),
    dueAt,
    firedAt,
    url: op.url === undefined ? item.url : op.url,
    updatedAt: now,
    completedAt: status === "done" ? (item.status === "done" ? item.completedAt : now) : null,
  };
}

/** Reminders that are due and not yet delivered. */
export function dueReminders(items: ReadonlyArray<RelayItem>, nowMs: number): RelayItem[] {
  return items.filter(
    (item) =>
      item.status === "open" &&
      item.firedAt === null &&
      item.dueAt !== null &&
      Date.parse(item.dueAt) <= nowMs,
  );
}

/** Next instant a reminder is due, or null. */
export function nextReminderAt(items: ReadonlyArray<RelayItem>): number | null {
  let next: number | null = null;
  for (const item of items) {
    if (item.status !== "open" || item.firedAt !== null || item.dueAt === null) continue;
    const at = Date.parse(item.dueAt);
    if (Number.isFinite(at) && (next === null || at < next)) next = at;
  }
  return next;
}

/** Live items, newest first: open first by pin, then recency; done items within retention. */
export function visibleRelayItems(items: ReadonlyArray<RelayItem>, nowMs: number): RelayItem[] {
  return items
    .filter(
      (item) =>
        item.status === "open" ||
        item.completedAt === null ||
        nowMs - Date.parse(item.completedAt) < RELAY_DONE_RETENTION_MS,
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Plain-text search over title, body and tags, used by the agent tool. */
export function searchRelayItems(
  items: ReadonlyArray<RelayItem>,
  query: string,
): ReadonlyArray<RelayItem> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const haystack = `${item.title}\n${item.body}\n${item.tags.join(" ")}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** A compact line for agents: cheap on context, still enough to act on. */
export function relayItemLine(item: RelayItem): string {
  const parts = [`[${item.id}]`, item.kind, item.status === "done" ? "✓" : "·", item.title];
  if (item.dueAt !== null) parts.push(`(due ${item.dueAt})`);
  if (item.pinned) parts.push("📌");
  if (item.tags.length > 0) parts.push(item.tags.map((tag) => `#${tag}`).join(" "));
  if (item.externalKey !== null) parts.push(`{${item.externalKey}}`);
  return parts.join(" ");
}
