import "../index.css";
import "../localFonts.css";
import "../interface-study.css";
import { expect, it, vi } from "vitest";
import { useState } from "react";
import { useNativeSurfaceOverlaySuspension } from "../nativeSurfaceOverlay";
import { cdp, page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import type { Project, Thread } from "../types";
import type { EnvironmentId, ProjectId } from "@tabs/contracts";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import { useWorkspaceShellState, workspaceShellAtom } from "../state/workspaceShell";
import { DEFAULT_CODE_CHROME_STATE } from "@tabs/shared/codeChrome";
import { gitStatusQueryOptions } from "../lib/gitReactQuery";

const mockProjects: Project[] = [
  {
    id: "proj-1" as ProjectId,
    name: "tabs",
    cwd: "/Users/dev/tabs",
    environmentId: "env-1" as EnvironmentId,
  },
  {
    id: "proj-2" as ProjectId,
    name: "Intern-batch-08",
    cwd: "/Users/dev/intern",
    environmentId: "env-1" as EnvironmentId,
  },
  {
    id: "proj-3" as ProjectId,
    name: "ThrottleClan",
    cwd: "/Users/dev/throttle",
    environmentId: "env-1" as EnvironmentId,
  },
] as unknown as Project[];

const mockTools = [
  { id: "tool-code", kind: "code" as const, label: "Code" },
  { id: "tool-agents", kind: "agents" as const, label: "Agents" },
  { id: "tool-launchpad", kind: "server" as const, label: "Dock" },
  { id: "tool-git", kind: "git" as const, label: "Git" },
  { id: "tool-browser", kind: "browser" as const, label: "Browser" },
  { id: "tool-docs", kind: "custom_embed" as const, label: "Docs" },
  { id: "tool-terminal", kind: "custom_process" as const, label: "Dev terminal" },
];

it("joins the selected tool to the workspace in both skins and at narrow widths", async () => {
  await page.viewport(1280, 650);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const html = document.documentElement;
  const previousStudy = html.getAttribute("data-interface-study");
  const project = mockProjects[0]!;
  client.setQueryData(gitStatusQueryOptions(project.cwd, project.environmentId).queryKey, {
    branch: "main",
    hasWorkingTreeChanges: true,
    workingTree: {
      files: Array.from({ length: 215 }, (_, i) => ({
        path: `file-${i}.ts`,
        insertions: 1,
        deletions: 0,
      })),
      insertions: 215,
      deletions: 0,
    },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    operation: null,
    pr: null,
  });
  function ToolbarFixture() {
    const [activeToolId, setActiveToolId] = useState("tool-code");
    return (
      <>
        <InterfaceStudyTopBar
          projects={mockProjects}
          openProjects={mockProjects}
          activeProject={project}
          pendingTabIds={[]}
          activePendingTabId={null}
          activeToolId={activeToolId}
          availableTools={mockTools}
          onActivateProject={() => {}}
          onCloseProject={() => {}}
          onNewTab={() => {}}
          onActivatePendingTab={() => {}}
          onClosePendingTab={() => {}}
          onSelectTool={setActiveToolId}
          onOpenSettings={() => {}}
        />
        <main className="study-workspace-card" />
      </>
    );
  }
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <ToolbarFixture />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
  try {
    const track = page.getByRole("tablist", { name: "Project tools" });
    const header = page.getByRole("banner").element();
    const workspace = page.getByRole("main").element();
    const code = track.getByRole("tab", { name: "Code" });
    const git = track.getByRole("tab", { name: "Git 215" });

    function expectJoinedTab(tab: Element) {
      const frame = tab.parentElement!;
      const bounds = frame.getBoundingClientRect();
      const style = getComputedStyle(tab);
      expect(style.borderTopLeftRadius).toBe("12px");
      expect(style.borderTopRightRadius).toBe("12px");
      expect(style.borderBottomLeftRadius).toBe("0px");
      expect(style.borderBottomRightRadius).toBe("0px");
      expect(bounds.bottom).toBe(header.getBoundingClientRect().bottom);
      expect(bounds.bottom).toBe(workspace.getBoundingClientRect().top);
      expect(getComputedStyle(frame).backgroundColor).toBe(
        getComputedStyle(workspace).backgroundColor,
      );

      const fillets = frame.querySelectorAll<SVGElement>(".study-tab-fillet");
      expect(fillets).toHaveLength(2);
      for (const fillet of fillets) {
        expect(fillet.getBoundingClientRect().bottom).toBe(bounds.bottom);
        expect(getComputedStyle(fillet).color).toBe(getComputedStyle(frame).backgroundColor);
        expect(getComputedStyle(fillet).pointerEvents).toBe("none");
      }
      const viewport = track.element().getBoundingClientRect();
      expect(fillets[0]!.getBoundingClientRect().left).toBeGreaterThanOrEqual(viewport.left - 1);
      expect(fillets[1]!.getBoundingClientRect().right).toBeLessThanOrEqual(viewport.right + 1);
    }

    html.setAttribute("data-interface-study", "light");
    await expect.element(code).toHaveAttribute("aria-selected", "true");
    expectJoinedTab(code.element());

    html.setAttribute("data-interface-study", "dark");
    await git.click();
    await expect.element(git).toHaveAttribute("aria-selected", "true");
    expectJoinedTab(git.element());
    expect(code.element().parentElement!.querySelector(".study-tab-fillet")).toBeNull();

    await page.viewport(440, 650);
    await userEvent.keyboard("{ArrowRight}");
    const browser = track.getByRole("tab", { name: "Browser" });
    await expect.element(browser).toHaveAttribute("aria-selected", "true");
    await expect.element(browser).toHaveFocus();
    expectJoinedTab(browser.element());
    await expect.element(page.getByRole("button", { name: "Settings" })).toBeVisible();
    const badge = git.getByText("215", { exact: true }).element();
    expect(Number.parseFloat(getComputedStyle(badge).borderTopLeftRadius)).toBeGreaterThan(0);
    expect(Number.parseFloat(getComputedStyle(badge).paddingLeft)).toBeGreaterThan(0);
    expect(getComputedStyle(badge).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  } finally {
    if (previousStudy === null) html.removeAttribute("data-interface-study");
    else html.setAttribute("data-interface-study", previousStudy);
    await view.unmount();
    client.clear();
  }
});

it("keeps workspace chrome stable when the editor reports cursor movement", async () => {
  const before = appAtomRegistry.get(workspaceShellAtom);
  const projectId = mockProjects[0]!.id;
  const renderChrome = vi.fn();
  function Chrome() {
    const { session } = useWorkspaceShellState();
    renderChrome();
    return <div>{session.activeProjectId ?? "No active workspace"}</div>;
  }
  const view = await render(
    <AppAtomRegistryProvider>
      <Chrome />
    </AppAtomRegistryProvider>,
  );
  try {
    const baseline = renderChrome.mock.calls.length;
    for (let column = 1; column <= 20; column++) {
      appAtomRegistry.set(workspaceShellAtom, {
        ...before,
        codeChromeStateByProjectId: {
          [projectId]: { ...DEFAULT_CODE_CHROME_STATE, cursor: { line: 1, col: column } },
        },
      });
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(renderChrome).toHaveBeenCalledTimes(baseline);

    appAtomRegistry.set(workspaceShellAtom, {
      ...before,
      session: { ...before.session, activeProjectId: projectId },
    });
    await expect.element(page.getByText(projectId, { exact: true })).toBeVisible();
  } finally {
    await view.unmount();
    appAtomRegistry.set(workspaceShellAtom, before);
  }
});

it("renders InterfaceStudyTopBar, toggles deck, and selects tools in browser", async () => {
  await page.viewport(1280, 800);

  const onSelectTool = vi.fn();
  const onActivateProject = vi.fn();
  const onNewTab = vi.fn();
  const onOpenSettings = vi.fn();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });

  await render(
    <QueryClientProvider client={queryClient}>
      <div className="w-full bg-[#181920] p-0 text-white">
        <InterfaceStudyTopBar
          projects={mockProjects}
          openProjects={mockProjects}
          activeProject={mockProjects[1]!} // Intern-batch-08
          pendingTabIds={[]}
          activePendingTabId={null}
          activeToolId="tool-launchpad"
          availableTools={mockTools.map((tool) =>
            tool.id === "tool-docs" ? { ...tool, browserActivity: "Inspecting the page" } : tool,
          )}
          attachmentFor={(id) =>
            new File([id], "target.tabs.json", { type: "application/vnd.tabs.surface+json" })
          }
          threads={[]}
          onActivateProject={onActivateProject}
          onCloseProject={() => {}}
          onNewTab={onNewTab}
          onActivatePendingTab={() => {}}
          onClosePendingTab={() => {}}
          onSelectTool={onSelectTool}
          onOpenSettings={onOpenSettings}
        />
        <div className="study-workspace-card h-96 w-full p-6 text-foreground">
          Workspace Content
        </div>
      </div>
    </QueryClientProvider>,
  );

  // Logo & project title visible
  await expect.element(page.getByText("Tabs", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Intern-batch-08", { exact: true })).toBeVisible();

  // All 5 tools visible in tab list
  await expect.element(page.getByRole("tab", { name: "Code" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Agents" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Dock" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Git" })).toBeVisible();
  await expect.element(page.getByRole("tab", { name: "Browser" })).toBeVisible();
  const privateApp = page.getByRole("tab", { name: "Docs" });
  await expect.element(privateApp).toHaveAttribute("draggable", "true");
  const transfer = new DataTransfer();
  privateApp
    .element()
    .dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
  expect(await transfer.files[0]?.text()).toBe("tool-docs");
  await privateApp.getByTitle("Inspecting the page").click();
  expect(onSelectTool).toHaveBeenCalledWith("tool-docs");

  // Switch tool
  await page.getByRole("tab", { name: "Agents" }).click();
  expect(onSelectTool).toHaveBeenCalledWith("tool-agents");

  // Open project switcher deck
  const switcherBtn = page.getByRole("button", { name: /current project: intern-batch-08/i });
  await switcherBtn.click();

  // Project deck menu is now visible
  await expect.element(page.getByRole("menu", { name: "Open projects" })).toBeVisible();

  // Click tabs project row to activate
  await page.getByRole("menuitem", { name: /tabs/i }).click();
  expect(onActivateProject).toHaveBeenCalledWith("proj-1");

  // Reopen and test New Project
  await switcherBtn.click();
  await page.getByRole("button", { name: "New project" }).click();
  expect(onNewTab).toHaveBeenCalled();
});

it.each(["tool-code", "tool-browser"])(
  "keeps the project dropdown above native content in %s",
  async (initialTool) => {
    const suspend = vi.fn();
    const resume = vi.fn();
    const activate = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    function Workspace() {
      const [tool, setTool] = useState(initialTool);
      useNativeSurfaceOverlaySuspension({
        enabled: true,
        surfaceReady: true,
        onSuspend: suspend,
        onResume: resume,
      });
      return (
        <InterfaceStudyTopBar
          projects={mockProjects}
          openProjects={mockProjects}
          activeProject={mockProjects[0]!}
          pendingTabIds={[]}
          activePendingTabId={null}
          activeToolId={tool}
          availableTools={mockTools}
          onActivateProject={activate}
          onCloseProject={() => {}}
          onNewTab={() => {}}
          onActivatePendingTab={() => {}}
          onClosePendingTab={() => {}}
          onSelectTool={setTool}
          onOpenSettings={() => {}}
        />
      );
    }
    const view = await render(
      <QueryClientProvider client={client}>
        <Workspace />
      </QueryClientProvider>,
    );
    try {
      const opener = page.getByRole("button", { name: /current project: tabs/i });
      await opener.click();
      await expect.element(page.getByRole("menu", { name: "Open projects" })).toBeVisible();
      await expect.poll(() => suspend.mock.calls.length).toBe(1);
      await page.getByRole("menuitem", { name: /Intern-batch-08/ }).click();
      expect(activate).toHaveBeenCalledWith("proj-2");
      await expect.poll(() => resume.mock.calls.length).toBe(1);
      await page
        .getByRole("tab", { name: initialTool === "tool-code" ? "Browser" : "Code", exact: true })
        .click();
      await opener.click();
      await expect.poll(() => suspend.mock.calls.length).toBe(2);
      await page.getByRole("tab", { name: "Agents", exact: true }).click();
      await expect
        .element(page.getByRole("menu", { name: "Open projects" }))
        .not.toBeInTheDocument();
      await expect.poll(() => resume.mock.calls.length).toBe(2);
    } finally {
      await view.unmount();
      client.clear();
    }
  },
);

it("animates details inside the active mark and respects reduced motion", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const previousMotion = document.documentElement.getAttribute("data-reduced-motion");
  document.documentElement.setAttribute("data-reduced-motion", "no-preference");
  function Workspace() {
    const [tool, setTool] = useState("tool-code");
    return (
      <InterfaceStudyTopBar
        projects={mockProjects}
        openProjects={mockProjects}
        activeProject={mockProjects[0]!}
        pendingTabIds={[]}
        activePendingTabId={null}
        activeToolId={tool}
        availableTools={mockTools}
        onActivateProject={() => {}}
        onCloseProject={() => {}}
        onNewTab={() => {}}
        onActivatePendingTab={() => {}}
        onClosePendingTab={() => {}}
        onSelectTool={setTool}
        onOpenSettings={() => {}}
      />
    );
  }
  const view = await render(
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>,
  );
  const icon = (kind: string) =>
    document.querySelector<HTMLElement>(
      `.study-tool-tab[data-tool-kind="${kind}"] > .study-tool-tab-icon`,
    )!;
  try {
    expect(getComputedStyle(icon("code")).animationName).toBe("none");
    expect(getComputedStyle(icon("code").querySelector(".tool-code-eye")!).animationName).toBe(
      "tool-code-squint",
    );
    await page.getByRole("tab", { name: "Dock", exact: true }).click();
    expect(getComputedStyle(icon("code")).animationName).toBe("none");
    expect(getComputedStyle(icon("server")).animationName).toBe("none");
    const beam = icon("server").querySelector(".tool-ufo-beam")!;
    expect(getComputedStyle(beam).animationName).toBe("tool-ufo-scan");
    expect(getComputedStyle(beam).animationIterationCount).toBe("infinite");
    await page.getByRole("tab", { name: "Browser", exact: true }).click();
    expect(
      getComputedStyle(icon("browser").querySelector(".tool-planet-ring")!).animationName,
    ).toBe("tool-planet-shimmer");
    await page.getByRole("tab", { name: "Git", exact: true }).click();
    expect(getComputedStyle(icon("git").querySelector(".tool-assistant-eye")!).animationName).toBe(
      "tool-assistant-blink",
    );
    await page.getByRole("tab", { name: "Docs", exact: true }).click();
    expect(
      getComputedStyle(icon("custom_embed").querySelector(".tool-globe-meridian")!).animationName,
    ).toBe("tool-globe-turn");
    await page.getByRole("tab", { name: "Dev terminal", exact: true }).click();
    expect(
      getComputedStyle(icon("custom_process").querySelector(".tool-terminal-cursor")!)
        .animationName,
    ).toBe("tool-terminal-type");
    document.documentElement.setAttribute("data-reduced-motion", "reduce");
    expect(
      getComputedStyle(icon("custom_process").querySelector(".tool-terminal-cursor")!)
        .animationName,
    ).toBe("none");
    await page.getByRole("tab", { name: "Agents", exact: true }).click();
    expect(
      getComputedStyle(icon("agents").querySelector(".tool-assistant-eye")!).animationName,
    ).toBe("none");
    document.documentElement.setAttribute("data-reduced-motion", "no-preference");
    const eye = icon("agents").querySelector(".tool-assistant-eye")!;
    expect(getComputedStyle(eye).animationName).toBe("tool-assistant-blink");
    const blink = eye.getAnimations()[0]!;
    blink.pause();
    blink.currentTime = 2460;
    expect(getComputedStyle(eye).transform).not.toBe("none");
    expect(getComputedStyle(icon("agents")).transform).toBe("none");
  } finally {
    await view.unmount();
    client.clear();
    if (previousMotion === null) document.documentElement.removeAttribute("data-reduced-motion");
    else document.documentElement.setAttribute("data-reduced-motion", previousMotion);
  }
});

it("pulses both working-agent indicators according to the effective motion preference", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = document.documentElement;
  const previousMotion = root.dataset.reducedMotion;
  const devtools = cdp() as unknown as {
    send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
  const view = await render(
    <QueryClientProvider client={client}>
      <InterfaceStudyTopBar
        projects={mockProjects}
        openProjects={mockProjects}
        activeProject={mockProjects[0]!}
        pendingTabIds={[]}
        activePendingTabId={null}
        activeToolId="tool-code"
        availableTools={mockTools}
        threads={[
          {
            projectId: mockProjects[0]!.id,
            environmentId: mockProjects[0]!.environmentId,
            latestTurn: { state: "running" },
          } as Thread,
        ]}
        onActivateProject={() => {}}
        onCloseProject={() => {}}
        onNewTab={() => {}}
        onActivatePendingTab={() => {}}
        onClosePendingTab={() => {}}
        onSelectTool={() => {}}
        onOpenSettings={() => {}}
      />
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("button", { name: /current project: tabs/i }).click();
    const indicators = [...view.container.querySelectorAll(".study-agent-activity")];
    expect(indicators).toHaveLength(2);
    const names = () => indicators.map((indicator) => getComputedStyle(indicator).animationName);

    root.dataset.reducedMotion = "reduce";
    expect(names()).toEqual(["none", "none"]);

    await devtools.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    delete root.dataset.reducedMotion;
    expect(names()).toEqual(["none", "none"]);

    root.dataset.reducedMotion = "no-preference";
    expect(names()).toEqual(["pulse", "pulse"]);
  } finally {
    await view.unmount();
    client.clear();
    await devtools.send("Emulation.setEmulatedMedia", { features: [] });
    if (previousMotion === undefined) delete root.dataset.reducedMotion;
    else root.dataset.reducedMotion = previousMotion;
  }
});

it("hides tool navigation for zero or one tool, restores it for two, and preserves project/settings access", async () => {
  await page.viewport(1280, 800);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const settings = vi.fn();
  function Fixture() {
    const [count, setCount] = useState(2);
    return (
      <QueryClientProvider client={client}>
        <InterfaceStudyTopBar
          projects={mockProjects}
          openProjects={mockProjects}
          activeProject={mockProjects[0]!}
          pendingTabIds={[]}
          activePendingTabId={null}
          activeToolId={mockTools[0]!.id}
          availableTools={mockTools.slice(0, count)}
          threads={[]}
          onActivateProject={vi.fn()}
          onCloseProject={vi.fn()}
          onNewTab={vi.fn()}
          onActivatePendingTab={vi.fn()}
          onClosePendingTab={vi.fn()}
          onSelectTool={vi.fn()}
          onOpenSettings={settings}
        />
        {[0, 1, 2].map((value) => (
          <button key={value} onClick={() => setCount(value)}>
            Show {value} tools
          </button>
        ))}
      </QueryClientProvider>
    );
  }
  const view = await render(<Fixture />);
  try {
    await expect.element(page.getByRole("tablist", { name: "Project tools" })).toBeVisible();
    for (const count of [1, 0]) {
      await page.getByRole("button", { name: `Show ${count} tools` }).click();
      await expect
        .element(page.getByRole("tablist", { name: "Project tools" }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Settings", exact: true }))
        .toBeVisible();
    }
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    expect(settings).toHaveBeenCalledOnce();
    await page.getByRole("button", { name: "Show 2 tools" }).click();
    await expect.element(page.getByRole("tablist", { name: "Project tools" })).toBeVisible();
  } finally {
    await view.unmount();
    client.clear();
  }
});
