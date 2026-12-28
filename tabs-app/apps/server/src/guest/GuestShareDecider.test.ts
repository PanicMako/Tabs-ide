import { describe, expect, it } from "vitest";
import * as DateTime from "effect/DateTime";
import {
  GUEST_RESOLVED_MESSAGE_LIMIT,
  GuestMessageId,
  GuestShareId,
  type ThreadGuestShare,
} from "@tabs/contracts";
import {
  decideGuestMessageSend,
  decideGuestShare,
  decideGuestShareCommand,
  type GuestShareThreadState,
} from "./GuestShareDecider.ts";
import type { OrchestrationV2AppThread } from "@tabs/contracts";

const now = DateTime.makeUnsafe("2026-12-26T17:00:00.000Z");
const share: ThreadGuestShare = {
  id: GuestShareId.make("abcdefghijklmnopqrstuv"),
  host: "guest.example.test",
  createdAt: "2026-12-26T16:00:00.000Z",
  expiresAt: "2026-12-27T16:00:00.000Z",
  guestName: "Sam",
  messages: [],
};
const thread: GuestShareThreadState = {
  id: "thread:guest-test",
  archivedAt: null,
  deletedAt: null,
  updatedAt: now,
  guestShare: share,
};

describe("guest share decisions", () => {
  it("bounds resolved history, preserves pending messages, and rejects stale decisions", () => {
    const messages = Array.from({ length: GUEST_RESOLVED_MESSAGE_LIMIT + 2 }, (_, index) => ({
      id: GuestMessageId.make(`resolved-${index}`),
      text: `resolved ${index}`,
      status: "dismissed" as const,
      submittedAt: "2026-12-26T16:00:00.000Z",
    }));
    const pendingId = GuestMessageId.make("still-pending");
    const resolvingId = GuestMessageId.make("resolving-now");
    const result = decideGuestShare({
      thread: {
        ...thread,
        guestShare: {
          ...share,
          messages: [
            ...messages,
            {
              id: pendingId,
              text: "waiting",
              status: "pending",
              submittedAt: "2026-12-26T16:30:00.000Z",
            },
            {
              id: resolvingId,
              text: "answer this",
              status: "pending",
              submittedAt: "2026-12-26T16:31:00.000Z",
            },
          ],
        },
      },
      now,
      command: { type: "resolve", shareId: share.id, messageId: resolvingId, status: "sent" },
    });
    expect(result._tag).toBe("Success");
    if (result._tag !== "Success") return;
    const retained = result.success.guestShare!.messages;
    expect(retained).toHaveLength(GUEST_RESOLVED_MESSAGE_LIMIT + 1);
    expect(retained.find((message) => message.id === pendingId)?.status).toBe("pending");
    expect(retained.filter((message) => message.status !== "pending")).toHaveLength(
      GUEST_RESOLVED_MESSAGE_LIMIT,
    );
    expect(retained.map((message) => message.id)).not.toContain(messages[0]!.id);
    expect(
      decideGuestShare({
        thread: result.success,
        now,
        command: { type: "resolve", shareId: share.id, messageId: messages[0]!.id, status: "sent" },
      })._tag,
    ).toBe("Failure");
  });

  it("queues a guest proposal and only resolves it when the owner acts", () => {
    const messageId = GuestMessageId.make("message-one");
    const submitted = decideGuestShare({
      thread,
      now,
      command: {
        type: "submit",
        shareId: share.id,
        messageId,
        text: "Please fix this",
        submittedAt: "2026-12-26T17:00:00.000Z",
      },
    });
    expect(submitted._tag).toBe("Success");
    if (submitted._tag !== "Success") return;
    expect(submitted.success.guestShare?.messages[0]?.status).toBe("pending");
    const resolved = decideGuestShare({
      thread: submitted.success,
      now,
      command: { type: "resolve", shareId: share.id, messageId, status: "sent" },
    });
    expect(resolved._tag).toBe("Success");
    if (resolved._tag === "Success")
      expect(resolved.success.guestShare?.messages[0]?.status).toBe("sent");
  });

  it("rejects a stale or expired share and a fourth pending proposal", () => {
    const expiredShare = { ...share, expiresAt: "2026-12-26T17:00:00.000Z" };
    expect(
      decideGuestShare({
        thread: { ...thread, guestShare: expiredShare },
        now,
        command: {
          type: "submit",
          shareId: share.id,
          messageId: GuestMessageId.make("m"),
          text: "hi",
          submittedAt: "2026-12-26T17:00:00.000Z",
        },
      })._tag,
    ).toBe("Failure");
    const full = {
      ...thread,
      guestShare: {
        ...share,
        messages: ["a", "b", "c"].map((id) => ({
          id: GuestMessageId.make(id),
          text: "wait",
          status: "pending" as const,
          submittedAt: "2026-12-26T16:00:00.000Z",
        })),
      },
    };
    expect(
      decideGuestShare({
        thread: full,
        now,
        command: {
          type: "submit",
          shareId: share.id,
          messageId: GuestMessageId.make("four"),
          text: "hi",
          submittedAt: "2026-12-26T17:00:00.000Z",
        },
      })._tag,
    ).toBe("Failure");
  });

  it("opens and revokes orchestration state, and rejects duplicate guest decisions", () => {
    const orchestrationThread = {
      ...thread,
      deletedAt: null,
    } as unknown as OrchestrationV2AppThread;
    const opened = decideGuestShareCommand({
      thread: orchestrationThread,
      now,
      command: {
        type: "thread.guest-share.open",
        commandId: "open" as never,
        threadId: "thread:guest-test" as never,
        shareId: share.id,
        host: share.host,
        expiresAt: share.expiresAt,
      },
    });
    expect(opened._tag).toBe("Success");
    if (opened._tag !== "Success") return;
    const submitted = decideGuestShareCommand({
      thread: { ...opened.success, guestShare: { ...share, messages: [] } },
      now,
      command: {
        type: "thread.guest-message.submit",
        commandId: "submit" as never,
        threadId: "thread:guest-test" as never,
        shareId: share.id,
        guestMessageId: GuestMessageId.make("new-message"),
        text: "review",
      },
    });
    expect(submitted._tag).toBe("Success");
    if (submitted._tag !== "Success") return;
    expect(
      decideGuestShareCommand({
        thread: submitted.success,
        now,
        command: {
          type: "thread.guest-message.submit",
          commandId: "submit-duplicate" as never,
          threadId: "thread:guest-test" as never,
          shareId: share.id,
          guestMessageId: GuestMessageId.make("new-message"),
          text: "replay",
        },
      })._tag,
    ).toBe("Failure");
    const messageId = submitted.success.guestShare!.messages[0]!.id;
    const declined = decideGuestShareCommand({
      thread: submitted.success,
      now,
      command: {
        type: "thread.guest-message.dismiss",
        commandId: "decline" as never,
        threadId: "thread:guest-test" as never,
        guestMessageId: messageId,
      },
    });
    expect(declined._tag).toBe("Success");
    if (declined._tag === "Success") {
      const approvedId = GuestMessageId.make("approved-message");
      const withSecondPending = decideGuestShareCommand({
        thread: declined.success,
        now,
        command: {
          type: "thread.guest-message.submit",
          commandId: "submit-approved" as never,
          threadId: "thread:guest-test" as never,
          shareId: share.id,
          guestMessageId: approvedId,
          text: "please approve",
        },
      });
      expect(withSecondPending._tag).toBe("Success");
      if (withSecondPending._tag === "Success") {
        const approved = decideGuestMessageSend({
          thread: withSecondPending.success,
          guestMessageId: approvedId,
          now,
        });
        expect(approved._tag).toBe("Success");
        if (approved._tag === "Success") {
          expect(approved.success.text).toContain("Message from guest Sam");
          expect(
            approved.success.thread.guestShare?.messages.find(
              (message) => message.id === approvedId,
            )?.status,
          ).toBe("sent");
          expect(
            decideGuestMessageSend({
              thread: approved.success.thread,
              guestMessageId: approvedId,
              now,
            })._tag,
          ).toBe("Failure");
        }
      }
      const stale = decideGuestShareCommand({
        thread: declined.success,
        now,
        command: {
          type: "thread.guest-message.dismiss",
          commandId: "decline-again" as never,
          threadId: "thread:guest-test" as never,
          guestMessageId: messageId,
        },
      });
      expect(stale._tag).toBe("Failure");
      const closed = decideGuestShareCommand({
        thread: declined.success,
        now,
        command: {
          type: "thread.guest-share.close",
          commandId: "close" as never,
          threadId: "thread:guest-test" as never,
        },
      });
      expect(closed._tag).toBe("Success");
      if (closed._tag === "Success") expect(closed.success.guestShare).toBeNull();
    }
  });
});
