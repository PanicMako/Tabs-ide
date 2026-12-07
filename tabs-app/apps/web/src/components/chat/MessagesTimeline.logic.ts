import { BrowserWorkflowStage, type BrowserWorkflowResultRef } from "@tabs/contracts";

export function browserWorkflowStatusLine(result: BrowserWorkflowResultRef): string {
  if (result.submitRequiresUser) return "Submit in the original draft";
  if (result.pendingAction === "upload") return "Upload outcome unverified";
  if (result.pendingAction === "submit") return "Submission outcome unverified";
  if (result.resolution)
    return result.resolution.kind === "confirmSent"
      ? "You confirmed it sent"
      : "You confirmed it did not send";
  if (result.evidence === "user") return "You confirmed it";
  if (result.evidence === "connector" || result.partnerCenter) return "Confirmed by Partner Center";
  if (result.stage === "ready_to_upload") return "The page shows Ready to upload";
  return `The page shows ${result.stage.charAt(0).toUpperCase()}${result.stage.slice(1)}`;
}

export function browserWorkflowResultSupersedes(
  next: BrowserWorkflowResultRef,
  previous: BrowserWorkflowResultRef,
): boolean {
  const stages = BrowserWorkflowStage.literals;
  return (
    next.workflowId === previous.workflowId &&
    (stages.indexOf(next.stage) > stages.indexOf(previous.stage) ||
      (next.stage === previous.stage &&
        next.resolution?.kind === "confirmNotSent" &&
        !previous.resolution &&
        !previous.partnerCenter &&
        (!previous.pendingAction ||
          (previous.pendingAction === next.resolution.action &&
            previous.pendingAttemptId === next.resolution.attemptId))) ||
      (next.stage === previous.stage &&
        !!next.pendingAction &&
        !previous.partnerCenter &&
        (!previous.pendingAction || (!!next.pendingAttemptId && !previous.pendingAttemptId))))
  );
}

export interface TimelineDurationMessage {
  id: string;
  role: "user" | "assistant" | "system";
  createdAt: string;
  completedAt?: string | undefined;
}

export function computeMessageDurationStart(
  messages: ReadonlyArray<TimelineDurationMessage>,
): Map<string, string> {
  const result = new Map<string, string>();
  let lastBoundary: string | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      lastBoundary = message.createdAt;
    }
    result.set(message.id, lastBoundary ?? message.createdAt);
    if (message.role === "assistant" && message.completedAt) {
      lastBoundary = message.completedAt;
    }
  }

  return result;
}

export function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}
