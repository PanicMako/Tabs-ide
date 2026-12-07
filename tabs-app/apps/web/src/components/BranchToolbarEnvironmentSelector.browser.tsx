import "../index.css";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { openComposerHostPicker } from "~/lib/composerControls";
import { pickBalancedComposerMachine } from "~/lib/loadBalancing";
import type { Project } from "~/types";
import {
  BranchToolbarEnvironmentSelectorCurrent as BranchToolbarEnvironmentSelector,
  connectedComposerMachines,
} from "./BranchToolbarEnvironmentSelector";

const machines = vi.hoisted(
  () =>
    new Map([
      ["local", { label: "Local", kind: "tabs" }],
      ["tabs-devbox", { label: "Tabs devbox", kind: "tabs" }],
      ["worker", { label: "T3", kind: "t3" }],
    ]),
);
vi.mock("~/connection/environmentApiRegistry", () => ({
  connectedEnvironmentIds: () => [...machines.keys()],
  environmentConfig: (id: string) => ({
    environment: { environmentId: id, label: machines.get(id)?.label },
  }),
  environmentKind: (id: string) => machines.get(id)?.kind,
  onEnvironmentApiRegistryEvent: () => () => {},
}));

function createProject(environmentId: string): Project {
  return {
    id: ProjectId.make(`repo-${environmentId}`),
    name: "Repo",
    environmentId: EnvironmentId.make(environmentId),
    cwd: `/${environmentId}/repo`,
    defaultModelSelection: null,
    expanded: true,
    scripts: [],
    repositoryIdentity: {
      canonicalKey: "example.com/team/repo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://example.com/team/repo.git",
      },
    },
  };
}

it("offers T3 beside Tabs in composer.host and excludes it from automatic spreading", async () => {
  const local = createProject("local");
  const tabs = createProject("tabs-devbox");
  const worker = createProject("worker");
  const projects = [local, tabs, worker, createProject("refused-worker")];
  const options = connectedComposerMachines(local, projects);
  const weights = { local: 0, "tabs-devbox": 1, worker: 100 };

  expect(pickBalancedComposerMachine(false, options, weights, 0.99)).toBeNull();
  expect(pickBalancedComposerMachine(true, options, weights, 0.99)?.project).toBe(tabs);
  expect(
    pickBalancedComposerMachine(true, options, { ...weights, "tabs-devbox": 0 }, 0.99),
  ).toBeNull();

  const onChange = vi.fn(async (_project: Project) => {});
  const view = await render(
    <BranchToolbarEnvironmentSelector
      project={local}
      projects={projects}
      locked={false}
      onChange={onChange}
    />,
  );
  try {
    expect(onChange).not.toHaveBeenCalled();
    expect(openComposerHostPicker()).toBe(true);
    await expect.element(page.getByRole("option", { name: "Tabs devbox" })).toBeVisible();
    await page.getByRole("option", { name: "T3", exact: true }).click();
    expect(onChange).toHaveBeenCalledExactlyOnceWith(worker);

    await view.rerender(
      <BranchToolbarEnvironmentSelector
        project={worker}
        projects={projects}
        locked
        onChange={onChange}
      />,
    );
    await expect.element(page.getByRole("combobox", { name: "Run on machine" })).toBeDisabled();
    expect(openComposerHostPicker()).toBe(false);
  } finally {
    await view.unmount();
  }
});
