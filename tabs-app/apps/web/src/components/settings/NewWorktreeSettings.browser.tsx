import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { DEFAULT_UNIFIED_SETTINGS, type ManagedPolicySummary } from "@tabs/contracts";
import { NewWorktreeSettings } from "./NewWorktreeSettings";

const settings = vi.hoisted(() => ({
  policy: undefined as ManagedPolicySummary | undefined,
  update: vi.fn(),
}));

vi.mock("~/state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/settings")>()),
  useServerConfig: () => ({ managedPolicy: settings.policy }),
}));

vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useSettings: () => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    newWorktreesStartFromOrigin: !DEFAULT_UNIFIED_SETTINGS.newWorktreesStartFromOrigin,
  }),
  useUpdateSettings: () => ({ updateSettings: settings.update }),
}));

it("shows how new worktrees start and what their branches are called", async () => {
  const view = await render(<NewWorktreeSettings />);
  try {
    await expect.element(page.getByText("New worktrees", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Start from the latest remote")).toBeVisible();
    await expect.element(page.getByText("Where worktrees live")).toBeVisible();
    await expect.element(page.getByLabelText("Worktrees folder")).toBeVisible();
    await expect.element(page.getByText("Submodules", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Branch names", { exact: true })).toBeVisible();
    // The default naming mode is a fixed prefix, so the prefix field is shown.
    await expect.element(page.getByLabelText("Branch prefix")).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("disables a managed preference and removes its reset action", async () => {
  settings.policy = {
    organization: "Worktree IT",
    lockedSettings: ["newWorktreesStartFromOrigin"],
  };
  const view = await render(<NewWorktreeSettings />);
  try {
    const row = page.getByRole("group", { name: "Start from the latest remote" });
    await expect.element(row).toHaveAccessibleDescription("Managed by Worktree IT.");
    await expect.element(row.getByRole("switch")).toBeDisabled();
    await expect.element(row.getByRole("button")).not.toBeInTheDocument();
    await expect.element(page.getByLabelText("Worktrees folder")).toBeEnabled();
    expect(settings.update).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    settings.policy = undefined;
  }
});
