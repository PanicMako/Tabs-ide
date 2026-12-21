import "~/index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ProviderInstallState,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { ProviderSetupBinding } from "./providerSetupConnection";
import { ProviderInstallDialog } from "./ProviderInstallDialog";

const instanceId = ProviderInstanceId.make("studio");
const id = EnvironmentId.make("office");
const button = (name: string) => page.getByRole("button", { name, exact: true });

async function mount(driverName = "claudeAgent", supports = true) {
  const driver = ProviderDriverKind.make(driverName);
  const selected = { driver, instanceId };
  const snapshot = {
    environment: {
      environmentId: id,
      label: "Office",
      platform: { os: "windows" },
      capabilities: { vendorCliInstall: supports },
    },
    providers: [{ ...selected, installed: false }],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver, displayName: "Work", config: {} },
      },
    },
    providerAccountVersions: { [instanceId]: "revision" },
    canManageProviders: true,
  } as unknown as ServerConfig;
  const state: ProviderInstallState = {
    driver,
    operationId: "one",
    phase: "verifying",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: "Checking…",
  };
  const read = vi.fn().mockResolvedValue(snapshot);
  const current = vi.fn().mockReturnValue(true);
  const install = vi.fn().mockResolvedValue(state);
  const cancelInstall = vi.fn().mockResolvedValue({ ...state, phase: "cancelled", message: null });
  const refreshProviders = vi.fn().mockResolvedValue([]);
  const stop = vi.fn();
  const subscribe = vi.fn().mockReturnValue(stop);
  const onClose = vi.fn();
  const connection = {
    primary: false,
    id,
    read,
    current,
    server: () => ({ refreshProviders }),
    setup: { install, cancelInstall, subscribeInstall: subscribe },
  } as unknown as ProviderSetupBinding;
  const view = await render(
    <ProviderInstallDialog connection={connection} selected={selected} onClose={onClose} />,
  );
  await expect.element(page.getByText("Office", { exact: true })).toBeVisible();
  const emit = (patch: Partial<ProviderInstallState>) =>
    subscribe.mock.calls[0]![1]({ ...state, ...patch });
  return {
    view,
    read,
    current,
    install,
    cancelInstall,
    refreshProviders,
    subscribe,
    stop,
    emit,
    snapshot,
    onClose,
  };
}

it("waits for confirmation on the remote OS and sends no shell string", async () => {
  const h = await mount();
  try {
    expect(h.install).not.toHaveBeenCalled();
    await page.getByText("Installer command").click();
    await expect.element(page.getByText(/claude.ai\/install.ps1/)).toBeVisible();
    await button("Install").click();
    await expect.element(button("Cancel installation")).toBeVisible();
    expect(h.install.mock.calls).toEqual([
      [{ instanceId, installer: "vendor", accountVersion: "revision" }],
    ]);
    h.emit({ phase: "downloading", downloadedBytes: 5, totalBytes: 10 });
    await expect.element(page.getByRole("progressbar")).toHaveAttribute("value", "5");
    h.emit({ phase: "succeeded", installedVersion: "1.2.3", source: "local" });
    await expect.element(page.getByText("Verified on this machine · 1.2.3")).toBeVisible();
    await vi.waitFor(() => expect(h.refreshProviders).toHaveBeenCalledWith({ instanceId }));
    await button("Done").click();
    expect(h.onClose).toHaveBeenCalledOnce();
    expect(h.stop).toHaveBeenCalledOnce();
  } finally {
    await h.view.unmount();
  }
});

it("discloses Antigravity fallback and cancels only the initiating operation", async () => {
  const h = await mount("antigravity");
  try {
    await expect.element(page.getByText(/private Antigravity runtime/)).toBeVisible();
    await button("Install").click();
    await button("Cancel installation").click();
    await expect.element(page.getByText("Installation cancelled.")).toBeVisible();
    expect(h.install.mock.calls[0]![0].installer).toBe("vendorWithFallback");
    expect(h.cancelInstall.mock.calls).toEqual([[{ instanceId, operationId: "one" }]]);
    expect(h.refreshProviders).not.toHaveBeenCalled();
  } finally {
    await h.view.unmount();
  }
});

it("does not claim another operation or its result", async () => {
  const h = await mount();
  try {
    await button("Install").click();
    await expect.element(button("Cancel installation")).toBeVisible();
    h.emit({ operationId: "another", phase: "succeeded", installedVersion: "9.9.9" });
    await expect.element(page.getByRole("alert")).toHaveTextContent(/progress is unavailable/);
    expect(button("Cancel installation").query()).toBeNull();
    expect(h.refreshProviders).not.toHaveBeenCalled();
    expect(h.cancelInstall).not.toHaveBeenCalled();
  } finally {
    await h.view.unmount();
  }
});

for (const change of ["permission", "generation", "account"] as const) {
  it("stops on a changed " + change + " before confirmation", async () => {
    const h = await mount();
    try {
      if (change === "generation") h.current.mockReturnValue(false);
      if (change === "permission")
        h.read.mockResolvedValue({ ...h.snapshot, canManageProviders: false });
      if (change === "account")
        h.read.mockResolvedValue({
          ...h.snapshot,
          providerAccountVersions: { [instanceId]: "new" },
        });
      await button("Install").click();
      await expect.element(page.getByRole("alert")).toHaveTextContent(/Reopen setup/);
      expect(h.install).not.toHaveBeenCalled();
    } finally {
      await h.view.unmount();
    }
  });
}

it("keeps unsupported hosts manual", async () => {
  const h = await mount("codex", false);
  try {
    await expect.element(page.getByText(/Install the CLI in a terminal/)).toBeVisible();
    expect(button("Install").query()).toBeNull();
    await page.getByText("Installer command").click();
    await expect.element(page.getByText(/chatgpt.com\/codex\/install.ps1/)).toBeVisible();
    expect(h.install).not.toHaveBeenCalled();
  } finally {
    await h.view.unmount();
  }
});
