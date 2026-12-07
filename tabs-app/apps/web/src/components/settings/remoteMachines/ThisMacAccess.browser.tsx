import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { AppAtomRegistryProvider } from "../../../state/atomRegistry";
import { ThisMacAccess } from "./ThisMacAccess";

vi.mock("~/speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => ({
    httpBaseUrl: "http://127.0.0.1:1",
    httpAuthorization: null,
  }),
}));

const requested: string[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  requested.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(new URL(url).pathname);
    const body = url.endsWith("/api/auth/clients")
      ? [
          {
            sessionId: "s1",
            client: { label: "Work MacBook Air", os: "macOS" },
            lastConnectedAt: null,
            issuedAt: new Date().toISOString(),
            connected: true,
            current: false,
          },
        ]
      : [];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function renderRings() {
  const client = new QueryClient();
  return {
    client,
    view: render(
      <QueryClientProvider client={client}>
        <AppAtomRegistryProvider>
          <ThisMacAccess />
        </AppAtomRegistryProvider>
      </QueryClientProvider>,
    ),
  };
}

it("reads the real endpoints once, without duplicate polling", async () => {
  const { client, view } = renderRings();
  const mounted = await view;
  try {
    await expect.element(page.getByText(/Pair a device/).first()).toBeVisible();
    await expect.poll(() => requested.filter((p) => p === "/api/auth/clients").length).toBe(1);
    expect(requested.filter((p) => p === "/api/auth/pairing-links")).toHaveLength(1);
  } finally {
    await mounted.unmount();
    client.clear();
  }
});

it("with no address it explains why and offers no pairing code", async () => {
  const { client, view } = renderRings();
  const mounted = await view;
  try {
    await expect.element(page.getByRole("tab", { name: /This network/ })).toBeVisible();
    await expect.element(page.getByText(/Only this Mac can reach itself/)).toBeVisible();
    await expect.element(page.getByText("Work MacBook Air")).toBeVisible();
    expect(page.getByRole("button", { name: /Make a pairing code/ }).elements()).toHaveLength(0);
  } finally {
    await mounted.unmount();
    client.clear();
  }
});

it("arrow keys move between the rings and the panel follows", async () => {
  const { client, view } = renderRings();
  const mounted = await view;
  try {
    const lan = page.getByRole("tab", { name: /This network/ });
    await expect.element(lan).toBeVisible();
    await lan.click();
    await page
      .getByRole("tab", { name: /This network/ })
      .element()
      .focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(page.getByRole("tab", { name: /Tailscale network/ }))
      .toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(page.getByText(/never opens this Mac/)).toBeVisible();
  } finally {
    await mounted.unmount();
    client.clear();
  }
});
