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
  open: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ state: { location: { pathname: "/settings" } }, navigate: vi.fn() }),
}));
vi.mock("../lib/openTransferredProject", () => ({
  openTransferredProject: transfer.open,
  selectedTransferDraft: () => null,
}));
vi.mock("./ui/toast", () => ({ toastManager: { add: transfer.toast } }));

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
  const destinationRef = { environmentId: destination, projectId: ProjectId.make("cloned") };
  transfer.add.mockImplementation(async ({ onStarted }) => {
    onStarted();
    return { project: destinationRef, failures: ["example.local — File already exists."] };
  });
  transfer.open.mockRejectedValueOnce(new Error("Destination is still loading"));
  transfer.open.mockResolvedValueOnce({ keptSourceDraft: false });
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
    const cloneProtocol = dialog.getByRole("combobox", { name: "Clone protocol" });
    await expect.element(cloneProtocol).toHaveTextContent("HTTPS");
    (cloneProtocol.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await page.getByRole("option", { name: "SSH", exact: true }).click();
    await expect.element(dialog.getByText("git@example.test:project.git")).toBeVisible();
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
    await expect.element(dialog.getByText("example.local — File already exists.")).toBeVisible();
    await expect.element(dialog.getByText("Destination is still loading")).toBeVisible();
    expect(transfer.add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        source: { environmentId: source, projectId },
        targetId: destination,
        protocol: "ssh",
        selectedPaths: ["example.local"],
      }),
    );
    await dialog.getByRole("button", { name: "Open project" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(transfer.open).toHaveBeenLastCalledWith(
      expect.objectContaining({ destination: destinationRef }),
    );
    expect(transfer.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        description: "example.local — File already exists.",
      }),
    );
  } finally {
    await view.unmount();
  }
});
