import "~/index.css";
import { ConnectedPeerLinkNeedsCode } from "~/connection/peerLinkSettings";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { LinkedEnvironmentsSettings } from "~/components/settings/LinkedEnvironmentsSettings";

const { link, manual, list, notify } = vi.hoisted(() => ({
  link: vi.fn(),
  manual: vi.fn(),
  list: vi.fn(async () => ({ canManage: true, links: [] })),
  notify: vi.fn(),
}));

vi.mock("~/connection/peerLinkSettings", () => ({
  ConnectedPeerLinkNeedsCode: class extends Error {},
  connectedPeerOrigins: (addresses: string[]) => addresses.map((url) => new URL(url).origin),
  linkConnectedPeerEnvironment: link,
}));
vi.mock("~/connection/peerLinks", () => ({
  createPeerLinkInvite: vi.fn(),
  linkPeerEnvironment: manual,
  listPeerLinks: list,
  openLinkedThread: vi.fn(),
  unlinkPeerEnvironment: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", async () => {
  const Atom = await import("effect/unstable/reactivity/Atom");
  return {
    remoteEnvironmentConfigsAtom: Atom.make(
      new Map([
        [
          "work",
          {
            environment: {
              environmentId: "work",
              label: "Work server",
              capabilities: { peerLinks: true },
            },
            settings: { linkedEnvironmentsEnabled: true },
          },
        ],
      ]),
    ),
  };
});
vi.mock("~/state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/settings")>()),
  useServerConfig: () => ({
    environment: { environmentId: "local", capabilities: { peerLinks: true } },
    directEndpoints: [{ kind: "tailnet", httpBaseUrl: "https://home.example/" }],
  }),
}));
vi.mock("~/hooks/useSettings", () => ({
  useSettings: () => ({ linkedEnvironmentsEnabled: true }),
  useUpdateSettings: () => ({ updateSettings: vi.fn() }),
}));
vi.mock("~/hooks/useConfirm", () => ({
  useConfirm: () => ({ confirm: vi.fn(), confirmDialog: null }),
}));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: notify } }));

const saved = [{ environmentId: "work", label: "Saved name", kind: "remote" }] as const;

afterEach(() => {
  link.mockReset();
  manual.mockReset();
  list.mockClear();
  notify.mockReset();
});

async function chooseWorkServer() {
  await page.getByRole("button", { name: "Link environment", exact: true }).click();
  const picker = page.getByRole("combobox", { name: "Environment" });
  ((await picker.element()) as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await page.getByRole("option", { name: "Work server" }).click();
}

it("links the picked connection and offers a separate link back", async () => {
  link.mockResolvedValueOnce({ link: { label: "Work server" }, linkBackFailed: true });
  const view = await render(<LinkedEnvironmentsSettings connections={saved} />);
  try {
    await chooseWorkServer();
    await expect.element(page.getByLabelText("Environment address")).not.toBeInTheDocument();
    await expect.element(page.getByLabelText("Pairing code")).not.toBeInTheDocument();
    await page
      .getByRole("checkbox", { name: "Also let Work server link back with this access" })
      .click();
    await page.getByRole("button", { name: "Link", exact: true }).click();
    await expect
      .poll(() => link.mock.calls)
      .toEqual([
        [
          {
            environmentId: "work",
            invite: { access: "read" },
            linkBack: {
              environmentId: "local",
              urls: ["https://home.example"],
            },
          },
        ],
      ]);
    await expect
      .poll(() => notify.mock.calls)
      .toEqual([
        [
          {
            type: "warning",
            title: "Linked Work server",
            description: "The other machine could not link back.",
          },
        ],
      ]);
    expect(manual).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("keeps the picked address and asks for a code when the connection cannot mint one", async () => {
  link
    .mockRejectedValueOnce(
      new ConnectedPeerLinkNeedsCode(
        "This connection needs permission to manage access on the other machine.",
      ),
    )
    .mockResolvedValueOnce({ link: { label: "Work server" }, linkBackFailed: false });
  const view = await render(<LinkedEnvironmentsSettings connections={saved} />);
  try {
    await chooseWorkServer();
    await page.getByRole("button", { name: "Link", exact: true }).click();
    const code = page.getByLabelText("Pairing code", { exact: true });
    await expect.element(code).toBeVisible();
    await expect.element(page.getByLabelText("Environment address")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("needs permission to manage access");
    await code.fill("owner-code");
    await page.getByRole("button", { name: "Link", exact: true }).click();
    await expect
      .poll(() => link.mock.lastCall)
      .toEqual([{ environmentId: "work", invite: { access: "read" }, pairingCode: "owner-code" }]);
    expect(manual).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
