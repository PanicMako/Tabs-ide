import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR,
  useNativeSurfaceOverlaySuspension,
} from "../nativeSurfaceOverlay";

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";

it("lets the native Code host cover Settings without capturing or suspending the editor", async () => {
  const capture = vi.fn(async () => null);
  const suspend = vi.fn();
  const resume = vi.fn();
  function Fixture() {
    const host = useRef<HTMLDivElement>(null);
    useNativeSurfaceOverlaySuspension({
      enabled: true,
      surfaceReady: true,
      ignoreSettingsLayer: true,
      onSuspend: suspend,
      onResume: resume,
      captureBackdrop: capture,
      backdropHost: host,
    });
    return <div ref={host} />;
  }
  const view = await render(<Fixture />);
  const settings = document.createElement("div");
  settings.dataset.slot = "settings-layer";
  settings.setAttribute("data-open", "");
  const dialog = document.createElement("div");
  dialog.dataset.slot = "dialog-popup";
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    document.body.append(settings, dialog);
    await vi.advanceTimersByTimeAsync(50);
    expect(capture).not.toHaveBeenCalled();
    expect(suspend).not.toHaveBeenCalled();

    settings.remove();
    await vi.advanceTimersByTimeAsync(50);
    expect(capture).toHaveBeenCalledOnce();
    expect(suspend).toHaveBeenCalledOnce();

    dialog.remove();
    await vi.advanceTimersByTimeAsync(1);
    expect(resume).toHaveBeenCalledOnce();
  } finally {
    settings.remove();
    dialog.remove();
    vi.useRealTimers();
    await view.unmount();
  }
});

it("keeps fast native captures, bounds slow captures, and ignores changes outside overlays", async () => {
  let resolveCapture!: (value: string | null) => void;
  const capture = vi.fn(
    () =>
      new Promise<string | null>((resolve) => {
        resolveCapture = resolve;
      }),
  );
  const host = { current: null as HTMLDivElement | null };
  const suspend = vi.fn(() => host.current?.querySelector("img")?.getAttribute("src"));
  let finishResume!: () => void;
  const resume = vi.fn().mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishResume = resolve;
      }),
  );
  function Fixture() {
    const ref = useRef<HTMLDivElement>(null);
    useNativeSurfaceOverlaySuspension({
      enabled: true,
      surfaceReady: true,
      onSuspend: suspend,
      onResume: resume,
      captureBackdrop: capture,
      backdropHost: ref,
    });
    return (
      <div
        style={{ width: 400, height: 300 }}
        ref={(element) => {
          ref.current = element;
          host.current = element;
        }}
      />
    );
  }
  const view = await render(<Fixture />);
  const overlay = document.createElement("div");
  overlay.dataset.slot = "settings-layer";
  document.body.append(overlay);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const queries = vi.spyOn(document, "querySelector");
  const decode = vi.spyOn(Image.prototype, "decode").mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    host.current!.style.opacity = "0.9";
    host.current!.className = "motion-frame";
    host.current!.append(document.createElement("span"));
    await vi.advanceTimersByTimeAsync(16);
    expect(queries).not.toHaveBeenCalledWith(NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR);

    overlay.setAttribute("data-open", "");
    await vi.advanceTimersByTimeAsync(1);
    expect(capture).toHaveBeenCalledOnce();
    expect(suspend).not.toHaveBeenCalled();
    resolveCapture(pixel);
    await vi.advanceTimersByTimeAsync(1);
    expect(suspend.mock.results[0]?.value).toBe(pixel);
    expect(host.current?.querySelector("img")?.getAttribute("aria-hidden")).toBe("true");

    overlay.removeAttribute("data-open");
    await vi.advanceTimersByTimeAsync(1);
    expect(resume).toHaveBeenCalledOnce();
    expect(host.current?.querySelector("img")).not.toBeNull();
    finishResume();
    await Promise.resolve();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    expect(host.current?.querySelector("img")).toBeNull();

    overlay.setAttribute("data-open", "");
    await vi.advanceTimersByTimeAsync(1);
    expect(capture).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30);
    expect(suspend).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2);
    expect(suspend).toHaveBeenCalledTimes(2);
    expect(suspend.mock.results[1]?.value).toBeUndefined();
    overlay.remove();
    await vi.advanceTimersByTimeAsync(1);
    expect(resume).toHaveBeenCalledTimes(2);
    resolveCapture(pixel);
    await vi.advanceTimersByTimeAsync(1);
    expect(host.current?.querySelector("img")).toBeNull();
  } finally {
    overlay.remove();
    vi.useRealTimers();
    decode.mockRestore();
    queries.mockRestore();
    await view.unmount();
  }
});
