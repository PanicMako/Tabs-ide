import { EnvironmentId, type ServerConfig, type ServerProvider } from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { checkProviderUpdates } from "./providerUpdateCheck";

function host(id = "home", checks = true, supported = true, manage = true) {
  return {
    environment: {
      environmentId: EnvironmentId.make(id),
      capabilities: { providerUpdateChecks: supported },
    },
    canManageProviders: manage,
    settings: { enableProviderUpdateChecks: checks },
  } as unknown as ServerConfig;
}

function setup() {
  const config = host();
  const refreshProviders = vi.fn(async () => ({ providers: [] as ServerProvider[] }));
  const unsubscribe = vi.fn();
  let disconnect = () => {};
  const binding = {
    id: config.environment.environmentId,
    current: vi.fn(() => true),
    read: vi.fn(async () => config),
    onDisconnect: (listener: () => void) => {
      disconnect = listener;
      return unsubscribe;
    },
    server: () => ({ refreshProviders }),
  };
  return {
    binding,
    refreshProviders,
    config,
    bind: vi.fn(() => binding),
    unsubscribe,
    close: () => disconnect(),
  };
}

it.each([
  [host("home", false), "disabled"],
  [host("home", true, false), "unsupported"],
  [host("home", true, true, false), "read-only"],
] as const)(
  "never probes a blocked machine, including a changed live setting (%s)",
  async (config, result) => {
    const test = setup();
    expect(await checkProviderUpdates(config, test.bind)).toBe(result);
    expect(test.bind).not.toHaveBeenCalled();
    test.binding.read.mockResolvedValue(config);
    expect(await checkProviderUpdates(test.config, test.bind)).toBe(result);
    expect(test.refreshProviders).not.toHaveBeenCalled();
    expect(test.unsubscribe).toHaveBeenCalledOnce();
  },
);

it("requires the same machine and socket on both sides of the config read and release lookup", async () => {
  const test = setup();
  const run = () => checkProviderUpdates(test.config, test.bind);
  expect(await checkProviderUpdates(test.config, () => null)).toBe("disconnected");
  expect(await checkProviderUpdates(host("office"), test.bind)).toBe("disconnected");
  expect(test.binding.read).not.toHaveBeenCalled();
  test.binding.read.mockResolvedValueOnce(host("office"));
  expect(await run()).toBe("disconnected");
  test.binding.current.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect(await run()).toBe("disconnected");
  expect(test.refreshProviders).not.toHaveBeenCalled();
  test.refreshProviders.mockImplementationOnce(async () => {
    test.binding.current.mockReturnValue(false);
    return { providers: [] };
  });
  expect(await run()).toBe("disconnected");
  expect(test.refreshProviders.mock.calls).toEqual([[{ checkForUpdates: true }]]);
});

it("releases a disconnected machine immediately without forwarding a late read to a new socket", async () => {
  const test = setup();
  let finish!: (config: ServerConfig) => void;
  test.binding.read.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const pending = checkProviderUpdates(test.config, test.bind);
  test.close();
  expect(await pending).toBe("disconnected");
  expect(test.unsubscribe).toHaveBeenCalledOnce();
  finish(test.config);
  await Promise.resolve();
  expect(test.refreshProviders).not.toHaveBeenCalled();
});

it("keeps private RPC details out of the result and allows retry after a failure", async () => {
  const test = setup();
  const run = () => checkProviderUpdates(test.config, test.bind);
  test.binding.read.mockRejectedValueOnce(new Error("private machine path"));
  expect(await run()).toBe("failed");
  test.refreshProviders.mockRejectedValueOnce(new Error("package manager credential"));
  expect(await run()).toBe("failed");
  expect(await run()).toBe("empty");
  expect(test.unsubscribe).toHaveBeenCalledTimes(3);
});

it("distinguishes current, unknown and available versions while ignoring inactive installations", async () => {
  const test = setup();
  const provider = (status?: string, enabled = true, installed = true) =>
    ({ enabled, installed, versionAdvisory: status ? { status } : undefined }) as ServerProvider;
  const run = (...providers: ServerProvider[]) => {
    test.refreshProviders.mockResolvedValueOnce({ providers });
    return checkProviderUpdates(test.config, test.bind);
  };
  expect(
    await run(
      provider("current"),
      provider("behind_latest", false),
      provider("behind_latest", true, false),
    ),
  ).toBe("checked");
  expect(await run(provider("current"), provider())).toBe("unknown");
  expect(await run(provider("unknown"))).toBe("unknown");
  expect(await run(provider("unknown"), provider("behind_latest"))).toBe("available");
});
