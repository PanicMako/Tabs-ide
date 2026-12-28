import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ProjectId,
  type NativeApi,
  type PullRequestListEntry,
  type PullRequestListInput,
  type PullRequestListResult,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { HostPullRequestsPanel } from "./HostPullRequestsPanel";
import { hostPullRequestViewsStorageKey } from "./hostPullRequestSavedViews";

vi.mock("../../speech/browserVoiceInput", { spy: true });
vi.mock("../../speech/primaryVoiceConnection", { spy: true });

const projectId = ProjectId.make("source-project");
const environmentId = "owning-environment";
const provider = "tanstack-source";
const storageKey = hostPullRequestViewsStorageKey({ environmentId, projectId, provider });
const stateButton = (name: string) => page.getByRole("button", { name, exact: true });

const entry = (
  number: number,
  title: string,
  createdAt: string,
  updatedAt: string,
): PullRequestListEntry => ({
  provider: "tanstack-source",
  host: "source.tanstack.com",
  projectId,
  projectTitle: "Source project",
  repository: "owner/repo",
  number,
  title,
  url: `https://source.tanstack.com/owner/repo/pull/${number}`,
  author: { login: "alice", name: null, avatarUrl: null },
  headBranch: "feature",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "unknown",
  additions: 0,
  deletions: 0,
  createdAt,
  updatedAt,
  viewerReviewRequested: false,
  labels: [],
});

const result = (entries: ReadonlyArray<PullRequestListEntry>): PullRequestListResult => ({
  entries,
  nextCursors: {},
  providers: [],
  viewers: {},
  errors: [],
  truncated: false,
});

it("sorts the loaded rows and saves, reapplies, renames, and deletes a named view", async () => {
  localStorage.removeItem(storageKey);
  const newer = entry(
    17,
    "Recently touched pull request",
    "2026-07-01T00:00:00.000Z",
    "2026-07-09T00:00:00.000Z",
  );
  const older = entry(
    8,
    "Older untouched pull request",
    "2026-06-01T00:00:00.000Z",
    "2026-06-15T00:00:00.000Z",
  );
  const list = vi.fn(async (_input: PullRequestListInput) => result([newer, older]));
  const filterOptions = vi.fn(async () => ({
    labels: [],
    authors: [{ login: "alice", name: null, avatarUrl: null }],
    references: [],
    truncated: false,
  }));
  const api = { pullRequests: { list, filterOptions } } as unknown as NativeApi;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <HostPullRequestsPanel
        api={api}
        projectId={projectId}
        environmentId={environmentId}
        provider={provider}
        branchName="main"
      />
    </QueryClientProvider>,
  );
  const rows = page.getByRole("listitem");
  const savedViews = page.getByRole("button", { name: "Saved views" });
  const search = page.getByPlaceholder("Search title, author:, label:, or #number");
  const sortSelect = page.getByRole("combobox", { name: "Sort pull requests" });

  try {
    await expect.element(rows.nth(0)).toHaveTextContent(/Recently touched pull request/);
    await sortSelect.click();
    await page.getByRole("option", { name: "Oldest" }).click();
    await expect.element(rows.nth(0)).toHaveTextContent(/Older untouched pull request/);

    await stateButton("Merged").click();
    await search.fill("author:alice");
    await page.getByRole("option", { name: "author:alice" }).click();
    await expect.element(page.getByRole("button", { name: "Clear" })).toBeVisible();
    await expect
      .poll(() => list.mock.lastCall?.[0])
      .toEqual({ projectId, state: "merged", limit: 50, filters: { author: "alice" } });

    await savedViews.click();
    await page.getByRole("menuitem", { name: "Save current view…" }).click();

    const name = page.getByRole("textbox", { name: "View name" });
    await expect.element(name).toHaveFocus();
    await name.fill("Merged by alice");
    await userEvent.keyboard("{Enter}");
    await expect.element(savedViews).toHaveFocus();
    await userEvent.keyboard("{Escape}");

    await stateButton("Open").click();
    await page.getByRole("button", { name: "Clear" }).click();
    await sortSelect.click();
    await page.getByRole("option", { name: "Recently updated" }).click();
    await expect.element(rows.nth(0)).toHaveTextContent(/Recently touched pull request/);

    await savedViews.click();
    await page.getByRole("menuitem", { name: "Merged by alice" }).click();
    await page.getByRole("menuitem", { name: "Apply view" }).click();
    await expect.element(stateButton("Merged")).toHaveAttribute("aria-pressed", "true");
    await expect.element(search).toHaveValue("author:alice");
    await expect.element(sortSelect).toHaveTextContent("Oldest");

    await savedViews.click();
    await page.getByRole("menuitem", { name: "Merged by alice" }).click();
    await page.getByRole("menuitem", { name: "Rename view…" }).click();
    await name.fill("Merged queue");
    await userEvent.keyboard("{Enter}");
    await savedViews.click();
    await page.getByRole("menuitem", { name: "Merged queue" }).click();
    await page.getByRole("menuitem", { name: "Delete view" }).click();
    await savedViews.click();
    await expect
      .element(page.getByRole("menuitem", { name: "Merged queue" }))
      .not.toBeInTheDocument();
  } finally {
    await view.unmount();
    client.clear();
    localStorage.removeItem(storageKey);
  }
});
