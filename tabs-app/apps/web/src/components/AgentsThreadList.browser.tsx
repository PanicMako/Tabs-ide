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
import { makeAppModelSelection } from "../modelSelection";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import { clientSettingsAtom, serverConfigAtom } from "../state/settings";
import { projectUiStateKey } from "../state/scopedStateStore";
import type { Project, Thread } from "../types";
import { AgentsThreadList } from "./WorkspaceShell";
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
