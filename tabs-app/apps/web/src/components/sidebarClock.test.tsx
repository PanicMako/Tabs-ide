// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettledThreadAge, useSnoozeWakeClock } from "./sidebarClock";

let root: Root;
let container: HTMLDivElement;
const at = (ms: number) => new Date(ms).toISOString();

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function Probe({ deadlines }: { deadlines: string[] }) {
  const now = useSnoozeWakeClock(deadlines.map((snoozedUntil) => ({ snoozedUntil })));
  return <>{deadlines.filter((deadline) => Date.parse(deadline) > now).length}</>;
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("arms one timer, wakes simultaneous snoozes on time and stops after the last", () => {
  act(() => root.render(<Probe deadlines={[at(8000), at(1500), at(1500), "invalid"]} />));
  expect(vi.getTimerCount()).toBe(1);
  advance(1499);
  expect(container.textContent).toBe("3");
  advance(1);
  expect(container.textContent).toBe("1");
  advance(6500);
  expect(container.textContent).toBe("0");
  expect(vi.getTimerCount()).toBe(0);
});

it("reschedules changed deadlines and catches up after sleep", () => {
  act(() => root.render(<Probe deadlines={[at(1000)]} />));
  act(() => root.render(<Probe deadlines={[at(2000), at(3000)]} />));
  advance(1000);
  expect(container.textContent).toBe("2");
  vi.setSystemTime(4000);
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(container.textContent).toBe("0");
  expect(vi.getTimerCount()).toBe(0);
});

it("stays idle without snoozes and cancels a distant wake when unsnoozed", () => {
  act(() => root.render(<Probe deadlines={[]} />));
  expect(vi.getTimerCount()).toBe(0);
  act(() => root.render(<Probe deadlines={[at(3_000_000_000)]} />));
  advance(2_147_483_647);
  expect(container.textContent).toBe("1");
  expect(vi.getTimerCount()).toBe(1);
  act(() => root.render(<Probe deadlines={[]} />));
  expect(vi.getTimerCount()).toBe(0);
});

it("refreshes settled age independently at hour and day boundaries", () => {
  vi.setSystemTime(3_599_999);
  act(() => root.render(<SettledThreadAge timestamp={at(0)} />));
  expect(container.textContent).toBe("59m");
  advance(1);
  expect(container.textContent).toBe("1h");
  advance(23 * 3_600_000);
  expect(container.textContent).toBe("1d");
});

it("pauses age timers offscreen and catches up when the label enters view", () => {
  let setIntersection: ((isIntersecting: boolean) => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(listener: IntersectionObserverCallback) {
        this.listener = listener;
      }
      private readonly listener: IntersectionObserverCallback;
      observe(target: Element) {
        setIntersection = (isIntersecting) =>
          this.listener(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      unobserve() {}
    },
  );
  act(() => root.render(<SettledThreadAge timestamp={at(0)} />));
  expect(vi.getTimerCount()).toBe(0);
  advance(3_600_000);
  act(() => setIntersection?.(true));
  expect(container.textContent).toBe("1h");
  expect(vi.getTimerCount()).toBe(1);
  act(() => setIntersection?.(false));
  expect(vi.getTimerCount()).toBe(0);
});
