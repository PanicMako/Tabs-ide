import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { composerThreadReference } from "@tabs/shared/threadReference";
import { describe, expect, it } from "vitest";

import { formatSavedThreadTitle, truncateTitle } from "./truncateTitle";

const environmentId = EnvironmentId.make("5b351a7a-b1e4-4b6a-adf2-123456789012");
const threadId = ThreadId.make("ab9d0d12-d1b3-474b-92d1-123456789012");
const reference = composerThreadReference(environmentId, threadId, "Setup steps");

describe("truncateTitle", () => {
  it("trims surrounding whitespace", () => {
    expect(truncateTitle("   hello world   ")).toBe("hello world");
  });

  it("returns trimmed text when within max length", () => {
    expect(truncateTitle("alpha", 10)).toBe("alpha");
  });

  it("appends ellipsis when text exceeds max length", () => {
    expect(truncateTitle("abcdefghij", 5)).toBe("abcde...");
  });

  it("uses the conversation label before shortening the title", () => {
    expect(truncateTitle(reference)).toBe("Setup steps");
    expect(truncateTitle(`Continue ${reference} today`, 20)).toBe("Continue Setup steps...");
    expect(truncateTitle(`${reference} and ${reference}`)).toBe("Setup steps and Setup steps");
  });
});

describe("formatSavedThreadTitle", () => {
  it("recovers the conversation label from complete and truncated references", () => {
    expect(formatSavedThreadTitle(reference)).toBe("Setup steps");
    expect(formatSavedThreadTitle(`${reference.slice(0, 50)}...`)).toBe("Setup steps");
    const shortLabel = composerThreadReference(environmentId, threadId, "hi");
    expect(formatSavedThreadTitle(`${shortLabel.slice(0, 50)}...`)).toBe("hi");
    const withPrefix = `Follow up on ${reference}`;
    expect(formatSavedThreadTitle(`${withPrefix.slice(0, 50)}...`)).toBe(
      "Follow up on Setup steps",
    );
  });

  it("preserves ordinary titles and other markdown", () => {
    expect(formatSavedThreadTitle("Setup steps...")).toBe("Setup steps...");
    const otherLink = "[Setup steps](<https://example.com/installation>)";
    expect(truncateTitle(otherLink)).toBe(otherLink);
    expect(formatSavedThreadTitle(otherLink)).toBe(otherLink);
    const docsLink = truncateTitle("[Setup steps](</getting-started/installation-instructions>)");
    expect(formatSavedThreadTitle(docsLink)).toBe(docsLink);
  });
});
