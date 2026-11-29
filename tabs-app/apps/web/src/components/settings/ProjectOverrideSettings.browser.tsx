import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@tabs/contracts";
import { applyServerSettingsPatch } from "@tabs/shared/serverSettings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { serverConfigAtom } from "~/state/settings";
import { ProjectOverrideSettings } from "./ProjectOverrideSettings";

const primary = vi.hoisted(() => ({
  getConfig: vi.fn<() => Promise<ServerConfig | null>>(async () => null),
  updateSettings: vi.fn(),
}));

vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  ensureNativeApi: () => ({ server: primary }),
}));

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
    await expect.element(page.getByText("Project overrides", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Pull automatically", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Let agents use the browser", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("Review guide model", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Review guide instructions" }))
      .not.toBeInTheDocument();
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

it("edits and restores review guide overrides on the owning environment", async () => {
  const projectId = ProjectId.make("review-project");
  const environmentId = EnvironmentId.make("review-machine");
  const driver = ProviderDriverKind.make("codex");
  const instanceId = ProviderInstanceId.make("remote-codex");
  const provider: ServerProvider = {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "2026-11-28T00:00:00.000Z",
    models: [{ slug: "remote-guide", name: "Remote Guide", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
  const environmentModel = { instanceId, model: "environment-model" };
  const inheritedInstructions = "Review tests first";
  let settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    reviewGuidesEnabled: true,
    reviewGuideModelSelection: environmentModel,
    reviewGuideInstructions: inheritedInstructions,
    providerInstances: { [instanceId]: { driver } },
    projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
  };
  const updateSettings = vi.fn(async (patch: ServerSettingsPatch) => {
    settings = applyServerSettingsPatch(settings, patch);
    return settings;
  });
  remote.api.mockResolvedValue({
    server: {
      getConfig: async () => ({ providers: [provider], settings }),
      updateSettings,
    },
  });

  const view = await render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectOverrideSettings projectId={projectId} environmentId={environmentId} />
    </QueryClientProvider>,
  );
  try {
    const instructions = page.getByRole("textbox", { name: "Review guide instructions" });
    const model = page.getByRole("button", { name: /^Review guide model,/ });
    await expect.element(instructions).toHaveValue(inheritedInstructions);
    await expect.element(model).toHaveAccessibleName("Review guide model, environment-model");

    await model.click();
    await page.getByRole("button", { name: "Remote Guide", exact: true }).click();
    await expect.element(model).toHaveAccessibleName("Review guide model, remote-guide");
    expect(updateSettings).toHaveBeenLastCalledWith({
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: true,
          reviewGuideModelSelection: { instanceId, model: "remote-guide" },
        },
      },
    });

    await page.getByRole("button", { name: "Use text generation model" }).click();
    await expect
      .element(page.getByText("Uses this project's text generation model."))
      .toBeVisible();
    await instructions.fill("  Focus on regressions  ");
    await page.getByRole("button", { name: "Save instructions" }).click();
    await expect.element(instructions).toHaveValue("Focus on regressions");
    expect(updateSettings).toHaveBeenLastCalledWith({
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: true,
          reviewGuideModelSelection: null,
          reviewGuideInstructions: "Focus on regressions",
        },
      },
    });
    await page.getByRole("button", { name: "Use no instructions" }).click();
    await expect.element(instructions).toHaveValue("");
    expect(updateSettings).toHaveBeenLastCalledWith({
      projectSettingsOverrides: {
        [projectId]: {
          defaultAutoPull: true,
          reviewGuideModelSelection: null,
          reviewGuideInstructions: "",
        },
      },
    });

    await page.getByRole("button", { name: "Use environment instructions" }).click();
    await expect.element(instructions).toHaveValue(inheritedInstructions);
    await page.getByRole("button", { name: "Use environment model" }).click();
    await expect.element(model).toHaveAccessibleName("Review guide model, environment-model");
    expect(updateSettings).toHaveBeenLastCalledWith({
      projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
    });
    expect(remote.api).toHaveBeenCalledWith(environmentId);
  } finally {
    await view.unmount();
  }
});

it("restores inherited instructions optimistically for a primary project", async () => {
  const projectId = ProjectId.make("primary-review-project");
  let settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    reviewGuidesEnabled: true,
    reviewGuideInstructions: "Primary instructions",
    projectSettingsOverrides: {
      [projectId]: { defaultAutoPull: true, reviewGuideInstructions: "" },
    },
  };
  const config = () => ({ settings, providers: [] }) as unknown as ServerConfig;
  let finishSave: (() => void) | undefined;
  const inFlight = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  primary.getConfig.mockImplementation(async () => config());
  primary.updateSettings.mockImplementation(async (patch: ServerSettingsPatch) => {
    await inFlight;
    settings = applyServerSettingsPatch(settings, patch);
    return settings;
  });
  const previous = appAtomRegistry.get(serverConfigAtom);
  appAtomRegistry.set(serverConfigAtom, config());
  const view = await render(
    <AppAtomRegistryProvider>
      <ProjectOverrideSettings projectId={projectId} />
    </AppAtomRegistryProvider>,
  );
  try {
    const instructions = page.getByRole("textbox", { name: "Review guide instructions" });
    await expect.element(instructions).toHaveValue("");
    await page.getByRole("button", { name: "Use environment instructions" }).click();
    await expect.element(instructions).toBeDisabled();
    await expect.element(instructions).toHaveValue("Primary instructions");
    expect(primary.updateSettings).toHaveBeenCalledExactlyOnceWith({
      projectSettingsOverrides: { [projectId]: { defaultAutoPull: true } },
    });
    finishSave?.();
    await expect.element(instructions).toBeEnabled();
  } finally {
    finishSave?.();
    await view.unmount();
    appAtomRegistry.set(serverConfigAtom, previous);
  }
});
