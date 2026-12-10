import type { MessageId, OrchestrationV2ThreadProjection } from "@tabs/contracts";
import { Equal } from "effect";
import { useCallback, useSyncExternalStore } from "react";

export function createStreamingAssistantText() {
  const text = new Map<MessageId, string>();
  const listeners = new Map<MessageId, Set<() => void>>();
  const write = (id: MessageId, value: string | undefined) => {
    if (text.get(id) === value) return;
    if (value === undefined) text.delete(id);
    else text.set(id, value);
    for (const listener of listeners.get(id) ?? []) listener();
  };
  return {
    read: (id: MessageId) => text.get(id),
    subscribe(id: MessageId, listener: () => void) {
      const current = listeners.get(id) ?? new Set();
      listeners.set(id, current);
      current.add(listener);
      return () => {
        current.delete(listener);
        if (current.size === 0) listeners.delete(id);
      };
    },
    write,
    finish(projection: OrchestrationV2ThreadProjection) {
      for (const id of text.keys()) {
        const message = projection.messages.find((candidate) => candidate.id === id);
        write(id, message?.streaming ? message.text : undefined);
      }
    },
  };
}

export type StreamingAssistantText = ReturnType<typeof createStreamingAssistantText>;

export function useStreamingAssistantText(
  source: StreamingAssistantText | undefined,
  id: MessageId,
  fallback: string,
) {
  const subscribe = useCallback(
    (listener: () => void) => source?.subscribe(id, listener) ?? (() => {}),
    [id, source],
  );
  const getSnapshot = useCallback(() => source?.read(id) ?? fallback, [fallback, id, source]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function onlyChanged<T>(before: readonly T[], after: readonly T[]): { before: T; after: T } | null {
  if (before.length !== after.length) return null;
  let change = null;
  for (let index = 0; index < after.length; index += 1) {
    if (before[index] === after[index]) continue;
    if (change) return null;
    change = { before: before[index]!, after: after[index]! };
  }
  return change;
}

function sameStreamingRecord<
  T extends { text: string; updatedAt: unknown; attachments?: readonly unknown[] | undefined },
>(before: T, after: T): boolean {
  const {
    text: _beforeText,
    updatedAt: _beforeTime,
    attachments: beforeFiles,
    ...beforeMetadata
  } = before;
  const {
    text: _afterText,
    updatedAt: _afterTime,
    attachments: afterFiles,
    ...afterMetadata
  } = after;
  return (
    Object.keys(beforeMetadata).length === Object.keys(afterMetadata).length &&
    Object.entries(afterMetadata).every(([key, value]) =>
      Equal.equals(beforeMetadata[key as keyof typeof beforeMetadata], value),
    ) &&
    (beforeFiles === afterFiles ||
      JSON.stringify(beforeFiles ?? []) === JSON.stringify(afterFiles ?? []))
  );
}

/** Existing assistant text can update independently. General projection updates remain authoritative. */
export function streamingAssistantTextChange(
  previous: OrchestrationV2ThreadProjection | null,
  next: OrchestrationV2ThreadProjection,
): { id: MessageId; text: string } | "turn-item" | null {
  if (!previous) return null;
  const { messages, turnItems, visibleTurnItems, updatedAt: _now, ...metadata } = next;
  if (
    Object.entries(metadata).some(
      ([key, value]) => previous[key as keyof typeof metadata] !== value,
    )
  ) {
    return null;
  }
  if (messages === previous.messages) {
    const items = onlyChanged(previous.turnItems, turnItems);
    const assistant = items?.after;
    if (
      !items ||
      assistant?.type !== "assistant_message" ||
      items.before.type !== "assistant_message" ||
      !assistant.streaming ||
      !messages.some((message) => message.id === assistant.messageId) ||
      !sameStreamingRecord(items.before, assistant)
    )
      return null;
    const visible = onlyChanged(previous.visibleTurnItems, visibleTurnItems);
    if (
      visibleTurnItems !== previous.visibleTurnItems &&
      (!visible ||
        visible.before.position !== visible.after.position ||
        visible.before.visibility !== visible.after.visibility ||
        visible.before.sourceThreadId !== visible.after.sourceThreadId ||
        visible.before.sourceItemId !== visible.after.sourceItemId ||
        visible.after.item.id !== items.after.id)
    )
      return null;
    return "turn-item";
  }
  if (turnItems !== previous.turnItems || visibleTurnItems !== previous.visibleTurnItems)
    return null;
  const message = onlyChanged(previous.messages, messages);
  return message?.after.role === "assistant" &&
    message.after.streaming &&
    sameStreamingRecord(message.before, message.after)
    ? { id: message.after.id, text: message.after.text }
    : null;
}
