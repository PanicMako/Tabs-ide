import {
  installationTargetKey,
  sameActivatedInstallation,
  withInstallerPath,
  providerUpdateEnvironment,
} from "./providerInstallationIdentity.ts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { resolveSpawnCommand, SpawnExecutableResolution } from "@tabs/shared/shell";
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
    ["claudeAgent", "claudeAgent-native", "/mnt/xdg/claude/versions/2.1.0"],
    ["grok", "grok", "/user/.grok/bin/grok-2.1.0"],
    ["grok", "grok", "/user/.grok/downloads/grok-2.1.0-darwin-arm64"],
    ["codex", "codex-native", "/mnt/codex/packages/standalone/releases/2.1.0/bin/codex"],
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

it("uses the account’s PATH for package installation and leaves private environment keys behind", () => {
  const update = {
    executable: "npm",
    command: "npm install",
    args: ["install"],
    lockKey: "npm-global:/tools",
  };
  const result = withInstallerPath(
    {
      provider: ProviderDriverKind.make("claudeAgent"),
      packageName: "@anthropic-ai/claude-code",
      update,
    },
    {
      Path: "/chosen/bin",
      HOME: "/another",
      CLAUDE_CONFIG_DIR: "/private",
      API_KEY: "test",
      NODE_OPTIONS: "bad",
      APPIMAGE: "/other",
    },
  );
  expect(result.update?.env).toEqual({ PATH: "/chosen/bin" });
  const env = providerUpdateEnvironment(
    { Path: "/ambient", APPIMAGE: "app" },
    result.update?.env,
    update.lockKey,
  );
  expect(env).toEqual({ PATH: "/chosen/bin" });
});

it("keeps native update switches private to their launcher", () => {
  const source = {
    MUSE_CHANNEL: "muse-stable",
    MUSE_SYNC_UPDATE: "1",
    MUSE_NO_AUTO_UPDATE: "0",
    MUSE_UPDATE_INTERVAL_SECONDS: "0",
    CLAUDE_CONFIG_DIR: "/server/claude",
    MUSE_API_KEY: "private",
    HOMEBREW_NO_AUTO_UPDATE: "1",
  };
  expect(providerUpdateEnvironment(source, source, "bun-global")).toEqual({});
  expect(providerUpdateEnvironment(source, source, "homebrew")).toEqual({
    HOMEBREW_NO_AUTO_UPDATE: "1",
  });
  expect(providerUpdateEnvironment(source, source, "claudeAgent-native")).toEqual({
    CLAUDE_CONFIG_DIR: "/server/claude",
  });
  expect(providerUpdateEnvironment(source, source, "muse:/user/muse")).toEqual({
    MUSE_CHANNEL: "muse-stable",
    MUSE_SYNC_UPDATE: "1",
    MUSE_NO_AUTO_UPDATE: "0",
    MUSE_UPDATE_INTERVAL_SECONDS: "0",
  });
  expect(
    providerUpdateEnvironment(
      source,
      { MUSE_CHANNEL: "custom", MUSE_SYNC_UPDATE: "bad" },
      "muse:/user/muse",
    ),
  ).toEqual({});
});

it.effect("resolves an npm.cmd shim on the reviewed Windows PATH", () =>
  Effect.gen(function* () {
    const capability = {
      provider: ProviderDriverKind.make("codex"),
      commandPath: "C:\\prefix\\codex.cmd",
      packageName: "@openai/codex",
      update: {
        executable: "npm",
        args: ["install"],
        command: "npm install",
        lockKey: "npm-global:c:/prefix",
      },
    };
    const selected = { Path: "C:\\account\\bin", PATHEXT: ".EXE;.CMD" };
    const reviewed = withInstallerPath(capability, selected);
    const elsewhere = withInstallerPath(capability, { ...selected, Path: "C:\\other" });
    expect(installationTargetKey(reviewed)).not.toBe(installationTargetKey(elsewhere));
    const action = reviewed.update!;
    const env = providerUpdateEnvironment(
      { PATH: "C:\\host", APPIMAGE: "ignored" },
      action.env,
      action.lockKey,
    );
    const spawn = yield* resolveSpawnCommand(action.executable, action.args, {
      env,
      extendEnv: false,
    });
    expect(spawn.shell).toBe(true);
    expect(spawn.command).toContain("C:\\account\\bin\\npm.cmd");
  }).pipe(
    Effect.provideService(HostProcessPlatform, "win32"),
    Effect.provideService(SpawnExecutableResolution, (command, platform, env) => {
      expect(command).toBe("npm");
      expect(platform).toBe("win32");
      expect(env).toEqual({ PATH: "C:\\account\\bin", PATHEXT: ".EXE;.CMD" });
      return env.PATH + "\\npm.cmd";
    }),
  ),
);
