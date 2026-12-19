import {
  EnvironmentId,
  ThreadId,
  type NativeComputerCommand,
  type NativeComputerState,
} from "@tabs/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPrimaryEnvironmentId,
  setPrimaryEnvironmentIdForTesting,
} from "../connection/environmentApiRegistry";
import { appAtomRegistry } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import type { Thread } from "../types";
import {
  physicalInputActivity,
  physicalInputOwner,
  publishPhysicalInput,
  stopPhysicalInput,
  usePhysicalInputStore,
} from "./agentPhysicalInputStore";
import { grantScopeQuestion } from "./threadSurfaceAttachment";

describe("grantScopeQuestion", () => {
  const page = new URL("https://app.test/tenant-1/drafts");
  it("says the whole origin is covered by default", () => {
    expect(grantScopeQuestion({}, page, "Work")).toBe(
      "Allow this conversation to read and act on all pages of https://app.test in the Work profile?",
    );
  });
  it("uses the desktop scope description when present", () => {
    expect(
      grantScopeQuestion(
        { browserPageScopeLabel: "all pages under https://app.test/org/x in the work profile" },
        page,
        "Work",
        "work",
      ),
    ).toBe(
      "Allow this conversation to read and act on all pages under https://app.test/org/x in the Work profile?",
    );
  });
});

describe("physicalInputActivity", () => {
  const grant = (mode: "agent" | "user") => ({ mode }) as never;
  it("reports only agent grants that use or need the foreground", () => {
    expect(physicalInputActivity({ grant: grant("agent"), activity: "foreground" })).toBe(
      "foreground",
    );
    expect(
      physicalInputActivity({ grant: grant("agent"), activity: "background" }),
    ).toBeUndefined();
    expect(physicalInputActivity({ grant: grant("user"), activity: "foreground" })).toBeUndefined();
    expect(physicalInputActivity({ grant: null, activity: "foreground" })).toBeUndefined();
  });
});

describe("physical input across conversations", () => {
  const location = {
    threadId: ThreadId.make("approved-thread"),
    environmentId: EnvironmentId.make("local"),
    projectId: "workspace",
  };
  const grant = {
    window: {
      id: "target",
      app: "Example",
      title: "Document",
      pid: 82,
      frame: { x: 0, y: 0, width: 200, height: 100 },
    },
    selector: "window:approved",
    mode: "agent",
    foreground: true,
  } as const;
  const foreground = { grant, activity: "foreground" } as const;
  const hidden = { visible: false, running: true, available: true };
  const entries = () => Object.values(usePhysicalInputStore.getState().entries);
  const status = vi.fn(
    async (_input: NativeComputerCommand): Promise<NativeComputerState> => foreground,
  );
  const setRunning = (running: boolean, environmentId = location.environmentId) => {
    const thread = {
      id: location.threadId,
      projectId: location.projectId,
      environmentId,
      sidebarWork: { running },
      latestTurn: { state: "running" },
    } as Thread;
    appAtomRegistry.update(readModelStateAtom, (state) => ({ ...state, threads: [thread] }));
  };
  const original = appAtomRegistry.get(readModelStateAtom);
  beforeEach(() => {
    vi.useFakeTimers();
    status.mockReset();
    setRunning(true);
  });
  afterEach(() => {
    publishPhysicalInput(location, { grant: null }, status, hidden);
    appAtomRegistry.set(readModelStateAtom, original);
    vi.useRealTimers();
  });

  it("opens only the exact project and environment, including legacy desktop IDs", () => {
    const primary = getPrimaryEnvironmentId();
    const thread = {
      id: ThreadId.make("thread:with:colons"),
      projectId: location.projectId,
    } as Thread;
    const target = { ...location, threadId: thread.id };
    const remote = { ...thread, environmentId: EnvironmentId.make("elsewhere") };
    const owner = { ...thread, environmentId: location.environmentId };
    const otherProject = { ...owner, projectId: "other" } as Thread;
    try {
      setPrimaryEnvironmentIdForTesting(location.environmentId);
      expect(physicalInputOwner([remote, thread, otherProject, owner], target)).toBe(owner);
      expect(physicalInputOwner([remote, otherProject], target)).toBeUndefined();
      expect(physicalInputOwner([remote, otherProject, thread], target)).toBe(thread);
      expect(physicalInputOwner([remote, owner], { ...target, environmentId: null })).toBe(owner);
      expect(
        physicalInputOwner([thread], { ...target, environmentId: remote.environmentId }),
      ).toBeUndefined();
    } finally {
      setPrimaryEnvironmentIdForTesting(primary);
    }
  });

  it("uses the visible pane's samples and never starts a second poll", async () => {
    const visible = { ...hidden, visible: true };
    publishPhysicalInput(location, foreground, status, visible);
    expect(entries()).toEqual([{ location, activity: "foreground" }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status).not.toHaveBeenCalled();
    publishPhysicalInput(location, foreground, status, { ...visible, available: false });
    expect(entries()).toEqual([]);
    publishPhysicalInput(location, foreground, status, { ...visible, running: false });
    expect(entries()).toEqual([]);
  });

  it("stops the displayed background grant before polling and retires its watcher", async () => {
    publishPhysicalInput(location, foreground, status, hidden);
    const entry = entries()[0]!;
    expect(JSON.stringify(entry)).not.toMatch(/window:approved|Document|Example/);
    status.mockResolvedValueOnce({ grant: null });
    expect(await stopPhysicalInput(entry)).toBe("stopped");
    expect(entries()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status).toHaveBeenCalledExactlyOnceWith({
      op: "revoke",
      threadId: location.threadId,
      selector: grant.selector,
    });
  });

  it("keeps a replacement with the same activity safe from late clicks and replies", async () => {
    const visible = { ...hidden, visible: true };
    publishPhysicalInput(location, foreground, status, visible);
    const entry = entries()[0]!;
    let finish!: (value: NativeComputerState) => void;
    status.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const stop = stopPhysicalInput(entry);
    publishPhysicalInput(
      location,
      { ...foreground, activity: "checking_foreground" },
      status,
      visible,
    );
    const duplicate = stopPhysicalInput(entries()[0]!);
    const next = { ...grant, selector: "window:next" };
    publishPhysicalInput(
      location,
      { grant: next, activity: "checking_foreground" },
      status,
      visible,
    );
    expect(await stopPhysicalInput(entry)).toBe("changed");
    finish({ grant: null });
    expect(await Promise.all([stop, duplicate])).toEqual(["stopped", "stopped"]);
    expect(status).toHaveBeenCalledTimes(1);
    expect(entries()).toEqual([{ location, activity: "checking_foreground" }]);
    status.mockResolvedValueOnce({ grant: null });
    await stopPhysicalInput(entries()[0]!);
    expect(status).toHaveBeenLastCalledWith({
      op: "revoke",
      threadId: location.threadId,
      selector: next.selector,
    });
  });

  it.each(["ended", "replaced", "active", "offline"] as const)(
    "checks a lost Stop reply once without replay (%s)",
    async (scenario) => {
      publishPhysicalInput(location, foreground, status, { ...hidden, visible: true });
      status.mockRejectedValueOnce(new Error("lost reply"));
      if (scenario === "ended") status.mockResolvedValueOnce({ grant: null });
      if (scenario === "replaced")
        status.mockResolvedValueOnce({ grant: { ...grant, selector: "window:new" } });
      if (scenario === "offline") status.mockRejectedValueOnce(new Error("offline"));
      const stop = stopPhysicalInput(entries()[0]!);
      if (scenario === "active" || scenario === "offline") {
        await expect(stop).rejects.toThrow();
        expect(entries()).toHaveLength(1);
      } else {
        expect(await stop).toBe(scenario === "ended" ? "stopped" : "changed");
        expect(entries()).toEqual([]);
      }
      expect(status.mock.calls.map(([input]) => input.op)).toEqual(["revoke", "status"]);
    },
  );

  it("waits for work, clears stale activity on a failed read, and retires a replaced grant", async () => {
    setRunning(false);
    publishPhysicalInput(location, { grant }, status, hidden);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(status).not.toHaveBeenCalled();
    setRunning(true);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(entries()).toEqual([{ location, activity: "foreground" }]);
    status.mockRejectedValueOnce(new Error("Offline"));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(entries()).toEqual([]);
    status.mockResolvedValueOnce({ ...foreground, grant: { ...grant, takeoverId: "another" } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(entries()).toEqual([]);
    expect(status).toHaveBeenCalledTimes(3);
  });

  it("discards late background replies and never overlaps checks", async () => {
    let resolve!: (result: NativeComputerState) => void;
    status.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    publishPhysicalInput(location, { grant }, status, hidden);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(status).toHaveBeenCalledTimes(1);
    setRunning(false);
    await vi.advanceTimersByTimeAsync(1);
    resolve(foreground);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(entries()).toEqual([]);
    expect(status).toHaveBeenCalledTimes(1);
  });

  it("ignores a matching thread in another environment and grants without physical input", async () => {
    publishPhysicalInput(location, { grant: { ...grant, foreground: false } }, status, hidden);
    await vi.advanceTimersByTimeAsync(10_000);
    setRunning(true, EnvironmentId.make("other"));
    publishPhysicalInput(location, foreground, status, hidden);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(entries()).toEqual([]);
    expect(status).not.toHaveBeenCalled();
  });
});
