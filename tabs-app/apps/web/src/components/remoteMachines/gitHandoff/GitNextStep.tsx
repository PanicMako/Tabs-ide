import { ChevronDownIcon, HelpCircleIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Thread } from "~/types";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { toastManager } from "../../ui/toast";
import { ActionButton, ProblemNote } from "./HandoffControls";
import type { HandoffAction } from "./handoffModel";
import {
  ACTION_LABEL,
  disabledReason,
  failedAction,
  otherSteps,
  stepState,
  stepSub,
  whyThisStep,
} from "./handoffText";
import { useGitHandoff, type GitHandoff } from "./useGitHandoff";
import { useSwap } from "./useSwap";

export interface GitNextStepProps {
  readonly thread: Thread;
  readonly environmentId: string;
}

/** The one primary control. It swaps with a quick fade when the real next step changes. */
function NextStep({ h }: { h: GitHandoff }) {
  const target = h.next ?? (h.pr ? "pr" : null);
  const { shown, ref } = useSwap<HandoffAction | null>(target);
  const reason = shown ? disabledReason(h, shown) : null;
  return (
    <div ref={ref} className="flex flex-col items-start gap-1.5" aria-live="polite">
      {shown ? (
        <span title={reason ?? undefined} className="inline-flex">
          <ActionButton h={h} action={shown} size="sm" primary={shown === h.next} />
        </span>
      ) : (
        <span className="px-2 text-xs text-muted-foreground">Up to date</span>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Reading Git state"
      className="h-8 w-36 rounded-control bg-secondary"
    />
  );
}

/**
 * Thread-header Git handoff: one button that always shows the real next step. "Why this?" explains
 * the state in plain words and the menu holds the other steps.
 */
export default function GitNextStep({ thread, environmentId }: GitNextStepProps) {
  const h = useGitHandoff(thread, environmentId);
  const why = whyThisStep(h);
  const failed = failedAction(h);
  const problem = failed ? h.problems[failed] : undefined;

  /* The header has no inline error area, so a new failure also surfaces as a toast. */
  const reported = useRef(problem);
  useEffect(() => {
    if (!problem || problem === reported.current) return;
    reported.current = problem;
    toastManager.add({ type: "error", title: problem.title, description: problem.fix });
  }, [problem]);

  if (!h.available) return null;
  const others = otherSteps(h);
  const menuBusy = h.busy !== null || h.running;
  return (
    <>
      <div className="flex items-center gap-1" data-slot="smart-handoff">
        {h.loading ? <Skeleton /> : <NextStep h={h} />}
        <Popover>
          <PopoverTrigger
            aria-label="Why this?"
            className="surface-control flex h-8 items-center gap-1 rounded-control px-2 text-xs text-muted-foreground"
          >
            <HelpCircleIcon className="size-3.5" aria-hidden="true" />
            Why this?
          </PopoverTrigger>
          <PopoverPopup align="end" className="w-80">
            <div className="flex flex-col gap-2 p-4">
              <div
                className="text-[15px]"
                style={{ fontFamily: "var(--font-section, var(--font-sans))" }}
              >
                {why.headline}
              </div>
              <ul className="flex flex-col gap-1.5 text-xs leading-relaxed text-muted-foreground">
                {why.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {failed && (
                <ProblemNote problem={h.problems[failed]!} onRetry={() => void h.start(failed)} />
              )}
            </div>
          </PopoverPopup>
        </Popover>
        <Menu>
          <MenuTrigger
            aria-label="Other Git steps"
            className="surface-control flex h-8 items-center rounded-control px-1.5 text-muted-foreground"
          >
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup align="end" className="w-72">
            {others.map((a) => {
              const state = stepState(h, a);
              const viewPr = a === "pr" && h.pr;
              return (
                <MenuItem
                  key={a}
                  disabled={
                    h.loading ||
                    (viewPr ? h.busy !== null : state === "locked" || state === "done" || menuBusy)
                  }
                  onClick={() => (viewPr ? h.openPr() : void h.start(a))}
                >
                  <span className="flex min-w-0 flex-col">
                    <span>
                      {viewPr
                        ? h.pr?.number
                          ? `View pull request #${h.pr.number}`
                          : "View pull request"
                        : ACTION_LABEL[a]}
                    </span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">
                      {stepSub(h, a)}
                    </span>
                  </span>
                </MenuItem>
              );
            })}
            {others.length === 0 && <MenuItem disabled>Nothing else to do</MenuItem>}
          </MenuPopup>
        </Menu>
      </div>
      {h.confirmDialog}
    </>
  );
}
