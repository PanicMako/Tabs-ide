import { describe, expect, it } from "vitest";

import {
  LEADING_ORDER_TIER,
  activeOrderKeyAt,
  activeThreadSortKey,
  pinOrderKeyBetween,
  planActiveMove,
  planActiveReorder,
  planActiveTierReorder,
  planPinnedMove,
  planPinnedReorder,
  sortActiveThreadsByOrderKey,
  sortPinnedThreads,
} from "./pinnedThreadOrder";

describe("pinned thread ordering", () => {
  it("creates keys before, between, and after existing keys", () => {
    const middle = pinOrderKeyBetween(null, null)!;
    expect(pinOrderKeyBetween(null, middle)! < middle).toBe(true);
    expect(pinOrderKeyBetween(middle, null)! > middle).toBe(true);
    const close = pinOrderKeyBetween("g", "h")!;
    expect(close > "g" && close < "h").toBe(true);
  });

  it("sorts keyed threads before legacy keyless pins", () => {
    const sorted = sortPinnedThreads([
      { id: "legacy", createdAt: "2026-01-03T00:00:00.000Z", pinOrderKey: null },
      { id: "second", createdAt: "2026-01-01T00:00:00.000Z", pinOrderKey: "t" },
      { id: "first", createdAt: "2026-01-02T00:00:00.000Z", pinOrderKey: "g" },
    ]);
    expect(sorted.map((thread) => thread.id)).toEqual(["first", "second", "legacy"]);
  });

  it("plans one-key neighbor moves and rejects moves past an edge", () => {
    const ids = ["first", "second", "third"];
    const keys = new Map<string, string | null>([
      ["first", "g"],
      ["second", "m"],
      ["third", "t"],
    ]);
    const move = planPinnedMove({
      orderedIds: ids,
      keysById: keys,
      movedId: "second",
      direction: "up",
    });
    expect(move).toHaveLength(1);
    expect(move![0]!.orderKey < "g").toBe(true);
    expect(
      planPinnedMove({ orderedIds: ids, keysById: keys, movedId: "first", direction: "up" }),
    ).toBeNull();
  });

  it("plans a dragged thread between its displayed neighbors", () => {
    const move = planPinnedReorder({
      orderedIds: ["third", "first", "second"],
      keysById: new Map([
        ["first", "g"],
        ["second", "m"],
        ["third", "t"],
      ]),
      movedId: "third",
    });
    expect(move).toHaveLength(1);
    expect(move[0]!.orderKey < "g").toBe(true);
  });
});

describe("active thread ordering", () => {
  it("generates descending leading-tier keys ahead of plain keys", () => {
    const older = activeOrderKeyAt(Date.parse("2026-03-09T10:00:00.000Z"));
    const newer = activeOrderKeyAt(Date.parse("2026-03-09T12:00:00.000Z"));
    expect(newer.startsWith(LEADING_ORDER_TIER)).toBe(true);
    expect(older.startsWith(LEADING_ORDER_TIER)).toBe(true);
    expect(newer.endsWith("a")).toBe(false);
    expect(newer < older).toBe(true);
    expect(older < "b").toBe(true);
    const between = pinOrderKeyBetween(newer, older)!;
    expect(between > newer && between < older).toBe(true);
    const afterLeading = pinOrderKeyBetween(older, "b")!;
    expect(afterLeading > older && afterLeading < "b").toBe(true);
  });

  it("keeps new and reopened threads ahead of arranged threads", () => {
    const sorted = sortActiveThreadsByOrderKey([
      {
        id: "arranged-first",
        createdAt: "2026-03-09T09:00:00.000Z",
        activeOrderKey: "f",
      },
      {
        id: "new",
        createdAt: "2026-03-09T11:00:00.000Z",
        activeOrderKey: null,
      },
      {
        id: "arranged-last",
        createdAt: "2026-03-09T12:00:00.000Z",
        unsettledAt: "2026-03-09T13:00:00.000Z",
        activeOrderKey: "t",
      },
      {
        id: "reopened",
        createdAt: "2026-03-01T09:00:00.000Z",
        unsettledAt: "2026-03-09T12:00:00.000Z",
      },
    ]);
    expect(sorted.map((thread) => thread.id)).toEqual([
      "reopened",
      "new",
      "arranged-first",
      "arranged-last",
    ]);
  });

  it("places an unarranged thread between unarranged neighbors in one write", () => {
    const newer = { id: "newer", createdAt: "2026-03-09T12:00:00.000Z" };
    const older = { id: "older", createdAt: "2026-03-09T10:00:00.000Z" };
    const moved = { id: "moved", createdAt: "2026-03-09T09:00:00.000Z" };
    const move = planActiveReorder({
      orderedIds: ["newer", "moved", "older"],
      keysById: new Map([
        [newer.id, activeThreadSortKey(newer)],
        [older.id, activeThreadSortKey(older)],
        [moved.id, activeThreadSortKey(moved)],
      ]),
      movedId: moved.id,
    });
    expect(move).toHaveLength(1);
    expect(move[0]!.id).toBe(moved.id);
    expect(move[0]!.orderKey > activeThreadSortKey(newer)).toBe(true);
    expect(move[0]!.orderKey < activeThreadSortKey(older)).toBe(true);
  });

  it("leaves space above top-moved threads and avoids reserved keys", () => {
    const topKey = activeOrderKeyAt(Date.parse("2026-03-10T00:00:00.000Z"));
    const move = planActiveReorder({
      orderedIds: ["b", "a"],
      keysById: new Map([
        ["a", "f"],
        ["b", "t"],
        ["reserved", pinOrderKeyBetween(topKey, "f")!],
      ]),
      movedId: "b",
      topKey,
    });
    expect(move).toHaveLength(1);
    expect(move[0]!.orderKey > topKey).toBe(true);
    expect(move[0]!.orderKey < "f").toBe(true);
    expect(move[0]!.orderKey).not.toBe(pinOrderKeyBetween(topKey, "f"));
  });

  it("falls back to spread keys when unarranged timestamps collide and plans edge moves", () => {
    const ts = "2026-03-09T12:00:00.000Z";
    const a = { id: "a", createdAt: ts };
    const b = { id: "b", createdAt: ts };
    const c = { id: "c", createdAt: ts };
    const edgeMove = planActiveMove({
      orderedIds: ["a", "b"],
      keysById: new Map([
        ["a", activeThreadSortKey(a)],
        ["b", activeThreadSortKey(b)],
      ]),
      movedId: "b",
      direction: "up",
    });
    expect(edgeMove).toHaveLength(1);
    expect(edgeMove![0]!.id).toBe("b");
    expect(edgeMove![0]!.orderKey < activeThreadSortKey(a)).toBe(true);

    const spreadMove = planActiveReorder({
      orderedIds: ["a", "c", "b"],
      keysById: new Map([
        ["a", activeThreadSortKey(a)],
        ["b", activeThreadSortKey(b)],
        ["c", activeThreadSortKey(c)],
      ]),
      movedId: "c",
    });
    expect(spreadMove.map((entry) => entry.id)).toEqual(["a", "c", "b"]);
    expect(spreadMove[0]!.orderKey < spreadMove[1]!.orderKey).toBe(true);
    expect(spreadMove[1]!.orderKey < spreadMove[2]!.orderKey).toBe(true);

    expect(
      planActiveMove({
        orderedIds: ["a", "b"],
        keysById: new Map([
          ["a", "f"],
          ["b", "t"],
        ]),
        movedId: "a",
        direction: "up",
      }),
    ).toBeNull();
  });

  it("tiebreaks equal active order keys by id then environmentId", () => {
    const sorted = sortActiveThreadsByOrderKey([
      {
        id: "same",
        environmentId: "studio",
        createdAt: "2026-03-09T12:00:00.000Z",
        activeOrderKey: "g",
      },
      {
        id: "same",
        environmentId: "local",
        createdAt: "2026-03-09T12:00:00.000Z",
        activeOrderKey: "g",
      },
      {
        id: "alpha",
        environmentId: "studio",
        createdAt: "2026-03-09T12:00:00.000Z",
        activeOrderKey: "g",
      },
    ]);
    expect(sorted.map((thread) => [thread.environmentId, thread.id])).toEqual([
      ["studio", "alpha"],
      ["local", "same"],
      ["studio", "same"],
    ]);
  });

  it("hands the group anchor key to the heir when moving a group's first member past interleaved rows", () => {
    const sameTierIds = ["x", "a", "u", "c", "v", "e"];
    const keysById = new Map<string, string | null>([
      ["x", "b"],
      ["a", "f"],
      ["u", "k"],
      ["c", "p"],
      ["v", "r"],
      ["e", "w"],
    ]);
    const afterHeir = planActiveTierReorder({
      sameTierIds,
      keysById,
      movedId: "a",
      targetId: "c",
      placement: "after",
      groupMemberIds: ["a", "c", "e"],
    });
    expect(afterHeir.map((entry) => entry.id)).toEqual(["c", "a"]);
    expect(afterHeir[0]!.orderKey).toBe("f");
    expect(afterHeir[1]!.orderKey > "f" && afterHeir[1]!.orderKey < "k").toBe(true);

    const afterLast = planActiveTierReorder({
      sameTierIds,
      keysById,
      movedId: "a",
      targetId: "e",
      placement: "after",
      groupMemberIds: ["a", "c", "e"],
    });
    expect(afterLast.map((entry) => entry.id)).toEqual(["c", "a"]);
    expect(afterLast[0]!.orderKey).toBe("f");
    expect(afterLast[1]!.orderKey > "w").toBe(true);

    // No-op when dropping first member right before the second member.
    expect(
      planActiveTierReorder({
        sameTierIds,
        keysById,
        movedId: "a",
        targetId: "c",
        placement: "before",
        groupMemberIds: ["a", "c", "e"],
      }),
    ).toEqual([]);
  });

  it("resolves tied keys for an heir and preserves leading-tier anchors", () => {
    const newer = activeOrderKeyAt(Date.parse("2026-03-09T12:00:00.000Z"));
    const mid = activeOrderKeyAt(Date.parse("2026-03-09T10:00:00.000Z"));
    const leadingMove = planActiveTierReorder({
      sameTierIds: ["a", "u", "c"],
      keysById: new Map([
        ["a", newer],
        ["u", mid],
        ["c", "p"],
      ]),
      movedId: "a",
      targetId: "c",
      placement: "after",
      groupMemberIds: ["a", "c"],
    });
    expect(leadingMove.map((entry) => entry.id)).toEqual(["c", "a"]);
    expect(leadingMove[0]!.orderKey).toBe(newer);
    expect(leadingMove[1]!.orderKey > newer && leadingMove[1]!.orderKey < mid).toBe(true);

    const tieBelow = planActiveTierReorder({
      sameTierIds: ["x", "a", "u", "c"],
      keysById: new Map([
        ["x", "b"],
        ["a", "f"],
        ["u", "f"],
        ["c", "p"],
      ]),
      movedId: "a",
      targetId: "c",
      placement: "after",
      groupMemberIds: ["a", "c"],
    });
    expect(tieBelow.map((entry) => entry.id)).toEqual(["c", "a"]);
    expect(tieBelow[0]!.orderKey > "b" && tieBelow[0]!.orderKey < "f").toBe(true);
    expect(tieBelow[1]!.orderKey > tieBelow[0]!.orderKey && tieBelow[1]!.orderKey < "f").toBe(true);

    const tieAbove = planActiveTierReorder({
      sameTierIds: ["z", "a", "u", "c"],
      keysById: new Map([
        ["z", "f"],
        ["a", "f"],
        ["u", "k"],
        ["c", "p"],
      ]),
      movedId: "a",
      targetId: "c",
      placement: "after",
      groupMemberIds: ["a", "c"],
    });
    expect(tieAbove.map((entry) => entry.id)).toEqual(["c", "a"]);
    expect(tieAbove[0]!.orderKey > "f" && tieAbove[0]!.orderKey < "k").toBe(true);
    expect(tieAbove[1]!.orderKey > tieAbove[0]!.orderKey && tieAbove[1]!.orderKey < "k").toBe(true);

    // Tied rows on both sides fall back to plain reorder without moving unrelated rows.
    const tieBoth = planActiveTierReorder({
      sameTierIds: ["z", "a", "u", "c"],
      keysById: new Map([
        ["z", "f"],
        ["a", "f"],
        ["u", "f"],
        ["c", "p"],
      ]),
      movedId: "a",
      targetId: "c",
      placement: "after",
      groupMemberIds: ["a", "c"],
    });
    expect(tieBoth.map((entry) => entry.id)).toEqual(["a"]);
    expect(tieBoth[0]!.orderKey > "p").toBe(true);
  });
});
