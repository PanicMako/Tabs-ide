import {
  PROMPT_LINK_SCHEME,
  promptLinkDeepLink,
  readPromptLinkTarget,
} from "@tabs/shared/promptLinks";

export const PROMPT_LINKS_PENDING_CHANNEL = "desktop:prompt-links:pending";
export const TAKE_PENDING_PROMPT_LINKS_CHANNEL = "desktop:prompt-links:take";

const MAX_PENDING_LINKS = 16;

export function createDesktopPromptLinks(notify: () => void) {
  const pending: string[] = [];
  return {
    receive(rawUrl: string): boolean {
      const url = URL.parse(rawUrl);
      if (
        url?.protocol !== `${PROMPT_LINK_SCHEME}:` ||
        (url.hostname !== "new" && url.hostname !== "threads")
      ) {
        return false;
      }
      const target = readPromptLinkTarget(rawUrl);
      if (target) {
        const link = promptLinkDeepLink(target);
        if (!pending.includes(link)) {
          if (pending.length >= MAX_PENDING_LINKS) pending.shift();
          pending.push(link);
        }
        notify();
      }
      return true;
    },
    take(): string[] {
      return pending.splice(0);
    },
  };
}
