import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { StandaloneReleaseTracks } from "./StandaloneReleaseTracks";

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  api: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));
vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentConfig: mocks.config,
  connectedEnvironmentApi: mocks.api,
  onEnvironmentApiRegistryEvent: mocks.subscribe,
}));

const makeConfig = (version: string, supported = true) => ({
  environment: {
    environmentId: "remote",
    serverVersion: version,
    capabilities: {
      serverSelfUpdate: "boot-service",
      standaloneServerReleaseTracks: supported,
    },
  },
});

it("checks only on demand, and shows when the platform has no standalone archives", async () => {
  mocks.config.mockReturnValue(makeConfig("1.0.0"));
  const list = vi.fn(async () => [
    { channel: "stable", targetVersion: null },
    { channel: "nightly", targetVersion: null },
  ]);
  mocks.api.mockReturnValue({
    server: { listStandaloneReleaseTracks: list, updateStandaloneServer: vi.fn() },
  });
  const view = await render(<StandaloneReleaseTracks environmentId="remote" label="Remote" />);
  try {
    expect(list).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Server release tracks for Remote" }).click();
    const dialog = page.getByRole("dialog", { name: "Server release tracks for Remote" });
    await expect
      .element(dialog.getByRole("status"))
      .toHaveTextContent("No standalone Tabs server releases");
    expect(list).toHaveBeenCalledExactlyOnceWith("remote");
    await expect
      .element(dialog.getByRole("button", { name: /Install|Select/ }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("confirms an exact release on the owning connection and waits for its reported version", async () => {
  let config = makeConfig("1.0.0");
  let onRegistryChange: (() => void) | undefined;
  mocks.subscribe.mockImplementation((...args: unknown[]) => {
    onRegistryChange = args[0] as () => void;
    return () => {
      onRegistryChange = undefined;
    };
  });
  const list = vi.fn(async () => [
    { channel: "stable", targetVersion: "1.0.0" },
    { channel: "nightly", targetVersion: "1.1.0-nightly.20261128.5" },
  ]);
  const update = vi.fn(async (_environmentId, input, onProgress) => {
    onProgress("installing");
    return { targetVersion: input.targetVersion, method: "boot-service" };
  });
  mocks.config.mockImplementation((id) => (id === "remote" ? config : null));
  const owner = { server: { listStandaloneReleaseTracks: list, updateStandaloneServer: update } };
  mocks.api.mockImplementation((id) => (id === "remote" ? owner : null));
  const view = await render(<StandaloneReleaseTracks environmentId="remote" label="Remote" />);
  try {
    await page.getByRole("button", { name: "Server release tracks for Remote" }).click();
    await page.getByRole("button", { name: "Select Nightly 1.1.0-nightly.20261128.5" }).click();
    expect(update).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Install and restart" }).click();
    expect(update).toHaveBeenCalledExactlyOnceWith(
      "remote",
      { targetVersion: "1.1.0-nightly.20261128.5" },
      expect.any(Function),
    );
    await expect
      .element(page.getByRole("status", { name: "" }))
      .toHaveTextContent("Waiting for the server to restart");
    config = makeConfig("1.1.0-nightly.20261128.5");
    onRegistryChange?.();
    await expect
      .element(page.getByText("Server updated to 1.1.0-nightly.20261128.5."))
      .toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("hides the controls for clients without standalone release support", async () => {
  mocks.config.mockReturnValue(makeConfig("1.0.0", false));
  const list = vi.fn();
  mocks.api.mockReturnValue({
    server: { listStandaloneReleaseTracks: list, updateStandaloneServer: vi.fn() },
  });
  const view = await render(<StandaloneReleaseTracks environmentId="remote" label="Remote" />);
  try {
    await expect
      .element(page.getByRole("button", { name: "Server release tracks for Remote" }))
      .not.toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
