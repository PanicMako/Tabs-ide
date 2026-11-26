import "../../index.css";
import { DEFAULT_SNOOZE_PRESETS } from "@tabs/contracts/settings";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { SnoozePresetsSettings } from "./SnoozePresetsSettings";

it("edits a wake delay and prevents duplicate choices from being saved", async () => {
  const save = vi.fn();
  const view = await render(
    <SnoozePresetsSettings presets={DEFAULT_SNOOZE_PRESETS} onSave={save} />,
  );
  try {
    await page.getByRole("button", { name: "Edit snooze presets" }).click();
    const dialog = page.getByRole("dialog", { name: "Snooze presets" });
    const delay = dialog.getByRole("spinbutton", { name: "Minutes for preset 1" });
    const submit = dialog.getByRole("button", { name: "Save", exact: true });
    await delay.fill("180");
    await expect.element(submit).toBeDisabled();
    await delay.fill("45");
    await expect.element(submit).toBeEnabled();
    await submit.click();
    expect(save).toHaveBeenCalledWith([
      { kind: "after", minutes: 45 },
      ...DEFAULT_SNOOZE_PRESETS.slice(1),
    ]);
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});
