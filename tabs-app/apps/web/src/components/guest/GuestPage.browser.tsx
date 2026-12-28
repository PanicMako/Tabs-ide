import "../../index.css";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { GuestPage } from "./GuestPage";

const originalFetch = globalThis.fetch;
const originalUrl = window.location.href;

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.history.replaceState(null, "", originalUrl);
});

it("joins through mocked authority and submits a message with its session cookie", async () => {
  const shareId = "abcdefghijklmnopqrstuv";
  window.history.replaceState(null, "", `/guest#${shareId}.signature`);
  const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
    calls.push({ input, ...(init ? { init } : {}) });
    if (String(input).includes("/session?")) return new Response(null, { status: 401 });
    if (String(input).includes("/share?"))
      return Response.json({
        shareId,
        title: "Shared thread",
        guestName: "Riley",
        expiresAt: "2026-12-27T00:00:00.000Z",
        messages: [],
        transcript: [{ id: "assistant-row", role: "assistant", text: "Welcome" }],
        model: { driver: null, name: "Test model" },
      });
    return new Response(null, { status: 204 });
  });
  const view = await render(<GuestPage />);
  try {
    await expect.element(page.getByRole("heading", { name: "Join a shared thread" })).toBeVisible();
    await page.getByLabelText("Your name").fill("Riley");
    await page.getByRole("button", { name: "Join" }).click();
    await expect.element(page.getByRole("heading", { name: "Shared thread" })).toBeVisible();
    await page.getByLabelText("Message").fill("Please review this change");
    await page.getByRole("button", { name: "Send for approval" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Message sent to the owner for approval.");
    expect(calls.map(({ input }) => String(input))).toEqual([
      `/api/guest/session?share=${shareId}`,
      "/api/guest/redeem",
      `/api/guest/share?share=${shareId}`,
      `/api/guest/messages?share=${shareId}`,
    ]);
    expect(
      calls
        .slice(1)
        .every(({ init }) => init?.credentials === "include" && init.cache === "no-store"),
    ).toBe(true);
  } finally {
    await view.unmount();
  }
});

it("does not create a guest session when no invite credential is present", async () => {
  window.history.replaceState(null, "", "/guest?share=abcdefghijklmnopqrstuv");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
  globalThis.fetch = fetcher;
  const view = await render(<GuestPage />);
  try {
    await expect
      .element(page.getByRole("heading", { name: "This link is invalid or has ended" }))
      .toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("/session?");
  } finally {
    await view.unmount();
  }
});

it("replaces the transcript on refresh and clears it after guest access is revoked", async () => {
  const shareId = "abcdefghijklmnopqrstuv";
  window.history.replaceState(null, "", `/guest?share=${shareId}`);
  let reads = 0;
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    if (String(input).includes("/session?")) return new Response(null, { status: 204 });
    if (String(input).includes("/share?")) {
      reads += 1;
      if (reads === 3) {
        return Response.json(
          { message: "This guest session is no longer active." },
          { status: 403 },
        );
      }
      return Response.json({
        shareId,
        title: "Shared thread",
        guestName: "Riley",
        expiresAt: "2099-12-27T00:00:00.000Z",
        messages: [],
        transcript: [
          {
            id: reads === 1 ? "old-reply" : "new-reply",
            role: "assistant",
            text: reads === 1 ? "Earlier reply" : "Fresh snapshot after reconnect",
          },
        ],
        model: { driver: null, name: "Test model" },
      });
    }
    return new Response(null, { status: 204 });
  });

  const view = await render(<GuestPage />);
  try {
    await expect.element(page.getByText("Earlier reply")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    await expect.element(page.getByText("Fresh snapshot after reconnect")).toBeVisible();
    await expect.element(page.getByText("Earlier reply")).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    await expect
      .element(page.getByRole("heading", { name: "This link is invalid or has ended" }))
      .toBeVisible();
    await expect.element(page.getByText("Fresh snapshot after reconnect")).not.toBeInTheDocument();
    expect(reads).toBe(3);
  } finally {
    await view.unmount();
  }
});

it("clears the displayed snapshot when its share expires", async () => {
  const shareId = "abcdefghijklmnopqrstuv";
  window.history.replaceState(null, "", `/guest?share=${shareId}`);
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    if (String(input).includes("/session?")) return new Response(null, { status: 204 });
    return Response.json({
      shareId,
      title: "Shared thread",
      guestName: "Riley",
      expiresAt: new Date(Date.now() + 350).toISOString(),
      messages: [],
      transcript: [{ id: "expiring-reply", role: "assistant", text: "Visible until expiry" }],
      model: { driver: null, name: "Test model" },
    });
  });

  const view = await render(<GuestPage />);
  try {
    await expect.element(page.getByText("Visible until expiry")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect
      .element(page.getByRole("heading", { name: "This link is invalid or has ended" }))
      .toBeVisible();
    await expect.element(page.getByText("Visible until expiry")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
