import "../index.css";
import "@xterm/xterm/css/xterm.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type TerminalAttachStreamEvent,
  type TerminalSessionSnapshot,
  ThreadId,
} from "@tabs/contracts";
import type { Terminal } from "@xterm/xterm";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  createDefaultThreadTerminalState,
  setThreadActiveTerminal,
  splitThreadTerminal,
} from "../state/terminalTransitions";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { DOCK_TERMINAL_SELECTION_ACTION } from "./dock/dockTerminalSelection";
import type { TerminalContextSelection } from "~/lib/terminalContext";
import {
  RetainedThreadTerminalDrawer,
  ThreadTerminalDrawerHost,
} from "./chat/RetainedThreadTerminalDrawer";

const terminal = vi.hoisted(() => ({
  viewport: null as Terminal | null,
  open: vi.fn(async () => ({ history: "" })),
  observe: vi.fn(
    (
      _input: { threadId: string; terminalId: string },
      _callback: (event: TerminalAttachStreamEvent) => void,
    ) =>
      () => {},
  ),
  resize: vi.fn(async () => {}),
  write: vi.fn(async () => {}),
  showContextMenu: vi.fn(async () => null),
}));

vi.mock("@xterm/xterm", async (importOriginal) => {
  const xterm = await importOriginal<typeof import("@xterm/xterm")>();
  return {
    ...xterm,
    Terminal: class extends xterm.Terminal {
      constructor(options?: ConstructorParameters<typeof xterm.Terminal>[0]) {
        super(options);
        terminal.viewport = this;
      }
    },
  };
});

const mainThread = ThreadId.makeUnsafe("browser-terminal");
const otherThread = ThreadId.makeUnsafe("other-terminal");

function RetainedDrawerFixture() {
  const [threadId, setThreadId] = useState(mainThread);
  const [open, setOpen] = useState(true);
  const terminalState = createDefaultThreadTerminalState();
  return (
    <ThreadTerminalDrawerHost>
      <button
        type="button"
        onClick={() => setThreadId(threadId === mainThread ? otherThread : mainThread)}
      >
        Switch thread
      </button>
      <button type="button" onClick={() => setOpen(!open)}>
        Toggle drawer
      </button>
      <div className="w-[640px]">
        <RetainedThreadTerminalDrawer
          key={threadId}
          threadId={threadId}
          open={open}
          cwd="/workspace"
          height={terminalState.terminalHeight}
          terminalIds={terminalState.terminalIds}
          activeTerminalId={terminalState.activeTerminalId}
          terminalGroups={terminalState.terminalGroups}
          activeTerminalGroupId={terminalState.activeTerminalGroupId}
          focusRequestId={0}
          onNewTerminal={() => {}}
          onActiveTerminalChange={() => {}}
          onCloseTerminal={() => {}}
          onHeightChange={() => {}}
          onAddTerminalContext={() => {}}
        />
      </div>
    </ThreadTerminalDrawerHost>
  );
}

it("keeps the renderer and scoped output subscription when returning to an open drawer", async () => {
  terminal.open.mockClear();
  terminal.observe.mockClear();
  const client = new QueryClient();
  const view = await render(
    <QueryClientProvider client={client}>
      <RetainedDrawerFixture />
    </QueryClientProvider>,
  );
  const renderer = (threadId: string) =>
    document.querySelector(`[data-terminal-thread-id="${threadId}"] .xterm`);
  try {
    await expect.poll(() => terminal.observe.mock.calls.length).toBe(1);
    expect(terminal.observe.mock.calls[0]?.[0]).toEqual({
      threadId: mainThread,
      terminalId: "default",
    });
    const initial = renderer(mainThread);
    expect(initial).not.toBeNull();
    await page.getByRole("button", { name: "Switch thread" }).click();
    await expect.poll(() => terminal.observe.mock.calls.length).toBe(2);
    expect(renderer(mainThread)).toBeNull();
    terminal.observe.mock.calls[0]![1]({
      type: "output",
      threadId: mainThread,
      terminalId: "default",
      data: "Streamed while elsewhere\r\n",
    });
    await page.getByRole("button", { name: "Switch thread" }).click();
    await expect.poll(() => renderer(mainThread) === initial).toBe(true);
    await expect
      .poll(() => renderer(mainThread)?.textContent)
      .toContain("Streamed while elsewhere");
    expect(terminal.open).toHaveBeenCalledTimes(2);
    await page.getByRole("button", { name: "Toggle drawer" }).click();
    await expect.poll(() => renderer(mainThread)).toBeNull();
    await page.getByRole("button", { name: "Toggle drawer" }).click();
    await expect.poll(() => terminal.observe.mock.calls.length).toBe(3);
    expect(renderer(mainThread)).not.toBe(initial);
  } finally {
    await view.unmount();
    client.clear();
  }
});

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi: async () => ({ terminal, contextMenu: { show: terminal.showContextMenu } }),
}));

function DrawerFixture({ onClip }: { onClip?: (selection: TerminalContextSelection) => void }) {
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
        onAddTerminalContext={onClip ?? (() => {})}
        selectionAction={onClip ? DOCK_TERMINAL_SELECTION_ACTION : undefined}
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

it("clips selected Live output with C after a process exits and keeps terminal typing intact", async () => {
  await page.viewport(900, 550);
  terminal.observe.mockClear();
  terminal.write.mockClear();
  terminal.showContextMenu.mockClear();
  const onClip = vi.fn();
  const queryClient = new QueryClient();
  const view = await render(
    <QueryClientProvider client={queryClient}>
      <DrawerFixture onClip={onClip} />
    </QueryClientProvider>,
  );
  try {
    await expect.poll(() => terminal.observe.mock.calls.length).toBe(1);
    const snapshot: TerminalSessionSnapshot = {
      threadId: mainThread,
      terminalId: "default",
      cwd: "/workspace",
      worktreePath: null,
      status: "exited",
      pid: null,
      history: "Run finished\r\nFailed to load a library",
      exitCode: 1,
      exitSignal: null,
      label: "Run locally",
      updatedAt: "2026-12-09T00:00:00Z",
    };
    terminal.observe.mock.calls[0]![1]({ type: "snapshot", snapshot });
    const xterm = terminal.viewport!;
    await expect
      .poll(() => xterm.buffer.active.getLine(1)?.translateToString(true))
      .toBe("Failed to load a library");
    const selectOutput = () => {
      xterm.element!.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
      xterm.select(0, 1, "Failed to load a library".length);
      xterm.focus();
      window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    };
    selectOutput();
    const clip = page.getByRole("button", { name: "Add to clips", exact: true });
    await expect.element(clip).toBeVisible();
    await userEvent.keyboard("c");
    expect(onClip).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        terminalId: "default",
        text: "Failed to load a library",
        lineStart: 2,
      }),
    );
    expect(terminal.write).not.toHaveBeenCalled();
    expect(terminal.showContextMenu).not.toHaveBeenCalled();
    await expect.element(clip).not.toBeInTheDocument();

    await userEvent.keyboard("c");
    await expect.poll(() => terminal.write.mock.calls.length).toBe(1);
    expect(terminal.write).toHaveBeenLastCalledWith(expect.objectContaining({ data: "c" }));
    selectOutput();
    await userEvent.keyboard("{Control>}c{/Control}");
    expect(onClip).toHaveBeenCalledOnce();
    expect(terminal.write).toHaveBeenLastCalledWith(expect.objectContaining({ data: "\u0003" }));

    selectOutput();
    await clip.click();
    expect(onClip).toHaveBeenCalledTimes(2);
    await expect.element(clip).not.toBeInTheDocument();
  } finally {
    await view.unmount();
    queryClient.clear();
  }
});
