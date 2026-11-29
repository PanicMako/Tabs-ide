import "../../index.css";
import { AuthSettingsWriteScope, AuthStandardClientScopes } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { RemoteAccessSection } from "./RemoteAccessSettings";

const host = "https://owner.example";
const credential = "fixture-pairing-code";
const notify = vi.hoisted(() => vi.fn());

vi.mock("../ui/toast", () => ({ toastManager: { add: notify } }));
vi.mock("../../state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/settings")>()),
  useServerConfig: () => ({
    directEndpoints: [{ kind: "tailnet", httpBaseUrl: host }],
  }),
}));
vi.mock("../../speech/primaryVoiceConnection", () => ({
  primaryVoiceConnection: async () => ({ httpBaseUrl: host }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  notify.mockClear();
});

function mockPairing(issue: (body: unknown) => Response) {
  const post = vi.fn(issue);
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    if (input.pathname === "/api/auth/pairing-token") {
      return post(JSON.parse(String(init.body)));
    }
    if (["/api/auth/pairing-links", "/api/auth/clients"].includes(input.pathname)) {
      return Response.json([]);
    }
    throw new Error("Unexpected access request.");
  });
  return post;
}

it("keeps regular links standard and issues a copy-only settings code on explicit desktop action", async () => {
  const post = mockPairing(() =>
    Response.json({ credential, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  );
  const view = await render(<RemoteAccessSection isDesktop />);
  try {
    await page.getByRole("button", { name: "Make a link" }).click();
    await expect.element(page.getByRole("img", { name: "Pairing link QR code" })).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith({});

    const settingsCode = page.getByRole("button", { name: "Make code with settings access" });
    (settingsCode.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Desktop code with settings access is ready.");
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith({
      scopes: [...AuthStandardClientScopes, AuthSettingsWriteScope],
      label: "Desktop settings access",
    });
    const writeClipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await page.getByRole("button", { name: "Copy pairing code" }).click();
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(credential);
    await expect
      .element(page.getByRole("img", { name: "Pairing link QR code" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText(credential, { exact: false })).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("guides the issuer after a permission denial without exposing the server response", async () => {
  const post = mockPairing(() => Response.json({ detail: credential }, { status: 403 }));
  const view = await render(<RemoteAccessSection isDesktop />);
  try {
    await page.getByRole("button", { name: "Make code with settings access" }).click();
    await expect
      .poll(() => notify.mock.calls)
      .toEqual([
        [
          {
            title: "Could not make a desktop code",
            type: "error",
            description:
              "Open Connections on the owning desktop with permission to manage access and edit settings.",
          },
        ],
      ]);
    expect(post).toHaveBeenCalledOnce();
    await expect
      .element(page.getByRole("button", { name: "Copy pairing code" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
