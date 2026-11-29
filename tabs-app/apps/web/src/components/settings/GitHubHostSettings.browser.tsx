import "~/index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderId,
  SecretProviderKind,
  type GitEnvironmentResult,
  type NativeApi,
  type ServerConfig,
} from "@tabs/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@tabs/contracts/settings";
import { applyServerSettingsPatch } from "@tabs/shared/serverSettings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { I18nProvider } from "~/i18n/I18nProvider";
import {
  applyLanguageSetting,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "~/i18n/runtime";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { clientSettingsAtom, serverConfigAtom } from "~/state/settings";

import { GitHubHostSettings } from "./GitHubHostSettings";
import { SourceControlSettingsPanel } from "./SourceControlSettings";

const {
  updatePrimarySettingsMock,
  updateRemoteSettingsMock,
  gitEnvironmentMock,
  gitHubSwitchAccountMock,
  gitHubLogoutMock,
  discoverSourceControlMock,
  connectedApis,
} = vi.hoisted(() => ({
  updatePrimarySettingsMock:
    vi.fn<(patch: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
  updateRemoteSettingsMock:
    vi.fn<
      (environmentId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown>>
    >(),
  gitEnvironmentMock:
    vi.fn<(environmentId: string, input: { cwd: string }) => Promise<GitEnvironmentResult>>(),
  gitHubSwitchAccountMock: vi.fn(),
  gitHubLogoutMock: vi.fn(),
  discoverSourceControlMock: vi.fn(),
  connectedApis: new Map<
    string,
    {
      server: {
        getConfig: () => Promise<ServerConfig>;
        updateSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
      };
      git: {
        environment: (input: { cwd: string }) => Promise<GitEnvironmentResult>;
        gitHubSwitchAccount: ReturnType<typeof vi.fn>;
        gitHubLogout: ReturnType<typeof vi.fn>;
      };
      pullRequests: {
        invalidate: () => Promise<void>;
      };
    }
  >(),
}));

vi.mock("~/nativeApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/nativeApi")>();
  const primaryApi = {
    server: {
      getConfig: async () => appAtomRegistry.get(serverConfigAtom),
      updateSettings: updatePrimarySettingsMock,
      discoverSourceControl: discoverSourceControlMock,
    },
    git: {
      environment: (input: { cwd: string }) => gitEnvironmentMock("env-primary", input),
      gitHubSwitchAccount: gitHubSwitchAccountMock,
      gitHubLogout: gitHubLogoutMock,
    },
    pullRequests: {
      invalidate: vi.fn().mockResolvedValue(undefined),
    },
  };
  return { ...actual, ensureNativeApi: () => primaryApi };
});

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const registry = await importOriginal<typeof import("~/connection/environmentApiRegistry")>();
  return {
    ...registry,
    environmentApi: async (environmentId?: string) => {
      if (!environmentId || environmentId === "env-primary") {
        return {
          server: {
            getConfig: async () => appAtomRegistry.get(serverConfigAtom),
            updateSettings: updatePrimarySettingsMock,
            discoverSourceControl: discoverSourceControlMock,
          },
          git: {
            environment: (input: { cwd: string }) => gitEnvironmentMock("env-primary", input),
            gitHubSwitchAccount: gitHubSwitchAccountMock,
            gitHubLogout: gitHubLogoutMock,
          },
          pullRequests: {
            invalidate: vi.fn().mockResolvedValue(undefined),
          },
        } as unknown as NativeApi;
      }
      const api = connectedApis.get(environmentId);
      if (!api) throw new Error(`Disconnected: ${environmentId}`);
      return api as unknown as NativeApi;
    },
    connectedEnvironmentApi: (environmentId: string) => connectedApis.get(environmentId) ?? null,
    applyRemoteSettingsFields: (
      environmentId: string,
      expected: ServerConfig["settings"],
      fields: Partial<ServerConfig["settings"]>,
    ) => {
      appAtomRegistry.update(registry.remoteEnvironmentConfigsAtom, (current) => {
        const existing = current.get(environmentId);
        if (!existing || existing.settings !== expected) return current;
        const next = new Map(current);
        next.set(environmentId, {
          ...existing,
          settings: { ...existing.settings, ...fields },
        });
        return next;
      });
    },
  };
});

function makeServerConfig(
  environmentId: string,
  label: string,
  overrides: Record<string, unknown> = {},
): ServerConfig {
  const hostOverrides = overrides.sourceControlHosts as
    | { github?: Partial<ServerConfig["settings"]["sourceControlHosts"]["github"]> }
    | undefined;
  return {
    cwd: `/repo/${environmentId}`,
    keybindingsConfigPath: "/repo/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    agentSettings: { providers: {} },
    auth: {
      policy: "desktop-managed-local",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    environment: {
      environmentId: EnvironmentId.make(environmentId),
      label,
      kind: "local-desktop",
      capabilities: {},
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      ...overrides,
      sourceControlHosts: {
        ...DEFAULT_SERVER_SETTINGS.sourceControlHosts,
        github: {
          ...DEFAULT_SERVER_SETTINGS.sourceControlHosts.github,
          ...hostOverrides?.github,
        },
      },
    },
  } as unknown as ServerConfig;
}

function makeGitEnv(accounts: GitEnvironmentResult["gitHub"]["accounts"]): GitEnvironmentResult {
  return {
    git: { installed: true, version: "2.48.0" },
    gitHub: {
      cliInstalled: true,
      version: "2.65.0",
      authenticated: accounts.length > 0,
      accounts,
      activeLogin: accounts.find((entry) => entry.active)?.login ?? null,
    },
  };
}

let previousPrimary: ServerConfig | null = null;
let previousRemotes: ReadonlyMap<string, ServerConfig> = new Map();

describe("GitHubHostSettings", () => {
  beforeEach(() => {
    previousPrimary = appAtomRegistry.get(serverConfigAtom);
    previousRemotes = appAtomRegistry.get(remoteEnvironmentConfigsAtom);
    updatePrimarySettingsMock.mockReset();
    updateRemoteSettingsMock.mockReset();
    gitEnvironmentMock.mockReset();
    gitHubSwitchAccountMock.mockReset();
    gitHubLogoutMock.mockReset();
    discoverSourceControlMock.mockReset();
    connectedApis.clear();
    resetI18nForTesting();
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
  });

  afterEach(() => {
    appAtomRegistry.set(serverConfigAtom, previousPrimary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, previousRemotes);
    connectedApis.clear();
    resetI18nForTesting();
    appAtomRegistry.set(clientSettingsAtom, DEFAULT_CLIENT_SETTINGS);
  });

  it("manages per-host enabled switch, token save/removal, and nonmutating gh account pin", async () => {
    let primary = makeServerConfig("env-primary", "This Mac", {
      sourceControlHosts: {
        github: {
          hosts: {},
          tokens: {},
        },
      },
    });
    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());

    gitEnvironmentMock.mockResolvedValue(
      makeGitEnv([
        { host: "github.com", login: "personal", active: true, scopes: ["repo"] },
        {
          host: "github.com",
          login: "work-display",
          authLogin: "work-auth",
          active: false,
          scopes: ["repo"],
        },
        { host: "ghe.example.com", login: "corp", active: true, scopes: ["repo"] },
      ]),
    );

    updatePrimarySettingsMock.mockImplementation(async (patch) => {
      const nextSettings = applyServerSettingsPatch(primary.settings, patch);
      primary = { ...primary, settings: nextSettings };
      appAtomRegistry.set(serverConfigAtom, primary);
      return nextSettings;
    });

    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const onPrimaryChanged = vi.fn();

    const view = await render(
      <QueryClientProvider client={queryClient}>
        <AppAtomRegistryProvider>
          <GitHubHostSettings onPrimaryChanged={onPrimaryChanged} />
        </AppAtomRegistryProvider>
      </QueryClientProvider>,
    );

    try {
      // Token and account controls live behind a per-host disclosure.
      const summaries = page.getByRole("button", { name: "Token and account" });
      await summaries.nth(1).click();
      await summaries.nth(0).click();
      // Pinning a gh account for github.com writes settings only and does not mutate global gh state.
      await expect
        .element(page.getByRole("combobox", { name: "GitHub CLI account for github.com" }))
        .toBeVisible();
      await page.getByRole("combobox", { name: "GitHub CLI account for github.com" }).click();
      await page.getByRole("option", { name: "work-display" }).click();

      await vi.waitFor(() => {
        expect(updatePrimarySettingsMock).toHaveBeenCalledWith({
          sourceControlHosts: {
            github: {
              hosts: {
                "github.com": { account: "work-auth" },
              },
            },
          },
        });
      });
      expect(gitHubSwitchAccountMock).not.toHaveBeenCalled();
      expect(gitHubLogoutMock).not.toHaveBeenCalled();
      expect(onPrimaryChanged).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["source-control-discovery", null],
      });

      // Toggling per-host enabled switch off preserves the pinned account.
      await page.getByRole("switch", { name: "Use GitHub on github.com" }).click();
      await vi.waitFor(() => {
        expect(updatePrimarySettingsMock).toHaveBeenLastCalledWith({
          sourceControlHosts: {
            github: {
              hosts: {
                "github.com": { enabled: false },
              },
            },
          },
        });
      });
      await expect
        .element(page.getByRole("combobox", { name: "GitHub CLI account for github.com" }))
        .toBeDisabled();

      // Re-enabling github.com preserves the pinned account.
      await page.getByRole("switch", { name: "Use GitHub on github.com" }).click();
      await vi.waitFor(() => {
        expect(updatePrimarySettingsMock).toHaveBeenLastCalledWith({
          sourceControlHosts: {
            github: {
              hosts: {
                "github.com": { enabled: true },
              },
            },
          },
        });
      });

      // Saving and removing a token for ghe.example.com.
      await page
        .getByLabelText("GitHub access token for ghe.example.com", { exact: true })
        .fill("ghp_corp_123");
      await page
        .getByRole("form", { name: "GitHub access token settings for ghe.example.com" })
        .getByRole("button", { name: "Save", exact: true })
        .click();

      await vi.waitFor(() => {
        expect(updatePrimarySettingsMock).toHaveBeenLastCalledWith({
          sourceControlHosts: {
            github: {
              tokens: {
                "ghe.example.com": "ghp_corp_123",
              },
            },
          },
        });
      });

      await expect
        .element(page.getByRole("button", { name: "Remove token for ghe.example.com" }))
        .toBeVisible();
      await page.getByRole("button", { name: "Remove token for ghe.example.com" }).click();
      await vi.waitFor(() => {
        expect(updatePrimarySettingsMock).toHaveBeenLastCalledWith({
          sourceControlHosts: {
            github: {
              tokens: {
                "ghe.example.com": null,
              },
            },
          },
        });
      });
    } finally {
      await view.unmount();
      queryClient.clear();
    }
  });

  it("scopes secret references, custom hosts, and disconnected state to the owning remote environment", async () => {
    const opPrimaryId = SecretProviderId.make("op-primary");
    const opRemoteId = SecretProviderId.make("op-remote");

    const primary = makeServerConfig("env-primary", "This Mac", {
      secretProviders: {
        [opPrimaryId]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Primary 1Password",
        },
      },
      sourceControlHosts: {
        github: {
          tokens: {
            "github.com":
              'tabs-secret-reference:{"provider":"op-primary","reference":"op://Personal/GitHub/token"}',
          },
        },
      },
    });
    let remote = makeServerConfig("env-remote", "Build Server", {
      secretProviders: {
        [opRemoteId]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Remote 1Password",
        },
      },
      sourceControlHosts: {
        github: {
          hosts: {
            "github.com": { enabled: true, account: "stale-user" },
          },
        },
      },
    });
    const offline = makeServerConfig("env-offline", "Offline Server");

    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(
      remoteEnvironmentConfigsAtom,
      new Map([
        ["env-remote", remote],
        ["env-offline", offline],
      ]),
    );

    gitEnvironmentMock.mockImplementation(async (envId) =>
      envId === "env-remote"
        ? makeGitEnv([{ host: "github.com", login: "remote-active", active: true, scopes: [] }])
        : makeGitEnv([]),
    );

    connectedApis.set("env-remote", {
      server: {
        getConfig: async () => remote,
        updateSettings: async (patch) => {
          updateRemoteSettingsMock("env-remote", patch);
          const nextSettings = applyServerSettingsPatch(remote.settings, patch);
          remote = { ...remote, settings: nextSettings };
          return nextSettings;
        },
      },
      git: {
        environment: (input) => gitEnvironmentMock("env-remote", input),
        gitHubSwitchAccount: gitHubSwitchAccountMock,
        gitHubLogout: gitHubLogoutMock,
      },
      pullRequests: { invalidate: vi.fn().mockResolvedValue(undefined) },
    });

    const queryClient = new QueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <AppAtomRegistryProvider>
          <GitHubHostSettings />
        </AppAtomRegistryProvider>
      </QueryClientProvider>,
    );

    try {
      await expect
        .element(page.getByText(/op:\/\/Personal\/GitHub\/token/))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Remove token for github.com" }))
        .toBeVisible();

      // Switch to connected remote environment.
      await page.getByLabelText("GitHub host environment").click();
      await page.getByRole("option", { name: "Build Server" }).click();

      // Stale pin notice appears and can be cleared non-mutatingly.
      await expect
        .element(page.getByText(/Pinned account stale-user is no longer signed in/))
        .toBeVisible();
      await page.getByRole("button", { name: "Use active login" }).click();
      await vi.waitFor(() => {
        expect(updateRemoteSettingsMock).toHaveBeenCalledWith("env-remote", {
          sourceControlHosts: {
            github: {
              hosts: { "github.com": { account: null } },
            },
          },
        });
      });

      // Adding an invalid custom host shows validation error without calling server.
      await page.getByLabelText("GitHub host", { exact: true }).fill("https://bad.example/path");
      await page.getByLabelText("GitHub host access token", { exact: true }).fill("ghp_test");
      await page
        .getByRole("form", { name: "Add GitHub host" })
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect
        .element(page.getByRole("alert"))
        .toHaveTextContent(/Enter a valid GitHub hostname/);

      // Saving an op:// reference for a custom GHE host uses the remote's `op-remote` provider.
      await page.getByLabelText("GitHub host", { exact: true }).fill(" GHE.Acme.Test ");
      await page
        .getByLabelText("GitHub host access token", { exact: true })
        .fill("op://Team/GHE/token");
      await page
        .getByRole("form", { name: "Add GitHub host" })
        .getByRole("button", { name: "Save", exact: true })
        .click();

      await vi.waitFor(() => {
        expect(updateRemoteSettingsMock).toHaveBeenLastCalledWith("env-remote", {
          sourceControlHosts: {
            github: {
              tokens: {
                "ghe.acme.test":
                  'tabs-secret-reference:{"provider":"op-remote","reference":"op://Team/GHE/token"}',
              },
            },
          },
        });
      });
      expect(updatePrimarySettingsMock).not.toHaveBeenCalled();

      // Switch to offline remote and verify disconnected notice.
      await page.getByLabelText("GitHub host environment").click();
      await page.getByRole("option", { name: "Offline Server" }).click();
      await expect
        .element(page.getByText("The selected environment is disconnected."))
        .toBeVisible();
    } finally {
      await view.unmount();
      queryClient.clear();
    }
  });

  it("renders alongside global GitHub CLI account controls in SourceControlSettings and respects f650717fd localization", async () => {
    appAtomRegistry.set(clientSettingsAtom, { ...DEFAULT_CLIENT_SETTINGS, language: "es" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();

    const primary = makeServerConfig("env-primary", "Este Mac");
    const remote = makeServerConfig("env-remote", "Servidor");
    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map([["env-remote", remote]]));

    discoverSourceControlMock.mockResolvedValue({
      versionControlSystems: [
        {
          kind: "git",
          implemented: true,
          label: "Git",
          executable: "git",
          status: "available",
          version: { _tag: "Some", value: "2.48.0" },
          installHint: "",
          detail: { _tag: "None" },
        },
      ],
      sourceControlProviders: [
        {
          kind: "github",
          label: "GitHub",
          executable: "gh",
          status: "available",
          version: { _tag: "Some", value: "2.65.0" },
          installHint: "",
          detail: { _tag: "None" },
          auth: {
            status: "authenticated",
            account: { _tag: "Some", value: "octocat" },
            host: { _tag: "Some", value: "github.com" },
            detail: { _tag: "None" },
          },
        },
      ],
    });

    gitEnvironmentMock.mockResolvedValue(
      makeGitEnv([
        { host: "github.com", login: "octocat", active: true, scopes: [] },
        { host: "github.com", login: "alt", active: false, scopes: [] },
      ]),
    );

    const queryClient = new QueryClient();
    const view = await render(
      <I18nProvider>
        <QueryClientProvider client={queryClient}>
          <AppAtomRegistryProvider>
            <SourceControlSettingsPanel startProviderAction={vi.fn()} providerActionBusy={false} />
          </AppAtomRegistryProvider>
        </QueryClientProvider>
      </I18nProvider>,
    );

    try {
      // Global GitHub CLI switch/sign-out controls remain accessible (localized in Spanish from f650717fd).
      await expect.element(page.getByRole("heading", { name: "Cuentas de GitHub" })).toBeVisible();
      await expect.element(page.getByRole("button", { name: "Activar" })).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: /Account actions for/ }).first())
        .toBeVisible();

      // Dedicated GitHub hosts section is also rendered and uses translated shared keys ("Entorno", "Guardar").
      await expect.element(page.getByRole("heading", { name: "GitHub hosts" })).toBeVisible();
      await expect
        .element(page.getByRole("combobox", { name: "GitHub host environment" }))
        .toBeVisible();
      await expect.element(page.getByRole("button", { name: "Guardar" }).first()).toBeVisible();
    } finally {
      await view.unmount();
      queryClient.clear();
    }
  });
});
