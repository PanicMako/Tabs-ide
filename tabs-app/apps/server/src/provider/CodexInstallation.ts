// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest.
// Managed updates adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import {
  ProviderDriverKind,
  type ProviderInstallState,
  type ServerProviderCompatibilityAdvisory,
} from "@tabs/contracts";
import {
  cliArchiveTarCommand,
  cliArchiveTarEnvironment,
  parseChecksums,
} from "@tabs/shared/cliRelease";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessPlatform,
} from "@tabs/shared/hostProcess";
import { resolveCommandPath, resolveSpawnCommand } from "@tabs/shared/shell";
import { vendorCliInstallDirectories } from "@tabs/shared/vendorCliInstall";
import { lock } from "proper-lockfile";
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
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import * as NodeCrypto from "node:crypto";
import * as ServerConfig from "../config.ts";
import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";
import {
  isLauncherExecutable,
  localBinaryFingerprint,
  makeLocalBinaryProbeCache,
} from "./localBinaryProbe.ts";
import { selectManagedRelease } from "./managedRelease.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { resolveProviderCompatibility } from "./providerCompatibility.ts";
import { installerEnvironment } from "./providerInstallationIdentity.ts";

const DRIVER = ProviderDriverKind.make("codex");
const UPDATE_CHECK_INTERVAL_MS = 60 * 60_000;
const UPSTREAM_LATEST_URL = "https://registry.npmjs.org/@openai/codex/latest";
const UPSTREAM_RELEASES_URL = "https://github.com/openai/codex/releases/download";
const MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
const Version = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u));
const ActiveRelease = Schema.Struct({ version: Version });
const InstalledRelease = Schema.Struct({
  version: Version,
  target: Schema.String,
  sha256: Schema.String,
});
const PackageManifest = Schema.Struct({
  layoutVersion: Schema.Literal(1),
  version: Version,
  target: Schema.String,
  entrypoint: Schema.String,
});
const decodeNpmCodexPackage = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ name: Schema.Literal("@openai/codex"), version: Version })),
);
const decodeNpmLatest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ version: Version })),
);
const decodeVersion = Schema.decodeUnknownEffect(Version);
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(InstalledRelease));
const encodeActive = Schema.encodeEffect(Schema.fromJsonString(ActiveRelease));
export interface CodexReleaseAsset {
  readonly version: string;
  readonly target: string;
  readonly url: string;
  readonly sha256: string;
  /** OpenAI publishes checksums without a byte count for newly discovered releases. */
  readonly archiveBytes: number | null;
}
// Official complete packages retain the code-mode, search, and resource companions.
const RELEASES: Readonly<Record<string, CodexReleaseAsset>> = {
  "darwin-arm64": {
    version: "0.156.1",
    target: "aarch64-apple-darwin",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-aarch64-apple-darwin.tar.gz",
    sha256: "fea42f9625091f011e38f059da974d52e57ba31831648bb1c7f0b1a385fde547",
    archiveBytes: 127394863,
  },
  "darwin-x64": {
    version: "0.156.1",
    target: "x86_64-apple-darwin",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-x86_64-apple-darwin.tar.gz",
    sha256: "618dbcd55419fa041871f777a14b107ceb3fe2d339ef81e21e6ab5374420dc71",
    archiveBytes: 138670455,
  },
  "linux-arm64": {
    version: "0.156.1",
    target: "aarch64-unknown-linux-musl",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-aarch64-unknown-linux-musl.tar.gz",
    sha256: "fdd47ed6aade0360796fd3f6f95a45096f327c15e19e8c7339f9dc5633041786",
    archiveBytes: 136933361,
  },
  "linux-x64": {
    version: "0.156.1",
    target: "x86_64-unknown-linux-musl",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-x86_64-unknown-linux-musl.tar.gz",
    sha256: "8b711520beddf385467b8da4d2c93736637c6ba1e46811cf0d8606b7c490b6f6",
    archiveBytes: 145976992,
  },
  "win32-arm64": {
    version: "0.156.1",
    target: "aarch64-pc-windows-msvc",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-aarch64-pc-windows-msvc.tar.gz",
    sha256: "85994caecdc7609c49fd585c1cdb5677fa9d0acbf789650cff23a13afc9505db",
    archiveBytes: 142037952,
  },
  "win32-x64": {
    version: "0.156.1",
    target: "x86_64-pc-windows-msvc",
    url: "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-x86_64-pc-windows-msvc.tar.gz",
    sha256: "a2e017db9807e6a2269a26fea0e1d9546469cef4d472a33016bc9f3ad7d3b733",
    archiveBytes: 153839991,
  },
};
export const resolveCodexReleaseAsset = (platform: NodeJS.Platform, arch: string) =>
  RELEASES[`${platform}-${arch}`] ?? null;
export class CodexInstallationError extends Schema.TaggedError<CodexInstallationError>()(
  "CodexInstallationError",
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
const isInstallationError = Schema.is(CodexInstallationError);
const installationError = (operation: string, detail: string, cause?: unknown) =>
  new CodexInstallationError({ operation, detail, ...(cause === undefined ? {} : { cause }) });
const wrapFailure = (operation: string, detail: string) => (cause: unknown) =>
  isInstallationError(cause) ? cause : installationError(operation, detail, cause);
export interface CodexExecutable {
  readonly executablePath: string;
  readonly source: "managed" | "local";
  readonly version: string;
  readonly managedVersionDirectory: string | null;
}
interface CodexInstallationService {
  readonly managedDirectory: string;
  readonly resolve: () => Effect.Effect<CodexExecutable, CodexInstallationError>;
  readonly acquire: () => Effect.Effect<CodexExecutable, CodexInstallationError, Scope.Scope>;
  readonly compatibility: (
    version: string,
  ) => Effect.Effect<ServerProviderCompatibilityAdvisory | undefined>;
  /** The caller checks the server's provider update preference before running this effect. */
  readonly checkForUpdate: Effect.Effect<void>;
  readonly startUpdate: (
    expectedVersion: string,
  ) => Effect.Effect<ProviderInstallState, CodexInstallationError>;
  readonly start: Effect.Effect<ProviderInstallState, CodexInstallationError>;
  readonly cancel: (
    operationId: string,
  ) => Effect.Effect<ProviderInstallState, CodexInstallationError>;
  readonly state: Effect.Effect<ProviderInstallState>;
  readonly changes: Stream.Stream<ProviderInstallState>;
  readonly remove: (
    protectedBinaryPaths?: ReadonlyArray<string>,
  ) => Effect.Effect<void, CodexInstallationError>;
}
export class CodexInstallation extends Context.Service<
  CodexInstallation,
  CodexInstallationService
>()("t3/provider/CodexInstallation") {
  static readonly layer = Layer.effect(
    CodexInstallation,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return yield* makeCodexInstallation({ baseDir: config.baseDir });
    }),
  );
}
export interface CodexInstallationOptions {
  readonly baseDir: string;
  readonly releaseAsset?: CodexReleaseAsset | null;
  readonly validate?: (
    executable: CodexExecutable,
    expectedVersion: string,
  ) => Effect.Effect<void, CodexInstallationError, Scope.Scope>;
}
const isRunning = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);
export const makeCodexInstallation = Effect.fn("makeCodexInstallation")(function* (
  options: CodexInstallationOptions,
) {
  const manifestService = yield* ModelManifest.ModelManifest;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serviceScope = yield* Effect.scope;
  const platform = yield* HostProcessPlatform;
  const environment = installerEnvironment(yield* HostProcessEnvironment);
  // Use the host's explicit home only. An isolated environment must never discover
  // another user's executable through a fallback to the desktop process's home.
  const home = platform === "win32" ? environment.USERPROFILE : environment.HOME;
  if (home) {
    const pathKey =
      platform === "win32"
        ? (Object.keys(environment).find((key) => key.toUpperCase() === "PATH") ?? "PATH")
        : "PATH";
    environment[pathKey] = [
      environment[pathKey],
      ...vendorCliInstallDirectories({ platform, home, env: environment }),
    ]
      .filter(Boolean)
      .join(platform === "win32" ? ";" : ":");
  }
  const arch = yield* HostProcessArchitecture;
  const asset =
    options.releaseAsset === undefined
      ? resolveCodexReleaseAsset(platform, arch)
      : options.releaseAsset;
  const managedDirectory = path.join(options.baseDir, "tools", "codex");
  const activePath = path.join(managedDirectory, "active.json");
  const executableName = platform === "win32" ? "codex.exe" : "codex";
  const gate = yield* Semaphore.make(1);
  const updateCheckGate = yield* Semaphore.make(1);
  let upstream: CodexReleaseAsset | null = null;
  let checkedAt: number | null = null;
  let leases = 0;
  let running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
  const state = yield* SubscriptionRef.make<ProviderInstallState>({
    driver: DRIVER,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: asset?.archiveBytes ?? null,
    version: asset?.version ?? null,
    installedVersion: null,
    executablePath: null,
    canRemove: false,
    message: null,
  });
  const readRecord = Effect.fn("CodexInstallation.readRecord")(function* <A>(
    file: string,
    schema: Schema.Codec<A>,
  ) {
    const info = yield* fs.stat(file);
    if (info.type !== "File" || Number(info.size) > 8192)
      return yield* installationError(
        "resolve",
        "The managed Codex installation record is invalid. Reinstall Codex.",
      );
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
      yield* fs.readFileString(file),
    );
  });
  const fromDirectory = Effect.fn("CodexInstallation.fromDirectory")(function* (
    directory: string,
    version: string,
    target: string,
  ) {
    const manifest = yield* readRecord(path.join(directory, "codex-package.json"), PackageManifest);
    if (
      manifest.version !== version ||
      manifest.target !== target ||
      manifest.entrypoint !== `bin/${executableName}`
    )
      return yield* installationError(
        "verify",
        "The downloaded Codex package does not match the expected release.",
      );
    for (const name of [
      `bin/${executableName}`,
      `bin/codex-code-mode-host${platform === "win32" ? ".exe" : ""}`,
      `codex-path/rg${platform === "win32" ? ".exe" : ""}`,
    ]) {
      const info = yield* fs.stat(path.join(directory, name));
      if (
        info.type !== "File" ||
        Number(info.size) === 0 ||
        (platform !== "win32" && (info.mode & 0o111) === 0)
      )
        return yield* installationError(
          "verify",
          "The managed Codex package is incomplete. Reinstall Codex.",
        );
    }
    return {
      executablePath: path.join(directory, "bin", executableName),
      source: "managed",
      version,
      managedVersionDirectory: directory,
    } satisfies CodexExecutable;
  });
  const completedRelease = Effect.fn("CodexInstallation.completedRelease")(function* (
    version: string,
  ) {
    yield* decodeVersion(version);
    const directory = path.join(managedDirectory, version);
    const record = yield* readRecord(
      path.join(directory, ".install-complete.json"),
      InstalledRelease,
    );
    if (record.version !== version || (asset && record.target !== asset.target))
      return yield* installationError(
        "resolve",
        "The managed Codex installation record has the wrong version or platform.",
      );
    return yield* fromDirectory(directory, version, record.target);
  });
  const compatibility = Effect.fn("CodexInstallation.compatibility")(function* (version: string) {
    const manifest = yield* manifestService.current;
    return (
      resolveProviderCompatibility(manifest.compatibility, DRIVER, version) ??
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        DRIVER,
        version,
      )
    );
  });
  const supported = (version: string) =>
    compatibility(version).pipe(Effect.map((advisory) => advisory?.status === "supported"));
  const nextRelease = Effect.fn("CodexInstallation.nextRelease")(function* (
    installedVersion: string | null,
  ) {
    if (upstream && !(yield* supported(upstream.version))) upstream = null;
    const pin = asset && (yield* supported(asset.version)) ? asset : null;
    // Keep an existing version as the floor even if it becomes unsupported. A
    // downgrade could leave newer native sessions unreadable by the old CLI.
    return selectManagedRelease(installedVersion, pin, upstream);
  });
  const offer = (installedVersion: string | null, release: CodexReleaseAsset | null) => ({
    version: release?.version ?? installedVersion,
    totalBytes: release?.archiveBytes ?? null,
  });
  const fetchMetadata = Effect.fn("CodexInstallation.fetchMetadata")(function* (url: string) {
    const response = yield* http
      .execute(HttpClientRequest.get(url))
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));
    const body = yield* collectUint8StreamText({ stream: response.stream, maxBytes: 1024 * 1024 });
    return body.truncated || body.invalidUtf8 ? null : body.text;
  });
  // The official registry supplies only the version. Neither the download URL
  // nor the target filename can be supplied by metadata or a client.
  const lookupUpstream = Effect.gen(function* () {
    if (!asset) return null;
    const latest = yield* fetchMetadata(UPSTREAM_LATEST_URL);
    if (!latest) return null;
    const { version } = yield* decodeNpmLatest(latest);
    if (!(yield* supported(version))) return null;
    const releaseUrl = `${UPSTREAM_RELEASES_URL}/rust-v${version}`;
    const checksums = yield* fetchMetadata(`${releaseUrl}/codex-package_SHA256SUMS`);
    const filename = `codex-package-${asset.target}.tar.gz`;
    const sha256 = checksums && parseChecksums(checksums).get(filename);
    if (!sha256) return null;
    return {
      version,
      target: asset.target,
      url: `${releaseUrl}/${filename}`,
      sha256,
      archiveBytes: null,
    } satisfies CodexReleaseAsset;
  });
  const checkForUpdate = updateCheckGate
    .withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(state)).source === "local") return;
        const now = yield* Clock.currentTimeMillis;
        if (checkedAt === null || now - checkedAt >= UPDATE_CHECK_INTERVAL_MS) {
          checkedAt = now;
          // Fail closed. A stale candidate must not survive a failed release check.
          upstream = yield* lookupUpstream.pipe(
            Effect.timeout("20 seconds"),
            Effect.orElseSucceed(() => null),
          );
        }
        const current = yield* SubscriptionRef.get(state);
        if (isRunning(current) || current.source === "local") return;
        const next = offer(current.installedVersion, yield* nextRelease(current.installedVersion));
        // Refreshes can subscribe to offer changes. Avoid notifying them on every cache hit.
        if (current.version !== next.version || current.totalBytes !== next.totalBytes) {
          yield* SubscriptionRef.update(state, (latest) =>
            latest === current ? { ...current, ...next } : latest,
          );
        }
      }),
    )
    .pipe(Effect.asVoid);
  const resolveManaged = Effect.fn("CodexInstallation.resolveManaged")(
    function* () {
      const active = yield* readRecord(activePath, ActiveRelease);
      const executable = yield* completedRelease(active.version);
      const advisory = yield* compatibility(executable.version);
      if (advisory?.status !== "supported")
        return yield* installationError(
          "resolve",
          advisory?.message ?? "Update the managed Codex installation to continue.",
        );
      return executable;
    },
    Effect.mapError(
      wrapFailure("resolve", "Codex is not installed in Tabs. Install it to continue."),
    ),
  );
  const acquire = Effect.fn("CodexInstallation.acquire")(function* () {
    return yield* Effect.acquireRelease(
      gate.withPermit(
        resolve().pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              leases += 1;
            }),
          ),
        ),
      ),
      () =>
        Effect.sync(() => {
          leases -= 1;
        }),
    );
  });
  const runCommand = Effect.fn("CodexInstallation.runCommand")(function* (
    command: string,
    args: ReadonlyArray<string>,
    env = environment,
  ) {
    const resolved = yield* resolveSpawnCommand(command, args, { env }).pipe(
      Effect.provideService(HostProcessPlatform, platform),
    );
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        env,
        extendEnv: false,
        shell: resolved.shell,
        stdin: "ignore",
      }),
    );
    const [output, , exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 4 * 1024 * 1024 }),
        child.stderr.pipe(Stream.runDrain),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0 || output.truncated || output.invalidUtf8)
      return yield* installationError(
        "verify",
        "Could not unpack or start the downloaded Codex package.",
      );
    return output.text;
  }, Effect.scoped);
  // Native Codex needs its adjacent host; launchers resolve their own payloads.
  const localKind = Effect.fn("CodexInstallation.localKind")(
    function* (realExecutablePath: string) {
      if (yield* isLauncherExecutable({ realExecutablePath, platform, fs, path })) {
        return "launcher";
      }
      const info = yield* fs.stat(
        path.join(
          path.dirname(realExecutablePath),
          `codex-code-mode-host${platform === "win32" ? ".exe" : ""}`,
        ),
      );
      return info.type === "File" &&
        Number(info.size) > 0 &&
        (platform === "win32" || (info.mode & 0o111) !== 0)
        ? "native"
        : null;
    },
    Effect.orElseSucceed(() => null),
  );
  // npm's shim (Windows) or bin symlink (POSIX) stays the same across upgrades; its package does not.
  const npmCodexVersion = Effect.fn("CodexInstallation.npmCodexVersion")(function* (
    executablePath: string,
    realExecutablePath: string,
  ) {
    for (const manifest of [
      path.join(path.dirname(executablePath), "node_modules", "@openai", "codex", "package.json"),
      path.join(path.dirname(realExecutablePath), "..", "package.json"),
    ]) {
      const pkg = yield* fs
        .readFileString(manifest)
        .pipe(Effect.flatMap(decodeNpmCodexPackage), Effect.option);
      if (Option.isSome(pkg)) return pkg.value.version;
    }
    return null;
  });
  // A failed or timed-out check can be temporary, so it is retried instead of cached until restart.
  const localProbeCache = makeLocalBinaryProbeCache({
    probePath: path.join(options.baseDir, "caches", "codex-local-probe.json"),
    fs,
    path,
  });
  const resolveLocal = Effect.fn("CodexInstallation.resolveLocal")(
    function* () {
      const executablePath = yield* resolveCommandPath("codex", { env: environment }).pipe(
        Effect.provideService(HostProcessPlatform, platform),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      // Keep launcher symlinks intact: version-manager shims dispatch by their invoked name.
      const realExecutablePath = yield* fs.realPath(executablePath);
      const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
      if (
        realExecutablePath.startsWith(
          `${Option.getOrElse(realManaged, () => managedDirectory)}${path.sep}`,
        )
      )
        return null;
      const kind = yield* localKind(realExecutablePath);
      if (kind === null) return null;
      // A launcher's own file cannot show a Codex switch, so only a native binary or npm's package persists.
      const npmVersion =
        kind === "launcher" ? yield* npmCodexVersion(executablePath, realExecutablePath) : null;
      const persists = kind === "native" || npmVersion !== null;
      const info = yield* fs.stat(executablePath);
      const fingerprint = localBinaryFingerprint({ realExecutablePath, info, extra: npmVersion });
      const version = yield* localProbeCache.probe({
        executablePath,
        fingerprint,
        persists,
        run: Effect.gen(function* () {
          const output = yield* runCommand(executablePath, ["--version"]);
          const parsed = /^codex-cli (\d+\.\d+\.\d+)$/u.exec(output.trim())?.[1];
          if (!parsed) return null;
          yield* runCommand(executablePath, ["app-server", "--help"]);
          return parsed;
        }).pipe(
          Effect.timeout("5 seconds"),
          Effect.orElseSucceed(() => null),
        ),
      });
      if (!version) return null;
      const advisory = yield* compatibility(version);
      return advisory?.status === "supported"
        ? ({
            executablePath,
            source: "local",
            version,
            managedVersionDirectory: null,
          } satisfies CodexExecutable)
        : null;
    },
    Effect.orElseSucceed(() => null),
  );
  const resolve = Effect.fn("CodexInstallation.resolve")(function* () {
    const before = yield* SubscriptionRef.get(state);
    const executable = (yield* resolveLocal()) ?? (yield* resolveManaged());
    // Another server can switch the managed pointer. A wrapper can also recover
    // without a restart. Reflect the actual CLI without overwriting a newer operation.
    if (
      !isRunning(before) &&
      (before.source !== executable.source ||
        before.installedVersion !== executable.version ||
        before.executablePath !== executable.executablePath)
    ) {
      const next = executable.source === "managed" ? yield* nextRelease(executable.version) : null;
      yield* SubscriptionRef.update(state, (latest) =>
        latest === before
          ? {
              ...latest,
              ...offer(executable.version, next),
              operationId: null,
              phase: "idle" as const,
              downloadedBytes: 0,
              message: null,
              source: executable.source,
              installedVersion: executable.version,
              executablePath: executable.executablePath,
              canRemove: executable.source === "managed" || latest.canRemove,
            }
          : latest,
      );
    }
    return executable;
  });
  const reuseLocal = Effect.fn("CodexInstallation.reuseLocal")(function* () {
    const local = yield* resolveLocal();
    if (!local) return false;
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          phase: "succeeded",
          source: "local",
          operationId: null,
          version: local.version,
          installedVersion: local.version,
          executablePath: local.executablePath,
          downloadedBytes: 0,
          totalBytes: null,
          message: null,
        }) satisfies ProviderInstallState,
    );
    return true;
  });
  const withValidationTimeout = Effect.timeoutOrElse({
    duration: "90 seconds",
    orElse: () =>
      Effect.fail(
        installationError(
          "verify",
          "Codex runtime verification timed out after 90 seconds. Check this environment's server logs for startup errors, then retry installation.",
        ),
      ),
  });
  const validate =
    options.validate ??
    Effect.fn("CodexInstallation.validate")(
      function* (executable: CodexExecutable, version: string) {
        const output = yield* runCommand(executable.executablePath, ["--version"]);
        if (output.trim() !== `codex-cli ${version}`)
          return yield* installationError(
            "verify",
            "The downloaded Codex executable has the wrong version.",
          );
      },
      Effect.mapError(wrapFailure("verify", "The downloaded Codex runtime could not start.")),
    );
  const activeVersion = Effect.gen(function* () {
    return (yield* fs.exists(activePath))
      ? (yield* readRecord(activePath, ActiveRelease)).version
      : null;
  });
  // A different server sharing this home can finish an upgrade while this one
  // is downloading. Serialize the final pointer change with removals and
  // re-read the version under that lock before publishing anything.
  const acquireMutation = Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        lock(managedDirectory, { realpath: false, stale: 60_000, onCompromised: () => {} }),
      catch: () =>
        installationError("install", "Could not lock the managed Codex folder. Try again."),
    }),
    (release) => Effect.promise(() => release().catch(() => undefined)),
  );
  const install = Effect.fn("CodexInstallation.install")(
    function* (release: CodexReleaseAsset) {
      const ensureEligible = Effect.fn("CodexInstallation.ensureEligible")(function* () {
        const selected = yield* nextRelease(yield* activeVersion);
        if (selected?.version !== release.version || selected.sha256 !== release.sha256)
          return yield* installationError(
            "verify",
            "The selected Codex release changed or was withdrawn. Check for updates and try again.",
          );
      });
      yield* decodeVersion(release.version);
      yield* ensureEligible();
      yield* fs.makeDirectory(managedDirectory, { recursive: true });
      yield* SubscriptionRef.update(state, (current) => ({ ...current, canRemove: true }));
      const destination = path.join(managedDirectory, release.version);
      const activate = Effect.fn("CodexInstallation.activate")(
        function* () {
          const executable = yield* completedRelease(release.version);
          const temporary = yield* fs.makeTempDirectoryScoped({
            directory: managedDirectory,
            prefix: ".active-",
          });
          const pointer = path.join(temporary, "active.json");
          yield* fs.writeFileString(pointer, yield* encodeActive({ version: release.version }), {
            mode: 0o600,
            flag: "wx",
          });
          yield* Effect.scoped(
            acquireMutation.pipe(
              Effect.andThen(ensureEligible()),
              Effect.andThen(fs.rename(pointer, activePath)),
            ),
          );
          const next = yield* nextRelease(release.version);
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                ...offer(release.version, next),
                phase: "succeeded",
                source: "managed",
                installedVersion: release.version,
                executablePath: executable.executablePath,
                message: null,
              }) satisfies ProviderInstallState,
          );
        },
        Effect.scoped,
        Effect.uninterruptible,
      );
      if (yield* fs.exists(destination)) {
        const existing = yield* completedRelease(release.version);
        const record = yield* readRecord(
          path.join(destination, ".install-complete.json"),
          InstalledRelease,
        );
        if (record.sha256 !== release.sha256 || record.target !== release.target)
          return yield* installationError(
            "verify",
            "The existing managed Codex release differs from the official package. Remove it and reinstall.",
          );
        yield* validate(existing, release.version).pipe(Effect.scoped, withValidationTimeout);
        yield* activate();
        return;
      }
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: managedDirectory,
        prefix: ".install-",
      });
      const archivePath = path.join(staging, "download.tar.gz");
      const runtime = path.join(staging, "runtime");
      yield* fs.makeDirectory(runtime);
      const hash = NodeCrypto.createHash("sha256");
      const maxBytes = release.archiveBytes ?? MAX_ARCHIVE_BYTES;
      let downloadedBytes = 0;
      let lastProgressAt = yield* Clock.currentTimeMillis;
      const response = yield* http
        .execute(HttpClientRequest.get(release.url))
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.timeout("1 minute"));
      yield* response.stream.pipe(
        Stream.tap((chunk) =>
          Effect.gen(function* () {
            downloadedBytes += chunk.byteLength;
            if (downloadedBytes > maxBytes)
              return yield* installationError(
                "download",
                "The Codex download exceeded the expected release size.",
              );
            hash.update(chunk);
            const now = yield* Clock.currentTimeMillis;
            if (now - lastProgressAt >= 250 || downloadedBytes === release.archiveBytes) {
              lastProgressAt = now;
              yield* SubscriptionRef.update(state, (current) => ({ ...current, downloadedBytes }));
            }
          }),
        ),
        Stream.run(fs.sink(archivePath, { flag: "wx", mode: 0o600 })),
        Effect.timeout("45 minutes"),
      );
      if (
        (release.archiveBytes !== null && downloadedBytes !== release.archiveBytes) ||
        hash.digest("hex") !== release.sha256
      )
        return yield* installationError(
          "download",
          "The Codex download failed its size or SHA-256 check. Nothing was installed.",
        );
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            downloadedBytes,
            phase: "extracting",
            message: "Extracting Codex.",
          }) satisfies ProviderInstallState,
      );
      // Bare `tar` on Windows can resolve to Git's MSYS tar, which reads `C:\...` as a remote host.
      const tarCommand =
        platform !== "win32" && (yield* fs.exists("/usr/bin/tar"))
          ? "/usr/bin/tar"
          : cliArchiveTarCommand(platform, environment);
      const tarEnvironment = cliArchiveTarEnvironment(platform, environment);
      const entries = (yield* runCommand(tarCommand, ["-tzf", archivePath], tarEnvironment))
        .trim()
        .split(/\r?\n/u);
      const types = (yield* runCommand(tarCommand, ["-tvzf", archivePath], tarEnvironment))
        .trim()
        .split(/\r?\n/u);
      if (
        entries.length > 10000 ||
        entries.length !== types.length ||
        types.some((line) => !["-", "d"].includes(line[0] ?? "")) ||
        entries.some((entry) => {
          const parts = entry.replace(/\/$/u, "").split("/");
          return (
            !entry ||
            entry.includes("\\") ||
            entry.startsWith("/") ||
            parts.some((part) => part === ".." || part === "." || part === "" || part.includes(":"))
          );
        })
      )
        return yield* installationError("extract", "The Codex archive contains unsafe entries.");
      yield* runCommand(tarCommand, ["-xzf", archivePath, "-C", runtime], tarEnvironment);
      yield* SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "verifying",
            message: "Checking Codex.",
          }) satisfies ProviderInstallState,
      );
      const executable = yield* fromDirectory(runtime, release.version, release.target);
      yield* ensureEligible();
      yield* validate(executable, release.version).pipe(Effect.scoped, withValidationTimeout);
      yield* ensureEligible();
      yield* fs.writeFileString(
        path.join(runtime, ".install-complete.json"),
        yield* encodeRecord({
          version: release.version,
          target: release.target,
          sha256: release.sha256,
        }),
        { flag: "wx", mode: 0o600 },
      );
      // Windows Defender or process rundown may retain codex.exe handles briefly after --version exits.
      const renameRuntime = fs.rename(runtime, destination);
      yield* platform === "win32"
        ? renameRuntime.pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("100 millis") }))
        : renameRuntime;
      yield* activate();
    },
    Effect.scoped,
    Effect.catchTags({
      TimeoutError: () => installationError("download", "The Codex download timed out. Try again."),
      HttpClientError: (cause) =>
        installationError(
          "download",
          cause.reason._tag === "StatusCodeError"
            ? `The Codex download server returned HTTP ${cause.reason.response.status}. Try again later.`
            : "The Codex download was interrupted. Check your connection and try again.",
          cause,
        ),
    }),
    Effect.mapError(
      wrapFailure(
        "install",
        "Could not install Codex. Check disk space and directory access, then try again.",
      ),
    ),
  );
  const reverify = Effect.fn("CodexInstallation.reverify")(
    function* () {
      const executable = yield* resolveManaged();
      yield* validate(executable, executable.version).pipe(Effect.scoped, withValidationTimeout);
      if ((yield* activeVersion) !== executable.version || !(yield* supported(executable.version)))
        return yield* installationError(
          "verify",
          "The active Codex release changed or was withdrawn. Check for updates and try again.",
        );
      const next = yield* nextRelease(executable.version);
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        ...offer(executable.version, next),
        phase: "succeeded" as const,
        source: "managed" as const,
        installedVersion: executable.version,
        executablePath: executable.executablePath,
        message: null,
      }));
    },
    Effect.mapError(wrapFailure("verify", "The installed Codex runtime could not start.")),
  );
  const startInstallation = (expectedVersion?: string) =>
    gate
      .withPermit(
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          const changed = () =>
            installationError(
              "update",
              "The Codex installation changed. Check for updates and try again.",
            );
          if (isRunning(current)) {
            if (expectedVersion !== undefined && current.version !== expectedVersion)
              return yield* changed();
            return current;
          }
          if (yield* reuseLocal()) {
            if (expectedVersion !== undefined) return yield* changed();
            return yield* SubscriptionRef.get(state);
          }
          const installedVersion = yield* activeVersion;
          const release = yield* nextRelease(installedVersion);
          if (
            expectedVersion !== undefined &&
            (installedVersion === null ||
              current.source !== "managed" ||
              current.installedVersion !== installedVersion ||
              release?.version !== expectedVersion)
          )
            return yield* changed();
          if (!release && installedVersion === null) {
            return yield* installationError(
              "start",
              asset
                ? "The pinned Codex release is unavailable. Use a supported local installation."
                : `OpenAI does not publish a Codex runtime for ${platform}-${arch}. Use a supported remote environment or a custom executable.`,
            );
          }
          const operationId = yield* crypto.randomUUIDv4;
          const next: ProviderInstallState = {
            ...current,
            operationId,
            phase: release ? "downloading" : "verifying",
            downloadedBytes: 0,
            ...offer(installedVersion, release),
            installedVersion,
            source: installedVersion === null ? null : "managed",
            executablePath:
              installedVersion === null
                ? null
                : path.join(managedDirectory, installedVersion, "bin", executableName),
            message: release ? "Downloading Codex." : "Checking Codex.",
          };
          yield* SubscriptionRef.set(state, next);
          const work = (release ? install(release) : reverify()).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? SubscriptionRef.update(state, (value) => {
                    if (value.operationId !== operationId || value.phase === "succeeded")
                      return value;
                    const error = Cause.findErrorOption(exit.cause);
                    const cancelled = Cause.hasInterruptsOnly(exit.cause);
                    return {
                      ...value,
                      phase: cancelled ? "cancelled" : "failed",
                      message: cancelled
                        ? "Installation cancelled. The previous runtime is unchanged."
                        : Option.isSome(error)
                          ? error.value.detail
                          : "Could not finish the Codex installation. Check disk space and directory access.",
                    } satisfies ProviderInstallState;
                  })
                : Effect.void,
            ),
            Effect.ignoreCause,
            Effect.ensuring(
              Effect.sync(() => {
                if (running?.operationId === operationId) running = undefined;
              }),
            ),
          );
          const fiber = yield* Effect.forkIn(Effect.interruptible(work), serviceScope);
          running = { operationId, fiber };
          return next;
        }).pipe(Effect.uninterruptible),
      )
      .pipe(Effect.mapError(wrapFailure("start", "Could not start the Codex installation.")));

  const cancel = Effect.fn("CodexInstallation.cancel")(function* (operationId: string) {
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

  const remove = Effect.fn("CodexInstallation.remove")(
    function* (protectedBinaryPaths: ReadonlyArray<string> = []) {
      yield* gate.withPermit(
        Effect.gen(function* () {
          if (isRunning(yield* SubscriptionRef.get(state)) || leases > 0) {
            return yield* installationError(
              "remove",
              "Stop Codex sessions and sign-in flows before removing its managed runtime.",
            );
          }
          const realManaged = yield* fs.realPath(managedDirectory).pipe(Effect.option);
          if (Option.isSome(realManaged)) {
            for (const binary of protectedBinaryPaths) {
              const resolved = yield* fs.realPath(binary).pipe(Effect.option);
              const candidate = Option.getOrElse(resolved, () => path.resolve(binary));
              if (candidate.startsWith(`${realManaged.value}${path.sep}`))
                return yield* installationError(
                  "remove",
                  "A provider instance uses a custom path inside managed Codex. Clear that path before removing it.",
                );
            }
          }
          if (yield* fs.exists(managedDirectory))
            yield* Effect.scoped(
              acquireMutation.pipe(
                Effect.andThen(fs.remove(managedDirectory, { recursive: true, force: true })),
              ),
            );
          const next = yield* nextRelease(null);
          yield* SubscriptionRef.update(
            state,
            (current) =>
              ({
                ...current,
                ...offer(null, next),
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                installedVersion: null,
                executablePath: null,
                source: null,
                canRemove: false,
                message: null,
              }) satisfies ProviderInstallState,
          );
          yield* reuseLocal();
        }).pipe(Effect.uninterruptible),
      );
    },
    Effect.mapError(
      wrapFailure(
        "remove",
        "Could not remove the managed Codex runtime. Check for open processes and try again.",
      ),
    ),
  );

  yield* Effect.gen(function* () {
    const canRemove = yield* fs.exists(managedDirectory);
    const available = yield* nextRelease(null);
    yield* SubscriptionRef.update(state, (current) => ({
      ...current,
      ...offer(null, available),
      canRemove,
    }));
    if (yield* reuseLocal()) return;
    if (!(yield* fs.exists(activePath))) return;
    const active = yield* readRecord(activePath, ActiveRelease);
    const installed = yield* completedRelease(active.version);
    const next = yield* nextRelease(installed.version);
    yield* SubscriptionRef.update(
      state,
      (current) =>
        ({
          ...current,
          ...offer(installed.version, next),
          installedVersion: installed.version,
          executablePath: installed.executablePath,
          source: "managed",
        }) satisfies ProviderInstallState,
    );
  }).pipe(
    Effect.catch(() =>
      SubscriptionRef.update(
        state,
        (current) =>
          ({
            ...current,
            phase: "failed",
            message: "The managed Codex runtime is incomplete. Remove it and reinstall.",
          }) satisfies ProviderInstallState,
      ),
    ),
  );

  return CodexInstallation.of({
    managedDirectory,
    resolve,
    acquire,
    compatibility,
    checkForUpdate,
    start: startInstallation(),
    startUpdate: startInstallation,
    cancel,
    state: SubscriptionRef.get(state),
    changes: SubscriptionRef.changes(state),
    remove,
  });
});
