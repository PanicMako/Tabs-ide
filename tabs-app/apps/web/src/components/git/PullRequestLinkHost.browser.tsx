import "../../index.css";
import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { openPullRequestLink } from "../../lib/openPullRequestLink";
import { PullRequestLinkHost } from "./PullRequestLinkHost";

vi.mock("../../env", () => ({ isElectron: true }));
vi.mock("../../lib/openPullRequestLink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/openPullRequestLink")>()),
  resolvePullRequestLinkTarget: (url: string) => ({
    url,
    environmentId: EnvironmentId.make("test-environment"),
    projectName: "Example",
    reference: { projectId: ProjectId.make("project"), host: "github.com", number: 1 },
  }),
}));
vi.mock("./LinkedPullRequestPanel", () => ({
  LinkedPullRequestPanel: () => <p>Linked pull request</p>,
}));

it("keeps the fallback pull request sheet below caption controls as their size changes", async () => {
  const originalOverlay = Object.getOwnPropertyDescriptor(navigator, "windowControlsOverlay");
  let height = 44;
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: () => ({ x: 0, y: 0, width: window.innerWidth - 160, height }),
  });
  Object.defineProperty(navigator, "windowControlsOverlay", { configurable: true, value: overlay });
  vi.stubGlobal("desktopBridge", { getClientPlatform: () => "win32" });
  const view = await render(<PullRequestLinkHost />);
  try {
    expect(openPullRequestLink("https://github.com/example/repo/pull/1")).toBe(true);
    const dialog = page.getByRole("dialog", { name: "Pull request details" });
    const close = dialog.getByRole("button", { name: "Close" });
    await expect.poll(() => close.element().getBoundingClientRect().top).toBeGreaterThan(height);
    height = 57;
    overlay.dispatchEvent(new Event("geometrychange"));
    await expect.poll(() => close.element().getBoundingClientRect().top).toBeGreaterThan(height);
    expect(dialog.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    await close.click();
    await expect.element(dialog).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    if (originalOverlay) Object.defineProperty(navigator, "windowControlsOverlay", originalOverlay);
    else Reflect.deleteProperty(navigator, "windowControlsOverlay");
    vi.unstubAllGlobals();
  }
});
