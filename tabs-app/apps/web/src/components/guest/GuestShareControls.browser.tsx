import "../../index.css";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { GuestShareId, GuestMessageId, ThreadId } from "@tabs/contracts";
import { GuestShareControls } from "./GuestShareControls";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

it("shows unavailable when the host authority cannot create a link", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json(
      {
        message:
          "Guest sharing is unavailable because this server has no authoritative live host binding.",
      },
      { status: 503 },
    ),
  );
  globalThis.fetch = fetcher;
  const view = await render(
    <GuestShareControls threadId={ThreadId.makeUnsafe("thread:guest-owner")} share={null} />,
  );
  try {
    await page.getByRole("button", { name: "Create guest link" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("no authoritative live host binding");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/guest/shares",
      expect.objectContaining({ method: "POST", credentials: "include", cache: "no-store" }),
    );
  } finally {
    await view.unmount();
  }
});

it("resolves pending guest messages with the owner HTTP authority", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  globalThis.fetch = fetcher;
  const threadId = ThreadId.makeUnsafe("thread:guest-owner");
  const messageId = GuestMessageId.make("guest-message-1");
  const share = {
    id: GuestShareId.make("abcdefghijklmnopqrstuv"),
    host: "localhost",
    createdAt: "2026-12-26T00:00:00.000Z",
    expiresAt: "2027-01-26T00:00:00.000Z",
    guestName: "Riley",
    messages: [
      {
        id: messageId,
        text: "Please review",
        status: "pending" as const,
        submittedAt: "2026-12-26T00:00:00.000Z",
      },
    ],
  };
  const view = await render(<GuestShareControls threadId={threadId} share={share} />);
  try {
    await page.getByRole("button", { name: "Send to agent" }).click();
    await expect
      .poll(() => fetcher)
      .toHaveBeenCalledWith("/api/guest/resolve", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      threadId,
      messageId,
      accept: true,
    });
    await page.getByRole("button", { name: "Stop sharing" }).click();
    await expect.poll(() => fetcher.mock.calls.length).toBe(2);
    expect(fetcher.mock.calls[1]?.[0]).toBe("/api/guest/close");
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({ threadId });
  } finally {
    await view.unmount();
  }
});
