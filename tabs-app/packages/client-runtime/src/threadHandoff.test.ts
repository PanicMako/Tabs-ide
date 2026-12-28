import { EnvironmentId, ThreadHandoffState, ThreadId, TurnItemId } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "@tabs/client-runtime/state";
import { describe, expect, it, vi } from "vitest";

import { handoffRequestDisplay, handoffRequestTarget } from "./handoffRequest.ts";
import { subscribeMovedThreadDrafts } from "./state/threadHandoff.ts";

describe("client-runtime thread handoff helpers", () => {
  it("formats handoff request display states", () => {
    const now = DateTime.nowUnsafe();
    expect(
      handoffRequestDisplay({ handoffStatus: "pending", acceptedLabel: undefined }, "local"),
    ).toEqual({ kind: "pending" });
    expect(
      handoffRequestDisplay({ handoffStatus: "pending", acceptedLabel: undefined }, "inherited"),
    ).toEqual({ kind: "pending-elsewhere", label: "Waiting in the original thread" });
    expect(
      handoffRequestDisplay({ handoffStatus: "accepted", acceptedLabel: "Mac Studio" }, "local"),
    ).toEqual({ kind: "answered", accepted: true, label: "Accepted for Mac Studio" });
    expect(
      handoffRequestDisplay({ handoffStatus: "declined", acceptedLabel: undefined }, "local"),
    ).toEqual({ kind: "answered", accepted: false, label: "Declined" });
    expect(
      handoffRequestDisplay({ handoffStatus: "cancelled", acceptedLabel: undefined }, "local"),
    ).toEqual({ kind: "answered", accepted: false, label: "Closed" });
    void TurnItemId;
    void now;
  });

  it("picks suggested target only when usable or needing project selection", () => {
    const envA = EnvironmentId.makeUnsafe("env-a");
    const envB = EnvironmentId.makeUnsafe("env-b");
    expect(
      handoffRequestTarget(
        [
          { environmentId: envA, reason: "Unreachable" },
          { environmentId: envB, reason: "Pick project", projectSelectionRequired: true },
        ],
        envA,
      ),
    ).toBeUndefined();
    expect(
      handoffRequestTarget(
        [
          { environmentId: envA, reason: "Unreachable" },
          { environmentId: envB, reason: "Pick project", projectSelectionRequired: true },
        ],
        envB,
      )?.environmentId,
    ).toBe(envB);
  });

  it("moves drafts for departed threads unless destination environment is turned off", () => {
    const registry = AtomRegistry.make();
    const env1 = EnvironmentId.makeUnsafe("env-1");
    const env2 = EnvironmentId.makeUnsafe("env-2");
    const thread1 = ThreadId.makeUnsafe("thread-1");
    const thread2 = ThreadId.makeUnsafe("thread:import:moved");
    const format = (ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) =>
      `${ref.environmentId}::${ref.threadId}`;
    const parse = (key: string) => {
      const [e, t] = key.split("::");
      return e && t
        ? { environmentId: EnvironmentId.makeUnsafe(e), threadId: ThreadId.makeUnsafe(t) }
        : null;
    };
    const draftKeysAtom = Atom.make<ReadonlyArray<string>>([
      format({ environmentId: env1, threadId: thread1 }),
    ]);
    const threadRefsAtom = Atom.make([{ environmentId: env1, threadId: thread1 }]);
    const handoffAtom = Atom.make<ThreadHandoffState | null>(null);
    let turnedOff = false;
    const move = vi.fn();

    const stop = subscribeMovedThreadDrafts({
      registry,
      draftKeysAtom,
      parseDraftKey: parse,
      formatDraftKey: format,
      threadRefsAtom,
      threadHandoffAtom: () => handoffAtom,
      isEnvironmentTurnedOff: () => turnedOff,
      move,
    });

    expect(move).not.toHaveBeenCalled();

    turnedOff = true;
    registry.set(handoffAtom, {
      state: "departed",
      handoffId: "h1",
      environmentId: env2,
      label: "Mac Mini",
      threadId: thread2,
    });
    expect(move).not.toHaveBeenCalled();

    turnedOff = false;
    registry.set(handoffAtom, {
      state: "departed",
      handoffId: "h2",
      environmentId: env2,
      label: "Mac Mini",
      threadId: thread2,
    });
    expect(move).toHaveBeenCalledWith(
      { environmentId: env1, threadId: thread1 },
      { environmentId: env2, threadId: thread2 },
    );
    stop();
  });
});
