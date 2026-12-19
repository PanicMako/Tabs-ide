import { useAtomValue } from "@effect/atom-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";
import {
  physicalInputOwner,
  stopPhysicalInput,
  usePhysicalInputStore,
  type PhysicalInputEntry,
} from "~/lib/agentPhysicalInputStore";
import { OPEN_THREAD_EVENT } from "~/lib/agentControl";
import { AGENT_HANDOFF_LABELS } from "~/lib/agentHandoffLabels";
import { WINDOW_STOP_UNCONFIRMED } from "~/lib/nativeWindowHandoff";
import { threadsAtom } from "../../state/threads";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const ACTIVITY_LABEL: Record<PhysicalInputEntry["activity"], string> = {
  checking_foreground: "Checking window focus",
  needs_foreground: "Bring window to front",
  // The desktop keeps its last delivery until the next action or takeover.
  foreground: "Used physical input",
};

/**
 * The title bar can open the owning conversation or end the displayed window's
 * grant without switching projects or disturbing the active composer.
 */
export function AgentPhysicalInputIndicator() {
  const entries = Object.values(usePhysicalInputStore((state) => state.entries));
  const threads = useAtomValue(threadsAtom);
  const entry = entries[0];
  const [stopping, setStopping] = useState<PhysicalInputEntry>();
  const thread = entry && physicalInputOwner(threads, entry.location);
  const name = thread?.title?.trim() || "A conversation";
  const extra = entries.length > 1 ? ` (+${entries.length - 1} more)` : "";
  const label = entry
    ? stopping === entry
      ? "Ending window access…"
      : ACTIVITY_LABEL[entry.activity]
    : "";
  const text = entry ? `${label} · ${name}${extra}` : "";
  async function stop(approved: PhysicalInputEntry) {
    setStopping(approved);
    try {
      const result = await stopPhysicalInput(approved);
      toastManager.add(
        result === "stopped"
          ? { type: "success", title: "Desktop window access ended" }
          : {
              type: "info",
              title: "Window access changed",
              description: "Check the current grant in the original conversation.",
            },
      );
    } catch {
      toastManager.add(WINDOW_STOP_UNCONFIRMED);
    } finally {
      setStopping((current) => (current === approved ? undefined : current));
    }
  }
  return (
    <>
      <span role="status" aria-atomic="true" className="sr-only">
        {text}
      </span>
      {entry && (
        <div className="no-drag flex h-7 min-w-0 max-w-[min(100%,16rem)] items-center gap-0.5 rounded-[var(--radius-control)] border border-border/60 bg-muted/40 pe-0.5 text-xs text-muted-foreground backdrop-blur">
          <button
            type="button"
            aria-label={`${text}. Open conversation.`}
            title={`Open conversation · ${name}`}
            className="flex h-full min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] ps-2 pe-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={() =>
              window.dispatchEvent(new CustomEvent(OPEN_THREAD_EVENT, { detail: entry.location }))
            }
          >
            <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
            <span className="truncate">
              {label} · <bdi>{name}</bdi>
              {extra}
            </span>
          </button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title={`${AGENT_HANDOFF_LABELS.stopAgent} · ${name}`}
            aria-label={`${AGENT_HANDOFF_LABELS.stopAgent} access to the desktop window in ${name}`}
            disabled={stopping === entry}
            onClick={() => void stop(entry)}
          >
            <SquareIcon className="size-3 fill-current" aria-hidden="true" />
          </Button>
        </div>
      )}
    </>
  );
}
