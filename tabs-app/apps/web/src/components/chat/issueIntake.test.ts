import { describe, expect, it } from "vitest";
import { issueIntakePrompt, readIssueIntakePrompt } from "./issueIntake";

const issue = {
  title: "Search restores the selected folder",
  url: "https://github.com/example/demo/issues/28",
  criteria: "- Folder is selected after restart.\n- The existing search remains visible.",
};

describe("issue intake", () => {
  it("restores issue identity and criteria from saved conversation history", () => {
    expect(readIssueIntakePrompt(`Existing draft\n\n${issueIntakePrompt(issue)}`)).toEqual(issue);
    expect(readIssueIntakePrompt("Issue: unrelated text")).toBeNull();
  });

  it("accepts HTTPS issue references without embedded credentials", () => {
    expect(() => issueIntakePrompt({ ...issue, url: "file:///tmp/issue" })).toThrow();
    expect(() => issueIntakePrompt({ ...issue, url: "https://token@example.com/issue" })).toThrow();
  });
});
