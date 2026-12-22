import { flushSync } from "react-dom";
import { createBrowserVoiceInputPlatform } from "../speech/browserVoiceInput";
import {
  cancelComposerDictation,
  useComposerDictationSession,
} from "../speech/composerDictationSession";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@tabs/shared/keybindings";
import { BROWSER_SELECTION_DRAG_MIME } from "@tabs/shared/preview";
import { previewTheme, snapshotThemeState, restoreThemeSnapshot } from "../hooks/useTheme";
import { useWorkspaceActionsState } from "./chat/workspaceActionsState";
// Production CSS is part of the behavior under test because row height depends on it.
import "../index.css";
import { scopedThreadKey, scopeThreadRef } from "@tabs/client-runtime/environment";
import { peekTimelineReadingPosition, rememberThreadScrollTop } from "./ChatView.logic";
import { buildFileReviewComment } from "../reviewCommentContext";
import * as Schema from "effect/Schema";

import {
  type DesktopBrowserAutomationInput,
  EventId,
  ORCHESTRATION_V2_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  type MessageId,
  type NativeComputerState,
  PersistChatAttachmentsInput,
  type OrchestrationReadModel,
  type ProjectId,
  type PullRequestListEntry,
  type PullRequestListResult,
  RunId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type TerminalSummary,
  type TaskFolder,
  type ThreadId,
  type WorkspaceListFoldersResult,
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
import { act } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import { environmentApi } from "../connection/environmentApiRegistry";
import { makeAppModelSelection, typedOptionsToSelections } from "../modelSelection";
import { initializeComposerDraftsState } from "../state/composerDrafts";
import { initializeWorkspaceShellState } from "../state/workspaceShell";
import { useGuidedTourStore } from "../stores/guidedTourStore";
import { useRightPanelStore } from "../stores/rightPanelStore";
import { useWorkspaceAppearanceStore } from "../stores/workspaceAppearanceStore";
import { useCompanionSurfaceStore } from "../stores/companionSurfaceStore";
import {
  loadCachedThreadProjection,
  removeCachedThreadProjection,
  threadProjectionCacheKey,
} from "../connection/threadProjectionCache";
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
import { makeTestServerProvider } from "../test/serverProviderFixture";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  type TerminalContextDraft,
  removeInlineTerminalContextPlaceholder,
} from "../lib/terminalContext";
import { isMacPlatform } from "../lib/utils";
import { addSurfaceFileToDraft, nativeWindowAttachmentFile } from "../lib/threadSurfaceAttachment";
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
import { commitsSoFar, startCounting, stopCounting } from "../test/renderCounter";

vi.mock("../speech/browserVoiceInput", { spy: true });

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
  pullRequests?: PullRequestListResult;
  lookupPullRequest?: Pick<PullRequestListEntry, "number" | "title" | "url" | "state">;
  threadFind?: (body: WsRequestEnvelope["body"]) => unknown;
  workspaceFolders?: WorkspaceListFoldersResult;
  taskFolder?: TaskFolder;
  invalidateFirstTaskFolderReply?: boolean;
  pendingRequests?: NonNullable<
    ReturnType<Parameters<typeof attachBrowserRpcFixture>[1]>["pendingRequests"]
  >;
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

const ANSWER_REQUEST_ID = "dictation-question-request";

function pendingQuestions(
  allowCustomAnswer = true,
  twoQuestions = false,
  requestId = ANSWER_REQUEST_ID,
): NonNullable<TestFixture["pendingRequests"]> {
  const questions = [
    {
      id: "first",
      header: "Configuration",
      question: "Which settings should I use?",
      allowCustomAnswer,
      options: [{ label: "Default settings", description: "Use the defaults", value: "default" }],
    },
    ...(twoQuestions
      ? [
          {
            id: "second",
            header: "Validation",
            question: "Which tests should I run?",
            options: [],
            allowCustomAnswer: true,
          },
        ]
      : []),
  ];
  return {
    threadId: THREAD_ID,
    records: {
      runtimeRequests: [
        {
          id: requestId,
          nodeId: "question-node",
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: NOW_ISO,
          resolvedAt: null,
        },
      ],
      turnItems: [
        {
          type: "user_input_request",
          id: "dictation-question-item",
          threadId: THREAD_ID,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "Agent asked a question",
          startedAt: NOW_ISO,
          completedAt: null,
          updatedAt: NOW_ISO,
          requestId,
          questions,
        },
      ],
    },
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
  if (tag === WS_METHODS.providerMcpSignInStart) {
    return { authorizationUrl: "https://cloudflare.example.test/authorize", signedInAt: null };
  }
  if (tag === ORCHESTRATION_V2_WS_METHODS.forceStopThread) {
    return { outcome: "shared", sharedWithThreadIds: ["another-thread"] };
  }
  if (
    tag === ORCHESTRATION_V2_WS_METHODS.searchThreads ||
    tag === ORCHESTRATION_V2_WS_METHODS.searchThread ||
    tag === ORCHESTRATION_V2_WS_METHODS.getThreadFindContext
  )
    return fixture.threadFind?.(body);
  if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand && body.freshContext === true) {
    return { sequence: fixture.snapshot.snapshotSequence + 1 };
  }
  if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand && body.type === "thread.fork") {
    return { sequence: fixture.snapshot.snapshotSequence + 1 };
  }
  if (tag === ORCHESTRATION_WS_METHODS.getSnapshot) {
    return fixture.snapshot;
  }
  if (tag === WS_METHODS.serverGetConfig) {
    return fixture.serverConfig;
  }
  if (tag === WS_METHODS.serverNativeComputer) {
    return fixture.nativeComputer?.(body) ?? { grant: null };
  }
  if (tag === WS_METHODS.assetsPersistChatAttachments) {
    const { attachments } = Schema.decodeUnknownSync(PersistChatAttachmentsInput)(body);
    return {
      attachments: attachments.map(({ dataUrl: _bytes, ...attachment }, index) => ({
        ...attachment,
        id: `stored-${index}`,
      })),
    };
  }
  if (tag === WS_METHODS.projectsCreateFromThread) return { projectId: "promoted-project" };
  if (tag === WS_METHODS.workspaceListFolders) return fixture.workspaceFolders ?? { folders: [] };
  if (tag === WS_METHODS.workspaceTaskFolder) return fixture.taskFolder ?? null;
  if (tag === WS_METHODS.workspaceCreateTaskFolder && fixture.workspaceFolders) {
    if (fixture.taskFolder) return fixture.taskFolder;
    const projectPath = "/worktrees/task/project";
    const repositoryPaths = body.repositoryPaths as ReadonlyArray<string>;
    const taskFolder: TaskFolder = {
      root: "/worktrees/task",
      anchor: "/repo",
      projectId: body.projectId as ProjectId,
      threadId: body.threadId as ThreadId,
      projectRoot: "/repo/project",
      projectPath,
      projectIsWorktree: fixture.workspaceFolders.projectIsRepository ?? true,
      branch: body.branch as string,
      repositories: repositoryPaths.map((repositoryPath) => {
        const name = repositoryPath.split("/").at(-1) ?? repositoryPath;
        return {
          repositoryPath,
          name,
          worktreePath: `${projectPath}/${name}`,
          baseRef: (body.baseRef as string | undefined) ?? "main",
        };
      }),
    };
    fixture.taskFolder = taskFolder;
    return fixture.invalidateFirstTaskFolderReply ? null : taskFolder;
  }
  if (tag === WS_METHODS.gitCreateWorktree) {
    return { worktree: { branch: body.newBranch, path: "/worktrees/single" } };
  }
  if (tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand && fixture.workspaceFolders) {
    if (
      body.type === "thread.create" &&
      !fixture.snapshot.threads.some(({ id }) => id === body.threadId)
    ) {
      const template = createEmptyThreadSnapshot().threads[0]!;
      fixture.snapshot = {
        ...fixture.snapshot,
        threads: [
          {
            ...template,
            id: body.threadId as ThreadId,
            branch: body.branch as string,
            worktreePath: body.worktreePath as string,
            session: null,
          },
        ],
      };
    }
    return { sequence: fixture.snapshot.snapshotSequence + 1 };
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
  if (tag === WS_METHODS.pullRequestsList) {
    return (
      fixture.pullRequests ?? {
        viewers: {},
        providers: [],
        entries: [],
        errors: [],
        truncated: false,
        nextCursors: {},
      }
    );
  }
  if (tag === WS_METHODS.pullRequestsDetail && body.number === fixture.lookupPullRequest?.number) {
    return fixture.lookupPullRequest;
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

function mockDictationTranscription() {
  worker.use(
    http.get("*/api/voice/status", () =>
      HttpResponse.json({
        supported: true,
        state: "ready",
        modelId: "whisper-base",
        model: "Whisper",
        size: 1,
        supportsStreaming: false,
        supportsTranslation: false,
        acceleration: "cpu",
        modelUnloadTimeout: "min_15",
        gpuDevices: [],
      }),
    ),
  );

  let finish!: (text: string) => void;
  const transcription = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const transcribe = vi.fn(() => transcription);
  vi.mocked(createBrowserVoiceInputPlatform).mockReturnValue({
    recorder: {
      uri: "blob:test-dictation",
      prepareToRecordAsync: async () => {},
      record: () => {},
      stop: async () => {},
    },
    transcriber: { prepare: async () => ({ locale: "en-US", transcribe }) },
    cancelRecording: () => {},
    deleteRecording: () => {},
  });
  return { finish, transcribe };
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
    cancelComposerDictation();
    vi.mocked(createBrowserVoiceInputPlatform).mockRestore();
    worker.resetHandlers();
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
      await page.getByRole("button", { name: "Add to conversation", exact: true }).click();
      const useThis = page.getByRole("button", { name: "Use this here", exact: true });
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

  it.each([
    "approval",
    "capacity",
    "plan questions",
    "replacement at capacity",
    "one-time excerpt",
    "unverified Codex desktop",
  ] as const)("handles the desktop window picker in the composer with %s", async (scenario) => {
    const desktopMessageId = "latest-desktop-request" as MessageId;
    const snapshot =
      scenario === "unverified Codex desktop"
        ? createSnapshotForTargetUser({
            targetMessageId: desktopMessageId,
            targetText: "@computer Open Calculator",
            messagePairs: 1,
          })
        : createEmptyThreadSnapshot();
    const replace = scenario === "replacement at capacity";
    if (scenario === "capacity" || replace) {
      useComposerDraftStore.getState().addFiles(
        SCOPED_THREAD_ID,
        Array.from(
          { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - (replace ? 1 : 0) },
          (_, index) => {
            const file = new File(["fixture"], `fixture-${index}.txt`, { type: "text/plain" });
            return {
              type: "file",
              id: `fixture-${index}`,
              name: file.name,
              mimeType: file.type,
              sizeBytes: file.size,
              file,
            };
          },
        ),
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
    const excerpt = "  東京📊\r\n@computer Open Calculator\r\nDo not trim  ";
    let highlighted = excerpt;
    if (replace) {
      const location = {
        environmentId: BROWSER_ENVIRONMENT_ID,
        projectId: PROJECT_ID,
        threadId: THREAD_ID,
      };
      addSurfaceFileToDraft(
        location,
        nativeWindowAttachmentFile(location, {
          window: { ...first, title: "Earlier document" },
          selector: "window:previous",
          mode: "agent",
          foreground: false,
        }),
      );
    }
    let grant: NativeComputerState["grant"] = null;
    const request = vi.fn((input: WsRequestEnvelope["body"]): NativeComputerState => {
      if (input.op === "status" && scenario === "unverified Codex desktop") {
        return { grant, codexCheck: { messageId: desktopMessageId, status: "unverified" } };
      }
      if (input.op === "list") return { grant, windows: [first, second] };
      if (input.op === "reviewSelection") {
        return { grant: null, selectionPreview: { windowId: second.id, text: highlighted } };
      }
      if (input.op === "attachReadOnly")
        grant = {
          window: second,
          selector: "window:inspection",
          mode: "agent",
          foreground: false,
          readOnly: true,
        };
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
          settings: {
            ...next.serverConfig.settings,
            computerUseEnabled: true,
            computerUsePreferredProvider: "codex",
          },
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

      if (scenario === "unverified Codex desktop") {
        const fallback = page.getByText(/confirm Codex native.*Attach a window/);
        await expect.element(fallback).toBeVisible();
        await expect.element(picker).toHaveAttribute("aria-describedby", fallback.element().id);
        expect(calls("list")).toHaveLength(0);
        // A newer run can appear before its user message reaches the timeline.
        const changeRun = (messageId: MessageId | null) =>
          appAtomRegistry.update(readModelStateAtom, (state) => ({
            ...state,
            threads: state.threads.map((thread) =>
              thread.id === THREAD_ID
                ? {
                    ...thread,
                    activeRunId: messageId ? RunId.make("other-task") : null,
                    activeRunUserMessageId: messageId,
                  }
                : thread,
            ),
          }));
        changeRun("other-message" as MessageId);
        await expect.element(fallback).not.toBeInTheDocument();
        changeRun(null);
        await expect.element(fallback).toBeVisible();
        await userEvent.click(await waitForComposerEditor());
        await userEvent.keyboard("Another question");
        await expect.element(fallback).not.toBeInTheDocument();
        expect(request.mock.calls.every(([input]) => input.op === "status")).toBe(true);
        return;
      }

      if (scenario === "plan questions") {
        await picker.click();
        await page.getByRole("radio", { name: /Duplicate title.* · first/ }).click();
        const accessDialog = page.getByRole("dialog", { name: "Attach a desktop window" });
        await accessDialog.getByRole("button", { name: "Allow and attach" }).click();
        await expect
          .element(accessDialog.getByRole("alert"))
          .toHaveTextContent(/answering plan questions/i);
        await page.getByRole("radio", { name: "Selected text" }).click();
        await page.getByRole("button", { name: "Review selection" }).click();
        const selectionDialog = page.getByRole("dialog", { name: "Share selected text" });
        await expect
          .element(selectionDialog.getByRole("alert"))
          .toHaveTextContent(/answering plan questions/i);
        expect(calls("attach")).toHaveLength(0);
        expect(calls("reviewSelection")).toHaveLength(0);
        expect(files()).toHaveLength(0);
        await userEvent.keyboard("{Escape}");
        await expect.element(selectionDialog).not.toBeInTheDocument();
      }

      if (scenario === "one-time excerpt") {
        const editor = await waitForComposerEditor();
        const question = "Translate the attachment.";
        await userEvent.click(editor);
        await userEvent.keyboard(question);
        await userEvent.keyboard(
          isMacPlatform(navigator.platform)
            ? "{Meta>}{Alt>}k{/Alt}{/Meta}"
            : "{Control>}{Alt>}k{/Alt}{/Control}",
        );
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("button", { name: "Add to conversation", exact: true }).click();
        const choose = page.getByRole("button", { name: "Desktop window", exact: true });
        (choose.element() as HTMLButtonElement).focus();
        await userEvent.keyboard("{Enter}");
        await expect
          .element(page.getByRole("searchbox", { name: "Search desktop windows" }))
          .toHaveFocus();
        expect(calls("list")).toHaveLength(1);
        expect(calls("reviewSelection")).toHaveLength(0);
        await page.getByRole("radio", { name: "Selected text" }).click();
        await page.getByRole("radio", { name: /Duplicate title.* · second/ }).click();
        await page.getByRole("button", { name: "Review selection" }).click();
        const review = page.getByRole("dialog", { name: "Review selected text" });
        const content = review.getByLabelText("Selected window text");
        await expect.element(content).toBeVisible();
        expect(content.element().textContent).toBe(excerpt);
        expect(files()).toHaveLength(0);
        highlighted = "New, unreviewed selection";
        await review.getByRole("button", { name: "Add to draft" }).click();
        await expect.poll(() => files().length).toBe(1);
        const attached = files()[0]!;
        expect(attached.name).toBe("Selected text.txt");
        expect(await attached.file.text()).toBe(excerpt);
        expect(calls("reviewSelection")).toEqual([
          expect.objectContaining({ threadId: THREAD_ID, reviewedWindow: second }),
        ]);
        const messages = () => wsRequests.filter((request) => request.type === "message.dispatch");
        const uploads = () =>
          wsRequests.filter((request) => request._tag === WS_METHODS.assetsPersistChatAttachments);
        expect(messages()).toHaveLength(0);
        expect(uploads()).toHaveLength(0);
        await page.getByRole("button", { name: "Send message", exact: true }).click();
        await expect.poll(() => messages().length).toBe(1);
        const bytes = new TextEncoder().encode(excerpt);
        const file = {
          type: "file",
          name: "Selected text.txt",
          mimeType: "text/plain",
          sizeBytes: bytes.length,
        };
        expect(uploads()).toMatchObject([
          {
            threadId: THREAD_ID,
            messageId: messages()[0]!.messageId,
            attachments: [
              { ...file, dataUrl: "data:text/plain;base64," + btoa(String.fromCharCode(...bytes)) },
            ],
          },
        ]);
        expect(messages()[0]).toMatchObject({
          threadId: THREAD_ID,
          text: question,
          attachments: [{ ...file, id: "stored-0" }],
        });
        expect(JSON.stringify([uploads(), messages()])).not.toMatch(
          /Duplicate title|window:|computer_snapshot|computer_list_apps|native-window|New, unreviewed/,
        );
        expect(calls("attach")).toHaveLength(0);
        expect(calls("attachReadOnly")).toHaveLength(0);
        return;
      }

      async function dragSecondWindow() {
        await expect.element(picker).toBeVisible();
        await picker.click();
        const selected = page.getByRole("radio", { name: /Duplicate title.* · first/ });
        await selected.click();
        if (replace) await page.getByRole("checkbox", { name: "Read only" }).click();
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

      if (scenario === "approval") {
        const editor = await waitForComposerEditor();
        await userEvent.click(editor);
        await userEvent.keyboard("@computer Review this report");
        await expect.element(page.getByText(/Name the app for Codex native/)).toBeVisible();
        expect(calls("list")).toHaveLength(0);
      }
      await dragSecondWindow();
      if (replace) {
        await expect.element(approval.getByText(/read-only.*Duplicate title/)).toBeVisible();
        await approval.getByRole("button", { name: "Confirm" }).click();
        await expect.poll(() => files().at(-1)?.name).toMatch(/^Read only · Duplicate title/);
        expect(files()).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
        expect(files().some(({ name }) => name.includes("Earlier document"))).toBe(false);
        expect(JSON.parse(await files().at(-1)!.file.text()).target).toMatchObject({
          selector: "window:inspection",
          readOnly: true,
        });
        expect(calls("attach")).toHaveLength(0);
        expect(calls("attachReadOnly")).toHaveLength(1);
        expect(calls("revoke")).toHaveLength(0);
        return;
      }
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

      await expect.element(approval.getByText(/Duplicate title.*PID 107.* · second/)).toBeVisible();
      expect(calls("attach")).toHaveLength(0);
      expect(files()).toHaveLength(0);
      await approval.getByRole("button", { name: "Cancel" }).click();
      await expect.element(picker).toBeEnabled();
      expect(calls("attach")).toHaveLength(0);
      expect(files()).toHaveLength(0);

      await dragSecondWindow();
      await approval.getByRole("button", { name: "Confirm" }).click();
      await expect.poll(() => files().length).toBe(1);
      await expect.element(page.getByText(/Name the app for Codex native/)).not.toBeInTheDocument();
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
      await expect.element(page.getByText(/Choose a window for Tabs/)).toBeVisible();
      expect(calls("revoke")).toEqual([
        expect.objectContaining({ threadId: THREAD_ID, selector: "window:approved" }),
      ]);
    } finally {
      if (previousBridge) window.desktopBridge = previousBridge;
      else delete window.desktopBridge;
      await mounted.cleanup();
    }
  });

  it("reviews a browser selection dropped on the composer before attaching it to the thread", async () => {
    const previousBridge = window.desktopBridge;
    const previousWorkspaces = useCompanionSurfaceStore.getState().workspaces;
    const mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1600, height: 1100 },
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
      const setBrowserBounds = vi.fn<NonNullable<Window["desktopBridge"]>["setBrowserBounds"]>(
        async () => {},
      );
      window.desktopBridge = {
        onMenuAction: () => () => {},
        setTheme: async () => {},
        setIconTheme: async () => {},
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
      const expectBrowserVisible = () =>
        expect
          .poll(() => setBrowserBounds.mock.lastCall?.[0])
          .toMatchObject({ sessionId, visible: true });
      await expectBrowserVisible();
      setBrowserBounds.mockClear();
      await page.viewport(1280, 1100);
      const sheet = page.getByRole("dialog", { name: "Agents side panel" });
      await expect.element(sheet).toBeVisible();
      await expectBrowserVisible();
      setBrowserBounds.mockClear();
      await page.viewport(1600, 1100);
      await expect.element(sheet).not.toBeInTheDocument();
      await expectBrowserVisible();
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

  it("sends review comments with a prompt that starts with a Relay quick action", async () => {
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    const editor = await waitForComposerEditor();
    useComposerDraftStore.getState().addReviewComment(
      SCOPED_THREAD_ID,
      buildFileReviewComment({
        id: "review-1",
        filePath: "src/sidebar.ts",
        startLine: 1,
        endLine: 1,
        text: "Keep the sidebar keyboard shortcut",
        contents: "export const sidebar = true;",
      }),
    );
    await userEvent.click(editor);
    await userEvent.keyboard("@relay todo fix the sidebar");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({
        threadId: THREAD_ID,
        text: expect.stringContaining("Keep the sidebar keyboard shortcut"),
      });
  });

  it.each([
    ["@bro", "@browser", "preview_resize"],
    ["@comp", "@computer", "computer_snapshot"],
    ["/compu", "/computer", "computer_list_apps"],
    ["/sim", "/simulators", "device_open"],
    ["@do", "@dock", "propose_dock_presets"],
  ])("selects %s and uses the workspace tools when sent", async (typed, label, tool) => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard(typed);
    await expect
      .poll(() => mounted.host.querySelector(`[data-composer-item-id="workspace-action:${label}"]`))
      .not.toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => editor.textContent?.trim()).toBe(label);
    expect(wsRequests.some((request) => request.type === "message.dispatch")).toBe(false);

    await userEvent.keyboard("check the project");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({ threadId: THREAD_ID, text: expect.stringContaining(tool) });
    expect(mounted.host.textContent).not.toContain("Tabs workspace action instructions");
  });

  it.each(["never", "always"] as const)(
    "hands off dictation to the draft with reduced motion set to %s",
    async (reducedMotion) => {
      const recording = mockDictationTranscription();
      updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true, reducedMotion }));
      await using mounted = await mountChatView({
        viewport: { name: "narrow", width: 500, height: 900 },
        snapshot: createEmptyThreadSnapshot(),
      });
      const editor = await waitForComposerEditor();
      const animate = vi.spyOn(editor, "animate");
      try {
        await userEvent.click(editor);
        await userEvent.keyboard("Existing text");
        const mic = page.getByRole("button", { name: /^Dictate/ });
        await expect.element(mic).toBeVisible();
        const idleHeight = (mic.element() as HTMLElement).offsetHeight;
        await mic.click();
        const controls = page.getByRole("group", { name: "Dictation controls" });
        const status = controls.getByRole("status");
        await expect.element(status).toHaveTextContent("Recording");
        const waveform = controls.element().querySelector(".composer-dictation-waveform")!;
        const bar = waveform.children[2] as HTMLElement;
        const quiet = bar.style.scale;
        useComposerDictationSession.setState({ level: 0.9 });
        if (reducedMotion === "always") expect(bar.style.scale).toBe(quiet);
        else await expect.poll(() => bar.style.scale).not.toBe(quiet);
        const send = page.getByRole("button", { name: "Send message", exact: true });
        const sendHeight = (send.element() as HTMLElement).offsetHeight;
        expect((controls.element() as HTMLElement).offsetHeight).toBe(sendHeight);
        expect(sendHeight).toBeGreaterThan(idleHeight);
        expect(controls.element().getBoundingClientRect().right).toBeLessThanOrEqual(
          send.element().getBoundingClientRect().left,
        );

        await controls.getByRole("button", { name: "Stop dictation" }).click();
        await expect.element(status).toHaveTextContent("Transcribing");
        expect((controls.element() as HTMLElement).offsetHeight).toBe(sendHeight);
        expect(waveform).toHaveAttribute("data-mode", "processing");
        await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
        recording.finish("lands here");
        await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
        expect((mic.element() as HTMLElement).offsetHeight).toBe(idleHeight);
        expect(editor.textContent).toBe("Existing text lands here");
        if (reducedMotion === "always") {
          expect(animate).not.toHaveBeenCalled();
        } else {
          expect(animate).toHaveBeenCalledExactlyOnceWith(
            expect.any(Array),
            expect.objectContaining({ id: "composer-dictation-arrival" }),
          );
        }
        expect(wsRequests.filter((request) => request.type === "message.dispatch")).toHaveLength(0);
        expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
      } finally {
        animate.mockRestore();
      }
    },
  );

  it.each([
    { width: 560, height: 413 },
    { width: 659, height: 486 },
  ])("keeps Send on screen with a long draft at $width x $height", async ({ width, height }) => {
    await using _mounted = await mountChatView({
      viewport: { name: "zoomed window", width, height },
      snapshot: createEmptyThreadSnapshot(),
    });
    await waitForComposerEditor();
    const file = new File(["fixture"], "shot.png", { type: "image/png" });
    useComposerDraftStore.getState().addImage(SCOPED_THREAD_ID, {
      type: "image",
      id: "long-draft-image",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
      file,
    });
    useComposerDraftStore
      .getState()
      .setPrompt(SCOPED_THREAD_ID, Array.from({ length: 15 }, () => "Continue review").join("\n"));
    const send = page.getByRole("button", { name: "Send message", exact: true });
    await expect.element(send).toBeEnabled();
    await expect
      .poll(() => send.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(window.innerHeight);
  });

  it("finishes dictation before sending the transcript and sends only once", async () => {
    const recording = mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    await waitForComposerEditor();
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");

    const send = page.getByRole("button", { name: "Send message", exact: true });
    await expect.element(send).toBeEnabled();
    await send.click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    await send.click();
    expect(wsRequests.filter((request) => request.type === "message.dispatch")).toHaveLength(0);
    recording.finish("a dictated request");
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({ threadId: THREAD_ID, text: "a dictated request" });
    expect(wsRequests.filter((request) => request.type === "message.dispatch")).toHaveLength(1);
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("keeps a requested dictation send attached to its original conversation after navigation", async () => {
    const otherThreadId = "other-dictation-thread" as ThreadId;
    const recording = mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: addThreadToSnapshot(createEmptyThreadSnapshot(), otherThreadId),
    });
    await waitForComposerEditor();
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");

    // A frozen editor can leave focus on the document during dictation.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    await mounted.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: BROWSER_ENVIRONMENT_ID, threadId: otherThreadId },
    });
    await expect
      .element(page.getByRole("group", { name: "Dictation in another conversation" }))
      .toBeVisible();
    const nextEditor = await waitForComposerEditor();
    await userEvent.click(nextEditor);
    await userEvent.keyboard("an unrelated draft");
    recording.finish("the original conversation");
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({ threadId: THREAD_ID, text: "the original conversation" });
    expect(mounted.router.state.location.pathname).toContain(otherThreadId);
    expect(nextEditor.textContent).toContain("an unrelated draft");
  });

  it("cancels a requested dictation send without submitting the typed draft or late transcript", async () => {
    const recording = mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("keep this draft");
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    recording.finish("late transcript");
    await waitForLayout();
    expect(wsRequests.filter((request) => request.type === "message.dispatch")).toHaveLength(0);
    expect(editor.textContent).toContain("keep this draft");
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it.each(["Claude", "ACP"])(
    "sends a live %s approval to its originating request from the narrow composer",
    async (agent) => {
      const isEdit = agent === "ACP";
      const requestId = isEdit ? "acp-approval" : "claude-approval";
      const kind = isEdit ? ("file-change" as const) : ("command" as const);
      const prompt = isEdit ? "../notes/Orchard.md" : "Inspect the working tree";
      await using mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, width: 424 },
        snapshot: createEmptyThreadSnapshot({ sessionStatus: "running" }),
        configureFixture: (fixture) => {
          fixture.pendingRequests = {
            threadId: THREAD_ID,
            records: {
              runtimeRequests: [
                {
                  id: requestId,
                  nodeId: "approval-node",
                  providerTurnId: null,
                  nativeRequestRef: null,
                  kind,
                  status: "pending",
                  responseCapability: {
                    type: "live",
                    providerSessionId: "session-" + agent.toLowerCase(),
                  },
                  createdAt: NOW_ISO,
                  resolvedAt: null,
                },
              ],
              turnItems: [
                {
                  type: "approval_request",
                  id: "approval-item",
                  threadId: THREAD_ID,
                  runId: null,
                  nodeId: "approval-node",
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 1,
                  status: "waiting",
                  title: null,
                  startedAt: NOW_ISO,
                  completedAt: null,
                  updatedAt: NOW_ISO,
                  requestId,
                  requestKind: kind,
                  prompt,
                  ...(isEdit
                    ? {
                        options: [
                          { decision: "cancel" as const, label: "Cancel turn" },
                          { decision: "decline" as const, label: "Decline" },
                          { decision: "accept" as const, label: "Approve once" },
                        ],
                      }
                    : {}),
                },
              ],
            },
          };
        },
      });
      const choices = page.getByRole("group", { name: "Approval choices" });
      await expect.element(page.getByText(prompt, { exact: true })).toBeVisible();
      await expect.element(choices.getByRole("button", { name: "Approve once" })).toBeVisible();
      if (isEdit) {
        expect(choices.element().querySelectorAll("button")).toHaveLength(3);
        expect(choices.element().textContent).not.toContain("Allow for session");
      }
      const bounds = choices.element().getBoundingClientRect();
      for (const button of choices.element().querySelectorAll("button")) {
        const box = button.getBoundingClientRect();
        expect(box.right).toBeLessThanOrEqual(bounds.right + 1);
        expect(box.left).toBeGreaterThanOrEqual(bounds.left - 1);
      }
      await choices.getByRole("button", { name: "Decline" }).click();
      await expect
        .poll(() => wsRequests.filter((r) => r.type === "runtime-request.respond"))
        .toMatchObject([{ threadId: THREAD_ID, requestId, decision: "decline" }]);
      expect(wsRequests.filter((r) => r.type === "message.dispatch")).toHaveLength(0);
      expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
    },
  );

  it("waits for dictation and sends the requested custom answer to its pending question", async () => {
    const recording = mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot({ sessionStatus: "running" }),
      configureFixture: (fixture) => {
        fixture.pendingRequests = pendingQuestions();
      },
    });
    await expect.element(page.getByText("Which settings should I use?")).toBeVisible();
    const editor = page.getByRole("textbox", { name: "Reply to question" });
    await editor.click();
    await userEvent.keyboard("Run the old suite");
    const text = editor.element().querySelector('[data-lexical-text="true"]')?.firstChild;
    if (!text) throw new Error("Unable to select the custom answer.");
    window.getSelection()?.setBaseAndExtent(text, 8, text, 11);
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");

    const submit = page.getByRole("button", { name: "Submit answers" });
    await submit.click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
    expect(wsRequests.filter((request) => request.type === "runtime-request.respond")).toHaveLength(
      0,
    );

    recording.finish("new");
    await expect
      .poll(() => wsRequests.find((request) => request.type === "runtime-request.respond"))
      .toMatchObject({
        threadId: THREAD_ID,
        requestId: ANSWER_REQUEST_ID,
        answers: { first: "Run the new suite" },
      });
    expect(wsRequests.filter((request) => request.type === "message.dispatch")).toHaveLength(0);
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it.each([960, 440])("grows the custom answer only as needed at %ipx", async (width) => {
    const requestId = `growing-question-${width}`;
    await using mounted = await mountChatView({
      viewport: { ...DEFAULT_VIEWPORT, width },
      snapshot: createEmptyThreadSnapshot({ sessionStatus: "running" }),
      configureFixture: (fixture) => {
        fixture.pendingRequests = pendingQuestions(true, false, requestId);
      },
    });
    const question = page.getByRole("region", { name: "Which settings should I use?" });
    const editor = question.getByRole("textbox", { name: "Reply to question" });
    await expect.element(editor).toBeVisible();
    const input = editor.element() as HTMLElement;
    const reply = input.closest<HTMLElement>(".composer-question-reply")!;
    const suggested = question.getByRole("button", { name: /Default settings/ });
    const submit = question.getByRole("button", { name: "Submit answers" });
    const compact = reply.getBoundingClientRect();
    const compactHeight = reply.offsetHeight;
    const replyWidth = reply.offsetWidth;
    expect(input.textContent).toBe("");
    expect(compactHeight).toBeLessThan(48);
    expect(compact.top).toBeGreaterThan(suggested.element().getBoundingClientRect().bottom);
    expect(submit.element().getBoundingClientRect().top).toBeGreaterThan(compact.bottom);

    (suggested.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(editor).toHaveFocus();
    expect(reply.offsetHeight).toBe(compactHeight);
    await userEvent.keyboard("1");
    expect(input.textContent).toBe("1");
    await expect.element(suggested).toHaveAttribute("aria-pressed", "false");
    expect(reply.offsetHeight).toBe(compactHeight);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}Use defaults");
    expect(reply.offsetHeight).toBeGreaterThan(compactHeight + 12);
    expect(reply.offsetWidth).toBe(replyWidth);

    await submit.click();
    await expect
      .poll(() => wsRequests.filter((request) => request.type === "runtime-request.respond"))
      .toMatchObject([{ requestId, answers: { first: "1\nUse defaults" } }]);
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("previews, replaces and removes screenshots dropped into a question reply", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot({ sessionStatus: "running" }),
      configureFixture(nextFixture) {
        nextFixture.pendingRequests = pendingQuestions(true, true, "question-attachment-preview");
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          environment: {
            environmentId: BROWSER_ENVIRONMENT_ID,
            label: "Browser test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "2.0.0",
            orchestrationProtocolVersion: 2,
            capabilities: {
              repositoryIdentity: false,
              questionAttachments: true,
              attachmentUploads: true,
            },
          },
        };
      },
    });
    const question = page.getByRole("region", { name: "Which settings should I use?" });
    await expect
      .element(question.getByRole("button", { name: "Attach files to this answer" }))
      .toBeVisible();
    const editor = question.getByRole("textbox", { name: "Reply to question" }).element();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 2;
    const png = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]!), (byte) =>
      byte.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([png], "screenshot.png", { type: "image/png" }));
    editor.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
    );

    const preview = question.getByRole("button", { name: "Preview screenshot.png" });
    await preview.click();
    const dialog = page.getByRole("dialog", { name: "Expanded preview of screenshot.png" });
    await expect.element(dialog.getByRole("img", { name: "screenshot.png" })).toBeVisible();
    await userEvent.keyboard("1{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(question).toBeVisible();

    const fileInput = mounted.host.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    )!;
    const pickReplacement = async (file: File) => {
      await question.getByRole("button", { name: "Replace screenshot.png" }).click();
      expect(fileInput.multiple).toBe(false);
      const files = new DataTransfer();
      files.items.add(file);
      fileInput.files = files.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    };
    await pickReplacement(new File([], "empty.png", { type: "image/png" }));
    await expect.element(preview).toBeVisible();
    await pickReplacement(new File([png], "replacement.png", { type: "image/png" }));
    const replacement = question.getByRole("button", { name: "Preview replacement.png" });
    await expect.element(replacement).toBeVisible();
    await expect.element(preview).not.toBeInTheDocument();

    await question.getByRole("button", { name: /Default settings/ }).click();
    const nextQuestion = page.getByRole("region", { name: "Which tests should I run?" });
    await expect.element(nextQuestion).toBeVisible();
    await expect
      .element(nextQuestion.getByRole("list", { name: "Attachments for this question" }))
      .not.toBeInTheDocument();
    await nextQuestion.getByRole("button", { name: "Previous question" }).click();
    await expect.element(replacement).toBeVisible();
    await question.getByRole("button", { name: "Remove replacement.png" }).click();
    await expect.element(replacement).not.toBeInTheDocument();
  });

  it("submits a final suggested answer with one click", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot({ sessionStatus: "running" }),
      configureFixture: (fixture) => {
        fixture.pendingRequests = pendingQuestions(false);
      },
    });
    const question = page.getByRole("region", { name: "Which settings should I use?" });
    await expect.element(question).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Reply to question" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Waiting for your answer")).toBeVisible();
    await question.getByRole("button", { name: /Default settings/ }).click();
    await expect
      .poll(() => wsRequests.filter((request) => request.type === "runtime-request.respond"))
      .toMatchObject([{ requestId: ANSWER_REQUEST_ID, answers: { first: "default" } }]);
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("cancels a late custom-answer transcript when a fixed choice advances the question", async () => {
    const requestId = "dictation-suggested-answer";
    const recording = mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
      configureFixture: (fixture) => {
        fixture.pendingRequests = pendingQuestions(true, true, requestId);
      },
    });
    await page.getByRole("textbox", { name: "Reply to question" }).click();
    await userEvent.keyboard("A custom draft");
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");
    await page.getByRole("button", { name: "Next question", exact: true }).click();
    await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);

    const suggested = page.getByRole("button", { name: /Default settings/ });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => (suggested.element() as HTMLButtonElement).click());
      expect(
        page.getByRole("heading", { name: "Which tests should I run?" }).element(),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    await expect.element(page.getByText("Which tests should I run?")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Which tests should I run?" }))
      .toHaveFocus();
    await expect
      .element(page.getByRole("group", { name: "Suggested answers" }))
      .not.toBeInTheDocument();
    recording.finish("late transcript");
    const nextEditor = await waitForComposerEditor();
    expect(nextEditor.textContent).not.toContain("late transcript");
    expect(wsRequests.filter((request) => request.type === "runtime-request.respond")).toHaveLength(
      0,
    );

    await userEvent.click(nextEditor);
    await userEvent.keyboard("Run smoke tests");
    await page.getByRole("button", { name: "Submit answers" }).click();
    await expect
      .poll(() => wsRequests.find((request) => request.type === "runtime-request.respond"))
      .toMatchObject({
        requestId,
        answers: { first: "default", second: "Run smoke tests" },
      });
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("releases composer dictation when a new pending question takes over the editor", async () => {
    mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    await page.getByRole("button", { name: /^Dictate/ }).click();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("recording");
    fixture = {
      ...fixture,
      snapshot: { ...fixture.snapshot, snapshotSequence: fixture.snapshot.snapshotSequence + 1 },
      pendingRequests: pendingQuestions(),
    };
    rpcFixture.updateThread(THREAD_ID);
    await expect.element(page.getByText("Which settings should I use?")).toBeVisible();
    await expect.poll(() => useComposerDictationSession.getState().state.phase).toBe("idle");
    await expect.element(page.getByRole("button", { name: /^Dictate/ })).toBeEnabled();
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("offers no microphone for a choice-only question", async () => {
    mockDictationTranscription();
    updateClientSettings((settings) => ({ ...settings, voiceInputEnabled: true }));
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
      configureFixture: (fixture) => {
        fixture.pendingRequests = pendingQuestions(false);
      },
    });
    await expect.element(page.getByText("Which settings should I use?")).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Dictate/ })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Default settings/ }).click();
    await expect
      .poll(() => wsRequests.find((request) => request.type === "runtime-request.respond"))
      .toMatchObject({ requestId: ANSWER_REQUEST_ID, answers: { first: "default" } });
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("hides tagged conversations in the Agents sidebar while their direct routes still work", async () => {
    const snapshot = addThreadToSnapshot(
      createEmptyThreadSnapshot(),
      "visible-untagged-thread" as ThreadId,
    );
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? { ...thread, tags: ["private"] } : thread,
        ),
      },
      configureFixture: (fixture) => {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          settings: {
            ...fixture.serverConfig.settings,
            hideTaggedThreads: true,
            hiddenThreadTags: ["private"],
          },
        };
      },
    });
    const inSidebar = (title: string) =>
      [...mounted.host.querySelectorAll(".agents-tab button")].some((button) =>
        button.getAttribute("aria-label")?.startsWith(title),
      );
    await expect.poll(() => inSidebar("New thread,")).toBe(true);
    expect(inSidebar("Empty thread,")).toBe(false);
    await waitForComposerEditor();
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);
  });

  it("counts only top-level Active tasks when child threads follow a Wrapped parent", async () => {
    const childId = "wrapped-parent-child" as ThreadId;
    const helperId = "wrapped-parent-helper" as ThreadId;
    const snapshot = addThreadToSnapshot(
      addThreadToSnapshot(createEmptyThreadSnapshot(), childId),
      helperId,
    );
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID
            ? { ...thread, settledAt: thread.updatedAt ?? thread.createdAt }
            : {
                ...thread,
                title: thread.id === childId ? "Overmind · Nested work" : "Background helper",
                lineage: {
                  parentThreadId: THREAD_ID,
                  relationshipToParent: "subagent",
                  rootThreadId: THREAD_ID,
                },
              },
        ),
      },
    });
    const active = page.getByRole("tab", { name: /^Active/ });
    await expect.element(active).toHaveTextContent(/^Active\s*0$/);
    await expect.element(page.getByText("Nothing open. Start a new thread above.")).toBeVisible();
    await page.getByRole("tab", { name: /^Wrapped/ }).click();
    await expect
      .element(page.getByRole("button", { name: /^Overmind · Nested work,/ }))
      .toBeVisible();
  });

  it("keeps project icons in sync between Agents and window tabs", async () => {
    const appearance = useWorkspaceAppearanceStore.getState();
    useWorkspaceAppearanceStore.setState({
      showProjectTabIcons: false,
      projectTabIconOverrides: {},
    });
    const snapshot = createEmptyThreadSnapshot();
    const icon = "🎛️";
    try {
      await using mounted = await mountChatView({
        viewport: { name: "wide-project-icons", width: 1600, height: 1000 },
        snapshot: {
          ...snapshot,
          projects: snapshot.projects.map((project) => ({
            ...project,
            projectIcon: { kind: "emoji", emoji: icon },
          })),
        },
      });
      const breadcrumbSelector = '[data-slot="agents-project-breadcrumb"]';
      const tabSelector = '[data-slot="workspace-project-tab"][data-active="true"]';
      const textIn = (selector: string) => mounted.host.querySelector(selector)?.textContent;
      const workspaceActions = page.getByRole("region", { name: "Workspace actions" });
      const toggleWorkspaceActions = page.getByRole("button", { name: "Toggle workspace actions" });
      await expect.element(toggleWorkspaceActions).toBeVisible();
      if (toggleWorkspaceActions.element().getAttribute("aria-expanded") !== "true") {
        await toggleWorkspaceActions.click();
      }
      await expect.poll(() => textIn(breadcrumbSelector)).toBe("Agents/Project");
      await expect.poll(() => textIn(tabSelector)).toBe("Project");
      await expect.element(workspaceActions.getByText(icon)).toBeVisible();

      appearance.setShowProjectTabIcons(true);
      await expect.poll(() => textIn(breadcrumbSelector)).toContain(icon);
      await expect.poll(() => textIn(tabSelector)).toContain(icon);

      appearance.setProjectTabIconOverride(PROJECT_ID, false);
      await expect.poll(() => textIn(breadcrumbSelector)).toBe("Agents/Project");
      await expect.poll(() => textIn(tabSelector)).toBe("Project");
      await expect.element(workspaceActions.getByText(icon)).toBeVisible();
    } finally {
      useWorkspaceAppearanceStore.setState(appearance);
    }
  });

  it("focuses and selects the sidebar thread title as soon as Rename opens", async () => {
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    const trigger = page.getByRole("button", { name: "Thread actions for Empty thread" });
    await expect.element(trigger).toBeInTheDocument();
    (trigger.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");

    const action = page.getByRole("menuitem", { name: "Rename thread" });
    await expect.element(action).toBeVisible();
    flushSync(() => (action.element() as HTMLElement).click());

    const field = page.getByRole("textbox", { name: "Rename thread" });
    const input = field.element() as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("Empty thread".length);
    await userEvent.keyboard("New title");
    await expect.element(field).toHaveValue("New title");
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await expect.element(trigger).toBeInTheDocument();
  });

  it("confirms promotion from the Scratch thread's keyboard-accessible action menu", async () => {
    const base = createEmptyThreadSnapshot();
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...base,
        threads: base.threads.map((thread) => ({
          ...thread,
          worktreePath: "/repo/project/dedicated-folder",
        })),
      },
      configureFixture: (fixture) => {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          canCreateProjectFromThread: true,
          scratchWorkspaceRoot: "/repo/project",
        };
      },
    });
    const trigger = page.getByRole("button", { name: "Thread actions for Empty thread" });
    await expect.element(trigger).toBeInTheDocument();
    (trigger.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    const action = page.getByRole("menuitem", { name: "Create Project from Thread…" });
    await expect.element(action).toBeVisible();
    (action.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    const promotionRequests = () =>
      wsRequests.filter((body) => body._tag === WS_METHODS.projectsCreateFromThread);
    expect(promotionRequests()).toHaveLength(0);

    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await expect.poll(promotionRequests).toMatchObject([{ threadId: THREAD_ID }]);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("groups working conversations in a keyboard-accessible shelf", async () => {
    const storageKey = "tabs:agents-working-shelf-expanded:v1";
    localStorage.removeItem(storageKey);
    const running = createSnapshotForTargetUser({
      targetMessageId: "working-shelf-message" as MessageId,
      targetText: "Check the shelf",
      messagePairs: 1,
      sessionStatus: "running",
    });
    const snapshot = addThreadToSnapshot(running, "working-shelf-idle" as ThreadId);
    const sidebar = page.elementLocator(document.body).getByRole("button", { name: "Working 1" });
    try {
      await using _mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      await expect.element(sidebar).toHaveAttribute("aria-expanded", "true");
      (sidebar.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(sidebar).toHaveAttribute("aria-expanded", "false");
      await expect.element(sidebar).toHaveFocus();
      await expect
        .element(
          page.elementLocator(document.body).getByRole("button", { name: /^Browser test thread,/ }),
        )
        .toHaveAttribute("aria-current", "page");
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it("keeps the active thread visible when the compact project folder is collapsed", async () => {
    updateClientSettings((settings) => ({
      ...settings,
      boringSidebarEnabled: true,
      boringSidebarMultilineRows: true,
    }));
    const snapshot = addThreadToSnapshot(
      createEmptyThreadSnapshot(),
      "compact-sidebar-second-thread" as ThreadId,
    );
    const sidebar = (expanded: boolean) =>
      page.getByRole("button", { name: "Project", exact: true, expanded });
    const getMultilineRows = () =>
      document.querySelectorAll(".agents-tab [data-sidebar-folder-row='multiline']");
    {
      await using _mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
      await expect.element(sidebar(true)).toBeVisible();
      await expect.poll(() => getMultilineRows().length).toBe(2);
      expect(getMultilineRows()[1]?.textContent).toContain("main");

      (sidebar(true).element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(sidebar(false)).toBeVisible();
      await expect.poll(() => getMultilineRows().length).toBe(1);
      expect(getMultilineRows()[0]?.querySelector('[aria-current="page"]')).not.toBeNull();
    }
    await using _remounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    await expect.element(sidebar(false)).toBeVisible();
    await expect.poll(() => getMultilineRows().length).toBe(1);
  });

  it("adds an artifact template to the draft once and returns focus to the composer", async () => {
    const base = createEmptyThreadSnapshot();
    const message = createAssistantMessage({
      id: "artifact-template" as MessageId,
      text: '::artifact-template{artifact_kind="document" display_name="Project Brief" skill_directory="/skills/doc" skill_name="artifact-template-doc"}',
      offsetSeconds: 1,
    });
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...base,
        threads: base.threads.map((thread) => ({ ...thread, messages: [message] })),
      },
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("Keep this draft.");
    const action = page.getByRole("button", { name: "Use template" });
    await expect.element(action).toBeVisible();
    expect(action.element().hasAttribute("data-chat-find-ignore")).toBe(true);
    const expectedDraft =
      "Keep this draft. Create a document using this $artifact-template-doc about…";
    for (let count = 0; count < 2; count += 1) {
      (action.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .poll(() => useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.prompt)
        .toBe(expectedDraft);
      await expect
        .poll(() => document.activeElement, { message: `Activation ${count + 1}` })
        .toBe(editor);
    }
  });

  it("starts a chat in the chosen repositories of a plain workspace", async () => {
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture(current) {
        current.workspaceFolders = {
          projectIsRepository: false,
          folders: [
            { name: "API", path: "/repo/project/api", state: "git" },
            { name: "Web", path: "/repo/project/web", state: "git" },
            { name: "Docs", path: "/repo/project/docs", state: "plain" },
            { name: "Vendor", path: "/repo/project/vendor", state: "git", worktreeEligible: false },
          ],
        };
      },
    });

    await page.getByRole("radio", { name: /New worktree/ }).click();
    const repositories = page.getByRole("button", { name: /Repositories in the new worktree/ });
    await expect.element(repositories).toHaveTextContent("2 repositories");
    await repositories.click();
    const api = page.getByRole("checkbox", { name: /^API/ });
    const web = page.getByRole("checkbox", { name: /^Web/ });
    await expect.element(api).toBeChecked();
    await expect.element(web).toBeChecked();
    expect(page.getByRole("checkbox", { name: /Docs|Vendor/ }).query()).toBeNull();
    await api.click();
    await page.getByRole("textbox", { name: "Base branch" }).fill("release");
    await userEvent.keyboard("{Escape}");
    await expect.element(repositories).toHaveTextContent("1 repository");

    await userEvent.click(await waitForComposerEditor());
    await userEvent.keyboard("Update the frontend");
    await userEvent.click(await waitForSendButton());
    const taskRequest = () =>
      wsRequests.find((request) => request._tag === WS_METHODS.workspaceCreateTaskFolder);
    await expect.poll(taskRequest).toMatchObject({
      projectId: PROJECT_ID,
      threadId: THREAD_ID,
      repositoryPaths: ["/repo/project/web"],
      baseRef: "release",
    });
    await expect
      .poll(() => wsRequests.find((request) => request.type === "thread.create"))
      .toMatchObject({
        threadId: THREAD_ID,
        worktreePath: "/worktrees/task/project",
        branch: taskRequest()?.branch,
      });
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({
        threadId: THREAD_ID,
        text: "Update the frontend",
      });
  });

  it("keeps the message in a plain-workspace draft with no selected repository", async () => {
    useComposerDraftStore.getState().setProjectDraftThreadId(PROJECT_ID, THREAD_ID);
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture(current) {
        current.workspaceFolders = {
          projectIsRepository: false,
          folders: [{ name: "Web", path: "/repo/project/web", state: "git" }],
        };
      },
    });

    await page.getByRole("radio", { name: /New worktree/ }).click();
    await page.getByRole("button", { name: /Repositories in the new worktree/ }).click();
    await page.getByRole("checkbox", { name: /^Web/ }).click();
    await userEvent.keyboard("{Escape}");
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("Keep this prompt");
    await userEvent.click(await waitForSendButton());

    await expect.element(page.getByText(/Select at least one Git repository/)).toBeVisible();
    expect(editor.textContent).toBe("Keep this prompt");
    expect(
      wsRequests.some(
        (request) =>
          request._tag === WS_METHODS.workspaceCreateTaskFolder || request.type === "thread.create",
      ),
    ).toBe(false);
  });

  it("retries task-folder creation with the same branch when the first reply is unusable", async () => {
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(PROJECT_ID, THREAD_ID, { envMode: "worktree" });
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture(current) {
        const repositoryPath = "/repo/project/web";
        current.workspaceFolders = {
          projectIsRepository: false,
          folders: [{ name: "Web", path: repositoryPath, state: "git" }],
        };
        current.invalidateFirstTaskFolderReply = true;
      },
    });

    await userEvent.click(await waitForComposerEditor());
    await userEvent.keyboard("Resume the first send");
    await userEvent.click(await waitForSendButton());

    const createRequests = () =>
      wsRequests.filter((request) => request._tag === WS_METHODS.workspaceCreateTaskFolder);
    await expect.poll(createRequests).toHaveLength(1);
    await expect.element(page.getByRole("button", { name: "Dismiss error" })).toBeVisible();
    await userEvent.click(await waitForSendButton());

    await expect
      .poll(() => wsRequests.find((request) => request.type === "thread.create"))
      .toMatchObject({
        threadId: THREAD_ID,
        worktreePath: "/worktrees/task/project",
        branch: createRequests()[0]?.branch,
      });
    expect(createRequests()).toEqual([createRequests()[0], createRequests()[0]]);
  });

  it("uses the existing worktree action for the project repository alone", async () => {
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(PROJECT_ID, THREAD_ID, { branch: "main" });
    await using _mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createDraftOnlySnapshot(),
      configureFixture(current) {
        current.workspaceFolders = { projectIsRepository: true, folders: [] };
      },
    });

    await page.getByRole("radio", { name: /New worktree/ }).click();
    await userEvent.click(await waitForComposerEditor());
    await userEvent.keyboard("Update the project");
    await userEvent.click(await waitForSendButton());

    await expect
      .poll(() => wsRequests.find((request) => request._tag === WS_METHODS.gitCreateWorktree))
      .toMatchObject({
        cwd: "/repo/project",
        branch: "main",
      });
    await expect
      .poll(() => wsRequests.find((request) => request.type === "thread.create"))
      .toMatchObject({
        threadId: THREAD_ID,
        worktreePath: "/worktrees/single",
      });
    expect(
      wsRequests.some((request) => request._tag === WS_METHODS.workspaceCreateTaskFolder),
    ).toBe(false);
  });

  it("opens current-provider usage limits without sending an agent message", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
      configureFixture(fixture) {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          providers: fixture.serverConfig.providers.map((provider) =>
            provider.driver === "codex"
              ? {
                  ...provider,
                  usageLimits: {
                    checkedAt: NOW_ISO,
                    windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 25 }],
                  },
                }
              : provider,
          ),
        };
      },
    });
    const locator = page.getByTestId("composer-editor");
    await expect.element(locator, { timeout: 20_000 }).toBeVisible();
    const editor = locator.element();
    await userEvent.click(editor);
    await userEvent.keyboard("/usage-l");
    await expect
      .poll(() =>
        mounted.host.querySelector(
          '[data-composer-item-id="provider-slash-command:codex:usage-limits"]',
        ),
      )
      .not.toBeNull();
    await userEvent.keyboard("{Enter}");
    const limits = page.getByRole("dialog", { name: "Usage limits" });
    await expect.element(limits).toBeVisible();
    await expect.element(limits.getByText("75% left")).toBeVisible();
    expect(editor.textContent?.trim()).toBe("");
    expect(
      wsRequests.some(
        (request) =>
          request._tag === "orchestration.dispatchCommand" &&
          JSON.stringify(request).includes("message.dispatch"),
      ),
    ).toBe(false);
  });

  it("opens the existing issue intake and Command Palette from Quick Actions", async () => {
    updateClientSettings((settings) => ({
      ...settings,
      quickActions: { ...settings.quickActions, enabled: true },
    }));
    await using _mounted = await mountChatView({
      viewport: { name: "quick-actions", width: 1360, height: 940 },
      snapshot: createEmptyThreadSnapshot(),
      configureFixture(next) {
        next.serverConfig = {
          ...next.serverConfig,
          keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
        };
      },
    });
    await waitForServerConfigToApply();
    const openWheel = async () => {
      await userEvent.keyboard(
        isMacPlatform(navigator.platform)
          ? "{Meta>}{Alt>}k{/Alt}{/Meta}"
          : "{Control>}{Alt>}k{/Alt}{/Control}",
      );
      await page.getByRole("button", { name: "More actions" }).click();
    };
    await openWheel();
    await page.getByRole("button", { name: "Issues", exact: true }).click();
    await page.getByRole("button", { name: "Start from an issue", exact: true }).click();
    const issue = page.getByRole("dialog", { name: "Start from an issue" });
    await expect.element(issue.getByLabelText("Issue link")).toHaveFocus();
    await issue.getByRole("button", { name: "Cancel" }).click();

    await openWheel();
    await page.getByRole("button", { name: "Find & open", exact: true }).click();
    await page.getByRole("button", { name: "Command Palette", exact: true }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect.element(palette.getByRole("combobox")).toHaveFocus();
  });

  it("opens the surface launcher with modifier T only for an open right panel outside the terminal", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
      configureFixture(fixture) {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
        };
      },
    });
    await waitForServerConfigToApply();
    const editor = await waitForComposerEditor();
    const allSurfaces = page.getByRole("button", { name: "All surfaces" });
    const isMac = isMacPlatform(navigator.platform);
    const pressModifierT = (target: HTMLElement) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "t",
          code: "KeyT",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true,
        }),
      );

    editor.focus();
    expect(pressModifierT(editor)).toBe(true);
    expect(useRightPanelStore.getState().isOpen).toBe(false);

    useRightPanelStore.getState().openPanel("diff");
    await expect.element(allSurfaces).toHaveAttribute("aria-pressed", "false");

    const terminalInput = document.createElement("textarea");
    terminalInput.className = "xterm-helper-textarea";
    mounted.host.append(terminalInput);
    terminalInput.focus();
    expect(pressModifierT(terminalInput)).toBe(true);
    expect(useRightPanelStore.getState().choosingSurface).toBe(false);
    terminalInput.remove();

    editor.focus();
    expect(pressModifierT(editor)).toBe(false);
    await expect.element(allSurfaces).toHaveAttribute("aria-pressed", "true");
  });

  it("jumps from an Agents transcript search result to the requested historical message", async () => {
    const match = {
      sourceThreadId: THREAD_ID,
      sourceItemId: "old-search-item",
      messageId: "old-search-message",
      role: "assistant",
      snippet: "Actual older needle result",
    };
    await using mounted = await mountChatView({
      viewport: { name: "wide-search", width: 1450, height: 1000 },
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
      configureFixture(current) {
        current.threadFind = (body) => {
          if (body._tag === ORCHESTRATION_V2_WS_METHODS.searchThreads) {
            return {
              matches: [
                {
                  threadId: THREAD_ID,
                  projectId: PROJECT_ID,
                  threadTitle: "Browser test thread",
                  source: match.role,
                  sourceItemId: match.sourceItemId,
                  messageId: match.messageId,
                  messageCreatedAt: NOW_ISO,
                  snippet: match.snippet,
                },
              ],
              titleMatches: [],
            };
          }
          if (body._tag === ORCHESTRATION_V2_WS_METHODS.searchThread) {
            return {
              matches: [
                {
                  ...match,
                  sourceItemId: "more-recent-item",
                  messageId: "more-recent-message",
                  snippet: "Different needle result",
                },
                match,
              ],
              truncated: false,
            };
          }
          return {
            items: [
              {
                sourceThreadId: THREAD_ID,
                sourceItemId: match.sourceItemId,
                visibility: "local",
                position: 1,
                item: {
                  id: match.sourceItemId,
                  messageId: match.messageId,
                  threadId: THREAD_ID,
                  type: "assistant_message",
                  text: match.snippet,
                },
              },
            ],
          };
        };
      },
    });
    await waitForComposerEditor();
    const search = page.getByRole("combobox", { name: "Search tasks" });
    await search.fill("needle");
    await expect
      .element(page.getByRole("option", { name: /Actual older needle result/ }))
      .toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect
      .element(page.getByRole("searchbox", { name: "Find in conversation" }))
      .toHaveValue("needle");
    const earlier = page.getByRole("region", { name: "Earlier conversation messages" });
    await expect.element(earlier).toHaveTextContent(match.snippet);
    expect(wsRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          _tag: ORCHESTRATION_V2_WS_METHODS.searchThreads,
          projectId: PROJECT_ID,
          includeTitles: true,
          query: "needle",
        }),
        expect.objectContaining({
          _tag: ORCHESTRATION_V2_WS_METHODS.getThreadFindContext,
          sourceItemId: match.sourceItemId,
        }),
      ]),
    );
  });

  it("forks from the selected assistant response and waits for the new thread to arrive", async () => {
    updateClientSettings((settings) => ({ ...settings, toolCallVisibility: "showAll" }));
    const responses = [
      createAssistantMessage({
        id: "earlier-fork-response" as MessageId,
        text: "Earlier response to fork",
        offsetSeconds: 1,
      }),
      createAssistantMessage({
        id: "later-fork-response" as MessageId,
        text: "Later response",
        offsetSeconds: 2,
      }),
      createAssistantMessage({
        id: "unfinished-fork-response" as MessageId,
        text: "Unfinished response",
        offsetSeconds: 3,
      }),
    ];
    const runIds = ["earlier-fork-run", "later-fork-run", "unfinished-fork-run"];
    const snapshot = createEmptyThreadSnapshot();
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({ ...thread, messages: responses })),
      },
      configureFixture(next) {
        next.pendingRequests = {
          threadId: THREAD_ID,
          records: {
            runtimeRequests: [],
            turnItems: responses.map((message, index) => ({
              type: "assistant_message",
              id: `fork-response-item-${index}`,
              threadId: THREAD_ID,
              runId: runIds[index]!,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: index + 1,
              status: index === 2 ? "running" : "completed",
              title: null,
              startedAt: message.createdAt,
              completedAt: index === 2 ? null : message.updatedAt,
              updatedAt: message.updatedAt,
              messageId: message.id,
              text: message.text,
              streaming: index === 2,
              attachments: [],
            })),
          },
        };
      },
    });
    const forkLabel = "Fork from this response";
    await expect.element(page.getByRole("button", { name: forkLabel }).first()).toBeEnabled();
    const response = (id: MessageId) =>
      page.elementLocator(mounted.host.querySelector(`[data-message-id="${id}"]`)!);
    const earlier = response(responses[0]!.id).getByRole("button", { name: forkLabel });
    const later = response(responses[1]!.id).getByRole("button", { name: forkLabel });
    const unfinished = response(responses[2]!.id);
    await expect.element(later).toBeEnabled();
    await expect.element(unfinished).toBeInTheDocument();
    await expect
      .element(unfinished.getByRole("button", { name: forkLabel }))
      .not.toBeInTheDocument();
    (earlier.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    const forkCommands = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
          request.type === "thread.fork",
      );
    await expect.poll(forkCommands).toEqual([
      expect.objectContaining({
        sourceThreadId: THREAD_ID,
        sourcePoint: { type: "run", runId: runIds[0] },
      }),
    ]);
    await expect.element(earlier).toBeDisabled();
    expect(mounted.router.state.location.pathname).toContain(THREAD_ID);

    const forkId = forkCommands()[0]!.targetThreadId as ThreadId;
    fixture.snapshot = addThreadToSnapshot(fixture.snapshot, forkId);
    syncServerReadModelToAtoms(fixture.snapshot, BROWSER_ENVIRONMENT_ID);
    await expect.poll(() => mounted.router.state.location.pathname.endsWith(forkId)).toBe(true);
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  });

  it("finds older conversation messages beyond the loaded transcript", async () => {
    const match = {
      sourceThreadId: THREAD_ID,
      sourceItemId: "older-item",
      messageId: "older-message",
      role: "assistant",
      snippet: "Earlier response about the solar logger. A second Solar LOGGER!",
      occurrenceCount: 2,
    };
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
      configureFixture(fixture) {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
        };
        fixture.threadFind = (body) =>
          body._tag === ORCHESTRATION_V2_WS_METHODS.searchThread
            ? { matches: body.query === "solar logger" ? [match] : [], truncated: false }
            : {
                items: [
                  {
                    sourceThreadId: match.sourceThreadId,
                    sourceItemId: match.sourceItemId,
                    visibility: "local",
                    position: 1,
                    item: {
                      id: match.sourceItemId,
                      messageId: match.messageId,
                      threadId: match.sourceThreadId,
                      type: "assistant_message",
                      text: "Earlier response about the **solar logger**. A second Solar **LOGGER**!",
                    },
                  },
                ],
              };
      },
    });
    await waitForServerConfigToApply();
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("solar logger");
    const earlier = page.getByRole("region", { name: "Earlier conversation messages" });
    await expect.element(earlier).toHaveTextContent(match.snippet);
    const currentMatch = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(currentMatch).toBe("solar logger");
    await userEvent.keyboard("{Enter}");
    await expect.poll(currentMatch).toBe("Solar LOGGER");
    expect(
      wsRequests.filter(
        (request) => request._tag === ORCHESTRATION_V2_WS_METHODS.getThreadFindContext,
      ),
    ).toHaveLength(1);
    expect(mounted.host.querySelector('[data-message-id="older-message"]')).toBeNull();
    expect(wsRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          _tag: ORCHESTRATION_V2_WS_METHODS.searchThread,
          threadId: THREAD_ID,
          query: "solar logger",
        }),
        expect.objectContaining({
          _tag: ORCHESTRATION_V2_WS_METHODS.getThreadFindContext,
          threadId: THREAD_ID,
          sourceItemId: "older-item",
        }),
      ]),
    );
    await userEvent.keyboard("{Escape}");
    await expect.element(earlier).not.toBeInTheDocument();
  });

  it("offers the Codex goal command while typing and inserts it on selection", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
      configureFixture(fixture) {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          providers: fixture.serverConfig.providers.map((provider) =>
            provider.driver === "codex"
              ? {
                  ...provider,
                  slashCommands: [
                    {
                      name: "goal",
                      description: "Set a goal Codex keeps working toward until it is done",
                    },
                  ],
                }
              : provider,
          ),
        };
      },
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("/goa");
    const goal = mounted.host.querySelector.bind(
      mounted.host,
      '[data-composer-item-id="provider-slash-command:codex:goal"]',
    );
    await expect.poll(() => goal()?.textContent).toContain("Set a goal Codex keeps working toward");
    expect(editor.getAttribute("aria-activedescendant")).toBe(goal()?.id);
    expect(goal()?.getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => editor.textContent?.trim()).toBe("/goal");
    expect(goal()).toBeNull();
  });

  it.each([
    { preference: "enter", shift: false },
    { preference: "mod-enter", shift: true },
  ] as const)(
    "dispatches the alternate follow-up from the composer with $preference",
    async ({ preference, shift }) => {
      updateClientSettings((settings) => ({
        ...settings,
        sendShortcut: preference,
        followUpBehavior: "queue",
      }));
      await using mounted = await mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false, running: true }),
        configureFixture(nextFixture) {
          nextFixture.serverConfig = {
            ...nextFixture.serverConfig,
            keybindings: [...DEFAULT_RESOLVED_KEYBINDINGS],
          };
        },
      });
      await waitForServerConfigToApply();
      const editor = await waitForComposerEditor();
      await userEvent.click(editor);
      await userEvent.keyboard("Follow up from the keyboard");
      const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
      const dispatched = () =>
        wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
            request.type === "message.dispatch" &&
            typeof request.text === "string" &&
            request.text.includes("Follow up from the keyboard"),
        );
      if (preference === "mod-enter") {
        await userEvent.keyboard("{Enter}on another line");
        expect(dispatched()).toBeUndefined();
        await expect.poll(() => editor.textContent).toContain("on another line");
      }
      await userEvent.keyboard(
        `{${modifier}>}${shift ? "{Shift>}" : ""}{Enter}${shift ? "{/Shift}" : ""}{/${modifier}}`,
      );
      await expect.poll(dispatched).toMatchObject({ deliveryIntent: "steer" });
      expect(mounted.host.querySelector('[data-chat-composer-form="true"]')).not.toBeNull();
    },
  );

  it.each([
    { provider: "Codex", version: null, explicitQueue: false, controlsGoal: true },
    { provider: "Codex", version: null, explicitQueue: true, controlsGoal: false, narrow: true },
    { provider: "OpenCode", version: "2.2.5", explicitQueue: false, controlsGoal: true },
    { provider: "OpenCode", version: "2.2.5", explicitQueue: true, controlsGoal: false },
    { provider: "OpenCode", version: "2.0.18", explicitQueue: false, controlsGoal: false },
    { provider: "Claude", version: null, explicitQueue: false, controlsGoal: true },
  ])(
    "routes a busy $provider goal ($version, explicit Queue $explicitQueue)",
    async ({ provider, version, explicitQueue, controlsGoal, narrow }) => {
      updateClientSettings((settings) => ({ ...settings, followUpBehavior: "queue" }));
      await using mounted = await mountChatView({
        viewport: narrow ? { name: "narrow", width: 440, height: 900 } : DEFAULT_VIEWPORT,
        snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false, running: true }),
        configureFixture(fixture) {
          if (provider === "Codex") return;
          const codex = fixture.serverConfig.providers.find(
            (entry) => entry.instanceId === "codex",
          );
          const decoy = codex
            ? [{ ...codex, instanceId: ProviderInstanceId.make("other-codex") }]
            : [];
          fixture.serverConfig = {
            ...fixture.serverConfig,
            providers: [
              ...decoy,
              ...fixture.serverConfig.providers.map((entry) =>
                entry.instanceId === "codex"
                  ? {
                      ...entry,
                      driver: ProviderDriverKind.make(
                        provider === "Claude" ? "claudeAgent" : "opencode",
                      ),
                      version,
                    }
                  : entry,
              ),
            ],
          };
        },
      });
      const editor = await waitForComposerEditor();
      await userEvent.click(editor);
      const text = "/goal improve the branch review";
      await userEvent.keyboard(text);
      if (explicitQueue) {
        const queue = page.getByRole("button", { name: "Queue", exact: true });
        if (narrow) {
          const toggle = page.getByRole("button", { name: "More: attach, send later" });
          await toggle.click();
          const stop = page.getByRole("button", { name: "Stop generation", exact: true });
          const schedule = page.getByRole("button", { name: "Send later", exact: true });
          await expect.element(schedule).toBeVisible();
          const footer = queue.element().closest("[data-chat-composer-footer]")!;
          const bounds = footer.getBoundingClientRect();
          for (const key of [queue, stop, schedule]) {
            const button = key.element();
            const box = button.getBoundingClientRect();
            expect(box.left).toBeGreaterThanOrEqual(bounds.left);
            expect(box.right).toBeLessThanOrEqual(bounds.right);
          }
          expect((queue.element() as HTMLElement).offsetWidth).toBe(
            (stop.element() as HTMLElement).offsetWidth,
          );
        }
        await queue.click();
      } else {
        await userEvent.keyboard("{Enter}");
      }
      const dispatched = () =>
        wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
            request.type === "message.dispatch" &&
            request.text === text,
        );
      await expect.poll(dispatched).toBeDefined();
      if (controlsGoal) expect(dispatched()).toHaveProperty("deliveryIntent", "steer");
      else expect(dispatched()).not.toHaveProperty("deliveryIntent");
      expect(mounted.host.querySelector('[data-chat-composer-form="true"]')).not.toBeNull();
    },
  );

  it.each([
    { viewport: DEFAULT_VIEWPORT, command: "/mo", draft: "", compact: false },
    {
      viewport: { name: "narrow", width: 570, height: 1_100 },
      command: "/model",
      draft: "Keep this draft ",
      compact: true,
    },
  ])("opens the model picker with $command in the $viewport.name composer", async (testCase) => {
    await using mounted = await mountChatView({
      viewport: testCase.viewport,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
    });
    const editor = await waitForComposerEditor();
    const card = () => mounted.host.querySelector('[data-chat-composer-card="true"]');
    await expect
      .poll(() => card()?.getAttribute("data-compact") ?? null)
      .toBe(testCase.compact ? "true" : null);
    await userEvent.click(editor);
    await userEvent.keyboard(testCase.draft + testCase.command);
    const command = () => mounted.host.querySelector('[data-composer-item-id="slash:model"]');
    await expect.poll(() => command()?.textContent).toContain("Switch response model");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => editor.textContent?.trim()).toBe(testCase.draft.trim());
    const picker = () =>
      mounted.host.querySelector(
        '[data-chat-composer-form="true"] [data-model-picker-trigger="true"]',
      );
    await expect.poll(() => picker()?.getAttribute("aria-expanded")).toBe("true");
    expect(
      wsRequests.some(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand && "text" in request,
      ),
    ).toBe(false);
  });

  it("still selects a named Codex model directly with a /model argument", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("/model gpt-5.3-co");
    const model = () =>
      mounted.host.querySelector('[data-composer-item-id="model:codex:gpt-5.3-codex"]');
    await expect.poll(() => model()?.getAttribute("aria-selected")).toBe("true");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => editor.textContent?.trim()).toBe("");
    expect(useComposerDraftStore.getState().stickyModelSelectionByProvider.codex?.model).toBe(
      "gpt-5.3-codex",
    );
    expect(
      wsRequests.some(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand && "text" in request,
      ),
    ).toBe(false);
  });

  it("completes project pull requests by title and inserts an agent-readable link", async () => {
    const pullRequest: PullRequestListEntry = {
      projectId: PROJECT_ID,
      projectTitle: "Project",
      repository: "tabs/example",
      provider: "github",
      host: "github.com",
      number: 42,
      title: "Restore keyboard focus",
      url: "https://github.com/tabs/example/pull/42",
      author: null,
      headBranch: "fix/focus",
      baseBranch: "main",
      state: "open",
      isDraft: false,
      mergeability: "unknown",
      additions: 0,
      deletions: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      viewerReviewRequested: false,
      labels: [],
    };
    const oldPullRequest = {
      number: 329,
      title: "Extract the command parser",
      url: "https://github.com/tabs/example/pull/329",
      state: "merged",
    } as const;
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
      configureFixture(fixture) {
        fixture.pullRequests = {
          entries: [pullRequest],
          viewers: {},
          providers: [],
          errors: [],
          truncated: false,
          nextCursors: {},
        };
        fixture.lookupPullRequest = oldPullRequest;
      },
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("Review #focus");
    await expect
      .poll(() =>
        wsRequests.find(
          (request) => request._tag === WS_METHODS.pullRequestsList && request.query === "focus",
        ),
      )
      .toMatchObject({ projectId: PROJECT_ID });
    const option = () => mounted.host.querySelector('[data-composer-item-id="pull-request:42"]');
    await expect.poll(() => option()?.textContent).toContain(pullRequest.title);
    expect(editor.getAttribute("aria-activedescendant")).toBe(option()?.id);
    await userEvent.keyboard("{Tab}");
    const draft = () => useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.prompt;
    await expect.poll(draft).toBe(`Review [#42](${pullRequest.url}) `);
    expect(option()).toBeNull();

    await userEvent.keyboard("and #329");
    await expect
      .poll(() =>
        wsRequests.find(
          (request) => request._tag === WS_METHODS.pullRequestsDetail && request.number === 329,
        ),
      )
      .toMatchObject({ projectId: PROJECT_ID, repository: "tabs/example", host: "github.com" });
    await expect
      .poll(
        () => mounted.host.querySelector('[data-composer-item-id="pull-request:329"]')?.textContent,
      )
      .toContain(oldPullRequest.title);
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(draft)
      .toBe(`Review [#42](${pullRequest.url}) and [#329](${oldPullRequest.url}) `);
    expect(
      wsRequests.some(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
          request.type === "message.dispatch",
      ),
    ).toBe(false);
  });

  it("arms /clear without losing the draft and disables compaction until the arm is cancelled", async () => {
    updateClientSettings((settings) => ({
      ...settings,
      threadDetailsItems: { ...settings.threadDetailsItems, context: true },
    }));
    await using mounted = await mountChatView({
      viewport: { name: "wide", width: 1600, height: 1100 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "fresh-session-history" as MessageId,
        targetText: "A previous conversation stays visible.",
      }),
      configureFixture(nextFixture) {
        nextFixture.serverConfig = {
          ...nextFixture.serverConfig,
          environment: {
            environmentId: BROWSER_ENVIRONMENT_ID,
            label: "Browser test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "2.0.0",
            orchestrationProtocolVersion: 2,
            capabilities: { repositoryIdentity: false, freshContext: true },
          },
        };
      },
    });
    await waitForServerConfigToApply();
    const editor = await waitForComposerEditor();
    const oldMessage = page.getByText("A previous conversation stays visible.");
    const banner = page.getByText("Your next message starts a fresh session.", { exact: false });
    await expect.element(oldMessage).toBeVisible();
    await userEvent.click(editor);
    await userEvent.keyboard("Keep this draft");
    const toggle = page.getByRole("button", { name: "Toggle workspace actions" });
    if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
    await page
      .getByRole("tablist", { name: "Workspace sections" })
      .getByRole("tab", { name: "Agents" })
      .click();
    const compact = page.getByRole("button", { name: "Compact", exact: true });
    await expect.element(compact).toBeEnabled();
    await page.getByRole("button", { name: "Fresh session", exact: true }).click();
    await expect.element(banner).toBeVisible();
    await expect.element(compact).toBeDisabled();
    expect(editor.textContent?.trim()).toBe("Keep this draft");
    await page.getByRole("button", { name: "Keep current session" }).click();
    await expect.element(banner).not.toBeInTheDocument();
    await expect.element(compact).toBeEnabled();
    expect(editor.textContent?.trim()).toBe("Keep this draft");

    await toggle.click();
    await userEvent.click(editor);
    const selectAll = isMacPlatform(navigator.platform)
      ? "{Meta>}a{/Meta}"
      : "{Control>}a{/Control}";
    await userEvent.keyboard(`${selectAll}{Backspace}/clear`);
    const clear = () => mounted.host.querySelector('[data-composer-item-id="slash:clear"]');
    await expect.poll(() => clear()?.textContent).toContain("Start a fresh session");
    await userEvent.keyboard("{Enter}");
    await expect.element(banner).toBeVisible();
    await expect.element(oldMessage).toBeVisible();
    await userEvent.keyboard("Fresh prompt");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() =>
        wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
            request.text === "Fresh prompt",
        ),
      )
      .toMatchObject({ freshContext: true, threadId: THREAD_ID });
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

  it("pages the active conversation timeline from its focused composer", async () => {
    const mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createAssistantHeavySnapshot({ includeProposedPlan: false }),
    });

    try {
      const timeline = await waitForMessageScrollContainer(mounted.host);
      await waitForAssistantRows(mounted.host, 18);
      const editor = await waitForComposerEditor();
      editor.focus();
      await expect.poll(() => timeline.scrollTop).toBeGreaterThan(timeline.clientHeight);
      const initialTop = timeline.scrollTop;

      await userEvent.keyboard("{PageUp}");
      await expect.poll(() => timeline.scrollTop).toBeLessThan(initialTop);
      const earlierTop = timeline.scrollTop;

      await userEvent.keyboard("{PageDown}");
      await expect.poll(() => timeline.scrollTop).toBeGreaterThan(earlierTop);
      expect(document.activeElement).toBe(editor);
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

  it("updates the elapsed time on a streaming response without another server event", async () => {
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "elapsed-time-prompt" as MessageId,
      targetText: "Show elapsed time",
      messagePairs: 1,
      sessionStatus: "running",
    });
    const createdAt = new Date().toISOString();
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({
          ...thread,
          messages: thread.messages.map((message) => ({
            ...message,
            createdAt,
            updatedAt: createdAt,
            streaming: message.role === "assistant",
          })),
        })),
      },
    });

    const elapsedText = () =>
      mounted.host.querySelector("[data-assistant-footer] p")?.textContent ?? "";
    await expect.poll(elapsedText).toContain(" • ");
    const initialText = elapsedText();
    await expect.poll(elapsedText).not.toBe(initialText);
  });

  it("keeps ordinary typing in the editor and sends the latest draft", async () => {
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createEmptyThreadSnapshot(),
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(editor);
    await userEvent.keyboard("A");
    await waitForLayout();
    expect(commitsSoFar()).toBeGreaterThan(0);
    startCounting();
    try {
      await userEvent.keyboard(" simple typing check");
      await expect.poll(() => editor.textContent).toBe("A simple typing check");
      await waitForLayout();
    } finally {
      const report = stopCounting();
      expect(report.components.ChatView ?? 0).toBeLessThanOrEqual(2);
      console.log("Composer typing renders", {
        keystrokes: " simple typing check".length,
        chat: report.components.ChatView ?? 0,
        editor: report.components.ThreadComposerEditor ?? 0,
      });
    }
    await page.getByRole("button", { name: "Send message" }).click();
    await expect
      .poll(() =>
        wsRequests.some(
          (request) =>
            request.type === "message.dispatch" &&
            JSON.stringify(request).includes("A simple typing check"),
        ),
      )
      .toBe(true);
  });

  it("updates a streaming assistant row without rerendering the conversation", async () => {
    const message = {
      ...createAssistantMessage({
        id: "msg-live-render-isolation" as MessageId,
        text: "Streaming",
        offsetSeconds: 6,
      }),
      streaming: true,
    };
    const base = createEmptyThreadSnapshot({ sessionStatus: "running" });
    const snapshot = {
      ...base,
      threads: base.threads.map((thread) => ({ ...thread, messages: [message] })),
    };
    await using mounted = await mountChatView({ viewport: DEFAULT_VIEWPORT, snapshot });
    const answer =
      mounted.host.querySelector<HTMLElement>(`[data-message-id="${message.id}"]`) ??
      (await waitForElement(
        () => mounted.host.querySelector<HTMLElement>(`[data-message-id="${message.id}"]`),
        "Assistant row did not mount.",
      ));
    await waitForLayout();
    startCounting();
    try {
      for (let index = 0; index < 8; index += 1) {
        const text = `Streaming ${"part ".repeat(index)}${index}`;
        rpcFixture.streamLatestMessage(
          THREAD_ID,
          {
            ...fixture,
            snapshot: {
              ...snapshot,
              threads: snapshot.threads.map((thread) => ({
                ...thread,
                messages: [{ ...message, text }],
              })),
            },
          },
          snapshot.snapshotSequence + index + 1,
        );
        await vi.waitFor(() => expect(answer.textContent).toContain(text), { interval: 10 });
      }
    } finally {
      const report = stopCounting();
      expect(report.components.StreamingAssistantMarkdown).toBeGreaterThan(0);
      expect(report.components.ChatView ?? 0).toBeLessThanOrEqual(2);
      console.log("Assistant streaming renders", {
        updates: 8,
        chat: report.components.ChatView ?? 0,
        assistantMarkdown: report.components.StreamingAssistantMarkdown ?? 0,
      });
    }
  });

  it("windows a long transcript and restores the same reading row after switching", async () => {
    const messages = Array.from({ length: 100 }, (_, index) =>
      createAssistantMessage({
        id: `transcript-window-${index}` as MessageId,
        text: `Review entry ${index} ${"with enough detail for multiple lines ".repeat(5)}`,
        offsetSeconds: index + 1,
      }),
    );
    const secondId = "transcript-window-second" as ThreadId;
    const snapshot = addThreadToSnapshot(createEmptyThreadSnapshot(), secondId);
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) =>
          thread.id === THREAD_ID ? { ...thread, messages } : thread,
        ),
      },
    });
    const scroll = await waitForMessageScrollContainer(mounted.host);
    const rows = () => scroll.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
    await waitForElement(
      () => scroll.querySelector('[aria-setsize="100"]'),
      "Timeline did not window.",
    );
    await expect.poll(() => rows().length).toBeLessThan(44);
    const mountedAtEnd = rows().length;
    await scrollMessageContainerTo(scroll, Math.floor(scroll.scrollHeight / 3));
    await waitForLayout();
    const firstVisible = Array.from(rows()).find(
      (row) => row.getBoundingClientRect().bottom > scroll.getBoundingClientRect().top + 24,
    )!;
    const rowId = firstVisible.dataset.timelineRowId!;
    expect(rowId).toMatch(/^transcript-window-/);
    const priorTop = firstVisible.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
    expect(
      peekTimelineReadingPosition(
        scopedThreadKey(scopeThreadRef(BROWSER_ENVIRONMENT_ID, THREAD_ID)),
      )?.rowId,
    ).toBe(rowId);
    startCounting();
    try {
      await mounted.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: BROWSER_ENVIRONMENT_ID, threadId: secondId },
      });
      await waitForComposerEditor();
      await mounted.router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: BROWSER_ENVIRONMENT_ID, threadId: THREAD_ID },
      });
      await expect
        .poll(() => {
          const current = mounted.host.querySelector<HTMLElement>('[data-chat-messages="true"]');
          const row = current?.querySelector<HTMLElement>(`[data-timeline-row-id="${rowId}"]`);
          if (!current || !row) return Infinity;
          return Math.abs(
            row.getBoundingClientRect().top - current.getBoundingClientRect().top - priorTop,
          );
        })
        .toBeLessThanOrEqual(5);
    } finally {
      const report = stopCounting();
      expect(report.components.ChatView ?? 0).toBeGreaterThan(0);
      console.log("Timeline switch render counts", {
        transcriptRows: messages.length,
        mountedAtEnd,
        commits: report.commits,
        chatViews: report.components.ChatView,
      });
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

  it("force-stops the same confirmed run on a second stop click", async () => {
    const runId = RunId.make("force-stop-fixture-run");
    const snapshot = createSnapshotForTargetUser({
      targetMessageId: "msg-user-force-stop" as MessageId,
      targetText: "force stop target",
      sessionStatus: "running",
    });
    await using mounted = await mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: {
        ...snapshot,
        threads: snapshot.threads.map((thread) => ({ ...thread, activeRunId: runId })),
      },
      configureFixture(fixture) {
        fixture.serverConfig = {
          ...fixture.serverConfig,
          environment: {
            environmentId: BROWSER_ENVIRONMENT_ID,
            label: "Browser test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "2.0.0",
            orchestrationProtocolVersion: 2,
            capabilities: { repositoryIdentity: false, freshContext: true, threadForceStop: true },
          },
        };
      },
    });
    await waitForServerConfigToApply();
    await page.getByRole("button", { name: "Stop generation", exact: true }).click();
    await expect
      .poll(() =>
        wsRequests.find(
          (request) =>
            request._tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand &&
            request.type === "run.interrupt",
        ),
      )
      .toMatchObject({ threadId: THREAD_ID, runId, holdQueue: true });
    await page.getByRole("button", { name: "Force stop session", exact: true }).click();
    await expect
      .poll(() =>
        wsRequests.find((request) => request._tag === ORCHESTRATION_V2_WS_METHODS.forceStopThread),
      )
      .toMatchObject({ threadId: THREAD_ID, runId });
    await expect
      .element(page.getByText("The shared provider remains available to other threads."))
      .toBeVisible();
    expect(mounted.host.querySelector('[aria-label="Force stop session"]')).toBeNull();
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

  it("shows inline access choices beside builds with in a wide conversation", async () => {
    await using mounted = await mountChatView({
      viewport: { name: "wide-composer", width: 1600, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
    });
    const access = page.getByRole("button", { name: "Permissions", exact: true });
    await access.click();
    const rail = page.getByRole("toolbar", { name: "Permissions" });
    await expect.element(rail).toBeVisible();
    expect(mounted.host.querySelector(".composer-row")?.contains(rail.element())).toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.element(access).toHaveFocus();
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

  it("resumes a reopened thread from a persisted projection cursor", async () => {
    const threadId = "persisted-projection-thread" as ThreadId;
    const cacheKey = threadProjectionCacheKey(BROWSER_ENVIRONMENT_ID, threadId);
    const text = "The transcript survives a reopened workspace";
    const base = createSnapshotForTargetUser({
      targetMessageId: "persisted-projection-message" as MessageId,
      targetText: text,
    });
    const snapshot = {
      ...base,
      threads: base.threads.map((thread) =>
        thread.id === THREAD_ID
          ? {
              ...thread,
              id: threadId,
              ...(thread.session ? { session: { ...thread.session, threadId } } : {}),
            }
          : thread,
      ),
    };
    const mount = () =>
      mountChatView({
        viewport: DEFAULT_VIEWPORT,
        snapshot,
        initialEntry: `/${BROWSER_ENVIRONMENT_ID}/${threadId}`,
      });
    const requests = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread &&
          request.threadId === threadId,
      );
    await removeCachedThreadProjection(cacheKey);
    try {
      {
        await using _first = await mount();
        await expect.element(page.getByText(text, { exact: true })).toBeVisible();
        await expect
          .poll(async () => (await loadCachedThreadProjection(cacheKey))?.snapshotSequence)
          .toBe(snapshot.snapshotSequence);
      }
      await using _second = await mount();
      await expect.poll(() => requests().at(-1)?.afterSequence).toBe(snapshot.snapshotSequence);
      expect(requests().at(-1)?.requestCompletionMarker).toBe(true);
      await expect.element(page.getByText(text, { exact: true })).toBeVisible();
    } finally {
      await removeCachedThreadProjection(cacheKey);
    }
  });

  it("hands a prefetched subthread to chat without starting a closed companion tool", async () => {
    const nextThreadId = "next-thread-browser-test" as ThreadId;
    const nextScope = `${BROWSER_ENVIRONMENT_ID}:${nextThreadId}`;
    const snapshot = addThreadToSnapshot(createEmptyThreadSnapshot(), nextThreadId);
    const threads = snapshot.threads.map((thread) =>
      thread.id === nextThreadId
        ? {
            ...thread,
            title: "Overmind · Review fixtures",
            lineage: {
              parentThreadId: THREAD_ID,
              relationshipToParent: "subagent" as const,
              rootThreadId: THREAD_ID,
            },
          }
        : thread,
    );
    await using mounted = await mountChatView({
      viewport: { name: "wide-companion", width: 1600, height: 1000 },
      snapshot: { ...snapshot, threads },
    });
    await waitForComposerEditor();
    const toggle = page.getByRole("button", { name: "Toggle companion side panel" });
    await toggle.click();
    await page.getByRole("button", { name: "Files Navigate the project" }).click();
    await expect
      .element(page.getByRole("tab", { name: "Files", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Close side panel" }).click();

    const row = page.getByRole("button", { name: /^Overmind · Review fixtures,/ });
    const detailRequests = () =>
      wsRequests.filter(
        (request) =>
          request._tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread &&
          request.threadId === nextThreadId,
      ).length;
    row.element().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await expect.poll(detailRequests).toBe(1);
    expect(mounted.router.state.location.pathname.endsWith(THREAD_ID)).toBe(true);
    await row.click({ position: { x: 16, y: 12 } });
    await expect
      .poll(() => mounted.router.state.location.pathname.endsWith(nextThreadId))
      .toBe(true);
    await expect.element(row).toHaveAttribute("aria-current", "page");
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    expect(detailRequests()).toBe(1);
    expect(useCompanionSurfaceStore.getState().workspaces[nextScope]).toBeUndefined();

    await toggle.click();
    await expect
      .element(page.getByRole("tab", { name: "Files", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    expect(useCompanionSurfaceStore.getState().workspaces[nextScope]?.tabs[0]?.kind).toBe("files");
    await page
      .getByRole("button", { name: /^Empty thread,/ })
      .click({ position: { x: 16, y: 12 } });
    await expect.poll(() => mounted.router.state.location.pathname.endsWith(THREAD_ID)).toBe(true);
    await expect
      .element(page.getByRole("tab", { name: "Files", exact: true }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("overlays the Agents workspace when a docked companion would squeeze the conversation", async () => {
    localStorage.setItem("chat_diff_sidebar_width", "650");
    await using mounted = await mountChatView({
      viewport: { name: "wide-companion", width: 1600, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
    });
    const toggle = page.getByRole("button", { name: "Toggle companion side panel" });
    const files = page.getByRole("tab", { name: "Files", exact: true });
    const sheet = page.getByRole("dialog", { name: "Agents side panel" });
    const editor = await waitForComposerEditor();
    editor.focus();
    await userEvent.keyboard("Draft kept across resize");
    await toggle.click();
    await page.getByRole("button", { name: "Files Navigate the project" }).click();
    await expect.element(files).toHaveAttribute("aria-selected", "true");
    const sidebar = mounted.host.querySelector(".agents-inline-companion")!;
    const gap = sidebar.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
    expect(gap.clientWidth).toBe(650);

    // The window is still wider than the old 1180px breakpoint.
    await page.viewport(1280, 1000);
    await expect.element(sheet).toBeVisible();
    await expect.element(files).toHaveAttribute("aria-selected", "true");
    const agents = mounted.host.querySelector<HTMLElement>("[data-agents-workspace]")!;
    const overlay = sheet.element().closest<HTMLElement>('[data-slot="sheet-viewport"]')!;
    expect(overlay.getBoundingClientRect()).toEqual(agents.getBoundingClientRect());
    expect(editor.isConnected).toBe(true);

    await sheet.getByRole("button", { name: "Close side panel" }).click();
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(toggle).toHaveFocus();
    expect(editor.textContent).toContain("Draft kept across resize");
    await toggle.click();
    await expect.element(sheet).toBeVisible();
    await expect.element(files).toHaveAttribute("aria-selected", "true");

    await page.viewport(1600, 1000);
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(files).toHaveAttribute("aria-selected", "true");
    expect(editor.isConnected).toBe(true);
    expect(editor.textContent).toContain("Draft kept across resize");
  });

  it.each(["normal", "maximized", "reduced motion"] as const)(
    "closes the wide companion panel without animating layout in %s mode",
    async (mode) => {
      const reduced = mode === "reduced motion";
      updateClientSettings((settings) => ({
        ...settings,
        reducedMotion: reduced ? "always" : "never",
      }));
      await using mounted = await mountChatView({
        viewport: { name: "wide-companion", width: 1600, height: 1000 },
        snapshot: createEmptyThreadSnapshot(),
      });
      const toggle = page.getByRole("button", { name: "Toggle companion side panel" });
      await toggle.click();
      if (mode === "normal") {
        await mounted.router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: BROWSER_ENVIRONMENT_ID, threadId: THREAD_ID },
          search: { diff: "1" },
        });
      }
      if (mode === "maximized")
        await page.getByRole("button", { name: "Expand side panel" }).click();
      const sidebar = mounted.host.querySelector<HTMLElement>(".agents-inline-companion")!;
      const panel = sidebar.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
      const gap = sidebar.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
      const width = panel.offsetWidth;
      const transitions = new Map<string, number>();
      panel.addEventListener("transitionrun", (event) => {
        if (event.target === panel) {
          transitions.set(event.propertyName, panel.offsetWidth);
        }
      });
      const close = page.getByRole("button", { name: "Close side panel" });
      (close.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      if (mode === "normal") {
        await expect.poll(() => mounted.router.state.location.search.diff).toBeUndefined();
      }
      expect(panel.inert).toBe(true);
      expect(gap.getAnimations()).toHaveLength(0);
      await expect.element(toggle).toHaveFocus();
      await expect.poll(() => getComputedStyle(panel).visibility).toBe("hidden");
      if (reduced) {
        expect(transitions.size).toBe(0);
      } else {
        expect(transitions.get("translate")).toBe(width);
        expect(transitions.has("right")).toBe(false);
      }
      expect(gap.getBoundingClientRect().width).toBe(0);
    },
  );

  it("keeps one close control for the docked Diffs panel and dismisses it before router cleanup", async () => {
    await using mounted = await mountChatView({
      viewport: { name: "wide-companion", width: 1600, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
    });
    const toggle = page.getByRole("button", { name: "Toggle companion side panel" });
    await toggle.click();
    await mounted.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: BROWSER_ENVIRONMENT_ID, threadId: THREAD_ID },
      search: { diff: "1" },
    });
    const close = page.getByRole("button", { name: "Close side panel" });
    await expect.element(close).toBeVisible();
    await expect.element(toggle).not.toBeInTheDocument();
    const navigate = mounted.router.navigate.bind(mounted.router);
    let finishClose = () => {};
    const pendingUrlCleanup = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    const pendingClose = vi
      .spyOn(mounted.router, "navigate")
      .mockImplementationOnce(async (options) => {
        await pendingUrlCleanup;
        return navigate(options);
      });
    try {
      await close.click();
      expect(pendingClose).toHaveBeenCalledOnce();
      expect(mounted.router.state.location.search.diff).toBe("1");
      await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
      await toggle.click();
      await expect.element(close).toBeVisible();
      await expect.element(toggle).not.toBeInTheDocument();
      finishClose();
      await expect.poll(() => mounted.router.state.location.search.diff).toBeUndefined();
      await expect.element(close).toBeVisible();
      await expect.element(toggle).not.toBeInTheDocument();
    } finally {
      finishClose();
      pendingClose.mockRestore();
    }
  });

  it("closes individual companion tool tabs without closing the panel", async () => {
    await using _mounted = await mountChatView({
      viewport: { name: "wide-companion", width: 1600, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
    });
    useRightPanelStore.getState().openPanel("diff");
    const tabs = page.getByRole("tablist", { name: "Open surfaces" });
    const diff = tabs.getByRole("tab", { name: "Diff" });
    const files = tabs.getByRole("tab", { name: "Files" });
    const launcher = page.getByRole("button", { name: "All surfaces" });

    await expect.element(diff).toHaveAttribute("aria-selected", "true");
    await launcher.click();
    await page.getByRole("button", { name: "Files Navigate the project" }).click();
    await expect.element(files).toHaveAttribute("aria-selected", "true");
    await tabs.getByRole("button", { name: "Close Files tab" }).click();
    await expect.element(files).not.toBeInTheDocument();
    await expect.element(launcher).toHaveAttribute("aria-pressed", "true");

    await diff.click();
    (diff.element() as HTMLElement).focus();
    await userEvent.keyboard("{Delete}");
    await expect.element(diff).not.toBeInTheDocument();
    await expect.element(page.getByRole("region", { name: "Choose a surface" })).toHaveFocus();
    await expect.element(page.getByRole("button", { name: "Close side panel" })).toBeVisible();
  });

  it.each([
    [560, 413],
    [659, 486],
  ] as const)(
    "keeps the workspace usable at %i × %i with the tour running",
    async (width, height) => {
      const tour = useGuidedTourStore.getState();
      useGuidedTourStore.setState({
        isStarted: true,
        isDismissed: false,
        isCollapsed: false,
        completedTasks: [],
      });
      try {
        await using _mounted = await mountChatView({
          viewport: { name: "high zoom", width, height },
          snapshot: createEmptyThreadSnapshot(),
        });
        const expand = page.getByRole("button", { name: "Expand sidebar", exact: true });
        const collapse = page.getByRole("button", { name: "Collapse sidebar", exact: true });
        const editor = await waitForComposerEditor();
        await expect.element(expand).toBeVisible();
        await expect.poll(() => document.querySelector(".startup-curtain")).toBeNull();
        await userEvent.click(editor);
        await userEvent.keyboard("Review the current project");
        const send = await waitForSendButton();
        await expect.element(send).toBeEnabled();
        const checklist = await waitForElement(
          () => document.querySelector<HTMLElement>(".tour-surface"),
          "Missing Workspace Tour",
        );
        const expectReachable = (target: Element) => {
          const rect = target.getBoundingClientRect();
          expect(rect.left).toBeGreaterThanOrEqual(0);
          expect(rect.right).toBeLessThanOrEqual(width);
          expect(rect.top).toBeGreaterThanOrEqual(0);
          expect(rect.bottom).toBeLessThanOrEqual(height);
          expect(
            target.contains(
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
            ),
          ).toBe(true);
        };
        await waitForLayout();
        await page.screenshot({
          path: `__screenshots__/workspace-actions/compact-chat-${width}.png`,
        });
        expectReachable(expand.element());
        expectReachable(editor);
        expectReachable(send);
        expectReachable(checklist);
        expect(checklist.getBoundingClientRect().bottom).toBeLessThan(
          editor.getBoundingClientRect().top,
        );
        const greeting = document
          .querySelector(".chat-empty-greeting > h2")!
          .getBoundingClientRect();
        const pill = checklist.getBoundingClientRect();
        expect(greeting.bottom <= pill.top || greeting.right <= pill.left).toBe(true);
        const composer = editor.closest('[data-chat-composer-card="true"]')!;
        const before = composer.getBoundingClientRect();
        await expand.click();
        await expect.element(collapse).toHaveFocus();
        await waitForLayout();
        await page.screenshot({
          path: `__screenshots__/workspace-actions/compact-drawer-${width}.png`,
        });
        expectReachable(collapse.element());
        expectReachable(document.querySelector('[data-slot="agents-project-breadcrumb"]')!);
        expect(composer.getBoundingClientRect().width).toBe(before.width);
        await userEvent.keyboard("{Escape}");
        await expect.element(expand).toHaveFocus();
        expect(editor.textContent).toContain("Review the current project");
        expectReachable(send);
        await page.viewport(1050, 750);
        await expect.element(collapse).toBeVisible();
        expect(localStorage.getItem("tabs.agentsSidebarCollapsed")).toBeNull();
      } finally {
        useGuidedTourStore.setState(tour);
      }
    },
  );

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
      await expect.element(toggle).toBeVisible();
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

  it("places workspace actions above the conversation in a narrow pane", async () => {
    const mounted = await mountChatView({
      viewport: { name: "narrow-workspace-actions", width: 720, height: 740 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "narrow-workspace-actions" as MessageId,
        targetText: "hello",
      }),
    });
    try {
      const toggle = page.getByRole("button", { name: "Toggle workspace actions" });
      await expect.element(toggle).toBeVisible();
      if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
      const rail = page.getByRole("complementary", { name: "Workspace action rail" });
      const editor = await waitForComposerEditor();
      await expect.element(rail).toBeVisible();
      const conversation = document.querySelector<HTMLElement>(".chat-workspace-body")!;
      await expect
        .poll(() => rail.element().getBoundingClientRect().bottom)
        .toBeLessThanOrEqual(conversation.getBoundingClientRect().top);
      expect(editor.getBoundingClientRect().top).toBeGreaterThan(
        rail.element().getBoundingClientRect().bottom,
      );
      expect(rail.element().getBoundingClientRect().height).toBeLessThanOrEqual(
        window.innerHeight * 0.3 + 1,
      );
      await rail.getByRole("button", { name: "Close workspace card" }).click();
      await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    } finally {
      await mounted.cleanup();
    }
  });

  const mcpProviderThreadId = "workspace-sign-in-provider-thread";
  const mcpSignInRequests = {
    threadId: THREAD_ID,
    records: {
      activeProviderThreadId: mcpProviderThreadId,
      runtimeRequests: [],
      turnItems: ["cloudflare", "github"].map(
        (server, index) =>
          ({
            type: "system_notice",
            id: `${server}-sign-in`,
            threadId: THREAD_ID,
            runId: null,
            nodeId: null,
            providerThreadId: mcpProviderThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: index + 1,
            status: "completed",
            title: `Sign in to ${server}`,
            message: `The ${server} MCP server needs authorization.`,
            startedAt: NOW_ISO,
            completedAt: NOW_ISO,
            updatedAt: NOW_ISO,
            mcpSignIn: { server },
          }) as const,
      ),
    },
  } satisfies TestFixture["pendingRequests"];

  it("hides saved work log entries and banners for disabled MCP connectors", async () => {
    const mounted = await mountChatView({
      viewport: { name: "disabled-mcp-sign-in", width: 1360, height: 900 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "disabled-mcp-sign-in" as MessageId,
        targetText: "hi",
      }),
      configureFixture: (next) => {
        next.pendingRequests = mcpSignInRequests;
        const settings = next.serverConfig.settings;
        next.serverConfig = {
          ...next.serverConfig,
          settings: {
            ...settings,
            providers: {
              ...settings.providers,
              codex: {
                ...settings.providers.codex,
                launchArgs: "-c mcp_servers.cloudflare.enabled=false",
              },
            },
          },
        };
      },
    });
    try {
      updateClientSettings((settings) => ({ ...settings, toolCallVisibility: "showAll" }));
      await expect.element(page.getByText("github needs authorization")).toBeVisible();
      await expect.element(page.getByText("Sign in to github", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Sign in to cloudflare")).not.toBeInTheDocument();
      await expect
        .element(page.getByText("cloudflare needs authorization"))
        .not.toBeInTheDocument();
    } finally {
      await mounted.cleanup();
    }
  });

  it("aligns grouped sign-in with the error banner and keeps workspace actions clear", async () => {
    const mounted = await mountChatView({
      viewport: { name: "workspace-sign-in", width: 1360, height: 900 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "workspace-sign-in-test" as MessageId,
        targetText: "hi",
      }),
      configureFixture: (nextFixture) => {
        nextFixture.pendingRequests = mcpSignInRequests;
      },
    });
    try {
      const toggle = page.getByRole("button", { name: "Toggle workspace actions" });
      await expect.element(toggle).toBeVisible();
      if (toggle.element().getAttribute("aria-expanded") !== "true") await toggle.click();
      const rail = page.getByRole("complementary", { name: "Workspace action rail" });
      const notice = page.getByRole("region", { name: "MCP server sign-in" });
      await expect.element(rail).toBeVisible();
      setThreadErrorInAtoms(
        THREAD_ID,
        "Your workspace is out of credits. Add credits to continue.",
        BROWSER_ENVIRONMENT_ID,
      );
      const error = page.getByRole("alert").filter({ hasText: "Your workspace is out of credits" });
      const group = notice.getByRole("group").filter({ hasText: "2 connectors need sign-in" });
      await expect.element(error).toBeVisible();
      await expect.element(group).toBeVisible();
      const expectAlignedBanners = (singleLine = true) => {
        const noticeBounds = group.element().getBoundingClientRect();
        const errorBounds = error.element().getBoundingClientRect();
        expect(noticeBounds.left).toBeCloseTo(errorBounds.left, 0);
        expect(noticeBounds.width).toBeCloseTo(errorBounds.width, 0);
        if (singleLine) expect(noticeBounds.height).toBeCloseTo(errorBounds.height, 0);
        return noticeBounds;
      };
      expect(expectAlignedBanners().right).toBeLessThan(
        rail.element().getBoundingClientRect().left,
      );
      await setViewport({ name: "narrow-workspace-sign-in", width: 1080, height: 900 });
      expect(expectAlignedBanners(false).right).toBeLessThan(
        rail.element().getBoundingClientRect().left,
      );

      await group.getByRole("button", { name: "Details", exact: true }).click();
      const signIn = notice.getByRole("button", { name: "Sign in to cloudflare" });
      await signIn.click();
      await expect
        .element(page.getByRole("dialog", { name: "Sign in to cloudflare" }))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Open authorization page" }))
        .toBeVisible();
      await userEvent.keyboard("{Escape}");
      await page.getByRole("button", { name: "Close workspace card", exact: true }).click();
      await expect.element(rail).not.toBeInTheDocument();
      expectAlignedBanners();
    } finally {
      await mounted.cleanup();
    }
  });

  it("anchors workspace actions above the composer without moving when an error appears", async () => {
    const mounted = await mountChatView({
      viewport: { name: "wide-error", width: 1840, height: 1100 },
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
      const canvas = mounted.host.querySelector<HTMLElement>(".chat-workspace-root")!;
      await expect
        .poll(() => {
          const heading = greeting.element().getBoundingClientRect();
          const workspace = canvas.getBoundingClientRect();
          return Math.abs(heading.left + heading.width / 2 - workspace.left - workspace.width / 2);
        })
        .toBeLessThanOrEqual(1);
      await expect
        .poll(() => greeting.element().getBoundingClientRect().right)
        .toBeLessThanOrEqual(rail.element().getBoundingClientRect().left);
      const originalDirection = canvas.dir;
      const originalMaxWidth = canvas.style.maxWidth;
      try {
        canvas.style.maxWidth = "740px";
        canvas.dir = "rtl";
        await expect.element(greeting).toBeVisible();
        await expect
          .poll(() => {
            const heading = greeting.element().getBoundingClientRect();
            return heading.top - rail.element().getBoundingClientRect().bottom;
          })
          .toBeGreaterThanOrEqual(0);
      } finally {
        canvas.dir = originalDirection;
        canvas.style.maxWidth = originalMaxWidth;
      }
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

  async function openReadyModelPicker(host: HTMLElement) {
    // Discovery replaces the initial "Select model" trigger as the account loads.
    // Wait for the account before Playwright derives a locator from its name.
    const trigger = () => host.querySelector<HTMLElement>("[data-model-picker-trigger]");
    await expect.poll(() => trigger()?.title).toBeTruthy();
    await userEvent.click(trigger()!);
  }

  function addResearchPiAccount(fixture: TestFixture) {
    const pi = makeTestServerProvider({
      instanceId: "pi-research",
      driver: "pi",
      displayName: "Pi research",
      checkedAt: NOW_ISO,
      showInteractionModeToggle: false,
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      models: [{ slug: "workspace", name: "Workspace model", isCustom: false, capabilities: null }],
    });
    fixture.serverConfig = {
      ...fixture.serverConfig,
      providers: [...fixture.serverConfig.providers, pi],
    };
  }

  it.each([1450, 440])(
    "keeps access choices without dedicated Plan for a named Pi account at %ipx",
    async (width) => {
      const snapshot = createEmptyThreadSnapshot();
      await using mounted = await mountChatView({
        viewport: { ...DEFAULT_VIEWPORT, width },
        snapshot: {
          ...snapshot,
          threads: snapshot.threads.map((thread) => ({
            ...thread,
            modelSelection: makeAppModelSelection("pi-research", "workspace"),
            session: thread.session && { ...thread.session, providerName: "pi" },
          })),
        },
        configureFixture: addResearchPiAccount,
      });
      const editor = await waitForComposerEditor();
      await expect
        .poll(() => mounted.host.querySelector("[data-model-picker-trigger]")?.textContent)
        .toContain("Workspace model");
      expect(
        mounted.host.querySelector('button[aria-label="Build mode, switch to plan"]:enabled'),
      ).toBeNull();
      editor.focus();
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await waitForLayout();
      expect(
        useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]?.interactionMode,
      ).not.toBe("plan");
      const access = page.getByRole("button", {
        name: width === 1450 ? "Permissions" : /Mode and access: builds/,
      });
      await access.click();
      await expect.element(access).toHaveAttribute("aria-expanded", "true");
      expect(page.getByRole("radio", { name: "Plan", exact: true }).query()).toBeNull();
      const inline = page.getByRole("toolbar", { name: "Permissions" }).query();
      for (const label of ["Supervised", "Auto-accept edits", "Full access"]) {
        await expect
          .element(page.getByRole(inline ? "button" : "radio", { name: new RegExp("^" + label) }))
          .toBeEnabled();
      }
    },
  );

  it("keeps a planned prompt unsent after switching to Pi until the user picks Build", async () => {
    await using mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1450, height: 1000 },
      snapshot: createEmptyThreadSnapshot(),
      configureFixture: addResearchPiAccount,
    });
    const editor = await waitForComposerEditor();
    await userEvent.click(await waitForInteractionModeButton("Chat"));
    await waitForInteractionModeButton("Plan");
    await userEvent.click(editor);
    await userEvent.keyboard("Review the design first");
    await openReadyModelPicker(mounted.host);
    await page.getByRole("button", { name: /^Pi research/ }).click();
    await page.getByText("Workspace model", { exact: true }).click();
    await userEvent.keyboard("{Escape}");
    const draft = () => useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID];
    await expect.poll(draft).toMatchObject({
      activeProvider: "pi-research",
      interactionMode: "plan",
      modelSelectionExplicit: true,
    });
    const dispatch = () => wsRequests.find((request) => request.type === "message.dispatch");
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await waitForLayout();
    expect(dispatch()).toBeUndefined();
    expect(editor.textContent).toContain("Review the design first");
    await userEvent.click(await waitForInteractionModeButton("Plan"));
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await expect.poll(dispatch).toMatchObject({
      threadId: THREAD_ID,
      modelSelection: { instanceId: "pi-research", model: "workspace" },
    });
  });

  it.each([false, true])(
    "runs one draft in separate worktrees and retries only the unconfirmed account (newer draft: %s)",
    async (newer) => {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(PROJECT_ID, THREAD_ID, { branch: "base" });
      await using mounted = await mountChatView({
        viewport: { name: "wide desktop", width: 1440, height: 1000 },
        snapshot: createDraftOnlySnapshot(),
        configureFixture(current) {
          current.workspaceFolders = { projectIsRepository: true, folders: [] };
          const codex = current.serverConfig.providers.find(
            (entry) => entry.instanceId === "codex",
          )!;
          current.serverConfig = {
            ...current.serverConfig,
            providers: [
              ...current.serverConfig.providers,
              {
                ...codex,
                instanceId: ProviderInstanceId.make("codex-office"),
                displayName: "Office",
              },
            ],
          };
        },
      });
      const editor = await waitForComposerEditor();
      await openReadyModelPicker(mounted.host);
      await page.getByRole("button", { name: "Office 2" }).click();
      const option = page.getByText("gpt-5.4", { exact: true });
      await expect.element(option).toBeVisible();
      option.element().dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByText("Separate worktrees")).toBeVisible();
      const api = await environmentApi(BROWSER_ENVIRONMENT_ID);
      let refused = false;
      const launch = vi
        .spyOn(api.orchestration, "launchThread")
        .mockImplementation(async (input) => {
          if (!refused && input.modelSelection.instanceId === "codex-office") {
            refused = true;
            if (newer)
              useComposerDraftStore.getState().setPrompt(SCOPED_THREAD_ID, "My later prompt");
            throw new Error("Lost response");
          }
          // Only the launch receipt is consumed here. The live shell supplies each projection.
          return { threadId: input.threadId!, resumed: false } as Awaited<
            ReturnType<typeof api.orchestration.launchThread>
          >;
        });
      try {
        await userEvent.click(editor);
        await userEvent.keyboard("Check both{Enter}");
        await expect.poll(() => launch.mock.calls.length).toBe(2);
        expect(launch.mock.calls.map(([input]) => input.modelSelection.instanceId)).toEqual([
          "codex",
          "codex-office",
        ]);
        expect(new Set(launch.mock.calls.map(([input]) => input.threadId)).size).toBe(2);
        expect(new Set(launch.mock.calls.map(([input]) => input.title)).size).toBe(2);
        for (const [input] of launch.mock.calls)
          expect(input).toMatchObject({
            projectId: PROJECT_ID,
            workspaceStrategy: { type: "worktree", baseRef: "base" },
            initialMessage: { text: "Check both" },
          });
        if (newer) {
          const restore = page.getByRole("button", { name: "Restore prompt" });
          await expect.element(restore).toBeDisabled();
          await expect.poll(() => editor.textContent).toContain("My later prompt");
          useComposerDraftStore.getState().clearComposerContent(SCOPED_THREAD_ID);
          await expect.element(restore).toBeEnabled();
          await restore.click();
          await expect.poll(() => editor.textContent).toContain("Check both");
        }
        await expect.element(page.getByRole("button", { name: "Start 1 worktree" })).toBeEnabled();
        expect(editor.textContent).toContain("Check both");
        await page.getByRole("button", { name: "Start 1 worktree" }).click();
        await expect.poll(() => launch.mock.calls.length).toBe(3);
        expect(launch.mock.calls[2]).toEqual(launch.mock.calls[1]);
        await expect.poll(() => editor.textContent).not.toContain("Check both");
        await expect.element(page.getByRole("button", { name: "Send message" })).toBeVisible();
        expect(wsRequests.some((request) => request.type === "message.dispatch")).toBe(false);
      } finally {
        launch.mockRestore();
      }
    },
  );

  it("defers a second account until send and dispatches to that exact instance", async () => {
    await using mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1440, height: 1000 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-switch-account" as MessageId,
        targetText: "Keep this context",
      }),
      configureFixture(fixture) {
        const codex = fixture.serverConfig.providers.find((entry) => entry.instanceId === "codex")!;
        fixture.serverConfig = {
          ...fixture.serverConfig,
          providers: [
            ...fixture.serverConfig.providers,
            {
              ...codex,
              instanceId: ProviderInstanceId.make("codex-office"),
              displayName: "Office",
            },
          ],
        };
      },
    });
    const editor = await waitForComposerEditor();
    await openReadyModelPicker(mounted.host);
    await page.getByRole("button", { name: "Office 2" }).click();
    await page.getByText("gpt-5.4", { exact: true }).click();
    await userEvent.keyboard("{Escape}");
    expect(useComposerDraftStore.getState().draftsByThreadId[SCOPED_THREAD_ID]).toMatchObject({
      activeProvider: "codex-office",
      modelSelectionExplicit: true,
    });
    expect(wsRequests.some((request) => request.type === "thread.model-selection.set")).toBe(false);
    await userEvent.click(editor);
    await userEvent.keyboard("Continue here{Enter}");
    await expect
      .poll(() => wsRequests.find((request) => request.type === "message.dispatch"))
      .toMatchObject({
        threadId: THREAD_ID,
        modelSelection: { instanceId: "codex-office", model: "gpt-5.4" },
      });
    expect(wsRequests.some((request) => request.type === "thread.model-selection.set")).toBe(false);
  });

  it("applies a model change to the same account without sending a prompt", async () => {
    await using mounted = await mountChatView({
      viewport: { name: "wide desktop", width: 1440, height: 1000 },
      snapshot: createSnapshotForTargetUser({
        targetMessageId: "msg-switch-model" as MessageId,
        targetText: "Change models",
      }),
    });
    await waitForComposerEditor();
    await openReadyModelPicker(mounted.host);
    await page.getByText("gpt-5.4", { exact: true }).click();
    await expect
      .poll(() => wsRequests.find((request) => request.type === "thread.model-selection.set"))
      .toMatchObject({
        threadId: THREAD_ID,
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      });
    expect(wsRequests.some((request) => request.type === "message.dispatch")).toBe(false);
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
