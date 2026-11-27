import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { DEFAULT_SERVER_SETTINGS, type EnvironmentId, type ProjectId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectOverrideSettings } from "./ProjectOverrideSettings";

const remote = vi.hoisted(() => ({
  api: vi.fn(),
}));

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi: remote.api,
}));

it("lets a project follow the global setting or answer differently", async () => {
  const view = await render(<ProjectOverrideSettings projectId={"project-1" as ProjectId} />);
  try {
    await expect.element(page.getByText("This project", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Pull automatically", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Let agents use the browser", { exact: true }))
      .toBeVisible();
    // Nothing is overridden yet, so both rows say they follow the global setting.
    await expect.element(page.getByText(/Same as everywhere/).first()).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("uses the project's environment for policy, effective values, and writes", async () => {
  const projectId = "project-1" as ProjectId;
  const environmentId = "other-machine" as EnvironmentId;
  const updateSettings = vi.fn(async () => ({
    ...DEFAULT_SERVER_SETTINGS,
    enableAgentBrowserAccess: false,
    projectAutoPullOverrides: { [projectId]: true },
  }));
  remote.api.mockResolvedValue({
    server: {
      getConfig: async () => ({
        managedPolicy: { organization: "Remote IT", lockedSettings: ["enableAgentBrowserAccess"] },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          enableAgentBrowserAccess: false,
          projectAgentBrowserAccessOverrides: { [projectId]: true },
        },
      }),
      updateSettings,
    },
  });

  const view = await render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectOverrideSettings projectId={projectId} environmentId={environmentId} />
    </QueryClientProvider>,
  );
  try {
    const browserRow = page.getByRole("group", { name: "Let agents use the browser" });
    await expect.element(browserRow).toHaveAccessibleDescription("Managed by Remote IT.");
    const browser = browserRow.getByRole("combobox", {
      name: "Agent browser access in this project",
    });
    await expect.element(browser).toBeDisabled();
    await expect.element(browser).toHaveTextContent("Same as everywhere (off)");

    await page.getByRole("combobox", { name: "Pull automatically in this project" }).click();
    await page.getByRole("option", { name: "On for this project" }).click();
    expect(remote.api).toHaveBeenCalledWith(environmentId);
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
      projectAutoPullOverrides: { [projectId]: true },
    });
  } finally {
    await view.unmount();
  }
});
