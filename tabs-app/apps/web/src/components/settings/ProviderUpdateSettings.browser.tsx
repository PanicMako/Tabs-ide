import "~/index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "~/state/atomRegistry";
import { serverConfigAtom } from "~/state/settings";
import { ProviderUpdateSettings } from "./ProviderUpdateSettings";

const mock = vi.hoisted(() => ({
  home: vi.fn(),
  office: vi.fn(),
  read: vi.fn(),
  current: vi.fn(),
}));
vi.mock("~/nativeApi", async (original) => ({
  ...(await original<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({
    server: { getConfig: async () => appAtomRegistry.get(serverConfigAtom) },
  }),
}));
vi.mock("~/connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("~/connection/environmentApiRegistry")>()),
  connectedEnvironmentApi: (id: string) => (id === "office" ? {} : null),
}));
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => {
    const id = config.environment.environmentId;
    return {
      id,
      primary: id === "home",
      read: () => mock.read(config),
      current: mock.current,
      server: () => ({ updateSettings: id === "office" ? mock.office : mock.home }),
    };
  },
}));
const host = (id = "home", supported = true, manage = true) =>
  ({
    environment: {
      environmentId: EnvironmentId.make(id),
      label: id,
      capabilities: { autoUpdateProviders: supported },
    },
    canManageProviders: manage,
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
  }) as unknown as ServerConfig;
const remote = (machine: ServerConfig | null) =>
  appAtomRegistry.set(
    remoteEnvironmentConfigsAtom,
    new Map(
      machine
        ? [
            ["office", machine],
            ["restricted", host("restricted")],
          ]
        : [],
    ),
  );
const toggle = (name = "Automatically update providers") => page.getByRole("switch", { name });
async function mount(config: ServerConfig = host()) {
  appAtomRegistry.set(serverConfigAtom, config);
  mock.read.mockImplementation(async (c) => c);
  mock.current.mockReturnValue(true);
  for (const call of [mock.home, mock.office])
    call.mockImplementation(async (patch) => ({ ...DEFAULT_SERVER_SETTINGS, ...patch }));
  return render(
    <AppAtomRegistryProvider>
      <ProviderUpdateSettings />
    </AppAtomRegistryProvider>,
  );
}
afterEach(() => {
  vi.resetAllMocks();
  resetAppAtomRegistryForTests();
});
it("keeps automatic updates off by default and lets a paused opt-in be switched off", async () => {
  const view = await mount();
  try {
    await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
    await toggle().click();
    await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
    await toggle("Check for provider updates").click();
    await expect.element(page.getByText(/paused while checks/)).toBeVisible();
    await toggle().click();
    await expect.element(toggle()).toBeDisabled();
    expect(mock.home.mock.calls).toEqual([
      [{ autoUpdateProviders: true }],
      [{ enableProviderUpdateChecks: false }],
      [{ autoUpdateProviders: false }],
    ]);
  } finally {
    await view.unmount();
  }
});
it("hides unsupported automation and respects read-only sessions", async () => {
  const view = await mount(host("home", false, false));
  try {
    await expect.element(toggle("Check for provider updates")).toBeDisabled();
    expect(toggle().query()).toBeNull();
    appAtomRegistry.set(serverConfigAtom, host("home", true, false));
    await expect.element(toggle()).toBeDisabled();
  } finally {
    await view.unmount();
  }
});
it("confines changes to the selected machine and keeps the disconnected selection", async () => {
  remote(host("office"));
  const view = await mount();
  try {
    await page.getByLabelText("Provider update machine").click();
    expect(page.getByRole("option", { name: "restricted" }).query()).toBeNull();
    await page.getByRole("option", { name: "office" }).click();
    await toggle().click();
    await vi.waitFor(() => expect(mock.office).toHaveBeenCalledWith({ autoUpdateProviders: true }));
    remote(null);
    await expect.element(page.getByText("Machine unavailable")).toBeVisible();
    expect(toggle().query()).toBeNull();
    expect(mock.home).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
it("rejects a replacement connection or revoked permission before sending a patch", async () => {
  const view = await mount();
  try {
    mock.current.mockReturnValueOnce(false);
    await toggle().click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    mock.read.mockResolvedValueOnce(host("home", true, false));
    await toggle().click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(mock.home).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
