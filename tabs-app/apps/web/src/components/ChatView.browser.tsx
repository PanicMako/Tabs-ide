import { DEFAULT_RESOLVED_KEYBINDINGS } from "@tabs/shared/keybindings";
import { BROWSER_SELECTION_DRAG_MIME } from "@tabs/shared/preview";
import { previewTheme, snapshotThemeState, restoreThemeSnapshot } from "../hooks/useTheme";
import { useWorkspaceActionsState } from "./chat/workspaceActionsState";
// Production CSS is part of the behavior under test because row height depends on it.
import "../index.css";
import { scopedThreadKey, scopeThreadRef } from "@tabs/client-runtime/environment";
import { rememberThreadScrollTop } from "./ChatView.logic";

import {
  type DesktopBrowserAutomationInput,
  EventId,
  ORCHESTRATION_WS_METHODS,
  type MessageId,
  type NativeComputerState,
  type OrchestrationReadModel,
  type ProjectId,
  type ServerConfig,
  type TerminalSummary,
  type ThreadId,
  type WsWelcomePayload,
  WS_METHODS,
  OrchestrationSessionStatus,
  DEFAULT_SERVER_SETTINGS,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "@tabs/contracts";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { HttpResponse, http, ws } from "msw";
import { setupWorker } from "msw/browser";
import { page, userEvent } from "vitest/browser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { makeAppModelSelection, typedOptionsToSelections } from "../modelSelection";
import { initializeComposerDraftsState } from "../state/composerDrafts";
import { initializeWorkspaceShellState } from "../state/workspaceShell";
import { useRightPanelStore } from "../stores/rightPanelStore";
import { useCompanionSurfaceStore } from "../stores/companionSurfaceStore";
import { useWorkspaceShellStore } from "../workspaceShellStore";
import {
  BROWSER_SELECTION_DROP_EVENT,
  type BrowserSelectionDrop,
} from "../lib/browserSelectionDrag";
import { emptyBrowserState } from "./agents/companion/browserSession";
import {
  BROWSER_ENVIRONMENT_ID,
  attachBrowserRpcFixture,
  browserTestProviders,
} from "../test/browserRpcFixture";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  type TerminalContextDraft,
  removeInlineTerminalContextPlaceholder,
} from "../lib/terminalContext";
import { isMacPlatform } from "../lib/utils";
import { getRouter } from "../router";
import { appAtomRegistry, AppAtomRegistryProvider } from "../state/atomRegistry";
import {
  readModelStateAtom,
  syncServerReadModelToAtoms,
  setThreadErrorInAtoms,
} from "../state/readModel";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";
import {
  hydrateClientSettings,
  refreshServerConfig,
  updateClientSettings,
} from "../state/settings";
import { scopedComposerThreadId } from "../state/composerDrafts";
import { terminalActions } from "../state/terminal";

const THREAD_ID = "thread-browser-test" as ThreadId;
const SCOPED_THREAD_ID = scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, THREAD_ID);
const UUID_ROUTE_RE =
  /^\/(?:browser-test-environment\/)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT_ID = "project-1" as ProjectId;
const NOW_ISO = "2026-03-04T12:00:00.000Z";
const BASE_TIME_MS = Date.parse(NOW_ISO);
const ATTACHMENT_SVG = "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='300'></svg>";

interface WsRequestEnvelope {
  id: string;
  body: {
    _tag: string;
    [key: string]: unknown;
  };
}

interface TestFixture {
  snapshot: OrchestrationReadModel;
  serverConfig: ServerConfig;
  welcome: WsWelcomePayload;
  terminalMetadata?: readonly TerminalSummary[];
  nativeComputer?: (input: WsRequestEnvelope["body"]) => NativeComputerState;
}

let fixture: TestFixture;
const wsRequests: WsRequestEnvelope["body"][] = [];
const wsLink = ws.link(/ws(s)?:\/\/.*/);

interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

const DEFAULT_VIEWPORT: ViewportSpec = {
  name: "desktop",
  width: 960,
  height: 1_100,
};

interface MountedChatView {
  [Symbol.asyncDispose]: () => Promise<void>;
  cleanup: () => Promise<void>;
  router: ReturnType<typeof getRouter>;
  host: HTMLElement;
}

function isoAt(offsetSeconds: number): string {
  return new Date(BASE_TIME_MS + offsetSeconds * 1_000).toISOString();
}

function createBaseServerConfig(): any {
  return {
    cwd: "/repo/project",
    keybindingsConfigPath: "/repo/project/.tabs-keybindings.json",
    keybindings: [],
    issues: [],
    providers: browserTestProviders(NOW_ISO),
    availableEditors: [],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...DEFAULT_CLIENT_SETTINGS,
    },
  };
}

function createUserMessage(options: {
  id: MessageId;
  text: string;
  offsetSeconds: number;
  attachments?: Array<{
    type: "image";
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
  }>;
}) {
  return {
    id: options.id,
    role: "user" as const,
    text: options.text,
    ...(options.attachments ? { attachments: options.attachments } : {}),
    turnId: null,
    streaming: false,
    createdAt: isoAt(options.offsetSeconds),
    updatedAt: isoAt(options.offsetSeconds + 1),
  };
}

function createAssistantMessage(options: { id: MessageId; text: string; offsetSeconds: number }) {
  return {
    id: options.id,
    role: "assistant" as const,
    text: options.text,
    turnId: null,
    streaming: false,
    createdAt: isoAt(options.offsetSeconds),
    updatedAt: isoAt(options.offsetSeconds + 1),
  };
}

function createTerminalContext(input: {
  id: string;
  terminalLabel: string;
  lineStart: number;
  lineEnd: number;
  text: string;
}): TerminalContextDraft {
  return {
    id: input.id,
    threadId: THREAD_ID,
    terminalId: `terminal-${input.id}`,
    terminalLabel: input.terminalLabel,
    lineStart: input.lineStart,
    lineEnd: input.lineEnd,
    text: input.text,
    createdAt: NOW_ISO,
  };
}

function createSnapshotForTargetUser(options: {
  targetMessageId: MessageId;
  targetText: string;
  targetAttachmentCount?: number;
  sessionStatus?: OrchestrationSessionStatus;
  messagePairs?: number;
}): OrchestrationReadModel {
  const messages: Array<OrchestrationReadModel["threads"][number]["messages"][number]> = [];

  for (let index = 0; index < (options.messagePairs ?? 22); index += 1) {
    const isTarget = index === Math.min(3, (options.messagePairs ?? 22) - 1);
    const userId = `msg-user-${index}` as MessageId;
    const assistantId = `msg-assistant-${index}` as MessageId;
    const attachments =
      isTarget && (options.targetAttachmentCount ?? 0) > 0
        ? Array.from({ length: options.targetAttachmentCount ?? 0 }, (_, attachmentIndex) => ({
            type: "image" as const,
            id: `attachment-${attachmentIndex + 1}`,
            name: `attachment-${attachmentIndex + 1}.png`,
            mimeType: "image/png",
            sizeBytes: 128,
          }))
        : undefined;

    messages.push(
      createUserMessage({
        id: isTarget ? options.targetMessageId : userId,
        text: isTarget ? options.targetText : `filler user message ${index}`,
        offsetSeconds: messages.length * 3,
        ...(attachments ? { attachments } : {}),
      }),
    );
    messages.push(
      createAssistantMessage({
        id: assistantId,
        text: `assistant filler ${index}`,
        offsetSeconds: messages.length * 3,
      }),
    );
  }

  return {
    snapshotSequence: 1,
    projects: [
      {
        id: PROJECT_ID,
        title: "Project",
        workspaceRoot: "/repo/project",
        defaultModelSelection: makeAppModelSelection("codex", "gpt-5"),
        scripts: [],
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
      },
    ],
    threads: [
      {
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Browser test thread",
        modelSelection: makeAppModelSelection("codex", "gpt-5"),
        interactionMode: "default",
        runtimeMode: "full-access",
        branch: "main",
        worktreePath: null,
        pullRequests: [],
        latestTurn: null,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        messages,
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        session: {
          threadId: THREAD_ID,
          status: options.sessionStatus ?? "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      },
    ],
    updatedAt: NOW_ISO,
  };
}

function createAssistantHeavySnapshot(options?: {
  running?: boolean;
  includeProposedPlan?: boolean;
}): OrchestrationReadModel {
  const messages: Array<OrchestrationReadModel["threads"][number]["messages"][number]> = [];

  for (let index = 0; index < 18; index += 1) {
    messages.push(
      createUserMessage({
        id: `msg-user-scroll-${index}` as MessageId,
        text: `scroll target user ${index}`,
        offsetSeconds: index * 10,
      }),
    );
    messages.push(
      createAssistantMessage({
        id: `msg-assistant-scroll-${index}` as MessageId,
        text: [
          `## Assistant section ${index + 1}`,
          "",
          "This is a long assistant response used to exercise chat scroll layout.",
          "",
          ...Array.from(
            { length: 12 },
            (_, lineIndex) =>
              `- detail ${index + 1}.${lineIndex + 1}: ${"wrapped content ".repeat(8).trim()}`,
          ),
          "",
          "```ts",
          `export const section${index + 1} = "${"x".repeat(80)}";`,
          "```",
        ].join("\n"),
        offsetSeconds: index * 10 + 5,
      }),
    );
  }

  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-bootstrap-scroll" as MessageId,
    targetText: "bootstrap scroll target",
    sessionStatus: options?.running ? "running" : "ready",
  });

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? (Object.assign({}, thread, {
            messages,
            proposedPlans: options?.includeProposedPlan
              ? [
                  {
                    id: "plan-scroll-regression",
                    turnId: null,
                    planMarkdown: [
                      "# Scroll regression plan",
                      "",
                      ...Array.from(
                        { length: 24 },
                        (_, lineIndex) =>
                          `- step ${lineIndex + 1}: ${"validate scroll rendering ".repeat(5).trim()}`,
                      ),
                    ].join("\n"),
                    implementedAt: null,
                    implementationThreadId: null,
                    createdAt: isoAt(500),
                    updatedAt: isoAt(501),
                  },
                ]
              : [],
            session: Object.assign({}, thread.session, {
              status: options?.running ? "running" : "ready",
            }) as typeof thread.session,
            updatedAt: isoAt(600),
          }) as typeof thread)
        : thread,
    ),
  };
}

function buildFixture(snapshot: OrchestrationReadModel): TestFixture {
  return {
    snapshot,
    serverConfig: createBaseServerConfig(),
    welcome: {
      cwd: "/repo/project",
      projectName: "Project",
      bootstrapProjectId: PROJECT_ID,
      bootstrapThreadId: THREAD_ID,
    },
  };
}

function addThreadToSnapshot(
  snapshot: OrchestrationReadModel,
  threadId: ThreadId,
): OrchestrationReadModel {
  return {
    ...snapshot,
    snapshotSequence: snapshot.snapshotSequence + 1,
    threads: [
      ...snapshot.threads,
      {
        id: threadId,
        projectId: PROJECT_ID,
        title: "New thread",
        modelSelection: makeAppModelSelection("codex", "gpt-5"),
        interactionMode: "default",
        runtimeMode: "full-access",
        branch: "main",
        worktreePath: null,
        pullRequests: [],
        latestTurn: null,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        deletedAt: null,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        messages: [],
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        session: {
          threadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError: null,
          updatedAt: NOW_ISO,
        },
      },
    ],
  };
}

function createDraftOnlySnapshot(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-draft-target" as MessageId,
    targetText: "draft thread",
  });
  return {
    ...snapshot,
    threads: [],
  };
}

function createEmptyThreadSnapshot(options?: {
  sessionStatus?: OrchestrationSessionStatus;
}): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-empty-thread-target" as MessageId,
    targetText: "empty thread target",
    sessionStatus: options?.sessionStatus ?? "ready",
  });
  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? {
            ...thread,
            title: "Empty thread",
            messages: [],
            latestTurn: null,
            activities: [],
            proposedPlans: [],
            updatedAt: NOW_ISO,
          }
        : thread,
    ),
  };
}

function withProjectScripts(
  snapshot: OrchestrationReadModel,
  scripts: OrchestrationReadModel["projects"][number]["scripts"],
): OrchestrationReadModel {
  return {
    ...snapshot,
    projects: snapshot.projects.map((project) =>
      project.id === PROJECT_ID ? { ...project, scripts: Array.from(scripts) } : project,
    ),
  };
}

function createSnapshotWithLongProposedPlan(): OrchestrationReadModel {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: "msg-user-plan-target" as MessageId,
    targetText: "plan thread",
  });
  const planMarkdown = [
    "# Ship plan mode follow-up",
    "",
    "- Step 1: capture the thread-open trace",
    "- Step 2: identify the main-thread bottleneck",
    "- Step 3: keep collapsed cards cheap",
    "- Step 4: render the full markdown only on demand",
    "- Step 5: preserve export and save actions",
    "- Step 6: add regression coverage",
    "- Step 7: verify route transitions stay responsive",
    "- Step 8: confirm no server-side work changed",
    "- Step 9: confirm short plans still render normally",
    "- Step 10: confirm long plans stay collapsed by default",
    "- Step 11: confirm preview text is still useful",
    "- Step 12: confirm plan follow-up flow still works",
    "- Step 13: confirm timeline virtualization still behaves",
    "- Step 14: confirm theme styling still looks correct",
    "- Step 15: confirm save dialog behavior is unchanged",
    "- Step 16: confirm download behavior is unchanged",
    "- Step 17: confirm code fences do not parse until expand",
    "- Step 18: confirm preview truncation ends cleanly",
    "- Step 19: confirm markdown links still open in editor after expand",
    "- Step 20: confirm deep hidden detail only appears after expand",
    "",
    "```ts",
    "export const hiddenPlanImplementationDetail = 'deep hidden detail only after expand';",
    "```",
  ].join("\n");

  return {
    ...snapshot,
    threads: snapshot.threads.map((thread) =>
      thread.id === THREAD_ID
        ? Object.assign({}, thread, {
            proposedPlans: [
              {
                id: "plan-browser-test",
                turnId: null,
                planMarkdown,
                implementedAt: null,
                implementationThreadId: null,
                createdAt: isoAt(1_000),
                updatedAt: isoAt(1_001),
              },
            ],
            updatedAt: isoAt(1_001),
          })
        : thread,
    ),
  };
}

function resolveWsRpc(body: WsRequestEnvelope["body"]): unknown {
  const tag = body._tag;
  if (tag === ORCHESTRATION_WS_METHODS.getSnapshot) {
    return fixture.snapshot;
  }
  if (tag === WS_METHODS.serverGetConfig) {
    return fixture.serverConfig;
  }
  if (tag === WS_METHODS.serverNativeComputer) {
    return fixture.nativeComputer?.(body) ?? { grant: null };
  }
  if (tag === WS_METHODS.gitListBranches) {
    return {
      isRepo: true,
      hasOriginRemote: true,
      branches: [
        {
          name: "main",
          current: true,
          isDefault: true,
          worktreePath: null,
        },
      ],
    };
  }
  if (tag === WS_METHODS.gitStatus) {
    return {
      branch: "main",
      hasWorkingTreeChanges: false,
      workingTree: {
        files: [],
        insertions: 0,
        deletions: 0,
      },
      hasUpstream: true,
      aheadCount: 0,
      behindCount: 0,
      pr: null,
    };
  }
  if (tag === WS_METHODS.projectsSearchEntries) {
    return {
      entries: [],
      truncated: false,
    };
  }
  if (tag === WS_METHODS.terminalOpen) {
    return {
      threadId: typeof body.threadId === "string" ? body.threadId : THREAD_ID,
      terminalId: typeof body.terminalId === "string" ? body.terminalId : "default",
      cwd: typeof body.cwd === "string" ? body.cwd : "/repo/project",
      status: "running",
      pid: 123,
      history: "",
      exitCode: null,
      exitSignal: null,
      updatedAt: NOW_ISO,
    };
  }
  if (tag === WS_METHODS.terminalList) {
    return [];
  }
  return {};
}

let rpcFixture: ReturnType<typeof attachBrowserRpcFixture>;
const worker = setupWorker(
  wsLink.addEventListener("connection", ({ client }) => {
    rpcFixture = attachBrowserRpcFixture(
      client,
      () => fixture,
      resolveWsRpc,
      (body) => wsRequests.push(body),
    );
    client.addEventListener("message", ({ data }) => {
      if (typeof data !== "string" || !fixture.terminalMetadata) return;
      const request = JSON.parse(data);
      if (request._tag !== "Request" || request.tag !== WS_METHODS.subscribeTerminalMetadata)
        return;
      client.send(
        JSON.stringify({
          _tag: "Chunk",
          requestId: request.id,
          values: [{ type: "snapshot", terminals: fixture.terminalMetadata }],
        }),
      );
    });
  }),
  http.get("*/attachments/:attachmentId", () =>
    HttpResponse.text(ATTACHMENT_SVG, {
      headers: {
        "Content-Type": "image/svg+xml",
      },
    }),
  ),
  http.get("*/api/project-favicon", () => new HttpResponse(null, { status: 204 })),
);

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

async function waitForLayout(): Promise<void> {
  await nextFrame();
  await nextFrame();
  await nextFrame();
}

async function setViewport(viewport: ViewportSpec): Promise<void> {
  await page.viewport(viewport.width, viewport.height);
  await waitForLayout();
}

async function waitForProductionStyles(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(
        getComputedStyle(document.documentElement).getPropertyValue("--background").trim(),
      ).not.toBe("");
      expect(getComputedStyle(document.body).marginTop).toBe("0px");
    },
    {
      timeout: 4_000,
      interval: 16,
    },
  );
}

async function waitForElement<T extends Element>(
  query: () => T | null,
  errorMessage: string,
): Promise<T> {
  let element: T | null = null;
  await vi.waitFor(
    () => {
      element = query();
      expect(element, errorMessage).toBeTruthy();
    },
    {
      timeout: 8_000,
      interval: 16,
    },
  );
  if (!element) {
    throw new Error(errorMessage);
  }
  return element;
}

async function waitForURL(
  router: ReturnType<typeof getRouter>,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  let pathname = "";
  await vi.waitFor(
    () => {
      pathname = router.state.location.pathname;
      expect(predicate(pathname), errorMessage).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
  return pathname;
}

async function waitForComposerEditor(): Promise<HTMLElement> {
  return waitForElement(
    () => document.querySelector<HTMLElement>('[contenteditable="true"]'),
    "Unable to find composer editor.",
  );
}

async function waitForSendButton(): Promise<HTMLButtonElement> {
  return waitForElement(
    () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]'),
    "Unable to find send button.",
  );
}

async function waitForInteractionModeButton(
  expectedLabel: "Chat" | "Plan",
): Promise<HTMLButtonElement> {
  // The composer's setup sentence names the mode as a word: "builds" or "plans".
  return waitForElement(
    () =>
      document.querySelector<HTMLButtonElement>(
        `button[aria-label="${expectedLabel === "Chat" ? "Build mode, switch to plan" : "Plan mode, switch to build"}"]`,
      ),
    `Unable to find ${expectedLabel} interaction mode button.`,
  );
}

async function waitForServerConfigToApply(): Promise<void> {
  await vi.waitFor(
    () => {
      expect(wsRequests.some((request) => request._tag === WS_METHODS.serverGetConfig)).toBe(true);
    },
    { timeout: 8_000, interval: 16 },
  );
  await waitForLayout();
}

function dispatchChatNewShortcut(): void {
  const useMetaForMod = isMacPlatform(navigator.platform);
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "o",
      shiftKey: true,
      metaKey: useMetaForMod,
      ctrlKey: !useMetaForMod,
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function triggerChatNewShortcutUntilPath(
  router: ReturnType<typeof getRouter>,
  predicate: (pathname: string) => boolean,
  errorMessage: string,
): Promise<string> {
  let pathname = router.state.location.pathname;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    dispatchChatNewShortcut();
    await waitForLayout();
    pathname = router.state.location.pathname;
    if (predicate(pathname)) {
      return pathname;
    }
  }
  throw new Error(`${errorMessage} Last path: ${pathname}`);
}

async function waitForNewThreadShortcutLabel(): Promise<void> {
  const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
  await expect.element(newThreadButton).toBeInTheDocument();
  const shortcutLabel = isMacPlatform(navigator.platform)
    ? "New thread (⇧⌘O)"
    : "New thread (Ctrl+Shift+O)";
  // TitleTooltipHost moves `title` into `data-tooltip-title` once the pointer has touched the control.
  await expect
    .poll(() => {
      const el = newThreadButton.element();
      return el.getAttribute("title") ?? el.getAttribute("data-tooltip-title");
    })
    .toBe(shortcutLabel);
}

async function waitForImagesToLoad(scope: ParentNode): Promise<void> {
  const images = Array.from(scope.querySelectorAll("img"));
  if (images.length === 0) {
    return;
  }
  await Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve) => {
          if (image.complete) {
            resolve();
            return;
          }
          image.addEventListener("load", () => resolve(), { once: true });
          image.addEventListener("error", () => resolve(), { once: true });
        }),
    ),
  );
  await waitForLayout();
}

async function waitForMessageScrollContainer(host: HTMLElement): Promise<HTMLDivElement> {
  return waitForElement(
    () => host.querySelector<HTMLDivElement>("div.overflow-y-auto.overscroll-y-contain"),
    "Unable to find ChatView message scroll container.",
  );
}

async function waitForTimelineRoot(host: HTMLElement): Promise<HTMLElement> {
  return waitForElement(
    () => host.querySelector<HTMLElement>('[data-timeline-root="true"]'),
    "Unable to find timeline root container.",
  );
}

async function scrollMessageContainerTo(
  scrollContainer: HTMLDivElement,
  top: number,
): Promise<void> {
  scrollContainer.scrollTop = top;
  scrollContainer.dispatchEvent(new Event("scroll"));
  await waitForLayout();
}

async function waitForAssistantRows(
  host: HTMLElement,
  minimumCount: number,
): Promise<HTMLElement[]> {
  let rows: HTMLElement[] = [];
  await vi.waitFor(
    () => {
      rows = Array.from(host.querySelectorAll<HTMLElement>('[data-message-role="assistant"]'));
      expect(rows.length).toBeGreaterThanOrEqual(minimumCount);
    },
    { timeout: 8_000, interval: 16 },
  );
  return rows;
}

async function mountChatView(options: {
  viewport: ViewportSpec;
  snapshot: OrchestrationReadModel;
  configureFixture?: (fixture: TestFixture) => void;
  initialEntry?: string;
}): Promise<MountedChatView> {
  fixture = buildFixture(options.snapshot);
  options.configureFixture?.(fixture);
  await setViewport(options.viewport);
  await waitForProductionStyles();

  const host = document.createElement("div");
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.width = "100vw";
  host.style.height = "100vh";
  host.style.display = "grid";
  host.style.overflow = "hidden";
  document.body.append(host);

  const router = getRouter(
    createMemoryHistory({
      initialEntries: [options.initialEntry ?? `/${THREAD_ID}`],
    }),
  );

  const screen = await render(
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>,
    {
      container: host,
    },
  );

  await waitForLayout();

  const cleanup = async () => {
    await screen.unmount();
    host.remove();
  };

  return {
    [Symbol.asyncDispose]: cleanup,
    cleanup,
    router,
    host,
  };
}

describe("ChatView browser behavior (full app)", () => {
  beforeAll(async () => {
    initializeComposerDraftsState();
    initializeWorkspaceShellState();
    fixture = buildFixture(
      createSnapshotForTargetUser({
        targetMessageId: "msg-user-bootstrap" as MessageId,
        targetText: "bootstrap",
      }),
    );
    await worker.start({
      onUnhandledRequest: "bypass",
      quiet: true,
      serviceWorker: {
        url: "/mockServiceWorker.js",
      },
    });
  });

  afterAll(async () => {
    await worker.stop();
  });

  beforeEach(async () => {
    useWorkspaceActionsState.setState({ entries: {} });
    await setViewport(DEFAULT_VIEWPORT);
    localStorage.clear();
    useRightPanelStore.setState({ isOpen: false, maximized: false, choosingSurface: true });
    hydrateClientSettings(true);
    updateClientSettings((settings) => ({ ...settings, onboardingCompletedAt: NOW_ISO }));
    useWorkspaceShellStore.setState(useWorkspaceShellStore.getInitialState());
    // Conversations live inside an open project tab. With no tab open the
    // workspace shows an empty New Tab, which deliberately wins over the route.
    useWorkspaceShellStore.setState((state) => ({
      ...state,
      session: {
        ...state.session,
        openProjectIds: [PROJECT_ID],
        activeProjectId: PROJECT_ID,
        pendingTabIds: [],
        activePendingTabId: null,
      },
    }));
    document.body.innerHTML = "";
    wsRequests.length = 0;
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {},
      projectDraftThreadIdByProjectId: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
    appAtomRegistry.set(readModelStateAtom, {
      projects: [],
      threads: [],
      threadsHydrated: false,
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("attaches the focused companion terminal session through Quick Actions", async () => {
    const scope = `${BROWSER_ENVIRONMENT_ID}:${THREAD_ID}`;
    const previousWorkspaces = useCompanionSurfaceStore.getState().workspaces;
    const mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1440, height: 1100 },
      snapshot: createEmptyThreadSnapshot(),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
        };
        nextFixture.terminalMetadata = ["default", "second-pty"].map((terminalId) => ({
          threadId: THREAD_ID,
          terminalId,
          instanceId: `instance-${terminalId}`,
          cwd: "/repo/project",
          worktreePath: null,
          status: "running",
          pid: 123,
          exitCode: null,
          exitSignal: null,
          hasRunningSubprocess: false,
          label: terminalId,
          updatedAt: NOW_ISO,
        }));
      },
    });
    try {
      const editor = await waitForComposerEditor();
      terminalActions.new(THREAD_ID, "second-pty");
      useCompanionSurfaceStore.getState().open(scope, "terminal");
      useRightPanelStore.getState().openPanel("terminal");
      const tab = page.getByRole("tablist", { name: "Terminal sessions" }).getByRole("tab").first();
      await expect.element(tab).toHaveAttribute("aria-selected", "false");
      const element = tab.element() as HTMLElement;
      const transfer = new DataTransfer();
      await expect
        .poll(() => {
          element.dispatchEvent(
            new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }),
          );
          return transfer.files.length;
        })
        .toBe(1);
      editor.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
      const files = () =>
        useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.files ?? [];
      await expect.poll(() => files().length).toBe(1);
      const dragged = JSON.parse(await files()[0]!.file.text());
      expect(dragged).toMatchObject({
        environmentId: BROWSER_ENVIRONMENT_ID,
        projectId: PROJECT_ID,
        threadId: THREAD_ID,
        target: { kind: "terminal", terminalId: "default", instanceId: "instance-default" },
      });

      element.focus();
      await userEvent.keyboard(
        isMacPlatform(navigator.platform)
          ? "{Meta>}{Alt>}k{/Alt}{/Meta}"
          : "{Control>}{Alt>}k{/Alt}{/Control}",
      );
      await page.getByRole("button", { name: "More actions" }).click();
      const useThis = page.getByRole("button", { name: "Use this in thread", exact: true });
      await expect.element(useThis).toBeVisible();
      (useThis.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => files().length).toBe(2);
      expect(JSON.parse(await files()[1]!.file.text())).toEqual(dragged);
    } finally {
      await mounted.cleanup();
      terminalActions.clear(THREAD_ID);
      useCompanionSurfaceStore.setState({ workspaces: previousWorkspaces });
    }
  });

  it.each(["approval", "capacity", "plan questions"] as const)(
    "handles a first-time native-window drag onto the composer with %s",
    async (scenario) => {
      const snapshot = createEmptyThreadSnapshot();
      if (scenario === "capacity") {
        useComposerDraftStore.getState().addFiles(
          SCOPED_THREAD_ID,
          Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) => {
            const file = new File(["fixture"], `fixture-${index}.txt`, { type: "text/plain" });
            return {
              type: "file",
              id: `fixture-${index}`,
              name: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              file,
            };
          }),
        );
      }
      const first = {
        id: "first",
        app: "Example",
        title: "Duplicate title",
        pid: 107,
        frame: { x: 100, y: 100, width: 900, height: 640 },
      };
      const second = { ...first, id: "second" };
      let grant: NativeComputerState["grant"] = null;
      const request = vi.fn((input: WsRequestEnvelope["body"]): NativeComputerState => {
        if (input.op === "list") return { grant, windows: [first, second] };
        if (input.op === "attach") {
          grant = {
            window: input.windowId === second.id ? second : first,
            selector: "window:approved",
            mode: "agent",
            foreground: input.foreground === true,
          };
        }
        if (input.op === "revoke") grant = null;
        return { grant };
      });
      const previousBridge = window.desktopBridge;
      const mounted = await mountChatView({
        viewport: { name: "wide desktop", width: 1440, height: 1100 },
        snapshot,
        configureFixture: (next) => {
          next.nativeComputer = request;
          next.serverConfig = {
            ...next.serverConfig,
            settings: { ...next.serverConfig.settings, computerUseEnabled: true },
          };
        },
      });
      try {
        const composer = await waitForElement(
          () => mounted.host.querySelector('[data-chat-composer-card="true"]'),
          "Composer did not mount",
        );
        window.desktopBridge = {
          getWsUrl: () => null,
          setTheme: async () => {},
          setIconTheme: async () => {},
          getCodeHostState: async () => ({ available: false }),
          hideCodeSession: async () => {},
          hideBrowserSession: async () => {},
          syncCodeSessions: async () => {},
          syncBrowserSessions: async () => {},
          listExtensions: async () => [],
          onExtensionsChanged: () => () => {},
          onBrowserSessionState: () => () => {},
          getBrowserSessionState: async ({
            projectId,
            sessionId,
          }: {
            projectId: string;
            sessionId?: string;
          }) => emptyBrowserState(projectId, sessionId ?? "browser"),
          onMenuAction: () => () => {},
          onCodeChromeState: () => () => {},
        } as unknown as NonNullable<Window["desktopBridge"]>;
        await refreshServerConfig();
        if (scenario === "plan questions") {
          syncServerReadModelToAtoms(
            {
              ...snapshot,
              threads: snapshot.threads.map((thread) => ({
                ...thread,
                activities: [
                  {
                    id: EventId.make("plan-question"),
                    kind: "user-input.requested",
                    tone: "info",
                    summary: "User input requested",
                    createdAt: NOW_ISO,
                    turnId: null,
                    payload: {
                      requestId: "plan-question-request",
                      questions: [
                        {
                          id: "format",
                          header: "Format",
                          question: "Which format should we use?",
                          options: [{ label: "PDF", description: "Export as PDF" }],
                        },
                      ],
                    },
                  },
                ],
              })),
            },
            BROWSER_ENVIRONMENT_ID,
          );
          await expect.element(page.getByText("Which format should we use?")).toBeVisible();
        }
        const picker = page.getByRole("button", { name: "Attach desktop window" });
        const approval = page.getByRole("dialog", { name: "Confirm" });
        const calls = (op: string) =>
          request.mock.calls.map(([input]) => input).filter((input) => input.op === op);
        const files = () =>
          useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.files ?? [];

        async function dragSecondWindow() {
          await expect.element(picker).toBeVisible();
          await picker.click();
          const selected = page.getByRole("radio", { name: /Duplicate title.* · first/ });
          await selected.click();
          await expect.element(selected).toBeChecked();
          const row = page
            .getByRole("radio", { name: /Duplicate title.* · second/ })
            .element()
            .closest("label");
          if (!row) throw new Error("Second window row did not mount");
          expect(row.draggable).toBe(true);
          const target = composer.getBoundingClientRect();
          const x = target.left + target.width / 2;
          const y = target.top + target.height / 2;
          const hit = () => document.elementFromPoint(x, y);
          expect(composer.contains(hit())).toBe(false);

          const dataTransfer = new DataTransfer();
          const drag = (type: string) =>
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: x,
              clientY: y,
              dataTransfer,
            });
          row.dispatchEvent(drag("dragstart"));
          try {
            await expect.poll(() => composer.contains(hit())).toBe(true);
            expect(calls("attach")).toHaveLength(0);
            const dropTarget = hit();
            if (!dropTarget) throw new Error("Composer did not receive the drag");
            expect(dropTarget.dispatchEvent(drag("dragover"))).toBe(false);
            dropTarget.dispatchEvent(drag("drop"));
          } finally {
            row.dispatchEvent(drag("dragend"));
          }
        }

        await dragSecondWindow();
        if (scenario !== "approval") {
          await expect
            .element(
              page.getByText(
                scenario === "capacity"
                  ? `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`
                  : "Attach files after answering plan questions.",
              ),
            )
            .toBeVisible();
          await expect.element(approval).not.toBeInTheDocument();
          expect(calls("attach")).toHaveLength(0);
          return;
        }

        await expect
          .element(approval.getByText(/Duplicate title.*PID 107.* · second/))
          .toBeVisible();
        expect(calls("attach")).toHaveLength(0);
        expect(files()).toHaveLength(0);
        await approval.getByRole("button", { name: "Cancel" }).click();
        await expect.element(picker).toBeEnabled();
        expect(calls("attach")).toHaveLength(0);
        expect(files()).toHaveLength(0);

        await dragSecondWindow();
        await approval.getByRole("button", { name: "Confirm" }).click();
        await expect.poll(() => files().length).toBe(1);
        expect(calls("attach")).toEqual([
          expect.objectContaining({ threadId: THREAD_ID, windowId: "second", foreground: false }),
        ]);
        expect(JSON.parse(await files()[0]!.file.text())).toMatchObject({
          environmentId: BROWSER_ENVIRONMENT_ID,
          projectId: PROJECT_ID,
          threadId: THREAD_ID,
          target: { kind: "native-window", selector: "window:approved" },
        });
        await page.getByRole("button", { name: "Stop agent" }).click();
        await expect.element(picker).toBeVisible();
        expect(calls("revoke")).toEqual([
          expect.objectContaining({ threadId: THREAD_ID, selector: "window:approved" }),
        ]);
      } finally {
        if (previousBridge) window.desktopBridge = previousBridge;
        else delete window.desktopBridge;
        await mounted.cleanup();
      }
    },
  );

  it("reviews a browser selection dropped on the composer before attaching it to the thread", async () => {
    const previousBridge = window.desktopBridge;
    const previousWorkspaces = useCompanionSurfaceStore.getState().workspaces;
    const mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1440, height: 1100 },
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
    });
    try {
      await waitForComposerEditor();
      const location = {
        environmentId: BROWSER_ENVIRONMENT_ID,
        projectId: PROJECT_ID,
        threadId: THREAD_ID,
      };
      const currentUrl = "https://example.test/selection";
      const surfaceId = useCompanionSurfaceStore
        .getState()
        .open(`${BROWSER_ENVIRONMENT_ID}:${THREAD_ID}`, "browser", { url: currentUrl });
      const sessionId = `agents-surface-${surfaceId}`;
      const state = {
        ...emptyBrowserState(PROJECT_ID, sessionId),
        currentUrl,
        pageRef: "a".repeat(64),
        instanceId: "selection-browser",
        profileId: "work",
      };
      const text = "  Selected total\n$20.00  ";
      const drag = { dragToken: crypto.randomUUID(), droppedText: text.replace("\n", "\r\n") };
      const runBrowserAutomation = vi.fn(async (_input: DesktopBrowserAutomationInput) => ({
        text,
      }));
      const setBrowserBounds = vi.fn(async () => {});
      window.desktopBridge = {
        onBrowserSessionState: () => () => {},
        getBrowserHostState: async () => ({ available: true }),
        ensureBrowserSession: async () => {},
        getBrowserSessionState: async () => state,
        runBrowserAutomation,
        activateBrowserSession: async () => {},
        hideBrowserSession: async () => {},
        setBrowserBounds,
      } as unknown as NonNullable<Window["desktopBridge"]>;
      useRightPanelStore.getState().openPanel("browser");
      await vi.waitFor(() =>
        expect(setBrowserBounds).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId, visible: true }),
        ),
      );
      const editor = await waitForComposerEditor();
      expect(editor.closest('[data-chat-composer-form="true"]')).not.toBeNull();

      const review = page.getByRole("dialog", { name: "Review browser selection" });
      const files = () =>
        useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.files ?? [];
      for (const wrongLocation of [
        { ...location, projectId: "other-project" },
        { ...location, threadId: "other-thread" as ThreadId },
      ]) {
        window.dispatchEvent(
          new CustomEvent<BrowserSelectionDrop>(BROWSER_SELECTION_DROP_EVENT, {
            detail: { ...drag, location: wrongLocation },
          }),
        );
      }
      expect(runBrowserAutomation).not.toHaveBeenCalled();
      await expect.element(review).not.toBeInTheDocument();
      expect(files()).toHaveLength(0);

      const editorDrop = vi.fn();
      editor.addEventListener("drop", editorDrop);
      function dropText(dragToken?: string) {
        const dataTransfer = new DataTransfer();
        if (dragToken) dataTransfer.setData(BROWSER_SELECTION_DRAG_MIME, dragToken);
        dataTransfer.setData("text/plain", drag.droppedText);
        editor.dispatchEvent(
          new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
        );
      }
      dropText();
      expect(editorDrop).toHaveBeenCalledOnce();
      expect(runBrowserAutomation).not.toHaveBeenCalled();
      editorDrop.mockClear();

      dropText(drag.dragToken);
      expect(runBrowserAutomation).toHaveBeenCalledExactlyOnceWith({
        projectId: PROJECT_ID,
        sessionId,
        taskId: THREAD_ID,
        source: "human",
        operation: "readBrowserSelection",
        input: { pageRef: state.pageRef, instanceId: state.instanceId, profileId: "work", ...drag },
      });
      const excerpt = review.getByLabelText("Selected browser text");
      await expect.element(excerpt).toBeVisible();
      expect(excerpt.element().textContent).toBe(text);
      expect(editorDrop).not.toHaveBeenCalled();
      expect(editor.textContent).toBe("");
      expect(files()).toHaveLength(0);
      await review.getByRole("button", { name: "Cancel" }).click();
      await expect.element(review).not.toBeInTheDocument();
      expect(files()).toHaveLength(0);

      dropText(drag.dragToken);
      await review.getByRole("button", { name: "Add to draft" }).click();
      await vi.waitFor(() => expect(files()).toHaveLength(1));
      expect(runBrowserAutomation).toHaveBeenCalledTimes(3);
      expect(runBrowserAutomation).toHaveBeenLastCalledWith({
        projectId: PROJECT_ID,
        sessionId,
        taskId: THREAD_ID,
        source: "human",
        operation: "captureAttachedPage",
        input: { pageRef: state.pageRef, instanceId: state.instanceId, profileId: "work" },
      });
      expect(JSON.parse(await files()[0]!.file.text())).toMatchObject({
        ...location,
        surfaceId,
        target: { kind: "browser-excerpt", tabId: sessionId, profileId: "work" },
        text,
      });
    } finally {
      await mounted.cleanup();
      if (previousBridge) window.desktopBridge = previousBridge;
      else delete window.desktopBridge;
      useCompanionSurfaceStore.setState({ workspaces: previousWorkspaces });
    }
  });

  it("gives the composer's model picker a hook the shortcuts can open", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(
            mounted.host.querySelector(
              '[data-chat-composer-form="true"] [data-model-picker-trigger="true"]',
            ),
          ).not.toBeNull();
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("renders assistant-heavy timelines without virtual spacer gaps", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: true }),
    });

    try {
      const host = mounted.host;
      const scrollContainer = await waitForMessageScrollContainer(host);
      const timelineRoot = await waitForTimelineRoot(host);
      const assistantRows = await waitForAssistantRows(host, 18);
      const lastAssistantRow = assistantRows.at(-1);
      expect(lastAssistantRow).toBeTruthy();

      await waitForImagesToLoad(timelineRoot);
      await waitForLayout();

      expect(host.querySelector("[data-index]")).toBeNull();

      const contentBottom =
        timelineRoot.getBoundingClientRect().bottom -
        scrollContainer.getBoundingClientRect().top +
        scrollContainer.scrollTop;
      const trailingGapPx = scrollContainer.scrollHeight - contentBottom;
      expect(trailingGapPx).toBeLessThan(140);
    } finally {
      await mounted.cleanup();
    }
  });

  it("does not show scroll-to-bottom after restoring a short thread or upward wheel input without overflow", async () => {
    rememberThreadScrollTop(scopedThreadKey(scopeThreadRef(BROWSER_ENVIRONMENT_ID, THREAD_ID)), 0);
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-no-overflow-scroll" as MessageId,
        targetText: "short thread",
        messagePairs: 1,
      }),
    });

    try {
      const host = mounted.host;
      const scrollContainer = await waitForMessageScrollContainer(host);
      await waitForLayout();

      expect(scrollContainer.scrollHeight).toBeLessThanOrEqual(scrollContainer.clientHeight);

      scrollContainer.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -120,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();

      expect(document.body.textContent).not.toContain("Scroll to bottom");
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps user scroll position stable while new assistant content arrives", async () => {
    const initialSnapshot = createAssistantHeavySnapshot({ running: true });
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: initialSnapshot,
    });

    try {
      const host = mounted.host;
      const scrollContainer = await waitForMessageScrollContainer(host);
      await waitForAssistantRows(host, 18);
      await waitForImagesToLoad(host);

      await scrollMessageContainerTo(scrollContainer, 120);
      const scrollTopBeforeUpdate = scrollContainer.scrollTop;

      const updatedSnapshot: OrchestrationReadModel = {
        ...initialSnapshot,
        snapshotSequence: initialSnapshot.snapshotSequence + 1,
        threads: initialSnapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? (Object.assign({}, thread, {
                messages: [
                  ...thread.messages,
                  createAssistantMessage({
                    id: "msg-assistant-stream-update" as MessageId,
                    text: `${"new streamed output ".repeat(40).trim()}\n\n\`\`\`ts\nconst scroll = "stable";\n\`\`\``,
                    offsetSeconds: 999,
                  }),
                ],
                updatedAt: isoAt(999),
              }) as typeof thread)
            : thread,
        ),
        updatedAt: isoAt(999),
      };

      fixture.snapshot = updatedSnapshot;
      rpcFixture.updateThread(THREAD_ID);
      await waitForLayout();

      expect(Math.abs(scrollContainer.scrollTop - scrollTopBeforeUpdate)).toBeLessThanOrEqual(4);
    } finally {
      await mounted.cleanup();
    }
  });

  it("lets the scroll-to-bottom affordance recover the latest content after reading older messages", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: true }),
    });

    try {
      const host = mounted.host;
      const scrollContainer = await waitForMessageScrollContainer(host);
      await waitForAssistantRows(host, 18);

      await scrollMessageContainerTo(scrollContainer, 0);

      const scrollToBottomButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Scroll to bottom",
          ) as HTMLButtonElement | null,
        "Unable to find Scroll to bottom button.",
      );
      scrollToBottomButton.click();
      await waitForLayout();

      await expect
        .poll(
          () =>
            scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop,
          { timeout: 3_000 },
        )
        .toBeLessThanOrEqual(24);
    } finally {
      await mounted.cleanup();
    }
  });

  it("opens the project cwd for draft threads without a worktree path", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          availableEditors: ["vscode"],
        };
      },
    });

    try {
      await page.getByRole("button", { name: "Toggle workspace actions" }).click();
      const openButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.getAttribute("aria-label") === "Open in VS Code",
          ) as HTMLButtonElement | null,
        "Unable to find Open button.",
      );
      openButton.click();

      await vi.waitFor(
        () => {
          const openRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.shellOpenInEditor,
          );
          expect(openRequest).toMatchObject({
            _tag: WS_METHODS.shellOpenInEditor,
            cwd: "/repo/project",
            editor: "vscode",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("runs project scripts from local draft threads at the project cwd", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withProjectScripts(createDraftOnlySnapshot(), [
        {
          id: "lint",
          name: "Lint",
          command: "bun run lint",
          icon: "lint",
          runOnWorktreeCreate: false,
        },
      ]),
    });

    try {
      await page.getByRole("button", { name: "Toggle workspace actions" }).click();
      await page.getByRole("tab", { name: "Run", exact: true }).click();
      const runButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.title === "Run Lint",
          ) as HTMLButtonElement | null,
        "Unable to find Run Lint button.",
      );
      runButton.click();

      await vi.waitFor(
        () => {
          const openRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.terminalOpen,
          );
          expect(openRequest).toMatchObject({
            _tag: WS_METHODS.terminalOpen,
            threadId: THREAD_ID,
            cwd: "/repo/project",
            env: {
              TABS_PROJECT_ROOT: "/repo/project",
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );

      await vi.waitFor(
        () => {
          const writeRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.terminalWrite,
          );
          expect(writeRequest).toMatchObject({
            _tag: WS_METHODS.terminalWrite,
            threadId: THREAD_ID,
            data: " bun run lint\r",
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("runs project scripts from worktree draft threads at the worktree cwd", async () => {
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [THREAD_ID]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feature/draft",
          worktreePath: "/repo/worktrees/feature-draft",
          envMode: "worktree",
        },
      },
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: THREAD_ID,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: withProjectScripts(createDraftOnlySnapshot(), [
        {
          id: "test",
          name: "Test",
          command: "bun run test",
          icon: "test",
          runOnWorktreeCreate: false,
        },
      ]),
    });

    try {
      await page.getByRole("button", { name: "Toggle workspace actions" }).click();
      await page.getByRole("tab", { name: "Run", exact: true }).click();
      const runButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.title === "Run Test",
          ) as HTMLButtonElement | null,
        "Unable to find Run Test button.",
      );
      runButton.click();

      await vi.waitFor(
        () => {
          const openRequest = wsRequests.find(
            (request) => request._tag === WS_METHODS.terminalOpen,
          );
          expect(openRequest).toMatchObject({
            _tag: WS_METHODS.terminalOpen,
            threadId: THREAD_ID,
            cwd: "/repo/worktrees/feature-draft",
            env: {
              TABS_PROJECT_ROOT: "/repo/project",
              TABS_WORKTREE_PATH: "/repo/worktrees/feature-draft",
            },
          });
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles plan mode with Shift+Tab only while the composer is focused", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-target-hotkey" as MessageId,
        targetText: "hotkey target",
      }),
    });

    try {
      const initialModeButton = await waitForInteractionModeButton("Chat");
      expect(initialModeButton.title).toContain("click to plan first");

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();

      expect((await waitForInteractionModeButton("Chat")).title).toContain("click to plan first");

      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(
        async () => {
          expect((await waitForInteractionModeButton("Plan")).title).toContain(
            "click to build directly",
          );
        },
        { timeout: 8_000, interval: 16 },
      );

      composerEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      await vi.waitFor(
        async () => {
          expect((await waitForInteractionModeButton("Chat")).title).toContain(
            "click to plan first",
          );
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps removed terminal context pills removed when a new one is added", async () => {
    const removedLabel = "Terminal 1 lines 1-2";
    const addedLabel = "Terminal 2 lines 9-10";
    useComposerDraftStore.getState().addTerminalContext(
      SCOPED_THREAD_ID,
      createTerminalContext({
        id: "ctx-removed",
        terminalLabel: "Terminal 1",
        lineStart: 1,
        lineEnd: 2,
        text: "bun i\nno changes",
      }),
    );

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-terminal-pill-backspace" as MessageId,
        targetText: "terminal pill backspace target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const store = useComposerDraftStore.getState();
      const currentPrompt = store.draftsByThreadId[SCOPED_THREAD_ID]?.prompt ?? "";
      const nextPrompt = removeInlineTerminalContextPlaceholder(currentPrompt, 0);
      store.setPrompt(SCOPED_THREAD_ID, nextPrompt.prompt);
      store.removeTerminalContext(SCOPED_THREAD_ID, "ctx-removed");

      await vi.waitFor(
        () => {
          expect(
            useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID],
          ).toBeUndefined();
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      useComposerDraftStore.getState().addTerminalContext(
        SCOPED_THREAD_ID,
        createTerminalContext({
          id: "ctx-added",
          terminalLabel: "Terminal 2",
          lineStart: 9,
          lineEnd: 10,
          text: "git status\nOn branch main",
        }),
      );

      await vi.waitFor(
        () => {
          const draft = useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID];
          expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-added"]);
          expect(document.body.textContent).toContain(addedLabel);
          expect(document.body.textContent).not.toContain(removedLabel);
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("disables send when the composer only contains an expired terminal pill", async () => {
    const expiredLabel = "Terminal 1 line 4";
    useComposerDraftStore.getState().addTerminalContext(
      SCOPED_THREAD_ID,
      createTerminalContext({
        id: "ctx-expired-only",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 4,
        text: "",
      }),
    );

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-expired-pill-disabled" as MessageId,
        targetText: "expired pill disabled target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(expiredLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(true);
    } finally {
      await mounted.cleanup();
    }
  });

  it("warns when sending text while omitting expired terminal pills", async () => {
    const expiredLabel = "Terminal 1 line 4";
    useComposerDraftStore.getState().addTerminalContext(
      SCOPED_THREAD_ID,
      createTerminalContext({
        id: "ctx-expired-send-warning",
        terminalLabel: "Terminal 1",
        lineStart: 4,
        lineEnd: 4,
        text: "",
      }),
    );
    useComposerDraftStore
      .getState()
      .setPrompt(SCOPED_THREAD_ID, `yoo${INLINE_TERMINAL_CONTEXT_PLACEHOLDER}waddup`);

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-expired-pill-warning" as MessageId,
        targetText: "expired pill warning target",
      }),
    });

    try {
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(expiredLabel);
        },
        { timeout: 8_000, interval: 16 },
      );

      const sendButton = await waitForSendButton();
      expect(sendButton.disabled).toBe(false);
      sendButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain(
            "Expired terminal context omitted from message",
          );
          expect(document.body.textContent).not.toContain(expiredLabel);
          expect(document.body.textContent).toContain("yoowaddup");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows a pointer cursor for the running stop button", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-stop-button-cursor" as MessageId,
        targetText: "stop button cursor target",
        sessionStatus: "running",
      }),
    });

    try {
      const stopButton = await waitForElement(
        () => document.querySelector<HTMLButtonElement>('button[aria-label="Stop generation"]'),
        "Unable to find stop generation button.",
      );

      expect(getComputedStyle(stopButton).cursor).toBe("pointer");
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps the new thread selected after clicking the new-thread button", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-new-thread-test" as MessageId,
        targetText: "new thread selection test",
      }),
    });

    try {
      // Wait for the sidebar to render with the project.
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      // The route should change to a new draft thread ID.
      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.split("/").at(-1)! as ThreadId;

      // The composer editor should be present for the new draft thread.
      await waitForComposerEditor();

      // Simulate the snapshot sync arriving from the server after the draft
      // thread has been promoted to a server thread (thread.create + turn.start
      // succeeded). The snapshot now includes the new thread, and the sync
      // should clear the draft without disrupting the route.
      syncServerReadModelToAtoms(
        addThreadToSnapshot(fixture.snapshot, newThreadId),
        BROWSER_ENVIRONMENT_ID,
      );

      // Clear the draft now that the server thread exists (mirrors EventRouter behavior).
      useComposerDraftStore
        .getState()
        .clearDraftThread(scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, newThreadId));

      // The route should still be on the new thread — not redirected away.
      await waitForURL(
        mounted.router,
        (path) => path === newThreadPath,
        "New thread should remain selected after snapshot sync clears the draft.",
      );

      // The promoted thread's composer stays available.
      await expect.element(page.getByTestId("composer-editor")).toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps an existing empty server thread docked with one greeting", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });

    try {
      await expect
        .element(page.getByRole("heading", { name: "What should we build in Project?" }))
        .toBeVisible();
      expect(page.getByText("Send a message to start the conversation.").query()).toBeNull();
      await expect
        .element(page.getByTestId("composer-editor"))
        .toHaveAttribute(
          "aria-placeholder",
          "Ask anything, @tag files/folders, or use / to show available commands",
        );
      expect(mounted.host.querySelectorAll('[data-timeline-row-kind="message"]')).toHaveLength(0);

      const host = mounted.host;
      expect(await waitForMessageScrollContainer(host)).toBeInstanceOf(HTMLDivElement);
    } finally {
      await mounted.cleanup();
    }
  });

  it("folds away the default workspace rail when the companion pane opens", async () => {
    const mounted = await mountChatView({
      viewport: { name: "wide-companion", width: 1600, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
    });
    try {
      const workspace = page.getByRole("button", { name: "Toggle workspace actions" });
      const companion = page.getByRole("button", { name: "Toggle companion side panel" });
      await expect.element(workspace).toHaveAttribute("aria-expanded", "true");
      await companion.click();
      await expect.element(workspace).toHaveAttribute("aria-expanded", "false");
      await expect.element(page.getByTestId("composer-editor")).toBeVisible();
      await workspace.click();
      await expect.element(workspace).toHaveAttribute("aria-expanded", "true");
      await expect.element(page.getByRole("region", { name: "Workspace actions" })).toBeVisible();
    } finally {
      await mounted.cleanup();
    }
  });

  it("uses compact workspace actions with the sidebar open and widens only when collapsed", async () => {
    const mounted = await mountChatView({
      viewport: { name: "wide", width: 1600, height: 1000 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "workspace-width-test" as MessageId,
        targetText: "hi",
      }),
    });
    try {
      const toggle = page.getByRole("button", { name: "Toggle workspace actions" });
      if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
      await expect.element(page.getByRole("region", { name: "Workspace actions" })).toBeVisible();
      const rail = document.querySelector<HTMLElement>(".workspace-actions-rail")!;
      await expect.poll(() => Math.round(rail.getBoundingClientRect().width)).toBe(300);
      await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
      await expect.poll(() => Math.round(rail.getBoundingClientRect().width)).toBe(330);
      await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
      await expect.poll(() => Math.round(rail.getBoundingClientRect().width)).toBe(300);
    } finally {
      await mounted.cleanup();
    }
  });

  it("anchors workspace actions above the composer without moving when an error appears", async () => {
    const mounted = await mountChatView({
      viewport: { name: "wide-error", width: 1600, height: 1100 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "workspace-anchor-test" as MessageId,
        targetText: "hi",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          availableEditors: ["file-manager"],
        };
      },
    });
    try {
      const toggle = page.getByRole("button", { name: "Toggle workspace actions" });
      await expect.element(toggle).toBeVisible();
      if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
      await expect.element(page.getByRole("region", { name: "Workspace actions" })).toBeVisible();
      const rail = document.querySelector<HTMLElement>(".workspace-actions-rail")!;
      const top = rail.getBoundingClientRect().top;
      setThreadErrorInAtoms(
        THREAD_ID,
        "Provider turn failed for positioning test",
        BROWSER_ENVIRONMENT_ID,
      );
      await expect
        .element(page.getByText("Provider turn failed for positioning test"))
        .toBeVisible();
      expect(rail.getBoundingClientRect().top).toBe(top);
      const rootBounds = document.querySelector(".chat-workspace-root")!.getBoundingClientRect();
      const warning = document.querySelector(".chat-status-area")!.querySelector('[role="alert"]')!;
      const warningBounds = warning.getBoundingClientRect();
      expect(
        Math.abs(
          (warningBounds.left + warningBounds.right) / 2 - (rootBounds.left + rootBounds.right) / 2,
        ),
      ).toBeLessThanOrEqual(1);

      const composer = document.querySelector('[data-chat-composer-card="true"]')!;
      expect(rail.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        composer.getBoundingClientRect().top - 12,
      );
      await page.screenshot({ path: "__screenshots__/workspace-actions/error-anchor.png" });
      const folder = page.getByRole("button", { name: "Open project folder", exact: true });
      await folder.click();
      await expect
        .poll(() => wsRequests.find((request) => request._tag === WS_METHODS.shellOpenInEditor))
        .toMatchObject({ editor: "file-manager" });
      await page.getByRole("button", { name: "Close workspace card", exact: true }).click();
      await expect
        .poll(() => page.getByRole("region", { name: "Workspace actions" }).query())
        .toBeNull();
      await page.getByRole("button", { name: "Toggle workspace actions" }).click();
      await expect.element(page.getByRole("region", { name: "Workspace actions" })).toBeVisible();
      await page.getByRole("button", { name: "Dismiss error", exact: true }).click();
      await expect
        .element(page.getByText("Provider turn failed for positioning test"))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows the project greeting and composer for a brand-new local draft thread", async () => {
    const mounted = await mountChatView({
      viewport: { name: "workspace-actions-greeting", width: 1600, height: 1000 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-compact-draft-test" as MessageId,
        targetText: "compact draft target",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
        };
      },
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton, { timeout: 8_000 }).toBeInTheDocument();
      await newThreadButton.click();

      await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new compact draft thread UUID.",
      );

      const composerEditor = await waitForComposerEditor();
      await expect
        .element(page.getByText("What should we build in Project?"), { timeout: 8_000 })
        .toBeVisible();
      const workspaceToggle = page.getByRole("button", { name: "Toggle workspace actions" });
      if (workspaceToggle.element().getAttribute("aria-expanded") !== "true") {
        await workspaceToggle.click();
      }
      const greeting = page.getByRole("heading", { name: "What should we build in Project?" });
      const rail = page.getByRole("complementary", { name: "Workspace action rail" });
      await expect
        .poll(() => greeting.element().getBoundingClientRect().right)
        .toBeLessThanOrEqual(rail.element().getBoundingClientRect().left);
      expect(page.getByText("Send a message to start the conversation.").query()).toBeNull();
      expect(composerEditor.getBoundingClientRect().height).toBeLessThan(200);
      const send = document.querySelector<HTMLButtonElement>(
        '[data-workspace-action="send-message"]',
      )!;
      // Send later sits behind "+" in the composer's own row; send shares a control with the mic.
      const moreTools = document.querySelector<HTMLButtonElement>(
        '[aria-label="More: attach, send later"]',
      )!;
      expect(moreTools.closest('[data-chat-composer-footer="true"]')).toBeTruthy();
      expect(send.closest('[role="group"][aria-label="Speak or send"]')).toBeTruthy();
      expect(send.closest(".composer-send-actions")!.querySelectorAll("button")).toHaveLength(1);
      const newThreadFace = document.querySelector<HTMLElement>(".new-thread-action-face")!;
      const newThreadLabel = newThreadFace.querySelector<HTMLElement>("[data-new-thread-label]")!;
      const newThreadHint = newThreadFace.querySelector<HTMLElement>("kbd")!;
      expect(newThreadHint).not.toBeNull();
      expect(newThreadHint.textContent).toBe(
        isMacPlatform(navigator.platform) ? "⇧⌘O" : "CtrlShiftO",
      );
      expect(getComputedStyle(newThreadLabel).fontWeight).toBe("400");
      expect(
        newThreadLabel.getBoundingClientRect().left - newThreadFace.getBoundingClientRect().left,
      ).toBeLessThan(48);
      if (newThreadHint) {
        expect(newThreadLabel.getBoundingClientRect().right).toBeLessThanOrEqual(
          newThreadHint.getBoundingClientRect().left,
        );
      }

      await page.screenshot({
        path: "__screenshots__/workspace-actions/themed-thread-composer.png",
      });

      const originalTheme = snapshotThemeState();
      try {
        for (const theme of ["true-black", "tabs-light"] as const) {
          previewTheme(theme);
          await waitForLayout();
          await page.getByRole("button", { name: "New thread", exact: true }).hover();
          await page.screenshot({
            path: `__screenshots__/workspace-actions/thread-composer-${theme}.png`,
          });
          // The hover look is in the page capture above. Moving off the button
          // lets its transition finish, so the element capture can settle even
          // on a busy machine instead of timing out waiting for it to stop.
          await page.getByRole("button", { name: "New thread", exact: true }).unhover();
          await waitForLayout();
          await page.screenshot({
            element: page.getByRole("button", { name: "New thread", exact: true }).element(),
            path: `__screenshots__/workspace-actions/new-thread-${theme}.png`,
          });
        }
      } finally {
        restoreThemeSnapshot(originalTheme);
      }

      // Where the agent runs is a row inside the composer card, under the prompt.
      const card = composerEditor.closest('[data-chat-composer-card="true"]')!;
      const workspaceRow = card.querySelector<HTMLElement>(".composer-workspace")!;
      expect(workspaceRow).toBeTruthy();
      expect(workspaceRow.querySelector('[data-chat-workspace-controls="true"]')).toBeTruthy();
      expect(workspaceRow.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        composerEditor.getBoundingClientRect().bottom,
      );
      expect(workspaceRow.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        card.getBoundingClientRect().bottom,
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("restores an unsent draft from its legacy link", async () => {
    const staleDraftThreadId = "11111111-1111-4111-8111-111111111111" as ThreadId;
    useComposerDraftStore.setState({
      draftThreadsByThreadId: {
        [staleDraftThreadId]: {
          projectId: PROJECT_ID,
          createdAt: NOW_ISO,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          envMode: "local",
        },
      },
      draftsByThreadId: {},
      projectDraftThreadIdByProjectId: {
        [PROJECT_ID]: staleDraftThreadId,
      },
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-bootstrap-stale-draft" as MessageId,
        targetText: "bootstrap thread target",
      }),
      initialEntry: `/${staleDraftThreadId}`,
    });

    try {
      await waitForURL(
        mounted.router,
        (path) => path === `/${BROWSER_ENVIRONMENT_ID}/${staleDraftThreadId}`,
        "Route should retain the saved draft in its owning environment.",
      );
      await waitForComposerEditor();
      expect(
        useComposerDraftStore.getState().draftThreadsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, staleDraftThreadId)
        ],
      ).toBeDefined();
    } finally {
      await mounted.cleanup();
    }
  });

  it("snapshots sticky codex settings into a new draft thread", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        codex: makeAppModelSelection(
          "codex",
          "gpt-5.3-codex",
          typedOptionsToSelections({
            reasoningEffort: "medium",
            fastMode: true,
          }),
        ),
      },
      stickyActiveProvider: "codex",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-sticky-codex-traits-test" as MessageId,
        targetText: "sticky codex traits test",
      }),
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.split("/").at(-1)! as ThreadId;

      expect(
        useComposerDraftStore.getState().draftsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, newThreadId)
        ],
      ).toMatchObject({
        modelSelectionByProvider: {
          codex: makeAppModelSelection(
            "codex",
            "gpt-5.3-codex",
            typedOptionsToSelections({
              reasoningEffort: "medium",
              fastMode: true,
            }),
          ),
        },
        activeProvider: "codex",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("hydrates the provider alongside a sticky claude model", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        claudeAgent: makeAppModelSelection(
          "claudeAgent",
          "claude-opus-4-6",
          typedOptionsToSelections({
            effort: "max",
            fastMode: true,
          }),
        ),
      },
      stickyActiveProvider: "claudeAgent",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-sticky-claude-model-test" as MessageId,
        targetText: "sticky claude model test",
      }),
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new sticky claude draft thread UUID.",
      );
      const newThreadId = newThreadPath.split("/").at(-1)! as ThreadId;

      expect(
        useComposerDraftStore.getState().draftsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, newThreadId)
        ],
      ).toMatchObject({
        modelSelectionByProvider: {
          claudeAgent: makeAppModelSelection(
            "claudeAgent",
            "claude-opus-4-6",
            typedOptionsToSelections({
              effort: "max",
              fastMode: true,
            }),
          ),
        },
        activeProvider: "claudeAgent",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("falls back to defaults when no sticky composer settings exist", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-default-codex-traits-test" as MessageId,
        targetText: "default codex traits test",
      }),
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const newThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID.",
      );
      const newThreadId = newThreadPath.split("/").at(-1)! as ThreadId;

      expect(
        useComposerDraftStore.getState().draftsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, newThreadId)
        ],
      ).toBeUndefined();
    } finally {
      await mounted.cleanup();
    }
  });

  it("prefers draft state over sticky composer settings and defaults", async () => {
    useComposerDraftStore.setState({
      stickyModelSelectionByProvider: {
        codex: makeAppModelSelection(
          "codex",
          "gpt-5.3-codex",
          typedOptionsToSelections({
            reasoningEffort: "medium",
            fastMode: true,
          }),
        ),
      },
      stickyActiveProvider: "codex",
    });

    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-draft-codex-traits-precedence-test" as MessageId,
        targetText: "draft codex traits precedence test",
      }),
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();

      await newThreadButton.click();

      const threadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a sticky draft thread UUID.",
      );
      const threadId = threadPath.split("/").at(-1)! as ThreadId;

      expect(
        useComposerDraftStore.getState().draftsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, threadId)
        ],
      ).toMatchObject({
        modelSelectionByProvider: {
          codex: makeAppModelSelection(
            "codex",
            "gpt-5.3-codex",
            typedOptionsToSelections({
              reasoningEffort: "medium",
              fastMode: true,
            }),
          ),
        },
        activeProvider: "codex",
      });

      useComposerDraftStore.getState().setModelSelection(
        scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, threadId),
        makeAppModelSelection(
          "codex",
          "gpt-5.4",
          typedOptionsToSelections({
            reasoningEffort: "low",
            fastMode: true,
          }),
        ),
      );

      await newThreadButton.click();

      await waitForURL(
        mounted.router,
        (path) => path === threadPath,
        "New-thread should reuse the existing project draft thread.",
      );
      expect(
        useComposerDraftStore.getState().draftsByThreadId[
          scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, threadId)
        ],
      ).toMatchObject({
        modelSelectionByProvider: {
          codex: makeAppModelSelection(
            "codex",
            "gpt-5.4",
            typedOptionsToSelections({
              reasoningEffort: "low",
              fastMode: true,
            }),
          ),
        },
        activeProvider: "codex",
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("creates a new thread from the global chat.new shortcut", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-chat-shortcut-test" as MessageId,
        targetText: "chat shortcut test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.new",
              shortcut: {
                key: "o",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      await waitForNewThreadShortcutLabel();
      await waitForServerConfigToApply();
      const composerEditor = await waitForComposerEditor();
      composerEditor.focus();
      await waitForLayout();
      await triggerChatNewShortcutUntilPath(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a new draft thread UUID from the shortcut.",
      );
    } finally {
      await mounted.cleanup();
    }
  });
  it("creates a fresh draft after the previous draft thread is promoted", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-user-promoted-draft-shortcut-test" as MessageId,
        targetText: "promoted draft shortcut test",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          keybindings: [
            {
              command: "chat.new",
              shortcut: {
                key: "o",
                metaKey: false,
                ctrlKey: false,
                shiftKey: true,
                altKey: false,
                modKey: true,
              },
              whenAst: {
                type: "not",
                node: { type: "identifier", name: "terminalFocus" },
              },
            },
          ],
        };
      },
    });

    try {
      const newThreadButton = page.getByRole("button", { name: /New thread/i }).first();
      await expect.element(newThreadButton).toBeInTheDocument();
      await waitForNewThreadShortcutLabel();
      await waitForServerConfigToApply();
      await newThreadButton.click();

      const promotedThreadPath = await waitForURL(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path),
        "Route should have changed to a promoted draft thread UUID.",
      );
      const promotedThreadId = promotedThreadPath.split("/").at(-1)! as ThreadId;

      syncServerReadModelToAtoms(
        addThreadToSnapshot(fixture.snapshot, promotedThreadId),
        BROWSER_ENVIRONMENT_ID,
      );
      useComposerDraftStore
        .getState()
        .clearDraftThread(scopedComposerThreadId(BROWSER_ENVIRONMENT_ID, promotedThreadId));

      const freshThreadPath = await triggerChatNewShortcutUntilPath(
        mounted.router,
        (path) => UUID_ROUTE_RE.test(path) && path !== promotedThreadPath,
        "Shortcut should create a fresh draft instead of reusing the promoted thread.",
      );
      expect(freshThreadPath).not.toBe(promotedThreadPath);
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps long proposed plans lightweight until the user expands them", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotWithLongProposedPlan(),
    });

    try {
      await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Expand plan",
          ) as HTMLButtonElement | null,
        "Unable to find Expand plan button.",
      );

      expect(document.body.textContent).not.toContain("deep hidden detail only after expand");

      const expandButton = await waitForElement(
        () =>
          Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "Expand plan",
          ) as HTMLButtonElement | null,
        "Unable to find Expand plan button.",
      );
      expandButton.click();

      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("deep hidden detail only after expand");
        },
        { timeout: 8_000, interval: 16 },
      );
    } finally {
      await mounted.cleanup();
    }
  });
});
