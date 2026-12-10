import "../../index.css";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { previewTheme, restoreThemeSnapshot, snapshotThemeState } from "../../hooks/useTheme";
import {
  dockCalls,
  emitDockOutput,
  findDockOverflow,
  mountDockFixture,
  resetDockFixture,
} from "./dockTestHarness";
import { publishDockTerminalSelection, type DockTerminalSelection } from "./dockTerminalSelection";
import { useDockPaneLayouts } from "./dockLayoutStore";
import { LAYOUT_PRESETS, computeLayout, presetTree, type DropZone } from "./dockLayout";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Publishes once a design has mounted and is listening (lazy designs take a moment). */
async function publish(selection: DockTerminalSelection) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (publishDockTerminalSelection(selection)) return;
    await sleep(50);
  }
  throw new Error("nothing is listening for terminal selections");
}
const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

async function mountClips(state: "busy" | "empty" | "shell" = "busy", width = 1440) {
  window.localStorage.removeItem("tabs:dock-clips:v1");
  window.localStorage.removeItem("tabs:dock-clips-layout:v1");
  resetDockFixture();
  useDockPaneLayouts.setState({ layouts: {} });
  await page.viewport(width, 900);
  return mountDockFixture(state, 900);
}

const pane = (name: string) => page.getByRole("group", { name: `${name} pane`, exact: true });
const paneEls = () => [...document.querySelectorAll<HTMLElement>("[data-pane-id]")];
const paneEl = (id: string) =>
  document.querySelector<HTMLElement>(`[data-terminal-id="${id}"]`)!.getBoundingClientRect();
const grid = () => document.querySelector<HTMLElement>(".dock-clips-grid")!;

function fire(target: EventTarget, type: string, x: number, y: number, init: object = {}) {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
      pointerId: 7,
      pointerType: "mouse",
      isPrimary: true,
      ...init,
    }),
  );
}

/** Where a drop zone is inside a pane, as a point. */
function zonePoint(rect: DOMRect, zone: DropZone) {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return {
    left: [rect.left + 10, cy],
    right: [rect.right - 10, cy],
    top: [cx, rect.top + 10],
    bottom: [cx, rect.bottom - 10],
    center: [cx, cy],
  }[zone] as [number, number];
}

/** Drags a tab to a zone of a pane with real pointer events. `hold` keeps the pointer down. */
async function dragTab(
  terminalId: string,
  targetTerminalId: string,
  zone: DropZone,
  hold = false,
  source?: HTMLElement,
) {
  const tab = source ?? document.querySelector<HTMLElement>(`[data-terminal-tab="${terminalId}"]`)!;
  const from = tab.getBoundingClientRect();
  const startX = from.left + from.width / 2;
  const startY = from.top + from.height / 2;
  fire(tab, "pointerdown", startX, startY);
  fire(window, "pointermove", startX + 12, startY + 12);
  const [x, y] = zonePoint(paneEl(targetTerminalId), zone);
  fire(window, "pointermove", x, y);
  await frame();
  await frame();
  if (!hold) fire(window, "pointerup", x, y);
  await frame();
  return [x, y] as const;
}

async function arrange(label: RegExp | string) {
  await page.getByRole("button", { name: "Arrange terminals" }).click();
  await page.getByRole("menuitemradio", { name: label }).click();
  await sleep(250);
}

function expectPaneGeometry(presetId: string) {
  const expected = computeLayout(presetTree(presetId)).panes;
  const box = grid().getBoundingClientRect();
  const actual = paneEls();
  expect(actual.length).toBe(expected.length);
  expected.forEach(({ rect }, index) => {
    const el = actual[index]!.getBoundingClientRect();
    expect(Math.abs(el.left - (box.left + rect.x * box.width))).toBeLessThan(3);
    expect(Math.abs(el.top - (box.top + rect.y * box.height))).toBeLessThan(3);
    expect(Math.abs(el.width - rect.w * box.width)).toBeLessThan(3);
    expect(Math.abs(el.height - rect.h * box.height)).toBeLessThan(3);
  });
}

describe("Dock: tabs", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tabs:dock-clips:v1");
  });

  it("starts as tabs and one terminal, with nothing about layouts on screen", async () => {
    const view = await mountClips();
    try {
      const tabs = page.getByRole("tab");
      await expect.element(tabs.first()).toBeVisible();
      expect(document.querySelectorAll('[role="tab"]').length).toBe(5);
      await expect
        .element(page.getByRole("tab", { name: "API server", exact: true }))
        .toHaveAttribute("aria-selected", "true");
      expect(paneEls().length).toBe(1);
      expect(document.querySelectorAll('[role="separator"]').length).toBe(0);
      // No permanent split buttons: the pane tools show only while you hover the pane.
      const cluster = document.querySelector<HTMLElement>(".dock-clips-pane-tools")!;
      if (!cluster.closest(".dock-clips-pane")!.matches(":hover"))
        expect(getComputedStyle(cluster).display).toBe("none");
      // Clips stays quiet: the tray is folded away until there is something in it.
      expect(document.querySelector(".dock-clips-tray")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("shows a tab in the focused pane and marks the active tab", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("tab", { name: "Unit tests", exact: true }).click();
      await expect
        .element(page.getByRole("tab", { name: "Unit tests", exact: true }))
        .toHaveAttribute("aria-selected", "true");
      expect(paneEls().length).toBe(1);
      expect(document.querySelector("[data-terminal-id]")!.getAttribute("data-terminal-id")).toBe(
        "tests",
      );
      await expect
        .element(page.getByRole("button", { name: "Select line 8, error", exact: true }))
        .toBeVisible();
      expect(dockCalls.activate).toHaveBeenCalledWith("tests");
    } finally {
      await view.unmount();
    }
  });

  it("lists every terminal in an overflow menu when tabs do not fit", async () => {
    const view = await mountClips("busy", 620);
    try {
      const menu = page.getByRole("button", { name: "All terminals (5)" });
      await expect.element(menu).toBeVisible();
      await menu.click();
      await page.getByRole("menuitem", { name: /Typecheck/ }).click();
      await expect
        .element(page.getByRole("tab", { name: "Typecheck", exact: true }))
        .toHaveAttribute("aria-selected", "true");
    } finally {
      await view.unmount();
    }
  });

  it("closes a terminal tab after confirming, and the pane follows", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Close API server terminal" }).click();
      await expect.element(page.getByRole("alertdialog")).toBeVisible();
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect.poll(() => dockCalls.stop.mock.calls.length).toBe(1);
      expect(dockCalls.stop).toHaveBeenCalledWith("api");
      await expect.poll(() => document.querySelectorAll('[role="tab"]').length).toBe(4);
      expect(paneEls().length).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("dismisses a ready or finished preset tab and can reopen the saved preset", async () => {
    const view = await mountClips();
    try {
      const tab = page.getByRole("tab", { name: /^Database studio/ });
      await tab.click();
      const dbPane = pane("Database studio with a deliberately long preset name");
      await expect.element(dbPane.getByText("Ready to run")).toBeVisible();
      await expect
        .element(dbPane.getByRole("button", { name: /^Run preset Database/ }))
        .toBeEnabled();
      await page.getByRole("button", { name: /^Close Database studio/ }).click();
      await expect.element(tab).not.toBeInTheDocument();
      expect(dockCalls.stop).not.toHaveBeenCalled();

      await page.getByRole("tab", { name: "Unit tests", exact: true }).hover();
      await page.getByRole("button", { name: "Close Unit tests terminal" }).click();
      await expect
        .element(page.getByRole("tab", { name: "Unit tests", exact: true }))
        .not.toBeInTheDocument();
      expect(page.getByRole("alertdialog").query()).toBeNull();
      expect(dockCalls.stop).toHaveBeenCalledWith("tests");

      await page.getByRole("button", { name: /^Select Database studio/ }).click();
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      expect(dockCalls.run).not.toHaveBeenCalled();
      expect(dockCalls.delete).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("starts and stops things from the pane and the sidebar", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Stop API server", exact: true }).first().click();
      await expect.element(page.getByRole("alertdialog")).toBeVisible();
      expect(dockCalls.stop).not.toHaveBeenCalled();
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect.poll(() => dockCalls.stop.mock.calls.length).toBe(1);
      expect(dockCalls.stop).toHaveBeenCalledWith("api");
      await page.getByRole("tab", { name: /^Database studio/ }).click();
      await page
        .getByRole("button", { name: /^Run Database studio/ })
        .first()
        .click();
      expect(dockCalls.run).toHaveBeenCalledWith("db");
      const globalMenu = page.getByRole("button", { name: "More Dock actions" });
      const sidebar = page.getByRole("complementary", { name: "Dock presets" });
      expect(sidebar.getByRole("button", { name: "Start all presets" }).query()).toBeNull();
      expect(sidebar.getByRole("button", { name: "Stop all running" }).query()).toBeNull();
      await globalMenu.click();
      await expect.element(page.getByRole("menuitem", { name: "Stop all running" })).toBeEnabled();
      await page.getByRole("menuitem", { name: "Start all presets" }).click();
      await page.getByRole("button", { name: "Run a command…", exact: true }).click();
      await page.getByPlaceholder("Run a command…").fill("bun run lint");
      await userEvent.keyboard("{Enter}");
      expect(dockCalls.runCommand).toHaveBeenCalledWith("bun run lint");
    } finally {
      await view.unmount();
    }
  });

  it("shows where a command serves", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("tab", { name: "Web app", exact: true }).click();
      await page
        .getByRole("button", { name: /^Open Web app at localhost:5173/ })
        .first()
        .click();
      expect(dockCalls.preview).toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("renders the terminal only in the Live view, once", async () => {
    const view = await mountClips();
    try {
      await expect
        .element(page.getByRole("button", { name: "Select line 6, error", exact: true }))
        .toBeVisible();
      expect(document.querySelectorAll("[data-fixture-terminal]").length).toBe(0);
      await page.getByRole("radio", { name: "Live API server", exact: true }).click();
      await expect.poll(() => document.querySelectorAll("[data-fixture-terminal]").length).toBe(1);
      await page.getByRole("radio", { name: "Read API server", exact: true }).click();
      await expect.poll(() => document.querySelectorAll("[data-fixture-terminal]").length).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});

function FocusableDockTerminal({
  id,
  focusRequestId,
}: {
  id: string;
  focusRequestId: number | undefined;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusRequestId !== undefined) input.current?.focus();
  }, [focusRequestId]);
  return <textarea ref={input} aria-label={`Terminal input ${id}`} />;
}

it("routes typing to each selected split terminal and preserves Live as commands print", async () => {
  resetDockFixture();
  await page.viewport(1440, 900);
  const view = await mountDockFixture("shell", 900, {
    terminalIds: ["shell", "command"],
    runningIds: ["command"],
    renderTerminal: (id, focusRequestId) => (
      <FocusableDockTerminal id={id} focusRequestId={focusRequestId} />
    ),
  });
  try {
    const shellTab = page.getByRole("tab", { name: "zsh", exact: true });
    const commandTab = page.getByRole("tab", { name: "command", exact: true });
    const shell = page.getByRole("textbox", { name: "Terminal input shell" });
    const command = page.getByRole("textbox", { name: "Terminal input command" });
    await commandTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open to the right" }).click();
    await expect.element(command).toBeVisible();

    await shellTab.click();
    await expect.element(shell).toHaveFocus();
    await userEvent.keyboard("first");
    await commandTab.click();
    await expect.element(command).toHaveFocus();
    emitDockOutput("command", "More command output\r\n");
    await userEvent.keyboard("second");
    await expect.element(command).toHaveValue("second");
    await expect.element(shell).toHaveValue("first");

    await shell.click();
    await expect.element(shellTab).toHaveAttribute("aria-selected", "true");
    await expect.element(shell).toHaveFocus();
  } finally {
    await view.unmount();
  }
});

it("opens the command launcher without shrinking the terminal and dismisses it after running", async () => {
  const view = await mountClips("shell");
  try {
    const before = grid().getBoundingClientRect();
    const launch = page.getByRole("button", { name: "Run a command…" });
    await launch.click();
    const field = page.getByRole("textbox", { name: "Run a command in acme" });
    await expect.element(field).toHaveFocus();
    expect(grid().getBoundingClientRect().height).toBe(before.height);
    expect(grid().getBoundingClientRect().top).toBe(before.top);
    await field.fill("bun run lint");
    await userEvent.keyboard("{Escape}");
    await expect.element(launch).toHaveFocus();
    expect(dockCalls.runCommand).not.toHaveBeenCalled();
    await launch.click();
    await expect.element(field).toHaveValue("bun run lint");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).not.toBeInTheDocument();
    expect(dockCalls.runCommand).toHaveBeenCalledWith("bun run lint");
  } finally {
    await view.unmount();
  }
});

it.each(["empty", "busy"] as const)(
  "keeps both ends of the Dock command editor clear in the %s workspace",
  async (state) => {
    const view = await mountClips(state, state === "empty" ? 640 : 1280);
    try {
      if (state === "busy") {
        await page.getByRole("button", { name: "Run a command…", exact: true }).click();
      }
      const field = page.getByRole(state === "empty" ? "combobox" : "textbox", {
        name: "Run a command in acme",
      });
      await expect.element(field).toBeVisible();
      const input = field.element() as HTMLInputElement;
      expect(getComputedStyle(input).borderRadius).toBe("0px");
      expect(getComputedStyle(input.parentElement!).borderRadius).toBe("36px");

      await field.fill("run");
      await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}bun ");
      await expect.element(field).toHaveValue("bun run");
      await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight} test");
      await expect.element(field).toHaveValue("bun run test");
      await expect.element(field).toHaveFocus();
    } finally {
      await view.unmount();
    }
  },
);

describe("Dock: the presets sidebar", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tabs:dock-clips:v1");
  });

  const sidebar = () => document.querySelector<HTMLElement>(".dock-services")!;

  it("is the presets column: groups, status lines, urls and row actions", async () => {
    const view = await mountClips();
    try {
      await expect.element(page.getByRole("complementary", { name: "Dock presets" })).toBeVisible();
      expect(sidebar().querySelector(".dock-rail")).toBeNull();
      expect(sidebar().querySelector('[aria-label="Running presets"]')).not.toBeNull();
      expect(sidebar().textContent).toMatch(/Running ·/);
      expect(sidebar().textContent).toContain("localhost:5173");
      await expect.element(page.getByRole("button", { name: "Run a command…" })).toBeVisible();
      const creation = page.getByRole("group", { name: "Create in Dock" });
      for (const name of ["New preset", "New terminal"]) {
        await expect.element(creation.getByRole("button", { name })).toBeVisible();
      }
      await expect
        .element(page.getByRole("tab", { name: "API server", exact: true }))
        .toBeVisible();
      // The old Commands menu is gone from the tab strip.
      expect(page.getByRole("button", { name: "Commands", exact: true }).query()).toBeNull();
      expect(findDockOverflow()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it.each([1440, 640])(
    "creates presets and terminals from the left panel at %s px",
    async (width) => {
      const view = await mountClips("busy", width);
      try {
        const leftPanel = page.getByRole("complementary", { name: "Dock presets" });
        if (width === 640) {
          const create = leftPanel.getByRole("button", { name: "Create in Dock" });
          await create.click();
          await page.getByRole("menuitem", { name: "New preset" }).click();
          await create.click();
          await page.getByRole("menuitem", { name: "New terminal" }).click();
        } else {
          const create = leftPanel.getByRole("group", { name: "Create in Dock" });
          await create.getByRole("button", { name: "New preset" }).click();
          await create.getByRole("button", { name: "New terminal" }).click();
        }
        expect(dockCalls.add).toHaveBeenCalledOnce();
        expect(dockCalls.terminal).toHaveBeenCalledOnce();
        expect(
          page.getByRole("main").getByRole("button", { name: "New Dock terminal" }).query(),
        ).toBeNull();
        expect(findDockOverflow()).toEqual([]);
      } finally {
        await view.unmount();
      }
    },
  );

  it("shows short stable labels for unnamed terminals in the strip and sidebar", async () => {
    resetDockFixture();
    await page.viewport(1440, 900);
    const first = "terminal-970820c2-94df-4494-91bb-0d4dc6d8be7f";
    const second = "terminal-7acdbbc8-a82d-4f59-b6ab-f81a5b880fc5";
    const presets = ["web", "api", "tests", "types"];
    const tabs = page.getByRole("tablist", { name: "Dock terminals" });
    const left = page.getByRole("complementary", { name: "Dock presets" });
    const view = await mountDockFixture("busy", 900, { terminalIds: [...presets, first, second] });
    try {
      // Wait for the host snapshots, which use the generated IDs as raw labels.
      const firstTab = tabs.getByRole("tab", { name: "Terminal 1", exact: true });
      await expect
        .poll(() => Boolean(firstTab.query()?.querySelector('[data-status="shell"]')))
        .toBe(true);
      await expect
        .element(tabs.getByRole("tab", { name: "Terminal 2", exact: true }))
        .toBeVisible();
      await expect
        .element(tabs.getByRole("tab", { name: "API server", exact: true }))
        .toBeVisible();
      await expect
        .element(left.getByRole("button", { name: "Terminal 1", exact: true }))
        .toBeVisible();
      await left.getByRole("button", { name: "Terminal 2", exact: true }).click();
      expect(dockCalls.activate).toHaveBeenCalledWith(second);
    } finally {
      await view.unmount();
    }

    const reopened = await mountDockFixture("busy", 900, { terminalIds: [...presets, second] });
    try {
      await expect
        .element(tabs.getByRole("tab", { name: "Terminal 2", exact: true }))
        .toBeVisible();
      await expect
        .element(left.getByRole("button", { name: "Terminal 2", exact: true }))
        .toBeVisible();
      expect(tabs.getByRole("tab", { name: "Terminal 1", exact: true }).query()).toBeNull();
    } finally {
      await reopened.unmount();
    }
  });

  it("offers preset help on demand and keeps shell actions alongside the terminal", async () => {
    const view = await mountClips("shell");
    try {
      const sidebar = page.getByRole("complementary", { name: "Dock presets" });
      const explanation = page.getByText("Save commands you run often.", { exact: false });
      expect(explanation.query()).toBeNull();
      expect(sidebar.getByText("Presets keep the commands", { exact: false }).query()).toBeNull();
      const help = sidebar.getByRole("button", { name: "About presets" });
      await help.click();
      await expect.element(explanation).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(help).toHaveFocus();
      await expect.element(explanation).not.toBeInTheDocument();
      await expect
        .element(sidebar.getByRole("button", { name: "Save dev as a preset" }))
        .toBeVisible();

      const terminals = sidebar.getByRole("region", { name: "Open terminals" });
      await expect
        .element(terminals.getByRole("button", { name: "zsh", exact: true }))
        .toBeVisible();
      expect(terminals.getByRole("button", { name: "Run zsh" }).query()).toBeNull();
      await terminals.getByRole("button", { name: "Close zsh", exact: true }).click();
      await expect.element(page.getByRole("alertdialog")).toBeVisible();
      expect(dockCalls.stop).not.toHaveBeenCalled();
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      expect(dockCalls.stop).toHaveBeenCalledWith("shell");
    } finally {
      await view.unmount();
    }
  });

  it("shows a terminal when its row is clicked", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Select Unit tests preset" }).click();
      await expect
        .element(page.getByRole("tab", { name: "Unit tests", exact: true }))
        .toHaveAttribute("aria-selected", "true");
      expect(document.querySelector('[data-terminal-id="tests"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("splits when a row is dragged onto a pane edge, like a tab", async () => {
    const view = await mountClips();
    try {
      const row = sidebar().querySelector<HTMLElement>('[aria-label="Select Unit tests preset"]')!;
      await dragTab("tests", "api", "right", true, row);
      expect(document.querySelector<HTMLElement>(".dock-clips-drop")!.dataset.zone).toBe("right");
      fire(window, "pointerup", ...zonePoint(paneEl("api"), "right"));
      await expect.poll(() => paneEls().length).toBe(2);
      await sleep(250);
      expect(paneEl("tests").left).toBeGreaterThan(paneEl("api").left + 100);
    } finally {
      await view.unmount();
    }
  });

  it("edits and deletes a preset from its row, and runs it from the rail menu", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Select Unit tests preset" }).hover();
      const edit = page.getByRole("button", { name: "Edit Unit tests preset" });
      const remove = page.getByRole("button", { name: "Delete Unit tests preset" });
      const run = sidebar().querySelector('[aria-label="Run Unit tests"]')!;
      const actionTop = run.getBoundingClientRect().top;
      expect(edit.element().getBoundingClientRect().top).toBe(actionTop);
      expect(remove.element().getBoundingClientRect().top).toBe(actionTop);
      await edit.click();
      expect(dockCalls.manage).toHaveBeenCalledWith("tests");
      await remove.click();
      expect(dockCalls.delete).toHaveBeenCalledWith("tests");
      await page.getByRole("button", { name: "Collapse presets" }).click();
      await expect.poll(() => document.querySelectorAll(".dock-rail-item").length).toBe(5);
      await page.getByRole("button", { name: /^Database studio/ }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Run" }).click();
      expect(dockCalls.run).toHaveBeenCalledWith("db");
    } finally {
      await view.unmount();
    }
  });

  it("collapses to a rail of icons and remembers it", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Collapse presets" }).click();
      await expect.poll(() => document.querySelectorAll(".dock-rail-item").length).toBe(5);
      await expect.poll(() => sidebar().getBoundingClientRect().width).toBeLessThanOrEqual(53);
      expect(findDockOverflow()).toEqual([]);
      await view.unmount();
      // Same project, mounted again: still a rail (the layout store is not reset).
      const again = await mountDockFixture("busy", 900);
      try {
        await expect.poll(() => document.querySelectorAll(".dock-rail-item").length).toBe(5);
        await page.getByRole("button", { name: "Expand presets" }).click();
        await expect.poll(() => document.querySelector(".dock-rail")).toBeNull();
        await expect
          .element(page.getByRole("button", { name: "Select Unit tests preset" }))
          .toBeVisible();
      } finally {
        await again.unmount();
      }
    } finally {
      await view.unmount().catch(() => {});
    }
  });
});

describe("Dock: arranging terminals", () => {
  it("applies every preset with the right number of panes and the right shape", async () => {
    const view = await mountClips();
    try {
      for (const preset of LAYOUT_PRESETS) {
        await arrange(new RegExp(`^${preset.label}`));
        await expect.poll(() => paneEls().length).toBe(preset.panes);
        expectPaneGeometry(preset.id);
        // Every terminal on screen is in exactly one pane.
        const shown = [...document.querySelectorAll("[data-terminal-id]")].map((el) =>
          el.getAttribute("data-terminal-id"),
        );
        expect(new Set(shown).size).toBe(shown.length);
        expect(findDockOverflow()).toEqual([]);
      }
    } finally {
      await view.unmount();
    }
  });

  it("disables presets that need more terminals, and says why", async () => {
    const view = await mountClips("shell");
    try {
      await page.getByRole("button", { name: "Arrange terminals" }).click();
      const quarters = page.getByRole("menuitemradio", { name: /Four quarters/ });
      await expect.element(quarters).toHaveAttribute("aria-disabled", "true");
      await expect.element(quarters).toHaveTextContent("Open 4 terminals to use this");
      await expect.element(page.getByRole("menuitemradio", { name: /^Single/ })).toBeEnabled();
      await expect
        .element(page.getByRole("menuitemradio", { name: /^Single/ }))
        .toHaveAttribute("aria-checked", "true");
    } finally {
      await view.unmount();
    }
  });

  it("splits where you drop a tab, shows the drop zone, and keeps every tab", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right", true);
      const drop = document.querySelector<HTMLElement>(".dock-clips-drop")!;
      expect(drop.dataset.zone).toBe("right");
      expect(drop.textContent).toContain("Split to the right");
      // The drop preview covers the right half of the pane, in a neutral translucent box.
      const apiBox = paneEl("api");
      const dropBox = drop.getBoundingClientRect();
      expect(Math.abs(dropBox.left - (apiBox.left + apiBox.width / 2))).toBeLessThan(3);
      expect(getComputedStyle(drop).boxShadow).toBe("none");
      fire(window, "pointerup", ...zonePoint(apiBox, "right"));
      await expect.poll(() => paneEls().length).toBe(2);
      expect(document.querySelector(".dock-clips-drop")).toBeNull();
      await sleep(250);
      expect(paneEl("tests").left).toBeGreaterThan(paneEl("api").left);
      expect(document.querySelectorAll('[role="tab"]').length).toBe(5);
      expect(document.querySelectorAll('[role="separator"]').length).toBe(1);
      // Tabs on screen carry a pane marker; the focused pane's tab is the active one.
      expect(document.querySelectorAll(".dock-clips-tab-glyph").length).toBe(2);
      await expect
        .element(page.getByRole("tab", { name: "Unit tests", exact: true }))
        .toHaveAttribute("aria-selected", "true");
    } finally {
      await view.unmount();
    }
  });

  it("uses the full destination pane to swap two visible terminals and keeps their sizes", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right");
      await expect.poll(() => paneEls().length).toBe(2);
      await expect.element(page.getByRole("separator")).toHaveAttribute("aria-valuenow", "50");
      const divider = page.getByRole("separator").element() as HTMLElement;
      divider.focus();
      await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
      const leftPane = paneEl("api");
      const [edgeX, edgeY] = await dragTab("tests", "api", "right", true);
      const drop = () => document.querySelector<HTMLElement>(".dock-clips-drop");
      expect(drop()?.textContent).toBe("Swap terminals");
      expect(drop()!.getBoundingClientRect().width).toBeCloseTo(leftPane.width, 0);
      const [centerX, centerY] = zonePoint(leftPane, "center");
      fire(window, "pointermove", centerX, centerY);
      await frame();
      expect(drop()?.textContent).toBe("Swap terminals");
      fire(window, "pointerup", edgeX, edgeY);

      await expect.poll(() => paneEl("tests").left).toBeCloseTo(leftPane.left, 0);
      expect(paneEl("tests").width).toBeCloseTo(leftPane.width, 0);
      await expect
        .element(page.getByRole("tab", { name: "Unit tests", exact: true }))
        .toHaveAttribute("aria-selected", "true");
      const tab = page.getByRole("tab", { name: "Unit tests", exact: true });
      (tab.element() as HTMLElement).focus();
      await userEvent.keyboard("{Shift>}{F10}{/Shift}");
      await page.getByRole("menuitem", { name: "Swap terminals" }).click();
      await expect.poll(() => paneEl("api").left).toBeCloseTo(leftPane.left, 0);
    } finally {
      await view.unmount();
    }
  });

  it("uses the release point after a preview and ignores releases from another pointer", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right", true);
      const destination = paneEl("api");
      const center = zonePoint(destination, "center");
      fire(window, "pointerup", ...center, { pointerId: 8 });
      await frame();
      expect(document.querySelector(".dock-clips-drop")?.textContent).toBe("Split to the right");
      fire(window, "pointerup", ...center);
      await expect.element(pane("Unit tests")).toBeVisible();
      expect(paneEls().length).toBe(1);
      expect(document.querySelector(".dock-clips-drop")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("drags an already visible preset from the sidebar without starting a native drag", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right");
      const row = page.getByRole("button", { name: "Select Unit tests preset" });
      await expect.element(pane("Unit tests")).toBeVisible();
      const api = document.querySelector<HTMLElement>('[data-terminal-id="api"]')!;
      await userEvent.dragAndDrop(row, page.elementLocator(api));
      await expect.poll(() => paneEl("tests").left < paneEl("api").left).toBe(true);
      expect(paneEls().length).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  it("splits at every edge and replaces at the centre", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "bottom");
      await expect.poll(() => paneEls().length).toBe(2);
      await sleep(250);
      expect(paneEl("tests").top).toBeGreaterThan(paneEl("api").top + 100);
      await dragTab("types", "api", "left");
      await expect.poll(() => paneEls().length).toBe(3);
      await sleep(250);
      expect(paneEl("types").left).toBeLessThan(paneEl("api").left);
      await dragTab("web", "tests", "center");
      await sleep(250);
      expect(paneEls().length).toBe(3);
      expect(document.querySelector('[data-terminal-id="tests"]')).toBeNull();
      expect(document.querySelector('[data-terminal-id="web"]')).not.toBeNull();
      await dragTab("web", "api", "top");
      await sleep(250);
      expect(paneEl("web").top).toBeLessThan(paneEl("api").top);
    } finally {
      await view.unmount();
    }
  });

  it("cancels a drag with Escape and ignores a drop on a pane's own edges", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right", true);
      expect(document.querySelector(".dock-clips-drop")).not.toBeNull();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await frame();
      expect(document.querySelector(".dock-clips-drop")).toBeNull();
      expect(paneEls().length).toBe(1);
      await dragTab("api", "api", "right");
      expect(paneEls().length).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("opens a tab beside the focused pane from its context menu", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("tab", { name: "Typecheck", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Open to the right" }).click();
      await expect.poll(() => paneEls().length).toBe(2);
      await page.getByRole("tab", { name: "Unit tests", exact: true }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Open below" }).click();
      await expect.poll(() => paneEls().length).toBe(3);
    } finally {
      await view.unmount();
    }
  });

  it("resizes with a divider drag, evens out on double-click, and moves with the keyboard", async () => {
    const view = await mountClips();
    try {
      await arrange(/^Left and right/);
      const divider = document.querySelector<HTMLElement>('[role="separator"]')!;
      const before = paneEls()[0]!.getBoundingClientRect().width;
      const box = divider.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      fire(divider, "pointerdown", x, y);
      fire(divider, "pointermove", x + 120, y);
      await frame();
      fire(divider, "pointerup", x + 120, y);
      await sleep(200);
      const wider = paneEls()[0]!.getBoundingClientRect().width;
      expect(wider - before).toBeGreaterThan(100);
      // Squeezing never takes a pane below its minimum.
      const next = document
        .querySelector<HTMLElement>('[role="separator"]')!
        .getBoundingClientRect();
      fire(divider, "pointerdown", next.left + 2, y);
      fire(divider, "pointermove", next.left + 4000, y);
      fire(divider, "pointerup", next.left + 4000, y);
      await sleep(200);
      expect(paneEls()[1]!.getBoundingClientRect().width).toBeGreaterThan(60);
      await page.getByRole("separator", { name: "Resize panes" }).dblClick();
      await sleep(200);
      const a = paneEls()[0]!.getBoundingClientRect().width;
      const b = paneEls()[1]!.getBoundingClientRect().width;
      expect(Math.abs(a - b)).toBeLessThan(3);
      (document.querySelector('[role="separator"]') as HTMLElement).focus();
      await userEvent.keyboard("{ArrowRight}{ArrowRight}");
      await sleep(200);
      expect(paneEls()[0]!.getBoundingClientRect().width).toBeGreaterThan(a + 10);
      expect(
        document.querySelector('[role="separator"]')!.getAttribute("aria-valuenow"),
      ).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it("closes a pane so the neighbours take its space, and the tab stays", async () => {
    const view = await mountClips();
    try {
      await arrange(/^Three columns/);
      await expect.poll(() => paneEls().length).toBe(3);
      const middle = paneEls()[1]!.getAttribute("data-terminal-id")!;
      const label = document.querySelector(`[data-terminal-tab="${middle}"] span`)!.textContent!;
      await pane(label).hover();
      await page.getByRole("button", { name: `Close pane of ${label}` }).click();
      await expect.poll(() => paneEls().length).toBe(2);
      await sleep(250);
      const widths = paneEls().map((el) => el.getBoundingClientRect().width);
      expect(Math.abs(widths[0]! - widths[1]!)).toBeLessThan(3);
      expect(document.querySelectorAll('[role="tab"]').length).toBe(5);
      expect(dockCalls.stop).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("offers an empty pane a picker of terminals that are not on screen", async () => {
    const view = await mountClips();
    try {
      await pane("API server").hover();
      await page.getByRole("button", { name: "Split API server below" }).click();
      await expect.poll(() => paneEls().length).toBe(2);
      await expect.element(page.getByRole("group", { name: "Empty pane" })).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Show API server here" }))
        .not.toBeInTheDocument();
      await page.getByRole("button", { name: "Show Typecheck here" }).click();
      await expect.element(pane("Typecheck")).toBeVisible();
      expect(document.querySelector(".dock-clips-pane-empty")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("maximises a pane with a double-click and restores it with Escape", async () => {
    const view = await mountClips();
    try {
      await arrange(/^Left and right/);
      const header = document.querySelector<HTMLElement>(".dock-clips-pane-head")!;
      const r = header.getBoundingClientRect();
      header.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          clientX: r.left + 200,
          clientY: r.top + 10,
        }),
      );
      await sleep(200);
      expect(document.querySelectorAll("[data-covered]").length).toBe(1);
      const full = document.querySelector<HTMLElement>("[data-maximised]")!.getBoundingClientRect();
      expect(full.width).toBeGreaterThan(grid().getBoundingClientRect().width - 3);
      // Both terminals stay mounted while one is zoomed.
      expect(paneEls().length).toBe(2);
      (document.querySelector("[data-maximised] .dock-clips-num") as HTMLElement | null)?.focus();
      await userEvent.keyboard("{Escape}");
      await sleep(200);
      expect(document.querySelector("[data-maximised]")).toBeNull();
      expect(document.querySelector("[data-covered]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps the arrangement per project and drops panes whose terminals vanish", async () => {
    const first = await mountClips();
    try {
      await arrange(/^Left and right/);
      await expect.poll(() => paneEls().length).toBe(2);
    } finally {
      await first.unmount();
    }
    const second = await mountDockFixture("busy", 900);
    try {
      await expect.poll(() => paneEls().length).toBe(2);
    } finally {
      await second.unmount();
    }
    // A stored layout for terminals that no longer exist falls back to a single pane.
    resetDockFixture();
    useDockPaneLayouts.getState().set("fixture", {
      tree: {
        kind: "split",
        id: "s",
        dir: "row",
        ratios: [0.5, 0.5],
        children: [
          { kind: "pane", id: "a", terminalId: "gone-1" },
          { kind: "pane", id: "b", terminalId: "gone-2" },
        ],
      },
      focus: "a",
    });
    const third = await mountDockFixture("busy", 900);
    try {
      await expect.poll(() => paneEls().length).toBe(1);
      expect(document.querySelector("[data-terminal-id]")).not.toBeNull();
    } finally {
      await third.unmount();
    }
  });

  it("stores a damaged layout as a single pane", async () => {
    window.localStorage.setItem(
      "tabs:dock-clips-layout:v1",
      JSON.stringify({
        state: { layouts: { fixture: { tree: { kind: "wat" }, focus: 3 } } },
        version: 1,
      }),
    );
    resetDockFixture();
    await useDockPaneLayouts.persist.rehydrate();
    const view = await mountDockFixture("busy", 900);
    try {
      expect(paneEls().length).toBe(1);
    } finally {
      await view.unmount();
    }
  });
});

describe("Dock: reading, selecting and clipping", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tabs:dock-clips:v1");
  });

  it("sends exactly the selected lines to the agent", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Select line 6, error", exact: true }).click();
      await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{/Shift}");
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toHaveTextContent("4 lines");
      await page.getByRole("button", { name: "Add to chat" }).click();
      await expect.poll(() => dockCalls.agent.mock.calls.length).toBe(1);
      const text = dockCalls.agent.mock.calls[0]![0] as string;
      expect(text).toContain(
        [
          "TypeError: Cannot read properties of undefined (reading 'email')",
          "    at serializeUser (/Users/sam/acme/apps/api/src/routes/users.ts:57:31)",
          "    at handler (/Users/sam/acme/apps/api/src/routes/users.ts:22:12)",
          "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
        ].join("\n"),
      );
      expect(text).not.toContain("GET /users/42");
      expect(text).not.toContain("GET /users/77");
      // eslint-disable-next-line no-control-regex
      expect(text).not.toMatch(/\u001b/);
    } finally {
      await view.unmount();
    }
  });

  it("selects and clips in two different panes independently", async () => {
    const view = await mountClips();
    try {
      await dragTab("tests", "api", "right");
      await expect.poll(() => paneEls().length).toBe(2);
      await sleep(250);
      await pane("API server")
        .getByRole("button", { name: "Select line 6, error", exact: true })
        .click();
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toBeVisible();
      expect(document.querySelectorAll(".dock-clips-row[data-selected]").length).toBe(1);
      // Selecting in the second pane does not disturb the first.
      await pane("Unit tests")
        .getByRole("button", { name: "Select line 8, error", exact: true })
        .click();
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in Unit tests" }))
        .toBeVisible();
      expect(document.querySelectorAll(".dock-clips-row[data-selected]").length).toBe(2);
      await userEvent.keyboard("c");
      const tray = page.getByRole("complementary", { name: "Clip tray" });
      await expect.element(tray).toHaveTextContent("Unit tests · line 8");
      // The first pane still has its own selection, and its own bar.
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toBeVisible();
      await pane("API server")
        .getByRole("button", { name: "Select line 6, error", exact: true })
        .click({ modifiers: [] });
      await userEvent.keyboard("{Escape}");
      await pane("API server")
        .getByRole("button", { name: "Select line 6, error", exact: true })
        .click();
      await userEvent.keyboard("c");
      await expect.element(tray).toHaveTextContent("API server · line 6");
      expect(document.querySelectorAll(".dock-clips-row[data-selected]").length).toBe(0);
    } finally {
      await view.unmount();
    }
  });

  it("sends clips from two commands as one message with the note", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Select line 6, error", exact: true }).click();
      await userEvent.keyboard("c");
      await page.getByRole("tab", { name: "Unit tests", exact: true }).click();
      await page.getByRole("button", { name: /^Select line 8, error$/ }).click();
      await userEvent.keyboard("c");
      const tray = page.getByRole("complementary", { name: "Clip tray" });
      await expect.element(tray).toHaveTextContent("API server · line 6");
      await expect.element(tray).toHaveTextContent("Unit tests · line 8");
      await page
        .getByPlaceholder("What do you want the agent to do?")
        .fill("Fix both of these please");
      await page.getByRole("button", { name: "Add all to chat" }).click();
      await expect.poll(() => dockCalls.agent.mock.calls.length).toBe(1);
      const text = dockCalls.agent.mock.calls[0]![0] as string;
      expect(text.startsWith("Fix both of these please")).toBe(true);
      expect(text).toContain("From Dock · API server");
      expect(text).toContain("From Dock · Unit tests");
      expect(text).toContain("TypeError: Cannot read properties");
      expect(text).toContain("AssertionError: expected 1800 to be 2000");
      expect(text.indexOf("API server")).toBeLessThan(text.indexOf("Unit tests"));
      expect(dockCalls.agent.mock.calls.length).toBe(1);
    } finally {
      await view.unmount();
    }
  });

  it("clips a whole error block and steps through errors", async () => {
    const view = await mountClips();
    try {
      await page.getByRole("button", { name: "Select line 6, error", exact: true }).hover();
      await page.getByRole("button", { name: "Clip this error, lines 6–9" }).click();
      const tray = page.getByRole("complementary", { name: "Clip tray" });
      await expect.element(tray).toHaveTextContent("API server · lines 6–9");
      await page.getByRole("button", { name: /^Select next error in API server/ }).click();
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toHaveTextContent("4 lines");
      await page.getByRole("button", { name: /^Select next error in API server/ }).click();
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toHaveTextContent("3 lines");
    } finally {
      await view.unmount();
    }
  });

  it("scrolls while you drag a selection past the edge of the output", async () => {
    const view = await mountClips();
    try {
      emitDockOutput(
        "api",
        "\n" + Array.from({ length: 120 }, (_, index) => `GET /bulk/${index} 200 1ms`).join("\n"),
      );
      await expect
        .element(page.getByRole("button", { name: /^Select line 130/ }))
        .toBeInTheDocument();
      const scroller = document.querySelector<HTMLElement>('[role="log"]')!;
      scroller.scrollTop = 0;
      await sleep(100);
      const first = scroller.querySelector<HTMLElement>('[data-line="3"] button')!;
      const box = first.getBoundingClientRect();
      const bounds = scroller.getBoundingClientRect();
      fire(first, "pointerdown", box.left + 4, box.top + 4);
      await frame();
      fire(window, "pointermove", box.left + 4, bounds.bottom + 60);
      await sleep(700);
      fire(window, "pointerup", box.left + 4, bounds.bottom + 60);
      expect(scroller.scrollTop).toBeGreaterThan(150);
      await expect
        .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
        .toBeVisible();
      const count = Number(
        document
          .querySelector('[role="toolbar"] .dock-clips-bar-count')!
          .textContent!.match(/\d+/)![0],
      );
      expect(count).toBeGreaterThan(40);
      // The action bar sits under the output, never over it, so no selected line is covered.
      const bar = document.querySelector<HTMLElement>(".dock-clips-bar")!.getBoundingClientRect();
      expect(bar.top).toBeGreaterThanOrEqual(scroller.getBoundingClientRect().bottom - 1);
    } finally {
      await view.unmount();
    }
  });
});

describe("Dock: the clip tray", () => {
  beforeEach(() => {
    window.localStorage.removeItem("tabs:dock-clips:v1");
  });

  it("turns a selection made in a live terminal into a clip and opens the tray", async () => {
    const view = await mountClips();
    try {
      expect(document.querySelector(".dock-clips-tray")).toBeNull();
      await publish({
        terminalId: "api",
        text: "GET /users/77 500 9ms\nTypeError: boom",
        lineStart: 10,
        lineEnd: 11,
      });
      const tray = page.getByRole("complementary", { name: "Clip tray" });
      await expect.element(tray).toHaveTextContent("API server · lines 10–11");
      await expect.element(tray).toHaveTextContent("TypeError: boom");
      expect(dockCalls.agent).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("keeps clips and the note per project, rejects duplicates and stops at 20", async () => {
    const view = await mountClips();
    try {
      const publishAt = (start: number) =>
        publish({
          terminalId: "api",
          text: `line ${start}`,
          lineStart: start,
          lineEnd: start,
        });
      await publishAt(3);
      await publishAt(3);
      const tray = page.getByRole("complementary", { name: "Clip tray" });
      await expect.element(tray).toHaveTextContent("That clip is already in the tray.");
      expect(document.querySelectorAll(".dock-clips-clip").length).toBe(1);
      for (let n = 4; n <= 25; n++) await publishAt(n);
      await expect.poll(() => document.querySelectorAll(".dock-clips-clip").length).toBe(20);
      await expect.element(tray).toHaveTextContent("The tray holds 20 clips");
      await page.getByPlaceholder("What do you want the agent to do?").fill("Why is this failing?");
    } finally {
      await view.unmount();
    }
    // Same project, new mount: everything is still there.
    resetDockFixture();
    const again = await mountDockFixture("busy", 900);
    try {
      await expect
        .element(page.getByRole("complementary", { name: "Clip tray" }))
        .toBeInTheDocument();
      expect(document.querySelectorAll(".dock-clips-clip").length).toBe(20);
      await expect
        .element(page.getByPlaceholder("What do you want the agent to do?"))
        .toHaveValue("Why is this failing?");
    } finally {
      await again.unmount();
    }
  });

  it("reorders, removes, copies and clears", async () => {
    const view = await mountClips();
    try {
      for (const n of [3, 4, 5])
        await publish({
          terminalId: "api",
          text: `row ${n}`,
          lineStart: n,
          lineEnd: n,
        });
      const labels = () =>
        [...document.querySelectorAll(".dock-clips-clip-head b")].map((el) => el.textContent);
      await expect
        .poll(labels)
        .toEqual(["API server · line 3", "API server · line 4", "API server · line 5"]);
      await page.getByRole("button", { name: "Move clip from API server down" }).first().click();
      await expect
        .poll(labels)
        .toEqual(["API server · line 4", "API server · line 3", "API server · line 5"]);
      await page.getByRole("button", { name: "Remove clip from API server, line 4" }).click();
      await expect.poll(labels).toEqual(["API server · line 3", "API server · line 5"]);
      await page.getByRole("button", { name: "Copy all" }).click();
      await expect
        .poll(async () => (await navigator.clipboard.readText().catch(() => "x")).length)
        .toBeGreaterThan(0);
      await page.getByRole("button", { name: "Clear tray" }).click();
      await expect.poll(labels).toEqual([]);
      await expect.element(page.getByRole("button", { name: "Add all to chat" })).toBeDisabled();
    } finally {
      await view.unmount();
    }
  });

  it("folds away and shows its count on the tab strip", async () => {
    const view = await mountClips();
    try {
      await publish({ terminalId: "api", text: "x", lineStart: 1, lineEnd: 1 });
      await page.getByRole("button", { name: "Collapse clip tray" }).click();
      await expect.poll(() => document.querySelector(".dock-clips-tray")).toBeNull();
      const toggle = page.getByRole("button", { name: "Clip tray, 1 clip" });
      await expect.element(toggle).toHaveTextContent("1");
      await toggle.click();
      await expect
        .element(page.getByRole("complementary", { name: "Clip tray" }))
        .toBeInTheDocument();
    } finally {
      await view.unmount();
    }
  });
});

describe("Dock: empty and screenshots", () => {
  it("shows the empty state", async () => {
    const view = await mountClips("empty");
    try {
      await expect.element(page.getByText("Clip tray")).not.toBeInTheDocument();
      expect(document.querySelector(".dock-clips-body")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  const shoot = async (name: string) => {
    await sleep(450);
    await page.screenshot({ path: `__screenshots__/dock-designs/${name}.png` });
  };
  const tones = [
    ["true-black", "dark"],
    ["tabs-light", "light"],
  ] as const;

  it("captures selections, a drag and a full tray", { timeout: 200_000 }, async () => {
    const original = snapshotThemeState();
    try {
      for (const [theme, tone] of tones) {
        previewTheme(theme);
        for (const width of [1440, 960]) {
          const single = await mountClips("busy", width);
          try {
            await page.getByRole("button", { name: "Select line 6, error", exact: true }).click();
            await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowDown}{/Shift}");
            await expect
              .element(page.getByRole("toolbar", { name: "Selected lines in API server" }))
              .toHaveTextContent("4 lines selected");
            await shoot(`clips-selection-${tone}-${width}`);
          } finally {
            await single.unmount();
          }
          const drag = await mountClips("busy", width);
          try {
            await arrange(/^Left and right/);
            await dragTab("types", "api", "bottom", true);
            await shoot(`clips-drag-${tone}-${width}`);
            fire(window, "pointerup", 0, 0);
          } finally {
            await drag.unmount();
          }
          const tray = await mountClips("busy", width);
          try {
            await arrange(/^Left and right/);
            for (let n = 3; n <= 16; n++)
              await publish({
                terminalId: n % 2 ? "api" : "web",
                text: `GET /users/${n} 500 ${n}ms\nTypeError: failed at step ${n}`,
                lineStart: n,
                lineEnd: n + 1,
              });
            await sleep(300);
            await pane("API server")
              .getByRole("button", { name: "Select line 6, error", exact: true })
              .click();
            expect(findDockOverflow()).toEqual([]);
            await shoot(`clips-tray-${tone}-${width}`);
          } finally {
            await tray.unmount();
          }
        }
      }
    } finally {
      restoreThemeSnapshot(original);
      await page.viewport(1280, 900);
    }
  });

  for (const [theme, tone] of tones) {
    for (const width of [1440, 960]) {
      it(`captures every preset (${tone}, ${width})`, { timeout: 200_000 }, async () => {
        const original = snapshotThemeState();
        previewTheme(theme);
        const view = await mountClips("busy", width);
        try {
          for (const preset of LAYOUT_PRESETS) {
            if (tone === "light" && !["single", "quarters", "big-left"].includes(preset.id))
              continue;
            await arrange(new RegExp(`^${preset.label}`));
            await expect.poll(() => paneEls().length).toBe(preset.panes);
            expect(findDockOverflow(), `${preset.id} at ${width}`).toEqual([]);
            await shoot(`clips-preset-${preset.id}-${tone}-${width}`);
          }
        } finally {
          await view.unmount();
          restoreThemeSnapshot(original);
          await page.viewport(1280, 900);
        }
      });
    }
  }
});

describe("Dock: sidebar, rail and start screenshots", () => {
  const shoot = async (name: string) => {
    await sleep(500);
    await page.screenshot({ path: `__screenshots__/dock-designs/${name}.png` });
  };
  const tones = [
    ["true-black", "dark"],
    ["tabs-light", "light"],
  ] as const;

  for (const [theme, tone] of tones) {
    for (const width of [1440, 960]) {
      it(
        `captures the sidebar, the rail and the empty start (${tone}, ${width})`,
        {
          timeout: 200_000,
        },
        async () => {
          const original = snapshotThemeState();
          previewTheme(theme);
          try {
            // Busy: the sidebar is open when there is room and a rail when there is not.
            const busy = await mountClips("busy", width);
            try {
              expect(findDockOverflow()).toEqual([]);
              await shoot(`clips-sidebar-busy-${tone}-${width}`);
              await arrange(/^Four quarters/);
              await expect.poll(() => paneEls().length).toBe(4);
              expect(findDockOverflow()).toEqual([]);
              await shoot(`clips-sidebar-quarters-${tone}-${width}`);
            } finally {
              await busy.unmount();
            }
            // Tray open beside the sidebar.
            const tray = await mountClips("busy", width);
            try {
              for (let n = 3; n <= 6; n++)
                await publish({
                  terminalId: n % 2 ? "api" : "web",
                  text: `GET /users/${n} 500 ${n}ms\nTypeError: failed at step ${n}`,
                  lineStart: n,
                  lineEnd: n + 1,
                });
              await sleep(300);
              expect(findDockOverflow()).toEqual([]);
              await shoot(`clips-sidebar-tray-${tone}-${width}`);
            } finally {
              await tray.unmount();
            }
            // The rail, with errors and running items, and one tooltip.
            const rail = await mountClips("busy", width);
            try {
              const collapse = page.getByRole("button", { name: "Collapse presets" });
              if (collapse.query()) await collapse.click();
              await expect.poll(() => document.querySelectorAll(".dock-rail-item").length).toBe(5);
              expect(findDockOverflow()).toEqual([]);
              await shoot(`clips-rail-${tone}-${width}`);
              await page.getByRole("button", { name: /^API server,/ }).hover();
              await expect.element(page.getByText("Running ·").first()).toBeVisible();
              await shoot(`clips-rail-tooltip-${tone}-${width}`);
            } finally {
              await rail.unmount();
            }
            // The empty start screen.
            resetDockFixture();
            useDockPaneLayouts.setState({ layouts: {} });
            await page.viewport(width, 900);
            const empty = await mountDockFixture("empty", 900);
            try {
              await sleep(500);
              expect(findDockOverflow()).toEqual([]);
              await shoot(`start-empty-${tone}-${width}`);
            } finally {
              await empty.unmount();
            }
          } finally {
            restoreThemeSnapshot(original);
            await page.viewport(1280, 900);
          }
        },
      );
    }
  }
});
