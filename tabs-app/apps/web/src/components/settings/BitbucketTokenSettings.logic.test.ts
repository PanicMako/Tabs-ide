import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderId,
  SecretProviderKind,
  type ServerConfig,
  type ServerSettings,
} from "@tabs/contracts";
import { describe, expect, it } from "vitest";

import {
  encodeBitbucketTokenForEnvironment,
  planBitbucketEmailSave,
  resolveBitbucketEnvironments,
  resolveSelectedBitbucketEnvironment,
} from "./BitbucketTokenSettings.logic";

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

describe("BitbucketTokenSettings.logic", () => {
  it("lists the primary environment first followed by connected remotes without duplicates", () => {
    const primary = makeServerConfig("env-local", "This Mac");
    const remote = makeServerConfig("env-remote", "Dev Server");
    const remotes = new Map<string, ServerConfig>([
      ["env-local", primary],
      ["env-remote", remote],
    ]);

    const options = resolveBitbucketEnvironments(primary, remotes);
    expect(options.map((entry) => [entry.environmentId, entry.isPrimary])).toEqual([
      ["env-local", true],
      ["env-remote", false],
    ]);
    expect(resolveSelectedBitbucketEnvironment(options, "env-remote")?.label).toBe("Dev Server");
    expect(resolveSelectedBitbucketEnvironment(options, "missing")).toBeNull();
  });

  it("encodes secret references strictly against the owning environment's secret providers", () => {
    const opProviderId = SecretProviderId.make("op-main");
    const providers: ServerSettings["secretProviders"] = {
      [opProviderId]: {
        kind: SecretProviderKind.make("one_password"),
        label: "1Password",
      },
    };

    expect(encodeBitbucketTokenForEnvironment("  op://Private/Bitbucket/token  ", providers)).toBe(
      'tabs-secret-reference:{"provider":"op-main","reference":"op://Private/Bitbucket/token"}',
    );
    expect(encodeBitbucketTokenForEnvironment("op://Private/Bitbucket/token", undefined)).toBe(
      "op://Private/Bitbucket/token",
    );
    expect(encodeBitbucketTokenForEnvironment("  raw-token  ", providers)).toBe("raw-token");
  });

  it("plans valid email saves and clears without modifying tokens, and rejects invalid emails", () => {
    expect(planBitbucketEmailSave("  dev@company.com  ", "")).toEqual({
      ok: true,
      normalized: "dev@company.com",
      changed: true,
      patch: { bitbucket: { email: "dev@company.com" } },
    });
    expect(planBitbucketEmailSave("dev@company.com", "dev@company.com")).toEqual({
      ok: true,
      normalized: "dev@company.com",
      changed: false,
      patch: { bitbucket: { email: "dev@company.com" } },
    });
    expect(planBitbucketEmailSave("", "dev@company.com")).toEqual({
      ok: true,
      normalized: "",
      changed: true,
      patch: { bitbucket: { email: "" } },
    });
    expect(planBitbucketEmailSave("bad email@company.com", "").ok).toBe(false);
  });
});
