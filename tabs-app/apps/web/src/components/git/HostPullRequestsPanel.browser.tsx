import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ProjectId,
  type NativeApi,
  type PullRequestListEntry,
  type PullRequestListInput,
  type PullRequestListResult,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { HostPullRequestsPanel } from "./HostPullRequestsPanel";

const projectId = ProjectId.make("source-project");
const repository = "owner/repo";
const host = "source.tanstack.com";
const cursor = { [`${host} ${repository}`]: "continuation" };
const entry = (number: number, title: string): PullRequestListEntry => ({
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
