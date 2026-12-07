import { net, protocol } from "electron";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";

export const BROWSER_CAPTURE_PREVIEW_SCHEME = "tabs-capture-preview";
const previewLifetimeMs = 30 * 60_000;
const mediaTypes: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
};

export class BrowserCapturePreviews {
  private readonly tickets = new Map<string, { key: string; expiresAt: number }>();

  constructor(private readonly resolvePath: (key: string) => Promise<string>) {}

  async createUrl(key: string): Promise<string> {
    await this.resolvePath(key);
    const now = Date.now();
    for (const [token, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(token);
    }
    while (this.tickets.size >= 128) {
      const oldest = this.tickets.keys().next();
      if (oldest.done) break;
      this.tickets.delete(oldest.value);
    }
    const token = randomUUID();
    this.tickets.set(token, { key, expiresAt: now + previewLifetimeMs });
    return `${BROWSER_CAPTURE_PREVIEW_SCHEME}://media/${token}`;
  }

  register(): void {
    protocol.handle(BROWSER_CAPTURE_PREVIEW_SCHEME, async (request) => {
      const url = new URL(request.url);
      const ticket = this.tickets.get(url.pathname.slice(1));
      if (url.hostname !== "media" || !ticket || ticket.expiresAt <= Date.now()) {
        return new Response(null, { status: 404 });
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405 });
      }
      try {
        const path = await this.resolvePath(ticket.key);
        const mediaType = mediaTypes[extname(path)];
        if (!mediaType) return new Response(null, { status: 404 });
        const range = request.headers.get("range");
        const file = await net.fetch(pathToFileURL(path).href, {
          method: request.method,
          ...(range ? { headers: { Range: range } } : {}),
        });
        const headers = new Headers(file.headers);
        headers.set("Content-Type", mediaType);
        headers.set("Cache-Control", "no-store");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(file.body, { status: file.status, headers });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
  }
}
