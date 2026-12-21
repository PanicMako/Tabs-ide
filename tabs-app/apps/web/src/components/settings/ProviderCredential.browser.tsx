import "../../index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  PROVIDER_SECRET_REDACTED,
  type ServerConfig,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ProviderCredential } from "./ProviderCredential";

const setup = vi.hoisted(() => ({
  read: vi.fn(),
  current: vi.fn(),
  mutateProviderInstance: vi.fn(),
}));
vi.mock("./providerSetupConnection", () => ({
  bindProviderSetup: () => ({ ...setup, primary: true, id: "primary", server: () => setup }),
}));
const config = (apiKey = "", baseUrl = "https://openrouter.ai/api/v1") =>
  ({
    environment: { environmentId: EnvironmentId.make("primary"), label: "This machine" },
    canManageProviders: true,
    providerAccountVersions: { openrouter: "version" },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        openrouter: { ...DEFAULT_SERVER_SETTINGS.providers.openrouter, apiKey, baseUrl },
      },
    },
  }) as unknown as ServerConfig;
const publish = vi.fn();
const show = (config: ServerConfig) =>
  render(
    <ProviderCredential name="OpenRouter" driver="openrouter" config={config} onConfig={publish} />,
  );
const button = (name: string) => page.getByRole("button", { name, exact: true });

beforeEach(() => {
  setup.read.mockResolvedValue(config());
  setup.current.mockReturnValue(true);
  setup.mutateProviderInstance.mockResolvedValue({});
});
afterEach(() => vi.resetAllMocks());

it("never reveals a saved key and only transmits a replacement on explicit submit", async () => {
  setup.read.mockResolvedValue(config(PROVIDER_SECRET_REDACTED));
  const view = await show(config("should-never-be-rendered"));
  try {
    expect(document.body.innerHTML).not.toContain("should-never-be-rendered");
    await button("Replace key").click();
    const field = page.getByLabelText("OpenRouter API key");
    await expect.element(field).toHaveAttribute("type", "password");
    await expect.element(field).toHaveValue("");
    await field.fill("never-send-on-blur");
    await button("Cancel").click();
    expect(setup.mutateProviderInstance).not.toHaveBeenCalled();
    await button("Replace key").click();
    await field.fill("new-key");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => publish.mock.calls.length).toBe(1);
    expect(setup.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
      operation: "edit",
      target: "default",
      instanceId: "openrouter",
      driver: "openrouter",
      version: "version",
      changes: { config: { apiKey: "new-key" } },
    });
    expect(document.body.innerHTML).not.toContain("new-key");
  } finally {
    await view.unmount();
  }
});

it("confirms removal and refuses an owner or address change", async () => {
  setup.read.mockResolvedValue(config(PROVIDER_SECRET_REDACTED));
  const view = await show(config(PROVIDER_SECRET_REDACTED));
  try {
    await button("Remove").click();
    expect(setup.mutateProviderInstance).not.toHaveBeenCalled();
    await button("Confirm removal").click();
    await expect.poll(() => publish.mock.calls.length).toBe(1);
    expect(setup.mutateProviderInstance).toHaveBeenCalledExactlyOnceWith({
      operation: "edit",
      target: "default",
      instanceId: "openrouter",
      driver: "openrouter",
      version: "version",
      changes: { config: { apiKey: "" } },
    });
    await button("Replace key").click();
    await page.getByLabelText("OpenRouter API key").fill("private");
    setup.read.mockResolvedValueOnce(config("", "https://elsewhere.test/api"));
    await button("Save").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    setup.current.mockReturnValue(false);
    await button("Save").click();
    expect(setup.mutateProviderInstance).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it("offers no mutation on a read-only device", async () => {
  const view = await show({ ...config(), canManageProviders: false });
  try {
    await expect.element(button("Add key")).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
