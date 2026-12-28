import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type ApplicationStoredEvent } from "@tabs/contracts";

import { makeShellChangeLog, shellReplayFromChanges } from "./ShellChangeLog.ts";
import {
  coalesceShellApplicationEvents,
  shouldPublishShellApplicationEvent,
  toShellApplicationEvent,
} from "./ShellStream.ts";

const threadEvent = (sequence: number, id: string, type: string, payload?: object) =>
  ({
    sequence,
    event: { threadId: ThreadId.make(id), type, payload },
  }) as ApplicationStoredEvent;

describe("shell change log", () => {
  it("keeps the shell-relevant cursor and tracks subagents created across a long gap", () => {
    const afterSequence = 100;
    const child = "child";
    const events = [
      threadEvent(101, child, "thread.created", {
        lineage: { relationshipToParent: "subagent" },
      }),
      ...Array.from({ length: 1_100 }, (_, index) =>
        threadEvent(index + 102, child, "message.updated"),
      ),
      threadEvent(1_202, "parent", "thread.deleted"),
      threadEvent(1_203, child, "turn-item.updated"),
    ];
    const log = makeShellChangeLog();
    log.record(events);

    const changes = log.changesAfter(afterSequence);
    expect(changes?.throughSequence).toBe(1_203);
    expect(changes?.changes).toHaveLength(2);
    const subagents = new Set<string>();
    expect(shellReplayFromChanges(changes!.changes, afterSequence, subagents)).toEqual(
      coalesceShellApplicationEvents(
        events
          .filter((event) => shouldPublishShellApplicationEvent(event, new Set([child])))
          .map(toShellApplicationEvent),
      ),
    );
    expect(subagents).toEqual(new Set([child]));
  });

  it("rejects cursors across evictions, gaps, and out-of-order publications", () => {
    const log = makeShellChangeLog(2);
    expect(log.changesAfter(0)).toBeUndefined();
    log.record(
      [1, 2, 3].map((sequence) => threadEvent(sequence, `thread:${sequence}`, "run.updated")),
    );
    expect(log.changesAfter(0)).toBeUndefined();
    expect(log.changesAfter(1)?.throughSequence).toBe(3);
    expect(log.changesAfter(4)).toBeUndefined();

    log.record([threadEvent(5, "thread:3", "run.updated")]);
    expect(log.changesAfter(3)).toBeUndefined();
    expect(log.changesAfter(4)?.throughSequence).toBe(5);
    log.record([threadEvent(4, "thread:2", "run.updated")]);
    expect(log.changesAfter(4)).toBeUndefined();
    expect(log.changesAfter(5)?.changes).toEqual([]);
  });
});
