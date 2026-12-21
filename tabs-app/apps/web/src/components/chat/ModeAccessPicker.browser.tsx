import "../../index.css";

import { page } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import {
  applyLanguageSetting,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "~/i18n/runtime";
import { appAtomRegistry } from "~/state/atomRegistry";
import { clientSettingsAtom } from "~/state/settings";
import { ModeAccessPicker } from "./ModeAccessPicker";

describe("ModeAccessPicker", () => {
  it("shows build or plan beside the access icon and opens a panel for both", async () => {
    const toggle = vi.fn();
    const change = vi.fn();
    await render(
      <ModeAccessPicker
        interactionMode="default"
        onToggleInteractionMode={toggle}
        runtimeMode="full-access"
        onRuntimeModeChange={change}
      />,
    );
    await expect
      .element(page.getByRole("button", { name: "Mode and access: builds, Full access" }))
      .toBeVisible();
    await page.getByRole("button", { name: /Mode and access/ }).click();
    await page.getByRole("radio", { name: "Plan" }).click();
    expect(toggle).toHaveBeenCalledTimes(1);
    await page.getByRole("radio", { name: /Supervised/ }).click();
    expect(change).toHaveBeenCalledWith("approval-required");
  });

  it("keeps permissions available when Plan is unsupported and lets a saved Plan exit", async () => {
    const toggle = vi.fn();
    const picker = (interactionMode: "default" | "plan") => (
      <ModeAccessPicker
        interactionMode={interactionMode}
        planRestriction="Plan unavailable"
        onToggleInteractionMode={toggle}
        runtimeMode="approval-required"
        onRuntimeModeChange={vi.fn()}
      />
    );
    const view = await render(picker("default"));
    await page.getByRole("button", { name: /Mode and access/ }).click();
    await expect.element(page.getByRole("radio", { name: /Supervised/ })).toBeVisible();
    expect(page.getByRole("radio", { name: "Plan" }).query()).toBeNull();
    await view.rerender(picker("plan"));
    await page.getByRole("radio", { name: "Build" }).click();
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("does not toggle when the chosen mode is already active", async () => {
    const toggle = vi.fn();
    await render(
      <ModeAccessPicker
        interactionMode="plan"
        onToggleInteractionMode={toggle}
        runtimeMode="auto"
        onRuntimeModeChange={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: /Mode and access/ }).click();
    await page.getByRole("radio", { name: "Plan" }).click();
    expect(toggle).not.toHaveBeenCalled();
  });
});

it("localizes mode and permission names without changing the selected mode", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const onRuntimeModeChange = vi.fn();
  const screen = await render(
    <ModeAccessPicker
      interactionMode="plan"
      onToggleInteractionMode={vi.fn()}
      runtimeMode="full-access"
      onRuntimeModeChange={onRuntimeModeChange}
    />,
  );
  try {
    appAtomRegistry.set(clientSettingsAtom, { ...settings, language: "ja" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();
    await page.getByRole("button", { name: "モード: 計画、アクセス権限: フルアクセス" }).click();
    const plan = page.getByRole("radio", { name: "計画", exact: true });
    await expect.element(plan).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: /^要承認/ }).click();
    expect(onRuntimeModeChange).toHaveBeenCalledWith("approval-required");
  } finally {
    await screen.unmount();
    appAtomRegistry.set(clientSettingsAtom, settings);
    resetI18nForTesting();
  }
});
