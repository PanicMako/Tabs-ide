import { describe, expect, it, vi } from "vitest";
import {
  createDesktopBrowserLinks,
  readDesktopHtmlPath,
  readDesktopWebUrl,
} from "./desktopBrowserLinks";

describe("desktop Browser links", () => {
  it("keeps web URLs and Finder documents in their original queue order", () => {
    const notify = vi.fn();
    const links = createDesktopBrowserLinks(notify);
    expect(links.receiveHtml("/Users/me/Local site/Home.HTML")).toBe(true);
    expect(links.receiveWeb("https://example.com/issues/2?open=1#step")).toBe(true);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(links.take()).toEqual([
      { kind: "html", filePath: "/Users/me/Local site/Home.HTML" },
      { kind: "web", url: "https://example.com/issues/2?open=1#step" },
    ]);
    expect(links.take()).toEqual([]);
  });

  it("rejects privileged schemes, URLs with credentials, and non-HTML files", () => {
    for (const value of [
      "file:///Users/me/site.html",
      "javascript:alert(1)",
      "tabs://app/index.html",
      "https://me:secret@example.com/",
    ])
      expect(readDesktopWebUrl(value)).toBeNull();
    for (const value of [
      "site.html",
      "//host/report.html",
      "/Users/me/report.html.txt",
      "/Users/me/document\0.html",
    ])
      expect(readDesktopHtmlPath(value)).toBeNull();
  });
});
