import { readPromptLinkTarget, type PromptLinkTarget } from "@tabs/shared/promptLinks";

const pending: PromptLinkTarget[] = [];
const listeners = new Set<() => void>();

function publish(target: PromptLinkTarget) {
  pending.push(target);
  for (const listener of listeners) listener();
}

export function enqueuePromptLink(url: string): boolean {
  const target = readPromptLinkTarget(url);
  if (target === null) return false;
  publish(target);
  return true;
}

export function subscribeToPromptLinks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const readPendingPromptLink = () => pending[0] ?? null;
export function finishPromptLink(target: PromptLinkTarget) {
  if (readPendingPromptLink() !== target) return;
  pending.shift();
  for (const listener of listeners) listener();
}

interface DesktopPromptLinks {
  readonly takePendingPromptLinks?: () => Promise<string[]>;
  readonly onPromptLinksPending?: (listener: () => void) => () => void;
}

export function listenForDesktopPromptLinks(bridge: DesktopPromptLinks): () => void {
  let draining = false;
  let notified = false;
  let stopped = false;
  async function drain() {
    if (draining || stopped) return;
    draining = true;
    try {
      while (notified) {
        if (stopped) break;
        notified = false;
        try {
          const urls = await bridge.takePendingPromptLinks?.();
          // IPC may already have removed this batch when the component unmounts.
          for (const url of urls ?? []) enqueuePromptLink(url);
        } catch {
          // An older or restarting desktop may not answer. A later notification can retry.
        }
      }
    } finally {
      draining = false;
    }
  }
  function onPending() {
    notified = true;
    void drain();
  }
  const unsubscribe = bridge.onPromptLinksPending?.(onPending);
  onPending();
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}
