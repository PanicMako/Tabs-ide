import type { NativeApi, VcsBranchStatus } from "@tabs/contracts";
import { useCallback, useSyncExternalStore } from "react";
import { environmentApi } from "../connection/environmentApiRegistry";

interface BranchObserver {
  readonly listeners: Set<() => void>;
  value: VcsBranchStatus | null;
  disconnect: (() => void) | undefined;
  refresh: (() => void) | undefined;
}

const observers = new Map<string, BranchObserver>();
const branchKey = (cwd: string, environmentId?: string) =>
  JSON.stringify([environmentId ?? "primary", cwd]);

function connectObserver(
  key: string,
  cwd: string,
  environmentId: string | undefined,
  entry: BranchObserver,
) {
  void environmentApi(environmentId)
    .then((api: NativeApi) => {
      if (observers.get(key) !== entry || !api.vcs?.onBranch) return;
      const notify = (value: VcsBranchStatus | null) => {
        if (entry.value?.refName === value?.refName && entry.value?.isRepo === value?.isRepo)
          return;
        entry.value = value;
        for (const listener of entry.listeners) listener();
      };
      let refreshing = false;
      const refresh = () => {
        if (refreshing || !api.vcs.refreshBranch) return;
        refreshing = true;
        void api.vcs
          .refreshBranch({ cwd })
          .catch(() => undefined)
          .finally(() => {
            refreshing = false;
          });
      };
      const stop = api.vcs.onBranch({ cwd }, notify, () => notify(null));
      window.addEventListener("focus", refresh);
      entry.refresh = refresh;
      entry.disconnect = () => {
        stop();
        window.removeEventListener("focus", refresh);
      };
    })
    .catch(() => undefined);
}

export function refreshVcsBranch(cwd: string | null, environmentId?: string) {
  if (cwd) observers.get(branchKey(cwd, environmentId))?.refresh?.();
}

/** One lightweight stream per environment and effective checkout. */
export function useVcsBranch(cwd: string | null, environmentId?: string) {
  const key = cwd === null ? null : branchKey(cwd, environmentId);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (key === null || cwd === null) return () => {};
      let entry = observers.get(key);
      if (!entry) {
        entry = { listeners: new Set(), value: null, disconnect: undefined, refresh: undefined };
        observers.set(key, entry);
        connectObserver(key, cwd, environmentId, entry);
      }
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) return;
        observers.delete(key);
        entry.disconnect?.();
      };
    },
    [key, cwd, environmentId],
  );
  const getSnapshot = useCallback(
    () => (key === null ? null : (observers.get(key)?.value ?? null)),
    [key],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
