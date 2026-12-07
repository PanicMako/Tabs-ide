import { describe, expect, it } from "vitest";
import { readTourChecklistEvent, readTourChecklistState } from "./tourChecklistOverlay";

const bounds = { x: 10, y: 20, width: 300, height: 400 };

describe("tour checklist overlay input", () => {
  it("accepts a position-only update and a full update", () => {
    expect(readTourChecklistState({ bounds })).toEqual({ bounds });
    const full = {
      bounds,
      html: "<section></section>",
      rootAttributes: { class: "dark" },
      head: { key: "k", stylesheets: ["tabs://app/a.css"], styles: ["body{}"] },
    };
    expect(readTourChecklistState(full)).toEqual(full);
  });

  it("rejects malformed state", () => {
    expect(readTourChecklistState(null)).toBeNull();
    expect(readTourChecklistState({ bounds: { ...bounds, width: 0 } })).toBeNull();
    expect(readTourChecklistState({ bounds: { ...bounds, x: Number.NaN } })).toBeNull();
    expect(readTourChecklistState({ bounds, html: 42 })).toBeNull();
    expect(readTourChecklistState({ bounds, rootAttributes: { class: 1 } })).toBeNull();
    expect(
      readTourChecklistState({ bounds, head: { key: "k", stylesheets: [1], styles: [] } }),
    ).toBeNull();
  });

  it("only forwards known overlay events", () => {
    expect(readTourChecklistEvent({ type: "click", ref: 3 })).toEqual({ type: "click", ref: 3 });
    expect(readTourChecklistEvent({ type: "click", ref: -1 })).toBeNull();
    expect(readTourChecklistEvent({ type: "key", key: "Escape" })).toEqual({
      type: "key",
      key: "Escape",
    });
    expect(readTourChecklistEvent({ type: "drag", phase: "end", dx: 4, dy: -2 })).toEqual({
      type: "drag",
      phase: "end",
      dx: 4,
      dy: -2,
    });
    expect(readTourChecklistEvent({ type: "drag", phase: "start", dx: 0, dy: 0 })).toBeNull();
    expect(readTourChecklistEvent({ type: "navigate", url: "x" })).toBeNull();
  });
});
