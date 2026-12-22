import gsap from "gsap";
import { CheckIcon, MinusIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useSurfaceMotionSettings } from "../../panelAnimations";
import { useRightPanelStore } from "../../stores/rightPanelStore";
import { Button } from "../ui/button";
import type { TourApi, TourTask } from "./tourApi";
import type { TourTaskId } from "./tourCatalog";
import { useTourTarget } from "./useTourTarget";
import { useFloatingPosition } from "./floatingPosition";
import { useNativeMirror } from "./nativeMirror";
import { TabsBrandMark } from "../TabsBrandMark";
import "./checklist.css";

/** Where the person last dragged the checklist; shared by the card and the minimized pill. */
export const CHECKLIST_POSITION_KEY = "tabs:tour-checklist-position:v1";

const RING_GAP = 4;

type Motion = ReturnType<typeof useSurfaceMotionSettings>;

/** Height-animated disclosure. Starts in its final state; only later changes animate. */
function Collapse({
  open,
  motion,
  children,
}: {
  readonly open: boolean;
  readonly motion: Motion;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (first.current) {
      first.current = false;
      return;
    }
    gsap.killTweensOf(node);
    if (!motion.active) {
      node.style.height = open ? "auto" : "0px";
      return;
    }
    if (open) {
      gsap.fromTo(
        node,
        { height: node.getBoundingClientRect().height },
        {
          height: "auto",
          duration: motion.seconds(0.24),
          delay: motion.seconds(0.1),
          ease: "power3.out",
        },
      );
    } else {
      gsap.to(node, { height: 0, duration: motion.seconds(0.16), ease: "power2.in" });
    }
  }, [open, motion]);
  return (
    <div
      ref={ref}
      className="tour-checklist-collapse"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
      inert={!open}
    >
      {children}
    </div>
  );
}

/** Neutral hairline ring around a real control; fades in and out, never glows. */
function TargetRing({
  selector,
  motion,
}: {
  readonly selector: string | null;
  readonly motion: Motion;
}) {
  const [shown, setShown] = useState<string | null>(selector);
  const rect = useTourTarget(shown, shown !== null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selector) setShown(selector);
  }, [selector]);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    gsap.killTweensOf(node);
    if (selector) {
      if (!motion.active) node.style.opacity = "1";
      else gsap.to(node, { opacity: 1, duration: motion.seconds(0.18), ease: "power2.out" });
      return;
    }
    if (!motion.active) {
      setShown(null);
      return;
    }
    gsap.to(node, {
      opacity: 0,
      duration: motion.seconds(0.12),
      ease: "power2.in",
      onComplete: () => setShown(null),
    });
  }, [selector, rect, motion]);
  if (!shown || !rect) return null;
  return (
    <div
      ref={ref}
      aria-hidden
      className="tour-checklist-ring"
      style={{
        left: rect.x - RING_GAP,
        top: rect.y - RING_GAP,
        width: rect.width + RING_GAP * 2,
        height: rect.height + RING_GAP * 2,
        borderRadius: Math.min(rect.height / 2, 12) + RING_GAP,
        opacity: 0,
      }}
    />
  );
}

function Row({
  task,
  open,
  justDone,
  motion,
  onToggle,
  onRun,
  onHover,
}: {
  readonly task: TourTask;
  readonly open: boolean;
  readonly justDone: boolean;
  readonly motion: Motion;
  readonly onToggle: () => void;
  readonly onRun: () => void;
  readonly onHover: (id: TourTaskId | null) => void;
}) {
  const Icon = task.icon;
  const markRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!justDone || !motion.active) return;
    const tl = gsap.timeline();
    if (markRef.current) {
      tl.fromTo(
        markRef.current.querySelector("svg"),
        { scale: 0.4, opacity: 0 },
        { scale: 1, opacity: 1, duration: motion.seconds(0.22), ease: "power2.out" },
        0,
      );
    }
    if (labelRef.current) {
      tl.fromTo(
        labelRef.current,
        { opacity: 1 },
        { opacity: 0.7, duration: motion.seconds(0.22), ease: "power2.out" },
        0,
      );
    }
    return () => {
      tl.kill();
    };
  }, [justDone, motion]);

  const locked = !task.available && !task.done;
  const enter = () => onHover(task.done ? null : task.id);
  return (
    <li
      className="tour-checklist-row"
      data-open={open ? "true" : "false"}
      data-task={task.id}
      onMouseEnter={enter}
      onMouseLeave={() => onHover(null)}
      onFocus={enter}
      onBlur={() => onHover(null)}
    >
      <button
        type="button"
        className="tour-checklist-row-button"
        disabled={locked}
        aria-expanded={locked ? undefined : open}
        onClick={onToggle}
      >
        <span
          ref={markRef}
          className="tour-checklist-mark"
          data-done={task.done ? "true" : "false"}
        >
          {task.done ? <CheckIcon className="size-2.5" strokeWidth={3} aria-hidden /> : null}
        </span>
        <span
          ref={labelRef}
          className="tour-checklist-label"
          data-done={task.done ? "true" : "false"}
          style={locked ? { color: "var(--muted-foreground)" } : undefined}
        >
          {task.title}
          {locked ? <span className="tour-checklist-hint">Open a project first</span> : null}
        </span>
      </button>
      {locked ? null : (
        <Collapse open={open} motion={motion}>
          <div className="tour-checklist-body">
            <p>
              <Icon className="mr-1.5 inline size-3.5 align-[-2px]" aria-hidden />
              {task.blurb}
            </p>
            <p>{task.detail}</p>
            <Button size="xs" variant={task.done ? "outline" : "default"} onClick={onRun}>
              {task.done ? "Show me again" : "Show me"}
            </Button>
          </div>
        </Collapse>
      )}
    </li>
  );
}

export default function ChecklistTour({ api }: { readonly api: TourApi }) {
  const motion = useSurfaceMotionSettings();
  const { tasks } = api;
  const total = tasks.length;
  const doneCount = tasks.filter((task) => task.done).length;
  const allDone = total > 0 && doneCount === total;
  const firstUndone = tasks.find((task) => !task.done && task.available)?.id ?? null;

  const [picked, setPicked] = useState<TourTaskId | "none" | null>(null);
  const [hovered, setHovered] = useState<TourTaskId | null>(null);
  const [justDone, setJustDone] = useState<ReadonlySet<TourTaskId>>(() => new Set());
  const previousDone = useRef<ReadonlySet<TourTaskId>>(
    new Set(tasks.filter((t) => t.done).map((t) => t.id)),
  );

  const floating = useFloatingPosition(CHECKLIST_POSITION_KEY);
  const surfaceRef = floating.ref;
  const focusOnSwap = useRef(false);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focusOnSwap.current) return;
    focusOnSwap.current = false;
    const target = api.minimized ? surfaceRef.current : minimizeRef.current;
    target?.focus({ preventScroll: true });
  }, [api.minimized, surfaceRef]);
  const fillRef = useRef<HTMLDivElement>(null);
  const ratio = total === 0 ? 0 : doneCount / total;

  // Detect tasks that flipped to done while the card is open; the next one then opens itself.
  useEffect(() => {
    const now = new Set(tasks.filter((t) => t.done).map((t) => t.id));
    const flipped = [...now].filter((id) => !previousDone.current.has(id));
    previousDone.current = now;
    if (flipped.length === 0) return;
    setJustDone(new Set(flipped));
    setPicked(null);
    const timer = window.setTimeout(() => setJustDone(new Set()), 600);
    return () => window.clearTimeout(timer);
  }, [tasks]);

  // Progress bar width tween.
  useEffect(() => {
    const node = fillRef.current;
    if (!node) return;
    gsap.killTweensOf(node);
    const width = `${ratio * 100}%`;
    if (!motion.active) node.style.width = width;
    else gsap.to(node, { width, duration: motion.seconds(0.3), ease: "power2.out" });
  }, [ratio, motion, api.minimized]);

  // Enter animation whenever the card or pill mounts.
  useEffect(() => {
    const node = surfaceRef.current;
    if (!node || !motion.active) return;
    gsap.fromTo(
      node,
      { opacity: 0 },
      { opacity: 1, duration: motion.seconds(0.24), ease: "power3.out" },
    );
    return () => {
      gsap.killTweensOf(node);
    };
  }, [api.minimized, motion, surfaceRef]);

  const leave = useCallback(
    (done: () => void) => {
      const node = surfaceRef.current;
      if (!node || !motion.active) {
        done();
        return;
      }
      gsap.to(node, {
        opacity: 0,
        duration: motion.seconds(0.14),
        ease: "power2.in",
        onComplete: done,
      });
    },
    [motion, surfaceRef],
  );
  const minimize = useCallback(() => {
    setHovered(null);
    focusOnSwap.current = surfaceRef.current?.contains(document.activeElement) ?? false;
    leave(() => api.setMinimized(true));
  }, [api, leave, surfaceRef]);

  useEffect(() => {
    if (api.minimized) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) minimize();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [api.minimized, minimize]);

  // Code, Browser, extensions, Testing and an open companion panel can host
  // native views. Keep the real, focusable card everywhere else.
  const companionOpen = useRightPanelStore((state) => state.isOpen);
  const needsOverlay =
    api.activeKind === "agents"
      ? companionOpen
      : api.activeKind !== null && !["server", "custom_process", "git"].includes(api.activeKind);
  const mirror = useNativeMirror(
    surfaceRef,
    api.minimized ? "pill" : "dock",
    {
      onEscape: () => {
        if (!api.minimized) minimize();
      },
      onDrag: floating.dragBy,
      onNudge: floating.nudge,
    },
    needsOverlay,
  );
  const mirrored = mirror !== "page" ? "" : undefined;

  const openId = picked === "none" ? null : (picked ?? firstUndone);
  const listRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[data-task][data-open="true"]');
    if (!list || !row || mirrored !== undefined) return;
    const reveal = () => {
      if (list.scrollHeight <= list.clientHeight) return;
      const focused = document.activeElement;
      // A resize can arrive after Tab has already revealed the action at the
      // bottom of a tall row. Keep that control visible instead of jumping back.
      if (focused && row.contains(focused) && row.offsetHeight > list.clientHeight) {
        focused.scrollIntoView({ block: "nearest", behavior: "instant" });
        return;
      }
      row.scrollIntoView({
        block: row.offsetHeight > list.clientHeight ? "start" : "nearest",
        behavior: "instant",
      });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [api.minimized, openId, mirrored]);
  const ringSelector = api.minimized
    ? null
    : (tasks.find((task) => task.id === hovered)?.selector ?? null);

  if (api.minimized) {
    return (
      <button
        ref={floating.attach}
        type="button"
        className="tour-surface tour-checklist-pill rounded-full"
        data-dragging={floating.dragging || undefined}
        data-tour-drag=""
        data-tour-mirrored={mirrored}
        style={floating.style}
        title="Drag to move. Alt+Home returns to the corner."
        aria-label={`Get started, ${doneCount} of ${total} done. Show checklist. Alt and arrow keys move it. Alt+Home resets its position.`}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown Alt+Home"
        {...floating.handleProps}
        onClick={() => {
          if (floating.wasDrag()) return;
          focusOnSwap.current = true;
          leave(() => api.setMinimized(false));
        }}
      >
        <TabsBrandMark className="tour-checklist-pill-mark" label="" />
        <span>
          Get started · {doneCount}/{total}
        </span>
      </button>
    );
  }

  return (
    <>
      <TargetRing selector={ringSelector} motion={motion} />
      <section
        ref={floating.attach}
        className="tour-surface tour-checklist-dock"
        data-docked={floating.docked || undefined}
        data-dragging={floating.dragging || undefined}
        data-tour-mirrored={mirrored}
        style={floating.style}
        aria-label="Get started with Tabs"
      >
        <header
          className="tour-checklist-head tour-checklist-handle"
          data-tour-drag=""
          title="Drag to move. Alt+Home returns to the corner."
          {...floating.handleProps}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 className="tour-checklist-title">
              {allDone ? "You're set up" : "Get started with Tabs"}
            </h2>
            <p className="tour-kicker" aria-live="polite" style={{ margin: "2px 0 0" }}>
              {doneCount} of {total} done
            </p>
          </div>
          <button
            ref={minimizeRef}
            type="button"
            className="tour-checklist-icon-button"
            aria-label="Minimize checklist"
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown Alt+Home"
            onClick={minimize}
          >
            <MinusIcon className="size-3.5" aria-hidden />
          </button>
        </header>
        <div
          className="tour-checklist-bar"
          role="progressbar"
          aria-label="Setup progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={doneCount}
        >
          <div
            ref={fillRef}
            className="tour-checklist-bar-fill"
            style={{ width: `${ratio * 100}%` }}
          />
        </div>
        {allDone ? (
          <div className="tour-checklist-done" aria-live="polite">
            <p>You have opened a project and tried each tool. Everything stays one click away.</p>
            <Button size="sm" onClick={() => leave(api.finish)}>
              Finish
            </Button>
          </div>
        ) : (
          <>
            <ul className="tour-checklist-list" ref={listRef}>
              {tasks.map((task) => (
                <Row
                  key={task.id}
                  task={task}
                  open={openId === task.id}
                  justDone={justDone.has(task.id)}
                  motion={motion}
                  onHover={setHovered}
                  onToggle={() => setPicked(openId === task.id ? "none" : task.id)}
                  onRun={() => api.run(task.id)}
                />
              ))}
            </ul>
            <footer className="tour-checklist-foot">
              <button
                type="button"
                className="tour-checklist-text-button"
                onClick={() => leave(api.finish)}
              >
                End tour
              </button>
            </footer>
          </>
        )}
      </section>
    </>
  );
}
