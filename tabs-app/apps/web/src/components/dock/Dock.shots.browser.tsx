import "../../index.css";
import { describe, expect, it } from "vitest";
import { shootDock } from "./dockTestHarness";

/**
 * Dock, rendered with the realistic fixture in dark and light at a large and a small window, must
 * keep all of its content inside Dock and its boxes. Screenshots land in
 * `__screenshots__/dock-designs/` (git-ignored) for review.
 */
describe("Dock at production sizes", () => {
  it("fits without overflow", { timeout: 120_000 }, async () => {
    const findings = await shootDock("__screenshots__/dock-designs", ["busy", "empty", "shell"]);
    const failures = Object.entries(findings).filter(([, list]) => list.length > 0);
    expect(failures, JSON.stringify(Object.fromEntries(failures), null, 2)).toEqual([]);
  });
});
