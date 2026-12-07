import type { DesktopSshPasswordPromptRequest } from "@tabs/contracts";
import { useCallback, useEffect, useState } from "react";

import { toastManager } from "~/components/ui/toast";

/**
 * The desktop's SSH password requests, one queue for the whole page. Connecting a saved machine
 * and adding a new one both end up here, so a single dialog answers them.
 */
export function useSshPasswordPrompt() {
  const [prompts, setPrompts] = useState<readonly DesktopSshPasswordPromptRequest[]>([]);

  useEffect(() => {
    const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
    if (!bridge) return;
    return bridge.onSshPasswordPrompt((request) =>
      setPrompts((current) =>
        current.some((entry) => entry.requestId === request.requestId)
          ? current
          : [...current, request],
      ),
    );
  }, []);

  const prompt = prompts[0] ?? null;
  const answer = useCallback(
    (password: string | null) => {
      const bridge = window.desktopBridge;
      if (!bridge || !prompt) return;
      const requestId = prompt.requestId;
      setPrompts((current) => current.filter((entry) => entry.requestId !== requestId));
      void bridge.resolveSshPasswordPrompt(requestId, password).then(
        (resolved) => {
          if (resolved) return;
          toastManager.add({
            type: "error",
            title: "SSH password request expired",
            description: "Try connecting to the machine again.",
          });
        },
        (error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Could not answer SSH password request",
            description: error instanceof Error ? error.message : String(error),
          }),
      );
    },
    [prompt],
  );
  return { prompt, answer };
}
