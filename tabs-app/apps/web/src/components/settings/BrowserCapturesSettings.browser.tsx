import "../../index.css";
import type { DesktopBrowserCaptureFile } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BrowserCapturesSettings } from "./BrowserCapturesSettings";

const screenshot: DesktopBrowserCaptureFile = {
  name: "browser-screenshot-capture-a11ce001.png",
  sizeBytes: 512,
  kind: "screenshot",
  createdAt: "2026-12-06T00:00:00.000Z",
};
const recording: DesktopBrowserCaptureFile = {
  ...screenshot,
  name: "browser-recording-capture-a11ce002.webm",
  kind: "recording",
  exportId: "export-f36c4be8-c3bf-4d3e-99f0-5e53995863c7",
  folder: "/Users/test/Downloads",
  sizeBytes: 1536,
};

it("only shows selection controls in selection mode and confirms a selected deletion", async () => {
  let captures = [screenshot, recording];
  const bridge = {
    listBrowserCaptures: vi.fn(async () => captures),
    openBrowserCapture: vi.fn().mockResolvedValue(undefined),
    deleteBrowserCaptures: vi.fn(async (keys: readonly string[]) => {
      captures = captures.filter((capture) => !keys.includes(capture.exportId ?? capture.name));
      return { deletedBytes: recording.sizeBytes, deletedCount: 1, errors: [] };
    }),
  };
  const client = new QueryClient();
  const view = await render(
    <QueryClientProvider client={client}>
      <BrowserCapturesSettings bridge={bridge} />
    </QueryClientProvider>,
  );
  const remove = page.getByRole("button", { name: "Delete selected" });
  const select = page.getByRole("button", { name: "Select", exact: true });
  await expect.element(remove).not.toBeInTheDocument();
  await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
  await expect.element(page.getByText("2 captures · 2.0 KB")).toBeVisible();
  const accessibleName = `${recording.name} in ${recording.folder}`;
  await expect.element(page.getByText(recording.folder!)).toBeVisible();
  await page.getByRole("button", { name: `Open ${accessibleName}` }).click();
  expect(bridge.openBrowserCapture).toHaveBeenCalledWith(recording.exportId);
  const checkbox = page.getByRole("checkbox", { name: `Select ${accessibleName}` });
  await select.click();
  await expect.element(remove).toBeDisabled();
  await page.getByText(recording.name, { exact: true }).click();
  await expect.element(checkbox).toBeChecked();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(checkbox).not.toBeInTheDocument();
  await select.click();
  await expect.element(checkbox).not.toBeChecked();
  await checkbox.click();
  await remove.click();
  await expect.element(page.getByRole("alertdialog")).toBeVisible();
  expect(bridge.deleteBrowserCaptures).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(remove).toBeEnabled();
  expect(bridge.deleteBrowserCaptures).not.toHaveBeenCalled();
  await remove.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(page.getByText("Deleted 1 capture and freed 1.5 KB.")).toBeVisible();
  expect(bridge.deleteBrowserCaptures).toHaveBeenCalledExactlyOnceWith([recording.exportId]);
  await expect.element(page.getByText(recording.name)).not.toBeInTheDocument();
  await expect.element(page.getByText(screenshot.name)).toBeVisible();
  await expect.element(remove).not.toBeInTheDocument();
  await expect.element(select).toHaveFocus();
  await view.unmount();
});

it("keeps the recent list short and finds a capture in a large library before previewing it", async () => {
  const inventory = Array.from(
    { length: 1000 },
    (_, index): DesktopBrowserCaptureFile => ({
      ...screenshot,
      name: index === 999 ? "Checkout confirmation.png" : `Screenshot ${index + 1}.png`,
      createdAt: new Date(Date.UTC(2026, 11, 6, 0, 0, -index)).toISOString(),
      ...(index === 999 ? { folder: "/Users/test/Downloads" } : {}),
    }),
  );
  const bridge = {
    listBrowserCaptures: vi.fn(async () => inventory),
    getBrowserCapturePreviewUrl: vi.fn(async () =>
      document.createElement("canvas").toDataURL("image/png"),
    ),
    openBrowserCapture: vi.fn(),
    deleteBrowserCaptures: vi.fn(),
  };
  function Overview() {
    const [open, setOpen] = useState(false);
    return (
      <BrowserCapturesSettings
        bridge={bridge}
        navigation={{ open, onOpen: () => setOpen(true), onBack: () => setOpen(false) }}
      />
    );
  }
  const view = await render(
    <QueryClientProvider client={new QueryClient()}>
      <Overview />
    </QueryClientProvider>,
  );
  const rows = page.getByRole("list", { name: "Saved browser captures" }).getByRole("listitem");
  await expect.element(rows.nth(2)).toBeVisible();
  await expect.element(rows.nth(3)).not.toBeInTheDocument();
  const browse = page.getByRole("button", { name: "Browse all captures" });
  await browse.click();
  const back = page.getByRole("button", { name: "Worktrees & Storage" });
  await expect.element(back).toHaveFocus();
  const filters = page.getByRole("radiogroup", { name: "Capture type" });
  await expect.element(filters.getByRole("radio", { name: "All captures" })).toBeChecked();
  await filters.getByRole("radio", { name: "Recordings" }).click();
  await expect.element(page.getByText("No captures match your search or filter.")).toBeVisible();
  await filters.getByRole("radio", { name: "All captures" }).click();
  await expect.element(page.getByText("1–20 of 1000")).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.element(page.getByText("21–40 of 1000")).toBeVisible();
  await page.getByRole("combobox", { name: "Sort captures" }).click();
  await page.getByRole("option", { name: "Oldest first" }).click();
  await expect.element(rows.first()).toHaveTextContent("Checkout confirmation.png");
  const search = page.getByRole("searchbox", { name: "Search browser captures" });
  await search.fill("checkout downloads");
  await expect.element(page.getByText("1–1 of 1")).toBeVisible();
  expect(bridge.getBrowserCapturePreviewUrl).not.toHaveBeenCalled();
  const opener = page.getByRole("button", { name: /Preview Checkout confirmation.png/ });
  await opener.click();
  await expect
    .element(page.getByRole("img", { name: "Preview of Checkout confirmation.png" }))
    .toBeVisible();
  await expect.element(page.getByRole("dialog").getByText("/Users/test/Downloads")).toBeVisible();
  expect(bridge.getBrowserCapturePreviewUrl).toHaveBeenCalledExactlyOnceWith(
    "Checkout confirmation.png",
  );
  await userEvent.keyboard("{Escape}");
  await expect.element(opener).toHaveFocus();
  await back.click();
  await expect.element(browse).toHaveFocus();
  await expect.element(rows.nth(3)).not.toBeInTheDocument();
  await view.unmount();
});

it("keeps long capture paths and errors inside a narrow library and preview", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(320, 760);
  const capture = {
    ...screenshot,
    name: `${"checkout".repeat(28)}.png`,
    folder: `/Users/test/${"screenshots".repeat(36)}`,
  };
  const error = `Could not open ${capture.folder}/${capture.name}`;
  const bridge = {
    listBrowserCaptures: vi.fn(async () => [capture]),
    getBrowserCapturePreviewUrl: vi.fn(async () =>
      document.createElement("canvas").toDataURL("image/png"),
    ),
    openBrowserCapture: vi.fn().mockRejectedValue(new Error(error)),
    deleteBrowserCaptures: vi.fn(),
  };
  const view = await render(
    <QueryClientProvider client={new QueryClient()}>
      <div style={{ width: 240 }}>
        <BrowserCapturesSettings bridge={bridge} />
      </div>
    </QueryClientProvider>,
  );
  try {
    const library = page.getByRole("region", { name: "Browser captures" });
    await expect.element(library.getByRole("searchbox")).toBeVisible();
    expect(library.element().scrollWidth).toBeLessThanOrEqual(library.element().clientWidth);
    await library.getByRole("button", { name: /^Preview checkout/ }).click();
    const preview = page.getByRole("dialog");
    const openFile = preview.getByRole("button", { name: "Open file" });
    await openFile.click();
    const alert = preview.getByRole("alert");
    await expect.element(alert).toHaveTextContent(error);
    expect(alert.element().scrollWidth).toBeLessThanOrEqual(alert.element().clientWidth);
    const footer = openFile.element().closest('[data-slot="dialog-footer"]')!;
    expect(openFile.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});
