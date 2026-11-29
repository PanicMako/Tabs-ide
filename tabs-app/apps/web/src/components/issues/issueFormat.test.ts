import { describe, expect, it } from "vitest";
import {
  assigneeInitials,
  formatRelativeLong,
  formatRelativeShort,
  issueCountLabel,
} from "./issueFormat";

const now = Date.parse("2026-11-28T12:00:00Z");
const ago = (ms: number) => new Date(now - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("formatRelativeShort", () => {
  it("compacts elapsed time", () => {
    expect(formatRelativeShort(ago(10_000), now)).toBe("now");
    expect(formatRelativeShort(ago(5 * MIN), now)).toBe("5m");
    expect(formatRelativeShort(ago(3 * HOUR), now)).toBe("3h");
    expect(formatRelativeShort(ago(2 * DAY), now)).toBe("2d");
    expect(formatRelativeShort(ago(15 * DAY), now)).toBe("2w");
    expect(formatRelativeShort(ago(120 * DAY), now)).toBe("4mo");
    expect(formatRelativeShort(ago(800 * DAY), now)).toBe("2y");
  });
  it("treats future and invalid dates safely", () => {
    expect(formatRelativeShort(ago(-DAY), now)).toBe("now");
    expect(formatRelativeShort("nope", now)).toBe("");
  });
});

describe("formatRelativeLong", () => {
  it("reads as a sentence", () => {
    expect(formatRelativeLong(ago(5_000), now)).toBe("just now");
    expect(formatRelativeLong(ago(3 * DAY), now)).toBe("3 days ago");
    expect(formatRelativeLong(ago(2 * HOUR), now)).toBe("2 hours ago");
    expect(formatRelativeLong("nope", now)).toBe("");
  });
});

describe("assigneeInitials", () => {
  it("builds one or two letters", () => {
    expect(assigneeInitials("Avery Lee")).toBe("AL");
    expect(assigneeInitials("octocat")).toBe("OC");
    expect(assigneeInitials("jo.smith")).toBe("JS");
    expect(assigneeInitials("  ")).toBe("");
  });
});

describe("issueCountLabel", () => {
  it("marks more pages", () => {
    expect(issueCountLabel(12, false)).toBe("12");
    expect(issueCountLabel(30, true)).toBe("30+");
  });
});
