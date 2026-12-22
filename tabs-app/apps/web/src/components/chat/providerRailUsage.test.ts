import type { ServerProvider, ServerProviderUsageWindow } from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import { makeTestServerProvider } from "../../test/serverProviderFixture";
import { providerRailUsage } from "./providerRailUsage";

const checkedAt = "2026-12-20T08:00:00.000Z";
const now = Date.parse(checkedAt);
const session: ServerProviderUsageWindow = {
  id: "primary",
  kind: "session",
  label: "Session",
  usedPercent: 30,
  resetsAt: "2026-12-20T09:12:00.000Z",
};
const weekly: ServerProviderUsageWindow = {
  id: "secondary",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 88,
};
function account(
  windows: readonly ServerProviderUsageWindow[],
  overrides: Partial<ServerProvider> = {},
) {
  return makeTestServerProvider({ usageLimits: { checkedAt, windows }, ...overrides });
}

describe("providerRailUsage", () => {
  it("leads with the tightest current window and uses the supplied clock for resets", () => {
    const windows = Object.freeze([session, weekly]);
    const usage = providerRailUsage(account(windows), now);
    expect(usage).toEqual({
      remaining: 12,
      tone: "danger",
      windows: [
        { label: "Weekly", remaining: 12, reset: null },
        { label: "Session", remaining: 70, reset: "resets in 1h 12m" },
      ],
      description: "Weekly 12% left. Session 70% left, resets in 1h 12m.",
    });
  });

  it("keeps the provider's order for equal limits", () => {
    const snapshot = account([session, { ...weekly, usedPercent: session.usedPercent }]);
    expect(providerRailUsage(snapshot, now)?.windows.map((row) => row.label)).toEqual([
      "Session",
      "Weekly",
    ]);
  });

  it("identifies a five-hour session only when the provider reports its duration", () => {
    const fiveHours = { ...session, windowDurationMins: 300 };
    expect(providerRailUsage(account([fiveHours]), now)?.description).toBe(
      "5 hours 70% left, resets in 1h 12m.",
    );
    expect(
      providerRailUsage(account([{ ...session, windowDurationMins: 180 }]), now)?.windows[0]?.label,
    ).toBe("Session");
    expect(
      providerRailUsage(account([{ ...fiveHours, label: "Extra" }]), now)?.windows[0]?.label,
    ).toBe("Extra");
  });

  it("keeps a single monthly allowance without inventing a session", () => {
    const monthly = { ...weekly, id: "primary", kind: "monthly", label: "Monthly" } as const;
    expect(providerRailUsage(account([monthly]), now)?.windows).toEqual([
      { label: "Monthly", remaining: 12, reset: null },
    ]);
  });

  it("switches the ring to the next limiting window after the tightest one resets", () => {
    const snapshot = account([
      { ...session, windowDurationMins: 300 },
      weekly,
      {
        id: "monthly",
        kind: "monthly",
        label: "Monthly",
        usedPercent: 99,
        resetsAt: "2026-12-20T08:30:00.000Z",
      },
    ]);
    const usage = providerRailUsage(snapshot, now);
    expect(usage?.remaining).toBe(1);
    expect(usage?.windows.map((row) => row.label)).toEqual(["Monthly", "Weekly", "5 hours"]);
    const afterReset = providerRailUsage(snapshot, now + 30 * 60_000);
    expect(afterReset?.remaining).toBe(12);
    expect(afterReset?.windows.map((row) => row.label)).toEqual(["Weekly", "5 hours"]);
  });

  it.each([
    [0, 100, "healthy"],
    [64, 36, "healthy"],
    [65, 35, "warning"],
    [84, 16, "warning"],
    [85, 15, "danger"],
    [100, 0, "danger"],
  ] as const)(
    "converts %s percent used to a remaining amount and tone",
    (usedPercent, remaining, tone) => {
      expect(providerRailUsage(account([{ ...session, usedPercent }]), now)).toMatchObject({
        remaining,
        tone,
      });
    },
  );

  it("never pools instances of the same driver or prints account details", () => {
    const work = makeTestServerProvider({
      instanceId: "codex_work",
      driver: "codex",
      auth: { status: "authenticated", email: "work@example.org" },
      usageLimits: { checkedAt, windows: [weekly], credentialFingerprint: "private" },
    });
    expect(providerRailUsage(account([session]), now)?.remaining).toBe(70);
    expect(providerRailUsage(work, now)?.description).toBe("Weekly 12% left.");
    expect(providerRailUsage(makeTestServerProvider(), now)).toBeNull();
  });

  it("omits missing, unavailable and disabled accounts even with previously reported limits", () => {
    expect(providerRailUsage(undefined, now)).toBeNull();
    expect(providerRailUsage(account([]), now)).toBeNull();
    for (const overrides of [
      { enabled: false },
      { installed: false },
      { status: "disabled" },
      { availability: "unavailable" },
      { auth: { status: "unauthenticated" } },
      { auth: { status: "authenticated_unentitled" } },
      { usageLimits: { checkedAt, windows: [session], unavailable: { reason: "probeFailed" } } },
      { usageLimits: { checkedAt, windows: [session], unavailable: { reason: "unsupported" } } },
    ] satisfies Partial<ServerProvider>[]) {
      expect(providerRailUsage(account([session], overrides), now)).toBeNull();
    }
  });

  it("drops stale or malformed windows without treating them as spent or refilled", () => {
    const stale = [
      { ...session, resetsAt: checkedAt },
      { ...session, resetsAt: "2026-12-19T10:00:00.000Z" },
      { ...session, resetsAt: "not a date" },
      ...[Number.NaN, Infinity, -2, 105].map((usedPercent) => ({ ...session, usedPercent })),
    ];
    expect(providerRailUsage(account(stale), now)).toBeNull();
    expect(providerRailUsage(account([...stale, weekly]), now)?.windows).toHaveLength(1);
    expect(providerRailUsage(account([session]), Date.parse(session.resetsAt!))).toBeNull();
  });

  it("only includes a scoped limit if a single model on this account matches all its restrictions", () => {
    const models = ["openai/gpt", "anthropic/claude"].map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
    }));
    const scoped = { ...weekly, providerIds: ["openai"] };
    const wrong = account([{ ...scoped, modelIds: ["anthropic/claude"] }, session], { models });
    const right = account([{ ...scoped, modelIds: ["openai/gpt"] }, session], { models });
    expect(providerRailUsage(wrong, now)?.remaining).toBe(70);
    expect(providerRailUsage(right, now)?.remaining).toBe(12);
    expect(providerRailUsage(account([scoped]), now)).toBeNull();
  });

  it("ignores the Codex individual allowance while plan windows apply", () => {
    const extra = { ...weekly, id: "individual", label: "Individual", usedPercent: 100 };
    expect(providerRailUsage(account([extra, session]), now)?.remaining).toBe(70);
    expect(providerRailUsage(account([extra]), now)?.remaining).toBe(0);
  });
});
