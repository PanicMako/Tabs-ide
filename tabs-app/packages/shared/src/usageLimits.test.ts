import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type UsageLimitSourceAccount,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  type LimitAccount,
  configuredUsageEndpoint,
  windowLimitsModel,
  normalizeHubEndpoint,
  normalizeHttpQuotaEndpoint,
  isUsageLimitsCommand,
  limitAccountName,
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  exhaustedUsageWindow,
  sameUsageLimitCommandCoverage,
  withUsageLimitsCommands,
  collectLimitAccounts,
  collectLimitNotices,
  collectLimitPools,
  collectLimitSources,
  collectLimitsGroups,
  elapsedShare,
  formatResetsIn,
  limitsNotice,
  paceOf,
  providersWithLimits,
  remainingPercent,
  resolveUsageFallback,
  compareRunways,
  windowRunway,
} from "./usageLimits.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");

describe("session quota routes", () => {
  const codex = ProviderDriverKind.make("codex");
  const claude = ProviderDriverKind.make("claudeAgent");
  const proxy = { name: "OPENAI_BASE_URL", value: "https://Hub.test/Team/v1/", sensitive: false };

  it("resolves a public endpoint once and follows environment precedence", () => {
    expect(configuredUsageEndpoint(codex, [proxy], {})).toBe("https://hub.test/Team/v1");
    expect(configuredUsageEndpoint(claude, [proxy], {})).toBeUndefined();
    expect(configuredUsageEndpoint(codex, [proxy, { ...proxy, sensitive: true }], {})).toBeNull();
    expect(configuredUsageEndpoint(codex, [{ ...proxy, valueRedacted: true }], {})).toBeNull();
    expect(configuredUsageEndpoint(codex, [proxy], { setupMode: "managed" })).toBeNull();
    for (const value of [
      "https://api.openai.com/v1",
      "https://hub.test/?team=beta",
      "https://account:password@hub.test/",
    ]) {
      expect(configuredUsageEndpoint(codex, [{ ...proxy, value }], {})).toBeNull();
    }
  });

  it("leaves ambiguous launch overrides out of automatic recovery", () => {
    for (const launchArgs of ["-c model_provider=custom", "--profile=other", "--config 'a.b=c'"]) {
      expect(configuredUsageEndpoint(codex, [proxy], { launchArgs })).toBeNull();
    }
    const env = [{ ...proxy, name: "ANTHROPIC_BASE_URL" }];
    expect(
      configuredUsageEndpoint(claude, env, { launchArgs: "--settings custom.json" }),
    ).toBeNull();
    expect(configuredUsageEndpoint(claude, env, { launchArgs: "--verbose" })).toBe(
      "https://hub.test/Team/v1",
    );
  });

  it("matches a weekly family only to a known member of that family", () => {
    const weekly = { id: "seven_day_sonnet" };
    expect(windowLimitsModel(weekly, null)).toBe(false);
    expect(windowLimitsModel(weekly, "Claude-Sonnet-4-6")).toBe(true);
    expect(windowLimitsModel(weekly, "claude-opus-4-6")).toBe(false);
    expect(windowLimitsModel({ id: "seven_day" }, null)).toBe(true);
  });
});

describe("normalizeHubEndpoint", () => {
  it.each([
    ["http://127.0.0.1:8317/", "http://127.0.0.1:8317"],
    [" https://Hub.Test:443/Team/management.html#/accounts ", "https://hub.test/Team"],
    ["http://[::1]:8317/pools/dev/v0/management/", "http://[::1]:8317/pools/dev"],
    ["https://hub.test/alpha?key=private#routing", "https://hub.test/alpha"],
    ["https://hub.test/v1", "https://hub.test/v1"],
  ])("normalizes %s", (input, expected) => {
    expect(normalizeHubEndpoint(input)).toBe(expected);
  });
  it.each(["", "file:///tmp/private", "https://name:key@host", "http://bad host", "https:/host"])(
    "rejects unsafe addresses (%s)",
    (value) => expect(normalizeHubEndpoint(value)).toBeNull(),
  );
});

describe("normalizeHttpQuotaEndpoint", () => {
  it("keeps the full path and quota scope but drops fragments", () => {
    expect(normalizeHttpQuotaEndpoint(" https://API.test:443/q/team?org=alpha#pane ")).toBe(
      "https://api.test/q/team?org=alpha",
    );
  });
  it.each([
    "file:///private",
    "https:///evil",
    "https://user:pw@host",
    "https://host/?api_key=x",
    "https://host/?access%5FtoKen=x",
    "https://host/?org=x&X-Amz-Signature=x",
  ])("rejects credentials or unsafe addresses (%s)", (url) =>
    expect(normalizeHttpQuotaEndpoint(url)).toBeNull(),
  );
});

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("new-conversation usage fallback", () => {
  const defaultSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
  const fallbackSelection = { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" };
  const exhausted = provider({
    usageLimits: {
      checkedAt: "2026-09-03T11:00:00.000Z",
      windows: [{ ...window, usedPercent: 100, modelIds: ["gpt"] }],
    },
  });
  const fallback = provider({
    instanceId: fallbackSelection.instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
  });

  it("selects a configured available model for a current matching usage limit", () => {
    expect(
      resolveUsageFallback({
        defaultSelection,
        fallbackSelection,
        providers: [exhausted, fallback],
        now,
      }),
    ).toEqual(fallbackSelection);
  });

  it("keeps the default when the usage window reset or the fallback is disabled", () => {
    const input = { defaultSelection, fallbackSelection, providers: [exhausted, fallback], now };
    expect(resolveUsageFallback({ ...input, now: Date.parse(window.resetsAt) })).toBeNull();
    expect(
      resolveUsageFallback({ ...input, providers: [exhausted, { ...fallback, enabled: false }] }),
    ).toBeNull();
    expect(
      resolveUsageFallback({ ...input, defaultSelection: { ...defaultSelection, model: "other" } }),
    ).toBeNull();
  });
});

describe("pace", () => {
  it("places the clock three fifths through a five-hour window with two hours left", () => {
    expect(elapsedShare(window, now)).toBeCloseTo(0.6);
    expect(paceOf(window, now)).toBe("under");
    expect(paceOf({ ...window, usedPercent: 62 }, now)).toBe("on");
    expect(paceOf({ ...window, usedPercent: 80 }, now)).toBe("ahead");
  });

  it("has no pace without a reset or a duration", () => {
    expect(paceOf({ ...window, resetsAt: undefined }, now)).toBeNull();
    expect(paceOf({ ...window, windowDurationMins: undefined }, now)).toBeNull();
    expect(formatResetsIn({ ...window, resetsAt: undefined }, now)).toBeNull();
  });

  it("phrases the reset as a countdown", () => {
    expect(formatResetsIn(window, now)).toBe("resets in 2h 0m");
    expect(formatResetsIn({ ...window, resetsAt: new Date(now + 1).toISOString() }, now)).toBe(
      "resets in 1m",
    );
    expect(formatResetsIn({ ...window, resetsAt: "2026-09-06T15:30:00.000Z" }, now)).toBe(
      "resets in 3d 3h",
    );
    expect(formatResetsIn({ ...window, resetsAt: "2026-09-03T11:00:00.000Z" }, now)).toBe(
      "resets now",
    );
  });
});

describe("windowRunway", () => {
  // Three fifths through a five-hour window, two hours to go.
  it("projects quota left at reset from the rate so far", () => {
    expect(windowRunway({ ...window, usedPercent: 30 }, now)).toEqual({
      verdict: "spare",
      remainingPercent: 70,
      projectedLeftPercent: 50,
      runsOutInMs: null,
      resetsInMs: 2 * 60 * 60_000,
    });
    expect(windowRunway({ ...window, usedPercent: 54 }, now).verdict).toBe("tight");
  });

  it("says when a window runs dry before its reset", () => {
    // 90% in three hours is 30% an hour, so the last 10% lasts twenty minutes.
    const runway = windowRunway({ ...window, usedPercent: 90 }, now);
    expect(runway.verdict).toBe("runsOut");
    expect(runway.runsOutInMs).toBe(20 * 60_000);
  });

  it("does not project without a clock, before a rate exists, or when already empty", () => {
    expect(windowRunway({ ...window, resetsAt: undefined }, now).verdict).toBe("unknown");
    expect(
      windowRunway({ ...window, usedPercent: 5, resetsAt: "2026-09-03T16:59:00.000Z" }, now)
        .verdict,
    ).toBe("early");
    expect(windowRunway({ ...window, usedPercent: 0 }, now).projectedLeftPercent).toBe(100);
    expect(windowRunway({ ...window, usedPercent: 100 }, now).verdict).toBe("exhausted");
  });

  it("orders the most urgent window first", () => {
    const runways = [30, 100, 95, 90, 54].map((usedPercent) =>
      windowRunway({ ...window, usedPercent }, now),
    );
    expect(runways.toSorted(compareRunways).map((runway) => runway.remainingPercent)).toEqual([
      0, 5, 10, 46, 70,
    ]);
  });
});

describe("limitsNotice", () => {
  it("explains empty bars and passes provider messages through", () => {
    const checkedAt = "2026-09-03T11:00:00.000Z";
    expect(limitsNotice({ checkedAt, windows: [window] })).toBeNull();
    expect(limitsNotice({ checkedAt, windows: [] })).toBe("No limits reported.");
    expect(limitsNotice({ checkedAt, windows: [], unavailable: { reason: "unsupported" } })).toBe(
      "This account has no subscription limits.",
    );
    expect(
      limitsNotice({
        checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed", message: "Codex timed out." },
      }),
    ).toBe("Codex timed out.");
  });
});

describe("providersWithLimits", () => {
  it("keeps only usable providers whose driver reports limits at all", () => {
    const limits = { checkedAt: "2026-09-03T11:00:00.000Z", windows: [window] };
    const codex = provider({ usageLimits: limits });
    expect(
      providersWithLimits([
        codex,
        provider({
          instanceId: ProviderInstanceId.make("cursor"),
          driver: ProviderDriverKind.make("cursor"),
        }),
        provider({
          instanceId: ProviderInstanceId.make("off"),
          enabled: false,
          usageLimits: limits,
        }),
        provider({
          instanceId: ProviderInstanceId.make("gone"),
          installed: false,
          usageLimits: limits,
        }),
        provider({
          instanceId: ProviderInstanceId.make("shadow"),
          availability: "unavailable",
          usageLimits: limits,
        }),
      ]),
    ).toEqual([codex]);
  });
});

describe("collectLimitsGroups", () => {
  it("labels environments only when more than one reports limits", () => {
    const limits = { checkedAt: "2026-09-03T11:00:00.000Z", windows: [window] };
    const codex = provider({ usageLimits: limits });
    const one = new Map([
      ["env-a", { entry: { target: { label: "Laptop" } }, serverConfig: { providers: [codex] } }],
      [
        "env-b",
        { entry: { target: { label: "Desktop" } }, serverConfig: { providers: [provider({})] } },
      ],
    ] as const);
    expect(collectLimitsGroups(one as never).map((group) => group.environmentLabel)).toEqual([
      null,
    ]);

    const two = new Map([
      ["env-a", { entry: { target: { label: "Laptop" } }, serverConfig: { providers: [codex] } }],
      ["env-b", { entry: { target: { label: "Desktop" } }, serverConfig: { providers: [codex] } }],
    ] as const);
    expect(collectLimitsGroups(two as never).map((group) => group.environmentLabel)).toEqual([
      "Laptop",
      "Desktop",
    ]);
  });
});

describe("collectLimitSources", () => {
  const source = {
    id: UsageLimitSourceId.make("cliproxy-hub"),
    kind: "cliproxy" as const,
    label: "hub",
    checkedAt: "2026-09-03T11:00:00.000Z",
    accounts: [],
  };
  const limits = { checkedAt: source.checkedAt, windows: [window] };
  const account: UsageLimitSourceAccount = {
    id: "codex-personal",
    driver: ProviderDriverKind.make("codex"),
    email: "person@example.com",
    plan: "ChatGPT Pro Subscription",
    usageLimits: limits,
  };
  const native = provider({
    displayName: "Personal",
    auth: { status: "authenticated", email: account.email },
    usageLimits: { ...limits, resetCredits: { availableCount: 2 } },
  });

  function presentations(
    providers: readonly ServerProvider[],
    accounts: readonly UsageLimitSourceAccount[] = [account],
  ) {
    return new Map([
      [
        EnvironmentId.make("env-a"),
        {
          entry: { target: { label: "Laptop" } },
          serverConfig: { providers, usageLimitSources: [{ ...source, accounts }] },
        },
      ],
    ]);
  }

  it.each(["codex", "claudeAgent"])(
    "prefers native %s limits by email without changing provider rows or source snapshots",
    (kind) => {
      const driver = ProviderDriverKind.make(kind);
      const first = { ...native, driver };
      const second = { ...first, instanceId: ProviderInstanceId.make("work") };
      const accounts = [{ ...account, driver, email: " Person@Example.COM " }];
      const input = presentations([first, second], accounts);

      expect(collectLimitSources(input)).toMatchObject([{ accounts: [], hiddenAccountCount: 1 }]);
      expect(collectLimitsGroups(input)[0]?.providers).toEqual([first, second]);
      expect(accounts).toHaveLength(1);
      expect(first.usageLimits?.resetCredits?.availableCount).toBe(2);
    },
  );

  it("matches across environments even when the hub is visited before the native provider", () => {
    const input = presentations([]);
    input.set(EnvironmentId.make("env-b"), {
      entry: { target: { label: "Desktop" } },
      serverConfig: { providers: [native], usageLimitSources: [] },
    });

    expect(collectLimitSources(input)).toMatchObject([
      { accounts: [], hiddenAccountCount: 1, environmentId: "env-a" },
    ]);
  });

  it("keeps other providers, other emails, and unidentified accounts with the same plan", () => {
    const accounts = [
      account,
      { ...account, id: "other-provider", driver: ProviderDriverKind.make("claudeAgent") },
      { ...account, id: "other-email", email: "other@example.com" },
      { ...account, id: "unknown-email", email: undefined },
    ];

    expect(collectLimitSources(presentations([native], accounts))).toMatchObject([
      { accounts: accounts.slice(1), hiddenAccountCount: 1 },
    ]);
    expect(
      collectLimitSources(
        presentations([{ ...native, auth: { status: "authenticated" } }], accounts),
      )[0]?.accounts,
    ).toEqual(accounts);
  });

  it.each([
    { enabled: false },
    { installed: false },
    { availability: "unavailable" },
    { usageLimits: undefined },
    { usageLimits: { ...limits, windows: [] } },
    { usageLimits: { ...limits, unavailable: { reason: "probeFailed" } } },
    { usageLimits: { ...limits, unavailable: { reason: "unsupported" } } },
  ] satisfies Partial<ServerProvider>[])(
    "retains hub limits when the native provider cannot show them: %j",
    (overrides) => {
      expect(collectLimitSources(presentations([{ ...native, ...overrides }]))).toMatchObject([
        { accounts: [account], hiddenAccountCount: 0 },
      ]);
    },
  );

  it("restores the hub account when the matching provider disappears", () => {
    const input = presentations([native]);
    expect(collectLimitSources(input)[0]?.accounts).toEqual([]);
    input.delete(EnvironmentId.make("env-a"));
    for (const [id, entry] of presentations([])) input.set(id, entry);

    expect(collectLimitSources(input)[0]?.accounts).toEqual([account]);
  });

  it("keeps source errors and genuinely empty sources distinguishable from hidden accounts", () => {
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          entry: { target: { label: "Laptop" } },
          serverConfig: {
            providers: [native],
            usageLimitSources: [{ ...source, error: "Hub unavailable" }],
          },
        },
      ],
    ]);
    expect(collectLimitSources(input)).toMatchObject([
      { accounts: [], hiddenAccountCount: 0, error: "Hub unavailable" },
    ]);
  });

  it("keys sources per environment and names the environment only when several have some", () => {
    const one = new Map([
      [
        "env-a",
        { entry: { target: { label: "Laptop" } }, serverConfig: { usageLimitSources: [source] } },
      ],
      [
        "env-b",
        { entry: { target: { label: "Desktop" } }, serverConfig: { usageLimitSources: [] } },
      ],
    ] as const);
    expect(collectLimitSources(one as never).map((entry) => [entry.key, entry.label])).toEqual([
      ["env-a:cliproxy-hub", "hub"],
    ]);

    const two = new Map([
      [
        "env-a",
        { entry: { target: { label: "Laptop" } }, serverConfig: { usageLimitSources: [source] } },
      ],
      [
        "env-b",
        { entry: { target: { label: "Desktop" } }, serverConfig: { usageLimitSources: [source] } },
      ],
    ] as const);
    expect(collectLimitSources(two as never).map((entry) => entry.label)).toEqual([
      "Laptop · hub",
      "Desktop · hub",
    ]);
  });
});

describe("pools", () => {
  const checkedAt = "2026-09-03T11:00:00.000Z";
  const weekly = {
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    windowDurationMins: 7 * 24 * 60,
    resetsAt: "2026-09-06T12:00:00.000Z",
  } as const;
  const claude = ProviderDriverKind.make("claudeAgent");
  const source = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy" as const,
    label: "hub",
    checkedAt,
  };
  const laptop = { entry: { target: { label: "Laptop" } } };

  it("merges one account reported natively on two environments and by a hub into one entry", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "Same@example.com" },
      usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 40 }] },
    });
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [native] } }],
      [
        EnvironmentId.make("env-b"),
        {
          entry: { target: { label: "Desktop" } },
          serverConfig: {
            providers: [
              {
                ...native,
                usageLimits: {
                  checkedAt: "2026-09-03T11:30:00.000Z",
                  windows: [{ ...window, usedPercent: 55 }],
                },
              },
            ],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    plan: "Claude Subscription",
                    usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 10 }] },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      key: "env-a:claude",
      sourceLabel: null,
      // Desktop's read is fresher, so its credits and its redeem are the ones on show.
      redeem: { environmentId: "env-b", input: { instanceId: "claude" } },
      environments: [
        { environmentId: "env-a", label: "Laptop" },
        { environmentId: "env-b", label: "Desktop" },
      ],
    });
    // The fresher native snapshot wins; the hub row is pre-filtered by email.
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(55);
  });

  it("lists two Antigravity instances as separate accounts", () => {
    const antigravity = ProviderDriverKind.make("antigravity");
    const make = (id: string, email: string | undefined, used: number) =>
      provider({
        driver: antigravity,
        instanceId: ProviderInstanceId.make(id),
        displayName: id,
        auth: { status: "authenticated", ...(email ? { email } : {}) },
        usageLimits: { checkedAt, windows: [{ ...window, usedPercent: used }] },
      });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [
              make("antigravity", "one@example.com", 10),
              make("antigravity_work", "two@example.com", 70),
              make("antigravity_third", undefined, 30),
            ],
            usageLimitSources: [],
          },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts.map((account) => account.key)).toEqual([
      "env-a:antigravity",
      "env-a:antigravity_work",
      "env-a:antigravity_third",
    ]);
    expect(accounts.map((account) => account.limits.windows[0]?.usedPercent)).toEqual([10, 70, 30]);
    expect(accounts.map((account) => account.ordinal)).toEqual([1, 2, 3]);
    expect(limitAccountName({ ...accounts[0]!, displayName: null }, "Antigravity")).toBe(
      "Antigravity 1",
    );
    expect(limitAccountName({ ...accounts[1]!, displayName: "Antigravity 2" }, "Antigravity")).toBe(
      "Antigravity 2",
    );
  });

  it("takes windows from a fresher hub read but credits and redeem from the native instance", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt,
        windows: [{ ...window, usedPercent: 40 }],
        resetCredits: { availableCount: 2 },
      },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [native],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    usageLimits: {
                      checkedAt: "2026-09-03T11:30:00.000Z",
                      windows: [{ ...window, usedPercent: 55 }],
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.windows[0]?.usedPercent).toBe(55);
    expect(account?.limits.resetCredits?.availableCount).toBe(2);
    expect(account?.redeem).toEqual({ environmentId: "env-a", input: { instanceId: "claude" } });
    expect(account?.environments).toEqual([{ environmentId: "env-a", label: "Laptop" }]);
  });

  it("redeems through the hub when it holds a credit, even with a fresher native read", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [{ ...window, usedPercent: 40 }],
        resetCredits: { availableCount: 3, nextCreditId: "native-credit" },
      },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [native],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    usageLimits: {
                      checkedAt,
                      windows: [{ ...window, usedPercent: 55 }],
                      resetCredits: { availableCount: 2, nextCreditId: "hub-credit" },
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    // Only the hub path clears the routing cooldown it holds for this account.
    expect(account?.redeem).toEqual({
      environmentId: "env-a",
      input: { sourceId: "hub", accountId: "claude-same@example.com.json", creditId: "hub-credit" },
    });
    // The fresher native balance is still the one shown.
    expect(account?.limits.resetCredits?.availableCount).toBe(3);
  });

  it("redeems on the environment whose snapshot supplied the credits on show", () => {
    const stale = provider({
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt,
        windows: [window],
        resetCredits: { availableCount: 0 },
      },
    });
    const fresh = {
      ...stale,
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 2 },
      },
    };
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [stale] } }],
      [
        EnvironmentId.make("env-b"),
        { entry: { target: { label: "Desktop" } }, serverConfig: { providers: [fresh] } },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.resetCredits?.availableCount).toBe(2);
    expect(account?.redeem).toEqual({ environmentId: "env-b", input: { instanceId: "codex" } });
  });

  it("uses the freshest hub credit and its environment even when the account is also native", () => {
    const native = provider({
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: { checkedAt, windows: [window], resetCredits: { availableCount: 1 } },
    });
    const hubAccount = {
      id: "codex-same.json",
      driver: native.driver,
      email: "same@example.com",
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 2, nextCreditId: "credit-2" },
      },
    };
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [native] } }],
      [
        EnvironmentId.make("env-b"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [{ ...source, accounts: [hubAccount] }],
          },
        },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.resetCredits?.availableCount).toBe(2);
    expect(account?.redeem).toEqual({
      environmentId: "env-b",
      input: { sourceId: "hub", accountId: "codex-same.json", creditId: "credit-2" },
    });
    hubAccount.usageLimits.resetCredits.availableCount = 0;
    expect(collectLimitAccounts(input)[0]?.limits.resetCredits?.availableCount).toBe(0);
  });

  it("keeps distinct hub accounts redeemable through their own source", () => {
    const hubAccounts = ["first", "second"].map((id) => ({
      id,
      driver: ProviderDriverKind.make("codex"),
      email: `${id}@example.com`,
      usageLimits: {
        checkedAt,
        windows: [window],
        resetCredits: { availableCount: 2, nextCreditId: `${id}-credit` },
      },
    }));
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [{ ...source, accounts: hubAccounts }],
          },
        },
      ],
    ]);
    expect(collectLimitAccounts(input).map((account) => account.redeem)).toEqual(
      hubAccounts.map((account) => ({
        environmentId: "env-a",
        input: { sourceId: "hub", accountId: account.id, creditId: `${account.id}-credit` },
      })),
    );
  });

  it("does not give old credits the timestamp of a newer window-only read", () => {
    const snapshots = [
      { checkedAt, windows: [window], resetCredits: { availableCount: 2 } },
      { checkedAt: "2026-09-03T12:00:00.000Z", windows: [window] },
      {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 1 },
      },
    ];
    const input = new Map(
      snapshots.map((usageLimits, i) => [
        EnvironmentId.make(`env-${i}`),
        {
          ...laptop,
          serverConfig: {
            providers: [
              provider({
                auth: { status: "authenticated", email: "same@example.com" },
                usageLimits,
              }),
            ],
          },
        },
      ]),
    );
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.checkedAt).toBe("2026-09-03T12:00:00.000Z");
    expect(account?.limits.resetCredits?.availableCount).toBe(1);
    expect(account?.redeem?.environmentId).toBe("env-2");
  });

  it("names an environment once however many of its instances share the account", () => {
    const shared = provider({
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: { checkedAt, windows: [window] },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [shared, { ...shared, instanceId: ProviderInstanceId.make("work") }],
          },
        },
      ],
    ]);
    expect(collectLimitAccounts(input)[0]?.environments).toEqual([
      { environmentId: "env-a", label: "Laptop" },
    ]);
  });

  it("keys a hub account without an email by hub, so two environments on one hub share it", () => {
    const seat = {
      id: "claude-team-seat.json",
      driver: claude,
      usageLimits: { checkedAt, windows: [window] },
    };
    const hub = { ...source, endpoint: "https://hub.test/team", accounts: [seat] };
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { usageLimitSources: [hub] } }],
      [
        EnvironmentId.make("env-b"),
        { entry: { target: { label: "Desktop" } }, serverConfig: { usageLimitSources: [hub] } },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.displayName).toBe("claude-team-seat");
  });

  it("pools windows by id across accounts and orders resets by when they land", () => {
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "a",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [
                        { ...window, usedPercent: 80, resetsAt: "2026-09-03T13:00:00.000Z" },
                        { ...weekly, usedPercent: 20 },
                      ],
                    },
                  },
                  {
                    id: "b",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [{ ...window, usedPercent: 40 }],
                    },
                  },
                  {
                    id: "c",
                    driver: ProviderDriverKind.make("codex"),
                    usageLimits: { checkedAt, windows: [{ ...weekly, usedPercent: 50 }] },
                  },
                  {
                    id: "unsupported",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [],
                      unavailable: { reason: "unsupported" as const },
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const pools = collectLimitPools(collectLimitAccounts(input), now);
    expect(pools.map((pool) => [pool.driver, pool.accounts.length])).toEqual([
      ["claudeAgent", 2],
      ["codex", 1],
    ]);
    const [session, week] = pools[0]!.windows;
    // A member with no reset has no clock, so it does not vote on pace.
    const untimed = collectLimitPools(
      collectLimitAccounts(input).map((account) =>
        account.key === "hub:b"
          ? {
              ...account,
              limits: {
                ...account.limits,
                windows: account.limits.windows.map((w) => ({ ...w, resetsAt: undefined })),
              },
            }
          : account,
      ),
      now,
    );
    // Only a votes: 80% used, 80% elapsed.
    expect(untimed[0]?.windows[0]?.pace).toBe("on");
    // a is 80% through its window and b 60%: the pool is 70% elapsed, 60% used.
    expect(session).toMatchObject({
      id: "five_hour",
      remainingPercent: 40,
      usedPercent: 60,
      pace: "under",
    });
    expect(
      session?.resets.map((reset) => [reset.member.account.key, reset.restoresPercent]),
    ).toEqual([
      ["hub:a", 40],
      ["hub:b", 20],
    ]);
    expect(week).toMatchObject({ id: "seven_day", remainingPercent: 80, members: [{}] });
    // Codex reports `primary` for both its five-hour and (on Go) monthly window.
    const mixed = collectLimitPools(
      [
        ...collectLimitAccounts(input),
        {
          key: "go",
          driver: claude,
          instanceId: null,
          ordinal: 1,
          accountCount: 1,
          displayName: "Go",
          email: undefined,
          plan: undefined,
          accentColor: undefined,
          environments: [],
          sourceLabel: null,
          redeem: null,
          limits: {
            checkedAt,
            windows: [
              {
                id: "five_hour",
                kind: "monthly",
                label: "Monthly",
                usedPercent: 82,
                windowDurationMins: 30 * 24 * 60,
                resetsAt: "2026-09-14T12:00:00.000Z",
              },
            ],
          },
        },
      ],
      now,
    );
    expect(mixed[0]?.windows.map((window) => [window.kind, window.members.length])).toEqual([
      ["session", 2],
      ["weekly", 1],
      ["monthly", 1],
    ]);
    // Session resets determine the account order for every row.
    expect(session?.members.map((member) => member.account.key)).toEqual(["hub:a", "hub:b"]);
    expect(pools[0]?.accounts.map((account) => account.key)).toEqual(["hub:a", "hub:b"]);
  });
});

describe("pooled account columns", () => {
  const weekly = {
    ...window,
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    windowDurationMins: 7 * 24 * 60,
  } as const;
  const account = (key: string, windows: LimitAccount["limits"]["windows"]): LimitAccount => ({
    key,
    driver: ProviderDriverKind.make("claudeAgent"),
    instanceId: null,
    ordinal: 1,
    accountCount: 1,
    displayName: key,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: "Hub",
    redeem: null,
    limits: { checkedAt: "2026-09-03T11:00:00.000Z", windows },
  });
  const keys = (pool: ReturnType<typeof collectLimitPools>[number]) =>
    pool.windows.map((row) =>
      row.columns.map((member) => (member.window ? member.account.key : null)),
    );

  it("keeps session columns across rows with opposite reset and usage orders", () => {
    const accounts = [
      account("a", [
        { ...weekly, usedPercent: 80, resetsAt: "2026-09-05T12:00:00.000Z" },
        { ...window, usedPercent: 10, resetsAt: "2026-09-03T15:00:00.000Z" },
      ]),
      account("b", [
        { ...weekly, usedPercent: 20, resetsAt: "2026-09-06T12:00:00.000Z" },
        { ...window, usedPercent: 90, resetsAt: "2026-09-03T13:00:00.000Z" },
      ]),
    ];
    const [pool] = collectLimitPools(accounts, now);
    expect(pool!.accounts.map((account) => account.key)).toEqual(["b", "a"]);
    expect(keys(pool!)).toEqual([
      ["b", "a"],
      ["b", "a"],
    ]);
    expect(pool!.windows[1]!.resets.map((reset) => reset.member.account.key)).toEqual(["a", "b"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(50);
    expect(keys(collectLimitPools(accounts.toReversed(), now)[0]!)).toEqual(keys(pool!));
  });

  it("preserves gaps without counting missing windows toward pooled quota", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [window]),
        account("b", [
          { ...window, resetsAt: "2026-09-03T15:00:00.000Z" },
          { ...weekly, usedPercent: 80 },
        ]),
        account("c", [weekly]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([
      ["a", "b", null],
      [null, "b", "c"],
    ]);
    expect(pool!.windows[1]!.members.map((member) => member.account.key)).toEqual(["b", "c"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(40);
    expect(pool!.windows[1]!.resets.map((reset) => reset.restoresPercent)).toEqual([40, 20]);
  });

  it("falls back to weekly resets when no account reports a session", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [{ ...weekly, resetsAt: "2026-09-06T12:00:00.000Z" }]),
        account("b", [{ ...weekly, resetsAt: "2026-09-05T12:00:00.000Z" }]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([["b", "a"]]);
  });

  it("sorts unknown resets last and breaks ties consistently", () => {
    const accounts = [
      account("z", [{ ...window, resetsAt: undefined }]),
      account("b", [window]),
      account("a", [window]),
      account("y", [{ ...window, resetsAt: "invalid" }]),
    ];
    expect(keys(collectLimitPools(accounts, now)[0]!)).toEqual([["a", "b", "y", "z"]]);
    expect(keys(collectLimitPools(accounts.toReversed(), now)[0]!)).toEqual([["a", "b", "y", "z"]]);
  });
});

describe("collectLimitNotices", () => {
  const checkedAt = "2026-09-03T11:00:00.000Z";
  const claude = ProviderDriverKind.make("claudeAgent");
  const laptop = { entry: { target: { label: "Laptop" } } };
  const hub = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy" as const,
    label: "hub",
    checkedAt,
    accounts: [],
  };

  it("names failures and silence, skips unsupported accounts, and labels environments only when several", () => {
    const failed = provider({
      instanceId: ProviderInstanceId.make("claude"),
      driver: claude,
      displayName: "Claude Max",
      usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } },
    });
    const apiKey = provider({
      instanceId: ProviderInstanceId.make("api"),
      driver: claude,
      usageLimits: { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
    });
    const silent = provider({ usageLimits: { checkedAt, windows: [] } });
    const one = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [failed, apiKey, silent],
            usageLimitSources: [
              hub,
              { ...hub, id: UsageLimitSourceId.make("down"), label: "down", error: "ECONNREFUSED" },
            ],
          },
        },
      ],
    ]);
    expect(collectLimitNotices(one)).toEqual([
      "Claude Max: Could not read limits.",
      "codex: No limits reported.",
      "hub: No accounts reported.",
      "down: ECONNREFUSED",
    ]);

    one.set(EnvironmentId.make("env-b"), {
      entry: { target: { label: "Desktop" } },
      serverConfig: { providers: [], usageLimitSources: [] },
    });
    expect(collectLimitNotices(one)[0]).toBe("Laptop · Claude Max: Could not read limits.");
  });
});

describe("/usage-limits", () => {
  const limits = { checkedAt: "2026-09-03T11:00:00.000Z", windows: [window] };
  const selected = provider({
    usageLimits: limits,
    auth: { status: "authenticated", email: "same@example.com" },
  });
  const sources = [
    {
      id: UsageLimitSourceId.make("hub"),
      kind: "cliproxy" as const,
      label: "Accounts",
      checkedAt: limits.checkedAt,
      accounts: [
        {
          id: "duplicate",
          driver: selected.driver,
          email: "SAME@example.com",
          usageLimits: limits,
        },
        { id: "oss", driver: selected.driver, plan: "Codex OSS", usageLimits: limits },
        { id: "other-provider", driver: ProviderDriverKind.make("claude"), usageLimits: limits },
      ],
    },
  ];

  it("uses hub credit balances and redemption targets in the composer, including native duplicates", () => {
    const hubs = sources.map((source) => ({
      ...source,
      accounts: source.accounts.map((account) => ({
        ...account,
        usageLimits: {
          ...account.usageLimits,
          resetCredits: { availableCount: 2, nextCreditId: `${account.id}-credit` },
        },
      })),
    }));
    const report = collectProviderUsageLimits(selected.instanceId, [selected], hubs, now);
    expect(report?.accounts[0]?.limits.resetCredits?.availableCount).toBe(2);
    expect(report?.accounts[0]?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "duplicate",
      creditId: "duplicate-credit",
    });
    expect(report?.accounts.find((account) => account.id === "hub:oss")?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "oss",
      creditId: "oss-credit",
    });
  });

  it("redeems a native duplicate through the hub even when the native snapshot is fresher", () => {
    const fresher = provider({
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 3, nextCreditId: "native-credit" },
      },
      auth: { status: "authenticated", email: "same@example.com" },
    });
    const stale = [
      {
        id: UsageLimitSourceId.make("hub"),
        kind: "cliproxy" as const,
        label: "Accounts",
        checkedAt: limits.checkedAt,
        accounts: [
          {
            id: "duplicate",
            driver: fresher.driver,
            email: "SAME@example.com",
            usageLimits: {
              ...limits,
              resetCredits: { availableCount: 2, nextCreditId: "hub-credit" },
            },
          },
        ],
      },
    ];
    const report = collectProviderUsageLimits(fresher.instanceId, [fresher], stale, now);
    // Only redeeming through the hub clears the routing cooldown it holds for
    // this account, so the hub wins the path even with a staler balance.
    expect(report?.accounts[0]?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "duplicate",
      creditId: "hub-credit",
    });
    // The fresher native balance is still the one shown.
    expect(report?.accounts[0]?.limits.resetCredits?.availableCount).toBe(3);
  });

  it("keeps accounts and custom instances separate, filtering by driver", () => {
    const report = collectProviderUsageLimits(
      selected.instanceId,
      [
        selected,
        provider({
          instanceId: ProviderInstanceId.make("codex-work"),
          displayName: "Work",
          usageLimits: { ...limits, resetCredits: { availableCount: 2 } },
        }),
        provider({
          driver: ProviderDriverKind.make("claude"),
          instanceId: ProviderInstanceId.make("claude"),
          usageLimits: limits,
        }),
      ],
      sources,
      now,
    );
    expect(report?.createdAt).toBe("2026-09-03T12:00:00.000Z");
    expect(report?.accounts.map((account) => account.id)).toEqual([
      "codex",
      "codex-work",
      "hub:oss",
    ]);
    expect(report?.accounts[0]).toMatchObject({
      instanceId: selected.instanceId,
      email: selected.auth.email,
    });
    expect(report?.accounts[1]).toMatchObject({
      displayName: "Work",
      limits: { resetCredits: { availableCount: 2 } },
    });
    expect(report?.accounts[2]).toMatchObject({
      label: "Accounts · oss",
      sourceLabel: "CLI Proxy",
      plan: "Codex OSS",
    });
    expect(report?.notices).toEqual([]);
  });

  it("supports a source-only provider and keeps duplicates when the native probe failed", () => {
    expect(
      collectProviderUsageLimits(selected.instanceId, [provider({})], sources, now)?.accounts.map(
        (account) => account.id,
      ),
    ).toEqual(["hub:duplicate", "hub:oss"]);
    const failed = provider({ usageLimits: { ...limits, unavailable: { reason: "probeFailed" } } });
    expect(
      collectProviderUsageLimits(selected.instanceId, [failed], sources, now)?.accounts.map(
        (account) => account.id,
      ),
    ).toEqual(["codex", "hub:duplicate", "hub:oss"]);
    expect(collectProviderUsageLimits(selected.instanceId, [provider({})], [], now)).toBeNull();
    expect(
      collectProviderUsageLimits(
        selected.instanceId,
        [provider({ enabled: false, usageLimits: limits })],
        [],
        now,
      ),
    ).toBeNull();
  });

  it("surfaces source errors only for sources that carry the selected driver", () => {
    const failing = { ...sources[0]!, error: "token expired" };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [failing], now)?.notices,
    ).toEqual(["Accounts: token expired"]);
    const claudeOnly = { ...failing, accounts: failing.accounts.slice(2) };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [claudeOnly], now)?.notices,
    ).toEqual([]);
    // A read failure clears the accounts, so the error must not depend on a match.
    const unreadable = { ...failing, accounts: [] };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [unreadable], now)?.notices,
    ).toEqual(["Accounts: token expired"]);
    // A source-only provider still gets the report, carrying only the error.
    const sourceOnly = collectProviderUsageLimits(
      selected.instanceId,
      [provider({})],
      [unreadable],
      now,
    );
    expect(sourceOnly?.accounts).toEqual([]);
    expect(sourceOnly?.notices).toEqual(["Accounts: token expired"]);
  });

  it("advertises global and workspace commands only for providers present in Limits", () => {
    const withWorkspace = provider({
      workspaceSnapshots: [
        { cwd: "/tmp/project", checkedAt: limits.checkedAt, slashCommands: [], skills: [] },
      ],
    });
    const [supported] = withUsageLimitsCommands([withWorkspace], sources);
    expect(supported?.slashCommands.map((command) => command.name)).toEqual(["usage-limits"]);
    expect(
      supported?.workspaceSnapshots?.[0]?.slashCommands.map((command) => command.name),
    ).toEqual(["usage-limits"]);
    expect(withUsageLimitsCommands([withWorkspace], [])[0]?.slashCommands).toEqual([]);
    // A provider's own command of the same name is left alone without coverage.
    const ownCommand = provider({
      slashCommands: [{ name: "usage-limits", description: "Provider's own" }],
    });
    expect(withUsageLimitsCommands([ownCommand], [])[0]?.slashCommands).toEqual([
      { name: "usage-limits", description: "Provider's own" },
    ]);
    const unreadable = { ...sources[0]!, accounts: [], error: "token expired" };
    expect(
      withUsageLimitsCommands([withWorkspace], [unreadable])[0]?.slashCommands.map(
        (command) => command.name,
      ),
    ).toEqual(["usage-limits"]);
    expect(
      withUsageLimitsCommands([selected], [])[0]?.slashCommands.map((command) => command.name),
    ).toEqual(["usage-limits"]);
  });
});

describe("sameUsageLimitCommandCoverage", () => {
  const codexAccount = {
    id: "a",
    driver: ProviderDriverKind.make("codex"),
    usageLimits: { checkedAt: "2026-09-03T11:00:00.000Z", windows: [] },
  };
  const base = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy" as const,
    label: "Accounts",
    checkedAt: "2026-09-03T11:00:00.000Z",
  };
  it("ignores quota movement but not the drivers offered the command", () => {
    const withCodex = [{ ...base, accounts: [codexAccount] }];
    const withCodexLater = [
      {
        ...base,
        accounts: [
          {
            ...codexAccount,
            usageLimits: { ...codexAccount.usageLimits, checkedAt: "2026-09-03T12:00:00.000Z" },
          },
        ],
      },
    ];
    expect(sameUsageLimitCommandCoverage(withCodex, withCodexLater)).toBe(true);
    expect(sameUsageLimitCommandCoverage(withCodex, [{ ...base, accounts: [] }])).toBe(false);
  });
  it("treats a failed read as a change in coverage, in both directions", () => {
    const empty = [{ ...base, accounts: [] }];
    const failed = [{ ...base, accounts: [], error: "token expired" }];
    expect(sameUsageLimitCommandCoverage(empty, failed)).toBe(false);
    expect(sameUsageLimitCommandCoverage(failed, empty)).toBe(false);
    expect(
      sameUsageLimitCommandCoverage(failed, [{ ...base, accounts: [], error: "still down" }]),
    ).toBe(true);
  });
});

describe("remainingPercent", () => {
  it("inverts and clamps the reported usage", () => {
    expect(remainingPercent(window)).toBe(60);
    expect(remainingPercent({ ...window, usedPercent: 0 })).toBe(100);
    expect(remainingPercent({ ...window, usedPercent: 100 })).toBe(0);
    expect(remainingPercent({ ...window, usedPercent: 33.4 })).toBe(67);
  });
});

describe("isUsageLimitsCommand", () => {
  it("recognizes only the standalone local action", () => {
    expect(isUsageLimitsCommand("  /USAGE-LIMITS\n")).toBe(true);
    expect(isUsageLimitsCommand("/usage-limits explain")).toBe(false);
    expect(isUsageLimitsCommand("Explain /usage-limits")).toBe(false);
    expect(isUsageLimitsCommand("/usage")).toBe(false);
  });
});

describe("quota source identities", () => {
  const checkedAt = "2026-09-03T11:00:00.000Z";
  const limits = { checkedAt, windows: [window] };
  const codex = provider({});
  const second = provider({ instanceId: ProviderInstanceId.make("second") });
  const seat: UsageLimitSourceAccount = {
    id: "shared.json",
    driver: codex.driver,
    usageLimits: limits,
  };
  const hub: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy",
    label: "Team",
    checkedAt,
    accounts: [seat],
  };
  const budget = {
    id: "budget",
    label: "Team spending",
    windows: [{ id: "period", kind: "monthly" as const, label: "Monthly budget", usedPercent: 75 }],
  };
  const http: UsageLimitSourceSnapshot = {
    ...hub,
    kind: "http",
    id: UsageLimitSourceId.make("http"),
    label: "Billing",
    accounts: [],
    quotaAccounts: [budget],
  };
  function machine(
    label: string,
    usageLimitSources: readonly UsageLimitSourceSnapshot[],
    providers: readonly ServerProvider[] = [],
  ) {
    return [
      EnvironmentId.make(label),
      { entry: { target: { label } }, serverConfig: { providers, usageLimitSources } },
    ] as const;
  }
  function onLaptop(
    sources: readonly UsageLimitSourceSnapshot[],
    providers: readonly ServerProvider[] = [],
  ) {
    return new Map([machine("Laptop", sources, providers)]);
  }
  const endpoint = (url: string, sensitive = false) => ({
    [codex.instanceId]: {
      driver: codex.driver,
      environment: [{ name: "OPENAI_BASE_URL", value: url, sensitive }],
    },
  });

  it("shows standalone HTTP windows in Limits without a provider, agent action or error", () => {
    const input = onLaptop([http]);
    expect(collectLimitAccounts(input)).toMatchObject([
      {
        displayName: budget.label,
        driver: "httpQuota",
        sourceLabel: "Billing",
        redeem: null,
        instanceId: null,
        limits: { checkedAt, windows: budget.windows },
      },
    ]);
    expect(collectLimitNotices(input)).toEqual([]);
    expect(collectProviderUsageLimits(codex.instanceId, [codex], [http], now)).toBeNull();
    expect(collectLimitNotices(onLaptop([{ ...http, quotaAccounts: [] }]))).toEqual([
      "Billing: No accounts reported.",
    ]);
    expect(
      collectLimitNotices(onLaptop([{ ...http, quotaAccounts: [{ ...budget, windows: [] }] }])),
    ).toEqual(["Billing · Team spending: No limits reported."]);
  });

  it("never combines independent HTTP budgets with the same window id", () => {
    const other = {
      ...budget,
      id: "other",
      label: "Other spending",
      windows: [{ ...budget.windows[0]!, usedPercent: 5 }],
    };
    const input = onLaptop([{ ...http, quotaAccounts: [budget, other] }]);
    const [pool] = collectLimitPools(collectLimitAccounts(input), now);
    expect(pool?.windows.map((row) => row.usedPercent).toSorted((a, b) => a - b)).toEqual([5, 75]);
    expect(new Set(pool?.windows.map((row) => row.id)).size).toBe(2);
  });

  it("offers and displays only HTTP quotas bound to the selected instance", () => {
    const sources = [
      {
        ...http,
        quotaAccounts: [
          budget,
          { ...budget, id: "mine", label: "My budget", providerInstanceId: second.instanceId },
        ],
      },
    ];
    const providers = [codex, second];
    expect(hasProviderUsageLimits(codex.driver, providers, sources, codex.instanceId)).toBe(false);
    expect(hasProviderUsageLimits(codex.driver, providers, sources, second.instanceId)).toBe(true);
    expect(withUsageLimitsCommands(providers, sources).map((p) => p.slashCommands.length)).toEqual([
      0, 1,
    ]);
    expect(collectProviderUsageLimits(codex.instanceId, providers, sources, now)).toBeNull();
    expect(
      collectProviderUsageLimits(second.instanceId, providers, sources, now)?.accounts,
    ).toMatchObject([
      {
        label: "Billing · My budget",
        driver: "codex",
        limits: { windows: budget.windows },
      },
    ]);
    expect(sameUsageLimitCommandCoverage([http], sources)).toBe(false);
    expect(
      sameUsageLimitCommandCoverage(sources, [
        { ...http, quotaAccounts: [{ ...budget, providerInstanceId: second.instanceId }] },
      ]),
    ).toBe(true);
  });

  it("does not advertise failed HTTP sources as unreadable hubs", () => {
    const down = { ...http, quotaAccounts: [], error: "No access" };
    expect(collectLimitNotices(onLaptop([down]))).toEqual(["Billing: No access"]);
    expect(withUsageLimitsCommands([codex], [down])[0]).toBe(codex);
    expect(sameUsageLimitCommandCoverage([], [down])).toBe(true);
    expect(collectProviderUsageLimits(codex.instanceId, [codex], [down], now)).toBeNull();
    expect(
      collectProviderUsageLimits(codex.instanceId, [codex], [hub, down], now)?.notices,
    ).toEqual([]);
  });

  it.each([
    undefined,
    "http://localhost:8317",
    "http://local.localhost.:8317",
    "http://127.0.0.3",
    "http://[::1]",
    "http://[::ffff:127.0.0.1]",
    "http://0.0.0.0",
    "http://[::]",
  ])("keeps same-name hub and HTTP accounts on separate machines under %s", (url) => {
    const sources = [hub, http].map((source) => ({ ...source, endpoint: url }));
    const input = new Map([machine("Laptop", sources), machine("Server", sources)]);
    const rows = collectLimitAccounts(input);
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.key)).size).toBe(4);
  });

  it("uses one fresh reading of a shared public endpoint while retaining distinct paths", () => {
    const remote = { ...http, endpoint: "https://quota.test/team" };
    const later = {
      ...remote,
      checkedAt: "2026-09-03T11:30:00.000Z",
      id: UsageLimitSourceId.make("other-name"),
    };
    const input = new Map([
      machine("Laptop", [
        remote,
        {
          ...remote,
          id: UsageLimitSourceId.make("personal"),
          endpoint: "https://quota.test/personal",
        },
      ]),
      machine("Server", [later]),
    ]);
    expect(
      collectLimitAccounts(input).map((row) => [row.sourceLabel, row.limits.checkedAt]),
    ).toEqual([
      ["Billing", later.checkedAt],
      ["Laptop · Billing", checkedAt],
    ]);
  });

  it("keeps each Codex workspace's quota and credit separate from an ambiguous local email", () => {
    const email = "staff@example.test";
    const native = provider({ auth: { status: "authenticated", email }, usageLimits: limits });
    const account = (workspaceId: string, usedPercent: number) => ({
      ...seat,
      workspaceId,
      email: email.toUpperCase(),
      id: workspaceId + ".json",
      usageLimits: {
        ...limits,
        windows: [{ ...window, usedPercent }],
        resetCredits: { availableCount: 1, nextCreditId: workspaceId },
      },
    });
    const work = account("work", 70);
    const orgs = [{ ...hub, accounts: [work, account("personal", 20)] }];
    const input = onLaptop(orgs, [native]);
    expect(collectLimitSources(input)[0]?.hiddenAccountCount).toBe(0);
    const accounts = collectLimitAccounts(input);
    expect(accounts.map((a) => a.limits.windows[0]?.usedPercent)).toEqual([40, 70, 20]);
    const report = collectProviderUsageLimits(native.instanceId, [native], orgs, now);
    expect(report?.accounts.map((a) => a.resetCreditInput)).toEqual([
      { instanceId: "codex" },
      { sourceId: "hub", accountId: "work.json", creditId: "work" },
      { sourceId: "hub", accountId: "personal.json", creditId: "personal" },
    ]);
    expect(collectLimitAccounts(onLaptop([{ ...hub, accounts: [work] }], [native]))).toHaveLength(
      1,
    );
  });

  it("merges a credential fingerprint without putting it in row keys", () => {
    const usageLimits = { ...limits, credentialFingerprint: "same-go-credential" };
    const providers = [
      { ...codex, usageLimits },
      { ...second, usageLimits },
    ];
    const rows = collectLimitAccounts(onLaptop([], providers));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).not.toContain("same-go-credential");
    expect(collectProviderUsageLimits(codex.instanceId, providers, [], now)?.accounts).toHaveLength(
      1,
    );
  });

  it("keeps a failed workspace in the identity check and reports a missing reading once", () => {
    const email = "staff@example.test";
    const native = provider({ auth: { status: "authenticated", email }, usageLimits: limits });
    const failed = {
      ...seat,
      id: "work.json",
      email,
      workspaceId: "work",
      usageLimits: { ...limits, windows: [], unavailable: { reason: "probeFailed" as const } },
    };
    const personal = { ...seat, email, workspaceId: "personal" };
    expect(
      collectLimitNotices(onLaptop([{ ...hub, accounts: [failed, personal, failed] }], [native])),
    ).toEqual(["Team · work: Could not read limits."]);
    expect(collectLimitNotices(onLaptop([{ ...hub, accounts: [failed] }], [native]))).toEqual([]);
    expect(
      collectLimitNotices(onLaptop([{ ...hub, accounts: [], unreadProviders: ["gemini"] }]))[0],
    ).toContain("gemini");
  });

  it("keeps monthly zero caps visible without manufacturing an exhausted window", () => {
    const usageLimits = { ...limits, zeroSpendCap: true };
    const input = onLaptop([{ ...hub, accounts: [{ ...seat, usageLimits }] }]);
    expect(collectLimitNotices(input)).toEqual(["Team · shared: Monthly spend cap is zero."]);
    expect(collectLimitAccounts(input)[0]?.limits.windows).toHaveLength(1);
    expect(limitsNotice({ ...usageLimits, windows: [] })).toBe("Monthly spend cap is zero.");
    expect(limitsNotice(usageLimits)).toBeNull();
    const claude = provider({
      driver: ProviderDriverKind.make("claudeAgent"),
      usageLimits: {
        checkedAt,
        windows: [
          window,
          { ...window, id: "monthly_spend", usedPercent: 100 },
          { ...window, id: "seven_day_opus", usedPercent: 100 },
        ],
      },
    });
    expect(exhaustedUsageWindow(claude, now, "sonnet")).toBeUndefined();
    expect(exhaustedUsageWindow(claude, now, "claude-opus-4")?.id).toBe("seven_day_opus");
  });

  it("retains Codex plan capacity when a proxy calls the weekly window primary", () => {
    const seatWithPlan = (
      id: string,
      plan: string,
      slot: string,
      usedPercent: number,
    ): UsageLimitSourceAccount => ({
      ...seat,
      id,
      plan,
      usageLimits: { checkedAt, windows: [{ ...window, kind: "weekly", id: slot, usedPercent }] },
    });
    const large = seatWithPlan("large", "ChatGPT Pro 20x Subscription", "secondary", 100);
    const small = seatWithPlan("small", "ChatGPT Plus Subscription", "primary", 0);
    const mix = (accounts: UsageLimitSourceAccount[]) =>
      collectLimitPools(collectLimitAccounts(onLaptop([{ ...hub, accounts }])), now)[0]?.windows;
    const comparison = mix([large, small]);
    expect(comparison).toHaveLength(1);
    expect(comparison?.[0]?.remainingPercent).toBe(5);
    expect(
      comparison?.[0]?.resets.find((reset) => reset.member.account.displayName === "large")
        ?.restoresPercent,
    ).toBe(95);
    expect(mix([{ ...large, plan: undefined }, small])?.[0]?.remainingPercent).toBe(50);
  });

  it("keeps individual Codex credits distinct from a monthly subscription", () => {
    const monthly = { ...window, kind: "monthly" as const, id: "primary", usedPercent: 20 };
    const credits = { ...monthly, id: "individual", usedPercent: 100 };
    const usageLimits = { checkedAt, windows: [monthly, credits] };
    const rows = collectLimitPools(
      collectLimitAccounts(onLaptop([{ ...hub, accounts: [{ ...seat, usageLimits }] }])),
      now,
    )[0]?.windows;
    expect(rows?.map((row) => row.remainingPercent)).toEqual([80, 0]);
  });

  it.each([
    ["claudeAgent", "13:00", 40, "14:00", 100],
    ["claudeAgent", "15:00", 100, "15:00", 100],
    ["codex", "15:00", 40, "14:00", 60],
  ] as const)(
    "shows when a %s session at %s becomes usable after weekly exhaustion",
    (driver, session, usedPercent, reopens, restoresPercent) => {
      const at = (time: string) => "2026-09-03T" + time + ":00.000Z";
      const active = { ...window, usedPercent, resetsAt: at(session) };
      const weekly = {
        ...window,
        kind: "weekly" as const,
        id: driver === "codex" ? "secondary" : "seven_day",
        usedPercent: 100,
        resetsAt: at("14:00"),
      };
      const usageLimits = { checkedAt, windows: [active, weekly] };
      const accounts = [{ ...seat, driver: ProviderDriverKind.make(driver), usageLimits }];
      const pool = collectLimitPools(collectLimitAccounts(onLaptop([{ ...hub, accounts }])), now)[0]
        ?.windows[0];
      expect(pool?.remainingPercent).toBe(0);
      expect(pool?.resets[0]).toMatchObject({ at: Date.parse(at(reopens)), restoresPercent });
      expect(pool?.pace).toBeNull();
      expect(active.usedPercent).toBe(usedPercent);
      expect(active.resetsAt).toBe(at(session));
    },
  );

  it("matches a Claude base URL without treating a managed Codex login as a proxy", () => {
    const source = {
      ...hub,
      endpoint: "https://quota.test/alpha",
      accounts: [{ ...seat, models: ["gpt-6"] }],
    };
    const claude = provider({
      driver: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claude"),
    });
    const instances = {
      [claude.instanceId]: {
        driver: claude.driver,
        environment: [{ name: "ANTHROPIC_BASE_URL", value: source.endpoint, sensitive: false }],
      },
      [codex.instanceId]: {
        driver: codex.driver,
        environment: [{ name: "OPENAI_BASE_URL", value: source.endpoint, sensitive: false }],
        config: { setupMode: "managed" },
      },
    };
    const report = (p: ServerProvider) =>
      collectProviderUsageLimits(p.instanceId, [p], [source], now, "gpt-6", instances);
    expect(report(claude)?.accounts[0]?.driver).toBe("codex");
    expect(report(codex)).toBeNull();
  });

  it("selects the exact proxy path and model, including model suffixes and cross-driver routes", () => {
    const matching = {
      ...hub,
      endpoint: "https://hub.test/one",
      accounts: [
        {
          ...seat,
          id: "target",
          driver: ProviderDriverKind.make("claudeAgent"),
          models: ["claude-alpha"],
        },
        { ...seat, id: "other", models: ["beta"] },
        { ...seat, id: "none", models: [] },
      ],
    };
    const unrelated = {
      ...hub,
      id: UsageLimitSourceId.make("two"),
      endpoint: "https://hub.test/two",
    };
    const sources = [unrelated, matching];
    const config = endpoint("https://hub.test/one/v1/");
    const active = { ...codex, usageLimits: limits };
    const report = collectProviderUsageLimits(
      codex.instanceId,
      [active],
      sources,
      now,
      "claude-alpha(high)[1m]",
      config,
    );
    expect(report?.accounts.map((a) => a.id)).toEqual(["hub:target"]);
    expect(
      hasProviderUsageLimits(
        codex.driver,
        [codex],
        sources,
        codex.instanceId,
        "claude-alpha",
        config,
      ),
    ).toBe(true);
    const exact = { ...unrelated, endpoint: "https://hub.test/one/v1" };
    expect(
      collectProviderUsageLimits(
        codex.instanceId,
        [codex],
        [...sources, exact],
        now,
        null,
        config,
      )?.accounts.map((a) => a.id),
    ).toEqual(["two:shared.json"]);
    expect(
      collectProviderUsageLimits(
        codex.instanceId,
        [codex],
        sources,
        now,
        "alias",
        config,
      )?.accounts.map((a) => a.id),
    ).toEqual(["hub:other"]);
    expect(
      collectProviderUsageLimits(
        codex.instanceId,
        [codex],
        sources,
        now,
        "alias",
        endpoint("https://hub.test/missing"),
      ),
    ).toBeNull();
    expect(
      collectProviderUsageLimits(
        codex.instanceId,
        [codex],
        sources,
        now,
        "alias",
        endpoint("https://hub.test/two", true),
      ),
    ).toBeNull();
  });
});
