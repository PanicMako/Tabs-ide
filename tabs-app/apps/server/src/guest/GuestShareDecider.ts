import {
  GUEST_RESOLVED_MESSAGE_LIMIT,
  type GuestMessageId,
  type GuestShareId,
  type OrchestrationMessageContext,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
  type ThreadGuestShare,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";

export type GuestShareCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    readonly type:
      | "thread.guest-share.open"
      | "thread.guest-share.close"
      | "thread.guest-share.redeem"
      | "thread.guest-message.submit"
      | "thread.guest-message.dismiss";
  }
>;

export type GuestShareThreadState = {
  readonly id: string;
  readonly archivedAt: DateTime.Utc | null;
  readonly deletedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
  readonly guestShare?: ThreadGuestShare | null;
};
type LegacyGuestShareCommand =
  | { readonly type: "open"; readonly share: ThreadGuestShare }
  | { readonly type: "close" }
  | { readonly type: "redeem"; readonly shareId: GuestShareId; readonly guestName: string }
  | {
      readonly type: "submit";
      readonly shareId: GuestShareId;
      readonly messageId: GuestMessageId;
      readonly text: string;
      readonly submittedAt: string;
    }
  | {
      readonly type: "resolve";
      readonly shareId: GuestShareId;
      readonly messageId: GuestMessageId;
      readonly status: "sent" | "dismissed";
    };

/** Keep owner-visible history bounded while retaining every waiting message. */
function trimResolvedMessages<T extends { readonly status: string }>(
  messages: ReadonlyArray<T>,
): Array<T> {
  let budget = GUEST_RESOLVED_MESSAGE_LIMIT;
  const kept: Array<T> = [];
  for (const message of messages.toReversed()) {
    if (message.status !== "pending") {
      if (budget === 0) continue;
      budget -= 1;
    }
    kept.push(message);
  }
  return kept.toReversed();
}

/** Backward-compatible pure helper for the standalone guest route tests. */
export function decideGuestShare(input: {
  readonly thread: GuestShareThreadState;
  readonly command: LegacyGuestShareCommand;
  readonly now: DateTime.Utc;
}): Result.Result<GuestShareThreadState, string> {
  const { thread, command, now } = input;
  const share = thread.guestShare ?? null;
  const update = (guestShare: ThreadGuestShare | null) =>
    Result.succeed({ ...thread, guestShare, updatedAt: now });
  if (command.type === "open")
    return thread.archivedAt !== null || thread.deletedAt !== null
      ? Result.fail("Archived threads cannot be shared.")
      : update(command.share);
  if (command.type === "close") return update(null);
  if (command.type === "redeem") {
    if (
      !share ||
      share.id !== command.shareId ||
      isExpired(share, now) ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    )
      return Result.fail("This guest link is no longer active.");
    if (share.guestName !== null) return Result.fail("This guest link was already used.");
    return update({ ...share, guestName: command.guestName });
  }
  if (!share || share.id !== command.shareId)
    return Result.fail("This thread has no matching guest link.");
  if (command.type === "submit") {
    if (
      share.guestName === null ||
      isExpired(share, now) ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null
    )
      return Result.fail("This guest link is no longer active.");
    if (share.messages.filter((m) => m.status === "pending").length >= 3)
      return Result.fail("Wait for the owner to answer your earlier messages.");
    if (share.messages.some((message) => message.id === command.messageId))
      return Result.fail("This guest message was already submitted.");
    return update({
      ...share,
      messages: trimResolvedMessages([
        ...share.messages,
        {
          id: command.messageId,
          text: command.text,
          status: "pending",
          submittedAt: command.submittedAt,
        },
      ]),
    });
  }
  const target = share.messages.find((m) => m.id === command.messageId);
  if (!target || target.status !== "pending")
    return Result.fail("This guest message is not pending.");
  return update({
    ...share,
    messages: trimResolvedMessages(
      share.messages.map((m) =>
        m.id === command.messageId ? { ...m, status: command.status } : m,
      ),
    ),
  });
}

const isExpired = (share: ThreadGuestShare, now: DateTime.Utc) =>
  DateTime.toEpochMillis(now) >= Date.parse(share.expiresAt);

/** Pure orchestration transition. Authorization and any host authority check belong to dispatch. */
export function decideGuestShareCommand(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly command: GuestShareCommand;
  readonly now: DateTime.Utc;
}): Result.Result<OrchestrationV2AppThread, string> {
  const { thread, command, now } = input;
  const share = thread.guestShare ?? null;
  const update = (guestShare: typeof share) =>
    Result.succeed({ ...thread, guestShare, updatedAt: now });
  switch (command.type) {
    case "thread.guest-share.open":
      if (thread.archivedAt !== null || thread.deletedAt !== null)
        return Result.fail("Archived threads cannot be shared.");
      if (share?.messages.some((message) => message.status === "pending"))
        return Result.fail("Resolve waiting guest messages before replacing this link.");
      return update({
        id: command.shareId,
        host: command.host,
        createdAt: DateTime.formatIso(now),
        expiresAt: command.expiresAt,
        guestName: null,
        messages: [],
      });
    case "thread.guest-share.close":
      return share === null ? Result.succeed(thread) : update(null);
    case "thread.guest-share.redeem":
      if (
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        share === null ||
        share.id !== command.shareId ||
        isExpired(share, now)
      )
        return Result.fail("This guest link is no longer active.");
      if (share.guestName !== null) return Result.fail("This guest link was already used.");
      return update({ ...share, guestName: command.guestName });
    case "thread.guest-message.submit":
      if (
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        share === null ||
        share.id !== command.shareId ||
        share.guestName === null ||
        isExpired(share, now)
      )
        return Result.fail("This guest link is no longer active.");
      if (share.messages.filter((message) => message.status === "pending").length >= 3)
        return Result.fail("Wait for the owner to answer your earlier messages.");
      if (share.messages.some((message) => message.id === command.guestMessageId))
        return Result.fail("This guest message was already submitted.");
      return update({
        ...share,
        messages: trimResolvedMessages([
          ...share.messages,
          {
            id: command.guestMessageId,
            text: command.text,
            status: "pending",
            submittedAt: DateTime.formatIso(now),
          },
        ]),
      });
    case "thread.guest-message.dismiss": {
      if (share === null) return Result.fail("This thread has no guest link.");
      const target = share.messages.find((message) => message.id === command.guestMessageId);
      if (target?.status !== "pending") return Result.fail("This guest message is not pending.");
      return update({
        ...share,
        messages: trimResolvedMessages(
          share.messages.map((message) =>
            message.id === target.id ? { ...message, status: "dismissed" } : message,
          ),
        ),
      });
    }
  }
}

export function decideGuestMessageSend(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly guestMessageId: GuestMessageId;
  readonly now: DateTime.Utc;
}): Result.Result<
  {
    readonly thread: OrchestrationV2AppThread;
    readonly text: string;
    readonly guest: {
      readonly guestMessageId: GuestMessageId;
      readonly name: string;
      readonly text: string;
      readonly shareId: GuestShareId;
    };
  },
  string
> {
  const share = input.thread.guestShare ?? null;
  if (share === null) return Result.fail("This thread has no guest link.");
  const message = share.messages.find((candidate) => candidate.id === input.guestMessageId);
  if (message?.status !== "pending")
    return Result.fail(`Guest message ${input.guestMessageId} is not pending.`);
  const name = share.guestName ?? "Guest";
  return Result.succeed({
    thread: {
      ...input.thread,
      guestShare: {
        ...share,
        messages: trimResolvedMessages(
          share.messages.map((candidate) =>
            candidate.id === input.guestMessageId ? { ...candidate, status: "sent" } : candidate,
          ),
        ),
      },
      updatedAt: input.now,
    },
    text: `Message from guest ${name}, sent by the owner:\n\n${message.text}`,
    guest: { guestMessageId: input.guestMessageId, name, text: message.text, shareId: share.id },
  });
}

/** Guest attribution is server-authored and must never be accepted from a client payload. */
export function withoutGuestAttribution<
  C extends { readonly context?: OrchestrationMessageContext | undefined },
>(command: C): C {
  if (command.context?.guest === undefined) return command;
  const { guest: _guest, ...context } = command.context;
  return { ...command, context } as C;
}
