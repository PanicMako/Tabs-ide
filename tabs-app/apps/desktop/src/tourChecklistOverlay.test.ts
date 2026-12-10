import type { BrowserWindow, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { NativeViewStackCoordinator } from "./nativeViewStackCoordinator";
import {
  readTourChecklistEvent,
  readTourChecklistState,
  TOUR_CHECKLIST_EVENT_CHANNEL,
  TourChecklistOverlay,
} from "./tourChecklistOverlay";

const { MockView } = vi.hoisted(() => {
  class MockView {
    private zoom = 1;
    readonly setBounds = vi.fn<(bounds: Electron.Rectangle) => void>();
    readonly setVisible = vi.fn();
    readonly setBackgroundColor = vi.fn();
    readonly webContents = {
      loadURL: vi.fn(async () => {}),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      isDestroyed: () => false,
      send: vi.fn(),
      getZoomFactor: () => this.zoom,
      setZoomFactor: vi.fn((zoom: number) => {
        this.zoom = zoom;
      }),
    };
  }
  return { MockView };
});

vi.mock("electron", () => ({ WebContentsView: MockView }));

const bounds = { x: 10, y: 20, width: 300, height: 400 };

function createOverlay(zoom: number) {
  const browserWindow = {
    isDestroyed: () => false,
    getContentSize: () => [1600, 850],
    webContents: { getZoomFactor: vi.fn(() => zoom), send: vi.fn() },
  };
  const coordinator = {
    setTourChecklistView: vi.fn<(view: InstanceType<typeof MockView>) => void>(),
    ensureTopmost: vi.fn(),
    restoreLastFocusedWebContents: vi.fn(),
  };
  const overlay = new TourChecklistOverlay(
    () => browserWindow as unknown as BrowserWindow,
    coordinator as unknown as NativeViewStackCoordinator,
    () => "tabs://app/tour-overlay.html",
  );
  return {
    overlay,
    browserWindow,
    getView: () => coordinator.setTourChecklistView.mock.calls[0]![0],
  };
}

describe("tour checklist native bounds", () => {
  it.each([0.6375, 0.765, 0.85, 1, 1.275, 1.5])(
    "keeps the full checklist in the lower-right corner at zoom %s",
    async (zoom) => {
      const { overlay, getView } = createOverlay(zoom);
      const rendererBounds = {
        x: 1600 / zoom - 320 - 12,
        y: 850 / zoom - 420 - 12,
        width: 320,
        height: 420,
      };

      await expect(overlay.sync({ bounds: rendererBounds })).resolves.toBe(true);

      const view = getView();
      expect(view.webContents.getZoomFactor()).toBe(zoom);
      expect(view.setBounds).toHaveBeenCalledWith({
        x: Math.round(rendererBounds.x * zoom),
        y: Math.round(rendererBounds.y * zoom),
        width: Math.ceil(rendererBounds.width * zoom),
        height: Math.ceil(rendererBounds.height * zoom),
      });
    },
  );

  it("moves an edge-overlapping checklist inward instead of clipping it", async () => {
    const { overlay, getView } = createOverlay(0.85);
    await overlay.sync({ bounds: { x: 1800, y: 950, width: 320, height: 400 } });

    expect(getView().setBounds).toHaveBeenCalledWith({
      x: 1328,
      y: 510,
      width: 272,
      height: 340,
    });
  });

  it("tracks a zoom change on the existing view and translates native drags", async () => {
    const { overlay, browserWindow, getView } = createOverlay(1);
    await overlay.sync({ bounds });
    browserWindow.webContents.getZoomFactor.mockReturnValue(0.85);
    await overlay.sync({ bounds });
    const view = getView();
    expect(view.webContents.setZoomFactor).toHaveBeenLastCalledWith(0.85);
    expect(view.setBounds).toHaveBeenLastCalledWith({ x: 9, y: 17, width: 255, height: 340 });

    overlay.input(view.webContents as unknown as WebContents, {
      type: "drag",
      phase: "end",
      dx: 17,
      dy: -34,
    });
    expect(browserWindow.webContents.send).toHaveBeenCalledWith(TOUR_CHECKLIST_EVENT_CHANNEL, {
      type: "drag",
      phase: "end",
      dx: 20,
      dy: -40,
    });
  });

  it("stays hidden if the tour closes while the native view is loading", async () => {
    const { overlay, getView } = createOverlay(1);
    const syncing = overlay.sync({ bounds });
    await overlay.sync(null);
    await syncing;

    expect(getView().setVisible).not.toHaveBeenCalledWith(true);
  });
});

describe("tour checklist overlay input", () => {
  it("accepts a position-only update and a full update", () => {
    expect(readTourChecklistState({ bounds })).toEqual({ bounds });
    const full = {
      bounds,
      html: "<section></section>",
      rootAttributes: { class: "dark" },
      head: { key: "k", stylesheets: ["tabs://app/a.css"], styles: ["body{}"] },
    };
    expect(readTourChecklistState(full)).toEqual(full);
  });

  it("rejects malformed state", () => {
    expect(readTourChecklistState(null)).toBeNull();
    expect(readTourChecklistState({ bounds: { ...bounds, width: 0 } })).toBeNull();
    expect(readTourChecklistState({ bounds: { ...bounds, x: Number.NaN } })).toBeNull();
    expect(readTourChecklistState({ bounds, html: 42 })).toBeNull();
    expect(readTourChecklistState({ bounds, rootAttributes: { class: 1 } })).toBeNull();
    expect(
      readTourChecklistState({ bounds, head: { key: "k", stylesheets: [1], styles: [] } }),
    ).toBeNull();
  });

  it("only forwards known overlay events", () => {
    expect(readTourChecklistEvent({ type: "click", ref: 3 })).toEqual({ type: "click", ref: 3 });
    expect(readTourChecklistEvent({ type: "click", ref: -1 })).toBeNull();
    expect(readTourChecklistEvent({ type: "key", key: "Escape" })).toEqual({
      type: "key",
      key: "Escape",
    });
    expect(readTourChecklistEvent({ type: "drag", phase: "end", dx: 4, dy: -2 })).toEqual({
      type: "drag",
      phase: "end",
      dx: 4,
      dy: -2,
    });
    expect(readTourChecklistEvent({ type: "drag", phase: "start", dx: 0, dy: 0 })).toBeNull();
    expect(readTourChecklistEvent({ type: "navigate", url: "x" })).toBeNull();
  });
});
