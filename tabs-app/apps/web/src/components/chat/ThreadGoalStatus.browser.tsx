import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThreadGoalStatus } from "./ThreadGoalStatus";

it("offers goal controls while a turn is working", async () => {
  const onCommand = vi.fn(async () => undefined);
  const view = await render(
    <ThreadGoalStatus
      goal={{ objective: "Investigate flaky tests", status: "active" }}
      working
      canPauseOrResume
      disabled={false}
      onCommand={onCommand}
    />,
  );
  try {
    await expect.element(page.getByRole("status")).toHaveTextContent("Pursuing goal");
    await page.getByRole("button", { name: "Pause goal" }).click();
    await expect.poll(() => onCommand.mock.calls[0]).toEqual(["/goal pause"]);
    await page.getByRole("button", { name: "Clear goal" }).click();
    await expect.poll(() => onCommand.mock.calls[1]).toEqual(["/goal clear"]);
  } finally {
    await view.unmount();
  }
});

it("only offers Clear when the goal owner cannot pause or resume", async () => {
  const onCommand = vi.fn(async () => undefined);
  const view = await render(
    <ThreadGoalStatus
      goal={{ objective: "Investigate flaky tests", status: "active" }}
      working
      canPauseOrResume={false}
      disabled={false}
      onCommand={onCommand}
    />,
  );
  try {
    await expect.element(page.getByRole("status")).toHaveTextContent("Pursuing goal");
    await expect.element(page.getByRole("button", { name: "Pause goal" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Clear goal" }).click();
    expect(onCommand).toHaveBeenCalledExactlyOnceWith("/goal clear");
  } finally {
    await view.unmount();
  }
});
