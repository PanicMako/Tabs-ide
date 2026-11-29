import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadId } from "@tabs/contracts";

import { appAtomRegistry } from "./atomRegistry";
import { terminalActions, terminalStateAtom } from "./terminal";

const THREAD_ID = ThreadId.makeUnsafe("thread-1");

describe("terminal atoms", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    appAtomRegistry.set(terminalStateAtom, { terminalStateByThreadId: {} });
  });

  it("opens and splits terminals in the active group", () => {
    terminalActions.setOpen(THREAD_ID, true);
    terminalActions.split(THREAD_ID, "terminal-2");
    const terminal = appAtomRegistry.get(terminalStateAtom).terminalStateByThreadId[THREAD_ID];
    expect(terminal?.terminalOpen).toBe(true);
    expect(terminal?.terminalGroups).toEqual([
      { id: "group-default", terminalIds: ["default", "terminal-2"] },
    ]);
  });

  it("persists a vertical group and keeps older groups horizontal", () => {
    terminalActions.split(THREAD_ID, "terminal-2");
    terminalActions.split(THREAD_ID, "terminal-3", "vertical");
    const persisted = JSON.parse(vi.mocked(localStorage.setItem).mock.lastCall![1]);
    const state = persisted.terminalStateByThreadId[THREAD_ID];
    expect(state.terminalGroups).toEqual([
      {
        id: "group-default",
        terminalIds: ["default", "terminal-2", "terminal-3"],
        splitDirection: "vertical",
      },
    ]);

    appAtomRegistry.set(terminalStateAtom, persisted);
    terminalActions.new(THREAD_ID, "separate-tab");
    terminalActions.setActive(THREAD_ID, "terminal-2");
    terminalActions.close(THREAD_ID, "terminal-3");
    expect(
      appAtomRegistry.get(terminalStateAtom).terminalStateByThreadId[THREAD_ID]?.terminalGroups,
    ).toEqual([
      { id: "group-default", terminalIds: ["default", "terminal-2"], splitDirection: "vertical" },
      { id: "group-separate-tab", terminalIds: ["separate-tab"] },
    ]);

    terminalActions.split(THREAD_ID, "terminal-4", "horizontal");
    expect(
      appAtomRegistry.get(terminalStateAtom).terminalStateByThreadId[THREAD_ID]?.terminalGroups[0],
    ).toEqual({ id: "group-default", terminalIds: ["default", "terminal-2", "terminal-4"] });
  });

  it("keeps the existing group and orientation when the split limit is reached", () => {
    for (const id of ["terminal-2", "terminal-3", "terminal-4"]) {
      terminalActions.split(THREAD_ID, id, "vertical");
    }
    const state = appAtomRegistry.get(terminalStateAtom);
    terminalActions.split(THREAD_ID, "terminal-5", "horizontal");
    expect(appAtomRegistry.get(terminalStateAtom)).toBe(state);
  });

  it("removes orphaned terminal state", () => {
    terminalActions.setOpen(THREAD_ID, true);
    terminalActions.removeOrphans(new Set());
    expect(
      appAtomRegistry.get(terminalStateAtom).terminalStateByThreadId[THREAD_ID],
    ).toBeUndefined();
  });
});
