// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest or free-space query.
// Discovery and managed update checks adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import {
  ProviderDriverKind,
  type ProviderInstallState,
  type ServerProviderCompatibilityAdvisory,
} from "@tabs/contracts";
import { cliArchiveTarCommand, cliArchiveTarEnvironment } from "@tabs/shared/cliRelease";
import { compareSemverVersions } from "@tabs/shared/semver";
import { resolveCommandPath, resolveSpawnCommand } from "@tabs/shared/shell";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessExecutablePath,
  HostProcessHomeDirectory,
  HostProcessPlatform,
} from "@tabs/shared/hostProcess";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
import * as ChildProcess from "effect/unstable/process/ChildProcess";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import type * as NodeStream from "node:stream";
import * as Yauzl from "yauzl";

import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import { stripAppImageRuntimeEnv } from "./appImageRuntimeEnv.ts";
import {
  isLauncherExecutable,
  localBinaryFingerprint,
  makeLocalBinaryProbeCache,
} from "./localBinaryProbe.ts";
import { selectManagedRelease } from "./managedRelease.ts";
import { BUNDLED_MODEL_MANIFEST, ModelManifest } from "./ModelManifest.ts";
import { withVendorCliInstallPath } from "./ProviderInstanceEnvironment.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";
import { installerEnvironment } from "./providerInstallationIdentity.ts";
import { makeAntigravityAcpRuntime } from "./acp/AntigravityAcpSupport.ts";
import {
  prepareAntigravityProfile,
  buildAntigravityAcpSpawnInput,
} from "./antigravityAuthSupport.ts";
import {
  ANTIGRAVITY_CLI_MANIFEST_BASE,
  antigravityCliTarget,
  parseAntigravityCliRelease,
  type AntigravityCliReleaseAsset,
} from "./antigravityCliRelease.ts";
import {
  resolveAntigravityReleaseAsset,
  type AntigravityReleaseAsset,
} from "./antigravityRelease.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES = 512 * 1024 * 1024;
const MANIFEST_TIMEOUT = "10 seconds";
const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
const PROBE_MAX_OUTPUT_BYTES = 16 * 1024;
// Earlier agy releases only offer the full ACP model list to allowlisted editors.
const MIN_CLI_VERSION = "1.5.1";
const DOWNLOAD_TIMEOUT = "45 minutes";
const VALIDATION_TIMEOUT = "90 seconds";
const FREE_SPACE_MARGIN = 256 * 1024 * 1024;
const RECORD_MAX_BYTES = 8 * 1024;
const RELEASE_RECORD = ".install-complete.json";

const ReleaseId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const ActiveRelease = Schema.Struct({ releaseId: ReleaseId });
const InstalledRelease = Schema.Struct({
  releaseId: ReleaseId,
  version: Schema.String,
  executable: Schema.Struct({ name: Schema.String, bytes: Schema.Number }),
  // Null for the standalone `agy` CLI, which embeds the harness.
  harness: Schema.NullOr(Schema.Struct({ name: Schema.String, bytes: Schema.Number })),
});
type InstalledRelease = typeof InstalledRelease.Type;
const encodeActiveRelease = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
const encodeInstalledRelease = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));

export class AntigravityInstallationError extends Schema.TaggedError<AntigravityInstallationError>()(
  "AntigravityInstallationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message() {
    return this.detail;
  }
}
const isInstallationError = Schema.is(AntigravityInstallationError);

export interface AntigravityExecutable {
  readonly executablePath: string;
  /** Null for the `agy` CLI, which embeds the harness and runs as `agy acp`. */
  readonly harnessPath: string | null;
  readonly source: "override" | "managed" | "path";
  readonly version: string | null;
  readonly managedVersionDirectory: string | null;
}

interface AntigravityInstallationService {
  readonly managedDirectory: string;
  readonly compatibility: (
    version: string,
  ) => Effect.Effect<ServerProviderCompatibilityAdvisory | undefined>;
  /** Only automatically runnable external agy launchers. Never returns a managed release. */
  readonly resolveCompatiblePath: (
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable | null, AntigravityInstallationError>;
  readonly resolve: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError>;
  /** Hold the lease until the spawned process has exited. */
  readonly acquire: (
    binaryPath?: string,
    environment?: NodeJS.ProcessEnv,
  ) => Effect.Effect<AntigravityExecutable, AntigravityInstallationError, Scope.Scope>;
  readonly start: Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly startUpdate: (
    expectedVersion: string,
  ) => Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly checkForUpdate: Effect.Effect<void>;
  readonly invalidateUpdateCheck: Effect.Effect<void>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, AntigravityInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, AntigravityInstallationError>;
}

export class AntigravityInstallation extends Context.Service<
  AntigravityInstallation,
  AntigravityInstallationService
>()("tabs/provider/AntigravityInstallation") {
  static readonly layer = Layer.effect(
    AntigravityInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const settings = yield* Effect.serviceOption(ServerSettingsService);
      return yield* makeAntigravityInstallation({
        baseDir: config.baseDir,
        updateChecksEnabled: Option.isSome(settings)
          ? settings.value.getSettings.pipe(
              Effect.map((value) => value.enableProviderUpdateChecks),
              Effect.orElseSucceed(() => false),
            )
          : Effect.succeed(false),
      });
    }),
  );
}

export interface AntigravityInstallationOptions {
  readonly baseDir: string;
  /** Pins one release (tests); skips the CLI manifest lookup. */
  readonly releaseAsset?: AntigravityReleaseAsset | AntigravityCliReleaseAsset | null;
  readonly updateChecksEnabled?: Effect.Effect<boolean>;
  readonly validate?: (
    executable: AntigravityExecutable,
    expectedVersion: string,
  ) => Effect.Effect<void, AntigravityInstallationError, Scope.Scope>;
}

const installationError = (operation: string, detail: string, cause?: unknown) =>
  new AntigravityInstallationError({
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);

function executableNames(platform: NodeJS.Platform) {
  return platform === "win32"
    ? { executable: "agy_acp_server.exe", harness: "localharness_external.exe" }
    : { executable: "agy_acp_server.par", harness: "localharness_external" };
}

/** Antigravity CLI 1.5.0+ serves ACP itself (`agy acp`), so it has no `localharness_external` sibling. */
function isAntigravityCli(...candidates: ReadonlyArray<string>) {
  return candidates.some((candidate) =>
    /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/iu.test(candidate.split(/[\\/]/u).at(-1) ?? ""),
  );
}

function parseAntigravityCliVersion(output: string): string | null {
  return (
    /^(?:v|agy_acp_server_)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(output.trim())?.[1] ?? null
  );
}

function isRunning(state: ProviderInstallState) {
  return (
    state.phase === "downloading" || state.phase === "extracting" || state.phase === "verifying"
  );
}

/** Open only a verified local archive. Entries stay lazy and extraction stays bounded. */
const openArchive = Effect.fn("AntigravityInstallation.openArchive")(function* (
  archivePath: string,
) {
  const opened = yield* Effect.acquireRelease(
    Effect.callback<
      {
        readonly zip: Yauzl.ZipFile;
        readonly error: () => AntigravityInstallationError | undefined;
        readonly close: Effect.Effect<void>;
      },
      AntigravityInstallationError
    >((resume) => {
      Yauzl.open(
        archivePath,
        { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true },
        (error, zip) => {
          if (error || !zip) {
            resume(
              Effect.fail(
                installationError("extract", "Could not open the verified archive.", error),
              ),
            );
            return;
          }
          let closed = false;
          let archiveError: AntigravityInstallationError | undefined;
          zip.on("close", () => {
            closed = true;
          });
          zip.on("error", (cause: unknown) => {
            archiveError = installationError("extract", "The archive could not be read.", cause);
          });
          resume(
            Effect.succeed({
              zip,
              error: () => archiveError,
              close: Effect.callback<void>((finish) => {
                if (closed) {
                  finish(Effect.void);
                  return;
                }
                const onClose = () => {
                  zip.removeListener("error", onError);
                  finish(Effect.void);
                };
                const onError = (cause: unknown) => {
                  zip.removeListener("close", onClose);
                  finish(
                    Effect.die(installationError("extract", "Could not close the archive.", cause)),
                  );
                };
                zip.once("close", onClose);
                zip.once("error", onError);
                zip.close();
              }),
            }),
          );
        },
      );
    }),
    (opened) => opened.close,
  );

  const next = Effect.callback<Yauzl.Entry | null, AntigravityInstallationError>((resume) => {
    const existingError = opened.error();
    if (existingError) {
      resume(Effect.fail(existingError));
      return;
    }
    const cleanup = () => {
      opened.zip.removeListener("entry", onEntry);
      opened.zip.removeListener("end", onEnd);
      opened.zip.removeListener("error", onError);
    };
    const onEntry = (entry: Yauzl.Entry) => {
      cleanup();
      resume(Effect.succeed(entry));
    };
    const onEnd = () => {
      cleanup();
      resume(Effect.succeed(null));
    };
    const onError = (cause: unknown) => {
      cleanup();
      resume(Effect.fail(installationError("extract", "The archive could not be read.", cause)));
    };
    opened.zip.once("entry", onEntry);
    opened.zip.once("end", onEnd);
    opened.zip.once("error", onError);
    opened.zip.readEntry();
    return Effect.sync(cleanup);
  });

  const streamEntry = (entry: Yauzl.Entry) =>
    Effect.acquireRelease(
      Effect.callback<NodeStream.Readable, AntigravityInstallationError>((resume) => {
        opened.zip.openReadStream(entry, (cause, readable) => {
          resume(
            cause || !readable
              ? Effect.fail(
                  installationError("extract", "Could not read an archive member.", cause),
                )
              : Effect.succeed(readable),
          );
        });
      }),
      (readable) =>
        Effect.sync(() => {
          readable.destroy();
        }),
    );
  return { entryCount: opened.zip.entryCount, next, streamEntry };
});

export const makeAntigravityInstallation = Effect.fn("AntigravityInstallation.make")(function* (
  options: AntigravityInstallationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcessPlatform;
  const arch = yield* HostProcessArchitecture;
  // Both the disposable validation profile and archive tools must be isolated
  // from the host's credentials, shell hooks and bundled AppImage libraries.
  const environment: NodeJS.ProcessEnv = installerEnvironment(yield* HostProcessEnvironment);
  const home = yield* HostProcessHomeDirectory;
  const manifest = yield* Effect.serviceOption(ModelManifest);
  const currentManifest = Option.isSome(manifest)
    ? manifest.value.current
    : Effect.succeed(BUNDLED_MODEL_MANIFEST);
  const runtimeExecutablePath = yield* HostProcessExecutablePath;
  // The legacy 1.1.1 ACP server stays as the fallback when no CLI manifest is reachable.
  const legacyAsset =
    options.releaseAsset === undefined
      ? resolveAntigravityReleaseAsset(platform, arch)
      : options.releaseAsset !== null && "sha256" in options.releaseAsset
        ? options.releaseAsset
        : null;
  let cliAsset: AntigravityCliReleaseAsset | null =
    options.releaseAsset !== undefined &&
    options.releaseAsset !== null &&
    "sha512" in options.releaseAsset
      ? options.releaseAsset
      : null;
  const cliSupported =
    options.releaseAsset === undefined && antigravityCliTarget(platform, arch) !== null;
  const currentAsset = () => cliAsset ?? legacyAsset;
  const supported = cliSupported || legacyAsset !== null || cliAsset !== null;
  const names = executableNames(platform);
  const managedDirectory = path.join(
    options.baseDir,
    "tools",
    "antigravity-acp",
    `${platform}-${arch}`,
  );
  const versionsDirectory = path.join(managedDirectory, "versions");
  const activePath = path.join(managedDirectory, "active.json");
  const localProbeCache = makeLocalBinaryProbeCache({
    // A PATH-only installation must never be removable as a managed installation.
    probePath: path.join(options.baseDir, "tools", "antigravity-local-probe.json"),
    fs,
    path,
  });
  const gate = yield* Semaphore.make(1);
  const refreshLock = yield* Semaphore.make(1);
  const leases = new Map<string, number>();
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: legacyAsset?.archiveBytes ?? null,
    version: currentAsset()?.version ?? null,
    installedVersion: null,
    source: null,
    executablePath: null,
    canRemove: false,
    message: null,
  });

  const compatibility = Effect.fn("AntigravityInstallation.compatibility")(function* (
    version: string,
  ) {
    return (
      resolveProviderCompatibility((yield* currentManifest).compatibility, DRIVER, version) ??
      resolveProviderCompatibility(BUNDLED_MODEL_MANIFEST.compatibility, DRIVER, version)
    );
  });

  const eligible = Effect.fn("AntigravityInstallation.eligible")(function* (
    version: string,
    cli: boolean,
  ) {
    if (
      cli &&
      (!parseAntigravityCliVersion(version) || compareSemverVersions(version, MIN_CLI_VERSION) < 0)
    )
      return false;
    const status = (yield* compatibility(version))?.status;
    return status !== "broken" && status !== "unsupported";
  });

  const ensureEligible = Effect.fn("AntigravityInstallation.ensureEligible")(function* (
    version: string,
    cli: boolean,
  ) {
    if (!(yield* eligible(version, cli))) {
      return yield* installationError(
        "verify",
        `Antigravity ${version} is incompatible with Tabs. Check for an updated runtime.`,
      );
    }
  });

  const readRecord = Effect.fn("AntigravityInstallation.readRecord")(function* <A>(
    filePath: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(filePath);
    if (info.type !== "File" || Number(info.size) > RECORD_MAX_BYTES) {
      return yield* installationError(
        "resolve",
        "The managed runtime record is invalid. Reinstall Antigravity.",
      );
    }
    const contents = yield* fs.readFileString(filePath);
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(contents);
  });

  const executableFile = Effect.fn("AntigravityInstallation.executableFile")(function* (
    filePath: string,
    bytes?: number,
  ) {
    const info = yield* fs.stat(filePath).pipe(Effect.option);
    return (
      Option.isSome(info) &&
      info.value.type === "File" &&
      (bytes === undefined || Number(info.value.size) === bytes) &&
      (platform === "win32" || (info.value.mode & 0o111) !== 0)
    );
  });

  const completedRelease = Effect.fn("AntigravityInstallation.completedRelease")(function* (
    releaseId: string,
  ) {
    const directory = path.join(versionsDirectory, releaseId);
    const record = yield* readRecord(path.join(directory, RELEASE_RECORD), InstalledRelease);
    if (
      record.releaseId !== releaseId ||
      (record.harness === null
        ? record.executable.name !== (platform === "win32" ? "agy.exe" : "antigravity")
        : record.executable.name !== names.executable || record.harness.name !== names.harness) ||
      !Number.isSafeInteger(record.executable.bytes) ||
      record.executable.bytes <= 0 ||
      (record.harness !== null &&
        (!Number.isSafeInteger(record.harness.bytes) || record.harness.bytes <= 0)) ||
      !record.version.trim() ||
      !(yield* executableFile(
        path.join(directory, record.executable.name),
        record.executable.bytes,
      )) ||
      (record.harness !== null &&
        !(yield* executableFile(path.join(directory, record.harness.name), record.harness.bytes)))
    ) {
      return yield* installationError(
        "resolve",
        "The managed Antigravity runtime is incomplete. Reinstall it.",
      );
    }
    return {
      executablePath: path.join(directory, record.executable.name),
      harnessPath: record.harness === null ? null : path.join(directory, record.harness.name),
      source: "managed",
      version: record.version,
      managedVersionDirectory: directory,
    } satisfies AntigravityExecutable;
  });

  const readManaged = Effect.gen(function* () {
    if (!(yield* fs.exists(activePath))) return null;
    const active = yield* readRecord(activePath, ActiveRelease);
    return yield* completedRelease(active.releaseId);
  });

  const holdsManagedRuntime = Effect.gen(function* () {
    if (!(yield* fs.exists(managedDirectory))) return false;
    const entries = yield* fs.readDirectory(managedDirectory);
    if (entries.some((entry) => entry !== "versions")) return true;
    return entries.includes("versions") && (yield* fs.readDirectory(versionsDirectory)).length > 0;
  }).pipe(Effect.orElseSucceed(() => true));

  // Only the managed pointer participates in selecting updates. A user's PATH agy may shadow it.
  const managedPlan = Effect.gen(function* () {
    const installed = yield* readManaged;
    const usable =
      installed !== null && (yield* eligible(installed.version, installed.harnessPath === null));
    let asset = currentAsset();
    if (asset && !(yield* eligible(asset.version, "sha512" in asset))) asset = null;
    if (installed?.harnessPath === null) {
      // The paired legacy ZIP has a non-semver tag. It can never replace a standalone CLI.
      asset =
        asset && "sha512" in asset ? selectManagedRelease(installed.version, asset, null) : null;
    }
    const version = asset?.version ?? (usable ? installed.version : null);
    const totalBytes = asset && "archiveBytes" in asset ? asset.archiveBytes : null;
    const installedVersion = installed?.version ?? null;
    const executablePath = installed?.executablePath ?? null;
    const canRemove = installed !== null || (yield* holdsManagedRuntime);
    const current = yield* SubscriptionRef.get(state);
    // active.json may have changed in a different server. Avoid publishing duplicate snapshots.
    if (
      !isRunning(current) &&
      (current.version !== version ||
        current.installedVersion !== installedVersion ||
        current.executablePath !== executablePath ||
        current.canRemove !== canRemove ||
        current.totalBytes !== totalBytes)
    ) {
      yield* SubscriptionRef.update(state, (value) =>
        value !== current
          ? value
          : {
              ...value,
              version,
              installedVersion,
              executablePath,
              canRemove,
              totalBytes,
              source: installed ? ("managed" as const) : null,
            },
      );
    }
    return { installed, usable, asset };
  });

  const fromExternal = Effect.fn("AntigravityInstallation.fromExternal")(function* (
    candidate: string,
    source: "override" | "path",
  ) {
    if (!(yield* executableFile(candidate))) return null;
    const executablePath = yield* fs.realPath(candidate);
    const directory = path.dirname(executablePath);
    const realVersions = yield* fs.realPath(versionsDirectory).pipe(Effect.option);
    if (
      Option.isSome(realVersions) &&
      path.dirname(directory) === realVersions.value &&
      /^[a-f0-9]{64}$/u.test(path.basename(directory))
    ) {
      const installed = yield* completedRelease(path.basename(directory));
      return { ...installed, source } satisfies AntigravityExecutable;
    }
    // Keep launcher symlinks intact: version-manager shims dispatch by their invoked name.
    if (isAntigravityCli(candidate, executablePath)) {
      return {
        executablePath: candidate,
        harnessPath: null,
        source,
        version: null,
        managedVersionDirectory: null,
      } satisfies AntigravityExecutable;
    }
    const harnessPath = path.join(directory, names.harness);
    if (!(yield* executableFile(harnessPath))) return null;
    return {
      executablePath,
      harnessPath,
      source,
      version: null,
      managedVersionDirectory: null,
    } satisfies AntigravityExecutable;
  });

  const commandCandidates = Effect.fn("AntigravityInstallation.commandCandidates")(function* (
    command: string,
    processEnvironment: NodeJS.ProcessEnv,
  ) {
    // This API also accepts environments supplied directly by a caller. Clean
    // the search path before choosing which executable to probe.
    const env = stripAppImageRuntimeEnv(processEnvironment);
    const windows = platform === "win32";
    const read = (name: string) => {
      const key = windows ? Object.keys(env).findLast((key) => key.toUpperCase() === name) : name;
      return key ? env[key] : undefined;
    };
    const direct = path.isAbsolute(command) || command.includes("/") || command.includes("\\");
    const paths = direct
      ? [path.resolve(command)]
      : (read("PATH") ?? "")
          .split(windows ? ";" : ":")
          .map((entry) => (windows ? entry.trim().replace(/^"|"$/gu, "") : entry))
          .filter(Boolean)
          .map((entry) => path.resolve(entry, command));
    // Preserve spaces and quotes in POSIX paths. Resolve each Windows entry separately so
    // one unusable executable cannot hide a later launcher, respecting PATHEXT.
    const candidates = new Set(paths);
    if (!windows) return [...candidates];
    const resolved: string[] = [];
    const extensions = read("PATHEXT");
    for (const candidate of candidates) {
      const result = yield* resolveCommandPath(candidate, {
        env: extensions ? { PATHEXT: extensions } : {},
      }).pipe(
        Effect.provideService(HostProcessPlatform, platform),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.option,
      );
      if (Option.isSome(result)) resolved.push(result.value);
    }
    return resolved;
  });

  const runExternalProbeCommand = Effect.fn("AntigravityInstallation.runExternalProbeCommand")(
    function* (
      executablePath: string,
      args: ReadonlyArray<string>,
      spawnEnv: Record<string, string>,
      collectStdout: boolean,
    ) {
      const resolved = yield* resolveSpawnCommand(executablePath, args, { env: spawnEnv }).pipe(
        Effect.provideService(HostProcessPlatform, platform),
      );
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          env: spawnEnv,
          extendEnv: false,
          shell: resolved.shell,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          // Escalate past SIGTERM so a hung PATH binary cannot stall scoped cleanup or hold `gate`.
          forceKillAfter: "1 second",
        }),
      );
      return yield* Effect.all(
        [
          collectStdout
            ? collectUint8StreamText({
                stream: child.stdout,
                maxBytes: PROBE_MAX_OUTPUT_BYTES,
              }).pipe(
                Effect.map((result) =>
                  result.truncated || result.invalidUtf8 ? null : result.text,
                ),
              )
            : Stream.runDrain(child.stdout).pipe(Effect.as("")),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
    },
    Effect.scoped,
    Effect.timeoutOption("5 seconds"),
    Effect.map((result) =>
      Option.isSome(result) && result.value[1] === 0 ? result.value[0] : null,
    ),
    // Node can throw ENOEXEC synchronously when an unrelated file is named agy.
    Effect.catchDefect(() => Effect.succeed(null)),
    Effect.orElseSucceed(() => null),
  );

  const probeCli = Effect.fn("AntigravityInstallation.probeCli")(
    function* (candidate: string, processEnvironment: NodeJS.ProcessEnv) {
      if (!(yield* executableFile(candidate))) return null;
      const realExecutablePath = yield* fs.realPath(candidate);
      const root = yield* fs
        .realPath(managedDirectory)
        .pipe(Effect.orElseSucceed(() => managedDirectory));
      if (
        realExecutablePath.startsWith(`${root}${path.sep}`) ||
        !isAntigravityCli(candidate, realExecutablePath)
      )
        return null;
      const info = yield* fs.stat(realExecutablePath);
      const launcher = yield* isLauncherExecutable({ realExecutablePath, platform, fs, path });
      // Avoid injecting credentials or shell hooks into a CLI we have not validated.
      const env = {
        ...installerEnvironment(processEnvironment),
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      };
      const envHash = NodeCrypto.createHash("sha256")
        .update(JSON.stringify(Object.entries(env).toSorted()))
        .digest("hex");
      const fingerprint = localBinaryFingerprint({ realExecutablePath, info, extra: envHash });
      const version = yield* localProbeCache.probe({
        executablePath: candidate,
        cacheKey: `${candidate}\0${envHash}`,
        fingerprint,
        persists: !launcher,
        run: Effect.gen(function* () {
          const output = yield* runExternalProbeCommand(candidate, ["--version"], env, true);
          const parsed = output === null ? null : parseAntigravityCliVersion(output);
          if (!parsed || !(yield* eligible(parsed, true))) return null;
          const help = yield* runExternalProbeCommand(candidate, ["acp", "--help"], env, false);
          return help === null ? null : parsed;
        }),
      });
      // Compatibility policy can change while probing or while a native version is cached.
      if (version === null || !(yield* eligible(version, true))) return null;
      return {
        executablePath: candidate,
        harnessPath: null,
        source: "path",
        version,
        managedVersionDirectory: null,
      } satisfies AntigravityExecutable;
    },
    Effect.orElseSucceed(() => null),
  );

  const resolveCompatiblePath = Effect.fn("AntigravityInstallation.resolveCompatiblePath")(
    function* (processEnvironment = environment) {
      // Respect isolated environments with no home instead of borrowing the desktop user's.
      const env = (platform === "win32" ? processEnvironment.USERPROFILE : processEnvironment.HOME)
        ? yield* withVendorCliInstallPath(processEnvironment).pipe(
            Effect.provideService(HostProcessPlatform, platform),
            Effect.provideService(HostProcessHomeDirectory, home),
          )
        : processEnvironment;
      for (const candidate of yield* commandCandidates("agy", env)) {
        const executable = yield* probeCli(candidate, env);
        if (executable) return executable;
      }
      return null;
    },
  );

  const resolve: AntigravityInstallationService["resolve"] = Effect.fn(
    "AntigravityInstallation.resolve",
  )(
    function* (binaryPath?: string, processEnvironment = environment) {
      const override = binaryPath?.trim();
      if (override) {
        const expanded = /^~[\\/]/u.test(override) ? path.join(home, override.slice(2)) : override;
        const candidates = yield* commandCandidates(expanded, processEnvironment);
        for (const candidate of candidates) {
          const selected = yield* fromExternal(candidate, "override");
          if (selected) return selected;
        }
        return yield* installationError(
          "resolve",
          "The custom Antigravity executable is missing or not executable, or it needs a localharness_external sibling. The agy CLI does not.",
        );
      }
      const cli = yield* resolveCompatiblePath(processEnvironment);
      if (cli) return cli;
      const { installed, usable } = yield* managedPlan;
      if (installed && usable) return installed;
      for (const candidate of yield* commandCandidates(names.executable, processEnvironment)) {
        const selected = yield* fromExternal(candidate, "path");
        if (selected && !selected.managedVersionDirectory) return selected;
      }
      if (installed) {
        return yield* installationError(
          "resolve",
          `Antigravity ${installed.version} is incompatible with Tabs. Update the managed runtime.`,
        );
      }
      return yield* installationError(
        "resolve",
        supported
          ? "Antigravity is not installed. Install it in this environment or set a custom executable path."
          : `Google does not publish an Antigravity runtime for ${platform}-${arch}. Use a supported environment or a custom executable.`,
      );
    },
    Effect.mapError(
      wrapFailure(
        "resolve",
        "Could not read the Antigravity installation. Reinstall it or set a custom executable path.",
      ),
    ),
  );

  const acquire = (binaryPath?: string, processEnvironment?: NodeJS.ProcessEnv) =>
    Effect.acquireRelease(
      gate.withPermit(
        Effect.gen(function* () {
          const executable = yield* resolve(binaryPath, processEnvironment);
          const directory = executable.managedVersionDirectory;
          if (directory) leases.set(directory, (leases.get(directory) ?? 0) + 1);
          return executable;
        }),
      ),
      (executable) =>
        gate.withPermit(
          Effect.sync(() => {
            const directory = executable.managedVersionDirectory;
            if (!directory) return;
            const remaining = (leases.get(directory) ?? 1) - 1;
            if (remaining > 0) leases.set(directory, remaining);
            else leases.delete(directory);
          }),
        ),
    );

  const validate =
    options.validate ??
    Effect.fn("AntigravityInstallation.validate")(
      function* (executable: AntigravityExecutable, expectedVersion: string) {
        const profileDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-antigravity-validate-",
        });
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          baseEnv: environment,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        const runtime = yield* makeAntigravityAcpRuntime({
          spawn: buildAntigravityAcpSpawnInput({
            installation: executable,
            profile,
            cwd: profileDirectory,
            baseEnv: environment,
          }),
          cwd: profileDirectory,
          childProcessSpawner: spawner,
          clientInfo: { name: "tabs", version: "0.0.0" },
          ...(executable.harnessPath === null ? { cliVersion: expectedVersion } : {}),
          antigravitySettings: { binaryPath: executable.executablePath },
          environment,
          profileDirectory,
        });
        const initialized = yield* runtime.initialize();
        if (
          (executable.harnessPath === null
            ? initialized.agentInfo?.name !== "Antigravity ACP Server"
            : initialized.agentInfo?.name !== "antigravity-acp") ||
          initialized.agentInfo?.version !== expectedVersion ||
          (initialized.protocolVersion !== 1 && initialized.protocolVersion !== 2) ||
          initialized.agentCapabilities?.loadSession !== true ||
          !initialized.agentCapabilities.sessionCapabilities?.resume ||
          !initialized.agentCapabilities.auth?.logout ||
          !initialized.authMethods?.some((method) => method.id === "oauth-personal")
        ) {
          return yield* installationError(
            "verify",
            "The downloaded runtime did not identify as the expected Google Antigravity release.",
          );
        }
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Crypto.Crypto, crypto),
      Effect.provideService(HostProcessPlatform, platform),
      Effect.provideService(HostProcessArchitecture, arch),
      Effect.provideService(HostProcessEnvironment, environment),
      Effect.provideService(HostProcessExecutablePath, runtimeExecutablePath),
      Effect.mapError(
        wrapFailure(
          "verify",
          "The downloaded Antigravity runtime could not start in this environment.",
        ),
      ),
    );

  const runValidation = (executable: AntigravityExecutable, expectedVersion: string) =>
    Effect.acquireUseRelease(
      Effect.forkScoped(validate(executable, expectedVersion).pipe(Effect.scoped)),
      (fiber) => Fiber.join(fiber).pipe(Effect.timeout(VALIDATION_TIMEOUT)),
      (fiber) => Fiber.interrupt(fiber).pipe(Effect.asVoid),
    ).pipe(Effect.scoped);

  const install = Effect.fn("AntigravityInstallation.install")(
    function* (
      asset: AntigravityReleaseAsset | AntigravityCliReleaseAsset,
      previousPath: string | null,
    ) {
      const cli = "sha512" in asset;
      yield* ensureEligible(asset.version, cli);
      // Existing installation records use 64-character IDs, including native SHA-512 prefixes.
      const releaseId = cli ? asset.sha512.slice(0, 64) : asset.sha256;
      const archiveBytes = cli ? null : asset.archiveBytes;
      const report = (phase: ProviderInstallState["phase"], message: string | null) =>
        SubscriptionRef.update(state, (current) => ({ ...current, phase, message }));
      yield* fs.makeDirectory(versionsDirectory, { recursive: true });
      yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      const destination = path.join(versionsDirectory, releaseId);
      const activate = Effect.fn("AntigravityInstallation.activate")(
        function* () {
          const pointerDirectory = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: "active.json.",
          });
          const pointerPath = path.join(pointerDirectory, "contents.tmp");
          yield* fs.writeFileString(pointerPath, yield* encodeActiveRelease({ releaseId }), {
            flag: "wx",
            mode: 0o600,
          });
          // Do not silently replace a newer install made by another server during validation.
          const active = yield* readManaged;
          if ((active?.executablePath ?? null) !== previousPath) {
            return yield* installationError(
              "activate",
              "The managed Antigravity installation changed. Check for updates and try again.",
            );
          }
          yield* ensureEligible(asset.version, cli);
          yield* fs.rename(pointerPath, activePath);
          // The pointer commits the install. Later temp cleanup cannot undo it.
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                phase: "succeeded",
                installedVersion: asset.version,
                source: "managed",
                executablePath: path.join(destination, asset.executable.name),
                message: null,
              }) satisfies ProviderInstallState,
          );
        },
        Effect.scoped,
        Effect.mapError(
          wrapFailure(
            "activate",
            "Could not activate Antigravity. The previous runtime is unchanged. Check for locked files and try again.",
          ),
        ),
        Effect.uninterruptible,
      );

      if (yield* fs.exists(destination)) {
        const existing = yield* completedRelease(releaseId);
        if (existing.version !== asset.version) {
          return yield* installationError(
            "verify",
            "The existing managed release has the wrong version. Remove it before reinstalling.",
          );
        }
        yield* report("verifying", "Checking the installed runtime.");
        yield* runValidation(existing, asset.version);
        yield* activate();
        return;
      }

      const available = yield* Effect.tryPromise(() =>
        NodeFSP.statfs(versionsDirectory, { bigint: true }),
      ).pipe(Effect.option);
      const required = cli
        ? MAX_DOWNLOAD_BYTES + MAX_EXECUTABLE_BYTES + FREE_SPACE_MARGIN
        : asset.archiveBytes + asset.executable.bytes + asset.harness.bytes + FREE_SPACE_MARGIN;
      if (
        Option.isSome(available) &&
        available.value.bavail * available.value.bsize < BigInt(required)
      ) {
        return yield* installationError(
          "download",
          `Antigravity needs at least ${Math.ceil(required / 1024 / 1024)} MiB of free space to install.`,
        );
      }
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: versionsDirectory,
        prefix: ".install-",
      });
      const archivePath = path.join(staging, "download.zip");
      const pairDirectory = path.join(staging, "runtime");
      yield* fs.makeDirectory(pairDirectory);
      const hash = NodeCrypto.createHash(cli ? "sha512" : "sha256");
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      yield* Effect.gen(function* () {
        const response = yield* http
          .execute(HttpClientRequest.get(asset.url))
          .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
        // dl.google.com gzips the zip when the client accepts it, so
        // `content-length` is the encoded size. The decoded stream is still
        // checked against the pinned byte count and hash below.
        const contentLength = response.headers["content-length"];
        const contentEncoding = response.headers["content-encoding"]?.trim().toLowerCase();
        const identityBody = contentEncoding === undefined || contentEncoding === "identity";
        if (
          identityBody &&
          contentLength !== undefined &&
          archiveBytes !== null &&
          Number(contentLength) !== archiveBytes
        ) {
          return yield* installationError(
            "download",
            "The Antigravity download size did not match the pinned release.",
          );
        }
        yield* response.stream.pipe(
          Stream.tap((chunk) =>
            Effect.gen(function* () {
              downloadedBytes += chunk.byteLength;
              if (downloadedBytes > (archiveBytes ?? MAX_DOWNLOAD_BYTES)) {
                return yield* installationError(
                  "download",
                  "The Antigravity download exceeded its allowed size.",
                );
              }
              hash.update(chunk);
              const now = yield* Clock.currentTimeMillis;
              if (now - lastProgressAt >= 250 || downloadedBytes === archiveBytes) {
                lastProgressAt = now;
                yield* SubscriptionRef.update(state, (current) => ({
                  ...current,
                  downloadedBytes,
                }));
              }
            }),
          ),
          Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
        );
      }).pipe(Effect.timeout(DOWNLOAD_TIMEOUT));
      if (
        (archiveBytes !== null && downloadedBytes !== archiveBytes) ||
        hash.digest("hex") !== (cli ? asset.sha512 : asset.sha256)
      ) {
        return yield* installationError(
          "download",
          "The Antigravity download failed its size or checksum check. Nothing was installed.",
        );
      }

      yield* report("extracting", "Extracting the verified runtime.");
      if (cli) {
        const cliExecutablePath = path.join(pairDirectory, asset.executable.name);
        if (asset.format === "executable") {
          yield* fs.copyFile(archivePath, cliExecutablePath);
        } else {
          const tar =
            platform !== "win32" && (yield* fs.exists("/usr/bin/tar"))
              ? "/usr/bin/tar"
              : cliArchiveTarCommand(platform, environment);
          const tarOptions = {
            env: cliArchiveTarEnvironment(platform, environment),
            extendEnv: false,
            stdin: "ignore",
          } as const;
          const list = yield* spawner.string(
            ChildProcess.make(tar, ["-tzf", archivePath], tarOptions),
          );
          const types = yield* spawner.string(
            ChildProcess.make(tar, ["-tvzf", archivePath], tarOptions),
          );
          if (
            list.trim() !== asset.executable.name ||
            types.trim().split(/\r?\n/u).length !== 1 ||
            !types.startsWith("-")
          ) {
            return yield* installationError(
              "extract",
              "The Antigravity archive must contain one regular executable.",
            );
          }
          yield* Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make(tar, ["-xOzf", archivePath, asset.executable.name], {
                ...tarOptions,
                stdout: "pipe",
                stderr: "ignore",
              }),
            );
            let extractedBytes = 0;
            yield* child.stdout.pipe(
              Stream.tap((chunk) =>
                Effect.gen(function* () {
                  extractedBytes += chunk.byteLength;
                  if (extractedBytes > MAX_EXECUTABLE_BYTES)
                    return yield* installationError(
                      "extract",
                      "The Antigravity executable exceeded its size limit.",
                    );
                }),
              ),
              Stream.run(fs.sink(cliExecutablePath, { flag: "wx", mode: 0o700 })),
            );
            if ((yield* child.exitCode) !== 0 || extractedBytes === 0)
              return yield* installationError(
                "extract",
                "Could not extract the Antigravity executable.",
              );
          }).pipe(Effect.scoped);
        }
      } else
        yield* Effect.gen(function* () {
          const archive = yield* openArchive(archivePath);
          if (archive.entryCount !== 2) {
            return yield* installationError(
              "extract",
              "The archive must contain exactly the Antigravity executable and its harness.",
            );
          }
          const seen = new Set<string>();
          for (;;) {
            const entry = yield* archive.next;
            if (!entry) break;
            const expected = [asset.executable, asset.harness].find(
              (file) => file.name === entry.fileName,
            );
            const unixType = (entry.externalFileAttributes >>> 16) & 0o170000;
            if (
              !expected ||
              seen.has(entry.fileName) ||
              entry.fileName.includes("/") ||
              entry.fileName.includes("\\") ||
              (unixType !== 0 && unixType !== 0o100000) ||
              (entry.externalFileAttributes & 0x10) !== 0 ||
              (entry.generalPurposeBitFlag & 1) !== 0 ||
              ![0, 8].includes(entry.compressionMethod) ||
              entry.uncompressedSize !== expected.bytes
            ) {
              return yield* installationError(
                "extract",
                "The archive contains an unexpected, unsafe, or incorrectly sized member.",
              );
            }
            seen.add(entry.fileName);
            yield* Effect.gen(function* () {
              const readable = yield* archive.streamEntry(entry);
              let extractedBytes = 0;
              yield* EffectNodeStream.fromReadable<Uint8Array, AntigravityInstallationError>({
                evaluate: () => readable,
                onError: wrapFailure("extract", "Could not extract the Antigravity runtime."),
              }).pipe(
                Stream.tap((chunk) =>
                  Effect.gen(function* () {
                    extractedBytes += chunk.byteLength;
                    if (extractedBytes > expected.bytes) {
                      return yield* installationError(
                        "extract",
                        "An archive member exceeded its pinned size.",
                      );
                    }
                  }),
                ),
                Stream.run(
                  fs.sink(path.join(pairDirectory, entry.fileName), { flag: "wx", mode: 0o700 }),
                ),
              );
              if (extractedBytes !== expected.bytes) {
                return yield* installationError("extract", "An archive member was truncated.");
              }
            }).pipe(Effect.scoped);
          }
          if (!seen.has(asset.executable.name) || !seen.has(asset.harness.name)) {
            return yield* installationError(
              "extract",
              "The archive is missing the Antigravity executable or its harness.",
            );
          }
        }).pipe(Effect.scoped);
      yield* fs.remove(archivePath);
      const executablePath = path.join(pairDirectory, asset.executable.name);
      const harnessPath = cli ? null : path.join(pairDirectory, asset.harness.name);
      if (platform !== "win32") {
        yield* fs.chmod(executablePath, 0o755);
        if (harnessPath !== null) yield* fs.chmod(harnessPath, 0o755);
      }
      yield* report("verifying", "Checking the downloaded runtime.");
      yield* runValidation(
        {
          executablePath,
          harnessPath,
          source: "managed",
          version: asset.version,
          managedVersionDirectory: pairDirectory,
        },
        asset.version,
      );
      const record: InstalledRelease = {
        releaseId,
        version: asset.version,
        executable: cli
          ? {
              name: asset.executable.name,
              bytes: Number((yield* fs.stat(executablePath)).size),
            }
          : asset.executable,
        harness: cli ? null : asset.harness,
      };
      yield* fs.writeFileString(
        path.join(pairDirectory, RELEASE_RECORD),
        yield* encodeInstalledRelease(record),
        { flag: "wx", mode: 0o600 },
      );
      yield* fs.rename(pairDirectory, destination).pipe(
        Effect.catch((cause) =>
          completedRelease(releaseId).pipe(
            Effect.flatMap((existing) =>
              existing.version === asset.version
                ? runValidation(existing, asset.version)
                : Effect.fail(
                    installationError(
                      "activate",
                      "Another installation published a different Antigravity release.",
                    ),
                  ),
            ),
            Effect.mapError(() =>
              installationError(
                "activate",
                "Could not publish the Antigravity runtime. The previous release is unchanged. Try again.",
                cause,
              ),
            ),
          ),
        ),
      );
      yield* activate();
    },
    Effect.scoped,
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Antigravity. Check free disk space and directory access, then try again.",
      ),
    ),
  );

  let lastCliLookup: number | undefined;
  // Recheck the Google manifest on explicit installs. Passive checks coalesce and respect
  // server preferences. Offline lookups keep the last known offer and the on-disk version.
  const refreshCliRelease = (explicit: boolean) =>
    refreshLock.withPermit(
      Effect.gen(function* () {
        if (!cliSupported) return true;
        if (!explicit && !(yield* options.updateChecksEnabled ?? Effect.succeed(true)))
          return false;
        const now = yield* Clock.currentTimeMillis;
        if (
          !explicit &&
          lastCliLookup !== undefined &&
          now - lastCliLookup < UPDATE_CHECK_INTERVAL_MS
        )
          return false;
        lastCliLookup = now;
        const musl =
          platform === "linux" &&
          (yield* fs.exists(
            arch === "arm64" ? "/lib/libc.musl-aarch64.so.1" : "/lib/libc.musl-x86_64.so.1",
          ));
        const target = antigravityCliTarget(platform, arch, musl);
        const latest = yield* http.get(`${ANTIGRAVITY_CLI_MANIFEST_BASE}/${target}.json`).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) => response.json),
          Effect.map((json) => parseAntigravityCliRelease(json, platform, arch, musl)),
          Effect.timeout(MANIFEST_TIMEOUT),
          Effect.orElseSucceed(() => null),
        );
        if (latest === null) return false;
        cliAsset = latest;
        return true;
      }),
    );

  const checkForUpdate = refreshCliRelease(false).pipe(
    Effect.andThen(gate.withPermit(managedPlan)),
    Effect.ignore,
  );

  const changed = () =>
    installationError(
      "update",
      "The Antigravity installation changed. Check for updates and try again.",
    );
  const startInstallation = (expectedVersion?: string) =>
    Effect.gen(function* () {
      const initial = yield* SubscriptionRef.get(state);
      if (expectedVersion !== undefined && initial.version !== expectedVersion)
        return yield* changed();
      if (isRunning(initial)) return initial;
      const fresh = yield* refreshCliRelease(true);
      return yield* gate.withPermit(
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          if (isRunning(current)) {
            if (expectedVersion !== undefined && current.version !== expectedVersion)
              return yield* changed();
            return current;
          }
          if (!supported) {
            return yield* installationError(
              "start",
              `Google does not publish an Antigravity runtime for ${platform}-${arch}. Use a supported remote environment or a custom executable.`,
            );
          }
          const { installed, usable, asset } = yield* managedPlan;
          if (
            expectedVersion !== undefined &&
            (!fresh ||
              !installed ||
              initial.source !== "managed" ||
              initial.installedVersion !== installed.version ||
              initial.executablePath !== installed.executablePath ||
              asset?.version !== expectedVersion ||
              installed.version === expectedVersion)
          )
            return yield* changed();
          const reuse = asset === null && usable ? installed : null;
          if (asset === null && reuse === null) {
            return yield* installationError(
              "start",
              "Could not find a compatible Antigravity release. Check for updates and try again.",
            );
          }
          const operationId = yield* crypto.randomUUIDv4;
          const next: ProviderInstallState = {
            ...(yield* SubscriptionRef.get(state)),
            operationId,
            phase: asset ? "downloading" : "verifying",
            downloadedBytes: 0,
            message: asset
              ? "Downloading Google's official Antigravity runtime."
              : "Checking the installed runtime.",
          };
          yield* SubscriptionRef.set(state, next);
          const work = (
            reuse === null
              ? install(asset!, installed?.executablePath ?? null)
              : runValidation(reuse, reuse.version).pipe(
                  Effect.andThen(ensureEligible(reuse.version, reuse.harnessPath === null)),
                  Effect.andThen(
                    SubscriptionRef.update(state, (value) => ({
                      ...value,
                      phase: "succeeded" as const,
                      installedVersion: reuse.version,
                      message: null,
                    })),
                  ),
                )
          ).pipe(
            Effect.mapError(
              wrapFailure("verify", "Could not verify the installed Antigravity runtime."),
            ),
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? SubscriptionRef.updateEffect(state, (value) =>
                    Effect.gen(function* () {
                      if (value.operationId !== operationId || value.phase === "succeeded")
                        return value;
                      const error = Cause.findErrorOption(exit.cause);
                      const cancelled = Cause.hasInterruptsOnly(exit.cause);
                      const withdrawn =
                        value.version !== null &&
                        !(yield* eligible(
                          value.version,
                          asset ? "sha512" in asset : reuse?.harnessPath === null,
                        ));
                      const fallback =
                        installed &&
                        (yield* eligible(installed.version, installed.harnessPath === null))
                          ? installed.version
                          : null;
                      return {
                        ...value,
                        version: withdrawn ? fallback : value.version,
                        phase: cancelled ? "cancelled" : "failed",
                        message: cancelled
                          ? "Installation cancelled. The previous runtime is unchanged."
                          : Option.isSome(error)
                            ? error.value.detail
                            : "Could not finish the Antigravity installation. Check disk space and directory access.",
                      } satisfies ProviderInstallState;
                    }),
                  )
                : Effect.void,
            ),
            Effect.ignoreCause,
            Effect.ensuring(
              Effect.sync(() => {
                if (running?.operationId === operationId) running = undefined;
              }),
            ),
          );
          // Always yield before the heavy synchronous ZIP validation path so the
          // caller receives its operation id immediately and can cancel it.
          const fiber = yield* Effect.forkIn(
            Effect.yieldNow.pipe(Effect.andThen(Effect.interruptible(work))),
            serviceScope,
          );
          running = { operationId, fiber };
          return next;
        }).pipe(Effect.uninterruptible),
      );
    }).pipe(Effect.mapError(wrapFailure("start", "Could not start the Antigravity installation.")));

  const cancel = Effect.fn("AntigravityInstallation.cancel")(function* (operationId: string) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current.operationId !== operationId) {
          return yield* installationError(
            "cancel",
            "This installation is no longer current. Refresh its status before cancelling.",
          );
        }
        if (running?.operationId === operationId && isRunning(current)) {
          yield* Fiber.interrupt(running.fiber);
        }
        return yield* SubscriptionRef.get(state);
      }),
    );
  });

  const remove = Effect.fn("AntigravityInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases.size > 0) {
            return yield* installationError(
              "remove",
              "Stop Antigravity sessions and sign-in flows before removing its managed runtime.",
            );
          }
          const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
          if (Option.isSome(realManaged)) {
            for (const binaryPath of protectedBinaryPaths) {
              if (!binaryPath.trim()) continue;
              const selected = yield* resolve(binaryPath).pipe(Effect.option);
              if (Option.isSome(selected) && selected.value.managedVersionDirectory) {
                return yield* installationError(
                  "remove",
                  "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                );
              }
              const resolved = yield* fs.realPath(binaryPath).pipe(Effect.option);
              const candidate = Option.getOrElse(resolved, () => path.resolve(binaryPath));
              if (candidate.startsWith(`${realManaged.value}${path.sep}`)) {
                return yield* installationError(
                  "remove",
                  "A provider instance has a custom path inside this managed runtime. Clear that path before removing it.",
                );
              }
            }
          }
          yield* fs.remove(managedDirectory, { recursive: true, force: true });
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                installedVersion: null,
                source: null,
                executablePath: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove the managed Antigravity runtime. Check for open processes and try again.",
      ),
    ),
  );

  yield* managedPlan.pipe(
    Effect.catch(() =>
      SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "failed",
            canRemove: true,
            message: "The managed Antigravity runtime is incomplete. Remove it and reinstall.",
          }) satisfies ProviderInstallState,
      ),
    ),
  );

  return AntigravityInstallation.of({
    managedDirectory,
    compatibility,
    resolve,
    resolveCompatiblePath,
    acquire,
    start: startInstallation(),
    startUpdate: startInstallation,
    checkForUpdate,
    invalidateUpdateCheck: Effect.sync(() => {
      lastCliLookup = undefined;
      localProbeCache.clear();
    }),
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    remove,
  });
});
