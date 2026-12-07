import { describe, expect, it } from "vitest";
import { buildRows, cleanLine, edgeScrollSpeed, rangeLabel, rowsFromLines } from "./clipsData";

describe("clips data", () => {
  it("cleans colour codes and progress redraws", () => {
    expect(cleanLine("\u001b[31mred\u001b[0m  ")).toBe("red");
    expect(cleanLine("10%\r50%\r100% done")).toBe("100% done");
  });

  it("groups an error with its stack", () => {
    const rows = buildRows(
      ["ok", "TypeError: boom", "    at a (x.ts:1:1)", "    at b (x.ts:2:2)", "done"].join("\n"),
    );
    expect(rows[1]!.blockEnd).toBe(4);
    expect(rows[2]!.block).toBe("error");
    expect(rows[4]!.block).toBeNull();
  });

  it("numbers lines that came from a terminal selection", () => {
    const rows = rowsFromLines(["a", "Error: b"], 10);
    expect(rows.map((row) => row.n)).toEqual([10, 11]);
    expect(rows[1]!.sev).toBe("error");
    expect(rangeLabel(10, 10)).toBe("line 10");
    expect(rangeLabel(10, 12)).toBe("lines 10–12");
  });

  it("scrolls faster the further past the edge the pointer is, and not at all in the middle", () => {
    expect(edgeScrollSpeed(200, 100, 300)).toBe(0);
    expect(edgeScrollSpeed(90, 100, 300)).toBeLessThan(0);
    expect(edgeScrollSpeed(400, 100, 300)).toBeGreaterThan(0);
    expect(edgeScrollSpeed(500, 100, 300)).toBeGreaterThanOrEqual(edgeScrollSpeed(290, 100, 300));
    expect(Math.abs(edgeScrollSpeed(9999, 100, 300))).toBeLessThanOrEqual(22);
  });
});
