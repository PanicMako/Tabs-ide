import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  defaultHandoffTarget,
  isMovedThreadId,
  isThreadMoveMessage,
  linkOriginIsFenced,
  movedSubagentBranchName,
  resolveMovedThreadNavigationTarget,
  threadAwaitsAdoption,
  threadCanStartHandoff,
  threadHandoffClosesComposer,
  threadMoveMessageId,
} from "./threadHandoff.ts";

describe("shared threadHandoff helpers", () => {
  it("detects fenced origins and moved threads", () => {
    expect(isMovedThreadId("thread:import:abcdef")).toBe(true);
    expect(isMovedThreadId("thread:123")).toBe(false);

    expect(linkOriginIsFenced({ sessionId: "s1", label: "Mac", access: "operate" })).toBe(true);
    expect(linkOriginIsFenced({ sessionId: "s1", label: "Mac", access: "full-access" })).toBe(
      false,
    );
    expect(
      linkOriginIsFenced({ sessionId: "s1", label: "Mac", access: "operate", adopted: true }),
    ).toBe(false);

    expect(
      threadAwaitsAdoption({
        id: "thread:import:0123",
        linkOrigin: { sessionId: "s1", label: "Mac", access: "operate" },
      }),
    ).toBe(true);
    expect(
      threadAwaitsAdoption({
        id: "thread:import:0123",
        linkOrigin: { sessionId: "s1", label: "Mac", access: "operate", adopted: true },
      }),
    ).toBe(false);
    expect(
      threadAwaitsAdoption({
        id: "thread:local",
        linkOrigin: { sessionId: "s1", label: "Mac", access: "operate" },
      }),
    ).toBe(false);
  });

  it("identifies synthetic continuation messages and handoff composer locks", () => {
    const importedId = ThreadId.makeUnsafe("thread:import:0123456789abcdef");
    const msgId = threadMoveMessageId(importedId);
    expect(msgId).toBe("thread:import:0123456789abcdef:continue");
    expect(isThreadMoveMessage({ id: msgId, linkedSender: { environmentId: "e1" } })).toBe(true);
    expect(isThreadMoveMessage({ id: msgId })).toBe(false);
    expect(isThreadMoveMessage({ id: "msg:1", linkedSender: { environmentId: "e1" } })).toBe(false);

    expect(threadCanStartHandoff(null)).toBe(true);
    expect(
      threadCanStartHandoff({
        state: "failed",
        handoffId: "h1",
        environmentId: EnvironmentId.makeUnsafe("e2"),
        label: "Remote",
        lastError: "boom",
      }),
    ).toBe(true);
    expect(
      threadCanStartHandoff({
        state: "pending",
        handoffId: "h1",
        environmentId: EnvironmentId.makeUnsafe("e2"),
        label: "Remote",
      }),
    ).toBe(false);

    expect(
      threadHandoffClosesComposer({
        state: "departing",
        handoffId: "h1",
        environmentId: EnvironmentId.makeUnsafe("e2"),
        label: "Remote",
      }),
    ).toBe(true);
    expect(
      threadHandoffClosesComposer({
        state: "pending",
        handoffId: "h1",
        environmentId: EnvironmentId.makeUnsafe("e2"),
        label: "Remote",
      }),
    ).toBe(false);
  });

  it("picks default handoff target and navigation route", () => {
    const envA = EnvironmentId.makeUnsafe("env-a");
    const envB = EnvironmentId.makeUnsafe("env-b");
    const envC = EnvironmentId.makeUnsafe("env-c");
    const options = [
      { environmentId: envA, label: "A", projectId: null, reason: "Unreachable" },
      {
        environmentId: envB,
        label: "B",
        projectId: null,
        reason: "Choose project",
        projectSelectionRequired: true,
      },
    ];
    expect(defaultHandoffTarget(options, null)?.environmentId).toBe(envB);
    expect(defaultHandoffTarget(options, envA)?.environmentId).toBe(envB);

    const moved = ThreadId.makeUnsafe("thread:import:abc");
    expect(
      resolveMovedThreadNavigationTarget({
        sourceEnvironmentId: envA,
        handoff: {
          state: "departed",
          handoffId: "h1",
          environmentId: envB,
          label: "B",
          threadId: moved,
        },
        connectedEnvironmentIds: [envA, envB],
      }),
    ).toEqual({ kind: "direct", environmentId: envB, threadId: moved });

    expect(
      resolveMovedThreadNavigationTarget({
        sourceEnvironmentId: envA,
        handoff: {
          state: "departed",
          handoffId: "h1",
          environmentId: envC,
          label: "C",
          threadId: moved,
        },
        connectedEnvironmentIds: [envA],
      }),
    ).toEqual({ kind: "linked", viaEnvironmentId: envA, environmentId: envC, threadId: moved });
  });

  it("formats moved subagent branch names safely", () => {
    expect(movedSubagentBranchName("1234567890abcdef", 0, "feat/my branch!")).toBe(
      "t3code/moved/12345678/1-feat-my-branch",
    );
    expect(movedSubagentBranchName("1234567890abcdef", 2, null)).toBe(
      "t3code/moved/12345678/3-subagent",
    );
  });
});
