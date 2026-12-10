import "../../index.css";
import "../../interface-study.css";
import "../settings/wallpaper-labs.css";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { WallpaperPrintMenu } from "./WallpaperPrintMenu";
import {
  getWallpaperPrintAnimate,
  getWallpaperPrintStrength,
  getWallpaperPrintStyle,
} from "./wallpaperPrint";

it("fits every strength label in the compact print menu with Interface Study enabled", async () => {
  const root = document.documentElement;
  const previous = root.getAttribute("data-interface-study");
  const strengthKey = "tabs:agentWallpaperPrintStrength";
  const savedStrength = localStorage.getItem(strengthKey);
  root.setAttribute("data-interface-study", "dark");
  const view = await render(
    <div className="flex w-[280px] justify-end pt-[400px]">
      <WallpaperPrintMenu />
    </div>,
  );
  try {
    await page.getByRole("button", { name: "Wallpaper print style" }).click();
    const group = page.getByRole("radiogroup", { name: "Print strength" });
    await group.getByRole("radio", { name: "Balanced" }).click();
    await expect.element(group.getByRole("radio", { name: "Balanced" })).toBeChecked();
    await document.fonts.ready;
    for (const name of ["Subtle", "Balanced", "Bold"]) {
      const button = group.getByRole("radio", { name }).element();
      const label = button.querySelector<HTMLElement>(".orbit-label")!;
      expect(label.scrollWidth, name).toBeLessThanOrEqual(label.clientWidth);
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
        group.element().getBoundingClientRect().right,
      );
    }
  } finally {
    if (previous === null) root.removeAttribute("data-interface-study");
    else root.setAttribute("data-interface-study", previous);
    if (savedStrength === null) localStorage.removeItem(strengthKey);
    else localStorage.setItem(strengthKey, savedStrength);
    await view.unmount();
  }
});

it("changes and saves the print style, strength and motion from the dock", async () => {
  for (const key of [
    "tabs:agentWallpaperPrintStyle",
    "tabs:agentWallpaperPrintStrength",
    "tabs:agentWallpaperPrintAnimate",
  ]) {
    localStorage.removeItem(key);
  }
  const view = await render(
    <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: 480, width: 700 }}>
      <WallpaperPrintMenu />
    </div>,
  );
  try {
    expect(getWallpaperPrintStyle()).toBe("halftone");
    await page.getByRole("button", { name: "Wallpaper print style" }).click();
    await expect.element(page.getByRole("dialog", { name: "Wallpaper print style" })).toBeVisible();
    await page.getByRole("button", { name: "Dither" }).click();
    const strength = page.getByRole("radiogroup", { name: "Print strength" });
    await strength.getByRole("radio", { name: "Balanced" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(strength.getByRole("radio", { name: "Bold" })).toHaveFocus();
    await expect.element(strength.getByRole("radio", { name: "Bold" })).toBeChecked();
    expect(getWallpaperPrintStyle()).toBe("dither");
    expect(getWallpaperPrintStrength()).toBe(3);
    // Motion is a real switch, not a checkbox.
    const before = getWallpaperPrintAnimate();
    await page.getByRole("switch", { name: "Animate the print" }).click();
    expect(getWallpaperPrintAnimate()).toBe(!before);
    await expect
      .element(page.getByRole("button", { name: "Dither" }))
      .toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Wallpaper print style" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  } finally {
    for (const key of [
      "tabs:agentWallpaperPrintStyle",
      "tabs:agentWallpaperPrintStrength",
      "tabs:agentWallpaperPrintAnimate",
    ]) {
      localStorage.removeItem(key);
    }
    await view.unmount();
  }
});
