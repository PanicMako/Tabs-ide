import { afterEach, describe, expect, it, vi } from "vitest";

import { BrowserRecordingPermission } from "./browserRecordingPermission";

describe("BrowserRecordingPermission", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("grants one capture to the requesting frame after a source is issued", () => {
    const permission = new BrowserRecordingPermission();
    const frame = {};
    expect(permission.consume(frame, [])).toBe(false);
    permission.authorize(frame);
    expect(permission.consume({}, [])).toBe(false);
    expect(permission.consume(frame, [])).toBe(true);
    expect(permission.consume(frame, [])).toBe(false);
  });

  it("keeps physical devices and unspecified media requests outside the grant", () => {
    const permission = new BrowserRecordingPermission();
    const frame = {};
    permission.authorize(frame);
    expect(permission.consume(frame, ["video"])).toBe(false);
    expect(permission.consume(frame, ["audio"])).toBe(false);
    expect(permission.consume(frame, undefined)).toBe(false);
    expect(permission.consume(frame, [])).toBe(true);
  });

  it("expires each authorization independently when a frame requests multiple sources", () => {
    vi.useFakeTimers();
    const permission = new BrowserRecordingPermission();
    const frame = {};
    permission.authorize(frame);
    vi.advanceTimersByTime(5_000);
    permission.authorize(frame);
    vi.advanceTimersByTime(5_000);
    expect(permission.consume(frame, [])).toBe(true);
    expect(permission.consume(frame, [])).toBe(false);
  });
});
