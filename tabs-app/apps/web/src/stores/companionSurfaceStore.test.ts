import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCompanionSurfaceStore } from "./companionSurfaceStore";
import { useRightPanelStore } from "./rightPanelStore";

const storage = vi.hoisted(() => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
    clear: () => items.clear(),
  };
  vi.stubGlobal("localStorage", storage);
  return storage;
});

const scope = "primary:local-thread";
const storageKey = "tabs:companion-workspaces:v1";
const panelStorageKey = "tabs:right-panel-state:v3";
const target = {
  viaEnvironmentId: EnvironmentId.make("source"),
  environmentId: EnvironmentId.make("peer"),
  threadId: ThreadId.make("thread"),
};

const store = useCompanionSurfaceStore;
beforeEach(() => store.setState({ workspaces: {} }));

afterEach(() => {
  useRightPanelStore.setState({ isOpen: false, activeTab: "diff", choosingSurface: true });
  storage.clear();
});
afterAll(() => vi.unstubAllGlobals());

it("opens independent browsers while reusing singleton tools within each thread", () => {
  const a = store.getState().open("thread-a", "browser");
  const b = store.getState().open("thread-a", "browser");
  expect(a).not.toBe(b);
  const files = store.getState().open("thread-a", "files");
  expect(store.getState().open("thread-a", "files")).toBe(files);
  store.getState().update("thread-a", a, { url: "https://one.test", title: "One" });
  store.getState().update("thread-a", b, { url: "https://two.test" });
  store.getState().open("thread-b", "browser");
  expect(store.getState().workspaces["thread-a"]?.tabs.map((tab) => tab.url)).toEqual([
    "https://one.test",
    "https://two.test",
    undefined,
  ]);
  expect(store.getState().workspaces["thread-b"]?.tabs).toHaveLength(1);
});
it("closing selects a neighbor without changing another thread or losing a file draft", () => {
  const a = store.getState().open("a", "browser");
  const b = store.getState().open("a", "files");
  const c = store.getState().open("a", "queue");
  store.getState().update("a", b, { selectedPath: "src/main.ts", draftContents: "unsaved" });
  store.getState().activate("a", b);
  store.getState().close("a", a);
  expect(store.getState().workspaces.a?.activeId).toBe(b);
  expect(store.getState().workspaces.a?.tabs[0]?.draftContents).toBe("unsaved");
  store.getState().close("a", b);
  expect(store.getState().workspaces.a?.activeId).toBe(c);
  store.getState().close("a", c);
  expect(store.getState().workspaces.a).toEqual({ tabs: [], activeId: null });
});
it("opens a new tab for every device, and keeps each device's identity", () => {
  const a = store.getState().open("t", "device");
  const b = store.getState().open("t", "device");
  expect(a).not.toBe(b);
  store.getState().update("t", a, { deviceId: "SIM-1", platform: "ios", title: "My phone" });
  const tabs = store.getState().workspaces.t?.tabs;
  expect(tabs?.map((tab) => tab.deviceId)).toEqual(["SIM-1", undefined]);
  expect(tabs?.[0]?.title).toBe("My phone");
});
it("opens one tab per side chat and keeps each one's thread", () => {
  const first = store.getState().open("p", "sidechat", { sideChatThreadId: "side-1" });
  const second = store.getState().open("p", "sidechat", { sideChatThreadId: "side-2" });
  expect(first).not.toBe(second);
  expect(store.getState().workspaces.p?.tabs.map((tab) => tab.sideChatThreadId)).toEqual([
    "side-1",
    "side-2",
  ]);
  store.getState().close("p", first);
  expect(store.getState().workspaces.p?.tabs.map((tab) => tab.sideChatThreadId)).toEqual([
    "side-2",
  ]);
});

it("focuses an existing linked tab only when all three identities match", () => {
  const store = useCompanionSurfaceStore.getState();
  const local = store.open(scope, "files");
  store.openLinkedThread(scope, target);
  const first = useCompanionSurfaceStore.getState().workspaces[scope]?.activeId;

  store.openLinkedThread(scope, {
    ...target,
    viaEnvironmentId: EnvironmentId.make("second-source"),
  });
  const second = useCompanionSurfaceStore.getState().workspaces[scope]?.activeId;
  expect(second).not.toBe(first);

  store.openLinkedThread(scope, target);
  const workspace = useCompanionSurfaceStore.getState().workspaces[scope];
  expect(workspace?.tabs.map((tab) => tab.id)).toEqual([local, first, second]);
  expect(workspace?.activeId).toBe(first);
});

it("restores only linked identities and preserves existing local tabs", async () => {
  const store = useCompanionSurfaceStore.getState();
  const local = store.open(scope, "browser", { url: "https://example.test/" });
  store.openLinkedThread(scope, { ...target, transcript: "secret" } as typeof target);
  useRightPanelStore.getState().openPanel("linked");
  const persisted = storage.getItem(storageKey);
  const panel = storage.getItem(panelStorageKey);
  expect(persisted).not.toBeNull();
  expect(panel).not.toBeNull();
  expect(persisted).not.toContain("secret");
  const tabs = useCompanionSurfaceStore.getState().workspaces[scope]?.tabs;
  const linked = tabs?.find((tab) => tab.kind === "linked");
  expect(linked).toEqual({ id: expect.any(String), kind: "linked", linkedThread: target });

  useCompanionSurfaceStore.setState({ workspaces: {} });
  useRightPanelStore.setState({ isOpen: false, activeTab: "diff", choosingSurface: true });
  storage.setItem(storageKey, persisted!);
  storage.setItem(panelStorageKey, panel!);
  await useCompanionSurfaceStore.persist.rehydrate();
  await useRightPanelStore.persist.rehydrate();
  expect(useCompanionSurfaceStore.getState().workspaces[scope]).toMatchObject({
    activeId: linked?.id,
    tabs: [
      { kind: "browser", id: local, url: "https://example.test/" },
      { kind: "linked", id: linked?.id, linkedThread: target },
    ],
  });
  expect(useRightPanelStore.getState()).toMatchObject({
    isOpen: true,
    activeTab: "linked",
    choosingSurface: false,
  });
});
