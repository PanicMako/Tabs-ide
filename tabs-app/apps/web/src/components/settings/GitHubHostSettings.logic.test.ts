import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderId,
  SecretProviderKind,
  type GitHubAccount,
  type ServerConfig,
} from "@tabs/contracts";
import { parseStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { describe, expect, it, vi } from "vitest";

import {
  findPinnedGitHubAccount,
  groupGitHubHostAccounts,
  isValidGitHubHost,
  readGitHubHostSettings,
  resolveGitHubHosts,
  saveGitHubHostSettings,
} from "./GitHubHostSettings.logic";

const environmentId = EnvironmentId.make("remote-environment");
const providerId = SecretProviderId.make("remote-vault");

function makeConfig(overrides: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: { environmentId, label: "Remote", kind: "local-desktop", capabilities: {} },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      secretProviders: {
        [providerId]: { kind: SecretProviderKind.make("one_password"), label: "Remote vault" },
      },
      ...overrides,
    },
  } as unknown as ServerConfig;
}

describe("GitHubHostSettings.logic", () => {
  it("normalizes and validates GitHub hostnames", () => {
    expect(isValidGitHubHost("github.com")).toBe(true);
    expect(isValidGitHubHost("  GHE.Acme.Test ")).toBe(true);
    expect(isValidGitHubHost("  GHE.Acme.Test:8443 ")).toBe(false);
    expect(isValidGitHubHost("https://ghe.example.com/org")).toBe(false);
    expect(isValidGitHubHost("not a host")).toBe(false);
    expect(isValidGitHubHost("   ")).toBe(false);
  });

  it("reads configured hosts and defaults when an older environment omits them", () => {
    const settings = { ...DEFAULT_SERVER_SETTINGS };
    expect(readGitHubHostSettings(settings)).toEqual({ hosts: {}, tokens: {} });
    expect(
      readGitHubHostSettings(
        makeConfig({
          sourceControlHosts: {
            ...settings.sourceControlHosts,
            github: { hosts: { "github.com": { enabled: false } }, tokens: {} },
          },
        }).settings,
      ),
    ).toEqual({ hosts: { "github.com": { enabled: false } }, tokens: {} });
  });

  it("groups exposed GitHub CLI accounts by normalized host and matches pinned authLogin/login", () => {
    const accounts: GitHubAccount[] = [
      { host: "GitHub.com", login: "personal", active: true, scopes: [] },
      {
        host: "github.com",
        login: "renamed-work",
        authLogin: "work-stored",
        active: false,
        scopes: [],
      },
      { host: "GHE.Example.com", login: "enterprise", active: false, scopes: [] },
    ];
    const groups = groupGitHubHostAccounts(accounts);
    expect(groups.get("github.com")).toEqual({
      host: "github.com",
      activeAccount: "personal",
      accounts: [
        { key: "personal", login: "personal", active: true },
        { key: "work-stored", login: "renamed-work", active: false },
      ],
    });
    expect(findPinnedGitHubAccount(groups.get("github.com"), "work-stored")).toEqual({
      key: "work-stored",
      login: "renamed-work",
      active: false,
    });
    expect(findPinnedGitHubAccount(groups.get("github.com"), "renamed-work")).toEqual({
      key: "work-stored",
      login: "renamed-work",
      active: false,
    });
    expect(findPinnedGitHubAccount(groups.get("github.com"), "gone")).toBeNull();

    expect(
      resolveGitHubHosts({
        hosts: { "pinned.example.com": { enabled: false } },
        tokens: { "token.example.com": "••••••" },
        accounts,
      }),
    ).toEqual(["github.com", "ghe.example.com", "pinned.example.com", "token.example.com"]);
  });

  it("verifies owner, encodes secret references against owner, and keeps other hosts when saving", async () => {
    const ownerConfig = makeConfig({
      sourceControlHosts: {
        github: {
          hosts: { "github.com": { enabled: true, account: "work" } },
          tokens: { "github.com": "••••••" },
        },
        "tanstack-source": {
          tokens: { "source.tanstack.com": "••••••" },
        },
      },
    });
    const api = {
      getConfig: vi.fn(async () => ownerConfig),
      updateSettings: vi.fn(
        async (_patch: unknown) =>
          ({
            ...ownerConfig.settings,
            sourceControlHosts: {
              github: {
                hosts: { "github.com": { enabled: true, account: "work" } },
                tokens: {
                  "github.com": "••••••",
                  "ghe.example.com":
                    'tabs-secret-reference:{"provider":"remote-vault","reference":"op://Enterprise/GitHub/token"}',
                },
              },
              "tanstack-source": {
                tokens: { "source.tanstack.com": "••••••" },
              },
            },
          }) as unknown as ServerConfig["settings"],
      ),
    };

    const result = await saveGitHubHostSettings({
      api,
      environmentId,
      isCurrentConnection: () => true,
      change: {
        kind: "token",
        host: " GHE.Example.COM ",
        draft: "  op://Enterprise/GitHub/token  ",
      },
    });

    expect(result.ok).toBe(true);
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
    const patch = api.updateSettings.mock.calls[0]?.[0] as {
      sourceControlHosts: { github: { tokens: Record<string, string> } };
    };
    expect(patch.sourceControlHosts.github.tokens["github.com"]).toBeUndefined();
    expect(parseStoredReference(patch.sourceControlHosts.github.tokens["ghe.example.com"])).toEqual(
      {
        provider: providerId,
        reference: "op://Enterprise/GitHub/token",
      },
    );
  });

  it("rejects mismatched owner, disconnected connection, invalid host, and missing secret provider", async () => {
    const wrongOwner = makeConfig();
    const wrongApi = {
      getConfig: vi.fn(async () => ({
        ...wrongOwner,
        environment: { ...wrongOwner.environment, environmentId: EnvironmentId.make("other") },
      })),
      updateSettings: vi.fn(async () => wrongOwner.settings),
    };
    await expect(
      saveGitHubHostSettings({
        api: wrongApi,
        environmentId,
        isCurrentConnection: () => true,
        change: { kind: "host", host: "github.com", enabled: false },
      }),
    ).resolves.toEqual({ ok: false, reason: "connection-changed" });
    expect(wrongApi.updateSettings).not.toHaveBeenCalled();

    const noProvider = makeConfig({ secretProviders: {} });
    const noProviderApi = {
      getConfig: vi.fn(async () => noProvider),
      updateSettings: vi.fn(async () => noProvider.settings),
    };
    await expect(
      saveGitHubHostSettings({
        api: noProviderApi,
        environmentId,
        isCurrentConnection: () => true,
        change: { kind: "token", host: "github.com", draft: "op://Vault/GitHub/token" },
      }),
    ).resolves.toEqual({ ok: false, reason: "missing-secret-provider" });
    expect(noProviderApi.updateSettings).not.toHaveBeenCalled();

    await expect(
      saveGitHubHostSettings({
        api: noProviderApi,
        environmentId,
        isCurrentConnection: () => false,
        change: { kind: "host", host: "github.com", enabled: false },
      }),
    ).resolves.toEqual({ ok: false, reason: "connection-changed" });
    expect(noProviderApi.updateSettings).not.toHaveBeenCalled();

    noProviderApi.getConfig.mockClear();
    await expect(
      saveGitHubHostSettings({
        api: noProviderApi,
        environmentId,
        isCurrentConnection: () => true,
        change: { kind: "token", host: "https://github.com/org", draft: "ghp_123" },
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid-host" });
    expect(noProviderApi.getConfig).not.toHaveBeenCalled();
  });
});
