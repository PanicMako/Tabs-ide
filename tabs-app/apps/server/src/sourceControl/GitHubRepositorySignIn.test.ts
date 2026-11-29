import { describe, expect, it } from "vitest";
import { readGitHubDeviceCode } from "./GitHubRepositorySignIn.ts";

describe("GitHub device code", () => {
  it("extracts the public code from the GitHub CLI prompt", () => {
    expect(readGitHubDeviceCode("! First copy your one-time code: 9BCD-EFGH\nPress Enter")).toBe(
      "9BCD-EFGH",
    );
  });

  it("ignores partial codes and unrelated authentication output", () => {
    expect(readGitHubDeviceCode("First copy your one-time code: 9BCD-EF")).toBeNull();
    expect(readGitHubDeviceCode("Logged in to github.com as developer")).toBeNull();
  });
});
