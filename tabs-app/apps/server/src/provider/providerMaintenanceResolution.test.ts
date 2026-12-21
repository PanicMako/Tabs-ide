import {
  installationTargetKey,
  sameActivatedInstallation,
} from "./providerInstallationIdentity.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import { resolveProviderMaintenanceCapabilitiesEffect } from "./providerMaintenance.ts";
it.effect("does not offer an npm updater when a configured command cannot be resolved", () =>
  Effect.gen(function* () {
    const result = yield* resolveProviderMaintenanceCapabilitiesEffect(
      {
        resolve: () => ({
          provider: ProviderDriverKind.make("codex"),
          packageName: "@openai/codex",
          update: {
            command: "npm install -g @openai/codex",
            executable: "npm",
            args: ["install", "-g", "@openai/codex"],
            lockKey: "npm-global",
          },
        }),
      },
      { binaryPath: "tabs-no-such-provider-compat-test", env: { PATH: "" } },
    );
    expect(result.update).toBeNull();
    expect(result.packageName).toBe("@openai/codex");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("allows a post-update symlink rotation only within the original installation", () => {
  for (const [provider, lockKey, path] of [
    ["claudeAgent", "claudeAgent-native", "/user/.local/share/claude/versions/2.1.0"],
    ["codex", "homebrew", "/opt/homebrew/Caskroom/codex/2.1.0/bin/codex"],
  ] as const) {
    const initial = {
      provider: ProviderDriverKind.make(provider),
      packageName: null,
      commandPath: path,
      update: { executable: "/local/bin/upgrade", args: ["upgrade"], lockKey, command: "upgrade" },
    };
    const rotated = { ...initial, commandPath: path.replace("2.1.0", "2.2.1") };
    expect(installationTargetKey(initial)).not.toBe(installationTargetKey(rotated));
    expect(sameActivatedInstallation(initial, rotated)).toBe(true);
    expect(
      sameActivatedInstallation(initial, {
        ...rotated,
        commandPath: "/other" + rotated.commandPath,
      }),
    ).toBe(false);
    expect(
      sameActivatedInstallation(initial, {
        ...rotated,
        update: { ...rotated.update, executable: "/other" },
      }),
    ).toBe(false);
    expect(sameActivatedInstallation(initial, { ...rotated, update: null })).toBe(false);
  }
});
