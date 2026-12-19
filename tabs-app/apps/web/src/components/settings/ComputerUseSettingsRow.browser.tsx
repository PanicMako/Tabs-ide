import "../../index.css";
import type { ComputerUsePermissionStatus } from "@tabs/contracts";
import { useSyncExternalStore } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { shootAll } from "../session-search/uxShots";

let enabled = false;
let preferred: "tabs" | "codex" = "tabs";
const listeners = new Set<() => void>();
const setEnabled = (next: boolean) => {
  enabled = next;
  for (const listener of listeners) listener();
};
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (
    select: (settings: {
      computerUseEnabled: boolean;
      computerUsePreferredProvider: "tabs" | "codex";
    }) => unknown,
  ) =>
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => select({ computerUseEnabled: enabled, computerUsePreferredProvider: preferred }),
    ),
  useUpdateSettings: () => ({
    updateSettings: async (patch: {
      computerUseEnabled?: boolean;
      computerUsePreferredProvider?: "tabs" | "codex";
    }) => {
      if (patch.computerUsePreferredProvider) preferred = patch.computerUsePreferredProvider;
      setEnabled(patch.computerUseEnabled ?? enabled);
    },
  }),
}));

let status: ComputerUsePermissionStatus = {
  platformSupported: true,
  runtimeAvailable: true,
  accessibility: false,
  screenRecording: "denied",
};
const openExternal = vi.fn(async () => {});
const computerUsePermissions = vi.fn(async () => status);
function permissionCheck() {
  let resolve!: (value: ComputerUsePermissionStatus) => void;
  const promise = new Promise<ComputerUsePermissionStatus>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({
    server: { computerUsePermissions },
    shell: { openExternal },
  }),
}));

import { ComputerUseSettingsRow } from "./ComputerUseSettingsRow";
import { findSettingElement, searchSettings } from "./settingsSearch";

beforeEach(() => {
  enabled = false;
  preferred = "tabs";
  openExternal.mockClear();
  computerUsePermissions.mockReset();
  status = {
    platformSupported: true,
    runtimeAvailable: true,
    accessibility: false,
    screenRecording: "denied",
  };
});

it("guides setup and updates live when permissions are granted", async () => {
  const view = await render(
    <div className="mx-auto max-w-3xl p-8 text-foreground">
      <ComputerUseSettingsRow />
    </div>,
  );
  await shootAll("off", "computer-use");
  await page.getByRole("switch", { name: "Computer use" }).click();
  await expect.element(page.getByText("Let Tabs control apps")).toBeVisible();
  await expect.element(page.getByText(/Waiting for Accessibility/)).toBeVisible();
  await shootAll("setup", "computer-use");

  await page.getByRole("button", { name: "Open System Settings" }).first().click();
  expect(openExternal).toHaveBeenCalledWith(expect.stringContaining("Privacy_Accessibility"));

  // The person grants access in System Settings and returns: the window regains focus.
  status = {
    platformSupported: true,
    runtimeAvailable: true,
    accessibility: true,
    screenRecording: "granted",
  };
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByText(/Ready to attach a desktop window/)).toBeVisible();
  await shootAll("ready", "computer-use");
  await view.unmount();
});

it("explains unsupported platforms", async () => {
  status = {
    platformSupported: false,
    runtimeAvailable: false,
    accessibility: false,
    screenRecording: "unknown",
  };
  enabled = true;
  const view = await render(<ComputerUseSettingsRow />);
  await expect.element(page.getByText(/unavailable on this platform/)).toBeVisible();
  await view.unmount();
});

it("keeps controller choice independent of permissions, supports keyboard use and settings search", async () => {
  const view = await render(
    <div style={{ maxWidth: 340 }}>
      <ComputerUseSettingsRow />
    </div>,
  );
  const match = searchSettings("Codex desktop controller", (value) => value, true)[0]?.entry;
  expect(match).toMatchObject({ section: "labs", id: "computer-use" });
  const row = findSettingElement(document.body, "computer-use")!;
  const toggle = page.getByRole("switch", { name: "Computer use" });
  expect(computerUsePermissions).not.toHaveBeenCalled();
  await toggle.click();
  const tabs = page.getByRole("radio", { name: "Tabs", exact: true });
  const codex = page.getByRole("radio", { name: "Codex native" });
  await expect.element(tabs).toHaveAttribute("aria-checked", "true");
  await tabs.click();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(codex).toHaveFocus();
  await expect.element(codex).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByText(/own approvals/)).toBeVisible();
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  expect(preferred).toBe("codex");
  await toggle.click();
  await toggle.click();
  await expect.element(codex).toHaveAttribute("aria-checked", "true");
  await userEvent.click(codex);
  await userEvent.keyboard("{Home}");
  await expect.element(tabs).toHaveFocus();
  expect(preferred).toBe("tabs");
  await view.unmount();
});

it("ignores earlier permission checks after returning from settings or disabling access", async () => {
  enabled = true;
  const old = permissionCheck();
  const disabled = permissionCheck();
  computerUsePermissions.mockReturnValueOnce(old.promise);
  const view = await render(<ComputerUseSettingsRow />);
  await expect.element(page.getByText("Checking permissions…")).toBeVisible();
  status = { ...status, accessibility: true };
  window.dispatchEvent(new Event("focus"));
  const ready = page.getByText(/Ready to attach/);
  await expect.element(ready).toBeVisible();
  old.resolve({ ...status, accessibility: false });
  await old.promise;
  await expect.element(ready).toBeVisible();
  computerUsePermissions.mockReturnValueOnce(disabled.promise);
  await page.getByRole("button", { name: "Check again" }).click();
  await page.getByRole("switch", { name: "Computer use" }).click();
  disabled.resolve({ ...status, accessibility: false });
  await disabled.promise;
  await expect.element(ready).not.toBeInTheDocument();
  await expect.element(page.getByText(/Waiting for Accessibility/)).not.toBeInTheDocument();
  expect(computerUsePermissions).toHaveBeenCalledTimes(3);
  await view.unmount();
});

it("never queues another automatic check while a previous check is in flight", async () => {
  enabled = true;
  const pending = permissionCheck();
  computerUsePermissions.mockResolvedValueOnce(status).mockReturnValueOnce(pending.promise);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  try {
    const view = await render(<ComputerUseSettingsRow />);
    await vi.advanceTimersByTimeAsync(6_100);
    expect(computerUsePermissions).toHaveBeenCalledTimes(2);
    pending.resolve({ ...status, accessibility: true });
    await vi.advanceTimersByTimeAsync(6_100);
    expect(computerUsePermissions).toHaveBeenCalledTimes(2);
    await view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["wayland", "windows", "headless", "macos"] as const)(
  "does not keep polling %s for optional or unavailable permissions",
  async (session) => {
    enabled = true;
    status = {
      ...status,
      accessibility: session === "macos",
      maturity: "preview",
      maturityNote: "Limited desktop session.",
      capabilities: {
        session,
        windowSelection: true,
        windowCapture: false,
        foregroundInput: false,
        accessibilityActions: true,
        details: "Limited desktop session. More details.",
      },
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const view = await render(<ComputerUseSettingsRow />);
      await vi.advanceTimersByTimeAsync(6100);
      expect(computerUsePermissions).toHaveBeenCalledTimes(1);
      if (session !== "macos") {
        expect(document.body.textContent?.match(/Limited desktop session\./g)).toHaveLength(1);
        expect(document.body.textContent).not.toContain("Open System Settings");
      }
      await view.unmount();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("offers a retry when the desktop runtime failed before reporting a platform", async () => {
  enabled = true;
  status = { ...status, runtimeAvailable: false };
  const view = await render(<ComputerUseSettingsRow />);
  await expect.element(page.getByText(/Could not start the desktop runtime/)).toBeVisible();
  expect(document.body.textContent).not.toContain("Open System Settings");
  status = { ...status, runtimeAvailable: true, accessibility: true };
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(page.getByText(/Ready to attach/)).toBeVisible();
  await view.unmount();
});
