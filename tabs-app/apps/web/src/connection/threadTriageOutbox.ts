import {
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type CommandId,
  type OrchestrationV2ThreadFamily,
  type ProjectId,
  type ServerConfig,
  type ThreadId,
} from "@tabs/contracts";
import { Atom } from "@tabs/client-runtime/state";

import { newCommandId } from "../lib/utils";
import { appAtomRegistry } from "../state/atomRegistry";
import { projectScopeAtom } from "../state/customerProfiles";
import { threadTriageRevision } from "../state/threadTriageRevision";
import type { Thread } from "../types";
import {
  connectedEnvironmentTransport,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
  supportsThreadTriageReplay,
} from "./environmentApiRegistry";
import { subscribeCustomerProfiles } from "./customerProfiles";
import { getWsTransport } from "../wsNativeApi";

type Action = { type: "settle" } | { type: "snooze"; snoozedUntil: string };

interface PendingThreadTriage {
  readonly environmentId: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly action: Action;
  readonly revision: string;
  readonly attempted: boolean;
}

const STORAGE_KEY = "tabs:thread-triage-outbox:v1";
type Entries = Readonly<Record<string, PendingThreadTriage>>;

function scopeKey(environmentId: string, threadId: ThreadId): string {
  return JSON.stringify([environmentId, threadId]);
}

export function pendingThreadTriageKey(thread: Pick<Thread, "environmentId" | "id">): string {
  return scopeKey(thread.environmentId ?? getPrimaryEnvironmentId() ?? "primary", thread.id);
}

function isStoredEntry(value: unknown): value is PendingThreadTriage {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<PendingThreadTriage>;
  return (
    typeof entry.environmentId === "string" &&
    typeof entry.threadId === "string" &&
    typeof entry.projectId === "string" &&
    typeof entry.commandId === "string" &&
    typeof entry.revision === "string" &&
    typeof entry.attempted === "boolean" &&
    (entry.action?.type === "settle" ||
      (entry.action?.type === "snooze" && Number.isFinite(Date.parse(entry.action.snoozedUntil))))
  );
}

function readEntries(): Entries {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return {};
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values)) return {};
  return Object.fromEntries(
    values
      .filter(isStoredEntry)
      .map((entry) => [scopeKey(entry.environmentId, entry.threadId), entry]),
  );
}

export const pendingThreadTriagesAtom = Atom.make<Entries>({}).pipe(Atom.keepAlive);

function publish(entries: Entries) {
  appAtomRegistry.set(pendingThreadTriagesAtom, entries);
}

async function withStorageLock<T>(operation: () => T): Promise<T> {
  if (navigator.locks) return navigator.locks.request(STORAGE_KEY, () => operation());
  // Web Locks is unavailable on plain HTTP LAN origins. A read/write transaction
  // serializes the localStorage update across those windows as well.
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(STORAGE_KEY);
    request.onupgradeneeded = () => request.result.createObjectStore(STORAGE_KEY);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORAGE_KEY, "readwrite");
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore(STORAGE_KEY).get(STORAGE_KEY).onsuccess = () => {
        try {
          resolve(operation());
        } catch (error) {
          reject(error);
        }
      };
    });
  } finally {
    database.close();
  }
}

function save(entries: Entries) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.values(entries)));
  publish(entries);
}

export async function queueThreadTriageIfOffline(thread: Thread, action: Action): Promise<boolean> {
  const environmentId = thread.environmentId ?? getPrimaryEnvironmentId();
  if (
    !environmentId ||
    !appAtomRegistry.get(projectScopeAtom).allows(environmentId, thread.projectId)
  )
    return false;
  if (connectedEnvironmentTransport(environmentId)) return false;
  if (!supportsThreadTriageReplay(environmentId)) return false;
  if (
    !thread.triageRevision ||
    thread.archivedAt !== null ||
    thread.sidebarWork?.running ||
    thread.activeRunId ||
    thread.latestTurn?.state === "running" ||
    thread.sidebarWork?.pendingRequest
  ) {
    throw new Error("Reconnect to this machine before updating this thread.");
  }

  const key = scopeKey(environmentId, thread.id);
  const entry: PendingThreadTriage = {
    environmentId,
    threadId: thread.id,
    projectId: thread.projectId,
    commandId: newCommandId(),
    action,
    revision: thread.triageRevision,
    attempted: false,
  };
  await withStorageLock(() => {
    const entries = readEntries();
    const existing = entries[key];
    if (existing?.attempted) {
      throw new Error("The previous thread change is syncing. Try again after it finishes.");
    }
    if (existing?.action.type === "settle" && action.type === "snooze") return;
    save({ ...entries, [key]: entry });
  });
  scheduleReplay(environmentId);
  return true;
}

export async function cancelQueuedThreadTriage(
  thread: Thread,
  type: Action["type"],
): Promise<boolean> {
  const key = pendingThreadTriageKey(thread);
  if (appAtomRegistry.get(pendingThreadTriagesAtom)[key]?.action.type !== type) return false;
  return withStorageLock(() => {
    const entries = readEntries();
    const entry = entries[key];
    if (entry?.action.type !== type) return false;
    if (entry.attempted) {
      throw new Error("This thread change has started syncing. Try again after it finishes.");
    }
    const { [key]: _, ...remaining } = entries;
    save(remaining);
    return true;
  });
}

export function shouldReplayThreadTriage(
  entry: Pick<PendingThreadTriage, "action" | "revision">,
  thread: OrchestrationV2ThreadFamily["threads"][number] | undefined,
  now: number,
): boolean {
  if (
    !thread ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.activeRunId !== null ||
    thread.activityRunStatus != null ||
    thread.pendingRuntimeRequest !== null ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
    threadTriageRevision(thread) !== entry.revision
  )
    return false;
  return entry.action.type === "snooze"
    ? Date.parse(entry.action.snoozedUntil) > now
    : thread.settledOverride !== "settled";
}

async function forget(entry: PendingThreadTriage) {
  const key = scopeKey(entry.environmentId, entry.threadId);
  await withStorageLock(() => {
    const entries = readEntries();
    if (entries[key]?.commandId !== entry.commandId) return;
    const { [key]: _, ...remaining } = entries;
    save(remaining);
  });
}

async function replay(environmentId: string) {
  const entries = Object.values(readEntries()).filter(
    (entry) => entry.environmentId === environmentId,
  );
  if (entries.length === 0) return;
  const transport = connectedEnvironmentTransport(environmentId);
  const generation = transport?.getOpenConnectionGeneration();
  if (!transport || generation == null || !supportsThreadTriageReplay(environmentId)) return;
  const connection = { connectionGeneration: generation };
  const isCurrent = () =>
    connectedEnvironmentTransport(environmentId) === transport &&
    transport.getOpenConnectionGeneration() === generation;

  const config = await transport.request<ServerConfig>(WS_METHODS.serverGetConfig, {}, connection);
  if (
    !isCurrent() ||
    config.environment.environmentId !== environmentId ||
    config.environment.capabilities.threadTriageReplay !== true
  )
    return;

  for (const entry of entries) {
    if (!isCurrent()) return;
    const projectAllowed = () =>
      appAtomRegistry.get(projectScopeAtom).allows(environmentId, entry.projectId);
    if (!projectAllowed()) continue;
    if (entry.action.type === "snooze" && Date.parse(entry.action.snoozedUntil) <= Date.now()) {
      await forget(entry);
      continue;
    }
    const family = await transport.request<OrchestrationV2ThreadFamily>(
      ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
      { threadId: entry.threadId, limit: 1 },
      connection,
    );
    if (!isCurrent()) return;
    if (!Number.isSafeInteger(family.snapshotSequence) || family.snapshotSequence < 0) return;
    const thread = family.threads.find((candidate) => candidate.id === entry.threadId);
    if (!shouldReplayThreadTriage(entry, thread, Date.now())) {
      await forget(entry);
      continue;
    }
    const key = scopeKey(environmentId, entry.threadId);
    const outcome = await withStorageLock(() => {
      const stored = readEntries();
      const current = stored[key];
      if (current?.commandId !== entry.commandId || !isCurrent() || !projectAllowed()) return null;
      if (!current.attempted) save({ ...stored, [key]: { ...current, attempted: true } });
      const command =
        entry.action.type === "settle"
          ? { type: "thread.settle" }
          : { type: "thread.snooze", snoozedUntil: entry.action.snoozedUntil };
      // Begin the send under the storage lock so another window cannot cancel between marking
      // the attempt and sending. Keep the lock available during network IO.
      const completion = transport
        .request(
          ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
          {
            ...command,
            commandId: entry.commandId,
            threadId: entry.threadId,
            expectedSnapshotSequence: family.snapshotSequence,
          },
          connection,
        )
        .then(
          () => "accepted" as const,
          (error: unknown) =>
            error instanceof Error &&
            "_tag" in error &&
            error._tag === "OrchestrationV2DispatchCommandError"
              ? ("rejected" as const)
              : ("interrupted" as const),
        );
      return { completion };
    });
    if (outcome && (await outcome.completion) !== "interrupted") await forget(entry);
  }
}

const replays = new Map<string, { restart: boolean }>();

function scheduleReplay(environmentId: string) {
  const running = replays.get(environmentId);
  if (running) {
    running.restart = true;
    return;
  }
  const state = { restart: false };
  replays.set(environmentId, state);
  void replay(environmentId)
    .catch((error) => console.warn("Queued thread changes could not sync", error))
    .finally(() => {
      replays.delete(environmentId);
      if (state.restart) scheduleReplay(environmentId);
    });
}

export function startThreadTriageOutbox(): () => void {
  const reload = () => {
    try {
      const entries = readEntries();
      publish(entries);
      for (const environmentId of new Set(
        Object.values(entries).map((entry) => entry.environmentId),
      )) {
        scheduleReplay(environmentId);
      }
    } catch (error) {
      console.warn("Queued thread changes could not be loaded", error);
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) reload();
  };
  window.addEventListener("storage", onStorage);
  const stopProfiles = subscribeCustomerProfiles(reload);
  reload();
  let stopPrimary = () => {};
  const stop = onEnvironmentApiRegistryEvent((event) => {
    if (event.type === "connected") {
      if (event.primary) {
        stopPrimary();
        stopPrimary =
          getWsTransport()?.onOpen(() => scheduleReplay(event.environmentId)) ?? (() => {});
      }
      scheduleReplay(event.environmentId);
    } else if (event.layout === "forget") {
      void withStorageLock(() => {
        const entries = readEntries();
        const remaining = Object.fromEntries(
          Object.entries(entries).filter(
            ([, entry]) => entry.environmentId !== event.environmentId,
          ),
        );
        if (Object.keys(remaining).length !== Object.keys(entries).length) save(remaining);
      }).catch((error) => console.warn("Queued thread changes could not be cleared", error));
    }
  });
  return () => {
    stop();
    stopProfiles();
    stopPrimary();
    window.removeEventListener("storage", onStorage);
  };
}
