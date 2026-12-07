import { describe, expect, it } from "vitest";
import { findDockUrls, shortDockUrl } from "./dockUrls";

describe("findDockUrls", () => {
  it("finds the addresses a server announced, newest first", () => {
    expect(
      findDockUrls("  ➜  Local:   http://localhost:5173/\n[api] listening on http://0.0.0.0:4000"),
    ).toEqual(["http://localhost:4000", "http://localhost:5173"]);
  });
  it("skips routes once a real address is known and ignores non-local hosts", () => {
    expect(
      findDockUrls("listening on http://localhost:4000\nGET http://localhost:4000/users/1 200"),
    ).toEqual(["http://localhost:4000"]);
    expect(findDockUrls("see https://example.com/docs")).toEqual([]);
  });
  it("shortens for display", () => {
    expect(shortDockUrl("http://localhost:5173/")).toBe("localhost:5173");
  });
});
