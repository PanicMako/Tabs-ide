import "~/index.css";
import { ConnectedPeerLinkNeedsCode } from "~/connection/peerLinkSettings";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { LinkedEnvironmentsSettings } from "~/components/settings/LinkedEnvironmentsSettings";
import { LinkedEnvironments } from "./remoteMachines/hostParts";
import type { HostAccess } from "./remoteMachines/useHostAccess";

const { link, manual, list, notify, openThreads } = vi.hoisted(() => ({
  link: vi.fn(),
  manual: vi.fn(),
  list: vi.fn(async () => ({ canManage: true, links: [] })),
  notify: vi.fn(),
  openThreads: vi.fn(),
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
  openLinkedThread: openThreads,
  unlinkPeerEnvironment: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", async (original) => {
  const Atom = await import("effect/unstable/reactivity/Atom");
  return {
    ...(await original<typeof import("~/connection/environmentApiRegistry")>()),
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
  openThreads.mockReset();
});

function hostFixture() {
  return {
    linkedSupported: true,
    linkedEnabled: true,
    linkedBusy: null,
    setLinkedEnabled: vi.fn(),
    linked: {
      canManage: true,
      links: [
        {
          environmentId: "build",
          label: "Build server",
          access: "read",
          urls: ["https://build.example"],
          status: "reachable",
        },
      ],
    },
    refreshLinked: vi.fn(),
    createInvite: vi.fn(),
  } as unknown as HostAccess;
}

it("redeems a one-way code in Remote Machines and opens the linked machine's threads", async () => {
  const host = hostFixture();
  manual.mockResolvedValueOnce({ label: "Work" });
  const view = await render(<LinkedEnvironments host={host} />);
  try {
    await page.getByRole("button", { name: "View threads on Build server" }).click();
    expect(openThreads).toHaveBeenCalledExactlyOnceWith({ environmentId: "build" });
    await page.getByRole("button", { name: "Link environment" }).click();
    const submit = page.getByRole("button", { name: "Link", exact: true });
    await page.getByLabelText("Pairing code", { exact: true }).fill("one-use-code");
    const address = page.getByLabelText("Environment address");
    await address.fill("http://work.example/");
    await expect.element(submit).toBeDisabled();
    await address.fill("https://work.example/");
    await expect.element(submit).toBeEnabled();
    expect(page.getByRole("checkbox").elements()).toHaveLength(0);
    await submit.click();
    await expect
      .poll(() => manual.mock.calls)
      .toEqual([[{ access: "read", pairingCode: "one-use-code", url: "https://work.example" }]]);
    await expect.poll(() => host.refreshLinked).toHaveBeenCalledTimes(1);
    expect(link).not.toHaveBeenCalled();
    expect(host.createInvite).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("keeps operating links separate from desktop pairing and respects the host switch", async () => {
  const host = hostFixture();
  manual.mockResolvedValueOnce({ label: "Work" });
  const view = await render(<LinkedEnvironments host={{ ...host, linkedEnabled: false }} />);
  try {
    const redeem = page.getByRole("button", { name: "Link environment" });
    await expect.element(redeem).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "View threads on Build server" }))
      .toBeDisabled();
    await view.rerender(<LinkedEnvironments host={host} />);
    await page.getByRole("button", { name: "Code to run new threads" }).click();
    expect(host.createInvite).toHaveBeenCalledExactlyOnceWith("operate", false);
    await redeem.click();
    await page.getByLabelText("Environment address").fill("https://work.example");
    await page.getByLabelText("Pairing code", { exact: true }).fill("run-code");
    await page.getByRole("combobox", { name: "Access" }).click();
    await page.getByRole("option", { name: "Run and answer threads" }).click();
    expect(page.getByRole("checkbox").elements()).toHaveLength(0);
    await page.getByRole("button", { name: "Link", exact: true }).click();
    await expect
      .poll(() => manual.mock.calls)
      .toEqual([[{ access: "operate", pairingCode: "run-code", url: "https://work.example" }]]);
    expect(link).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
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
