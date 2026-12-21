import "../../index.css";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  AppAtomRegistryProvider,
  appAtomRegistry,
  resetAppAtomRegistryForTests,
} from "../../state/atomRegistry";
import { UsagePriceOverrides } from "./UsagePriceOverrides";

import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ServerConfig,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { applyServerSettingsPatch } from "@tabs/shared/serverSettings";
import { serverConfigAtom } from "../../state/settings";
import { remoteEnvironmentConfigsAtom } from "../../connection/environmentApiRegistry";

const { save, remote, current, read } = vi.hoisted(() => ({
  save: vi.fn(),
  remote: vi.fn(),
  current: vi.fn(),
  read: vi.fn(),
}));
vi.mock("../../nativeApi", async (orig) => ({
  ...(await orig<typeof import("../../nativeApi")>()),
  ensureNativeApi: () => ({
    server: { getConfig: async () => appAtomRegistry.get(serverConfigAtom) },
  }),
}));
vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  connectedEnvironmentApi: () => ({}),
}));
vi.mock("../settings/providerSetupConnection", () => ({
  bindProviderSetup: (config: ServerConfig) => {
    const primary = config.environment.environmentId === "home";
    return {
      primary,
      current,
      read: () => read(config),
      server: () => ({
        updateSettings: async (patch: ServerSettingsPatch) => {
          const response = await (primary ? save : remote)(patch);
          if (response === false) throw new Error("rejected");
          return applyServerSettingsPatch(config.settings, patch);
        },
      }),
    };
  },
}));

function machine(id: string, patch: ServerSettingsPatch = {}, write = true) {
  return {
    environment: {
      environmentId: EnvironmentId.make(id),
      label: id,
      capabilities: { usagePriceOverrides: true, usageModelAliases: true },
    },
    canManageProviders: write,
    settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, patch),
  } as unknown as ServerConfig;
}

beforeEach(() => {
  current.mockReturnValue(true);
  read.mockImplementation(async (config: ServerConfig) => config);
  appAtomRegistry.set(serverConfigAtom, machine("home"));
});
afterEach(() => {
  resetAppAtomRegistryForTests();
  save.mockReset();
  remote.mockReset();
  current.mockReset();
  read.mockReset();
});

it("opens with the chosen model and awaits persistence before reporting success", async () => {
  let resolve: (saved: boolean) => void = () => {};
  save.mockImplementationOnce(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const onSaved = vi.fn();
  const view = await render(
    <AppAtomRegistryProvider>
      <UsagePriceOverrides
        initialModelId="unknown-model"
        onSaved={onSaved}
        onOpenChange={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect
      .element(page.getByRole("combobox", { name: "New model ID" }))
      .toHaveValue("unknown-model");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await page.getByRole("textbox", { name: "Input price for unknown-model" }).fill("2");
    await page.getByRole("textbox", { name: "Output price for unknown-model" }).fill("6");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    resolve(true);
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith({
      usagePriceOverrides: {
        "unknown-model": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 6 },
      },
    });
  } finally {
    await view.unmount();
    save.mockReset();
  }
});
it("retains the draft and offers a retry when the server rejects the prices", async () => {
  save.mockResolvedValueOnce(false);
  const onSaved = vi.fn();
  const view = await render(
    <AppAtomRegistryProvider>
      <UsagePriceOverrides
        initialModelId="unknown-model"
        onSaved={onSaved}
        onOpenChange={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await page.getByRole("textbox", { name: "Input price for unknown-model" }).fill("0");
    await page.getByRole("textbox", { name: "Output price for unknown-model" }).fill("0");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "Retry failed saves", exact: true }))
      .toBeVisible();
    expect(onSaved).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("textbox", { name: "Input price for unknown-model" }))
      .toHaveValue("0");
  } finally {
    await view.unmount();
    save.mockReset();
  }
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
const aliasField = (model: string) => page.getByRole("combobox", { name: `Map ${model} to model` });
it("maps a preview model, catches cycles and restores edited mappings on undo", async () => {
  appAtomRegistry.set(
    serverConfigAtom,
    machine("home", { usageModelAliases: { preview: "stable", a: "preview" } }),
  );
  const view = await render(
    <AppAtomRegistryProvider>
      <UsagePriceOverrides initialModelId="preview" onOpenChange={() => {}} />
    </AppAtomRegistryProvider>,
  );
  try {
    const alias = aliasField("preview");
    await expect.element(alias).toHaveValue("stable");
    await alias.fill("a");
    await expect.element(page.getByRole("alert")).toHaveTextContent("loop on home");
    await expect.element(button("Save changes")).toBeDisabled();
    await alias.fill("cedar");
    await button("Reset price for preview to automatic").click();
    await button("Undo").click();
    await expect.element(alias).toHaveValue("cedar");
    await button("Save changes").click();
    await expect.element(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith({ usageModelAliases: { preview: "cedar" } });
  } finally {
    await view.unmount();
  }
});

it("lets a prefilled suggestion select a machine and retries only failed writes", async () => {
  const work = machine("work");
  appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map([["work", work]]));
  remote.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const onSaved = vi.fn();
  const view = await render(
    <AppAtomRegistryProvider>
      <UsagePriceOverrides initialModelId="beta" onSaved={onSaved} onOpenChange={() => {}} />
    </AppAtomRegistryProvider>,
  );
  try {
    await button("Apply to home").click();
    await page.getByRole("menuitemcheckbox", { name: "All machines" }).click();
    await page.getByText("Custom model prices", { exact: true }).click();
    await aliasField("beta").fill("stable");
    await button("Save changes").click();
    await expect.element(button("Retry failed saves")).toBeVisible();
    expect(save).toHaveBeenCalledExactlyOnceWith({ usageModelAliases: { beta: "stable" } });
    expect(onSaved).toHaveBeenCalledOnce();
    await button("Retry failed saves").click();
    await expect.poll(() => remote.mock.calls.length).toBe(2);
    expect(save).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

it("excludes reported free models and prohibits writes after a connection changes", async () => {
  const view = await render(
    <AppAtomRegistryProvider>
      <UsagePriceOverrides
        usage={[
          {
            summary: {
              buckets: [
                { model: "free", costUsd: 0, costSource: "providerReported" },
                { model: "paid", costUsd: 1, unpricedRecords: 1 },
              ],
            },
          },
        ]}
        onOpenChange={() => {}}
      />
    </AppAtomRegistryProvider>,
  );
  try {
    await expect.element(button("free")).not.toBeInTheDocument();
    await button("paid").click();
    await aliasField("paid").fill("stable");
    await userEvent.keyboard("{Tab}");
    read.mockImplementationOnce(async (config: ServerConfig) => {
      current.mockReturnValue(false);
      return config;
    });
    await button("Save changes").click();
    await expect.element(button("Retry failed saves")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
