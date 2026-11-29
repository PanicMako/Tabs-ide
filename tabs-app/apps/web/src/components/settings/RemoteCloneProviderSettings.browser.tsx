import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "@tabs/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { RemoteCloneProviderSettings } from "./RemoteCloneProviderSettings";

const apiFor = vi.hoisted(() => vi.fn());
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const registry = await importOriginal<typeof import("~/connection/environmentApiRegistry")>();
  return {
    ...registry,
    connectedEnvironmentApi: apiFor,
    applyRemoteSettingsFields: (
      id: string,
      expected: ServerConfig["settings"],
      fields: Partial<ServerConfig["settings"]>,
    ) => {
      appAtomRegistry.update(registry.remoteEnvironmentConfigsAtom, (current) => {
        const config = current.get(id);
        if (config?.settings !== expected) return current;
        return new Map(current).set(id, { ...config, settings: { ...expected, ...fields } });
      });
    },
  };
});

function addEnvironment(id: string, label: string, supported: boolean, offerGitHub = true) {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    offeredSourceControlProviders: { github: offerGitHub },
  };
  const config = {
    environment: {
      environmentId: id,
      label,
      capabilities: { offeredSourceControlProviders: supported },
    },
    settings,
  } as unknown as ServerConfig;
  appAtomRegistry.update(remoteEnvironmentConfigsAtom, (current) =>
    new Map(current).set(id, config),
  );
  return settings;
}

afterEach(() => {
  apiFor.mockReset();
  appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
});

it("hides clone preferences if only an older server is connected", async () => {
  addEnvironment("older", "Older server", false);
  const view = await render(
    <AppAtomRegistryProvider>
      <RemoteCloneProviderSettings />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("updates the selected remote server and preserves the other server's offer settings", async () => {
  addEnvironment("first", "Build machine", true, false);
  const settings = addEnvironment("second", "Review machine", true);
  const updateSettings = vi.fn(async () => ({
    ...settings,
    offeredSourceControlProviders: { github: false },
  }));
  apiFor.mockReturnValue({ server: { updateSettings } });
  const view = await render(
    <AppAtomRegistryProvider>
      <RemoteCloneProviderSettings />
    </AppAtomRegistryProvider>,
  );
  try {
    const environment = page.getByRole("combobox", { name: "Project picker environment" });
    const github = page.getByRole("switch", { name: "Offer GitHub in the project picker" });
    await expect.element(github).not.toBeChecked();
    await environment.click();
    await page.getByRole("option", { name: "Review machine" }).click();
    await expect.element(github).toBeChecked();
    (github.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.poll(() => apiFor.mock.calls).toEqual([["second"]]);
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      offeredSourceControlProviders: { github: false },
    });
    await expect.element(github).not.toBeChecked();
    expect(appAtomRegistry.get(remoteEnvironmentConfigsAtom).get("first")?.settings).toMatchObject({
      offeredSourceControlProviders: { github: false },
    });
  } finally {
    await view.unmount();
  }
});

it("renders newly supported source hosts off by default and lets the user enable them per remote environment", async () => {
  const settings = addEnvironment("first", "Forge machine", true);
  const updateSettings = vi.fn(
    async (patch: { offeredSourceControlProviders?: Record<string, boolean> }) => ({
      ...settings,
      offeredSourceControlProviders: patch.offeredSourceControlProviders,
    }),
  );
  apiFor.mockReturnValue({ server: { updateSettings } });
  const view = await render(
    <AppAtomRegistryProvider>
      <RemoteCloneProviderSettings />
    </AppAtomRegistryProvider>,
  );
  try {
    const forgejo = page.getByRole("switch", {
      name: "Offer Forgejo / Gitea in the project picker",
    });
    const gitcafe = page.getByRole("switch", { name: "Offer GitCafe in the project picker" });
    const origin = page.getByRole("switch", { name: "Offer Cursor Origin in the project picker" });
    const tanstack = page.getByRole("switch", {
      name: "Offer TanStack Source in the project picker",
    });
    await expect.element(forgejo).not.toBeChecked();
    await expect.element(gitcafe).not.toBeChecked();
    await expect.element(origin).not.toBeChecked();
    await expect.element(tanstack).not.toBeChecked();

    (forgejo.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.poll(() => apiFor.mock.calls).toEqual([["first"]]);
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      offeredSourceControlProviders: { forgejo: true },
    });
    await expect.element(forgejo).toBeChecked();
  } finally {
    await view.unmount();
  }
});
