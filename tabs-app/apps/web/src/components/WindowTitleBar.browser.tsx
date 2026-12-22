import "../index.css";
import "../interface-study.css";
import { ProjectId } from "@tabs/contracts";
import { useState } from "react";
import { createPortal } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { CommandPaletteFileSearchContext } from "../commandPaletteContext";
import { DiffPanelInlineSidebar, DiffPanelSheet } from "../routes/_chat.$environmentId.$threadId";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { registerDraftSource, unregisterDraftSource } from "../state/settingsDraftRegistry";
import { clientSettingsAtom, updateClientSettings } from "../state/settings";
import { ZOOM_SNAP_POINTS } from "../state/zoom";
import { useRightPanelStore } from "../stores/rightPanelStore";
import { useSettingsLabsStore } from "../stores/settingsLabsStore";
import { useGuidedTourStore } from "../stores/guidedTourStore";
import { useSettingsLayerStore } from "../lib/settingsLayerStore";
import type { Project } from "../types";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import { ProjectTabs, ProjectToolBar } from "./WorkspaceShell";
import { DiagnosticsSettings } from "./settings/DiagnosticsSettings";
import { SettingsScreen } from "./settings/SettingsScreen";
import { Command, CommandDialog, CommandDialogPopup, CommandInput } from "./ui/command";
import { TooltipProvider } from "./ui/tooltip";

vi.mock("../env", () => ({ isElectron: true }));

const platformCaptions = [
  { platform: "win32", baseZoom: 0.85, nativeLeft: 0, nativeRight: 138, nativeHeight: 36 },
  { platform: "darwin", baseZoom: 1, nativeLeft: 92, nativeRight: 0, nativeHeight: 50 },
  { platform: "linux", baseZoom: 1, nativeLeft: 0, nativeRight: 0, nativeHeight: 0 },
];
const availableTools = [
  { id: "code", kind: "code", label: "Code" },
  { id: "agents", kind: "agents", label: "Agents" },
  { id: "git", kind: "git", label: "Git" },
  { id: "launchpad", kind: "server", label: "Dock" },
  { id: "browser", kind: "browser", label: "Browser" },
] as const;
const browserActions = ["Back", "Forward", "Refresh", "Show browser controls", "Open externally"];

function expectedCaptionPadding(platform: string, gutter: number, inset: number) {
  return `${platform === "darwin" ? Math.max(gutter, Math.ceil(inset)) : gutter + Math.ceil(inset)}px`;
}

function renderBrowserActions(stopRecording: () => void) {
  return render(
    createPortal(
      <div className="flex flex-wrap items-center gap-1.5 pe-1">
        <button type="button" className="shrink-0 px-3" onClick={stopRecording}>
          Stop video recording
        </button>
        <div className="flex shrink-0 items-center p-0.5">
          {browserActions.map((label) => (
            <button key={label} type="button" aria-label={label} className="size-6" />
          ))}
        </div>
      </div>,
      document.getElementById("project-toolbar-extra-controls")!,
    ),
  );
}

function expectReachable(button: Element, left: number, right: number) {
  const bounds = button.getBoundingClientRect();
  expect(bounds.left).toBeGreaterThanOrEqual(left);
  expect(bounds.right).toBeLessThanOrEqual(window.innerWidth - right);
  expect(
    button.contains(
      document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
    ),
  ).toBe(true);
  return bounds;
}

async function expectSelectedProjectInView(track: Element, message: string) {
  await expect
    .poll(
      () => {
        const viewport = track.getBoundingClientRect();
        const fillets = Array.from(
          track.querySelectorAll('[data-active="true"] .tab-bottom-fillet'),
          (fillet) => fillet.getBoundingClientRect(),
        );
        expect(fillets).toHaveLength(2);
        return Math.max(viewport.left - fillets[0]!.left, fillets[1]!.right - viewport.right);
      },
      { message },
    )
    .toBeLessThanOrEqual(1);
}

function withOverlayGeometry(platform: string) {
  let fullscreen: boolean | undefined;
  const fullscreenEvents = new EventTarget();
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => platform,
    getWsUrl: () => null,
    getWindowFullscreen: () => fullscreen,
    onWindowFullscreenChange: (listener: () => void) => {
      fullscreenEvents.addEventListener("change", listener);
      return () => fullscreenEvents.removeEventListener("change", listener);
    },
    setTheme: vi.fn().mockResolvedValue(undefined),
  });
  const original = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: () => ({ x: 0, y: 0, width: window.innerWidth, height: 0 }),
  });
  Object.defineProperty(navigator, "windowControlsOverlay", {
    configurable: true,
    value: overlay,
  });
  return {
    setFullscreen(value: boolean) {
      fullscreen = value;
      fullscreenEvents.dispatchEvent(new Event("change"));
    },
    update(left: number, right: number, height: number, y = 0) {
      overlay.visible = height > 0;
      overlay.getTitlebarAreaRect = () => ({
        x: left,
        y,
        width: window.innerWidth - left - right,
        height,
      });
      overlay.dispatchEvent(new Event("geometrychange"));
    },
    restore() {
      if (original) Object.defineProperty(navigator, "windowControlsOverlay", original);
      else Reflect.deleteProperty(navigator, "windowControlsOverlay");
      vi.unstubAllGlobals();
    },
  };
}

it("paints a single hover background on a dark project tab", async () => {
  const project: Project = {
    id: ProjectId.makeUnsafe("hover-project"),
    name: "Hover project",
    cwd: "/workspace/hover-project",
    defaultModelSelection: null,
    expanded: false,
    scripts: [],
  };
  const activate = vi.fn();
  const view = await render(
    <div className="dark">
      <TooltipProvider>
        <ProjectTabs
          projects={[project]}
          openProjects={[project]}
          activeProjectId={null}
          pendingTabIds={["pending"]}
          activePendingTabId="pending"
          onActivateProject={activate}
          onCloseProject={() => {}}
          onNewTab={() => {}}
          onActivatePendingTab={() => {}}
          onClosePendingTab={() => {}}
        />
      </TooltipProvider>
    </div>,
  );
  try {
    const button = page.getByRole("button", { name: project.name, exact: true });
    const label = button.getByText(project.name, { exact: true }).element();
    const tab = label.closest('[data-slot="workspace-project-tab"]')!;
    const transparent = "rgba(0, 0, 0, 0)";
    await button.hover();
    await expect.poll(() => getComputedStyle(tab).backgroundColor).not.toBe(transparent);
    expect(getComputedStyle(label).backgroundColor).toBe(transparent);
    await expect.element(page.getByText(project.cwd, { exact: true })).toBeVisible();
    await button.click();
    expect(activate).toHaveBeenCalledWith(project.id);
  } finally {
    await view.unmount();
  }
});

it.each(
  platformCaptions.flatMap((caption) => [
    { ...caption, pending: false },
    { ...caption, pending: true },
  ]),
)(
  "keeps both project tabs fully visible when they fit on $platform (pending: $pending)",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight, pending }) => {
    const initialSize = [window.innerWidth, window.innerHeight] as const;
    const geometry = withOverlayGeometry(platform);
    const projects = (pending ? ["project"] : ["project", "rushil portfolio"]).map(
      (name): Project => ({
        id: ProjectId.makeUnsafe(name),
        name,
        cwd: `/workspace/${name}`,
        defaultModelSelection: null,
        expanded: false,
        scripts: [],
      }),
    );
    function Tabs() {
      const [activeId, setActiveId] = useState<ProjectId | null>(projects[1]?.id ?? null);
      return (
        <ProjectTabs
          projects={projects}
          openProjects={projects}
          activeProjectId={activeId}
          pendingTabIds={pending ? ["pending"] : []}
          activePendingTabId={activeId ? null : "pending"}
          onActivateProject={setActiveId}
          onCloseProject={() => {}}
          onNewTab={() => {}}
          onActivatePendingTab={() => setActiveId(null)}
          onClosePendingTab={() => {}}
        />
      );
    }
    const view = await render(
      <div className="dark">
        <TooltipProvider>
          <Tabs />
        </TooltipProvider>
      </div>,
    );
    try {
      const bar = document.querySelector('[data-slot="workspace-tabbar"]')!;
      const track = bar.querySelector('[data-slot="workspace-project-track"]')!;
      const add = page.getByRole("button", { name: "New tab", exact: true });
      const tabs = projects.map(({ name }) => {
        const button = page.getByRole("button", { name, exact: true });
        return {
          button,
          label: button.getByText(name, { exact: true }).element(),
          close: page.getByRole("button", { name: `Close ${name}`, exact: true }),
        };
      });
      if (pending) {
        const button = page.getByRole("button", { name: "New Tab", exact: true });
        tabs.push({
          button,
          label: button.element(),
          close: page.getByRole("button", { name: "Close tab", exact: true }),
        });
      }
      for (const scale of ZOOM_SNAP_POINTS) {
        const zoom = baseZoom * scale;
        const left = nativeLeft / zoom;
        const right = nativeRight / zoom;
        await page.viewport(Math.round(1100 / zoom), Math.round(680 / zoom));
        geometry.update(left, right, nativeHeight / zoom);
        await expect
          .poll(() => getComputedStyle(bar).paddingRight)
          .toBe(expectedCaptionPadding(platform, 12, right));
        const assertVisible = () => {
          expect(
            track.scrollWidth,
            `track width at ${scale * 100}% (offset ${track.scrollLeft})`,
          ).toBeLessThanOrEqual(track.clientWidth + 1);
          expect(track.scrollLeft).toBe(0);
          for (const { button, label, close } of tabs) {
            expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
            expectReachable(button.element(), left, right);
            expectReachable(close.element(), left, right);
          }
          expectReachable(add.element(), left, right);
        };
        // Clicking a button can scroll it into view and mask a clipped inactive project.
        assertVisible();
        for (const { button } of tabs) {
          await button.click();
          await expect.element(button).toHaveAttribute("aria-current", "page");
          assertVisible();
        }
        if (scale !== 1) continue;
        // Force overflow and then a single compressed tab before expanding again.
        for (const width of [296, 200]) {
          await page.viewport(Math.ceil(left + right) + width, 480);
          await expectSelectedProjectInView(track, `Selected tab after resizing to ${width}px`);
          for (const { button, close } of tabs) {
            (button.element() as HTMLElement).focus({ preventScroll: true });
            await userEvent.keyboard("{Enter}");
            await expect.element(button).toHaveAttribute("aria-current", "page");
            await expectSelectedProjectInView(track, `Selected tab after switching at ${width}px`);
            expectReachable(button.element(), left, right);
            expectReachable(close.element(), left, right);
            expectReachable(add.element(), left, right);
          }
        }
      }
    } finally {
      await view.unmount();
      geometry.restore();
      await page.viewport(...initialSize);
    }
  },
);

it.each([false, true])(
  "keeps the command dialog clear of native captions (project picker: %s)",
  async (projectPicker) => {
    await page.viewport(440, 380);
    const geometry = withOverlayGeometry("win32");
    geometry.update(0, 126, 42);
    const view = await render(
      <CommandDialog open>
        <CommandDialogPopup
          aria-label="Search"
          className={projectPicker ? "project-source-picker" : undefined}
        >
          <Command>
            <CommandInput aria-label="Search commands" />
            {projectPicker ? <div style={{ height: 300 }} /> : null}
          </Command>
        </CommandDialogPopup>
      </CommandDialog>,
    );
    try {
      const dialog = page.getByRole("dialog", { name: "Search" });
      await expect
        .poll(() => dialog.element().getBoundingClientRect().top)
        .toBeGreaterThanOrEqual(42);
      await page.getByRole("combobox", { name: "Search commands" }).fill("open");
    } finally {
      await view.unmount();
      geometry.restore();
    }
  },
);

function CompanionSheetFixture({ captionHeight }: { captionHeight: number }) {
  const [boundary, setBoundary] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex h-dvh flex-col">
      <header style={{ minHeight: captionHeight + 30 }}>
        <button type="button" onClick={() => setOpen(true)}>
          Open side panel
        </button>
      </header>
      <div ref={setBoundary} className="relative mx-2 flex-1">
        <DiffPanelSheet boundary={boundary} diffOpen={open} onCloseDiff={() => setOpen(false)}>
          <button type="button" onClick={() => useRightPanelStore.getState().setMaximized(true)}>
            Expand side panel
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              useRightPanelStore.getState().closePanel();
            }}
          >
            Close side panel
          </button>
        </DiffPanelSheet>
      </div>
    </div>
  );
}

it.each(platformCaptions)(
  "keeps the Agents side panel under the toolbar on $platform at narrow widths",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight }) => {
    const scale = 1.5 * baseZoom;
    await page.viewport(Math.round(840 / scale), 540);
    const geometry = withOverlayGeometry(platform);
    geometry.update(nativeLeft / scale, nativeRight / scale, nativeHeight / scale);
    useRightPanelStore.getState().setMaximized(false);
    const view = await render(<CompanionSheetFixture captionHeight={nativeHeight / scale} />);
    try {
      const trigger = page.getByRole("button", { name: "Open side panel" });
      const toolbar = page.getByRole("banner").element().getBoundingClientRect();
      await trigger.click();
      const panel = page.getByRole("dialog", { name: "Agents side panel" });
      const expand = panel.getByRole("button", { name: "Expand side panel" });
      await expect.element(expand).toBeVisible();
      expect(getComputedStyle(panel.element()).opacity).toBe("1");
      expect(panel.element().getBoundingClientRect().top).toBe(toolbar.bottom);
      const backdrop = document.querySelector('[data-slot="sheet-backdrop"]')!;
      expect(backdrop.getBoundingClientRect().top).toBe(toolbar.bottom);
      await expand.click();
      const expanded = panel.element().getBoundingClientRect();
      expect(expanded.top).toBe(toolbar.bottom);
      expect(expanded.width).toBe(window.innerWidth - 16);
      expect(expanded.bottom).toBe(window.innerHeight);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => useRightPanelStore.getState().maximized).toBe(false);
      await userEvent.keyboard("{Escape}");
      await expect.element(trigger).toHaveFocus();
    } finally {
      await view.unmount();
      useRightPanelStore.getState().setMaximized(false);
      geometry.restore();
    }
  },
);

it("keeps the narrow maximized sheet full size during X dismissal and returns focus", async () => {
  await page.viewport(850, 590);
  const preference = appAtomRegistry.get(clientSettingsAtom).reducedMotion;
  updateClientSettings((settings) => ({ ...settings, reducedMotion: "never" }));
  useRightPanelStore.getState().setMaximized(false);
  const view = await render(<CompanionSheetFixture captionHeight={40} />);
  try {
    const trigger = page.getByRole("button", { name: "Open side panel" });
    await trigger.click();
    await page.getByRole("button", { name: "Expand side panel" }).click();
    const popup = page.getByRole("dialog", { name: "Agents side panel" }).element();
    const width = popup.getBoundingClientRect().width;
    await page.getByRole("button", { name: "Close side panel" }).click();
    expect(popup.getBoundingClientRect().width).toBe(width);
    expect(
      popup.getAnimations().map((item) => (item as CSSTransition).transitionProperty),
    ).toContain("translate");
    await expect.element(trigger).toHaveFocus();
  } finally {
    await view.unmount();
    useRightPanelStore.getState().setMaximized(false);
    updateClientSettings((settings) => ({ ...settings, reducedMotion: preference }));
  }
});

it.each(platformCaptions)(
  "aligns the wide Agents side panel to the workspace on $platform",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight }) => {
    await page.viewport(1440, 640);
    const geometry = withOverlayGeometry(platform);
    geometry.update(nativeLeft / baseZoom, nativeRight / baseZoom, nativeHeight / baseZoom);
    useRightPanelStore.getState().setMaximized(false);
    const view = await render(
      <div className="flex h-dvh flex-col">
        <header style={{ height: nativeHeight / baseZoom + 42 }} />
        <main className="flex min-h-0 flex-1 justify-end overflow-hidden">
          <DiffPanelInlineSidebar
            panelOpen
            onOpen={() => {}}
            onClose={() => {}}
            renderPanelContent={false}
            linkedPullRequest={null}
            onClearLinkedPullRequest={() => {}}
          />
        </main>
      </div>,
    );
    try {
      const toolbar = page.getByRole("banner").element().getBoundingClientRect();
      const panel = document.querySelector('[data-slot="sidebar-container"]')!;
      const narrow = panel.getBoundingClientRect();
      expect(narrow.top).toBe(toolbar.bottom);
      expect(narrow.right).toBe(window.innerWidth);
      expect(narrow.bottom).toBe(window.innerHeight);
      useRightPanelStore.getState().setMaximized(true);
      await expect.poll(() => panel.getBoundingClientRect().width).toBe(window.innerWidth);
      expect(panel.getBoundingClientRect().top).toBe(toolbar.bottom);
    } finally {
      await view.unmount();
      useRightPanelStore.getState().setMaximized(false);
      geometry.restore();
    }
  },
);

it.each(["classic", "study"] as const)(
  "keeps a long selected tool's icon visible in the %s toolbar",
  async (layout) => {
    await page.viewport(660, 540);
    const geometry = withOverlayGeometry("win32");
    geometry.update(0, 108, 29);
    const label = "Build and preview the project with a custom environment ".repeat(10).trim();
    const tools = availableTools.map((tool) => (tool.id === "browser" ? { ...tool, label } : tool));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            {layout === "study" ? (
              <InterfaceStudyTopBar
                projects={[]}
                openProjects={[]}
                activeProject={null}
                pendingTabIds={[]}
                activePendingTabId={null}
                activeToolId="browser"
                availableTools={tools}
                onActivateProject={() => {}}
                onCloseProject={() => {}}
                onNewTab={() => {}}
                onActivatePendingTab={() => {}}
                onClosePendingTab={() => {}}
                onSelectTool={() => {}}
                onOpenSettings={() => {}}
              />
            ) : (
              <ProjectToolBar
                activeToolId="browser"
                availableTools={tools}
                onSelectTool={() => {}}
                onOpenSettings={() => {}}
              />
            )}
          </TooltipProvider>
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    try {
      const track = page.getByRole("tablist", { name: "Project tools" });
      const tab = track.getByRole("tab", { name: label, exact: true });
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      const icon = tab.element().querySelector("svg")!;
      await expect
        .poll(() => {
          const iconBounds = icon.getBoundingClientRect();
          const trackBounds = track.element().getBoundingClientRect();
          return iconBounds.left >= trackBounds.left && iconBounds.right <= trackBounds.right;
        })
        .toBe(true);
    } finally {
      await view.unmount();
      client.clear();
      geometry.restore();
    }
  },
);

it.each(platformCaptions)(
  "keeps workspace actions inside the title bar on $platform through resize and zoom",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight }) => {
    await page.viewport(860, 650);
    const geometry = withOverlayGeometry(platform);
    geometry.update(86, 152, 61, 2);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const openSettings = vi.fn();
    const openFileSearch = vi.fn();
    const view = await render(
      <QueryClientProvider client={client}>
        <CommandPaletteFileSearchContext value={openFileSearch}>
          <InterfaceStudyTopBar
            projects={[]}
            openProjects={[]}
            activeProject={null}
            pendingTabIds={[]}
            activePendingTabId={null}
            activeToolId="browser"
            availableTools={availableTools}
            onActivateProject={() => {}}
            onCloseProject={() => {}}
            onNewTab={() => {}}
            onActivatePendingTab={() => {}}
            onClosePendingTab={() => {}}
            onSelectTool={() => {}}
            onOpenSettings={openSettings}
            issuesControl={
              <button type="button" className="shrink-0 px-3">
                Issues
              </button>
            }
          />
        </CommandPaletteFileSearchContext>
      </QueryClientProvider>,
    );
    let browserView: Awaited<ReturnType<typeof render>> | undefined;
    try {
      const header = page.getByRole("banner");
      const settings = header.getByRole("button", { name: "Settings", exact: true });
      await expect.element(settings).toBeVisible();
      const hasNativeOverlay = platform !== "linux";
      expect(getComputedStyle(header.element()).paddingLeft).toBe(
        expectedCaptionPadding(platform, 16, hasNativeOverlay ? 86 : 0),
      );
      if (hasNativeOverlay) {
        expect(header.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(63);
        expect(settings.element().getBoundingClientRect().right).toBeLessThanOrEqual(860 - 152);
      }
      await settings.click();
      expect(openSettings).toHaveBeenCalledOnce();

      await page.viewport(hasNativeOverlay ? 740 : 510, 650);
      geometry.update(100, 134, 49);
      await expect
        .poll(() => getComputedStyle(header.element()).paddingLeft)
        .toBe(expectedCaptionPadding(platform, 16, hasNativeOverlay ? 100 : 0));
      expect(settings.element().getBoundingClientRect().right).toBeLessThanOrEqual(
        window.innerWidth - (hasNativeOverlay ? 134 : 0),
      );
      const project = header.getByRole("button", { name: /^Current project:/ });
      const tools = header.getByRole("tablist", { name: "Project tools" });
      const browser = tools.getByRole("tab", { name: "Browser", exact: true });
      expect(tools.element().getBoundingClientRect().top).toBeLessThan(
        project.element().getBoundingClientRect().bottom,
      );
      await expect.poll(() => tools.element().scrollLeft).toBeGreaterThan(0);
      await expect
        .poll(
          () =>
            browser.element().getBoundingClientRect().right -
            tools.element().getBoundingClientRect().right,
        )
        .toBeLessThanOrEqual(1);

      geometry.update(0, 0, 0);
      await expect.poll(() => getComputedStyle(header.element()).paddingRight).toBe("16px");
      expect(getComputedStyle(header.element()).paddingLeft).toBe("16px");

      const stopRecording = vi.fn();
      browserView = await renderBrowserActions(stopRecording);
      const search = header.getByRole("button", { name: "Search files", exact: true });
      const expectTabAtWorkspaceEdge = () =>
        expect(browser.element().getBoundingClientRect().bottom).toBe(
          header.element().getBoundingClientRect().bottom,
        );

      // With the Browser portal mounted, the actions can wrap even before the
      // tab strip reaches its compact-width breakpoint.
      await page.viewport(512, 650);
      expectTabAtWorkspaceEdge();

      // At a fixed physical window width, Electron reports the viewport and the
      // native caption strip in page CSS pixels after applying platform zoom.
      for (const scale of ZOOM_SNAP_POINTS) {
        const physicalScale = baseZoom * scale;
        const width = Math.round(840 / physicalScale);
        const left = nativeLeft / physicalScale;
        const right = nativeRight / physicalScale;
        await page.viewport(width, Math.round(620 / physicalScale));
        geometry.update(left, right, nativeHeight / physicalScale);
        await expect
          .poll(() => getComputedStyle(header.element()).paddingRight)
          .toBe(expectedCaptionPadding(platform, 16, right));
        await expect
          .poll(() => getComputedStyle(header.element()).paddingLeft)
          .toBe(expectedCaptionPadding(platform, 16, left));
        const actions = [
          project,
          ...[...browserActions, "Stop video recording", "Issues", "Search files", "Settings"].map(
            (label) => header.getByRole("button", { name: label, exact: true }),
          ),
        ];
        expectTabAtWorkspaceEdge();
        const actionRects = actions.map((action) => expectReachable(action.element(), left, right));
        for (const [index, bounds] of actionRects.entries()) {
          for (const other of actionRects.slice(index + 1)) {
            expect(
              bounds.right <= other.left ||
                bounds.left >= other.right ||
                bounds.bottom <= other.top ||
                bounds.top >= other.bottom,
            ).toBe(true);
          }
        }
        await search.click();
        await settings.click();
        await header.getByRole("button", { name: "Stop video recording", exact: true }).click();
      }
      expect(openFileSearch).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length);
      expect(openSettings).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length + 1);
      expect(stopRecording).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length);
      await project.click();
      const deck = header.getByRole("menu", { name: "Open projects" });
      await expect.element(deck.getByRole("button", { name: "New project" })).toBeVisible();
      expect(deck.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
      await userEvent.keyboard("{Escape}");
      await expect.element(deck).not.toBeInTheDocument();
      await expect.element(project).toHaveFocus();
    } finally {
      await browserView?.unmount();
      await view.unmount();
      client.clear();
      geometry.restore();
    }
  },
);

it("starts the tour back in the current workspace only after leaving Settings", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const settings = useSettingsLayerStore.getState();
  const tour = useGuidedTourStore.getState();
  const sourceId = "tour-test-draft";
  useGuidedTourStore.setState({ isStarted: false, isDismissed: true });
  settings.openSettings("general");
  registerDraftSource({ sourceId, label: "Workspace", isDirty: true });
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <SettingsScreen layer /> }),
    history: createMemoryHistory(),
  });
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  try {
    const start = page.getByRole("button", { name: "Start tour", exact: true });
    await start.click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(useSettingsLayerStore.getState().open).toBe(true);
    expect(useGuidedTourStore.getState().isStarted).toBe(false);
    await start.click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.poll(() => useSettingsLayerStore.getState().open).toBe(false);
    await expect.poll(() => useGuidedTourStore.getState().isStarted).toBe(true);
    expect(useGuidedTourStore.getState().isDismissed).toBe(false);
  } finally {
    await view.unmount();
    unregisterDraftSource(sourceId);
    useGuidedTourStore.setState(tour);
    useSettingsLayerStore.setState(settings);
    client.clear();
  }
});

it.each(platformCaptions)(
  "keeps Settings compact and reachable with $platform window controls",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight }) => {
    const geometry = withOverlayGeometry(platform);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const previousDesign = useSettingsLabsStore.getState().editorialSettings;
    const previousViewport = { width: window.innerWidth, height: window.innerHeight };
    useSettingsLabsStore.getState().setEditorialSettings(false);
    const sourceId = "window-titlebar-test";
    const label = "LongSettingsDraftName".repeat(20);
    registerDraftSource({ sourceId, label, isDirty: true });
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => {
          const [showProjectTabs, setShowProjectTabs] = useState(true);
          return (
            <div className="flex h-dvh flex-col">
              {showProjectTabs && (
                <div data-slot="workspace-tabbar" className="h-[70px] shrink-0" />
              )}
              <div className="workspace-content-host flex min-h-0 flex-1 flex-col">
                <SettingsScreen />
              </div>
              <button type="button" onClick={() => setShowProjectTabs(false)}>
                Hide project strip
              </button>
            </div>
          );
        },
      }),
      history: createMemoryHistory(),
    });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    try {
      const back = page.getByRole("button", { name: "Back", exact: true });
      await expect.element(back).toBeVisible();
      const topbar = back.element().closest<HTMLElement>('[data-slot="settings-topbar"]')!;
      const toolbar = page.elementLocator(topbar);
      const bell = toolbar.getByRole("button", { name: "Notifications" });
      const restore = toolbar.getByRole("button", { name: "Restore defaults" });
      const dirty = page.getByRole("status").filter({ hasText: "Unsaved changes" });
      await expect.element(restore).toBeVisible();
      for (const scale of ZOOM_SNAP_POINTS) {
        const physicalScale = baseZoom * scale;
        const left = nativeLeft / physicalScale;
        const right = nativeRight / physicalScale;
        const bottom = nativeHeight / physicalScale;
        await page.viewport(Math.round(840 / physicalScale), Math.round(620 / physicalScale));
        geometry.update(left, right, bottom);
        await expect.element(dirty).toHaveTextContent(label);
        expect(getComputedStyle(topbar).paddingLeft).toBe("20px");
        expect(getComputedStyle(topbar).paddingRight).toBe("20px");
        expectReachable(back.element(), 0, 0);
        expectReachable(bell.element(), 0, 0);
        expectReachable(restore.element(), 0, 0);
        const statusLabel = dirty.element().querySelector("span")!;
        expect(statusLabel.title).toContain(label);
        expect(statusLabel.scrollWidth).toBeGreaterThan(statusLabel.clientWidth);
        expect(statusLabel.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
        const content = document.querySelector('[data-slot="settings-scroll"]')!;
        expect(content.getBoundingClientRect().height).toBeGreaterThanOrEqual(200);
      }
      await page.getByRole("button", { name: "Hide project strip" }).click();
      const scale = baseZoom * ZOOM_SNAP_POINTS.at(-1)!;
      await expect
        .poll(() => getComputedStyle(topbar).paddingLeft)
        .toBe(expectedCaptionPadding(platform, 20, nativeLeft / scale));
      expect(getComputedStyle(topbar).paddingRight).toBe(
        expectedCaptionPadding(platform, 20, nativeRight / scale),
      );
      expectReachable(back.element(), nativeLeft / scale, nativeRight / scale);
      expectReachable(bell.element(), nativeLeft / scale, nativeRight / scale);
    } finally {
      await view.unmount();
      unregisterDraftSource(sourceId);
      useSettingsLabsStore.getState().setEditorialSettings(previousDesign);
      geometry.restore();
      client.clear();
      await page.viewport(previousViewport.width, previousViewport.height);
    }
  },
);

it.each(platformCaptions)(
  "keeps Diagnostics popout actions clear of $platform caption buttons",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight }) => {
    const geometry = withOverlayGeometry(platform);
    vi.stubGlobal("__TABS_IS_POPOUT__", true);
    const title = document.title;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createRouter({
      routeTree: createRootRoute({ component: DiagnosticsSettings }),
      history: createMemoryHistory(),
    });
    const view = await render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    try {
      const header = page.getByRole("banner");
      const row = header
        .element()
        .querySelector<HTMLElement>('[data-slot="diagnostics-popout-titlebar"]')!;
      for (const scale of ZOOM_SNAP_POINTS) {
        const physicalScale = baseZoom * scale;
        const width = Math.round(540 / physicalScale);
        const left = nativeLeft / physicalScale;
        const right = nativeRight / physicalScale;
        const height = (platform === "darwin" ? 42 : nativeHeight) / physicalScale;
        await page.viewport(width, Math.round(380 / physicalScale));
        geometry.update(left, right, height);
        await expect
          .poll(() => getComputedStyle(row).paddingRight)
          .toBe(expectedCaptionPadding(platform, 14, right));
        await expect
          .poll(() => getComputedStyle(row).paddingLeft)
          .toBe(expectedCaptionPadding(platform, 14, left));
        const actionBounds = [];
        for (const label of ["Quick check", "Export", "Refresh"]) {
          const action = header.getByRole("button", { name: label, exact: true });
          await expect.element(action).toBeVisible();
          const button = action.element() as HTMLButtonElement;
          const bounds = button.getBoundingClientRect();
          expect(bounds.left).toBeGreaterThanOrEqual(left);
          expect(bounds.right).toBeLessThanOrEqual(window.innerWidth - right);
          if (!button.disabled) expectReachable(button, left, right);
          actionBounds.push(bounds);
        }
        expect(actionBounds[0]!.top).toBe(actionBounds[2]!.top);
        expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(height);
      }
    } finally {
      await view.unmount();
      client.clear();
      document.title = title;
      geometry.restore();
    }
  },
);

it.each(
  platformCaptions.flatMap((caption) => [
    { ...caption, separateTools: false },
    { ...caption, separateTools: true },
  ]),
)(
  "keeps classic project actions reachable on $platform with separate tool row $separateTools",
  async ({ platform, baseZoom, nativeLeft, nativeRight, nativeHeight, separateTools }) => {
    const geometry = withOverlayGeometry(platform);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const openSettings = vi.fn();
    const stopRecording = vi.fn();
    const addTab = vi.fn();
    const projects = Array.from(
      { length: 6 },
      (_, i): Project => ({
        id: ProjectId.makeUnsafe(`project-${i}`),
        name: `Project ${i + 1}`,
        cwd: `/workspace/project-${i}`,
        defaultModelSelection: null,
        expanded: false,
        scripts: [],
      }),
    );
    const activeProject = projects[5]!;
    const activateProject = vi.fn();
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <>
            <ProjectTabs
              projects={projects}
              openProjects={projects}
              activeProjectId={activeProject.id}
              pendingTabIds={separateTools ? ["pending"] : []}
              activePendingTabId={null}
              onActivateProject={activateProject}
              onCloseProject={() => {}}
              onNewTab={addTab}
              onActivatePendingTab={() => {}}
              onClosePendingTab={() => {}}
              showSettings={!separateTools}
              hasToolbar={separateTools}
              onOpenSettings={openSettings}
            />
            {separateTools && (
              <ProjectToolBar
                activeToolId="browser"
                availableTools={availableTools}
                onSelectTool={() => {}}
                onOpenSettings={openSettings}
              />
            )}
          </>
        ),
      }),
      history: createMemoryHistory(),
    });
    const view = await render(
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </QueryClientProvider>
      </AppAtomRegistryProvider>,
    );
    let browserView: Awaited<ReturnType<typeof render>> | undefined;
    try {
      const titlebar = document.querySelector<HTMLElement>('[data-slot="workspace-tabbar"]')!;
      browserView = await renderBrowserActions(stopRecording);
      const settings = page.getByRole("button", { name: "Settings", exact: true });
      const add = page.getByRole("button", { name: "New tab", exact: true });
      const selectedProject = page.getByRole("button", { name: activeProject.name, exact: true });
      const track = titlebar.querySelector('[data-slot="workspace-project-track"]')!;
      const activeTab = track.querySelector('[data-active="true"]')!;
      for (const scale of ZOOM_SNAP_POINTS) {
        const physicalScale = baseZoom * scale;
        const left = nativeLeft / physicalScale;
        const right = nativeRight / physicalScale;
        await page.viewport(Math.round(840 / physicalScale), Math.round(620 / physicalScale));
        geometry.update(left, right, nativeHeight / physicalScale);
        await expect
          .poll(() => getComputedStyle(titlebar).paddingRight)
          .toBe(expectedCaptionPadding(platform, 12, right));
        await expect
          .poll(() => getComputedStyle(titlebar).paddingLeft)
          .toBe(expectedCaptionPadding(platform, 12, left));
        expectReachable(add.element(), left, right);
        await expectSelectedProjectInView(track, `Selected tab at ${scale * 100}% zoom`);
        if (platform === "darwin") {
          const barBounds = titlebar.getBoundingClientRect();
          const centerY = barBounds.top + nativeHeight / physicalScale / 2;
          const projectBounds = expectReachable(selectedProject.element(), left, right);
          const tabBounds = activeTab.getBoundingClientRect();
          expect(
            Math.abs(projectBounds.top + projectBounds.height / 2 - centerY),
            `project at ${scale * 100}% (tab y=${tabBounds.top - barBounds.top}, h=${tabBounds.height}, label y=${projectBounds.top - barBounds.top}, h=${projectBounds.height})`,
          ).toBeLessThan(2);
          if (separateTools) {
            const addBounds = add.element().getBoundingClientRect();
            expect(Math.abs(addBounds.top + addBounds.height / 2 - centerY)).toBeLessThan(2);
            if (scale === 1) expect(barBounds.height).toBeLessThanOrEqual(46);
          }
        }
        if (scale === 1 && !separateTools) {
          expect(settings.element().getBoundingClientRect().top).toBeLessThan(
            add.element().getBoundingClientRect().bottom,
          );
        }
        if (separateTools) {
          expect(settings.element().getBoundingClientRect().top).toBeLessThan(
            page.getByRole("tablist", { name: "Project tools" }).element().getBoundingClientRect()
              .bottom,
          );
        }
        await add.click();
        for (const label of [...browserActions, "Stop video recording", "Settings"]) {
          const action = page.getByRole("button", { name: label, exact: true });
          expectReachable(action.element(), separateTools ? 0 : left, separateTools ? 0 : right);
        }
        await settings.click();
        await page.getByRole("button", { name: "Stop video recording", exact: true }).click();
      }
      expect(addTab).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length);
      expect(openSettings).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length);
      expect(stopRecording).toHaveBeenCalledTimes(ZOOM_SNAP_POINTS.length);
      geometry.setFullscreen(true);
      await expect.poll(() => getComputedStyle(titlebar).paddingLeft).toBe("12px");
      await expect.poll(() => getComputedStyle(titlebar).paddingRight).toBe("12px");
      expect(titlebar.hasAttribute("data-mac-caption")).toBe(false);
      geometry.update(0, 0, 0);
      geometry.setFullscreen(false);
      if (platform === "darwin") {
        const measured = nativeLeft / (baseZoom * ZOOM_SNAP_POINTS.at(-1)!);
        await expect
          .poll(() => getComputedStyle(titlebar).paddingLeft)
          .toBe(expectedCaptionPadding(platform, 12, measured));
        geometry.update(0, measured, nativeHeight / (baseZoom * ZOOM_SNAP_POINTS.at(-1)!));
        await expect
          .poll(() => getComputedStyle(titlebar).paddingRight)
          .toBe(expectedCaptionPadding(platform, 12, measured));
        expectReachable(add.element(), 0, measured);
      }
      geometry.setFullscreen(true);
      await expect.poll(() => getComputedStyle(titlebar).paddingLeft).toBe("12px");
      await add.click();
      (selectedProject.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      expect(activateProject).toHaveBeenCalledWith(activeProject.id);
    } finally {
      await browserView?.unmount();
      await view.unmount();
      client.clear();
      geometry.restore();
    }
  },
);
