import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ServerConfig,
  type DesktopUpdateState,
  type ServerProvider,
} from "@tabs/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  buildUpdateEverythingItems,
  describeUpdateItem,
  runUpdateEverything,
  runReviewedAppUpdate,
  buildProviderUpdateItems,
  type UpdateItem,
} from "./updateEverything.logic";

const provider = (instanceId: string, latest: string | null, canUpdate = true): ServerProvider =>
  ({
    instanceId,
    driver: "codex",
    displayName: instanceId,
    enabled: true,
    installed: true,
    version: "1.0.0",
    versionAdvisory: latest
      ? {
          status: "behind_latest",
          currentVersion: "1.0.0",
          latestVersion: latest,
          canUpdate,
          installationId: instanceId,
        }
      : { status: "current" },
  }) as unknown as ServerProvider;

const machine = (providers: readonly ServerProvider[], id = "primary") =>
  ({
    environment: {
      environmentId: EnvironmentId.make(id),
      label: "Laptop",
      capabilities: { verifiedProviderUpdates: true, verifiedSharedProviderUpdates: true },
    },
    settings: DEFAULT_SERVER_SETTINGS,
    canManageProviders: true,
    providers,
    providerAccountVersions: Object.fromEntries(providers.map((p) => [p.instanceId, "revision"])),
  }) as unknown as ServerConfig;
const offerList = (state: DesktopUpdateState | null, providers: readonly ServerProvider[]) =>
  buildUpdateEverythingItems(state, [machine(providers)]);
const rowKey = (id: string) => buildProviderUpdateItems([machine([provider(id, "2.0.0")])])[0]!.id;
const desktop = (overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState =>
  ({
    enabled: true,
    status: "available",
    currentVersion: "2.7.0",
    availableVersion: "2.8.0",
    downloadedVersion: null,
    ...overrides,
  }) as DesktopUpdateState;

describe("buildUpdateEverythingItems", () => {
  it("lists out-of-date providers first and the app last", () => {
    const items = offerList(desktop(), [
      provider("b", "2.0.0"),
      provider("a", "3.0.0"),
      provider("c", null),
    ]);
    expect(items.map((item) => item.id)).toEqual([rowKey("a"), rowKey("b"), "app"]);
    expect(items.at(-1)).toMatchObject({ kind: "app", to: "2.8.0", needsDownload: true });
  });

  it("only needs the restart when the app update is already downloaded", () => {
    const items = offerList(desktop({ status: "downloaded", downloadedVersion: "2.8.0" }), []);
    expect(items).toEqual([
      expect.objectContaining({ kind: "app", to: "2.8.0", needsDownload: false }),
    ]);
  });

  it("is empty when nothing is out of date or desktop updates are off", () => {
    expect(offerList(desktop({ status: "up-to-date" }), [provider("a", null)])).toEqual([]);
    expect(buildUpdateEverythingItems(desktop({ enabled: false }), [])).toEqual([]);
    expect(buildUpdateEverythingItems(null, [])).toEqual([]);
  });

  it("describes a version change", () => {
    const [item] = offerList(null, [provider("a", "3.0.0")]);
    expect(describeUpdateItem(item as UpdateItem)).toBe("1.0.0 → 3.0.0");
  });
});

describe("runUpdateEverything", () => {
  const items = (): ReadonlyArray<UpdateItem> =>
    offerList(desktop(), [provider("a", "3.0.0"), provider("b", "2.0.0")]);

  it("updates in order and reports each status", async () => {
    const order: string[] = [];
    const seen: string[] = [];
    const results = await runUpdateEverything(
      items(),
      {
        updateProvider: async (item) => void order.push(item.id),
        updateApp: async () => void order.push("app"),
      },
      (id, result) => seen.push(`${id}:${result.status}`),
    );
    expect(order).toEqual([rowKey("a"), rowKey("b"), "app"]);
    expect([...results.values()].map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(seen.slice(0, 3)).toEqual([
      rowKey("a") + ":pending",
      rowKey("b") + ":pending",
      "app:pending",
    ]);
  });

  it("keeps going after a provider fails but holds back the app restart", async () => {
    const updateApp = vi.fn(async () => undefined);
    const results = await runUpdateEverything(
      items(),
      {
        updateProvider: async (item) => {
          if (item.instanceId === "a") throw new Error("disk full");
        },
        updateApp,
      },
      () => undefined,
    );
    expect(results.get(rowKey("a"))).toEqual({ status: "failed", message: "disk full" });
    expect(results.get(rowKey("b"))).toEqual({ status: "done" });
    expect(results.get("app")?.status).toBe("skipped");
    expect(updateApp).not.toHaveBeenCalled();
  });

  it("leaves manual updates visible without running them or blocking the app update", async () => {
    const updateProvider = vi.fn(async () => undefined);
    const updateApp = vi.fn(async () => undefined);
    const items = offerList(desktop(), [provider("copilot", "2.0.0", false)]);
    expect(items[0]).toMatchObject({ instanceId: "copilot", canUpdate: false });
    const results = await runUpdateEverything(items, { updateProvider, updateApp }, () => {});
    expect(updateProvider).not.toHaveBeenCalled();
    expect(updateApp).toHaveBeenCalledOnce();
    expect([...results.keys()]).toEqual(["app"]);
  });

  it("reports an app failure without losing the provider results", async () => {
    const results = await runUpdateEverything(
      items(),
      {
        updateProvider: async () => undefined,
        updateApp: async () => {
          throw new Error("offline");
        },
      },
      () => undefined,
    );
    expect(results.get(rowKey("a"))?.status).toBe("done");
    expect(results.get("app")).toEqual({ status: "failed", message: "offline" });
  });
});

it("merges only proven owners on one host, keeps names distinct and blocks incompatible shared tools", () => {
  const a = provider("app", "2.0.0");
  const b = { ...provider("work", "2.0.0"), versionAdvisory: a.versionAdvisory! };
  const one = machine([b, a]),
    two = machine([a], "remote");
  const rows = buildProviderUpdateItems([one, two, one]);
  expect(rows.map((row) => row.accountNames)).toEqual([["app", "work"], ["app"]]);
  expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  expect(rows[0]!.id).not.toBe("app");
  expect(rows[0]!.accountVersions).toEqual({ app: "revision", work: "revision" });
  expect(rows[1]!.accountVersions).toBeUndefined();
  const missing = { ...one, providerAccountVersions: { [a.instanceId]: "revision" } };
  expect(buildProviderUpdateItems([missing])[0]).toMatchObject({ canUpdate: false });
  const incompatible = machine([
    a,
    {
      ...b,
      compatibilityAdvisory: {
        status: "supported",
        latestVersionStatus: "unsupported",
        message: null,
        recommendedVersion: null,
        recommendedRange: null,
      },
    },
  ]);
  expect(buildProviderUpdateItems([incompatible])[0]?.canUpdate).toBe(false);
  const busy = machine([
    a,
    {
      ...b,
      updateState: {
        status: "running",
        startedAt: null,
        finishedAt: null,
        output: null,
        message: null,
      },
    },
  ]);
  expect(buildProviderUpdateItems([busy])[0]).toMatchObject({
    canUpdate: false,
    state: { status: "running" },
  });
  expect(buildProviderUpdateItems([{ ...one, canManageProviders: false }])).toEqual([]);
  expect(
    buildProviderUpdateItems([
      { ...one, settings: { ...one.settings, enableProviderUpdateChecks: false } },
    ]),
  ).toEqual([]);
  expect(
    buildProviderUpdateItems([
      {
        ...one,
        managedPolicy: { limits: { providers: { allowedDrivers: ["other"] } } },
      } as unknown as ServerConfig,
    ]),
  ).toEqual([]);
});

it("allows another machine to finish while a slow machine serializes its own queue", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const providers = [provider("a", "2.0.0"), provider("b", "3.0.0")];
  const items = buildUpdateEverythingItems(desktop(), [
    machine(providers),
    machine(providers, "office"),
  ]);
  const order: string[] = [];
  const log: string[] = [];
  const run = runUpdateEverything(
    items,
    {
      updateProvider: async (item) => {
        order.push(item.environmentId + " " + item.instanceId);
        if (item.environmentId === "primary" && item.instanceId === "a") await gate;
      },
      updateApp: async () => {
        order.push("app");
      },
    },
    (id, r) => {
      if (r.status === "done") log.push(id);
    },
  );
  await vi.waitFor(() => expect(log).toHaveLength(2));
  expect(order).toEqual(["primary a", "office a", "office b"]);
  release();
  await run;
  expect(order.slice(-2)).toEqual(["primary b", "app"]);
});

it.each(["declined", "failed", "mismatch", "changed", "blocked restart", "installed"])(
  "verifies the reviewed desktop download and restart (%s)",
  async (scenario) => {
    const ready = desktop({ status: "downloaded", downloadedVersion: "2.8.0" });
    const item = buildUpdateEverythingItems(desktop(), [])[0]!;
    if (item.kind !== "app") throw Error("Missing app");
    const bridge = {
      getUpdateState: vi
        .fn()
        .mockResolvedValueOnce(desktop())
        .mockResolvedValue(
          scenario === "changed" ? { ...ready, downloadedVersion: "2.9.0" } : ready,
        ),
      downloadUpdate: vi.fn().mockResolvedValue({
        accepted: scenario !== "declined",
        completed: scenario !== "failed",
        state: scenario === "mismatch" ? desktop() : ready,
      }),
      installUpdate: vi.fn().mockResolvedValue({
        accepted: true,
        completed: scenario !== "blocked restart",
        state: ready,
      }),
    };
    const result = runReviewedAppUpdate(item, bridge);
    if (scenario === "installed") await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toThrow();
    expect(bridge.installUpdate).toHaveBeenCalledTimes(
      scenario === "installed" || scenario === "blocked restart" ? 1 : 0,
    );
  },
);
