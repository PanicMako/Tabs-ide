import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import type { GitEnvironmentResult, GitStatusFile, NativeApi, ServerConfig } from "@tabs/contracts";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRef } from "react";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import "../../index.css";
import "./GitToolV2.css";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { serverConfigAtom } from "../../state/settings";
import { projectsAtom } from "../../state/threads";
import type { Project } from "../../types";
import { useScopedStateStore } from "../../state/scopedStateStore";
import { gitStatusQueryOptions } from "../../lib/gitReactQuery";
import { toastManager } from "../ui/toast";
import { BranchesPanel } from "./BranchesPanel";
import { ChangesPanel, FileRow } from "./ChangesPanel";
import { GitEnvironmentGate } from "./GitEnvironmentGate";
import { GitApiProvider } from "./gitApiContext";
import { DeviceAuthModal, DiscardAllModal, ForcePushModal } from "./gitModals";
import { PanelErrorBoundary } from "./PanelErrorBoundary";
import { OverviewPanel } from "./OverviewPanel";
import { TagsPanel } from "./TagsPanel";
import { PRsPanel } from "./PRsPanel";

vi.mock("../../connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi: vi.fn(),
  isPrimaryEnvironment: () => true,
}));

const environment = (authenticated: boolean): GitEnvironmentResult => ({
  git: { installed: true, version: "2.52.0" },
  gitHub: {
    cliInstalled: true,
    version: "2.80.0",
    authenticated,
    accounts: [],
    activeLogin: null,
  },
});

async function mount(content: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const screen = await render(content, { container: host });
  return {
    [Symbol.asyncDispose]: async () => {
      await screen.unmount();
      host.remove();
    },
  };
}

function authApi(authenticated: boolean): NativeApi {
  return {
    git: {
      environment: vi.fn().mockResolvedValue(environment(authenticated)),
    },
  } as unknown as NativeApi;
}

describe("Git workflow interaction states", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(environmentApi).mockReset();
    useScopedStateStore.setState({ gitStateByProjectId: {} });
    document.body.innerHTML = "";
  });

  it("blocks the workspace during loading and initializes an empty repository", async () => {
    const initialize = vi.fn();
    const { rerender, unmount } = await render(
      <GitEnvironmentGate
        environment={undefined}
        isRepo={undefined}
        isLoading
        initPending={false}
        onInitRepo={initialize}
      >
        <div>Repository workspace</div>
      </GitEnvironmentGate>,
    );

    expect(document.body.textContent).not.toContain("Repository workspace");

    await rerender(
      <GitEnvironmentGate
        environment={environment(false)}
        isRepo={false}
        isLoading={false}
        initPending={false}
        onInitRepo={initialize}
      >
        <div>Repository workspace</div>
      </GitEnvironmentGate>,
    );
    await page.getByRole("button", { name: "Initialize repository" }).click();
    expect(initialize).toHaveBeenCalledOnce();
    await unmount();
  });

  it("keeps a refused branch name for retry on the same machine", async () => {
    const detail = "Another thread is still working in this checkout.";
    const notify = vi.spyOn(toastManager, "add").mockReturnValue("branch-status");
    const createRef = vi.fn().mockRejectedValueOnce({ detail }).mockResolvedValueOnce({
      refName: "feature/search",
    });
    const api = { vcs: { createRef } } as unknown as NativeApi;
    const client = new QueryClient();
    const cwd = "/remote/workspace";
    const active = { name: "main", current: true, isDefault: true, worktreePath: cwd };
    await using _ = await mount(
      <QueryClientProvider client={client}>
        <GitApiProvider api={api} scopeKey="remote-environment:/remote/workspace">
          <BranchesPanel
            cwd={cwd}
            activeBranch={active}
            allBranches={[active]}
            aheadCount={0}
            behindCount={0}
            isDetached={false}
            onOpenNewBranch={vi.fn()}
            onOpenNewWorktree={vi.fn()}
          />
        </GitApiProvider>
      </QueryClientProvider>,
    );
    const newBranch = page.getByRole("button", { name: "New branch" });
    await newBranch.click();
    const name = page.getByPlaceholder("new-branch-name");
    await name.fill("feature/search");
    await userEvent.keyboard("{Enter}");
    const input = { cwd, refName: "feature/search", switchRef: true };
    await expect.poll(() => notify.mock.calls.length).toBe(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", description: detail }),
    );
    expect(createRef).toHaveBeenCalledExactlyOnceWith(input);
    await expect.element(name).toHaveValue("feature/search");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect.element(newBranch).toBeVisible();
    expect(createRef).toHaveBeenCalledTimes(2);
    expect(createRef).toHaveBeenNthCalledWith(2, input);
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ type: "success" }));
    expect(environmentApi).not.toHaveBeenCalled();
    client.clear();
  });

  it("requires explicit confirmation for destructive operations", async () => {
    const discard = vi.fn();
    const forcePush = vi.fn();

    {
      await using _ = await mount(
        <DiscardAllModal count={3} onConfirm={discard} onClose={vi.fn()} />,
      );
      expect(document.body.textContent).toContain("This discards 3 files");
      await page.getByRole("button", { name: "Discard everything" }).click();
      expect(discard).toHaveBeenCalledOnce();
    }

    {
      await using _ = await mount(
        <ForcePushModal branch="feature/demo" onConfirm={forcePush} onClose={vi.fn()} />,
      );
      expect(document.body.textContent).toContain("This overwrites the remote branch");
      await page.getByRole("button", { name: "Force push anyway" }).click();
      expect(forcePush).toHaveBeenCalledOnce();
    }
  });

  it("keeps authentication open until the provider reports success", async () => {
    const confirmed = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await using _ = await mount(
      <QueryClientProvider client={queryClient}>
        <GitApiProvider api={authApi(false)} scopeKey="test">
          <DeviceAuthModal
            cwd="/workspace"
            onRunGitHubLogin={vi.fn()}
            onConfirm={confirmed}
            onClose={vi.fn()}
          />
        </GitApiProvider>
      </QueryClientProvider>,
    );

    await page.getByRole("button", { name: "I've authorized it" }).click();
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("GitHub is not authenticated yet");
    });
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("recovers a failed panel when the user retries", async () => {
    const boundaryRef = createRef<PanelErrorBoundary>();

    await using _ = await mount(
      <PanelErrorBoundary ref={boundaryRef} panelName="Pull requests">
        <div>Recovered panel</div>
      </PanelErrorBoundary>,
    );

    boundaryRef.current?.setState({
      hasError: true,
      error: new Error("provider temporarily unavailable"),
    });
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "Something went wrong in the Pull requests panel",
      ),
    );
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Recovered panel"));
  });

  it("truncates the directory and filename within a narrow change row", async () => {
    const directory = "src/components/saved-workspace";
    const filename = "WorkspaceRestoreWithSeveralConnectedEnvironments.test.tsx";
    const path = `${directory}/${filename}`;
    const openDiff = vi.fn();
    await using _ = await mount(
      <div style={{ width: 264 }}>
        <FileRow
          f={{
            path,
            staged: false,
            unstaged: true,
            conflicted: false,
            untracked: false,
            insertions: 2,
            deletions: 1,
          }}
          staged={false}
          onOpenDiff={openDiff}
          onToggleStage={vi.fn()}
        />
      </div>,
    );
    const directoryLabel = page
      .getByText(`${directory}/`, { exact: true })
      .element() as HTMLElement;
    const filenameLabel = page.getByText(filename, { exact: true }).element() as HTMLElement;
    for (const label of [directoryLabel, filenameLabel]) {
      expect(label.clientWidth).toBeGreaterThan(0);
      expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
      expect(getComputedStyle(label).textOverflow).toBe("ellipsis");
    }
    await page.getByRole("button", { name: `Open full diff for ${path}` }).click();
    expect(openDiff).toHaveBeenCalledWith(expect.objectContaining({ path }));
  });

  it("routes a change-row diff through its injected environment API", async () => {
    const diff = vi.fn().mockResolvedValue({ patch: "@@ -1 +1 @@\n-old\n+new" });
    const remoteApi = { git: { diff } } as unknown as NativeApi;
    const file: GitStatusFile = {
      path: "src/remote.ts",
      staged: false,
      unstaged: true,
      conflicted: false,
      untracked: false,
      insertions: 1,
      deletions: 1,
    };

    await using _ = await mount(
      <GitApiProvider api={remoteApi} scopeKey="remote-environment:/workspace">
        <FileRow
          cwd="/workspace"
          f={file}
          staged={false}
          onOpenDiff={vi.fn()}
          onToggleStage={vi.fn()}
          onDiscard={vi.fn()}
        />
      </GitApiProvider>,
    );

    await page.getByRole("button", { name: "Preview inline diff for src/remote.ts" }).click();
    await vi.waitFor(() =>
      expect(diff).toHaveBeenCalledWith({ cwd: "/workspace", path: file.path }),
    );
    expect(document.body.textContent).toContain("new");
  });

  it("transitions repository pull requests through provider-backed state filters", async () => {
    const project = {
      id: ProjectId.make("remote-pr-project"),
      environmentId: EnvironmentId.make("remote-pr-environment"),
      name: "Example",
      cwd: "/workspace",
      defaultModelSelection: null,
      expanded: true,
      scripts: [],
    } satisfies Project;
    const capabilities = {
      provider: "azure-devops" as const,
      diff: true,
      create: true,
      actions: ["enable_auto_merge", "disable_auto_merge", "edit_pull_request"] as const,
      mergeMethods: ["merge", "squash"] as const,
    };
    const pullRequest = (state: "open" | "merged") => ({
      provider: "azure-devops" as const,
      number: state === "merged" ? 42 : 41,
      title: state === "merged" ? "Merged provider result" : "Open provider result",
      url: `https://github.com/tabs/example/pull/${state === "merged" ? 42 : 41}`,
      baseBranch: "main",
      headBranch: `feature/${state}`,
      state,
      body: "Pull request description for review.",
      headSha: "f00d1234abcd",
      checks: [
        { name: "Unit tests", workflowName: "CI", status: "completed", conclusion: "success" },
        { name: "Lint", workflowName: "CI", status: "completed", conclusion: "failure" },
      ],
      files: [
        {
          path: "src/review.ts",
          status: "modified" as const,
          additions: 1,
          deletions: 0,
          patch: null,
          patchTruncated: false,
        },
      ],
      commits: [{ sha: "abcdef123", subject: "Update review workflow", authors: [] }],
    });
    const listPullRequests = vi.fn().mockImplementation(({ state }: { state?: string }) =>
      Promise.resolve({
        pullRequests: [pullRequest(state === "merged" ? "merged" : "open")],
        hasMore: false,
        capabilities,
      }),
    );
    const mutatePullRequest = vi.fn().mockResolvedValue({ pullRequest: pullRequest("open") });
    const label = "ReleaseBlockedByUpstreamWorkspaceConfiguration".repeat(4);
    const listFilteredPullRequests = vi.fn().mockResolvedValue({
      entries: [
        {
          ...pullRequest("open"),
          isDraft: false,
          labels: [{ name: label }],
          additions: 0,
          deletions: 0,
        },
      ],
      truncated: false,
    });
    const api = {
      pullRequests: {
        list: listFilteredPullRequests,
        filesViewed: vi.fn().mockResolvedValue({ files: [], truncated: false }),
        reviewGuide: vi
          .fn()
          .mockResolvedValue({ guide: null, run: null, currentHeadSha: "f00d1234abcd" }),
        listReviewEvidence: vi
          .fn()
          .mockResolvedValue({ items: [], currentHeadSha: "f00d1234abcd" }),
        listReviewWorkflow: vi.fn().mockResolvedValue({ runs: [], currentHeadSha: "f00d1234abcd" }),
      },
      git: {
        listPullRequests,
        mutatePullRequest,
        resolvePullRequest: vi.fn().mockResolvedValue({
          pullRequest: pullRequest("open"),
          capabilities,
        }),
      },
    } as unknown as NativeApi;
    vi.mocked(environmentApi).mockResolvedValue(api);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await using _ = await mount(
      <RegistryProvider
        initialValues={[
          [projectsAtom, [project]],
          [
            serverConfigAtom,
            {
              environment: { environmentId: project.environmentId },
              settings: { reviewGuidesEnabled: true },
            } as ServerConfig,
          ],
        ]}
      >
        <QueryClientProvider client={queryClient}>
          <GitApiProvider api={api} scopeKey="remote-pr-environment">
            <div className="git-content-scroll h-96 overflow-y-auto">
              <PRsPanel
                cwd="/workspace"
                environmentId="remote-pr-environment"
                branchName="feature/open"
                onOpenCreatePR={vi.fn()}
              />
              <div className="h-screen" aria-hidden="true" />
            </div>
          </GitApiProvider>
        </QueryClientProvider>
      </RegistryProvider>,
    );

    await page.getByRole("radio", { name: "All repository PRs" }).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Open provider result"));
    const filters = page.getByRole("button", { name: /^Filter pull requests/ });
    await expect
      .element(page.getByRole("combobox", { name: "Draft filter" }))
      .not.toBeInTheDocument();
    await filters.click();
    await expect.element(page.getByRole("combobox", { name: "Draft filter" })).toBeVisible();
    await page.getByRole("radio", { name: "Mine" }).click();
    await vi.waitFor(() =>
      expect(listFilteredPullRequests).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: project.id, involvement: "authored" }),
      ),
    );
    await userEvent.keyboard("{Escape}");
    await expect.element(filters).toHaveFocus();
    await page.getByRole("button", { name: "More actions for pull request 41" }).click();
    await page.getByRole("button", { name: "Enable auto-merge…" }).click();
    await page.getByRole("button", { name: "Enable auto-merge", exact: true }).click();
    await vi.waitFor(() =>
      expect(mutatePullRequest).toHaveBeenCalledWith({
        cwd: "/workspace",
        reference: "41",
        action: "enable_auto_merge",
        mergeMethod: "squash",
      }),
    );
    const detailsButton = page.getByRole("button", { name: "Details" });
    const scroll = detailsButton.element().closest<HTMLElement>(".git-content-scroll")!;
    scroll.style.width = "360px";
    const rowLabel = page.getByText(label, { exact: true });
    await expect.element(rowLabel).toBeVisible();
    expect(rowLabel.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      detailsButton.element().getBoundingClientRect().left,
    );
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);
    scroll.style.removeProperty("width");
    detailsButton.element().focus({ preventScroll: true });
    scroll.scrollTop = 48;
    await userEvent.keyboard("{Enter}");
    const detail = page.getByRole("region", { name: "Pull request #41", exact: true });
    const back = detail.getByRole("button", { name: "Back to pull requests" });
    await expect.element(back).toHaveFocus();
    expect(scroll.scrollTop).toBe(0);
    await expect
      .element(detail.getByRole("heading", { name: "Open provider result" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("radio", { name: "Merged", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(detail.getByRole("heading", { name: "Description" })).toBeVisible();
    await expect.element(detail.getByText("Pull request description for review.")).toBeVisible();
    const summaryLayout = detail.element().querySelector<HTMLElement>(".git-pr-summary")!;
    scroll.style.width = "880px";
    expect(getComputedStyle(summaryLayout).gridTemplateColumns.split(" ")).toHaveLength(2);
    scroll.style.width = "480px";
    expect(getComputedStyle(summaryLayout).gridTemplateColumns.split(" ")).toHaveLength(1);
    scroll.style.removeProperty("width");
    const summary = detail.getByRole("tab", { name: "Summary" });
    const evidenceTab = detail.getByRole("tab", { name: "Evidence" });
    const indicatorColors = new Set<string>();
    for (const theme of ["tabs-light", "true-black"]) {
      scroll.dataset.theme = theme;
      await evidenceTab.click();
      await expect.element(evidenceTab).toHaveAttribute("aria-selected", "true");
      await expect.element(summary).toHaveAttribute("aria-selected", "false");
      const tab = evidenceTab.element();
      const indicator = getComputedStyle(tab, "::after");
      expect(indicator.height).toBe("3px");
      const tabBounds = tab.getBoundingClientRect();
      const iconBounds = tab.querySelector("svg")!.getBoundingClientRect();
      const labelBounds = tab.querySelector("span")!.getBoundingClientRect();
      expect(
        iconBounds.left - (tabBounds.left + Number.parseFloat(indicator.left)),
      ).toBeGreaterThanOrEqual(10);
      expect(
        tabBounds.right - Number.parseFloat(indicator.right) - labelBounds.right,
      ).toBeGreaterThanOrEqual(10);
      indicatorColors.add(indicator.backgroundColor);
      expect(getComputedStyle(summary.element(), "::after").content).toBe("none");
      const evidence = detail.getByRole("region", { name: "Review evidence" });
      await expect.element(evidence.getByText("No evidence attached yet.")).toBeVisible();
      const dropZone = evidence.getByRole("group", { name: "Add review evidence" });
      await expect.element(dropZone.getByText("Drag and drop evidence here")).toBeVisible();
      expect(getComputedStyle(dropZone.element()).borderTopStyle).toBe("dashed");
      await expect
        .element(dropZone.getByRole("button", { name: "Choose screenshot or test log" }))
        .toBeEnabled();
      await expect.element(detail.getByRole("button", { name: "New workflow" })).toBeEnabled();
    }
    expect(indicatorColors.size).toBe(2);
    delete scroll.dataset.theme;
    await summary.click();
    summary.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    const code = detail.getByRole("tab", { name: "Code" });
    await expect.element(code).toHaveFocus();
    await expect.element(code).toHaveAttribute("aria-selected", "true");
    const files = detail.getByRole("region", { name: "Changed files" });
    await expect.element(files.getByRole("button", { name: /src\/review\.ts/ })).toBeVisible();
    await expect.element(files.getByText("review.ts", { exact: true })).toBeVisible();
    await expect.element(files.getByRole("progressbar", { name: "Viewed files" })).toBeVisible();
    await detail.getByRole("tab", { name: "Guide" }).click();
    await expect
      .element(detail.getByRole("button", { name: "Write a review guide" }))
      .toBeEnabled();
    await detail.getByRole("tab", { name: "Checks" }).click();
    await expect
      .element(detail.getByRole("heading", { name: "1 of 2 checks failed" }))
      .toBeVisible();
    const failed = detail.getByRole("button", { name: "Failed (1)" });
    await failed.click();
    await expect.element(failed).toHaveAttribute("aria-pressed", "true");
    await expect.element(detail.getByText("Unit tests", { exact: true })).not.toBeInTheDocument();
    await detail.getByRole("tab", { name: "Activity" }).click();
    await expect.element(detail.getByText("No reviews or comments yet.")).toBeVisible();
    await expect.element(detail.getByLabelText("Add review feedback")).toBeVisible();
    await detail.getByRole("tab", { name: "Commits" }).click();
    await expect
      .element(detail.getByRole("list", { name: "Commits" }).getByText("Update review workflow"))
      .toBeVisible();
    await summary.click();
    await page.getByRole("button", { name: "Edit title and description" }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Updated provider title");
    await page.getByRole("textbox", { name: "Description" }).fill("Updated provider description");
    await page.getByRole("button", { name: "Save changes" }).click();
    await vi.waitFor(() =>
      expect(mutatePullRequest).toHaveBeenCalledWith({
        cwd: "/workspace",
        reference: "41",
        action: "edit_pull_request",
        title: "Updated provider title",
        body: "Updated provider description",
      }),
    );
    await back.click();
    await expect.element(detailsButton).toHaveFocus();
    expect(scroll.scrollTop).toBe(48);
    await expect.element(page.getByRole("radio", { name: "All repository PRs" })).toBeChecked();
    await expect.element(filters).toHaveAccessibleName("Filter pull requests, 1 active");
    await filters.click();
    await expect.element(page.getByRole("radio", { name: "Mine" })).toBeChecked();
    await page.getByRole("radio", { name: "Everyone" }).click();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("radio", { name: "Merged", exact: true }).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Merged provider result"));
    expect(listPullRequests).toHaveBeenCalledWith({
      cwd: "/workspace",
      state: "merged",
      limit: 20,
    });
  });

  it("pins classic GitHub review actions and keeps ordinary discussion comments available", async () => {
    const firstHead = "a".repeat(40);
    const newHead = "b".repeat(40);
    let headSha = firstHead;
    const capabilities = {
      provider: "github" as const,
      diff: true,
      create: true,
      search: true,
      actions: ["comment", "approve", "request_changes", "inline_comment"] as const,
      mergeMethods: ["merge", "squash"] as const,
    };
    const current = () => ({
      provider: "github" as const,
      number: 17,
      title: "Review the displayed revision",
      url: "https://github.com/tabs/example/pull/17",
      baseBranch: "main",
      headBranch: "feature/review",
      state: "open" as const,
      headSha,
      files: [
        {
          path: "component.ts",
          status: "modified" as const,
          additions: 1,
          deletions: 1,
          patch: "@@ -1 +1 @@\n-previous\n+next",
          patchTruncated: false,
        },
      ],
    });
    const mutatePullRequest = vi.fn(async () => ({ pullRequest: current() }));
    const api = {
      git: {
        environment: () => Promise.resolve(environment(true)),
        listPullRequests: vi.fn(async () => ({
          pullRequests: [current()],
          hasMore: false,
          capabilities,
        })),
        resolvePullRequest: vi.fn(async () => ({ pullRequest: current(), capabilities })),
        mutatePullRequest,
      },
    } as unknown as NativeApi;
    vi.mocked(environmentApi).mockResolvedValue(api);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await using _ = await mount(
      <QueryClientProvider client={queryClient}>
        <GitApiProvider api={api} scopeKey="github-review-environment">
          <PRsPanel
            cwd="/workspace"
            environmentId="github-review-environment"
            branchName="feature/review"
            onOpenCreatePR={vi.fn()}
          />
        </GitApiProvider>
      </QueryClientProvider>,
    );

    await page.getByRole("button", { name: "Details" }).click();
    const detail = page.getByRole("region", { name: "Pull request #17", exact: true });
    await detail.getByRole("tab", { name: "Code" }).click();
    await detail.getByRole("button", { name: "Comment on new line 1" }).click();
    await detail.getByPlaceholder(/Write your review comment/).fill("First revision line.");
    await detail.getByRole("button", { name: "Comment", exact: true }).click();
    await expect.poll(() => mutatePullRequest.mock.calls.length).toBe(1);
    expect(mutatePullRequest).toHaveBeenCalledWith({
      cwd: "/workspace",
      reference: "17",
      action: "inline_comment",
      expectedHeadSha: firstHead,
      body: "First revision line.",
      path: "component.ts",
      line: 1,
      side: "right",
    });
    await detail.getByRole("tab", { name: "Activity" }).click();
    const approve = detail.getByRole("button", { name: "Approve", exact: true });
    await expect.element(approve).toBeEnabled();

    headSha = newHead;
    await queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.includes("pull-request") && queryKey.includes("17"),
    });
    await expect.element(detail.getByText(/The pull request changed/)).toBeVisible();
    await expect.element(approve).toBeDisabled();
    await detail.getByRole("textbox", { name: "Add review feedback" }).fill("Discussion only.");
    await detail.getByRole("button", { name: "Comment", exact: true }).click();
    await expect.poll(() => mutatePullRequest.mock.calls.length).toBe(2);
    expect(mutatePullRequest).toHaveBeenLastCalledWith({
      cwd: "/workspace",
      reference: "17",
      action: "comment",
      body: "Discussion only.",
    });

    await detail.getByRole("button", { name: "Review latest changes" }).click();
    await expect
      .element(detail.getByRole("tab", { name: "Code" }))
      .toHaveAttribute("aria-selected", "true");
    await detail.getByRole("tab", { name: "Activity" }).click();
    await approve.click();
    await expect.poll(() => mutatePullRequest.mock.calls.length).toBe(3);
    expect(mutatePullRequest).toHaveBeenLastCalledWith({
      cwd: "/workspace",
      reference: "17",
      action: "approve",
      body: "",
      expectedHeadSha: newHead,
    });
  });

  it("submits pull request search only when the provider advertises it", async () => {
    const capabilities = {
      provider: "bitbucket" as const,
      diff: true,
      create: true,
      search: true,
      actions: [] as const,
      mergeMethods: ["merge", "squash", "rebase"] as const,
    };
    const pullRequest = {
      provider: "bitbucket" as const,
      number: 7,
      title: "Provider search result",
      url: "https://bitbucket.org/tabs/example/pull-requests/7",
      baseBranch: "main",
      headBranch: "feature/search",
      state: "open" as const,
    };
    const listPullRequests = vi.fn().mockResolvedValue({
      pullRequests: [pullRequest],
      hasMore: false,
      capabilities,
    });
    const api = {
      git: {
        listPullRequests,
        resolvePullRequest: vi.fn().mockResolvedValue({ pullRequest, capabilities }),
      },
    } as unknown as NativeApi;
    vi.mocked(environmentApi).mockResolvedValue(api);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await using _ = await mount(
      <QueryClientProvider client={queryClient}>
        <GitApiProvider api={api} scopeKey="bitbucket-pr-environment">
          <PRsPanel
            cwd="/workspace"
            environmentId="bitbucket-pr-environment"
            branchName="feature/search"
            onOpenCreatePR={vi.fn()}
          />
        </GitApiProvider>
      </QueryClientProvider>,
    );

    await page.getByRole("radio", { name: /^(All repository PRs|Repository)$/ }).click();
    await page.getByRole("combobox", { name: "Search pull requests" }).fill('fix "auth"');
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await vi.waitFor(() =>
      expect(listPullRequests).toHaveBeenCalledWith({
        cwd: "/workspace",
        state: "all",
        limit: 20,
        query: 'fix "auth"',
      }),
    );
  });
});

it("Git setup failures show Retry instead of an endless loading animation", async () => {
  const retry = vi.fn();
  const screen = await render(
    <GitEnvironmentGate
      environment={undefined}
      isRepo={undefined}
      isLoading={false}
      initPending={false}
      onInitRepo={vi.fn()}
      error="Git environment request failed"
      onRetry={retry}
    >
      <div>Workspace</div>
    </GitEnvironmentGate>,
  );
  await expect.element(screen.getByText("Couldn’t load Git")).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(retry).toHaveBeenCalledOnce();
  await screen.unmount();
});

function LiveChanges({ overview = false }: { overview?: boolean }) {
  const { data } = useQuery(gitStatusQueryOptions("/workspace", "test"));
  if (overview)
    return (
      <OverviewPanel
        cwd="/workspace"
        repoName="workspace"
        statusData={data ?? null}
        environmentData={environment(false)}
        branchList={null}
        commits={[]}
        onOpenDiff={vi.fn()}
        onGoToChanges={vi.fn()}
        onGoToAccounts={vi.fn()}
        onGoToDivergence={vi.fn()}
        onOpenSignIn={vi.fn()}
        onOpenAddRemote={vi.fn()}
        onOpenCreateBranch={vi.fn()}
        onOpenCreatePullRequest={vi.fn()}
        onRunInTerminal={vi.fn()}
        onInitRepo={vi.fn()}
      />
    );
  return (
    <ChangesPanel
      cwd="/workspace"
      statusData={data ?? null}
      onOpenDiff={vi.fn()}
      onOpenStash={vi.fn()}
      onOpenDiscardAll={vi.fn()}
      onRunInTerminal={vi.fn()}
    />
  );
}

describe("Git mutation refresh regression", () => {
  it.each([false, true])(
    "moves an untracked file immediately without navigating (overview=%s)",
    async (overview) => {
      const file = {
        path: "new.ts",
        staged: false,
        unstaged: true,
        untracked: true,
        conflicted: false,
        insertions: 1,
        deletions: 0,
      };
      let staged = false;
      const api = {
        git: {
          status: vi.fn(async () => ({
            staged: { files: staged ? [{ ...file, staged: true, unstaged: false }] : [] },
            unstaged: { files: staged ? [] : [file] },
            conflicted: { files: [] },
          })),
          stageFiles: vi.fn(async () => {
            staged = true;
          }),
          unstageFiles: vi.fn(async () => {
            staged = false;
          }),
        },
      } as unknown as NativeApi;
      vi.mocked(environmentApi).mockResolvedValue(api);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      await using _ = await mount(
        <QueryClientProvider client={client}>
          <GitApiProvider api={api} scopeKey="refresh">
            <LiveChanges overview={overview} />
          </GitApiProvider>
        </QueryClientProvider>,
      );
      await page.getByRole("button", { name: "Stage all", exact: true }).click();
      await expect
        .element(page.getByRole("button", { name: "Unstage new.ts", exact: true }))
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Unstage all", exact: true }).click();
      await expect
        .element(page.getByRole("button", { name: "Stage new.ts", exact: true }))
        .toBeInTheDocument();
      expect(api.git.stageFiles).toHaveBeenCalledWith({ cwd: "/workspace", paths: ["new.ts"] });
      expect(api.git.unstageFiles).toHaveBeenCalledWith({ cwd: "/workspace", paths: ["new.ts"] });
      client.clear();
    },
  );

  it("shows and searches old tag metadata even when it is outside recent history", async () => {
    const api = {
      git: {
        listTags: vi.fn().mockResolvedValue({
          tags: [{ name: "v0.1.0", sha: "abc1234", subject: "First useful release" }],
        }),
        listWorkflowRuns: vi.fn().mockResolvedValue({ hasWorkflows: false, runs: [] }),
      },
    } as unknown as NativeApi;
    vi.mocked(environmentApi).mockResolvedValue(api);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await using _ = await mount(
      <QueryClientProvider client={client}>
        <GitApiProvider api={api} scopeKey="tags">
          <TagsPanel cwd="/workspace" commits={[]} onOpenDraftRelease={vi.fn()} />
        </GitApiProvider>
      </QueryClientProvider>,
    );
    await expect
      .element(page.getByText("First useful release", { exact: true }))
      .toBeInTheDocument();
    await page.getByRole("textbox").fill("First useful");
    await expect.element(page.getByRole("button", { name: "Copy tag v0.1.0" })).toBeInTheDocument();
    client.clear();
  });
});
