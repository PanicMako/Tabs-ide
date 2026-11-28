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

import { HostPullRequestDetail, HostPullRequestsPanel } from "./HostPullRequestsPanel";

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

it("drives Source PR actions, auto-merge, PR editing, labels, and manual reviewer requests", async () => {
  const detailResult: PullRequestDetail = {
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
    title: "Source actions",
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
  const activityResult: PullRequestActivity = {
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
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
    },
  } as unknown as NativeApi;

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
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
    </QueryClientProvider>,
  );

  try {
    await expect.element(page.getByText("Branch is behind base")).toBeVisible();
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
  } finally {
    await view.unmount();
    client.clear();
  }
});
