import { DEFAULT_SERVER_SETTINGS, type DesktopSshEnvironmentTarget } from "@tabs/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  connectEnvironmentApi,
  connectedEnvironmentIds,
  disconnectEnvironmentApi,
  environmentConfig,
  environmentKind,
  onEnvironmentApiRegistryEvent,
} from "./environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  listManualConnections,
  registerManualSsh,
} from "./manualConnections";

const transport = vi.hoisted(() => ({
  create: vi.fn(),
  dispose: vi.fn(),
  getConfig: vi.fn(),
  onOpen: vi.fn(),
  onClose: vi.fn(),
}));

vi.mock("../wsTransport", () => ({
  WsTransport: class {
    constructor(options: unknown) {
      transport.create(options);
    }
    dispose = transport.dispose;
    onOpen = transport.onOpen;
    onClose = transport.onClose;
    getOpenConnectionGeneration = () => 1;
  },
}));
vi.mock("../wsNativeApi", () => ({
  createWsNativeApi: () => ({ server: { getConfig: transport.getConfig } }),
}));
vi.mock("../stores/messageQueueStore", () => ({ reconcileAllPendingCancellations: () => {} }));

const target = {
  alias: "devbox",
  hostname: "devbox",
  port: 22,
  username: null,
  serverProduct: "t3",
} as const satisfies DesktopSshEnvironmentTarget;
const descriptor = {
  environmentId: "worker",
  label: "Stock T3 Code",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.1.12",
  orchestrationProtocolVersion: 2,
  capabilities: {},
};
const config = { environment: descriptor, settings: DEFAULT_SERVER_SETTINGS };
const httpBaseUrl = "http://127.0.0.1:39700/";
const wsBaseUrl = "ws://127.0.0.1:39700/";

let catalog: string | null = null;
const desktopBridge = {
  getConnectionCatalog: vi.fn(async () => catalog),
  setConnectionCatalog: vi.fn(async (stored: string) => {
    catalog = stored;
    return true;
  }),
  ensureSshEnvironment: vi.fn(
    async (sshTarget: DesktopSshEnvironmentTarget, options: { issuePairingToken: boolean }) => ({
      target: sshTarget,
      httpBaseUrl,
      wsBaseUrl,
      pairingToken: options.issuePairingToken ? "pairing" : null,
    }),
  ),
  fetchSshEnvironmentDescriptor: vi.fn(),
  bootstrapSshBearerSession: vi.fn(async () => ({ access_token: "bearer" })),
};
const fetchTicket = vi.fn(async () =>
  Response.json({ ticket: "one-use-ticket", expiresAt: "2026-11-30T00:00:00.000Z" }),
);

beforeEach(() => {
  vi.clearAllMocks();
  catalog = null;
  desktopBridge.fetchSshEnvironmentDescriptor.mockReset().mockResolvedValue(descriptor);
  transport.getConfig.mockReset().mockResolvedValue(config);
  vi.stubGlobal("window", { desktopBridge });
  vi.stubGlobal("fetch", fetchTicket);
});

afterEach(() => {
  for (const id of ["worker", "other-worker", "tabs-neighbor"]) {
    disconnectEnvironmentApi(id);
    invalidateManualConnectionHttpAccess(id);
  }
  vi.unstubAllGlobals();
});

describe("manual SSH connections", () => {
  it("reports a missing T3 CLI using the SSH error text", async () => {
    const message =
      "found Codex CLI, but no T3 Code server (`t3`). Install T3 Code on that machine.";
    desktopBridge.ensureSshEnvironment.mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'desktop:ensure-ssh-environment': SshCommandError: ${message}`,
      ),
    );
    await expect(registerManualSsh(target)).rejects.toThrow(new Error(message));
    expect(await listManualConnections()).toEqual([]);
  });

  it("does not save or connect an unsupported welcome even transiently", async () => {
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValue({
      ...descriptor,
      orchestrationProtocolVersion: 19,
    });
    const event = vi.fn();
    const unsubscribe = onEnvironmentApiRegistryEvent(event);
    try {
      await expect(registerManualSsh(target)).rejects.toThrow("protocol 19");
      expect(await listManualConnections()).toEqual([]);
      expect(connectedEnvironmentIds()).not.toContain(descriptor.environmentId);
      expect(event).not.toHaveBeenCalled();
      expect(desktopBridge.ensureSshEnvironment).toHaveBeenCalledExactlyOnceWith(target, {
        issuePairingToken: false,
      });
      expect(desktopBridge.bootstrapSshBearerSession).not.toHaveBeenCalled();
      expect(transport.create).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("classifies before pairing and publishes T3 only after the authenticated config", async () => {
    await expect(registerManualSsh(target)).resolves.toBe("worker");
    expect(desktopBridge.fetchSshEnvironmentDescriptor).toHaveBeenCalledWith(httpBaseUrl);
    expect(desktopBridge.fetchSshEnvironmentDescriptor.mock.invocationCallOrder[0]).toBeLessThan(
      desktopBridge.bootstrapSshBearerSession.mock.invocationCallOrder[0]!,
    );
    expect(await listManualConnections()).toEqual([
      { environmentId: "worker", label: "T3", kind: "t3" },
    ]);
    let authenticate!: (value: typeof config) => void;
    transport.getConfig.mockImplementationOnce(
      () =>
        new Promise<typeof config>((resolve) => {
          authenticate = resolve;
        }),
    );
    const connection = connectEnvironmentApi("worker");
    await vi.waitFor(() => expect(transport.getConfig).toHaveBeenCalledOnce());
    expect(connectedEnvironmentIds()).not.toContain("worker");
    expect(transport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentKind: "t3",
        url: expect.stringContaining("/ws?wsTicket=one-use-ticket"),
      }),
    );
    authenticate(config);
    await connection;
    expect(environmentKind("worker")).toBe("t3");
    expect(environmentConfig("worker")?.environment.label).toBe("T3");
    expect(connectedEnvironmentIds()).toContain("worker");
  });

  it("does not connect a saved worker if the forwarded welcome changes to an untested version", async () => {
    await registerManualSsh(target);
    invalidateManualConnectionHttpAccess("worker");
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValue({
      ...descriptor,
      serverVersion: "0.1.99",
    });
    await expect(connectEnvironmentApi("worker")).rejects.toThrow("T3 Code 0.1.99");
    expect(connectedEnvironmentIds()).not.toContain("worker");
    expect(transport.create).not.toHaveBeenCalled();
    expect(fetchTicket).not.toHaveBeenCalled();
  });

  it("does not connect a saved worker if socket authentication fails", async () => {
    await registerManualSsh(target);
    transport.getConfig.mockRejectedValueOnce(
      new Error("Could not open the authenticated T3 Code connection."),
    );
    await expect(connectEnvironmentApi("worker")).rejects.toThrow("authenticated T3 Code");
    expect(connectedEnvironmentIds()).not.toContain("worker");
    expect(environmentConfig("worker")).toBeNull();
    expect(transport.dispose).toHaveBeenCalledOnce();
  });

  it("hides a worker on socket close and refuses an in-place replacement before retrying authentication", async () => {
    await registerManualSsh(target);
    await connectEnvironmentApi("worker");
    const { refreshUrl } = transport.create.mock.lastCall![0];
    transport.onClose.mock.lastCall![0]();
    expect(connectedEnvironmentIds()).not.toContain("worker");
    expect(environmentConfig("worker")).toBeNull();
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValue({
      ...descriptor,
      capabilities: { tabsOrchestration: true },
    });
    await expect(refreshUrl()).rejects.toThrow("changed between Tabs and T3 Code");
    expect(connectedEnvironmentIds()).not.toContain("worker");
    expect(transport.dispose).toHaveBeenCalledOnce();
    expect(fetchTicket).toHaveBeenCalledOnce();
  });

  it("uses hostnames for multiple saved T3 workers and preserves a marked Tabs SSH connection", async () => {
    await registerManualSsh(target);
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValueOnce({
      ...descriptor,
      environmentId: "other-worker",
    });
    await registerManualSsh({ ...target, hostname: "second-host", alias: "second-host" });
    const tabs = {
      ...descriptor,
      environmentId: "tabs-neighbor",
      label: "Tabs neighbour",
      serverVersion: "4.0.1",
      capabilities: { tabsOrchestration: true },
    };
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValue(tabs);
    const { serverProduct: _serverProduct, ...tabsTarget } = target;
    await registerManualSsh({ ...tabsTarget, hostname: "tabs-host", alias: "tabs-host" });
    expect(await listManualConnections()).toEqual([
      { environmentId: "worker", label: "T3 · devbox", kind: "t3" },
      { environmentId: "other-worker", label: "T3 · second-host", kind: "t3" },
      { environmentId: "tabs-neighbor", label: "Tabs neighbour", kind: "ssh" },
    ]);
    transport.getConfig.mockResolvedValueOnce({ ...config, environment: tabs });
    await connectEnvironmentApi("tabs-neighbor");
    expect(transport.create).toHaveBeenCalledWith(
      expect.objectContaining({ environmentKind: "tabs" }),
    );
    expect(environmentConfig("tabs-neighbor")?.environment.label).toBe("Tabs neighbour");
  });
});
