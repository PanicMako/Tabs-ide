import { DEFAULT_SERVER_SETTINGS, UsageLimitSourceId } from "@tabs/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appAtomRegistry } from "../state/atomRegistry";
import { makeTestServerProvider } from "../test/serverProviderFixture";
import type { createWsNativeApi } from "../wsNativeApi";
import {
  connectEnvironmentApi,
  disconnectEnvironmentApi,
  environmentConfig,
  initializePrimaryEnvironmentApi,
  onEnvironmentApiRegistryEvent,
  remoteEnvironmentConfigsAtom,
  setPrimaryEnvironmentIdForTesting,
} from "./environmentApiRegistry";

type Options = NonNullable<Parameters<typeof createWsNativeApi>[0]>;
const socket = vi.hoisted(() => ({
  open: vi.fn((listener: () => void) => listener()),
  close: vi.fn<(listener: () => void) => void>(),
  generation: vi.fn<() => number | null>(),
  create: vi.fn<(options: Options) => void>(),
  getConfig: vi.fn(),
  primaryConfig: vi.fn(),
}));
vi.mock("../wsTransport", () => ({
  WsTransport: class {
    onOpen = socket.open;
    onClose = socket.close;
    getOpenConnectionGeneration = socket.generation;
    dispose = vi.fn();
  },
}));
vi.mock("../wsNativeApi", () => ({
  createWsNativeApi: (options: Options) => {
    socket.create(options);
    return { server: { getConfig: socket.getConfig } };
  },
}));
vi.mock("../nativeApi", () => ({
  ensureNativeApi: () => ({ server: { getConfig: socket.primaryConfig } }),
}));
vi.mock("./manualConnections", () => ({
  resolveManualConnectionSocket: async () => ({
    socketUrl: "wss://machine.test/ws",
    environmentKind: "tabs",
  }),
}));
vi.mock("../stores/messageQueueStore", () => ({ reconcileAllPendingCancellations: vi.fn() }));

const id = "remote";
const stream = () => socket.create.mock.lastCall![0];
const readings = (label: string) => ({
  providers: [makeTestServerProvider({ displayName: label })],
  usageLimitSources: [
    {
      id: UsageLimitSourceId.make("budget"),
      label,
      kind: "http" as const,
      checkedAt: "2026-12-20T00:00:00.000Z",
      accounts: [],
    },
  ],
});
const config = (label: string) => ({
  environment: { environmentId: label },
  settings: DEFAULT_SERVER_SETTINGS,
  ...readings(label),
});
const remote = () => appAtomRegistry.get(remoteEnvironmentConfigsAtom).get(id);

beforeEach(() => {
  vi.clearAllMocks();
  socket.generation.mockReturnValue(1);
  socket.getConfig.mockReset().mockResolvedValue(config(id));
  socket.primaryConfig.mockResolvedValue(config("primary"));
});

afterEach(() => {
  setPrimaryEnvironmentIdForTesting(null);
  disconnectEnvironmentApi("primary");
  disconnectEnvironmentApi(id);
});

it("keeps newer streamed accounts and quotas private until the initial machine check passes", async () => {
  const update = readings("current");
  socket.getConfig.mockImplementationOnce(async () => {
    stream().onUsageSourcesUpdated!(update.usageLimitSources, id);
    stream().onUsageProvidersUpdated!(update.providers, id);
    expect(remote()).toBeUndefined();
    return config(id);
  });
  await connectEnvironmentApi(id);
  expect(remote()).toMatchObject(update);
  expect(environmentConfig(id)).toBe(remote());
  stream().onUsageSourcesUpdated!([], id);
  expect(remote()?.usageLimitSources).toEqual([]);
  expect(remote()?.providers).toEqual(update.providers);
  stream().onUsageProvidersUpdated!([], id);
  expect(remote()?.providers).toEqual([]);
});

it("ignores a mismatched stream, a closed socket and late updates after replacement", async () => {
  await initializePrimaryEnvironmentApi();
  await connectEnvironmentApi(id);
  const original = stream();
  const update = readings("ignored");
  original.onUsageSourcesUpdated!(update.usageLimitSources, "primary");
  original.onUsageProvidersUpdated!(update.providers, "primary");
  socket.generation.mockReturnValue(null);
  original.onUsageSourcesUpdated!(update.usageLimitSources, id);
  original.onUsageProvidersUpdated!(update.providers, id);
  expect(remote()).toEqual(config(id));
  disconnectEnvironmentApi(id);
  expect(remote()).toBeUndefined();
  socket.generation.mockReturnValue(1);
  await connectEnvironmentApi(id);
  original.onUsageProvidersUpdated!(update.providers, id);
  original.onUsageSourcesUpdated!(update.usageLimitSources, id);
  expect(remote()).toEqual(config(id));
  expect(environmentConfig("primary")).toEqual(config("primary"));
  expect(appAtomRegistry.get(remoteEnvironmentConfigsAtom).has("primary")).toBe(false);
});

it("merges only readings from this reconnect, including a new empty account list", async () => {
  await connectEnvironmentApi(id);
  stream().onUsageSourcesUpdated!(readings("first").usageLimitSources, id);
  const reconnected = readings("second");
  socket.generation.mockReturnValue(2);
  socket.getConfig.mockImplementationOnce(async () => {
    stream().onUsageProvidersUpdated!(reconnected.providers, id);
    stream().onUsageSourcesUpdated!([], id);
    expect(remote()?.usageLimitSources?.[0]?.label).toBe("first");
    return config(id);
  });
  socket.open.mock.lastCall![0]();
  await vi.waitFor(() =>
    expect(remote()).toMatchObject({ providers: reconnected.providers, usageLimitSources: [] }),
  );
  socket.generation.mockReturnValue(3);
  socket.open.mock.lastCall![0]();
  await vi.waitFor(() => expect(remote()).toEqual(config(id)));
});

it("discards unverified readings if the connected server has a different identity", async () => {
  socket.getConfig.mockImplementationOnce(async () => {
    stream().onUsageSourcesUpdated!(readings("unverified").usageLimitSources, id);
    return config("different");
  });
  await expect(connectEnvironmentApi(id)).rejects.toThrow(/identity mismatch/);
  expect(remote()).toBeUndefined();
  expect(environmentConfig(id)).toBeNull();
});

it("distinguishes transient loss from explicitly removing a saved environment", async () => {
  const listener = vi.fn();
  const stop = onEnvironmentApiRegistryEvent(listener);
  try {
    await connectEnvironmentApi(id);
    socket.generation.mockReturnValue(null);
    socket.close.mock.lastCall![0]();
    expect(listener).toHaveBeenLastCalledWith({
      type: "disconnected",
      environmentId: id,
      reconnecting: true,
    });

    disconnectEnvironmentApi(id, "forget");
    expect(listener).toHaveBeenLastCalledWith({
      type: "disconnected",
      environmentId: id,
      layout: "forget",
    });
  } finally {
    stop();
  }
});
