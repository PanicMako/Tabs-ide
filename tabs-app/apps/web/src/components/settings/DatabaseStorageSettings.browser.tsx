import "../../index.css";
import type { DatabaseStorageStatus } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { DatabaseStorageSettings } from "./DatabaseStorageSettings";

const maintenance = vi.hoisted(() => ({
  subscribeDatabaseStorage:
    vi.fn<(listener: (value: DatabaseStorageStatus) => void) => () => void>(),
  reclaimDatabaseSpace: vi.fn<() => Promise<void>>(),
}));

vi.mock("~/nativeApi", () => ({ ensureNativeApi: () => ({ maintenance }) }));

const status: DatabaseStorageStatus = {
  databaseBytes: 1024 ** 2,
  reclaimableBytes: 1024,
  incrementalVacuumEnabled: true,
  canReclaim: true,
};

it("refreshes the live measurements after a user reclaims unused space", async () => {
  const unsubscribe = vi.fn();
  maintenance.subscribeDatabaseStorage.mockReset();
  maintenance.subscribeDatabaseStorage
    .mockImplementationOnce((listener) => {
      listener(status);
      return unsubscribe;
    })
    .mockImplementationOnce((listener) => {
      listener({ ...status, reclaimableBytes: 0 });
      return unsubscribe;
    });
  maintenance.reclaimDatabaseSpace.mockReset().mockResolvedValue(undefined);
  const view = await render(<DatabaseStorageSettings />);
  await expect.element(page.getByText("1.0 KB", { exact: true })).toBeVisible();
  const button = page.getByRole("button", { name: "Reclaim database space" });
  await button.click();
  expect(maintenance.reclaimDatabaseSpace).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Reclaim space" }).click();
  await expect.element(page.getByText("Database reclaim finished.")).toBeVisible();
  await expect.element(button).toBeDisabled();
  expect(maintenance.reclaimDatabaseSpace).toHaveBeenCalledOnce();
  expect(unsubscribe).toHaveBeenCalledOnce();
  await view.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it("shows database measurements with no reclaim action when the server disallows it", async () => {
  maintenance.subscribeDatabaseStorage.mockReset().mockImplementation((listener) => {
    listener({ ...status, canReclaim: false });
    return () => {};
  });
  const view = await render(<DatabaseStorageSettings />);
  await expect.element(page.getByText("1.0 KB", { exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Reclaim database space" }))
    .not.toBeInTheDocument();
  await view.unmount();
});
