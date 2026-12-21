import "../../index.css";
import "./composer/composer-layout.css";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { RuntimeModePicker } from "./RuntimeModePicker";
import { ModeAccessPicker } from "./ModeAccessPicker";

const restrictions = {
  limits: [
    { mode: "auto", reason: "project-settings" },
    { mode: "full-access", reason: "managed-settings" },
  ],
} as const;

it("explains unavailable permissions without moving the user's saved mode", async () => {
  const change = vi.fn();
  const refresh = vi.fn();
  const view = await render(
    <Footer
      runtimeMode="full-access"
      restrictions={{ ...restrictions, onOpen: refresh }}
      onChange={change}
    />,
  );
  try {
    const trigger = page.getByRole("button", { name: "Permissions" });
    await expect.element(trigger).toHaveTextContent("Supervised");
    await trigger.click();
    expect(refresh).toHaveBeenCalledOnce();
    const full = page.getByRole("radio", { name: /Full access/ });
    const auto = page.getByRole("radio", { name: /^Auto Disabled/ });
    await expect.element(full).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(full)
      .toHaveTextContent("Disabled by your organization's Claude settings.");
    await expect.element(auto).toHaveTextContent("Disabled by this project's Claude settings.");
    await expect
      .element(page.getByRole("radio", { name: /Supervised/ }))
      .toHaveAttribute("aria-checked", "true");
    (full.element() as HTMLElement).click();
    expect(change).not.toHaveBeenCalled();
    await page.getByRole("radio", { name: /Auto-accept edits/ }).click();
    expect(change).toHaveBeenCalledExactlyOnceWith("auto-accept-edits");
  } finally {
    await view.unmount();
  }
});

it("uses the same restrictions in compact side chats and refreshes at open", async () => {
  const change = vi.fn();
  const refresh = vi.fn();
  const view = await render(
    <ModeAccessPicker
      interactionMode="default"
      onToggleInteractionMode={() => {}}
      runtimeMode="auto"
      restrictions={{ ...restrictions, onOpen: refresh }}
      onRuntimeModeChange={change}
    />,
  );
  try {
    await page.getByRole("button", { name: /Mode and access: builds, Supervised/ }).click();
    expect(refresh).toHaveBeenCalledOnce();
    const group = page.getByRole("radiogroup", { name: "Access" });
    const auto = group.getByRole("radio", { name: /^Auto Disabled/ });
    await expect.element(auto).toHaveAttribute("aria-disabled", "true");
    (auto.element() as HTMLElement).click();
    expect(change).not.toHaveBeenCalled();
    await group.getByRole("radio", { name: /Supervised/ }).click();
    expect(change).toHaveBeenCalledExactlyOnceWith("approval-required");
  } finally {
    await view.unmount();
  }
});

function Footer({
  width = 740,
  ...props
}: ComponentProps<typeof RuntimeModePicker> & { width?: number }) {
  return (
    <div style={{ width, marginTop: 390 }} className="composer-card" aria-label="Composer">
      <div data-chat-composer-footer="true" className="composer-row">
        <div className="composer-essentials">
          <span className="w-64">Model · builds with</span>
          <span>
            <RuntimeModePicker {...props} />
          </span>
        </div>
        <div className="composer-tools">
          <button type="button" className="w-36">
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

it("unfolds the wide access picker beside the trigger and keeps Send in place", async () => {
  const change = vi.fn();
  const view = await render(<Footer runtimeMode="full-access" onChange={change} />);
  try {
    const trigger = page.getByRole("button", { name: "Permissions" });
    const send = page.getByRole("button", { name: "Send" });
    const glyph = trigger.element().querySelector<HTMLElement>(".composer-access-trigger-icon")!;
    const label = trigger.element().querySelector<HTMLElement>(".composer-access-label")!;
    const idleGlyph = getComputedStyle(glyph).color;
    const idleLabel = getComputedStyle(label).color;
    await page.elementLocator(glyph).hover();
    await expect.poll(() => getComputedStyle(glyph).color).not.toBe(idleGlyph);
    expect(trigger.element().hasAttribute("title")).toBe(false);
    expect(getComputedStyle(trigger.element()).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(label).color).toBe(idleLabel);
    const before = trigger.element().getBoundingClientRect();
    const sendBefore = send.element().getBoundingClientRect();
    await trigger.click();
    const toolbar = page.getByRole("toolbar", { name: "Permissions" });
    const expanded = toolbar.element().getBoundingClientRect();
    expect(expanded.left).toBe(before.left);
    expect(expanded.top).toBe(before.top);
    expect(expanded.right).toBeLessThan(sendBefore.left);
    expect(send.element().getBoundingClientRect().left).toBe(sendBefore.left);
    const fullAccess = toolbar.getByRole("button", { name: "Full access" });
    await expect.element(fullAccess).toHaveFocus();
    await expect.element(fullAccess).toHaveAttribute("aria-pressed", "true");
    const preview = () => toolbar.element().querySelector(".composer-access-preview");
    const auto = toolbar.getByRole("button", { name: "Auto", exact: true });
    await auto.hover();
    await expect.poll(() => preview()?.textContent).toBe("Auto");
    expect(preview()!.getBoundingClientRect().left).toBeGreaterThan(
      auto.element().getBoundingClientRect().right,
    );
    await send.hover();
    await expect.poll(() => preview()?.textContent).toBe("Full access");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(toolbar.getByRole("button", { name: "Supervised" })).toHaveFocus();
    await expect.poll(() => preview()?.textContent).toBe("Supervised");
    expect(change).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(change).toHaveBeenCalledExactlyOnceWith("approval-required");
    await expect.element(trigger).toHaveFocus();
    await expect.element(toolbar).not.toBeInTheDocument();
  } finally {
    await view.unmount();
  }
});

it("keeps the stored mode visible under a managed limit and dismisses on Escape", async () => {
  const change = vi.fn();
  const view = await render(
    <Footer runtimeMode="full-access" maxRuntimeMode="approval-required" onChange={change} />,
  );
  try {
    const trigger = page.getByRole("button", { name: "Permissions" });
    await trigger.click();
    const toolbar = page.getByRole("toolbar", { name: "Permissions" });
    const fullAccess = toolbar.getByRole("button", { name: "Full access" });
    await expect.element(fullAccess).toBeDisabled();
    await expect.element(fullAccess).toHaveAttribute("aria-pressed", "true");
    await expect.element(toolbar.getByRole("button", { name: "Supervised" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    expect(change).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("uses the vertical menu when the other composer controls leave too little room", async () => {
  const change = vi.fn();
  const view = await render(<Footer width={548} runtimeMode="full-access" onChange={change} />);
  try {
    const trigger = page.getByRole("button", { name: "Permissions" });
    await trigger.click();
    await expect.element(page.getByRole("radiogroup", { name: "Permissions" })).toBeVisible();
    await page.getByRole("radio", { name: /Supervised/ }).click();
    expect(change).toHaveBeenCalledExactlyOnceWith("approval-required");
    await expect.element(trigger).toHaveFocus();
  } finally {
    await view.unmount();
  }
});
