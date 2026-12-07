import { describe, expect, it } from "vitest";
import {
  LAYOUT_PRESETS,
  applyPreset,
  closePane,
  computeLayout,
  createPane,
  dropTerminal,
  evenSplit,
  findPane,
  matchPreset,
  normalise,
  paneCount,
  paneHolding,
  panesOf,
  parseLayout,
  presetNeeds,
  pruneTerminals,
  resizeDivider,
  setPaneTerminal,
  showTerminal,
  splitPane,
  swapPanes,
  visibleTerminals,
  type LayoutNode,
  type SplitNode,
} from "./dockLayout";

function counter() {
  let n = 0;
  return () => `id${++n}`;
}

function shape(node: LayoutNode): unknown {
  return node.kind === "pane" ? (node.terminalId ?? "_") : { [node.dir]: node.children.map(shape) };
}

function sum(values: number[]) {
  return values.reduce((a, b) => a + b, 0);
}

function one(terminalId: string | null = "a") {
  return createPane(terminalId, () => "p1");
}

describe("splitting", () => {
  it("splits a pane at each edge", () => {
    const ids = counter();
    const root = one("a");
    expect(shape(splitPane(root, "p1", "right", "b", ids))).toEqual({ row: ["a", "b"] });
    expect(shape(splitPane(root, "p1", "left", "b", ids))).toEqual({ row: ["b", "a"] });
    expect(shape(splitPane(root, "p1", "bottom", "b", ids))).toEqual({ column: ["a", "b"] });
    expect(shape(splitPane(root, "p1", "top", "b", ids))).toEqual({ column: ["b", "a"] });
  });

  it("splits the pane's own share when the split already runs that way", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    tree = splitPane(tree, "p1", "right", "c", ids);
    expect(shape(tree)).toEqual({ row: ["a", "c", "b"] });
    const split = tree as SplitNode;
    expect(split.ratios).toEqual([0.25, 0.25, 0.5]);
    expect(sum(split.ratios)).toBeCloseTo(1);
  });

  it("nests when the direction changes", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    tree = splitPane(tree, "p1", "bottom", "c", ids);
    expect(shape(tree)).toEqual({ row: [{ column: ["a", "c"] }, "b"] });
  });

  it("moves a terminal that is already shown, closing its old pane", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    const bPane = paneHolding(tree, "b")!;
    tree = splitPane(tree, "p1", "bottom", "b", ids);
    expect(shape(tree)).toEqual({ column: ["a", "b"] });
    expect(paneCount(tree)).toBe(2);
    expect(findPane(tree, bPane.id)).toBeNull();
  });

  it("ignores splitting a pane with its own terminal or an unknown pane", () => {
    const root = one("a");
    expect(splitPane(root, "p1", "right", "a")).toBe(root);
    expect(splitPane(root, "missing", "right", "b")).toBe(root);
  });

  it("can split with an empty pane", () => {
    const tree = splitPane(one("a"), "p1", "right", null, counter());
    expect(shape(tree)).toEqual({ row: ["a", "_"] });
  });
});

describe("closing and pruning", () => {
  it("closes a pane and hands its space to the neighbours", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    tree = splitPane(tree, "p1", "right", "c", ids);
    const b = paneHolding(tree, "b")!;
    const closed = closePane(tree, b.id, ids) as SplitNode;
    expect(shape(closed)).toEqual({ row: ["a", "c"] });
    expect(closed.ratios[0]).toBeCloseTo(0.5);
    expect(sum(closed.ratios)).toBeCloseTo(1);
  });

  it("collapses a split down to its last child", () => {
    const ids = counter();
    const tree = splitPane(one("a"), "p1", "right", "b", ids);
    const closed = closePane(tree, paneHolding(tree, "b")!.id, ids);
    expect(closed.kind).toBe("pane");
    expect(visibleTerminals(closed)).toEqual(["a"]);
  });

  it("merges a leftover split into its parent when directions match", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    tree = splitPane(tree, paneHolding(tree, "b")!.id, "bottom", "c", ids);
    expect(shape(tree)).toEqual({ row: ["a", { column: ["b", "c"] }] });
    tree = closePane(tree, paneHolding(tree, "b")!.id, ids);
    expect(shape(tree)).toEqual({ row: ["a", "c"] });
  });

  it("closing the last pane leaves one empty pane", () => {
    const closed = closePane(one("a"), "p1", counter());
    expect(closed.kind).toBe("pane");
    expect((closed as { terminalId: string | null }).terminalId).toBeNull();
  });

  it("prunes panes whose terminal vanished", () => {
    const ids = counter();
    let tree = splitPane(one("a"), "p1", "right", "b", ids);
    tree = splitPane(tree, "p1", "bottom", "c", ids);
    const pruned = pruneTerminals(tree, ["a", "b"], ids);
    expect(visibleTerminals(pruned).sort()).toEqual(["a", "b"]);
    expect(paneCount(pruned)).toBe(2);
    expect(pruneTerminals(tree, [], ids).kind).toBe("pane");
  });
});

describe("moving terminals", () => {
  it("swaps a terminal in from another pane", () => {
    const ids = counter();
    const tree = splitPane(one("a"), "p1", "right", "b", ids);
    const swapped = setPaneTerminal(tree, "p1", "b");
    expect(shape(swapped)).toEqual({ row: ["b", "a"] });
  });

  it("replaces a pane's terminal with a hidden one", () => {
    const tree = setPaneTerminal(one("a"), "p1", "z");
    expect(visibleTerminals(tree)).toEqual(["z"]);
  });

  it("swaps two panes", () => {
    const tree = splitPane(one("a"), "p1", "right", "b", counter());
    const [first, second] = panesOf(tree);
    expect(shape(swapPanes(tree, first!.id, second!.id))).toEqual({ row: ["b", "a"] });
  });

  it("dropTerminal: centre replaces, edge splits, and says where it went", () => {
    const ids = counter();
    const tree = splitPane(one("a"), "p1", "right", "b", ids);
    const centre = dropTerminal(tree, "p1", "center", "c", ids);
    expect(shape(centre.tree)).toEqual({ row: ["c", "b"] });
    expect(paneHolding(centre.tree, "c")!.id).toBe(centre.paneId);
    const edge = dropTerminal(tree, "p1", "bottom", "c", ids);
    expect(shape(edge.tree)).toEqual({ row: [{ column: ["a", "c"] }, "b"] });
    expect(paneHolding(edge.tree, "c")!.id).toBe(edge.paneId);
  });

  it("showTerminal focuses a shown terminal and fills the focused pane otherwise", () => {
    const tree = splitPane(one("a"), "p1", "right", "b", counter());
    const bPane = paneHolding(tree, "b")!;
    expect(showTerminal(tree, "p1", "b")).toEqual({ tree, paneId: bPane.id });
    const next = showTerminal(tree, "p1", "z");
    expect(shape(next.tree)).toEqual({ row: ["z", "b"] });
    expect(next.paneId).toBe("p1");
  });
});

describe("resizing", () => {
  const two = () => splitPane(one("a"), "p1", "right", "b", counter()) as SplitNode;

  it("moves a divider and keeps the shares at 1", () => {
    const tree = resizeDivider(two(), two().id, 0, 0.2) as SplitNode;
    expect(tree.ratios[0]).toBeCloseTo(0.7);
    expect(tree.ratios[1]).toBeCloseTo(0.3);
  });

  it("never squeezes a pane below the minimum", () => {
    const split = two();
    const left = resizeDivider(split, split.id, 0, -0.9) as SplitNode;
    expect(left.ratios[0]).toBeCloseTo(0.1);
    const right = resizeDivider(split, split.id, 0, 0.9) as SplitNode;
    expect(right.ratios[1]).toBeCloseTo(0.1);
    expect(sum(right.ratios)).toBeCloseTo(1);
  });

  it("ignores a missing divider", () => {
    const split = two();
    expect(resizeDivider(split, split.id, 5, 0.2)).toEqual(split);
  });

  it("evens a split out", () => {
    const split = two();
    const moved = resizeDivider(split, split.id, 0, 0.3);
    expect((evenSplit(moved, split.id) as SplitNode).ratios).toEqual([0.5, 0.5]);
    expect((evenSplit(moved) as SplitNode).ratios).toEqual([0.5, 0.5]);
  });
});

describe("normalise and parse", () => {
  it("collapses, merges, fixes shares and dedupes terminals", () => {
    const messy: LayoutNode = {
      kind: "split",
      id: "s",
      dir: "row",
      ratios: [0, 1],
      children: [
        { kind: "pane", id: "p", terminalId: "a" },
        {
          kind: "split",
          id: "s2",
          dir: "row",
          ratios: [1, 1],
          children: [
            { kind: "pane", id: "p", terminalId: "a" },
            { kind: "pane", id: "q", terminalId: "b" },
          ],
        },
      ],
    };
    const tidy = normalise(messy, counter()) as SplitNode;
    expect(tidy.children).toHaveLength(3);
    expect(sum(tidy.ratios)).toBeCloseTo(1);
    expect(visibleTerminals(tidy)).toEqual(["a", "b"]);
    const ids = panesOf(tidy).map((pane) => pane.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("parses stored layouts and rejects junk", () => {
    const stored = JSON.parse(JSON.stringify(applyPreset("halves-side", ["a", "b"], counter())));
    expect(shape(parseLayout(stored)!)).toEqual({ row: ["a", "b"] });
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout({ kind: "split", children: [] })).toBeNull();
    expect(parseLayout("nope")).toBeNull();
    const odd = parseLayout({
      kind: "split",
      dir: "sideways",
      ratios: ["x"],
      children: [{ kind: "pane" }, { kind: "pane", terminalId: 4 }],
    })!;
    expect(paneCount(odd)).toBe(2);
    expect((odd as SplitNode).ratios).toEqual([0.5, 0.5]);
  });
});

describe("geometry", () => {
  it("lays panes out as fractions and places dividers between them", () => {
    const tree = applyPreset("big-left", ["a", "b", "c"], counter());
    const { panes, dividers } = computeLayout(tree);
    expect(panes.map((entry) => entry.pane.terminalId)).toEqual(["a", "b", "c"]);
    expect(panes[0]!.rect).toEqual({ x: 0, y: 0, w: 0.6, h: 1 });
    expect(panes[1]!.rect.x).toBeCloseTo(0.6);
    expect(panes[1]!.rect.h).toBeCloseTo(0.5);
    expect(panes[2]!.rect.y).toBeCloseTo(0.5);
    expect(dividers).toHaveLength(2);
    expect(dividers[0]).toMatchObject({ dir: "row", from: 0, length: 1 });
    expect(dividers[0]!.at).toBeCloseTo(0.6);
    expect(dividers[1]).toMatchObject({ dir: "column" });
    expect(dividers[1]!.splitRect.x).toBeCloseTo(0.6);
    const area = sum(panes.map((entry) => entry.rect.w * entry.rect.h));
    expect(area).toBeCloseTo(1);
  });
});

describe("presets", () => {
  const letters = ["a", "b", "c", "d"];
  const expected: Record<string, unknown> = {
    single: "a",
    "halves-side": { row: ["a", "b"] },
    "halves-stack": { column: ["a", "b"] },
    "thirds-columns": { row: ["a", "b", "c"] },
    "thirds-rows": { column: ["a", "b", "c"] },
    "big-left": { row: ["a", { column: ["b", "c"] }] },
    "big-right": { row: [{ column: ["a", "b"] }, "c"] },
    "big-top": { column: ["a", { row: ["b", "c"] }] },
    "big-bottom": { column: [{ row: ["a", "b"] }, "c"] },
    quarters: { column: [{ row: ["a", "b"] }, { row: ["c", "d"] }] },
  };

  it("covers every macOS arrangement", () => {
    expect(LAYOUT_PRESETS.map((preset) => preset.id).sort()).toEqual(Object.keys(expected).sort());
  });

  for (const preset of LAYOUT_PRESETS) {
    it(`${preset.id} arranges terminals in reading order and matches itself`, () => {
      const tree = applyPreset(preset.id, letters, counter());
      expect(shape(tree)).toEqual(expected[preset.id]);
      expect(paneCount(tree)).toBe(preset.panes);
      expect(matchPreset(tree)).toBe(preset.id);
      const { panes } = computeLayout(tree);
      expect(sum(panes.map((entry) => entry.rect.w * entry.rect.h))).toBeCloseTo(1);
    });
  }

  it("still matches after the panes are resized", () => {
    const tree = applyPreset("halves-side", ["a", "b"], counter()) as SplitNode;
    expect(matchPreset(resizeDivider(tree, tree.id, 0, 0.2))).toBe("halves-side");
  });

  it("a hand-made arrangement is custom", () => {
    let tree = splitPane(one("a"), "p1", "right", "b", counter());
    tree = splitPane(tree, paneHolding(tree, "b")!.id, "right", "c", counter());
    tree = splitPane(tree, "p1", "bottom", "d", counter());
    expect(matchPreset(tree)).toBeNull();
  });

  it("says how many terminals a preset needs", () => {
    expect(presetNeeds("quarters", 3)).toEqual({ enabled: false, needed: 4 });
    expect(presetNeeds("quarters", 4).enabled).toBe(true);
    expect(presetNeeds("single", 0).enabled).toBe(false);
  });

  it("leaves extra panes empty when terminals run short", () => {
    const tree = applyPreset("thirds-columns", ["a"], counter());
    expect(shape(tree)).toEqual({ row: ["a", "_", "_"] });
  });
});
