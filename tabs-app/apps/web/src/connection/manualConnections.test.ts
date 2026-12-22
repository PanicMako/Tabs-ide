import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type DesktopSshEnvironmentTarget,
} from "@tabs/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appAtomRegistry } from "../state/atomRegistry";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  ProfileMachineError,
  switchCustomerProfile,
} from "./customerProfiles";
import {
  applyRemoteSettingsFields,
  bindConnectedRemoteEnvironment,
  connectEnvironmentApi,
  connectedEnvironmentApi,
  connectedEnvironmentIds,
  disconnectEnvironmentApi,
  environmentApi,
  environmentConfig,
  environmentKind,
  initializePrimaryEnvironmentApi,
  onEnvironmentApiRegistryEvent,
  remoteEnvironmentConfigsAtom,
  remoteEnvironmentConnectionErrorsAtom,
  setPrimaryEnvironmentIdForTesting,
} from "./environmentApiRegistry";
import {
  invalidateManualConnectionHttpAccess,
  listAllManualConnections,
  listManualConnections,
  onManualConnectionRemoved,
  registerLinkedPeerRemote,
  registerManualRemote,
  registerManualSsh,
  registerRelayConnection,
  removeManualConnection,
  removeRelayConnections,
  resolveManualConnectionHttpAccess,
  resolveManualConnectionSocket,
  resolveManualPreparedHttpConnection,
} from "./manualConnections";

const transport = vi.hoisted(() => ({
  create: vi.fn(),
  dispose: vi.fn(),
  getConfig: vi.fn(),
  onOpen: vi.fn((listener: () => void) => listener()),
  onClose: vi.fn(),
  generation: vi.fn<() => number | null>(),
  reconcile: vi.fn(),
}));

vi.mock("../wsTransport", () => ({
  WsTransport: class {
    constructor(options: unknown) {
      transport.create(options);
    }
    dispose = transport.dispose;
    onOpen = transport.onOpen;
    onClose = transport.onClose;
    getOpenConnectionGeneration = transport.generation;
  },
}));
vi.mock("../wsNativeApi", () => ({
  createWsNativeApi: () => ({ server: { getConfig: transport.getConfig } }),
}));
vi.mock("../stores/messageQueueStore", () => ({
  reconcileAllPendingCancellations: transport.reconcile,
}));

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
const tabs = {
  ...descriptor,
  environmentId: "tabs-neighbor",
  label: "Tabs neighbour",
  serverVersion: "4.0.1",
  capabilities: { tabsOrchestration: true },
};
const tabsConfig = { ...config, environment: tabs };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function saveTabsMachine() {
  desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValue(tabs);
  const { serverProduct: _serverProduct, ...tabsTarget } = target;
  await registerManualSsh({ ...tabsTarget, hostname: "tabs-host", alias: "tabs-host" });
  transport.getConfig.mockResolvedValue(tabsConfig);
}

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
  disconnectSshEnvironment: vi.fn(async () => undefined),
  bootstrapSshBearerSession: vi.fn(async () => ({ access_token: "bearer" })),
};
const fetchTicket = vi.fn(async () =>
  Response.json({ ticket: "one-use-ticket", expiresAt: "2026-11-30T00:00:00.000Z" }),
);

const testProfiles: string[] = [];
function activateProfile(machineIds: readonly string[]) {
  const profile = createCustomerProfile({
    name: `Customer ${testProfiles.length + 1}`,
    machineIds,
    localProjectIds: [],
  });
  testProfiles.push(profile.id);
  switchCustomerProfile(profile.id);
}

beforeEach(() => {
  vi.clearAllMocks();
  catalog = null;
  desktopBridge.fetchSshEnvironmentDescriptor.mockReset().mockResolvedValue(descriptor);
  transport.generation.mockReturnValue(1);
  transport.getConfig.mockReset().mockResolvedValue(config);
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    desktopBridge,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  });
  vi.stubGlobal("fetch", fetchTicket);
});

afterEach(() => {
  for (const id of ["worker", "other-worker", "tabs-neighbor"]) {
    disconnectEnvironmentApi(id);
    invalidateManualConnectionHttpAccess(id);
  }
  if (testProfiles.length) switchCustomerProfile("personal");
  for (const id of testProfiles.splice(0)) deleteCustomerProfile(id);
  vi.unstubAllGlobals();
});

it("forgets relay layouts on account cleanup without removing an independent SSH machine", async () => {
  await saveTabsMachine();
  const removed = vi.fn();
  const unsubscribe = onManualConnectionRemoved(removed);
  try {
    for (const name of ["build", "home"]) {
      await registerRelayConnection({ environmentId: EnvironmentId.make(name), label: name });
    }
    await removeRelayConnections();
    await removeRelayConnections();
    expect(removed.mock.calls.map(([id]) => id).sort((a, b) => a.localeCompare(b))).toEqual([
      "build",
      "home",
    ]);
    expect((await listManualConnections()).map(({ environmentId }) => environmentId)).toEqual([
      tabs.environmentId,
    ]);
  } finally {
    unsubscribe();
  }
});

describe("manual SSH connections", () => {
  it("forgets the machine layout only after successfully removing its saved connection", async () => {
    await saveTabsMachine();
    const id = tabs.environmentId;
    await connectEnvironmentApi(id);
    const events = vi.fn();
    const unsubscribe = onEnvironmentApiRegistryEvent(events);
    const unsubscribeRemoved = onManualConnectionRemoved((owner) =>
      disconnectEnvironmentApi(owner, "forget"),
    );
    try {
      desktopBridge.setConnectionCatalog.mockResolvedValueOnce(false);
      await expect(removeManualConnection(id)).rejects.toThrow("storage is unavailable");
      expect(connectedEnvironmentIds()).toContain(id);
      expect(transport.dispose).not.toHaveBeenCalled();
      expect(desktopBridge.disconnectSshEnvironment).not.toHaveBeenCalled();
      await removeManualConnection(id);
      expect(connectedEnvironmentIds()).not.toContain(id);
      expect(transport.dispose).toHaveBeenCalledOnce();
      expect(desktopBridge.disconnectSshEnvironment).toHaveBeenCalledOnce();
      expect(events).toHaveBeenLastCalledWith({
        type: "disconnected",
        environmentId: id,
        layout: "forget",
      });
      expect(await listManualConnections()).toEqual([]);
    } finally {
      unsubscribe();
      unsubscribeRemoved();
    }
  });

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
    await saveTabsMachine();
    expect(await listManualConnections()).toEqual([
      { environmentId: "worker", label: "T3 · devbox", kind: "t3" },
      { environmentId: "other-worker", label: "T3 · second-host", kind: "t3" },
      { environmentId: "tabs-neighbor", label: "Tabs neighbour", kind: "ssh" },
    ]);
    await connectEnvironmentApi("tabs-neighbor");
    expect(transport.create).toHaveBeenCalledWith(
      expect.objectContaining({ environmentKind: "tabs" }),
    );
    expect(environmentConfig("tabs-neighbor")?.environment.label).toBe("Tabs neighbour");
  });
});

describe("Tabs machine lifecycle", () => {
  const id = tabs.environmentId;
  beforeEach(saveTabsMachine);

  it("shares one socket between simultaneous opens and makes an explicit disconnect stick", async () => {
    const [first, second] = await Promise.all([connectEnvironmentApi(id), environmentApi(id)]);
    expect(first).toBe(second);
    expect(transport.create).toHaveBeenCalledOnce();
    disconnectEnvironmentApi(id);
    await expect(environmentApi(id)).rejects.toThrow(/disconnected/i);
    expect(fetchTicket).toHaveBeenCalledOnce();
    expect(await listManualConnections()).toContainEqual(
      expect.objectContaining({ environmentId: id }),
    );
    await connectEnvironmentApi(id);
    expect(transport.create).toHaveBeenCalledTimes(2);
  });

  it("does not open a socket for a forgotten connection even if its ticket arrives later", async () => {
    const ticket = deferred<Response>();
    fetchTicket.mockReturnValueOnce(ticket.promise);
    const opening = connectEnvironmentApi(id);
    await vi.waitFor(() => expect(fetchTicket).toHaveBeenCalledOnce());
    disconnectEnvironmentApi(id);
    ticket.resolve(Response.json({ ticket: "late", expiresAt: "2030-01-01T00:00:00.000Z" }));
    await expect(opening).rejects.toThrow(/disconnected/i);
    expect(transport.create).not.toHaveBeenCalled();
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).has(id)).toBe(false);
  });

  it("disposes a pending socket immediately and ignores its reply after replacement", async () => {
    const delayed = deferred<typeof tabsConfig>();
    transport.getConfig.mockReturnValueOnce(delayed.promise);
    const opening = connectEnvironmentApi(id);
    await vi.waitFor(() => expect(transport.getConfig).toHaveBeenCalledOnce());
    disconnectEnvironmentApi(id);
    expect(transport.dispose).toHaveBeenCalledOnce();
    const replacement = await connectEnvironmentApi(id);
    delayed.resolve(tabsConfig);
    await expect(opening).rejects.toThrow(/disconnected/i);
    expect(connectedEnvironmentApi(id)).toBe(replacement);
    expect(transport.dispose).toHaveBeenCalledOnce();
  });

  it("rejects initial verification after the socket closed, then clears the error on retry", async () => {
    transport.generation.mockReturnValue(null);
    await expect(connectEnvironmentApi(id)).rejects.toThrow(/closed/i);
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).get(id)).toMatch(/closed/i);
    expect(connectedEnvironmentApi(id)).toBeNull();
    expect(transport.dispose).toHaveBeenCalledOnce();
    transport.generation.mockReturnValue(2);
    await connectEnvironmentApi(id);
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).has(id)).toBe(false);
  });

  it("removes stale work on close and waits for a verified reconnect before publishing or reconciling", async () => {
    const event = vi.fn();
    const unsubscribe = onEnvironmentApiRegistryEvent(event);
    try {
      const api = await connectEnvironmentApi(id);
      await vi.waitFor(() => expect(transport.reconcile).toHaveBeenCalledOnce());
      const settings = environmentConfig(id)!.settings;
      transport.generation.mockReturnValue(null);
      transport.onClose.mock.lastCall![0]();
      expect(connectedEnvironmentIds()).not.toContain(id);
      expect(connectedEnvironmentApi(id)).toBeNull();
      expect(environmentConfig(id)).toBeNull();
      applyRemoteSettingsFields(id, settings, { hideTaggedThreads: true });
      expect(appAtomRegistry.get(remoteEnvironmentConfigsAtom).has(id)).toBe(false);
      await expect(environmentApi(id)).rejects.toThrow(/reconnect/i);
      expect(transport.create).toHaveBeenCalledOnce();
      expect(transport.dispose).not.toHaveBeenCalled();

      const delayed = deferred<typeof tabsConfig>();
      transport.getConfig.mockReturnValueOnce(delayed.promise);
      transport.generation.mockReturnValue(2);
      transport.onOpen.mock.lastCall![0]();
      await vi.dynamicImportSettled();
      expect(connectedEnvironmentApi(id)).toBeNull();
      expect(transport.reconcile).toHaveBeenCalledOnce();

      delayed.resolve(tabsConfig);
      await vi.waitFor(() => expect(transport.reconcile).toHaveBeenCalledTimes(2));
      expect(connectedEnvironmentApi(id)).toBe(api);
      expect(event.mock.calls.map(([value]) => value.type)).toEqual([
        "connected",
        "disconnected",
        "connected",
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("rejects a different machine on reconnect and ignores late results from a previous socket", async () => {
    await connectEnvironmentApi(id);
    const delayed = deferred<typeof config>();
    transport.getConfig.mockReturnValueOnce(delayed.promise);
    transport.onClose.mock.lastCall![0]();
    transport.generation.mockReturnValue(2);
    transport.onOpen.mock.lastCall![0]();
    transport.onClose.mock.lastCall![0]();
    transport.generation.mockReturnValue(3);
    transport.onOpen.mock.lastCall![0]();
    await vi.waitFor(() => expect(connectedEnvironmentApi(id)).not.toBeNull());
    delayed.resolve(config);
    await delayed.promise;
    expect(transport.dispose).not.toHaveBeenCalled();
    expect(connectedEnvironmentApi(id)).not.toBeNull();

    transport.onClose.mock.lastCall![0]();
    transport.generation.mockReturnValue(4);
    transport.getConfig.mockResolvedValueOnce(config);
    transport.onOpen.mock.lastCall![0]();
    await vi.waitFor(() => expect(transport.dispose).toHaveBeenCalledOnce());
    expect(connectedEnvironmentIds()).not.toContain(id);
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).get(id)).toMatch(
      /different environment/,
    );
  });
});

describe("customer profile machine access", () => {
  const id = EnvironmentId.make(tabs.environmentId);

  it("limits the saved inventory before deciding when to show T3 hostnames", async () => {
    await registerManualSsh(target);
    desktopBridge.fetchSshEnvironmentDescriptor.mockResolvedValueOnce({
      ...descriptor,
      environmentId: "other-worker",
    });
    await registerManualSsh({ ...target, hostname: "second-host", alias: "second-host" });
    activateProfile(["worker"]);
    expect(await listManualConnections()).toEqual([
      { environmentId: "worker", label: "T3", kind: "t3" },
    ]);
    expect(await listAllManualConnections()).toEqual([
      { environmentId: "worker", label: "T3 · devbox", kind: "t3" },
      { environmentId: "other-worker", label: "T3 · second-host", kind: "t3" },
    ]);
  });

  it("blocks unknown hosts and excluded remote IDs before a request, SSH bootstrap or catalog mutation", async () => {
    activateProfile([id]);
    const direct = { host: "https://machine.example", pairingCode: "one-use-code" };
    const other = EnvironmentId.make("other-worker");
    await expect(registerManualRemote(direct)).rejects.toThrow(/Personal/);
    await expect(registerManualSsh(target)).rejects.toThrow(/Personal/);
    await expect(
      registerLinkedPeerRemote({
        urls: [direct.host],
        pairingCode: direct.pairingCode,
        expectedEnvironmentId: other,
      }),
    ).rejects.toBeInstanceOf(ProfileMachineError);
    await expect(
      registerRelayConnection({ environmentId: other, label: "Other" }),
    ).rejects.toBeInstanceOf(ProfileMachineError);
    await expect(removeManualConnection(other)).rejects.toBeInstanceOf(ProfileMachineError);
    expect(desktopBridge.getConnectionCatalog).not.toHaveBeenCalled();
    expect(desktopBridge.setConnectionCatalog).not.toHaveBeenCalled();
    expect(desktopBridge.ensureSshEnvironment).not.toHaveBeenCalled();
    expect(fetchTicket).not.toHaveBeenCalled();
  });

  it("rejects a saved connection pointing at another machine's SSH profile", async () => {
    await saveTabsMachine();
    const stored: { profiles: { environmentId: string }[] } = JSON.parse(catalog!);
    stored.profiles[0]!.environmentId = "other-worker";
    catalog = JSON.stringify(stored);
    activateProfile([id]);
    desktopBridge.ensureSshEnvironment.mockClear();
    await expect(resolveManualConnectionHttpAccess(id)).rejects.toThrow(/incomplete/);
    expect(desktopBridge.ensureSshEnvironment).not.toHaveBeenCalled();
  });

  it("stops an unverified SSH host before pairing if the profile changes while reading its descriptor", async () => {
    const delayed = deferred<typeof descriptor>();
    desktopBridge.fetchSshEnvironmentDescriptor.mockReturnValueOnce(delayed.promise);
    const pairing = registerManualSsh(target);
    await vi.waitFor(() =>
      expect(desktopBridge.fetchSshEnvironmentDescriptor).toHaveBeenCalledOnce(),
    );
    activateProfile([]);
    switchCustomerProfile("personal");
    delayed.resolve(descriptor);
    await expect(pairing).rejects.toThrow(/Personal/);
    expect(desktopBridge.ensureSshEnvironment).toHaveBeenCalledOnce();
    expect(desktopBridge.bootstrapSshBearerSession).not.toHaveBeenCalled();
    expect(desktopBridge.setConnectionCatalog).not.toHaveBeenCalled();
  });

  it("suppresses a late SSH error containing the excluded host name, even after switching back", async () => {
    await saveTabsMachine();
    invalidateManualConnectionHttpAccess(id);
    const waiting = deferred<void>();
    desktopBridge.fetchSshEnvironmentDescriptor.mockImplementationOnce(async () => {
      await waiting.promise;
      throw new Error("tabs-host is unreachable.");
    });
    const request = resolveManualConnectionHttpAccess(id);
    await vi.waitFor(() =>
      expect(desktopBridge.fetchSshEnvironmentDescriptor).toHaveBeenCalledTimes(2),
    );
    activateProfile([]);
    switchCustomerProfile("personal");
    waiting.resolve();
    await expect(request).rejects.toThrow(new ProfileMachineError());
    const fresh = await resolveManualConnectionHttpAccess(id);
    expect(fresh.connectionMethod).toBe("ssh");
  });

  it("closes an excluded connection, rejects cached access and restores it without forgetting its layout", async () => {
    await saveTabsMachine();
    const previous = await connectEnvironmentApi(id);
    const binding = bindConnectedRemoteEnvironment(id);
    expect(binding?.isCurrent()).toBe(true);
    const events = vi.fn();
    const unsubscribe = onEnvironmentApiRegistryEvent(events);
    try {
      activateProfile([id]);
      expect(connectedEnvironmentApi(id)).toBe(previous);
      activateProfile([]);
      expect(binding?.isCurrent()).toBe(false);
      expect(transport.dispose).toHaveBeenCalledOnce();
      expect(events).toHaveBeenLastCalledWith({ type: "disconnected", environmentId: id });
      expect(connectedEnvironmentApi(id)).toBeNull();
      expect(environmentConfig(id)).toBeNull();
      expect(appAtomRegistry.get(remoteEnvironmentConfigsAtom).has(id)).toBe(false);
      await expect(environmentApi(id)).rejects.toBeInstanceOf(ProfileMachineError);
      await expect(connectEnvironmentApi(id)).rejects.toBeInstanceOf(ProfileMachineError);
      await expect(resolveManualConnectionHttpAccess(id)).rejects.toBeInstanceOf(
        ProfileMachineError,
      );
      await expect(resolveManualPreparedHttpConnection(id)).rejects.toBeInstanceOf(
        ProfileMachineError,
      );
      await expect(resolveManualConnectionSocket(id)).rejects.toBeInstanceOf(ProfileMachineError);
      await expect(transport.create.mock.lastCall![0].refreshUrl()).rejects.toBeInstanceOf(
        ProfileMachineError,
      );
      expect(fetchTicket).toHaveBeenCalledOnce();
      expect(desktopBridge.setConnectionCatalog).toHaveBeenCalledOnce();
      activateProfile([id]);
      await vi.waitFor(() => expect(connectedEnvironmentApi(id)).not.toBeNull());
      expect(connectedEnvironmentApi(id)).not.toBe(previous);
      expect(desktopBridge.bootstrapSshBearerSession).toHaveBeenCalledTimes(2);
      disconnectEnvironmentApi(id);
      activateProfile([]);
      activateProfile([id]);
      await expect(environmentApi(id)).rejects.toThrow(/disconnected/i);
      expect(transport.create).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  it("reports a profile change to every caller sharing an unfinished connection", async () => {
    await saveTabsMachine();
    const waiting = deferred<void>();
    transport.getConfig.mockImplementationOnce(async () => {
      await waiting.promise;
      throw new Error("tabs-host closed the connection.");
    });
    const first = connectEnvironmentApi(id);
    const second = environmentApi(id);
    await vi.waitFor(() => expect(transport.getConfig).toHaveBeenCalledOnce());
    activateProfile([]);
    expect(transport.dispose).toHaveBeenCalledOnce();
    switchCustomerProfile("personal");
    waiting.resolve();
    await Promise.all([
      expect(first).rejects.toBeInstanceOf(ProfileMachineError),
      expect(second).rejects.toBeInstanceOf(ProfileMachineError),
    ]);
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).has(id)).toBe(false);
    expect(connectedEnvironmentApi(id)).toBeNull();
  });

  it("never republishes a stale restore after a second profile switch", async () => {
    await saveTabsMachine();
    await connectEnvironmentApi(id);
    activateProfile([]);
    const delayed = deferred<typeof tabsConfig>();
    transport.getConfig.mockReturnValueOnce(delayed.promise);
    activateProfile([id]);
    await vi.waitFor(() => expect(transport.getConfig).toHaveBeenCalledTimes(2));
    activateProfile([]);
    expect(transport.dispose).toHaveBeenCalledTimes(2);
    activateProfile([id]);
    await vi.waitFor(() => expect(connectedEnvironmentApi(id)).not.toBeNull());
    const restored = connectedEnvironmentApi(id);
    delayed.resolve(tabsConfig);
    await vi.dynamicImportSettled();
    expect(connectedEnvironmentApi(id)).toBe(restored);
    expect(appAtomRegistry.get(remoteEnvironmentConnectionErrorsAtom).has(id)).toBe(false);
    expect(transport.create).toHaveBeenCalledTimes(3);
  });

  it("keeps the primary API available when a customer profile excludes every remote", async () => {
    const primary = "local-machine";
    transport.getConfig.mockResolvedValueOnce({
      ...config,
      environment: { ...tabs, environmentId: primary },
    });
    await initializePrimaryEnvironmentApi();
    try {
      activateProfile([]);
      const api = await environmentApi();
      expect(await connectEnvironmentApi(primary)).toBe(api);
      expect(connectedEnvironmentIds()).toContain(primary);
    } finally {
      setPrimaryEnvironmentIdForTesting(null);
      disconnectEnvironmentApi(primary);
    }
  });
});
