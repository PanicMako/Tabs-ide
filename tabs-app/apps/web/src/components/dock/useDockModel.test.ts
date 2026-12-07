import { describe, expect, it } from "vitest";
import {
  diffDockStatuses,
  dockLabelFor,
  dockTerminalDisplayLabel,
  filterDockLines,
  formatDockAgo,
  formatDockDuration,
  reconcileDockTerminalNumbers,
  tailDockLines,
} from "./useDockModel";

const snap = (
  status: Parameters<typeof diffDockStatuses>[1][string]["status"],
  exitCode: number | null = null,
) => ({
  status,
  label: "Frontend",
  exitCode,
});

describe("diffDockStatuses", () => {
  it("records starts, clean finishes and failures", () => {
    expect(diffDockStatuses({ fe: snap("ready") }, { fe: snap("running") }, 1)).toEqual([
      { itemId: "fe", label: "Frontend", at: 1, kind: "started" },
    ]);
    expect(diffDockStatuses({ fe: snap("running") }, { fe: snap("done", 0) }, 2)).toEqual([
      { itemId: "fe", label: "Frontend", at: 2, kind: "finished", exitCode: 0 },
    ]);
    expect(diffDockStatuses({ fe: snap("running") }, { fe: snap("error", 1) }, 3)).toEqual([
      { itemId: "fe", label: "Frontend", at: 3, kind: "failed", exitCode: 1 },
    ]);
  });

  it("records a stop when a live item goes idle or disappears", () => {
    expect(diffDockStatuses({ fe: snap("running") }, { fe: snap("ready") }, 4)[0]?.kind).toBe(
      "stopped",
    );
    expect(diffDockStatuses({ t1: snap("shell") }, {}, 5)[0]?.kind).toBe("stopped");
  });

  it("ignores unchanged items and idle-to-idle moves", () => {
    expect(diffDockStatuses({ fe: snap("running") }, { fe: snap("running") }, 6)).toEqual([]);
    expect(diffDockStatuses({ fe: snap("ready") }, { fe: snap("stopped") }, 7)).toEqual([]);
  });

  it("treats a newly opened shell as opened", () => {
    expect(diffDockStatuses({}, { t1: snap("shell") }, 8)[0]?.kind).toBe("opened");
  });
});

describe("Dock text helpers", () => {
  it("tails non-blank lines", () => {
    expect(tailDockLines("a\n\nb\nc\n\n", 2)).toEqual(["b", "c"]);
    expect(tailDockLines(undefined, 3)).toEqual([]);
  });
  it("filters by text and errors", () => {
    const text = "ready\nError: boom\nlistening";
    expect(filterDockLines(text, "listen", false)).toEqual(["listening"]);
    expect(filterDockLines(text, "", true)).toEqual(["Error: boom"]);
  });
  it("labels commands and formats time", () => {
    expect(dockLabelFor("npm run dev")).toBe("dev");
    expect(dockLabelFor("cargo test --all")).toBe("cargo test");
    expect(formatDockAgo(0, 5_000)).toBe("just now");
    expect(formatDockAgo(0, 120_000)).toBe("2m ago");
    expect(formatDockDuration(64_000)).toBe("1m 04s");
  });
});

describe("Dock terminal names", () => {
  const first = "terminal-970820c2-94df-4494-91bb-0d4dc6d8be7f";
  const second = "terminal-7acdbbc8-a82d-4f59-b6ab-f81a5b880fc5";
  const third = "terminal-6c73a3de-98b1-47d0-85b9-1662307b2176";

  it("turns raw host IDs into short labels and preserves descriptive labels", () => {
    expect(dockTerminalDisplayLabel(first, first, 1)).toBe("Terminal 1");
    expect(dockTerminalDisplayLabel(second, undefined, 2)).toBe("Terminal 2");
    expect(dockTerminalDisplayLabel("default", "default", 1)).toBe("Terminal 1");
    expect(dockTerminalDisplayLabel(first, "  pnpm  ", 1)).toBe("pnpm");
    expect(dockTerminalDisplayLabel("shell", "zsh", 2)).toBe("zsh");
    expect(dockTerminalDisplayLabel("term-4", undefined, undefined)).toBe("Terminal 4");
  });

  it("keeps existing numbers when another terminal opens, moves or closes", () => {
    const opened = reconcileDockTerminalNumbers([first], undefined, []);
    expect(opened).toEqual({ [first]: 1 });
    const openedAgain = reconcileDockTerminalNumbers([first, second], opened, []);
    expect(openedAgain).toEqual({ [first]: 1, [second]: 2 });
    expect(reconcileDockTerminalNumbers([second, first], openedAgain, [])).toBe(openedAgain);

    const afterClose = reconcileDockTerminalNumbers([second], openedAgain, []);
    expect(afterClose).toEqual({ [second]: 2 });
    expect(reconcileDockTerminalNumbers([second, third], afterClose, [])).toEqual({
      [second]: 2,
      [third]: 1,
    });
    expect(reconcileDockTerminalNumbers([], afterClose, [])).toBeUndefined();
  });

  it("skips numeric preset and legacy labels and repairs stale or duplicate numbers", () => {
    expect(
      reconcileDockTerminalNumbers(
        [first, second, third],
        { [first]: -1, [second]: 3, [third]: 3, obsolete: 8 },
        ["Terminal 1", "Terminal 2"],
      ),
    ).toEqual({ [first]: 4, [second]: 3, [third]: 5 });
  });
});
