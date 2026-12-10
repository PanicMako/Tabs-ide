import "../../index.css";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { DEFAULT_UNIFIED_SETTINGS } from "@tabs/contracts/settings";
import { refreshTheme } from "../../hooks/useTheme";
import { AnimationsSettings } from "./AnimationsSettings";
import { ThemesSettings } from "./ThemesSettings";

const updateSettings = vi.hoisted(() => vi.fn());

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useSettings: () => DEFAULT_UNIFIED_SETTINGS,
  useUpdateSettings: () => ({ updateSettings }),
  useDebouncedSettingsUpdate: () => vi.fn(),
}));
vi.mock("../../state/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/settings")>()),
  useServerConfig: () => null,
}));

it("selects Tabs Mascot by default for startup and close", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    const mascot = page.getByRole("button", { name: "Tabs Mascot", exact: true });
    for (const tab of ["Startup", "Close"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      await expect.element(mascot).toHaveAttribute("aria-pressed", "true");
    }
  } finally {
    await view.unmount();
  }
});

it("Auto uses the resolved dark theme and fills both animation previews at every width", async () => {
  const original = localStorage.getItem("tabs:theme");
  const size = { width: window.innerWidth, height: window.innerHeight };
  localStorage.setItem("tabs:theme", "true-black");
  refreshTheme();
  const view = await render(<AnimationsSettings />);
  try {
    const viewport = view.container.querySelector('[data-slot="animation-preview-viewport"]')!;
    const canvas = view.container.querySelector('[data-slot="animation-preview-canvas"]')!;
    for (const width of [1280, 390]) {
      await page.viewport(width, 900);
      for (const tab of ["Startup", "Close"]) {
        await page.getByRole("button", { name: tab, exact: true }).click();
        await expect.poll(() => getComputedStyle(viewport).backgroundColor).toBe("rgb(9, 9, 11)");
        await expect
          .poll(() =>
            Math.abs(canvas.getBoundingClientRect().width - viewport.getBoundingClientRect().width),
          )
          .toBeLessThan(1);
        expect(
          Math.abs(canvas.getBoundingClientRect().height - viewport.getBoundingClientRect().height),
        ).toBeLessThan(1);
        expect(getComputedStyle(canvas.firstElementChild!).backgroundColor).toBe("rgb(9, 9, 11)");
      }
    }
    const selector = page.getByRole("radiogroup", { name: "Animation preview theme" });
    await selector.getByRole("radio", { name: "Light", exact: true }).click();
    await expect.poll(() => getComputedStyle(viewport).backgroundColor).toBe("rgb(255, 255, 255)");
    await selector.getByRole("radio", { name: "Auto", exact: true }).click();
    await expect.poll(() => getComputedStyle(viewport).backgroundColor).toBe("rgb(9, 9, 11)");
    await page.viewport(1280, 900);
    await page.screenshot({
      element: viewport.parentElement!,
      path: "__screenshots__/animation-auto.png",
    });
  } finally {
    await view.unmount();
    if (original === null) localStorage.removeItem("tabs:theme");
    else localStorage.setItem("tabs:theme", original);
    refreshTheme();
    await page.viewport(size.width, size.height);
  }
});

it("keeps the startup preview up through a stray click; the close control ends it", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    await page.getByRole("button", { name: "Startup", exact: true }).click();
    await page.getByRole("button", { name: "Tabs Mascot", exact: true }).click();
    await page.getByRole("button", { name: "Preview Fullscreen", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Startup animation preview" });
    await expect.element(preview).toBeVisible();
    await preview.click({ position: { x: 40, y: 200 } });
    await expect.element(preview).toBeVisible();
    await page.getByRole("button", { name: "Close startup animation preview" }).click();
    await expect.element(preview).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("plays the whole mascot intro, then a full rise, then closes on its own", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    await page.getByRole("button", { name: "Startup", exact: true }).click();
    await page.getByRole("button", { name: "Tabs Mascot", exact: true }).click();
    await page.getByRole("button", { name: "Preview Fullscreen", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Startup animation preview" });
    await expect.element(preview).toBeVisible();
    await expect.poll(() => preview.element().querySelector("[data-rising]")).not.toBeNull();
    await expect.element(preview, { timeout: 5_000 }).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("exposes panel speed and reduced-motion controls on the Animations page", async () => {
  updateSettings.mockClear();
  const view = await render(<AnimationsSettings />);
  try {
    const duration = page.getByRole("slider", { name: "Panel animation duration" });
    await expect.element(duration).toHaveValue("0");
    await duration.element().focus();
    await userEvent.keyboard("{ArrowRight}{Tab}");
    await expect.element(duration).toHaveValue("25");
    await vi.waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ panelAnimationDurationMs: 25 }),
    );
    await page.getByRole("radio", { name: "Never reduce motion", exact: true }).click();
    expect(updateSettings).toHaveBeenCalledWith({ reducedMotion: "never" });
  } finally {
    await view.unmount();
  }
});

it("replays both inline previews from their first frame", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    const canvas = view.container.querySelector('[data-slot="animation-preview-canvas"]')!;
    const replay = page.getByRole("button", { name: "Replay preview", exact: true });
    for (const tab of ["Startup", "Close"]) {
      await page.getByRole("button", { name: tab, exact: true }).click();
      const previous = canvas.firstElementChild;
      expect(previous).not.toBeNull();
      await replay.click();
      expect(canvas.firstElementChild).not.toBe(previous);
      expect(canvas.children).toHaveLength(1);
    }
  } finally {
    await view.unmount();
  }
});

it("shows the typeface list only for the Solari board", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    await page.getByRole("button", { name: "Solari Grid", exact: true }).click();
    await expect
      .element(page.getByRole("radiogroup", { name: "Animation typeface" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Tabs Mascot", exact: true }).click();
    await expect
      .element(page.getByRole("radiogroup", { name: "Animation typeface" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("lists animation typefaces as one compact index", async () => {
  const view = await render(<AnimationsSettings />);
  try {
    await page.getByRole("button", { name: "Solari Grid", exact: true }).click();
    const list = page.getByRole("radiogroup", { name: "Animation typeface" });
    await expect.element(list).toBeVisible();
    await expect
      .element(list.getByRole("radio", { name: /^App theme/ }))
      .toHaveAttribute("aria-checked", "true");
    await page.screenshot({
      element: list.element(),
      path: "__screenshots__/animation-typeface-list.png",
    });
  } finally {
    await view.unmount();
  }
});

it("lists System Auto as its own appearance choice in the theme collection", async () => {
  // The collection is a list since 2.3.1; System Auto follows the OS setting.
  const view = await render(<ThemesSettings />);
  try {
    const system = view.container.querySelector<HTMLButtonElement>('[data-theme-id="system"]');
    expect(system).not.toBeNull();
    expect(system!.textContent).toContain("System Auto");
    expect(system!.textContent).toContain("Auto");
    await page.getByRole("button", { name: "Theme: System Auto", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "Theme: System Auto", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  } finally {
    await view.unmount();
  }
});
