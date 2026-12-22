import "../../index.css";
import "../../interface-study.css";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AppAtomRegistryProvider } from "../../state/atomRegistry";
import { WelcomeOverview } from "./WelcomeOverview";
import { AppIconStep, AppearanceStep } from "./PersonalizeSteps";
import { WallpaperGalleryModal } from "./WallpaperGalleryModal";
import { WelcomeWizard } from "./WelcomeWizard";

vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
}));

it("keeps every setup step on bundled KS Bistra/Pavot/Manrope pairing when app typography changes", async () => {
  const html = document.documentElement;
  const savedStyle = html.getAttribute("style");
  const savedClass = html.className;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1200, 1300);
  const view = await render(
    <div
      style={{
        width: 1100,
        padding: 24,
        backgroundImage: "url(/wallpapers/wp2394184-anime-sky-wallpapers.jpg)",
        backgroundSize: "cover",
      }}
    >
      <p data-testid="app-text" style={{ fontFamily: "var(--font-sans)" }}>
        Application font
      </p>
      <WelcomeOverview onNext={() => {}} />
      <AppIconStep selected="system" onSelect={() => {}} onBack={() => {}} onNext={() => {}} />
      <AppearanceStep
        selected="light"
        resolvedMode="light"
        onSelect={() => {}}
        onBack={() => {}}
        onLaunch={() => {}}
        launching={false}
      />
    </div>,
  );
  try {
    expect((await document.fonts.load('400 16px "KS Bistra"')).length).toBeGreaterThan(0);
    expect((await document.fonts.load('400 16px "Manrope"')).length).toBeGreaterThan(0);
    expect((await document.fonts.load('500 16px "Manrope"')).length).toBeGreaterThan(0);
    expect((await document.fonts.load('italic 700 16px "Pavot"')).length).toBeGreaterThan(0);
    for (const family of ['"Courier New", monospace', '"Georgia", serif']) {
      html.classList.toggle("dark", family.includes("Georgia"));
      for (const role of [
        "sans",
        "display",
        "controls",
        "mono",
        "section",
        "supporting",
        "row",
        "ui-meta",
      ]) {
        html.style.setProperty(`--font-${role}`, family);
      }
      expect(
        getComputedStyle(view.getByTestId("app-text").element()).fontFamily.replaceAll('"', ""),
      ).toBe(family.replaceAll('"', ""));
      const cards = view.container.querySelectorAll("section.setup-typography");
      expect(cards.length).toBe(3);
      for (const [index, card] of Array.from(cards).entries()) {
        expect(card.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
          `Setup step ${index + 1} of 3`,
        );
        const heading = getComputedStyle(card.querySelector("h2")!);
        expect(heading.fontWeight).toBe("400");
        expect(parseFloat(heading.webkitTextStrokeWidth)).toBe(0);

        const background = getComputedStyle(card).backgroundColor;
        const paint = document.createElement("canvas").getContext("2d")!;
        paint.fillStyle = background;
        paint.fillRect(0, 0, 1, 1);
        const alpha = paint.getImageData(0, 0, 1, 1).data[3]! / 255;
        expect(alpha).toBeLessThanOrEqual(0.65);
        expect(alpha).toBeGreaterThanOrEqual(0.4);
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (!node.textContent?.trim()) continue;
          expect(
            getComputedStyle(node.parentElement!).fontFamily.split(",")[0]!.replaceAll('"', ""),
          ).toBe(
            node.parentElement!.closest(".setup-heading-accent")
              ? "Pavot"
              : node.parentElement!.closest("h1, h2, h3")
                ? "KS Bistra"
                : "Manrope",
          );
        }
      }
    }
    const welcome = view.container.querySelector("section")!;
    const titleBounds = welcome.querySelector("h2")!.getBoundingClientRect();
    const previewBounds = welcome
      .querySelector('[data-slot="setup-welcome-preview"]')!
      .getBoundingClientRect();
    expect(titleBounds.right).toBeLessThan(previewBounds.left);
    expect(welcome.getBoundingClientRect().width).toBeLessThanOrEqual(960);
    expect(welcome.getBoundingClientRect().height).toBeLessThan(720);
    const accent = view.container.querySelector<HTMLElement>(".setup-heading-accent")!;
    const accentStyle = getComputedStyle(accent);
    expect(accentStyle.fontWeight).toBe("700");
    expect(accentStyle.fontStyle).toBe("italic");
    expect(parseFloat(accentStyle.webkitTextStrokeWidth)).toBe(0);
    const mainSize = parseFloat(getComputedStyle(welcome.querySelector("h2")!).fontSize);
    expect(parseFloat(accentStyle.fontSize)).toBeGreaterThanOrEqual(mainSize * 0.95);
    expect(parseFloat(accentStyle.fontSize)).toBeLessThanOrEqual(mainSize * 1.15);
    expect(accent.getBoundingClientRect().height).toBeLessThan(
      parseFloat(accentStyle.lineHeight) * 1.1,
    );
    expect(parseFloat(accentStyle.letterSpacing)).toBeGreaterThan(1);
    expect(accent.getBoundingClientRect().top).toBeGreaterThan(
      accent.previousElementSibling!.getBoundingClientRect().bottom,
    );
    const wallpaper = new Image();
    wallpaper.src = "/wallpapers/wp2394184-anime-sky-wallpapers.jpg";
    await wallpaper.decode();
    for (const [index, name] of ["welcome", "app-icon", "appearance"].entries()) {
      await page.screenshot({
        element: view.container.querySelectorAll("section")[index]!,
        path: `__screenshots__/setup-typography/${name}.png`,
      });
    }
  } finally {
    await view.unmount();
    if (savedStyle === null) html.removeAttribute("style");
    else html.setAttribute("style", savedStyle);
    html.className = savedClass;
    await page.viewport(viewport.width, viewport.height);
  }
});

it.each([false, true])(
  "scopes wallpaper portal typography to its caller (setup: %s)",
  async (setupTypography) => {
    const savedStyle = document.documentElement.getAttribute("style");
    for (const role of ["sans", "controls"])
      document.documentElement.style.setProperty(`--font-${role}`, '"Courier New", monospace');
    const view = await render(
      <WallpaperGalleryModal
        isOpen
        setupTypography={setupTypography}
        activeWallpaperUrl=""
        wallpapers={[]}
        onSelectWallpaper={() => {}}
        onClose={() => {}}
      />,
    );
    try {
      const expected = setupTypography ? "Manrope" : '"Courier New"';
      expect(
        getComputedStyle(
          page.getByRole("heading", { name: "Wallpaper Gallery" }).element(),
        ).fontFamily.split(",")[0],
      ).toBe(setupTypography ? '"KS Bistra"' : expected);
      expect(
        getComputedStyle(
          page.getByRole("button", { name: "Add Custom", exact: true }).element(),
        ).fontFamily.split(",")[0],
      ).toBe(expected);
    } finally {
      await view.unmount();
      if (savedStyle === null) document.documentElement.removeAttribute("style");
      else document.documentElement.setAttribute("style", savedStyle);
    }
  },
);

it("keeps all three setup cards within a narrow window with the thicker headings", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  const view = await render(
    <div style={{ padding: 12 }}>
      <WelcomeOverview onNext={() => {}} />
      <AppIconStep selected="system" onSelect={() => {}} onBack={() => {}} onNext={() => {}} />
      <AppearanceStep
        selected="system"
        resolvedMode="dark"
        onSelect={() => {}}
        onBack={() => {}}
        onLaunch={() => {}}
        launching={false}
      />
    </div>,
  );
  try {
    await document.fonts.load('400 44px "KS Bistra"');
    await document.fonts.load('400 16px "Manrope"');
    for (const card of view.container.querySelectorAll<HTMLElement>("section")) {
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
      expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(390);
      const bounds = card.getBoundingClientRect();
      for (const button of card.querySelectorAll("button")) {
        // Tool tabs intentionally scroll horizontally inside the clipped preview.
        if (button.closest('[aria-label="Explore project tools"]')) continue;
        expect(button.getBoundingClientRect().left).toBeGreaterThanOrEqual(bounds.left);
        expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.right);
      }
    }
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("keeps the wallpaper controls over setup in a short, zoomed window", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(470, 380);
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  const original = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  const captionBottom = 55;
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: () => ({ x: 0, y: 0, width: 320, height: captionBottom }),
  });
  Object.defineProperty(navigator, "windowControlsOverlay", { value: overlay, configurable: true });
  const view = await render(
    <AppAtomRegistryProvider>
      <div className="fixed inset-0 z-[9990] flex h-screen w-screen bg-background">
        <WelcomeWizard />
      </div>
    </AppAtomRegistryProvider>,
  );
  try {
    const wallpaper = page.getByRole("button", { name: "Wallpaper", exact: true });
    await wallpaper.click();
    const closeGallery = page.getByRole("button", { name: "Close gallery" });
    await expect.element(closeGallery).toBeVisible();
    const gallery = page.getByRole("dialog", { name: "Wallpaper Gallery" }).element();
    await expect
      .poll(() => gallery.getBoundingClientRect().top)
      .toBeGreaterThanOrEqual(captionBottom);
    await expect
      .poll(() => {
        const button = closeGallery.element();
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      })
      .toBe(true);
    await page.getByRole("button", { name: "Add Custom", exact: true }).click();
    await expect.element(page.getByRole("heading", { name: "Add custom wallpaper" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(closeGallery).toBeVisible();
    await closeGallery.click();
    await expect.element(wallpaper).toHaveFocus();

    await page.getByRole("button", { name: "Make it yours" }).click();
    await page.getByRole("button", { name: "Choose appearance", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Enter Tabs" })).toBeVisible();
    await page.getByRole("button", { name: "Back to previous setup step" }).click();
    await expect
      .element(page.getByRole("button", { name: "Choose appearance", exact: true }))
      .toBeVisible();
  } finally {
    await view.unmount();
    if (original) Object.defineProperty(navigator, "windowControlsOverlay", original);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
    vi.unstubAllGlobals();
    await page.viewport(viewport.width, viewport.height);
  }
});

it.each([
  [560, 413],
  [659, 486],
  [791, 584],
  [1318, 973],
] as const)("keeps the current setup step in view on Windows at %i × %i", async (width, height) => {
  const viewport = [window.innerWidth, window.innerHeight] as const;
  await page.viewport(width, height);
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  const original = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: () => ({ x: 0, y: 0, width: width - 138, height: 36 }),
  });
  Object.defineProperty(navigator, "windowControlsOverlay", { value: overlay, configurable: true });
  const view = await render(
    <AppAtomRegistryProvider>
      <div className="fixed inset-0 flex h-screen w-screen bg-background">
        <WelcomeWizard />
      </div>
    </AppAtomRegistryProvider>,
  );
  try {
    await document.fonts.ready;
    const header = page.getByRole("banner", { name: "Setup controls" }).element();
    const checkStep = async (title: string, image?: string) => {
      const heading = document.getElementById(title)!;
      const card = heading.closest("section")!;
      await expect
        .poll(() => {
          const bounds = card.getBoundingClientRect();
          return Math.abs(bounds.left + bounds.right - width);
        })
        .toBeLessThan(2);
      const bounds = card.getBoundingClientRect();
      const controls = header.getBoundingClientRect();
      expect(controls.top >= 36 || controls.right <= width - 138).toBe(true);
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(width);
      expect(bounds.top).toBeGreaterThanOrEqual(controls.bottom);
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
      expect(heading.getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
      for (let ancestor = card.parentElement; ancestor; ancestor = ancestor.parentElement) {
        expect(ancestor.scrollTop).toBe(0);
      }
      if (height >= 900) expect(bounds.bottom).toBeLessThanOrEqual(height);
      if (width === 791 && image === "welcome") {
        const tools = page.getByRole("group", { name: "Explore project tools" }).element();
        const buttons = tools.querySelectorAll("button");
        expect(buttons).toHaveLength(5);
        expect(tools.scrollWidth).toBeLessThanOrEqual(tools.clientWidth);
        const row = tools.getBoundingClientRect();
        for (const button of buttons) {
          const rect = button.getBoundingClientRect();
          expect(rect.left).toBeGreaterThanOrEqual(row.left);
          expect(rect.right).toBeLessThanOrEqual(row.right);
        }
        const labels = card.querySelectorAll('[data-slot="workspace-project-tab"] > span');
        expect(labels.length).toBeGreaterThan(1);
        for (const label of labels) {
          expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
        }
      }
      if (image && width === 560) {
        await page.screenshot({ path: `__screenshots__/setup/compact-${image}.png` });
      }
    };
    const advance = async (name: string, title: string, image?: string) => {
      const button = page.getByRole("button", { name, exact: true }).element() as HTMLButtonElement;
      button.focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => document.activeElement?.id).toBe(title);
      await checkStep(title, image);
    };
    await checkStep("welcome-overview-title", "welcome");
    await advance("Make it yours", "setup-icon-title", "icon");
    await advance("Choose appearance", "setup-appearance-title", "appearance");
    await advance("Back to previous setup step", "setup-icon-title");
    await advance("Back to previous setup step", "welcome-overview-title");
  } finally {
    await view.unmount();
    if (original) Object.defineProperty(navigator, "windowControlsOverlay", original);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
    vi.unstubAllGlobals();
    await page.viewport(...viewport);
  }
});
