import { useEffect, useLayoutEffect, useState } from "react";
import type { Thread } from "../types";
import { EMPTY_SIDEBAR_WORKING_THREADS, updateSidebarWorkingThreads } from "./Sidebar.logic";

export function useSidebarWorkingThreads(enabled: boolean, threads: readonly Thread[]) {
  const [working, setWorking] = useState(EMPTY_SIDEBAR_WORKING_THREADS);
  useLayoutEffect(() => {
    const now = Date.now();
    setWorking((previous) =>
      enabled ? updateSidebarWorkingThreads(previous, threads, now) : EMPTY_SIDEBAR_WORKING_THREADS,
    );
  }, [enabled, threads]);

  useEffect(() => {
    const deadline = Math.min(Infinity, ...working.values());
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(
      () => {
        const now = Date.now();
        setWorking((previous) => updateSidebarWorkingThreads(previous, threads, now));
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [threads, working]);

  return working;
}
