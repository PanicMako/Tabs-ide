import { describe, expect, it } from "vitest";
import { isThreadHiddenByTags } from "./threadVisibility";

const hiddenSettings = { hideTaggedThreads: true, hiddenThreadTags: [" private "] };

describe("thread list visibility", () => {
  it("keeps old records without tags visible", () => {
    expect(isThreadHiddenByTags({}, hiddenSettings)).toBe(false);
  });

  it("matches trimmed tags by exact case when enabled", () => {
    expect(isThreadHiddenByTags({ tags: ["private"] }, hiddenSettings)).toBe(true);
    expect(isThreadHiddenByTags({ tags: ["Private"] }, hiddenSettings)).toBe(false);
    expect(
      isThreadHiddenByTags({ tags: ["private"] }, { ...hiddenSettings, hideTaggedThreads: false }),
    ).toBe(false);
  });

  it("uses settings for the thread's environment when available", () => {
    expect(
      isThreadHiddenByTags(
        { environmentId: "remote", tags: ["remote-only"] },
        hiddenSettings,
        () => ({ hideTaggedThreads: true, hiddenThreadTags: ["remote-only"] }),
      ),
    ).toBe(true);
    expect(
      isThreadHiddenByTags(
        { environmentId: "remote", tags: ["private"] },
        hiddenSettings,
        () => undefined,
      ),
    ).toBe(false);
  });
});
