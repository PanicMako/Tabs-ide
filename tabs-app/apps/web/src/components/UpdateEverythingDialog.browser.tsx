import "../index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { serverConfigAtom } from "../state/settings";
import { makeTestServerProvider } from "../test/serverProviderFixture";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import { useUpdateEverythingStore } from "./updateEverythingStore";

const { updateProvider } = vi.hoisted(() => ({ updateProvider: vi.fn() }));
vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentApi: async () => ({ server: { updateProvider } }),
}));

it("says everything is up to date when nothing needs updating", async () => {
  useUpdateEverythingStore.setState({ open: true });
  const view = await render(<UpdateEverythingDialog />);
  try {
    await expect.element(page.getByText("Everything is up to date")).toBeVisible();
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
  const error = `Update failed for ${"unbrokenPath".repeat(35)}logs`;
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
    environment: {
      environmentId: EnvironmentId.make("update-dialog-test"),
      label: "Update dialog test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "2.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: { repositoryIdentity: false },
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
        versionAdvisory: advisory,
      }),
    ],
  });
  updateProvider.mockReset().mockRejectedValue(new Error(error));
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
