// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import { ProviderDriverKind } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { stableRelease } from "../providerInstallerProbe.ts";
import {
  makePackageManagedProviderMaintenanceResolver,
  resolveLatestProviderVersion,
  type ProviderMaintenanceCapabilitiesResolver,
  type ProviderMaintenanceResolutionContext,
} from "../providerMaintenance.modern.ts";

const provider = ProviderDriverKind.make("grok");
const packageName = "@xai-official/grok";
const packages = makePackageManagedProviderMaintenanceResolver({
  provider,
  npmPackageName: packageName,
  mise: { tool: "grok" },
  nativeUpdate: {
    args: ["update"],
    requiresCommandPath: true,
    isCommandPath: (file) => /[/\\]bin[/\\]grok(?:\.exe)?$/iu.test(file),
  },
});

// The script installer moves bin/grok to a new version. Updating an arbitrary
// copy, pinned payload or unrelated symlink would silently install a second CLI.
const scriptHome = Effect.fn("GrokMaintenance.scriptHome")(
  function* (context: ProviderMaintenanceResolutionContext) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { resolvedCommandPath, realCommandPath, platform, env } = context;
    const launcher = platform === "win32" ? "grok.exe" : "grok";
    const key = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
    if (
      !path.isAbsolute(resolvedCommandPath) ||
      key(path.basename(resolvedCommandPath)) !== launcher
    )
      return null;
    const bin = yield* fs.realPath(path.dirname(resolvedCommandPath));
    if (key(path.basename(bin)) !== "bin") return null;
    const home = path.dirname(bin);
    const target = key(path.relative(home, realCommandPath)).replaceAll("\\", "/");
    if (
      /^bin\/grok-\d+\.\d+\.\d+(?:\.exe)?$/u.test(target) ||
      /^downloads\/grok-(?:\d+\.\d+\.\d+-)?(?:linux|darwin|macos|windows|win32)-(?:x86_64|aarch64|arm64|x64)(?:-musl)?(?:\.exe)?$/u.test(
        target,
      )
    )
      return home;
    if (target !== "bin/" + launcher) return null;

    // The Windows installer copies the CLI alongside its downloads directory.
    // Also support Tabs' explicitly paired GROK_HOME and custom binary path.
    const configured = env.GROK_HOME?.trim();
    if (configured && path.isAbsolute(configured) && path.isAbsolute(context.binaryPath)) {
      const actual = yield* fs.realPath(configured).pipe(Effect.orElseSucceed(() => null));
      if (actual && key(actual) === key(home)) return configured;
    }
    const downloads = path.join(home, "downloads");
    return (yield* fs.stat(downloads)).type === "Directory" &&
      key(yield* fs.realPath(downloads)) === key(downloads)
      ? home
      : null;
  },
  Effect.orElseSucceed(() => null),
);

export const grokMaintenance: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("GrokMaintenance.resolve")(function* (context) {
    const owner = yield* packages.resolve(context);
    if (!owner.update) return { ...owner, latestVersion: null };
    if (owner.update.lockKey !== "grok-native") return owner;
    const home = context && (yield* scriptHome(context));
    if (!home) return { provider, packageName, update: null, latestVersion: null };
    // The shared runner replaces the child environment. In particular, inherited
    // npx user-agent settings must never turn a script update into an npm install.
    return {
      ...owner,
      update: { ...owner.update, lockKey: "grok", env: { GROK_HOME: home } },
      requireVerifiedLatestVersion: true as const,
      releaseChannel: "grok-stable",
      latestVersion: null,
      // Grok publishes its stable script releases under this npm dist-tag.
      lookupLatestVersion: (fresh = false) =>
        resolveLatestProviderVersion({ provider, packageName, update: null }, { fresh }).pipe(
          Effect.map(stableRelease),
        ),
    };
  }),
};
