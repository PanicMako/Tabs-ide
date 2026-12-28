// @vitest-environment happy-dom
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type NativeApi,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderApprovalOption,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  getCustomerProfiles,
  PERSONAL_PROFILE_ID,
  switchCustomerProfile,
} from "~/connection/customerProfiles";
import {
  AppAtomRegistryProvider,
  appAtomRegistry,
  resetAppAtomRegistryForTests,
} from "~/state/atomRegistry";
import { environmentTagPreferencesAtom } from "~/state/environmentTags";
import { readModelStateAtom } from "~/state/readModel";
import type { Thread } from "~/types";

import {
  ChildThreadApprovals,
  deriveChildApprovals,
  discoverChildThreads,
  formatApprovalCreatedAt,
} from "./ChildThreadApprovals";

const mocks = vi.hoisted(() => ({
  environmentApi: vi.fn(),
  subscribeThreadProjection: vi.fn(),
  dispatchCommand: vi.fn(),
}));

vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentApi: mocks.environmentApi,
  getPrimaryEnvironmentId: () => "local",
}));

vi.mock("~/connection/threadProjectionSubscriptions", () => ({
  subscribeThreadProjection: mocks.subscribeThreadProjection,
}));

const parentId = ThreadId.make("parent");
const localEnvironment = EnvironmentId.make("local");
const at = DateTime.makeUnsafe("2026-12-26T10:00:00.000Z");
const mockApi = {
  orchestration: { dispatchCommand: mocks.dispatchCommand },
} as unknown as NativeApi;

type ProjectionListener = (projection: OrchestrationV2ThreadProjection) => void;

let subscriptions: Map<string, ProjectionListener>;
let roots: Array<{ host: HTMLElement; root: Root }>;

function thread(
  id: string,
  options: {
    environmentId?: string;
    projectId?: string;
    title?: string;
    isSubagent?: boolean;
    isSideChat?: boolean;
    parentThreadId?: string | null;
    delegatedFrom?: { environmentId: string; threadId: string } | null;
  } = {},
): Thread {
  return {
    id: ThreadId.make(id),
    archivedAt: null,
    ...(options.environmentId === undefined
      ? {}
      : { environmentId: EnvironmentId.make(options.environmentId) }),
    projectId: ProjectId.make(options.projectId ?? "project"),
    title: options.title ?? id,
    isSubagent: options.isSubagent,
    isSideChat: options.isSideChat,
    parentThreadId:
      options.parentThreadId === undefined || options.parentThreadId === null
        ? null
        : ThreadId.make(options.parentThreadId),
    delegatedFrom: options.delegatedFrom
      ? {
          environmentId: EnvironmentId.make(options.delegatedFrom.environmentId),
          threadId: ThreadId.make(options.delegatedFrom.threadId),
        }
      : options.delegatedFrom,
  } as unknown as Thread;
}

function request(
  id: string,
  overrides: Partial<OrchestrationV2RuntimeRequest> = {},
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make(id),
    nodeId: "node-1",
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: "session-1" },
    createdAt: at,
    resolvedAt: null,
    ...overrides,
  } as unknown as OrchestrationV2RuntimeRequest;
}

function approvalItem(
  requestId: string,
  overrides: {
    prompt?: string;
    appName?: string;
    options?: ReadonlyArray<ProviderApprovalOption>;
  } = {},
): OrchestrationV2TurnItem {
  return {
    id: `item-${requestId}`,
    type: "approval_request",
    requestId: RuntimeRequestId.make(requestId),
    requestKind: "command",
    ...overrides,
  } as unknown as OrchestrationV2TurnItem;
}

function projection(
  runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem> = [],
  visibleItems: ReadonlyArray<OrchestrationV2TurnItem> = [],
): OrchestrationV2ThreadProjection {
  return {
    runtimeRequests,
    turnItems,
    visibleTurnItems: visibleItems.map((item) => ({ item })),
  } as unknown as OrchestrationV2ThreadProjection;
}

function seedThreads(threads: ReadonlyArray<Thread>) {
  appAtomRegistry.set(readModelStateAtom, {
    projects: [],
    threads: [...threads],
    threadsHydrated: true,
  });
}

function installSubscriptionMock() {
  subscriptions = new Map();
  mocks.subscribeThreadProjection.mockImplementation(
    (
      _api: NativeApi,
      threadId: ThreadId,
      listener: ProjectionListener,
      _retainForSelection: boolean,
      options?: { environmentId?: EnvironmentId },
    ) => {
      const key = `${options?.environmentId ?? ""}:${threadId}`;
      subscriptions.set(key, listener);
      return () => {
        if (subscriptions.get(key) === listener) subscriptions.delete(key);
      };
    },
  );
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function emitProjection(
  threadId: string,
  value: OrchestrationV2ThreadProjection,
  environmentId = "local",
) {
  const listener = subscriptions.get(`${environmentId}:${threadId}`);
  expect(listener).toBeDefined();
  await act(async () => {
    listener?.(value);
  });
}

async function renderApprovals(
  onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void = vi.fn(),
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ host, root });
  await act(async () => {
    root.render(
      <AppAtomRegistryProvider>
        <ChildThreadApprovals
          parentThreadId={parentId}
          environmentId={localEnvironment}
          onOpenThread={onOpenThread}
        />
      </AppAtomRegistryProvider>,
    );
  });
  await flushMicrotasks();
  return { host, root, onOpenThread };
}

function buttonByText(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
}

async function clickButton(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
  });
  await flushMicrotasks();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  resetAppAtomRegistryForTests();
  roots = [];
  subscriptions = new Map();
  mocks.environmentApi.mockReset();
  mocks.subscribeThreadProjection.mockReset();
  mocks.dispatchCommand.mockReset();
  mocks.environmentApi.mockResolvedValue(mockApi);
  mocks.dispatchCommand.mockResolvedValue({ sequence: 1 });
  installSubscriptionMock();
  appAtomRegistry.set(environmentTagPreferencesAtom, {
    primaryEnvironmentId: "local",
    remoteTags: new Map(),
  });
});

afterEach(async () => {
  for (const { root, host } of roots) {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  }
  for (const { id } of getCustomerProfiles().profiles) {
    if (id !== PERSONAL_PROFILE_ID) deleteCustomerProfile(id);
  }
  switchCustomerProfile(PERSONAL_PROFILE_ID);
  resetAppAtomRegistryForTests();
  vi.unstubAllGlobals();
});

describe("discoverChildThreads", () => {
  it("finds nested subagents, side chats and delegated children, and filters scope", () => {
    const threads = [
      thread("parent", { environmentId: "local", parentThreadId: "child-a", isSubagent: true }),
      thread("child-a", {
        environmentId: "local",
        projectId: "p1",
        isSubagent: true,
        parentThreadId: "parent",
      }),
      thread("side", {
        environmentId: "local",
        projectId: "p1",
        isSideChat: true,
        parentThreadId: "parent",
      }),
      thread("disallowed-project", {
        environmentId: "local",
        projectId: "p2",
        isSubagent: true,
        parentThreadId: "parent",
      }),
      thread("grand", {
        environmentId: "local",
        projectId: "p1",
        isSubagent: true,
        parentThreadId: "child-a",
      }),
      thread("delegated", {
        environmentId: "remote",
        projectId: "p1",
        delegatedFrom: { environmentId: "local", threadId: "parent" },
      }),
      thread("delegated-child", {
        environmentId: "remote",
        projectId: "p1",
        isSubagent: true,
        parentThreadId: "delegated",
      }),
      thread("unrelated", { environmentId: "local", projectId: "p1" }),
    ];
    const parent = { environmentId: localEnvironment, threadId: parentId };

    expect(discoverChildThreads(threads, parent).map((target) => target.threadId)).toEqual([
      "child-a",
      "side",
      "disallowed-project",
      "delegated",
      "grand",
      "delegated-child",
    ]);

    const scope = {
      allowsEnvironment: (environmentId?: string) => environmentId === "local",
      allows: (environmentId: string | undefined, projectId: string) =>
        environmentId === "local" && projectId === "p1",
    };
    expect(discoverChildThreads(threads, parent, scope).map((target) => target.threadId)).toEqual([
      "child-a",
      "side",
      "grand",
    ]);
  });
});

describe("deriveChildApprovals", () => {
  it("projects pending provider approvals from runtime requests and approval items", () => {
    const options = [
      { decision: "accept", label: "Run" },
      { decision: "decline", label: "Stop", warning: "Runs an untrusted command" },
    ] as const;
    const live = request("req-live");
    const notResumable = request("req-not-resumable", {
      kind: "file-change",
      responseCapability: { type: "not_resumable", reason: "Session ended." },
    });
    const message = request("req-message", {
      kind: "file-read",
      responseCapability: { type: "message" },
    });
    const derived = deriveChildApprovals(
      projection(
        [
          live,
          request("req-user", { kind: "user_input" }),
          request("req-auth", { kind: "auth_refresh" }),
          request("req-dynamic", { kind: "dynamic_tool_call" }),
          request("req-resolved", { status: "resolved" }),
          notResumable,
          message,
        ],
        [
          approvalItem("req-live", { prompt: "Older prompt" }),
          approvalItem("req-live", {
            prompt: "Run npm test",
            appName: "Terminal",
            options,
          }),
        ],
        [approvalItem("req-message", { prompt: "Read secrets", appName: "Files" })],
      ),
    );

    expect(derived).toEqual([
      {
        requestId: RuntimeRequestId.make("req-live"),
        requestKind: "command",
        createdAt: "2026-12-26T10:00:00.000Z",
        detail: "Run npm test",
        appName: "Terminal",
        options,
        responseCapability: live.responseCapability,
      },
      {
        requestId: RuntimeRequestId.make("req-not-resumable"),
        requestKind: "file-change",
        createdAt: "2026-12-26T10:00:00.000Z",
        responseCapability: notResumable.responseCapability,
      },
      {
        requestId: RuntimeRequestId.make("req-message"),
        requestKind: "file-read",
        createdAt: "2026-12-26T10:00:00.000Z",
        detail: "Read secrets",
        appName: "Files",
        responseCapability: message.responseCapability,
      },
    ]);
  });

  it("formats runtime request timestamps from all projection representations", () => {
    expect(formatApprovalCreatedAt(at)).toBe("2026-12-26T10:00:00.000Z");
    expect(formatApprovalCreatedAt(new Date("2026-12-26T10:00:00.000Z"))).toBe(
      "2026-12-26T10:00:00.000Z",
    );
    expect(formatApprovalCreatedAt(Date.parse("2026-12-26T10:00:00.000Z"))).toBe(
      "2026-12-26T10:00:00.000Z",
    );
    expect(formatApprovalCreatedAt("already-iso")).toBe("already-iso");
  });
});

describe("ChildThreadApprovals", () => {
  it("renders a child approval, opens the child thread and responds to the child environment", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      {
        ...thread("idle-child", {
          environmentId: "local",
          isSubagent: true,
          parentThreadId: "parent",
        }),
        sidebarWork: {
          running: false,
          needsAttention: false,
          pendingRequest: null,
          lastSentAt: null,
          lastCompletedAt: null,
        },
      },
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const onOpenThread = vi.fn();
    const { host } = await renderApprovals(onOpenThread);
    expect(subscriptions.has("local:idle-child")).toBe(false);

    expect(mocks.environmentApi).toHaveBeenCalledWith(localEnvironment);
    expect(mocks.subscribeThreadProjection).toHaveBeenCalledWith(
      mockApi,
      ThreadId.make("child-1"),
      expect.any(Function),
      false,
      { environmentId: localEnvironment },
    );

    await emitProjection(
      "child-1",
      projection(
        [request("req-1")],
        [approvalItem("req-1", { prompt: "Run npm test", appName: "Terminal" })],
      ),
    );

    const section = host.querySelector("section");
    expect(section?.getAttribute("aria-label")).toBe("Approval from Fix bug");
    expect(host.textContent).toContain("Approval needed from");
    expect(host.textContent).toContain("Run npm test");
    expect(host.textContent).toContain("Terminal");
    expect(buttonByText(host, "Cancel turn")).toBeDefined();
    expect(buttonByText(host, "Decline")).toBeDefined();
    expect(buttonByText(host, "Allow for session")).toBeDefined();
    expect(buttonByText(host, "Approve once")).toBeDefined();

    await clickButton(buttonByText(host, "Fix bug"));
    expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("child-1"), localEnvironment);

    let resolveDispatch!: () => void;
    mocks.dispatchCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDispatch = () => resolve({ sequence: 1 });
        }),
    );
    const approve = buttonByText(host, "Approve once");
    const decline = buttonByText(host, "Decline");
    await act(async () => {
      approve?.click();
      decline?.click();
    });
    await flushMicrotasks();

    expect(mocks.dispatchCommand).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "runtime-request.respond",
        threadId: ThreadId.make("child-1"),
        requestId: RuntimeRequestId.make("req-1"),
        decision: "accept",
        commandId: expect.anything(),
      }),
    );
    expect(approve?.disabled).toBe(true);
    expect(decline?.disabled).toBe(true);

    await act(async () => {
      resolveDispatch();
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(approve?.disabled).toBe(false);

    await emitProjection("child-1", projection([]));
    expect(host.querySelector("section")).toBeNull();
  });

  it("disables responses and explains why when the child provider is gone", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const { host } = await renderApprovals();
    await emitProjection(
      "child-1",
      projection(
        [
          request("req-not-resumable", {
            kind: "file-change",
            responseCapability: { type: "not_resumable", reason: "Session ended." },
          }),
          request("req-message", {
            kind: "file-read",
            responseCapability: { type: "message" },
          }),
        ],
        [
          approvalItem("req-not-resumable", { prompt: "Write file" }),
          approvalItem("req-message", { prompt: "Read env" }),
        ],
      ),
    );

    const warning = "Provider process is gone. Interrupt or restart the child thread to respond.";
    expect(host.textContent?.split(warning).length).toBe(3);
    expect(host.textContent).toContain("Session ended.");
    const actionButtons = [...host.querySelectorAll("button")].filter((button) =>
      ["Cancel turn", "Decline", "Allow for session", "Approve once"].includes(
        button.textContent?.trim() ?? "",
      ),
    );
    expect(actionButtons).toHaveLength(8);
    expect(actionButtons.every((button) => button.disabled)).toBe(true);
    await clickButton(buttonByText(host, "Approve once"));
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it("shows submission errors and clears the alert on retry", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const { host } = await renderApprovals();
    await emitProjection(
      "child-1",
      projection([request("req-1")], [approvalItem("req-1", { prompt: "Run npm test" })]),
    );

    mocks.dispatchCommand.mockRejectedValueOnce("offline");
    await clickButton(buttonByText(host, "Approve once"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Failed to submit approval decision.",
    );

    mocks.dispatchCommand.mockRejectedValueOnce(new Error("Permission revoked."));
    await clickButton(buttonByText(host, "Approve once"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Permission revoked.");

    let resolveDispatch!: () => void;
    mocks.dispatchCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDispatch = () => resolve({ sequence: 1 });
        }),
    );
    const approve = buttonByText(host, "Approve once");
    await clickButton(approve);
    expect(mocks.dispatchCommand).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(approve?.disabled).toBe(true);

    await act(async () => {
      resolveDispatch();
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(approve?.disabled).toBe(false);
  });

  it("does not subscribe to child threads outside the active customer profile", async () => {
    createCustomerProfile(
      { name: "Scoped", machineIds: ["local"], localProjectIds: ["allowed"] },
      { activate: true },
    );
    seedThreads([
      thread("parent", { environmentId: "local", projectId: "allowed" }),
      thread("allowed-child", {
        environmentId: "local",
        projectId: "allowed",
        isSubagent: true,
        parentThreadId: "parent",
      }),
      thread("private-child", {
        environmentId: "local",
        projectId: "private",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    await renderApprovals();

    expect(mocks.environmentApi).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeThreadProjection).toHaveBeenCalledTimes(1);
    expect(mocks.subscribeThreadProjection).toHaveBeenCalledWith(
      mockApi,
      ThreadId.make("allowed-child"),
      expect.any(Function),
      false,
      { environmentId: localEnvironment },
    );
  });

  it("rechecks the active profile scope after awaiting the environment API", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const { host } = await renderApprovals();
    await emitProjection(
      "child-1",
      projection([request("req-1")], [approvalItem("req-1", { prompt: "Run npm test" })]),
    );

    let resolveApi!: (api: NativeApi) => void;
    mocks.environmentApi.mockImplementationOnce(
      () =>
        new Promise<NativeApi>((resolve) => {
          resolveApi = resolve;
        }),
    );
    await clickButton(buttonByText(host, "Approve once"));
    expect(mocks.environmentApi).toHaveBeenCalledTimes(2);

    await act(async () => {
      createCustomerProfile(
        { name: "Empty", machineIds: ["local"], localProjectIds: [] },
        { activate: true },
      );
    });
    await act(async () => {
      resolveApi(mockApi);
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it("rechecks that the child thread still exists after awaiting the environment API", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const { host } = await renderApprovals();
    await emitProjection(
      "child-1",
      projection([request("req-1")], [approvalItem("req-1", { prompt: "Run npm test" })]),
    );

    let resolveApi!: (api: NativeApi) => void;
    mocks.environmentApi.mockImplementationOnce(
      () =>
        new Promise<NativeApi>((resolve) => {
          resolveApi = resolve;
        }),
    );
    await clickButton(buttonByText(host, "Approve once"));
    await act(async () => {
      seedThreads([thread("parent", { environmentId: "local" })]);
    });
    await act(async () => {
      resolveApi(mockApi);
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });

  it("surfaces the environment machine guard error without dispatching", async () => {
    seedThreads([
      thread("parent", { environmentId: "local" }),
      thread("child-1", {
        environmentId: "local",
        title: "Fix bug",
        isSubagent: true,
        parentThreadId: "parent",
      }),
    ]);
    const { host } = await renderApprovals();
    await emitProjection(
      "child-1",
      projection([request("req-1")], [approvalItem("req-1", { prompt: "Run npm test" })]),
    );

    mocks.environmentApi.mockRejectedValueOnce(
      new Error("This machine is reconnecting. Try again when it is connected."),
    );
    await clickButton(buttonByText(host, "Approve once"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "This machine is reconnecting. Try again when it is connected.",
    );
    expect(mocks.dispatchCommand).not.toHaveBeenCalled();
  });
});
