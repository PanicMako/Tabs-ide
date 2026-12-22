import {
  CommandId,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WS_CHANNELS,
  WS_METHODS,
  type NativeApi,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  ProfileMachineError,
  switchCustomerProfile,
  updateCustomerProfile,
} from "./connection/customerProfiles";
import {
  isLegacySocketBlocked,
  legacySocketOrigin,
  setLegacySocketBlocked,
  subscribeLegacySocketBlocked,
} from "./connection/legacySocket";
import * as manualConnections from "./connection/manualConnections";
import { createMemoryStorage } from "./lib/storage";

vi.mock("./desktopWebSocketAuth", () => ({ authorizeDesktopWebSocket: vi.fn() }));
import { authorizeDesktopWebSocket } from "./desktopWebSocketAuth";
import { UnsupportedOnT3Error, WsTransport } from "./wsTransport";
import { createWsNativeApi } from "./wsNativeApi";

type WsEventType = "open" | "message" | "close" | "error";
type WsListener = (event?: { data?: unknown }) => void;

const sockets: MockWebSocket[] = [];

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  readonly sent: string[] = [];
  private readonly listeners = new Map<WsEventType, Set<WsListener>>();

  constructor(readonly url: string) {
    sockets.push(this);
  }

  addEventListener(type: WsEventType, listener: WsListener) {
    const listeners = this.listeners.get(type) ?? new Set<WsListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close");
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.emit("open");
  }

  serverMessage(data: unknown) {
    this.emit("message", { data });
  }

  error() {
    this.emit("error", { data: undefined });
  }

  private emit(type: WsEventType, event?: { data?: unknown }) {
    const listeners = this.listeners.get(type);
    if (!listeners) return;
    for (const listener of listeners) {
      listener(event);
    }
  }
}

const originalWebSocket = globalThis.WebSocket;

function getSocket(): MockWebSocket {
  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("Expected a websocket instance");
  }
  return socket;
}

beforeEach(() => {
  sockets.length = 0;
  vi.mocked(authorizeDesktopWebSocket).mockReset();

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: new URL("http://localhost:3020"),
      desktopBridge: undefined,
    },
  });

  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
  vi.restoreAllMocks();
});

describe("stock T3 worker transport", () => {
  const threadId = ThreadId.make("t3-thread");
  const commandId = CommandId.make("t3-command");
  const runId = RunId.make("queued-run");
  const messageId = MessageId.make("t3-message");
  const queueOperations = (api: NativeApi) => [
    {
      method: "orchestration.reconcileIntake",
      call: () => api.orchestration.reconcileIntake({ threadId, messageId }),
    },
    {
      method: "orchestration.recordCancellationIntent",
      call: () => api.orchestration.recordCancellationIntent({ threadId, messageId }),
    },
    {
      method: "orchestration.queue.resume",
      call: () => api.orchestration.dispatchCommand({ type: "queue.resume", threadId, commandId }),
    },
    {
      method: "orchestration.queued-run.reorder",
      call: () =>
        api.orchestration.dispatchCommand({
          type: "queued-run.reorder",
          threadId,
          commandId,
          runId,
          beforeRunId: null,
        }),
    },
    {
      method: "orchestration.queued-run.cancel",
      call: () =>
        api.orchestration.dispatchCommand({
          type: "queued-run.cancel",
          threadId,
          commandId,
          runId,
        }),
    },
    {
      method: "orchestration.queued-run.edit",
      call: () =>
        api.orchestration.dispatchCommand({
          type: "queued-run.edit",
          threadId,
          commandId,
          runId,
          text: "Edited note",
        }),
    },
    {
      method: "orchestration.queued-message.promote-to-steer",
      call: () =>
        api.orchestration.dispatchCommand({
          type: "queued-message.promote-to-steer",
          threadId,
          commandId,
          queuedRunId: runId,
          targetRunId: RunId.make("active-run"),
        }),
    },
  ];

  it("rejects and logs all seven queue operations before writing to a T3 socket", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const transport = new WsTransport({ url: "ws://localhost:3020", environmentKind: "t3" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      socket.open();
      const supportedSetup = [...socket.sent];
      const operations = queueOperations(api);
      for (const operation of operations) {
        await expect(operation.call()).rejects.toBeInstanceOf(UnsupportedOnT3Error);
      }
      expect(socket.sent).toEqual(supportedSetup);
      expect(debug.mock.calls).toEqual(
        operations.map(({ method }) => [`Blocked unsupported T3 RPC: ${method}`]),
      );
    } finally {
      transport.dispose();
    }
  });

  it("sends all seven queue operations to a Tabs socket", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const transport = new WsTransport({ url: "ws://localhost:3020", environmentKind: "tabs" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      socket.open();
      const operations = queueOperations(api);
      for (const [index, operation] of operations.entries()) {
        const reply = operation.call();
        const request = JSON.parse(socket.sent.at(-1)!);
        if (index < 2) {
          expect(request.tag).toBe(operation.method);
        } else {
          expect(request.tag).toBe(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
          expect(request.payload.type).toBe(operation.method.replace(/^orchestration\./, ""));
        }
        socket.serverMessage(
          JSON.stringify({
            _tag: "Exit",
            requestId: request.id,
            exit: { _tag: "Success", value: {} },
          }),
        );
        await expect(reply).resolves.toEqual({});
      }
      expect(socket.sent).toHaveLength(1 + operations.length);
      expect(debug).not.toHaveBeenCalled();
    } finally {
      transport.dispose();
    }
  });

  it("prevents workspace file reads, Tabs streams and queued dispatch on T3", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const transport = new WsTransport({ url: "ws://localhost:3020", environmentKind: "t3" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      socket.open();
      const supportedSetup = [...socket.sent];
      const onError = vi.fn();
      const stop = transport.subscribeRpc(
        WS_METHODS.teammatesSubscribe,
        () => ({}),
        String,
        vi.fn(),
        onError,
      );
      await expect(transport.request(WS_METHODS.projectsReadFile)).rejects.toBeInstanceOf(
        UnsupportedOnT3Error,
      );
      await expect(
        api.orchestration.dispatchCommand({
          type: "message.dispatch",
          commandId,
          messageId,
          threadId,
          text: "Queue me",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
        }),
      ).rejects.toBeInstanceOf(UnsupportedOnT3Error);
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(UnsupportedOnT3Error));
      expect(socket.sent).toEqual(supportedSetup);
      stop();
    } finally {
      transport.dispose();
    }
  });

  it("uses stock launch, thread stream, and read-only checkpoint RPCs", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", environmentKind: "t3" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      socket.open();
      const launchInput = {
        commandId,
        threadId,
        projectId: ProjectId.make("project"),
        title: "T3 worker",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" },
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "worktree", baseRef: "main", branch: "t3/test" },
        initialMessage: { messageId, text: "Update the test", attachments: [] },
      } as const;
      const launch = api.orchestration.launchThread(launchInput);
      const launchFrame = JSON.parse(socket.sent.at(-1)!);
      const launchedThread = { id: threadId, worktreePath: "/remote/worktree", branch: "t3/test" };
      expect(launchFrame).toMatchObject({
        tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
        payload: {
          ...launchInput,
          workspaceStrategy: { ...launchInput.workspaceStrategy, repositories: [] },
        },
      });
      socket.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: launchFrame.id,
          exit: {
            _tag: "Success",
            value: { threadId, resumed: false, projection: { thread: launchedThread } },
          },
        }),
      );
      await expect(launch).resolves.toMatchObject({
        threadId,
        projection: { thread: launchedThread },
      });

      const onThreadEvent = vi.fn();
      const unsubscribe = api.orchestration.subscribeThread(
        { threadId, afterSequence: 1 },
        onThreadEvent,
      );
      const subscription = JSON.parse(socket.sent.at(-1)!);
      expect(subscription.tag).toBe(ORCHESTRATION_V2_WS_METHODS.subscribeThread);
      expect(subscription.payload).toEqual({ threadId, afterSequence: 1 });
      const capturedAt = "2026-11-30T00:00:00.000Z";
      const checkpointEvent = {
        kind: "event",
        sequence: 2,
        event: {
          id: "event-2",
          type: "checkpoint.captured",
          threadId,
          occurredAt: capturedAt,
          payload: {
            id: "checkpoint-2",
            threadId,
            scopeId: "scope-1",
            runId,
            nodeId: "node-1",
            parentCheckpointId: null,
            ordinalWithinScope: 1,
            appRunOrdinal: 1,
            ref: "refs/t3/checkpoints/test/1",
            status: "ready",
            files: [{ path: "test.ts", additions: 1, deletions: 1 }],
            capturedAt,
          },
        },
      };
      socket.serverMessage(
        JSON.stringify({
          _tag: "Chunk",
          requestId: subscription.id,
          values: [checkpointEvent],
        }),
      );
      expect(onThreadEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: "event",
          sequence: 2,
          event: expect.objectContaining({
            type: "checkpoint.captured",
            payload: expect.objectContaining({ ref: "refs/t3/checkpoints/test/1" }),
          }),
        }),
      );
      unsubscribe();

      const checkpoint = api.orchestration.getFullThreadDiff({ threadId, toTurnCount: 1 });
      const checkpointRequest = JSON.parse(socket.sent.at(-1)!);
      const diff = "diff --git a/test.ts b/test.ts\n-old\n+new\n";
      socket.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: checkpointRequest.id,
          exit: { _tag: "Success", value: { threadId, fromTurnCount: 0, toTurnCount: 1, diff } },
        }),
      );
      await expect(checkpoint).resolves.toMatchObject({ diff });
      expect(
        socket.sent
          .map((frame) => JSON.parse(frame))
          .filter((frame) => frame._tag === "Request")
          .map((frame) => frame.tag),
      ).toEqual([
        WS_METHODS.subscribeServerConfig,
        ORCHESTRATION_V2_WS_METHODS.launchThread,
        ORCHESTRATION_V2_WS_METHODS.subscribeThread,
        ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
      ]);
    } finally {
      transport.dispose();
    }
  });

  it("reports an initial authenticated socket refusal without waiting for the RPC timeout", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020/ws", environmentKind: "t3" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const config = api.server.getConfig();
      getSocket().close();
      await expect(config).rejects.toThrow("Could not open the authenticated T3 Code connection.");
    } finally {
      transport.dispose();
    }
  });

  it("negotiates quota feeds on the initial socket and after renewing its ticket", async () => {
    vi.useFakeTimers();
    const transport = new WsTransport({
      clientCapabilities: ["httpUsageLimitSources"],
      url: "wss://machine.example/ws?wsTicket=first",
      environmentId: "machine",
      refreshUrl: async () => "wss://machine.example/ws?wsTicket=second",
    });
    try {
      const first = getSocket();
      const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
      expect(params(first.url)).toMatchObject({
        wsTicket: "first",
        clientCapabilities: "httpUsageLimitSources",
      });
      first.open();
      first.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(params(getSocket().url)).toMatchObject({
        wsTicket: "second",
        clientCapabilities: "httpUsageLimitSources",
      });
    } finally {
      transport.dispose();
      vi.useRealTimers();
    }
  });

  it("reports a rejected T3 socket upgrade after refreshing its ticket", async () => {
    vi.useFakeTimers();
    const onHandshakeError = vi.fn();
    const transport = new WsTransport({
      url: "ws://localhost:3020/ws?wsTicket=first",
      environmentId: "stock-t3",
      environmentKind: "t3",
      clientCapabilities: ["httpUsageLimitSources"],
      refreshUrl: async () => "ws://localhost:3020/ws?wsTicket=reconnect",
      onHandshakeError,
    });
    try {
      const socket = getSocket();
      const firstUrl = new URL(socket.url);
      expect(firstUrl.searchParams.get("orchestrationProtocol")).toBe("2");
      expect(firstUrl.searchParams.get("wsTicket")).toBe("first");
      expect(firstUrl.searchParams.has("clientCapabilities")).toBe(false);
      socket.open();
      socket.close();
      expect(onHandshakeError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      const replacement = getSocket();
      expect(replacement).not.toBe(socket);
      const replacementUrl = new URL(replacement.url);
      expect(replacementUrl.searchParams.get("orchestrationProtocol")).toBe("2");
      expect(replacementUrl.searchParams.get("wsTicket")).toBe("reconnect");
      expect(replacementUrl.searchParams.has("clientCapabilities")).toBe(false);
      replacement.close();
      expect(onHandshakeError).toHaveBeenCalledExactlyOnceWith(
        new Error("Could not open the authenticated T3 Code connection. Reconnect and try again."),
      );
    } finally {
      transport.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps the remote Git authentication reason from stock action failures", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020/ws", environmentKind: "t3" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      socket.open();
      const input = {
        action: "commit_push",
        actionId: "action-id",
        cwd: "/remote/worktree",
      } as const;
      const operation = api.git.runStackedAction(input);
      const request = JSON.parse(socket.sent.at(-1)!);
      expect(request).toMatchObject({ tag: WS_METHODS.gitRunStackedAction, payload: input });
      socket.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: request.id,
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: {
                  _tag: "GitCommandError",
                  reason: "authentication_failed",
                  detail: "Permission denied",
                },
              },
            ],
          },
        }),
      );
      await expect(operation).rejects.toMatchObject({
        _tag: "GitCommandError",
        reason: "authentication_failed",
        message: "Permission denied",
      });
    } finally {
      transport.dispose();
    }
  });
});

describe("legacy machine links", () => {
  const target = "wss://link.example/ws?wsTicket=unverified";
  let customer: string;

  function setLink(environmentId?: string) {
    const location = new URL("https://app.example/");
    location.searchParams.set("tabsWsUrl", target);
    if (environmentId) location.searchParams.set("tabsEnvironmentId", environmentId);
    Object.assign(window, { location });
  }

  beforeEach(() => {
    Object.assign(window, { localStorage: createMemoryStorage() });
    customer = createCustomerProfile({
      name: "Customer",
      machineIds: ["allowed"],
      localProjectIds: [],
    }).id;
  });

  afterEach(() => {
    switchCustomerProfile("personal");
    deleteCustomerProfile(customer);
    setLegacySocketBlocked(false);
  });

  it("can block startup before constructing the primary socket", () => {
    setLink("excluded");
    const change = vi.fn();
    const unsubscribe = subscribeLegacySocketBlocked(change);
    expect(isLegacySocketBlocked()).toBe(false);
    switchCustomerProfile(customer);
    expect(isLegacySocketBlocked()).toBe(true);
    expect(sockets).toHaveLength(0);
    expect(change).toHaveBeenCalledOnce();
    unsubscribe();
    switchCustomerProfile("personal");
    expect(change).toHaveBeenCalledOnce();
  });

  it.each([undefined, "excluded"])(
    "never opens an unidentified or excluded target (%s)",
    async (id) => {
      setLink(id);
      switchCustomerProfile(customer);
      const refresh = vi.spyOn(manualConnections, "resolveManualConnectionSocketUrl");
      const transport = new WsTransport();
      try {
        expect(sockets).toHaveLength(0);
        expect(isLegacySocketBlocked()).toBe(true);
        expect(transport.getState()).toBe("disposed");
        await expect(transport.request("probe")).rejects.toBeInstanceOf(ProfileMachineError);
        await expect(
          transport.authorizeDeviceMedia("https://link.example/api/device-hub/device"),
        ).rejects.toBeInstanceOf(ProfileMachineError);
        expect(() => transport.resolveHttpUrl("/attachments/one")).toThrow(ProfileMachineError);
        transport.reconnectAfterSystemResume();
        expect(sockets).toHaveLength(0);
        expect(refresh).not.toHaveBeenCalled();
      } finally {
        transport.dispose();
      }
    },
  );

  it("uses only the saved machine on first open and drops its connection on access removal", async () => {
    setLink("allowed");
    switchCustomerProfile(customer);
    const refresh = vi
      .spyOn(manualConnections, "resolveManualConnectionSocketUrl")
      .mockResolvedValue("wss://saved.example/ws?wsTicket=fresh");
    const transport = new WsTransport();
    const onChange = vi.fn();
    const unsubscribe = subscribeLegacySocketBlocked(onChange);
    try {
      await vi.dynamicImportSettled();
      expect(isLegacySocketBlocked()).toBe(false);
      expect(refresh).toHaveBeenCalledExactlyOnceWith("allowed");
      const socket = getSocket();
      expect(socket.url).toBe("wss://saved.example/ws?wsTicket=fresh&orchestrationProtocol=2");
      expect(legacySocketOrigin()).toBeNull();
      socket.open();
      expect(legacySocketOrigin()).toBe("https://saved.example");
      const request = transport.request("probe");
      Object.assign(window, { location: new URL("https://app.example/") });
      updateCustomerProfile(customer, { name: "Customer", machineIds: [], localProjectIds: [] });
      await expect(request).rejects.toBeInstanceOf(ProfileMachineError);
      expect(socket.readyState).toBe(MockWebSocket.CLOSED);
      expect(legacySocketOrigin()).toBeNull();
      expect(isLegacySocketBlocked()).toBe(true);
      expect(onChange).toHaveBeenCalledOnce();
      switchCustomerProfile("personal");
      expect(isLegacySocketBlocked()).toBe(true);
      transport.reconnectAfterSystemResume();
      expect(sockets).toHaveLength(1);
    } finally {
      unsubscribe();
      transport.dispose();
    }
  });

  it("discards late tickets after a switch away and back", async () => {
    setLink("allowed");
    switchCustomerProfile(customer);
    let finish!: (url: string) => void;
    const refresh = vi.spyOn(manualConnections, "resolveManualConnectionSocketUrl").mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    const transport = new WsTransport();
    try {
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      updateCustomerProfile(customer, { name: "Customer", machineIds: [], localProjectIds: [] });
      switchCustomerProfile("personal");
      finish("wss://saved.example/ws?wsTicket=late");
      await vi.dynamicImportSettled();
      expect(sockets).toHaveLength(0);
    } finally {
      transport.dispose();
    }
  });

  it("keeps Personal links working but stops an unverified address on entry to a customer profile", () => {
    setLink("allowed");
    const transport = new WsTransport();
    try {
      const socket = getSocket();
      expect(socket.url).toBe(`${target}&orchestrationProtocol=2`);
      socket.open();
      switchCustomerProfile(customer);
      expect(socket.readyState).toBe(MockWebSocket.CLOSED);
      expect(transport.getState()).toBe("disposed");
    } finally {
      transport.dispose();
    }
  });

  it("does not apply a page override to an explicit registry socket or a normal phone session", () => {
    vi.stubEnv("VITE_WS_URL", "");
    switchCustomerProfile(customer);
    setLink("excluded");
    const registered = new WsTransport({ url: "wss://saved.example/ws", environmentId: "allowed" });
    expect(getSocket().url).toBe("wss://saved.example/ws?orchestrationProtocol=2");
    Object.assign(window, { location: new URL("https://machine.example/phone") });
    const phone = new WsTransport();
    try {
      expect(getSocket().url).toBe("wss://machine.example/ws?orchestrationProtocol=2");
      switchCustomerProfile("personal");
      expect(registered.getState()).toBe("connecting");
      expect(phone.getState()).toBe("connecting");
    } finally {
      registered.dispose();
      phone.dispose();
      vi.unstubAllEnvs();
    }
  });
});

describe("WsTransport", () => {
  it("interrupts a dismissed desktop review and never replays an offline approval", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "rpc" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      const threadId = ThreadId.make("desktop");
      const reviewedWindow = {
        id: "selected",
        title: "Draft",
        app: "Notes",
        pid: 12,
        frame: { x: 3, y: 0, width: 600, height: 480 },
      };
      const preview = { op: "reviewSelection", threadId, reviewedWindow } as const;
      for (const command of [
        preview,
        { op: "attach", threadId, windowId: reviewedWindow.id, foreground: true },
        { op: "attachReadOnly", threadId, reviewedWindow },
        { op: "reveal", threadId, selector: "window:previous" },
        { op: "resume", threadId, selector: "window:previous", takeoverId: "handoff" },
      ] as const) {
        await expect(api.server.nativeComputer(command)).rejects.toThrow("disconnected");
      }
      const stop = api.server.nativeComputer({
        op: "revoke",
        threadId,
        selector: "window:previous",
      });
      socket.open();
      const requests = () =>
        socket.sent
          .map((line) => JSON.parse(line))
          .filter((req) => req.tag === WS_METHODS.serverNativeComputer);
      expect(requests().map((req) => req.payload.op)).toEqual(["revoke"]);
      socket.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: requests()[0].id,
          exit: { _tag: "Success", value: { grant: null } },
        }),
      );
      await expect(stop).resolves.toEqual({ grant: null });
      const controller = new AbortController();
      const pending = api.server.nativeComputer(preview, { signal: controller.signal });
      expect(requests()[1].payload).toEqual(preview);
      controller.abort();
      await expect(pending).rejects.toThrow("Request aborted");
      expect(JSON.parse(socket.sent.at(-1)!)).toEqual({
        _tag: "Interrupt",
        requestId: requests()[1].id,
      });
    } finally {
      transport.dispose();
    }
  });

  it("sends a source-device tap only on the current connection", async () => {
    vi.useFakeTimers();
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "rpc" });
    try {
      const api = createWsNativeApi({ transport, singleton: false });
      const socket = getSocket();
      const tap = {
        action: "sourceTap" as const,
        threadId: ThreadId.make("thread"),
        runId: "run",
        device: { hostId: "local", deviceId: "iphone" },
        observationId: "source-screen",
        x: 0.25,
        y: 0.4,
        viewport: { width: 393, height: 852 },
      };
      socket.open();
      socket.close();
      await expect(api.device.comparison(tap)).rejects.toThrow("disconnected");

      vi.advanceTimersByTime(500);
      const reconnected = getSocket();
      expect(reconnected).not.toBe(socket);
      reconnected.open();
      const requests = () =>
        reconnected.sent
          .map((message) => JSON.parse(message))
          .filter((message) => message.tag === WS_METHODS.deviceComparison);
      expect(requests()).toHaveLength(0);

      const freshTap = { ...tap, observationId: "fresh-source-screen" };
      const reply = api.device.comparison(freshTap);
      expect(requests()).toEqual([
        {
          _tag: "Request",
          id: expect.any(String),
          tag: WS_METHODS.deviceComparison,
          payload: freshTap,
          headers: [],
        },
      ]);
      reconnected.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: requests()[0].id,
          exit: { _tag: "Success", value: {} },
        }),
      );
      await expect(reply).resolves.toEqual({});
    } finally {
      transport.dispose();
      vi.useRealTimers();
    }
  });

  it("preserves publish recovery details from an encoded repository error", async () => {
    const transport = new WsTransport("ws://localhost:4050/ws");
    try {
      const socket = getSocket();
      socket.open();
      const result = transport.request("sourceControl.publishRepository", {});
      const request = JSON.parse(socket.sent[0]!);
      socket.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: request.id,
          exit: {
            _tag: "Failure",
            cause: [
              {
                _tag: "Fail",
                error: {
                  _tag: "SourceControlRepositoryError",
                  provider: "github",
                  operation: "publishRepository.push",
                  detail: "Repository created. Use Push to retry.",
                },
              },
            ],
          },
        }),
      );
      await expect(result).rejects.toMatchObject({
        message: "Repository created. Use Push to retry.",
        operation: "publishRepository.push",
      });
    } finally {
      transport.dispose();
    }
  });

  it("keeps a request pinned to the verified socket after a reconnect", async () => {
    vi.useFakeTimers();
    const transport = new WsTransport("ws://localhost:4050/ws");
    try {
      const first = getSocket();
      first.open();
      const generation = transport.getOpenConnectionGeneration();
      expect(generation).not.toBeNull();
      const sent = transport.request(
        "projects.transferWriteFile",
        { base64: "AA==" },
        {
          connectionGeneration: generation!,
        },
      );
      const request = JSON.parse(first.sent[0]!);
      expect(request.payload).toEqual({ base64: "AA==" });
      first.serverMessage(
        JSON.stringify({
          _tag: "Exit",
          requestId: request.id,
          exit: { _tag: "Success", value: {} },
        }),
      );
      await sent;
      first.close();
      vi.advanceTimersByTime(500);
      const replacement = getSocket();
      replacement.open();
      expect(replacement).not.toBe(first);
      await expect(
        transport.request(
          "projects.transferWriteFile",
          { base64: "AA==" },
          {
            connectionGeneration: generation!,
          },
        ),
      ).rejects.toThrow(/verified connection was interrupted/);
      expect(replacement.sent).toEqual([]);
    } finally {
      transport.dispose();
      vi.useRealTimers();
    }
  });

  it("renews device media tickets on the selected environment without forwarding the session URL", async () => {
    const refreshUrl = vi
      .fn()
      .mockResolvedValueOnce("wss://lab.test/ws?wsTicket=one")
      .mockResolvedValueOnce("wss://lab.test/ws?wsTicket=two")
      .mockResolvedValueOnce("wss://other.test/ws?wsTicket=private");
    const transport = new WsTransport({
      url: "wss://lab.test/ws?wsTicket=spent",
      environmentId: "lab",
      refreshUrl,
    });
    try {
      const path = "/api/device-hub/vendor/serve-sim/helper/ws?hostId=mac&device=id";
      expect(await transport.authorizeDeviceMedia("wss://lab.test" + path)).toBe(
        "wss://lab.test" + path + "&wsTicket=one",
      );
      expect(await transport.authorizeDeviceMedia("https://lab.test" + path)).toBe(
        "https://lab.test" + path + "&wsTicket=two",
      );
      await expect(transport.authorizeDeviceMedia("ws://localhost" + path)).rejects.toThrow(
        "proxy",
      );
      await expect(transport.authorizeDeviceMedia("https://lab.test" + path)).rejects.toThrow(
        "Reconnect",
      );
      expect(refreshUrl).toHaveBeenCalledTimes(3);
    } finally {
      transport.dispose();
    }
  });

  it.each([
    ["https://machine.example/pair#token=private", "wss://machine.example"],
    ["http://192.168.0.9:3773/", "ws://192.168.0.9:3773"],
  ])("uses the cookie-authenticated RPC endpoint on %s", (page, origin) => {
    vi.stubEnv("VITE_WS_URL", "");
    Object.assign(window, { location: new URL(page) });
    const transport = new WsTransport();
    try {
      expect(getSocket().url).toBe(`${origin}/ws?orchestrationProtocol=2`);
    } finally {
      transport.dispose();
      vi.unstubAllEnvs();
    }
  });

  it("negotiates the Tabs protocol with the original and renewed remote tickets", async () => {
    vi.useFakeTimers();
    const transport = new WsTransport({
      url: "wss://machine.example/ws?wsTicket=first",
      environmentId: "machine",
      refreshUrl: async () => "wss://machine.example/ws?wsTicket=second",
    });
    try {
      const first = getSocket();
      expect(first.url).toBe("wss://machine.example/ws?wsTicket=first&orchestrationProtocol=2");
      first.open();
      first.close();
      await vi.advanceTimersByTimeAsync(500);
      expect(getSocket().url).toBe(
        "wss://machine.example/ws?wsTicket=second&orchestrationProtocol=2",
      );
    } finally {
      transport.dispose();
      vi.useRealTimers();
    }
  });

  it("re-resolves the desktop backend after it becomes available during startup", () => {
    vi.useFakeTimers();
    const transport = new WsTransport();
    const initialSocket = getSocket();
    Object.assign(window, {
      desktopBridge: { getWsUrl: () => "ws://localhost:4050/ws?orchestrationProtocol=2" },
    });
    initialSocket.close();
    vi.advanceTimersByTime(500);
    expect(getSocket().url).toBe("ws://localhost:4050/ws?orchestrationProtocol=2");
    transport.dispose();
    vi.useRealTimers();
  });

  it("retries a booting desktop loopback server promptly, then restores outage backoff", () => {
    vi.useFakeTimers();
    Object.assign(window, { desktopBridge: { getWsUrl: () => "ws://127.0.0.1:4050/ws" } });
    const transport = new WsTransport("ws://127.0.0.1:4050/ws");
    getSocket().close();
    vi.advanceTimersByTime(99);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    getSocket().open();
    getSocket().close();
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    transport.dispose();
    vi.useRealTimers();
  });

  it("bounds fast startup retries and keeps remote endpoints on normal backoff", () => {
    vi.useFakeTimers();
    Object.assign(window, { desktopBridge: { getWsUrl: () => "ws://127.0.0.1:4050/ws" } });
    const local = new WsTransport("ws://127.0.0.1:4050/ws");
    vi.setSystemTime(Date.now() + 5_000);
    getSocket().close();
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    local.dispose();
    const remote = new WsTransport("wss://remote.example.test/ws");
    getSocket().close();
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(4);
    remote.dispose();
    vi.useRealTimers();
  });

  it("holds authentication until the desktop backend starts listening", async () => {
    let ready!: () => void;
    const listening = new Promise<void>((resolve) => {
      ready = resolve;
    });
    Object.assign(window, {
      desktopBridge: {
        getWsUrl: () => "ws://127.0.0.1:4050/ws?token=bootstrap",
        waitForBackendReady: () => listening,
      },
    });
    vi.mocked(authorizeDesktopWebSocket).mockResolvedValue("ws://127.0.0.1:4050/ws?wsTicket=ready");
    const transport = new WsTransport();
    await vi.dynamicImportSettled();
    expect(authorizeDesktopWebSocket).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
    ready();
    await vi.dynamicImportSettled();
    expect(sockets).toHaveLength(1);
    expect(getSocket().url).toContain("wsTicket=ready");
    transport.dispose();
  });

  it("waits for desktop authentication instead of creating failed sockets during backend boot", async () => {
    vi.useFakeTimers();
    Object.assign(window, {
      desktopBridge: { getWsUrl: () => "ws://127.0.0.1:4050/ws?token=bootstrap" },
    });
    vi.mocked(authorizeDesktopWebSocket)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce("ws://127.0.0.1:4050/ws?wsTicket=once");
    const transport = new WsTransport();
    await vi.dynamicImportSettled();
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    await vi.dynamicImportSettled();
    expect(sockets).toHaveLength(1);
    expect(getSocket().url).toContain("wsTicket=once");
    expect(getSocket().url).not.toContain("token=bootstrap");
    transport.dispose();
    vi.useRealTimers();
  });

  it.each([401, 404, 405])(
    "uses legacy socket fallback only for unsupported auth endpoints (HTTP %s)",
    async (status) => {
      vi.useFakeTimers();
      Object.assign(window, {
        desktopBridge: { getWsUrl: () => "ws://127.0.0.1:4050/ws?token=bootstrap" },
      });
      vi.mocked(authorizeDesktopWebSocket).mockRejectedValue(
        Object.assign(new Error("auth response"), { status }),
      );
      const transport = new WsTransport();
      await vi.dynamicImportSettled();
      expect(sockets).toHaveLength(status === 401 ? 0 : 1);
      transport.dispose();
      vi.useRealTimers();
    },
  );
  it("notifies connection listeners after every successful open", () => {
    vi.useFakeTimers();
    const listener = vi.fn();
    const transport = new WsTransport("ws://remote.example.test/ws");
    const unsubscribe = transport.onOpen(listener);
    getSocket().open();
    expect(listener).toHaveBeenCalledTimes(1);

    getSocket().close();
    vi.advanceTimersByTime(500);
    getSocket().open();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    transport.dispose();
    vi.useRealTimers();
  });

  it("reconnects its configured endpoint after system resume", () => {
    vi.useFakeTimers();
    const transport = new WsTransport("ws://remote.example.test/ws");
    const socket = getSocket();
    socket.open();

    transport.reconnectAfterSystemResume();
    vi.advanceTimersByTime(500);

    expect(sockets).toHaveLength(2);
    expect(getSocket().url).toBe("ws://remote.example.test/ws?orchestrationProtocol=2");
    transport.dispose();
    vi.useRealTimers();
  });

  it("refreshes an environment ticket before reconnecting", async () => {
    vi.useFakeTimers();
    const refreshUrl = vi.fn(async () => "ws://remote.example.test/fresh-ticket");
    const transport = new WsTransport({
      url: "ws://remote.example.test/initial-ticket",
      environmentId: "environment-remote",
      refreshUrl,
    });
    getSocket().open();
    getSocket().close();

    await vi.advanceTimersByTimeAsync(500);

    expect(refreshUrl).toHaveBeenCalledOnce();
    expect(getSocket().url).toBe("ws://remote.example.test/fresh-ticket");
    transport.dispose();
    vi.useRealTimers();
  });

  it("defaults to rpc protocol when unspecified", async () => {
    const transport = new WsTransport("ws://localhost:3020");
    const socket = getSocket();
    socket.open();
    const promise = transport.request("probe", { ping: true });
    const sent = JSON.parse(socket.sent.at(-1)!);
    expect(sent).toMatchObject({ _tag: "Request", tag: "probe", payload: { ping: true } });
    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: sent.id,
        exit: { _tag: "Success", value: { pong: true } },
      }),
    );
    await expect(promise).resolves.toEqual({ pong: true });
    transport.dispose();
  });

  it("routes valid push envelopes to channel listeners", () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();
    socket.open();

    const listener = vi.fn();
    transport.subscribe(WS_CHANNELS.serverConfigUpdated, listener);

    socket.serverMessage(
      JSON.stringify({
        type: "push",
        sequence: 1,
        channel: WS_CHANNELS.serverConfigUpdated,
        data: { issues: [], providers: [] },
      }),
    );

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      type: "push",
      sequence: 1,
      channel: WS_CHANNELS.serverConfigUpdated,
      data: { issues: [], providers: [] },
    });

    transport.dispose();
  });

  it("resolves pending requests for valid response envelopes", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();
    socket.open();

    const requestPromise = transport.request("projects.list");
    const sent = socket.sent.at(-1);
    if (!sent) {
      throw new Error("Expected request envelope to be sent");
    }

    const requestEnvelope = JSON.parse(sent) as { id: string };
    socket.serverMessage(
      JSON.stringify({
        id: requestEnvelope.id,
        result: { projects: [] },
      }),
    );

    await expect(requestPromise).resolves.toEqual({ projects: [] });

    transport.dispose();
  });

  it("drops malformed envelopes without crashing transport", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();
    socket.open();

    const listener = vi.fn();
    transport.subscribe(WS_CHANNELS.serverConfigUpdated, listener);

    socket.serverMessage("{ invalid-json");
    socket.serverMessage(
      JSON.stringify({
        type: "push",
        sequence: 2,
        channel: 42,
        data: { bad: true },
      }),
    );
    socket.serverMessage(
      JSON.stringify({
        type: "push",
        sequence: 3,
        channel: WS_CHANNELS.serverConfigUpdated,
        data: { issues: [], providers: [] },
      }),
    );

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      type: "push",
      sequence: 3,
      channel: WS_CHANNELS.serverConfigUpdated,
      data: { issues: [], providers: [] },
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenNthCalledWith(
      1,
      "Dropped inbound WebSocket envelope",
      expect.any(String),
    );
    expect(warnSpy).toHaveBeenNthCalledWith(
      2,
      "Dropped inbound WebSocket envelope",
      expect.stringContaining("Missing key"),
    );

    transport.dispose();
  });

  it("queues requests until the websocket opens", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();

    const requestPromise = transport.request("projects.list");
    expect(socket.sent).toHaveLength(0);

    socket.open();
    expect(socket.sent).toHaveLength(1);
    const requestEnvelope = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    socket.serverMessage(
      JSON.stringify({
        id: requestEnvelope.id,
        result: { projects: [] },
      }),
    );

    await expect(requestPromise).resolves.toEqual({ projects: [] });
    transport.dispose();
  });

  it("does not create a timeout for requests with timeoutMs null", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const socket = getSocket();
    socket.open();

    const requestPromise = transport.request(
      "git.runStackedAction",
      { cwd: "/repo" },
      { timeoutMs: null },
    );
    const sent = socket.sent.at(-1);
    if (!sent) {
      throw new Error("Expected request envelope to be sent");
    }
    const requestEnvelope = JSON.parse(sent) as { id: string };

    socket.serverMessage(
      JSON.stringify({
        id: requestEnvelope.id,
        result: { ok: true },
      }),
    );

    await expect(requestPromise).resolves.toEqual({ ok: true });
    expect(timeoutSpy.mock.calls.some(([callback]) => typeof callback === "function")).toBe(false);

    transport.dispose();
  });

  it("rejects pending requests when the websocket closes", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();
    socket.open();

    const requestPromise = transport.request(
      "git.runStackedAction",
      { cwd: "/repo" },
      { timeoutMs: null },
    );

    socket.close();

    await expect(requestPromise).rejects.toThrow("WebSocket connection closed.");
    transport.dispose();
  });

  it("coalesces outbound requests with the same coalesceKey while disconnected", async () => {
    const transport = new WsTransport({ url: "ws://localhost:3020", protocol: "legacy" });
    const socket = getSocket();

    const first = transport.request(
      "server.reportClientActivity",
      { step: 1 },
      { coalesceKey: "client-1" },
    );
    const second = transport.request(
      "server.reportClientActivity",
      { step: 2 },
      { coalesceKey: "client-1" },
    );
    const third = transport.request(
      "server.reportClientActivity",
      { step: 3 },
      { coalesceKey: "client-1" },
    );

    // Superseded requests resolve cleanly without hanging
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();

    // Socket opens
    socket.open();
    expect(socket.sent).toHaveLength(1);

    const sent = JSON.parse(socket.sent[0]!) as { body: { step: number }; id: string };
    expect(sent.body.step).toBe(3);

    socket.serverMessage(
      JSON.stringify({
        id: sent.id,
        result: { ok: true },
      }),
    );

    await expect(third).resolves.toEqual({ ok: true });
    transport.dispose();
  });

  it("supports request cancellation via AbortSignal without leaking pending requests", async () => {
    const transport = new WsTransport("ws://localhost:3020");
    const socket = getSocket();
    const controller = new AbortController();

    const requestPromise = transport.request(
      "server.reportClientActivity",
      {},
      { signal: controller.signal },
    );

    controller.abort();
    await expect(requestPromise).rejects.toThrow("Request aborted");

    socket.open();
    expect(socket.sent).toHaveLength(0);

    transport.dispose();
  });

  it("times out slow requests at bounded timeoutMs and removes them from queue", async () => {
    vi.useFakeTimers();
    const transport = new WsTransport("ws://localhost:3020");
    const socket = getSocket();

    const requestPromise = transport.request(
      "server.reportClientActivity",
      {},
      { timeoutMs: 5_000 },
    );

    const assertion = expect(requestPromise).rejects.toThrow(
      "Request timed out: server.reportClientActivity",
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;

    socket.open();
    expect(socket.sent).toHaveLength(0);

    transport.dispose();
    vi.useRealTimers();
  });
});

it("does not log the authenticated WebSocket URL on connection failure", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const transport = new WsTransport({ url: "ws://localhost:3020/?token=private-credential" });
  getSocket().error();
  expect(warn).toHaveBeenCalled();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private-credential");
  expect(JSON.stringify(warn.mock.calls)).not.toContain("token=");
  transport.dispose();
  warn.mockRestore();
});

it("omits credentials from initialization errors and connection timeouts", () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const transport = new WsTransport({ url: "ws://localhost:3020/?token=private-credential" });
  vi.advanceTimersByTime(5000);
  transport.dispose();
  globalThis.WebSocket = class {
    constructor() {
      throw new Error("ws://localhost/?token=private-credential");
    }
  } as unknown as typeof WebSocket;
  const failing = new WsTransport({ url: "ws://localhost:3020/?token=private-credential" });
  expect(warn.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private-credential");
  failing.dispose();
  warn.mockRestore();
  vi.useRealTimers();
});

it("resolves signed media URLs against the selected environment's HTTP origin", () => {
  const transport = new WsTransport("wss://remote.example.test/ws?ticket=secret");
  expect(transport.resolveHttpUrl("/api/assets/file?signature=signed")).toBe(
    "https://remote.example.test/api/assets/file?signature=signed",
  );
  transport.dispose();
});

it("sends RPC unary requests and settles typed success and failure exits", async () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const socket = getSocket();
  socket.open();
  const success = transport.request("server.getConfig", {});
  const request = JSON.parse(socket.sent[0]!);
  expect(request).toEqual({
    _tag: "Request",
    id: "1",
    tag: "server.getConfig",
    payload: {},
    headers: [],
  });
  socket.serverMessage(
    JSON.stringify({
      _tag: "Exit",
      requestId: "1",
      exit: { _tag: "Success", value: { ready: true } },
    }),
  );
  await expect(success).resolves.toEqual({ ready: true });
  const failure = transport.request("orchestrationV2.dispatchCommand", {});
  socket.serverMessage(
    JSON.stringify({
      _tag: "Exit",
      requestId: "2",
      exit: {
        _tag: "Failure",
        cause: [
          {
            _tag: "Fail",
            error: {
              _tag: "OrchestratorCommandRejectedError",
              message: "Thread no longer exists.",
              cause: { reason: "missing" },
            },
          },
        ],
      },
    }),
  );
  await expect(failure).rejects.toThrow("Thread no longer exists.");
  await expect(failure).rejects.toMatchObject({
    _tag: "OrchestratorCommandRejectedError",
    cause: { reason: "missing" },
  });
  transport.dispose();
});

it("uses the reason from a provider update failure as its message", async () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  try {
    const socket = getSocket();
    socket.open();
    const update = transport.request(WS_METHODS.serverUpdateProvider, { provider: "copilot" });
    const reason = "This provider does not support one-click updates.";
    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: "1",
        exit: {
          _tag: "Failure",
          cause: [
            {
              _tag: "Fail",
              error: { _tag: "ServerProviderUpdateError", provider: "copilot", reason },
            },
          ],
        },
      }),
    );
    await expect(update).rejects.toMatchObject({
      _tag: "ServerProviderUpdateError",
      message: reason,
    });
  } finally {
    transport.dispose();
  }
});

it("acknowledges decoded stream chunks and resumes from the last watermark after reconnect", () => {
  vi.useFakeTimers();
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  let sequence = 0;
  const received: number[] = [];
  const error = vi.fn();
  const unsubscribe = transport.subscribeRpc(
    "orchestrationV2.subscribeShell",
    () => ({ afterSequence: sequence }),
    Schema.decodeUnknownSync(Schema.Number),
    (value) => {
      sequence = value;
      received.push(value);
    },
    error,
  );
  getSocket().open();
  const first = getSocket();
  first.serverMessage(JSON.stringify({ _tag: "Chunk", requestId: "1", values: [1, 2] }));
  expect(received).toEqual([1, 2]);
  expect(JSON.parse(first.sent.at(-1)!)).toEqual({ _tag: "Ack", requestId: "1" });
  first.close();
  vi.advanceTimersByTime(500);
  getSocket().open();
  expect(JSON.parse(getSocket().sent[0]!)).toMatchObject({
    _tag: "Request",
    payload: { afterSequence: 2 },
  });
  const secondId = JSON.parse(getSocket().sent[0]!).id;
  unsubscribe();
  expect(JSON.parse(getSocket().sent.at(-1)!)).toEqual({ _tag: "Interrupt", requestId: secondId });
  expect(error).not.toHaveBeenCalled();
  transport.dispose();
  vi.useRealTimers();
});

it("delivers preview broker request chunks and registers again after host eviction", () => {
  vi.useFakeTimers();
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const api = createWsNativeApi({ transport, singleton: false });
  const receive = vi.fn();
  const onResubscribe = vi.fn();
  const onDisconnect = vi.fn();
  const host = {
    clientId: "desktop-test",
    environmentId: EnvironmentId.make("environment-test"),
    supportedOperations: ["readWorkflowReceipt"] as const,
  };
  const stop = api.preview.automation.connect(host, receive, { onResubscribe, onDisconnect });
  try {
    const socket = getSocket();
    socket.open();
    const registrations = () =>
      socket.sent
        .map((frame) => JSON.parse(frame))
        .filter(
          (frame) => frame._tag === "Request" && frame.tag === WS_METHODS.previewAutomationConnect,
        );
    const [registration] = registrations();
    expect(registration.payload).toEqual(host);
    const values = [
      { type: "connected", connectionId: "connection-1" },
      {
        type: "request",
        connectionId: "connection-1",
        request: {
          requestId: "preview-1",
          threadId: "thread-1",
          tabId: "agents-surface-draft",
          tabIdExplicit: true,
          operation: "readWorkflowReceipt",
          input: {},
          timeoutMs: 15_000,
        },
      },
    ];
    socket.serverMessage(JSON.stringify({ _tag: "Chunk", requestId: registration.id, values }));
    expect(receive.mock.calls).toEqual(values.map((event) => [event]));
    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ _tag: "Ack", requestId: registration.id });

    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: registration.id,
        exit: { _tag: "Success", value: null },
      }),
    );
    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(registrations()).toHaveLength(1);
    vi.advanceTimersByTime(250);
    expect(registrations()).toHaveLength(2);
    expect(onResubscribe).toHaveBeenCalledOnce();
    socket.close();
    expect(onDisconnect).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(500);
    const reconnected = getSocket();
    reconnected.open();
    const restored = reconnected.sent
      .map((frame) => JSON.parse(frame))
      .find(
        (frame) => frame._tag === "Request" && frame.tag === WS_METHODS.previewAutomationConnect,
      );
    expect(restored?.payload).toEqual(host);
    expect(onResubscribe).toHaveBeenCalledTimes(2);
    stop();
    expect(JSON.parse(reconnected.sent.at(-1)!)).toEqual({
      _tag: "Interrupt",
      requestId: restored.id,
    });
  } finally {
    stop();
    transport.dispose();
    vi.useRealTimers();
  }
});

it("interrupts malformed stream data without acknowledging or advancing it", () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const received = vi.fn();
  const error = vi.fn();
  transport.subscribeRpc(
    "stream",
    () => ({}),
    Schema.decodeUnknownSync(Schema.Number),
    received,
    error,
  );
  const socket = getSocket();
  socket.open();
  socket.serverMessage(JSON.stringify({ _tag: "Chunk", requestId: "1", values: ["wrong"] }));
  expect(received).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledTimes(1);
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ _tag: "Interrupt", requestId: "1" });
  expect(socket.sent.some((frame) => JSON.parse(frame)._tag === "Ack")).toBe(false);
  transport.dispose();
});

it("acknowledges finite operation chunks and waits for the successful exit", async () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const socket = getSocket();
  socket.open();
  const onChunk = vi.fn();
  const operation = transport.request("git.runStackedAction", {}, { onChunk });
  socket.serverMessage(
    JSON.stringify({ _tag: "Chunk", requestId: "1", values: [{ kind: "phase_started" }] }),
  );
  expect(onChunk).toHaveBeenCalledWith([{ kind: "phase_started" }]);
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ _tag: "Ack", requestId: "1" });
  socket.serverMessage(JSON.stringify({ _tag: "Exit", requestId: "1", exit: { _tag: "Success" } }));
  await expect(operation).resolves.toBeUndefined();
  transport.dispose();
});

it("interrupts malformed finite operation chunks without acknowledging them", async () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const socket = getSocket();
  socket.open();
  const operation = transport.request(
    "git.runStackedAction",
    {},
    {
      onChunk: () => {
        throw Error("Invalid progress");
      },
    },
  );
  socket.serverMessage(JSON.stringify({ _tag: "Chunk", requestId: "1", values: [{}] }));
  await expect(operation).rejects.toThrow("Invalid progress");
  expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ _tag: "Interrupt", requestId: "1" });
  transport.dispose();
});

it("settles void Git mutation responses whose JSON omits the undefined value", async () => {
  const transport = new WsTransport({ url: "ws://localhost/ws", protocol: "rpc" });
  const socket = getSocket();
  socket.open();
  const operation = transport.request("git.stageFiles", { cwd: "/repo", paths: ["file.ts"] });
  socket.serverMessage(JSON.stringify({ _tag: "Exit", requestId: "1", exit: { _tag: "Success" } }));
  await expect(operation).resolves.toBeUndefined();
  transport.dispose();
});
