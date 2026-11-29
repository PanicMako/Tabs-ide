import { EnvironmentId, ThreadId, type ThreadPullRequestLink } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  composerThreadReference,
  parseMarkdownConversationLink,
  resolveThreadReferenceCopyTarget,
} from "./threadReference.ts";

const crossRepositoryPullRequest: ThreadPullRequestLink = {
  host: "github.com",
  repository: "other/repo",
  number: 42,
  url: "https://github.com/other/repo/pull/42",
  source: "manual",
  linkedAt: "2026-01-01T00:00:00.000Z",
  snapshot: null,
  stack: null,
};

describe("resolveThreadReferenceCopyTarget", () => {
  it("does not copy another reference while the open panel URL is unavailable", () => {
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        openPanelPullRequestUrl: null,
        pullRequests: [crossRepositoryPullRequest],
        linkedPullRequestUrl: "https://github.com/t3/pr/12",
      }),
    ).toBeNull();
  });

  it("prefers the open panel pull request over the thread pull request", () => {
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        openPanelPullRequestUrl: "https://github.com/t3/pr/14",
        pullRequests: [crossRepositoryPullRequest],
        linkedPullRequestUrl: "https://github.com/t3/pr/12",
      }),
    ).toMatchObject({
      kind: "pull-request",
      value: "https://github.com/t3/pr/14",
      successTitle: "PR link copied",
    });
  });

  it.each([null, "https://github.com/t3/pr/12"])(
    "copies a native cross-repository link before the fallback URL %s",
    (linkedPullRequestUrl) => {
      expect(
        resolveThreadReferenceCopyTarget({
          threadId: "thread-1",
          pullRequests: [crossRepositoryPullRequest],
          linkedPullRequestUrl,
        }),
      ).toMatchObject({
        kind: "pull-request",
        value: crossRepositoryPullRequest.url,
      });
    },
  );

  it("copies the highest open stack layer instead of the first link", () => {
    const stack: NonNullable<ThreadPullRequestLink["stack"]> = {
      kind: "native",
      id: "stack-1",
      number: 1,
      url: "https://github.com/other/repo/stacks/1",
      base: "main",
      layers: [
        { number: 42, headBranch: "first", state: "open" },
        { number: 43, headBranch: "second", state: "open" },
      ],
    };
    const top = {
      ...crossRepositoryPullRequest,
      number: 43,
      url: "https://github.com/other/repo/pull/43",
      stack,
    };
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        pullRequests: [{ ...crossRepositoryPullRequest, stack }, top],
      }),
    ).toMatchObject({ kind: "pull-request", value: top.url });
  });

  it("uses the fallback URL when native links are dismissed", () => {
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        pullRequests: [{ ...crossRepositoryPullRequest, source: "stack-dismissed" }],
        linkedPullRequestUrl: "https://github.com/t3/pr/12",
      }),
    ).toMatchObject({ kind: "pull-request", value: "https://github.com/t3/pr/12" });
  });

  it("uses the thread pull request when no panel is open", () => {
    expect(
      resolveThreadReferenceCopyTarget({
        threadId: "thread-1",
        linkedPullRequestUrl: "https://github.com/t3/pr/12",
      }),
    ).toMatchObject({
      kind: "pull-request",
      value: "https://github.com/t3/pr/12",
      successTitle: "PR link copied",
    });
  });

  it("falls back to the thread ID", () => {
    expect(resolveThreadReferenceCopyTarget({ threadId: "thread-1" })).toEqual({
      kind: "thread",
      value: "thread-1",
      clipboardTarget: "thread ID",
      successTitle: "Thread ID copied",
      failureTitle: "Failed to copy thread ID",
    });
  });
});

describe("parseMarkdownConversationLink", () => {
  it("accepts v1 and v2 links and keeps literal percent escapes ahead of a decoded candidate", () => {
    expect(parseMarkdownConversationLink("t3-thread://v1/driver%2F123")).toEqual({
      environmentId: null,
      threadIds: ["driver%2F123", "driver/123"],
    });
    expect(parseMarkdownConversationLink("t3-thread://v2/owning-env/driver/123")).toEqual({
      environmentId: "owning-env",
      threadIds: ["driver/123"],
    });
    expect(parseMarkdownConversationLink("t3-thread://v2/owning-env/100%")).toEqual({
      environmentId: "owning-env",
      threadIds: ["100%"],
    });
  });

  it("round-trips the scoped Tabs clipboard format and decodes its segments once", () => {
    const markdown = composerThreadReference(
      EnvironmentId.make("owner"),
      ThreadId.make("driver/123%3F"),
      "Project [Draft]",
    );
    expect(markdown).toBe("[Project Draft](</owner/driver%2F123%253F#conversation>)");
    const href = markdown.slice(markdown.indexOf("<") + 1, markdown.indexOf(">"));
    expect(parseMarkdownConversationLink(href)).toEqual({
      environmentId: "owner",
      threadIds: ["driver/123%3F"],
    });
  });

  it.each([
    "t3-thread://v3/thread",
    "t3-thread://v2//thread",
    "t3-thread://v2/owner",
    "t3-thread://v1/",
    "https://github.com/org/repo/pull/12",
    "https://example.com/issues/1#conversation",
    "file:///project/notes.md#conversation",
    "/owner/%zz#conversation",
    "/owner/thread#L2",
  ])("keeps %s outside conversation link handling", (href) => {
    expect(parseMarkdownConversationLink(href)).toBeNull();
  });
});
