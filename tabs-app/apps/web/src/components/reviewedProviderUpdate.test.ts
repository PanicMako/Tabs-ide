import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type NativeApi,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { runReviewedProviderUpdate } from "./reviewedProviderUpdate";
import type { ProviderSetupBinding } from "./settings/providerSetupConnection";
import { buildProviderUpdateItems } from "./updateEverything.logic";

const office = EnvironmentId.make("office");
const otherHost = EnvironmentId.make("home");
const account = ProviderInstanceId.make("work");
const personal = ProviderInstanceId.make("personal");
const codex = ProviderDriverKind.make("codex");
const antigravity = ProviderDriverKind.make("antigravity");
const checkedAt = "2026-12-01T00:00:00.000Z";
const offer = {
  status: "behind_latest",
  canUpdate: true,
  currentVersion: "1.1.0",
  latestVersion: "1.2.0",
  installationId: "local-install",
  checkedAt,
  updateCommand: "display-only",
  message: null,
} as const;
const state = (status: ServerProviderUpdateState["status"]): ServerProviderUpdateState => ({
  status,
  startedAt: checkedAt,
  finishedAt: checkedAt,
  message: "private installer details",
  output: "private output",
});
const before: ServerProvider = {
  instanceId: account,
  driver: codex,
  enabled: true,
  installed: true,
  version: offer.currentVersion,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  skills: [],
  slashCommands: [],
  versionAdvisory: offer,
};

function host(providers: readonly ServerProvider[] = [before]) {
  return {
    environment: {
      environmentId: office,
      label: "Office",
      capabilities: { verifiedProviderUpdates: true, verifiedSharedProviderUpdates: true },
    },
    canManageProviders: true,
    providerAccountVersions: Object.fromEntries(providers.map((p) => [p.instanceId, "revision"])),
    providers,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      enableProviderUpdateChecks: true,
      providerInstances: Object.fromEntries(
        providers.map((p) => [p.instanceId, { driver: p.driver, enabled: true, config: {} }]),
      ),
    },
  } as unknown as ServerConfig;
}

function fixture(config = host()) {
  const item = buildProviderUpdateItems([config])[0]!;
  expect(item?.canUpdate).toBe(true);
  const active: ServerProvider = {
    ...before,
    driver: item.driver,
    instanceId: item.instanceId,
    version: item.to,
    versionAdvisory: { ...offer, currentVersion: item.to, status: "current", canUpdate: false },
    updateState: state("succeeded"),
  };
  const update = vi
    .fn<NativeApi["server"]["updateProvider"]>()
    .mockResolvedValue({ providers: [active] });
  const current = vi.fn(() => true);
  const read = vi.fn(async () => config);
  const unsubscribe = vi.fn();
  let disconnect: (() => void) | undefined;
  const binding: ProviderSetupBinding = {
    primary: false,
    id: office,
    setup: undefined,
    current,
    read,
    server: () => ({ updateProvider: update }) as unknown as NativeApi["server"],
    onDisconnect: (listener) => {
      disconnect = listener;
      return unsubscribe;
    },
  };
  const run = () => runReviewedProviderUpdate(item, binding);
  return {
    item,
    active,
    config,
    binding,
    run,
    current,
    read,
    update,
    unsubscribe,
    disconnect: () => disconnect?.(),
  };
}

it.each([
  { driver: codex, version: "v1.2.0" },
  { driver: antigravity, version: "agy_acp_server_1.2.0" },
])(
  "targets exactly the reviewed $driver installation on its bound machine",
  async ({ driver, version }) => {
    const f = fixture(host([{ ...before, driver }]));
    f.update.mockResolvedValue({ providers: [{ ...f.active, version }] });
    await runReviewedProviderUpdate({ ...f.item, id: "opaque-row-key" }, f.binding);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.update.mock.calls).toEqual([
      [
        {
          instanceId: account,
          provider: driver,
          expected: {
            installationId: offer.installationId,
            accountVersion: "revision",
            latestVersion: offer.latestVersion,
          },
        },
      ],
    ]);
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  },
);

it("never redirects a disconnected, wrong-machine or manual review", async () => {
  const f = fixture();
  await expect(runReviewedProviderUpdate(f.item, null)).rejects.toThrow();
  await expect(
    runReviewedProviderUpdate(f.item, { ...f.binding, id: otherHost }),
  ).rejects.toThrow();
  await expect(
    runReviewedProviderUpdate({ ...f.item, canUpdate: false }, f.binding),
  ).rejects.toThrow();
  f.current.mockReturnValue(false);
  await expect(f.run()).rejects.toThrow();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.update).not.toHaveBeenCalled();
});

function sharedHost() {
  return {
    ...host([before, { ...before, instanceId: personal }]),
    providerAccountVersions: { [account]: "work-revision", [personal]: "personal-revision" },
  };
}

it.each([
  ["missing", null],
  ["behind", { version: offer.currentVersion }],
  ["unable to start", { status: "error" as const }],
])("does not report success when a second shared account is %s", async (_name, change) => {
  const f = fixture(sharedHost());
  const others = f.item.instanceIds.filter((id) => id !== f.item.instanceId);
  expect(others).toHaveLength(1);
  const second = others.map((instanceId) => ({ ...f.active, instanceId }));

  f.update.mockResolvedValue({ providers: [f.active, ...second] });
  await f.run();

  f.update.mockResolvedValue({
    providers: [f.active, ...(change ? second.map((p) => ({ ...p, ...change })) : [])],
  });
  await expect(f.run()).rejects.toThrow("every account");
});

it("sends only the reviewed installation’s revisions even when provider order changes", async () => {
  const config = sharedHost();
  const f = fixture({
    ...config,
    providerAccountVersions: {
      ...config.providerAccountVersions,
      [ProviderInstanceId.make("other")]: "unrelated",
    },
  });
  f.read.mockResolvedValue({ ...config, providers: [...config.providers].reverse() });
  f.update.mockResolvedValue({ providers: [f.active, { ...f.active, instanceId: account }] });
  await f.run();
  expect(f.update).toHaveBeenCalledExactlyOnceWith({
    provider: codex,
    instanceId: personal,
    expected: {
      installationId: offer.installationId,
      latestVersion: offer.latestVersion,
      accountVersion: "personal-revision",
      accountVersions: { [account]: "work-revision", [personal]: "personal-revision" },
    },
  });
});

it("stops when a sibling account is replaced under the same ID after review", async () => {
  const config = sharedHost();
  const f = fixture(config);
  expect(f.item.instanceId).toBe(personal);
  f.read.mockResolvedValue({
    ...config,
    providerAccountVersions: { ...config.providerAccountVersions, [account]: "new" },
  });
  await expect(f.run()).rejects.toThrow(/Review updates again/u);
  expect(f.update).not.toHaveBeenCalled();
});

it("requires shared review support until dispatch and keeps single-account updates available", async () => {
  const config = sharedHost();
  const f = fixture(config);
  const environment = {
    ...config.environment,
    capabilities: { ...config.environment.capabilities, verifiedSharedProviderUpdates: false },
  };
  const old = { ...config, environment };
  expect(buildProviderUpdateItems([old])[0]).toMatchObject({
    canUpdate: false,
    accountCount: 2,
    reason: expect.stringContaining("Tabs server"),
  });
  f.read.mockResolvedValue(old);
  await expect(f.run()).rejects.toThrow(/Review updates again/u);
  expect(f.update).not.toHaveBeenCalled();

  const single = fixture({ ...host(), environment });
  await single.run();
  expect(single.update.mock.calls[0]![0].expected).not.toHaveProperty("accountVersions");
});

const live = host();
it.each([
  [
    "different machine",
    { ...live, environment: { ...live.environment, environmentId: otherHost } },
  ],
  ["older host", { ...live, environment: { ...live.environment, capabilities: {} } }],
  ["lost permission", { ...live, canManageProviders: false }],
  [
    "disabled checks",
    { ...live, settings: { ...live.settings, enableProviderUpdateChecks: false } },
  ],
  ["changed revision", { ...live, providerAccountVersions: { [account]: "new" } }],
  ["missing revision", { ...live, providerAccountVersions: {} }],
  ["different driver", host([{ ...before, driver: antigravity }])],
  ["removed account", host([])],
  ["duplicate account", host([before, before])],
  ["new shared account", host([before, { ...before, instanceId: personal }])],
  ["disabled provider", host([{ ...before, enabled: false }])],
  ["uninstalled provider", host([{ ...before, installed: false }])],
  ["unavailable provider", host([{ ...before, availability: "unavailable" }])],
  ["changed executable version", host([{ ...before, version: "1.0.0" }])],
  ["queued", host([{ ...before, updateState: state("queued") }])],
  ["running", host([{ ...before, updateState: state("running") }])],
  [
    "incompatible release",
    host([
      {
        ...before,
        compatibilityAdvisory: {
          status: "supported",
          latestVersionStatus: "broken",
          message: null,
          recommendedRange: null,
          recommendedVersion: null,
        },
      },
    ]),
  ],
  ...Object.entries({
    "new owner": { installationId: "replacement" },
    "different release": { latestVersion: "1.3.0" },
    "stale advisory": { currentVersion: "1.0.0" },
    "manual update": { canUpdate: false },
    "withdrawn offer": { status: "current" },
  } as const).map(
    ([name, change]) =>
      [name, host([{ ...before, versionAdvisory: { ...offer, ...change } }])] as const,
  ),
] as const)("stops before dispatch with %s", async (_, changed) => {
  const f = fixture();
  f.read.mockResolvedValue(changed as ServerConfig);
  await expect(f.run()).rejects.toThrow();
  expect(f.update).not.toHaveBeenCalled();
  expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it.each(["failed", "queued", "running", "idle", "unchanged"] as const)(
  "requires confirmation even when the response version is current but the update is %s",
  async (status) => {
    const f = fixture();
    f.update.mockResolvedValue({ providers: [{ ...f.active, updateState: state(status) }] });
    await expect(f.run()).rejects.toThrow(/^(?!.*private)/u);
    expect(f.update).toHaveBeenCalledOnce();
  },
);

it("rejects missing, ambiguous and mismatched confirmations, even when a sibling succeeded", async () => {
  const f = fixture();
  const { updateState: _ignored, ...missingState } = f.active;
  for (const providers of [
    [],
    [missingState],
    [f.active, f.active],
    [{ ...f.active, driver: antigravity }],
    [{ ...f.active, instanceId: personal }, before],
    [{ ...f.active, installed: false }],
    [{ ...f.active, version: null }],
    [{ ...f.active, version: "1.2.0-beta" }],
    [{ ...f.active, version: "1.2.1" }],
    [{ ...f.active, version: "agy_acp_server_1.2.0" }],
  ]) {
    f.update.mockResolvedValue({ providers });
    await expect(f.run()).rejects.toThrow(/confirm/u);
  }
});

it("does not send a late config read after a disconnect", async () => {
  const f = fixture();
  let complete: (data: ServerConfig) => void;
  f.read.mockReturnValue(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const pending = f.run();
  f.disconnect();
  await expect(pending).rejects.toThrow(/connection/u);
  complete!(f.config);
  await Promise.resolve();
  expect(f.update).not.toHaveBeenCalled();
  expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it("stops waiting for a dropped socket and never retries the update", async () => {
  const f = fixture();
  f.update.mockImplementation(() => {
    f.disconnect();
    return new Promise(() => {});
  });
  await expect(f.run()).rejects.toThrow(/connection/u);
  expect(f.update).toHaveBeenCalledOnce();
  expect(f.unsubscribe).toHaveBeenCalledOnce();
});

it.each(["read", "update"] as const)("rechecks the connection after %s", async (step) => {
  const f = fixture();
  if (step === "read")
    f.read.mockImplementation(async () => {
      f.current.mockReturnValue(false);
      return f.config;
    });
  else
    f.update.mockImplementation(async () => {
      f.current.mockReturnValue(false);
      return { providers: [f.active] };
    });
  await expect(f.run()).rejects.toThrow(/connection/u);
  expect(f.update).toHaveBeenCalledTimes(step === "read" ? 0 : 1);
});

it.each(["read", "update"] as const)(
  "never exposes a private %s error or retries it",
  async (step) => {
    const f = fixture();
    f[step].mockRejectedValue(new Error("private credential and installer output"));
    await expect(f.run()).rejects.toThrow(/^Could not (verify|confirm)/u);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.update).toHaveBeenCalledTimes(step === "read" ? 0 : 1);
  },
);
