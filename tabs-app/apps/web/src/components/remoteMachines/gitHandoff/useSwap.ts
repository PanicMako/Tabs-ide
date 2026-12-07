import gsap from "gsap";
import { useLayoutEffect, useRef, useState } from "react";
import "~/lib/motionProfiles";
import { useSurfaceMotionSettings } from "~/panelAnimations";

/**
 * Holds the old value on screen while it fades out quickly, then swaps and fades the new one in.
 * Reduced motion swaps at once. Attach `ref` to the element that shows the value.
 */
export function useSwap<T>(value: T) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(value);
  const placed = useRef(false);
  const { active, seconds } = useSurfaceMotionSettings();
  useLayoutEffect(() => {
    const el = ref.current;
    if (Object.is(shown, value)) {
      if (el) gsap.set(el, { clearProps: "opacity,transform" });
      return;
    }
    if (!el || !active) {
      setShown(value);
      return;
    }
    const tween = gsap.to(el, {
      opacity: 0,
      y: -3,
      duration: seconds(0.1),
      ease: "tabs-exit",
      onComplete: () => setShown(value),
    });
    return () => void tween.kill();
  }, [value, shown, active, seconds]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!placed.current) {
      placed.current = true;
      return;
    }
    if (!el || !active) return;
    gsap.fromTo(
      el,
      { opacity: 0, y: 3 },
      {
        opacity: 1,
        y: 0,
        duration: seconds(0.16),
        ease: "tabs-swift",
        clearProps: "opacity,transform",
      },
    );
  }, [shown, active, seconds]);
  return { shown, ref };
}
