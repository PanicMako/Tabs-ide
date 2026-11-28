import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
  OrchestrationV2UserMessageInputIntent,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";

type TimelineRun = Pick<OrchestrationV2Run, "id" | "status">;
type TimelineRunAttempt = Pick<OrchestrationV2RunAttempt, "runId" | "rootNodeId" | "status">;
type TimelineTurnItem = Pick<OrchestrationV2TurnItem, "type" | "runId" | "nodeId"> & {
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
};

export function isOrchestrationV2SupersededInterrupt(input: {
  readonly item: TimelineTurnItem;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): boolean {
  const { item } = input;
  if (item.type !== "run_interrupt_result" || item.runId === null || item.nodeId === null) {
    return false;
  }

  const isSuperseded = input.attempts.some(
    (attempt) =>
      attempt.runId === item.runId &&
      attempt.rootNodeId === item.nodeId &&
      attempt.status === "superseded",
  );
  if (!isSuperseded) {
    return false;
  }

  // Paired stop-then-steer results have a matching request on the same run and
  // must stay visible. Legacy plain-steer results have no request and stay hidden.
  const hasMatchingRequest = input.items.some(
    (candidate) => candidate.type === "run_interrupt_request" && candidate.runId === item.runId,
  );
  return !hasMatchingRequest;
}

export function isOrchestrationV2TurnItemVisible(input: {
  readonly item: TimelineTurnItem;
  readonly runs: ReadonlyArray<TimelineRun>;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): boolean {
  const { item } = input;
  if (
    item.runId !== null &&
    input.runs.some((run) => run.id === item.runId && run.status === "rolled_back")
  ) {
    return false;
  }

  // A queued message is composer state, not conversation history. When its run
  // is cancelled the input never reached the provider, so it must not surface
  // as a transcript row.
  if (
    item.type === "user_message" &&
    item.inputIntent === "queued_turn" &&
    item.runId !== null &&
    input.runs.some((run) => run.id === item.runId && run.status === "cancelled")
  ) {
    return false;
  }

  return !isOrchestrationV2SupersededInterrupt({
    item,
    attempts: input.attempts,
    items: input.items,
  });
}

/** Index once when reconciling a whole timeline after run/attempt state changes. */
export function createOrchestrationV2TurnItemVisibility(input: {
  readonly runs: ReadonlyArray<TimelineRun>;
  readonly attempts: ReadonlyArray<TimelineRunAttempt>;
  readonly items: ReadonlyArray<TimelineTurnItem>;
}): (item: TimelineTurnItem) => boolean {
  const statuses = new Map(input.runs.map((run) => [run.id, run.status]));
  const supersededRoots = new Map<
    TimelineRunAttempt["runId"],
    Set<TimelineRunAttempt["rootNodeId"]>
  >();
  for (const attempt of input.attempts) {
    if (attempt.status !== "superseded") continue;
    let roots = supersededRoots.get(attempt.runId);
    if (roots === undefined) supersededRoots.set(attempt.runId, (roots = new Set()));
    roots.add(attempt.rootNodeId);
  }
  const interruptRuns = new Set(
    input.items.filter((item) => item.type === "run_interrupt_request").map((item) => item.runId),
  );
  return (item) => {
    const status = item.runId === null ? undefined : statuses.get(item.runId);
    if (status === "rolled_back") return false;
    if (
      status === "cancelled" &&
      item.type === "user_message" &&
      item.inputIntent === "queued_turn"
    )
      return false;
    return !(
      item.type === "run_interrupt_result" &&
      item.runId !== null &&
      item.nodeId !== null &&
      supersededRoots.get(item.runId)?.has(item.nodeId) === true &&
      !interruptRuns.has(item.runId)
    );
  };
}

/** These rows do not count as provider output for recovering an unphased reply. */
export const nonOutputTurnItemTypes: readonly OrchestrationV2TurnItem["type"][] = [
  "user_message",
  "notification",
  "system_notice",
  "checkpoint",
  "proposed_plan",
  "fork",
  "handoff",
  "run_interrupt_request",
  "run_interrupt_result",
  "secret_request",
  "feedback_request",
  "subagent",
];
const nonOutputTypes = new Set(nonOutputTurnItemTypes);

type AssistantTurnItem = Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>;

export function isSupersededAssistantReply(
  item: AssistantTurnItem,
  supersededAt: number,
  isLastOutput: boolean,
): boolean {
  if (item.streaming) return false;
  if (item.phase !== undefined) return item.phase === "final_answer";
  // A provider can close a partial message at the same moment as the attempt.
  return (
    item.status === "completed" &&
    isLastOutput &&
    item.completedAt != null &&
    DateTime.toEpochMillis(item.completedAt) < supersededAt
  );
}

/** Classify local output using node identity, including tool output hidden by Zen. */
export function supersededAssistantReplies(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  attempts: ReadonlyArray<OrchestrationV2RunAttempt>,
  nodes: ReadonlyArray<OrchestrationV2ExecutionNode>,
): ReadonlyMap<OrchestrationV2TurnItem["id"], boolean> {
  const attemptsByRoot = new Map(
    attempts
      .filter((attempt) => attempt.status === "superseded")
      .map((attempt) => [attempt.rootNodeId, attempt]),
  );
  const replies = new Map<OrchestrationV2TurnItem["id"], boolean>();
  if (attemptsByRoot.size === 0) return replies;
  const rootByNode = new Map(nodes.map((node) => [node.id, node.rootNodeId]));
  const lastByAttempt = new Map<OrchestrationV2RunAttempt["id"], OrchestrationV2TurnItem>();
  const assistantItems: Array<readonly [AssistantTurnItem, OrchestrationV2RunAttempt]> = [];
  for (const item of items) {
    if (item.nodeId == null || item.runId == null || nonOutputTypes.has(item.type)) continue;
    const attempt =
      attemptsByRoot.get(item.nodeId) ??
      attemptsByRoot.get(rootByNode.get(item.nodeId) ?? item.nodeId);
    if (attempt?.runId !== item.runId) continue;
    const previous = lastByAttempt.get(attempt.id);
    if (
      previous === undefined ||
      item.ordinal > previous.ordinal ||
      (item.ordinal === previous.ordinal && item.id > previous.id)
    ) {
      lastByAttempt.set(attempt.id, item);
    }
    if (item.type === "assistant_message") assistantItems.push([item, attempt]);
  }
  for (const [item, attempt] of assistantItems) {
    replies.set(
      item.id,
      isSupersededAssistantReply(
        item,
        attempt.completedAt === null ? Number.NaN : DateTime.toEpochMillis(attempt.completedAt),
        lastByAttempt.get(attempt.id) === item,
      ),
    );
  }
  return replies;
}
