import "../../index.css";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type DesktopPreviewTunnelInvalidateInput,
  type DiscoveredLocalServer,
  type NativeApi,
} from "@tabs/contracts";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  type EnvironmentApiRegistryEvent,
  onEnvironmentApiRegistryEvent,
} from "../../connection/environmentApiRegistry";
import { resetPreviewTargetResolverForTesting } from "../../browser/browserTargetResolver";
import { subscribeToConfirm, type ConfirmRequest } from "../../lib/customConfirm";
import { WorkspaceServers } from "./WorkspaceServers";

const mocks = vi.hoisted(() => ({
  readNativeApi: vi.fn(),
  subscribe: vi.fn(),
  isPrimaryEnvironment: vi.fn<(id?: string) => boolean>(),
  connectedEnvironmentApi: vi.fn<(id: string) => NativeApi | null>(),
  listManualConnections: vi.fn(),
  resolveManualConnectionHttpAccess: vi.fn(),
  invalidateManualConnectionHttpAccess: vi.fn(),
  setBrowserCurrentUrl: vi.fn(),
  setBrowserRemoteTarget: vi.fn(),
  setActiveTool: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("../../i18n/runtime", () => {
  const snapshot = { locale: "en", translations: {} };
  return {
    getI18nSnapshot: () => snapshot,
    subscribeI18n: () => () => {},
  };
});
vi.mock("../../nativeApi", () => ({
  readNativeApi: mocks.readNativeApi,
  ensureNativeApi: mocks.readNativeApi,
}));
vi.mock("../../connection/environmentApiRegistry", () => ({
  onEnvironmentApiRegistryEvent: mocks.subscribe,
  isPrimaryEnvironment: mocks.isPrimaryEnvironment,
  connectedEnvironmentApi: mocks.connectedEnvironmentApi,
  environmentConfig: () => ({
    environment: {
      capabilities: { remoteLoopbackPreview: true, remoteLoopbackPreviewCompanions: true },
    },
  }),
}));
vi.mock("../../connection/manualConnections", () => ({
  listManualConnections: mocks.listManualConnections,
  resolveManualConnectionHttpAccess: mocks.resolveManualConnectionHttpAccess,
  invalidateManualConnectionHttpAccess: mocks.invalidateManualConnectionHttpAccess,
}));
vi.mock("../../state/workspaceShell", () => ({
  workspaceShellActions: {
    setBrowserCurrentUrl: mocks.setBrowserCurrentUrl,
    setBrowserRemoteTarget: mocks.setBrowserRemoteTarget,
    setActiveTool: mocks.setActiveTool,
  },
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

type RegistryListener = Parameters<typeof onEnvironmentApiRegistryEvent>[0];
type PortsListener = Parameters<NativeApi["preview"]["subscribePorts"]>[0];
const primaryId = EnvironmentId.make("local-environment");
const remoteId = EnvironmentId.make("remote-environment");
const otherId = EnvironmentId.make("other-environment");
const threadId = ThreadId.make("same-thread");
const projectId = ProjectId.make("project");

function makeConnection(initial: ReadonlyArray<DiscoveredLocalServer> = []) {
  let callback: PortsListener | undefined;
  const unsubscribe = vi.fn();
  const stopLocalServer = vi
    .fn<NativeApi["preview"]["stopLocalServer"]>()
    .mockResolvedValue(undefined);
  const publish = (servers: ReadonlyArray<DiscoveredLocalServer>) =>
    callback?.({ servers, scannedAt: "" });
  const subscribePorts = vi.fn<NativeApi["preview"]["subscribePorts"]>((listener) => {
    callback = listener;
    publish(initial);
    return unsubscribe;
  });
  return {
    api: { preview: { subscribePorts, stopLocalServer } } as unknown as NativeApi,
    publish,
    unsubscribe,
    stopLocalServer,
    subscribePorts,
  };
}

function server(port: number, overrides?: Partial<DiscoveredLocalServer>): DiscoveredLocalServer {
  return {
    port,
    pid: 9000,
    canStop: true,
    url: `http://localhost:${port}/`,
    host: "localhost",
    processName: null,
    terminal: { threadId, terminalId: "terminal" },
    ...overrides,
  };
}

function fixture(initial: ReadonlyArray<EnvironmentApiRegistryEvent> = []) {
  vi.clearAllMocks();
  resetPreviewTargetResolverForTesting();
  mocks.isPrimaryEnvironment.mockImplementation((id) => !id || id === primaryId);
  mocks.connectedEnvironmentApi.mockReturnValue(null);
  mocks.listManualConnections.mockResolvedValue([]);
  const listeners = new Set<RegistryListener>();
  mocks.subscribe.mockImplementation((listener: RegistryListener) => {
    listeners.add(listener);
    for (const event of initial) listener(event);
    return () => listeners.delete(listener);
  });

  const emit = (event: EnvironmentApiRegistryEvent) =>
    flushSync(() => {
      for (const listener of listeners) listener(event);
    });

  return { emit, listeners };
}

const serversView = (environmentId?: EnvironmentId | "primary") => (
  <WorkspaceServers environmentId={environmentId} threadId={threadId} projectId={projectId} />
);

it.each([undefined, "primary", primaryId] as const)(
  "opens the primary environment's port in the workspace Browser for %s",
  async (environmentId) => {
    const local = makeConnection([server(3000)]);
    fixture([{ type: "connected", environmentId: primaryId, api: local.api, primary: true }]);
    mocks.readNativeApi.mockReturnValue(local.api);

    const view = await render(serversView(environmentId));
    try {
      await page.getByRole("button", { name: "Open Port 3000 in Browser" }).click();
      expect(mocks.setBrowserCurrentUrl).toHaveBeenCalledExactlyOnceWith(
        projectId,
        "http://localhost:3000/",
      );
      expect(mocks.setActiveTool).toHaveBeenCalledExactlyOnceWith(projectId, "browser");
    } finally {
      await view.unmount();
    }
    expect(local.unsubscribe).toHaveBeenCalledTimes(1);
  },
);

it("subscribes to the remote owner, filters thread rows, and stops on that same connection", async () => {
  const local = makeConnection([server(3000)]);
  const remote = makeConnection([
    server(4000),
    server(4001, { pid: null }),
    server(4002, { terminal: { threadId: ThreadId.make("other-thread"), terminalId: "terminal" } }),
    server(4003, { terminal: null }),
  ]);
  const { emit, listeners } = fixture([
    { type: "connected", environmentId: primaryId, api: local.api, primary: true },
  ]);
  mocks.readNativeApi.mockReturnValue(local.api);
  const view = await render(serversView(remoteId));
  const unsubscribeConfirm = subscribeToConfirm((request) => request?.resolve(true));
  try {
    await expect.element(page.getByRole("region", { name: "Servers" })).not.toBeInTheDocument();
    emit({ type: "connected", environmentId: remoteId, api: remote.api, primary: false });

    await expect.element(page.getByText("Port 4001", { exact: true })).toBeVisible();
    expect(page.getByText("Port 4002", { exact: true }).query()).toBeNull();
    expect(page.getByText("Port 4003", { exact: true }).query()).toBeNull();
    expect(page.getByRole("button", { name: /Open .* in Browser/ }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Stop server on port 4001" }).query()).toBeNull();
    expect(local.subscribePorts).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Stop server on port 4000" }).click();
    await expect
      .poll(() => remote.stopLocalServer.mock.calls)
      .toEqual([[{ threadId, pid: 9000, port: 4000 }]]);
    expect(local.stopLocalServer).not.toHaveBeenCalled();
    expect(mocks.setBrowserCurrentUrl).not.toHaveBeenCalled();
  } finally {
    unsubscribeConfirm();
    await view.unmount();
  }
  expect(remote.unsubscribe).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(0);
});

it("clears rows during an owner change and drops old callbacks and pending Stop", async () => {
  const remote = makeConnection([server(4000)]);
  const other = makeConnection();
  fixture([
    { type: "connected", environmentId: remoteId, api: remote.api, primary: false },
    { type: "connected", environmentId: otherId, api: other.api, primary: false },
  ]);

  const view = await render(serversView(remoteId));
  const confirmation = { current: null as ConfirmRequest | null };
  const unsubscribeConfirm = subscribeToConfirm((next) => {
    confirmation.current = next;
  });
  try {
    await page.getByRole("button", { name: "Stop server on port 4000" }).click();
    await expect.poll(() => confirmation.current?.message).toBe("Stop server on port 4000?");
    await view.rerender(serversView(otherId));
    await expect.element(page.getByText("Port 4000", { exact: true })).not.toBeInTheDocument();

    flushSync(() => {
      other.publish([server(5000)]);
      remote.publish([server(6000)]);
    });
    await expect.element(page.getByText("Port 5000", { exact: true })).toBeVisible();
    expect(page.getByText("Port 6000", { exact: true }).query()).toBeNull();
    expect(remote.unsubscribe).toHaveBeenCalledTimes(1);

    confirmation.current?.resolve(true);
    await expect
      .element(page.getByRole("button", { name: "Stop server on port 5000" }))
      .toBeEnabled();
    expect(remote.stopLocalServer).not.toHaveBeenCalled();
    expect(other.stopLocalServer).not.toHaveBeenCalled();
  } finally {
    confirmation.current?.resolve(false);
    unsubscribeConfirm();
    await view.unmount();
  }
  expect(other.unsubscribe).toHaveBeenCalledTimes(1);
});

it("clears detached or reconnecting environments and accepts the replacement connection", async () => {
  const remote = makeConnection([server(4000)]);
  const replacement = makeConnection([server(5000)]);
  const { emit } = fixture([
    { type: "connected", environmentId: remoteId, api: remote.api, primary: false },
  ]);

  const view = await render(serversView(remoteId));
  try {
    await expect.element(page.getByText("Port 4000", { exact: true })).toBeVisible();
    const resubscribe = remote.subscribePorts.mock.calls[0]?.[1]?.onResubscribe;
    flushSync(() => resubscribe?.());
    await expect.element(page.getByRole("region", { name: "Servers" })).not.toBeInTheDocument();
    flushSync(() => remote.publish([server(4001)]));
    await expect.element(page.getByText("Port 4001", { exact: true })).toBeVisible();

    emit({ type: "disconnected", environmentId: remoteId });
    expect(remote.unsubscribe).toHaveBeenCalledTimes(1);
    flushSync(() => remote.publish([server(6000)]));
    await expect.element(page.getByRole("region", { name: "Servers" })).not.toBeInTheDocument();

    emit({ type: "connected", environmentId: remoteId, api: replacement.api, primary: false });
    await expect.element(page.getByText("Port 5000", { exact: true })).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("opens discovered thread ports on connected desktop SSH remotes and disables relay remotes", async () => {
  const ssh = makeConnection([
    server(4000),
    server(4002, { terminal: { threadId: ThreadId.make("other-thread"), terminalId: "t2" } }),
  ]);
  const relay = makeConnection([server(4100)]);
  const invalidatePreviewTunnel = vi.fn<
    (input: DesktopPreviewTunnelInvalidateInput) => Promise<void>
  >(async () => undefined);
  const { emit } = fixture([
    { type: "connected", environmentId: remoteId, api: ssh.api, primary: false },
    { type: "connected", environmentId: otherId, api: relay.api, primary: false },
  ]);
  mocks.connectedEnvironmentApi.mockImplementation((id) =>
    id === remoteId ? ssh.api : id === otherId ? relay.api : null,
  );
  mocks.listManualConnections.mockResolvedValue([
    { environmentId: remoteId, label: "SSH Box", kind: "ssh" },
    { environmentId: otherId, label: "Cloud Relay", kind: "relay" },
  ]);

  const previousBridge = window.desktopBridge;
  (window as { desktopBridge?: unknown }).desktopBridge = {
    supportsRemoteLoopbackPreview: true,
    onPreviewTunnelAccessRequest: () => () => {},
    respondPreviewTunnelAccess: async () => undefined,
    invalidatePreviewTunnel,
  };

  const view = await render(serversView(remoteId));
  try {
    await expect
      .element(page.getByRole("button", { name: "Open Port 4000 in Browser" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Open Port 4000 in Browser" }).click();
    expect(mocks.setBrowserRemoteTarget).toHaveBeenCalledWith(projectId, {
      environmentId: remoteId,
      threadId,
      port: 4000,
      terminalId: "terminal",
    });
    expect(mocks.setBrowserCurrentUrl).toHaveBeenCalledWith(projectId, "http://localhost:4000/");
    expect(mocks.setActiveTool).toHaveBeenCalledWith(projectId, "browser");

    // Stopping or disconnecting invalidates the active preview tunnel.
    flushSync(() => ssh.publish([]));
    await expect.poll(() => invalidatePreviewTunnel.mock.calls.length).toBeGreaterThanOrEqual(1);

    emit({ type: "disconnected", environmentId: remoteId });
    await expect
      .poll(() =>
        invalidatePreviewTunnel.mock.calls.some(([input]) => input.environmentId === remoteId),
      )
      .toBe(true);

    // Relay (T3 Connect) remains unsupported for remote loopback preview.
    await view.rerender(serversView(otherId));
    await expect.element(page.getByText("Port 4100", { exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: /Open .* in Browser/ }).query()).toBeNull();
  } finally {
    await view.unmount();
    (window as { desktopBridge?: unknown }).desktopBridge = previousBridge;
  }
});

it("opens a remote preview with only explicitly selected same-terminal companion ports", async () => {
  const ssh = makeConnection([
    server(4000),
    server(4001, { pid: 9001 }),
    server(4002, { terminal: { threadId, terminalId: "different-terminal" } }),
    server(4003, {
      terminal: { threadId: ThreadId.make("another-thread"), terminalId: "terminal" },
    }),
    server(4004, { pid: null }),
  ]);
  fixture([{ type: "connected", environmentId: remoteId, api: ssh.api, primary: false }]);
  mocks.connectedEnvironmentApi.mockReturnValue(ssh.api);
  mocks.listManualConnections.mockResolvedValue([
    { environmentId: remoteId, label: "SSH Box", kind: "ssh" },
  ]);
  const previousBridge = window.desktopBridge;
  (window as { desktopBridge?: unknown }).desktopBridge = {
    supportsRemoteLoopbackPreview: true,
    onPreviewTunnelAccessRequest: () => () => {},
    respondPreviewTunnelAccess: async () => undefined,
    invalidatePreviewTunnel: async () => undefined,
  };

  const view = await render(serversView(remoteId));
  try {
    await page.getByRole("button", { name: "Open port 4000 with companion ports" }).click();
    const dialog = page.getByRole("dialog", { name: "Open port 4000 with companion ports" });
    const open = dialog.getByRole("button", { name: "Open in Browser" });
    const companion = dialog.getByRole("checkbox", { name: "Port 4001" });
    await expect.element(companion).not.toBeChecked();
    await expect.element(open).toBeDisabled();
    expect(dialog.getByRole("checkbox", { name: "Port 4002" }).query()).toBeNull();
    expect(dialog.getByRole("checkbox", { name: "Port 4003" }).query()).toBeNull();
    expect(dialog.getByRole("checkbox", { name: "Port 4004" }).query()).toBeNull();
    await companion.click();
    flushSync(() => ssh.publish([server(4000), server(4001, { pid: 9011 })]));
    await expect.element(open).toBeDisabled();
    await expect.element(companion).not.toBeChecked();
    await companion.click();
    await open.click();
    expect(mocks.setBrowserRemoteTarget).toHaveBeenCalledWith(projectId, {
      environmentId: remoteId,
      threadId,
      terminalId: "terminal",
      port: 4000,
      pid: 9000,
      companionPorts: [{ port: 4001, pid: 9011 }],
    });
    expect(mocks.setBrowserCurrentUrl).toHaveBeenCalledWith(projectId, "http://localhost:4000/");
    expect(mocks.setActiveTool).toHaveBeenCalledWith(projectId, "browser");
  } finally {
    await view.unmount();
    (window as { desktopBridge?: unknown }).desktopBridge = previousBridge;
  }
});
