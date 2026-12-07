import "../../index.css";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BrowserCaptureDialog } from "./BrowserCaptureDialog";

const settings = vi.hoisted(() => ({
  folder: null as string | null,
  screenshotFolder: null as string | null,
  update: vi.fn(),
}));
vi.mock("../../hooks/useSettings", () => ({
  useSettings: (
    select: (values: {
      browserRecordingFolder: string | null;
      browserScreenshotFolder: string | null;
    }) => unknown,
  ) =>
    select({
      browserRecordingFolder: settings.folder,
      browserScreenshotFolder: settings.screenshotFolder,
    }),
  useUpdateSettings: () => ({ updateSettings: settings.update }),
}));

const artifact = {
  id: "browser-recording-capture-a11ce001",
  tabId: "tab",
  path: "/managed/browser-recording-capture-a11ce001.webm",
  mimeType: "video/webm",
  sizeBytes: 1024,
  createdAt: "2026-12-06T00:00:00.000Z",
};

function bridgeForRecording() {
  return {
    pickFolder: vi.fn().mockResolvedValue("/Users/shared/Recordings"),
    exportBrowserCapture: vi.fn().mockResolvedValue({
      path: "/Users/shared/Recordings/browser-recording-capture-a11ce001.webm",
      originalRetained: false,
    }),
    revealBrowserArtifact: vi.fn().mockResolvedValue(undefined),
  };
}

afterEach(() => {
  settings.folder = null;
  settings.screenshotFolder = null;
  settings.update.mockReset();
});

it("lets the user choose and remember a folder before saving", async () => {
  settings.update.mockResolvedValue(true);
  const bridge = bridgeForRecording();
  const close = vi.fn();
  const view = await render(
    <BrowserCaptureDialog artifact={artifact} bridge={bridge} onClose={close} />,
  );
  const dialog = page.getByRole("dialog", { name: "Recording finished" });
  const saveSection = dialog.getByRole("region", { name: "Save to a folder" });
  const save = saveSection.getByRole("button", { name: "Save recording" });
  const choose = saveSection.getByRole("button", { name: "Change folder…" });
  const remember = saveSection.getByRole("switch", { name: "Remember this folder" });
  await expect.element(save).toBeEnabled();
  await expect.element(save).toHaveAccessibleDescription("Browser captures is the default.");
  await expect.element(choose).toHaveAccessibleDescription("Tabs browser captures");
  await expect.element(remember).toBeDisabled();
  await expect.element(remember).toHaveAccessibleDescription("Choose a custom folder to enable.");
  await expect.element(dialog.getByRole("button", { name: "Copy temporarily" })).toBeEnabled();
  const keep = dialog.getByRole("button", { name: "Keep this video" });
  await expect.element(keep).toBeEnabled();
  await expect
    .element(keep)
    .toHaveAccessibleDescription("Find the recording later in Settings → Worktrees & Storage.");
  const initialHeight = getComputedStyle(saveSection.element()).height;
  await choose.click();
  expect(bridge.pickFolder).toHaveBeenCalledWith({ initialPath: "/managed/" });
  await expect.element(save).toBeEnabled();
  await expect.element(remember).toHaveAccessibleDescription("Use for future recordings.");
  await remember.click();
  await expect.element(remember).toBeChecked();
  await saveSection.getByText("Remember this folder", { exact: true }).click();
  await expect.element(remember).not.toBeChecked();
  (remember.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(remember).toBeChecked();
  expect(settings.update).not.toHaveBeenCalled();
  await expect
    .element(saveSection.getByRole("button", { name: "Change folder…" }))
    .toHaveAccessibleDescription("/Users/shared/Recordings");
  expect(getComputedStyle(saveSection.element()).height).toBe(initialHeight);
  await saveSection
    .getByRole("textbox", { name: "File name (optional)" })
    .fill("Checkout walkthrough");
  await save.click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(bridge.exportBrowserCapture).toHaveBeenCalledWith({
    path: artifact.path,
    action: "save",
    folder: "/Users/shared/Recordings",
    name: "Checkout walkthrough",
  });
  expect(settings.update).toHaveBeenCalledWith({
    browserRecordingFolder: "/Users/shared/Recordings",
  });
  await view.unmount();
});

it("starts with the remembered folder and leaves a failed clipboard export open to retry", async () => {
  settings.folder = "/Users/shared/Previous";
  const bridge = bridgeForRecording();
  bridge.exportBrowserCapture.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  const close = vi.fn();
  const view = await render(
    <BrowserCaptureDialog artifact={artifact} bridge={bridge} onClose={close} />,
  );
  const dialog = page.getByRole("dialog", { name: "Recording finished" });
  await expect.element(dialog.getByText(settings.folder)).toBeVisible();
  await dialog.getByRole("button", { name: "Change folder…" }).click();
  expect(bridge.pickFolder).toHaveBeenCalledWith({ initialPath: settings.folder });
  await expect
    .element(dialog.getByRole("switch", { name: "Remember this folder" }))
    .not.toBeChecked();
  const clipboard = dialog.getByRole("region", { name: "Copy to clipboard" });
  const copy = clipboard.getByRole("button", { name: "Copy temporarily" });
  await expect.element(copy).toHaveAccessibleDescription("Paste the video file within 30 minutes.");
  await copy.click();
  await expect.element(clipboard.getByRole("alert")).toHaveTextContent("Clipboard unavailable");
  expect(close).not.toHaveBeenCalled();
  await copy.click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(bridge.exportBrowserCapture).toHaveBeenLastCalledWith({
    path: artifact.path,
    action: "copy",
  });
  expect(settings.update).not.toHaveBeenCalled();
  await view.unmount();
});

it("saves to a newly chosen folder once while keeping the remembered folder for next time", async () => {
  settings.folder = "/Users/shared/Previous";
  const bridge = bridgeForRecording();
  const close = vi.fn();
  const view = await render(
    <BrowserCaptureDialog artifact={artifact} bridge={bridge} onClose={close} />,
  );
  const dialog = page.getByRole("dialog", { name: "Recording finished" });
  const remember = dialog.getByRole("switch", { name: "Remember this folder" });
  await expect.element(remember).toBeChecked();
  await dialog.getByRole("button", { name: "Change folder…" }).click();
  await expect.element(remember).not.toBeChecked();
  await dialog.getByRole("button", { name: "Save recording" }).click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(bridge.exportBrowserCapture).toHaveBeenCalledWith({
    path: artifact.path,
    action: "save",
    folder: "/Users/shared/Recordings",
  });
  expect(settings.update).not.toHaveBeenCalled();
  await view.unmount();
});

it("keeps all recording choices reachable at desktop and narrow widths", async () => {
  settings.folder = "/Users/shared/projects/a-long-project-folder-with-recordings/Nested";
  const close = vi.fn();
  const bridge = bridgeForRecording();
  const view = await render(
    <BrowserCaptureDialog artifact={artifact} bridge={bridge} onClose={close} />,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Recording finished" });
    for (const width of [1440, 1024, 768, 540, 539, 390, 320]) {
      await page.viewport(width, 750);
      await expect.element(dialog.getByRole("button", { name: "Save recording" })).toBeVisible();
      await expect.element(dialog.getByRole("button", { name: "Copy temporarily" })).toBeVisible();
      const keep = dialog.getByRole("button", { name: "Keep this video" });
      await expect.element(keep).toBeVisible();
      const bounds = dialog.element().getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(width);
      const buttonBounds = (name: string) =>
        dialog.getByRole("button", { name }).element().getBoundingClientRect();
      const save = buttonBounds("Save recording");
      const picker = buttonBounds("Change folder…");
      if (width >= 540) {
        expect(save.top).toBeCloseTo(picker.top);
        expect(save.height).toBeCloseTo(picker.height);
        expect(save.right).toBeCloseTo(buttonBounds("Copy temporarily").right);
        expect(save.right).toBeCloseTo(buttonBounds("Keep this video").right);
      } else {
        const remember = dialog.getByRole("switch", { name: "Remember this folder" });
        expect(save.top).toBeGreaterThan(remember.element().getBoundingClientRect().bottom);
        expect(save.width).toBeCloseTo(picker.width);
      }
    }
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
    expect(bridge.exportBrowserCapture).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
    await page.viewport(1280, 800);
  }
});

it("wraps an export error without pushing the save action out of a narrow dialog", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(320, 600);
  const bridge = bridgeForRecording();
  const error = `Could not save to ${"long-folder-name-".repeat(24)}`;
  bridge.exportBrowserCapture.mockRejectedValueOnce(new Error(error));
  const view = await render(
    <BrowserCaptureDialog artifact={artifact} bridge={bridge} onClose={vi.fn()} />,
  );
  try {
    const dialog = page.getByRole("dialog", { name: "Recording finished" });
    const save = dialog.getByRole("button", { name: "Save recording" });
    await save.click();
    const alert = dialog.getByRole("alert");
    await expect.element(alert).toHaveTextContent(error);
    expect(alert.element().scrollWidth).toBeLessThanOrEqual(alert.element().clientWidth + 1);
    await expect.element(save).toBeEnabled();
    await save.click();
    expect(bridge.exportBrowserCapture).toHaveBeenCalledTimes(2);
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("shows a screenshot’s default destination and copies the image without a folder choice", async () => {
  settings.folder = "/Users/shared/Recordings";
  const bridge = bridgeForRecording();
  bridge.exportBrowserCapture.mockResolvedValueOnce({ path: null, originalRetained: false });
  const close = vi.fn();
  const screenshot = {
    ...artifact,
    id: "browser-screenshot-capture-a11ce001",
    path: "/managed/browser-screenshot-capture-a11ce001.png",
    mimeType: "image/png" as const,
  };
  const view = await render(
    <BrowserCaptureDialog artifact={screenshot} bridge={bridge} onClose={close} />,
  );
  const dialog = page.getByRole("dialog", { name: "Screenshot ready" });
  await expect.element(dialog.getByText("Tabs browser captures")).toBeVisible();
  await expect.element(dialog.getByRole("switch", { name: "Remember this folder" })).toBeDisabled();
  await expect.element(dialog.getByRole("button", { name: "Save screenshot" })).toBeEnabled();
  await expect.element(dialog.getByRole("button", { name: "Keep this image" })).toBeEnabled();
  const copy = dialog.getByRole("button", { name: "Copy image" });
  await expect
    .element(copy)
    .toHaveAccessibleDescription("Paste the image into a message, document, or editor.");
  await copy.click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(bridge.exportBrowserCapture).toHaveBeenCalledWith({
    path: screenshot.path,
    action: "copy",
  });
  expect(bridge.pickFolder).not.toHaveBeenCalled();
  await view.unmount();
});
