import "../../index.css";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ExpandedImageDialog } from "./ExpandedImageDialog";

vi.mock("../../env", () => ({ isElectron: true }));

it("keeps media actions reachable in a zoomed detached conversation", async () => {
  await page.viewport(424, 360);
  const originalOverlay = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  Object.defineProperty(navigator, "windowControlsOverlay", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      visible: true,
      getTitlebarAreaRect: () => ({ x: 0, y: 0, width: window.innerWidth - 110, height: 46 }),
    }),
  });
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  const onClose = vi.fn();
  const view = await render(
    <ExpandedImageDialog
      preview={{ images: [{ src: "blob:recording", name: "Recording", type: "video" }], index: 0 }}
      onClose={onClose}
    />,
  );
  try {
    const close = page.getByRole("button", { name: "Close dialog" });
    const rect = close.element().getBoundingClientRect();
    expect(rect.top >= 46 || rect.right <= window.innerWidth - 110).toBe(true);
    await close.click();
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
    if (originalOverlay) Object.defineProperty(navigator, "windowControlsOverlay", originalOverlay);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
    vi.unstubAllGlobals();
  }
});
