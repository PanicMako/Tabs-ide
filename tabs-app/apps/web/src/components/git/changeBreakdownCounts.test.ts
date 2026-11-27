import { describe, expect, it } from "vitest";
import {
  resolvePullRequestLineCounts,
  resolveWorkingTreeChangeBreakdown,
} from "./changeBreakdownCounts";

const files = [
  { path: "src/app.ts", additions: 7, deletions: 2 },
  { path: "src/app.test.ts", additions: 4, deletions: 0 },
  { path: "fixtures/sample.json", additions: 2, deletions: 1 },
  { path: "package-lock.json", additions: 5, deletions: 6 },
  { path: "README.md", additions: 1, deletions: 0 },
  { path: "assets/logo.png", additions: 0, deletions: 0 },
];

const expectedBreakdown = {
  code: { additions: 7, deletions: 2 },
  tests: { additions: 4, deletions: 0 },
  mocks: { additions: 2, deletions: 1 },
  generated: { additions: 5, deletions: 6 },
  docs: { additions: 1, deletions: 0 },
};

describe("working tree line breakdown", () => {
  it("classifies the working tree's measured lines", () => {
    expect(
      resolveWorkingTreeChangeBreakdown({
        insertions: 19,
        deletions: 9,
        files: files.map(({ path, additions, deletions }) => ({
          path,
          insertions: additions,
          deletions,
        })),
      }),
    ).toEqual(expectedBreakdown);
  });

  it("omits breakdowns for unavailable or inconsistent file stats", () => {
    expect(
      resolveWorkingTreeChangeBreakdown({ insertions: 19, deletions: 9, files: [] }),
    ).toBeUndefined();
    expect(
      resolveWorkingTreeChangeBreakdown({
        insertions: 19,
        deletions: 9,
        files: [{ path: "src/app.ts", insertions: 7, deletions: 2 }],
      }),
    ).toBeUndefined();
  });
});

describe("pull request detail line counts", () => {
  it("fills missing totals from a complete file list", () => {
    expect(resolvePullRequestLineCounts(files, files.length, { deletions: 9 })).toEqual({
      additions: 19,
      deletions: 9,
      breakdown: expectedBreakdown,
    });
    expect(resolvePullRequestLineCounts(files, undefined, { additions: 19, deletions: 9 })).toEqual(
      {
        additions: 19,
        deletions: 9,
        breakdown: expectedBreakdown,
      },
    );
  });

  it("keeps the reported counts when the detail cannot account for them", () => {
    expect(resolvePullRequestLineCounts(files, files.length + 1, { additions: 19 })).toEqual({
      additions: 19,
    });
    expect(
      resolvePullRequestLineCounts(files, files.length, { additions: 20, deletions: 9 }),
    ).toEqual({
      additions: 20,
      deletions: 9,
    });
    expect(resolvePullRequestLineCounts(files, undefined, {})).toEqual({});
  });

  it("preserves measured zeroes for binary and mode-only changes", () => {
    expect(resolvePullRequestLineCounts(files.slice(-1), 1, {})).toEqual({
      additions: 0,
      deletions: 0,
    });
  });
});
