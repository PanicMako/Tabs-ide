import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createNativeCodeHostWindows } from "./nativeCodeHostWindows";

class TestEmitter {
  private readonly listeners = new Set<(value: unknown) => void>();
  readonly event = (listener: (value: unknown) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  fire(value: unknown) {
    for (const listener of this.listeners) listener(value);
  }
  dispose() {
    this.listeners.clear();
  }
}

function testWindow(id: number) {
  return Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { id }) as unknown as WebContents,
    isDestroyed: () => false,
  });
}

function fixture() {
  const registry = createNativeCodeHostWindows(TestEmitter, 3);
  const one = testWindow(42);
  const two = testWindow(43);
  const cleanup = vi.fn();
  const first = registry.register(one, cleanup);
  registry.register(two, vi.fn());
  const beforeClose = vi.fn();
  const destroy = vi.fn();
  const reload = vi.fn();
  const localReload = vi.fn();
  registry.onBeforeCloseWindow(beforeClose);
  registry.windowsService.onDidDestroyWindow(destroy);
  registry.onWillLoadWindow(reload);
  first.onWillLoad(localReload);
  return { registry, one, two, cleanup, beforeClose, destroy, reload, localReload };
}

describe("embedded Code window lifecycle", () => {
  it("attributes reloads to the virtual extension window and ignores frame and hash changes", () => {
    const { registry, one, two, reload, localReload } = fixture();
    const navigate = (isMainFrame: boolean, isSameDocument: boolean) =>
      one.webContents.emit("did-start-navigation", { isMainFrame, isSameDocument });
    navigate(false, false);
    navigate(true, true);
    expect(reload).not.toHaveBeenCalled();
    expect(localReload).not.toHaveBeenCalled();
    navigate(true, false);
    expect(reload).toHaveBeenCalledExactlyOnceWith({ window: { id: 42, win: one }, reason: 3 });
    expect(localReload).toHaveBeenCalledExactlyOnceWith({ reason: 3 });
    expect(registry.windowsService.getWindowById(43)?.win).toBe(two);
    registry.dispose();
  });

  it("releases a crashed renderer's locks while retaining the view for recovery", () => {
    const { registry, one, destroy, cleanup, reload } = fixture();
    one.webContents.emit("render-process-gone");
    expect(destroy).toHaveBeenCalledExactlyOnceWith({ id: 42, win: one });
    expect(cleanup).not.toHaveBeenCalled();
    expect(registry.windowsService.getWindowById(42)?.win).toBe(one);
    one.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(reload).toHaveBeenCalledOnce();
    registry.dispose();
  });

  it.each(["closed", "destroyed", "unregister", "shutdown"])(
    "releases once and detaches the view's listeners on %s",
    (operation) => {
      const { registry, one, cleanup, beforeClose, destroy, reload } = fixture();
      if (operation === "closed") one.emit("closed");
      if (operation === "destroyed") one.webContents.emit("destroyed");
      if (operation === "unregister") registry.unregister(42);
      if (operation === "shutdown") registry.dispose();
      registry.unregister(42);
      one.webContents.emit("destroyed");
      one.webContents.emit("render-process-gone");
      one.webContents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
      one.emit("closed");
      expect(cleanup).toHaveBeenCalledOnce();
      expect(beforeClose).toHaveBeenCalledTimes(operation === "shutdown" ? 2 : 1);
      expect(beforeClose).toHaveBeenCalledWith({ id: 42, win: one });
      expect(destroy).toHaveBeenCalledTimes(operation === "shutdown" ? 2 : 1);
      expect(reload).not.toHaveBeenCalled();
      expect(registry.windowsService.getWindowById(42)).toBeUndefined();
      expect(one.listenerCount("closed")).toBe(0);
      expect(one.webContents.eventNames()).toHaveLength(0);
      registry.dispose();
    },
  );

  it("removes the previous registration before reusing a window id", () => {
    const { registry, one, cleanup, destroy } = fixture();
    const replacement = testWindow(42);
    registry.register(replacement, vi.fn());
    one.webContents.emit("destroyed");
    expect(cleanup).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(registry.windowsService.getWindowById(42)?.win).toBe(replacement);
    registry.dispose();
  });
});
