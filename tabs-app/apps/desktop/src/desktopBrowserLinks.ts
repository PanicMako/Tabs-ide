import type { DesktopBrowserLink } from "@tabs/contracts";

export const DESKTOP_BROWSER_LINKS_PENDING_CHANNEL = "desktop:browser-links:pending";
export const TAKE_PENDING_BROWSER_LINKS_CHANNEL = "desktop:browser-links:take";

const MAX_PENDING_LINKS = 16;

export function readDesktopWebUrl(value: string): string | null {
  if (value.length > 80_000) return null;
  const url = URL.parse(value);
  return url &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username &&
    !url.password
    ? url.href
    : null;
}

export function readDesktopHtmlPath(value: string): string | null {
  return value.length <= 1024 &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\0") &&
    /\.(?:html?|xhtml)$/i.test(value)
    ? value
    : null;
}

export function createDesktopBrowserLinks(notify: () => void) {
  const pending: DesktopBrowserLink[] = [];
  function add(link: DesktopBrowserLink) {
    if (pending.length >= MAX_PENDING_LINKS) pending.shift();
    pending.push(link);
    notify();
  }
  return {
    receiveWeb(value: string): boolean {
      const url = readDesktopWebUrl(value);
      if (url === null) return false;
      add({ kind: "web", url });
      return true;
    },
    receiveHtml(value: string): boolean {
      const filePath = readDesktopHtmlPath(value);
      if (filePath === null) return false;
      add({ kind: "html", filePath });
      return true;
    },
    take(): DesktopBrowserLink[] {
      return pending.splice(0);
    },
  };
}
