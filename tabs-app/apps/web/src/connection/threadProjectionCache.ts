import {
  OrchestrationV2ThreadProjectionJson,
  type EnvironmentId,
  type OrchestrationV2ThreadDetailSnapshot,
  type ThreadId,
} from "@tabs/contracts";
import * as Schema from "effect/Schema";

const CACHE_NAME = "tabs:thread-projection-cache";
const STORE = "snapshots";
const MAX_ENTRIES = 24;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES_PER_ENTRY = 750_000;
const cachedSnapshot = Schema.fromJsonString(
  Schema.Struct({
    snapshotSequence: Schema.Int,
    projection: OrchestrationV2ThreadProjectionJson,
    hasMoreHistory: Schema.optionalKey(Schema.Boolean),
    latestLocalTurnOrdinal: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
);

interface SnapshotRow {
  readonly key: string;
  readonly savedAt: number;
  readonly payload: string;
}

let databasePromise: Promise<IDBDatabase> | undefined;
function openCache(): Promise<IDBDatabase> {
  return (databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CACHE_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("savedAt", "savedAt");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        databasePromise = undefined;
      };
      db.onclose = () => {
        databasePromise = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    databasePromise = undefined;
    throw error;
  }));
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function threadProjectionCacheKey(environmentId: EnvironmentId, threadId: ThreadId) {
  return JSON.stringify([environmentId, threadId]);
}

export async function loadCachedThreadProjection(
  key: string,
): Promise<OrchestrationV2ThreadDetailSnapshot | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openCache();
    const row: SnapshotRow | undefined = await requestResult(
      db.transaction(STORE).objectStore(STORE).get(key),
    );
    if (!row || Date.now() - row.savedAt > MAX_AGE_MS) return null;
    return Schema.decodeUnknownSync(cachedSnapshot)(row.payload);
  } catch {
    // An unavailable or incompatible cache is a regular cold navigation.
    return null;
  }
}

export async function saveCachedThreadProjection(
  key: string,
  snapshot: OrchestrationV2ThreadDetailSnapshot,
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openCache();
    // Effect DateTime values serialize to ISO strings, as do the older JSON wire frames.
    const payload = JSON.stringify(snapshot);
    if (payload.length * 2 > MAX_BYTES_PER_ENTRY) return;
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      const store = transaction.objectStore(STORE);
      store.put({ key, payload, savedAt: Date.now() } satisfies SnapshotRow);
      const keys = store.index("savedAt").getAllKeys();
      keys.onsuccess = () => {
        for (const stale of keys.result.slice(0, -MAX_ENTRIES)) store.delete(stale);
      };
    });
  } catch {
    // Storage limits must not interrupt a live conversation.
  }
}

export async function removeCachedThreadProjection(key: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openCache();
    await requestResult(db.transaction(STORE, "readwrite").objectStore(STORE).delete(key));
  } catch {
    // The live server still controls whether a thread exists.
  }
}
