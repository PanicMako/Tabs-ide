import type { OrchestrationThreadActivity, RunId } from "@tabs/contracts";
import type { ToolCallVisibility } from "@tabs/contracts/settings";
import type { TimelineEntry } from "../../session-logic";

function isSteer(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    (entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer")
  );
}

function steerReplies(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const replies = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    const reply = entry.kind === "message" && entry.message.role === "assistant";
    if (candidate !== null && reply) replies.add(candidate);
    candidate = null;
    if (entry.kind === "message" && entry.message.role === "user") {
      awaitingReply = isSteer(entry);
    } else if (reply && awaitingReply) {
      if (!entry.message.streaming && entry.message.supersededReply !== false) candidate = entry.id;
      awaitingReply = false;
    }
  }
  return replies;
}

export function visibleChatTimeline(
  entries: readonly TimelineEntry[],
  activities: readonly OrchestrationThreadActivity[],
  visibility: ToolCallVisibility,
  activeResponse: { readonly runId: RunId | null } | null = null,
): readonly TimelineEntry[] {
  if (visibility === "showAll") return entries;
  const successIds = new Set(
    activities
      .filter((activity) => activity.kind === "tool.completed" && activity.tone === "tool")
      .map((activity) => String(activity.id)),
  );
  const visible: TimelineEntry[] = [];
  const assistantRuns = new Set<RunId>();
  const retainedReplies = visibility === "zen" ? steerReplies(entries) : null;
  const liveResponseBoundary =
    visibility === "zen" && activeResponse !== null
      ? entries.findLastIndex(
          (entry) => entry.kind === "message" && entry.message.role === "user" && !isSteer(entry),
        )
      : entries.length;
  let hasUnscopedReply = false;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!entry) continue;
    if (entry.kind === "work" && !entry.entry.mcpApp && !entry.entry.htmlRender) {
      const hidden =
        visibility === "hideSuccessful"
          ? successIds.has(entry.id)
          : entry.entry.tone === "tool" || entry.entry.tone === "thinking";
      if (hidden) continue;
    }
    if (visibility === "zen" && entry.kind === "message") {
      const { message } = entry;
      if (message.role === "user" && !isSteer(entry)) hasUnscopedReply = false;
      if (message.role === "assistant" && message.supersededReply === false) continue;
      if (message.role === "assistant" && !retainedReplies?.has(entry.id)) {
        const confirmedReply =
          (message.assistantPhase === "final_answer" || message.supersededReply === true) &&
          !message.streaming;
        if (
          !confirmedReply &&
          index > liveResponseBoundary &&
          (message.runId === undefined || activeResponse?.runId === null)
        ) {
          continue;
        }
        if (message.runId !== undefined) {
          if (
            !confirmedReply &&
            (activeResponse?.runId === message.runId || assistantRuns.has(message.runId))
          ) {
            continue;
          }
          assistantRuns.add(message.runId);
        } else {
          if (!confirmedReply && hasUnscopedReply) continue;
          hasUnscopedReply = true;
        }
      }
    }
    visible.push(entry);
  }
  return visible.toReversed();
}
