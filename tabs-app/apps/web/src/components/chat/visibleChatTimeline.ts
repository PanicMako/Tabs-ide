import type { OrchestrationThreadActivity } from "@tabs/contracts";
import type { ToolCallVisibility } from "@tabs/contracts/settings";
import type { TimelineEntry } from "../../session-logic";

export function visibleChatTimeline(
  entries: TimelineEntry[],
  activities: readonly OrchestrationThreadActivity[],
  visibility: ToolCallVisibility,
): TimelineEntry[] {
  if (visibility === "showAll") return entries;
  const successIds = new Set(
    activities
      .filter((activity) => activity.kind === "tool.completed" && activity.tone === "tool")
      .map((activity) => String(activity.id)),
  );
  const visible: TimelineEntry[] = [];
  let hasAssistantResponse = false;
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
      if (entry.message.role === "user") hasAssistantResponse = false;
      if (entry.message.role === "assistant") {
        if (hasAssistantResponse) continue;
        hasAssistantResponse = true;
      }
    }
    visible.push(entry);
  }
  return visible.toReversed();
}
