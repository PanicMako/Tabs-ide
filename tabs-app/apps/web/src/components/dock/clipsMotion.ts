import { useCallback } from "react";
import gsap from "gsap";
import { useSurfaceMotionSettings } from "~/panelAnimations";

/** Small enter and exit helpers on the app's motion settings: transform and opacity only. */
export function useClipsMotion() {
  const { active, seconds, profile } = useSurfaceMotionSettings();
  const enter = useCallback(
    (node: HTMLElement | null, from: gsap.TweenVars = { y: 4 }) => {
      if (!node || !active) return;
      gsap.fromTo(
        node,
        { opacity: 0, ...from },
        {
          opacity: 1,
          x: 0,
          y: 0,
          scale: 1,
          duration: seconds(0.16),
          ease: profile.ease,
          clearProps: "opacity,transform",
          overwrite: true,
        },
      );
    },
    [active, seconds, profile],
  );
  const exit = useCallback(
    (node: HTMLElement | null, done: () => void, to: gsap.TweenVars = { x: 8 }) => {
      if (!node || !active) {
        done();
        return;
      }
      gsap.to(node, {
        opacity: 0,
        ...to,
        duration: seconds(0.1),
        ease: profile.exitEase,
        overwrite: true,
        onComplete: done,
      });
    },
    [active, seconds, profile],
  );
  return { active, seconds, profile, enter, exit };
}

export type ClipsMotion = ReturnType<typeof useClipsMotion>;
