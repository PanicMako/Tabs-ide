import { describe, expect, it, vi } from "vitest";
import { createDesktopPromptLinks } from "./desktopPromptLinks";

describe("desktop prompt links", () => {
  it("queues links arriving before the renderer and drains them in order", () => {
    const notify = vi.fn();
    const links = createDesktopPromptLinks(notify);
    expect(links.receive("tabs://new?prompt=first")).toBe(true);
    expect(links.receive("tabs://threads/owner/thread?prompt=second")).toBe(true);
    expect(links.receive("tabs://new?prompt=first")).toBe(true);
    expect(notify).toHaveBeenCalled();
    expect(links.take()).toEqual([
      "tabs://new?prompt=first",
      "tabs://threads/owner/thread?prompt=second",
    ]);
    expect(links.take()).toEqual([]);
  });

  it("keeps Code OSS callbacks available and swallows malformed reserved links", () => {
    const notify = vi.fn();
    const links = createDesktopPromptLinks(notify);
    expect(links.receive("tabs://extension.publisher/callback?code=abc")).toBe(false);
    expect(links.receive("tabs://new/elsewhere?prompt=hi")).toBe(true);
    expect(links.receive("tabs://threads/owner/thread")).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(links.take()).toEqual([]);
  });
});
