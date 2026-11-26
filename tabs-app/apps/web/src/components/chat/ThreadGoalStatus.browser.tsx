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
