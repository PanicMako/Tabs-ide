import "~/index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "~/state/atomRegistry";
import { serverConfigAtom } from "~/state/settings";
import { useUpdateEverythingStore } from "../updateEverythingStore";
import { AboutSettings } from "./AboutSettings";

const mock = vi.hoisted(() => ({ read: vi.fn(), refresh: vi.fn() }));
vi.mock("../../env", () => ({ isElectron: false }));
vi.mock("~/nativeApi", async (original) => ({
  ...(await original<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({
    server: { getConfig: async () => appAtomRegistry.get(serverConfigAtom) },
  }),
}));
vi.mock("~/connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("~/connection/environmentApiRegistry")>()),
  connectedEnvironmentApi: (id: string) => (id === "hidden" ? null : {}),
}));
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => {
    const id = config.environment.environmentId;
    return {
      id,
      current: () => true,
      read: () => mock.read(config),
      server: () => ({ refreshProviders: (input: unknown) => mock.refresh(id, input) }),
    };
  },
}));

const host = (id: string, checks = true, manage = true) =>
  ({
    environment: {
      environmentId: EnvironmentId.make(id),
      label: id,
      capabilities: { providerUpdateChecks: true },
    },
    canManageProviders: manage,
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: checks },
    providers: [],
  }) as unknown as ServerConfig;
const remote = (...machines: ServerConfig[]) =>
  appAtomRegistry.set(
    remoteEnvironmentConfigsAtom,
    new Map(machines.map((m) => [m.environment.environmentId, m])),
  );
const check = () => page.getByRole("button", { name: "Check providers now" });
const review = () => page.getByRole("button", { name: "Review updates" });
async function mount(primary = host("home")) {
  appAtomRegistry.set(serverConfigAtom, primary);
  mock.read.mockImplementation(async (config) => config);
  return render(
    <AppAtomRegistryProvider>
      <AboutSettings />
    </AppAtomRegistryProvider>,
  );
}

afterEach(() => {
  useUpdateEverythingStore.getState().setOpen(false);
  vi.resetAllMocks();
  resetAppAtomRegistryForTests();
});

it("checks authorized machines independently and offers a separate review without installing", async () => {
  remote(
    host("home"),
    host("office"),
    host("paused", false),
    host("guest", true, false),
    host("hidden"),
  );
  let finish!: () => void;
  mock.refresh.mockImplementation(async (id) => {
    if (id === "office") throw new Error("Private package manager error");
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      providers: [{ installed: true, enabled: true, versionAdvisory: { status: "behind_latest" } }],
    };
  });
  const view = await mount();
  try {
    await expect.element(check()).toBeEnabled();
    (check().element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}{Enter}");
    await expect.element(page.getByRole("button", { name: "Checking providers…" })).toBeDisabled();
    await expect.element(page.getByText(/Couldn’t check providers/)).toBeVisible();
    expect(mock.read).toHaveBeenCalledTimes(2);
    expect(mock.refresh.mock.calls).toEqual([
      ["home", { checkForUpdates: true }],
      ["office", { checkForUpdates: true }],
    ]);
    expect(document.body.textContent).not.toContain("Private package manager error");
    expect(document.body.textContent).not.toContain("hidden");
    await expect.element(page.getByText(/Read-only access/)).toBeVisible();
    await expect.element(page.getByText(/Provider update checks are off/)).toBeVisible();
    finish();
    await expect.element(check()).toBeEnabled();
    await expect.element(page.getByText(/Provider updates available/)).toBeVisible();
    remote(host("office"), host("paused"));
    await expect.element(page.getByText(/Provider update checks are off/)).not.toBeInTheDocument();
    await expect.element(page.getByText(/Provider updates available/)).toBeVisible();
    expect(useUpdateEverythingStore.getState().open).toBe(false);
    await review().click();
    expect(useUpdateEverythingStore.getState().open).toBe(true);
    expect(mock.refresh).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
});

it("removes profile-hidden machine results even when a check finishes late", async () => {
  remote(host("office"));
  let finish!: () => void;
  mock.refresh.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { providers: [] };
  });
  const view = await mount(host("home", false));
  try {
    await check().click();
    await expect.element(page.getByText("office", { exact: true })).toBeVisible();
    remote();
    await expect.element(page.getByText("office", { exact: true })).not.toBeInTheDocument();
    finish();
    await expect.element(check()).toBeDisabled();
    await expect.element(page.getByText(/Provider update checks are off/)).toBeVisible();
    expect(document.body.textContent).not.toContain("office");
    expect(mock.refresh.mock.calls).toEqual([["office", { checkForUpdates: true }]]);
    await expect.element(review()).toBeEnabled();
    remote(host("office"));
    await expect.element(check()).toBeEnabled();
    expect(page.getByText(/No enabled providers installed/).query()).toBeNull();
    expect(mock.refresh).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});
