// Includes cases adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerConfig,
} from "@tabs/contracts";
import { expect, it } from "vitest";
import { searchSettings } from "./settingsSearch";
import { makeTestServerProvider } from "../../test/serverProviderFixture";
import {
  codexSignInRequest,
  existingCodexConfiguration,
  managedCodexProvider,
  matchingInstall,
} from "./codexSetup.logic";

const instanceId = ProviderInstanceId.make("codex_work");
const instance = {
  driver: "codex",
  displayName: "Office",
  accentColor: "#8465d6",
  environment: [{ name: "KEY", sensitive: true, valueRedacted: true, value: "" }],
  config: { setupMode: "managed", homePath: "/shared", launchArgs: "--test" },
};
function config(
  id = instanceId,
  instances: Record<string, unknown> = { [id]: instance },
  locked: string[] = [],
) {
  return {
    providers: [
      makeTestServerProvider({
        instanceId: id,
        driver: "codex",
        setup: { canAuthenticate: true, canInstall: true },
      }),
    ],
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        codex: { ...DEFAULT_SERVER_SETTINGS.providers.codex, setupMode: "managed" },
      },
      providerInstances: instances,
    },
    managedPolicy: { limits: { providers: { lockedInstanceFields: { codex: locked } } } },
  } as unknown as ServerConfig;
}

it("keeps account metadata and separates the CLI login on a converted secondary account", () => {
  expect(existingCodexConfiguration(config(), instanceId)).toEqual({
    kind: "instance",
    instance: {
      ...instance,
      config: {
        ...instance.config,
        setupMode: "existing",
        shadowHomePath: "~/.codex-tabs/codex_work",
      },
    },
  });
  const custom = { ...instance, config: { ...instance.config, shadowHomePath: "/office" } };
  expect(
    existingCodexConfiguration(config(instanceId, { [instanceId]: custom }), instanceId),
  ).toMatchObject({
    instance: { config: { shadowHomePath: "/office" } },
  });
  const collision = { ...custom, config: { shadowHomePath: "~/.codex-tabs/codex_work/" } };
  expect(
    existingCodexConfiguration(
      config(instanceId, { [instanceId]: instance, other: collision }),
      instanceId,
    ),
  ).toBeUndefined();
});

it("keeps the legacy default separate from an explicit instance and honors policy", () => {
  const id = ProviderInstanceId.make("codex");
  expect(existingCodexConfiguration(config(id, {}), id)).toEqual({ kind: "default" });
  expect(existingCodexConfiguration(config(id), id)).toMatchObject({
    kind: "instance",
    instance: { displayName: "Office" },
  });
  expect(
    managedCodexProvider(config(id, { codex: { driver: "codex", config: {} } }), id),
  ).toBeUndefined();
  expect(managedCodexProvider(config(instanceId, {}), instanceId)).toBeUndefined();
  expect(
    managedCodexProvider(
      config(instanceId, { [instanceId]: { ...instance, enabled: false } }),
      instanceId,
    ),
  ).toBeUndefined();
  for (const lock of ["config.setupMode", "config.shadowHomePath"])
    expect(
      existingCodexConfiguration(config(instanceId, undefined, [lock]), instanceId),
    ).toBeUndefined();
});

it("only tracks the installation we started, including immediate reuse of a local executable", () => {
  const install = (phase: ProviderInstallState["phase"], operationId: string | null = "op") =>
    ({ driver: "codex", phase, operationId, installedVersion: "1.0" }) as ProviderInstallState;
  const started = install("downloading");
  for (const phase of ["succeeded", "failed", "cancelled"] as const) {
    const result = install(phase);
    expect(matchingInstall(started, result)).toBe(result);
    expect(matchingInstall(started, install(phase, "old"))).toBe(started);
    expect(matchingInstall(started, null)).toBe(started);
  }
  const reused = install("succeeded", null);
  expect(matchingInstall(reused, started)).toBe(reused);
  expect(matchingInstall(install("verifying", null), reused)?.phase).toBe("verifying");
});

it("only returns a verified browser request for the initiating flow", () => {
  const redirectUri = "http://127.0.0.1:53123/auth/callback";
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    state: "a".repeat(32),
    redirect_uri: redirectUri,
    client_id: "dynamic_agent_client",
    code_challenge_method: "S256",
    code_challenge: "b".repeat(43),
    response_type: "code",
  }).toString();
  const interaction = { type: "browser" as const, id: "i", url: url.href, requiresConsent: false };
  const state: ProviderAuthState = {
    instanceId,
    flowId: "one",
    phase: "waiting",
    message: null,
    expiresAt: null,
    authorizationUrl: "https://example.invalid",
    interaction,
  };
  expect(codexSignInRequest(state, "one")?.redirectUri).toBe(redirectUri);
  expect(
    codexSignInRequest({ ...state, interaction: null, authorizationUrl: url.href }, "one")
      ?.authorizationUrl,
  ).toBe(url.href);
  expect(codexSignInRequest({ ...state, interaction: null }, "one")).toBeUndefined();
  expect(
    codexSignInRequest({ ...state, interaction: { ...interaction, requiresConsent: true } }, "one"),
  ).toBeUndefined();
  expect(
    codexSignInRequest({ ...state, interaction: { ...interaction, callbackKind: "code" } }, "one"),
  ).toBeUndefined();
  expect(codexSignInRequest({ ...state, phase: "starting" }, "one")).toBeUndefined();
  expect(codexSignInRequest({ ...state, flowId: null }, null)).toBeUndefined();
  expect(codexSignInRequest(state, "two")).toBeUndefined();
});

it("takes ChatGPT account searches to the section with the sign-in controls", () => {
  expect(searchSettings("ChatGPT account", (label) => label, true)[0]?.entry).toMatchObject({
    id: "provider-accounts",
    section: "providers",
  });
});
