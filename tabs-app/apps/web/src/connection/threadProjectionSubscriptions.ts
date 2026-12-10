import type {
  EnvironmentId,
  NativeApi,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@tabs/contracts";
import { applyOrchestrationV2ProjectionEvent } from "@tabs/client-runtime/state/orchestrationV2Projection";
import { environmentKind } from "./environmentKind";
import {
  loadCachedThreadProjection,
  removeCachedThreadProjection,
  saveCachedThreadProjection,
  threadProjectionCacheKey,
} from "./threadProjectionCache";

type ProjectionListener = (
  projection: OrchestrationV2ThreadProjection,
  previous: OrchestrationV2ThreadProjection | null,
) => void;

interface ThreadSubscription {
  projection: OrchestrationV2ThreadProjection | null;
  cached: OrchestrationV2ThreadProjection | null;
  listeners: Map<ProjectionListener, ProjectionCacheOptions["onCachedProjection"]>;
  close: () => void;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

interface ProjectionCacheOptions {
  environmentId?: EnvironmentId | undefined;
  onCachedProjection?: (projection: OrchestrationV2ThreadProjection) => void;
}

const IDLE_TIMEOUT_MS = 1500;
const CACHE_READ_BUDGET_MS = 35;
const CACHE_RESUME_TIMEOUT_MS = 3000;
const MAX_IDLE_THREADS = 2;
const subscriptionsByApi = new WeakMap<NativeApi, Map<ThreadId, ThreadSubscription>>();

export function subscribeThreadProjection(
  api: NativeApi,
  threadId: ThreadId,
  listener: ProjectionListener,
  retainForSelection = false,
  options?: ProjectionCacheOptions,
): () => void {
  let subscriptions = subscriptionsByApi.get(api);
  if (!subscriptions) {
    subscriptions = new Map();
    subscriptionsByApi.set(api, subscriptions);
  }
  const entries = subscriptions;
  const existing = entries.get(threadId);
  const entry: ThreadSubscription = existing ?? {
    projection: null,
    cached: null,
    listeners: new Map(),
    close: () => {},
    idleTimer: undefined,
  };
  clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  entry.listeners.set(listener, options?.onCachedProjection);
  if (existing) {
    if (entry.projection) listener(entry.projection, null);
    else if (entry.cached) options?.onCachedProjection?.(entry.cached);
  } else {
    entries.set(threadId, entry);
    const environmentId = options?.environmentId;
    const cacheKey =
      environmentId && environmentKind(environmentId) === "tabs"
        ? threadProjectionCacheKey(environmentId, threadId)
        : null;
    let unsubscribe: (() => void) | undefined;
    let readTimeout: ReturnType<typeof setTimeout> | undefined;
    let resumeTimeout: ReturnType<typeof setTimeout> | undefined;
    let snapshot: OrchestrationV2ThreadDetailSnapshot | null = null;
    let writtenSequence: number | undefined;
    let writeTimer: ReturnType<typeof setTimeout> | undefined;
    let deleted = false;
    let resuming = false;
    let generation = 0;
    const save = () => {
      if (
        !cacheKey ||
        !snapshot ||
        deleted ||
        resuming ||
        writtenSequence === snapshot.snapshotSequence
      )
        return;
      writtenSequence = snapshot.snapshotSequence;
      void saveCachedThreadProjection(cacheKey, snapshot);
    };
    const publish = (previous: OrchestrationV2ThreadProjection | null) => {
      if (!snapshot) return;
      entry.cached = null;
      entry.projection = snapshot.projection;
      for (const notify of entry.listeners.keys()) notify(entry.projection, previous);
      if (!cacheKey) return;
      // Periodic checkpointing also covers a window closing without React cleanup.
      writeTimer ??= setTimeout(
        () => {
          writeTimer = undefined;
          save();
        },
        previous ? 2500 : 100,
      );
    };
    const start = (cached: OrchestrationV2ThreadDetailSnapshot | null) => {
      if (unsubscribe || entries.get(threadId) !== entry) return;
      clearTimeout(readTimeout);
      const subscriptionGeneration = ++generation;
      const validCache = cached?.projection.thread.id === threadId ? cached : null;
      if (validCache) {
        snapshot = validCache;
        entry.cached = validCache.projection;
        writtenSequence = validCache.snapshotSequence;
        resuming = true;
        for (const receiveCached of entry.listeners.values()) receiveCached?.(entry.cached);
        resumeTimeout = setTimeout(() => {
          generation++;
          unsubscribe?.();
          unsubscribe = undefined;
          snapshot = null;
          resuming = false;
          start(null);
        }, CACHE_RESUME_TIMEOUT_MS);
      }
      unsubscribe = api.orchestration.subscribeThread(
        {
          threadId,
          acceptBoundedSnapshot: true,
          ...(validCache && {
            afterSequence: validCache.snapshotSequence,
            requestCompletionMarker: true,
          }),
        },
        (item) => {
          if (entries.get(threadId) !== entry || generation !== subscriptionGeneration) return;
          if (item.kind === "snapshot") {
            clearTimeout(resumeTimeout);
            resuming = false;
            deleted = false;
            writtenSequence = undefined;
            snapshot = item;
            publish(null);
            return;
          }
          if (!snapshot) return;
          if (item.kind === "synchronized") {
            clearTimeout(resumeTimeout);
            if (resuming && !deleted) {
              resuming = false;
              publish(null);
            }
            return;
          }
          const previous = snapshot.projection;
          const projection =
            item.kind === "event"
              ? applyOrchestrationV2ProjectionEvent(previous, item.event, {
                  partialTimeline: snapshot.hasMoreHistory === true,
                  ...(snapshot.latestLocalTurnOrdinal === undefined
                    ? {}
                    : { latestLocalTurnOrdinal: snapshot.latestLocalTurnOrdinal }),
                })
              : previous;
          if (!projection) return;
          snapshot = { ...snapshot, projection, snapshotSequence: item.sequence };
          if (item.kind === "event" && item.event.type === "thread.deleted") {
            deleted = true;
            if (cacheKey) void removeCachedThreadProjection(cacheKey);
          }
          if (!resuming && projection !== previous) publish(previous);
        },
      );
    };
    entry.close = () => {
      clearTimeout(readTimeout);
      clearTimeout(resumeTimeout);
      clearTimeout(writeTimer);
      unsubscribe?.();
      save();
    };
    if (cacheKey && typeof indexedDB !== "undefined") {
      readTimeout = setTimeout(() => start(null), CACHE_READ_BUDGET_MS);
      void loadCachedThreadProjection(cacheKey).then(start);
    } else start(null);
  }

  const close = (id: ThreadId, subscription: ThreadSubscription) => {
    entries.delete(id);
    clearTimeout(subscription.idleTimer);
    subscription.close();
  };
  return () => {
    if (!entry.listeners.delete(listener) || entry.listeners.size > 0) return;
    if (!retainForSelection) {
      close(threadId, entry);
      return;
    }
    // Keep the socket and its body/sequence state until the selected chat takes over.
    entries.delete(threadId);
    entries.set(threadId, entry);
    entry.idleTimer = setTimeout(() => close(threadId, entry), IDLE_TIMEOUT_MS);
    const idle = Array.from(entries).filter(
      ([, subscription]) => subscription.listeners.size === 0,
    );
    for (const [id, subscription] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE_THREADS))) {
      close(id, subscription);
    }
  };
}

export function preloadThreadProjection(
  api: NativeApi,
  threadId: ThreadId,
  environmentId?: EnvironmentId,
): void {
  subscribeThreadProjection(api, threadId, () => {}, true, { environmentId })();
}
