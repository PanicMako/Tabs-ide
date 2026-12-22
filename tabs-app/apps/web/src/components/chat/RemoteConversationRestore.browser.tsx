import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import { flushSync } from "react-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Route } from "../../routes/_chat.$environmentId.$threadId";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "../../state/atomRegistry";
import { readModelStateAtom } from "../../state/readModel";

const fixture = vi.hoisted(() => ({
  connected: false,
  listeners: new Set<() => void>(),
  navigate: vi.fn(),
  read: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: ({ select }: { select: (params: unknown) => unknown }) =>
      select({ environmentId: "remote", threadId: "older" }),
    useSearch: ({ select }: { select: (search: unknown) => unknown }) => select({}),
  }),
  useLocation: () => "/remote/older",
  useNavigate: () => fixture.navigate,
}));

vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  onEnvironmentApiRegistryEvent: (listener: () => void) => {
    fixture.listeners.add(listener);
    return () => fixture.listeners.delete(listener);
  },
  environmentConfig: (id: string) => (fixture.connected && id === "remote" ? {} : null),
  connectEnvironmentApi: fixture.connect,
  environmentApi: async (id: string) => {
    if (!fixture.connected || id !== "remote") throw new Error("Machine disconnected");
    return { orchestration: { getThreadProjection: fixture.read } };
  },
}));

vi.mock("../ChatView", () => ({ default: () => null }));
vi.mock("../RightPanelTabs", () => ({ RightPanelTabs: () => null }));
vi.mock("../agents/AgentsSplitWorkspace", () => ({
  AgentsSplitWorkspace: () => <div>Conversation open</div>,
}));

const environmentId = EnvironmentId.make("remote");
const threadId = ThreadId.make("older");
const time = "2026-11-01T00:00:00.000Z";
const projection = {
  thread: {
    id: threadId,
    projectId: ProjectId.make("project"),
    title: "Older task",
    createdAt: time,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6" },
  },
  updatedAt: time,
  messages: [],
  plans: [],
  checkpoints: [],
};

function setConnected(connected: boolean) {
  flushSync(() => {
    fixture.connected = connected;
    for (const notify of fixture.listeners) notify();
  });
}

function renderRoute() {
  const View = Route.options.component!;
  return render(
    <AppAtomRegistryProvider>
      <View />
    </AppAtomRegistryProvider>,
  );
}

beforeEach(() => {
  resetAppAtomRegistryForTests();
  fixture.connected = false;
  fixture.connect.mockReset();
  fixture.read.mockReset().mockResolvedValue(projection);
  fixture.navigate.mockClear();
  appAtomRegistry.set(readModelStateAtom, {
    projects: [],
    threads: [],
    threadsHydrated: true,
    environmentSnapshots: {
      [environmentId]: {
        initialized: true,
        updatedAt: time,
        snapshotSequence: 10,
        olderSettled: {
          generation: 10,
          before: time,
          counts: [],
          countRevision: 0,
          countsRevision: 0,
          pages: {},
          changes: {},
        },
      },
    },
  });
});

it("waits for an explicit retry and reconnects just the selected owner", async () => {
  fixture.connect.mockImplementation(async () => setConnected(true));
  const view = await renderRoute();
  try {
    await expect.element(page.getByRole("alert")).toHaveTextContent("Machine disconnected");
    expect(fixture.connect).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect.element(page.getByText("Conversation open")).toBeVisible();
    expect(fixture.connect).toHaveBeenCalledExactlyOnceWith(environmentId);
    expect(fixture.read).toHaveBeenCalledExactlyOnceWith({ threadId });
  } finally {
    await view.unmount();
  }
});

it("retries a failed projection on a live machine without opening another socket", async () => {
  fixture.connected = true;
  fixture.read.mockRejectedValueOnce(new Error("Read interrupted"));
  const view = await renderRoute();
  try {
    await expect.element(page.getByRole("alert")).toHaveTextContent("Read interrupted");
    await page.getByRole("button", { name: "Retry" }).click();
    await expect.element(page.getByText("Conversation open")).toBeVisible();
    expect(fixture.connect).not.toHaveBeenCalled();
    expect(fixture.read).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
  }
});

it("reopens a settled conversation omitted from the machine's shell after it reconnects", async () => {
  const view = await renderRoute();
  try {
    await expect.element(page.getByRole("alert")).toHaveTextContent("Machine disconnected");
    expect(fixture.read).not.toHaveBeenCalled();
    setConnected(true);
    await expect.element(page.getByText("Conversation open")).toBeVisible();
    expect(fixture.read).toHaveBeenCalledExactlyOnceWith({ threadId });
    expect(appAtomRegistry.get(readModelStateAtom).threads).toMatchObject([
      { environmentId, id: threadId, title: "Older task" },
    ]);
    expect(fixture.navigate).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
  expect(fixture.listeners.size).toBe(0);
});

it("drops a late projection from the lost connection and reads the current one", async () => {
  let finish!: (value: typeof projection) => void;
  const delayed = new Promise<typeof projection>((resolve) => {
    finish = resolve;
  });
  fixture.read.mockReturnValueOnce(delayed);
  fixture.connected = true;
  const view = await renderRoute();
  try {
    await expect.poll(() => fixture.read.mock.calls.length).toBe(1);
    setConnected(false);
    await expect.element(page.getByRole("alert")).toHaveTextContent("Machine disconnected");
    finish({ ...projection, thread: { ...projection.thread, title: "Stale" } });
    await delayed;
    expect(appAtomRegistry.get(readModelStateAtom).threads).toHaveLength(0);
    setConnected(true);
    await expect.element(page.getByText("Conversation open")).toBeVisible();
    expect(fixture.read).toHaveBeenCalledTimes(2);
    expect(appAtomRegistry.get(readModelStateAtom).threads[0]?.title).toBe("Older task");
  } finally {
    await view.unmount();
  }
});

it("blocks a deep link before connecting and hides a mounted conversation when its profile changes", async () => {
  const { createCustomerProfile, deleteCustomerProfile, updateCustomerProfile } =
    await import("../../connection/customerProfiles");
  const profile = createCustomerProfile(
    { name: "Restricted", machineIds: [], localProjectIds: [] },
    { activate: true },
  );
  fixture.connected = true;
  const view = await renderRoute();
  try {
    await expect
      .element(page.getByText("This conversation is outside the current profile."))
      .toBeVisible();
    expect(fixture.read).not.toHaveBeenCalled();
    expect(fixture.connect).not.toHaveBeenCalled();
    updateCustomerProfile(profile.id, {
      name: profile.name,
      machineIds: ["remote"],
      localProjectIds: [],
    });
    await expect.element(page.getByText("Conversation open")).toBeVisible();
    updateCustomerProfile(profile.id, { name: profile.name, machineIds: [], localProjectIds: [] });
    await expect
      .element(page.getByText("This conversation is outside the current profile."))
      .toBeVisible();
    expect(fixture.read).toHaveBeenCalledTimes(1);
    await page.getByRole("button", { name: "Back to workspace" }).click();
    expect(fixture.navigate).toHaveBeenCalledWith({ to: "/", replace: true });
  } finally {
    await view.unmount();
    deleteCustomerProfile(profile.id);
  }
});

it("never publishes an older projection from an unselected local project", async () => {
  const { createCustomerProfile, deleteCustomerProfile } =
    await import("../../connection/customerProfiles");
  const { environmentTagPreferencesAtom } = await import("../../state/environmentTags");
  appAtomRegistry.set(environmentTagPreferencesAtom, {
    primaryEnvironmentId: "remote",
    remoteTags: new Map(),
  });
  const profile = createCustomerProfile(
    { name: "Local", machineIds: [], localProjectIds: ["other"] },
    { activate: true },
  );
  fixture.connected = true;
  const view = await renderRoute();
  try {
    await expect
      .element(page.getByText("This conversation is outside the current profile."))
      .toBeVisible();
    expect(fixture.read).toHaveBeenCalledTimes(1);
    expect(appAtomRegistry.get(readModelStateAtom).threads).toHaveLength(0);
  } finally {
    await view.unmount();
    deleteCustomerProfile(profile.id);
  }
});
