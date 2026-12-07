import { describe, expect, it } from "vitest";

import { expectedShares, takesNewConversations } from "./useLoadBalancing";
import type { Machine } from "./useMachines";

const machine = (patch: Partial<Machine>): Machine => ({
  id: "m",
  label: "Mac mini",
  kind: "ssh",
  state: "connected",
  connected: true,
  isThisMac: false,
  error: null,
  version: "1.0.0",
  platform: null,
  mismatch: null,
  saved: null,
  linkStatus: null,
  ...patch,
});

describe("expectedShares", () => {
  it("always adds up to ten and leaves a weight of 0 out", () => {
    const shares = expectedShares([
      { id: "a", weight: 50 },
      { id: "b", weight: 50 },
      { id: "c", weight: 0 },
    ]);
    expect(shares.map((entry) => entry.count)).toEqual([5, 5, 0]);
    expect(shares[2]?.share).toBeNull();
    const odd = expectedShares([
      { id: "a", weight: 1 },
      { id: "b", weight: 1 },
      { id: "c", weight: 1 },
    ]);
    expect(odd.reduce((sum, entry) => sum + entry.count, 0)).toBe(10);
  });

  it("has no shares when every weight is 0", () => {
    expect(expectedShares([{ id: "a", weight: 0 }]).every((entry) => entry.share === null)).toBe(
      true,
    );
  });
});

describe("takesNewConversations", () => {
  const balance = (enabled: boolean, weight: number) => ({
    enabled,
    available: true,
    machines: [{ id: "m", label: "Mac mini", weight, share: 50, nextTen: 5 }],
  });

  it("says why a machine is left out", () => {
    expect(takesNewConversations(machine({ kind: "t3" }), balance(true, 50)).why).toMatch(/T3/);
    expect(takesNewConversations(machine({ connected: false }), balance(true, 50)).why).toBe(
      "not connected",
    );
    expect(takesNewConversations(machine({}), balance(false, 50)).yes).toBe(false);
    expect(takesNewConversations(machine({}), balance(true, 0)).why).toBe("routing priority is 0");
  });

  it("takes a share when balancing is on and the weight is above 0", () => {
    expect(takesNewConversations(machine({}), balance(true, 50))).toEqual({
      yes: true,
      why: "50% of new conversations",
    });
  });
});
