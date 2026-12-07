import { DEFAULT_MODEL, ProjectId, ThreadId } from "@tabs/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeAppModelSelection } from "./modelSelection";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Project, type Thread } from "./types";

let createDefaultWorkspaceShellPersistedState: typeof import("./workspaceShellStore").createDefaultWorkspaceShellPersistedState;
let syncWorkspaceShellState: typeof import("./workspaceShellStore").syncWorkspaceShellState;
let useWorkspaceShellStore: typeof import("./workspaceShellStore").useWorkspaceShellStore;
type WorkspaceShellPersistedState = import("./workspaceShellStore").WorkspaceShellPersistedState;

function makeProject(id: string, cwd = `/tmp/${id}`): Project {
  return {
    id: ProjectId.makeUnsafe(id),
    name: id,
    cwd,
    defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
    expanded: true,
    scripts: [],
  };
}

function makeThread(id: string, projectId: Project["id"]): Thread {
  return {
    id: ThreadId.makeUnsafe(id),
    codexThreadId: null,
    projectId,
    title: id,
    modelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    session: null,
    messages: [],
    proposedPlans: [],
    error: null,
    createdAt: "2026-03-27T00:00:00.000Z",
    updatedAt: "2026-03-27T00:00:00.000Z",
    latestTurn: null,
    lastVisitedAt: undefined,
    archivedAt: null,
    branch: null,
    worktreePath: null,
    turnDiffSummaries: [],
    activities: [],
  };
}

function createLocalStorageStub() {
  const state = new Map<string, string>();
  return {
    clear: () => state.clear(),
    getItem: (key: string) => state.get(key) ?? null,
    key: (index: number) => Array.from(state.keys())[index] ?? null,
    removeItem: (key: string) => {
      state.delete(key);
    },
    setItem: (key: string, value: string) => {
      state.set(key, String(value));
    },
    get length() {
      return state.size;
    },
  };
}

describe("workspaceShellStore", () => {
  beforeEach(async () => {
    vi.stubGlobal("localStorage", createLocalStorageStub());
    ({
      createDefaultWorkspaceShellPersistedState,
      syncWorkspaceShellState,
      useWorkspaceShellStore,
    } = await import("./workspaceShellStore"));
    useWorkspaceShellStore.setState(createDefaultWorkspaceShellPersistedState());
  });

  it("remembers a closed project tab so it can be reopened", async () => {
    const { takeClosedProject, resetClosedProjectsForTest } = await import("./lib/closedProjects");
    resetClosedProjectsForTest();
    const alpha = makeProject("closed-alpha");
    const beta = makeProject("closed-beta");
    const store = useWorkspaceShellStore.getState();
    store.syncProjects([alpha, beta], []);
    store.openProject(alpha.id);
    store.openProject(beta.id);
    store.closeProject(beta.id);
    // Closing something that is not open is not remembered.
    store.closeProject(ProjectId.makeUnsafe("never-open"));
    expect(takeClosedProject(() => true)).toBe(beta.id);
    expect(takeClosedProject(() => true)).toBeNull();
  });

  it("remembers a runtime extension when reopening projects and synchronizing the workspace", () => {
    const alpha = makeProject("extension-project");
    const beta = makeProject("other-project");
    const relayTool = "ext:https%3A%2F%2Fexchange.tabs.test:demo.notes:main";
    const store = useWorkspaceShellStore.getState();
    store.syncProjects([alpha, beta], []);
    store.openProject(alpha.id);
    store.setActiveTool(alpha.id, relayTool);
    store.openProject(beta.id);
    store.openProject(alpha.id);
    expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[alpha.id]).toBe(
      relayTool,
    );
    store.syncProjects([alpha, beta], []);
    expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[alpha.id]).toBe(
      relayTool,
    );
    store.openProjectSurface(alpha.id);
    expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[alpha.id]).toBe(
      relayTool,
    );
  });

  it("keeps custom-tab controls, viewport, and navigation under the same persistence key", async () => {
    const { browserSessionStateKey } = await import("./workspaceShellStore");
    const projectId = ProjectId.makeUnsafe("toolbar-project");
    const store = useWorkspaceShellStore.getState();
    store.setBrowserChromeExpanded(projectId, true, "chatgpt");
    store.setBrowserViewport(projectId, { devicePreset: "wide" }, "chatgpt");
    store.setBrowserSessionUrl(projectId, "chatgpt", "https://chatgpt.com/");
    const key = browserSessionStateKey(projectId, "chatgpt");
    expect(useWorkspaceShellStore.getState().browserStateBySessionKey[key]).toMatchObject({
      chromeExpanded: true,
      devicePreset: "wide",
    });
    expect(useWorkspaceShellStore.getState().browserUrlBySessionKey[key]).toBe(
      "https://chatgpt.com/",
    );
    expect(
      useWorkspaceShellStore.getState().browserStateBySessionKey[
        browserSessionStateKey(projectId, "canva")
      ],
    ).toBeUndefined();
    store.setBrowserChromeExpanded(projectId, false, "chatgpt");
    expect(useWorkspaceShellStore.getState().browserStateBySessionKey[key]?.chromeExpanded).toBe(
      false,
    );
    expect(useWorkspaceShellStore.getState().browserStateByProjectId[projectId]).toBeUndefined();
  });

  it("isolates the active tool and browser state per project", () => {
    const projectAlpha = ProjectId.makeUnsafe("project-alpha");
    const projectBeta = ProjectId.makeUnsafe("project-beta");
    const store = useWorkspaceShellStore.getState();

    store.openProject(projectAlpha);
    store.openProject(projectBeta);
    store.setActiveTool(projectAlpha, "git");
    store.setActiveTool(projectBeta, "browser");
    store.setBrowserCurrentUrl(projectAlpha, "http://localhost:3001");
    store.setBrowserCurrentUrl(projectBeta, "http://localhost:5173");

    const state = useWorkspaceShellStore.getState();
    expect(state.session.activeToolIdByProjectId[projectAlpha]).toBe("git");
    expect(state.session.activeToolIdByProjectId[projectBeta]).toBe("browser");
    expect(state.browserStateByProjectId[projectAlpha]?.currentUrl).toBe("http://localhost:3001");
    expect(state.browserStateByProjectId[projectBeta]?.currentUrl).toBe("http://localhost:5173");
  });

  it("preserves a revealed Browser result across project and thread sync with resume disabled", () => {
    const project = makeProject("saved-browser-result");
    const thread = makeThread("saved-browser-result-thread", project.id);
    const browserKey = `${project.id}:browser`;
    const resultUrl = "https://example.com/saved-result";
    const store = useWorkspaceShellStore.getState();
    store.upsertProjectSettings(project.id, (settings) => ({
      ...settings,
      browser: {
        ...settings.browser,
        defaultUrl: "https://example.com/start",
        resumeLastVisitedPage: false,
      },
    }));
    store.syncProjects([project], []);
    store.openProject(project.id);
    store.setBrowserCurrentUrl(project.id, resultUrl, "browser");
    store.setActiveTool(project.id, "browser");
    const revealed = useWorkspaceShellStore.getState();

    store.syncProjects([project], [thread]);

    const synced = useWorkspaceShellStore.getState();
    expect(synced.session.activeToolIdByProjectId[project.id]).toBe("browser");
    expect(synced.browserStateByProjectId[project.id]?.currentUrl).toBe(resultUrl);
    expect(synced.browserStateBySessionKey[browserKey]?.currentUrl).toBe(resultUrl);
    expect(synced.browserUrlBySessionKey[browserKey]).toBe(resultUrl);
    expect(revealed.browserStateByProjectId[project.id]?.currentUrl).toBe(resultUrl);
    expect(revealed.browserStateBySessionKey[browserKey]?.currentUrl).toBe(resultUrl);
  });

  it("falls back to the default tool when a persisted active tool becomes hidden", () => {
    const projectId = ProjectId.makeUnsafe("project-shell");
    const store = useWorkspaceShellStore.getState();

    store.openProject(projectId);
    store.setActiveTool(projectId, "git");
    store.upsertProjectSettings(projectId, (current) => ({
      ...current,
      tools: current.tools.map((tool) => (tool.id === "git" ? { ...tool, visible: false } : tool)),
    }));

    const state = useWorkspaceShellStore.getState();
    // Defaults to the Agents tab (DEFAULT_PROJECT_TOOL_KIND) — not the heavy
    // Code-OSS editor, which would cold-boot on every fresh load.
    expect(state.session.activeToolIdByProjectId[projectId]).toBe("agents");
  });

  it("hides Testing in a brand-new project without changing other defaults", async () => {
    const { createDefaultProjectWorkspaceSettings, resolveProjectTools } =
      await import("./workspaceShellStore");
    const defaults = createDefaultProjectWorkspaceSettings();
    expect(defaults.tools.find((tool) => tool.kind === "testing")?.visible).toBe(false);
    expect(defaults.tools.filter((tool) => tool.visible).map((tool) => tool.id)).toEqual([
      "code",
      "agents",
      "server",
      "git",
      "browser",
    ]);
    const project = makeProject("fresh-beta-project");
    const synced = syncWorkspaceShellState(
      createDefaultWorkspaceShellPersistedState(),
      [project],
      [],
    );
    expect(
      synced.projectSettingsByProjectId[project.id]?.tools.find((tool) => tool.kind === "testing")
        ?.visible,
    ).toBe(false);
    expect(
      resolveProjectTools({
        ...defaults,
        tools: defaults.tools.map((tool) => ({ ...tool, visible: false })),
      }).some((tool) => tool.kind === "testing"),
    ).toBe(false);
  });

  it("keeps the only remembered project active while its environment is still loading", () => {
    const b = makeProject("env-b-project");
    const base = createDefaultWorkspaceShellPersistedState();
    const saved = {
      ...base,
      session: {
        ...base.session,
        openProjectIds: [b.id],
        activeProjectId: b.id,
        pendingTabIds: [],
        activePendingTabId: null,
      },
    };
    const first = syncWorkspaceShellState(saved, [], []);
    expect(first.session.openProjectIds).toEqual([b.id]);
    expect(first.session.activeProjectId).toBe(b.id);
    const second = syncWorkspaceShellState(first, [b], []);
    expect(second.session.activeProjectId).toBe(b.id);
    expect(second.session.pendingTabIds).toEqual([]);
  });

  it("does not open a welcome tab when only dormant projects are remembered", () => {
    const a = makeProject("dormant-only");
    const base = createDefaultWorkspaceShellPersistedState();
    const saved = {
      ...base,
      session: { ...base.session, openProjectIds: [a.id], activeProjectId: a.id },
    };
    const first = syncWorkspaceShellState(saved, [], []);
    expect(first.session.pendingTabIds).toEqual([]);
    expect(first.session.activeProjectId).toBe(a.id);
    expect(syncWorkspaceShellState(first, [a], []).session.activeProjectId).toBe(a.id);
  });

  it("opens a pending welcome tab on a fresh install", () => {
    const first = syncWorkspaceShellState(createDefaultWorkspaceShellPersistedState(), [], []);
    expect(first.session.openProjectIds).toEqual([]);
    expect(first.session.pendingTabIds).toHaveLength(1);
    expect(first.session.activePendingTabId).toBe(first.session.pendingTabIds[0]);
  });

  it.each([true, false])(
    "preserves explicitly persisted Testing=%s across synchronization",
    async (visible) => {
      const { createDefaultProjectWorkspaceSettings } = await import("./workspaceShellStore");
      const project = makeProject("testing-preference");
      const settings = createDefaultProjectWorkspaceSettings();
      const tools = settings.tools.map((tool) =>
        tool.kind === "testing" ? { ...tool, visible } : tool,
      );
      const input = {
        ...createDefaultWorkspaceShellPersistedState(),
        projectSettingsByProjectId: { [project.id]: { ...settings, tools } },
      };
      const next = syncWorkspaceShellState(input, [project], []);
      const restarted = syncWorkspaceShellState(next, [project], []);
      expect(restarted.projectSettingsByProjectId[project.id]?.tools).toEqual(tools);
    },
  );
  it("removes uninstalled extension tools from every project without touching other tools", () => {
    const first = ProjectId.makeUnsafe("extension-project-a");
    const second = ProjectId.makeUnsafe("extension-project-b");
    const store = useWorkspaceShellStore.getState();
    const removedTool = {
      id: "ext:https%3A%2F%2Fexchange.test:demo.notes:main",
      kind: "extension" as const,
      label: "Notes",
      visible: true,
      extensionId: "demo.notes",
      extensionToolId: "main",
    };
    const otherTool = {
      ...removedTool,
      id: "ext:https%3A%2F%2Fexchange.test:other.notes:main",
      extensionId: "other.notes",
    };
    for (const projectId of [first, second]) {
      store.openProject(projectId);
      store.upsertProjectSettings(projectId, (current) => ({
        ...current,
        tools: [...current.tools, removedTool, otherTool],
      }));
      store.setActiveTool(projectId, removedTool.id);
    }

    store.removeExtensionToolPreferences("demo.notes");
    const state = useWorkspaceShellStore.getState();
    for (const projectId of [first, second]) {
      expect(state.projectSettingsByProjectId[projectId]?.tools).not.toContainEqual(removedTool);
      expect(state.projectSettingsByProjectId[projectId]?.tools).toContainEqual(otherTool);
      expect(state.session.activeToolIdByProjectId[projectId]).toBe("agents");
    }
  });

  it.each(["Launchpad", "Server", "Dock", "My Services"])(
    "migrates the %s server label without changing its saved tool ID or selection",
    async (label) => {
      const { createDefaultProjectWorkspaceSettings } = await import("./workspaceShellStore");
      const project = makeProject("dock-migration");
      const base = createDefaultWorkspaceShellPersistedState();
      const settings = createDefaultProjectWorkspaceSettings();
      const next = syncWorkspaceShellState(
        {
          ...base,
          session: { ...base.session, activeToolIdByProjectId: { [project.id]: "server" } },
          projectSettingsByProjectId: {
            [project.id]: {
              ...settings,
              tools: settings.tools.map((tool) =>
                tool.kind === "server" ? { ...tool, label } : tool,
              ),
            },
          },
        },
        [project],
        [],
      );
      expect(
        next.projectSettingsByProjectId[project.id]?.tools.find((tool) => tool.kind === "server"),
      ).toMatchObject({ id: "server", label: label === "My Services" ? label : "Dock" });
      expect(next.session.activeToolIdByProjectId[project.id]).toBe("server");
    },
  );

  it("merges newly registered built-in tools into persisted project tool lists", () => {
    const project = makeProject("project-before-testing-tool");
    const baseState = createDefaultWorkspaceShellPersistedState();
    const next = syncWorkspaceShellState(
      {
        ...baseState,
        projectSettingsByProjectId: {
          [project.id]: {
            tools: [
              { id: "code", kind: "code", label: "Code", visible: true },
              { id: "agents", kind: "agents", label: "Agents", visible: true },
              { id: "server", kind: "server", label: "Server", visible: true },
              { id: "git", kind: "git", label: "Git", visible: true },
              { id: "browser", kind: "browser", label: "Browser", visible: true },
              {
                id: "browser-figma",
                kind: "custom_embed",
                label: "Figma",
                visible: true,
                customEmbedId: "figma",
              },
            ],
            browser: {
              defaultUrl: "",
              openExternalByDefault: false,
              resumeLastVisitedPage: true,
              partitionMode: "shared",
            },
            terminalProcesses: [],
            serverPresets: [],
            customEmbeds: [
              {
                id: "figma",
                label: "Figma",
                url: "https://figma.com",
                resumeLastVisitedPage: false,
                partitionMode: "shared",
              },
            ],
          },
        },
      },
      [project],
      [],
    );

    expect(next.projectSettingsByProjectId[project.id]?.tools.map((tool) => tool.id)).toEqual([
      "code",
      "agents",
      "server",
      "git",
      "browser",
      "testing",
      "browser-figma",
    ]);
    expect(next.projectSettingsByProjectId[project.id]?.tools[5]).toMatchObject({
      kind: "testing",
      label: "Testing",
      visible: false,
    });
  });

  it("keeps the chosen project and remembered threads across partial snapshots", () => {
    const alpha = makeProject("project-alpha");
    const beta = makeProject("project-beta");
    const alphaThread = makeThread("thread-alpha", alpha.id);
    const gammaProjectId = ProjectId.makeUnsafe("project-gamma");

    const baseState = createDefaultWorkspaceShellPersistedState();
    const input: WorkspaceShellPersistedState = {
      ...baseState,
      session: {
        ...baseState.session,
        openProjectIds: [alpha.id, gammaProjectId],
        activeProjectId: gammaProjectId,
        activeToolIdByProjectId: {
          [alpha.id]: "git",
          [beta.id]: "browser",
          [gammaProjectId]: "server",
        },
        rememberedThreadIdByProjectId: {
          [alpha.id]: alphaThread.id,
          [beta.id]: ThreadId.makeUnsafe("thread-missing"),
        },
      },
      projectSettingsByProjectId: {
        [alpha.id]: {
          tools: [
            {
              id: "agents",
              kind: "agents" as const,
              label: "Agents",
              visible: true,
            },
            {
              id: "git",
              kind: "git" as const,
              label: "Git",
              visible: true,
            },
          ],
          browser: {
            defaultUrl: "http://localhost:3000",
            openExternalByDefault: false,
            resumeLastVisitedPage: true,
            partitionMode: "shared",
          },
          terminalProcesses: [],
          serverPresets: [],
          customEmbeds: [],
        },
      },
    };

    const next = syncWorkspaceShellState(input, [alpha, beta], [alphaThread]);

    // Gamma's tab stays selected even when only local projects have loaded.
    expect(next.session.openProjectIds).toEqual([alpha.id, gammaProjectId]);
    expect(next.session.activeProjectId).toBe(gammaProjectId);
    expect(next.session.activeToolIdByProjectId[gammaProjectId]).toBe("server");
    expect(next.session.activeToolIdByProjectId[alpha.id]).toBe("git");
    expect(next.session.activeToolIdByProjectId[beta.id]).toBe("browser");
    expect(next.session.rememberedThreadIdByProjectId).toEqual({
      [alpha.id]: alphaThread.id,
      [beta.id]: "thread-missing",
    });
    expect(next.projectSettingsByProjectId[beta.id]).toBeDefined();
    expect(next.browserStateByProjectId[beta.id]).toBeDefined();
  });

  it("does not reactivate a late project after selecting an available tab", () => {
    const local = makeProject("local");
    const remote = makeProject("remote");
    const store = useWorkspaceShellStore.getState();
    store.openProject(local.id);
    store.openProject(remote.id);
    store.syncProjects([local], []);

    expect(useWorkspaceShellStore.getState().session.activeProjectId).toBe(remote.id);
    store.setActiveProject(local.id);
    store.syncProjects([local, remote], []);

    expect(useWorkspaceShellStore.getState().session.activeProjectId).toBe(local.id);
    expect(useWorkspaceShellStore.getState().session.openProjectIds).toEqual([local.id, remote.id]);
  });

  it("keeps a remembered thread through repeated partial snapshots and clears only a matching pointer", () => {
    const project = makeProject("project-with-history");
    const older = makeThread("older-history", project.id);
    const newer = makeThread("newer-history", project.id);
    const store = useWorkspaceShellStore.getState();
    store.openProject(project.id);
    store.rememberThread(project.id, older.id);

    store.syncProjects([project], [newer]);
    store.syncProjects([project], [older, newer]);
    store.syncProjects([project], [newer]);
    expect(
      useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[project.id],
    ).toBe(older.id);

    store.forgetRememberedThread(project.id, older.id);
    expect(
      useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[project.id],
    ).toBeUndefined();
    store.rememberThread(project.id, newer.id);
    store.forgetRememberedThread(project.id, older.id);
    expect(
      useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[project.id],
    ).toBe(newer.id);
  });

  it("drops custom terminal tools that no longer have a backing process", () => {
    const project = makeProject("project-terminal");
    const baseState = createDefaultWorkspaceShellPersistedState();

    const next = syncWorkspaceShellState(
      {
        ...baseState,
        session: {
          ...baseState.session,
          openProjectIds: [project.id],
          activeProjectId: project.id,
          activeToolIdByProjectId: {
            [project.id]: "terminal-frontend",
          },
        },
        projectSettingsByProjectId: {
          [project.id]: {
            tools: [
              {
                id: "code",
                kind: "code",
                label: "Code",
                visible: true,
              },
              {
                id: "terminal-frontend",
                kind: "custom_process",
                label: "Frontend",
                visible: true,
                terminalProcessId: "frontend",
              },
            ],
            browser: {
              defaultUrl: "",
              openExternalByDefault: false,
              resumeLastVisitedPage: true,
              partitionMode: "shared",
            },
            terminalProcesses: [],
            serverPresets: [],
            customEmbeds: [],
          },
        },
      },
      [project],
      [],
    );

    expect(next.session.activeToolIdByProjectId[project.id]).toBe("code");
  });

  it("keeps tabs and workspace settings of projects whose environment has not reported yet", async () => {
    // With several environments the first snapshot can hold only some
    // projects. Syncing against it must not close the others' tabs or delete
    // their settings; they come back as soon as their environment reports.
    const project = makeProject("project-late-environment");
    const baseState = createDefaultWorkspaceShellPersistedState();
    const { createDefaultProjectWorkspaceSettings } = await import("./workspaceShellStore");
    const settings = {
      ...createDefaultProjectWorkspaceSettings(),
      serverPresets: [
        { id: "dev", label: "dev", commands: ["bun run dev"], cwd: "", env: {}, autoStart: false },
      ],
    };
    const input: WorkspaceShellPersistedState = {
      ...baseState,
      session: {
        ...baseState.session,
        openProjectIds: [project.id],
        activeProjectId: project.id,
      },
      projectSettingsByProjectId: { [project.id]: settings },
    };

    const early = syncWorkspaceShellState(input, [], []);
    expect(early.session.openProjectIds).toEqual([project.id]);
    expect(early.session.activeProjectId).toBe(project.id);
    expect(early.session.pendingTabIds).toEqual([]);
    expect(early.projectSettingsByProjectId[project.id]?.serverPresets).toHaveLength(1);

    const late = syncWorkspaceShellState(early, [project], []);
    expect(late.session.openProjectIds).toEqual([project.id]);
    expect(late.session.activeProjectId).toBe(project.id);
    expect(late.projectSettingsByProjectId[project.id]?.serverPresets).toHaveLength(1);
  });

  it("restores custom terminal and browser tabs (plus per-tab URLs) when the project id is stable", () => {
    const project = makeProject("project-restore");
    const baseState = createDefaultWorkspaceShellPersistedState();
    const browserSessionKey = `${project.id}:browser-figma`;

    const input: WorkspaceShellPersistedState = {
      ...baseState,
      session: {
        ...baseState.session,
        openProjectIds: [project.id],
        activeProjectId: project.id,
        activeToolIdByProjectId: {
          [project.id]: "terminal-frontend",
        },
      },
      browserUrlBySessionKey: {
        [browserSessionKey]: "https://figma.com/file/abc",
      },
      projectSettingsByProjectId: {
        [project.id]: {
          tools: [
            { id: "agents", kind: "agents", label: "Agents", visible: true },
            {
              id: "terminal-frontend",
              kind: "custom_process",
              label: "Frontend",
              visible: true,
              terminalProcessId: "frontend",
            },
            {
              id: "browser-figma",
              kind: "custom_embed",
              label: "Figma",
              visible: true,
              customEmbedId: "figma",
            },
          ],
          browser: {
            defaultUrl: "",
            openExternalByDefault: false,
            resumeLastVisitedPage: true,
            partitionMode: "shared",
          },
          terminalProcesses: [
            {
              id: "frontend",
              label: "Frontend",
              commands: ["npm run dev"],
              cwd: "",
              env: {},
              autoStart: false,
            },
          ],
          serverPresets: [],
          customEmbeds: [
            {
              id: "figma",
              label: "Figma",
              url: "https://figma.com",
              resumeLastVisitedPage: false,
              partitionMode: "shared",
            },
          ],
        },
      },
    };

    const next = syncWorkspaceShellState(input, [project], []);

    const restoredTools = next.projectSettingsByProjectId[project.id]?.tools ?? [];
    // Both custom tabs survive the project sync, so they reappear on reopen.
    expect(restoredTools.some((tool) => tool.id === "terminal-frontend")).toBe(true);
    expect(restoredTools.some((tool) => tool.id === "browser-figma")).toBe(true);
    // The active tool (the custom terminal) and the project itself are restored.
    expect(next.session.openProjectIds).toEqual([project.id]);
    expect(next.session.activeToolIdByProjectId[project.id]).toBe("terminal-frontend");
    // The per-tab browser URL is preserved so the tab reopens where it was.
    expect(next.browserUrlBySessionKey[browserSessionKey]).toBe("https://figma.com/file/abc");
  });

  it("isolates viewport device presets and custom dimensions per browser tab/session in the same project", () => {
    const project = makeProject("project-viewports");
    const store = useWorkspaceShellStore.getState();
    store.openProject(project.id);

    // Set default browser tab to iPhone 14 Pro
    store.setBrowserViewport(
      project.id,
      {
        devicePreset: "mobile-s",
        landscape: false,
      },
      "browser",
    );

    // Set custom embed Figma to Large Desktop
    store.setBrowserViewport(
      project.id,
      {
        devicePreset: "wide",
        landscape: false,
      },
      "custom-figma",
    );

    // Set custom embed ChatGPT to Laptop 13 in Landscape
    store.setBrowserViewport(
      project.id,
      {
        devicePreset: "desktop",
        landscape: true,
      },
      "custom-chatgpt",
    );

    // Set a custom dimension tab
    store.setBrowserViewport(
      project.id,
      {
        devicePreset: "custom",
        customWidth: 500,
        customHeight: 600,
        landscape: false,
      },
      "custom-preview",
    );

    const state = useWorkspaceShellStore.getState();

    // Verify each session key in the store has its own independent viewport state
    expect(state.browserStateBySessionKey[`${project.id}:browser`]?.devicePreset).toBe("mobile-s");
    expect(state.browserStateBySessionKey[`${project.id}:browser`]?.landscape).toBe(false);

    expect(state.browserStateBySessionKey[`${project.id}:custom-figma`]?.devicePreset).toBe("wide");
    expect(state.browserStateBySessionKey[`${project.id}:custom-figma`]?.landscape).toBe(false);

    expect(state.browserStateBySessionKey[`${project.id}:custom-chatgpt`]?.devicePreset).toBe(
      "desktop",
    );
    expect(state.browserStateBySessionKey[`${project.id}:custom-chatgpt`]?.landscape).toBe(true);

    expect(state.browserStateBySessionKey[`${project.id}:custom-preview`]?.devicePreset).toBe(
      "custom",
    );
    expect(state.browserStateBySessionKey[`${project.id}:custom-preview`]?.customWidth).toBe(500);
    expect(state.browserStateBySessionKey[`${project.id}:custom-preview`]?.customHeight).toBe(600);

    // Modifying one session's viewport must not change the others
    store.setBrowserViewport(
      project.id,
      {
        devicePreset: "tablet",
        landscape: true,
      },
      "custom-figma",
    );

    const nextState = useWorkspaceShellStore.getState();
    expect(nextState.browserStateBySessionKey[`${project.id}:browser`]?.devicePreset).toBe(
      "mobile-s",
    );
    expect(nextState.browserStateBySessionKey[`${project.id}:custom-figma`]?.devicePreset).toBe(
      "tablet",
    );
    expect(nextState.browserStateBySessionKey[`${project.id}:custom-figma`]?.landscape).toBe(true);
    expect(nextState.browserStateBySessionKey[`${project.id}:custom-chatgpt`]?.devicePreset).toBe(
      "desktop",
    );
  });

  it("preserves per-session browser viewport state across syncWorkspaceShellState", () => {
    const project = makeProject("project-sync-viewports");
    const baseState = createDefaultWorkspaceShellPersistedState();
    const browserKey = `${project.id}:browser`;
    const figmaKey = `${project.id}:custom-figma`;

    const input: WorkspaceShellPersistedState = {
      ...baseState,
      session: {
        ...baseState.session,
        openProjectIds: [project.id],
        activeProjectId: project.id,
      },
      browserStateBySessionKey: {
        [browserKey]: {
          currentUrl: "http://localhost:3000",
          devicePreset: "mobile-s",
          customWidth: null,
          customHeight: null,
          landscape: false,
        },
        [figmaKey]: {
          currentUrl: "https://figma.com",
          devicePreset: "desktop",
          customWidth: null,
          customHeight: null,
          landscape: true,
        },
      },
      projectSettingsByProjectId: {
        [project.id]: {
          tools: [],
          browser: {
            defaultUrl: "",
            openExternalByDefault: false,
            resumeLastVisitedPage: true,
            partitionMode: "shared",
          },
          terminalProcesses: [],
          serverPresets: [],
          customEmbeds: [
            {
              id: "figma",
              label: "Figma",
              url: "https://figma.com",
              resumeLastVisitedPage: false,
              partitionMode: "shared",
            },
          ],
        },
      },
    };

    const next = syncWorkspaceShellState(input, [project], []);
    expect(next.browserStateBySessionKey[browserKey]?.devicePreset).toBe("mobile-s");
    expect(next.browserStateBySessionKey[figmaKey]?.devicePreset).toBe("desktop");
    expect(next.browserStateBySessionKey[figmaKey]?.landscape).toBe(true);
  });

  it("automatically creates a fresh pending tab when the only open project is closed", () => {
    const alpha = makeProject("single-project");
    const store = useWorkspaceShellStore.getState();
    store.syncProjects([alpha], []);
    store.openProject(alpha.id);

    expect(useWorkspaceShellStore.getState().session.openProjectIds).toEqual([alpha.id]);
    expect(useWorkspaceShellStore.getState().session.activeProjectId).toBe(alpha.id);

    // Closing the only project tab must create a pending tab
    store.closeProject(alpha.id);

    const afterClose = useWorkspaceShellStore.getState().session;
    expect(afterClose.openProjectIds).toEqual([]);
    expect(afterClose.activeProjectId).toBeNull();
    expect(afterClose.pendingTabIds.length).toBe(1);
    expect(afterClose.activePendingTabId).toBe(afterClose.pendingTabIds[0]);
  });

  it("automatically creates a fresh pending tab when the only pending tab is closed", () => {
    const store = useWorkspaceShellStore.getState();
    const pendingId = "pending-123";
    store.openPendingTab(pendingId);

    expect(useWorkspaceShellStore.getState().session.pendingTabIds).toEqual([pendingId]);
    expect(useWorkspaceShellStore.getState().session.activePendingTabId).toBe(pendingId);

    // Closing the only pending tab with no open projects must create a fresh pending tab
    store.closePendingTab(pendingId);

    const afterClose = useWorkspaceShellStore.getState().session;
    expect(afterClose.openProjectIds).toEqual([]);
    expect(afterClose.activeProjectId).toBeNull();
    expect(afterClose.pendingTabIds.length).toBe(1);
    expect(afterClose.pendingTabIds[0]).not.toBe(pendingId);
    expect(afterClose.activePendingTabId).toBe(afterClose.pendingTabIds[0]);
  });

  it("rehydrates open projects and active project across application restart", async () => {
    const alpha = makeProject("rehydrate-alpha");
    const beta = makeProject("rehydrate-beta");
    const storedState = {
      state: {
        session: {
          openProjectIds: [alpha.id, beta.id],
          activeProjectId: beta.id,
          pendingTabIds: [],
          activePendingTabId: null,
          activeToolIdByProjectId: {},
          rememberedThreadIdByProjectId: {},
        },
        projectSettingsByProjectId: {},
        browserStateByProjectId: {},
        browserStateBySessionKey: {},
        browserUrlBySessionKey: {},
        codeStateByProjectId: {},
        codeChromeStateByProjectId: {},
        gitStateByProjectId: {},
        serverStateByProjectId: {},
      },
      version: 2,
    };

    localStorage.setItem("tabs:workspace-shell:v1", JSON.stringify(storedState));
    await useWorkspaceShellStore.persist.rehydrate();

    const hydratedSession = useWorkspaceShellStore.getState().session;
    expect(hydratedSession.openProjectIds).toEqual([alpha.id, beta.id]);
    expect(hydratedSession.activeProjectId).toBe(beta.id);

    // When the snapshot arrives from the server, syncing projects must preserve both open projects and active tab
    useWorkspaceShellStore.getState().syncProjects([alpha, beta], []);
    const syncedSession = useWorkspaceShellStore.getState().session;
    expect(syncedSession.openProjectIds).toEqual([alpha.id, beta.id]);
    expect(syncedSession.activeProjectId).toBe(beta.id);
    expect(syncedSession.activePendingTabId).toBeNull();
  });

  it("uses the built-in Browser startup preference when hydrating existing data", async () => {
    const fresh = makeProject("fresh-browser");
    const legacy = makeProject("legacy-browser");
    const resume = makeProject("resume-browser");
    const freshKey = `${fresh.id}:browser`;
    const legacyKey = `${legacy.id}:browser`;
    const resumeKey = `${resume.id}:browser`;
    const customKey = `${fresh.id}:custom-preview`;
    const defaultUrl = "https://example.com/start";
    const customUrl = "https://example.com/custom";
    const browserState = {
      currentUrl: "https://example.com/last-visited",
      devicePreset: "custom",
      customWidth: 500,
      customHeight: 600,
      landscape: true,
      chromeExpanded: true,
    };
    localStorage.setItem(
      "tabs:workspace-shell:v1",
      JSON.stringify({
        version: 2,
        state: {
          projectSettingsByProjectId: {
            [fresh.id]: { browser: { defaultUrl: "", resumeLastVisitedPage: false } },
            [legacy.id]: { browser: { defaultUrl, resumeLastVisitedPage: false } },
            [resume.id]: { browser: { defaultUrl, resumeLastVisitedPage: true } },
          },
          browserStateByProjectId: {
            [fresh.id]: browserState,
            [legacy.id]: browserState,
            [resume.id]: browserState,
          },
          browserStateBySessionKey: {
            [freshKey]: browserState,
            [resumeKey]: browserState,
            [customKey]: { ...browserState, currentUrl: customUrl },
          },
          browserUrlBySessionKey: {
            [freshKey]: browserState.currentUrl,
            [resumeKey]: browserState.currentUrl,
            [customKey]: customUrl,
          },
        },
      }),
    );

    const onHydratedUrl = vi.fn();
    const unsubscribe = useWorkspaceShellStore.subscribe((state) => {
      onHydratedUrl(state.browserStateBySessionKey[freshKey]?.currentUrl);
    });
    try {
      await useWorkspaceShellStore.persist.rehydrate();
    } finally {
      unsubscribe();
    }

    const hydrated = useWorkspaceShellStore.getState();
    expect(onHydratedUrl).toHaveBeenCalledExactlyOnceWith("");
    expect(hydrated.browserStateByProjectId[fresh.id]).toEqual({ ...browserState, currentUrl: "" });
    expect(hydrated.browserStateBySessionKey[freshKey]).toEqual({
      ...browserState,
      currentUrl: "",
    });
    expect(hydrated.browserUrlBySessionKey[freshKey]).toBe("");
    expect(hydrated.browserStateByProjectId[legacy.id]).toEqual({
      ...browserState,
      currentUrl: defaultUrl,
    });
    expect(hydrated.browserStateByProjectId[resume.id]).toEqual(browserState);
    expect(hydrated.browserStateBySessionKey[resumeKey]).toEqual(browserState);
    expect(hydrated.browserUrlBySessionKey[resumeKey]).toBe(browserState.currentUrl);
    expect(hydrated.browserStateBySessionKey[customKey]).toEqual({
      ...browserState,
      currentUrl: customUrl,
    });
    expect(hydrated.browserUrlBySessionKey[customKey]).toBe(customUrl);

    hydrated.syncProjects([fresh, legacy, resume], []);

    expect(useWorkspaceShellStore.getState().browserStateBySessionKey[legacyKey]).toEqual({
      ...browserState,
      currentUrl: defaultUrl,
    });
  });

  it("syncWorkspaceShellState generates a fresh pending tab if no open projects and no pending tabs exist", () => {
    const emptyState = createDefaultWorkspaceShellPersistedState();
    const synced = syncWorkspaceShellState(emptyState, [], []);
    expect(synced.session.openProjectIds).toEqual([]);
    expect(synced.session.activeProjectId).toBeNull();
    expect(synced.session.pendingTabIds.length).toBe(1);
    expect(synced.session.activePendingTabId).toBe(synced.session.pendingTabIds[0]);
  });

  it("syncWorkspaceShellState respects activePendingTabId without forcing a project tab active", () => {
    const alpha = makeProject("active-pending-alpha");
    const defaultState = createDefaultWorkspaceShellPersistedState();
    const base: WorkspaceShellPersistedState = {
      ...defaultState,
      session: {
        ...defaultState.session,
        openProjectIds: [alpha.id],
        pendingTabIds: ["pending-tab-1"],
        activePendingTabId: "pending-tab-1",
        activeProjectId: null,
      },
    };

    const synced = syncWorkspaceShellState(base, [alpha], []);
    expect(synced.session.openProjectIds).toEqual([alpha.id]);
    expect(synced.session.activePendingTabId).toBe("pending-tab-1");
    expect(synced.session.activeProjectId).toBeNull();
  });
});

it("uses only the Agents fallback for an all-hidden toolbar without restoring hidden tools", async () => {
  const { createDefaultProjectWorkspaceSettings, resolveProjectTools, resolveActiveToolId } =
    await import("./workspaceShellStore");
  const defaults = createDefaultProjectWorkspaceSettings();
  const hidden = {
    ...defaults,
    tools: defaults.tools.map((tool) => ({ ...tool, visible: false })),
  };
  expect(resolveProjectTools(hidden).map((tool) => tool.id)).toEqual(["agents"]);
  expect(resolveActiveToolId(hidden, "git")).toBe("agents");
  expect(hidden.tools.every((tool) => !tool.visible)).toBe(true);
});

it("keeps normal defaults for legacy settings with no saved tool preferences", async () => {
  const { createDefaultProjectWorkspaceSettings, resolveProjectTools } =
    await import("./workspaceShellStore");
  const defaults = createDefaultProjectWorkspaceSettings();
  const { tools: _tools, ...legacy } = defaults;
  expect(resolveProjectTools(legacy as typeof defaults).map((tool) => tool.id)).toEqual(
    defaults.tools.filter((tool) => tool.visible).map((tool) => tool.id),
  );
});
