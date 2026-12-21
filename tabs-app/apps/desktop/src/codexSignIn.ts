import { receiveCodexAuthCallback } from "@tabs/shared/codexAuthCallback";
import { codexAuthorizationRequest } from "@tabs/shared/codexAuthHandoff";
import type { WebContents } from "electron";

// One receiving window per attempt. Do not store the authorization URL, which may
// include a previously issued ID token when an account is being reconnected.
const receivers = new WeakMap<WebContents, Map<string, AbortController>>();

function requestState(url: unknown) {
  if (typeof url === "string" && url.length <= 16384) {
    try {
      return codexAuthorizationRequest(url).state;
    } catch {
      /* Return one safe IPC error. */
    }
  }
  throw new Error("Invalid ChatGPT sign-in request.");
}

export function cancelCodexSignIn(sender: WebContents, url: unknown) {
  receivers.get(sender)?.get(requestState(url))?.abort();
}

export async function receiveCodexSignIn(
  sender: WebContents,
  url: unknown,
  open: (url: string) => Promise<void>,
) {
  const state = requestState(url);
  const active = receivers.get(sender) ?? new Map<string, AbortController>();
  if (active.has(state)) throw new Error("This sign-in is already open.");
  const controller = new AbortController();
  const abort = () => controller.abort();
  active.set(state, controller);
  receivers.set(sender, active);
  sender.once("destroyed", abort);
  sender.once("render-process-gone", abort);
  sender.once("will-navigate", abort);
  try {
    return await receiveCodexAuthCallback(
      String(url),
      async (target) => {
        if (sender.isDestroyed() || controller.signal.aborted) return false;
        await open(target);
        return true;
      },
      undefined,
      controller.signal,
    );
  } catch {
    throw new Error("Could not receive ChatGPT sign-in. Try again or paste the redirect URL.");
  } finally {
    active.delete(state);
    sender.removeListener("destroyed", abort);
    sender.removeListener("render-process-gone", abort);
    sender.removeListener("will-navigate", abort);
  }
}
