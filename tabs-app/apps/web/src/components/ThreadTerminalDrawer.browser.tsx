import "../index.css";
import "@xterm/xterm/css/xterm.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThreadId } from "@tabs/contracts";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  createDefaultThreadTerminalState,
  setThreadActiveTerminal,
  splitThreadTerminal,
} from "../state/terminalTransitions";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";

const terminal = vi.hoisted(() => ({
  open: vi.fn(async () => ({ history: "" })),
  onEvent: vi.fn(() => () => {}),
  resize: vi.fn(async () => {}),
  write: vi.fn(async () => {}),
}));

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi: async () => ({ terminal }),
}));

function DrawerFixture() {
  const [state, setState] = useState(createDefaultThreadTerminalState);
  return (
    <div className="h-96 w-[640px]">
      <ThreadTerminalDrawer
        variant="embedded"
        threadId={ThreadId.makeUnsafe("browser-terminal")}
        cwd="/workspace"
        height={state.terminalHeight}
        terminalIds={state.terminalIds}
        activeTerminalId={state.activeTerminalId}
        terminalGroups={state.terminalGroups}
        activeTerminalGroupId={state.activeTerminalGroupId}
        focusRequestId={state.terminalIds.length}
        onSplitTerminal={(direction) =>
          setState((current) =>
            splitThreadTerminal(current, `split-${current.terminalIds.length}`, direction),
          )
        }
        onNewTerminal={() => {}}
        onActiveTerminalChange={(id) => setState((current) => setThreadActiveTerminal(current, id))}
        onCloseTerminal={() => {}}
        onHeightChange={() => {}}
        onAddTerminalContext={() => {}}
      />
    </div>
  );
}

it("splits the focused terminal with the shortcut and switches orientation from the toolbar", async () => {
  const queryClient = new QueryClient();
  const view = await render(
    <QueryClientProvider client={queryClient}>
      <DrawerFixture />
    </QueryClientProvider>,
  );
  try {
    await expect
      .poll(() => document.activeElement?.classList.contains("xterm-helper-textarea"))
      .toBe(true);

    const isMac = /mac/i.test(navigator.platform);
    const shortcut = new KeyboardEvent("keydown", {
      key: "D",
      code: "KeyD",
      shiftKey: true,
      metaKey: isMac,
      ctrlKey: !isMac,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement?.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(true);
    const stacked = page.getByRole("group", { name: "Vertical terminal split" });
    await expect.element(stacked).toBeVisible();
    const splitPanes = Array.from(stacked.element().children);
    expect(splitPanes).toHaveLength(2);
    expect(splitPanes[1]!.getBoundingClientRect().top).toBeGreaterThan(
      splitPanes[0]!.getBoundingClientRect().top,
    );
    expect(terminal.write).not.toHaveBeenCalled();

    await page.getByRole("button", { name: /Split Terminal Horizontally/ }).click();
    const sideBySide = page.getByRole("group", { name: "Horizontal terminal split" });
    await expect.element(sideBySide).toBeVisible();
    const horizontalPanes = Array.from(sideBySide.element().children);
    expect(horizontalPanes).toHaveLength(3);
    expect(horizontalPanes[1]!.getBoundingClientRect().left).toBeGreaterThan(
      horizontalPanes[0]!.getBoundingClientRect().left,
    );
  } finally {
    await view.unmount();
    queryClient.clear();
  }
});
