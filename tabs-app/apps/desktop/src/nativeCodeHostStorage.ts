import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as Path from "node:path";

type SerializedNativeCodeHostStorage = {
  version: 1;
  items: Array<[string, string]>;
};

function isStorageEntry(value: unknown): value is [string, string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "string"
  );
}

export function loadNativeCodeHostStorage(storagePath: string): Map<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(storagePath, "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      !("version" in value) ||
      value.version !== 1 ||
      !("items" in value) ||
      !Array.isArray(value.items) ||
      !value.items.every(isStorageEntry)
    ) {
      return new Map();
    }
    return new Map(value.items);
  } catch {
    return new Map();
  }
}

export function saveNativeCodeHostStorage(
  storagePath: string,
  storage: ReadonlyMap<string, string>,
): void {
  mkdirSync(Path.dirname(storagePath), { recursive: true });
  const temporaryPath = `${storagePath}.tmp`;
  const value: SerializedNativeCodeHostStorage = {
    version: 1,
    items: Array.from(storage.entries()),
  };
  writeFileSync(temporaryPath, JSON.stringify(value), "utf8");
  renameSync(temporaryPath, storagePath);
}

export function createNativeCodeHostStorageCommandHandler(
  storage: Map<string, string>,
  persist: () => void,
  onDelete: (key: string, value: string | undefined) => void,
) {
  return (command: string, arg: unknown): unknown => {
    if (command === "getItems") return Array.from(storage.entries());
    if (command === "getFallbackApplicationStorageItems") return [];
    if (command === "isUsed") return false;
    if (!arg || typeof arg !== "object") return undefined;

    if (command === "getValue" && "key" in arg && typeof arg.key === "string") {
      return storage.get(arg.key);
    }
    if (command === "compareAndSwap") {
      const { key, expectedValue, newValue } = arg as {
        key?: unknown;
        expectedValue?: unknown;
        newValue?: unknown;
      };
      if (
        typeof key !== "string" ||
        (expectedValue !== undefined && typeof expectedValue !== "string") ||
        typeof newValue !== "string"
      ) {
        throw new Error("Invalid Code-OSS storage compare-and-swap request.");
      }
      const currentValue = storage.get(key);
      if (currentValue !== expectedValue) return { swapped: false, currentValue };
      storage.set(key, newValue);
      try {
        persist();
      } catch (error) {
        if (currentValue === undefined) storage.delete(key);
        else storage.set(key, currentValue);
        throw error;
      }
      return { swapped: true, currentValue: newValue };
    }
    if (command === "updateItems") {
      const { insert, delete: keysToDelete } = arg as {
        insert?: Array<[string, string]>;
        delete?: string[];
      };
      for (const [key, value] of insert ?? []) storage.set(key, value);
      for (const key of keysToDelete ?? []) {
        onDelete(key, storage.get(key));
        storage.delete(key);
      }
      persist();
    }
    return undefined;
  };
}

/** The common upstream coordinator uses IStorageService's typed application accessors. */
export function createNativeCodeHostStorageService(
  storage: Map<string, string>,
  persist: () => void,
) {
  return {
    get(key: string) {
      return storage.get(key);
    },
    getNumber(key: string, _scope?: number, fallback?: number) {
      const value = storage.get(key);
      if (value === undefined) return fallback;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    },
    getObject<T>(key: string, _scope?: number, fallback?: T): T | undefined {
      const value = storage.get(key);
      if (value === undefined) return fallback;
      try {
        return JSON.parse(value) as T;
      } catch {
        return fallback;
      }
    },
    store(key: string, value: unknown, _scope?: number, _target?: number) {
      if (value === undefined || value === null) storage.delete(key);
      else storage.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      persist();
    },
    remove(key: string) {
      storage.delete(key);
      persist();
    },
  };
}
