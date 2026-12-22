import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { focusWorkspaceArea } from "../lib/workspaceFocus";
import { useWorkspaceAppearanceStore } from "../stores/workspaceAppearanceStore";
import { AGENTS_SIDEBAR_EXPANDED_PX, useAgentsSidebarMotion } from "./useAgentsSidebarMotion";

const COLLAPSED_KEY = "tabs.agentsSidebarCollapsed";
// Match the minimum conversation width used by the companion panel.
const MIN_DOCKED_WIDTH = AGENTS_SIDEBAR_EXPANDED_PX + 480;

function readCollapsed() {
  try {
    return (
      window.localStorage?.getItem("tabs.alwaysMinimizeAgentsSidebar") === "true" ||
      window.localStorage?.getItem(COLLAPSED_KEY) === "true"
    );
  } catch {
    return false;
  }
}

/** A narrow workspace keeps the icon rail and opens its thread list over the
 * conversation. Only an explicit wide-window toggle changes the saved layout. */
export function useAgentsSidebarLayout(active: boolean, hasConversationPane: boolean) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const [dockedCollapsed, setDockedCollapsed] = useState(readCollapsed);
  const [compactWidth, setCompactWidth] = useState(false);
  const [open, setOpen] = useState(false);
  const hover = useWorkspaceAppearanceStore((s) => s.agentsSidebarMode === "overlay");
  // When the thread list is the only content it can use the entire workspace.
  const narrow = hasConversationPane && compactWidth;
  const transient = hover || narrow;
  const collapsed = hover ? false : narrow ? !open : dockedCollapsed;
  const drawer = transient && open;
  const focusToggle = useRef(false);
  const timer = useRef<number | null>(null);

  const cancelHide = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const close = useCallback(() => {
    cancelHide();
    setOpen(false);
  }, [cancelHide]);
  const show = useCallback(() => {
    cancelHide();
    setOpen(true);
  }, [cancelHide]);
  const hideSoon = useCallback(() => {
    cancelHide();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!sidebarRef.current?.contains(document.activeElement)) setOpen(false);
    }, 220);
  }, [cancelHide]);
  useEffect(() => cancelHide, [cancelHide]);
  useLayoutEffect(() => {
    close();
    const host = workspaceRef.current;
    if (!active || !host || hover || !hasConversationPane) return;
    let last: boolean | undefined;
    const measure = () => {
      const width = host.clientWidth;
      const compact = width < MIN_DOCKED_WIDTH;
      if (!width || last === compact) return;
      if (last !== undefined && sidebarRef.current?.contains(document.activeElement)) {
        focusToggle.current = true;
      }
      last = compact;
      close();
      setCompactWidth(compact);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [active, close, hover, hasConversationPane]);
  useAgentsSidebarMotion(sidebarRef, collapsed, !transient);

  useLayoutEffect(() => {
    if (!focusToggle.current) return;
    focusToggle.current = false;
    if (hover && !open) {
      focusWorkspaceArea(1);
    } else {
      sidebarRef.current
        ?.querySelector<HTMLElement>("[data-sidebar-toggle]")
        ?.focus({ preventScroll: true });
    }
  }, [collapsed, hover, narrow, open]);

  const toggle = useCallback(() => {
    cancelHide();
    focusToggle.current = transient || !!sidebarRef.current?.contains(document.activeElement);
    if (transient) {
      setOpen((visible) => !visible);
      return;
    }
    const next = !dockedCollapsed;
    setDockedCollapsed(next);
    try {
      window.localStorage?.setItem(COLLAPSED_KEY, String(next));
    } catch {
      // The current window can still use the selection if storage is unavailable.
    }
  }, [cancelHide, dockedCollapsed, transient]);

  return { workspaceRef, sidebarRef, hover, collapsed, drawer, show, close, toggle, hideSoon };
}
