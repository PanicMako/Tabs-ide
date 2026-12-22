import "../../../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { MachinesOverview } from "./MachinesOverview";
import { useMachines } from "./useMachines";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

function Overview({ onNavigate }: { onNavigate: (section: string) => void }) {
  const ctrl = useMachines();
  return <MachinesOverview ctrl={ctrl} onNavigate={onNavigate} />;
}

function renderOverview(onNavigate: (section: string) => void = () => undefined, width?: number) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <div data-testid="machines-pane" style={{ width }}>
        <Overview onNavigate={onNavigate} />
      </div>
    </QueryClientProvider>,
  );
}

it("distinguishes offline work from a machine with zero conversations", async () => {
  function OfflineOverview() {
    const ctrl = useMachines();
    const remote = {
      ...ctrl.machines[0]!,
      id: "office-host",
      label: "Studio",
      isThisMac: false,
      kind: "remote" as const,
      state: "offline" as const,
      connected: false,
    };
    return (
      <MachinesOverview
        ctrl={{ ...ctrl, machines: [remote], remotes: [remote] }}
        onNavigate={() => {}}
      />
    );
  }
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <OfflineOverview />
    </QueryClientProvider>,
  );
  const card = page.getByRole("group", { name: "Studio" });
  await expect.element(card.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect.element(card.getByText("Connect to see its projects.")).toBeVisible();
  await expect.element(card.getByText("None")).not.toBeInTheDocument();
});

it("shows only this Mac and an add card that invites a first machine", async () => {
  await renderOverview(undefined, 228);
  await expect.element(page.getByText(/only this mac for now/i)).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Add a machine" }).first()).toBeVisible();
  await expect.element(page.getByText("Needs attention")).not.toBeInTheDocument();
  const panel = page.getByTestId("machines-pane").element();
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
});

it("the add card and the links go to the right section", async () => {
  const onNavigate = vi.fn();
  await renderOverview(onNavigate);
  await page.getByRole("button", { name: "Add a machine" }).click();
  expect(onNavigate).toHaveBeenLastCalledWith("add");
  await page.getByRole("button", { name: /Let another device in/ }).click();
  expect(onNavigate).toHaveBeenLastCalledWith("host");
  await page.getByRole("button", { name: /Connection health/ }).click();
  expect(onNavigate).toHaveBeenLastCalledWith("status");
});

it("details turns the card over, Escape turns it back, focus follows", async () => {
  await renderOverview();
  const details = page.getByRole("button", { name: /details and actions for this mac/i });
  await expect.element(details).toBeVisible();
  await details.click();
  const back = page.getByRole("button", { name: /back to this mac/i });
  await expect.element(back).toBeVisible();
  await expect.element(back).toHaveFocus();
  // The hidden face cannot be reached by keyboard or screen reader.
  expect(details.element().closest("[inert]")).not.toBeNull();
  await back.click();
  await expect.element(details).toHaveFocus();
  await details.click();
  await expect.element(back).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(details).toHaveFocus();
});
