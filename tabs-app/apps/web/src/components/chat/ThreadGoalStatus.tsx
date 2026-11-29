import type { OrchestrationV2ProviderGoal } from "@tabs/contracts";
import { CheckIcon, GaugeIcon, OctagonAlertIcon, PauseIcon, TargetIcon } from "lucide-react";
import { useState } from "react";
import { useGsapEnter } from "../../hooks/useGsapSurface";
import { formatDuration } from "../../session-logic";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import "./conversation-cards.css";

const titles = {
  active: "Pursuing goal",
  paused: "Goal paused",
  blocked: "Goal blocked",
  usage_limited: "Goal hit a usage limit",
  budget_limited: "Goal reached its token budget",
  complete: "Goal complete",
} satisfies Record<OrchestrationV2ProviderGoal["status"], string>;

const glyphs = {
  active: TargetIcon,
  paused: PauseIcon,
  blocked: OctagonAlertIcon,
  usage_limited: GaugeIcon,
  budget_limited: GaugeIcon,
  complete: CheckIcon,
} satisfies Record<OrchestrationV2ProviderGoal["status"], typeof TargetIcon>;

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
  const enterRef = useGsapEnter<HTMLElement>("panel");
  const Glyph = glyphs[goal.status];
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
      ref={enterRef}
      aria-label="Thread goal"
      className="conv-card mx-auto my-2 w-full max-w-3xl"
    >
      <div className="conv-card-head">
        <Glyph aria-hidden="true" className="conv-card-glyph" />
        <strong role="status" className="conv-card-title">
          {goal.status === "active" && !working ? "Goal set" : titles[goal.status]}
        </strong>
        {usage.length > 0 && <span className="conv-card-meta">{usage.join(" · ")}</span>}
        <div className="conv-card-actions">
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
      </div>
      <p className="conv-card-body">{goal.objective}</p>
    </section>
  );
}
