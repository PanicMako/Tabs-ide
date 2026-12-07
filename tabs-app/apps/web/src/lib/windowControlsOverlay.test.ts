import { describe, expect, it, vi } from "vitest";
import {
  noWindowControls,
  readWindowControlsInsets,
  subscribeWindowControlsGeometry,
  windowControlsFallback,
  type WindowControlsOverlay,
} from "./windowControlsOverlay";

function makeOverlay(
  visible: boolean,
  x: number,
  width: number,
  height = 36,
  y = 0,
): WindowControlsOverlay {
  return Object.assign(new EventTarget(), {
    visible,
    getTitlebarAreaRect: () => ({ x, y, width, height }),
  });
}

describe("native caption control geometry", () => {
  it("reserves the reported side and height at different page zoom levels", () => {
    const fallback = windowControlsFallback("windows");
    expect(readWindowControlsInsets(1440, makeOverlay(true, 0, 1302), fallback)).toEqual({
      left: 0,
      right: 138,
      bottom: 36,
    });
    expect(
      readWindowControlsInsets(1920, makeOverlay(true, 0, 1747.5, 45.3, 1.5), fallback),
    ).toEqual({
      left: 0,
      right: 173,
      bottom: 47,
    });
  });

  it("uses a startup fallback for missing, empty or stale geometry", () => {
    const fallback = windowControlsFallback("windows");
    expect(readWindowControlsInsets(1440, undefined, fallback)).toEqual(fallback);
    expect(readWindowControlsInsets(1440, makeOverlay(true, 0, 0), fallback)).toEqual(fallback);
    expect(readWindowControlsInsets(1440, makeOverlay(true, 0, NaN), fallback)).toEqual(fallback);
    expect(readWindowControlsInsets(1440, makeOverlay(true, 0, 1600), fallback)).toEqual(fallback);
    expect(readWindowControlsInsets(1440, makeOverlay(true, 0, 1302, 0), fallback)).toEqual(
      fallback,
    );
    const macFallback = windowControlsFallback("mac");
    expect(readWindowControlsInsets(1440, undefined, macFallback)).toEqual({
      left: 128,
      right: 0,
      bottom: 72,
    });
  });

  it("supports left, right and simultaneous insets", () => {
    const fallback = windowControlsFallback("mac");
    expect(readWindowControlsInsets(1440, makeOverlay(true, 84, 1356), fallback)).toEqual({
      left: 84,
      right: 0,
      bottom: 36,
    });
    expect(readWindowControlsInsets(1440, makeOverlay(true, 84, 1218), fallback)).toEqual({
      left: 84,
      right: 138,
      bottom: 36,
    });
  });

  it("releases the header in fullscreen and on desktops with native decorations", () => {
    const macFallback = windowControlsFallback("mac");
    const overlay = makeOverlay(false, 86, 1354, 50);
    expect(readWindowControlsInsets(1440, overlay, macFallback)).toEqual(macFallback);
    Object.assign(overlay, { visible: true });
    expect(readWindowControlsInsets(1440, overlay, macFallback)).toEqual({
      left: 86,
      right: 0,
      bottom: 50,
    });
    Object.assign(overlay, { visible: false });
    expect(readWindowControlsInsets(1440, overlay, macFallback)).toEqual(noWindowControls);
    expect(readWindowControlsInsets(1440, undefined, windowControlsFallback("other"))).toEqual(
      noWindowControls,
    );
  });

  it("keeps measured insets through resize and native fullscreen transitions", () => {
    const fallback = windowControlsFallback("windows");
    const overlay = makeOverlay(true, 0, 862);
    const measured = { left: 0, right: 138, bottom: 36 };
    expect(readWindowControlsInsets(1000, overlay, fallback, false)).toEqual(measured);
    expect(readWindowControlsInsets(1250, overlay, fallback, false)).toEqual(measured);
    expect(readWindowControlsInsets(800, overlay, fallback, false)).toEqual(measured);
    expect(readWindowControlsInsets(1250, overlay, fallback, true)).toEqual(noWindowControls);
    Object.assign(overlay, { visible: false });
    expect(readWindowControlsInsets(1000, overlay, fallback, false)).toEqual(measured);
    const newRect = { x: 0, y: 0, width: 852, height: 38 };
    Object.assign(overlay, { visible: true, getTitlebarAreaRect: () => newRect });
    expect(readWindowControlsInsets(1000, overlay, fallback, false)).toEqual({
      left: 0,
      right: 148,
      bottom: 38,
    });
  });

  it("reacts to geometry, viewport and zoom changes and cleans up all listeners", () => {
    const overlay = makeOverlay(true, 0, 1302);
    const viewport = new EventTarget();
    const changed = vi.fn();
    const dispose = subscribeWindowControlsGeometry(overlay, viewport, changed);
    const notify = () => {
      overlay.dispatchEvent(new Event("geometrychange"));
      viewport.dispatchEvent(new Event("resize"));
      viewport.dispatchEvent(new Event("tabs-zoom-change"));
    };
    notify();
    expect(changed).toHaveBeenCalledTimes(3);
    dispose();
    notify();
    expect(changed).toHaveBeenCalledTimes(3);
  });
});
