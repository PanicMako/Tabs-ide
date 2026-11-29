import "../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EnvironmentId, ProjectId, type WorkspaceFolder } from "@tabs/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ProjectRepositoriesSettings } from "./ProjectRepositoriesSettings";

const api = vi.hoisted(() => ({
  environmentApi: vi.fn(),
  listFolders: vi.fn(),
  scanFolders: vi.fn(),
  browse: vi.fn(),
  dispatchCommand: vi.fn(),
}));
vi.mock("~/connection/environmentApiRegistry", () => ({ environmentApi: api.environmentApi }));

const environmentId = EnvironmentId.make("env:remote");
const projectId = ProjectId.make("project:multi-repository");
const workspaceRoot = "/project";
const nested: WorkspaceFolder = {
  name: "API",
  path: "/project/packages/api",
  state: "git",
  discovered: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.environmentApi.mockResolvedValue({
    workspace: { listFolders: api.listFolders, scanFolders: api.scanFolders },
    filesystem: { browse: api.browse },
    orchestration: { dispatchCommand: api.dispatchCommand },
  });
  api.listFolders.mockResolvedValue({ folders: [nested] });
  api.scanFolders.mockResolvedValue({ folders: [] });
  api.browse.mockResolvedValue({ parentPath: "/", entries: [] });
});

async function mount() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <ProjectRepositoriesSettings
        projectId={projectId}
        environmentId={environmentId}
        workspaceRoot={workspaceRoot}
      />
    </QueryClientProvider>,
  );
}

it("lists folders from the project's environment and refreshes the list on rescan", async () => {
  api.listFolders
    .mockResolvedValueOnce({ folders: [nested] })
    .mockResolvedValueOnce({ folders: [] });
  const view = await mount();
  const list = page.getByRole("list", { name: "Project folders" });
  await expect.element(list.getByText(nested.path)).toBeVisible();
  expect(api.environmentApi).toHaveBeenCalledWith(environmentId);
  expect(api.listFolders).toHaveBeenCalledWith({ projectId });

  await page.getByRole("button", { name: "Rescan repositories" }).click();
  await expect
    .element(page.getByText("No nested repositories or tracked folders found."))
    .toBeVisible();
  // The project root always stays listed; only the nested folder goes away.
  await expect.element(list.getByText("Project root")).toBeVisible();
  await expect.element(list.getByText(nested.path)).not.toBeInTheDocument();
  await view.unmount();
});

it("waits for explicit approval before adding a workspace suggestion and allows removing it", async () => {
  const docs = { name: "Docs", path: "/docs" };
  api.scanFolders.mockResolvedValue({
    folders: [{ ...docs, isGitRepository: false, source: "code-workspace" }],
  });
  api.dispatchCommand
    .mockImplementationOnce(async () => {
      api.listFolders.mockResolvedValue({ folders: [nested, { ...docs, state: "missing" }] });
    })
    .mockImplementationOnce(async () => {
      api.listFolders.mockResolvedValue({ folders: [nested] });
    });
  const view = await mount();
  const suggestion = page.getByRole("button", { name: "Add Docs to the project" });
  await expect.element(suggestion).toBeVisible();
  expect(api.dispatchCommand).not.toHaveBeenCalled();
  await suggestion.click();
  const remove = page.getByRole("button", { name: "Remove Docs from the project" });
  await expect.element(remove).toBeVisible();
  await expect.element(page.getByText("Missing", { exact: true })).toBeVisible();
  await expect.element(suggestion).not.toBeInTheDocument();
  expect(api.dispatchCommand).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ type: "project.meta.update", projectId, trackFolders: [docs] }),
  );

  await remove.click();
  await expect.element(suggestion).toBeVisible();
  expect(api.dispatchCommand).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      type: "project.meta.update",
      projectId,
      untrackFolders: [docs.path],
    }),
  );
  await expect
    .element(page.getByRole("button", { name: "Remove API from the project" }))
    .not.toBeInTheDocument();
  await view.unmount();
});

it("browses the project environment and keeps an unsuccessful add open for correction", async () => {
  api.browse
    .mockResolvedValueOnce({ parentPath: "/", entries: [{ name: "docs", fullPath: "/docs" }] })
    .mockResolvedValue({ parentPath: "/docs", entries: [] });
  api.dispatchCommand
    .mockRejectedValueOnce(new Error("This folder is already tracked."))
    .mockResolvedValueOnce({});
  const view = await mount();
  const open = page.getByRole("button", { name: "Add folder", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Add folder" });
  const path = dialog.getByRole("textbox", { name: "Folder path" });
  await expect.element(path).toHaveFocus();
  await dialog.getByRole("button", { name: "docs", exact: true }).click();
  await expect.element(path).toHaveValue("/docs/");
  await dialog.getByRole("button", { name: "Add folder" }).click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("This folder is already tracked.");
  await path.fill("/guides");
  await userEvent.keyboard("{Enter}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(api.browse).toHaveBeenCalledWith({ cwd: workspaceRoot, partialPath: "../" });
  expect(api.dispatchCommand).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ trackFolders: [{ name: "guides", path: "/guides" }] }),
  );
  await view.unmount();
});
