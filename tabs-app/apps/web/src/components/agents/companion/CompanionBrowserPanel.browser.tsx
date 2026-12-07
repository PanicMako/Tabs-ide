import "../../../index.css";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  EnvironmentId,
  ProjectId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  RunId,
  ThreadId,
  type DesktopBrowserAutomationInput,
  type DesktopBrowserSessionState,
  type DeviceComparisonInput,
  type DeviceComparisonReport,
  type DeviceComparisonStatus,
} from "@tabs/contracts";
import { GlobalConfirmDialog } from "../../GlobalConfirmDialog";
import { useComposerDraftStore } from "~/composerDraftStore";
import { scopedComposerThreadId } from "~/state/composerDrafts";
import {
  setPrimaryEnvironmentIdForTesting,
  getPrimaryEnvironmentId,
} from "~/connection/environmentApiRegistry";
import { RightPanelTabs } from "../../RightPanelTabs";
import { BrowserWorkflowPendingRelease } from "../../chat/BrowserWorkflowPendingRelease";
import { MessagesTimeline } from "../../chat/MessagesTimeline";
import { DeviceComparisonDraftLink } from "../../device/DeviceComparisonDraftLink";
import { DeviceComparisonResultPanel } from "../../device/DeviceComparisonPanel";
import { openDeviceComparisonRequest, openDeviceComparisonResult } from "~/device/comparisonResult";
import { deriveTimelineEntries, deriveWorkLogEntries } from "~/session-logic";
import {
  BROWSER_SELECTION_REVIEW_EVENT,
  type BrowserSelectionReviewTarget,
} from "~/lib/browserSelectionDrag";
import { activitiesFromTurnItems } from "~/state/turnItemActivities";
import { useCompanionSurfaceStore } from "~/stores/companionSurfaceStore";
import { AppAtomRegistryProvider } from "~/state/atomRegistry";
import { hydrateClientSettings, updateClientSettings } from "~/state/settings";
import { useRightPanelStore } from "~/stores/rightPanelStore";
import { useWorkspaceShellStore } from "~/workspaceShellStore";
import { emptyBrowserState } from "./browserSession";
const comparison = vi.hoisted(() =>
  vi.fn<(input: DeviceComparisonInput) => Promise<DeviceComparisonStatus>>(),
);
const mockAssets = vi.hoisted(() => ({
  createUrl: vi.fn(),
  primary: "test-env",
}));
const getWorkflowResult = vi.hoisted(() => vi.fn());
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/connection/environmentApiRegistry")>();
  const api = { assets: { createUrl: mockAssets.createUrl } };
  return {
    ...actual,
    environmentApi: async () => ({ device: { comparison }, preview: { getWorkflowResult } }),
    connectedEnvironmentApi: (id: string) => (id === mockAssets.primary ? api : null),
  };
});
vi.mock("~/hooks/useActiveProjectTarget", () => ({
  useActiveProjectTarget: () => ({
    projectId: "project",
    projectName: "Project",
    environmentId: testEnvironment,
    cwd: "/workspace",
  }),
}));
vi.mock("~/state/workspaceShell", () => ({
  useProjectWorkspaceSettings: () => null,
  useWorkspaceActiveProjectId: () => "project",
  workspaceShellActions: { rememberThread: () => undefined },
}));
vi.mock("./CompanionFilesPanel", () => ({ CompanionFilesPanel: () => null }));
vi.mock("./CompanionDiffPanel", () => ({ CompanionDiffPanel: () => null }));
vi.mock("./CompanionTerminalPanel", () => ({ CompanionTerminalPanel: () => null }));
vi.mock("./CompanionPRPanel", () => ({ CompanionPRPanel: () => null }));
vi.mock("~/components/NativePreviewAutomationHost", () => ({
  isNativeBrowserRecordingActive: () => false,
  startNativeBrowserRecording: vi.fn(),
  stopNativeBrowserRecording: vi.fn(),
}));
const testEnvironment = EnvironmentId.make("test-env");
const scope = "test-env:project";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=";
const originalBridge = window.desktopBridge;
const originalWorkspace = useCompanionSurfaceStore.getState().workspaces;
const originalSettingsStorage = localStorage.getItem("tabs:client-settings:v1");
const originalPanel = useRightPanelStore.getState();
let sessionId: string;
let bridge: ReturnType<typeof mockBridge>;
function mockBridge() {
  return {
    onBrowserSessionState: vi.fn((_listener: (state: DesktopBrowserSessionState) => void) =>
      vi.fn(),
    ),
    getBrowserHostState: vi.fn(async () => ({ available: true })),
    ensureBrowserSession: vi.fn(async () => {}),
    getBrowserSessionState: vi.fn(
      async (): Promise<DesktopBrowserSessionState> => ({
        ...emptyBrowserState("project", sessionId),
        currentUrl: "https://example.test/preserved",
        pageTitle: "Preserved page",
        canGoBack: true,
      }),
    ),
    runBrowserAutomation: vi.fn<(input: DesktopBrowserAutomationInput) => Promise<unknown>>(
      async () => ({ grantId: "selected-transfer" }),
    ),
    navigateBrowserSession: vi.fn(async () => {}),
    activateBrowserSession: vi.fn(async () => {}),
    hideBrowserSession: vi.fn(async () => {}),
    setBrowserBounds: vi.fn(async () => {}),
    setBrowserZoomFactor: vi.fn(async () => {}),
    setBrowserAudioMuted: vi.fn(async () => {}),
  };
}
beforeEach(() => {
  comparison.mockReset().mockResolvedValue({});
  getWorkflowResult.mockReset().mockResolvedValue({});
  useCompanionSurfaceStore.setState({ workspaces: {} });
  const id = useCompanionSurfaceStore
    .getState()
    .open(scope, "browser", { url: "https://example.test/preserved" });
  sessionId = `agents-surface-${id}`;
  useRightPanelStore.setState({ activeTab: "browser", choosingSurface: false, maximized: false });
  bridge = mockBridge();
  window.desktopBridge = bridge as unknown as NonNullable<Window["desktopBridge"]>;
});
afterEach(() => {
  if (originalSettingsStorage === null) localStorage.removeItem("tabs:client-settings:v1");
  else localStorage.setItem("tabs:client-settings:v1", originalSettingsStorage);
  hydrateClientSettings(true);
  if (originalBridge) window.desktopBridge = originalBridge;
  else delete window.desktopBridge;
  useCompanionSurfaceStore.setState({ workspaces: originalWorkspace });
  useRightPanelStore.setState(originalPanel);
});
function Harness({ visible = true }: { visible?: boolean }) {
  return (
    <AppAtomRegistryProvider>
      <div style={{ width: 560, height: 500 }}>
        <RightPanelTabs mode="sidebar" visible={visible} onClose={() => {}} />
      </div>
    </AppAtomRegistryProvider>
  );
}

it("does not recreate a companion session from a deleted browser profile", async () => {
  updateClientSettings((settings) => ({
    ...settings,
    browserProfiles: settings.browserProfiles.filter(({ id }) => id !== "work"),
  }));
  const storedUrl = "https://example.test/private-work";
  useCompanionSurfaceStore.getState().open(scope, "browser", { url: storedUrl, profileId: "work" });
  const view = await render(<Harness />);
  try {
    await expect
      .element(page.getByText("The original browser profile is no longer available."))
      .toBeVisible();
    expect(bridge.ensureBrowserSession).not.toHaveBeenCalled();
    expect(bridge.navigateBrowserSession).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it.each([false, true])(
  "sends the exact pending submission attempt (lost answer reply: %s)",
  async (lostReply) => {
    const threadId = ThreadId.make("submission-thread");
    const workflowId = "a".repeat(64);
    const pendingAttemptId = "pending-submit-attempt";
    const input = { threadId, workflowId, stage: "uploaded" };
    const recorded = {
      stage: "uploaded",
      resolution: {
        kind: "confirmNotSent",
        action: "submit",
        attemptId: pendingAttemptId,
        at: "2026-12-02T00:00:00.000Z",
      },
    };
    getWorkflowResult.mockResolvedValueOnce({
      stage: "uploaded",
      pendingAction: "submit",
      pendingAttemptId,
    });
    if (lostReply) getWorkflowResult.mockRejectedValueOnce(new Error("Connection dropped"));
    getWorkflowResult.mockResolvedValueOnce(recorded);
    const view = await render(
      <BrowserWorkflowPendingRelease
        environmentId={testEnvironment}
        threadId={threadId}
        result={{ workflowId, stage: "uploaded", pendingAction: "submit", pendingAttemptId }}
      />,
    );
    try {
      await page.getByRole("button", { name: "It didn't send" }).click();
      await expect
        .element(page.getByRole("status"))
        .toHaveTextContent("You confirmed it did not send");
      expect(getWorkflowResult.mock.calls).toEqual([
        [input],
        [{ ...input, pendingAttemptId, resolvePending: "confirmNotSent" }],
        ...(lostReply ? [[input]] : []),
      ]);
      expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  },
);

it.each([false, true])(
  "recovers the pending retry when chat only has the first attempt (lost answer reply: %s)",
  async (lostReply) => {
    const threadId = ThreadId.make("submission-thread");
    const workflowId = "a".repeat(64);
    const input = { threadId, workflowId, stage: "uploaded" as const };
    const pendingAttemptId = "retry-submit-attempt";
    getWorkflowResult.mockResolvedValueOnce({
      stage: "uploaded",
      pendingAction: "submit",
      pendingAttemptId,
    });
    if (lostReply) getWorkflowResult.mockRejectedValueOnce(new Error("Connection dropped"));
    getWorkflowResult.mockResolvedValueOnce({
      stage: "submitted",
      resolution: { kind: "confirmSent", action: "submit", attemptId: pendingAttemptId },
    });
    const view = await render(
      <BrowserWorkflowPendingRelease
        environmentId={testEnvironment}
        threadId={threadId}
        result={{
          workflowId,
          stage: "uploaded",
          pendingAction: "submit",
          pendingAttemptId: "first-attempt",
        }}
      />,
    );
    try {
      await expect
        .element(page.getByRole("status"))
        .toHaveTextContent("A newer Submit attempt is pending");
      const confirm = page.getByRole("button", { name: "It sent", exact: true });
      await expect.element(confirm).toBeEnabled();
      await confirm.click();
      await expect.element(page.getByRole("status")).toHaveTextContent("You confirmed it sent");
      expect(getWorkflowResult.mock.calls).toEqual([
        [input],
        [{ ...input, pendingAttemptId, resolvePending: "confirmSent" }],
        ...(lostReply ? [[input]] : []),
      ]);
      expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  },
);

it("keeps an earlier Upload card read-only when a later Submit is pending", async () => {
  const threadId = ThreadId.make("submission-thread");
  const workflowId = "a".repeat(64);
  getWorkflowResult.mockResolvedValueOnce({
    stage: "uploaded",
    pendingAction: "submit",
    pendingAttemptId: "current-submit-attempt",
  });
  const view = await render(
    <BrowserWorkflowPendingRelease
      environmentId={testEnvironment}
      threadId={threadId}
      result={{
        workflowId,
        stage: "ready_to_upload",
        pendingAction: "upload",
        pendingAttemptId: "first-upload",
      }}
    />,
  );
  try {
    await expect.element(page.getByRole("status")).toHaveTextContent("A newer attempt is pending");
    await expect
      .element(page.getByRole("button", { name: "It sent", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "It didn't send", exact: true }))
      .not.toBeInTheDocument();
    expect(getWorkflowResult).toHaveBeenCalledExactlyOnceWith({
      threadId,
      workflowId,
      stage: "ready_to_upload",
    });
    expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it.each([
  ["pending-submit-attempt", "You confirmed it sent"],
  ["different-submit-attempt", "Another attempt was resolved"],
])("reads the saved answer for %s on remount", async (attemptId, label) => {
  const threadId = ThreadId.make("submission-thread");
  const workflowId = "a".repeat(64);
  const pendingAttemptId = "pending-submit-attempt";
  getWorkflowResult.mockResolvedValue({
    stage: "submitted",
    resolution: {
      kind: "confirmSent",
      action: "submit",
      attemptId,
      at: "2026-12-02T00:00:00.000Z",
    },
  });
  const view = await render(
    <BrowserWorkflowPendingRelease
      environmentId={testEnvironment}
      threadId={threadId}
      result={{ workflowId, stage: "uploaded", pendingAction: "submit", pendingAttemptId }}
    />,
  );
  try {
    await expect.element(page.getByRole("status")).toHaveTextContent(label);
    await expect.element(page.getByRole("button", { name: "It sent" })).not.toBeInTheDocument();
    expect(getWorkflowResult).toHaveBeenCalledExactlyOnceWith({
      threadId,
      workflowId,
      stage: "uploaded",
    });
    expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("opens device review from chat without approving it, on the original source host", async () => {
  const threadId = ThreadId.make("comparison-approval-thread");
  const threadScope = `${testEnvironment}:${threadId}`;
  const runId = "f49d91d0-b366-4521-a267-a90fa439732c";
  const source = {
    hostId: "mac-host",
    deviceId: "same-id",
    platform: "ios" as const,
    name: "iPhone",
    appId: "com.apple.mobilesafari",
  };
  const target = {
    ...source,
    hostId: "pixel-host",
    platform: "android" as const,
    name: "Pixel",
    appId: "com.android.chrome",
  };
  const surfaces = useCompanionSurfaceStore.getState();
  const sourceTab = surfaces.open(threadScope, "device", source);
  const targetTab = surfaces.open(threadScope, "device", target);
  const run: DeviceComparisonReport = {
    runId,
    source,
    target,
    phase: "awaiting_approval",
    agentRecording: { manual: false },
    busy: false,
    playing: false,
    completedSteps: 0,
    canResume: false,
    uncertainTap: false,
    steps: [],
  };
  comparison.mockResolvedValue({ run });
  const createdAt = "2026-11-25T01:02:00.000Z";
  const items = [1, 2].map((ordinal) => ({
    id: `approval-${ordinal}`,
    ordinal,
    type: "dynamic_tool",
    status: "completed",
    toolName: "t3-code.device_record_comparison",
    updatedAt: createdAt,
    outputOmitted: true,
    output: { deviceComparisonRequest: { runId } },
  }));
  const entries = deriveTimelineEntries(
    [],
    [],
    deriveWorkLogEntries(activitiesFromTurnItems(items), undefined),
  );
  await render(
    <MessagesTimeline
      hasMessages
      isWorking={false}
      activeTurnInProgress={false}
      activeTurnStartedAt={null}
      scrollContainer={null}
      timelineEntries={entries}
      completionDividerBeforeEntryId={null}
      completionSummary={null}
      turnDiffSummaryByAssistantMessageId={new Map()}
      nowIso={createdAt}
      expandedWorkGroups={{}}
      onToggleWorkGroup={() => {}}
      onOpenTurnDiff={() => {}}
      onOpenDeviceComparisonRequest={(request) =>
        openDeviceComparisonRequest(testEnvironment, threadId, request, () => true)
      }
      revertTurnCountByUserMessageId={new Map()}
      onRevertUserMessage={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      latestTaskDescription={null}
    />,
  );
  const review = page.getByRole("button", { name: "Review device access" });
  expect(review.elements()).toHaveLength(1);
  expect(useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId).toBe(targetTab);
  await review.click();
  await expect
    .poll(() => useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId)
    .toBe(sourceTab);
  expect(useRightPanelStore.getState().activeTab).toBe("device");
  expect(comparison.mock.calls).toEqual([[{ action: "status", runId, threadId }]]);

  comparison.mockResolvedValue({ run: { ...run, phase: "recording" } });
  await expect(
    openDeviceComparisonRequest(testEnvironment, threadId, { runId }, () => true),
  ).rejects.toThrow("no longer awaiting approval");

  const appRequest = {
    approvalId: crypto.randomUUID(),
    hostId: target.hostId,
    deviceId: target.deviceId,
  };
  comparison.mockResolvedValue({
    pendingAppApproval: { id: appRequest.approvalId, appId: target.appId },
  });
  await openDeviceComparisonRequest(testEnvironment, threadId, appRequest, () => true);
  expect(useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId).toBe(targetTab);
  expect(comparison).toHaveBeenLastCalledWith({
    action: "status",
    threadId,
    device: { hostId: target.hostId, deviceId: target.deviceId },
  });
  comparison.mockResolvedValue({});
  await expect(
    openDeviceComparisonRequest(testEnvironment, threadId, appRequest, () => true),
  ).rejects.toThrow("no longer awaiting review");
});

it.each(["verified", "pending"] as const)(
  "opens the exact comparison outcomes and %s draft from the chat work log",
  async (draftStatus) => {
    const threadId = ThreadId.make("comparison-result-thread");
    const threadScope = `${testEnvironment}:${threadId}`;
    const reference = { runId: "f49d91d0-b366-4521-a267-a90fa439732c", step: 2 };
    const newer = { runId: "efd80977-eaaf-4974-9476-1c8622769579", step: 2 };
    const matched = { runId: "f742526f-382d-44af-8795-4b8485f28f31" };
    const createdAt = "2026-11-25T01:02:00.000Z";
    const draftUrl = "https://quality.test/work/checkout";
    const surfaces = useCompanionSurfaceStore.getState();
    const work = surfaces.open(threadScope, "browser", { profileId: "work" });
    const personal = surfaces.open(threadScope, "browser", { profileId: "personal" });
    const workTabId = `agents-surface-${work}`;
    const workState = {
      ...emptyBrowserState("project", workTabId),
      assignedTaskId: threadId,
      instanceId: "restored-work-tab",
      profileId: "work",
      currentUrl: draftUrl,
      pageApprovalToken: "verified-draft",
    };
    let draftAvailable = false;
    bridge.runBrowserAutomation.mockImplementation(async ({ operation }) => {
      if (operation === "findDeviceComparisonDraft")
        return draftAvailable
          ? {
              tabId: workTabId,
              profileId: "work",
              ...(draftStatus === "pending" && { pending: true }),
            }
          : null;
      if (operation === "enterDeviceComparisonDraft")
        return { url: draftUrl, pageApprovalToken: workState.pageApprovalToken };
    });
    const run = {
      runId: reference.runId,
      phase: "completed" as const,
      source: {
        hostId: "mac-host",
        deviceId: "phone",
        name: "iPhone",
        appId: "com.apple.mobilesafari",
        platform: "ios" as const,
      },
      target: {
        hostId: "pixel-host",
        deviceId: "phone",
        name: "Pixel",
        appId: "com.android.chrome",
        platform: "android" as const,
      },
      savedAt: createdAt,
      busy: false,
      playing: false,
      completedSteps: 2,
      canResume: false,
      uncertainTap: false,
      steps: [{ label: "Checkout" }, { label: "Review" }],
      availableEvidence: { source: true, target: true },
      firstDifference: {
        step: 2,
        kind: "total" as const,
        reason: "The totals differ.",
        sourceTotal: "$20.00",
        targetTotal: "$22.00",
      },
    };
    const {
      firstDifference: _difference,
      availableEvidence: _evidence,
      ...comparisonSummary
    } = run;
    const completed = {
      ...comparisonSummary,
      ...matched,
      phase: "completed" as const,
      completedSteps: run.steps.length,
    };
    comparison.mockImplementation(async (input) => {
      if (input.action === "evidence" && input.runId === reference.runId)
        return { run, evidence: { sourcePng: png, targetPng: png } };
      if (input.action === "status" && input.runId === reference.runId) return { run };
      if (input.action === "status" && input.runId === matched.runId) return { run: completed };
      return { run: { ...run, ...newer } };
    });
    const items = [1, 2].map((ordinal) => ({
      id: `status-${ordinal}`,
      ordinal,
      type: "dynamic_tool",
      status: "completed",
      toolName: "t3-code.device_comparison_status",
      updatedAt: createdAt,
      outputOmitted: true,
      output: { deviceDifference: reference },
    }));
    items.push({
      ...items[0]!,
      id: "unprojected-result",
      ordinal: 3,
      outputOmitted: false,
      output: { deviceDifference: { ...newer, step: 3 } },
    });
    const entries = deriveTimelineEntries(
      [],
      [],
      deriveWorkLogEntries(
        activitiesFromTurnItems([
          ...items,
          {
            ...items[0]!,
            id: "corrected-result",
            ordinal: 4,
            output: { deviceDifference: reference, deviceCompletion: { runId: reference.runId } },
          },
          { ...items[0]!, id: "matched-result", ordinal: 5, output: { deviceCompletion: matched } },
        ]),
        undefined,
      ),
    );
    const previousEnvironment = getPrimaryEnvironmentId();
    setPrimaryEnvironmentIdForTesting(testEnvironment);
    const view = await render(
      <>
        <MessagesTimeline
          hasMessages
          isWorking={false}
          activeTurnInProgress={false}
          activeTurnStartedAt={null}
          scrollContainer={null}
          timelineEntries={entries}
          completionDividerBeforeEntryId={null}
          completionSummary={null}
          turnDiffSummaryByAssistantMessageId={new Map()}
          nowIso={createdAt}
          expandedWorkGroups={{}}
          onToggleWorkGroup={() => {}}
          onOpenTurnDiff={() => {}}
          onOpenDeviceComparison={(result) =>
            openDeviceComparisonResult(testEnvironment, threadId, result)
          }
          revertTurnCountByUserMessageId={new Map()}
          onRevertUserMessage={() => {}}
          isRevertingCheckpoint={false}
          onImageExpand={() => {}}
          markdownCwd={undefined}
          resolvedTheme="light"
          timestampFormat="locale"
          workspaceRoot={undefined}
          latestTaskDescription={null}
        />
        <RightPanelTabs
          mode="sidebar"
          environmentId={testEnvironment}
          threadId={threadId}
          onClose={() => {}}
        />
      </>,
    );
    try {
      const openResult = page.getByRole("button", { name: "Open first difference · Step 2" });
      expect(openResult.elements()).toHaveLength(1);
      expect(
        page.getByRole("button", { name: "Open first difference · Step 3" }).elements(),
      ).toHaveLength(0);
      (openResult.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
      const evidence = page.getByRole("region", { name: "First difference", exact: true });
      await expect.element(evidence.getByText("First difference · Step 2 · Review")).toBeVisible();
      await expect
        .element(evidence.getByRole("img", { name: "Pixel at the first difference" }))
        .toBeVisible();
      await expect.element(evidence.getByText("com.android.chrome")).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Open live Pixel" }))
        .not.toBeInTheDocument();
      expect(comparison.mock.calls).toEqual([
        [{ action: "evidence", threadId, runId: reference.runId }],
      ]);
      const tabs = () =>
        useCompanionSurfaceStore
          .getState()
          .workspaces[threadScope]?.tabs.filter((tab) => tab.deviceComparisonResult);
      expect(tabs()).toMatchObject([{ deviceComparisonResult: reference }]);
      expect(tabs()?.[0]).not.toHaveProperty("deviceId");
      await openResult.click();
      expect(tabs()).toHaveLength(1);
      openDeviceComparisonResult(testEnvironment, threadId, { ...newer, step: 3 });
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent("This first difference is no longer available");
      await expect
        .element(page.getByRole("img", { name: "Pixel at the first difference" }))
        .not.toBeInTheDocument();

      await openResult.click();
      await expect.element(evidence.getByText("First difference · Step 2 · Review")).toBeVisible();
      const openDraft = page.getByRole("button", {
        name: "Open draft",
      });
      await vi.waitFor(() =>
        expect(bridge.runBrowserAutomation).toHaveBeenCalledWith({
          projectId: "project",
          taskId: threadId,
          source: "human",
          operation: "findDeviceComparisonDraft",
          input: reference,
        }),
      );
      await expect.element(openDraft).not.toBeInTheDocument();
      draftAvailable = true;
      const notify = bridge.onBrowserSessionState.mock.lastCall?.[0];
      expect(notify).toBeDefined();
      notify?.(workState);
      await expect.element(openDraft).toBeVisible();
      bridge.getBrowserSessionState
        .mockResolvedValueOnce(emptyBrowserState("project", workTabId))
        .mockResolvedValue(workState);
      await openDraft.click();
      await vi.waitFor(() =>
        expect(bridge.runBrowserAutomation).toHaveBeenCalledWith({
          projectId: "project",
          taskId: threadId,
          sessionId: workTabId,
          source: "human",
          operation: "enterDeviceComparisonDraft",
          input: { ...reference, profileId: "work" },
        }),
      );
      expect(bridge.ensureBrowserSession).toHaveBeenCalledWith({
        projectId: "project",
        sessionId: workTabId,
        profileId: "work",
        initialUrl: "",
      });
      await expect
        .poll(() => useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId)
        .toBe(work);
      expect(
        useCompanionSurfaceStore
          .getState()
          .workspaces[threadScope]?.tabs.find((tab) => tab.id === work)?.url,
      ).toBe(draftUrl);
      expect(
        useCompanionSurfaceStore
          .getState()
          .workspaces[threadScope]?.tabs.find((tab) => tab.id === personal)?.url,
      ).toBeUndefined();
      const summaries = page.getByRole("button", { name: "Open comparison result" });
      expect(summaries.elements()).toHaveLength(2);
      await summaries.first().click();
      const summary = page.getByRole("region", { name: "Device comparison", exact: true });
      await expect.element(summary.getByText("2 of 2 steps completed.")).toBeVisible();
      await expect
        .element(summary.getByRole("listitem").filter({ hasText: "Pixel" }))
        .toBeVisible();
      expect(comparison.mock.calls.at(-1)).toEqual([
        { action: "status", threadId, runId: reference.runId },
      ]);
      await summary.getByRole("button", { name: "Open first difference · Step 2" }).click();
      await expect
        .element(evidence.getByRole("img", { name: "Pixel at the first difference" }))
        .toBeVisible();
      expect(comparison.mock.calls.at(-1)).toEqual([
        { action: "evidence", threadId, runId: reference.runId },
      ]);

      await summaries.last().click();
      await expect
        .element(page.getByText("No difference found in the recorded steps."))
        .toBeVisible();
      await expect.element(page.getByText("2 of 2 steps completed.")).toBeVisible();
      await expect.element(page.getByRole("listitem").filter({ hasText: "Pixel" })).toBeVisible();
      await expect.element(openDraft).not.toBeInTheDocument();
      expect(comparison.mock.calls.at(-1)).toEqual([
        { action: "status", threadId, runId: matched.runId },
      ]);
    } finally {
      await view.unmount();
      setPrimaryEnvironmentIdForTesting(previousEnvironment);
    }
  },
);

it("opens a verified evidence draft directly from the snapshot in chat", async () => {
  const threadId = ThreadId.make("snapshot-result-thread");
  const scope = `${testEnvironment}:${threadId}`;
  const reference = { runId: "f49d91d0-b366-4521-a267-a90fa439732c", step: 2 };
  const createdAt = "2026-11-25T01:02:00.000Z";
  const url = "https://quality.test/work/verified-checkout";
  const surfaces = useCompanionSurfaceStore.getState();
  const work = surfaces.open(scope, "browser", { profileId: "work" });
  const personal = surfaces.open(scope, "browser", { profileId: "personal" });
  const sessionId = `agents-surface-${work}`;
  bridge.getBrowserSessionState.mockResolvedValue({
    ...emptyBrowserState("project", sessionId),
    instanceId: "original-work",
    profileId: "work",
    currentUrl: url,
    pageApprovalToken: "verified-draft",
  });
  bridge.runBrowserAutomation.mockImplementation(async ({ operation }) =>
    operation === "findDeviceComparisonDraft"
      ? { tabId: sessionId, profileId: "work" }
      : { url, pageApprovalToken: "verified-draft" },
  );
  const items = [1, 2].map((ordinal) => ({
    id: `snapshot-${ordinal}`,
    ordinal,
    type: "dynamic_tool",
    status: "completed",
    toolName: "t3-code.preview_snapshot",
    updatedAt: createdAt,
    outputOmitted: true,
    output: { verifiedEvidenceDraft: reference },
  }));
  const entries = deriveTimelineEntries(
    [],
    [],
    deriveWorkLogEntries(activitiesFromTurnItems(items), undefined),
  );
  const previousEnvironment = getPrimaryEnvironmentId();
  setPrimaryEnvironmentIdForTesting(testEnvironment);
  const view = await render(
    <MessagesTimeline
      hasMessages
      isWorking={false}
      activeTurnInProgress={false}
      activeTurnStartedAt={null}
      scrollContainer={null}
      timelineEntries={entries}
      completionDividerBeforeEntryId={null}
      completionSummary={null}
      turnDiffSummaryByAssistantMessageId={new Map()}
      nowIso={createdAt}
      expandedWorkGroups={{}}
      onToggleWorkGroup={() => {}}
      onOpenTurnDiff={() => {}}
      onOpenDeviceComparison={() => {}}
      revertTurnCountByUserMessageId={new Map()}
      onRevertUserMessage={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      latestTaskDescription={null}
      projectId="project"
      threadId={threadId}
      environmentId={testEnvironment}
    />,
  );
  try {
    const open = page.getByRole("button", { name: "Open draft" });
    await expect.element(open).toBeVisible();
    expect(open.elements()).toHaveLength(1);
    await open.click();
    await expect
      .poll(() => useCompanionSurfaceStore.getState().workspaces[scope]?.activeId)
      .toBe(work);
    expect(bridge.runBrowserAutomation).toHaveBeenCalledWith({
      source: "human",
      operation: "enterDeviceComparisonDraft",
      projectId: "project",
      taskId: threadId,
      sessionId,
      input: { ...reference, profileId: "work" },
    });
    expect(
      useCompanionSurfaceStore.getState().workspaces[scope]?.tabs.find((tab) => tab.id === personal)
        ?.url,
    ).toBeUndefined();
  } finally {
    await view.unmount();
    setPrimaryEnvironmentIdForTesting(previousEnvironment);
  }
});

it("restores the exact Work toolbar draft and refreshes its verified status", async () => {
  const projectId = ProjectId.make("project");
  const threadId = ThreadId.make("toolbar-draft-thread");
  const toolId = "qa-toolbar";
  const tabId = "custom-qa-checkout";
  const reference = { runId: RunId.make("f49d91d0-b366-4521-a267-a90fa439732c"), step: 2 };
  const url = "https://quality.test/work/verified-checkout";
  const oldWorkspace = useWorkspaceShellStore.getState();
  oldWorkspace.openProject(projectId);
  oldWorkspace.setActiveTool(projectId, "agents");
  oldWorkspace.upsertProjectSettings(projectId, (settings) => ({
    ...settings,
    tools: [
      ...settings.tools,
      {
        id: toolId,
        kind: "custom_embed",
        customEmbedId: "qa-checkout",
        label: "QA",
        visible: true,
      },
    ],
    customEmbeds: [
      {
        id: "qa-checkout",
        label: "QA",
        url: "https://quality.test",
        partitionMode: "profile",
        partitionProfile: "work",
        resumeLastVisitedPage: true,
      },
    ],
  }));
  const restored = {
    ...emptyBrowserState(projectId, tabId),
    instanceId: "restored-work-guest",
    profileId: "work",
  };
  bridge.getBrowserSessionState
    .mockResolvedValueOnce(emptyBrowserState(projectId, tabId))
    .mockResolvedValue(restored);
  let verified = false;
  bridge.runBrowserAutomation.mockImplementation(async ({ operation, input }) => {
    if (operation === "findDeviceComparisonDraft") {
      if ((input as { runId: string }).runId !== reference.runId) return null;
      return { tabId, profileId: "work", ...(verified ? {} : { pending: true }) };
    }
    if (operation === "enterDeviceComparisonDraft") {
      verified = true;
      const pageApprovalToken = "verified-draft";
      bridge.getBrowserSessionState.mockResolvedValue({
        ...restored,
        currentUrl: url,
        pageApprovalToken,
      });
      return { url, pageApprovalToken };
    }
    throw new Error("Unexpected browser operation");
  });
  const previousEnvironment = getPrimaryEnvironmentId();
  setPrimaryEnvironmentIdForTesting(testEnvironment);
  const link = (runId = reference.runId) => (
    <DeviceComparisonDraftLink
      environmentId={testEnvironment}
      projectId={projectId}
      threadId={threadId}
      reference={{ ...reference, runId }}
      workLog
    />
  );
  const view = await render(link());
  try {
    await page.getByRole("button", { name: "Open draft" }).click();
    await expect.element(page.getByRole("button", { name: "Open draft" })).toBeVisible();
    expect(bridge.ensureBrowserSession).toHaveBeenCalledExactlyOnceWith({
      projectId,
      sessionId: tabId,
      partition: "persist:tabs-browser:profile:work",
      initialUrl: "",
    });
    expect(bridge.runBrowserAutomation).toHaveBeenCalledWith({
      projectId,
      taskId: threadId,
      sessionId: tabId,
      source: "human",
      operation: "enterDeviceComparisonDraft",
      input: { ...reference, profileId: "work" },
    });
    const revealed = useWorkspaceShellStore.getState();
    expect(revealed.session.activeToolIdByProjectId[projectId]).toBe(toolId);
    expect(revealed.browserUrlBySessionKey[`${projectId}:${tabId}`]).toBe(url);

    const nextRun = RunId.make("334499e5-ed97-4326-bce6-1d9dc0e4bd64");
    await view.rerender(link(nextRun));
    await expect.element(page.getByRole("button", { name: "Open draft" })).not.toBeInTheDocument();
    expect(bridge.runBrowserAutomation).toHaveBeenLastCalledWith({
      projectId,
      taskId: threadId,
      source: "human",
      operation: "findDeviceComparisonDraft",
      input: { ...reference, runId: nextRun },
    });
  } finally {
    await view.unmount();
    useWorkspaceShellStore.setState(oldWorkspace);
    setPrimaryEnvironmentIdForTesting(previousEnvironment);
  }
});

it("opens the original live destination after rechecking the run and exact host", async () => {
  const threadId = ThreadId.make("live-comparison-target");
  const threadScope = `${testEnvironment}:${threadId}`;
  const reference = { runId: "f49d91d0-b366-4521-a267-a90fa439732c", step: 2 };
  const source = {
    hostId: "source",
    deviceId: "same-id",
    platform: "ios",
    name: "iPhone",
    appId: "com.apple.mobilesafari",
  } as const;
  const target = {
    hostId: "target",
    deviceId: "same-id",
    platform: "android",
    name: "Pixel",
    appId: "com.android.chrome",
  } as const;
  const store = useCompanionSurfaceStore.getState();
  const other = store.open(threadScope, "device", { ...target, hostId: "another-pixel-host" });
  const destination = store.open(threadScope, "device", target);
  const result = store.open(threadScope, "device", { deviceComparisonResult: reference });
  const run: DeviceComparisonReport = {
    runId: reference.runId,
    source,
    target,
    phase: "paused",
    busy: false,
    playing: false,
    completedSteps: 1,
    canResume: true,
    uncertainTap: false,
    steps: [],
    firstDifference: { step: 2, kind: "total", reason: "The totals differ." },
  };
  let available = false;
  comparison.mockImplementation(async (input) =>
    input.action === "evidence"
      ? { run, liveTargetAvailable: true, evidence: { sourcePng: png, targetPng: png } }
      : { run, ...(available ? { liveTargetAvailable: true as const } : {}) },
  );
  await render(
    <DeviceComparisonResultPanel
      environmentId={testEnvironment}
      threadId={threadId}
      reference={reference}
      visible
    />,
  );
  const open = page.getByRole("button", { name: "Open live Pixel" });
  await open.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("The original live device is no longer available");
  await expect
    .element(page.getByRole("img", { name: "Pixel at the first difference" }))
    .toBeVisible();
  expect(useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId).toBe(result);
  available = true;
  await open.click();
  await expect
    .poll(() => useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId)
    .toBe(destination);
  expect(destination).not.toBe(other);
  expect(
    comparison.mock.calls.every(
      ([input]) => input.action === "status" || input.action === "evidence",
    ),
  ).toBe(true);
});

it.each([false, true])(
  "restores the exact checkpoint from its first-difference tab (lost reply: %s)",
  async (lostReply) => {
    const threadId = ThreadId.make("saved-comparison-target");
    const threadScope = `${testEnvironment}:${threadId}`;
    const reference = { runId: "c800193c-5dc7-40fc-8090-0753f54fabe0", step: 1 };
    const source = {
      hostId: "source",
      deviceId: "same-id",
      platform: "ios",
      name: "iPhone",
      appId: "com.apple.mobilesafari",
    } as const;
    const target = {
      hostId: "target",
      deviceId: "same-id",
      platform: "android",
      name: "Pixel",
      appId: "com.android.chrome",
    } as const;
    const store = useCompanionSurfaceStore.getState();
    store.open(threadScope, "device", { ...source, hostId: "another-iphone-host" });
    const destination = store.open(threadScope, "device", target);
    const savedTab = store.open(threadScope, "device", { deviceComparisonResult: reference });
    const run: DeviceComparisonReport = {
      runId: reference.runId,
      source,
      target,
      phase: "stopped",
      savedAt: "2026-11-25T01:00:00.000Z",
      busy: false,
      playing: false,
      completedSteps: 0,
      canResume: false,
      uncertainTap: false,
      steps: [{ label: "Continue" }],
      firstDifference: { step: 1, kind: "total", reason: "The totals differ." },
    };
    let restored = false;
    comparison.mockImplementation(async (input) => {
      if (input.action === "restoreReplay" && !restored) {
        restored = true;
        if (lostReply) throw new Error("Connection reset after restoring the replay.");
      }
      if (restored) {
        const { savedAt: _savedAt, ...live } = run;
        return { run: { ...live, phase: "paused", canResume: true }, liveTargetAvailable: true };
      }
      return { run, canRestoreReplay: true, evidence: { sourcePng: png, targetPng: png } };
    });
    await render(
      <>
        <GlobalConfirmDialog />
        <DeviceComparisonResultPanel
          environmentId={testEnvironment}
          threadId={threadId}
          reference={reference}
          visible
        />
      </>,
    );
    const restore = page.getByRole("button", { name: "Restore paused replay" });
    await expect.element(restore).toBeDisabled();
    store.open(threadScope, "device", source);
    store.activate(threadScope, savedTab);
    await restore.click();
    const confirm = page.getByRole("dialog", { name: "Confirm" });
    await expect.element(confirm.getByText(/com.android.chrome on Pixel\?/)).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(comparison.mock.calls.map(([input]) => input.action)).toEqual(["evidence"]);
    await expect
      .element(page.getByRole("img", { name: "Pixel at the first difference" }))
      .toBeVisible();
    await restore.click();
    await confirm.getByRole("button", { name: "Confirm" }).click();
    await expect
      .poll(() => useCompanionSurfaceStore.getState().workspaces[threadScope]?.activeId)
      .toBe(destination);
    const exactRestore = {
      action: "restoreReplay",
      threadId,
      runId: reference.runId,
      appId: target.appId,
      device: { hostId: target.hostId, deviceId: target.deviceId },
    };
    expect(comparison.mock.calls.map(([input]) => input)).toEqual([
      { action: "evidence", threadId, runId: reference.runId },
      exactRestore,
      ...(lostReply ? [exactRestore] : []),
      { action: "status", threadId, runId: reference.runId },
    ]);
  },
);

it("uses one compact navigation row and keeps preview tools accessible", async () => {
  const view = await render(<Harness />);
  try {
    await expect.element(page.getByLabelText("Browser URL")).toHaveValue("example.test/preserved");
    expect(document.querySelectorAll(".companion-toolbar")).toHaveLength(1);
    expect(document.querySelector(".companion-heading")).toBeNull();
    expect(
      document.querySelector(".companion-browser-toolbar")!.getBoundingClientRect().height,
    ).toBeLessThanOrEqual(48);
    await page.getByRole("button", { name: "Browser tools" }).click();
    const menu = page.getByRole("menu").element();
    const contents = menu.querySelector(".overflow-y-auto")!;
    expect(contents.scrollWidth).toBeLessThanOrEqual(contents.clientWidth);
    await page.getByRole("menuitemradio", { name: "Mobile" }).click();
    expect(useCompanionSurfaceStore.getState().workspaces[scope]?.tabs[0]?.viewportWidth).toBe(390);
    await page.getByRole("menuitem", { name: "Zoom in" }).click();
    expect(bridge.setBrowserZoomFactor).toHaveBeenCalledWith({
      projectId: "project",
      sessionId,
      zoomFactor: 1.1,
    });
  } finally {
    await view.unmount();
  }
});
it("detaches the native page on panel close and restores its existing session on reopen", async () => {
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledOnce());
    await page.getByRole("button", { name: "Browser tools" }).click();
    await vi.waitFor(() => expect(bridge.hideBrowserSession).toHaveBeenCalled());
    await view.rerender(<Harness visible={false} />);
    await vi.waitFor(() =>
      expect(bridge.setBrowserBounds).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "project", sessionId, visible: false }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(bridge.activateBrowserSession).toHaveBeenCalledOnce();
    expect(document.querySelector(".companion-browser-host")).toBeNull();
    await view.rerender(<Harness />);
    await expect.element(page.getByLabelText("Browser URL")).toHaveValue("example.test/preserved");
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledTimes(2));
    expect(bridge.activateBrowserSession).toHaveBeenLastCalledWith({
      projectId: "project",
      sessionId,
    });
  } finally {
    await view.unmount();
  }
});
it("does not resurrect a page when startup finishes after its panel closes", async () => {
  let finish!: () => void;
  bridge.ensureBrowserSession.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(finish).toBeDefined());
    await view.rerender(<Harness visible={false} />);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(bridge.activateBrowserSession).not.toHaveBeenCalled();
    expect(bridge.setBrowserBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId, visible: false }),
    );
  } finally {
    await view.unmount();
  }
});

it("opens a new tab on the start page and only loads once an address is chosen", async () => {
  useCompanionSurfaceStore.setState({ workspaces: {} });
  useCompanionSurfaceStore.getState().open(scope, "browser");
  const view = await render(<Harness />);
  try {
    const field = page.getByRole("textbox", { name: "Search or enter address" });
    await expect.element(field).toBeVisible();
    expect(bridge.ensureBrowserSession).not.toHaveBeenCalled();
    await userEvent.type(field, "5173{Enter}");
    await vi.waitFor(() =>
      expect(bridge.ensureBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ initialUrl: "http://localhost:5173/" }),
      ),
    );
  } finally {
    await view.unmount();
  }
});

async function renderSelectionBrowser(threadId: ThreadId) {
  const surfaceId = useCompanionSurfaceStore
    .getState()
    .open(`${testEnvironment}:${threadId}`, "browser", {
      url: "https://example.test/excerpt",
      profileId: "work",
    });
  sessionId = `agents-surface-${surfaceId}`;
  const state = {
    ...emptyBrowserState("project", sessionId),
    currentUrl: "https://example.test/excerpt",
    profileId: "work",
    instanceId: "original-browser",
    pageRef: "a".repeat(64),
  };
  const text = "  Selected heading\n$20.00  ";
  bridge.getBrowserSessionState.mockResolvedValue(state);
  bridge.runBrowserAutomation.mockResolvedValue({ text });
  const previousEnvironment = getPrimaryEnvironmentId();
  setPrimaryEnvironmentIdForTesting(testEnvironment);
  const view = await render(
    <RightPanelTabs
      mode="sidebar"
      environmentId={testEnvironment}
      threadId={threadId}
      onClose={() => {}}
    />,
  );
  const scoped = scopedComposerThreadId(testEnvironment, threadId);
  return {
    state,
    surfaceId,
    text,
    files: () => useComposerDraftStore.getState().draftsByThreadId[scoped]?.files ?? [],
    async close() {
      setPrimaryEnvironmentIdForTesting(previousEnvironment);
      await view.unmount();
    },
  };
}

async function openSelectionReview() {
  await page.getByRole("button", { name: "Browser tools" }).click();
  await page.getByRole("menuitem", { name: "Review browser selection" }).click();
  const review = page.getByRole("dialog", { name: "Review browser selection" });
  await expect.element(review.getByLabelText("Selected browser text")).toBeVisible();
  return review;
}

it("reviews an exact browser selection from the keyboard and adds only the approved excerpt", async () => {
  const threadId = ThreadId.make("browser-excerpt");
  const { text, state, surfaceId, files, close } = await renderSelectionBrowser(threadId);
  try {
    const tools = page.getByRole("button", { name: "Browser tools" });
    await expect.element(tools).toBeEnabled();
    (tools.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("review");
    await expect
      .element(page.getByRole("menuitem", { name: "Review browser selection" }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const review = page.getByRole("dialog", { name: "Review browser selection" });
    await expect.element(review.getByLabelText("Selected browser text")).toBeVisible();
    expect(review.getByLabelText("Selected browser text").element().textContent).toBe(text);
    expect(files()).toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    await expect.element(review).not.toBeInTheDocument();
    expect(files()).toHaveLength(0);

    const location = { environmentId: testEnvironment, projectId: "project", threadId };
    const requestReview = (target: BrowserSelectionReviewTarget) =>
      window.dispatchEvent(
        new CustomEvent<BrowserSelectionReviewTarget>(BROWSER_SELECTION_REVIEW_EVENT, {
          cancelable: true,
          detail: target,
        }),
      );
    expect(requestReview({ location, sessionId: "other-browser" })).toBe(true);
    expect(
      requestReview({
        sessionId,
        location: { ...location, threadId: ThreadId.make("other-thread") },
      }),
    ).toBe(true);
    expect(bridge.runBrowserAutomation).toHaveBeenCalledOnce();
    expect(requestReview({ location, sessionId })).toBe(false);
    await review.getByRole("button", { name: "Add to draft" }).click();
    await vi.waitFor(() => expect(files()).toHaveLength(1));
    expect(JSON.parse(await files()[0]!.file.text())).toMatchObject({
      environmentId: testEnvironment,
      projectId: "project",
      threadId,
      surfaceId,
      browserInstanceId: state.instanceId,
      pageRef: state.pageRef,
      target: { kind: "browser-excerpt", tabId: sessionId, profileId: "work" },
      text,
    });
    const request = {
      projectId: "project",
      sessionId,
      taskId: threadId,
      source: "human",
      operation: "readBrowserSelection",
      input: { pageRef: state.pageRef, instanceId: state.instanceId, profileId: "work" },
    };
    expect(bridge.runBrowserAutomation.mock.calls).toEqual([
      [request],
      [request],
      [{ ...request, operation: "captureAttachedPage" }],
    ]);
  } finally {
    await close();
  }
});

it.each([{ pageRef: "b".repeat(64) }, { instanceId: "replacement" }, { profileId: "personal" }])(
  "rejects an excerpt if desktop browser identity changes to %j",
  async (change) => {
    const threadId = ThreadId.make(`stale-browser-excerpt-${Object.keys(change)[0]}`);
    const { state, files, close } = await renderSelectionBrowser(threadId);
    try {
      const review = await openSelectionReview();
      bridge.getBrowserSessionState.mockResolvedValue({ ...state, ...change });
      await review.getByRole("button", { name: "Add to draft" }).click();
      await expect
        .element(review.getByRole("alert"))
        .toHaveTextContent("The browser tab, page or profile changed");
      expect(files()).toHaveLength(0);
      expect(bridge.runBrowserAutomation).toHaveBeenCalledOnce();
    } finally {
      await close();
    }
  },
);

it("cancels approval while the browser identity check is pending", async () => {
  const { state, files, close } = await renderSelectionBrowser(
    ThreadId.make("cancel-browser-excerpt"),
  );
  try {
    const review = await openSelectionReview();
    let resolveState!: (state: DesktopBrowserSessionState) => void;
    const pendingState = new Promise<DesktopBrowserSessionState>((resolve) => {
      resolveState = resolve;
    });
    bridge.getBrowserSessionState.mockReturnValueOnce(pendingState);
    await review.getByRole("button", { name: "Add to draft" }).click();
    await expect.element(review.getByRole("button", { name: "Checking page…" })).toBeDisabled();
    await review.getByRole("button", { name: "Cancel" }).click();
    resolveState(state);
    await pendingState;
    await expect.element(review).not.toBeInTheDocument();
    expect(files()).toHaveLength(0);
  } finally {
    await close();
  }
});

it.each(["live", "saved", "history"] as const)(
  "approves a %s screenshot for the exact Work destination and thread",
  async (kind) => {
    const threadId = ThreadId.make(`qa-thread-${kind}`);
    const threadScope = testEnvironment + ":" + threadId;
    const store = useCompanionSurfaceStore.getState();
    const source = { hostId: "lab", deviceId: "ios-42" };
    const frame = {
      runId: "94deefc3-688a-42d6-92fd-7a75e6cd4c0d",
      side: "source" as const,
      step: 1,
    };
    if (kind === "live") {
      store.open(threadScope, "device", { ...source, title: "iPhone", platform: "ios" });
    } else {
      const run: DeviceComparisonReport = {
        runId: frame.runId,
        phase: "stopped",
        savedAt: "2026-11-25T00:00:00.000Z",
        source: { ...source, name: "iPhone", platform: "ios", appId: "com.apple.mobilesafari" },
        target: {
          hostId: "lab",
          deviceId: "android-42",
          name: "Pixel",
          platform: "android",
          appId: "com.android.chrome",
        },
        busy: false,
        playing: false,
        completedSteps: 0,
        steps: [{ label: "Continue" }],
        firstDifference: { step: 1, kind: "total", reason: "The totals differ." },
        canResume: false,
        uncertainTap: false,
      };
      if (kind === "history") {
        const newer = { ...run, runId: "eefeeefc-688a-42d6-92fd-7a75e6cd4c0d" };
        openDeviceComparisonResult(testEnvironment, threadId, { runId: frame.runId, step: 1 });
        comparison.mockImplementation(async (input) => ({
          run: input.action === "status" && input.runId === frame.runId ? run : newer,
        }));
      } else comparison.mockResolvedValue({ run });
    }
    const surfaceId = store.open(threadScope, "browser", {
      url: "https://example.test/evidence",
      profileId: "work",
    });
    useRightPanelStore.getState().openPanel("browser");
    sessionId = `agents-surface-${surfaceId}`;
    bridge.getBrowserSessionState.mockResolvedValue({
      ...emptyBrowserState("project", sessionId),
      currentUrl: "https://example.test/evidence",
      instanceId: "live-browser",
      pageRef: "a".repeat(64),
      pageTitle: "Upload evidence",
      canGoBack: false,
      profileId: "work",
    } as Awaited<ReturnType<typeof bridge.getBrowserSessionState>>);
    const previousEnvironment = getPrimaryEnvironmentId();
    setPrimaryEnvironmentIdForTesting(testEnvironment);
    const view = await render(
      <>
        <RightPanelTabs
          mode="sidebar"
          environmentId={testEnvironment}
          threadId={threadId}
          onClose={() => {}}
        />
        <GlobalConfirmDialog />
      </>,
    );
    try {
      await expect.element(page.getByLabelText("Browser URL")).toHaveValue("example.test/evidence");
      store.update(threadScope, surfaceId, {
        pageRef: "b".repeat(64),
        browserInstanceId: "cached-browser",
      });
      const scoped = scopedComposerThreadId(testEnvironment, threadId);
      for (const accept of [false, true]) {
        await page.getByRole("button", { name: "Browser tools" }).click();
        await page
          .getByRole("menuitem", {
            name:
              kind === "live"
                ? /Attach screenshot from iPhone/
                : kind === "history"
                  ? /Attach first difference \(step 1\) from iPhone .*Run 94deefc3/
                  : /Attach first difference \(step 1\) from iPhone/,
          })
          .click();
        await expect.element(page.getByRole("dialog")).toHaveTextContent("lab / ios-42");
        await expect
          .element(page.getByRole("dialog"))
          .toHaveTextContent("https://example.test/evidence in the Work profile");
        await page
          .getByRole("button", { name: accept ? "Confirm" : "Cancel", exact: true })
          .click();
        if (!accept) expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
      }
      await vi.waitFor(() =>
        expect(useComposerDraftStore.getState().draftsByThreadId[scoped]?.files).toHaveLength(1),
      );
      const attached = useComposerDraftStore.getState().draftsByThreadId[scoped]!.files[0]!;
      if (kind === "history") {
        expect(comparison).toHaveBeenCalledWith({ action: "status", threadId, runId: frame.runId });
      }
      expect(JSON.parse(await attached.file.text())).toMatchObject({
        environmentId: testEnvironment,
        threadId,
        surfaceId,
        pageRef: "a".repeat(64),
        browserInstanceId: "live-browser",
        screenshotTransfer: {
          grantId: "selected-transfer",
          ...source,
          ...(kind === "live" ? {} : { frame }),
        },
      });
      expect(bridge.runBrowserAutomation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          operation: "authorizeDeviceScreenshot",
          input: expect.objectContaining({
            instanceId: "live-browser",
            url: "https://example.test/evidence",
            ...source,
            ...(kind === "live" ? {} : { frame }),
          }),
        }),
      );
    } finally {
      setPrimaryEnvironmentIdForTesting(previousEnvironment);
      await view.unmount();
    }
  },
);

const pairAction = "Attach both first-difference screenshots";
const pairGrantIds = [
  "692cb917-ea45-49cb-b0b5-cebec45d66ca",
  "62976210-4a24-48ef-a66a-79e5a732afc8",
];

function savedComparison(runId: string, step: number) {
  return {
    runId,
    phase: "stopped",
    savedAt: "2026-11-25T00:00:00.000Z",
    source: {
      name: "Checkout iPhone",
      hostId: "ios-lab",
      deviceId: "ios-42",
      platform: "ios",
      appId: "com.apple.mobilesafari",
    },
    target: {
      name: "Checkout Pixel",
      hostId: "android-lab",
      deviceId: "android-24",
      platform: "android",
      appId: "com.android.chrome",
    },
    firstDifference: { step, kind: "total", reason: "The totals differ." },
    busy: false,
    playing: false,
    completedSteps: step - 1,
    steps: Array.from({ length: step }, () => ({ label: "Continue" })),
    canResume: false,
    uncertainTap: false,
  } satisfies DeviceComparisonReport;
}

async function renderScreenshotPairBrowser(threadId: ThreadId) {
  const threadScope = `${testEnvironment}:${threadId}`;
  const store = useCompanionSurfaceStore.getState();
  const url = "https://example.test/evidence/draft?draft=24";
  const surfaceId = store.open(threadScope, "browser", { url, profileId: "work" });
  useRightPanelStore.getState().openPanel("browser");
  sessionId = `agents-surface-${surfaceId}`;
  const pageRef = "a".repeat(64);
  const instanceId = "live-browser";
  const pageApprovalToken = "reviewed-screenshot-pair";
  bridge.getBrowserSessionState.mockResolvedValue({
    ...emptyBrowserState("project", sessionId),
    currentUrl: url,
    pageRef,
    instanceId,
    pageApprovalToken,
    pageTitle: "Upload evidence",
    profileId: "work",
  } as DesktopBrowserSessionState);
  bridge.runBrowserAutomation.mockResolvedValue({ grantIds: pairGrantIds });
  const previousEnvironment = getPrimaryEnvironmentId();
  setPrimaryEnvironmentIdForTesting(testEnvironment);
  const view = await render(
    <>
      <RightPanelTabs
        mode="sidebar"
        environmentId={testEnvironment}
        threadId={threadId}
        onClose={() => {}}
      />
      <GlobalConfirmDialog />
    </>,
  );
  const scoped = scopedComposerThreadId(testEnvironment, threadId);
  return {
    url,
    surfaceId,
    instanceId,
    pageApprovalToken,
    pageRef,
    scoped,
    tools: page.getByRole("button", { name: "Browser tools" }),
    files: () => useComposerDraftStore.getState().draftsByThreadId[scoped]?.files ?? [],
    async close() {
      setPrimaryEnvironmentIdForTesting(previousEnvironment);
      await view.unmount();
      useComposerDraftStore.getState().clearDraftThread(scoped);
    },
  };
}

it("reviews and cancels a screenshot pair from the keyboard, then attaches the approved pair once", async () => {
  const threadId = ThreadId.make("screenshot-pair-review");
  const run = savedComparison("207070c3-688a-42d6-92fd-7a75e6cd4c0d", 2);
  comparison.mockResolvedValue({
    run: { ...run, availableEvidence: { source: true, target: true } },
  });
  const browser = await renderScreenshotPairBrowser(threadId);
  try {
    const action = page.getByRole("menuitem", { name: pairAction, exact: true });
    await expect.element(browser.tools).toBeEnabled();
    (browser.tools.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(action).toBeVisible();
    expect(comparison.mock.calls.some(([input]) => input.action === "evidence")).toBe(false);
    await userEvent.keyboard("attach both");
    await expect.element(action).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    const review = page.getByRole("dialog");
    await expect.element(review).toHaveTextContent(`Run ${run.runId}, step 2`);
    await expect.element(review).toHaveTextContent("Checkout iPhone (ios-lab / ios-42)");
    await expect.element(review).toHaveTextContent("Checkout Pixel (android-lab / android-24)");
    await expect
      .element(review)
      .toHaveTextContent("https://example.test/evidence/draft in the Work profile");
    expect(browser.files()).toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    await expect.element(review).not.toBeInTheDocument();
    await expect.element(browser.tools).toHaveFocus();
    expect(browser.files()).toHaveLength(0);
    expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();

    useCompanionSurfaceStore
      .getState()
      .update(`${testEnvironment}:${threadId}`, browser.surfaceId, {
        pageRef: "b".repeat(64),
        browserInstanceId: "cached-browser",
      });
    await browser.tools.click();
    await action.click();
    await review.getByRole("button", { name: "Confirm" }).click();
    await vi.waitFor(() => expect(browser.files()).toHaveLength(1));
    const frames = [
      {
        hostId: run.source.hostId,
        deviceId: run.source.deviceId,
        frame: { runId: run.runId, step: 2, side: "source" },
      },
      {
        hostId: run.target.hostId,
        deviceId: run.target.deviceId,
        frame: { runId: run.runId, step: 2, side: "target" },
      },
    ];
    expect(bridge.runBrowserAutomation).toHaveBeenCalledExactlyOnceWith({
      projectId: "project",
      sessionId,
      taskId: threadId,
      source: "human",
      operation: "authorizeDeviceScreenshotPair",
      input: {
        url: browser.url,
        profileId: "work",
        instanceId: browser.instanceId,
        pageApprovalToken: browser.pageApprovalToken,
        frames,
      },
    });
    expect(JSON.parse(await browser.files()[0]!.file.text())).toMatchObject({
      environmentId: testEnvironment,
      threadId,
      surfaceId: browser.surfaceId,
      pageRef: browser.pageRef,
      browserInstanceId: browser.instanceId,
      comparisonScreenshotTransfer: {
        source: { ...frames[0], grantId: pairGrantIds[0] },
        target: { ...frames[1], grantId: pairGrantIds[1] },
      },
    });
  } finally {
    await browser.close();
  }
});

it.each([
  "Allow this thread to use this tab",
  pairAction,
  /Attach first difference \(step 2\) from Checkout iPhone/,
])("discards the %s confirmation after switching browser tabs", async (action) => {
  const threadId = ThreadId.make("switched-screenshot-destination");
  const run = savedComparison("207070c3-688a-42d6-92fd-7a75e6cd4c0d", 2);
  comparison.mockResolvedValue({
    run: { ...run, availableEvidence: { source: true, target: true } },
  });
  const browser = await renderScreenshotPairBrowser(threadId);
  try {
    await browser.tools.click();
    await page.getByRole("menuitem", { name: action }).click();
    const review = page.getByRole("dialog");
    await expect.element(review).toHaveTextContent("in the Work profile");

    useCompanionSurfaceStore.getState().open(`${testEnvironment}:${threadId}`, "browser");
    await review.getByRole("button", { name: "Confirm" }).click();
    await expect.element(review).not.toBeInTheDocument();

    expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
    expect(browser.files()).toHaveLength(0);
  } finally {
    await browser.close();
  }
});

it("selects the exact saved pair when multiple runs have the same device names and ID prefix", async () => {
  const threadId = ThreadId.make("screenshot-pair-history");
  const older = savedComparison("207070c3-688a-42d6-92fd-7a75e6cd4c0d", 2);
  const latest = savedComparison("207070c3-0413-4887-aefc-fff2ab4538f4", 2);
  openDeviceComparisonResult(testEnvironment, threadId, { runId: older.runId, step: 2 });
  comparison.mockImplementation(async (input) => {
    if (input.action !== "status" && input.action !== "evidence") return {};
    return {
      run: input.runId === older.runId ? older : latest,
      ...(input.action === "evidence" ? { evidence: { sourcePng: png, targetPng: png } } : {}),
    };
  });
  const browser = await renderScreenshotPairBrowser(threadId);
  try {
    await browser.tools.click();
    for (const run of [older, latest]) {
      await expect
        .element(
          page.getByRole("menuitem", {
            name: `${pairAction} Run ${run.runId} · Step 2`,
            exact: true,
          }),
        )
        .toBeVisible();
    }
    await page
      .getByRole("menuitem", { name: `${pairAction} Run ${older.runId} · Step 2`, exact: true })
      .click();
    const review = page.getByRole("dialog");
    await expect.element(review).toHaveTextContent(`Run ${older.runId}, step 2`);
    await review.getByRole("button", { name: "Confirm" }).click();
    await vi.waitFor(() => expect(browser.files()).toHaveLength(1));
    expect(bridge.runBrowserAutomation).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        operation: "authorizeDeviceScreenshotPair",
        input: expect.objectContaining({
          frames: [
            expect.objectContaining({ frame: { runId: older.runId, step: 2, side: "source" } }),
            expect.objectContaining({ frame: { runId: older.runId, step: 2, side: "target" } }),
          ],
        }),
      }),
    );
  } finally {
    await browser.close();
  }
});

it("keeps individual actions when incomplete screenshots belong to different comparison runs", async () => {
  const threadId = ThreadId.make("screenshot-pair-incomplete");
  const latest = savedComparison("207070c3-688a-42d6-92fd-7a75e6cd4c0d", 2);
  const older = savedComparison("792710c3-0413-4887-aefc-fff2ab4538f4", 2);
  const complete = savedComparison("001020c3-0413-4887-aefc-fff2ab4538f4", 3);
  for (const run of [older, complete]) {
    openDeviceComparisonResult(testEnvironment, threadId, {
      runId: run.runId,
      step: run.firstDifference.step,
    });
  }
  comparison.mockImplementation(async (input) => {
    if (input.action !== "status" && input.action !== "evidence") return {};
    const run = [older, complete].find(({ runId }) => runId === input.runId) ?? latest;
    if (input.action === "status") return { run };
    return {
      run,
      evidence: {
        ...(run !== older ? { sourcePng: png } : {}),
        ...(run !== latest ? { targetPng: png } : {}),
      },
    };
  });
  const browser = await renderScreenshotPairBrowser(threadId);
  try {
    await browser.tools.click();
    await expect
      .element(
        page.getByRole("menuitem", {
          name: /Attach first difference .*Checkout iPhone .*Run 207070c3/,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByRole("menuitem", {
          name: /Attach first difference .*Checkout Pixel .*Run 792710c3/,
        }),
      )
      .toBeVisible();
    await page.getByRole("menuitem", { name: pairAction, exact: true }).click();
    const review = page.getByRole("dialog");
    await expect.element(review).toHaveTextContent(`Run ${complete.runId}, step 3`);
    await review.getByRole("button", { name: "Cancel" }).click();
    expect(bridge.runBrowserAutomation).not.toHaveBeenCalled();
    expect(browser.files()).toHaveLength(0);
  } finally {
    await browser.close();
  }
});

it("revokes only the two new grants when the composer has no room", async () => {
  const threadId = ThreadId.make("screenshot-pair-full-composer");
  const run = savedComparison("207070c3-688a-42d6-92fd-7a75e6cd4c0d", 2);
  comparison.mockResolvedValue({ run, evidence: { sourcePng: png, targetPng: png } });
  const browser = await renderScreenshotPairBrowser(threadId);
  try {
    const file = new File(["Existing attachment"], "existing.txt", { type: "text/plain" });
    useComposerDraftStore.getState().addFiles(
      browser.scoped,
      Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) => ({
        type: "file" as const,
        id: String(index),
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      })),
    );
    const existing = browser.files();
    expect(existing).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
    await browser.tools.click();
    await page.getByRole("menuitem", { name: pairAction, exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm" }).click();
    await vi.waitFor(() => expect(bridge.runBrowserAutomation).toHaveBeenCalledTimes(2));
    expect(bridge.runBrowserAutomation).toHaveBeenNthCalledWith(2, {
      projectId: "project",
      sessionId,
      taskId: threadId,
      source: "human",
      operation: "revokeDeviceScreenshot",
      input: { grantIds: pairGrantIds },
    });
    expect(browser.files()).toEqual(existing);
  } finally {
    await browser.close();
  }
});

it("uses the same configured search engine on a blank tab and loaded address bar", async () => {
  updateClientSettings((settings) => ({ ...settings, browserSearchEngine: "brave" }));
  useCompanionSurfaceStore.setState({ workspaces: {} });
  useCompanionSurfaceStore.getState().open(scope, "browser");
  const view = await render(<Harness />);
  try {
    const start = page.getByRole("textbox", { name: "Search or enter address" });
    await expect.element(start).toBeVisible();
    const local = view.container.querySelector<HTMLElement>(".browser-start-ports")!;
    expect(getComputedStyle(local).flexDirection).toBe("column");
    const firstLocal = local.querySelector<HTMLButtonElement>("button")!;
    expect(getComputedStyle(firstLocal).borderTopWidth).toBe("0px");
    await userEvent.type(start, "first query{Enter}");
    await vi.waitFor(() =>
      expect(bridge.ensureBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ initialUrl: "https://search.brave.com/search?q=first%20query" }),
      ),
    );
    const address = page.getByRole("textbox", { name: "Browser URL" });
    await address.click();
    await expect.element(address).toHaveValue("https://example.test/preserved");
    await address.fill("second query");
    await expect.element(address).toHaveValue("second query");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(bridge.navigateBrowserSession).toHaveBeenCalledWith(
        expect.objectContaining({ url: "https://search.brave.com/search?q=second%20query" }),
      ),
    );
  } finally {
    await view.unmount();
  }
});

it("reopens an expired Finder HTML preview with a renewed URL and keeps the token out of storage", async () => {
  const previousEnvironment = getPrimaryEnvironmentId();
  setPrimaryEnvironmentIdForTesting(testEnvironment);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const first = "http://localhost:1234/api/assets/first/report.html";
  const second = "http://localhost:1234/api/assets/second/report.html";
  mockAssets.createUrl
    .mockResolvedValueOnce({ relativeUrl: first, expiresAt: now + 60_000 })
    .mockResolvedValueOnce({ relativeUrl: second, expiresAt: now + 120_000 });

  useCompanionSurfaceStore.setState({ workspaces: {} });
  const id = useCompanionSurfaceStore.getState().open(scope, "browser", {
    desktopHtml: {
      environmentId: EnvironmentId.makeUnsafe(mockAssets.primary),
      filePath: "/tmp/report.html",
    },
  });
  sessionId = `agents-surface-${id}`;
  bridge.getBrowserSessionState.mockImplementation(async () => ({
    ...emptyBrowserState("project", sessionId),
    currentUrl: first + "#heading",
    pageTitle: "Report",
    canGoBack: false,
  }));
  const view = await render(<Harness />);
  try {
    await vi.waitFor(() => expect(bridge.activateBrowserSession).toHaveBeenCalledOnce());
    expect(bridge.ensureBrowserSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ initialUrl: first, sessionId }),
    );
    expect(localStorage.getItem("tabs:companion-workspaces:v1")).not.toContain(first);
    await view.rerender(<Harness visible={false} />);
    clock.mockReturnValue(now + 70_000);
    await view.rerender(<Harness />);
    await vi.waitFor(() =>
      expect(bridge.navigateBrowserSession).toHaveBeenCalledExactlyOnceWith({
        projectId: "project",
        sessionId,
        url: second + "#heading",
      }),
    );
    expect(localStorage.getItem("tabs:companion-workspaces:v1")).not.toContain(second);
  } finally {
    await view.unmount();
    clock.mockRestore();
    setPrimaryEnvironmentIdForTesting(previousEnvironment);
  }
});
