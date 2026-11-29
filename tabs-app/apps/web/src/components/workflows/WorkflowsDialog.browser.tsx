import "../../index.css";
import type { WorkflowRunsUpdate } from "@tabs/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { WorkflowsDialog } from "./WorkflowsDialog";
import { openWorkflows, useWorkflowsStore } from "./workflowsStore";

const calls = vi.hoisted(() => ({
  environmentApi: vi.fn(),
  start: vi.fn(),
  unsubscribe: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi: calls.environmentApi,
}));

async function renderWorkflowDialog() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <button type="button" onClick={() => openWorkflows("dev-server")}>
            Open workflows
          </button>
          <WorkflowsDialog />
        </>
      ),
    }),
    history: createMemoryHistory(),
  });
  return render(<RouterProvider router={router} />);
}

it("opens the chosen environment and enables and starts a workflow there", async () => {
  const snapshot: WorkflowRunsUpdate = {
    workflows: [{ name: "review", version: 1, triggers: [] }],
    runs: [],
    questions: [],
  };
  calls.updateSettings.mockResolvedValue({ workflowsEnabled: true });
  calls.start.mockResolvedValue({ runId: "run:review" });
  calls.environmentApi.mockResolvedValue({
    server: {
      getConfig: async () => ({ settings: { workflowsEnabled: false } }),
      updateSettings: calls.updateSettings,
    },
    workflows: {
      subscribe(receive: (value: WorkflowRunsUpdate) => void) {
        receive(snapshot);
        return calls.unsubscribe;
      },
      start: calls.start,
      get: async () => new Promise(() => {}),
    },
  });

  const view = await renderWorkflowDialog();
  try {
    await page.getByRole("button", { name: "Open workflows" }).click();
    await page.getByRole("button", { name: "Enable workflows" }).click();
    expect(calls.environmentApi).toHaveBeenCalledWith("dev-server");
    expect(calls.updateSettings).toHaveBeenCalledWith({ workflowsEnabled: true });

    await page.getByRole("button", { name: "Start workflow" }).click();
    await page.getByRole("textbox", { name: "Input (JSON)" }).fill('{"change":42}');
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await expect
      .poll(() => calls.start)
      .toHaveBeenCalledWith({
        workflow: "review",
        input: { change: 42 },
        idempotencyKey: expect.any(String),
      });
  } finally {
    await view.unmount();
    useWorkflowsStore.setState({ open: false, environmentId: null });
  }
  expect(calls.unsubscribe).toHaveBeenCalledOnce();
});

it.each([true, false])(
  "locks the workflow setting when its effective value is %s",
  async (enabled) => {
    calls.updateSettings.mockClear();
    calls.environmentApi.mockResolvedValue({
      server: {
        getConfig: async () => ({
          settings: { workflowsEnabled: enabled },
          managedPolicy: { organization: "Workflow IT", lockedSettings: ["workflowsEnabled"] },
        }),
        updateSettings: calls.updateSettings,
      },
      workflows: {
        subscribe: () => () => {},
      },
    });

    const view = await renderWorkflowDialog();
    try {
      await page.getByRole("button", { name: "Open workflows" }).click();
      await expect.element(page.getByText("Managed by Workflow IT.")).toBeVisible();
      await expect
        .element(
          page.getByRole("button", { name: enabled ? "Disable workflows" : "Enable workflows" }),
        )
        .toBeDisabled();
      expect(calls.updateSettings).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
      useWorkflowsStore.setState({ open: false, environmentId: null });
    }
  },
);
