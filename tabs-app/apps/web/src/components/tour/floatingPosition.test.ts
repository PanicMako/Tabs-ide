import { describe, expect, it } from "vitest";
import { placeBox, positionForOffset } from "./floatingPosition";

const view = { width: 1200, height: 800 };
const box = { width: 180, height: 36 };

describe("checklist floating position", () => {
  it("defaults to the bottom-right corner with a 12px margin", () => {
    expect(placeBox({ x: 1, y: 1 }, box, view)).toEqual({
      left: 1200 - 180 - 12,
      top: 800 - 36 - 12,
    });
  });

  it("round-trips a dragged spot", () => {
    const position = positionForOffset({ left: 400, top: 200 }, box, view);
    expect(placeBox(position, box, view)).toEqual({ left: 400, top: 200 });
  });

  it("keeps a drag past the edge inside the window", () => {
    expect(placeBox(positionForOffset({ left: -500, top: 5000 }, box, view), box, view)).toEqual({
      left: 12,
      top: 800 - 36 - 12,
    });
  });

  it("keeps the same relative spot when the window shrinks", () => {
    const position = positionForOffset({ left: 1008, top: 12 }, box, view);
    expect(placeBox(position, box, { width: 600, height: 400 })).toEqual({
      left: 600 - 180 - 12,
      top: 12,
    });
  });
});
