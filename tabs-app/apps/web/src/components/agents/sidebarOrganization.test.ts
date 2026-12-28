import { ThreadId } from "@tabs/contracts";
import { expect, it } from "vitest";
import { assignGroup, emptyGroups, organizeRows, selectRows } from "./sidebarOrganization";
const a = ThreadId.make("a"),
  b = ThreadId.make("b"),
  c = ThreadId.make("c");
it("selects a visible range and never carries it to another machine", () => {
  const initial = selectRows(null, "first", [a, b, c], c, a, true);
  expect(initial.ids).toEqual([a, b, c]);
  expect(selectRows(initial, "first", [a, b, c], b, a, false).ids).toEqual([a, c]);
  expect(selectRows(initial, "second", [a, b, c], b, null, false).ids).toEqual([b]);
});
it("groups whole families and keeps the active child visible when folded", () => {
  const row = (id: ThreadId, depth = 0) => ({
    kind: "thread" as const,
    section: "active",
    depth,
    thread: { id },
  });
  const child = row(ThreadId.make("child"), 1);
  const rows = [row(a), child, row(b), row(c)];
  const prefs = assignGroup(emptyGroups, [a, c], "Review");
  const header = { kind: "group", name: "Review", ids: [a, c], section: "active" };
  expect(organizeRows(rows, prefs, null)).toEqual([header, row(a), child, row(c), row(b)]);
  expect(organizeRows(rows, { ...prefs, closed: ["Review"] }, child.thread.id)).toEqual([
    header,
    child,
    row(b),
  ]);
  expect(assignGroup(prefs, [a, c], "")).toEqual(emptyGroups);
});
