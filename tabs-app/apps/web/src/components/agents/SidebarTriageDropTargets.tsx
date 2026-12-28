import type { ProjectId } from "@tabs/contracts";
import { useState } from "react";
import { useT } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { isSettled, isSnoozed } from "../../state/threadLifecycle";
import type { Thread } from "../../types";
import {
  AGENT_THREAD_DRAG_MIME,
  clearActiveAgentDrag,
  isAgentThreadDragEvent,
  parseAgentThreadDrag,
  useActiveAgentDrag,
  validateAgentDragPayload,
} from "./agentDragPayload";

type TriageAction = "pin" | "settle" | "snooze";

export function SidebarTriageDropTargets({
  environmentId,
  projectId,
  roots,
  dispatch,
}: {
  environmentId: string;
  projectId: ProjectId;
  roots: {
    active: readonly Thread[];
    snoozed: readonly Thread[];
    settled: readonly Thread[];
  };
  dispatch: (thread: Thread, action: TriageAction) => Promise<void>;
}) {
  const t = useT();
  const [target, setTarget] = useState<string | null>(null);
  const drag = validateAgentDragPayload(useActiveAgentDrag(), environmentId, projectId);
  if (!drag) return null;
  const matches = (candidate: Thread) =>
    candidate.id === drag.threadId &&
    candidate.projectId === projectId &&
    (candidate.environmentId ?? environmentId) === environmentId;
  const thread =
    roots.active.find(matches) ?? roots.snoozed.find(matches) ?? roots.settled.find(matches);
  if (!thread) return null;
  const snoozed = isSnoozed(thread);
  const settled = isSettled(thread, thread.updatedAt ?? thread.createdAt);
  const running =
    thread.sidebarWork?.running ||
    thread.activeRunId ||
    thread.latestTurn?.state === "running" ||
    thread.session?.status === "running";
  const pendingRequest = thread.sidebarWork?.pendingRequest;
  const destinations: { label: string; action: TriageAction }[] = [];
  if (!thread.pinnedAt) destinations.push({ label: t("Pin"), action: "pin" });
  if (snoozed) destinations.push({ label: t("Wake"), action: "snooze" });
  else if (settled) destinations.push({ label: t("Reopen"), action: "settle" });
  else {
    if (thread.pinnedAt) destinations.push({ label: t("Unpin"), action: "pin" });
    if (!pendingRequest?.approval) destinations.push({ label: t("Snooze 1h"), action: "snooze" });
  }
  if (!settled && !running && !pendingRequest)
    destinations.push({ label: t("Done"), action: "settle" });
  if (destinations.length === 0) return null;

  return (
    <div className="flex shrink-0 justify-around gap-1 border-t border-border/50 px-2 py-1 text-xs">
      {destinations.map(({ label, action }) => (
        <div
          key={label}
          className={cn(
            "flex min-h-8 flex-1 items-center justify-center rounded-lg border border-dashed px-1 text-center",
            target === label
              ? "border-foreground/40 bg-accent"
              : "border-border text-muted-foreground",
          )}
          onDragOver={(event) => {
            if (!isAgentThreadDragEvent(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setTarget(label);
          }}
          onDragLeave={() => setTarget(null)}
          onDrop={(event) => {
            if (!isAgentThreadDragEvent(event)) return;
            const payload = validateAgentDragPayload(
              parseAgentThreadDrag(event.dataTransfer.getData(AGENT_THREAD_DRAG_MIME)),
              environmentId,
              projectId,
            );
            if (payload?.threadId !== thread.id) return;
            event.preventDefault();
            event.stopPropagation();
            setTarget(null);
            clearActiveAgentDrag();
            void dispatch(thread, action);
          }}
        >
          {label}
        </div>
      ))}
    </div>
  );
}
