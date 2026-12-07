import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import gsap from "gsap";
import { ListPlusIcon, SquareTerminalIcon } from "lucide-react";
import { useSurfaceMotionSettings } from "../../../panelAnimations";
import "./dock-start.css";

/**
 * A small fade and rise when it mounts, optionally staggered. Quick, no bounce, transform and
 * opacity only, and off when motion is reduced. Give it a `key` to play again for new content.
 */
export function Rise({
  delay = 0,
  distance = 6,
  className,
  children,
  ...rest
}: { delay?: number; distance?: number; children?: ReactNode } & ComponentProps<"div">) {
  const ref = useRef<HTMLDivElement>(null);
  const { active, seconds, profile } = useSurfaceMotionSettings();
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !active) return;
    const tween = gsap.fromTo(
      node,
      { opacity: 0, y: distance },
      {
        opacity: 1,
        y: 0,
        delay: seconds(delay),
        duration: seconds(0.18),
        ease: profile.ease,
        clearProps: "opacity,transform",
      },
    );
    return () => {
      tween.kill();
      gsap.set(node, { clearProps: "opacity,transform" });
    };
    // Plays once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={ref} className={className} {...rest}>
      {children}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="dst-kbd">{children}</kbd>;
}

/** The two escape hatches every start screen keeps: a plain terminal and the full preset editor. */
export function StartFooterActions({
  directory,
  onNewTerminal,
  onAdd,
}: {
  directory: string;
  onNewTerminal: () => void;
  onAdd: () => void;
}) {
  return (
    <div className="dst-footer-actions">
      <button
        type="button"
        className="dst-link"
        onClick={onNewTerminal}
        aria-label="Open a terminal"
      >
        <SquareTerminalIcon aria-hidden="true" />
        <span>Open a terminal</span>
        <small>in {directory}</small>
      </button>
      <button type="button" className="dst-link" onClick={onAdd} aria-label="Create a preset">
        <ListPlusIcon aria-hidden="true" />
        <span>Create a preset</span>
        <small>full editor</small>
      </button>
    </div>
  );
}

export function ScriptSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="dst-skeleton" aria-busy="true" aria-label="Reading the project">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="dst-skeleton-row" />
      ))}
    </div>
  );
}
