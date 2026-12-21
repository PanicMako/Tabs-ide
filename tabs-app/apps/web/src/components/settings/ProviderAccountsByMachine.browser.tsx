import "~/index.css";
import { DEFAULT_SERVER_SETTINGS, EnvironmentId, type ServerConfig } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { ProviderAccountsByMachine } from "./ProviderAccountsByMachine";

const mock = vi.hoisted(() => ({
  remote: vi.fn(),
  primary: vi.fn(),
  read: vi.fn(),
  apply: vi.fn(),
  current: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", async (original) => {
  const registry = await original<typeof import("~/connection/environmentApiRegistry")>();
  return {
    ...registry,
    connectedEnvironmentApi: (id: string) => (id === "office" ? {} : null),
    applyRemoteSettingsFields: mock.apply,
  };
});
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => {
    const id = config.environment.environmentId;
    return {
      id,
      primary: id === "primary",
      read: mock.read,
      current: mock.current,
      server: () => ({ mutateProviderInstance: id === "office" ? mock.remote : mock.primary }),
    };
  },
}));
const account = (machine: string, label: string, editable = true) =>
  ({
    environment: { environmentId: EnvironmentId.make(machine), label },
    canManageProviders: editable,
    providers: [],
    providerAccountVersions: { same: "rev" },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        same: {
          driver: "codex",
          enabled: true,
          displayName: label + " account",
          config: { shadowHomePath: "/work" },
        },
      },
    },
  }) as unknown as ServerConfig;
const primary = account("primary", "Local");
const button = (name: string) => page.getByRole("button", { name, exact: true });
const machine = () => page.getByLabelText("Provider machine");
const remotes = (config: ServerConfig | null) =>
  appAtomRegistry.set(
    remoteEnvironmentConfigsAtom,
    new Map(
      config
        ? [
            ["office", config],
            ["denied", account("denied", "Restricted")],
          ]
        : [],
    ),
  );
async function mount(config: ServerConfig) {
  remotes(config);
  mock.current.mockReturnValue(true);
  mock.read.mockResolvedValue(config);
  const view = await render(
    <AppAtomRegistryProvider>
      <ProviderAccountsByMachine
        serverConfig={primary}
        instances={primary.settings.providerInstances}
        serverProviders={[]}
      />
    </AppAtomRegistryProvider>,
  );
  await machine().click();
  expect(page.getByRole("option", { name: "Restricted" }).query()).toBeNull();
  await page.getByRole("option", { name: "Office", exact: true }).click();
  return view;
}
afterEach(() => {
  remotes(null);
  vi.resetAllMocks();
});

it("edits a same-ID remote account without a primary write or a silent fallback", async () => {
  const remote = account("office", "Office");
  const view = await mount(remote);
  try {
    await expect.element(button("Edit Local account")).not.toBeInTheDocument();
    await button("Edit Office account").click();
    await page.getByLabelText("Account name").fill("Studio");
    await button("Save changes").click();
    await expect.poll(() => mock.apply.mock.calls.length).toBe(1);
    expect(mock.remote).toHaveBeenCalledExactlyOnceWith({
      operation: "edit",
      driver: "codex",
      instanceId: "same",
      version: "rev",
      target: "instance",
      changes: { displayName: "Studio" },
    });
    expect(mock.apply.mock.calls[0]?.[0]).toBe("office");
    expect(mock.primary).not.toHaveBeenCalled();
    await button("Edit Office account").click();
    await page.getByLabelText("Account name").fill("Lost");
    mock.current.mockReturnValue(false);
    remotes(null);
    await expect.element(page.getByText("Machine unavailable")).toBeVisible();
    await expect.element(button("Edit Local account")).not.toBeInTheDocument();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(mock.remote).toHaveBeenCalledTimes(1);
    expect(mock.primary).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
it("shows read-only accounts without setup, removal or enable access", async () => {
  const view = await mount(account("office", "Office", false));
  try {
    for (const name of ["Add provider", "Edit Office account", "Remove Office account"])
      await expect.element(button(name)).toBeDisabled();
    await expect.element(page.getByLabelText("Enable Office account")).toBeDisabled();
    expect(mock.read).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
