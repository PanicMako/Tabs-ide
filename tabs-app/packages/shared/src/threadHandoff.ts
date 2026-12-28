import {
  MessageId,
  type EnvironmentId,
  type ThreadHandoffOption,
  type ThreadHandoffState,
  type ThreadId,
  type ThreadLinkOrigin,
} from "@tabs/contracts";

/**
 * Work from a link paired below full access may change only work from the same link;
 * an origin without recorded full-access stays fenced until adopted by a local user.
 */
export const linkOriginIsFenced = (origin: ThreadLinkOrigin | null | undefined): boolean =>
  origin != null && origin.access !== "full-access" && origin.adopted !== true;

/** Whether a thread arrived here through a move from a linked environment. */
export const isMovedThreadId = (threadId: string): boolean => threadId.startsWith("thread:import:");

/** The message that starts a moved thread's first turn where it landed. */
export const threadMoveMessageId = (threadId: ThreadId): MessageId =>
  MessageId.makeUnsafe(`${threadId}:continue`);

/**
 * Whether a user message is the one a move started the thread with. It names the thread it
 * came from as its sender, and clients draw it as a divider instead of a message.
 */
export const isThreadMoveMessage = (message: {
  readonly id: string;
  readonly linkedSender?: unknown;
}): boolean =>
  message.linkedSender !== undefined && /^thread:import:[0-9a-f]+:continue$/.test(message.id);

/** Whether a thread handoff currently prevents new composer turns in the source thread. */
export const threadHandoffClosesComposer = (
  handoff: ThreadHandoffState | null | undefined,
): handoff is Extract<ThreadHandoffState, { readonly state: "departing" | "departed" }> =>
  handoff?.state === "departing" || handoff?.state === "departed";

/** A thread can start a move unless one is waiting, under way, or already done. */
export const threadCanStartHandoff = (handoff: ThreadHandoffState | null | undefined): boolean =>
  handoff == null || handoff.state === "failed";

/**
 * Whether a thread was moved here over a limited link and nobody here has adopted it yet.
 */
export const threadAwaitsAdoption = (thread: {
  readonly id: string;
  readonly linkOrigin?: ThreadLinkOrigin | null;
}): boolean =>
  isMovedThreadId(thread.id) && thread.linkOrigin != null && linkOriginIsFenced(thread.linkOrigin);

/** A branch name on the destination for a subagent's work, distinct per move and checkout. */
export const movedSubagentBranchName = (
  handoffId: string,
  index: number,
  from: string | null,
  prefix = "t3code/moved/",
): string => {
  const slug = (from ?? "")
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${prefix}${handoffId.slice(0, 8)}/${index + 1}-${slug || "subagent"}`;
};

/**
 * Picks the default target option in the handoff dialog/card: the requested target if usable,
 * otherwise the sole usable destination when only one exists.
 */
export function defaultHandoffTarget(
  options: ReadonlyArray<ThreadHandoffOption>,
  wanted: EnvironmentId | null | undefined,
): ThreadHandoffOption | undefined {
  const usable = (option: ThreadHandoffOption) =>
    option.reason === null || option.projectSelectionRequired === true;
  if (wanted) {
    const picked = options.find((option) => option.environmentId === wanted && usable(option));
    if (picked) return picked;
  }
  const eligible = options.filter(usable);
  return eligible.length === 1 ? eligible[0] : undefined;
}

export type MovedThreadNavigationTarget =
  | {
      readonly kind: "direct";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }
  | {
      readonly kind: "linked";
      readonly viaEnvironmentId: EnvironmentId;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    };

/** Resolves where to navigate to continue reading or interacting with a departed thread. */
export function resolveMovedThreadNavigationTarget(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly handoff: Extract<ThreadHandoffState, { readonly state: "departed" }>;
  readonly connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
}): MovedThreadNavigationTarget {
  return input.connectedEnvironmentIds.includes(input.handoff.environmentId)
    ? {
        kind: "direct",
        environmentId: input.handoff.environmentId,
        threadId: input.handoff.threadId,
      }
    : {
        kind: "linked",
        viaEnvironmentId: input.sourceEnvironmentId,
        environmentId: input.handoff.environmentId,
        threadId: input.handoff.threadId,
      };
}
