// Shared package ownership adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { ProviderDriverKind } from "@tabs/contracts";
import { compareSemverVersions } from "@tabs/shared/semver";
import * as Context from "effect/Context";
import {
  HostProcessPlatform,
  HostProcessEnvironment,
  HostProcessHomeDirectory,
} from "@tabs/shared/hostProcess";
import { CommandResolutionCache, resolveCommandPath } from "@tabs/shared/shell";
import { providerUpdateEnvironment, withInstallerPath } from "./providerInstallationIdentity.ts";
import { resolveHomebrew } from "./providerHomebrew.ts";
import { resolvePackageOwner } from "./providerPackageOwner.ts";
import {
  followProviderLauncher,
  resolveMiseOwner,
  systemPackageOwner,
  type MiseProviderTool,
} from "./providerLauncherOwner.ts";
import { installerProbe, stableRelease, withInstallableRelease } from "./providerInstallerProbe.ts";
import * as Cache from "effect/Cache";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/unstable/process";
import type {
  ProviderMaintenanceCapabilities,
  ProviderMaintenanceCommandAction,
} from "./providerMaintenance.ts";

export type {
  ProviderMaintenanceCapabilities,
  ProviderMaintenanceCommandAction,
  ProviderVersionCacheEntry,
} from "./providerMaintenance.ts";
export {
  createProviderVersionAdvisory,
  enrichProviderSnapshotWithVersionAdvisory,
  ProviderVersionCache,
  resolveLatestProviderVersion,
} from "./providerMaintenance.ts";
export {
  homebrewOwnershipFromCommandPath,
  parseHomebrewLatestVersion,
  type HomebrewOwnership,
} from "./providerHomebrew.ts";

/**
 * Ownership is re-derived from the executable this often. Installs do not
 * move on their own, so this mostly bounds how stale a Homebrew "latest" can
 * get; the npm registry check keeps its own cache.
 */
const MAINTENANCE_CAPABILITIES_CACHE_TTL = Duration.hours(1);

const compactEnv = (input: Record<string, Option.Option<string>>): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) =>
      Option.match(value, {
        onNone: () => [],
        onSome: (resolved) => [[key, resolved]],
      }),
    ),
  );

const CommandLookupEnvConfig = Config.all({
  PATH: Config.string("PATH").pipe(Config.option),
  Path: Config.string("Path").pipe(Config.option),
  path: Config.string("path").pipe(Config.option),
  PATHEXT: Config.string("PATHEXT").pipe(Config.option),
}).pipe(Config.map(compactEnv));

const readCommandLookupEnv = CommandLookupEnvConfig.pipe(Effect.orElseSucceed(() => ({})));

/** Where the provider executable was found; every path is absolute. */
export interface ProviderMaintenanceResolutionContext {
  readonly binaryPath: string;
  readonly resolvedCommandPath: string;
  readonly realCommandPath: string;
  readonly env: NodeJS.ProcessEnv;
  /** Host platform; decides how the copyable command quotes the executable. */
  readonly platform: NodeJS.Platform;
}

export type ProviderMaintenanceResolverServices =
  | FileSystem.FileSystem
  | Path.Path
  | ChildProcessSpawner.ChildProcessSpawner;

export interface ProviderMaintenanceCapabilitiesResolver {
  readonly resolve: (
    context: ProviderMaintenanceResolutionContext | null,
  ) => Effect.Effect<ProviderMaintenanceCapabilities, never, ProviderMaintenanceResolverServices>;
}

export interface PackageManagedProviderMaintenanceDefinition {
  readonly provider: ProviderDriverKind;
  readonly npmPackageName: string;
  readonly mise?: MiseProviderTool;
  /**
   * The provider's own updater (`claude update`, `pi update --self`). It runs
   * first for paths its installer owns, and otherwise only when no package
   * manager is proven, because these updaters detect their installer too.
   */
  readonly nativeUpdate: {
    readonly args: ReadonlyArray<string>;
    /** Paths the provider's own installer owns; omit when it has none. */
    readonly isCommandPath?: (commandPath: string) => boolean;
    /** Environment the native updater needs to target this instance's install. */
    readonly requiresCommandPath?: boolean;
    readonly env?:
      | NodeJS.ProcessEnv
      | ((context: ProviderMaintenanceResolutionContext) => NodeJS.ProcessEnv);
  } | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * The copyable command must paste into a shell as-is, so an executable path
 * with spaces or quotes is quoted for the host's default shell.
 */
function quoteShellWord(word: string, platform: NodeJS.Platform): string {
  const safeWord = platform === "win32" ? /^[\w./:\\@=-]+$/ : /^[\w./:@=-]+$/;
  if (safeWord.test(word)) return word;
  return platform === "win32"
    ? `'${word.replace(/['\u2018-\u201b]/g, "$&$&")}'`
    : `'${word.replaceAll("'", "'\\''")}'`;
}

function quoteUpdateExecutable(executable: string, platform: NodeJS.Platform): string {
  const quoted = quoteShellWord(executable, platform);
  // Windows terminals default to PowerShell, where a quoted executable needs &.
  return platform === "win32" && quoted !== executable ? `& ${quoted}` : quoted;
}

export function makeProviderMaintenanceCapabilities(input: {
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
  readonly updateExecutable: string | null;
  readonly updateArgs: ReadonlyArray<string>;
  readonly updateLockKey: string | null;
  /** Shown to the user instead of `<executable> <args>`; use for a bare tool name like `brew`. */
  readonly updateCommand?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly latestVersion?: string | null;
}): ProviderMaintenanceCapabilities {
  const platform = input.platform ?? HostProcessPlatform.defaultValue();
  const update =
    input.updateExecutable === null || input.updateLockKey === null
      ? null
      : {
          command:
            input.updateCommand ??
            [
              quoteUpdateExecutable(input.updateExecutable, platform),
              ...input.updateArgs.map((arg) => quoteShellWord(arg, platform)),
            ].join(" "),
          executable: input.updateExecutable,
          args: input.updateArgs,
          lockKey: input.updateLockKey,
          ...(input.env
            ? {
                env: Object.fromEntries(
                  Object.entries(input.env).filter(
                    (entry): entry is [string, string] => entry[1] !== undefined,
                  ),
                ),
              }
            : {}),
        };
  return {
    provider: input.provider,
    packageName: input.packageName,
    update,
    ...("latestVersion" in input ? { latestVersion: input.latestVersion } : {}),
  };
}

/** Pin only package-manager actions we own, preserving prefix, scripts, env and lock. */
export function makeTargetedProviderUpdateAction(
  capabilities: ProviderMaintenanceCapabilities,
  version: string,
): ProviderMaintenanceCommandAction | null {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const update = capabilities.update;
  const packageName = capabilities.packageName;
  if (!update || !packageName) return null;
  if (
    !/^(?:npm-global:|bun-global$|pnpm-global$|vite-plus-global$|yarn-global$|volta$)/.test(
      update.lockKey,
    )
  )
    return null;
  const packageIndex = update.args.findIndex(
    (arg) => arg === `${packageName}@latest` || arg === packageName,
  );
  if (packageIndex < 0) return null;
  const args = update.args.map((arg, index) =>
    index === packageIndex ? `${packageName}@${version}` : arg,
  );
  const previous = update.args[packageIndex]!;
  const commandIndex = update.command.lastIndexOf(previous);
  const command =
    commandIndex < 0
      ? update.command
      : `${update.command.slice(0, commandIndex)}${packageName}@${version}${update.command.slice(commandIndex + previous.length)}`;
  return { ...update, args, command };
}

export function makeManualOnlyProviderMaintenanceCapabilities(input: {
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
}): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider: input.provider,
    packageName: input.packageName,
    updateExecutable: null,
    updateArgs: [],
    updateLockKey: null,
  });
}

export function normalizeCommandPath(commandPath: string): string {
  return commandPath.replaceAll("\\", "/").toLowerCase();
}

/**
 * The npm global prefix that owns a package, derived from the real path of
 * its entry point: `<prefix>/lib/node_modules/<pkg>/…`. Windows global
 * installs have no `lib` segment and are proven by the shim instead (see
 * `resolveNpmGlobalPrefix`). A project-local `node_modules` is not a global
 * install and yields null.
 */
export function npmGlobalPrefixFromCommandPath(
  realCommandPath: string,
  packageName: string,
): string | null {
  const slashPath = realCommandPath.replaceAll("\\", "/");
  const normalized = slashPath.toLowerCase();
  const packageSegment = `/lib/node_modules/${packageName.toLowerCase()}/`;
  const packageIndex = normalized.lastIndexOf(packageSegment);
  if (packageIndex < 0 || normalized.slice(0, packageIndex).includes("/node_modules/")) {
    return null;
  }
  // Mise's npm backend uses a global-looking layout inside a tool version.
  // Globals under its Node installation still belong to npm.
  const miseTool = /\/mise\/installs\/([^/]+)\/[^/]+$/.exec(normalized.slice(0, packageIndex))?.[1];
  if (miseTool && miseTool !== "node") {
    return null;
  }
  return packageIndex === 0 ? "/" : slashPath.slice(0, packageIndex);
}

/** Prefer a proven owner to a self-updater. A shim can live under a native-looking path. */
export const resolvePackageManagedProviderMaintenance = Effect.fn(
  "resolvePackageManagedProviderMaintenance",
)(function* (
  definition: PackageManagedProviderMaintenanceDefinition,
  context: ProviderMaintenanceResolutionContext | null,
): Effect.fn.Return<ProviderMaintenanceCapabilities, never, ProviderMaintenanceResolverServices> {
  const { provider, npmPackageName: packageName, nativeUpdate } = definition;
  const owner = { provider, packageName };
  const manual = makeManualOnlyProviderMaintenanceCapabilities(owner);
  if (!context) return manual;
  const files = [context.resolvedCommandPath, context.realCommandPath];
  const mise = yield* resolveMiseOwner(owner, definition.mise, context);
  if (mise) return mise;
  const system = yield* systemPackageOwner(owner, context);
  if (system) return system;
  const packageOwner = yield* resolvePackageOwner(context, packageName);
  if (packageOwner === "manual") return manual;
  if (packageOwner) {
    let updateArgs = packageOwner.updateArgs;
    if (packageOwner.updateLockKey === "pnpm-global") {
      const env = providerUpdateEnvironment(
        {},
        { ...context.env, ...packageOwner.env },
        "pnpm-global",
      );
      const manager = yield* resolveCommandPath(packageOwner.updateExecutable, { env }).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (manager) {
        const version = stableRelease(
          yield* installerProbe(manager, ["--version"], {
            ...env,
            COREPACK_ENABLE_NETWORK: "0",
            COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
          }),
        );
        if (version && compareSemverVersions(version, "10.4.0") >= 0)
          updateArgs = [
            ...updateArgs.slice(0, 2),
            "--allow-build=" + packageName,
            ...updateArgs.slice(2),
          ];
      }
    }
    return makeProviderMaintenanceCapabilities({
      ...owner,
      ...packageOwner,
      updateArgs,
      platform: context.platform,
    });
  }
  const prefix = yield* resolveNpmGlobalPrefix(context, packageName);
  if (prefix) {
    // npm 12 needs explicit approval for a provider's postinstall. Permit only this package.
    return makeProviderMaintenanceCapabilities({
      ...owner,
      updateExecutable: "npm",
      updateArgs: [
        "install",
        "-g",
        "--prefix",
        prefix,
        "--allow-scripts=" + packageName,
        packageName + "@latest",
      ],
      updateLockKey: "npm-global:" + normalizeCommandPath(prefix),
      platform: context.platform,
    });
  }
  if (files.some((file) => normalizeCommandPath(file).includes("/node_modules/"))) return manual;
  const brew = yield* resolveHomebrew(context, provider, packageName);
  if (brew) return brew;
  if (
    !nativeUpdate ||
    (nativeUpdate.requiresCommandPath && !files.some((file) => nativeUpdate.isCommandPath?.(file)))
  )
    return manual;
  const env = typeof nativeUpdate.env === "function" ? nativeUpdate.env(context) : nativeUpdate.env;
  return makeProviderMaintenanceCapabilities({
    ...owner,
    updateExecutable: context.resolvedCommandPath,
    updateArgs: nativeUpdate.args,
    updateLockKey: provider + "-native",
    platform: context.platform,
    ...(env ? { env } : {}),
  });
});

/** Windows native package binaries need both the global root shim and a matching manifest. */
const resolveNpmGlobalPrefix = Effect.fn("resolveNpmGlobalPrefix")(function* (
  context: ProviderMaintenanceResolutionContext,
  packageName: string,
) {
  const fromRealPath = npmGlobalPrefixFromCommandPath(context.realCommandPath, packageName);
  if (fromRealPath) return fromRealPath;
  if (context.platform !== "win32") return null;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  const manifest = (prefix: string) =>
    exists(path.join(prefix, "node_modules", ...packageName.split("/"), "package.json"));
  const shimDir = path.dirname(context.resolvedCommandPath);
  if (!normalizeCommandPath(shimDir).includes("/node_modules/") && (yield* manifest(shimDir)))
    return shimDir;
  const slashPath = context.realCommandPath.replaceAll("\\", "/");
  const suffix = "/node_modules/" + packageName.toLowerCase() + "/";
  const index = slashPath.toLowerCase().indexOf(suffix);
  if (index <= 0 || slashPath.slice(0, index).toLowerCase().includes("/node_modules/")) return null;
  const prefix = context.realCommandPath.slice(0, index);
  const name = path.parse(context.realCommandPath).name;
  return (yield* exists(path.join(prefix, name + ".cmd"))) && (yield* manifest(prefix))
    ? prefix
    : null;
});

export function makePackageManagedProviderMaintenanceResolver(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilitiesResolver {
  return {
    resolve: (context) => resolvePackageManagedProviderMaintenance(definition, context),
  };
}

/**
 * Locate the configured provider executable, follow symlinks, and hand the
 * result to the resolver. A binary that cannot be found yields the resolver's
 * no-context answer.
 */
export const resolveProviderMaintenanceCapabilitiesEffect = Effect.fn(
  "resolveProviderMaintenanceCapabilitiesEffect",
)(function* (
  resolver: ProviderMaintenanceCapabilitiesResolver,
  options?: {
    readonly binaryPath?: string | null;
    readonly env?: NodeJS.ProcessEnv;
  },
) {
  const binaryPath = nonEmptyString(options?.binaryPath);
  if (!binaryPath) {
    return yield* resolver.resolve(null);
  }

  const env = options?.env ?? (yield* readCommandLookupEnv);
  // resolveCommandPath checks explicit paths for existence too, so a missing
  // binary always lands in the no-context branch and never gets an update
  // command it cannot run.
  const resolvedCommandPath = yield* resolveCommandPath(binaryPath, { env }).pipe(
    Effect.catchTags({ CommandResolutionError: () => Effect.succeed(null) }),
  );
  if (!resolvedCommandPath) {
    return yield* resolver.resolve(null);
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const realCommandPath = yield* fileSystem
    .realPath(resolvedCommandPath)
    .pipe(Effect.orElseSucceed(() => null));
  if (!realCommandPath) {
    return yield* resolver.resolve(null);
  }
  const context = yield* followProviderLauncher({
    binaryPath,
    resolvedCommandPath,
    realCommandPath,
    env,
    platform: yield* HostProcessPlatform,
  });
  if (!context) return yield* resolver.resolve(null);
  const capability = yield* resolver.resolve(context);
  return yield* withInstallableRelease(
    withInstallerPath(
      { ...capability, commandPath: capability.commandPath ?? context.realCommandPath },
      context.env,
    ),
  );
});

/**
 * Turn a one-shot resolution into the shape drivers expose: a cached read for
 * advisories and a `fresh` read that update execution uses so it never trusts
 * ownership derived before the user clicked. An interrupted resolution is not
 * cached, so the next read resolves again.
 */
export const makeCachedProviderMaintenanceResolution = Effect.fn(
  "makeCachedProviderMaintenanceResolution",
)(function* (resolve: Effect.Effect<ProviderMaintenanceCapabilities>) {
  const cache = yield* Cache.make({
    capacity: 1,
    timeToLive: MAINTENANCE_CAPABILITIES_CACHE_TTL,
    lookup: () => resolve,
  });
  const cached = Cache.get(cache, undefined);
  return (options?: { readonly fresh?: boolean }) =>
    options?.fresh
      ? Cache.invalidate(cache, undefined).pipe(
          Effect.andThen(cached),
          Effect.provideService(CommandResolutionCache, new Map()),
        )
      : cached;
});

/** Retain the driver's filesystem, host and spawner for all subsequent ownership checks. */
export const makeInstalledProviderMaintenance = Effect.fn("makeInstalledProviderMaintenance")(
  function* (
    resolver: ProviderMaintenanceCapabilitiesResolver,
    options: { readonly binaryPath?: string | null; readonly env?: NodeJS.ProcessEnv },
  ) {
    // Do not capture CommandResolutionCache. Fresh checks need a clean lookup.
    const services = (yield* Effect.context<ProviderMaintenanceResolverServices>()).pipe(
      Context.pick(
        FileSystem.FileSystem,
        Path.Path,
        ChildProcessSpawner.ChildProcessSpawner,
        HostProcessPlatform,
        HostProcessEnvironment,
        HostProcessHomeDirectory,
      ),
    );
    return yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(resolver, options).pipe(
        Effect.provide(services),
      ),
    );
  },
);
