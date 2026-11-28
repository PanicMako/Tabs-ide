// @vitest-environment happy-dom
import { EnvironmentId, ThreadId, type DesktopBrowserLink } from "@tabs/contracts";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useCompanionSurfaceStore } from "../../stores/companionSurfaceStore";
import { useRightPanelStore } from "../../stores/rightPanelStore";
import { DesktopBrowserLinkReceiver } from "./DesktopBrowserLinkReceiver";
import {
  consumeDesktopBrowserMaximize,
  desktopHtmlGrantAt,
  getDesktopHtmlGrant,
} from "./desktopBrowserLinks";

const mocks = vi.hoisted(() => ({
  connected: false,
  params: undefined as { environmentId: string; threadId: string } | undefined,
  openPullRequests: true,
  navigate: vi.fn(async (_input: unknown) => {}),
  ensureScratch: vi.fn(async () => ({ projectId: "scratch" })),
  newThread: vi.fn(async () => "new-thread"),
  clearDraft: vi.fn(),
  createUrl: vi.fn(async (_input: unknown) => ({
    relativeUrl: "http://localhost:1234/api/assets/first/report.html",
    expiresAt: Date.now() + 20_000,
  })),
  openPullRequest: vi.fn((_url: string) => false),
  enqueuePromptLink: vi.fn((_url: string) => false),
  toast: vi.fn(),
  connectedListeners: new Set<(event: { type: "connected"; primary: true }) => void>(),
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: () => mocks.params,
  useNavigate: () => mocks.navigate,
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: mocks.newThread }),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (select: (settings: { pullRequestLinksOpenInApp: boolean }) => boolean) =>
    select({ pullRequestLinksOpenInApp: mocks.openPullRequests }),
}));
vi.mock("../../i18n/I18nProvider", () => ({ useT: () => (message: string) => message }));
vi.mock("../../lib/openPullRequestLink", () => ({ openPullRequestLink: mocks.openPullRequest }));
vi.mock("../promptLinks/promptLinkInbox", () => ({ enqueuePromptLink: mocks.enqueuePromptLink }));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("../../lib/settingsLayerStore", () => ({
  closeSettingsLayer: vi.fn(),
  useSettingsLayerStore: { getState: () => ({ open: false }) },
}));
vi.mock("../../state/composerDrafts", () => ({
  createScopedComposerDraftActions: () => ({ clearDraftThread: mocks.clearDraft }),
}));
vi.mock("../../connection/environmentApiRegistry", () => {
  const api = {
    projects: { ensureScratch: mocks.ensureScratch },
    assets: { createUrl: mocks.createUrl },
  };
  return {
    connectedEnvironmentApi: (id: string) => (mocks.connected && id === "primary" ? api : null),
    getPrimaryEnvironmentId: () => (mocks.connected ? "primary" : null),
    onEnvironmentApiRegistryEvent: (
      listener: (event: { type: "connected"; primary: true }) => void,
    ) => {
      mocks.connectedListeners.add(listener);
      return () => mocks.connectedListeners.delete(listener);
    },
  };
});

const threadId = ThreadId.makeUnsafe("new-thread");
const primary = EnvironmentId.makeUnsafe("primary");
const remote = EnvironmentId.makeUnsafe("remote");
const initialPanel = useRightPanelStore.getState();
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
let pending: DesktopBrowserLink[];
let notifications: Set<() => void>;
const take = vi.fn(async () => pending.splice(0));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connected = true;
  mocks.params = undefined;
  mocks.openPullRequests = true;
  useRightPanelStore.setState(initialPanel);
  useCompanionSurfaceStore.setState({ workspaces: {} });
  pending = [];
  notifications = new Set();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktopBridge", {
    takePendingBrowserLinks: take,
    onBrowserLinksPending: (listener: () => void) => {
      notifications.add(listener);
      return () => notifications.delete(listener);
    },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document
    .querySelectorAll("[data-companion-browser-scope]")
    .forEach((element) => element.remove());
  consumeDesktopBrowserMaximize(primary, threadId);
  useRightPanelStore.setState(initialPanel);
  useCompanionSurfaceStore.setState({ workspaces: {} });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = (ready = true) =>
  act(async () =>
    root.render(
      <StrictMode>
        <DesktopBrowserLinkReceiver ready={ready} />
      </StrictMode>,
    ),
  );

function showBrowser(environmentId: string) {
  mocks.params = { environmentId, threadId: "thread" };
  useRightPanelStore.getState().openPanel("browser");
  const panel = document.createElement("div");
  panel.dataset.companionBrowserScope = `${environmentId}:thread`;
  vi.spyOn(panel, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  document.body.append(panel);
}

it("waits for startup and primary identity, then stages a separate maximized scratch Browser", async () => {
  mocks.connected = false;
  pending.push({ kind: "web", url: "https://example.test/page" });
  await mount(false);
  await mount();
  expect(take).not.toHaveBeenCalled();

  mocks.navigate.mockImplementationOnce(async () => {
    expect(consumeDesktopBrowserMaximize(remote, threadId)).toBe(false);
    expect(consumeDesktopBrowserMaximize(primary, threadId)).toBe(true);
    expect(useCompanionSurfaceStore.getState().workspaces["primary:new-thread"]?.tabs[0]?.url).toBe(
      "https://example.test/page",
    );
  });
  await act(async () => {
    mocks.connected = true;
    for (const notify of mocks.connectedListeners) notify({ type: "connected", primary: true });
  });
  expect(take).toHaveBeenCalledOnce();
  expect(mocks.ensureScratch).toHaveBeenCalledOnce();
  expect(mocks.newThread).toHaveBeenCalledExactlyOnceWith("scratch", {
    environmentId: "primary",
    initialPrompt: "",
    skipNavigation: true,
  });
  expect(useRightPanelStore.getState().maximized).toBe(true);
});

it("routes prompt links and enabled pull requests before opening a Browser tab", async () => {
  mocks.enqueuePromptLink.mockReturnValueOnce(true);
  mocks.openPullRequest.mockReturnValueOnce(true);
  pending.push(
    { kind: "web", url: "https://buildwithtabs.com/new#prompt=Hello" },
    { kind: "web", url: "https://github.com/owner/repo/pull/4" },
  );
  await mount();
  expect(mocks.openPullRequest).toHaveBeenCalledExactlyOnceWith(
    "https://github.com/owner/repo/pull/4",
  );
  expect(mocks.newThread).not.toHaveBeenCalled();
});

it("opens ordinary links in the Browser already visible in the active conversation", async () => {
  showBrowser("remote");
  mocks.openPullRequests = false;
  pending.push({ kind: "web", url: "https://example.test/page" });
  await mount();
  const tabs = useCompanionSurfaceStore.getState().workspaces["remote:thread"]?.tabs;
  expect(tabs).toMatchObject([{ kind: "browser", url: "https://example.test/page" }]);
  expect(mocks.openPullRequest).not.toHaveBeenCalled();
  expect(mocks.newThread).not.toHaveBeenCalled();
});

it("never puts a Finder HTML file in a remote Browser scope", async () => {
  showBrowser("remote");
  pending.push({ kind: "html", filePath: "/Users/me/Report Files/report.html" });
  await mount();
  expect(mocks.createUrl).toHaveBeenCalledExactlyOnceWith({
    resource: {
      _tag: "draft-workspace-file",
      cwd: "/Users/me/Report Files",
      path: "/Users/me/Report Files/report.html",
    },
  });
  const { workspaces } = useCompanionSurfaceStore.getState();
  expect(workspaces["remote:thread"]).toBeUndefined();
  expect(workspaces["primary:new-thread"]?.tabs[0]).toMatchObject({
    desktopHtml: { environmentId: "primary", filePath: "/Users/me/Report Files/report.html" },
  });
  expect(workspaces["primary:new-thread"]?.tabs[0]?.url).toBeUndefined();
});

it("renews expired HTML grants and refuses to renew on a different environment", async () => {
  const source = { environmentId: primary, filePath: "/tmp/report.html" };
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const previous = await getDesktopHtmlGrant(source, primary);
  expect(await getDesktopHtmlGrant(source, primary)).toBe(previous);
  await expect(getDesktopHtmlGrant(source, remote)).rejects.toThrow("local environment");
  expect(mocks.createUrl).toHaveBeenCalledOnce();

  clock.mockReturnValue(previous.expiresAt + 1);
  mocks.createUrl.mockResolvedValueOnce({
    relativeUrl: "http://localhost:1234/api/assets/second/report.html",
    expiresAt: Date.now() + 20_000,
  });
  const refreshed = await getDesktopHtmlGrant(source, primary);
  expect(refreshed.url).toContain("/second/");
  expect(desktopHtmlGrantAt(source, previous.url + "#heading")).toBe(previous);
  expect(desktopHtmlGrantAt(source, refreshed.url)).toBe(refreshed);
});

it("keeps draining after an invalid link and accepts another queued batch", async () => {
  pending.push({ kind: "web", url: "file:///tmp/report.html" });
  await mount();
  expect(mocks.toast).toHaveBeenCalledOnce();
  expect(mocks.newThread).not.toHaveBeenCalled();

  await act(async () => {
    pending.push({ kind: "web", url: "https://example.test/second" });
    for (const notify of notifications) notify();
  });
  expect(mocks.newThread).toHaveBeenCalledOnce();
});
