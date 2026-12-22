import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ThreadId,
  type ServerConfig,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";

import {
  connectEnvironmentApi,
  disconnectEnvironmentApi,
  setPrimaryEnvironmentIdForTesting,
} from "../connection/environmentApiRegistry";
import { appAtomRegistry } from "./atomRegistry";
import { readModelStateAtom } from "./readModel";
import { serverConfigAtom } from "./settings";
import { tagVisibleThreadsAtom, threadTagVisibilityAtom } from "./threadVisibility";
import { threadsAtom } from "./threads";
import type { Thread } from "../types";

const fake = vi.hoisted(() => ({
  getConfig: vi.fn(),
  dispose: vi.fn(),
  settingsUpdated: vi.fn(),
  onOpen: vi.fn(),
}));

vi.mock("../connection/manualConnections", () => ({
  resolveManualConnectionSocket: async () => ({
    socketUrl: "ws://linked.test",
    environmentKind: "tabs",
  }),
}));
vi.mock("../wsTransport", () => ({
  WsTransport: class {
    onOpen = fake.onOpen;
    onClose = vi.fn();
    dispose = fake.dispose;
    getOpenConnectionGeneration = () => 1;
  },
}));
vi.mock("../stores/messageQueueStore", () => ({
  reconcileAllPendingCancellations: () => {},
}));
vi.mock("../wsNativeApi", () => ({
  createWsNativeApi: (options: { onServerSettingsUpdated: unknown }) => {
    fake.settingsUpdated(options.onServerSettingsUpdated);
    return { server: { getConfig: fake.getConfig } };
  },
}));

const config = (id: string, hideTaggedThreads = false) =>
  ({
    environment: { environmentId: id },
    settings: { ...DEFAULT_SERVER_SETTINGS, hideTaggedThreads, hiddenThreadTags: [" private "] },
  }) as unknown as ServerConfig;

it("reacts to settings on the owning connection and leaves the direct thread model complete", async () => {
  const remoteId = EnvironmentId.make("remote");
  const local = {
    id: ThreadId.make("same"),
    environmentId: EnvironmentId.make("local"),
    tags: ["private"],
    archivedAt: null,
  } as unknown as Thread;
  const archived = {
    ...local,
    environmentId: remoteId,
    archivedAt: "2026-11-23T00:00:00.000Z",
  };
  const child = {
    ...local,
    id: ThreadId.make("child"),
    tags: [],
    delegatedFrom: { environmentId: remoteId, threadId: archived.id },
  };
  const threads = [local, archived, child];
  const initial = appAtomRegistry.get(readModelStateAtom);
  const localConfig = config("local");
  const remoteConfig = config("remote");
  const remoteHidden = config("remote", true);
  fake.getConfig.mockImplementationOnce(async () => {
    // A snapshot can win the race against the first unary config request.
    fake.settingsUpdated.mock.lastCall![0](remoteHidden.settings);
    return remoteConfig;
  });
  setPrimaryEnvironmentIdForTesting("local");
  appAtomRegistry.set(serverConfigAtom, localConfig);
  appAtomRegistry.set(readModelStateAtom, { ...initial, threads });
  const changed = vi.fn();
  const unsubscribe = appAtomRegistry.subscribe(tagVisibleThreadsAtom, changed);
  try {
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toBe(threads);
    await connectEnvironmentApi("remote");
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toEqual([local]);
    expect(appAtomRegistry.get(threadTagVisibilityAtom).allowsLinkedRow("same", "remote")).toBe(
      false,
    );
    expect(appAtomRegistry.get(threadsAtom)).toBe(threads);
    expect(changed).toHaveBeenCalled();

    const push = fake.settingsUpdated.mock.lastCall![0];
    push(remoteConfig.settings, "wrong-environment");
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toEqual([local]);
    push(remoteConfig.settings, remoteId);
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toBe(threads);

    let finishRefresh!: (value: ServerConfig) => void;
    fake.getConfig.mockImplementationOnce(
      () =>
        new Promise<ServerConfig>((resolve) => {
          finishRefresh = resolve;
        }),
    );
    fake.onOpen.mock.lastCall![0]();
    push(remoteHidden.settings);
    finishRefresh(remoteConfig);
    await Promise.resolve();
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toEqual([local]);

    push(remoteConfig.settings);
    appAtomRegistry.set(serverConfigAtom, config("local", true));
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toEqual([archived, child]);
    disconnectEnvironmentApi("remote");
    push(remoteHidden.settings);
    expect(appAtomRegistry.get(tagVisibleThreadsAtom)).toEqual([archived, child]);
  } finally {
    unsubscribe();
    disconnectEnvironmentApi("remote");
    appAtomRegistry.set(readModelStateAtom, initial);
    appAtomRegistry.set(serverConfigAtom, null);
    setPrimaryEnvironmentIdForTesting(null);
  }
});
