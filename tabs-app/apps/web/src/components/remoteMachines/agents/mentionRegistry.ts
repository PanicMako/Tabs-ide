import type { Project } from "~/types";
import { isMachineMentionPrefix } from "./routing";

/** What a trailing `@machine` at send time resolves to, as the composer picker would apply it. */
export interface SendMentionRoute {
  /** The message without the `@machine` word. */
  readonly text: string;
  /** The project to continue on, or null when that machine cannot take this conversation. */
  readonly target: Project | null;
  /** Why it cannot, shown to the person; set exactly when `target` is null. */
  readonly warning: { readonly title: string; readonly description: string } | null;
}

interface Registration {
  readonly names: readonly string[];
  readonly resolve: (prompt: string) => SendMentionRoute | null;
}

// The composer picker publishes the machine names it can route to while it is usable, so the
// composer can keep `@stu` out of the file menu and resolve a trailing `@studio` when sending.
let active: Registration | null = null;

export function registerMachineMentions(registration: Registration): () => void {
  active = registration;
  return () => {
    if (active === registration) active = null;
  };
}

/** True for an `@query` that starts a machine name or `@auto`, so no file menu should open. */
export function claimsMachineMention(query: string): boolean {
  return active !== null && isMachineMentionPrefix(query, active.names);
}

/** Resolves a trailing `@machine` / `@auto` in a message about to be sent, or null. */
export function resolveMentionAtSend(prompt: string): SendMentionRoute | null {
  return active?.resolve(prompt) ?? null;
}
