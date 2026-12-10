import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ProjectId,
  type NativeApi,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestListEntry,
  type PullRequestListInput,
  type PullRequestListResult,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AppAtomRegistryProvider } from "../../state/atomRegistry";
import { mockFieldDictation } from "../../test/mockFieldDictation";
import { HostPullRequestDetail, HostPullRequestsPanel } from "./HostPullRequestsPanel";

vi.mock("../../speech/browserVoiceInput", { spy: true });
vi.mock("../../speech/primaryVoiceConnection", { spy: true });

const projectId = ProjectId.make("source-project");
const repository = "owner/repo";
const host = "source.tanstack.com";
const cursor = { [`${host} ${repository}`]: "continuation" };
const entry = (number: number, title: string): PullRequestListEntry => ({
  provider: "tanstack-source",
  host,
  projectId,
  projectTitle: "Source project",
  repository,
  number,
  title,
  url: `https://${host}/${repository}/pull/${number}`,
  author: null,
  headBranch: "feature",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "unknown",
  additions: 0,
  deletions: 0,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-02T00:00:00.000Z",
  viewerReviewRequested: false,
  labels: [],
});
const result = (
  entries: ReadonlyArray<PullRequestListEntry>,
  nextCursors = {},
): PullRequestListResult => ({
  entries,
  nextCursors,
  providers: [],
  viewers: {},
  errors: [],
  truncated: false,
});

it("loads the next server page without duplicating rows or carrying cursors across filters", async () => {
  const first = entry(17, "First pull request");
  const second = entry(8, "Older pull request");
  const list = vi.fn(async ({ state, cursors }: PullRequestListInput) => {
    if (state === "closed") return result([]);
    if (cursors) return result([first, second], cursor);
    return result([first], cursor);
  });
  const api = { pullRequests: { list } } as unknown as NativeApi;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <HostPullRequestsPanel
        api={api}
        projectId={projectId}
        environmentId="owning-environment"
        provider="tanstack-source"
        branchName="main"
      />
    </QueryClientProvider>,
  );

  try {
    await page.getByRole("button", { name: "Load more pull requests" }).click();
    await expect.element(page.getByText(/Older pull request/)).toBeVisible();
    expect(page.getByText(/First pull request/).all()).toHaveLength(1);
    expect(list).toHaveBeenNthCalledWith(2, {
      projectId,
      state: "open",
      limit: 50,
      cursors: cursor,
    });
    await expect
      .element(page.getByRole("button", { name: "Load more pull requests" }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "Closed", exact: true }).click();
    await expect.element(page.getByText(/No closed pull requests/)).toBeVisible();
    expect(list).toHaveBeenLastCalledWith({ projectId, state: "closed", limit: 50 });
  } finally {
    await view.unmount();
    client.clear();
  }
});

function detailFixture(title: string): PullRequestDetail {
  return {
    provider: "tanstack-source",
    capabilities: {
      diff: true,
      comment: true,
      actions: [
        "merge",
        "ready",
        "draft",
        "close",
        "reopen",
        "update-branch",
        "enable-auto-merge",
        "disable-auto-merge",
      ],
      mergeMethods: ["merge", "squash"],
      updateMethods: ["merge", "rebase"],
      search: true,
      stacks: true,
      stackActions: false,
      reactions: false,
      labels: true,
      review: {
        inlineComment: true,
        reply: true,
        resolve: true,
        verdicts: ["approve", "request-changes", "comment"],
      },
      reviewers: { request: true, listCandidates: false },
      edit: { changeRequest: true, comment: true },
    },
    viewerPermissions: {
      actions: ["draft", "close", "merge", "update-branch", "enable-auto-merge"],
      comment: true,
      resolve: true,
      verdicts: ["approve", "request-changes", "comment"],
      requestReviewers: true,
      labels: true,
      updateMethods: ["merge", "rebase"],
    },
    projectId,
    projectTitle: "Source project",
    workspaceRoot: "/repo",
    repository,
    number: 17,
    title,
    body: "Initial body",
    url: `https://${host}/@${repository}/pull/17`,
    author: { login: "alice", name: null, avatarUrl: null },
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 3,
    deletions: 1,
    changedFiles: 1,
    headBranch: "feature",
    baseBranch: "main",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z",
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [],
    mergeCapabilities: { merge: true, squash: true, rebase: false },
    autoMergeEnabled: false,
    baseComparison: "behind",
    viewer: "bob",
  };
}

it("drives Source PR actions, auto-merge, PR editing, labels, and manual reviewer requests", async () => {
  const title = "SynchronizeWorkspaceConfigurationWithSource".repeat(5);
  const detailResult = detailFixture(title);
  const activityResult: PullRequestActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [
      {
        id: "review-thread",
        path: "component.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [],
      },
    ],
    commits: [],
  };

  const runAction = vi.fn(async () => undefined);
  const update = vi.fn(async () => undefined);
  const setLabels = vi.fn(async () => undefined);
  const labelCandidates = vi.fn(async () => ({
    candidates: [{ name: "bug", color: "d73a4a", description: null, isApplied: false }],
    truncated: false,
  }));
  const requestReviewers = vi.fn(async () => undefined);
  const onChanged = vi.fn();
  const submitReview = vi.fn(async () => undefined);
  const comment = vi.fn(async () => undefined);
  const replyToThread = vi.fn(async () => undefined);
  const diff = vi.fn(async () => ({
    patch:
      "diff --git a/component.ts b/component.ts\n--- a/component.ts\n+++ b/component.ts\n@@ -1 +1 @@\n-previous\n+next\n",
    truncated: false,
    nextCursor: null,
  }));

  const api = {
    pullRequests: {
      detail: vi.fn(async () => detailResult),
      activity: vi.fn(async () => activityResult),
      changeBreakdown: vi.fn(async () => null),
      runAction,
      update,
      setLabels,
      labelCandidates,
      requestReviewers,
      submitReview,
      comment,
      replyToThread,
      diff,
    },
  } as unknown as NativeApi;

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <HostPullRequestDetail
          api={api}
          projectId={projectId}
          repository={repository}
          host={host}
          number={17}
          environmentId="owning-environment"
          showHeading
          onChanged={onChanged}
        />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );

  try {
    await expect.element(page.getByText("Branch is behind base")).toBeVisible();
    const viewport = view.container;
    viewport.style.width = "255px";
    const heading = page.getByRole("heading", { name: `#17 ${title}` });
    const tablist = page.getByRole("tablist", { name: "Pull request sections" });
    await expect.element(heading).toBeVisible();
    expect(heading.element().scrollWidth).toBeLessThanOrEqual(heading.element().clientWidth);
    expect(tablist.element().scrollWidth).toBeLessThanOrEqual(tablist.element().clientWidth);
    await page.getByRole("tab", { name: "Checks (0)" }).click();
    await expect.element(page.getByText("No checks reported.")).toBeVisible();
    await page.getByRole("tab", { name: "Overview" }).click();
    viewport.style.removeProperty("width");
    await page.getByRole("button", { name: "Enable auto-merge" }).click();
    expect(runAction).toHaveBeenCalledWith({
      projectId,
      repository,
      host,
      number: 17,
      action: "enable-auto-merge",
      mergeMethod: "merge",
    });

    await page.getByLabelText("Reviewer username").fill("carol");
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    expect(requestReviewers).toHaveBeenCalledWith({
      projectId,
      repository,
      host,
      number: 17,
      reviewers: [{ id: "carol", kind: "user" }],
      requested: true,
    });

    await page.getByLabelText("Label name").fill("bug");
    await expect.poll(() => labelCandidates.mock.calls.length).toBeGreaterThan(0);
    await userEvent.tab();
    await page.getByRole("button", { name: "Add", exact: true }).nth(1).click();
    expect(setLabels).toHaveBeenCalledWith({
      projectId,
      repository,
      host,
      number: 17,
      labels: ["bug"],
      applied: true,
    });

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabelText("Title").fill("Updated Source title");
    await page.getByRole("button", { name: "Save changes" }).click();
    expect(update).toHaveBeenCalledWith({
      projectId,
      repository,
      host,
      number: 17,
      title: "Updated Source title",
    });

    const recording = mockFieldDictation();
    try {
      const summary = page.getByRole("textbox", { name: "Review summary" });
      await summary.fill("This needs a test.");
      await page
        .getByRole("group", { name: "Voice input for review summary" })
        .getByRole("button", { name: /^Dictate/ })
        .click();
      await expect.element(summary).toHaveAttribute("readonly");
      const otherMic = page
        .getByRole("group", { name: "Voice input for pull request comment" })
        .getByRole("button", { name: /^Dictate/ });
      await expect.element(otherMic).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Submit review" }).click();
      await expect.poll(() => recording.transcribe.mock.calls.length).toBe(1);
      expect(submitReview).not.toHaveBeenCalled();
      recording.finish("Include a fixture.");
      await expect.poll(() => submitReview.mock.calls.length).toBe(1);
      expect(submitReview).toHaveBeenCalledWith({
        projectId,
        repository,
        host,
        number: 17,
        verdict: "comment",
        body: "This needs a test. Include a fixture.",
        comments: [],
      });

      const commentField = page.getByPlaceholder("Write a comment…");
      await otherMic.click();
      await expect.element(commentField).toHaveAttribute("readonly");
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await expect.poll(() => recording.transcribe.mock.calls.length).toBe(2);
      recording.finish("This is the comment.");
      await expect.poll(() => comment.mock.calls.length).toBe(1);
      expect(comment).toHaveBeenCalledWith({
        projectId,
        repository,
        host,
        number: 17,
        body: "This is the comment.",
      });

      const replyField = page.getByRole("textbox", { name: "Reply in component.ts" });
      await page
        .getByRole("group", { name: "Voice input for review thread reply" })
        .getByRole("button", { name: /^Dictate/ })
        .click();
      await expect.element(replyField).toHaveAttribute("readonly");
      await page.getByRole("button", { name: "Reply", exact: true }).click();
      await expect.poll(() => recording.transcribe.mock.calls.length).toBe(3);
      recording.finish("I added\nthe fixture.");
      await expect.poll(() => replyToThread.mock.calls.length).toBe(1);
      expect(replyToThread).toHaveBeenCalledWith({
        projectId,
        repository,
        host,
        number: 17,
        threadId: "review-thread",
        body: "I added the fixture.",
      });

      await page.getByRole("tab", { name: /^Files/ }).click();
      await page.getByRole("button", { name: "Load changes" }).click();
      await page.getByText("component.ts", { exact: true }).click();
      await page.getByRole("textbox", { name: "Line number in component.ts" }).fill("1");
      const inline = page.getByRole("textbox", { name: "Comment on component.ts" });
      await page
        .getByRole("group", { name: "Voice input for inline review comment" })
        .getByRole("button", { name: /^Dictate/ })
        .click();
      await expect.element(inline).toHaveAttribute("readonly");
      await page.getByRole("button", { name: "Add to review" }).click();
      await expect.poll(() => recording.transcribe.mock.calls.length).toBe(4);
      recording.finish("Verify the fallback path.");
      await expect.element(page.getByText("Verify the fallback path.")).toBeVisible();
    } finally {
      recording.restore();
    }
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("pins a GitHub review to its loaded diff and blocks drafts after the head changes", async () => {
  const firstHead = "a".repeat(40);
  const newHead = "b".repeat(40);
  let headSha = firstHead;
  const githubHost = "github.com";
  const detail = () => ({
    ...detailFixture("Pin the reviewed change"),
    provider: "github" as const,
    url: `https://${githubHost}/${repository}/pull/17`,
    headSha,
  });
  const added = Array.from({ length: 2_000 }, (_, index) => `+new line ${index + 1}`);
  const patch = [
    "diff --git a/component.ts b/component.ts",
    "--- a/component.ts",
    "+++ b/component.ts",
    "@@ -1 +1,2000 @@",
    "-previous",
    ...added,
  ].join("\n");
  const diff = vi.fn(async () => ({ patch, truncated: false, nextCursor: null }));
  const submitReview = vi.fn(async () => undefined);
  const api = {
    pullRequests: {
      detail: vi.fn(async () => detail()),
      activity: vi.fn(async () => ({
        comments: [],
        commentCount: 0,
        commentsTruncated: false,
        reviewThreads: [],
        commits: [],
      })),
      changeBreakdown: vi.fn(async () => null),
      diff,
      submitReview,
    },
  } as unknown as NativeApi;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={client}>
        <HostPullRequestDetail
          api={api}
          projectId={projectId}
          repository={repository}
          host={githubHost}
          number={17}
          environmentId="owning-environment"
          onChanged={() => {}}
        />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );

  try {
    await page.getByRole("tab", { name: /Files/ }).click();
    await page.getByRole("button", { name: "Load changes" }).click();
    await expect.element(page.getByText("component.ts", { exact: true })).toBeVisible();
    const patchRegion = page.getByRole("region", { name: "Diff for component.ts" });
    expect(patchRegion.query()).toBeNull();
    await page.getByText("component.ts", { exact: true }).click();
    await expect.element(patchRegion.getByText("+new line 1", { exact: true })).toBeVisible();
    expect(patchRegion.getByText("+new line 2000", { exact: true }).query()).toBeNull();
    const viewport = patchRegion.element();
    viewport.scrollTop = viewport.scrollHeight;
    await expect.element(patchRegion.getByText("+new line 2000", { exact: true })).toBeVisible();
    expect(patchRegion.getByText("+new line 1", { exact: true }).query()).toBeNull();
    expect(diff).toHaveBeenLastCalledWith({
      projectId,
      repository,
      host: githubHost,
      number: 17,
      expectedHeadSha: firstHead,
    });
    await page.getByRole("textbox", { name: "Line number in component.ts" }).fill("1");
    await page.getByRole("textbox", { name: "Comment on component.ts" }).fill("Check this line");
    await page.getByRole("button", { name: "Add to review" }).click();
    await page.getByRole("tab", { name: "Overview" }).click();
    const submit = page.getByRole("button", { name: "Submit review" });
    await expect.element(submit).toBeEnabled();

    headSha = newHead;
    client.setQueryData(
      ["host-pull-request", "owning-environment", projectId, githubHost, repository, 17],
      detail(),
    );
    await expect
      .element(page.getByRole("status").filter({ hasText: "The pull request changed." }))
      .toBeVisible();
    await expect.element(submit).toBeDisabled();
    expect(submitReview).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Clear line comments and review latest" }).click();
    await page.getByRole("button", { name: "Load changes" }).click();
    await page.getByText("component.ts", { exact: true }).click();
    expect(diff).toHaveBeenLastCalledWith(expect.objectContaining({ expectedHeadSha: newHead }));
    await page.getByRole("tab", { name: "Overview" }).click();
    await page
      .getByRole("textbox", { name: "Review summary" })
      .fill("Reviewed the latest changes.");
    await submit.click();
    expect(submitReview).toHaveBeenCalledWith({
      projectId,
      repository,
      host: githubHost,
      number: 17,
      expectedHeadSha: newHead,
      verdict: "comment",
      body: "Reviewed the latest changes.",
      comments: [],
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});
