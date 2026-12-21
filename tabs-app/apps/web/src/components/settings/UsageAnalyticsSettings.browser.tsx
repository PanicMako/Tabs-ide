import "../../index.css";

import {
  DEFAULT_SERVER_SETTINGS,
  type ServerConfig,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { resetSettingsStateForTesting } from "../../hooks/useSettings";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "../../state/atomRegistry";
import { clientSettingsAtom } from "../../state/settings";
import { searchSettings } from "./settingsSearch";
import { UsageAnalyticsSettings } from "./UsageAnalyticsSettings";

type PrivacyConfig = Pick<ServerConfig, "settings" | "managedPolicy">;

const server = {
  getConfig: vi.fn<() => Promise<PrivacyConfig>>(),
  updateSettings: vi.fn<(patch: ServerSettingsPatch) => Promise<void>>(),
};
vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({ server }),
}));

function config(enabled: boolean, telemetry?: boolean): PrivacyConfig {
  return {
    settings: { ...DEFAULT_SERVER_SETTINGS, enableUsageAnalytics: enabled },
    ...(telemetry === undefined
      ? {}
      : {
          managedPolicy: { organization: "Orchard IT", lockedSettings: [], limits: { telemetry } },
        }),
  };
}

const toggle = () => page.getByRole("switch", { name: "Share basic usage analytics" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function mount() {
  return render(
    <AppAtomRegistryProvider>
      <UsageAnalyticsSettings />
    </AppAtomRegistryProvider>,
  );
}

beforeEach(() => {
  resetAppAtomRegistryForTests();
  server.getConfig.mockReset().mockResolvedValue(config(true));
  server.updateSettings.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  resetSettingsStateForTesting();
});

it("waits for the server's saved preference and policy before allowing changes", async () => {
  const loading = deferred<PrivacyConfig>();
  server.getConfig.mockReturnValueOnce(loading.promise);
  const view = await mount();
  await expect.element(toggle()).toBeDisabled();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  loading.resolve(config(true));
  await expect.element(toggle()).toBeEnabled();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  expect(server.updateSettings).not.toHaveBeenCalled();
  await view.unmount();
});

it("saves only to the workspace server and disables the switch while saving", async () => {
  const request = deferred<void>();
  server.updateSettings.mockReturnValueOnce(request.promise);
  const view = await mount();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  await expect.element(toggle()).toHaveAccessibleDescription(/random installation ID/);
  await toggle().click();
  await expect.element(toggle()).toBeDisabled();
  await expect.element(toggle()).toHaveAttribute("aria-busy", "true");
  expect(server.updateSettings).toHaveBeenCalledExactlyOnceWith({ enableUsageAnalytics: false });
  server.getConfig.mockResolvedValue(config(false));
  request.resolve();
  await expect.element(page.getByRole("status")).toHaveTextContent("Analytics preference saved.");
  await expect.element(toggle()).toBeEnabled();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  expect(server.getConfig).toHaveBeenCalledTimes(2);
  expect(appAtomRegistry.get(clientSettingsAtom)).not.toHaveProperty("enableUsageAnalytics");
  await view.unmount();
});

it("restores the saved preference on failure and lets the user retry without exposing the error", async () => {
  server.updateSettings.mockRejectedValueOnce(new Error("private-server.invalid"));
  const view = await mount();
  await expect.element(toggle()).toBeEnabled();
  await toggle().click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not save");
  expect(document.body.textContent).not.toContain("private-server.invalid");
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  server.getConfig.mockResolvedValue(config(false));
  await toggle().click();
  await expect.element(page.getByRole("status")).toHaveTextContent("Analytics preference saved.");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await view.unmount();
});

it("shows a managed opt-out even when the saved preference is on", async () => {
  server.getConfig.mockResolvedValue(config(true, false));
  const view = await mount();
  await expect.element(page.getByText("Managed by Orchard IT.")).toBeVisible();
  await expect.element(toggle()).toBeDisabled();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await expect.element(toggle()).toHaveAccessibleDescription(/organization/);
  expect(server.updateSettings).not.toHaveBeenCalled();
  await view.unmount();
});

it("leaves a saved opt-out editable when policy permits analytics", async () => {
  server.getConfig.mockResolvedValue(config(false, true));
  const view = await mount();
  await expect.element(toggle()).toBeEnabled();
  await expect.element(toggle()).toHaveAttribute("aria-checked", "false");
  await expect.element(page.getByText("Managed by Orchard IT.")).not.toBeInTheDocument();
  expect(server.updateSettings).not.toHaveBeenCalled();
  server.getConfig.mockResolvedValue(config(true, true));
  await userEvent.keyboard("{Tab}");
  await expect.element(toggle()).toHaveFocus();
  await userEvent.keyboard(" ");
  await expect.element(page.getByRole("status")).toHaveTextContent("Analytics preference saved.");
  expect(server.updateSettings).toHaveBeenCalledExactlyOnceWith({ enableUsageAnalytics: true });
  await expect.element(toggle()).toHaveAttribute("aria-checked", "true");
  await view.unmount();
});

it.each([false, true])("finds the privacy control in settings search (desktop %s)", (desktop) => {
  const match = searchSettings("privacy telemetry opt out", (value) => value, desktop)[0]?.entry;
  expect(match).toMatchObject({ section: "general", id: "usage-analytics" });
});
