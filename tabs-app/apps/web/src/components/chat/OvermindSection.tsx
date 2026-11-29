import {
  groupOvermindTasks,
  listOvermindTasks,
  summarizeOvermindSubagents,
  type OvermindTaskRow,
} from "@tabs/shared/overmind";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleXIcon,
} from "lucide-react";
import gsap from "gsap";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { MOTION_EASE } from "../../lib/motion";
import { useSurfaceMotionSettings } from "../../panelAnimations";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { ServerProvider } from "@tabs/contracts";
import { SUBAGENT_ROLE_LABELS, SubagentTeamCard, type TeamModel } from "./OvermindWorkerPicker";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import "./composer-menu.css";
import "./overmind.css";

const ACTIVE_STATUSES = new Set(["pending", "running", "waiting", "starting", "queued"]);
const FAILED_STATUSES = new Set(["failed", "interrupted", "cancelled"]);

/** Plain words for the delegated-task status the sub-thread row already carries. */
function statusLabel(status: string): string {
  switch (status) {
    case "running":
    case "starting":
      return "Working";
    case "waiting":
      return "Needs attention";
    case "idle":
      return "Idle";
    case "pending":
    case "queued":
      return "Queued";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "interrupted":
      return "Stopped";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

function StatusGlyph({ status }: { readonly status: string }) {
  const tone = FAILED_STATUSES.has(status) || status === "waiting" ? "attention" : "quiet";
  const Icon =
    status === "completed"
      ? CircleCheckIcon
      : status === "failed" || status === "interrupted" || status === "cancelled"
        ? CircleXIcon
        : status === "waiting"
          ? CircleAlertIcon
          : ACTIVE_STATUSES.has(status) && status !== "pending" && status !== "queued"
            ? CircleDotIcon
            : CircleDashedIcon;
  return (
    <span className="ovm-glyph" data-tone={tone} aria-hidden="true">
      <Icon className="size-3.5" />
    </span>
  );
}

export interface OvermindSectionProps {
  readonly subagents: ReadonlyArray<{
    readonly id: string;
    readonly title?: string | null;
    readonly status: string;
    readonly childThreadId?: string | null;
    readonly result?: string | null;
  }>;
  readonly rowClassName: string;
  readonly disabled: boolean;
  readonly disabledReason: string | null;
  readonly onOpenThread: (threadId: string) => void;
  readonly onStop: (subagentId: string, childThreadId: string) => void;
  readonly canStop?: (subagentId: string) => boolean;
  readonly stoppingId?: string | null;
  readonly stopDisabled?: boolean;
  readonly environmentId?: string | undefined;
  /** Providers a sub-agent may run on; the picker is hidden when empty. */
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly onStart: (goal: string) => Promise<void>;
  /** This thread's model, which leads the plan. */
  readonly lead?: TeamModel | null | undefined;
}

/**
 * The lead thread's Overmind plan: one row per sub-thread with its live
 * status, and the action that hands the lead a goal to plan and fan out.
 */
export function OvermindSection(props: OvermindSectionProps) {
  const goalInputId = useId();
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tasks = listOvermindTasks(props.subagents);
  const groups = groupOvermindTasks(tasks);
  const summary = summarizeOvermindSubagents(props.subagents);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await props.onStart(goal);
      setGoal("");
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div aria-label="Overmind" className="space-y-1">
      <div className="ovm-head">
        <div className="min-w-0">
          <p className="ovm-title">Overmind</p>
          {summary === null && (
            <p className="ovm-empty">
              Splits a big goal into parallel threads (research, design, build, test) and merges the
              result. Each task shows up in the sidebar.
            </p>
          )}
          {summary === null && props.disabledReason !== null && (
            <p className="ovm-empty">{props.disabledReason}.</p>
          )}
          {summary !== null && (
            <p className="ovm-summary" role="status">
              {summary.done} of {summary.total} done
              {summary.active > 0 ? ` · ${summary.active} running` : ""}
              {summary.attention > 0 ? ` · ${summary.attention} need attention` : ""}
              {summary.failed > 0 ? ` · ${summary.failed} failed` : ""}
            </p>
          )}
        </div>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
          disabled={props.disabled}
          title={props.disabledReason ?? "Plan a big goal and run it as parallel sub-threads"}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {tasks.length > 0 ? "New plan" : "Start"}
        </Button>
      </div>

      {groups.map((group) => (
        <section
          key={group.role ?? "other"}
          aria-label={`${group.role ? SUBAGENT_ROLE_LABELS[group.role] : "Other"} tasks`}
        >
          {/* A plan from before task types has nothing to group by. */}
          {(group.role !== null || groups.length > 1) && (
            <div className="cm-heading flex items-baseline justify-between gap-2">
              <span>{group.role ? SUBAGENT_ROLE_LABELS[group.role] : "Other"}</span>
              <span className="ovm-group-count">
                {group.done} of {group.tasks.length}
              </span>
            </div>
          )}
          <ul className="cm-list">
            {group.tasks.map((task) => (
              <OvermindTaskItem
                key={task.subagentId}
                task={task}
                onOpenThread={props.onOpenThread}
                onStop={props.onStop}
                canStop={props.canStop?.(task.subagentId) ?? true}
                stopping={props.stoppingId === task.subagentId}
                stopDisabled={props.stopDisabled ?? false}
              />
            ))}
          </ul>
        </section>
      ))}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Overmind</DialogTitle>
              <DialogDescription>
                This thread leads: it splits the goal into tasks, runs each as its own thread in
                parallel, then merges, checks and reports back.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 px-6 pt-2">
              <label className="sr-only" htmlFor={goalInputId}>
                Goal
              </label>
              <Textarea
                id={goalInputId}
                className="min-h-28"
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder="What should Overmind get done?"
              />
              <SubagentTeamCard
                environmentId={props.environmentId}
                providers={props.providers}
                lead={props.lead ?? null}
              />
              {error !== null && (
                <p role="alert" className="ovm-field-error">
                  {error}
                </p>
              )}
            </div>
            <DialogFooter className="mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button disabled={starting || goal.trim() === ""} onClick={() => void start()}>
                {starting ? "Starting…" : "Plan with Overmind"}
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

/** First line of a result, for the collapsed row. */
function resultPreview(result: string): string {
  return result.trim().split("\n", 1)[0] ?? "";
}

function OvermindTaskItem(props: {
  readonly task: OvermindTaskRow;
  readonly onOpenThread: (threadId: string) => void;
  readonly onStop: (subagentId: string, childThreadId: string) => void;
  readonly canStop: boolean;
  readonly stopping: boolean;
  readonly stopDisabled: boolean;
}) {
  const { task } = props;
  const [expanded, setExpanded] = useState(false);
  const motion = useSurfaceMotionSettings();
  const resultRef = useRef<HTMLSpanElement | null>(null);
  const heightRef = useRef<number | null>(null);
  const failed = FAILED_STATUSES.has(task.status);
  const active = ACTIVE_STATUSES.has(task.status);
  const attention = failed || task.status === "waiting";
  const result = task.result?.trim() ?? "";

  // Opening and closing the result eases the row between its two heights.
  useLayoutEffect(() => {
    const node = resultRef.current;
    if (!node) return;
    const from = heightRef.current;
    const to = node.getBoundingClientRect().height;
    heightRef.current = to;
    if (from === null || !motion.active || Math.abs(from - to) < 1) return;
    gsap.fromTo(
      node,
      { height: from },
      {
        height: to,
        duration: motion.seconds(0.6),
        ease: MOTION_EASE.settle,
        clearProps: "height",
        overwrite: true,
      },
    );
    return () => {
      gsap.killTweensOf(node);
      gsap.set(node, { clearProps: "height" });
    };
  }, [expanded, motion.active, motion.seconds]);

  return (
    <li className="ovm-row">
      <StatusGlyph status={task.status} />
      <div className="ovm-body">
        <div className="flex items-baseline gap-2">
          <span className="ovm-name min-w-0 flex-1">{task.title}</span>
          <span className="ovm-status" data-tone={attention ? "attention" : "quiet"}>
            {statusLabel(task.status)}
          </span>
        </div>
        {result !== "" && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? "Hide result" : "Show result"}
            className="ovm-result"
            onClick={() => setExpanded(!expanded)}
          >
            <span ref={resultRef} className="block overflow-hidden">
              {expanded ? (
                <span className="block whitespace-pre-wrap break-words">{result}</span>
              ) : (
                <span className="block truncate">{resultPreview(result)}</span>
              )}
            </span>
          </button>
        )}
        <div className="ovm-meta">
          <span className="ovm-key">{task.taskKey}</span>
          {task.childThreadId !== null && (
            <button
              type="button"
              className="ovm-link"
              onClick={() => props.onOpenThread(task.childThreadId!)}
            >
              Open
            </button>
          )}
          {active && props.canStop && task.childThreadId !== null && (
            <button
              type="button"
              className="ovm-link"
              aria-label={`Stop subagent ${task.title}`}
              disabled={props.stopDisabled}
              onClick={() => props.onStop(task.subagentId, task.childThreadId!)}
            >
              <span role="status">{props.stopping ? "Stopping…" : "Stop"}</span>
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
