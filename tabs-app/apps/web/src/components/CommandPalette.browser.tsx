import "../index.css";
import "../interface-study.css";
import { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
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
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { ReactNode } from "react";
import { isMacPlatform } from "~/lib/utils";
import { makeAppModelSelection } from "~/modelSelection";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { readModelStateAtom } from "~/state/readModel";
import { workspaceShellAtom } from "~/state/workspaceShell";
import { applyTestColorScheme, resetTestColorScheme } from "~/test/colorScheme";
import { CommandPalette } from "./CommandPalette";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import type { Thread } from "../types";

async function mountCommandPalette(children: ReactNode = <button type="button">Workspace</button>) {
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
    history: createMemoryHistory(),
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
