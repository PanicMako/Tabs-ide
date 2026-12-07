import gsap from "gsap";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSurfaceMotionSettings } from "~/panelAnimations";
import "~/lib/motionProfiles";

/**
 * Keeps content mounted just long enough to play a quick exit, and plays a quick enter when it
 * appears. Both follow the app's motion pace and reduced-motion setting (no motion, no waiting).
 * Opening the first time does not animate when `initial` is open, so page loads stay still.
 */
export function Presence({
  open,
  children,
  className,
  role,
  ariaLabel,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
  role?: string;
  ariaLabel?: string;
}) {
  const { active, seconds } = useSurfaceMotionSettings();
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  const shown = useRef(open);
  // Mount in the same render the content opens, so the enter has a node to play on.
  if (open && !mounted) setMounted(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the enter/exit tween and unmounts when the exit ends
  useEffect(() => {
    const node = ref.current;
    if (open) {
      if (!node || shown.current) return;
      shown.current = true;
      if (!active) return;
      gsap.killTweensOf(node);
      gsap.fromTo(
        node,
        { opacity: 0, y: 4 },
        {
          opacity: 1,
          y: 0,
          duration: seconds(0.18),
          ease: "tabs-swift",
          clearProps: "opacity,transform",
        },
      );
      return;
    }
    if (!shown.current) return;
    shown.current = false;
    if (!node || !active) {
      setMounted(false);
      return;
    }
    gsap.killTweensOf(node);
    gsap.to(node, {
      opacity: 0,
      y: 4,
      duration: seconds(0.14),
      ease: "tabs-exit",
      onComplete: () => setMounted(false),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!mounted) return null;
  return (
    <div
      ref={ref}
      role={role}
      aria-label={ariaLabel}
      className={className}
      style={open ? undefined : { pointerEvents: "none" }}
    >
      {children}
    </div>
  );
}
