import type { OrchestrationV2ProviderGoal } from "@tabs/contracts";
import { useState } from "react";
import { formatDuration } from "../../session-logic";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const titles = {
  active: "Pursuing goal",
  paused: "Goal paused",
  blocked: "Goal blocked",
  usage_limited: "Goal hit a usage limit",
  budget_limited: "Goal reached its token budget",
  complete: "Goal complete",
} satisfies Record<OrchestrationV2ProviderGoal["status"], string>;

type GoalControl = "/goal pause" | "/goal resume" | "/goal clear";

export function ThreadGoalStatus({
  goal,
  working,
  canPauseOrResume,
  disabled,
  onCommand,
}: {
  goal: OrchestrationV2ProviderGoal;
  working: boolean;
  canPauseOrResume: boolean;
  disabled: boolean;
  onCommand: (text: GoalControl) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const submit = async (text: GoalControl) => {
    if (pending) return;
    setPending(true);
    try {
      await onCommand(text);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not update goal",
        description: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setPending(false);
    }
  };
  const usage = [];
  if (goal.tokensUsed) {
    const tokens = goal.tokensUsed.toLocaleString();
    usage.push(
      goal.tokenBudget == null
        ? `${tokens} tokens`
        : `${tokens} / ${goal.tokenBudget.toLocaleString()} tokens`,
    );
  }
  if (goal.timeUsedSeconds && goal.timeUsedSeconds >= 60)
    usage.push(formatDuration(goal.timeUsedSeconds * 1000));
  if (goal.checks) usage.push(`${goal.checks} ${goal.checks === 1 ? "check" : "checks"}`);
  return (
    <section
      aria-label="Thread goal"
      className="mx-auto w-full max-w-3xl border-t border-border py-3 text-sm"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <strong role="status" className="font-medium">
          {goal.status === "active" && !working ? "Goal set" : titles[goal.status]}
        </strong>
        {usage.length > 0 && (
          <span className="text-muted-foreground text-xs">{usage.join(" · ")}</span>
        )}
        {canPauseOrResume && goal.status !== "complete" && (
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled || pending}
            onClick={() => void submit(goal.status === "active" ? "/goal pause" : "/goal resume")}
          >
            {goal.status === "active" ? "Pause goal" : "Resume goal"}
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || pending}
          onClick={() => void submit("/goal clear")}
        >
          Clear goal
        </Button>
      </div>
      <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{goal.objective}</p>
    </section>
  );
}
