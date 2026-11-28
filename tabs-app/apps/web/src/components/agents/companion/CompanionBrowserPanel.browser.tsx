import "../../../index.css";
import { EnvironmentId } from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { RightPanelTabs } from "../../RightPanelTabs";
import { useCompanionSurfaceStore } from "~/stores/companionSurfaceStore";
import { AppAtomRegistryProvider } from "~/state/atomRegistry";
import { hydrateClientSettings, updateClientSettings } from "~/state/settings";
import { useRightPanelStore } from "~/stores/rightPanelStore";
import { emptyBrowserState } from "./browserSession";

const mockAssets = vi.hoisted(() => ({
  createUrl: vi.fn(),
  primary: "primary",
}));
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/connection/environmentApiRegistry")>();
  const api = { assets: { createUrl: mockAssets.createUrl } };
  return {
    ...actual,
    getPrimaryEnvironmentId: () => mockAssets.primary,
    connectedEnvironmentApi: (id: string) => (id === mockAssets.primary ? api : null),
  };
});
vi.mock("~/hooks/useActiveProjectTarget", () => ({
  useActiveProjectTarget: () => ({
    projectId: "project",
    environmentId: mockAssets.primary,
    projectName: "Project",
    cwd: "/workspace",
  }),
}));
vi.mock("~/state/workspaceShell", () => ({
  useProjectWorkspaceSettings: () => null,
  useWorkspaceActiveProjectId: () => "project",
  workspaceShellActions: { rememberThread: () => undefined },
}));
vi.mock("./CompanionFilesPanel", () => ({ CompanionFilesPanel: () => null }));
vi.mock("./CompanionDiffPanel", () => ({ CompanionDiffPanel: () => null }));
vi.mock("./CompanionTerminalPanel", () => ({ CompanionTerminalPanel: () => null }));
vi.mock("./CompanionPRPanel", () => ({ CompanionPRPanel: () => null }));
vi.mock("~/components/NativePreviewAutomationHost", () => ({
  isNativeBrowserRecordingActive: () => false,
  startNativeBrowserRecording: vi.fn(),
  stopNativeBrowserRecording: vi.fn(),
}));
const scope = "primary:project";
const originalBridge = window.desktopBridge;
const originalWorkspace = useCompanionSurfaceStore.getState().workspaces;
const originalSettingsStorage = localStorage.getItem("tabs:client-settings:v1");
const originalPanel = useRightPanelStore.getState();
let sessionId: string;
let bridge: ReturnType<typeof mockBridge>;
function mockBridge() {
  return {
    onBrowserSessionState: vi.fn(() => vi.fn()),
    getBrowserHostState: vi.fn(async () => ({ available: true })),
    ensureBrowserSession: vi.fn(async () => {}),
    getBrowserSessionState: vi.fn(async () => ({
      ...emptyBrowserState("project", sessionId),
      currentUrl: "https://example.test/preserved",
      pageTitle: "Preserved page",
      canGoBack: true,
    })),
    navigateBrowserSession: vi.fn(async () => {}),
    activateBrowserSession: vi.fn(async () => {}),
    hideBrowserSession: vi.fn(async () => {}),
    setBrowserBounds: vi.fn(async () => {}),
    setBrowserZoomFactor: vi.fn(async () => {}),
    setBrowserAudioMuted: vi.fn(async () => {}),
  };
}
beforeEach(() => {
  useCompanionSurfaceStore.setState({ workspaces: {} });
  const id = useCompanionSurfaceStore
    .getState()
    .open(scope, "browser", { url: "https://example.test/preserved" });
  sessionId = `agents-surface-${id}`;
  useRightPanelStore.setState({ activeTab: "browser", choosingSurface: false, maximized: false });
  bridge = mockBridge();
  window.desktopBridge = bridge as unknown as NonNullable<Window["desktopBridge"]>;
});
afterEach(() => {
  if (originalSettingsStorage === null) localStorage.removeItem("tabs:client-settings:v1");
  else localStorage.setItem("tabs:client-settings:v1", originalSettingsStorage);
  hydrateClientSettings(true);
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
  useCompanionSurfaceStore.setState({ workspaces: originalWorkspace });
  useRightPanelStore.setState(originalPanel);
});
function Harness({ visible = true }: { visible?: boolean }) {
  return (
    <AppAtomRegistryProvider>
      <div style={{ width: 560, height: 500 }}>
        <RightPanelTabs mode="sidebar" visible={visible} onClose={() => {}} />
      </div>
    </AppAtomRegistryProvider>
  );
}
it("uses one compact navigation row and keeps preview tools accessible", async () => {
  const view = await render(<Harness />);
  try {
    await expect.element(page.getByLabelText("Browser URL")).toHaveValue("example.test/preserved");
    expect(document.querySelectorAll(".companion-toolbar")).toHaveLength(1);
    expect(document.querySelector(".companion-heading")).toBeNull();
    expect(
      document.querySelector(".companion-browser-toolbar")!.getBoundingClientRect().height,
    ).toBeLessThanOrEqual(48);
    await page.getByRole("button", { name: "Browser tools" }).click();
    const menu = page.getByRole("menu").element();
    const contents = menu.querySelector(".overflow-y-auto")!;
    expect(contents.scrollWidth).toBeLessThanOrEqual(contents.clientWidth);
    await page.getByRole("menuitemradio", { name: "Mobile" }).click();
    expect(useCompanionSurfaceStore.getState().workspaces[scope]?.tabs[0]?.viewportWidth).toBe(390);
    await page.getByRole("menuitem", { name: "Zoom in" }).click();
    expect(bridge.setBrowserZoomFactor).toHaveBeenCalledWith({
      projectId: "project",
      sessionId,
      zoomFactor: 1.1,
    });
  } finally {
    await view.unmount();
  }
});
it("detaches the native page on panel close and restores its existing session on reopen", async () => {
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledOnce());
    await page.getByRole("button", { name: "Browser tools" }).click();
    await vi.waitFor(() => expect(bridge.hideBrowserSession).toHaveBeenCalled());
    await view.rerender(<Harness visible={false} />);
    await vi.waitFor(() =>
      expect(bridge.setBrowserBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "project", sessionId, visible: false }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(bridge.activateBrowserSession).toHaveBeenCalledOnce();
    expect(document.querySelector(".companion-browser-host")).toBeNull();
    await view.rerender(<Harness />);
    await expect.element(page.getByLabelText("Browser URL")).toHaveValue("example.test/preserved");
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledTimes(2));
    expect(bridge.activateBrowserSession).toHaveBeenLastCalledWith({
      projectId: "project",
      sessionId,
    });
  } finally {
    await view.unmount();
  }
});
it("does not resurrect a page when startup finishes after its panel closes", async () => {
  let finish!: () => void;
  bridge.ensureBrowserSession.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(finish).toBeDefined());
    await view.rerender(<Harness visible={false} />);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(bridge.activateBrowserSession).not.toHaveBeenCalled();
    expect(bridge.setBrowserBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId, visible: false }),
    );
  } finally {
    await view.unmount();
  }
});

it("opens a new tab on the start page and only loads once an address is chosen", async () => {
  useCompanionSurfaceStore.setState({ workspaces: {} });
  useCompanionSurfaceStore.getState().open(scope, "browser");
  const view = await render(<Harness />);
  try {
    const field = page.getByRole("textbox", { name: "Search or enter address" });
    await expect.element(field).toBeVisible();
    expect(bridge.ensureBrowserSession).not.toHaveBeenCalled();
    await userEvent.type(field, "5173{Enter}");
    await vi.waitFor(() =>
      expect(bridge.ensureBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ initialUrl: "http://localhost:5173/" }),
      ),
    );
  } finally {
    await view.unmount();
  }
});

it("uses the same configured search engine on a blank tab and loaded address bar", async () => {
  updateClientSettings((settings) => ({ ...settings, browserSearchEngine: "brave" }));
  useCompanionSurfaceStore.setState({ workspaces: {} });
  useCompanionSurfaceStore.getState().open(scope, "browser");
  const view = await render(<Harness />);
  try {
    const start = page.getByRole("textbox", { name: "Search or enter address" });
    await userEvent.type(start, "first query{Enter}");
    await vi.waitFor(() =>
      expect(bridge.ensureBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ initialUrl: "https://search.brave.com/search?q=first%20query" }),
      ),
    );
    const address = page.getByRole("textbox", { name: "Browser URL" });
    await address.click();
    await expect.element(address).toHaveValue("https://example.test/preserved");
    await address.fill("second query");
    await expect.element(address).toHaveValue("second query");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(bridge.navigateBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://search.brave.com/search?q=second%20query" }),
      ),
    );
  } finally {
    await view.unmount();
  }
});

it("reopens an expired Finder HTML preview with a renewed URL and keeps the token out of storage", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const first = "http://localhost:1234/api/assets/first/report.html";
  const second = "http://localhost:1234/api/assets/second/report.html";
  mockAssets.createUrl
    .mockResolvedValueOnce({ relativeUrl: first, expiresAt: now + 60_000 })
    .mockResolvedValueOnce({ relativeUrl: second, expiresAt: now + 120_000 });

  useCompanionSurfaceStore.setState({ workspaces: {} });
  const id = useCompanionSurfaceStore.getState().open(scope, "browser", {
    desktopHtml: {
      environmentId: EnvironmentId.makeUnsafe(mockAssets.primary),
      filePath: "/tmp/report.html",
    },
  });
  sessionId = `agents-surface-${id}`;
  bridge.getBrowserSessionState.mockImplementation(async () => ({
    ...emptyBrowserState("project", sessionId),
    currentUrl: first + "#heading",
    pageTitle: "Report",
    canGoBack: false,
  }));
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledOnce());
    expect(bridge.ensureBrowserSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ initialUrl: first, sessionId }),
    );
    expect(localStorage.getItem("tabs:companion-workspaces:v1")).not.toContain(first);
    await view.rerender(<Harness visible={false} />);
    clock.mockReturnValue(now + 70_000);
    await view.rerender(<Harness />);
    await vi.waitFor(() =>
      expect(bridge.navigateBrowserSession).toHaveBeenCalledExactlyOnceWith({
        projectId: "project",
        sessionId,
        url: second + "#heading",
      }),
    );
    expect(localStorage.getItem("tabs:companion-workspaces:v1")).not.toContain(second);
  } finally {
    await view.unmount();
    clock.mockRestore();
  }
});
