import type { ClientActivityReportInput } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { BackgroundActivityReporter } from "./BackgroundActivityReporter";

const reportClientActivity = vi.hoisted(() =>
  vi.fn<(input: ClientActivityReportInput) => Promise<void>>().mockResolvedValue(undefined),
);

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: () => ({ server: { reportClientActivity } }),
}));

for (const input of ["pointer", "keyboard"] as const) {
  it(`counts trusted foreground ${input} input and ignores passive state changes`, async () => {
    reportClientActivity.mockClear();
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const view = await render(
      <>
        <BackgroundActivityReporter />
        <button type="button">Example</button>
      </>,
    );
    const lastInteraction = () => reportClientActivity.mock.calls.at(-1)?.[0].recentlyInteracted;
    const interact = () =>
      input === "pointer"
        ? page.getByRole("button", { name: "Example" }).click()
        : userEvent.keyboard("a");
    try {
      expect(lastInteraction()).toBe(false);
      reportClientActivity.mockClear();
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new KeyboardEvent("keydown"));
      window.dispatchEvent(new PointerEvent("pointerdown"));
      await expect.poll(lastInteraction).toBe(false);

      reportClientActivity.mockClear();
      focused.mockReturnValue(false);
      await interact();
      focused.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));
      await expect.poll(lastInteraction).toBe(false);

      reportClientActivity.mockClear();
      visibility.mockReturnValue("hidden");
      await interact();
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(lastInteraction).toBe(false);

      await interact();
      await expect.poll(lastInteraction).toBe(true);
    } finally {
      await view.unmount();
      visibility.mockRestore();
      focused.mockRestore();
    }
  });
}
