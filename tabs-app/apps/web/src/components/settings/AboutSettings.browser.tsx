import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { DesktopUpdateState } from "@tabs/contracts";
import { AboutSettings } from "./AboutSettings";

vi.mock("../../env", () => ({ isElectron: true }));

const failedCheck: DesktopUpdateState = {
  enabled: true,
  status: "error",
  currentVersion: "2.2.2",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  releaseNotes: null,
  downloadedVersion: null,
  downloadPercent: null,
  checkedAt: null,
  message: "GitHub returned HTTP 403 while checking for updates.",
  errorContext: "check",
  canRetry: true,
};

test("retries a failed update check from About and shows the resulting update", async () => {
  const retryUpdateCheck = vi.fn(
    async (): Promise<DesktopUpdateState> => ({
      ...failedCheck,
      status: "available",
      availableVersion: "2.3.0",
      message: null,
      errorContext: null,
      canRetry: false,
    }),
  );
  vi.stubGlobal("desktopBridge", {
    getWsUrl: () => null,
    getCodeHostState: async () => null,
    getUpdateState: async () => failedCheck,
    onUpdateState: () => () => {},
    retryUpdateCheck,
    setTheme: async () => {},
  });
  try {
    const screen = await render(<AboutSettings />);
    const retry = screen.getByRole("button", { name: "Retry update check" });
    await expect.element(screen.getByRole("button", { name: "View releases" })).toBeVisible();
    (retry.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(retryUpdateCheck).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByRole("button", { name: "Download update" })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("checks the bundled server's desktop release and reports network failures", async () => {
  const idle: DesktopUpdateState = {
    ...failedCheck,
    status: "idle",
    message: null,
    errorContext: null,
    canRetry: false,
  };
  const checkForUpdates = vi
    .fn()
    .mockResolvedValueOnce(failedCheck)
    .mockResolvedValueOnce({
      ...idle,
      status: "available",
      availableVersion: "2.3.0",
    });
  vi.stubGlobal("desktopBridge", {
    getWsUrl: () => null,
    getCodeHostState: async () => null,
    getUpdateState: async () => idle,
    onUpdateState: () => () => {},
    checkForUpdates,
    setTheme: async () => {},
  });
  try {
    const screen = await render(<AboutSettings />);
    await expect.element(screen.getByText("Updates Tabs and its bundled server.")).toBeVisible();
    await expect
      .element(screen.getByText("Release status has not been checked yet."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Check for updates" }).click();
    await expect.element(screen.getByText(failedCheck.message!)).toBeVisible();
    await screen.getByRole("button", { name: "Retry update check" }).click();
    await expect.element(screen.getByText("Version 2.3.0 is available to download.")).toBeVisible();
    expect(checkForUpdates).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("offers Tabs releases when the bridge cannot read update state", async () => {
  const openExternal = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {
    getWsUrl: () => null,
    getCodeHostState: async () => null,
    getUpdateState: async () => {
      throw new Error("IPC disconnected");
    },
    onUpdateState: () => () => {},
    openExternal,
    setTheme: async () => {},
  });
  try {
    const screen = await render(<AboutSettings />);
    await expect.element(screen.getByText("Release status is unavailable.")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Star on GitHub" }))
      .toHaveAttribute("href", "https://github.com/PanicMako/Tabs-ide");
    await screen.getByRole("button", { name: "View releases" }).click();
    expect(openExternal).toHaveBeenCalledWith("https://github.com/PanicMako/Tabs-ide/releases");
  } finally {
    vi.unstubAllGlobals();
  }
});
