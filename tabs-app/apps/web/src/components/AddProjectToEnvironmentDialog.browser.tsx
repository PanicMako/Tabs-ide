import "../index.css";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { AddProjectToEnvironmentButton } from "./AddProjectToEnvironmentDialog";

const transfer = vi.hoisted(() => ({
  add: vi.fn(),
  environments: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../env")>()),
  isElectron: true,
}));

vi.mock("../lib/addProjectToEnvironment", () => ({
  addProjectToEnvironment: transfer.add,
  projectTransferEnvironments: transfer.environments,
  verifiedTransferEnvironment: transfer.verify,
  transferErrorMessage: (error: Error) => error.message,
}));

it("copies only files selected from the source and reports failed copies", async () => {
  const source = EnvironmentId.make("source");
  const destination = EnvironmentId.make("destination");
  const projectId = ProjectId.make("project");
  const list = vi.fn(async () => ({
    truncated: false,
    files: [
      { path: ".env", byteLength: 24 },
      { path: "example.local", byteLength: 64 },
      { path: "too-large.bin", byteLength: 2_000_000 },
    ],
  }));
  transfer.environments.mockResolvedValue([
    { environmentId: source, label: "Source" },
    { environmentId: destination, label: "Destination" },
  ]);
  transfer.verify.mockImplementation(async (id: string) =>
    id === source
      ? {
          api: {
            projects: {
              listIgnoredFiles: list,
              transferSource: async () => ({
                remoteUrl: "https://example.test/project.git",
                repositorySubdirectory: "",
              }),
            },
          },
        }
      : { config: { settings: { addProjectBaseDirectory: "/workspace" } } },
  );
  transfer.add.mockImplementation(async ({ onStarted }) => {
    onStarted();
    return ["example.local — File already exists."];
  });
  const view = await render(
    <AddProjectToEnvironmentButton
      project={{
        id: projectId,
        name: "Example",
        cwd: "/repo",
        environmentId: source,
        defaultModelSelection: null,
        expanded: false,
        scripts: [],
      }}
    />,
  );
  try {
    const trigger = page.getByRole("button", { name: "Add Project to Another Environment" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Add Project to Another Environment" });
    await expect
      .element(dialog.getByRole("textbox", { name: "Clone destination folder" }))
      .toHaveValue("/workspace/project");
    await dialog.getByRole("button", { name: "Choose Git-ignored files" }).click();
    const secret = dialog.getByRole("checkbox", { name: ".env", exact: true });
    const selected = dialog.getByRole("checkbox", { name: "example.local", exact: true });
    await expect.element(secret).not.toBeChecked();
    await expect.element(selected).not.toBeChecked();
    await expect.element(dialog.getByRole("checkbox", { name: /too-large.bin/ })).toBeDisabled();
    expect(list).toHaveBeenCalledWith({ environmentId: source, projectId, query: "" });
    (selected.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.element(selected).toBeChecked();
    await dialog.getByRole("button", { name: "Add project", exact: true }).click();
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("File already exists.");
    expect(transfer.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        source: { environmentId: source, projectId },
        targetId: destination,
        selectedPaths: ["example.local"],
      }),
    );
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  } finally {
    await view.unmount();
  }
});
