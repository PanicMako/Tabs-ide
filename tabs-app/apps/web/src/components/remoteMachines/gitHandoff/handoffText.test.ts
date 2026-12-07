import { describe, expect, it } from "vitest";
import { disabledReason, otherSteps, stepState, stepSub, whyThisStep } from "./handoffText";
import type { GitHandoff } from "./useGitHandoff";

const handoff = (overrides: Partial<GitHandoff> = {}) =>
  ({
    available: true,
    loading: false,
    isT3: true,
    machine: "build-box",
    branch: "t3/fix-tunnel",
    running: false,
    allowPullRequests: true,
    ahead: null,
    pushed: false,
    pr: null,
    onThisMac: false,
    fetchedTo: null,
    canFetchHere: true,
    fetchBlocker: "not-pushed",
    localProject: { name: "tabs" },
    busy: null,
    problems: {},
    next: "push",
    ...overrides,
  }) as unknown as GitHandoff;

describe("git handoff wording", () => {
  it("explains an unpushed branch and what to do next", () => {
    const why = whyThisStep(handoff());
    expect(why.headline).toBe("Next: push it so others can see it");
    expect(why.lines).toContain("t3/fix-tunnel only exists on build-box so far.");
    expect(why.lines).toContain("A pull request needs the branch on GitHub first.");
  });

  it("states a finished handoff", () => {
    const done = handoff({
      pushed: true,
      pr: { url: "https://github.com/o/r/pull/7", number: 7 },
      onThisMac: true,
      fetchedTo: "tabs",
      next: null,
      fetchBlocker: null,
    });
    const why = whyThisStep(done);
    expect(why.headline).toBe("Everything is handed off");
    expect(why.lines).toContain("Pull request #7 is linked to this branch.");
    expect(why.lines).toContain("The branch is now in tabs on this Mac.");
  });

  it("locks later steps with a reason, and every step while the machine is working", () => {
    expect(disabledReason(handoff(), "pr")).toBe("Push the branch first.");
    expect(disabledReason(handoff(), "fetch")).toBe(
      "Push the branch first so this Mac can reach it.",
    );
    expect(disabledReason(handoff(), "push")).toBeNull();
    expect(disabledReason(handoff({ running: true }), "push")).toBe(
      "build-box is still working. Steps unlock when it finishes.",
    );
    expect(disabledReason(handoff({ busy: "push" }), "pr")).toBeNull();
  });

  it("reads each step's state and lists only the steps this machine can do", () => {
    expect(stepState(handoff(), "push")).toBe("todo");
    expect(stepState(handoff({ pushed: true }), "pr")).toBe("todo");
    expect(stepState(handoff({ busy: "pr" }), "pr")).toBe("busy");
    expect(stepSub(handoff({ pushed: true, ahead: 2 }), "push")).toBe(
      "2 commits not on GitHub yet",
    );
    expect(otherSteps(handoff())).toEqual(["pr", "fetch"]);
    expect(
      otherSteps(handoff({ allowPullRequests: false, canFetchHere: false, next: null })),
    ).toEqual(["push"]);
  });
});
