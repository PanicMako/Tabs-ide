import type { NativeApi } from "@tabs/contracts";
import { useEffect } from "react";

/** Refresh only linked-thread data. Forge-backed queries use their own refresh channel. */
export function useLinkedThreadRefresh(
  api: NativeApi | null,
  enabled: boolean,
  refetch: () => Promise<unknown>,
) {
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let inFlight = false;
    let pending = false;
    const refresh = () => {
      if (disposed) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      void refetch()
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
          if (!pending) return;
          pending = false;
          refresh();
        });
    };
    const unsubscribe = api?.pullRequests?.subscribeLinkedThreadRefreshes?.(refresh);
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [api, enabled, refetch]);
}
