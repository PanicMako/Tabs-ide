import { describe, expect, it } from "vitest";
import { hiddenThreadTags, isThreadHiddenByTags, threadTagVisibility } from "./threadVisibility";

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

describe("shell-backed visibility", () => {
  const lead = { id: "lead", environmentId: "local", tags: ["private"] };
  const remoteLead = { ...lead, environmentId: "remote" };
  const child = { id: "child", isSubagent: true, parentThreadId: lead.id };
  const sideChat = { id: "side", isSideChat: true, parentThreadId: child.id };
  const fork = { id: "fork", parentThreadId: lead.id };
  const ownTaggedChild = { ...child, environmentId: "remote" as const, tags: ["private"] };
  const task = {
    id: "task",
    environmentId: "remote",
    delegatedFrom: { environmentId: "local", threadId: lead.id },
  };
  const threads = [task, sideChat, ownTaggedChild, child, fork, lead, remoteLead];

  it("inherits across live, archived, project and environment boundaries without hiding forks", () => {
    const visibility = threadTagVisibility(threads, "local", ["private"], new Map());
    expect(threads.filter(visibility.isHidden)).toEqual([task, sideChat, child, lead]);
    expect(visibility.allowsLinkedRow(lead.id, "remote")).toBe(true);
    expect(visibility.allowsLinkedRow(lead.id, "primary")).toBe(false);
    expect(visibility.allowsLinkedRow("off-shell", "remote")).toBe(false);
  });

  it("uses the owning environment's tags and ignores tags on a child of a visible parent", () => {
    const untaggedRemoteLead = { ...remoteLead, tags: [] };
    const visibility = threadTagVisibility(
      [...threads.slice(0, -1), untaggedRemoteLead],
      "local",
      [],
      new Map([["remote", ["private"]]]),
    );
    expect(threads.some(visibility.isHidden)).toBe(false);
  });

  it("hides children of unloaded parents and handles missing lineage and cycles", () => {
    const orphan = { ...child, id: "orphan", parentThreadId: "missing" };
    const noParent = { id: "incomplete", isSideChat: true };
    const cycle = { ...child, parentThreadId: child.id };
    const older = { id: "older" };
    const threads = [orphan, noParent, cycle, older];
    const visibility = threadTagVisibility(threads, "local", ["private"], new Map());
    expect(threads.filter(visibility.isHidden)).toEqual([orphan]);
    const disabled = threadTagVisibility(
      threads,
      "local",
      hiddenThreadTags({ hideTaggedThreads: true, hiddenThreadTags: ["   "] }),
      new Map(),
    );
    expect(threads.some(disabled.isHidden)).toBe(false);
    expect(disabled.allowsLinkedRow("off-shell", "remote")).toBe(true);
  });
});
