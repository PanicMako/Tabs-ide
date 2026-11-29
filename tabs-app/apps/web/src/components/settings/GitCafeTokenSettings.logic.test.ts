import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  SecretProviderId,
  SecretProviderKind,
  type ServerConfig,
} from "@tabs/contracts";
import { parseStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { describe, expect, it, vi } from "vitest";

import { saveGitCafeToken } from "./GitCafeTokenSettings.logic";

const environmentId = EnvironmentId.make("remote-environment");
const providerId = SecretProviderId.make("remote-vault");
const config = {
  environment: { environmentId },
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    secretProviders: {
      [providerId]: { kind: SecretProviderKind.make("one_password"), label: "Remote vault" },
    },
  },
} as ServerConfig;

describe("saveGitCafeToken", () => {
  it("derives the reference from the verified owner and patches only the requested host", async () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      gitcafe: { token: "", stagingToken: "\u2022\u2022\u2022\u2022\u2022\u2022" },
    };
    const api = {
      getConfig: vi.fn(async () => config),
      updateSettings: vi.fn(async (_patch: unknown) => settings),
    };
    const result = await saveGitCafeToken({
      api,
      environmentId,
      isCurrentConnection: () => true,
      field: "stagingToken",
      draft: "  op://staging/GitCafe/token  ",
    });

    expect(result).toEqual({ ok: true, settings: settings.gitcafe });
    expect(api.updateSettings).toHaveBeenCalledExactlyOnceWith({
      gitcafe: { stagingToken: expect.any(String) },
    });
    const patch = api.updateSettings.mock.calls[0]?.[0] as { gitcafe: { stagingToken: string } };
    expect(parseStoredReference(patch.gitcafe.stagingToken)).toEqual({
      provider: providerId,
      reference: "op://staging/GitCafe/token",
    });
  });

  it.each([
    [EnvironmentId.make("wrong-environment"), true],
    [environmentId, false],
  ])("holds the draft when the identity or connection changed", async (actualId, connected) => {
    const api = {
      getConfig: vi.fn(async () => ({
        ...config,
        environment: { ...config.environment, environmentId: actualId },
      })),
      updateSettings: vi.fn(async () => DEFAULT_SERVER_SETTINGS),
    };
    await expect(
      saveGitCafeToken({
        api,
        environmentId,
        isCurrentConnection: () => connected,
        field: "token",
        draft: "fixture-token",
      }),
    ).resolves.toEqual({ ok: false, reason: "connection-changed" });
    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it("does not save a reference as a literal when the owner has no matching provider", async () => {
    const api = {
      getConfig: vi.fn(async () => ({ ...config, settings: DEFAULT_SERVER_SETTINGS })),
      updateSettings: vi.fn(async () => DEFAULT_SERVER_SETTINGS),
    };
    await expect(
      saveGitCafeToken({
        api,
        environmentId,
        isCurrentConnection: () => true,
        field: "token",
        draft: "op://production/GitCafe/token",
      }),
    ).resolves.toEqual({ ok: false, reason: "missing-secret-provider" });
    expect(api.updateSettings).not.toHaveBeenCalled();
  });
});
