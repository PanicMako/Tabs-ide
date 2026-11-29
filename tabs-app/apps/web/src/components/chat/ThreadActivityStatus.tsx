import type { OrchestrationLatestTurnState } from "@tabs/contracts";
import type { ScreenReaderAnnouncements } from "@tabs/contracts/settings";
import { useEffect, useRef } from "react";
import { threadActivityStatusLabels, type WindowTitleStatus } from "../../lib/windowTitle";
import type { TimelineEntry } from "../../session-logic";

const activityGapMs = 2_000;
const messageLimit = 500;

function turnDetails(entries: readonly TimelineEntry[]) {
  const messages = new Map<string, string>();
  let step: string | null = null;
  let continued = false;

  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!entry) continue;
    if (entry.kind === "message" && entry.message.role === "user") break;
    if (entry.kind === "work" && entry.entry.tone === "tool") {
      if (!continued) step = entry.entry.label;
      continued = true;
    }
    if (entry.kind === "message" && entry.message.role === "assistant") {
      if (continued && !entry.message.streaming) messages.set(entry.id, entry.message.text);
      continued = true;
    }
  }
  return { messages, step };
}

function writeAnnouncement(region: HTMLElement | null, text: string) {
  if (region) region.textContent = region.textContent === text && text ? `${text}\u00a0` : text;
}

/** Speak transitions in the open thread, with a silent baseline when switching threads. */
export function ThreadActivityStatus({
  status,
  requestId,
  outcome,
  level,
  entries,
}: {
  status: WindowTitleStatus;
  requestId?: string | undefined;
  outcome?: OrchestrationLatestTurnState | undefined;
  level: ScreenReaderAnnouncements;
  entries: readonly TimelineEntry[];
}) {
  const region = useRef<HTMLSpanElement>(null);
  const detailRegion = useRef<HTMLSpanElement>(null);
  const previous = useRef({ status, requestId });
  const details = useRef<
    (ReturnType<typeof turnDetails> & { level: ScreenReaderAnnouncements }) | null
  >(null);
  const spokenStep = useRef<string | null>(null);
  const quietUntil = useRef(0);

  useEffect(() => {
    const last = previous.current;
    previous.current = { status, requestId };
    if (last.status === status && last.requestId === requestId) return;
    const announcement = status
      ? threadActivityStatusLabels[status]
      : outcome === "error"
        ? "Failed"
        : outcome === "interrupted"
          ? "Stopped"
          : outcome === "completed"
            ? "Done"
            : "";
    writeAnnouncement(region.current, announcement);
  }, [status, requestId, outcome]);

  useEffect(() => {
    if (level === "status") {
      details.current = null;
      spokenStep.current = null;
      writeAnnouncement(detailRegion.current, "");
      return;
    }
    const next = turnDetails(entries);
    const last = details.current;
    details.current = { ...next, level };
    if (last?.level !== level || status === null) {
      spokenStep.current = next.step;
      return;
    }
    const newMessages = Array.from(next.messages)
      .toReversed()
      .flatMap(([id, text]) => (last.messages.has(id) || !text.trim() ? [] : [text.trim()]));
    if (newMessages.length > 0) {
      const text = newMessages.join("\n");
      const announcement =
        text.length > messageLimit
          ? `${text.slice(0, messageLimit).trimEnd()}. More in the thread.`
          : text;
      writeAnnouncement(detailRegion.current, announcement);
      quietUntil.current =
        Date.now() + Math.min(15_000, Math.max(activityGapMs, announcement.length * 50));
    }
    if (status !== "working" || !next.step) {
      spokenStep.current = null;
      return;
    }
    const step = next.step;
    if (level !== "everything" || spokenStep.current === step) return;
    const timer = setTimeout(
      () => {
        spokenStep.current = step;
        writeAnnouncement(detailRegion.current, step);
        quietUntil.current = Date.now() + activityGapMs;
      },
      Math.max(0, quietUntil.current - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [entries, level, status]);

  return (
    <>
      <span ref={region} className="sr-only" role="status" aria-atomic="true" />
      <span ref={detailRegion} className="sr-only" role="status" aria-atomic="true" />
    </>
  );
}
