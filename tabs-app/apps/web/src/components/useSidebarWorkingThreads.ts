import { useEffect, useLayoutEffect, useState } from "react";
import type { Thread } from "../types";
import { EMPTY_SIDEBAR_WORKING_THREADS, updateSidebarWorkingThreads } from "./Sidebar.logic";

export function useSidebarWorkingThreads(
  enabled: boolean,
  projectKey: string,
  threads: readonly Thread[],
) {
  const [state, setState] = useState({ projectKey, working: EMPTY_SIDEBAR_WORKING_THREADS });
  // Continuation grace belongs to one project, even if another machine reuses a thread id.
  const working = state.projectKey === projectKey ? state.working : EMPTY_SIDEBAR_WORKING_THREADS;
  useLayoutEffect(() => {
    const now = Date.now();
    const next = enabled
      ? updateSidebarWorkingThreads(working, threads, now)
      : EMPTY_SIDEBAR_WORKING_THREADS;
    if (state.projectKey !== projectKey || next !== working)
      setState({ projectKey, working: next });
  }, [enabled, threads, projectKey, state.projectKey, working]);

  useEffect(() => {
    const deadline = Math.min(Infinity, ...working.values());
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(
      () => {
        const now = Date.now();
        setState({ projectKey, working: updateSidebarWorkingThreads(working, threads, now) });
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [threads, working, projectKey]);

  return working;
}
