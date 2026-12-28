import "../index.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ServerConfig,
} from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { pendingThreadTriagesAtom, pendingThreadTriageKey } from "../connection/threadTriageOutbox";
import { newCommandId } from "../lib/utils";
import { serverQueryKeys } from "../lib/serverReactQuery";
import { makeAppModelSelection } from "../modelSelection";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import { clientSettingsAtom, serverConfigAtom } from "../state/settings";
import { projectUiStateKey } from "../state/scopedStateStore";
import type { Project, Thread } from "../types";
import { AgentsThreadList } from "./WorkspaceShell";
import {
  AGENT_THREAD_DRAG_MIME,
  clearActiveAgentDrag,
  serializeAgentThreadDrag,
} from "./agents/agentDragPayload";
import { TooltipProvider } from "./ui/tooltip";

const { dispatch, listShares, changeShare } = vi.hoisted(() => ({
  dispatch: vi.fn(),
  listShares: vi.fn(),
  changeShare: vi.fn(),
}));
vi.mock("../connection/peerLinks", async (original) => ({
  ...(await original<typeof import("../connection/peerLinks")>()),
  listPeerThreadShares: listShares,
  changePeerThreadShare: changeShare,
}));
vi.mock("../nativeApi", async (original) => ({
  ...(await original<typeof import("../nativeApi")>()),
  ensureNativeApi: () => ({ server: { getConfig: async () => null } }),
}));
vi.mock("../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../connection/environmentApiRegistry")>()),
  environmentApi: async (id: string) => ({
    server: { getConfig: async () => ({ environment: { label: "Build server" } }) },
    git: { status: async () => ({ branch: "main" }) },
    orchestration: { dispatchCommand: (command: unknown) => dispatch(id, command) },
  }),
}));

const local = EnvironmentId.make("primary");
const remote = EnvironmentId.make("studio");
const project: Project = {
  id: ProjectId.make("project"),
  name: "Workspace",
  cwd: "/workspace",
  defaultModelSelection: null,
  expanded: true,
  scripts: [],
};
const createdAt = "2026-12-19T00:00:00Z";
const lead: Thread = {
  id: ThreadId.make("lead"),
  title: "Review",
  projectId: project.id,
  modelSelection: makeAppModelSelection("codex", "gpt-5"),
  runtimeMode: "full-access",
  interactionMode: "default",
  codexThreadId: null,
  session: null,
  messages: [],
  proposedPlans: [],
  error: null,
  createdAt,
  latestTurn: null,
  archivedAt: null,
  branch: null,
  worktreePath: null,
  turnDiffSummaries: [],
  activities: [],
};

it("separates machines with the same project and thread ids across folds, views and renames", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const model = appAtomRegistry.get(readModelStateAtom);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const storageKey = `tabs:collapsed-thread-parents:v1:${projectUiStateKey(remote, project.id)}`;
  const originalFolds = localStorage.getItem(storageKey);
  localStorage.removeItem(storageKey);
  appAtomRegistry.set(clientSettingsAtom, { ...settings, boringSidebarEnabled: true });
  appAtomRegistry.set(readModelStateAtom, {
    ...model,
    threads: [
      { ...lead, environmentId: local },
      { ...lead, environmentId: remote },
    ],
  });
  const list = (environmentId: EnvironmentId) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId }}
              threads={[
                { ...lead, environmentId },
                {
                  ...lead,
                  environmentId,
                  id: ThreadId.make("nested"),
                  parentThreadId: lead.id,
                  title: "Child",
                  settledAt: createdAt,
                },
                {
                  ...lead,
                  environmentId,
                  id: ThreadId.make("done"),
                  title: "Done",
                  settledAt: createdAt,
                },
                {
                  ...lead,
                  environmentId,
                  id: ThreadId.make("side"),
                  title: "Hidden side chat",
                  isSideChat: true,
                },
              ]}
              activeThreadId={lead.id}
              onSelectThread={() => {}}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );
  const view = await render(list(remote));
  try {
    await expect.element(page.getByText("Build server", { exact: true })).toBeVisible();
    expect(view.container.textContent).not.toContain("Hidden side chat");
    const active = page.getByRole("tab", { name: /Active/ });
    const wrapped = page.getByRole("tab", { name: /Wrapped/ });
    expect(active.element().textContent).toBe("Active1");
    expect(wrapped.element().textContent).toBe("Wrapped1");
    await expect.element(page.getByRole("button", { name: /^Child, settled,/ })).toBeVisible();
    expect(view.container.querySelector('button[aria-label="Reopen thread"]')).not.toBeNull();
    await wrapped.click();
    await expect.element(wrapped).toHaveAttribute("aria-selected", "true");
    await expect.element(active).toHaveAttribute("aria-selected", "false");
    await expect.element(page.getByRole("button", { name: /^Done,/ })).toBeVisible();
    expect(view.container.textContent).not.toContain("Child");
    await active.click();
    const leadRow = page.getByRole("button", { name: /^Review,/ });
    await leadRow.click({ position: { x: 14, y: 12 } });
    await page.getByRole("button", { name: "Hide nested under Review" }).click();
    await expect.element(page.getByText("1 nested")).toBeVisible();
    await view.rerender(list(local));
    await expect.element(page.getByText("Child", { exact: true })).toBeVisible();
    await view.rerender(list(remote));
    await expect.element(page.getByText("1 nested")).toBeVisible();
    await leadRow.click({ position: { x: 14, y: 12 } });
    await userEvent.keyboard("{F2}");
    const rename = page.getByRole("textbox", { name: "Rename thread" });
    await rename.fill("On server");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => dispatch.mock.calls.length).toBe(1);
    expect(dispatch).toHaveBeenCalledWith(
      remote,
      expect.objectContaining({ type: "thread.metadata.update", threadId: lead.id }),
    );
    expect(appAtomRegistry.get(readModelStateAtom).threads.map((thread) => thread.title)).toEqual([
      "Review",
      "On server",
    ]);
  } finally {
    await view.unmount();
    client.clear();
    appAtomRegistry.set(clientSettingsAtom, settings);
    appAtomRegistry.set(readModelStateAtom, model);
    if (originalFolds === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, originalFolds);
  }
});

it("shares only the chosen local thread with a phone while linked environments are off", async () => {
  const config = appAtomRegistry.get(serverConfigAtom);
  appAtomRegistry.set(serverConfigAtom, {
    environment: { environmentId: local, label: "Home", capabilities: { peerLinks: true } },
    settings: { ...DEFAULT_SERVER_SETTINGS, linkedEnvironmentsEnabled: false },
    providers: [],
  } as unknown as ServerConfig);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let phoneShared = false;
  listShares.mockImplementation(async () => [
    { sessionId: "phone", label: "Pocket", phone: true, canRead: phoneShared, owned: false },
    { sessionId: "reader", label: "Office", canRead: true, owned: false },
    { sessionId: "owner", label: "Laptop", canRead: true, owned: true },
  ]);
  changeShare.mockImplementation(async ({ enabled }: { enabled: boolean }) => {
    phoneShared = enabled;
    return { updated: true };
  });
  const list = (
    environmentId: EnvironmentId,
    runtimeMode: Thread["runtimeMode"] = "approval-required",
  ) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId }}
              threads={[{ ...lead, environmentId, runtimeMode }]}
              activeThreadId={lead.id}
              onSelectThread={() => {}}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );
  const view = await render(list(remote));
  try {
    const menu = page.getByRole("button", { name: "Thread actions for Review" });
    const action = page.getByRole("menuitem", { name: "Share with device…" });
    await page.getByRole("button", { name: /^Review,/ }).click({ position: { x: 14, y: 12 } });
    await menu.click();
    await expect.element(page.getByRole("menuitem", { name: "Archive thread" })).toBeVisible();
    await expect.element(action).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await view.rerender(list(local));
    await page.getByRole("button", { name: /^Review,/ }).click({ position: { x: 14, y: 12 } });
    await menu.click();
    await action.click();
    const dialog = page.getByRole("dialog", { name: "Share with device" });
    await expect.element(dialog.getByText(/answer questions and approve requests/)).toBeVisible();
    expect(listShares).toHaveBeenCalledExactlyOnceWith(lead.id);
    await expect.element(dialog.getByText("Linked machine · Read only")).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: /Laptop/ })).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Share with Pocket" }).click();
    await expect.element(dialog.getByText("Phone · Can read and respond")).toBeVisible();
    expect(changeShare).toHaveBeenCalledExactlyOnceWith({
      sessionId: "phone",
      threadId: lead.id,
      enabled: true,
    });
    await view.rerender(list(local, "full-access"));
    await expect.element(dialog.getByText("Phone · Can read and stop")).toBeVisible();
    await expect.element(dialog.getByText(/Switch this thread to Supervised/)).toBeVisible();
    await dialog.getByRole("button", { name: "Remove Pocket's access" }).click();
    await expect.element(dialog.getByText("Phone · No access")).toBeVisible();
    expect(changeShare).toHaveBeenLastCalledWith({
      sessionId: "phone",
      threadId: lead.id,
      enabled: false,
    });
    listShares.mockResolvedValue([]);
    await client.invalidateQueries({ queryKey: ["peer-thread-shares", lead.id] });
    await expect
      .element(dialog.getByText(/Settings → Remote Machines → Pair a phone/))
      .toBeVisible();
  } finally {
    await view.unmount();
    client.clear();
    appAtomRegistry.set(serverConfigAtom, config);
    listShares.mockReset();
    changeShare.mockReset();
  }
});

it.each([false, true])(
  "keeps working tasks in a compact filter (project folders: %s)",
  async (foldersEnabled) => {
    const settings = appAtomRegistry.get(clientSettingsAtom);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    appAtomRegistry.set(clientSettingsAtom, {
      ...settings,
      boringSidebarEnabled: foldersEnabled,
      sidebarWorkingShelfEnabled: true,
    });
    const running = {
      ...lead,
      environmentId: local,
      id: ThreadId.make("running"),
      title: "Build app",
      sidebarWork: {
        running: true,
        needsAttention: false,
        lastSentAt: createdAt,
        lastCompletedAt: null,
      },
    };
    const list = (needsAttention: boolean) => (
      <AppAtomRegistryProvider>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <div className="flex h-dvh">
              <AgentsThreadList
                active
                project={{ ...project, environmentId: local }}
                threads={[
                  { ...lead, environmentId: local },
                  { ...running, sidebarWork: { ...running.sidebarWork, needsAttention } },
                  {
                    ...running,
                    id: ThreadId.make("pin"),
                    title: "Pinned job",
                    pinnedAt: createdAt,
                  },
                ]}
                activeThreadId={lead.id}
                onSelectThread={() => {}}
                onCreateThread={() => {}}
                onDeleteThread={async () => {}}
                onArchiveThread={() => {}}
                onUnarchiveThread={() => {}}
              >
                {null}
              </AgentsThreadList>
            </div>
          </TooltipProvider>
        </QueryClientProvider>
      </AppAtomRegistryProvider>
    );
    const view = await render(list(false));
    try {
      const working = page.getByRole("button", { name: /Working\s*1/ });
      const job = page.getByText("Build app", { exact: true });
      const review = page.getByText("Review", { exact: true });
      const pinned = page.getByText("Pinned job", { exact: true });
      await expect.element(working).toHaveAttribute("aria-pressed", "false");
      await expect.element(job).not.toBeInTheDocument();
      await expect.element(pinned).toBeVisible();
      await working.click();
      await expect.element(job).toBeVisible();
      await expect.element(review).not.toBeInTheDocument();
      await expect.element(pinned).not.toBeInTheDocument();
      await page.getByRole("tab", { name: /Active/ }).click();
      await expect.element(review).toBeVisible();
      await working.click();
      await view.rerender(list(true));
      await expect.element(working).not.toBeInTheDocument();
      await expect.element(review).toBeVisible();
      await expect.element(job).toBeVisible();
      await view.rerender(list(false));
      await expect.element(working).toHaveAttribute("aria-pressed", "false");
    } finally {
      await view.unmount();
      client.clear();
      appAtomRegistry.set(clientSettingsAtom, settings);
    }
  },
);

it("uses the environment's snooze presets and persists per-thread automatic settlement", async () => {
  const config = appAtomRegistry.get(serverConfigAtom);
  appAtomRegistry.set(serverConfigAtom, {
    environment: { environmentId: local, label: "Home", capabilities: { peerLinks: false } },
    settings: { ...DEFAULT_SERVER_SETTINGS, snoozePresets: [{ kind: "after", minutes: 37 }] },
    providers: [],
  } as unknown as ServerConfig);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const list = (disabled: boolean, changes: Partial<Thread> = {}) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId: local }}
              threads={[
                {
                  ...lead,
                  environmentId: local,
                  autoSettleDisabledAt: disabled ? createdAt : null,
                  ...changes,
                },
              ]}
              activeThreadId={lead.id}
              onSelectThread={() => {}}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );
  const view = await render(list(false));
  try {
    const menu = page.getByRole("button", { name: "Thread actions for Review" });
    await menu.click();
    await page.getByRole("menuitem", { name: "Never auto-settle this thread" }).click();
    expect(dispatch).toHaveBeenCalledWith(
      local,
      expect.objectContaining({
        type: "thread.auto-settle.set",
        threadId: lead.id,
        enabled: false,
      }),
    );
    await view.rerender(list(true));
    await menu.click();
    await expect
      .element(page.getByRole("menuitem", { name: "Use automatic settlement rules" }))
      .toBeVisible();
    await page.getByRole("menuitem", { name: "Snooze", exact: true }).click();
    await expect.element(page.getByText(/In 37 minutes/)).toBeVisible();
    await page.getByRole("menuitem", { name: "Indefinitely" }).click();
    expect(dispatch).toHaveBeenCalledWith(
      local,
      expect.objectContaining({
        type: "thread.snooze",
        threadId: lead.id,
        snoozedUntil: "9999-12-31T23:59:59.000Z",
      }),
    );
    const snoozed = { snoozedAt: createdAt, snoozedUntil: "9999-12-31T23:59:59.000Z" };
    await view.rerender(list(true, snoozed));
    await page.getByRole("button", { name: "Open 1 snoozed thread" }).click();
    await expect.element(page.getByText("Snoozed indefinitely", { exact: true })).toBeVisible();
    await view.rerender(
      list(true, {
        ...snoozed,
        sidebarWork: {
          running: true,
          needsAttention: true,
          lastSentAt: null,
          lastCompletedAt: null,
          pendingRequest: { approval: false, createdAt: "2026-12-20T00:00:00Z" },
        },
      }),
    );
    await expect
      .element(page.getByRole("tab", { name: /Active/ }))
      .toHaveAttribute("aria-selected", "true");
    await expect
      .element(page.getByRole("button", { name: /^Review, needs attention/ }))
      .toBeVisible();
  } finally {
    await view.unmount();
    client.clear();
    appAtomRegistry.set(serverConfigAtom, config);
  }
});

it("groups selected threads per machine and lets users cancel a queued change", async () => {
  const client = new QueryClient();
  const original = appAtomRegistry.get(clientSettingsAtom);
  const before = appAtomRegistry.get(pendingThreadTriagesAtom);
  const key = "tabs:thread-triage-outbox:v1";
  const groupKey = "tabs:thread-groups:v1:" + projectUiStateKey(local, project.id);
  const storage = [key, groupKey].map((k) => [k, localStorage.getItem(k)] as const);
  localStorage.removeItem(groupKey);
  appAtomRegistry.set(clientSettingsAtom, { ...original, boringSidebarEnabled: false });
  const thread = { ...lead, environmentId: local };
  const entry = {
    threadId: lead.id,
    projectId: project.id,
    environmentId: local,
    commandId: newCommandId(),
    revision: "test",
    action: { type: "settle" as const },
    attempted: false,
  };
  localStorage.setItem(key, JSON.stringify([entry]));
  appAtomRegistry.set(pendingThreadTriagesAtom, { [pendingThreadTriageKey(thread)]: entry });
  const list = (environmentId: EnvironmentId) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId }}
              threads={[
                { ...lead, environmentId },
                { ...lead, environmentId, title: "Another", id: ThreadId.make("another") },
              ]}
              activeThreadId={lead.id}
              onSelectThread={() => {}}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );
  const view = await render(list(local));
  try {
    const cancel = page.getByRole("button", { name: "Cancel pending change for Review" });
    await expect.element(cancel).toBeVisible();
    await view.rerender(list(remote));
    await expect.element(cancel).not.toBeInTheDocument();
    await view.rerender(list(local));
    await cancel.click();
    await expect.element(cancel).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([]);
    await page
      .getByRole("button", { name: /^Another,/ })
      .click({ position: { x: 14, y: 12 }, modifiers: ["Shift"] });
    await expect.element(page.getByText("2 selected")).toBeVisible();
    await page.getByRole("button", { name: "Selected thread actions" }).click();
    await page.getByRole("menuitem", { name: /Add to group/ }).click();
    await page.getByRole("combobox", { name: "Group name" }).fill("Shipping");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const group = page.getByRole("button", { name: "Select group Shipping" });
    await expect.element(group).toBeVisible();
    await view.rerender(list(remote));
    await expect.element(group).not.toBeInTheDocument();
    await view.rerender(list(local));
    await expect.element(group).toBeVisible();
    const row = page
      .getByRole("button", { name: /^Another,/ })
      .element()
      .closest('[draggable="true"]');
    expect(row).toBeTruthy();
    const dataTransfer = new DataTransfer();
    row!.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
    const pin = page.getByText("Pin", { exact: true });
    await expect.element(pin).toBeVisible();
    const mismatched = new DataTransfer();
    mismatched.setData(
      AGENT_THREAD_DRAG_MIME,
      serializeAgentThreadDrag({
        type: "tabs:agent-thread",
        environmentId: remote,
        projectId: project.id,
        threadId: ThreadId.make("another"),
      }),
    );
    dispatch.mockClear();
    pin
      .element()
      .dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: mismatched }),
      );
    expect(dispatch).not.toHaveBeenCalled();
    pin
      .element()
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    await expect
      .poll(() => dispatch.mock.calls)
      .toContainEqual([
        local,
        expect.objectContaining({ type: "thread.pin", threadId: "another" }),
      ]);
    await expect.element(pin).not.toBeInTheDocument();
  } finally {
    clearActiveAgentDrag();
    await view.unmount();
    client.clear();
    for (const [k, v] of storage)
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    appAtomRegistry.set(clientSettingsAtom, original);
    appAtomRegistry.set(pendingThreadTriagesAtom, before);
  }
});

it("sorts and manually reorders Active threads while preserving attention, groups, Working filter, cross-shelf drag, open-to-side, and pins", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const config = appAtomRegistry.get(serverConfigAtom);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const groupKey = "tabs:thread-groups:v1:" + projectUiStateKey(local, project.id);
  const originalGroups = localStorage.getItem(groupKey);
  const onOpenThreadToSide = vi.fn();
  appAtomRegistry.set(clientSettingsAtom, {
    ...settings,
    boringSidebarEnabled: false,
    sidebarWorkingShelfEnabled: true,
  });
  appAtomRegistry.set(serverConfigAtom, {
    environment: {
      environmentId: local,
      label: "Home",
      capabilities: { threadActiveReorder: true },
    },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
  } as unknown as ServerConfig);
  client.setQueryData(serverQueryKeys.config(remote), {
    environment: {
      environmentId: remote,
      label: "Build server",
      capabilities: { threadActiveReorder: true },
    },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
  } as unknown as ServerConfig);
  localStorage.removeItem(groupKey);

  const makeThread = (id: string, title: string, overrides: Partial<Thread> = {}): Thread => ({
    ...lead,
    environmentId: local,
    id: ThreadId.make(id),
    title,
    createdAt: "2026-03-09T09:00:00.000Z",
    updatedAt: "2026-03-09T09:00:00.000Z",
    ...overrides,
  });

  const threadsFor = (environmentId: EnvironmentId, extra: Thread[] = []): Thread[] => [
    makeThread("pinned-1", "Pinned top", {
      environmentId,
      pinnedAt: "2026-03-09T09:00:00.000Z",
      pinOrderKey: "f",
    }),
    makeThread("pinned-2", "Pinned bottom", {
      environmentId,
      pinnedAt: "2026-03-09T09:00:00.000Z",
      pinOrderKey: "t",
    }),
    makeThread("attn", "Urgent", {
      environmentId,
      activeOrderKey: "z",
      sidebarWork: {
        running: false,
        needsAttention: true,
        lastSentAt: null,
        lastCompletedAt: null,
      },
    }),
    makeThread("new-one", "Fresh", {
      environmentId,
      createdAt: "2026-03-09T12:00:00.000Z",
      activeOrderKey: null,
    }),
    makeThread("a", "Alpha", { environmentId, activeOrderKey: "f" }),
    makeThread("b", "Beta", { environmentId, activeOrderKey: "m" }),
    makeThread("c", "Gamma", { environmentId, activeOrderKey: "t" }),
    makeThread("working", "Running job", {
      environmentId,
      sidebarWork: {
        running: true,
        needsAttention: false,
        lastSentAt: "2026-03-09T13:00:00.000Z",
        lastCompletedAt: null,
      },
    }),
    ...extra,
  ];

  const renderList = (environmentId: EnvironmentId, threads = threadsFor(environmentId)) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId }}
              threads={threads}
              activeThreadId={ThreadId.make("a")}
              onSelectThread={() => {}}
              onOpenThreadToSide={onOpenThreadToSide}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );

  const visibleTitles = (container: Element) =>
    [...container.querySelectorAll<HTMLElement>('[draggable="true"] button[aria-label]')]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.includes(",") && !label.startsWith("Thread actions for "))
      .map((label) => label.split(",")[0]!);

  const rowFor = (title: string) =>
    page
      .getByRole("button", { name: new RegExp(`^${title},`) })
      .element()
      .closest('[draggable="true"]')!;

  const dragStart = (row: Element, environmentId: EnvironmentId, threadId: string) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData(
      AGENT_THREAD_DRAG_MIME,
      serializeAgentThreadDrag({
        type: "tabs:agent-thread",
        environmentId,
        projectId: project.id,
        threadId: ThreadId.make(threadId),
      }),
    );
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer }));
    return dataTransfer;
  };

  const view = await render(renderList(local));
  try {
    dispatch.mockClear();
    // Pins stay on top, attention above normal, unarranged Fresh ahead of arranged Alpha/Beta/Gamma, Working hidden.
    await expect.element(page.getByRole("button", { name: /^Gamma,/ })).toBeVisible();
    expect(visibleTitles(view.container)).toEqual([
      "Pinned top",
      "Pinned bottom",
      "Urgent",
      "Fresh",
      "Alpha",
      "Beta",
      "Gamma",
    ]);

    // Drag Gamma onto Alpha (top half -> before Alpha).
    const gammaTransfer = dragStart(rowFor("Gamma"), local, "c");
    const alphaRow = rowFor("Alpha");
    const alphaRect = alphaRow.getBoundingClientRect();
    alphaRow.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer: gammaTransfer,
        clientY: alphaRect.top + 2,
      }),
    );
    alphaRow.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: gammaTransfer,
        clientY: alphaRect.top + 2,
      }),
    );
    await expect.poll(() => dispatch.mock.calls.length).toBe(1);
    const [envArg, cmdArg] = dispatch.mock.calls[0] as [
      string,
      { type: string; threadId: string; orderKey: string },
    ];
    expect(envArg).toBe(local);
    expect(cmdArg.type).toBe("thread.active.reorder");
    expect(cmdArg.threadId).toBe("c");
    expect(cmdArg.orderKey < "f").toBe(true);
    expect(cmdArg.orderKey.startsWith("0")).toBe(true);

    // Mismatched environment payload is rejected.
    dispatch.mockClear();
    dragStart(rowFor("Gamma"), local, "c");
    const mismatched = new DataTransfer();
    mismatched.setData(
      AGENT_THREAD_DRAG_MIME,
      serializeAgentThreadDrag({
        type: "tabs:agent-thread",
        environmentId: remote,
        projectId: project.id,
        threadId: ThreadId.make("c"),
      }),
    );
    alphaRow.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: mismatched }),
    );
    expect(dispatch).not.toHaveBeenCalled();

    // Cross-attention-tier drag is rejected (attention priority preserved).
    const betaTransfer = dragStart(rowFor("Beta"), local, "b");
    rowFor("Urgent").dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: betaTransfer }),
    );
    expect(dispatch).not.toHaveBeenCalled();

    // Cross-shelf drag still pins an Active thread.
    const pinTarget = page.getByText("Pin", { exact: true });
    await expect.element(pinTarget).toBeVisible();
    pinTarget
      .element()
      .dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: betaTransfer }),
      );
    await expect
      .poll(() => dispatch.mock.calls)
      .toContainEqual([local, expect.objectContaining({ type: "thread.pin", threadId: "b" })]);

    // Menu actions: Move active thread up + Open to the side still work.
    dispatch.mockClear();
    await page.getByRole("button", { name: "Thread actions for Beta" }).click();
    await page.getByRole("menuitem", { name: "Open to the side" }).click();
    expect(onOpenThreadToSide).toHaveBeenCalledWith("b");
    await page.getByRole("button", { name: "Thread actions for Beta" }).click();
    await page.getByRole("menuitem", { name: "Move active thread up" }).click();
    await expect.poll(() => dispatch.mock.calls.length).toBe(1);
    const [, upCmd] = dispatch.mock.calls[0] as [
      string,
      { type: string; threadId: string; orderKey: string },
    ];
    expect(upCmd.type).toBe("thread.active.reorder");
    expect(upCmd.threadId).toBe("b");
    expect(upCmd.orderKey < "f").toBe(true);

    // Pin ordering still works independently.
    dispatch.mockClear();
    await page.getByRole("button", { name: "Thread actions for Pinned bottom" }).click();
    await page.getByRole("menuitem", { name: "Move pinned thread up" }).click();
    await expect
      .poll(() => dispatch.mock.calls)
      .toContainEqual([
        local,
        expect.objectContaining({ type: "thread.pin.reorder", threadId: "pinned-2" }),
      ]);

    // Groups stay isolated: cross-group drag rejected, same-group drag reorders.
    localStorage.setItem(
      groupKey,
      JSON.stringify({ members: { a: "One", b: "One", c: "Two" }, closed: [] }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: groupKey }));
    await expect.element(page.getByRole("button", { name: "Select group One" })).toBeVisible();
    dispatch.mockClear();
    const cGroupTransfer = dragStart(rowFor("Gamma"), local, "c");
    rowFor("Alpha").dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: cGroupTransfer }),
    );
    expect(dispatch).not.toHaveBeenCalled();

    const bGroupTransfer = dragStart(rowFor("Beta"), local, "b");
    const aGroupRow = rowFor("Alpha");
    const aGroupRect = aGroupRow.getBoundingClientRect();
    aGroupRow.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: bGroupTransfer,
        clientY: aGroupRect.top + 2,
      }),
    );
    await expect.poll(() => dispatch.mock.calls.length).toBe(1);
    expect(dispatch).toHaveBeenCalledWith(
      local,
      expect.objectContaining({ type: "thread.active.reorder", threadId: "b" }),
    );

    // Working filter still switches to Running job and hides Active reorder actions.
    await page.getByRole("button", { name: /Working\s*1/ }).click();
    await expect.element(page.getByRole("button", { name: /^Running job,/ })).toBeVisible();
    await page.getByRole("button", { name: "Thread actions for Running job" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: "Move active thread up" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    // Remote machine dispatches to remote environmentId.
    localStorage.removeItem(groupKey);
    await view.rerender(renderList(remote, threadsFor(remote)));
    await expect.element(page.getByText("Build server", { exact: true })).toBeVisible();
    dispatch.mockClear();
    await page.getByRole("button", { name: "Thread actions for Beta" }).click();
    await page.getByRole("menuitem", { name: "Move active thread down" }).click();
    await expect.poll(() => dispatch.mock.calls.length).toBe(1);
    const [remoteEnv, remoteCmd] = dispatch.mock.calls[0] as [
      string,
      { type: string; threadId: string; orderKey: string },
    ];
    expect(remoteEnv).toBe(remote);
    expect(remoteCmd.type).toBe("thread.active.reorder");
    expect(remoteCmd.threadId).toBe("b");
    expect(remoteCmd.orderKey > "t").toBe(true);

    // When server omits threadActiveReorder, sorting still applies but reorder actions are disabled.
    appAtomRegistry.set(serverConfigAtom, {
      environment: { environmentId: local, label: "Home", capabilities: {} },
      settings: DEFAULT_SERVER_SETTINGS,
      providers: [],
    } as unknown as ServerConfig);
    await view.rerender(renderList(local, threadsFor(local)));
    await page.getByRole("button", { name: "Thread actions for Beta" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: "Move active thread up" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(visibleTitles(view.container)).toEqual([
      "Pinned top",
      "Pinned bottom",
      "Urgent",
      "Fresh",
      "Alpha",
      "Beta",
      "Gamma",
    ]);
  } finally {
    clearActiveAgentDrag();
    await view.unmount();
    client.clear();
    if (originalGroups === null) localStorage.removeItem(groupKey);
    else localStorage.setItem(groupKey, originalGroups);
    appAtomRegistry.set(clientSettingsAtom, settings);
    appAtomRegistry.set(serverConfigAtom, config);
  }
});

it("keeps a group's heading anchored via heir key when moving its first member among interleaved ungrouped rows", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  const config = appAtomRegistry.get(serverConfigAtom);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const groupKey = "tabs:thread-groups:v1:" + projectUiStateKey(local, project.id);
  const originalGroups = localStorage.getItem(groupKey);
  appAtomRegistry.set(clientSettingsAtom, {
    ...settings,
    boringSidebarEnabled: false,
    sidebarWorkingShelfEnabled: true,
  });
  appAtomRegistry.set(serverConfigAtom, {
    environment: {
      environmentId: local,
      label: "Home",
      capabilities: { threadActiveReorder: true },
    },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
  } as unknown as ServerConfig);
  localStorage.setItem(
    groupKey,
    JSON.stringify({ members: { a: "One", c: "One", e: "One" }, closed: [] }),
  );

  const makeThread = (id: string, title: string, activeOrderKey: string): Thread => ({
    ...lead,
    environmentId: local,
    id: ThreadId.make(id),
    title,
    createdAt: "2026-03-09T09:00:00.000Z",
    updatedAt: "2026-03-09T09:00:00.000Z",
    activeOrderKey,
  });

  const initialThreads: Thread[] = [
    makeThread("x", "Before", "b"),
    makeThread("a", "First", "f"),
    makeThread("u", "Middle", "k"),
    makeThread("c", "Second", "p"),
    makeThread("e", "Third", "w"),
  ];

  const renderList = (threads: Thread[]) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <div className="flex h-dvh">
            <AgentsThreadList
              active
              project={{ ...project, environmentId: local }}
              threads={threads}
              activeThreadId={ThreadId.make("a")}
              onSelectThread={() => {}}
              onCreateThread={() => {}}
              onDeleteThread={async () => {}}
              onArchiveThread={() => {}}
              onUnarchiveThread={() => {}}
            >
              {null}
            </AgentsThreadList>
          </div>
        </TooltipProvider>
      </QueryClientProvider>
    </AppAtomRegistryProvider>
  );

  const visibleTitles = (container: Element) =>
    [...container.querySelectorAll<HTMLElement>('[draggable="true"] button[aria-label]')]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.includes(",") && !label.startsWith("Thread actions for "))
      .map((label) => label.split(",")[0]!);

  const rowFor = (title: string) =>
    page
      .getByRole("button", { name: new RegExp(`^${title},`) })
      .element()
      .closest('[draggable="true"]')!;

  const view = await render(renderList(initialThreads));
  try {
    await expect.element(page.getByRole("button", { name: "Select group One" })).toBeVisible();
    expect(visibleTitles(view.container)).toEqual(["Before", "First", "Second", "Third", "Middle"]);

    // Move First down past Second (while Middle sits between them in raw activeOrderKey order).
    dispatch.mockClear();
    const firstTransfer = new DataTransfer();
    firstTransfer.setData(
      AGENT_THREAD_DRAG_MIME,
      serializeAgentThreadDrag({
        type: "tabs:agent-thread",
        environmentId: local,
        projectId: project.id,
        threadId: ThreadId.make("a"),
      }),
    );
    rowFor("First").dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, dataTransfer: firstTransfer }),
    );
    const secondRow = rowFor("Second");
    const secondRect = secondRow.getBoundingClientRect();
    secondRow.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: firstTransfer,
        clientY: secondRect.bottom - 2,
      }),
    );
    await expect.poll(() => dispatch.mock.calls.length).toBe(2);
    const calls = dispatch.mock.calls as [
      string,
      { type: string; threadId: string; orderKey: string },
    ][];
    expect(calls.map(([env, cmd]) => [env, cmd.type, cmd.threadId])).toEqual([
      [local, "thread.active.reorder", "c"],
      [local, "thread.active.reorder", "a"],
    ]);
    // Heir (Second) takes First's anchor key ("f"); First slots between "f" and Middle ("k").
    expect(calls[0]![1].orderKey).toBe("f");
    expect(calls[1]![1].orderKey > "f").toBe(true);
    expect(calls[1]![1].orderKey < "k").toBe(true);

    // Apply the persisted keys and verify the group heading stays between Before and Middle.
    const updates = new Map(calls.map(([, cmd]) => [cmd.threadId, cmd.orderKey]));
    const updatedThreads = initialThreads.map((thread) =>
      updates.has(thread.id) ? { ...thread, activeOrderKey: updates.get(thread.id)! } : thread,
    );
    await view.rerender(renderList(updatedThreads));
    await expect.element(page.getByRole("button", { name: /^Second,/ })).toBeVisible();
    expect(visibleTitles(view.container)).toEqual(["Before", "Second", "First", "Third", "Middle"]);

    // Also verify moving the new first member (Second) down past Third via menu keeps Middle below the group.
    dispatch.mockClear();
    await page.getByRole("button", { name: "Thread actions for Second" }).click();
    await page.getByRole("menuitem", { name: "Move active thread down" }).click();
    await expect.poll(() => dispatch.mock.calls.length).toBe(2);
    const secondCalls = dispatch.mock.calls as [
      string,
      { type: string; threadId: string; orderKey: string },
    ][];
    expect(secondCalls.map(([, cmd]) => cmd.threadId)).toEqual(["a", "c"]);
    expect(secondCalls[0]![1].orderKey).toBe("f");
    expect(secondCalls[1]![1].orderKey > "f" && secondCalls[1]![1].orderKey < "k").toBe(true);
  } finally {
    clearActiveAgentDrag();
    await view.unmount();
    client.clear();
    if (originalGroups === null) localStorage.removeItem(groupKey);
    else localStorage.setItem(groupKey, originalGroups);
    appAtomRegistry.set(clientSettingsAtom, settings);
    appAtomRegistry.set(serverConfigAtom, config);
  }
});
