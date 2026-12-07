import { Debouncer } from "@tanstack/react-pacer";

export interface StateStorage<R = unknown, Value = string> {
  getItem: (name: string) => Value | null | Promise<Value | null>;
  setItem: (name: string, value: Value) => R;
  removeItem: (name: string) => R;
}

export interface DebouncedStorage<R = unknown, Value = string> extends StateStorage<R, Value> {
  flush: () => void;
}

export function createMemoryStorage(): StateStorage {
  const store = new Map<string, string>();
  return {
    getItem: (name) => store.get(name) ?? null,
    setItem: (name, value) => {
      store.set(name, value);
    },
    removeItem: (name) => {
      store.delete(name);
    },
  };
}

export function createDebouncedStorage<Value>(
  baseStorage: StateStorage<unknown, Value>,
  debounceMs: number = 300,
): DebouncedStorage<unknown, Value> {
  const debouncedSetItem = new Debouncer(
    (name: string, value: Value) => {
      baseStorage.setItem(name, value);
    },
    { wait: debounceMs },
  );

  return {
    getItem: (name) => baseStorage.getItem(name),
    setItem: (name, value) => {
      debouncedSetItem.maybeExecute(name, value);
    },
    removeItem: (name) => {
      debouncedSetItem.cancel();
      baseStorage.removeItem(name);
    },
    flush: () => {
      debouncedSetItem.flush();
    },
  };
}
