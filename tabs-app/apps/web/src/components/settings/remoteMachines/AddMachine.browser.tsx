import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

const registerRemote = vi.hoisted(() => vi.fn(async () => "env-1"));
vi.mock("~/connection/manualConnections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/manualConnections")>()),
  listManualConnections: async () => [],
  registerManualRemote: registerRemote,
  registerManualSsh: async () => "env-2",
}));

import { AddMachine } from "./AddMachine";
import { useMachines } from "./useMachines";

function Add() {
  const machines = useMachines();
  return <AddMachine machines={machines} waitingForPassword={false} />;
}

function renderAdd() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <Add />
    </QueryClientProvider>,
  );
}

const linkRow = () => page.getByRole("button", { name: /Enter an address and code/ });

it("asks one question at a time, validates, goes back and changes an answer", async () => {
  await renderAdd();
  await expect.element(page.getByRole("heading", { name: "Choose how to connect" })).toBeVisible();
  await linkRow().click();
  await expect.element(page.getByLabelText("Remote address", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Continue" }).click();
  await expect.element(page.getByText("Enter the remote environment address.")).toBeVisible();

  await page
    .getByLabelText("Remote address", { exact: true })
    .fill("https://mac.tailnet.ts.net:3773");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByLabelText("Pairing code", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Change address" })).toBeVisible();

  await page.getByRole("button", { name: "Back" }).click();
  await expect.element(page.getByLabelText("Remote address", { exact: true })).toBeVisible();

  await userEvent.keyboard("{Enter}");
  await page.getByLabelText("Pairing code", { exact: true }).fill("abc123");
  await userEvent.keyboard("{Enter}");
  // The web build has no settings-access question, so the review comes next.
  await expect.element(page.getByRole("heading", { name: "Review connection" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Test and add" })).toBeVisible();

  await page.getByRole("button", { name: "Change address" }).click();
  await page
    .getByLabelText("Remote address", { exact: true })
    .fill("https://other.tailnet.ts.net:3773");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByRole("heading", { name: "Review connection" })).toBeVisible();
  await expect.element(page.getByText(/other\.tailnet\.ts\.net/).first()).toBeVisible();
});

it("a pasted pairing link fills the answers and jumps to the review", async () => {
  await renderAdd();
  const data = new DataTransfer();
  data.setData("text", "https://mac.tailnet.ts.net:3773/pair#token=abc123");
  document.body.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
  );
  await expect.element(page.getByRole("heading", { name: "Review connection" })).toBeVisible();
});

it("guides a first-time user to a pairing link and opens review without showing the code", async () => {
  await renderAdd();
  const help = page.getByRole("button", { name: "Find the pairing details" });
  const popup = page.getByRole("dialog", { name: "Find the pairing details" });
  await expect.element(help).toBeVisible();
  await expect.element(popup).not.toBeInTheDocument();
  await help.click();
  await expect.element(popup.getByText("Make a pairing code", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(help).toHaveFocus();

  const link = page.getByLabelText("Pairing link", { exact: true });
  await link.fill("https://mac.tailnet.ts.net");
  await page.getByRole("button", { name: "Use link" }).click();
  await expect.element(link).toHaveFocus();
  await expect.element(link).toHaveAttribute("aria-invalid", "true");
  await link.fill("https://mac.tailnet.ts.net:3773/pair#token=example-code");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("heading", { name: "Review connection" })).toBeVisible();
  await expect.element(page.getByText("Step 4 of 4")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Test and add" })).toHaveFocus();
  expect(document.body.textContent).not.toContain("example-code");
});

it("uses the right side for manual setup on wide panels and stacks it below the link on narrow panels", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1000, 800);
  const view = await renderAdd();
  try {
    const pairing = page.getByLabelText("Pairing link", { exact: true }).element().closest("form")!;
    const manual = page.getByRole("region", { name: "Set up manually" }).element();
    const bounds = () => [pairing.getBoundingClientRect(), manual.getBoundingClientRect()] as const;
    const [linkWide, manualWide] = bounds();
    expect(manualWide.left).toBeGreaterThan(linkWide.right);
    expect(manualWide.top).toBeCloseTo(linkWide.top);
    await page.viewport(360, 800);
    const [linkNarrow, manualNarrow] = bounds();
    expect(manualNarrow.top).toBeGreaterThan(linkNarrow.bottom);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("disables SSH and T3 Code in the web build", async () => {
  await renderAdd();
  await expect.element(page.getByRole("button", { name: /Connect over SSH/ })).toBeDisabled();
  await expect.element(page.getByText(/Needs the Tabs desktop app/).first()).toBeVisible();
});

it("uses only the chosen linked-environment access when pairing a desktop", async () => {
  vi.stubGlobal("desktopBridge", {});
  const view = await renderAdd();
  try {
    await linkRow().click();
    await page
      .getByLabelText("Remote address", { exact: true })
      .fill("https://worker.example.test");
    await userEvent.keyboard("{Enter}");
    await page.getByLabelText("Pairing code", { exact: true }).fill("test-code");
    await userEvent.keyboard("{Enter}");
    await page.getByRole("button", { name: /Request linked-environment access/ }).click();
    await page.getByRole("button", { name: "Test and add" }).click();
    await expect
      .poll(() => registerRemote.mock.lastCall)
      .toEqual([
        {
          host: "https://worker.example.test",
          pairingCode: "test-code",
          requestSettingsAccess: false,
          requestPeerManagement: true,
        },
      ]);
  } finally {
    await view.unmount();
    vi.unstubAllGlobals();
  }
});

it("labels the SSH fields, directs a port error to the port, and offers saved hosts on demand", async () => {
  vi.stubGlobal("desktopBridge", {
    discoverSshHosts: async () => [
      {
        alias: "worker",
        hostname: "worker.local",
        username: "dev",
        port: 2222,
        source: "ssh-config",
      },
    ],
  });
  const view = await renderAdd();
  try {
    await page.getByRole("button", { name: /Connect over SSH/ }).click();
    const address = page.getByLabelText("SSH address", { exact: true });
    const port = page.getByLabelText("Port", { exact: true });
    const portHelp = page.getByRole("button", { name: "Which SSH port to use" });
    await portHelp.click();
    const portPopup = page.getByRole("dialog", { name: "Which SSH port to use" });
    await expect.element(portPopup).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(portPopup).not.toBeInTheDocument();
    await expect.element(portHelp).toHaveFocus();
    await address.fill("dev@build-server");
    await port.fill("0");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(port).toHaveAttribute("aria-invalid", "true");
    await expect.element(port).toHaveFocus();
    await expect.element(address).not.toHaveAttribute("aria-invalid");

    const savedHost = page.getByRole("button", { name: /worker dev@worker\.local:2222/ });
    await expect.element(savedHost).not.toBeInTheDocument();
    await page.getByText("Use a saved SSH host", { exact: true }).click();
    await savedHost.click();
    await expect.element(page.getByRole("button", { name: "Test and add" })).toBeVisible();
    await expect.element(page.getByText("worker · port 2222", { exact: true })).toBeVisible();
  } finally {
    await view.unmount();
    vi.unstubAllGlobals();
  }
});

it("builds a live preview from the answers and picks a method with a number key", async () => {
  await renderAdd();
  linkRow().element().focus();
  await userEvent.keyboard("1");
  await expect.element(page.getByLabelText("Remote address", { exact: true })).toBeVisible();
  await page.getByLabelText("Remote address", { exact: true }).fill("mac.tailnet.ts.net:3773");
  await expect.element(page.getByText(/Tabs will use/)).toBeVisible();
  const preview = page.getByTestId("add-preview");
  await expect.element(preview.getByText("mac.tailnet.ts.net").first()).toBeVisible();
  await expect.element(preview.getByText("Encrypted (https)")).toBeVisible();
});

it("lists what will happen on the review", async () => {
  await renderAdd();
  await linkRow().click();
  await page
    .getByLabelText("Remote address", { exact: true })
    .fill("https://mac.tailnet.ts.net:3773");
  await userEvent.keyboard("{Enter}");
  await page.getByLabelText("Pairing code", { exact: true }).fill("abc123");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Reach the address and check the code")).toBeVisible();
  await expect.element(page.getByText("Save the machine", { exact: true })).toBeVisible();
});
