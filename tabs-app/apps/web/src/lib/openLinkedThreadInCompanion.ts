import type { LinkedCompanionTarget } from "~/stores/companionSurfaceStore";

let host: ((target: LinkedCompanionTarget) => void) | null = null;
const listeners = new Set<() => void>();

export const hasLinkedCompanionHost = () => host !== null;

export function subscribeToLinkedCompanionHost(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerLinkedCompanionHost(open: (target: LinkedCompanionTarget) => void) {
  host = open;
  for (const listener of listeners) listener();
  return () => {
    if (host !== open) return;
    host = null;
    for (const listener of listeners) listener();
  };
}

export function openLinkedThreadInCompanion(target: LinkedCompanionTarget): boolean {
  if (!host) return false;
  host(target);
  return true;
}
