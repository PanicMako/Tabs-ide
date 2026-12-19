import {
  EnvironmentId,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
  type TerminalSummary,
} from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "~/composerDraftStore";
import { appAtomRegistry } from "~/state/atomRegistry";
import { scopedComposerThreadId } from "~/state/composerDrafts";
import { readModelStateAtom } from "~/state/readModel";
import { clientSettingsAtom } from "~/state/settings";
import { getThreadTerminalState, terminalActions } from "~/state/terminal";
import { useRightPanelStore } from "~/stores/rightPanelStore";
import { closeWorkspaceTool } from "~/temporaryWorkspaceTools";
import { useWorkspaceShellStore } from "~/workspaceShellStore";
import {
  projectBrowserAttachmentTarget,
  projectToolAttachmentTarget,
} from "./projectToolAttachmentTargets";
import { emptyBrowserState } from "~/components/agents/companion/browserSession";
import { NativeWindowUnavailableError } from "./nativeWindowHandoff";
import {
  addSurfaceFileToDraft,
  canAttachNativeWindow,
  nativeWindowAttachmentFile,
  openSurfaceAttachment,
  prepareDroppedSurfaceAttachment,
  projectToolSurfaceAttachmentFile,
  requireSurfaceAttachmentSlot,
  revealSurfaceReference,
  selectedNativeWindowAttachmentFile,
  validateSurfaceFileLocation,
} from "./threadSurfaceAttachment";

const projectId = ProjectId.make("attachment-project");
const location = {
  environmentId: EnvironmentId.make("attachment-environment"),
  threadId: ThreadId.make("attachment-thread"),
  projectId,
};
const project = {
  id: projectId,
  environmentId: location.environmentId,
  name: "QA project",
  cwd: "/workspace",
  defaultModelSelection: null,
  expanded: true,
  scripts: [],
};
const { onMetadata, createUrl, nativeComputer, confirm } = vi.hoisted(() => ({
  nativeComputer: vi.fn(),
  onMetadata: vi.fn(),
  createUrl: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("./customConfirm", () => ({ showCustomConfirm: confirm }));
vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentApi: async () => ({
    terminal: { onMetadata },
    assets: { createUrl },
    server: { nativeComputer },
  }),
  isPrimaryEnvironment: (environmentId: string) => environmentId === "attachment-environment",
}));

beforeEach(() => {
  vi.stubGlobal("window", {});
  appAtomRegistry.update(readModelStateAtom, (state) => ({ ...state, projects: [project] }));
  useWorkspaceShellStore.setState(useWorkspaceShellStore.getInitialState());
  useComposerDraftStore.setState({ draftsByThreadId: {} });
  useWorkspaceShellStore.getState().setActiveProject(projectId);
});

afterEach(() => {
  terminalActions.clear(location.threadId);
  vi.unstubAllGlobals();
});

function addPrivateTool() {
  const id = "private-tool";
  useWorkspaceShellStore.getState().upsertProjectSettings(projectId, (settings) => ({
    ...settings,
    tools: [
      ...settings.tools,
      {
        id,
        label: "Private QA",
        kind: "custom_embed",
        visible: true,
        customEmbedId: id,
      },
    ],
    customEmbeds: [
      {
        id,
        label: "Private QA",
        url: "https://private.test/app?token=secret",
        partitionMode: "profile",
        partitionProfile: "Work",
        resumeLastVisitedPage: true,
      },
    ],
  }));
  return id;
}

it("hands off an unfamiliar project toolbar app and rejects it after the tool is recycled", async () => {
  const id = addPrivateTool();
  const attachment = projectToolAttachmentTarget(location, id, [], undefined)!;
  const file = projectToolSurfaceAttachmentFile(location, attachment);
  expect(file.name).toContain("Private QA");
  expect(await file.text()).not.toContain("token");
  addSurfaceFileToDraft(location, file);
  const draftKey = scopedComposerThreadId(location.environmentId, location.threadId);
  const [draftFile] = useComposerDraftStore.getState().draftsByThreadId[draftKey]!.files;
  expect(draftFile!.file).toBe(file);
  await validateSurfaceFileLocation(location, file);
  await expect(
    validateSurfaceFileLocation({ ...location, projectId: "other" }, file),
  ).rejects.toThrow("original");
  await expect(
    validateSurfaceFileLocation({ ...location, environmentId: EnvironmentId.make("other") }, file),
  ).rejects.toThrow("original");

  const current = useWorkspaceShellStore.getState();
  const reference = JSON.parse(await file.text());
  createUrl.mockResolvedValue({ relativeUrl: "https://assets.test/surface" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(file)),
  );
  await openSurfaceAttachment(location, draftFile!);
  expect(createUrl).toHaveBeenCalledWith({
    resource: expect.objectContaining({ attachmentId: draftFile!.id, fileName: file.name }),
  });
  expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[projectId]).toBe(id);
  appAtomRegistry.update(readModelStateAtom, (state) => ({
    ...state,
    projects: [{ ...project, environmentId: EnvironmentId.make("other") }],
  }));
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("identity");
  appAtomRegistry.update(readModelStateAtom, (state) => ({ ...state, projects: [project] }));
  current.upsertProjectSettings(projectId, (settings) => closeWorkspaceTool(settings, id));
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("closed");
  current.upsertProjectSettings(projectId, (settings) => ({
    ...settings,
    tools: settings.tools.map((tool) => (tool.id === id ? { ...tool, visible: true } : tool)),
  }));
  const reopened = projectToolAttachmentTarget(location, id, [], undefined)!;
  expect(reopened.target.instanceId).not.toBe(attachment.target.instanceId);
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("closed");
});

it("reveals the exact terminal and rejects a recycled PTY even when the ID and PID match", async () => {
  terminalActions.new(location.threadId, "first");
  terminalActions.new(location.threadId, "second");
  let terminals: TerminalSummary[] = [
    {
      threadId: location.threadId,
      terminalId: "first",
      instanceId: "original-pty",
      cwd: "/workspace",
      worktreePath: null,
      status: "running",
      pid: 1234,
      exitCode: null,
      exitSignal: null,
      hasRunningSubprocess: false,
      label: "Terminal",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];
  onMetadata.mockImplementation((callback) => {
    callback({ type: "snapshot", terminals });
    return () => {};
  });
  const reference = {
    version: 1,
    ...location,
    target: {
      kind: "terminal",
      threadId: location.threadId,
      terminalId: "first",
      instanceId: "original-pty",
    },
  };
  await revealSurfaceReference(location, reference);
  expect(getThreadTerminalState(location.threadId).activeTerminalId).toBe("first");
  expect(useRightPanelStore.getState().activeTab).toBe("terminal");
  terminalActions.setActive(location.threadId, "second");
  terminals = [{ ...terminals[0]!, instanceId: "new-pty" }];
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("restarted");
  terminals = [];
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("closed");
  expect(getThreadTerminalState(location.threadId).activeTerminalId).toBe("second");
});

it("rejects a replaced browser instance even when its toolbar entry, origin and profile still match", async () => {
  const id = addPrivateTool();
  const browser = {
    sessionId: `custom-${id}`,
    instanceId: "original-browser",
    profileId: "Work",
    currentUrl: "https://private.test/app",
  };
  vi.stubGlobal("window", {
    desktopBridge: { getBrowserSessionState: async () => browser },
  });
  const attachment = projectToolAttachmentTarget(
    location,
    id,
    [],
    new Map([
      [
        browser.sessionId,
        {
          kind: "browser",
          tabId: browser.sessionId,
          instanceId: browser.instanceId,
          profileId: browser.profileId,
          origin: "https://private.test",
        },
      ],
    ]),
  )!;
  const reference = JSON.parse(await projectToolSurfaceAttachmentFile(location, attachment).text());
  await revealSurfaceReference(location, reference);
  browser.instanceId = "new-browser";
  await expect(revealSurfaceReference(location, reference)).rejects.toThrow("identity");
});

it("returns a private toolbar attachment to its original page using its live instance and profile", async () => {
  const id = addPrivateTool();
  const sessionId = `custom-${id}`;
  const browser = {
    ...emptyBrowserState(projectId, sessionId),
    instanceId: "original-browser",
    profileId: "Work",
    currentUrl: "https://private.test/design?token=hidden",
    pageRef: "a".repeat(64),
  };
  const original = { ...browser };
  const runBrowserAutomation = vi.fn(async () => {
    Object.assign(browser, original);
  });
  vi.stubGlobal("window", {
    desktopBridge: { getBrowserSessionState: async () => browser, runBrowserAutomation },
  });
  const attachment = projectToolAttachmentTarget(
    location,
    id,
    [],
    new Map([[sessionId, projectBrowserAttachmentTarget(browser)]]),
  )!;
  const file = projectToolSurfaceAttachmentFile(location, attachment);
  expect(await file.text()).not.toContain("token");
  const reference = JSON.parse(await file.text());
  browser.currentUrl = "https://private.test/settings";
  browser.pageRef = "b".repeat(64);
  await revealSurfaceReference(location, reference);
  expect(runBrowserAutomation).toHaveBeenCalledExactlyOnceWith({
    projectId,
    sessionId,
    taskId: location.threadId,
    source: "human",
    operation: "enterAttachedPage",
    input: { pageRef: "a".repeat(64), profileId: "Work" },
  });
  expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[projectId]).toBe(id);
});

it("attaches an open Work toolbar draft with the exact comparison destination", async () => {
  const id = addPrivateTool();
  const sessionId = `custom-${id}`;
  const browser = {
    ...emptyBrowserState(projectId, sessionId),
    instanceId: "18716f00-784c-454b-be80-efca5573143c",
    profileId: "Work",
    currentUrl: "https://private.test/checklist?account=private",
    pageRef: "a".repeat(64),
    pageApprovalToken: "reviewed-toolbar-draft",
  };
  const runBrowserAutomation = vi.fn(async () => ({ attachmentId: null }));
  vi.stubGlobal("window", {
    desktopBridge: { getBrowserSessionState: async () => browser, runBrowserAutomation },
  });
  const target = projectToolAttachmentTarget(
    location,
    id,
    [],
    new Map([[sessionId, projectBrowserAttachmentTarget(browser)]]),
  )!;
  const file = projectToolSurfaceAttachmentFile(location, target);
  confirm.mockClear().mockResolvedValue(true);
  const attachment = await prepareDroppedSurfaceAttachment(location, file);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    "Allow this conversation to read and act on all pages of https://private.test in the Work profile?",
  );
  expect(runBrowserAutomation.mock.calls).toEqual([
    [
      {
        projectId,
        sessionId,
        source: "human",
        taskId: location.threadId,
        operation: "authorizeBrowserPage",
        input: {
          url: browser.currentUrl,
          profileId: "Work",
          instanceId: browser.instanceId,
          pageApprovalToken: browser.pageApprovalToken,
        },
      },
    ],
    [
      {
        projectId,
        sessionId,
        source: "human",
        taskId: location.threadId,
        operation: "captureAttachedPage",
        input: { pageRef: browser.pageRef, profileId: "Work", instanceId: browser.instanceId },
      },
    ],
  ]);
  const text = await attachment!.text();
  expect(text).not.toContain("account=");
  const reference = JSON.parse(text);
  expect(reference.evidenceDestination).toEqual({
    tabId: sessionId,
    profileId: "Work",
    pageRef: browser.pageRef,
    instanceId: browser.instanceId,
  });
  expect(reference.target.instanceId).not.toEqual(reference.evidenceDestination.instanceId);

  browser.assignedTaskId = ThreadId.make("owning-thread");
  await expect(prepareDroppedSurfaceAttachment(location, file)).rejects.toThrow("owning thread");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(runBrowserAutomation).toHaveBeenCalledTimes(2);
});

it("reviews a released project browser for the receiving conversation and saves a fresh receipt", async () => {
  const id = addPrivateTool();
  const sessionId = `custom-${id}`;
  const destination = { ...location, threadId: ThreadId.make("receiving-thread") };
  const browser = {
    ...emptyBrowserState(projectId, sessionId),
    instanceId: "18716f00-784c-454b-be80-efca5573143c",
    profileId: "Work",
    currentUrl: "https://private.test/checklist?account=private",
    pageRef: "a".repeat(64),
    pageApprovalToken: "reviewed-toolbar-draft",
    assignedTaskId: location.threadId as ThreadId | null,
  };
  const attachmentId = "9953a60f-1f5c-49f1-a1dd-43f976e4bece";
  const runBrowserAutomation = vi.fn(async () => ({ attachmentId }));
  vi.stubGlobal("window", {
    desktopBridge: { getBrowserSessionState: async () => browser, runBrowserAutomation },
  });
  const target = projectToolAttachmentTarget(
    location,
    id,
    [],
    new Map([[sessionId, projectBrowserAttachmentTarget(browser)]]),
  )!;
  const file = projectToolSurfaceAttachmentFile(location, target);
  confirm.mockReset();
  await expect(prepareDroppedSurfaceAttachment(destination, file)).rejects.toThrow("owning thread");
  expect(confirm).not.toHaveBeenCalled();

  browser.assignedTaskId = null;
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(prepareDroppedSurfaceAttachment(destination, file)).resolves.toBeNull();
  expect(runBrowserAutomation).not.toHaveBeenCalled();
  const prepared = (await prepareDroppedSurfaceAttachment(destination, file))!;
  await validateSurfaceFileLocation(destination, prepared);
  expect(confirm).toHaveBeenLastCalledWith(
    "Allow this conversation to read and act on all pages of https://private.test in the Work profile?",
  );
  expect(runBrowserAutomation.mock.calls).toEqual([
    [
      expect.objectContaining({
        projectId,
        sessionId,
        taskId: destination.threadId,
        operation: "authorizeBrowserPage",
        input: {
          url: browser.currentUrl,
          profileId: "Work",
          instanceId: browser.instanceId,
          pageApprovalToken: browser.pageApprovalToken,
        },
      }),
    ],
    [
      expect.objectContaining({
        projectId,
        sessionId,
        taskId: destination.threadId,
        operation: "captureAttachedPage",
        input: { pageRef: browser.pageRef, profileId: "Work", instanceId: browser.instanceId },
      }),
    ],
  ]);
  const text = await prepared.text();
  expect(text).not.toContain("account=");
  expect(JSON.parse(text)).toMatchObject({
    threadId: destination.threadId,
    target: target.target,
    attachmentId,
    evidenceDestination: {
      tabId: sessionId,
      profileId: "Work",
      pageRef: browser.pageRef,
      instanceId: browser.instanceId,
    },
  });

  await expect(prepareDroppedSurfaceAttachment(location, prepared)).rejects.toThrow("original");
  await expect(
    prepareDroppedSurfaceAttachment({ ...destination, projectId: "other" }, file),
  ).rejects.toThrow("original");
  browser.pageRef = "b".repeat(64);
  await expect(prepareDroppedSurfaceAttachment(destination, file)).rejects.toThrow(
    "page or account changed",
  );
  browser.pageRef = "a".repeat(64);

  confirm.mockImplementationOnce(async () => {
    useWorkspaceShellStore
      .getState()
      .upsertProjectSettings(projectId, (settings) => closeWorkspaceTool(settings, id));
    return true;
  });
  await expect(prepareDroppedSurfaceAttachment(destination, file)).rejects.toThrow("tool changed");
  expect(runBrowserAutomation).toHaveBeenCalledTimes(2);
});

it("uses the shared toolbar identity on the first drop into an already-open window", async () => {
  const id = addPrivateTool();
  const sessionId = `custom-${id}`;
  const destination = { ...location, threadId: ThreadId.make("already-open-thread") };
  const beforeFirstDrag = useWorkspaceShellStore.getState().projectSettingsByProjectId[projectId]!;
  const { storage, name } = useWorkspaceShellStore.persist.getOptions();
  expect(storage && name).toBeTruthy();
  const browser = {
    ...emptyBrowserState(projectId, sessionId),
    instanceId: "18716f00-784c-454b-be80-efca5573143c",
    profileId: "Work",
    currentUrl: "https://private.test/checklist",
    pageRef: "a".repeat(64),
    pageApprovalToken: "first-drag-review",
  };
  const runBrowserAutomation = vi.fn(async () => ({ attachmentId: null }));
  vi.stubGlobal("window", {
    desktopBridge: { getBrowserSessionState: async () => browser, runBrowserAutomation },
  });
  const target = projectToolAttachmentTarget(
    location,
    id,
    [],
    new Map([[sessionId, projectBrowserAttachmentTarget(browser)]]),
  )!;
  const sourceStorage = (await storage!.getItem(name!))!;
  const sourceSettings = useWorkspaceShellStore.getState().projectSettingsByProjectId;
  const file = projectToolSurfaceAttachmentFile(location, target);

  // The receiving renderer loaded its own session before the source wrote the identity.
  useWorkspaceShellStore.setState({
    projectSettingsByProjectId: { [projectId]: beforeFirstDrag },
  });
  useWorkspaceShellStore.getState().rememberThread(projectId, destination.threadId);
  await storage!.setItem(name!, sourceStorage);
  const localTool = () =>
    useWorkspaceShellStore
      .getState()
      .projectSettingsByProjectId[projectId]?.tools.find((tool) => tool.id === id);
  expect(localTool()?.attachmentInstanceId).toBeUndefined();

  confirm.mockReset().mockResolvedValueOnce(true);
  const prepared = (await prepareDroppedSurfaceAttachment(destination, file))!;
  expect(JSON.parse(await prepared.text())).toMatchObject({
    threadId: destination.threadId,
    target: target.target,
  });
  expect(localTool()?.attachmentInstanceId).toBe(target.target.instanceId);
  expect(useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId[projectId]).toBe(
    destination.threadId,
  );
  expect(runBrowserAutomation).toHaveBeenCalledTimes(2);

  confirm.mockImplementationOnce(async () => {
    // Reconfigure the source window during review without changing the receiver's store.
    await storage!.setItem(name!, {
      ...sourceStorage,
      state: {
        projectSettingsByProjectId: {
          ...sourceSettings,
          [projectId]: {
            ...sourceSettings[projectId]!,
            customEmbeds: beforeFirstDrag.customEmbeds.map((embed) => ({
              ...embed,
              partitionProfile: "Personal",
            })),
          },
        },
      },
    });
    return true;
  });
  await expect(prepareDroppedSurfaceAttachment(destination, file)).rejects.toThrow("tool changed");
  expect(runBrowserAutomation).toHaveBeenCalledTimes(2);
  expect(localTool()?.attachmentInstanceId).toBe(target.target.instanceId);
});

it.each([
  {
    tool: "custom",
    mode: "isolated",
    profile: "default",
    partition: `persist:tabs-browser:${projectId}:custom-private-tool`,
  },
  {
    tool: "custom",
    mode: "profile",
    profile: "Work",
    partition: "persist:tabs-browser:profile:Work",
  },
  {
    tool: "browser",
    mode: "profile",
    profile: "default",
    partition: "persist:tabs-browser:profile:default",
  },
  {
    tool: "browser",
    mode: "shared",
    profile: "default",
    partition: `persist:tabs-browser:${projectId}`,
  },
] as const)(
  "restores a bookmarked $tool toolbar page with $mode storage",
  async ({ tool, mode, profile, partition }) => {
    if (profile !== "default")
      appAtomRegistry.update(clientSettingsAtom, (settings) => ({
        ...settings,
        browserProfiles: [{ id: profile, label: profile, createdAt: 1 }],
      }));
    const id = tool === "custom" ? addPrivateTool() : "browser";
    const sessionId = tool === "custom" ? `custom-${id}` : id;
    useWorkspaceShellStore.getState().upsertProjectSettings(projectId, (settings) => ({
      ...settings,
      ...(tool === "browser"
        ? { browser: { ...settings.browser, partitionMode: mode, partitionProfile: profile } }
        : {
            customEmbeds: settings.customEmbeds.map((embed) =>
              embed.id === id
                ? { ...embed, partitionMode: mode, partitionProfile: profile }
                : embed,
            ),
          }),
    }));
    const url = "https://private.test/design/file-42";
    const state = {
      ...emptyBrowserState(projectId, sessionId),
      instanceId: "original-browser",
      profileId: profile,
      currentUrl: url,
      pageRef: "a".repeat(64),
    };
    const attachment = projectToolAttachmentTarget(
      location,
      id,
      [],
      new Map([[sessionId, projectBrowserAttachmentTarget(state)]]),
    )!;
    const file = projectToolSurfaceAttachmentFile(location, attachment);
    const attachmentId = "4953a60f-1f5c-49f1-a1dd-43f976e4bece";
    const reference = { ...JSON.parse(await file.text()), attachmentId };
    let live = emptyBrowserState(projectId, sessionId);
    const ensureBrowserSession = vi.fn(async (_input: { partition?: string }) => {
      live = { ...state, instanceId: "restored-browser", currentUrl: "about:blank" };
    });
    const runBrowserAutomation = vi.fn(async () => {
      if (ensureBrowserSession.mock.calls[0]?.[0].partition !== partition)
        throw new Error("The saved browser partition did not match.");
      const pageApprovalToken = "verified-page";
      live = { ...live, currentUrl: url, pageApprovalToken };
      return { url, pageApprovalToken };
    });
    vi.stubGlobal("window", {
      desktopBridge: {
        getBrowserSessionState: async () => live,
        ensureBrowserSession,
        runBrowserAutomation,
      },
    });
    await revealSurfaceReference(location, reference);
    expect(ensureBrowserSession).toHaveBeenCalledExactlyOnceWith({
      projectId,
      sessionId,
      partition,
      initialUrl: "",
    });
    expect(runBrowserAutomation).toHaveBeenCalledExactlyOnceWith({
      projectId,
      sessionId,
      taskId: location.threadId,
      source: "human",
      operation: "enterSavedAttachedPage",
      input: { attachmentId, profileId: profile },
    });
    expect(useWorkspaceShellStore.getState().session.activeToolIdByProjectId[projectId]).toBe(id);
    useWorkspaceShellStore.getState().upsertProjectSettings(projectId, (settings) => ({
      ...settings,
      ...(tool === "browser"
        ? {
            browser: {
              ...settings.browser,
              partitionMode: "profile" as const,
              partitionProfile: "Personal",
            },
          }
        : {
            customEmbeds: settings.customEmbeds.map((embed) =>
              embed.id === id
                ? { ...embed, partitionMode: "profile" as const, partitionProfile: "Personal" }
                : embed,
            ),
          }),
    }));
    await expect(revealSurfaceReference(location, reference)).rejects.toThrow("identity");
    expect(ensureBrowserSession).toHaveBeenCalledOnce();
    expect(runBrowserAutomation).toHaveBeenCalledOnce();
  },
);

const draftWindow = {
  selector: "window:editable",
  window: {
    id: "one",
    app: "Editor",
    title: "Old notes",
    pid: 42,
    frame: { x: 0, y: 0, width: 800, height: 600 },
  },
  mode: "agent",
  foreground: false,
} as const;
const inspectionWindow = {
  ...draftWindow,
  selector: "window:inspection",
  window: { ...draftWindow.window, id: "two", app: "Viewer", title: "New report" },
  readOnly: true,
} as const;

it.each([
  [draftWindow, inspectionWindow],
  [inspectionWindow, draftWindow],
] as const)(
  "replaces all unsent references to $selector without changing other files",
  async (first, next) => {
    const key = scopedComposerThreadId(location.environmentId, location.threadId);
    const other = { ...location, environmentId: EnvironmentId.make("other") };
    const otherKey = scopedComposerThreadId(other.environmentId, other.threadId);
    const sibling = { ...location, threadId: ThreadId.make("sibling") };
    const siblingKey = scopedComposerThreadId(sibling.environmentId, sibling.threadId);
    const store = useComposerDraftStore.getState();
    store.setPrompt(key, "Keep this draft");
    const original = nativeWindowAttachmentFile(location, first);
    addSurfaceFileToDraft(location, original);
    addSurfaceFileToDraft(other, nativeWindowAttachmentFile(other, first));
    addSurfaceFileToDraft(sibling, nativeWindowAttachmentFile(sibling, first));
    const otherDraft = useComposerDraftStore.getState().draftsByThreadId[otherKey];
    const siblingDraft = useComposerDraftStore.getState().draftsByThreadId[siblingKey];
    const [old] = useComposerDraftStore.getState().draftsByThreadId[key]!.files;
    // Simulate duplicate references from before replacement was supported, a
    // separately uploaded copy and an unrelated tool in the same composer.
    store.addFiles(key, [{ ...old!, id: "duplicate" }]);
    const upload = new File([original], original.name, { type: original.type });
    addSurfaceFileToDraft(location, upload);
    const tool = projectToolSurfaceAttachmentFile(
      location,
      projectToolAttachmentTarget(location, addPrivateTool(), [], undefined)!,
    );
    addSurfaceFileToDraft(location, tool);
    const differentProject = { ...location, projectId: "other-project" };
    const foreign = nativeWindowAttachmentFile(differentProject, first);
    addSurfaceFileToDraft(differentProject, foreign);
    const before = useComposerDraftStore.getState().draftsByThreadId[key]!;

    const replacement = nativeWindowAttachmentFile(location, next);
    addSurfaceFileToDraft(location, replacement);
    store.removeFile(key, old!.id);
    const drafts = useComposerDraftStore.getState().draftsByThreadId;
    expect(drafts[otherKey]).toBe(otherDraft);
    expect(drafts[siblingKey]).toBe(siblingDraft);
    expect(before.files.map((item) => item.file)).toEqual([
      original,
      original,
      upload,
      tool,
      foreign,
    ]);
    expect(drafts[key]?.prompt).toBe("Keep this draft");
    expect(drafts[key]?.files.map((item) => item.file)).toEqual([
      upload,
      tool,
      foreign,
      replacement,
    ]);
    const latest = drafts[key]!.files.at(-1)!;
    expect(latest.file).toBe(replacement);
    expect(latest.id).not.toBe(old!.id);
    expect(latest.name).toBe(replacement.name);
    expect(latest.name).not.toContain(first.window.title);
    const content = await latest.file.text();
    expect(content).not.toContain(first.window.title);
    expect(content).not.toContain(first.selector);
    expect(JSON.parse(content).target).toEqual({
      kind: "native-window",
      app: next.window.app,
      title: next.window.title,
      selector: next.selector,
      ...("readOnly" in next ? { readOnly: true } : {}),
    });
    expect(content.includes("Do not send input")).toBe("readOnly" in next);
  },
);

it("reserves a full draft's window slot only for the current native grant", async () => {
  const key = scopedComposerThreadId(location.environmentId, location.threadId);
  const store = useComposerDraftStore.getState();
  const original = nativeWindowAttachmentFile(location, draftWindow);
  const copy = new File([original], original.name, { type: original.type });
  const image = new File(["image"], "user.png", { type: "image/png" });
  store.addImage(key, {
    type: "image",
    id: "image",
    name: image.name,
    file: image,
    mimeType: image.type,
    sizeBytes: image.size,
    previewUrl: "blob:preview",
  });
  store.addFiles(
    key,
    Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 2 }, (_, i) => ({
      type: "file",
      id: `upload-${i}`,
      name: copy.name,
      mimeType: copy.type,
      sizeBytes: copy.size,
      file: copy,
    })),
  );
  addSurfaceFileToDraft(location, original);
  expect(canAttachNativeWindow(location)).toBe(true);
  expect(() => requireSurfaceAttachmentSlot(location)).toThrow("Remove an attachment");
  const tool = projectToolSurfaceAttachmentFile(
    location,
    projectToolAttachmentTarget(location, addPrivateTool(), [], undefined)!,
  );
  await expect(prepareDroppedSurfaceAttachment(location, tool, () => true, true)).rejects.toThrow(
    "Remove an attachment",
  );
  nativeComputer.mockResolvedValueOnce({ grant: draftWindow });
  const reviewed = await prepareDroppedSurfaceAttachment(location, copy, () => true, true);
  addSurfaceFileToDraft(location, reviewed!);
  const current = useComposerDraftStore.getState().draftsByThreadId[key]!;
  expect(current.files).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
  expect(current.images[0]!.file).toBe(image);
  expect(current.files.at(-1)!.file).toBe(reviewed);
  store.removeFile(key, current.files.at(-1)!.id);
  addSurfaceFileToDraft(location, copy);
  expect(canAttachNativeWindow(location)).toBe(false);
  expect(() => addSurfaceFileToDraft(location, original)).toThrow("Remove an attachment");
});

it("validates a cloned desktop drag and regenerates its metadata from the live grant", async () => {
  const original = nativeWindowAttachmentFile(location, {
    ...draftWindow,
    selector: inspectionWindow.selector,
  });
  const copy = new File([original], original.name, { type: original.type });
  nativeComputer.mockResolvedValueOnce({ grant: inspectionWindow });
  const reviewed = await prepareDroppedSurfaceAttachment(location, copy);
  expect(reviewed?.name).toMatch(/^Read only · New report/);
  expect(JSON.parse(await reviewed!.text()).target).toMatchObject({
    selector: inspectionWindow.selector,
    readOnly: true,
  });
  nativeComputer.mockResolvedValueOnce({ grant: draftWindow });
  await expect(prepareDroppedSurfaceAttachment(location, copy)).rejects.toThrow("expired");
  await expect(
    prepareDroppedSurfaceAttachment({ ...location, threadId: ThreadId.make("other") }, copy),
  ).rejects.toThrow("original");
});

it("cannot replace a newer attachment with a late keyboard selection", async () => {
  nativeComputer.mockResolvedValue({ grant: draftWindow });
  const ready = await selectedNativeWindowAttachmentFile(location, draftWindow.selector);
  const pending = selectedNativeWindowAttachmentFile(location, draftWindow.selector);
  const newer = nativeWindowAttachmentFile(location, inspectionWindow);
  addSurfaceFileToDraft(location, newer);
  await expect(pending).rejects.toThrow("attachment changed");
  expect(() => addSurfaceFileToDraft(location, ready)).toThrow("attachment changed");
  const key = scopedComposerThreadId(location.environmentId, location.threadId);
  expect(useComposerDraftStore.getState().draftsByThreadId[key]?.files[0]?.file).toBe(newer);
});

it("uses the live native grant for the keyboard attachment and reveals it only in the original thread", async () => {
  const selector = "window:current";
  nativeComputer.mockResolvedValue({
    grant: { selector, window: { app: "QA", title: "Report", pid: 42 } },
  });
  await expect(selectedNativeWindowAttachmentFile(location, "window:expired")).rejects.toThrow(
    "expired",
  );
  const file = await selectedNativeWindowAttachmentFile(location, selector);
  const ref = JSON.parse(await file.text());
  expect(ref.target).toMatchObject({ kind: "native-window", selector });
  expect(ref.target).not.toHaveProperty("readOnly");
  expect(ref.instructions).toMatch(
    /computer_read_text.*selectionOnly=true.*Stop if unavailable.*Otherwise start with computer_snapshot/,
  );
  nativeComputer.mockClear();
  await revealSurfaceReference(location, ref);
  expect(nativeComputer).toHaveBeenCalledWith({
    op: "reveal",
    threadId: location.threadId,
    selector,
  });
  expect(() =>
    revealSurfaceReference({ ...location, threadId: ThreadId.make("another") }, ref),
  ).toThrow("original");
  expect(nativeComputer).toHaveBeenCalledTimes(1);
});

it("preserves read-only access and selection guidance on a reused window attachment", async () => {
  const selector = "window:read-only";
  nativeComputer.mockResolvedValue({
    grant: {
      selector,
      readOnly: true,
      foreground: false,
      mode: "agent",
      window: { app: "QA", title: "Report", pid: 42 },
    },
  });
  const file = await selectedNativeWindowAttachmentFile(location, selector);
  const ref = JSON.parse(await file.text());
  expect(file.name).toMatch(/^Read only · Report/);
  expect(ref.target).toEqual({
    kind: "native-window",
    app: "QA",
    title: "Report",
    selector,
    readOnly: true,
  });
  expect(ref.instructions).toMatch(/read-only.*do not send input/i);
  expect(ref.instructions).toMatch(/computer_read_text.*selectionOnly=true.*Stop if unavailable/);
  expect(nativeComputer).toHaveBeenLastCalledWith({ op: "status", threadId: location.threadId });
});

it("keeps the identifying suffix of a long window title without embedding control characters", async () => {
  const selector = "window:reviewed";
  nativeComputer.mockResolvedValue({
    grant: {
      selector,
      window: { app: "QA\u202e", title: "Draft\n" + "🍎".repeat(800) + " — résumé.pdf", pid: 42 },
    },
  });
  const file = await selectedNativeWindowAttachmentFile(location, selector);
  const { target } = JSON.parse(await file.text());
  expect(target).toMatchObject({
    app: "QA",
    title: expect.stringMatching(/^Draft .*….*résumé\.pdf$/u),
    selector,
  });
  expect(target.title.length).toBeLessThanOrEqual(256);
  expect(target.title).not.toMatch(/[\p{Cs}\p{Bidi_Control}\p{Cc}]/u);
  expect(file.name).not.toMatch(/[\p{Cs}\p{Bidi_Control}\p{Cc}]/u);
});

it("offers to reattach only when the original native window is gone", async () => {
  const reference = {
    ...location,
    version: 1,
    target: { kind: "native-window", selector: "window:original" },
  };
  for (const code of ["window_stale", "window_not_found", "app_not_found"]) {
    nativeComputer.mockRejectedValueOnce(Object.assign(new Error("Gone"), { code }));
    await expect(revealSurfaceReference(location, reference)).rejects.toBeInstanceOf(
      NativeWindowUnavailableError,
    );
  }
  for (const code of [
    "disabled",
    "permission_denied",
    "focus_changed",
    "settings_unavailable",
    undefined,
  ]) {
    const reason = Object.assign(new Error("Unable to reveal the window"), { code });
    nativeComputer.mockRejectedValueOnce(reason);
    await expect(revealSurfaceReference(location, reference)).rejects.toBe(reason);
  }
});
