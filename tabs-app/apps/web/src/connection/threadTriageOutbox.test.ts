import {
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import { DateTime } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { appAtomRegistry } from "../state/atomRegistry";
import { threadTriageRevision } from "../state/threadTriageRevision";
import type { Thread } from "../types";
import type { EnvironmentApiRegistryEvent } from "./environmentApiRegistry";
import {
  cancelQueuedThreadTriage,
  pendingThreadTriageKey,
  pendingThreadTriagesAtom,
  queueThreadTriageIfOffline,
  startThreadTriageOutbox,
} from "./threadTriageOutbox";

const host = vi.hoisted(() => ({
  connected: new Set<string>(),
  listeners: new Set<(event: EnvironmentApiRegistryEvent) => void>(),
  request: vi.fn(),
  generation: 1,
}));
vi.mock("./environmentApiRegistry", () => {
  const transports = new Map<string, unknown>();
  return {
    connectedEnvironmentTransport: (id: string) => {
      if (!host.connected.has(id)) return null;
      if (!transports.has(id)) {
        transports.set(id, {
          getOpenConnectionGeneration: () => host.generation,
          request: (...args: unknown[]) => host.request(id, ...args),
        });
      }
      return transports.get(id);
    },
    getPrimaryEnvironmentId: () => "local",
    supportsThreadTriageReplay: () => true,
    onEnvironmentApiRegistryEvent: (fn: (event: EnvironmentApiRegistryEvent) => void) => {
      host.listeners.add(fn);
      return () => host.listeners.delete(fn);
    },
  };
});

const id = ThreadId.makeUnsafe("thread");
const projectId = ProjectId.makeUnsafe("project");
const shell = {
  id,
  projectId,
  archivedAt: null,
  deletedAt: null,
  itemCount: 3,
  activeRunId: null,
  latestRunId: null,
  pendingRuntimeRequest: null,
  status: "idle",
  settledOverride: null,
  settledAt: null,
} as OrchestrationV2ThreadShell;

function row(environmentId: string): Thread {
  return {
    id,
    projectId,
    environmentId: EnvironmentId.makeUnsafe(environmentId),
    archivedAt: null,
    triageRevision: threadTriageRevision(shell),
  } as Thread;
}

function reconnect(environmentId: string) {
  host.connected.add(environmentId);
  for (const listener of host.listeners) {
    listener({ type: "connected", environmentId, primary: false } as EnvironmentApiRegistryEvent);
  }
}

function dispatches() {
  return host.request.mock.calls.filter(
    ([, method]) => method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  );
}

let stopOutbox: () => void;
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    }),
  );
  vi.stubGlobal("navigator", {
    locks: { request: async (_key: string, action: () => unknown) => action() },
  });
  host.connected.clear();
  host.generation = 1;
  host.request.mockReset().mockImplementation(async (environmentId, method) => {
    if (method === WS_METHODS.serverGetConfig) {
      return { environment: { environmentId, capabilities: { threadTriageReplay: true } } };
    }
    if (method === ORCHESTRATION_V2_WS_METHODS.getThreadFamily) {
      return { snapshotSequence: 10, threads: [shell] };
    }
    return { sequence: 11 };
  });
  stopOutbox = startThreadTriageOutbox();
});

afterEach(() => {
  stopOutbox();
  vi.unstubAllGlobals();
});

it("reloads per-environment changes and sends only the reconnected environment's command", async () => {
  const laptop = row("laptop");
  const worker = row("worker");
  const snoozedUntil = new Date(Date.now() + 60_000).toISOString();
  await queueThreadTriageIfOffline(laptop, { type: "settle" });
  await queueThreadTriageIfOffline(worker, { type: "snooze", snoozedUntil });
  const key = pendingThreadTriageKey(worker);
  const commandId = appAtomRegistry.get(pendingThreadTriagesAtom)[key]!.commandId;
  stopOutbox();
  appAtomRegistry.set(pendingThreadTriagesAtom, {});
  stopOutbox = startThreadTriageOutbox();
  expect(appAtomRegistry.get(pendingThreadTriagesAtom)[key]?.commandId).toBe(commandId);

  reconnect("worker");
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(pendingThreadTriagesAtom)[key]).toBeUndefined(),
  );
  expect(dispatches()).toEqual([
    [
      "worker",
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      {
        type: "thread.snooze",
        snoozedUntil,
        commandId,
        threadId: id,
        expectedSnapshotSequence: 10,
      },
      { connectionGeneration: 1 },
    ],
  ]);
  expect(
    appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(laptop)]?.action.type,
  ).toBe("settle");
});

it("drops a stale settle after a newer host pin and never sends an interrupt", async () => {
  const thread = row("worker");
  await queueThreadTriageIfOffline(thread, { type: "settle" });
  host.request.mockImplementation(async (environmentId, method) =>
    method === WS_METHODS.serverGetConfig
      ? { environment: { environmentId, capabilities: { threadTriageReplay: true } } }
      : { snapshotSequence: 10, threads: [{ ...shell, pinnedAt: DateTime.nowUnsafe() }] },
  );
  reconnect("worker");
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(thread)],
    ).toBeUndefined(),
  );
  expect(host.request.mock.calls.map(([, method]) => method)).toEqual([
    WS_METHODS.serverGetConfig,
    ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
  ]);
});

it("drops an expired snooze and cancels a queued settle before either reaches the host", async () => {
  const thread = row("worker");
  await queueThreadTriageIfOffline(thread, { type: "settle" });
  expect(await cancelQueuedThreadTriage(thread, "settle")).toBe(true);
  await queueThreadTriageIfOffline(thread, {
    type: "snooze",
    snoozedUntil: new Date(0).toISOString(),
  });
  reconnect("worker");
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(thread)],
    ).toBeUndefined(),
  );
  expect(dispatches()).toEqual([]);
});

it("keeps a command pending if its verified socket changes during the family read", async () => {
  const thread = row("worker");
  await queueThreadTriageIfOffline(thread, { type: "settle" });
  const request = host.request.getMockImplementation()!;
  host.request.mockImplementation(async (environmentId, method, ...rest) => {
    const result = await request(environmentId, method, ...rest);
    if (method === ORCHESTRATION_V2_WS_METHODS.getThreadFamily) host.generation++;
    return result;
  });
  reconnect("worker");
  await vi.waitFor(() => expect(host.generation).toBe(2));
  expect(dispatches()).toEqual([]);
  expect(
    appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(thread)]?.attempted,
  ).toBe(false);

  host.request.mockImplementation(request);
  reconnect("worker");
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(thread)],
    ).toBeUndefined(),
  );
  expect(dispatches()).toHaveLength(1);
  expect(dispatches()[0]?.[3]).toEqual({ connectionGeneration: 2 });
});
