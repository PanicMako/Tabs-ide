import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderId,
  SecretProviderKind,
  type ServerConfig,
} from "@tabs/contracts";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { remoteEnvironmentConfigsAtom } from "~/connection/environmentApiRegistry";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { serverConfigAtom } from "~/state/settings";
import { BitbucketTokenSettings } from "./BitbucketTokenSettings";

const updatePrimarySettingsMock =
  vi.fn<(patch: Record<string, unknown>) => Promise<Record<string, unknown>>>();
const updateRemoteSettingsMock =
  vi.fn<
    (environmentId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown>>
  >();
const connectedApis = new Map<
  string,
  {
    server: {
      getConfig: () => Promise<ServerConfig>;
      updateSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
  }
>();

vi.mock("~/nativeApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/nativeApi")>();
  return {
    ...actual,
    ensureNativeApi: () => ({
      server: {
        updateSettings: updatePrimarySettingsMock,
        getConfig: async () => appAtomRegistry.get(serverConfigAtom),
      },
    }),
  };
});

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => {
  const registry = await importOriginal<typeof import("~/connection/environmentApiRegistry")>();
  return {
    ...registry,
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
  overrides: Partial<ServerConfig["settings"]> = {},
): ServerConfig {
  return {
    cwd: "/repo",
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
    },
  } as unknown as ServerConfig;
}

let previousPrimary: ServerConfig | null = null;
let previousRemotes: ReadonlyMap<string, ServerConfig> = new Map();

describe("BitbucketTokenSettings", () => {
  beforeEach(() => {
    previousPrimary = appAtomRegistry.get(serverConfigAtom);
    previousRemotes = appAtomRegistry.get(remoteEnvironmentConfigsAtom);
    updatePrimarySettingsMock.mockReset();
    updateRemoteSettingsMock.mockReset();
    connectedApis.clear();
  });

  afterEach(() => {
    appAtomRegistry.set(serverConfigAtom, previousPrimary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, previousRemotes);
    connectedApis.clear();
  });

  it("edits, validates, and clears Atlassian account email independently of a saved API token", async () => {
    const opPrimaryId = SecretProviderId.make("op-primary");
    const primary = makeServerConfig("env-primary", "This Mac", {
      secretProviders: {
        [opPrimaryId]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Primary 1Password",
        },
      },
      bitbucket: {
        email: "saved@example.com",
        accessToken: "",
        apiToken: "[secret]",
      },
    });
    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map());

    updatePrimarySettingsMock.mockImplementation(async (patch) => {
      const bitbucketPatch = (patch.bitbucket ?? {}) as Partial<
        ServerConfig["settings"]["bitbucket"]
      >;
      const nextSettings: ServerConfig["settings"] = {
        ...primary.settings,
        bitbucket: {
          ...primary.settings.bitbucket,
          ...bitbucketPatch,
        },
      };
      appAtomRegistry.set(serverConfigAtom, { ...primary, settings: nextSettings });
      return nextSettings;
    });

    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const onPrimaryChanged = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <AppAtomRegistryProvider>
          <BitbucketTokenSettings onPrimaryChanged={onPrimaryChanged} />
        </AppAtomRegistryProvider>
      </QueryClientProvider>,
    );

    const emailInput = page.getByLabelText("Atlassian account email", { exact: true });
    await expect.element(emailInput).toHaveValue("saved@example.com");
    await expect.element(page.getByRole("button", { name: "Remove token" })).toBeVisible();

    const saveEmail = page
      .getByRole("form", { name: "Atlassian account email settings" })
      .getByRole("button", { name: "Save", exact: true });

    await emailInput.fill("not an email");
    await saveEmail.click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(/Atlassian account email/);
    expect(updatePrimarySettingsMock).not.toHaveBeenCalled();

    // Saves a valid trimmed email while keeping the saved API token intact.
    await emailInput.fill("next@example.com");
    await saveEmail.click();
    expect(updatePrimarySettingsMock).toHaveBeenCalledWith({
      bitbucket: { email: "next@example.com" },
    });
    expect(onPrimaryChanged).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["source-control-discovery", "env-primary"],
    });

    // Clears the saved email independently without removing the API token.
    await page.getByRole("button", { name: "Clear" }).click();
    expect(updatePrimarySettingsMock).toHaveBeenLastCalledWith({
      bitbucket: { email: "" },
    });
  });

  it("scopes settings updates, secret references, and disconnected handling to the owning remote environment", async () => {
    const opPrimaryId = SecretProviderId.make("op-primary");
    const opRemoteId = SecretProviderId.make("op-remote");

    const primary = makeServerConfig("env-primary", "This Mac", {
      secretProviders: {
        [opPrimaryId]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Primary 1Password",
        },
      },
      bitbucket: {
        email: "local@example.com",
        accessToken: "",
        apiToken: "",
      },
    });
    const remote = makeServerConfig("env-remote", "Build Server", {
      secretProviders: {
        [opRemoteId]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Remote 1Password",
        },
      },
      bitbucket: {
        email: "remote@example.com",
        accessToken: "",
        apiToken: "",
      },
    });
    const offlineRemote = makeServerConfig("env-offline", "Offline Server", {
      bitbucket: {
        email: "offline@example.com",
        accessToken: "",
        apiToken: "",
      },
    });

    appAtomRegistry.set(serverConfigAtom, primary);
    appAtomRegistry.set(
      remoteEnvironmentConfigsAtom,
      new Map([
        ["env-remote", remote],
        ["env-offline", offlineRemote],
      ]),
    );

    connectedApis.set("env-remote", {
      server: {
        getConfig: async () => remote,
        updateSettings: async (patch) => {
          updateRemoteSettingsMock("env-remote", patch);
          const bitbucketPatch = (patch.bitbucket ?? {}) as Partial<
            ServerConfig["settings"]["bitbucket"]
          >;
          return {
            ...remote.settings,
            bitbucket: {
              ...remote.settings.bitbucket,
              ...bitbucketPatch,
            },
          };
        },
      },
    });

    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const onPrimaryChanged = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <AppAtomRegistryProvider>
          <BitbucketTokenSettings onPrimaryChanged={onPrimaryChanged} />
        </AppAtomRegistryProvider>
      </QueryClientProvider>,
    );

    // Switch to the connected remote environment.
    await page.getByLabelText("Bitbucket environment").click();
    await page.getByRole("option", { name: "Build Server" }).click();

    await expect
      .element(page.getByLabelText("Atlassian account email", { exact: true }))
      .toHaveValue("remote@example.com");

    // Access token op:// reference must use the remote environment's secret provider id (`op-remote`).
    await page
      .getByLabelText("Bitbucket access token", { exact: true })
      .fill("op://Shared/Bitbucket/token");
    await page
      .getByRole("form", { name: "Bitbucket access token settings", exact: true })
      .getByRole("button", { name: "Save", exact: true })
      .click();

    expect(updateRemoteSettingsMock).toHaveBeenCalledWith("env-remote", {
      bitbucket: {
        accessToken:
          'tabs-secret-reference:{"provider":"op-remote","reference":"op://Shared/Bitbucket/token"}',
      },
    });
    expect(updatePrimarySettingsMock).not.toHaveBeenCalled();
    expect(onPrimaryChanged).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["source-control-discovery", "env-remote"],
    });
    expect(
      appAtomRegistry.get(remoteEnvironmentConfigsAtom).get("env-remote")?.settings.bitbucket
        .accessToken,
    ).toBe(
      'tabs-secret-reference:{"provider":"op-remote","reference":"op://Shared/Bitbucket/token"}',
    );

    // Switch to the disconnected remote environment and verify controls are disabled cleanly.
    await page.getByLabelText("Bitbucket environment").click();
    await page.getByRole("option", { name: "Offline Server" }).click();

    await expect.element(page.getByText(/This environment is disconnected/)).toBeVisible();
    await expect
      .element(page.getByLabelText("Atlassian account email", { exact: true }))
      .toBeDisabled();
    appAtomRegistry.set(remoteEnvironmentConfigsAtom, new Map([["env-remote", remote]]));
    await expect
      .element(page.getByRole("combobox", { name: "Bitbucket environment" }))
      .toHaveTextContent("Disconnected environment");
    await expect
      .element(page.getByLabelText("Atlassian account email", { exact: true }))
      .toBeDisabled();
    expect(updatePrimarySettingsMock).not.toHaveBeenCalled();
  });
});
