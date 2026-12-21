import {
  ProviderDriverKind,
  type ServerProvider,
  type ServerProviderVersionAdvisory,
} from "@tabs/contracts";
import { compareSemverVersions } from "@tabs/shared/semver";
import { resolveCommandPath } from "@tabs/shared/shell";
import { installationAdvisory, withInstallerPath } from "./providerInstallationIdentity.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/unstable/http";

const LATEST_VERSION_CACHE_TTL_MS = 60 * 60 * 1_000;
const LATEST_VERSION_TIMEOUT_MS = 4_000;
const PROVIDER_UPDATE_ACTION_TOAST_MESSAGE = "Install the update now or review provider settings.";

export interface ProviderMaintenanceCapabilities {
  /** Canonical executable for installation gates and shared-account updates. */
  readonly commandPath?: string;
  readonly latestVersion?: string | null;
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
  readonly update: ProviderMaintenanceCommandAction | null;
  /** Tabs controls the stable runtime directory, including after its last available update. */
  readonly managedRuntime?: true;
  readonly managedUpdate?: ProviderMaintenanceManagedAction;
  /** Native launchers can use a separate revision syntax and their own channel. */
  readonly compareVersions?: (left: string, right: string) => number;
  readonly requireVerifiedLatestVersion?: true;
  readonly releaseChannel?: string;
  /** Deferred so ownership checks never initiate release probes. */
  readonly lookupLatestVersion?: (
    fresh?: boolean,
  ) => Effect.Effect<string | null, never, HttpClient.HttpClient>;
  /** Informational only. Never run manual instructions on the user's behalf. */
  readonly manualCommand?: string;
}

export interface ProviderMaintenanceManagedAction {
  readonly installedVersion: string;
  readonly lockKey: string;
  /** A server-owned release action. Only a verified offer may be passed to it. */
  readonly run: (
    expectedVersion: string,
    onProgress: (message: string) => Effect.Effect<void>,
  ) => Effect.Effect<void, Error>;
}

export interface ProviderMaintenanceCommandAction {
  readonly command: string;
  readonly executable: string;
  /** Absolute package manager selected while checking the offer. */
  readonly resolvedExecutable?: string;
  readonly managerTarget?: string;
  readonly args: ReadonlyArray<string>;
  readonly lockKey: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface ProviderMaintenanceCapabilityResolutionOptions {
  readonly binaryPath?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly resolvedCommandPath?: string | null;
  readonly realCommandPath?: string | null;
}

export interface ProviderMaintenanceCapabilitiesResolver {
  readonly resolveEffect?: (
    options?: ProviderMaintenanceCapabilityResolutionOptions,
  ) => Effect.Effect<
    ProviderMaintenanceCapabilities,
    never,
    | FileSystem.FileSystem
    | import("effect/Path").Path
    | import("effect/unstable/process/ChildProcessSpawner").ChildProcessSpawner
  >;
  readonly resolve: (
    options?: ProviderMaintenanceCapabilityResolutionOptions,
  ) => ProviderMaintenanceCapabilities;
}

export interface PackageManagedProviderMaintenanceDefinition {
  readonly provider: ProviderDriverKind;
  readonly npmPackageName: string;
  readonly homebrewFormula: string | null;
  readonly nativeUpdate: {
    readonly executable: string;
    readonly args: ReadonlyArray<string>;
    readonly lockKey: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly isCommandPath: (commandPath: string) => boolean;
  } | null;
}

export interface ProviderVersionCacheEntry {
  readonly expiresAt: number;
  readonly version: string | null;
}

const defaultLatestVersionCache = new Map<string, ProviderVersionCacheEntry>();

export const ProviderVersionCache = Context.Reference<Map<string, ProviderVersionCacheEntry>>(
  "@tabs/server/providerMaintenance/ProviderVersionCache",
  {
    defaultValue: () => defaultLatestVersionCache,
  },
);

const NpmLatestVersionResponse = Schema.Struct({
  version: Schema.optional(Schema.String),
});
const HomebrewCaskResponse = Schema.Struct({
  version: Schema.optional(Schema.String),
});
const HomebrewFormulaResponse = Schema.Struct({
  versions: Schema.optional(Schema.Struct({ stable: Schema.optional(Schema.String) })),
});

export function clearLatestProviderVersionCacheForTests(): void {
  defaultLatestVersionCache.clear();
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function makeProviderMaintenanceCapabilities(input: {
  readonly provider: ProviderDriverKind;
  readonly packageName: string | null;
  readonly updateExecutable: string | null;
  readonly updateArgs: ReadonlyArray<string>;
  readonly updateLockKey: string | null;
  readonly updateEnv?: Readonly<Record<string, string>>;
}): ProviderMaintenanceCapabilities {
  const update =
    input.updateExecutable === null || input.updateLockKey === null
      ? null
      : {
          command: [input.updateExecutable, ...input.updateArgs].join(" "),
          executable: input.updateExecutable,
          args: input.updateArgs,
          lockKey: input.updateLockKey,
          ...(input.updateEnv ? { env: input.updateEnv } : {}),
        };
  return {
    provider: input.provider,
    packageName: input.packageName,
    update,
  };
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

function makeNpmGlobalProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
  prefix?: string,
): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: "npm",
    updateArgs: [
      "install",
      "-g",
      ...(prefix ? ["--prefix", prefix, `--allow-scripts=${definition.npmPackageName}`] : []),
      `${definition.npmPackageName}@latest`,
    ],
    updateLockKey: "npm-global",
  });
}

function makeBunGlobalProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: "bun",
    updateArgs: ["i", "-g", `${definition.npmPackageName}@latest`],
    updateLockKey: "bun-global",
  });
}

function makePnpmGlobalProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: "pnpm",
    updateArgs: ["add", "-g", `${definition.npmPackageName}@latest`],
    updateLockKey: "pnpm-global",
  });
}

function makeVitePlusGlobalProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: "vp",
    updateArgs: ["i", "-g", definition.npmPackageName],
    updateLockKey: "vite-plus-global",
  });
}

function makeHomebrewProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilities {
  if (!definition.homebrewFormula) {
    return makeManualOnlyProviderMaintenanceCapabilities({
      provider: definition.provider,
      packageName: definition.npmPackageName,
    });
  }

  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: "brew",
    updateArgs: ["upgrade", definition.homebrewFormula],
    updateLockKey: "homebrew",
  });
}

function makeNativeProviderMaintenanceCapabilities(
  definition: PackageManagedProviderMaintenanceDefinition,
  executable?: string,
): ProviderMaintenanceCapabilities | null {
  if (!definition.nativeUpdate) {
    return null;
  }

  return makeProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
    updateExecutable: executable ?? definition.nativeUpdate.executable,
    ...(definition.nativeUpdate.env ? { updateEnv: definition.nativeUpdate.env } : {}),
    updateArgs: definition.nativeUpdate.args,
    updateLockKey: definition.nativeUpdate.lockKey,
  });
}

export function hasPathSeparator(value: string): boolean {
  return value.includes("/") || value.includes("\\");
}

export function normalizeCommandPath(commandPath: string): string {
  return commandPath.replaceAll("\\", "/").toLowerCase();
}

function isBunGlobalCommandPath(commandPath: string): boolean {
  return normalizeCommandPath(commandPath).includes("/.bun/bin/");
}

function isVitePlusGlobalCommandPath(commandPath: string): boolean {
  return normalizeCommandPath(commandPath).includes("/.vite-plus/bin/");
}

function isPnpmGlobalCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return (
    normalized.includes("/.local/share/pnpm/") ||
    normalized.includes("/library/pnpm/") ||
    normalized.includes("/local/share/pnpm/") ||
    normalized.includes("/appdata/local/pnpm/") ||
    normalized.includes("/pnpm/global/")
  );
}

function isNpmGlobalCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return (
    normalized.includes("/node_modules/.bin/") ||
    normalized.includes("/lib/node_modules/") ||
    normalized.includes("/npm/node_modules/")
  );
}

function isHomebrewCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return (
    normalized.includes("/opt/homebrew/") ||
    normalized.includes("/usr/local/") ||
    normalized.includes("/homebrew/")
  );
}

export function resolvePackageManagedProviderMaintenance(
  definition: PackageManagedProviderMaintenanceDefinition,
  options?: ProviderMaintenanceCapabilityResolutionOptions,
): ProviderMaintenanceCapabilities {
  const binaryPath = nonEmptyString(options?.binaryPath);
  if (!binaryPath) {
    return makeNpmGlobalProviderMaintenanceCapabilities(definition);
  }

  const resolvedCommandPath =
    options?.resolvedCommandPath ?? (hasPathSeparator(binaryPath) ? binaryPath : null);

  if (resolvedCommandPath) {
    const commandPaths = [
      resolvedCommandPath,
      ...(options?.realCommandPath ? [options.realCommandPath] : []),
    ];

    // mise owns provider-specific installations even when their payload contains
    // an npm layout. Node installations still own ordinary npm globals.
    if (
      commandPaths.some((commandPath) => {
        const normalized = normalizeCommandPath(commandPath);
        const tool = /\/mise\/installs\/([^/]+)\//.exec(normalized)?.[1];
        return (
          normalized.includes("/mise/shims/") ||
          normalized.endsWith("/bin/mise") ||
          (tool !== undefined && tool !== "node")
        );
      })
    ) {
      return makeManualOnlyProviderMaintenanceCapabilities({
        provider: definition.provider,
        packageName: definition.npmPackageName,
      });
    }

    const nativeUpdate = definition.nativeUpdate;
    if (
      nativeUpdate &&
      commandPaths.some((commandPath) => nativeUpdate.isCommandPath(commandPath))
    ) {
      return (
        makeNativeProviderMaintenanceCapabilities(
          definition,
          options?.realCommandPath ?? resolvedCommandPath,
        ) ?? makeNpmGlobalProviderMaintenanceCapabilities(definition)
      );
    }
    if (commandPaths.some(isVitePlusGlobalCommandPath)) {
      return makeVitePlusGlobalProviderMaintenanceCapabilities(definition);
    }
    if (commandPaths.some(isBunGlobalCommandPath)) {
      return makeBunGlobalProviderMaintenanceCapabilities(definition);
    }
    if (commandPaths.some(isPnpmGlobalCommandPath)) {
      return makePnpmGlobalProviderMaintenanceCapabilities(definition);
    }
    if (commandPaths.some(isNpmGlobalCommandPath)) {
      const installation = options?.realCommandPath ?? resolvedCommandPath;
      const marker = installation.replaceAll("\\", "/").indexOf("/lib/node_modules/");
      return makeNpmGlobalProviderMaintenanceCapabilities(
        definition,
        marker >= 0 ? installation.slice(0, marker) : undefined,
      );
    }
    if (commandPaths.some(isHomebrewCommandPath)) {
      return makeHomebrewProviderMaintenanceCapabilities(definition);
    }
  }

  if (!hasPathSeparator(binaryPath)) {
    return makeNpmGlobalProviderMaintenanceCapabilities(definition);
  }

  return makeManualOnlyProviderMaintenanceCapabilities({
    provider: definition.provider,
    packageName: definition.npmPackageName,
  });
}

export function makePackageManagedProviderMaintenanceResolver(
  definition: PackageManagedProviderMaintenanceDefinition,
): ProviderMaintenanceCapabilitiesResolver {
  return {
    resolve: (options) => resolvePackageManagedProviderMaintenance(definition, options),
  };
}

export function makeStaticProviderMaintenanceResolver(
  capabilities: ProviderMaintenanceCapabilities,
): ProviderMaintenanceCapabilitiesResolver {
  return {
    resolve: () => capabilities,
  };
}

function makeManualProviderMaintenanceCapabilities(
  provider: ProviderDriverKind,
): ProviderMaintenanceCapabilities {
  return makeManualOnlyProviderMaintenanceCapabilities({
    provider,
    packageName: null,
  });
}

export const resolveProviderMaintenanceCapabilitiesEffect = Effect.fn(
  "resolveProviderMaintenanceCapabilitiesEffect",
)(function* (
  resolver: ProviderMaintenanceCapabilitiesResolver,
  options?: Omit<ProviderMaintenanceCapabilityResolutionOptions, "realCommandPath">,
) {
  if (resolver.resolveEffect) return yield* resolver.resolveEffect(options);
  const binaryPath = nonEmptyString(options?.binaryPath);
  if (!binaryPath) {
    return resolver.resolve(options);
  }

  const resolvedCommandPath = yield* resolveCommandPath(binaryPath, {
    ...(options?.platform ? { platform: options.platform } : {}),
    ...(options?.env ? { env: options.env } : {}),
  }).pipe(Effect.orElseSucceed(() => null));
  if (!resolvedCommandPath) {
    return { ...resolver.resolve(options), update: null };
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const realCommandPath = yield* fileSystem
    .realPath(resolvedCommandPath)
    .pipe(Effect.orElseSucceed(() => resolvedCommandPath));
  // A renamed launcher can delegate to mise without living in its data directory.
  const launcher = yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fileSystem.open(realCommandPath);
      const chunk = yield* file.readAlloc(64 * 1024);
      return Option.isSome(chunk) ? new TextDecoder().decode(chunk.value) : "";
    }),
  ).pipe(Effect.orElseSucceed(() => ""));
  const capabilities = resolver.resolve({
    ...options,
    resolvedCommandPath,
    realCommandPath,
  });
  return launcher.startsWith("#!") && /\bmise\s+(?:x|exec)\b/.test(launcher)
    ? { ...capabilities, update: null }
    : withInstallerPath({ ...capabilities, commandPath: realCommandPath }, options?.env);
});

function deriveVersionAdvisory(input: {
  readonly compareVersions: (left: string, right: string) => number;
  readonly currentVersion: string | null;
  readonly latestVersion: string | null;
}): Pick<ServerProviderVersionAdvisory, "status" | "message"> {
  if (!input.currentVersion) {
    return { status: "unknown", message: null };
  }
  if (!input.latestVersion) {
    return { status: "unknown", message: null };
  }
  if (input.compareVersions(input.currentVersion, input.latestVersion) < 0) {
    return {
      status: "behind_latest",
      message: PROVIDER_UPDATE_ACTION_TOAST_MESSAGE,
    };
  }
  return { status: "current", message: null };
}

export function createProviderVersionAdvisory(input: {
  readonly driver: ProviderDriverKind;
  readonly currentVersion: string | null;
  readonly latestVersion?: string | null;
  readonly checkedAt?: string | null;
  readonly maintenanceCapabilities?: ProviderMaintenanceCapabilities;
}): ServerProviderVersionAdvisory {
  const capabilities =
    input.maintenanceCapabilities ?? makeManualProviderMaintenanceCapabilities(input.driver);
  const latestVersion = input.latestVersion ?? null;
  const advisory = deriveVersionAdvisory({
    compareVersions: capabilities.compareVersions ?? compareSemverVersions,
    currentVersion: input.currentVersion,
    latestVersion,
  });

  return {
    status: advisory.status,
    currentVersion: input.currentVersion,
    latestVersion,
    updateCommand: capabilities.update?.command ?? capabilities.manualCommand ?? null,
    ...installationAdvisory(capabilities),
    canUpdate:
      (!capabilities.requireVerifiedLatestVersion || advisory.status === "behind_latest") &&
      (capabilities.update !== null || capabilities.managedUpdate !== undefined),
    checkedAt: input.checkedAt ?? null,
    message:
      advisory.status === "behind_latest" && !capabilities.update && !capabilities.managedUpdate
        ? "Use the tool that installed this provider to update it on this machine."
        : advisory.message,
  };
}

const fetchNpmLatestVersion = Effect.fn("fetchNpmLatestVersion")(function* (packageName: string) {
  const client = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.get(
    `https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`,
  ).pipe(HttpClientRequest.setHeader("accept", "application/json"));
  const response = yield* client.execute(request).pipe(
    Effect.timeoutOption(LATEST_VERSION_TIMEOUT_MS),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(response)) {
    return null;
  }
  const httpResponse = response.value;
  if (httpResponse.status < 200 || httpResponse.status >= 300) {
    return null;
  }
  const payload = yield* httpResponse.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(NpmLatestVersionResponse)),
    Effect.orElseSucceed(() => null),
  );
  return payload ? nonEmptyString(payload.version) : null;
});

// Homebrew cask/formula versions lag the npm registry, so a Homebrew-managed
// install must be compared against what `brew upgrade` can actually deliver —
// otherwise the advisory pins an unreachable npm version and the update prompt
// never clears. Tapped formulae (e.g. `tap/owner/name`) aren't served by the
// public API; those resolve to null (status "unknown", no false prompt).
function homebrewVersionToSemver(raw: string | null | undefined): string | null {
  const value = nonEmptyString(raw ?? null);
  if (!value) {
    return null;
  }
  // Cask versions can carry a revision/build suffix like "2.1.153,abc123".
  const [head] = value.split(/[,_:]/, 1);
  return nonEmptyString(head ?? null);
}

const fetchHomebrewLatestVersion = Effect.fn("fetchHomebrewLatestVersion")(function* (
  token: string,
) {
  const client = yield* HttpClient.HttpClient;
  const requestJson = (url: string) =>
    client
      .execute(
        HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("accept", "application/json")),
      )
      .pipe(
        Effect.timeoutOption(LATEST_VERSION_TIMEOUT_MS),
        Effect.orElseSucceed(() => Option.none()),
      );

  const encoded = encodeURIComponent(token);
  const caskResponse = yield* requestJson(`https://formulae.brew.sh/api/cask/${encoded}.json`);
  if (Option.isSome(caskResponse)) {
    const httpResponse = caskResponse.value;
    if (httpResponse.status >= 200 && httpResponse.status < 300) {
      const payload = yield* httpResponse.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(HomebrewCaskResponse)),
        Effect.orElseSucceed(() => null),
      );
      const version = homebrewVersionToSemver(payload?.version);
      if (version) {
        return version;
      }
    }
  }

  const formulaResponse = yield* requestJson(
    `https://formulae.brew.sh/api/formula/${encoded}.json`,
  );
  if (Option.isSome(formulaResponse)) {
    const httpResponse = formulaResponse.value;
    if (httpResponse.status >= 200 && httpResponse.status < 300) {
      const payload = yield* httpResponse.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(HomebrewFormulaResponse)),
        Effect.orElseSucceed(() => null),
      );
      const version = homebrewVersionToSemver(payload?.versions?.stable);
      if (version) {
        return version;
      }
    }
  }

  return null;
});

interface LatestVersionSource {
  readonly cacheKey: string;
  readonly fetch: Effect.Effect<string | null, never, HttpClient.HttpClient>;
}

function resolveLatestVersionSource(
  capabilities: ProviderMaintenanceCapabilities,
): LatestVersionSource | null {
  const update = capabilities.update;
  if (update?.executable === "brew") {
    const token = update.args[update.args.length - 1];
    if (!token) {
      return null;
    }
    return { cacheKey: `brew:${token}`, fetch: fetchHomebrewLatestVersion(token) };
  }

  const packageName = capabilities.packageName;
  if (!packageName) {
    return null;
  }
  return { cacheKey: `npm:${packageName}`, fetch: fetchNpmLatestVersion(packageName) };
}

export const resolveLatestProviderVersion = Effect.fn("resolveLatestProviderVersion")(function* (
  maintenanceCapabilities: ProviderMaintenanceCapabilities,
  options?: { readonly fresh?: boolean },
) {
  if (maintenanceCapabilities.lookupLatestVersion)
    return yield* maintenanceCapabilities.lookupLatestVersion(options?.fresh);
  if (maintenanceCapabilities.latestVersion !== undefined)
    return maintenanceCapabilities.latestVersion;
  if (maintenanceCapabilities.requireVerifiedLatestVersion) return null;
  const source = resolveLatestVersionSource(maintenanceCapabilities);
  if (!source) {
    return null;
  }

  const latestVersionCache = yield* ProviderVersionCache;
  const cached = latestVersionCache.get(source.cacheKey);
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  if (!options?.fresh && cached && cached.expiresAt > now) {
    return cached.version;
  }

  // Bound the body read as well as the wait for headers.
  const version = yield* source.fetch.pipe(
    Effect.timeoutOrElse({
      duration: LATEST_VERSION_TIMEOUT_MS,
      orElse: () => Effect.succeed(null),
    }),
  );
  latestVersionCache.set(source.cacheKey, {
    expiresAt: now + (version ? LATEST_VERSION_CACHE_TTL_MS : 60_000),
    version,
  });
  return version;
});

export const enrichProviderSnapshotWithVersionAdvisory = Effect.fn(
  "enrichProviderSnapshotWithVersionAdvisory",
)(function* (
  snapshot: ServerProvider,
  maintenanceCapabilities?: ProviderMaintenanceCapabilities,
  options?: { readonly enableProviderUpdateChecks?: boolean | undefined },
) {
  const capabilities =
    maintenanceCapabilities ?? makeManualProviderMaintenanceCapabilities(snapshot.driver);
  if (
    options?.enableProviderUpdateChecks === false ||
    !snapshot.enabled ||
    !snapshot.installed ||
    !snapshot.version
  ) {
    return {
      ...snapshot,
      versionAdvisory: createProviderVersionAdvisory({
        driver: snapshot.driver,
        currentVersion: snapshot.version,
        checkedAt: snapshot.checkedAt,
        maintenanceCapabilities: capabilities,
      }),
    };
  }

  const latestVersion = yield* resolveLatestProviderVersion(capabilities);
  return {
    ...snapshot,
    versionAdvisory: createProviderVersionAdvisory({
      driver: snapshot.driver,
      currentVersion: snapshot.version,
      latestVersion,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
      maintenanceCapabilities: capabilities,
    }),
  };
});
