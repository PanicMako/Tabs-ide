import "../../index.css";
import "../chat/workspace-actions.css";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { useSettingsLayerStore } from "../../lib/settingsLayerStore";
import { PanelAnimationSuppressionProvider } from "../../panelAnimations";
import { AppAtomRegistryProvider } from "../../state/atomRegistry";
import { applyZoomFactor, ZOOM_SNAP_POINTS } from "../../state/zoom";
import { GUIDED_TOUR_STORAGE_KEY, useGuidedTourStore } from "../../stores/guidedTourStore";
import { CHECKLIST_POSITION_KEY } from "./ChecklistTour";
import { WorkspaceTourHost } from "./WorkspaceTourHost";

vi.mock("../../env", () => ({ isElectron: true }));

const dock = page.getByRole("region", { name: "Get started with Tabs" });
const minimize = page.getByRole("button", { name: "Minimize checklist" });
const pill = page.getByRole("button", { name: /Show checklist/ });

beforeEach(() => {
  const viewport = [window.innerWidth, window.innerHeight] as const;
  const style = document.documentElement.style.cssText;
  const previous = useGuidedTourStore.getState();
  const settings = useSettingsLayerStore.getState();
  const saved = [CHECKLIST_POSITION_KEY, GUIDED_TOUR_STORAGE_KEY, "tabs-zoom-factor"].map(
    (key) => [key, localStorage.getItem(key)] as const,
  );
  localStorage.removeItem(CHECKLIST_POSITION_KEY);
  useSettingsLayerStore.setState({ open: false, section: null });
  useGuidedTourStore.setState({
    isStarted: true,
    isDismissed: false,
    isCollapsed: false,
    completedTasks: ["project", "agents", "code", "browser", "git", "tabs"],
  });
  return async () => {
    await cleanup();
    useSettingsLayerStore.setState(settings);
    useGuidedTourStore.setState(previous);
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    document.documentElement.style.cssText = style;
    await page.viewport(...viewport);
  };
});

function checklist(settingsSection: string | null = null, tool = "agents") {
  return (
    <AppAtomRegistryProvider>
      <PanelAnimationSuppressionProvider value>
        <WorkspaceTourHost
          tools={["agents", "code", "server", "browser", "git"].map((kind) => ({
            id: kind,
            kind,
            label: kind,
          }))}
          activeToolId={tool}
          hasProject
          settingsSection={settingsSection}
          settingsTool={null}
          onSelectTool={vi.fn()}
          onChooseProject={vi.fn()}
          onOpenSettings={vi.fn()}
          onReturnToProject={vi.fn()}
          canLeaveSettings={() => true}
        />
      </PanelAnimationSuppressionProvider>
    </AppAtomRegistryProvider>
  );
}

async function renderChecklist() {
  const view = await render(checklist());
  await expect.element(dock).toHaveTextContent("6 of 8 done");
  return view;
}

function expectHitTarget(element: Element) {
  const { x, y, width, height } = element.getBoundingClientRect();
  expect(element.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true);
}

async function expectBottomRight(element: Element, cssZoom = 1, captionHeight = 0) {
  const inset = 12 * cssZoom;
  await expect
    .poll(() => {
      const rect = element.getBoundingClientRect();
      return Math.max(
        Math.abs(window.innerWidth - rect.right - inset),
        Math.abs(window.innerHeight - rect.bottom - inset),
        inset - rect.left,
        Math.max(inset, captionHeight) - rect.top,
      );
    })
    .toBeLessThanOrEqual(1);
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
}

it("keeps the checklist below Windows controls while resizing and changing desktop zoom", async () => {
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  const original = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  let zoom = 0.85;
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: () => ({
      x: 0,
      y: 0,
      width: window.innerWidth - 138 / zoom,
      height: 36 / zoom,
    }),
  });
  Object.defineProperty(navigator, "windowControlsOverlay", { configurable: true, value: overlay });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(navigator, "windowControlsOverlay", original);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
  });
  await renderChecklist();
  for (const scale of ZOOM_SNAP_POINTS) {
    // The native controls retain their physical size as desktop zoom changes the CSS viewport.
    zoom = 0.85 * scale;
    for (const [width, height] of [
      [1200, 810],
      [390, 360],
    ] as const) {
      await page.viewport(Math.round(width / zoom), Math.round(height / zoom));
      overlay.dispatchEvent(new Event("geometrychange"));
      await expectBottomRight(dock.element(), 1, 36 / zoom);
      expectHitTarget(minimize.element());
      expectHitTarget(page.getByRole("button", { name: "End tour" }).element());
    }
  }
});

it("anchors the card and pill through CSS zoom changes without a window resize", async () => {
  await page.viewport(790, 520);
  await renderChecklist();
  for (const zoom of ZOOM_SNAP_POINTS) {
    applyZoomFactor(zoom);
    await expectBottomRight(dock.element(), zoom);
  }
  await minimize.click();
  await expect.element(pill).toBeVisible();
  for (const zoom of ZOOM_SNAP_POINTS.toReversed()) {
    applyZoomFactor(zoom);
    await expectBottomRight(pill.element(), zoom);
  }
});

it("scrolls the task list on a short window while keeping both controls reachable", async () => {
  await page.viewport(292, 310);
  await renderChecklist();
  const list = page.getByRole("list").element();
  expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  const last = page.getByRole("button", { name: "Make it yours" });
  (last.element() as HTMLElement).focus();
  await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
  await userEvent.keyboard("{Enter}{Tab}");
  const show = page.getByRole("button", { name: "Show me", exact: true });
  await expect.element(show).toHaveFocus();
  expectHitTarget(show.element());
  expectHitTarget(minimize.element());
  expectHitTarget(page.getByRole("button", { name: "End tour" }).element());
  await expectBottomRight(dock.element());

  // The list resizes after focus moves when the viewport or desktop zoom changes.
  await page.viewport(292, 330);
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  await expect.element(show).toHaveFocus();
  expectHitTarget(show.element());
  expectHitTarget(minimize.element());
  expectHitTarget(page.getByRole("button", { name: "End tour" }).element());
  await expectBottomRight(dock.element());
});

it("keeps focus on the checklist when minimizing and restoring by keyboard", async () => {
  await page.viewport(960, 740);
  await renderChecklist();
  (minimize.element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(pill).toHaveFocus();
  await expectBottomRight(pill.element());
  await userEvent.keyboard("{Enter}");
  await expect.element(minimize).toHaveFocus();
  await expectBottomRight(dock.element());
  expectHitTarget(minimize.element());
});

it("shares the chosen position between the pill and card across zoom changes", async () => {
  await page.viewport(1120, 980);
  await renderChecklist();
  await minimize.click();
  (pill.element() as HTMLElement).focus();
  await userEvent.keyboard("{Alt>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Alt}");
  const relativeLeft = (element: Element, zoom: number) => {
    const { left, width } = element.getBoundingClientRect();
    return (left - 12 * zoom) / (window.innerWidth - width - 24 * zoom);
  };
  const moved = relativeLeft(pill.element(), 1);
  expect(moved).toBeLessThan(1);
  await userEvent.keyboard("{Enter}");
  await expect.element(dock).toBeVisible();
  for (const zoom of [1, 0.75, 1.5]) {
    applyZoomFactor(zoom);
    await expect.poll(() => relativeLeft(dock.element(), zoom)).toBeCloseTo(moved, 2);
  }
  expectHitTarget(minimize.element());
});

it("follows a pointer drag at non-default zoom and returns to the corner with Alt+Home", async () => {
  await page.viewport(980, 720);
  await renderChecklist();
  const { getByTestId } = await render(
    <div
      data-testid="drag-target"
      style={{ position: "fixed", left: "50%", top: "50%", width: 8, height: 8 }}
    />,
  );
  const target = getByTestId("drag-target");
  await minimize.click();
  for (const zoom of [0.75, 1.5]) {
    applyZoomFactor(zoom);
    await expectBottomRight(pill.element(), zoom);
    await userEvent.dragAndDrop(pill, target);
    await expect.element(pill).toBeVisible();
    const rect = pill.element().getBoundingClientRect();
    const drop = target.element().getBoundingClientRect();
    expect(Math.abs(rect.x + rect.width / 2 - (drop.x + drop.width / 2))).toBeLessThan(2);
    expect(Math.abs(rect.y + rect.height / 2 - (drop.y + drop.height / 2))).toBeLessThan(2);
    (pill.element() as HTMLElement).focus();
    await userEvent.keyboard("{Alt>}{Home}{/Alt}");
    await expectBottomRight(pill.element(), zoom);
  }
});

it("leaves the Settings route unobstructed and counts a visit to Themes", async () => {
  const view = await renderChecklist();
  await view.rerender(checklist("themes"));
  await expect.element(dock).not.toBeInTheDocument();
  await expect.element(pill).not.toBeInTheDocument();
  await view.rerender(checklist());
  await expect.element(dock).toHaveTextContent("7 of 8 done");
  await expectBottomRight(dock.element());
});

it("resumes the checklist after in-place Settings without losing its state", async () => {
  await renderChecklist();
  const settings = useSettingsLayerStore.getState();
  settings.openSettings("general");
  await expect.element(dock).not.toBeInTheDocument();
  await expect.element(pill).not.toBeInTheDocument();
  settings.close();
  await expect.element(dock).toHaveTextContent("6 of 8 done");
  await minimize.click();
  await expect.element(pill).toBeVisible();
  settings.openSettings("general");
  await expect.element(pill).not.toBeInTheDocument();
  settings.setSection("themes");
  await expect.poll(() => useGuidedTourStore.getState().completedTasks).toContain("look");
  settings.close();
  await expect.element(pill).toHaveTextContent("Get started · 7/8");
  await expectBottomRight(pill.element());
});

it("keeps the docked checklist clear of the composer as space changes", async () => {
  await render(
    <div className="chat-workspace-root" style={{ width: "100%", height: "100vh" }}>
      <div
        className="chat-workspace-body"
        style={{ display: "flex", flexDirection: "column", height: "100%" }}
      >
        <div
          className="composer"
          data-testid="input"
          style={{ marginTop: "auto", height: "192px" }}
        >
          <button type="button" style={{ float: "right" }}>
            Send
          </button>
        </div>
      </div>
    </div>,
  );
  const input = page.getByTestId("input");
  await renderChecklist();
  for (const [width, height] of [
    [1200, 760],
    [730, 500],
    [650, 400],
    [980, 620],
  ] as const) {
    await page.viewport(width, height);
    const control = height === 400 ? pill : minimize;
    await expect.element(control).toBeVisible();
    const card = (height === 400 ? pill : dock).element().getBoundingClientRect();
    const compose = input.element().getBoundingClientRect();
    if (width >= 760) expect(card.left).toBeGreaterThan(compose.right);
    else expect(card.bottom).toBeLessThan(compose.top);
    if (height !== 400) {
      const current = page.getByRole("button", { name: "Run your app" });
      await expect
        .poll(() => {
          const step = current.element().getBoundingClientRect();
          const list = page.getByRole("list").element().getBoundingClientRect();
          return step.top >= list.top - 1 && step.bottom <= list.bottom + 1;
        })
        .toBe(true);
    }
    expectHitTarget(page.getByRole("button", { name: "Send", exact: true }).element());
    expectHitTarget(control.element());
    expect(useGuidedTourStore.getState().isCollapsed).toBe(false);
  }
  await page.viewport(560, 320);
  await pill.click();
  await expect.element(minimize).toBeVisible();
  expectHitTarget(minimize.element());
  expectHitTarget(page.getByRole("button", { name: "End tour" }).element());
});

it("mirrors native tools and tears down the overlay before displaying Settings", async () => {
  const sync = vi.fn(async (_state: unknown) => true);
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => "linux",
    syncTourChecklist: sync,
    onTourChecklistEvent: () => () => {},
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const view = await render(checklist(null, "server"));
  await expect.element(minimize).toBeVisible();
  expect(sync).not.toHaveBeenCalled();
  await view.rerender(checklist(null, "code"));
  await expect.poll(() => sync.mock.calls.some(([payload]) => !!payload)).toBe(true);
  await view.rerender(checklist("general", "code"));
  expect(sync).toHaveBeenLastCalledWith(null);
  await view.rerender(checklist(null, "code"));
  await expect
    .poll(() => sync.mock.calls.at(-1)?.[0])
    .toMatchObject({
      head: expect.any(Object),
      html: expect.stringContaining("Get started with Tabs"),
    });
  await view.rerender(checklist(null, "server"));
  await expect.element(minimize).toBeVisible();
  expect(sync).toHaveBeenLastCalledWith(null);
});
