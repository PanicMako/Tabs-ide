import { useEffect, useMemo, useRef, useState } from "react";

const MAX_TIMEOUT_MS = 2_147_483_647;

function useWakeAt(deadline: number, setNow: (now: number) => void) {
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      if (now >= deadline) {
        setNow(now);
        return;
      }
      timer = window.setTimeout(schedule, Math.min(deadline - now, MAX_TIMEOUT_MS));
    };
    schedule();
    // A sleeping computer can resume after several deadlines have passed.
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [deadline, setNow]);
}

export function useSnoozeWakeClock(
  threads: readonly { readonly snoozedUntil?: string | null | undefined }[],
) {
  const [now, setNow] = useState(() => Date.now());
  const deadline = useMemo(() => {
    let next = Infinity;
    for (const thread of threads) {
      if (!thread.snoozedUntil) continue;
      const wake = Date.parse(thread.snoozedUntil);
      if (wake > now && wake < next) next = wake;
    }
    return next;
  }, [threads, now]);
  useWakeAt(deadline, setNow);
  return now;
}

const ageVisibilityListeners = new WeakMap<Element, (visible: boolean) => void>();
let ageVisibilityObserver: IntersectionObserver | undefined;

function observeAgeVisibility(element: Element, listener: (visible: boolean) => void) {
  ageVisibilityObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) ageVisibilityListeners.get(entry.target)?.(entry.isIntersecting);
  });
  ageVisibilityListeners.set(element, listener);
  ageVisibilityObserver.observe(element);
  return () => {
    ageVisibilityListeners.delete(element);
    ageVisibilityObserver?.unobserve(element);
  };
}

// Only the label needs to render when an age changes.
export function SettledThreadAge({ timestamp }: { timestamp: string }) {
  const [now, setNow] = useState(() => Date.now());
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    return observeAgeVisibility(ref.current, (intersects) => {
      if (intersects) setNow(Date.now());
      setVisible(intersects);
    });
  }, []);
  const start = Date.parse(timestamp);
  const age = now - start;
  const [unit, suffix]: [number, string] =
    age >= 86_400_000 ? [86_400_000, "d"] : age >= 3_600_000 ? [3_600_000, "h"] : [60_000, "m"];
  const value = Math.max(1, Math.floor(age / unit));
  useWakeAt(visible ? start + (value + 1) * unit : Infinity, setNow);
  return (
    <span ref={ref}>
      {value}
      {suffix}
    </span>
  );
}
