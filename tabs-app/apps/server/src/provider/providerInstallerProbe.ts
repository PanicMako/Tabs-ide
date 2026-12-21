// Installer-specific release checks adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { resolveCommandPath, resolveSpawnCommand } from "@tabs/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import {
  hostRegistryPolicy,
  installationTargetKey,
  providerUpdateEnvironment,
} from "./providerInstallationIdentity.ts";
import type { ProviderMaintenanceCapabilities } from "./providerMaintenance.ts";
import { makeReleaseLookup } from "./providerReleaseLookup.ts";

export function stableRelease(version: unknown): string | null {
  if (typeof version !== "string") return null;
  const v = version.trim().replace(/^v/u, "");
  if (
    !/^\d+\.\d+\.\d+$/u.test(v) ||
    !v.split(".").every((n) => Number.isSafeInteger(Number(n)) && String(Number(n)) === n)
  )
    return null;
  return v;
}

/** Fixed commands and bounded output. Package managers never receive the provider's credentials. */
export const installerProbe = Effect.fn("installerProbe")(
  function* (
    executable: string,
    args: ReadonlyArray<string>,
    env: Record<string, string>,
    acceptOne = false,
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const command = yield* resolveSpawnCommand(executable, args, { env, extendEnv: false });
    const child = yield* spawner.spawn(
      ChildProcess.make(command.command, command.args, {
        env,
        extendEnv: false,
        shell: command.shell,
        stdin: "ignore",
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    const [body, exit] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    if (
      (Number(exit) !== 0 && !(acceptOne && Number(exit) === 1)) ||
      body.truncated ||
      body.invalidUtf8
    )
      return null;
    return body.text.trim();
  },
  Effect.scoped,
  Effect.timeout("4 seconds"),
  Effect.orElseSucceed(() => null),
);

const Outdated = Schema.Struct({ latest: Schema.optional(Schema.String) });
const decodeOutdated = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Union([Outdated, Schema.Array(Outdated)])),
  ),
);
const Listing = Schema.Struct({
  dependencies: Schema.Record(
    Schema.String,
    Schema.Struct({ version: Schema.optional(Schema.String) }),
  ),
});
const decodePnpmList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Listing)));
const decodeNpmList = Schema.decodeUnknownOption(Schema.fromJsonString(Listing));
const decodeVpCurrent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      node: Schema.Struct({
        source: Schema.String,
        bin_path: Schema.String,
        installed: Schema.Boolean,
      }),
    }),
  ),
);

/** The public registry can be ahead of the selected manager's minimum release age. */
const eligiblePackageVersion = Effect.fn("eligiblePackageVersion")(function* (
  command: string,
  manager: string,
  name: string,
  args: ReadonlyArray<string>,
  env: Record<string, string>,
) {
  if (manager === "bun-global") {
    const table = yield* installerProbe(command, ["outdated", "-g", name], {
      ...env,
      FORCE_COLOR: "0",
    });
    for (const row of table?.split("\n") ?? []) {
      const cells = row.split("|").map((c) => c.trim());
      if (cells.length === 6 && cells[1] === name)
        return stableRelease(cells[4]?.replace(/ \*$/u, ""));
    }
    return null;
  }
  if (manager === "vite-plus-global") {
    const path = yield* Path.Path;
    const current = yield* installerProbe(command, ["env", "current", "--json"], env);
    const node = Option.getOrUndefined(decodeVpCurrent(current))?.node;
    if (!node?.installed || node.source === "system PATH" || !path.isAbsolute(node.bin_path))
      return null;
    const npm = path.join(
      path.dirname(node.bin_path),
      node.bin_path.toLowerCase().endsWith(".exe") ? "npm.cmd" : "npm",
    );
    // Resolve the manager's own npm plan without writing a tarball or running any package scripts.
    const planned = yield* installerProbe(
      npm,
      ["pack", "--dry-run", "--ignore-scripts", "--json=false", "--global", name + "@latest"],
      env,
    );
    const prefix = name.replace(/^@/u, "").replace("/", "-") + "-";
    return planned?.startsWith(prefix) && planned.endsWith(".tgz")
      ? stableRelease(planned.slice(prefix.length, -4))
      : null;
  }
  const pnpm = manager === "pnpm-global";
  const prefix = args[args.indexOf("--prefix") + 1];
  if (!pnpm && (!manager.startsWith("npm-global:") || !args.includes("--prefix") || !prefix))
    return null;
  const common = pnpm ? ["-g", "--reporter=silent"] : ["-g", "--prefix", prefix!];
  const report = yield* installerProbe(
    command,
    ["outdated", ...common, ...(pnpm ? ["--format", "json"] : ["--json"]), name],
    env,
    true,
  );
  const entries = Option.getOrUndefined(decodeOutdated(report));
  if (!entries || "error" in entries) return null;
  const entry = entries[name];
  if (entry) {
    const releases = Array.isArray(entry) ? entry : [entry];
    const first = stableRelease(releases[0]?.latest);
    return first && releases.every((r) => stableRelease(r.latest) === first) ? first : null;
  }
  // An empty outdated tree can mean the installed version is the latest eligible release.
  if (Object.keys(entries).length) return null;
  const tree = yield* installerProbe(
    command,
    ["ls", ...common, "--depth", "0", "--json", name],
    env,
    !pnpm,
  );
  const listed = pnpm
    ? Option.getOrUndefined(decodePnpmList(tree))?.[0]
    : Option.getOrUndefined(decodeNpmList(tree));
  return stableRelease(listed?.dependencies[name]?.version);
});

/** Build a lazy lookup per installation. A failed owner check must not fall back to public npm. */
export const withInstallableRelease = Effect.fn("withInstallableRelease")(function* (
  capability: ProviderMaintenanceCapabilities,
): Effect.fn.Return<
  ProviderMaintenanceCapabilities,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> {
  const { update, packageName } = capability;
  if (
    !update ||
    !packageName ||
    !/^(?:npm-global:|pnpm-global$|bun-global$|vite-plus-global$|volta$|yarn-global$)/u.test(
      update.lockKey,
    )
  )
    return capability;
  const fs = yield* FileSystem.FileSystem;
  const host = yield* HostProcessEnvironment;
  const policy = hostRegistryPolicy(host);
  const env = providerUpdateEnvironment(host, update.env, update.lockKey);
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const manager = yield* resolveCommandPath(update.executable, { env }).pipe(
    Effect.orElseSucceed(() => null),
  );
  const target =
    manager && path.isAbsolute(manager)
      ? yield* fs.realPath(manager).pipe(Effect.orElseSucceed(() => null))
      : null;
  const eligibleManager =
    manager && target && policy
      ? { resolvedExecutable: manager, managerTarget: target }
      : undefined;
  const verified = {
    ...capability,
    update: { ...update, ...eligibleManager, env: { ...update.env, ...policy } },
  };
  // Volta and Yarn do not expose a reliable non-mutating installation plan.
  // Keep the package advisory only for public installs with a proven executable.
  if (update.lockKey === "volta" || update.lockKey === "yarn-global") {
    return eligibleManager && policy && !Object.keys(policy).length
      ? verified
      : { ...capability, update: null, latestVersion: null };
  }
  const eligible = Effect.gen(function* () {
    if (!eligibleManager) return null;
    const current = yield* fs.realPath(eligibleManager.resolvedExecutable);
    if (current !== eligibleManager.managerTarget) return null;
    const cache =
      update.lockKey.startsWith("npm-global:") || update.lockKey === "vite-plus-global"
        ? yield* fs.makeTempDirectoryScoped({ prefix: "tabs-provider-query-" })
        : undefined;
    return yield* eligiblePackageVersion(
      eligibleManager.resolvedExecutable,
      update.lockKey,
      packageName,
      update.args,
      {
        ...env,
        ...(cache ? { npm_config_cache: cache } : {}),
        npm_config_fetch_retries: "0",
        npm_config_fetch_timeout: "3500",
        npm_config_update_notifier: "false",
        COREPACK_ENABLE_NETWORK: "0",
        COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      },
    );
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => null),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );
  const key = installationTargetKey(verified);
  const read = yield* makeReleaseLookup(eligible, eligibleManager && key ? key : undefined);
  return {
    ...verified,
    latestVersion: null,
    requireVerifiedLatestVersion: true,
    lookupLatestVersion: read,
    releaseChannel: "package:" + update.lockKey,
  };
});
