import { describe, expect, it, vi } from "vitest";
import {
  DOCK_TERMINAL_SELECTION_ACTION,
  publishDockTerminalSelection,
  subscribeDockTerminalSelection,
} from "./dockTerminalSelection";

const selection = { terminalId: "api", text: "boom", lineStart: 3, lineEnd: 3 };

describe("dock terminal selection bus", () => {
  it("reports whether anyone was listening", () => {
    expect(publishDockTerminalSelection(selection)).toBe(false);
  });

  it("delivers to the latest subscriber only, and falls back when it leaves", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = subscribeDockTerminalSelection(first);
    const offSecond = subscribeDockTerminalSelection(second);
    expect(publishDockTerminalSelection(selection)).toBe(true);
    expect(second).toHaveBeenCalledWith(selection);
    expect(first).not.toHaveBeenCalled();
    offSecond();
    publishDockTerminalSelection(selection);
    expect(first).toHaveBeenCalledTimes(1);
    offFirst();
    offFirst();
    expect(publishDockTerminalSelection(selection)).toBe(false);
  });

  it("labels the terminal menu item as a clip, and skips the review dialog", () => {
    expect(DOCK_TERMINAL_SELECTION_ACTION.label).toBe("Add to clips");
    expect(DOCK_TERMINAL_SELECTION_ACTION.skipReview).toBe(true);
  });
});
