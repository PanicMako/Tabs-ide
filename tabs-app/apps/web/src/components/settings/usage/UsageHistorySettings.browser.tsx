import "../../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { UsageHistorySettings } from "./UsageHistorySettings";

const updateSettings = vi.hoisted(() => vi.fn());
vi.mock(import("../../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateSettings: () => ({ updateSettings, resetSettings: async () => true }),
}));

it("saves unlimited retention with both kinds of model rule before refreshing usage", async () => {
  updateSettings.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const refresh = vi.fn();
  const view = await render(<UsageHistorySettings onSaved={refresh} />);
  try {
    await page.getByRole("button", { name: "History settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Usage history settings" });
    const days = dialog.getByRole("spinbutton", { name: "Days to keep" });
    await expect.element(days).toHaveValue(92);
    await dialog.getByRole("switch", { name: "Keep history indefinitely" }).click();
    await expect.element(days).toBeDisabled();
    await dialog.getByRole("switch", { name: "Only include listed models" }).click();
    await dialog
      .getByRole("textbox", { name: "Include models" })
      .fill("[codex] gpt-5\nllama:latest");
    await dialog.getByRole("textbox", { name: "Exclude models" }).fill("[claude] custom-model");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Could not save");
    expect(refresh).toHaveBeenCalledTimes(0);
    await save.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(updateSettings).toHaveBeenLastCalledWith({
      usageHistoryRetentionDays: "unlimited",
      usageModelFilter: {
        include: [{ provider: "codex", model: "gpt-5" }, { model: "llama:latest" }],
        exclude: [{ provider: "claude", model: "custom-model" }],
      },
    });
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});
