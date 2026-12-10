import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useAtomValue } from "@effect/atom-react";
import type {
  ClientSettings,
  PanelAnimationDurationMs,
  ReducedMotionMode,
} from "@tabs/contracts/settings";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { clientSettingsAtom } from "./state/settings";
import { MOTION_PROFILE, type MotionProfile } from "./lib/motionProfiles";

const PanelAnimationSuppressionContext = createContext(false);

export const PanelAnimationSuppressionProvider = PanelAnimationSuppressionContext.Provider;

/**
 * Suppresses panel motion for the first painted frame of an initial route or navigation.
 * State restored by a route must be visible immediately; later user actions can animate.
 */
export function usePanelNavigationSuppression(navigationKey: string): boolean {
  const [paintedNavigationKey, setPaintedNavigationKey] = useState<string | null>(null);
  const suppressed = paintedNavigationKey !== navigationKey;

  useEffect(() => {
    if (!suppressed) return;
    let releaseFrame = 0;
    const paintFrame = window.requestAnimationFrame(() => {
      releaseFrame = window.requestAnimationFrame(() => setPaintedNavigationKey(navigationKey));
    });
    return () => {
      window.cancelAnimationFrame(paintFrame);
      window.cancelAnimationFrame(releaseFrame);
    };
  }, [navigationKey, suppressed]);

  return suppressed;
}

export function observeResponsiveBreakpointFade(options: {
  target: HTMLElement;
  container: HTMLElement;
  active: boolean;
  durationMs: PanelAnimationDurationMs;
  breakpoint: { value: number; unit: "px" | "rem" };
}): () => void {
  const { target, container, active, durationMs, breakpoint } = options;
  if (!active || typeof ResizeObserver === "undefined") return () => {};

  const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  const breakpointPx =
    breakpoint.unit === "px"
      ? breakpoint.value
      : breakpoint.value * (Number.isFinite(rootFontSize) ? rootFontSize : 16);
  let expanded = container.getBoundingClientRect().width >= breakpointPx;
  let animation: Animation | null = null;

  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const nextExpanded = entry.contentRect.width >= breakpointPx;
    if (nextExpanded === expanded) return;
    expanded = nextExpanded;
    animation?.cancel();
    animation = target.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: Math.min(100, durationMs),
      easing: "ease-out",
    });
  });

  observer.observe(container);
  return () => {
    observer.disconnect();
    animation?.cancel();
  };
}

export function resolveEffectiveReducedMotion(
  preference: ReducedMotionMode | undefined,
  systemPrefersReducedMotion: boolean,
): boolean {
  if (preference === "always") return true;
  if (preference === "never") return false;
  return systemPrefersReducedMotion;
}

const selectPanelDuration = (settings: ClientSettings) => settings.panelAnimationDurationMs;
const selectReducedMotion = (settings: ClientSettings) => settings.reducedMotion;

function useReducedMotion(): boolean {
  const preference = useAtomValue(clientSettingsAtom, selectReducedMotion);
  const systemPrefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  return resolveEffectiveReducedMotion(preference, systemPrefersReducedMotion);
}

export function usePanelAnimationSettings(): {
  active: boolean;
  durationMs: PanelAnimationDurationMs;
  reducedMotion: boolean;
} {
  const durationMs = useAtomValue(clientSettingsAtom, selectPanelDuration) ?? 150;
  const isReduced = useReducedMotion();
  const suppressed = useContext(PanelAnimationSuppressionContext);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const duration = `${!isReduced && !suppressed ? durationMs : 0}ms`;
    const reducedMotion = isReduced ? "reduce" : "no-preference";
    if (root.style.getPropertyValue("--panel-animation-duration") !== duration) {
      root.style.setProperty("--panel-animation-duration", duration);
    }
    if (root.dataset.reducedMotion !== reducedMotion) {
      root.dataset.reducedMotion = reducedMotion;
    }
  }, [durationMs, isReduced, suppressed]);

  return {
    active: durationMs > 0 && !isReduced && !suppressed,
    durationMs,
    reducedMotion: isReduced,
  };
}

/**
 * Settings for compositor-only motion (opacity, transform): popups, dialogs, sheets, route and
 * tab switches. Unlike panel width/height motion, this costs no layout work per frame, so it is
 * on by default and only reduced motion (or the first painted frame of a navigation) turns it off.
 * The panel duration setting, when set, scales its pace around the 150ms reference.
 */
export function useSurfaceMotionSettings(): {
  active: boolean;
  reducedMotion: boolean;
  /** Scales a reference duration (seconds) by the app's motion pace and the user's setting. */
  seconds: (value: number) => number;
  /** The app's motion style. */
  profile: MotionProfile;
} {
  const durationMs = useAtomValue(clientSettingsAtom, selectPanelDuration);
  const reducedMotion = useReducedMotion();
  const suppressed = useContext(PanelAnimationSuppressionContext);
  const profile = MOTION_PROFILE;
  const pace = surfaceMotionPace(durationMs) * profile.pace;
  const seconds = useCallback((value: number) => value * pace, [pace]);
  return useMemo(
    () => ({ active: !reducedMotion && !suppressed, reducedMotion, seconds, profile }),
    [profile, reducedMotion, seconds, suppressed],
  );
}

export function surfaceMotionPace(durationMs: number | undefined): number {
  if (!durationMs) return 1;
  return Math.min(2, Math.max(0.6, durationMs / 150));
}

/** Keeps closing panel content mounted until its opt-in transition ends. */
export function usePanelPresence<T>(
  open: boolean,
  value: T | null,
  animated: boolean,
  scopeKey: string | null,
  durationMs: PanelAnimationDurationMs,
  transitionTarget?: RefObject<HTMLElement | null>,
): { present: boolean; value: T | null } {
  const [present, setPresent] = useState(open);
  const retainedRef = useRef<{ scopeKey: string | null; value: T | null } | null>(
    open ? { scopeKey, value } : null,
  );

  useLayoutEffect(() => {
    if (open) retainedRef.current = { scopeKey, value };
  }, [open, scopeKey, value]);

  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (!animated) {
      setPresent(false);
      return;
    }

    const target = transitionTarget?.current;
    const finish = () => setPresent(false);
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === target && event.propertyName === "translate") finish();
    };
    target?.addEventListener("transitionend", onTransitionEnd);
    // Keep the expanded dimensions until the transition ends, even when paint starts late.
    const timeout = window.setTimeout(finish, target ? durationMs + 400 : durationMs);
    return () => {
      window.clearTimeout(timeout);
      target?.removeEventListener("transitionend", onTransitionEnd);
    };
  }, [animated, durationMs, open, transitionTarget]);

  const retainedValue =
    retainedRef.current?.scopeKey === scopeKey ? retainedRef.current.value : null;
  const visible = open || (animated && present && retainedRef.current?.scopeKey === scopeKey);
  return { present: visible, value: open ? value : visible ? retainedValue : null };
}
