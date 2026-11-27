import type { OrchestrationThreadActivity, RunId } from "@tabs/contracts";
import type { ToolCallVisibility } from "@tabs/contracts/settings";
import type { TimelineEntry } from "../../session-logic";

export function visibleChatTimeline(
  entries: TimelineEntry[],
  activities: readonly OrchestrationThreadActivity[],
  visibility: ToolCallVisibility,
  activeResponse: { readonly runId: RunId | null } | null = null,
): TimelineEntry[] {
  if (visibility === "showAll") return entries;
  const successIds = new Set(
    activities
      .filter((activity) => activity.kind === "tool.completed" && activity.tone === "tool")
      .map((activity) => String(activity.id)),
  );
  const visible: TimelineEntry[] = [];
  const assistantRuns = new Set<RunId>();
  const liveResponseBoundary =
    visibility === "zen" && activeResponse !== null
      ? entries.findLastIndex((entry) => entry.kind === "message" && entry.message.role === "user")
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
      if (message.role === "user") hasUnscopedReply = false;
      if (message.role === "assistant") {
        if (
          index > liveResponseBoundary &&
          (message.runId === undefined || activeResponse?.runId === null)
        ) {
          continue;
        }
        if (message.runId !== undefined) {
          if (activeResponse?.runId === message.runId || assistantRuns.has(message.runId)) continue;
          assistantRuns.add(message.runId);
        } else {
          if (hasUnscopedReply) continue;
          hasUnscopedReply = true;
        }
      }
    }
    visible.push(entry);
  }
  return visible.toReversed();
}
