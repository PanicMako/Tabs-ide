import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderUpdateStatus,
} from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import { makeTestServerProvider } from "./test/serverProviderFixture";
import {
  observeProviderUpdates,
  providerActivityNotices,
  providerOfferNotice,
  providerOffers,
  providerUpdateNotificationKey,
} from "./providerUpdateNotification";

const now = "2026-12-01T00:00:00.000Z";
const later = "2026-12-02T00:00:00.000Z";
const advisory = {
  status: "behind_latest",
  currentVersion: "1.0.0",
  latestVersion: "1.1.0",
  installationId: "install",
  updateCommand: "private command",
  canUpdate: true,
  checkedAt: now,
  message: "private details",
} as const;

function account(instanceId = "work", overrides: Partial<ServerProvider> = {}) {
  return makeTestServerProvider({
    instanceId,
    driver: "codex",
    version: advisory.currentVersion,
    versionAdvisory: advisory,
    ...overrides,
  });
}

function host(label = "Office", providers: readonly ServerProvider[] = [account()]) {
  return {
    environment: {
      environmentId: EnvironmentId.make(label),
      label,
      capabilities: { verifiedProviderUpdates: true, verifiedSharedProviderUpdates: true },
    },
    canManageProviders: true,
    providers,
    providerAccountVersions: Object.fromEntries(providers.map((p) => [p.instanceId, "revision"])),
    settings: { ...DEFAULT_SERVER_SETTINGS, enableProviderUpdateChecks: true },
  } as unknown as ServerConfig;
}

const state = (status: ServerProviderUpdateStatus, finishedAt: string | null = now) => ({
  status,
  startedAt: now,
  finishedAt,
  message: "private installer error",
  output: "private logs",
});
const observe = (
  hosts: ServerConfig[],
  previous: ReturnType<typeof observeProviderUpdates> = new Map(),
) => observeProviderUpdates(previous, hosts, false);

describe("provider update offers", () => {
  it("counts each installation once per machine and uses stable release keys", () => {
    const shared = host("Office", [account(), account("personal")]);
    const hosts = [shared, host("Studio")];
    const items = providerOffers(hosts);
    expect(items).toHaveLength(2);
    const notices = providerOfferNotice(items, [], new Set());
    expect(notices?.title).toBe("2 provider updates available");
    expect(notices?.keys).toHaveLength(2);
    expect(new Set(notices?.keys).size).toBe(2);
    expect(providerOfferNotice(providerOffers([...hosts].reverse()), [], new Set())).toEqual(
      notices,
    );
    const first = items[0]!;
    expect(
      providerOfferNotice(items, [providerUpdateNotificationKey(items[1]!)], new Set()),
    ).toMatchObject({
      title: "Codex update available",
      description: "Office · 1.0.0 → 1.1.0 · 2 accounts",
      keys: [providerUpdateNotificationKey(first)],
    });
    expect(providerOfferNotice(items, [], new Set(notices?.keys))).toBeNull();
    const refreshed = providerOffers([
      host("Office", [
        account("personal", {
          versionAdvisory: { ...advisory, checkedAt: later },
        }),
      ]),
    ]);
    expect(providerOfferNotice(refreshed, notices!.keys, new Set())).toBeNull();
    const newer = providerOffers([
      host("Office", [
        account("personal", {
          versionAdvisory: { ...advisory, latestVersion: "1.2.0" },
        }),
      ]),
    ]);
    expect(providerOfferNotice(newer, notices!.keys, new Set())?.description).toContain("1.2.0");
  });

  it("applies legacy batch dismissals to the primary machine only", () => {
    const items = providerOffers([host(), host("Studio")]);
    expect(
      providerOfferNotice(items, ["opencode:3.0|work:1.1.0"], new Set(), "Office")?.description,
    ).toBe("Studio · 1.0.0 → 1.1.0");
  });

  it("keeps unverified accounts separate and points to manual updates", () => {
    const { installationId: _unused, ...manual } = advisory;
    const items = providerOffers([
      host(
        "Studio",
        ["work", "home"].map((id) => account(id, { versionAdvisory: manual })),
      ),
    ]);
    expect(items).toHaveLength(2);
    expect(providerOfferNotice(items.slice(0, 1), [], new Set())?.description).toContain(
      "Update manually",
    );
    expect(JSON.stringify(providerOfferNotice(items, [], new Set()))).not.toContain("private");
  });

  it("excludes disabled, missing, current or incompatible releases from offers", () => {
    for (const overrides of [
      { enabled: false },
      { installed: false },
      { availability: "unavailable" },
      { version: null },
      { versionAdvisory: { ...advisory, status: "current" } },
      { versionAdvisory: { ...advisory, latestVersion: null } },
      ...(["broken", "unsupported"] as const).map((latestVersionStatus) => ({
        compatibilityAdvisory: {
          status: "supported" as const,
          latestVersionStatus,
          message: null,
          recommendedRange: null,
          recommendedVersion: null,
        },
      })),
    ] satisfies Partial<ServerProvider>[]) {
      expect(providerOffers([host("Office", [account("work", overrides)])])).toEqual([]);
    }
  });

  it("respects per-machine access, driver policy and update checks for both offers and activity", () => {
    const running = host("Office", [account("work", { updateState: state("running") })]);
    for (const config of [
      { ...running, canManageProviders: false },
      { ...running, settings: { ...running.settings, enableProviderUpdateChecks: false } },
      {
        ...running,
        managedPolicy: { limits: { providers: { allowedDrivers: [] } } },
      } as unknown as ServerConfig,
    ]) {
      expect(providerOffers([config])).toEqual([]);
      expect(observe([config]).size).toBe(0);
    }
  });
});

describe("provider update activity", () => {
  const updating = (status: ServerProviderUpdateStatus, finishedAt: string | null = now) =>
    host("Office", [account("work", { updateState: state(status, finishedAt) })]);

  it.each(["succeeded", "failed", "unchanged"] as const)(
    "never replays old %s results on startup or reconnect",
    (status) => {
      const config = updating(status);
      expect(providerActivityNotices(observe([config]))).toEqual([]);
      const baseline = observe([host()]);
      const disconnected = observe([], baseline);
      expect(providerActivityNotices(observe([config], disconnected))).toEqual([]);
      const result = observe([config], baseline);
      expect(providerActivityNotices(result)).toHaveLength(1);
      expect(JSON.stringify(providerActivityNotices(result))).not.toContain("private");
    },
  );

  it("retains one progress and success notice for a shared installation after activation", () => {
    const shared = (status: ServerProviderUpdateStatus, done: boolean) =>
      host(
        "Office",
        ["work", "home"].map((id) =>
          account(id, {
            version: done ? "1.1.0" : "1.0.0",
            versionAdvisory: done
              ? {
                  ...advisory,
                  status: "current",
                  currentVersion: "1.1.0",
                  installationId: "activated",
                }
              : advisory,
            updateState: state(status),
          }),
        ),
      );
    const queued = observe([shared("queued", false)]);
    const waiting = providerActivityNotices(queued);
    expect(waiting).toMatchObject([{ type: "loading", description: "Office · Waiting to start" }]);
    expect(waiting[0]?.keys).toHaveLength(1);
    const running = observe([shared("running", false)], queued);
    expect(providerActivityNotices(running)[0]?.description).toBe("Office · Update in progress");
    expect(
      providerOfferNotice(providerOffers([shared("running", false)]), [], new Set()),
    ).toBeNull();
    const result = observe([shared("succeeded", true)], running);
    expect(providerActivityNotices(result)).toEqual([
      {
        type: "success",
        title: "Codex updated",
        description: "Office · 1.1.0",
        keys: waiting[0]!.keys,
      },
    ]);
  });

  it("keeps an explicit dismissal through polling, but surfaces later attempts", () => {
    const failed = observe([updating("failed")], observe([host()]));
    expect(providerActivityNotices(failed)[0]?.type).toBe("error");
    for (const entry of failed.values()) entry.visible = false;
    const refreshed = observe([updating("failed")], failed);
    expect(providerActivityNotices(refreshed)).toEqual([]);
    const retried = observe([updating("failed", later)], refreshed);
    expect(providerActivityNotices(retried)[0]?.type).toBe("error");
    const unchanged = observe([updating("unchanged", later)], refreshed);
    expect(providerActivityNotices(unchanged)[0]?.type).toBe("warning");
  });

  it("does not hide a newer release that arrives with the successful result", () => {
    const prior = observe([updating("running")]);
    const next = host("Office", [
      account("work", {
        version: "1.1.0",
        updateState: state("succeeded"),
        versionAdvisory: { ...advisory, currentVersion: "1.1.0", latestVersion: "1.2.0" },
      }),
    ]);
    const after = observe([next], prior);
    const attempted = new Set(
      [...prior.values(), ...after.values()].flatMap((entry) =>
        entry.activityOfferKey ? [entry.activityOfferKey] : [],
      ),
    );
    expect(attempted.size).toBe(1);
    expect(providerOfferNotice(providerOffers([next]), [], attempted)?.description).toContain(
      "1.2.0",
    );
  });

  it("retires sibling failures after a shared retry and reviews the entire installation", () => {
    const paired = (status: ServerProviderUpdateStatus) =>
      host("Office", [
        account("first", { updateState: state("failed") }),
        account("second", { updateState: state(status) }),
      ]);
    const before = observe([host("Office", [account("first"), account("second")])]);
    const failed = observe([paired("idle")], before);
    expect(providerActivityNotices(failed)[0]?.type).toBe("error");
    const retry = observe([paired("running")], failed);
    expect(providerActivityNotices(retry)[0]?.type).toBe("loading");
    const result = observe([paired("succeeded")], retry);
    expect(providerActivityNotices(result)).toMatchObject([{ type: "success" }]);
    const reviewed = observeProviderUpdates(failed, [paired("running")], true, {
      environmentId: "Office",
      instanceId: "first",
    });
    expect(providerActivityNotices(observe([paired("running")], reviewed))).toEqual([]);
  });

  it("suppresses duplicate results in review, independently for targeted accounts", () => {
    const hosts = [
      updating("failed"),
      host("Studio", [account("work", { updateState: state("running") })]),
    ];
    const baseline = observe([host()]);
    const reviewed = observeProviderUpdates(baseline, hosts, true);
    expect(providerActivityNotices(observe(hosts, reviewed))).toEqual([]);
    const targeted = observeProviderUpdates(baseline, hosts, true, {
      environmentId: "Office",
      instanceId: "work",
    });
    expect(providerActivityNotices(observe(hosts, targeted))).toMatchObject([
      { type: "loading", description: "Studio · Update in progress" },
    ]);
  });
});
