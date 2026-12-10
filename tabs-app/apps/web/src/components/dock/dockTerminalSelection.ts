import { useEffect, useRef } from "react";

/**
 * A selection made inside a live Dock terminal (xterm), published by the workspace shell and
 * picked up by the mounted Dock. Tiny listener bus: the latest subscriber wins.
 */
export interface DockTerminalSelection {
  terminalId: string;
  text: string;
  lineStart: number;
  lineEnd: number;
}

type Handler = (selection: DockTerminalSelection) => void;

const subscribers: { handler: Handler }[] = [];

/** The action for saving displayed terminal output to Dock's local Clip tray. */
export const DOCK_TERMINAL_SELECTION_ACTION = {
  label: "Add to clips",
  skipReview: true,
  keyboardShortcut: "c",
};

/** Returns true when someone was listening. */
export function publishDockTerminalSelection(selection: DockTerminalSelection): boolean {
  const latest = subscribers[subscribers.length - 1];
  if (!latest) return false;
  latest.handler(selection);
  return true;
}

export function subscribeDockTerminalSelection(handler: Handler): () => void {
  const entry = { handler };
  subscribers.push(entry);
  return () => {
    const index = subscribers.indexOf(entry);
    if (index >= 0) subscribers.splice(index, 1);
  };
}

/** Subscribe for the lifetime of the component; the handler may change every render. */
export function useDockTerminalSelection(handler: Handler, enabled = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return subscribeDockTerminalSelection((selection) => ref.current(selection));
  }, [enabled]);
}
