import * as Effect from "effect/Effect";
import {
  EnvironmentId,
  ThreadId,
  type DesktopPreviewTunnelAccessRequest,
  type DiscoveredLocalServer,
  type NativeApi,
} from "@tabs/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isPrimaryEnvironment: vi.fn<(id?: string) => boolean>(),
  connectedEnvironmentApi: vi.fn<(id: string) => NativeApi | null>(),
  onEnvironmentApiRegistryEvent: vi.fn(),
  listManualConnections: vi.fn(),
  resolveManualConnectionHttpAccess: vi.fn(),
  invalidateManualConnectionHttpAccess: vi.fn(),
  invalidatePreviewTunnel: vi.fn(async () => undefined),
  respondPreviewTunnelAccess: vi.fn(async () => undefined),
  ownerId: "ssh:remote-box",
  companionSupport: true,
  accessListener: null as ((req: DesktopPreviewTunnelAccessRequest) => void) | null,
}));

vi.mock("../connection/environmentApiRegistry", () => ({
  isPrimaryEnvironment: mocks.isPrimaryEnvironment,
  connectedEnvironmentApi: mocks.connectedEnvironmentApi,
  environmentConfig: () => ({
    environment: {
      capabilities: {
        remoteLoopbackPreview: true,
        remoteLoopbackPreviewCompanions: mocks.companionSupport,
      },
    },
  }),
  onEnvironmentApiRegistryEvent: mocks.onEnvironmentApiRegistryEvent,
}));

vi.mock("@tabs/client-runtime/environment", () => ({
  fetchRemoteEnvironmentDescriptor: () => Effect.succeed({ environmentId: mocks.ownerId }),
}));

vi.mock("../connection/manualConnections", () => ({
  listManualConnections: mocks.listManualConnections,
  resolveManualConnectionHttpAccess: mocks.resolveManualConnectionHttpAccess,
  invalidateManualConnectionHttpAccess: mocks.invalidateManualConnectionHttpAccess,
}));

import {
  canOpenDiscoveredServerInBrowser,
  classifyPreviewEnvironment,
  isPreviewBindingDiscovered,
  refreshManualConnectionKinds,
  resetPreviewTargetResolverForTesting,
  resolveRemotePreviewEndpointUrl,
  startDesktopPreviewTunnelHost,
  updateDiscoveredServersSnapshot,
} from "./browserTargetResolver";

const sshEnv = EnvironmentId.make("ssh:remote-box");
const relayEnv = EnvironmentId.make("relay:cloud");
const localEnv = EnvironmentId.make("local:primary");
const threadA = ThreadId.make("thread-a");

function server(port: number, threadId: ThreadId | null = threadA): DiscoveredLocalServer {
  return {
    host: "localhost",
    port,
    url: `http://localhost:${port}`,
    processName: "vite",
    pid: 42,
    terminal: threadId ? { threadId, terminalId: "term-1" } : null,
  };
}

describe("browserTargetResolver", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPreviewTargetResolverForTesting();
    mocks.accessListener = null;
    mocks.ownerId = "ssh:remote-box";
    mocks.companionSupport = true;
    mocks.isPrimaryEnvironment.mockImplementation((id) => id === "local:main");
    mocks.connectedEnvironmentApi.mockReturnValue({} as NativeApi);
    mocks.onEnvironmentApiRegistryEvent.mockImplementation(() => () => {});
    mocks.listManualConnections.mockResolvedValue([
      { environmentId: sshEnv, label: "Devbox", kind: "ssh" },
      { environmentId: relayEnv, label: "Relay", kind: "relay" },
    ]);
    mocks.resolveManualConnectionHttpAccess.mockResolvedValue({
      environmentId: sshEnv,
      httpBaseUrl: "http://127.0.0.1:59123/",
      bearerToken: "secret-bearer",
    });

    vi.stubGlobal("window", {
      desktopBridge: {
        supportsRemoteLoopbackPreview: true,
        onPreviewTunnelAccessRequest: (
          listener: (req: DesktopPreviewTunnelAccessRequest) => void,
        ) => {
          mocks.accessListener = listener;
          return () => {
            mocks.accessListener = null;
          };
        },
        respondPreviewTunnelAccess: mocks.respondPreviewTunnelAccess,
        invalidatePreviewTunnel: mocks.invalidatePreviewTunnel,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("enables tunnel resolution for connected SSH/remote desktop connections and excludes relay", async () => {
    await refreshManualConnectionKinds();
    expect(classifyPreviewEnvironment("local:main")).toBe("local");
    expect(classifyPreviewEnvironment(localEnv)).toBe("local");
    expect(classifyPreviewEnvironment(sshEnv)).toBe("remote-tunnel");
    expect(classifyPreviewEnvironment(relayEnv)).toBe("unsupported");

    expect(canOpenDiscoveredServerInBrowser({ environmentId: sshEnv, connected: true })).toBe(true);
    expect(canOpenDiscoveredServerInBrowser({ environmentId: relayEnv, connected: true })).toBe(
      false,
    );
  });

  it("mints a short-lived wsTicket only for connected, discovered thread-owned ports", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ticket: "ws-tkt-1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    updateDiscoveredServersSnapshot(sshEnv, [server(5173, threadA)]);

    const allowed = await resolveRemotePreviewEndpointUrl({
      environmentId: sshEnv,
      threadId: threadA,
      port: 5173,
      terminalId: "term-1",
    });
    expect(allowed).toBe(
      `ws://127.0.0.1:59123/api/preview/tunnel?threadId=${threadA}&port=5173&terminalId=term-1&wsTicket=ws-tkt-1`,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );

    mocks.ownerId = "wrong-environment";
    await expect(
      resolveRemotePreviewEndpointUrl({
        environmentId: sshEnv,
        threadId: threadA,
        port: 5173,
        terminalId: "term-1",
      }),
    ).resolves.toBeNull();
    mocks.ownerId = "ssh:remote-box";
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Undiscovered or wrong-thread port must fail closed without minting a ticket.
    const wrongPort = await resolveRemotePreviewEndpointUrl({
      environmentId: sshEnv,
      threadId: threadA,
      port: 9999,
    });
    expect(wrongPort).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Disconnected environment must fail closed.
    mocks.connectedEnvironmentApi.mockReturnValue(null);
    const disconnected = await resolveRemotePreviewEndpointUrl({
      environmentId: sshEnv,
      threadId: threadA,
      port: 5173,
    });
    expect(disconnected).toBeNull();
  });

  it("pins companion grants to their listeners and requires a host that verifies the PID", async () => {
    const target = {
      environmentId: sshEnv,
      threadId: threadA,
      port: 5173,
      terminalId: "term-1",
      pid: 42,
      companionPorts: [{ port: 3000, pid: 43 }],
    };
    const companion = { ...server(3000), pid: 43 };
    updateDiscoveredServersSnapshot(sshEnv, [server(5173), companion]);
    expect(isPreviewBindingDiscovered(target)).toBe(true);
    const fetchMock = vi.fn(async () => Response.json({ ticket: "companion-ticket" }));
    vi.stubGlobal("fetch", fetchMock);
    mocks.companionSupport = false;
    await expect(resolveRemotePreviewEndpointUrl(target)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    mocks.companionSupport = true;
    await expect(resolveRemotePreviewEndpointUrl(target)).resolves.toContain("&pid=42&");
    updateDiscoveredServersSnapshot(sshEnv, [server(5173), { ...companion, pid: 44 }]);
    expect(isPreviewBindingDiscovered(target)).toBe(false);
    await expect(
      resolveRemotePreviewEndpointUrl({ ...target, port: 3000, pid: 43 }),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("invalidates stale tunnel ports when a discovered server stops or environment disconnects", async () => {
    let registryListener: ((event: any) => void) | undefined;
    mocks.onEnvironmentApiRegistryEvent.mockImplementation((listener) => {
      registryListener = listener;
      return () => {};
    });

    const cleanup = startDesktopPreviewTunnelHost();
    try {
      updateDiscoveredServersSnapshot(sshEnv, [server(5173, threadA)]);
      updateDiscoveredServersSnapshot(sshEnv, []);
      expect(mocks.invalidatePreviewTunnel).toHaveBeenCalledWith({
        environmentId: sshEnv,
        threadId: threadA,
        port: 5173,
      });

      registryListener?.({ type: "disconnected", environmentId: sshEnv });
      expect(mocks.invalidatePreviewTunnel).toHaveBeenCalledWith({
        environmentId: sshEnv,
      });
    } finally {
      cleanup();
    }
  });
});
