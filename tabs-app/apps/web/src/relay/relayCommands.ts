/**
 * Shared `@relay` behaviour for every place a person can text the notebook: the chat composer,
 * the Quick Actions launcher and the reminder toasts. Pure logic with an injected API so it can
 * be tested without a server; the toast presentation lives in `relayFeedback.tsx`.
 */
import type {
  IsoDateTime,
  NativeApi,
  ProjectId,
  RelayItem,
  RelayItemId,
  RelayOp,
  ThreadId,
} from "@tabs/contracts";
import {
  RELAY_AGENT_NOTE,
  isRelayMessage,
  parseRelayCommand,
  type RelayIntent,
} from "@tabs/shared/relayCommand";

export type RelayNotebookApi = Pick<NativeApi["relayNotebook"], "list" | "apply">;

export interface RelayContext {
  readonly api: RelayNotebookApi;
  /** Items created here belong to this project; null makes them personal. */
  readonly projectId: ProjectId | null;
  /** The chat the message came from. Leave out for a thread the server does not know yet. */
  readonly threadId?: ThreadId | null | undefined;
  readonly now?: number;
}

export type RelayQuickOutcome =
  | {
      readonly type: "created";
      readonly item: RelayItem;
      readonly guessedTime: boolean;
      readonly undo: () => Promise<void>;
      /** Moves the reminder to a new time and returns the updated item. */
      readonly reschedule: (due: number) => Promise<RelayItem>;
    }
  | {
      readonly type: "completed";
      readonly item: RelayItem;
      readonly undo: () => Promise<void>;
    }
  | { readonly type: "no-match"; readonly query: string };

export type RelayRunResult =
  | { readonly type: "empty" }
  | { readonly type: "agent"; readonly text: string }
  | RelayQuickOutcome;

export const isoFromMs = (ms: number) => new Date(ms).toISOString() as IsoDateTime;

/** An agent-bound message with the Relay note on its own paragraph. */
export function withRelayAgentNote(text: string): string {
  const body = text.trimEnd();
  return body.includes(RELAY_AGENT_NOTE) ? body : `${body}\n\n${RELAY_AGENT_NOTE}`;
}

/** The text an outgoing message should carry: an `@relay` message gets the agent note. */
export function outgoingRelayText(text: string): string {
  return isRelayMessage(text) ? withRelayAgentNote(text) : text;
}

type CreateIntent = Extract<RelayIntent, { type: "create" }>;

export function buildCreateOp(
  intent: CreateIntent,
  context: Pick<RelayContext, "projectId" | "threadId">,
): RelayOp {
  return {
    op: "create",
    projectId: context.projectId,
    kind: intent.kind,
    title: intent.title,
    ...(intent.tags.length > 0 ? { tags: intent.tags.slice(0, 8) } : {}),
    ...(intent.due !== null ? { dueAt: isoFromMs(intent.due) } : {}),
    ...(context.threadId ? { threadId: context.threadId } : {}),
  };
}

export const buildDeleteOp = (id: RelayItemId): RelayOp => ({ op: "delete", id });
export const buildRescheduleOp = (id: RelayItemId, due: number): RelayOp => ({
  op: "update",
  id,
  dueAt: isoFromMs(due),
});
export const buildDoneOp = (id: RelayItemId): RelayOp => ({
  op: "update",
  id,
  status: "done",
});
export const buildRestoreOp = (item: RelayItem): RelayOp => ({ op: "restore", item });

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);

/**
 * The open to-do or reminder that best matches what someone said they finished, among this
 * project's items and personal ones. Items arrive newest first, so ties go to the newest.
 */
export function findCompleteMatch(
  items: ReadonlyArray<RelayItem>,
  query: string,
  projectId: ProjectId | null,
): RelayItem | null {
  const wanted = words(query);
  if (wanted.length === 0) return null;
  const phrase = wanted.join(" ");
  let best: { item: RelayItem; score: number } | null = null;
  for (const item of items) {
    if (item.status !== "open" || (item.kind !== "todo" && item.kind !== "reminder")) continue;
    if (item.projectId !== null && item.projectId !== projectId) continue;
    const title = words(item.title);
    const joined = title.join(" ");
    let score = 0;
    if (joined === phrase) score = 100;
    else if (joined.includes(phrase)) score = 80;
    else if (phrase.includes(joined) && joined.length > 0) score = 60;
    else {
      const hits = wanted.filter((word) => title.includes(word)).length;
      if (hits / wanted.length >= 0.5) score = 50 * (hits / wanted.length);
    }
    if (score > 0 && (best === null || score > best.score)) best = { item, score };
  }
  return best?.item ?? null;
}

async function applyOne(api: RelayNotebookApi, op: RelayOp) {
  const { applied } = await api.apply({ ops: [op] });
  const first = applied[0];
  if (!first) throw new Error("Relay did not apply the change.");
  return first;
}

/** Runs a quick intent (`create` or `complete`) against the notebook. */
export async function runRelayQuickIntent(
  intent: Extract<RelayIntent, { type: "create" | "complete" }>,
  context: RelayContext,
): Promise<RelayQuickOutcome> {
  const { api } = context;
  if (intent.type === "create") {
    const created = await applyOne(api, buildCreateOp(intent, context));
    const { item } = created;
    return {
      type: "created",
      item,
      guessedTime: intent.guessedTime,
      undo: async () => {
        await applyOne(api, buildDeleteOp(item.id));
      },
      reschedule: async (due) => (await applyOne(api, buildRescheduleOp(item.id, due))).item,
    };
  }
  const snapshot = await api.list();
  const match = findCompleteMatch(snapshot.items, intent.query, context.projectId);
  if (!match) return { type: "no-match", query: intent.query };
  const done = await applyOne(api, buildDoneOp(match.id));
  const before = done.previous ?? match;
  return {
    type: "completed",
    item: done.item,
    undo: async () => {
      await applyOne(api, buildRestoreOp(before));
    },
  };
}

/**
 * Reads one message and handles what Relay can do on its own. Agent messages come back with the
 * note appended so the caller can send them to its agent.
 */
export async function runRelayText(text: string, context: RelayContext): Promise<RelayRunResult> {
  const intent = parseRelayCommand(text, context.now);
  if (intent.type === "empty") return { type: "empty" };
  if (intent.type === "agent") return { type: "agent", text: withRelayAgentNote(text) };
  return runRelayQuickIntent(intent, context);
}

export interface RelayTimeChoice {
  readonly label: string;
  readonly due: number;
}

/** A few sensible times to move a reminder to. */
export function relayTimeChoices(now: number = Date.now()): RelayTimeChoice[] {
  const at = (base: number, hours: number) => {
    const date = new Date(base);
    date.setHours(hours, 0, 0, 0);
    return date.getTime();
  };
  const choices: RelayTimeChoice[] = [{ label: "In 1 hour", due: now + 3_600_000 }];
  const tonight = at(now, 19);
  if (tonight - now > 3_600_000) choices.push({ label: "This evening", due: tonight });
  choices.push({ label: "Tomorrow 9 AM", due: at(now + 86_400_000, 9) });
  const add = (8 - new Date(now).getDay()) % 7 || 7;
  choices.push({ label: "Next week", due: at(now + add * 86_400_000, 9) });
  return choices;
}

/**
 * Hands an agent-bound `@relay` message to the server, which starts the thread itself (and adds
 * the Relay note). Returns the new thread's id.
 */
export async function delegateRelayText(
  api: Pick<NativeApi["relayNotebook"], "delegate">,
  projectId: ProjectId,
  text: string,
): Promise<ThreadId> {
  const { threadId } = await api.delegate({ projectId, text: text.trim() });
  return threadId;
}
