import { useLayoutEffect, useRef } from "react";

/** Keeps the indicator and the selected tool visible in a scrollable toolbar. */
export function useWorkspaceToolIndicator<Track extends HTMLElement>(
  tools: ReadonlyArray<{ readonly id: string }>,
  activeToolId: string,
  design: string,
) {
  const trackRef = useRef<Track>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const placed = useRef(false);

  useLayoutEffect(() => {
    const track = trackRef.current;
    const indicator = indicatorRef.current;
    if (!track || !indicator) {
      placed.current = false;
      return;
    }
    const tab = track.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    if (!tab) {
      indicator.style.width = "0px";
      placed.current = false;
      return;
    }

    const position = () => {
      if (!placed.current) indicator.style.transition = "none";
      indicator.style.transform = `translateX(${tab.offsetLeft}px)`;
      indicator.style.width = `${tab.offsetWidth}px`;
      if (!placed.current) {
        placed.current = true;
        void indicator.offsetWidth;
        indicator.style.transition = "";
      }

      const viewport = track.getBoundingClientRect();
      const bounds = tab.getBoundingClientRect();
      if (bounds.left < viewport.left || bounds.width > viewport.width) {
        track.scrollLeft += bounds.left - viewport.left;
      } else if (bounds.right > viewport.right) track.scrollLeft += bounds.right - viewport.right;
    };

    position();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    });
    observer.observe(track);
    observer.observe(tab);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [activeToolId, design, tools]);

  return { trackRef, indicatorRef };
}
