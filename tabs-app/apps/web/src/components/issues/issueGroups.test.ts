import { describe, expect, it } from "vitest";
import { groupIssuesByRecency, issueGroupOf } from "./issueGroups";

// Wednesday 2026-11-25, 15:30 local time.
const now = new Date(2026, 10, 25, 15, 30).getTime();
const local = (month: number, day: number, hour = 12) =>
  new Date(2026, month, day, hour).toISOString();

describe("issueGroupOf", () => {
  it("puts anything since local midnight in Today", () => {
    expect(issueGroupOf(local(10, 25, 0), now)).toBe("today");
    expect(issueGroupOf(local(10, 25, 15), now)).toBe("today");
  });

  it("puts the six days before today in This week", () => {
    expect(issueGroupOf(local(10, 24, 23), now)).toBe("week");
    expect(issueGroupOf(local(10, 19, 0), now)).toBe("week");
  });

  it("puts older timestamps in Earlier", () => {
    expect(issueGroupOf(local(10, 18, 23), now)).toBe("earlier");
    expect(issueGroupOf(local(0, 3), now)).toBe("earlier");
  });

  it("treats a timestamp slightly in the future as Today and garbage as Earlier", () => {
    expect(issueGroupOf(local(10, 26, 1), now)).toBe("today");
    expect(issueGroupOf("not a date", now)).toBe("earlier");
    expect(issueGroupOf("", now)).toBe("earlier");
  });
});

describe("groupIssuesByRecency", () => {
  const items = [
    { id: "a", at: local(10, 25, 9) },
    { id: "b", at: local(10, 22) },
    { id: "c", at: local(10, 25, 8) },
    { id: "d", at: local(9, 1) },
  ];

  it("groups in order, keeps item order inside a group and labels each group", () => {
    const groups = groupIssuesByRecency(items, (item) => item.at, now);
    expect(groups.map((group) => [group.label, group.items.map((item) => item.id)])).toEqual([
      ["Today", ["a", "c"]],
      ["This week", ["b"]],
      ["Earlier", ["d"]],
    ]);
  });

  it("omits empty groups", () => {
    const groups = groupIssuesByRecency([items[3]!], (item) => item.at, now);
    expect(groups.map((group) => group.id)).toEqual(["earlier"]);
    expect(groupIssuesByRecency([], () => "", now)).toEqual([]);
  });
});
