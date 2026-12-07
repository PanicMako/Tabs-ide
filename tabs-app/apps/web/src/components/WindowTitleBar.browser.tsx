import "../index.css";
import "../interface-study.css";
import { ProjectId } from "@tabs/contracts";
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
import { AppAtomRegistryProvider } from "../state/atomRegistry";
import { ZOOM_SNAP_POINTS } from "../state/zoom";
import type { Project } from "../types";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import { ProjectTabs, ProjectToolBar } from "./WorkspaceShell";
import { DiagnosticsSettings } from "./settings/DiagnosticsSettings";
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

function withOverlayGeometry(platform: string) {
  let fullscreen: boolean | undefined;
  const fullscreenEvents = new EventTarget();
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => platform,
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
        for (const label of ["Quick check", "Export", "Refresh"]) {
          const action = header.getByRole("button", { name: label, exact: true });
          await expect.element(action).toBeVisible();
          expectReachable(action.element(), left, right);
        }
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
        await expect
          .poll(() => {
            const viewport = track.getBoundingClientRect();
            const fillets = Array.from(activeTab.querySelectorAll(".tab-bottom-fillet"), (fillet) =>
              fillet.getBoundingClientRect(),
            );
            expect(fillets).toHaveLength(2);
            return Math.max(viewport.left - fillets[0]!.left, fillets[1]!.right - viewport.right);
          })
          .toBeLessThanOrEqual(1);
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
