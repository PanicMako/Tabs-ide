import "../../../index.css";
import "./designs/designs.css";
import type {
  GitDiffInput,
  GitDiffResult,
  ProjectId,
  TaskFolder,
  ThreadId,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceListFoldersResult,
} from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { CompanionDiffPanel } from "./CompanionDiffPanel";
const commitSha = "0123456789012345678901234567890123456789";
const projectId = "project" as ProjectId;
const threadId = "task" as ThreadId;
const taskProjectPath = "/tasks/acme/project";
const servicePath = "/tasks/acme/services";
const libraryPath = "/tasks/acme/libraries";
const hasRenderedDiff = (file: string) =>
  document.querySelector(`[data-diff-file-path="src/${file}"]`)?.checkVisibility() ?? false;
const taskFolder: TaskFolder = {
  root: "/tasks/acme",
  anchor: "/workspaces",
  projectId,
  threadId,
  projectRoot: "/workspace",
  projectPath: taskProjectPath,
  projectIsWorktree: true,
  baseRef: "develop",
  branch: "tabs/task",
  repositories: [
    {
      name: "Services",
      repositoryPath: "/services",
      worktreePath: servicePath,
      baseRef: "release",
    },
  ],
};
const target = vi.hoisted(() => ({
  cwd: "/workspace",
  projectCwd: "/workspace",
  threadId: null as ThreadId | null,
}));
const api = vi.hoisted(() => ({
  taskFolder: vi.fn(async (): Promise<TaskFolder | null> => null),
  listFolders: vi.fn(async (): Promise<WorkspaceListFoldersResult> => ({ folders: [] })),
  addTaskFolderRepository: vi.fn(
    async (_input: WorkspaceAddTaskFolderRepositoryInput): Promise<TaskFolder> => taskFolder,
  ),
  diff: vi.fn(
    async (input: GitDiffInput): Promise<Pick<GitDiffResult, "patch" | "stats" | "files">> => ({
      patch: input.commit
        ? "commit 0123456789012345678901234567890123456789\n\n    Add reviewed file\n\ndiff --git a/src/commit.ts b/src/commit.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/commit.ts\n@@ -0,0 +1 @@\n+commit contents\n"
        : "diff --git a/src/demo.ts b/src/demo.ts\nindex 1111111..2222222 100644\n--- a/src/demo.ts\n+++ b/src/demo.ts\n@@ -1 +1,2 @@\n-old\n+new\n+extra\n".replaceAll(
            "demo.ts",
            input.cwd === servicePath
              ? "service.ts"
              : input.cwd === libraryPath
                ? "library.ts"
                : "demo.ts",
          ),
      stats: { filesChanged: 1, insertions: input.commit ? 1 : 2, deletions: input.commit ? 0 : 1 },
    }),
  ),
  getDiffPreview: vi.fn(async (input: { baseRef?: string }) => ({
    sources: [
      {
        kind: "branch-range",
        title: `Changes vs ${input.baseRef ?? "main"}`,
        truncated: true,
        files: [
          { path: "src/branch.ts", previousPath: null, additions: 1, deletions: 0 },
          { path: "README.md", previousPath: null, additions: 5, deletions: 3 },
        ],
        diff: "diff --git a/src/branch.ts b/src/branch.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/branch.ts\n@@ -0,0 +1 @@\n+branch contents\n",
      },
    ],
  })),
  getBranchCommits: vi.fn(async () => ({
    commits: [
      {
        sha: "0123456789012345678901234567890123456789",
        subject: "Add reviewed file",
        committedAt: "2026-11-25T12:00:00Z",
      },
    ],
    truncated: true,
  })),
}));
vi.mock("~/hooks/useActiveProjectTarget", () => ({
  useActiveProjectTarget: () => ({
    projectId: "project",
    projectName: "Project",
    environmentId: "environment",
    ...target,
  }),
}));
vi.mock("../../../connection/environmentApiRegistry", () => ({
  environmentApi: async () => ({
    git: { diff: api.diff },
    review: api,
    workspace: {
      taskFolder: api.taskFolder,
      listFolders: api.listFolders,
      addTaskFolderRepository: api.addTaskFolderRepository,
    },
  }),
}));
vi.mock("~/components/DiffPanel", () => ({ default: () => <p>Completed turn changes</p> }));
beforeEach(() => {
  vi.resetAllMocks();
  target.cwd = "/workspace";
  target.threadId = null;
});

it("lists changed files beside their diffs and keeps layout, wrap, refresh and turns", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <div
        data-companion-design="grouped"
        className="companion-frame"
        style={{ width: 720, height: 600 }}
      >
        <CompanionDiffPanel />
      </div>
    </QueryClientProvider>,
  );
  try {
    const row = page.getByRole("button", { name: /demo\.ts/ });
    await expect.element(row).toBeVisible();
    await expect.element(row).toHaveTextContent("+2");
    await expect.element(row).toHaveTextContent("−1");
    await expect
      .poll(() =>
        document.querySelector("diffs-container")?.shadowRoot?.textContent?.includes("extra"),
      )
      .toBe(true);
    // Jumping to a file scrolls only the diff column, never the panel around it.
    await row.click();
    expect(document.querySelector<HTMLElement>(".companion-frame")!.scrollTop).toBe(0);
    await page.getByRole("button", { name: "Side by side" }).click();
    await expect
      .element(page.getByRole("button", { name: "Side by side" }))
      .toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Wrap long lines" }).click();
    await expect
      .element(page.getByRole("button", { name: "Wrap long lines" }))
      .toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "Refresh changes" }).click();
    await expect.poll(() => api.diff.mock.calls.length).toBe(2);
    await page.getByRole("tab", { name: "By agent turn" }).click();
    await expect.element(page.getByText("Completed turn changes")).toBeVisible();
    expect(page.getByRole("button", { name: "Refresh changes" }).query()).toBeNull();
    await page.getByRole("tab", { name: "Working tree" }).click();
    await expect.element(page.getByRole("button", { name: /demo\.ts/ })).toBeVisible();
    expect(page.getByRole("combobox", { name: "Changes repository" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Add repository" }).query()).toBeNull();
    expect(api.taskFolder).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("adds an eligible repository by its display path and keeps its checkout through a stale folder read", async () => {
  target.cwd = taskProjectPath;
  target.threadId = threadId;
  api.taskFolder.mockResolvedValueOnce(taskFolder);
  api.listFolders.mockResolvedValue({
    folders: [
      { name: "Project root", path: "/workspace/", state: "git" },
      { name: "Services", path: "/services", state: "git" },
      { name: "Plain", path: "/plain", state: "plain" },
      { name: "Missing", path: "/missing", state: "missing" },
      { name: "Outside", path: "/outside", state: "git", worktreeEligible: false },
      { name: "Libraries", path: "/workspace/libs", state: "git", discovered: true },
    ],
  });
  let resolveStaleRead!: (folder: TaskFolder) => void;
  const staleRead = new Promise<TaskFolder>((resolve) => {
    resolveStaleRead = resolve;
  });
  let resolveAddition!: (folder: TaskFolder) => void;
  api.taskFolder.mockReturnValueOnce(staleRead);
  api.addTaskFolderRepository.mockReturnValueOnce(
    new Promise<TaskFolder>((resolve) => {
      resolveAddition = resolve;
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <div
        data-companion-design="grouped"
        className="companion-frame"
        style={{ width: 430, height: 600 }}
      >
        <CompanionDiffPanel threadId={threadId} />
      </div>
    </QueryClientProvider>,
  );
  try {
    const trigger = page.getByRole("button", { name: "Add repository" });
    await expect.element(trigger).toBeVisible();
    expect(api.listFolders).not.toHaveBeenCalled();

    void client.invalidateQueries({ queryKey: ["workspace", "task-folder"] });
    await expect.poll(() => api.taskFolder.mock.calls.length).toBe(2);
    await trigger.click();
    const libraries = page.getByRole("menuitem", { name: /Libraries/ });
    await expect.element(libraries).toBeVisible();
    expect(api.listFolders).toHaveBeenCalledWith({ projectId });
    expect(page.getByRole("menuitem").all()).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(libraries).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Adding Libraries…")).toBeVisible();
    expect(api.addTaskFolderRepository).toHaveBeenCalledExactlyOnceWith({
      projectId,
      threadId,
      repositoryPath: "/workspace/libs",
    });

    resolveAddition({
      ...taskFolder,
      repositories: [
        ...taskFolder.repositories,
        {
          name: "Libraries",
          repositoryPath: "/workspace/libraries",
          worktreePath: libraryPath,
          baseRef: "main",
        },
      ],
    });
    await expect.element(page.getByText("Added Libraries.")).toBeVisible();
    resolveStaleRead(taskFolder);
    await staleRead;
    await expect
      .element(page.getByRole("combobox", { name: "Changes repository" }))
      .toHaveTextContent("Libraries");
    await expect.poll(() => hasRenderedDiff("library.ts")).toBe(true);
    expect(api.diff).toHaveBeenLastCalledWith({ cwd: libraryPath, path: ".", filesOnly: true });
    await trigger.click();
    await expect.element(page.getByText("No other repositories available")).toBeVisible();
  } finally {
    resolveStaleRead(taskFolder);
    resolveAddition(taskFolder);
    await view.unmount();
    client.clear();
  }
});

it("keeps repository adding available when a task has no checkouts and announces an add failure", async () => {
  target.cwd = taskProjectPath;
  target.threadId = threadId;
  api.taskFolder.mockResolvedValueOnce({
    ...taskFolder,
    projectIsWorktree: false,
    repositories: [],
  });
  api.listFolders.mockResolvedValueOnce({
    folders: [{ name: "Libraries", path: "/libraries", state: "git" }],
  });
  api.addTaskFolderRepository.mockRejectedValueOnce(new Error("The workspace is read-only."));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <CompanionDiffPanel threadId={threadId} />
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByText("No repositories", { exact: true })).toBeVisible();
    const trigger = page.getByRole("button", { name: "Add repository" });
    await trigger.click();
    await page.getByRole("menuitem", { name: /Libraries/ }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not add Libraries. The workspace is read-only.");
    await expect.element(trigger).toHaveFocus();
    expect(api.diff).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("reviews a branch range and commit in an ordinary worktree with keyboard navigation", async () => {
  const worktree = "/worktrees/ordinary";
  target.cwd = worktree;
  target.threadId = threadId;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <div
        data-companion-design="grouped"
        className="companion-frame"
        style={{ width: 720, height: 600 }}
      >
        <CompanionDiffPanel />
      </div>
    </QueryClientProvider>,
  );
  try {
    await page.getByRole("tab", { name: "Working tree" }).click();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(page.getByRole("tab", { name: "Branch" })).toHaveFocus();
    await expect.element(page.getByRole("button", { name: /branch\.ts/ })).toBeVisible();
    await page.getByText("+6", { exact: true }).hover();
    const breakdown = page.getByRole("table", { name: "Changed lines by file type" });
    await expect.element(breakdown.getByRole("row", { name: "Docs +5 −3" })).toBeVisible();
    await expect.element(breakdown.getByRole("row", { name: "Total +6 −3" })).toBeVisible();
    await expect.element(page.getByText("Showing the latest 1 commit.")).toBeVisible();
    expect(api.getDiffPreview).toHaveBeenCalledWith({
      cwd: worktree,
      filesOnly: true,
      sourceKind: "branch-range",
    });
    expect(api.getBranchCommits).toHaveBeenCalledWith({ cwd: worktree });
    expect(page.getByRole("combobox", { name: "Changes repository" }).query()).toBeNull();

    await page.getByRole("combobox", { name: "Branch diff scope" }).click();
    await page.getByRole("option", { name: /Add reviewed file/ }).click();
    await expect.element(page.getByRole("button", { name: /commit\.ts/ })).toBeVisible();
    expect(api.diff).toHaveBeenCalledWith({ cwd: worktree, commit: commitSha, filesOnly: true });
    await expect
      .poll(() =>
        document
          .querySelector("diffs-container")
          ?.shadowRoot?.textContent?.includes("commit contents"),
      )
      .toBe(true);

    await page.getByRole("combobox", { name: "Branch diff scope" }).click();
    await page.getByRole("option", { name: "All branch changes" }).click();
    await expect.element(page.getByRole("button", { name: /branch\.ts/ })).toBeVisible();
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("switches the working tree, branch range, and commit to the selected task checkout", async () => {
  target.cwd = taskProjectPath;
  target.threadId = threadId;
  api.taskFolder.mockResolvedValueOnce(taskFolder);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <div
        data-companion-design="grouped"
        className="companion-frame"
        style={{ width: 430, height: 600 }}
      >
        <CompanionDiffPanel threadId={threadId} />
      </div>
    </QueryClientProvider>,
  );
  try {
    const repository = page.getByRole("combobox", { name: "Changes repository" });
    await expect.element(repository).toHaveTextContent("Project");
    await expect.poll(() => hasRenderedDiff("demo.ts")).toBe(true);
    expect(api.taskFolder).toHaveBeenCalledExactlyOnceWith({ projectId, threadId });
    expect(api.diff).toHaveBeenCalledExactlyOnceWith({
      cwd: taskProjectPath,
      path: ".",
      filesOnly: true,
    });

    await repository.click();
    await userEvent.keyboard("{End}{Enter}");
    await expect.element(repository).toHaveFocus();
    await expect.element(repository).toHaveTextContent("Services");
    await expect.poll(() => hasRenderedDiff("service.ts")).toBe(true);
    expect(api.diff).toHaveBeenLastCalledWith({ cwd: servicePath, path: ".", filesOnly: true });

    await page.getByRole("tab", { name: "Branch" }).click();
    await expect.poll(() => hasRenderedDiff("branch.ts")).toBe(true);
    expect(api.getDiffPreview).toHaveBeenCalledExactlyOnceWith({
      cwd: servicePath,
      baseRef: "release",
      filesOnly: true,
      sourceKind: "branch-range",
    });
    await expect
      .poll(() => api.getBranchCommits.mock.calls)
      .toEqual([[{ cwd: servicePath, baseRef: "release" }]]);

    const branchScope = page.getByRole("combobox", { name: "Branch diff scope" });
    await branchScope.click();
    await page.getByRole("option", { name: /Add reviewed file/ }).click();
    await expect.poll(() => hasRenderedDiff("commit.ts")).toBe(true);
    expect(api.diff).toHaveBeenLastCalledWith({
      cwd: servicePath,
      commit: commitSha,
      filesOnly: true,
    });

    await repository.click();
    await page.getByRole("option", { name: "Project" }).click();
    await expect.element(branchScope).toHaveTextContent("Changes vs develop");
    await expect.poll(() => hasRenderedDiff("branch.ts")).toBe(true);
    expect(api.getDiffPreview).toHaveBeenLastCalledWith({
      cwd: taskProjectPath,
      baseRef: "develop",
      filesOnly: true,
      sourceKind: "branch-range",
    });

    await page.getByRole("tab", { name: "By agent turn" }).click();
    await expect.element(page.getByText("Completed turn changes")).toBeVisible();
    expect(repository.query()).toBeNull();
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("uses the child checkout when a task project is a plain folder", async () => {
  target.cwd = taskProjectPath;
  target.threadId = threadId;
  api.taskFolder.mockResolvedValueOnce({ ...taskFolder, projectIsWorktree: false });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await render(
    <QueryClientProvider client={client}>
      <CompanionDiffPanel threadId={threadId} />
    </QueryClientProvider>,
  );
  try {
    await expect.element(page.getByText("Services", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /service\.ts/ })).toBeVisible();
    expect(api.diff).toHaveBeenCalledExactlyOnceWith({
      cwd: servicePath,
      path: ".",
      filesOnly: true,
    });
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("lists the full manifest while reading patches only for nearby and selected files", async () => {
  const files = Array.from({ length: 100 }, (_, index) => ({
    path: `src/file-${String(index).padStart(3, "0")}.ts`,
    previousPath: null,
    additions: 1,
    deletions: 0,
  }));
  const legacyDiff = api.diff.getMockImplementation()!;
  api.diff.mockImplementation(async (input) => {
    if (input.filesOnly) {
      return {
        files,
        patch: "",
        stats: { filesChanged: files.length, insertions: files.length, deletions: 0 },
      };
    }
    if (!input.file) throw new Error("Expected a single-file request");
    const path = input.file.path;
    return {
      patch: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${path} contents\n`,
      stats: { filesChanged: 1, insertions: 1, deletions: 0 },
    };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const mounted = await render(
    <QueryClientProvider client={client}>
      <div
        data-companion-design="grouped"
        className="companion-frame"
        style={{ width: 720, height: 600 }}
      >
        <CompanionDiffPanel />
      </div>
    </QueryClientProvider>,
  );
  try {
    await expect.poll(() => hasRenderedDiff("file-000.ts")).toBe(true);
    const last = files.at(-1)!;
    const seen = () =>
      api.diff.mock.calls.flatMap(([input]) => (input.file ? [input.file.path] : []));
    expect(seen().length).toBeLessThan(20);
    expect(seen()).not.toContain(last.path);
    expect(api.diff.mock.calls[0]?.[0]).toEqual({ cwd: "/workspace", path: ".", filesOnly: true });
    await page.getByRole("button", { name: /file-099\.ts/ }).click();
    await expect.poll(() => seen().includes(last.path)).toBe(true);
    await expect.poll(() => hasRenderedDiff("file-099.ts")).toBe(true);
    await expect
      .element(page.getByRole("button", { name: /file-099\.ts/ }))
      .toHaveAttribute("aria-current", "true");
  } finally {
    api.diff.mockImplementation(legacyDiff);
    await mounted.unmount();
    client.clear();
  }
});
