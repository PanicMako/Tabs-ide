import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useAtomValue } from "@effect/atom-react";
import { InterfaceStudyTopBar } from "../InterfaceStudyTopBar";
import { Route } from "../../routes/_chat.index";
import {
  appAtomRegistry,
  AppAtomRegistryProvider,
  resetAppAtomRegistryForTests,
} from "../../state/atomRegistry";
import { applyShellStreamItemToAtoms, readModelStateAtom } from "../../state/readModel";
import { workspaceShellAtom } from "../../state/workspaceShell";
import type { Project, Thread } from "../../types";
import {
  createDefaultWorkspaceShellPersistedState,
  useWorkspaceShellStore,
} from "../../workspaceShellStore";

const fixture = vi.hoisted(() => ({
  navigate: vi.fn(),
  readProjection: vi.fn(),
  readMetadata: vi.fn(),
  readTitles: vi.fn(),
  startThread: vi.fn(),
  supportsMetadata: true,
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => fixture.navigate,
  useLocation: () => ({ pathname: "/" }),
}));

vi.mock("../../hooks/useHandleNewThread", () => ({
  useHandleNewThread: () => ({ handleNewThread: fixture.startThread }),
}));

vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi: async () => ({
    orchestration: {
      getThreadProjection: fixture.readProjection,
      getThreadLinkMetadata: fixture.readMetadata,
      getThreadTitles: fixture.readTitles,
    },
  }),
  environmentConfig: () => ({
    environment: { capabilities: { threadLinkMetadata: fixture.supportsMetadata } },
  }),
}));

const environmentId = EnvironmentId.make("restore-machine");
const projectId = ProjectId.make("restore-project");
const rememberedId = ThreadId.make("older-thread");
const fallbackId = ThreadId.make("newer-thread");
const project = {
  id: projectId,
  environmentId,
  name: "Restore project",
  cwd: "/restore",
} as Project;
const fallback = { id: fallbackId, environmentId, projectId, archivedAt: null } as Thread;
const when = DateTime.makeUnsafe("2026-10-01T00:00:00.000Z");
const projection = {
  thread: {
    id: rememberedId,
    projectId,
    archivedAt: null,
    deletedAt: null,
    createdAt: when,
    title: "Older conversation",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6" },
  },
  updatedAt: when,
  messages: [],
  plans: [],
  checkpoints: [],
};
const View = Route.options.component!;
let unsubscribeStore: () => void;
let queryClient: QueryClient;

beforeEach(() => {
  fixture.navigate.mockReset();
  fixture.readProjection.mockReset();
  fixture.readMetadata.mockReset();
  fixture.readTitles.mockReset();
  fixture.startThread.mockReset();
  fixture.supportsMetadata = true;
  resetAppAtomRegistryForTests();
  useWorkspaceShellStore.setState(createDefaultWorkspaceShellPersistedState());
  unsubscribeStore = useWorkspaceShellStore.subscribe((state) =>
    appAtomRegistry.set(workspaceShellAtom, state),
  );
  useWorkspaceShellStore.getState().openProject(projectId);
  useWorkspaceShellStore.getState().rememberThread(projectId, rememberedId);
  appAtomRegistry.set(readModelStateAtom, {
    projects: [project],
    threads: [fallback],
    threadsHydrated: true,
  });
  queryClient = new QueryClient();
});

afterEach(() => {
  queryClient.clear();
  unsubscribeStore();
  useWorkspaceShellStore.setState(createDefaultWorkspaceShellPersistedState());
});

function renderAgents() {
  return render(
    <QueryClientProvider client={queryClient}>
      <AppAtomRegistryProvider>
        <View />
      </AppAtomRegistryProvider>
    </QueryClientProvider>,
  );
}

function destination(threadId: ThreadId) {
  return { to: "/$environmentId/$threadId", params: { environmentId, threadId }, replace: true };
}

it("loads the saved older conversation before falling back to a visible conversation", async () => {
  fixture.readProjection.mockResolvedValue(projection);
  await renderAgents();
  await expect.poll(() => fixture.navigate.mock.calls).toEqual([[destination(rememberedId)]]);
  expect(fixture.readMetadata).not.toHaveBeenCalled();
  expect(fixture.startThread).not.toHaveBeenCalled();
});

it("falls back if the omitted conversation is archived", async () => {
  fixture.readProjection.mockResolvedValue({
    ...projection,
    thread: { ...projection.thread, archivedAt: when },
  });
  await renderAgents();
  await expect.poll(() => fixture.navigate.mock.calls).toEqual([[destination(fallbackId)]]);
  expect(
    useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[projectId],
  ).toBeUndefined();
});

it("verifies a deleted conversation with title lookup on older peers", async () => {
  fixture.supportsMetadata = false;
  fixture.readProjection.mockRejectedValue(new Error("Thread not found"));
  fixture.readTitles.mockResolvedValue({});
  await renderAgents();
  await expect.poll(() => fixture.navigate.mock.calls).toEqual([[destination(fallbackId)]]);
  expect(fixture.readMetadata).not.toHaveBeenCalled();
  expect(fixture.readTitles).toHaveBeenCalledWith({ threadIds: [rememberedId] });
  expect(
    useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[projectId],
  ).toBeUndefined();
});

it("keeps the saved conversation after a transient failure and restores it after retry", async () => {
  fixture.readProjection
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce(projection);
  fixture.readMetadata.mockRejectedValue(new Error("Connection lost"));
  await renderAgents();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[projectId]).toBe(
    rememberedId,
  );
  expect(fixture.navigate).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => fixture.navigate.mock.calls).toEqual([[destination(rememberedId)]]);
});

it("clears an authoritative removal without waiting for a history page", () => {
  applyShellStreamItemToAtoms(
    { kind: "thread.removed", location: "active", sequence: 11, threadId: rememberedId },
    environmentId,
  );
  expect(
    useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[projectId],
  ).toBeUndefined();
});

it("leaves the project switcher usable while the selected peer is disconnected", async () => {
  const peerProject = { ...project, id: ProjectId.make("peer"), name: "Peer" };
  const store = useWorkspaceShellStore.getState();
  store.openProject(peerProject.id);
  store.syncProjects([project], [fallback]);
  store.rememberThread(project.id, fallbackId);

  function Shell() {
    const { projects } = useAtomValue(readModelStateAtom);
    const activeProjectId = useWorkspaceShellStore((state) => state.session.activeProjectId);
    const activeProject = projects.find((entry) => entry.id === activeProjectId) ?? null;
    return (
      <>
        <InterfaceStudyTopBar
          projects={projects}
          openProjects={projects}
          activeProject={activeProject}
          pendingTabIds={[]}
          activePendingTabId={null}
          activeToolId="agents"
          availableTools={[]}
          onActivateProject={store.setActiveProject}
          onCloseProject={() => {}}
          onNewTab={() => {}}
          onActivatePendingTab={() => {}}
          onClosePendingTab={() => {}}
          onSelectTool={() => {}}
          onOpenSettings={() => {}}
        />
        {activeProject ? <View /> : null}
      </>
    );
  }

  await render(
    <QueryClientProvider client={queryClient}>
      <AppAtomRegistryProvider>
        <Shell />
      </AppAtomRegistryProvider>
    </QueryClientProvider>,
  );
  const switcher = page.getByRole("button", { name: /Current project: No Project/ });
  await expect.element(switcher).toBeVisible();
  expect(fixture.navigate).not.toHaveBeenCalled();
  expect(fixture.readProjection).not.toHaveBeenCalled();
  await switcher.click();
  await page.getByRole("menuitem", { name: /Restore project/ }).click();
  await expect.poll(() => fixture.navigate.mock.calls).toEqual([[destination(fallbackId)]]);

  store.syncProjects([project, peerProject], [fallback]);
  expect(useWorkspaceShellStore.getState().session.activeProjectId).toBe(project.id);
});
