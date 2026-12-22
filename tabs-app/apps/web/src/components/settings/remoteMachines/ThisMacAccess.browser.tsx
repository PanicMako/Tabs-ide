import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { AppAtomRegistryProvider } from "../../../state/atomRegistry";
import { ThisMacAccess } from "./ThisMacAccess";
import { HOST_QUERY_KEYS } from "./useHostAccess";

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
  vi.unstubAllGlobals();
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

it("enables private access explicitly and issues separate revocable phone codes with exact scopes", async () => {
  const endpointUrl = "https://worker.tailnet.ts.net:13773";
  let serve = { enabled: false, endpointUrl: null as string | null, error: null };
  const setServe = vi.fn(
    async (enabled: boolean) =>
      (serve = { enabled, endpointUrl: enabled ? endpointUrl : null, error: null }),
  );
  vi.stubGlobal("desktopBridge", {
    getTailscaleStatus: async () => ({
      running: true,
      available: true,
      magicDnsName: "worker.tailnet.ts.net",
      ipv4: null,
      serve,
    }),
    setTailscaleServeEnabled: setServe,
  });
  const grants: unknown[] = [];
  let links: {
    id: string;
    label: string;
    scopes: string[];
    credential: string;
    expiresAt: string;
  }[] = [];
  globalThis.fetch = async (input, options) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/auth/pairing-token") {
      const body = JSON.parse(String(options?.body));
      grants.push(body);
      const link = {
        ...body,
        credential: `single-use-${grants.length}`,
        id: String(grants.length),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      };
      links.push(link);
      return Response.json(link);
    }
    if (path === "/api/auth/pairing-links") return Response.json(links);
    if (path === "/api/auth/pairing-links/revoke") {
      const id = JSON.parse(String(options?.body)).id;
      links = links.filter((link) => link.id !== id);
      return Response.json({ revoked: true });
    }
    return Response.json([]);
  };
  const { client, view } = renderRings();
  const mounted = await view;
  const qr = page.getByRole("img", { name: "Pairing link QR code" });
  const make = page.getByRole("button", { name: "Make phone QR code" });
  try {
    await page.getByRole("radio", { name: "Phone", exact: true }).click();
    await expect
      .element(page.getByRole("radio", { name: "Shared threads only" }))
      .toHaveAttribute("aria-checked", "true");
    expect(setServe).not.toHaveBeenCalled();
    expect(grants).toEqual([]);
    await expect.element(make).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Enable private access" }).click();
    expect(setServe).toHaveBeenCalledWith(true);
    await page.getByLabelText("Phone name").fill("Personal phone");
    await make.click();
    await expect.element(qr).toBeVisible();
    expect(grants).toEqual([{ scopes: ["phone:shared-threads"], label: "Personal phone" }]);
    await expect
      .element(page.getByText(`${endpointUrl}/pair#token=single-use-1`, { exact: true }))
      .toBeVisible();
    expect(JSON.stringify(client.getQueryData(HOST_QUERY_KEYS.pairingLinks))).not.toContain(
      "single-use",
    );
    await page.getByRole("button", { name: "Cancel phone code" }).click();
    await expect.element(qr).not.toBeInTheDocument();
    expect(links).toHaveLength(0);
    await page.getByRole("radio", { name: "All threads", exact: true }).click();
    await make.click();
    await expect.element(page.getByText(/Connect locally instead/)).toBeVisible();
    await expect.element(page.getByText(/Environments → Add environment/)).toBeVisible();
    expect(grants[1]).toEqual({
      scopes: ["orchestration:read", "orchestration:operate", "review:write"],
      label: "T3 Code Mobile",
    });
    await page.getByRole("radio", { name: "Shared threads only" }).click();
    await expect.element(qr).not.toBeInTheDocument();
    await expect.element(page.getByText(/^All threads · Made/)).toBeVisible();
    const name = page.getByRole("textbox", { name: "Phone name" });
    await name.fill("  T3 CODE MOBILE  ");
    await expect.element(name).toHaveAttribute("aria-invalid", "true");
    await expect.element(make).toBeDisabled();
    expect(grants).toHaveLength(2);
    await page.getByRole("radio", { name: "All threads", exact: true }).click();
    await expect.element(qr).toBeVisible();
    links = [];
    await client.invalidateQueries({ queryKey: HOST_QUERY_KEYS.pairingLinks });
    await expect.element(qr).not.toBeInTheDocument();
    await make.click();
    await expect.element(qr).toBeVisible();
    await page.getByRole("button", { name: "Turn off private access" }).click();
    await expect.element(qr).not.toBeInTheDocument();
    await expect.element(make).not.toBeInTheDocument();
    expect(setServe.mock.calls).toEqual([[true], [false]]);
    await page.getByRole("button", { name: "Enable private access" }).click();
    await expect.element(make).toBeDisabled();
    await expect.element(qr).not.toBeInTheDocument();
    await expect.element(page.getByText("single-use-3")).not.toBeInTheDocument();
  } finally {
    await mounted.unmount();
    client.clear();
  }
});

it("revokes an unexpected grant without displaying a phone credential", async () => {
  vi.stubGlobal("desktopBridge", {
    getTailscaleStatus: async () => ({
      available: true,
      running: true,
      magicDnsName: "worker.tailnet.ts.net",
      ipv4: null,
      serve: { enabled: true, endpointUrl: "https://worker.tailnet.ts.net:13773", error: null },
    }),
  });
  const result = {
    id: "wrong-grant",
    credential: "never-display-this",
    scopes: ["phone:shared-threads", "orchestration:read"],
    label: "Phone",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  let issued = false;
  const revocations: unknown[] = [];
  globalThis.fetch = async (input, options) => {
    switch (new URL(String(input)).pathname) {
      case "/api/auth/pairing-token":
        issued = true;
        return Response.json(result);
      case "/api/auth/pairing-links":
        return Response.json(issued ? [result] : []);
      case "/api/auth/pairing-links/revoke":
        issued = false;
        revocations.push(JSON.parse(String(options?.body)));
        return Response.json({ revoked: true });
      default:
        return Response.json([]);
    }
  };
  const { client, view } = renderRings();
  const mounted = await view;
  try {
    await page.getByRole("radio", { name: "Phone", exact: true }).click();
    const make = page.getByRole("button", { name: "Make phone QR code" });
    await make.click();
    await expect.poll(() => revocations).toEqual([{ id: result.id }]);
    await expect.element(make).toBeEnabled();
    await expect
      .element(page.getByRole("img", { name: "Pairing link QR code" }))
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(result.credential);
  } finally {
    await mounted.unmount();
    client.clear();
  }
});
