import "../index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ServerConfig,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { serverConfigAtom } from "../state/settings";
import { makeTestServerProvider } from "../test/serverProviderFixture";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import { useUpdateEverythingStore } from "./updateEverythingStore";

const { updateProvider, otherUpdate, remotes } = vi.hoisted(() => ({
  updateProvider: vi.fn(),
  otherUpdate: vi.fn(),
  remotes: [] as ServerConfig[],
}));
vi.mock("./settings/ProviderUpdateSettings", () => ({
  useProviderMaintenanceHosts: () => ({
    primary: appAtomRegistry.get(serverConfigAtom),
    visible: remotes,
  }),
}));
vi.mock("./settings/providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => ({
    id: config.environment.environmentId,
    primary: config.environment.environmentId !== "remote",
    current: () => true,
    read: async () => config,
    server: () => ({
      updateProvider: config.environment.environmentId === "remote" ? otherUpdate : updateProvider,
    }),
  }),
}));

it("describes visible offers without claiming every disconnected host is current", async () => {
  useUpdateEverythingStore.setState({ open: true });
  const view = await render(<UpdateEverythingDialog />);
  try {
    await expect.element(page.getByText("No updates available")).toBeVisible();
    await page.getByRole("button", { name: "Not now" }).click();
    expect(useUpdateEverythingStore.getState().open).toBe(false);
  } finally {
    await view.unmount();
    useUpdateEverythingStore.setState({ open: false });
  }
});

it.each([360, 880])("keeps versions, errors, and actions separate at %spx", async (width) => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const previous = appAtomRegistry.get(serverConfigAtom);
  const error = "Could not confirm the update. Check the installed version before trying again.";
  const latestVersion = `2.0.0+${"build".repeat(20)}`;
  const advisory = {
    status: "behind_latest" as const,
    currentVersion: "1.0.0",
    latestVersion,
    updateCommand: null,
    canUpdate: true,
    checkedAt: null,
    message: null,
  };
  appAtomRegistry.set(serverConfigAtom, {
    cwd: "/project",
    keybindingsConfigPath: "/project/keybindings.json",
    keybindings: [],
    issues: [],
    availableEditors: [],
    settings: DEFAULT_SERVER_SETTINGS,
    canManageProviders: true,
    providerAccountVersions: {
      [ProviderInstanceId.make("codex")]: "rev",
      [ProviderInstanceId.make("copilot")]: "other",
    },
    environment: {
      environmentId: EnvironmentId.make("update-dialog-test"),
      label: "Update dialog test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "2.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: { repositoryIdentity: false, verifiedProviderUpdates: true },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test-session",
    },
    observability: {
      logsDirectoryPath: "/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    providers: [
      makeTestServerProvider({
        displayName: "GitHub Copilot",
        instanceId: "copilot",
        versionAdvisory: { ...advisory, canUpdate: false },
      }),
      makeTestServerProvider({
        displayName: "LongProviderName".repeat(8),
        version: "1.0.0",
        versionAdvisory: { ...advisory, installationId: "owner" },
      }),
    ],
  });
  updateProvider.mockReset().mockRejectedValue(new Error("private output"));
  await page.viewport(width, 420);
  useUpdateEverythingStore.getState().setOpen(true);
  const view = await render(
    <AppAtomRegistryProvider>
      <UpdateEverythingDialog />
    </AppAtomRegistryProvider>,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Update everything" });
    await expect.element(dialog.getByText("Update manually")).toBeVisible();
    await dialog.getByRole("button", { name: "Update now" }).click();
    const message = dialog.getByText(error, { exact: true });
    await expect.element(message).toBeInTheDocument();
    expect(updateProvider).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      instanceId: "codex",
      expected: { installationId: "owner", accountVersion: "rev", latestVersion },
    });
    const row = message.element().closest("li")!;
    const [name, version, status] = [...row.children];
    expect(version?.textContent).toContain(latestVersion);
    const areas = [name!, version!, status!, message.element()].map((node) =>
      node.getBoundingClientRect(),
    );
    const bounds = row.getBoundingClientRect();
    for (const area of areas) {
      expect(area.left).toBeGreaterThanOrEqual(bounds.left - 1);
      expect(area.right).toBeLessThanOrEqual(bounds.right + 1);
    }
    expect(areas[3]!.top).toBeGreaterThanOrEqual(
      Math.max(...areas.slice(0, 3).map((area) => area.bottom)),
    );
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
    const close = dialog.getByRole("button", { name: "Close", exact: true }).first();
    await expect.element(close).toBeInViewport();
    await close.click();
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    useUpdateEverythingStore.getState().setOpen(false);
    appAtomRegistry.set(serverConfigAtom, previous);
    await page.viewport(viewport.width, viewport.height);
  }
});

const machine = (id: string, label: string, account: string, second = false) => {
  const row = makeTestServerProvider({
    instanceId: account,
    driver: "codex",
    displayName: "Engineering",
    version: "1.0.1",
    versionAdvisory: {
      currentVersion: "1.0.1",
      latestVersion: "1.0.3",
      canUpdate: true,
      installationId: "same-path",
      checkedAt: null,
      message: null,
      updateCommand: null,
      status: "behind_latest",
    },
  });
  return {
    environment: {
      environmentId: EnvironmentId.make(id),
      label,
      capabilities: { verifiedProviderUpdates: true, verifiedSharedProviderUpdates: true },
    },
    canManageProviders: true,
    providerAccountVersions: { [row.instanceId]: id + "-revision", b: "second" },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [
      row,
      ...(second
        ? [{ ...row, instanceId: ProviderInstanceId.make("b"), displayName: "Research" }]
        : []),
    ],
  } as unknown as ServerConfig;
};

it("keeps a shared review read-only on an older host even when opened from the second account", async () => {
  const previous = appAtomRegistry.get(serverConfigAtom);
  const host = machine("remote", "Office", "a", true);
  remotes.push({
    ...host,
    environment: {
      ...host.environment,
      capabilities: { repositoryIdentity: false, verifiedProviderUpdates: true },
    },
  });
  otherUpdate.mockReset();
  appAtomRegistry.set(serverConfigAtom, machine("local", "Studio", "a"));
  useUpdateEverythingStore
    .getState()
    .reviewProvider(host.environment.environmentId, host.providers[1]!.instanceId);
  const view = await render(
    <AppAtomRegistryProvider>
      <UpdateEverythingDialog />
    </AppAtomRegistryProvider>,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Review update" });
    await expect
      .element(dialog.getByText(/Office · 2 accounts · Engineering, Research/))
      .toBeVisible();
    await expect.element(dialog.getByText(/Update this machine’s Tabs server/)).toBeVisible();
    await expect.element(dialog.getByText(/Studio/)).not.toBeInTheDocument();
    await expect.element(dialog.getByRole("checkbox")).not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Update now" }))
      .not.toBeInTheDocument();
    expect(otherUpdate).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    useUpdateEverythingStore.getState().setOpen(false);
    remotes.length = 0;
    appAtomRegistry.set(serverConfigAtom, previous);
  }
});

it.each(["all", "single", "selected"])(
  "keeps duplicate account IDs on different hosts separate and shared installs together (%s)",
  async (mode) => {
    const previous = appAtomRegistry.get(serverConfigAtom);
    const primary = machine("local", "Studio", "a", true);
    const other = machine("remote", "Office", "a");
    // Like the server, reply with every account on the host.
    const confirmed = (host: ServerConfig) => ({
      providers: host.providers.map((provider) => ({
        ...provider,
        version: "1.0.3",
        updateState: { status: "succeeded" },
      })),
    });
    appAtomRegistry.set(serverConfigAtom, primary);
    remotes.push(other);
    updateProvider.mockReset().mockResolvedValue(confirmed(primary));
    otherUpdate.mockReset().mockResolvedValue(confirmed(other));
    if (mode === "single")
      useUpdateEverythingStore
        .getState()
        .reviewProvider(other.environment.environmentId, other.providers[0]!.instanceId);
    else useUpdateEverythingStore.getState().setOpen(true);
    const view = await render(
      <AppAtomRegistryProvider>
        <UpdateEverythingDialog />
      </AppAtomRegistryProvider>,
    );
    try {
      const dialog = page.getByRole("dialog");
      await expect.element(dialog.getByText(/Office · Codex/)).toBeVisible();
      if (mode === "single")
        await expect.element(dialog.getByText(/Studio/)).not.toBeInTheDocument();
      else
        await expect
          .element(dialog.getByText(/Studio · 2 accounts · Engineering, Research/))
          .toBeVisible();
      if (mode === "selected")
        await dialog.getByRole("checkbox", { name: "Update Codex on Studio" }).click();
      await dialog
        .getByRole("button", { name: mode === "all" ? "Update 2" : "Update now" })
        .click();
      await expect
        .element(
          dialog.getByText(mode === "all" ? "2 updates completed." : "One update completed."),
        )
        .toBeVisible();
      expect(updateProvider).toHaveBeenCalledTimes(mode === "all" ? 1 : 0);
      if (mode === "all") {
        expect(updateProvider).toHaveBeenCalledExactlyOnceWith({
          instanceId: "a",
          provider: "codex",
          expected: {
            installationId: "same-path",
            accountVersion: "local-revision",
            accountVersions: { a: "local-revision", b: "second" },
            latestVersion: "1.0.3",
          },
        });
      }
      expect(otherUpdate).toHaveBeenCalledExactlyOnceWith({
        instanceId: "a",
        provider: "codex",
        expected: {
          installationId: "same-path",
          accountVersion: "remote-revision",
          latestVersion: "1.0.3",
        },
      });
    } finally {
      await view.unmount();
      useUpdateEverythingStore.getState().setOpen(false);
      remotes.length = 0;
      appAtomRegistry.set(serverConfigAtom, previous);
    }
  },
);
