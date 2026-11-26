import type {
  EnvironmentApi,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
  ThreadId,
} from "@tabs/contracts";
import { latestExecutedRun } from "@tabs/shared/orchestrationV2ThreadError";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";

const dismissedByThread = new Map<string, OrchestrationV2Run["id"]>();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function usePromptSuggestion(input: {
  readonly api: EnvironmentApi | null;
  readonly threadId: ThreadId | null;
  readonly projectionKey: string;
  readonly enabled: boolean;
  readonly runs: ReadonlyArray<OrchestrationV2Run> | undefined;
}) {
  const { api, threadId, projectionKey, enabled, runs } = input;
  const hasFinePointer = useMediaQuery("(any-pointer: fine)");
  const canSubscribe = enabled && hasFinePointer && threadId !== null;
  const [received, setReceived] = useState<{
    readonly key: string;
    readonly suggestion: OrchestrationV2PromptSuggestion | null;
  } | null>(null);
  useEffect(() => {
    setReceived(null);
    if (!canSubscribe || threadId === null) return;
    let active = true;
    const unsubscribe = api?.orchestration.subscribePromptSuggestion?.(
      { threadId },
      ({ suggestion }) => {
        if (active) setReceived({ key: projectionKey, suggestion });
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [api, canSubscribe, projectionKey, threadId]);

  const dismissedRun = useSyncExternalStore(
    subscribeDismissed,
    () => dismissedByThread.get(projectionKey),
    () => undefined,
  );
  const suggestion = received?.key === projectionKey ? received.suggestion : null;
  const latestRun = suggestion && runs ? latestExecutedRun(runs) : null;
  const offered =
    canSubscribe &&
    suggestion &&
    latestRun?.id === suggestion.runId &&
    latestRun.status === "completed" &&
    suggestion.runId !== dismissedRun
      ? suggestion
      : null;

  return {
    text: offered?.text ?? null,
    dismiss: () => {
      if (!offered) return;
      dismissedByThread.delete(projectionKey);
      dismissedByThread.set(projectionKey, offered.runId);
      if (dismissedByThread.size > 100) {
        const oldest = dismissedByThread.keys().next();
        if (!oldest.done) dismissedByThread.delete(oldest.value);
      }
      for (const listener of listeners) listener();
    },
  };
}
