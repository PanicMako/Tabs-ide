import { MessageId } from "@tabs/contracts";
import { expect, it } from "vitest";
import {
  deriveTimelineEntries,
  timelineMessageEntries,
  type TimelineEntry,
} from "../../session-logic";
import type { ChatMessage } from "../../types";
import { updateTimelineEntries } from "./useIncrementalTimelineEntries";

const message = (id: string, text: string, createdAt: string): ChatMessage => ({
  id: MessageId.make(id),
  role: "assistant",
  text,
  createdAt,
  streaming: true,
});

it("updates a single entry while preserving unchanged rows and their sort order", () => {
  const previous: TimelineEntry[] = timelineMessageEntries([
    message("a", "first", "2026-01-01T01:00:00.000Z"),
    message("b", "second", "2026-01-01T02:00:00.000Z"),
  ]);
  const first = previous[0]!;
  const second = previous[1]!;
  if (second.kind !== "message") throw new Error("Expected a message.");
  const updated = { ...second, message: { ...second.message, text: "updated" } };
  const entries = updateTimelineEntries(previous, [[first, updated]]);
  expect(entries[0]).toBe(first);
  expect(entries[1]).toBe(updated);
  expect(updateTimelineEntries(entries, [[first, updated]])).toBe(entries);
});

it("matches a full rebuild when entries reorder at the same timestamp or arrive earlier", () => {
  const time = "2026-01-01T01:00:00.000Z";
  const first = message("a", "first", time);
  const second = message("b", "second", time);
  const earlier = message("c", "earlier", "2026-01-01T00:30:00.000Z");
  const before = deriveTimelineEntries([first, second], [], []);
  for (const next of [
    [second, first],
    [first, second, earlier],
  ]) {
    expect(updateTimelineEntries(before, [timelineMessageEntries(next)])).toEqual(
      deriveTimelineEntries(next, [], []),
    );
  }
});
