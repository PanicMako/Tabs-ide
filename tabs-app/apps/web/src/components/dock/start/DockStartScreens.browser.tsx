import "../../../index.css";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  dockCalls,
  findDockOverflow,
  mountDockFixture,
  resetDockFixture,
} from "../dockTestHarness";
import type { ScriptSuggestion } from "../scriptSuggestions";
import { previewTheme, restoreThemeSnapshot, snapshotThemeState } from "../../../hooks/useTheme";
import { isMacPlatform } from "../../../lib/utils";

const script = (name: string, detail: string, runner = "bun run"): ScriptSuggestion => ({
  name,
  command: `${runner} ${name}`,
  detail,
});

const FEW: ScriptSuggestion[] = [
  script("dev", "turbo run dev --parallel"),
  script("test", "vitest run"),
  script("lint", "oxlint . && prettier --check ."),
  script("build", "turbo run build"),
];

/** A monorepo with many similarly named scripts. */
const MANY: ScriptSuggestion[] = [
  script("dev:web", "vite --port 5173"),
  script("dev:api", "bun run --watch src/server.ts"),
  script("dev:docs", "astro dev"),
  script("dev:worker", "wrangler dev"),
  script("test", "vitest run"),
  script("test:web", "vitest run --project web"),
  script("test:api", "vitest run --project api"),
  script("test:e2e", "playwright test"),
  script("typecheck", "tsc --noEmit"),
  script("lint", "oxlint ."),
  script("lint:fix", "oxlint . --fix"),
  script("build", "turbo run build"),
  script("build:web", "vite build"),
  script("build:api", "tsup src/server.ts"),
  script("db:migrate", "drizzle-kit migrate"),
  script("db:studio", "drizzle-kit studio"),
  script("clean", "rm -rf dist .turbo"),
];

type DataState = "loading" | "many" | "none" | "few";
const DATA: Record<DataState, () => Promise<ScriptSuggestion[]>> = {
  loading: () => new Promise<ScriptSuggestion[]>(() => {}),
  many: async () => MANY,
  none: async () => [],
  few: async () => FEW,
};

async function settle(ms = 500) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function mountStart(data: DataState = "few", height = 900) {
  resetDockFixture();
  const view = await mountDockFixture("empty", height, { loadSuggestions: DATA[data] });
  if (data !== "loading") await settle(450);
  return view;
}

beforeEach(() => {
  resetDockFixture();
});

describe("the start screen", () => {
  {
    for (const data of ["loading", "many", "none", "few"] as const) {
      it(`renders ${data} without overflow`, async () => {
        const view = await mountStart(data);
        try {
          await expect
            .element(page.getByRole("button", { name: "Open a terminal" }).first())
            .toBeVisible();
          expect(findDockOverflow()).toEqual([]);
          await page.viewport(960, 700);
          await settle(200);
          expect(findDockOverflow()).toEqual([]);
        } finally {
          await page.viewport(1280, 900);
          await view.unmount();
        }
      });
    }

    it(`keeps a plain terminal and the preset editor reachable`, async () => {
      const view = await mountStart();
      try {
        await page.getByRole("button", { name: "Open a terminal" }).first().click();
        expect(dockCalls.terminal).toHaveBeenCalledTimes(1);
        await page.getByRole("button", { name: "Create a preset" }).first().click();
        expect(dockCalls.add).toHaveBeenCalledTimes(1);
        expect(dockCalls.run).not.toHaveBeenCalled();
      } finally {
        await view.unmount();
      }
    });
  }
});

describe("Prompt", () => {
  it("keeps command shortcuts clear of results and groups their keys when wrapping", async () => {
    await page.viewport(360, 700);
    const view = await mountStart("none", 700);
    try {
      const input = page.getByRole("combobox", { name: "Run a command in acme" });
      const hints = page.getByRole("list", { name: "Command shortcuts" }).element();
      const emptyNote = page.getByText(/No scripts found in this project/).element();
      const topOfHints = () => hints.getBoundingClientRect().top;
      expect(topOfHints() - emptyNote.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(8);

      await input.fill("echo hello");
      const results = page.getByRole("listbox", { name: "Commands" }).element();
      const available = hints.getBoundingClientRect();
      expect(available.top - results.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(8);
      expect(input.element().getAttribute("aria-describedby")).toBe(hints.id);

      const shortcuts = [...hints.querySelectorAll("li")];
      expect(shortcuts).toHaveLength(4);
      expect(shortcuts[2]!.querySelector("kbd")!.textContent).toBe(
        isMacPlatform(navigator.platform) ? "⌘" : "Ctrl",
      );
      expect(
        new Set(shortcuts.map((item) => Math.round(item.getBoundingClientRect().top))).size,
      ).toBeGreaterThan(1);
      for (const shortcut of shortcuts) {
        const label = shortcut.querySelector("span")!.getBoundingClientRect();
        const lastKey = [...shortcut.querySelectorAll("kbd")].at(-1)!.getBoundingClientRect();
        expect(label.left - lastKey.right).toBeGreaterThanOrEqual(4);
        expect(label.right).toBeLessThanOrEqual(available.right + 1);
      }
      expect(findDockOverflow()).toEqual([]);
    } finally {
      await view.unmount();
      await page.viewport(1280, 900);
    }
  });

  it("runs the first script on Enter, arrows choose, Command+Enter keeps", async () => {
    const view = await mountStart("few");
    try {
      const input = page.getByRole("combobox", { name: "Run a command in acme" });
      await expect.element(input).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      expect(dockCalls.runCommand).toHaveBeenLastCalledWith("bun run dev");
      await userEvent.keyboard("{ArrowDown}{Enter}");
      expect(dockCalls.runCommand).toHaveBeenLastCalledWith("bun run test");
      await userEvent.keyboard("{ArrowDown}{Meta>}{Enter}{/Meta}");
      expect(dockCalls.createPreset).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: "test", commands: ["bun run test"] }),
      );
    } finally {
      await view.unmount();
    }
  });

  it("filters, runs a typed command and completes with Tab", async () => {
    const view = await mountStart("few");
    try {
      const input = page.getByRole("combobox", { name: "Run a command in acme" });
      await input.fill("lin");
      await expect.element(page.getByRole("option", { name: /bun run lint/ })).toBeVisible();
      await userEvent.keyboard("{ArrowDown}{Tab}");
      await expect.element(input).toHaveValue("bun run lint");
      await input.fill("ls -la");
      await userEvent.keyboard("{Enter}");
      expect(dockCalls.runCommand).toHaveBeenLastCalledWith("ls -la");
      await page
        .getByRole("button", { name: "Save lint as a preset" })
        .click()
        .catch(() => {});
    } finally {
      await view.unmount();
    }
  });
});

describe("screenshots", () => {
  {
    it(`prompt in every state`, { timeout: 240_000 }, async () => {
      const original = snapshotThemeState();
      const failures: Record<string, string[]> = {};
      try {
        for (const [width, height] of [
          [1440, 900],
          [960, 700],
        ] as const) {
          for (const theme of ["true-black", "tabs-light"] as const) {
            for (const data of ["loading", "many", "none", "few"] as const) {
              previewTheme(theme);
              await page.viewport(width, height);
              const view = await mountStart(data, height);
              await settle(300);
              const name = `prompt-${data}-${theme === "true-black" ? "dark" : "light"}-${width}`;
              const found = findDockOverflow();
              if (found.length) failures[name] = found;
              await page.screenshot({ path: `../__screenshots__/dock-start/${name}.png` });
              await view.unmount();
            }
          }
        }
      } finally {
        restoreThemeSnapshot(original);
        await page.viewport(1280, 900);
      }
      expect(failures).toEqual({});
    });
  }
});
