import "../index.css";
import "../interface-study.css";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { DesktopExtensionBoundsInput } from "@tabs/contracts";
import { WorkbenchPreview } from "./onboarding/WorkbenchPreview";
import { NotificationHistoryPanel } from "./NotificationHistoryPanel";
import { ExtensionToolSurface } from "./ExtensionToolSurface";
import { useNativeSurfaceOverlaySuspension } from "../nativeSurfaceOverlay";
import { clearNotificationHistory, recordNotification } from "../stores/notificationStore";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { ToastProvider, toastManager } from "./ui/toast";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useParams: () => null,
}));

it("keeps the workspace-facing edge of Labs tool tabs square", async () => {
  const html = document.documentElement;
  const previous = html.getAttribute("data-interface-study");
  const view = await render(
    <div className="study-tool-tab-frame" data-active>
      <button className="study-tool-tab active" role="tab">
        Code
      </button>
    </div>,
  );
  try {
    for (const skin of ["light", "dark"]) {
      html.setAttribute("data-interface-study", skin);
      const style = getComputedStyle(view.container.querySelector("button")!);
      expect(style.borderTopLeftRadius).toBe("12px");
      expect(style.borderTopRightRadius).toBe("12px");
      expect(style.borderBottomRightRadius).toBe("0px");
      expect(style.borderBottomLeftRadius).toBe("0px");
    }
  } finally {
    if (previous === null) html.removeAttribute("data-interface-study");
    else html.setAttribute("data-interface-study", previous);
    await view.unmount();
  }
});

it("keeps onboarding project tabs consistent with the real workspace", async () => {
  const view = await render(
    <div>
      <div data-slot="workspace-project-tab" data-testid="real-tab" className="rounded-t-surface">
        tabs
      </div>
      <WorkbenchPreview />
    </div>,
  );
  try {
    // The setup preview must draw project tabs exactly like the workspace does.
    const real = getComputedStyle(view.container.querySelector('[data-testid="real-tab"]')!);
    const tab = getComputedStyle(
      view.container.querySelector('[aria-label="Explore example projects"] button')!,
    );
    expect(Number.parseFloat(real.borderTopLeftRadius)).toBeGreaterThan(0);
    expect(tab.borderTopLeftRadius).toBe(real.borderTopLeftRadius);
    expect(tab.borderTopRightRadius).toBe(real.borderTopRightRadius);
    expect(tab.borderBottomLeftRadius).toBe("0px");
  } finally {
    await view.unmount();
  }
});

it("suspends native tools while Notification History is open and resumes them on close", async () => {
  const suspend = vi.fn(),
    resume = vi.fn();
  function Harness() {
    useNativeSurfaceOverlaySuspension({
      enabled: true,
      surfaceReady: true,
      onSuspend: suspend,
      onResume: resume,
    });
    return <NotificationHistoryPanel />;
  }
  const view = await render(<Harness />);
  try {
    const trigger = page.getByRole("button", { name: /^Notifications(?: \(\d+ unread\))?$/ });
    await trigger.click();
    await expect.element(page.getByRole("dialog", { name: "Notification history" })).toBeVisible();
    await expect.poll(() => suspend.mock.calls.length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => resume.mock.calls.length).toBe(1);
  } finally {
    await view.unmount();
  }
});

it("keeps long notification messages inside their row at narrow widths", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(320, 550);
  const detail = `sync-error-${"a".repeat(120)}`;
  recordNotification("long-notice", "error", "Provider sync failed", detail);
  const view = await render(<NotificationHistoryPanel />);
  try {
    await page.getByRole("button", { name: /^Notifications(?: \(\d+ unread\))?$/ }).click();
    const dialog = page.getByRole("dialog", { name: "Notification history" });
    const description = dialog.getByText(detail, { exact: true });
    await expect.element(description).toBeVisible();
    const element = description.element();
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
    await dialog.getByRole("button", { name: "Close notification panel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    clearNotificationHistory();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("contains long dialog text and moves actions onto another row when they run out of room", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(720, 640);
  const identifier = `workspace-${"a".repeat(90)}`;
  const detail = `A provider returned ${identifier}.`;
  const view = await render(
    <Dialog defaultOpen>
      <DialogPopup className="max-w-[290px]">
        <DialogHeader>
          <DialogTitle>{identifier}</DialogTitle>
          <DialogDescription>{detail}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button>Save workspace</Button>
          <Button>Open settings</Button>
          <Button>Try again</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>,
  );
  try {
    const dialog = page.getByRole("dialog", { name: identifier });
    const title = dialog.getByRole("heading").element();
    const description = dialog.getByText(detail, { exact: true }).element();
    for (const text of [title, description]) {
      expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
    }
    const save = dialog.getByRole("button", { name: "Save workspace" }).element();
    const retry = dialog.getByRole("button", { name: "Try again" }).element();
    expect(retry.getBoundingClientRect().top).toBeGreaterThan(save.getBoundingClientRect().top);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("keeps toast text, a long action, and dismiss independently reachable", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(320, 550);
  const action = vi.fn();
  const detail = `update-error-${"b".repeat(140)}`;
  const actionLabel = "Retry the provider update using the existing workspace configuration";
  let id: ReturnType<typeof toastManager.add> | undefined;
  const view = await render(
    <ToastProvider>
      <Button
        onClick={() => {
          id = toastManager.add({
            title: "Provider update failed",
            description: detail,
            type: "error",
            actionProps: { children: actionLabel, onClick: action },
            timeout: 60_000,
          });
        }}
      >
        Show notification
      </Button>
    </ToastProvider>,
  );
  try {
    await page.getByRole("button", { name: "Show notification" }).click();
    const retry = page.getByRole("button", { name: actionLabel });
    const dismiss = page.getByRole("button", { name: "Dismiss notification" });
    const description = page.getByText(detail, { exact: true });
    await expect.element(description).toBeVisible();
    const text = description.element();
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth + 1);
    expect(retry.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      dismiss.element().getBoundingClientRect().left,
    );
    await retry.click();
    expect(action).toHaveBeenCalledOnce();
    await dismiss.click();
    await expect.element(description).not.toBeInTheDocument();
  } finally {
    if (id) toastManager.close(id);
    await view.unmount();
    clearNotificationHistory();
    await page.viewport(viewport.width, viewport.height);
  }
});

it.each([false, true])(
  "preserves extension activation around dialogs (loading: %s)",
  async (loading) => {
    const previous = window.desktopBridge;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const hide = vi.fn(async () => {});
    const bounds = vi.fn(async (_input: DesktopExtensionBoundsInput) => {});
    const activate = vi.fn(async () => {
      if (loading) await ready;
    });
    window.desktopBridge = {
      activateExtensionTool: activate,
      setExtensionBounds: bounds,
      hideExtensionTool: hide,
    } as unknown as NonNullable<typeof window.desktopBridge>;
    const view = await render(
      <div style={{ width: 500, height: 300 }}>
        <ExtensionToolSurface
          input={{
            projectId: "audit",
            extensionId: "audit.tool",
            toolId: "main",
            profileId: "default",
          }}
          label="Audit"
          source="exchange"
        />
      </div>,
    );
    let modal: Awaited<ReturnType<typeof render>> | undefined;
    const latestBounds = () => bounds.mock.calls.at(-1)?.[0];
    try {
      if (!loading) await expect.poll(() => latestBounds()?.visible).toBe(true);
      modal = await render(
        <Dialog open>
          <DialogPopup>
            <DialogTitle>Audit modal</DialogTitle>
            <DialogDescription>Overlay probe</DialogDescription>
          </DialogPopup>
        </Dialog>,
      );
      await expect.element(page.getByRole("dialog", { name: "Audit modal" })).toBeVisible();
      // Give overlay detection a turn before completing the pending activation.
      if (loading) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        resolveReady();
      }
      await expect.poll(() => latestBounds()?.visible).toBe(false);
      const activationId = latestBounds()!.activationId;
      view.container.firstElementChild!.setAttribute("style", "width:550px;height:300px");
      await expect.poll(() => latestBounds()?.width).toBe(550);
      expect(latestBounds()?.visible).toBe(false);
      await modal.unmount();
      modal = undefined;
      await expect.poll(() => latestBounds()?.visible).toBe(true);
      expect(latestBounds()?.activationId).toBe(activationId);
      expect(activate).toHaveBeenCalledOnce();
      expect(hide).not.toHaveBeenCalled();
    } finally {
      resolveReady();
      await modal?.unmount();
      await view.unmount();
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    }
  },
);
