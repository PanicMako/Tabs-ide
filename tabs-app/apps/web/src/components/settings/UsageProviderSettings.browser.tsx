import "~/index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  PROVIDER_SECRET_REDACTED,
  type ServerConfig,
  type ServerSettingsPatch,
  UsageLimitSourceId,
} from "@tabs/contracts";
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
import { ResetCredits } from "../usage/UsageLimits";
import { ProviderUsageConnections } from "./UsageProviderSettings";
import { searchSettings } from "./settingsSearch";
import { sourceIdFromUrl } from "./usageSourceSetup";

const mock = vi.hoisted(() => ({
  write: vi.fn(),
  read: vi.fn(),
  publish: vi.fn(),
  current: vi.fn(),
  consume: vi.fn(),
  primary: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", async (original) => {
  const registry = await original<typeof import("~/connection/environmentApiRegistry")>();
  const remote = {
    server: { consumeResetCredit: mock.consume, providerSetup: () => ({ current: mock.current }) },
  };
  return {
    ...registry,
    connectedEnvironmentApi: (id: string) =>
      id === "hidden"
        ? null
        : id === "office"
          ? remote
          : { server: { consumeResetCredit: mock.primary } },
    applyRemoteSettingsFields: mock.publish,
  };
});
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => {
    const id = config.environment.environmentId;
    return {
      id,
      primary: id === "home",
      read: mock.read,
      current: mock.current,
      server: () => ({ updateSettings: (patch: ServerSettingsPatch) => mock.write(id, patch) }),
    };
  },
}));

const id = UsageLimitSourceId.make("studio");
const hub = {
  kind: "cliproxy" as const,
  url: "https://hub.test/team",
  managementKey: PROVIDER_SECRET_REDACTED,
  enabled: true,
  label: "Studio",
};
const host = (name: string, saved = false, manage = true) =>
  ({
    environment: {
      environmentId: EnvironmentId.make(name),
      label: name,
      capabilities: { httpUsageLimitSources: true },
    },
    canManageProviders: manage,
    providers: [],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      usageLimitSources: saved ? { [id]: hub } : {},
      secretProviders: { team: { kind: "one_password", label: "Team vault", config: {} } },
    },
    usageLimitSources: saved
      ? [
          {
            id,
            kind: "cliproxy",
            label: "Studio",
            accounts: [],
            error: "Check the management key.",
          },
        ]
      : [],
  }) as unknown as ServerConfig;
const button = (name: string) => page.getByRole("button", { name, exact: true });
const field = (name: string) => page.getByLabelText(name, { exact: true });
async function mount(config: ServerConfig, remote = false) {
  resetAppAtomRegistryForTests();
  appAtomRegistry.set(serverConfigAtom, remote ? host("home") : config);
  if (remote)
    appAtomRegistry.set(
      remoteEnvironmentConfigsAtom,
      new Map([
        ["office", config],
        ["hidden", host("hidden")],
      ]),
    );
  mock.current.mockReturnValue(true);
  mock.read.mockResolvedValue(config);
  const result = await render(
    <AppAtomRegistryProvider>
      <div style={{ width: 330 }}>
        <ProviderUsageConnections />
      </div>
    </AppAtomRegistryProvider>,
  );
  if (remote) {
    await field("Quota machine").click();
    expect(page.getByRole("option", { name: "hidden" }).query()).toBeNull();
    await page.getByRole("option", { name: "office", exact: true }).click();
  }
  return result;
}
afterEach(() => {
  resetAppAtomRegistryForTests();
  vi.resetAllMocks();
});

it("finds quota connections by name, common spacing and credential terms", () => {
  for (const term of ["CLI proxy", "EasyCLIProxyAPI", "management key", "add hub", "http quota"]) {
    expect(searchSettings(term, (s) => s, true).map((v) => v.entry.id)).toContain(
      "usage-providers",
    );
  }
});
it("preserves saved IDs and permits distinct paths, ports and protocols on a shared host", () => {
  const sources = {
    [id]: hub,
    [UsageLimitSourceId.make("cliproxy-hub.test")]: { ...hub, url: "https://hub.test/b" },
  };
  expect(sourceIdFromUrl("https://hub.test/team", sources, "cliproxy")).toBe(id);
  expect(sourceIdFromUrl("https://hub.test/other", sources, "cliproxy")).toBe(
    "cliproxy-hub.test-2",
  );
  expect(sourceIdFromUrl("https://hub.test/team", sources, "http")).toBe("http-hub.test");
  expect(sourceIdFromUrl("http://hub.test:8317", sources, "cliproxy")).toBe(
    "cliproxy-hub.test-8317",
  );
});

it("normalizes a management panel on the selected host, waits for confirmation and publishes only redacted values", async () => {
  const config = host("office");
  const view = await mount(config, true);
  try {
    const section = document.querySelector<HTMLElement>('[data-setting-id="usage-providers"]')!;
    expect(section.scrollWidth).toBeLessThanOrEqual(330);
    await button("Connect CLIProxyAPI").click();
    await button("Use local address").click();
    await expect.element(field("Hub URL")).toHaveValue("http://127.0.0.1:8317");
    await field("Hub URL").fill("https://hub.test/team/management.html#/quota");
    await expect.element(button("Connect")).toBeDisabled();
    await expect.element(field("Management key")).toHaveAttribute("type", "password");
    await field("Management key").fill("fixture-key");
    let resolve!: (response: unknown) => void;
    mock.write.mockReturnValue(
      new Promise((ok) => {
        resolve = ok;
      }),
    );
    await field("Label (optional)").fill("Studio");
    await userEvent.keyboard("{Enter}");
    const key = UsageLimitSourceId.make("cliproxy-hub.test");
    await expect
      .poll(() => mock.write.mock.calls)
      .toEqual([
        ["office", { usageLimitSources: { [key]: { ...hub, managementKey: "fixture-key" } } }],
      ]);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(mock.publish).not.toHaveBeenCalled();
    expect(JSON.stringify(appAtomRegistry.get(serverConfigAtom))).not.toContain("fixture-key");
    resolve({ ...config.settings, usageLimitSources: { [key]: hub } });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(mock.publish).toHaveBeenCalledExactlyOnceWith("office", config.settings, {
      usageLimitSources: { [key]: hub },
    });
  } finally {
    await view.unmount();
  }
});

it("prevents overwriting duplicates and drops a draft when its machine is hidden", async () => {
  const config = host("office", true);
  const view = await mount(config, true);
  try {
    await expect.element(page.getByText("Check the management key.")).toBeVisible();
    await button("Connect CLIProxyAPI").click();
    await field("Hub URL").fill(hub.url + "/v0/management");
    await field("Management key").fill("temporary");
    await expect.element(page.getByText(/Already connected/)).toBeVisible();
    await expect.element(button("Connect")).toBeDisabled();
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
    await expect.element(page.getByText("Machine unavailable")).toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(mock.write).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("blocks userinfo and token URLs, submits a vault reference and keeps the dialog on a failed save", async () => {
  const view = await mount(host("home"));
  try {
    await button("Add HTTP source").click();
    for (const url of [
      "https://someone:key@host/q",
      "https://host/q?api_key=private",
      "file:///q",
    ]) {
      await field("Endpoint URL").fill(url);
      await expect.element(button("Add source")).toBeDisabled();
    }
    await field("Endpoint URL").fill("https://host/q?team=ops#tab");
    await expect.element(button("Add source")).toBeEnabled();
    await field("Bearer token (optional) source").click();
    await page.getByRole("option", { name: "Team vault" }).click();
    await expect.element(button("Add source")).toBeDisabled();
    await field("Bearer token (optional) reference").fill("op://ops/plan/token");
    mock.write.mockRejectedValue(new Error("private-response"));
    await button("Add source").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(/confirm the save/);
    expect(document.body.innerText).not.toContain("private-response");
    expect(mock.write).toHaveBeenCalledExactlyOnceWith("home", {
      usageLimitSources: {
        "http-host": {
          kind: "http",
          url: "https://host/q?team=ops",
          managementKey: { provider: "team", reference: "op://ops/plan/token" },
          enabled: true,
        },
      },
    });
  } finally {
    await view.unmount();
  }
});

it("retains a saved key on edits, pauses and removes only the requested source", async () => {
  const config = host("home", true);
  const view = await mount(config);
  try {
    await button("Edit Studio").click();
    await expect.element(field("Hub URL")).toHaveAttribute("readonly");
    expect(document.body.innerText).not.toContain(PROVIDER_SECRET_REDACTED);
    mock.write.mockResolvedValueOnce({
      ...config.settings,
      usageLimitSources: { [id]: { ...hub, label: "Orchard" } },
    });
    await field("Label (optional)").fill("Orchard");
    await button("Save changes").click();
    await expect.element(button("Edit Orchard")).toBeVisible();
    const current = appAtomRegistry.get(serverConfigAtom)!;
    mock.read.mockResolvedValueOnce(current);
    mock.write.mockResolvedValueOnce({
      ...current.settings,
      usageLimitSources: { [id]: { ...hub, label: "Orchard", enabled: false } },
    });
    await field("Enable Orchard").click();
    await expect.element(page.getByText("Paused")).toBeVisible();
    mock.read.mockResolvedValueOnce(appAtomRegistry.get(serverConfigAtom));
    mock.write.mockResolvedValueOnce({ ...config.settings, usageLimitSources: {} });
    await button("Remove Orchard").click();
    expect(mock.write).toHaveBeenCalledTimes(2);
    await button("Remove connection").click();
    await expect.element(button("Edit Orchard")).not.toBeInTheDocument();
    expect(mock.write).toHaveBeenLastCalledWith("home", { usageLimitSources: { studio: null } });
  } finally {
    await view.unmount();
  }
});

it("blocks stale edits and hides read-only actions", async () => {
  const view = await mount(host("home", true));
  try {
    await button("Edit Studio").click();
    await field("Label (optional)").fill("Orchard");
    mock.read.mockResolvedValueOnce(host("home", false));
    await button("Save changes").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(mock.write).not.toHaveBeenCalled();
    appAtomRegistry.set(serverConfigAtom, host("home", true, false));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(button("Connect CLIProxyAPI")).not.toBeInTheDocument();
    await expect.element(button("Remove Studio")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("confirms a reset on its original verified connection only", async () => {
  const credit = { sourceId: id, accountId: "a", creditId: "b" };
  mock.current.mockReturnValue(true);
  mock.consume.mockResolvedValue({ outcome: "reset" });
  const view = await render(
    <ResetCredits
      environmentId={EnvironmentId.make("office")}
      input={credit}
      credits={{ availableCount: 1 }}
      now={0}
    />,
  );
  try {
    await button("Use reset").click();
    mock.current.mockReturnValue(false);
    await button("Use credit").click();
    expect(mock.consume).not.toHaveBeenCalled();
    mock.current.mockReturnValue(true);
    await button("Use reset").click();
    await button("Use credit").click();
    await expect.poll(() => mock.consume.mock.calls).toEqual([[credit]]);
    expect(mock.primary).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("never publishes or repeats a credential returned by a misconfigured server", async () => {
  const config = host("office");
  const view = await mount(config, true);
  try {
    await button("Connect CLIProxyAPI").click();
    await field("Hub URL").fill(hub.url);
    await field("Management key").fill("fixture-credential");
    mock.write.mockResolvedValue({
      ...config.settings,
      usageLimitSources: {
        "cliproxy-hub.test": {
          kind: hub.kind,
          url: hub.url,
          enabled: true,
          managementKey: "fixture-credential",
        },
      },
    });
    await button("Connect").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(mock.publish).not.toHaveBeenCalled();
    expect(document.body.innerText).not.toContain("fixture-credential");
    expect(mock.write).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it("keeps older, locked and disconnected machines from accepting a key", async () => {
  const config = host("home");
  const view = await mount(config);
  try {
    await button("Connect CLIProxyAPI").click();
    await field("Hub URL").fill(hub.url);
    await field("Management key").fill("fixture-credential");
    mock.current.mockReturnValue(false);
    await button("Connect").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(mock.write).not.toHaveBeenCalled();
    await button("Cancel").click();
    appAtomRegistry.set(serverConfigAtom, {
      ...config,
      environment: { ...config.environment, capabilities: { repositoryIdentity: false } },
    });
    await expect.element(page.getByText(/Update Tabs on this machine/)).toBeVisible();
    await expect.element(button("Connect CLIProxyAPI")).not.toBeInTheDocument();
    appAtomRegistry.set(serverConfigAtom, {
      ...config,
      managedPolicy: { organization: "Orchard", lockedSettings: ["usageLimitSources"] },
    } as ServerConfig);
    await expect.element(button("Add HTTP source")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
