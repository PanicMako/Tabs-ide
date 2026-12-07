import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/state/atomRegistry";
import { clientSettingsAtom } from "~/state/settings";
import { BrowserComparisonView } from "./BrowserComparisonView";

it("keeps the comparison toolbar inside a narrow dialog", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(360, 420);
  const onOpenChange = vi.fn();
  const view = await render(
    <BrowserComparisonView
      isOpen
      onOpenChange={onOpenChange}
      projectId="comparison-layout"
      primaryUrl={`https://example.test/${"longurl".repeat(45)}`}
    />,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Side-by-Side Browser Comparison" });
    const snapshot = dialog.getByRole("button", { name: "Snapshot" });
    await expect.element(snapshot).toBeVisible();
    const bounds = dialog.element().getBoundingClientRect();
    for (const label of ["Snapshot", "Sync navigation", "Close comparison", "Swap Panes", "Done"]) {
      const button = dialog.getByRole("button", { name: label, exact: true });
      const rect = button.element().getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
      expect(rect.right).toBeLessThanOrEqual(bounds.right);
      await expect.element(button).toBeInViewport();
    }
    await dialog.getByRole("button", { name: "Multi-Profile" }).click();
    await expect
      .element(dialog.getByRole("combobox", { name: "Profile for Pane A" }))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("uses the default identity for both panes when saved profiles are empty", async () => {
  const initial = appAtomRegistry.get(clientSettingsAtom);
  appAtomRegistry.set(clientSettingsAtom, { ...initial, browserProfiles: [] });
  const configureBrowserComparison = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("desktopBridge", {
    onBrowserSessionState: () => () => {},
    configureBrowserComparison,
    closeBrowserComparison: vi.fn().mockResolvedValue(undefined),
  });
  const view = await render(
    <AppAtomRegistryProvider>
      <BrowserComparisonView
        isOpen
        onOpenChange={vi.fn()}
        projectId="comparison-empty"
        primaryProfileId="work"
        primaryUrl="https://example.test"
      />
    </AppAtomRegistryProvider>,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Side-by-Side Browser Comparison" });
    await dialog.getByRole("button", { name: "Multi-Profile" }).click();
    const panes = [{ profileId: "default" }, { profileId: "default" }];
    await vi.waitFor(() =>
      expect(configureBrowserComparison).toHaveBeenLastCalledWith(
        expect.objectContaining({ panes: panes.map((pane) => expect.objectContaining(pane)) }),
      ),
    );
    const picker = dialog.getByRole("combobox", { name: "Profile for Pane B" });
    await expect.element(picker).toHaveTextContent("Default");
    await picker.click();
    await expect.element(page.getByRole("option", { name: "Default", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: "Work", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("option", { name: "Personal", exact: true }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
    vi.unstubAllGlobals();
    appAtomRegistry.set(clientSettingsAtom, initial);
  }
});
