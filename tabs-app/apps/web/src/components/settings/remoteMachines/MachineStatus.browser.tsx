import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MachineStatus } from "./MachineStatus";
import { useMachines } from "./useMachines";

const connectionError = vi.hoisted(
  () => `Permission denied (publickey). /home/${"worker".repeat(42)}`,
);

const fixture = vi.hoisted(() => ({
  update: vi.fn(async (_patch: unknown) => true),
  settings: {
    loadBalancingEnabled: true,
    loadBalancingWeights: { remote: 20 } as Record<string, number>,
  },
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useSettings: (select: (settings: unknown) => unknown) => select(fixture.settings),
  useUpdateSettings: () => ({ updateSettings: fixture.update }),
}));
vi.mock("~/components/settings/EnvironmentTriageButton", () => ({
  EnvironmentTriageButton: () => null,
}));
vi.mock("~/connection/manualConnections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/manualConnections")>()),
  listManualConnections: async () => [{ environmentId: "remote", label: "Mac mini", kind: "ssh" }],
}));
vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const { Atom } = await import("@tabs/client-runtime/state");
  return {
    ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
    remoteEnvironmentConnectionErrorsAtom: Atom.make(
      new Map([["remote", connectionError]]) as ReadonlyMap<string, string>,
    ),
    remoteEnvironmentConfigsAtom: Atom.make(new Map()),
    connectedEnvironmentIds: () => ["local"],
    environmentKind: () => "tabs",
    environmentConfig: () => null,
    onEnvironmentApiRegistryEvent: () => () => {},
  };
});

function Board() {
  const machines = useMachines();
  return <MachineStatus machines={machines} />;
}

function renderBoard(width = 960) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <div style={{ width, maxWidth: "100%" }}>
        <Board />
      </div>
    </QueryClientProvider>,
  );
}

it("lists this Mac and a saved machine that needs attention, with its real error", async () => {
  const view = await renderBoard();
  try {
    await vi.waitFor(() => expect(document.body.textContent).toContain("Mac mini"));
    expect(document.body.textContent).toContain("Needs attention");
    expect(document.body.textContent).toContain("Permission denied (publickey).");
  } finally {
    await view.unmount();
  }
});

it("aligns the first line of each machine row and centers the switch on its label", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1000, 720);
  const view = await renderBoard();
  try {
    const board = document.querySelector('[data-slot="remote-status"]')!;
    await expect.element(page.getByRole("button", { name: /^Mac mini,/ })).toBeVisible();

    const rows = board.querySelectorAll<HTMLButtonElement>("ul > li > button[aria-expanded]");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(getComputedStyle(row).borderTopLeftRadius).toBe("0px");
      const cells = Array.from(row.children, (cell) => cell.getBoundingClientRect());
      expect(cells).toHaveLength(4);
      expect(cells.slice(1).every((cell) => cell.top === cells[0]?.top)).toBe(true);
    }

    const label = board.querySelector("label")!.getBoundingClientRect();
    const toggle = board.querySelector('[role="switch"]')!.getBoundingClientRect();
    expect(toggle.top + toggle.height / 2).toBeCloseTo(label.top + label.height / 2);
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("keeps the connection and routing explanation readable in a narrow panel", async () => {
  const view = await renderBoard(320);
  try {
    const row = page.getByRole("button", { name: /^Mac mini, Needs attention, excluded/ });
    await expect.element(row).toBeVisible();
    await expect.element(row.getByText("Automatic routing ·")).toBeVisible();
    await expect.element(row.getByText("Not connected", { exact: true })).toBeVisible();
    const cells = row.element().children;
    const connection = cells[1]!.getBoundingClientRect();
    const routing = cells[2]!.getBoundingClientRect();
    expect(routing.top).toBeGreaterThan(connection.bottom);
    expect(row.element().scrollWidth).toBe(row.element().clientWidth);

    await row.click();
    const details = page.getByRole("region", { name: "Mac mini details" });
    const error = details.getByText(connectionError, { exact: true });
    const retry = details.getByRole("button", { name: "Try again with Mac mini" });
    await expect.element(error).toBeVisible();
    await expect.element(retry).toBeEnabled();
    expect(error.element().scrollWidth).toBeLessThanOrEqual(error.element().clientWidth);
    const errorBounds = error.element().getBoundingClientRect();
    const retryBounds = retry.element().getBoundingClientRect();
    expect(errorBounds.right <= retryBounds.left || retryBounds.top >= errorBounds.bottom).toBe(
      true,
    );
  } finally {
    await view.unmount();
  }
});

it("explains routing priority in the expanded row and can restore the default", async () => {
  fixture.settings = { loadBalancingEnabled: true, loadBalancingWeights: { remote: 0 } };
  fixture.update.mockClear();
  const view = await renderBoard();
  try {
    await vi.waitFor(() => expect(document.body.textContent).toContain("Mac mini"));
    const row = page.getByRole("button", { name: /^Mac mini,/ });
    await expect.element(row).toBeVisible();
    await expect.element(page.getByText("Weight", { exact: true })).not.toBeInTheDocument();
    await row.click();
    const details = page.getByRole("region", { name: "Mac mini details" });
    await expect
      .element(details.getByRole("heading", { name: "Connection details" }))
      .toBeVisible();
    const priority = details.getByRole("spinbutton", { name: "Routing priority" });
    await expect.element(priority).toHaveValue(0);
    await expect.element(priority).toHaveAccessibleDescription(/Higher priorities make Tabs pick/);
    await details.getByRole("button", { name: "Restore default priority" }).click();
    await vi.waitFor(() =>
      expect(fixture.update).toHaveBeenCalledWith({ loadBalancingWeights: { remote: 50 } }),
    );
  } finally {
    fixture.settings = { loadBalancingEnabled: true, loadBalancingWeights: { remote: 20 } };
    await view.unmount();
  }
});
