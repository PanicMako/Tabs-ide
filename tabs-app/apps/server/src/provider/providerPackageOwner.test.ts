// Global installer fixtures adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/unstable/process";
import {
  installationTargetKey,
  providerUpdateEnvironment,
  withInstallerPath,
} from "./providerInstallationIdentity.ts";
import {
  makeProviderMaintenanceCapabilities,
  makeTargetedProviderUpdateAction,
  resolvePackageManagedProviderMaintenance,
} from "./providerMaintenance.modern.ts";
import { resolvePackageOwner } from "./providerPackageOwner.ts";

const pkg = "@example/package-tool";
const provider = ProviderDriverKind.make("packageTool");
const empty = FileSystem.makeNoop({});
const resolve = (
  resolved: string,
  real = resolved,
  env: NodeJS.ProcessEnv = {},
  fs = empty,
  platform: NodeJS.Platform = "linux",
) =>
  resolvePackageOwner(
    {
      binaryPath: "package-tool",
      resolvedCommandPath: resolved,
      realCommandPath: real,
      env,
      platform,
    },
    pkg,
  ).pipe(Effect.provideService(FileSystem.FileSystem, fs));

it.effect("updates the Bun installation owning the CLI despite the service's defaults", () =>
  Effect.gen(function* () {
    const binary = "/Alice/.bun/bin/package-tool";
    const env = {
      HOME: "/Alice",
      BUN_INSTALL: "/service/.bun",
      XDG_CACHE_HOME: "/service/cache",
      PATH: "/Alice/.bun/bin:/service/bin",
      NODE_OPTIONS: "--import=bad",
      API_KEY: "private",
    };
    const update = yield* resolvePackageManagedProviderMaintenance(
      { provider, npmPackageName: pkg, nativeUpdate: { args: ["update"] } },
      {
        binaryPath: "package-tool",
        resolvedCommandPath: binary,
        realCommandPath: binary,
        env,
        platform: "linux",
      },
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, empty),
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Bun ownership does not require a probe")),
      ),
      Effect.provide(Path.layer),
    );
    const capabilities = withInstallerPath(
      {
        ...update,
        commandPath: binary,
      },
      env,
    );
    expect(capabilities.update).toEqual({
      executable: "bun",
      args: ["i", "-g", pkg + "@latest"],
      lockKey: "bun-global",
      command: "bun i -g @example/package-tool@latest",
      env: { HOME: "/Alice", PATH: env.PATH, BUN_INSTALL: "/Alice/.bun" },
    });
    const pinned = makeTargetedProviderUpdateAction(capabilities, "2.0.0");
    expect(pinned?.command).toBe("bun i -g @example/package-tool@2.0.0");
    const spawned = providerUpdateEnvironment(env, pinned?.env, pinned?.lockKey);
    expect(spawned.BUN_INSTALL).toBe("/Alice/.bun");
    expect(spawned).not.toHaveProperty("API_KEY");
    expect(spawned).not.toHaveProperty("NODE_OPTIONS");
  }),
);

it.effect("accepts an aliased home only when it resolves to the same global root", () =>
  Effect.gen(function* () {
    const link = "/var/users/Alice/.bun/bin/tool";
    const target = "/private/var/users/Alice/.bun/bin/tool";
    const fs = FileSystem.makeNoop({
      realPath: (path) => Effect.succeed("/private" + path),
    });
    expect(yield* resolve(link, target, {}, fs)).toMatchObject({
      updateLockKey: "bun-global",
      env: { BUN_INSTALL: "/var/users/Alice/.bun" },
    });
    expect(yield* resolve(link, target)).toBe("manual");
    expect(yield* resolve(link, target.replace("Alice", "Bob"), {}, fs)).toBe("manual");
  }),
);

it.effect.each([
  {
    path: "/Alice/.bun/bin/tool",
    tool: "bun",
    key: "BUN_INSTALL",
    root: "/Alice/.bun",
    target: "/Alice/.bun/install/global/node_modules/" + pkg + "/bin/tool",
  },
  {
    path: "/opt/custom/bin/tool",
    tool: "bun",
    key: "BUN_INSTALL",
    root: "/opt/custom",
    env: { HOME: "/Alice", BUN_INSTALL: "/opt/custom/" },
  },
  {
    path: "/Alice/.local/share/pnpm/tool",
    tool: "pnpm",
    key: "PNPM_HOME",
    root: "/Alice/.local/share/pnpm",
  },
  {
    path: "/Alice/Library/pnpm/bin/tool",
    tool: "pnpm",
    key: "PNPM_HOME",
    root: "/Alice/Library/pnpm",
    platform: "darwin",
  },
  {
    path: "/bin/tool",
    tool: "pnpm",
    key: "PNPM_HOME",
    root: "/Alice/.local/share/pnpm",
    target: "/Alice/.local/share/pnpm/global/5/node_modules/" + pkg + "/bin/cli.js",
  },
  {
    path: "/bin/tool",
    tool: "pnpm",
    key: "PNPM_HOME",
    root: "/data/pnpm",
    env: { HOME: "/Alice", XDG_DATA_HOME: "/data" },
    target:
      "/data/pnpm/global/5/node_modules/.pnpm/@example+package-tool@1.0.0/node_modules/" +
      pkg +
      "/bin/cli.js",
  },
  {
    path: "C:/Data/pnpm/bin/tool.cmd",
    tool: "pnpm",
    key: "PNPM_HOME",
    root: "C:\\Data\\pnpm",
    env: { Pnpm_Home: "C:\\Data\\pnpm" },
    platform: "win32",
    target: "c:/data/pnpm/global/v11/123-abc/node_modules/" + pkg + "/tool.exe",
  },
  {
    path: "/Alice/.vite-plus/bin/tool",
    tool: "vp",
    key: "VP_HOME",
    root: "/Alice/.vite-plus",
    target: "/Alice/.vite-plus/current/bin/vp",
  },
  {
    path: "/Alice/.local/share/vite-plus/bin/tool",
    tool: "vp",
    key: "VP_HOME",
    root: "/Alice/.local/share/vite-plus",
  },
  {
    path: "C:\\Users\\Alice\\AppData\\Local\\vite-plus\\bin\\tool.cmd",
    tool: "vp",
    key: "VP_HOME",
    root: "C:\\Users\\Alice\\AppData\\Local\\vite-plus",
    platform: "win32",
    target:
      "C:/Users/Alice/AppData/Local/vite-plus/packages/" +
      pkg +
      "/lib/node_modules/" +
      pkg +
      "/cli.js",
  },
  {
    path: "/bin/tool",
    tool: "yarn",
    key: "XDG_CONFIG_HOME",
    root: "/Alice/.config",
    target: "/Alice/.config/yarn/global/node_modules/" + pkg + "/cli.js",
  },
  {
    path: "/bin/tool",
    tool: "yarn",
    key: "XDG_CONFIG_HOME",
    root: "/data/config",
    env: { XDG_CONFIG_HOME: "/data/config" },
    target: "/data/config/yarn/global/node_modules/" + pkg + "/cli.js",
  },
  {
    path: "C:/Tools/bin/tool.cmd",
    tool: "yarn",
    key: "LOCALAPPDATA",
    root: "C:\\Users\\Alice\\AppData\\Local",
    platform: "win32",
    target: "C:/Users/Alice/AppData/Local/Yarn/Data/global/node_modules/" + pkg + "/cli.js",
  },
] as const)("pins the $tool owner for $path", (fixture) =>
  Effect.gen(function* () {
    const env = { ...("env" in fixture ? fixture.env : {}), API_KEY: "private" };
    const update = yield* resolve(
      fixture.path,
      "target" in fixture ? fixture.target : fixture.path,
      env,
      empty,
      "platform" in fixture ? fixture.platform : "linux",
    );
    if (!update || update === "manual") return expect.fail("Missing owner");
    expect(update.updateExecutable).toBe(fixture.tool);
    expect(update.env).toEqual({ [fixture.key]: fixture.root });
    const input = {
      provider,
      packageName: pkg,
      ...update,
      ...(fixture.tool === "pnpm"
        ? {
            updateArgs: [
              ...update.updateArgs.slice(0, 2),
              "--allow-build=" + pkg,
              ...update.updateArgs.slice(2),
            ],
          }
        : {}),
    };
    const capabilities = makeProviderMaintenanceCapabilities(input);
    const pinned = makeTargetedProviderUpdateAction(capabilities, "2.0.0");
    expect(pinned?.args.at(-1)).toBe(pkg + "@2.0.0");
    if (fixture.tool === "pnpm") expect(pinned?.args[2]).toBe("--allow-build=" + pkg);
    expect(providerUpdateEnvironment({}, pinned?.env, pinned?.lockKey)[fixture.key]).toBe(
      fixture.root,
    );
    expect(installationTargetKey(capabilities)).not.toBe(
      installationTargetKey(
        makeProviderMaintenanceCapabilities({
          ...input,
          env: { [fixture.key]: "/different" },
        }),
      ),
    );
  }),
);

it.effect(
  "rejects other accounts, nested bins, wrong packages, conflicting owners and project-local links",
  () =>
    Effect.gen(function* () {
      for (const [link, target = link] of [
        ["/Bob/.bun/bin/tool"],
        ["/Alice/checkout/.bun/bin/tool"],
        ["/Alice/.bun/bin/subfolder/tool"],
        ["/Alice/.bun/bin/tool", "/Alice/checkout/node_modules/" + pkg + "/tool"],
        ["/Alice/.bun/bin/tool", "/Alice/.local/share/pnpm/tool"],
        ["/Alice/.bun/bin/tool", "/Alice/.bun/install/global/node_modules/@other/tool/cli"],
        ["/Alice/.bun/bin/tool", "/Bob/.bun/bin/tool"],
        ["/Alice/checkout/node_modules/.bin/tool", "/Alice/.bun/bin/tool"],
        ["/Alice/.local/share/pnpm/cache/bin/tool"],
        ["/Alice/.local/share/pnpm/global/5/node_modules/" + pkg + "-other/cli"],
        ["/Alice/.local/share/pnpm/global/5/node_modules/" + pkg + "/node_modules/other/cli"],
        [
          "/Alice/.local/share/pnpm/global/5/node_modules/.pnpm/other@1/node_modules/" +
            pkg +
            "/cli",
        ],
        ["/Alice/pnpm/global/5/node_modules/" + pkg + "/cli"],
        ["/Alice/.config/yarn/global/node_modules/@other/tool/cli"],
        ["/Alice/.config/yarn/global/node_modules/" + pkg + "/../other/tool"],
        [
          "/Alice/.vite-plus/bin/tool",
          "/Alice/.vite-plus/packages/other/lib/node_modules/" + pkg + "/tool",
        ],
        ["/work/vite-plus/bin/tool", "/work/vite-plus/node_modules/" + pkg + "/cli.js"],
      ] as const) {
        expect(yield* resolve(link, target, { HOME: "/Alice" }), target).toBe("manual");
      }
      expect(
        yield* resolve("/usr/bin/tool", "/usr/lib/node_modules/" + pkg + "/cli.js"),
      ).toBeNull();
      expect(yield* resolve("/bin/tool", "/Alice/.bun/bin/tool", { VP_HOME: "/Alice/.bun" })).toBe(
        "manual",
      );
    }),
);

const voltaFs = (image: string, script = "") =>
  FileSystem.makeNoop({
    stat: (file) =>
      Effect.succeed({
        type: file === image ? "Directory" : "File",
        size: FileSystem.Size(script.length),
      } as FileSystem.File.Info),
    stream: () => Stream.encodeText(Stream.make(script)),
  });

it.effect("requires Volta's exact package image in the same account as its native shim", () =>
  Effect.gen(function* () {
    const path = "/Alice/.volta/bin/tool";
    const target = "/Alice/.volta/bin/volta-shim";
    const fs = voltaFs("/Alice/.volta/tools/image/packages/" + pkg);
    expect(yield* resolve(path, target)).toBe("manual");
    expect(yield* resolve(path, "/Bob/.volta/bin/volta-shim", {}, fs)).toBe("manual");
    expect(yield* resolve(path, target, {}, fs)).toEqual({
      updateExecutable: "volta",
      updateArgs: ["install", pkg + "@latest"],
      updateLockKey: "volta",
      env: { VOLTA_HOME: "/Alice/.volta" },
    });
  }),
);

it.effect.each([
  { script: "@echo off\r\nvolta run %~n0 %*\r\n", owned: true },
  { script: '#!/bin/bash\nvolta run "$(basename $0)" "$@"', owned: true },
  { script: '#!/bin/bash\nvolta run node /other/package.js "$@"', owned: false },
  { script: "@echo off\r\nexit /b 0\r\nvolta run %~n0 %*\r\n", owned: false },
  { script: "a".repeat(1025), owned: false },
])("accepts only stock Volta script shims (case %#)", ({ script, owned }) =>
  Effect.gen(function* () {
    const root = "C:\\Users\\Alice\\AppData\\Local\\Volta";
    const path = root + "\\bin\\tool.CMD";
    const fs = voltaFs(root + "\\tools\\image\\packages\\@example\\package-tool", script);
    expect(yield* resolve(path, path, {}, empty, "win32")).toBe("manual");
    const result = yield* resolve(path, path, {}, fs, "win32");
    if (owned) expect(result).toMatchObject({ updateLockKey: "volta", env: { VOLTA_HOME: root } });
    else expect(result).toBe("manual");
  }),
);
