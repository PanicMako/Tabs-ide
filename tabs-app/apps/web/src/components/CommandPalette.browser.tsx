import "../index.css";
import "../interface-study.css";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ServerConfig,
} from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { ReactNode } from "react";
import { isMacPlatform } from "~/lib/utils";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { makeAppModelSelection } from "~/modelSelection";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { readModelStateAtom } from "~/state/readModel";
import { serverConfigAtom } from "~/state/settings";
import {
  environmentTagPreferencesAtom,
  remoteEnvironmentConfigsAtom,
} from "~/connection/environmentApiRegistry";
import { workspaceShellAtom } from "~/state/workspaceShell";
import { applyTestColorScheme, resetTestColorScheme } from "~/test/colorScheme";
import { CommandPalette } from "./CommandPalette";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import type { Project, Thread } from "../types";

const { searchThreads, browse, searchedProject } = vi.hoisted(() => ({
  searchedProject: vi.fn(),
  searchThreads: vi.fn(async (_environmentId: string, _query: string) => ({
    matches: [],
    titleMatches: [{ threadId: "older", projectId: "repo", title: "Older conversation" }],
  })),
  browse: vi.fn(async (_environmentId: string, _path: string) => ({
    entries: [],
    parentPath: "/",
  })),
}));

vi.mock("~/nativeApi", async (original) => ({
  ...(await original<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ server: { getConfig: async () => null } }),
}));

vi.mock("~/connection/environmentApiRegistry", async (original) => {
  const registry = await original<typeof import("~/connection/environmentApiRegistry")>();
  const primary = () => appAtomRegistry.get(serverConfigAtom);
  const remotes = () => appAtomRegistry.get(registry.remoteEnvironmentConfigsAtom);
  const config = (id: string) =>
    id === primary()?.environment.environmentId ? primary() : remotes().get(id);
  return {
    ...registry,
    getPrimaryEnvironmentId: () => primary()?.environment.environmentId ?? null,
    connectedEnvironmentIds: () => [
      ...(primary() ? [primary()!.environment.environmentId] : []),
      ...remotes().keys(),
    ],
    environmentConfig: config,
    environmentApi: async (id: string) => ({
      server: { getConfig: async () => config(id) },
      projects: {
        filesystemBrowse: ({ partialPath }: { partialPath: string }) => browse(id, partialPath),
      },
      orchestration: {
        searchThreads: ({ query, projectId }: { query: string; projectId?: string }) => {
          searchedProject(id, projectId);
          return searchThreads(id, query);
        },
      },
    }),
  };
});

async function mountCommandPalette(
  children: ReactNode = <button type="button">Workspace</button>,
  path = "/",
) {
  const queryClient = new QueryClient();
  const root = createRootRoute({
    component: () => (
      <CommandPalette>
        {children}
        <Outlet />
      </CommandPalette>
    ),
  });
  const threadRoute = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: () => {
      const threadId = useLocation({ select: (location) => location.pathname.split("/").at(-1) });
      return <div>{threadId}</div>;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([threadRoute]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  return async () => {
    await view.unmount();
    queryClient.clear();
  };
}

it("opens the file picker from the workspace search button", async () => {
  const cleanup = await mountCommandPalette(
    <InterfaceStudyTopBar
      projects={[]}
      openProjects={[]}
      activeProject={null}
      pendingTabIds={[]}
      activePendingTabId={null}
      activeToolId=""
      availableTools={[]}
      onActivateProject={() => {}}
      onCloseProject={() => {}}
      onNewTab={() => {}}
      onActivatePendingTab={() => {}}
      onClosePendingTab={() => {}}
      onSelectTool={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  try {
    await page.getByRole("button", { name: "Search files", exact: true }).click();
    await expect.element(page.getByTestId("project-file-picker")).toBeVisible();
  } finally {
    await cleanup();
  }
});

async function openCommandPalette() {
  await page.getByRole("button", { name: "Workspace" }).click();
  const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.keyboard(`{${modifier}>}k{/${modifier}}`);
  return page.getByRole("dialog", { name: "Command palette" });
}

it.each(["light", "dark"] as const)(
  "uses the available search width and a continuous rounded shell in %s mode",
  async (scheme) => {
    applyTestColorScheme(scheme);
    const cleanup = await mountCommandPalette();
    try {
      const dialog = await openCommandPalette();
      const search = dialog.getByLabelText("Search", { exact: true });
      await expect.element(search).toHaveFocus();

      const shell = dialog.element();
      const input = search.element();
      expect(
        input.getBoundingClientRect().width / shell.getBoundingClientRect().width,
      ).toBeGreaterThan(0.85);

      const shellStyle = getComputedStyle(shell);
      const radius = shellStyle.borderTopLeftRadius;
      expect(Number.parseFloat(radius)).toBeGreaterThan(0);
      expect(shellStyle.borderTopRightRadius).toBe(radius);
      expect(shellStyle.borderBottomRightRadius).toBe(radius);
      expect(shellStyle.borderBottomLeftRadius).toBe(radius);

      const panel = shell.querySelector('[data-slot="command-panel"]')!;
      expect(getComputedStyle(panel).borderWidth).toBe("0px");
      expect(getComputedStyle(panel.previousElementSibling!).borderBottomWidth).toBe("0px");
      const footer = shell.querySelector('[data-slot="command-footer"]')!;
      expect(getComputedStyle(footer).borderTopWidth).toBe("0px");

      await userEvent.keyboard("{Escape}");
      await expect.element(dialog).not.toBeInTheDocument();
    } finally {
      await cleanup();
      resetTestColorScheme();
    }
  },
);

it("finds Start from an issue by its full name before a thread exists", async () => {
  const project = {
    id: ProjectId.make("issue-intake-project"),
    environmentId: EnvironmentId.make("local"),
    name: "Catalog",
    cwd: "/work/catalog",
    defaultModelSelection: null,
    expanded: true,
    scripts: [],
  };
  const readModel = appAtomRegistry.get(readModelStateAtom);
  const workspace = appAtomRegistry.get(workspaceShellAtom);
  appAtomRegistry.set(readModelStateAtom, { ...readModel, projects: [project], threads: [] });
  appAtomRegistry.set(workspaceShellAtom, {
    ...workspace,
    session: { ...workspace.session, activeProjectId: project.id },
  });
  const cleanup = await mountCommandPalette();
  try {
    const dialog = await openCommandPalette();
    await dialog.getByLabelText("Search", { exact: true }).fill("Start from an issue");
    await expect.element(dialog.getByText("Start from an issue", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    const issueDialog = page.getByRole("dialog", { name: "Start from an issue" });
    await expect.element(issueDialog.getByLabelText("Issue link")).toHaveFocus();
    await expect.element(issueDialog.getByText("Catalog", { exact: true })).toBeVisible();
  } finally {
    await cleanup();
    appAtomRegistry.set(readModelStateAtom, readModel);
    appAtomRegistry.set(workspaceShellAtom, workspace);
  }
});

it("keeps large result sets virtual while exposing the keyboard-selected option", async () => {
  const readModel = appAtomRegistry.get(readModelStateAtom);
  const threads: Thread[] = Array.from({ length: 240 }, (_, index) => ({
    id: ThreadId.make(`history-thread-${index}`),
    environmentId: EnvironmentId.make("local"),
    projectId: ProjectId.make("history-project"),
    title: `Catalog snapshot ${index}`,
    codexThreadId: null,
    modelSelection: makeAppModelSelection("codex", "gpt-5.4"),
    runtimeMode: "approval-required",
    interactionMode: "default",
    session: null,
    messages: [],
    proposedPlans: [],
    error: null,
    createdAt: new Date(Date.UTC(2026, 0, 1) - index * 1000).toISOString(),
    latestTurn: null,
    archivedAt: null,
    branch: null,
    worktreePath: null,
    turnDiffSummaries: [],
    activities: [],
  }));
  appAtomRegistry.set(readModelStateAtom, { ...readModel, threads });
  const cleanup = await mountCommandPalette();
  try {
    const dialog = await openCommandPalette();
    const search = dialog.getByLabelText("Search", { exact: true });
    await search.fill("Catalog snapshot");
    await expect
      .element(dialog.getByRole("option", { name: /^Catalog snapshot 0\b/ }), { timeout: 5000 })
      .toBeVisible();
    expect(dialog.getByRole("option").all().length).toBeLessThan(40);
    await userEvent.keyboard("{ArrowUp}");
    const last = dialog.getByRole("option", { name: /^Catalog snapshot 239\b/ });
    await expect.element(last, { timeout: 5000 }).toBeVisible();
    await expect.element(last).toHaveAttribute("aria-posinset", "240");
    await expect.element(last).toHaveAttribute("aria-setsize", "240");
    expect(last.element().id).toBe(search.element().getAttribute("aria-activedescendant"));
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("history-thread-239")).toBeVisible();
  } finally {
    await cleanup();
    appAtomRegistry.set(readModelStateAtom, readModel);
  }
});

const home = EnvironmentId.make("home");
const studio = EnvironmentId.make("studio");

function paletteConfig(environmentId: EnvironmentId, label: string) {
  return {
    environment: { environmentId, label, capabilities: {} },
    settings: DEFAULT_SERVER_SETTINGS,
    providers: [],
  } as unknown as ServerConfig;
}

function paletteProject(environmentId: EnvironmentId, name: string): Project {
  return {
    environmentId,
    id: ProjectId.make("repo"),
    name,
    cwd: "/work/" + name,
    scripts: [],
    defaultModelSelection: null,
    expanded: true,
  };
}

function paletteThread(environmentId: EnvironmentId, title: string): Thread {
  return {
    id: ThreadId.make("work"),
    environmentId,
    title,
    projectId: ProjectId.make("repo"),
    codexThreadId: null,
    modelSelection: makeAppModelSelection("codex", "gpt-5.4"),
    runtimeMode: "approval-required",
    interactionMode: "default",
    session: null,
    messages: [],
    proposedPlans: [],
    error: null,
    createdAt: "2026-12-19T00:00:00Z",
    latestTurn: null,
    archivedAt: null,
    branch: null,
    worktreePath: null,
    turnDiffSummaries: [],
    activities: [],
  };
}

async function mountMachines(path: string, hasPrimary = true) {
  const readModel = appAtomRegistry.get(readModelStateAtom);
  const primary = appAtomRegistry.get(serverConfigAtom);
  const remote = appAtomRegistry.get(remoteEnvironmentConfigsAtom);
  const tags = appAtomRegistry.get(environmentTagPreferencesAtom);
  searchThreads.mockClear();
  searchedProject.mockClear();
  browse.mockClear();
  appAtomRegistry.set(serverConfigAtom, hasPrimary ? paletteConfig(home, "Home") : null);
  appAtomRegistry.set(
    remoteEnvironmentConfigsAtom,
    new Map([[studio, paletteConfig(studio, "Build Mac")]]),
  );
  appAtomRegistry.set(readModelStateAtom, {
    ...readModel,
    projects: [paletteProject(home, "Docs"), paletteProject(studio, "Website")],
    threads: [
      paletteThread(home, "Home build"),
      {
        ...paletteThread(studio, "Studio build"),
        sidebarWork: {
          running: true,
          needsAttention: false,
          lastSentAt: null,
          lastCompletedAt: null,
        },
      },
      {
        ...paletteThread(studio, "Private build"),
        id: ThreadId.make("private"),
        tags: ["hidden"],
      },
    ],
  });
  const cleanup = await mountCommandPalette(undefined, path);
  return async () => {
    await cleanup();
    appAtomRegistry.set(readModelStateAtom, readModel);
    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, remote);
    appAtomRegistry.set(environmentTagPreferencesAtom, tags);
  };
}

it("sends queries to the owner, changes machines only by choice and resets on the next opening", async () => {
  const cleanup = await mountMachines("/studio/work");
  try {
    const dialog = await openCommandPalette();
    const search = dialog.getByLabelText("Search", { exact: true });
    const machine = dialog.getByLabelText("Search projects and threads on");
    await expect.element(machine).toHaveTextContent("Build Mac");
    await search.fill("build");
    await expect.element(dialog.getByText("Studio build", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Home build", { exact: true })).not.toBeInTheDocument();
    await expect.poll(() => searchThreads.mock.calls).toEqual([[studio, "build"]]);
    await expect.element(dialog.getByText("Older conversation")).toBeVisible();
    await machine.click();
    await page.getByRole("option", { name: "This machine", exact: true }).click();
    await expect.element(dialog.getByText("Home build", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Studio build", { exact: true })).not.toBeInTheDocument();
    await expect
      .poll(() => searchThreads.mock.calls)
      .toEqual([
        [studio, "build"],
        [home, "build"],
      ]);
    await search.fill("./private/");
    await expect.poll(() => browse.mock.calls).toEqual([[home, "./private/"]]);
    await search.fill(">theme");
    await expect.element(dialog.getByText("Switch theme...", { exact: true })).toBeVisible();
    await search.fill("");
    await machine.click();
    await page.getByRole("option", { name: "All machines", exact: true }).click();
    await search.fill("build history");
    await expect
      .poll(() => searchThreads.mock.calls)
      .toEqual([
        [studio, "build"],
        [home, "build"],
        [home, "build history"],
        [studio, "build history"],
      ]);
    await expect
      .element(dialog.getByRole("option", { name: /Older conversation.*Build Mac/ }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("option", { name: /Older conversation.*This machine/ }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await openCommandPalette();
    await expect.element(machine).toHaveTextContent("Build Mac");
    await search.fill("studio only");
    await expect.poll(() => searchThreads.mock.calls.at(-1)).toEqual([studio, "studio only"]);
    expect(searchThreads).toHaveBeenCalledTimes(5);
  } finally {
    await cleanup();
  }
});

it("does not reroute an offline selection or search remote machines during local startup", async () => {
  const cleanup = await mountMachines("/", false);
  try {
    const dialog = await openCommandPalette();
    const search = dialog.getByLabelText("Search", { exact: true });
    const machine = dialog.getByLabelText("Search projects and threads on");
    await expect.element(machine).toHaveTextContent("This machine");
    await search.fill("private startup text");
    await expect
      .element(dialog.getByText("No matching commands, projects, or threads."))
      .toBeVisible();
    appAtomRegistry.set(serverConfigAtom, paletteConfig(home, "Home"));
    await expect.poll(() => searchThreads.mock.calls).toEqual([[home, "private startup text"]]);
    await search.fill("");
    await machine.click();
    await page.getByRole("option", { name: "Build Mac", exact: true }).click();
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());
    await expect.element(machine).toHaveTextContent("Offline");
    await search.fill("only my remote");
    await expect.element(dialog.getByText(/This machine is offline/)).toBeVisible();
    expect(searchThreads.mock.calls).toEqual([[home, "private startup text"]]);
  } finally {
    await cleanup();
  }
});

it("groups a machine's conversations by project and updates hidden titles in an open submenu", async () => {
  const cleanup = await mountMachines("/studio/work");
  try {
    const dialog = await openCommandPalette();
    await dialog.getByRole("option", { name: /Build Mac.*Connected/ }).click();
    await expect.element(dialog.getByText("Studio build", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Private build", { exact: true })).toBeVisible();
    const headings = () =>
      Array.from(
        dialog.element().querySelectorAll('[data-slot="command-group-label"]'),
        (item) => item.textContent,
      );
    expect(headings()).toContain("Website");
    appAtomRegistry.set(environmentTagPreferencesAtom, {
      primaryEnvironmentId: home,
      remoteTags: new Map([[studio, ["hidden"]]]),
    });
    await expect
      .element(dialog.getByText("Private build", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(dialog.getByText("Studio build", { exact: true })).toBeVisible();
    await dialog.getByLabelText("Search", { exact: true }).fill("Website");
    await expect.element(dialog.getByText("Studio build", { exact: true })).toBeVisible();
    expect(searchThreads).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("rejects stale new-thread actions targeting an excluded machine or project", async () => {
  const { createCustomerProfile, deleteCustomerProfile, switchCustomerProfile } =
    await import("~/connection/customerProfiles");
  const customer = createCustomerProfile({
    name: "Tools",
    machineIds: [],
    localProjectIds: ["tools"],
  });
  const tags = appAtomRegistry.get(environmentTagPreferencesAtom);
  appAtomRegistry.set(environmentTagPreferencesAtom, {
    primaryEnvironmentId: home,
    remoteTags: new Map(),
  });
  let start: ReturnType<typeof useHandleNewThread>["handleNewThread"] | undefined;
  function NewThreadAction() {
    const { handleNewThread } = useHandleNewThread();
    return (
      <button
        onClick={() => {
          start = handleNewThread;
        }}
      >
        Prepare new thread
      </button>
    );
  }
  const cleanup = await mountCommandPalette(<NewThreadAction />);
  try {
    await page.getByRole("button", { name: "Prepare new thread" }).click();
    switchCustomerProfile(customer.id);
    const repo = ProjectId.make("repo");
    await expect(start!(repo, { environmentId: home, skipNavigation: true })).resolves.toBeNull();
    await expect(start!(repo, { environmentId: studio, skipNavigation: true })).resolves.toBeNull();
  } finally {
    await cleanup();
    deleteCustomerProfile(customer.id);
    appAtomRegistry.set(environmentTagPreferencesAtom, tags);
  }
});

it("restricts search to selected projects and discards the query when switching profiles", async () => {
  const { createCustomerProfile, deleteCustomerProfile } =
    await import("~/connection/customerProfiles");
  const customer = createCustomerProfile(
    { name: "Accounts", machineIds: [], localProjectIds: ["repo"] },
    { activate: true },
  );
  const cleanup = await mountMachines("/");
  try {
    appAtomRegistry.set(environmentTagPreferencesAtom, {
      primaryEnvironmentId: home,
      remoteTags: new Map(),
    });
    const dialog = await openCommandPalette();
    const search = dialog.getByLabelText("Search", { exact: true });
    await search.fill("build");
    await expect.element(dialog.getByText("Home build", { exact: true })).toBeVisible();
    await expect.element(dialog.getByText("Studio build", { exact: true })).not.toBeInTheDocument();
    await expect
      .element(dialog.getByLabelText("Search projects and threads on"))
      .not.toBeInTheDocument();
    await expect.poll(() => searchedProject.mock.calls).toEqual([[home, "repo"]]);
    await dialog.getByRole("combobox", { name: /Switch profile, currently Accounts/ }).click();
    await page.getByRole("option", { name: "Personal", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await openCommandPalette();
    await expect.element(search).toHaveValue("");
    await expect.element(dialog.getByLabelText("Search projects and threads on")).toBeVisible();
    expect(searchThreads.mock.calls).toEqual([[home, "build"]]);
  } finally {
    await cleanup();
    deleteCustomerProfile(customer.id);
  }
});
