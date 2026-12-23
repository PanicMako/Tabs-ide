// Launcher and update fixtures adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessExecutablePath,
  HostProcessHomeDirectory,
  HostProcessPlatform,
} from "@tabs/shared/hostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { managedRuntimeCapabilities } from "./managedProviderMaintenance.ts";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import * as ChildProcessSpawner from "effect/unstable/process/ChildProcessSpawner";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  makeAntigravityInstallation,
  type AntigravityExecutable,
  type AntigravityInstallation,
  type AntigravityInstallationOptions,
} from "./AntigravityInstallation.ts";
import { ANTIGRAVITY_AUTH_BROWSER_MARKER } from "./antigravityAuthSupport.ts";
import type { AntigravityCliReleaseAsset } from "./antigravityCliRelease.ts";
import type { AntigravityReleaseAsset } from "./antigravityRelease.ts";
import { BUNDLED_MODEL_MANIFEST, ModelManifest, type ModelManifestData } from "./ModelManifest.ts";

const serverContents = "antigravity runtime\n";
const harnessContents = "local harness\n";
const previousReleaseId = "1".repeat(64);
const previousVersion = "fixture-old";
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

// Small ZIPs made with Python's zipfile module. The unsafe entries are intentional.
const zipFixtures = {
  complete:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAAAAAAAAAAAAAO2BAAAAAGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAADtgUQAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCDAAAAhwAAAAAA",
  missingHarness:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwECFAMUAAAACAAAACJdcxMv6BQAAAAUAAAAEgAAAAAAAAAAAAAA7YEAAAAAYWd5X2FjcF9zZXJ2ZXIucGFyUEsFBgAAAAABAAEAQAAAAEQAAAAAAA==",
  duplicate:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAABhZ3lfYWNwX3NlcnZlci5wYXJLzCvJTC9KLMssqVQoKgVyclO5AFBLAQIUAxQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5wYXJQSwECFAMUAAAACAAAACJdcxMv6BQAAAAUAAAAEgAAAAAAAAAAAAAA7YFEAAAAYWd5X2FjcF9zZXJ2ZXIucGFyUEsFBgAAAAACAAIAgAAAAIgAAAAAAA==",
  traversal:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAAVAAAALi5cYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABUAAAAAAAAAAAAAAO2BAAAAAC4uXGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAADtgUcAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCGAAAAigAAAAAA",
  symlink:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABUAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWzLyU9OzFHISCzKSy0u5gIAUEsBAhQDFAAAAAgAAAAiXXMTL+gUAAAAFAAAABIAAAAAAAAAAAAAAO2BAAAAAGFneV9hY3Bfc2VydmVyLnBhclBLAQIUAxQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAAAAAAAAAAAD/oUQAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWxQSwUGAAAAAAIAAgCDAAAAhwAAAAAA",
  oversizedMember:
    "UEsDBBQAAAAIAAAAIl0WGThFFQAAABUAAAASAAAAYWd5X2FjcF9zZXJ2ZXIucGFyS8wryUwvSizLLKlUKCoFcnJTuSoAUEsDBBQAAAAIAAAAIl1fcgMpEAAAAA4AAAAVAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsy8lPTsxRyEgsykstLuYCAFBLAQIUAxQAAAAIAAAAIl0WGThFFQAAABUAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5wYXJQSwECFAMUAAAACAAAACJdX3IDKRAAAAAOAAAAFQAAAAAAAAAAAAAA7YFFAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsUEsFBgAAAAACAAIAgwAAAIgAAAAAAA==",
  windows:
    "UEsDBBQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAYWd5X2FjcF9zZXJ2ZXIuZXhlS8wryUwvSizLLKlUKCoFcnJTuQBQSwMEFAAAAAgAAAAiXV9yAykQAAAADgAAABkAAABsb2NhbGhhcm5lc3NfZXh0ZXJuYWwuZXhly8lPTsxRyEgsykstLuYCAFBLAQIUAxQAAAAIAAAAIl1zEy/oFAAAABQAAAASAAAAAAAAAAAAAADtgQAAAABhZ3lfYWNwX3NlcnZlci5leGVQSwECFAMUAAAACAAAACJdX3IDKRAAAAAOAAAAGQAAAAAAAAAAAAAA7YFEAAAAbG9jYWxoYXJuZXNzX2V4dGVybmFsLmV4ZVBLBQYAAAAAAgACAIcAAACLAAAAAAA=",
};

const completeArchive = Buffer.from(zipFixtures.complete, "base64");

function releaseAsset(archive: Uint8Array = completeArchive, platform: NodeJS.Platform = "linux") {
  return {
    version: "fixture-new",
    url: "https://dl.google.com/antigravity-test.zip",
    sha256: NodeCrypto.createHash("sha256").update(archive).digest("hex"),
    archiveBytes: archive.byteLength,
    executable: {
      name: platform === "win32" ? "agy_acp_server.exe" : "agy_acp_server.par",
      bytes: Buffer.byteLength(serverContents),
    },
    harness: {
      name: platform === "win32" ? "localharness_external.exe" : "localharness_external",
      bytes: Buffer.byteLength(harnessContents),
    },
  } satisfies AntigravityReleaseAsset;
}

const cliContents = "agy cli runtime\n";

function cliReleaseAsset(
  archive: Uint8Array,
  platform: NodeJS.Platform,
): AntigravityCliReleaseAsset {
  return {
    version: "1.5.7",
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/test",
    sha512: NodeCrypto.createHash("sha512").update(archive).digest("hex"),
    executable: { name: platform === "win32" ? "agy.exe" : "antigravity" },
    format: platform === "win32" ? "executable" : "tar.gz",
  };
}

function cliTarball(name = "antigravity") {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tabs-agy-tar-"));
  try {
    NodeFS.writeFileSync(NodePath.join(directory, name), cliContents, { mode: 0o755 });
    NodeChildProcess.execFileSync("tar", [
      "-czf",
      NodePath.join(directory, "cli.tar.gz"),
      "-C",
      directory,
      name,
    ]);
    return NodeFS.readFileSync(NodePath.join(directory, "cli.tar.gz"));
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

const writeRelease = Effect.fn("test.writeAntigravityRelease")(function* (
  managedDirectory: string,
  asset: AntigravityReleaseAsset,
  active = true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(managedDirectory, "versions", asset.sha256);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, asset.executable.name), serverContents, {
    mode: 0o755,
  });
  yield* fs.writeFileString(path.join(directory, asset.harness.name), harnessContents, {
    mode: 0o755,
  });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      releaseId: asset.sha256,
      version: asset.version,
      executable: asset.executable,
      harness: asset.harness,
    }),
  );
  if (active) {
    yield* fs.writeFileString(
      path.join(managedDirectory, "active.json"),
      encodeJsonString({ releaseId: asset.sha256 }),
    );
  }
});

const writeManagedCli = Effect.fn("test.writeManagedAntigravityCli")(function* (
  root: string,
  version: string,
  releaseId = previousReleaseId,
  name = "agy.exe",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(root, "versions", releaseId);
  const executablePath = path.join(directory, name);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(executablePath, cliContents, { mode: 0o755 });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      releaseId,
      version,
      executable: { name, bytes: Buffer.byteLength(cliContents) },
      harness: null,
    }),
  );
  yield* fs.writeFileString(path.join(root, "active.json"), encodeJsonString({ releaseId }));
  return executablePath;
});

const withPolicy = (status: "broken" | "unsupported"): ModelManifestData => ({
  ...BUNDLED_MODEL_MANIFEST,
  compatibility: [
    {
      driver: "antigravity",
      t3CodeRange: ">=0.0.42",
      ranges: [{ range: ">=1.5.7", status }],
    },
  ],
});

interface HarnessOptions {
  readonly baseDir?: string;
  readonly asset?: AntigravityReleaseAsset | AntigravityCliReleaseAsset | null;
  readonly archive?: Buffer;
  readonly body?: Stream.Stream<Uint8Array> | undefined;
  readonly contentLength?: number;
  readonly contentEncoding?: string;
  readonly platform?: NodeJS.Platform;
  readonly path?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly previous?: boolean;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly validate?: AntigravityInstallationOptions["validate"];
  readonly useDefaultValidation?: boolean;
  readonly channel?: () => string | null;
  readonly updateChecksEnabled?: Effect.Effect<boolean>;
  readonly manifest?: Effect.Effect<ModelManifestData>;
}

const makeHarness = Effect.fn("test.makeAntigravityInstallation")(function* (
  options: HarnessOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir =
    options.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "tabs-agy-test-" }));
  const platform = options.platform ?? "linux";
  const archive = options.archive ?? completeArchive;
  const asset = options.asset === undefined ? releaseAsset(archive, platform) : options.asset;
  const managedDirectory = path.join(baseDir, "tools", "antigravity-acp", `${platform}-x64`);
  if (options.previous) {
    yield* writeRelease(managedDirectory, {
      ...releaseAsset(archive, platform),
      sha256: previousReleaseId,
      version: previousVersion,
    });
  }
  const stagingReleased = yield* Deferred.make<void>();
  const requests: string[] = [];
  const validations: Array<{ executable: AntigravityExecutable; version: string }> = [];
  const installationFs = options.fileSystem ?? fs;
  const trackedFs = FileSystem.FileSystem.of({
    ...installationFs,
    makeTempDirectoryScoped: (settings) =>
      settings?.prefix === ".install-"
        ? Effect.acquireRelease(installationFs.makeTempDirectory(settings), (directory) =>
            fs
              .remove(directory, { recursive: true, force: true })
              .pipe(Effect.orDie, Effect.andThen(Deferred.succeed(stagingReleased, undefined))),
          )
        : installationFs.makeTempDirectoryScoped(settings),
  });
  const installation = yield* makeAntigravityInstallation({
    baseDir,
    ...(options.channel ? {} : { releaseAsset: asset }),
    ...(options.updateChecksEnabled ? { updateChecksEnabled: options.updateChecksEnabled } : {}),
    ...(options.useDefaultValidation
      ? {}
      : {
          validate: (executable: AntigravityExecutable, version: string) =>
            Effect.sync(() => validations.push({ executable, version })).pipe(
              Effect.andThen(options.validate?.(executable, version) ?? Effect.void),
            ),
        }),
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, trackedFs),
    Effect.provideService(HostProcessPlatform, platform),
    Effect.provideService(HostProcessArchitecture, "x64"),
    Effect.provideService(HostProcessEnvironment, {
      PATH: options.path ?? "",
      ...options.environment,
    }),
    Effect.provideService(HostProcessHomeDirectory, baseDir),
    Effect.provideService(ModelManifest, {
      current: options.manifest ?? Effect.succeed(BUNDLED_MODEL_MANIFEST),
      refresh: Effect.succeed(BUNDLED_MODEL_MANIFEST),
      forceRefresh: Effect.succeed(BUNDLED_MODEL_MANIFEST),
      refreshInBackground: Effect.void,
    }),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(request.url);
          if (request.url.includes("/manifests/")) {
            const version = options.channel?.();
            if (!version)
              return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
            const target =
              platform === "win32"
                ? "windows-x64/cli_windows_x64.exe"
                : "linux-x64/cli_linux_x64.tar.gz";
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                encodeJsonString({
                  version,
                  url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-123/${target}`,
                  sha512: cliReleaseAsset(archive, platform).sha512,
                }),
              ),
            );
          }
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              headers: {
                ...(options.contentLength === undefined
                  ? {}
                  : { "content-length": String(options.contentLength) }),
                ...(options.contentEncoding === undefined
                  ? {}
                  : { "content-encoding": options.contentEncoding }),
              },
            }),
          );
          return Object.defineProperty(response, "stream", {
            value:
              options.body ??
              Stream.fromIterable(
                [archive.subarray(0, 31), archive.subarray(31, 149), archive.subarray(149)].filter(
                  (chunk) => chunk.byteLength > 0,
                ),
              ),
          });
        }),
      ),
    ),
  );
  return { installation, fs, path, baseDir, requests, validations, stagingReleased };
});

const terminalState = (installation: AntigravityInstallation["Service"]) =>
  installation.changes.pipe(
    Stream.filter((state) => ["succeeded", "failed", "cancelled"].includes(state.phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const expectPreviousRelease = Effect.fn("test.expectPreviousAntigravityRelease")(function* (
  installation: AntigravityInstallation["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = yield* installation.resolve();
  expect(resolved.version).toBe(previousVersion);
  expect(resolved.managedVersionDirectory).toBe(
    path.join(installation.managedDirectory, "versions", previousReleaseId),
  );
  expect(yield* fs.readFileString(resolved.executablePath)).toBe(serverContents);
  expect(yield* fs.readFileString(resolved.harnessPath!)).toBe(harnessContents);
  expect((yield* installation.state).installedVersion).toBe(previousVersion);
});

const appImageEnvironment = (mount: string, path: string) => ({
  APPDIR: mount,
  APPIMAGE: "/home/user/Tabs.AppImage",
  PATH: `${mount}:${path}`,
  LANG: "en_US.UTF-8",
  LD_LIBRARY_PATH: `${mount}/lib`,
  LD_PRELOAD: `${mount}/loader.so`,
  GITHUB_TOKEN: "private",
  GOOGLE_API_KEY: "sensitive",
  BASH_ENV: "/external-hook",
  NODE_OPTIONS: "--import=hook",
});

const completedProcess = (output: string) =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(987),
    stdin: Sink.drain,
    stdout: Stream.make(new TextEncoder().encode(output)),
    stderr: Stream.empty,
    all: Stream.empty,
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

it.layer(NodeServices.layer)("Antigravity installation", (it) => {
  it.effect("probes agy outside the AppImage mount before and after an account override", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-agy-env-" });
      const mount = path.join(baseDir, ".mount_tabs");
      const system = path.join(baseDir, "system");
      const account = path.join(baseDir, "account");
      for (const directory of [mount, system, account]) {
        yield* fs.makeDirectory(directory);
        yield* fs.writeFileString(path.join(directory, "agy"), "#!/bin/sh\n", { mode: 0o755 });
      }
      const calls: string[] = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") return yield* Effect.die("Unexpected pipeline");
          calls.push(command.args.join(" "));
          expect(command.options.extendEnv).toBe(false);
          expect(command.options.env).toEqual({
            PATH: path.dirname(command.command),
            LANG: "en_US.UTF-8",
            AGY_CLI_DISABLE_AUTO_UPDATE: "true",
          });
          return completedProcess("1.5.9\n");
        }),
      );
      const { installation } = yield* makeHarness({
        baseDir,
        environment: appImageEnvironment(mount, system),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      expect((yield* installation.resolveCompatiblePath())?.executablePath).toBe(
        path.join(system, "agy"),
      );
      const explicit = appImageEnvironment(mount, account);
      expect((yield* installation.resolve(undefined, explicit)).executablePath).toBe(
        path.join(account, "agy"),
      );
      expect((yield* installation.resolve("agy", explicit)).executablePath).toBe(
        path.join(account, "agy"),
      );
      expect(calls).toEqual(["--version", "acp --help", "--version", "acp --help"]);
    }),
  );

  it.effect("isolates all three Antigravity archive commands from AppImage and credentials", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand") return yield* Effect.die("Unexpected pipeline");
          const flag = String(command.args[0]);
          calls.push(flag);
          expect(command.options.extendEnv).toBe(false);
          // The system directories follow the user's own, so GNU tar can always find gzip.
          expect(command.options.env).toEqual({
            PATH: "/system/bin:/usr/bin:/bin",
            LANG: "en_US.UTF-8",
          });
          expect(command.options.stdin).toBe("ignore");
          return completedProcess(
            flag === "-tzf"
              ? "antigravity\n"
              : flag === "-tvzf"
                ? "-rwxr-xr-x antigravity\n"
                : cliContents,
          );
        }),
      );
      const archive = Buffer.from("fixture archive");
      const { installation } = yield* makeHarness({
        archive,
        asset: cliReleaseAsset(archive, "linux"),
        environment: appImageEnvironment("/tmp/.mount_tabs", "/system/bin"),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      expect(calls).toEqual(["-tzf", "-tvzf", "-xOzf"]);
    }),
  );
  it.effect.skipIf(HostProcessPlatform.defaultValue() === "win32")(
    "prefers a verified agy, preserving launcher names and skipping incompatible earlier entries",
    () =>
      Effect.gen(function* () {
        let blocked = false;
        const { installation, fs, path, baseDir } = yield* makeHarness({
          previous: true,
          manifest: Effect.sync(() => (blocked ? withPolicy("broken") : BUNDLED_MODEL_MANIFEST)),
        });
        const first = path.join(baseDir, "first");
        const second = path.join(baseDir, 'cli" ');
        const launcher = path.join(second, "agy");
        const target = path.join(second, "mise");
        yield* fs.makeDirectory(first);
        yield* fs.makeDirectory(second);
        const env = { PATH: `${first}:${second}`, HOME: baseDir, GITHUB_TOKEN: "sensitive" };
        yield* fs.writeFileString(path.join(first, "agy"), "#!/bin/sh\nprintf '1.5.0\\n'\n", {
          mode: 0o755,
        });
        yield* fs.writeFileString(
          target,
          `#!/bin/sh
printf '%s|%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" "$GITHUB_TOKEN" >> "$HOME/probes"
case "$*" in
  --version) printf 'v1.5.18\\n';;
  'acp --help') exit 0;;
  *) exit 1;;
esac
`,
          { mode: 0o755 },
        );
        yield* fs.symlink(target, launcher);
        expect(yield* installation.resolveCompatiblePath(env)).toMatchObject({
          executablePath: launcher,
          harnessPath: null,
          version: "1.5.18",
          source: "path",
          managedVersionDirectory: null,
        });
        expect(yield* installation.resolve(undefined, env)).toMatchObject({
          executablePath: launcher,
          source: "path",
        });
        // The successful launcher result is cached, but the current compatibility policy is not.
        blocked = true;
        expect(yield* installation.resolveCompatiblePath(env)).toBeNull();
        expect(yield* installation.resolve(undefined, env)).toMatchObject({
          source: "managed",
          version: previousVersion,
        });
        expect(yield* fs.readFileString(path.join(baseDir, "probes"))).toBe(
          "--version|true|\nacp --help|true|\n",
        );
        expect(yield* installation.resolve(launcher, env)).toMatchObject({
          executablePath: launcher,
          source: "override",
          version: null,
        });
        expect(yield* installation.resolve("agy", env)).toMatchObject({
          source: "override",
          executablePath: path.join(first, "agy"),
        });
        yield* installation.remove();
        expect(yield* installation.resolve(undefined, env).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        expect((yield* installation.state).canRemove).toBe(false);
      }),
  );

  it.effect.skipIf(HostProcessPlatform.defaultValue() === "win32")(
    "scopes launcher probes to the effective environment, expires shims, and discovers user installs",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir } = yield* makeHarness();
        const directory = path.join(baseDir, ".local", "bin");
        const other = path.join(baseDir, "other");
        const alias = path.join(directory, "agy");
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.makeDirectory(other);
        yield* fs.writeFileString(
          alias,
          `#!/bin/sh
case "$*" in
  --version) read -r version < "$HOME/version"; printf '%s\\n' "$version";;
  'acp --help') exit 0;;
  *) exit 1;;
esac
`,
          { mode: 0o755 },
        );
        const env = { PATH: other, HOME: baseDir };
        const versionPath = path.join(baseDir, "version");
        yield* fs.writeFileString(versionPath, "1.5.6\n");
        yield* fs.writeFileString(path.join(other, "version"), "1.5.8\n");
        expect(yield* installation.resolveCompatiblePath({ PATH: "", HOME: baseDir })).toBeNull();
        expect(yield* installation.resolveCompatiblePath(env)).toMatchObject({
          executablePath: alias,
          version: "1.5.6",
        });
        expect(
          yield* installation.resolveCompatiblePath({ PATH: directory, HOME: other }),
        ).toMatchObject({ version: "1.5.8" });
        yield* fs.writeFileString(versionPath, "1.5.9\n");
        expect((yield* installation.resolveCompatiblePath(env))?.version).toBe("1.5.6");
        yield* TestClock.adjust("5 minutes");
        expect((yield* installation.resolveCompatiblePath(env))?.version).toBe("1.5.9");
        yield* fs.writeFileString(versionPath, "1.5.0\n");
        yield* installation.invalidateUpdateCheck;
        expect(yield* installation.resolveCompatiblePath(env)).toBeNull();
        expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
        expect(yield* fs.exists(path.join(baseDir, "tools", "antigravity-local-probe.json"))).toBe(
          false,
        );
      }),
  );

  it.effect.skipIf(HostProcessPlatform.defaultValue() === "win32")(
    "rejects a managed executable symlink and an agy without ACP support",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir } = yield* makeHarness();
        const managed = yield* writeManagedCli(
          installation.managedDirectory,
          "1.5.15",
          previousReleaseId,
          "antigravity",
        );
        const alias = path.join(baseDir, "agy");
        const env = { PATH: baseDir };
        yield* fs.symlink(managed, alias);
        expect(yield* installation.resolveCompatiblePath(env)).toBeNull();
        expect((yield* installation.resolve(undefined, env)).source).toBe("managed");
        yield* fs.remove(alias);
        yield* fs.writeFileString(
          alias,
          "#!/bin/sh\n[ \"$1\" = --version ] || exit 1\nprintf '1.5.8\\n'\n",
          { mode: 0o755 },
        );
        expect(yield* installation.resolveCompatiblePath(env)).toBeNull();
        expect((yield* installation.resolve(undefined, env)).source).toBe("managed");
        yield* fs.writeFileString(alias, "#!/bin/sh\nprintf '%020000d1.5.9\\n' 0\n", {
          mode: 0o755,
        });
        expect(yield* installation.resolveCompatiblePath(env)).toBeNull();
      }),
  );

  it.effect(
    "coalesces hourly release checks, respects settings, and refreshes on explicit install",
    () =>
      Effect.gen(function* () {
        let enabled = false;
        const archive = Buffer.from(cliContents);
        const { installation, requests } = yield* makeHarness({
          channel: () => "1.5.7",
          platform: "win32",
          archive,
          updateChecksEnabled: Effect.sync(() => enabled),
        });
        yield* installation.checkForUpdate;
        expect(requests).toEqual([]);
        enabled = true;
        yield* Effect.all([installation.checkForUpdate, installation.checkForUpdate], {
          concurrency: "unbounded",
        });
        expect(requests).toHaveLength(1);
        expect(yield* installation.state).toMatchObject({
          version: "1.5.7",
          installedVersion: null,
          canRemove: false,
        });
        yield* TestClock.adjust("59 minutes");
        yield* installation.checkForUpdate;
        expect(requests).toHaveLength(1);
        yield* TestClock.adjust("1 minute");
        yield* installation.checkForUpdate;
        expect(requests).toHaveLength(2);
        yield* installation.invalidateUpdateCheck;
        yield* installation.checkForUpdate;
        expect(requests).toHaveLength(3);
        expect(yield* installation.startUpdate("1.5.7").pipe(Effect.flip)).toMatchObject({
          operation: "update",
        });
        enabled = false;
        yield* installation.start;
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          version: "1.5.7",
          installedVersion: "1.5.7",
          source: "managed",
        });
        expect(requests.filter((url) => url.includes("storage.googleapis.com"))).toHaveLength(1);
        expect(requests.at(-2)).toContain("/manifests/");
      }),
  );

  it.effect("does not offer to remove an empty versions directory", () =>
    Effect.gen(function* () {
      const { installation, fs, path } = yield* makeHarness({
        updateChecksEnabled: Effect.succeed(false),
      });
      yield* fs.makeDirectory(path.join(installation.managedDirectory, "versions"), {
        recursive: true,
      });
      yield* installation.checkForUpdate;
      expect((yield* installation.state).canRemove).toBe(false);
    }),
  );

  it.effect("rechecks the offered version and active installation before starting an update", () =>
    Effect.gen(function* () {
      let version: string | null = "1.5.7";
      const { installation, requests, fs, path } = yield* makeHarness({
        channel: () => version,
        platform: "win32",
        archive: Buffer.from(cliContents),
      });
      const initial = yield* writeManagedCli(installation.managedDirectory, "1.5.4");
      yield* installation.checkForUpdate;
      expect(yield* installation.state).toMatchObject({
        version: "1.5.7",
        installedVersion: "1.5.4",
        source: "managed",
        executablePath: initial,
      });
      version = "1.5.8";
      expect(yield* installation.startUpdate("1.5.7").pipe(Effect.flip)).toMatchObject({
        operation: "update",
      });
      expect((yield* installation.state).version).toBe("1.5.8");
      version = null;
      expect(yield* installation.startUpdate("1.5.8").pipe(Effect.flip)).toMatchObject({
        operation: "update",
      });
      version = "1.5.8";
      yield* writeManagedCli(installation.managedDirectory, "1.5.5", "2".repeat(64));
      expect(yield* installation.startUpdate("1.5.8").pipe(Effect.flip)).toMatchObject({
        operation: "update",
      });
      expect(requests.every((url) => url.includes("/manifests/"))).toBe(true);
      const offered = managedRuntimeCapabilities(installation, yield* installation.state);
      const progress: string[] = [];
      yield* offered.managedUpdate!.run("1.5.8", (message) =>
        Effect.sync(() => {
          progress.push(message);
        }),
      );
      expect(progress).toContain("Downloading Google's official Antigravity runtime.");
      const updated = yield* terminalState(installation);
      expect(updated).toMatchObject({
        phase: "succeeded",
        installedVersion: "1.5.8",
        source: "managed",
      });
      expect(updated.executablePath).toBe((yield* installation.resolve()).executablePath);
      expect(yield* installation.startUpdate("1.5.8").pipe(Effect.flip)).toMatchObject({
        operation: "update",
      });
      expect(requests.filter((url) => url.includes("storage.googleapis.com"))).toHaveLength(1);
      yield* fs.remove(path.join(installation.managedDirectory, "active.json"));
      yield* installation.checkForUpdate;
      expect(yield* installation.state).toMatchObject({
        installedVersion: null,
        source: null,
        executablePath: null,
        canRemove: true,
      });
      yield* fs.remove(installation.managedDirectory, { recursive: true });
      yield* installation.checkForUpdate;
      expect((yield* installation.state).canRemove).toBe(false);
    }),
  );

  it.effect.each([null, "1.5.6", "1.5.7"])(
    "never downgrades a managed CLI when the release channel returns %s",
    (channel) =>
      Effect.gen(function* () {
        const { installation, requests, validations } = yield* makeHarness({
          channel: () => channel,
          platform: "win32",
        });
        const existing = yield* writeManagedCli(installation.managedDirectory, "1.5.7");
        yield* installation.checkForUpdate;
        expect(yield* installation.state).toMatchObject({
          version: "1.5.7",
          installedVersion: "1.5.7",
          executablePath: existing,
        });
        expect(yield* installation.start).toMatchObject({ phase: "verifying", version: "1.5.7" });
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        expect(requests.every((url) => url.includes("/manifests/"))).toBe(true);
        expect(validations.map((value) => value.executable.executablePath)).toEqual([existing]);
      }),
  );

  it.effect.each(["broken", "unsupported"] as const)(
    "prevents activation and reuse when a release becomes %s during validation",
    (status) =>
      Effect.gen(function* () {
        let withdrawn = false;
        const { installation, requests } = yield* makeHarness({
          channel: () => "1.5.7",
          platform: "win32",
          archive: Buffer.from(cliContents),
          manifest: Effect.sync(() => (withdrawn ? withPolicy(status) : BUNDLED_MODEL_MANIFEST)),
          validate: () =>
            Effect.sync(() => {
              withdrawn = true;
            }),
        });
        const existing = yield* writeManagedCli(installation.managedDirectory, "1.5.6");
        yield* installation.checkForUpdate;
        yield* installation.startUpdate("1.5.7");
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "failed",
          version: "1.5.6",
          installedVersion: "1.5.6",
          executablePath: existing,
        });
        expect((yield* installation.resolve()).executablePath).toBe(existing);
        expect((yield* installation.compatibility("1.5.7"))?.status).toBe(status);
        expect(yield* installation.startUpdate("1.5.7").pipe(Effect.flip)).toMatchObject({
          operation: "update",
        });
        yield* writeManagedCli(installation.managedDirectory, "1.5.9", "2".repeat(64));
        yield* installation.checkForUpdate;
        expect(yield* installation.state).toMatchObject({
          installedVersion: "1.5.9",
          version: null,
        });
        expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        expect(yield* installation.start.pipe(Effect.flip)).toMatchObject({ operation: "start" });
        expect(requests.filter((url) => url.includes("storage.googleapis.com"))).toHaveLength(1);
      }),
  );

  it.effect(
    "times out a hung Windows agy, then rechecks persisted native versions against current policy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-agy-probe-" });
        const executable = path.join(baseDir, "agy.EXE");
        const env = {
          Path: `"${baseDir}"`,
          PathExt: ".EXE;.CMD",
          GITHUB_TOKEN: "fixture-private-token",
        };
        yield* fs.writeFileString(executable, "native executable");
        const entered = yield* Deferred.make<void>();
        const calls: string[] = [];
        let blocked = false;
        const spawner = ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (command._tag !== "StandardCommand") return yield* Effect.die("Unexpected pipeline");
            calls.push(command.args.join(" "));
            expect(command.options.forceKillAfter).toBe("1 second");
            expect(command.options.env?.GITHUB_TOKEN).toBeUndefined();
            expect(command.options.extendEnv).toBe(false);
            const hung = calls.length === 1;
            if (hung) yield* Deferred.succeed(entered, undefined);
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(987),
              stdin: Sink.drain,
              stdout: hung ? Stream.never : Stream.make(new TextEncoder().encode("1.5.9\n")),
              stderr: Stream.empty,
              all: Stream.empty,
              exitCode: hung ? Effect.never : Effect.succeed(ChildProcessSpawner.ExitCode(0)),
              isRunning: Effect.succeed(hung),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
        );
        const service = makeHarness({
          baseDir,
          platform: "win32",
          manifest: Effect.sync(() =>
            blocked ? withPolicy("unsupported") : BUNDLED_MODEL_MANIFEST,
          ),
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        const first = (yield* service).installation;
        const hung = yield* first.resolveCompatiblePath(env).pipe(Effect.forkScoped);
        yield* Deferred.await(entered);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("5 seconds");
        expect(yield* Fiber.join(hung)).toBeNull();
        yield* TestClock.adjust("59 seconds");
        expect(yield* first.resolveCompatiblePath(env)).toBeNull();
        expect(calls).toEqual(["--version"]);
        yield* TestClock.adjust("1 second");
        expect(yield* first.resolveCompatiblePath(env)).toMatchObject({
          version: "1.5.9",
          source: "path",
        });
        const cache = yield* fs.readFileString(
          path.join(baseDir, "tools", "antigravity-local-probe.json"),
        );
        expect(cache).not.toContain(env.GITHUB_TOKEN);
        expect(yield* fs.exists(first.managedDirectory)).toBe(false);
        blocked = true;
        const restarted = (yield* service).installation;
        expect(yield* restarted.resolveCompatiblePath(env)).toBeNull();
        blocked = false;
        expect((yield* restarted.resolveCompatiblePath(env))?.version).toBe("1.5.9");
        expect(calls).toEqual(["--version", "--version", "acp --help"]);
        yield* fs.writeFileString(executable, "a different native executable");
        expect((yield* restarted.resolveCompatiblePath(env))?.version).toBe("1.5.9");
        expect(calls).toHaveLength(5);
      }),
  );

  it.effect("leaves a concurrent server's newer managed release active", () =>
    Effect.gen(function* () {
      const validating = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const { installation } = yield* makeHarness({
        channel: () => "1.5.8",
        platform: "win32",
        archive: Buffer.from(cliContents),
        validate: () =>
          Deferred.succeed(validating, undefined).pipe(Effect.andThen(Deferred.await(finish))),
      });
      yield* writeManagedCli(installation.managedDirectory, "1.5.7");
      yield* installation.checkForUpdate;
      yield* installation.startUpdate("1.5.8");
      yield* Deferred.await(validating);
      const latest = yield* writeManagedCli(installation.managedDirectory, "1.5.9", "3".repeat(64));
      yield* Deferred.succeed(finish, undefined);
      expect((yield* terminalState(installation)).phase).toBe("failed");
      expect(yield* installation.resolve()).toMatchObject({
        executablePath: latest,
        version: "1.5.9",
      });
      expect(yield* installation.state).toMatchObject({
        installedVersion: "1.5.9",
        version: "1.5.9",
      });
    }),
  );

  it.effect("verifies both files before activating a streamed download", () =>
    Effect.gen(function* () {
      const enteredValidation = yield* Deferred.make<void>();
      const finishValidation = yield* Deferred.make<void>();
      const { installation, fs, path, validations, requests, stagingReleased } = yield* makeHarness(
        {
          previous: true,
          validate: () =>
            Deferred.succeed(enteredValidation, undefined).pipe(
              Effect.andThen(Deferred.await(finishValidation)),
            ),
        },
      );
      const initial = yield* installation.changes.pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(initial).toMatchObject({ phase: "idle", installedVersion: previousVersion });
      const started = yield* installation.start;
      expect(started).toMatchObject({ phase: "downloading", downloadedBytes: 0 });
      yield* Deferred.await(enteredValidation);
      yield* expectPreviousRelease(installation);
      const validation = validations[0];
      expect(validation?.version).toBe("fixture-new");
      if (!validation) return yield* Effect.die("Expected runtime validation.");
      expect(yield* fs.readFileString(validation.executable.executablePath)).toBe(serverContents);
      expect(yield* fs.readFileString(validation.executable.harnessPath!)).toBe(harnessContents);

      yield* Deferred.succeed(finishValidation, undefined);
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        operationId: started.operationId,
        downloadedBytes: completeArchive.byteLength,
        installedVersion: "fixture-new",
      });
      yield* Deferred.await(stagingReleased);
      const selected = yield* installation.resolve();
      expect(selected).toMatchObject({ source: "managed", version: "fixture-new" });
      expect(path.dirname(selected.harnessPath!)).toBe(path.dirname(selected.executablePath));
      expect(yield* fs.readFileString(selected.executablePath)).toBe(serverContents);
      expect(yield* fs.readFileString(selected.harnessPath!)).toBe(harnessContents);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        expect.arrayContaining([previousReleaseId, releaseAsset().sha256]),
      );
      expect(requests).toEqual([releaseAsset().url]);
    }),
  );

  it.effect.each([
    {
      name: "the expected release",
      protocolVersion: 1,
      agentName: "antigravity-acp",
      version: "fixture-new",
      valid: true,
    },
    {
      name: "the expected release negotiating protocol 2",
      protocolVersion: 2,
      agentName: "antigravity-acp",
      version: "fixture-new",
      valid: true,
    },
    {
      name: "an unsupported protocol",
      protocolVersion: 3,
      agentName: "antigravity-acp",
      version: "fixture-new",
      valid: false,
    },
    { name: "a different agent", agentName: "other-agent", version: "fixture-new", valid: false },
    {
      name: "a different version",
      agentName: "antigravity-acp",
      version: "other-version",
      valid: false,
    },
  ])("validates $name with initialize only and removes the disposable profile", (testCase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const encoder = new TextEncoder();
      const decodeRequest = Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            id: Schema.Union([Schema.String, Schema.Number]),
            method: Schema.String,
          }),
        ),
      );
      const methods: string[] = [];
      const profiles = new Set<string>();
      let closedRuntimes = 0;
      const spawner = ChildProcessSpawner.make(
        Effect.fn("test.spawnAntigravityValidator")(function* (command) {
          if (command._tag !== "StandardCommand") {
            return yield* Effect.die("Expected one validation process.");
          }
          const profile = command.options.env?.GEMINI_HOME;
          if (!profile) return yield* Effect.die("Expected a disposable validation profile.");
          expect(command.options.extendEnv).toBe(false);
          expect(command.options.env?.PATH).toBe("/system/bin");
          for (const key of [
            "APPIMAGE",
            "APPDIR",
            "LD_LIBRARY_PATH",
            "LD_PRELOAD",
            "GITHUB_TOKEN",
            "GOOGLE_API_KEY",
            "BASH_ENV",
            "NODE_OPTIONS",
          ]) {
            expect(command.options.env).not.toHaveProperty(key);
          }
          profiles.add(profile);
          const helper = command.args.includes("-e");
          const output = yield* Queue.unbounded<Uint8Array>();
          const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
          const terminate = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(0)).pipe(
            Effect.asVoid,
          );
          yield* Effect.addFinalizer(() =>
            terminate.pipe(
              Effect.andThen(Queue.shutdown(output)),
              Effect.andThen(
                Effect.sync(() => {
                  if (!helper) closedRuntimes += 1;
                }),
              ),
            ),
          );
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(helper ? 1 : 2),
            exitCode: helper
              ? Effect.succeed(ChildProcessSpawner.ExitCode(0))
              : Deferred.await(exited),
            isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
            kill: () => terminate,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach((bytes: Uint8Array) =>
              Effect.gen(function* () {
                const request = yield* decodeRequest(new TextDecoder().decode(bytes)).pipe(
                  Effect.orDie,
                );
                methods.push(request.method);
                yield* Queue.offer(
                  output,
                  encoder.encode(
                    `${encodeJsonString({
                      jsonrpc: "2.0",
                      id: request.id,
                      ...(request.method === "initialize"
                        ? {
                            result: {
                              protocolVersion: testCase.protocolVersion ?? 1,
                              agentInfo: { name: testCase.agentName, version: testCase.version },
                              agentCapabilities: {
                                loadSession: true,
                                sessionCapabilities: { resume: {} },
                                auth: { logout: {} },
                              },
                              authMethods: [{ id: "oauth-personal", name: "Google" }],
                            },
                          }
                        : {
                            error: {
                              code: -32601,
                              message: "Validation must not sign in or create sessions.",
                            },
                          }),
                    })}\n`,
                  ),
                );
              }),
            ),
            stdout: helper ? Stream.empty : Stream.fromQueue(output),
            stderr: helper
              ? Stream.make(
                  encoder.encode(
                    `${ANTIGRAVITY_AUTH_BROWSER_MARKER}${encodeJsonString(command.args.at(-1))}\n`,
                  ),
                )
              : Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const { installation, stagingReleased } = yield* makeHarness({
        previous: true,
        useDefaultValidation: true,
        environment: appImageEnvironment("/tmp/.mount_tabs", "/system/bin"),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(HostProcessExecutablePath, "/fixture/node"),
      );
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe(
        testCase.valid ? "succeeded" : "failed",
      );
      yield* Deferred.await(stagingReleased);
      expect(methods).toEqual(["initialize"]);
      expect(closedRuntimes).toBe(1);
      expect(profiles.size).toBe(1);
      for (const profile of profiles) {
        expect(yield* fs.exists(profile)).toBe(false);
      }
      if (testCase.valid) {
        expect((yield* installation.resolve()).version).toBe("fixture-new");
      } else {
        yield* expectPreviousRelease(installation);
      }
    }),
  );

  it.effect("accepts an encoded Content-Length when the body is compressed", () =>
    Effect.gen(function* () {
      // dl.google.com gzips the archive and reports the encoded size. The decoded
      // stream is still checked byte for byte and by hash.
      const { installation, validations } = yield* makeHarness({
        contentLength: completeArchive.byteLength - 1_000,
        contentEncoding: "gzip",
      });
      yield* installation.start;
      const state = yield* terminalState(installation);
      expect(state.phase).toBe("succeeded");
      expect(validations).toHaveLength(1);
    }),
  );

  it.effect.each([
    { name: "checksum mismatch", asset: { ...releaseAsset(), sha256: "2".repeat(64) } },
    { name: "short download", archive: completeArchive.subarray(0, -1), asset: releaseAsset() },
    {
      name: "oversized download",
      archive: Buffer.concat([completeArchive, Buffer.from("extra")]),
      asset: releaseAsset(),
    },
    { name: "wrong Content-Length", contentLength: completeArchive.byteLength + 1 },
    { name: "missing harness", archive: Buffer.from(zipFixtures.missingHarness, "base64") },
    { name: "duplicate executable", archive: Buffer.from(zipFixtures.duplicate, "base64") },
    { name: "path traversal", archive: Buffer.from(zipFixtures.traversal, "base64") },
    { name: "symbolic link", archive: Buffer.from(zipFixtures.symlink, "base64") },
    { name: "oversized member", archive: Buffer.from(zipFixtures.oversizedMember, "base64") },
  ])("rejects $name before runtime validation", (options) =>
    Effect.gen(function* () {
      const { installation, validations, stagingReleased, fs, path } = yield* makeHarness({
        ...options,
        previous: true,
      });
      yield* installation.start;
      const state = yield* terminalState(installation);
      expect(state.phase).toBe("failed");
      expect(state.message).toBeTruthy();
      expect(validations).toEqual([]);
      yield* Deferred.await(stagingReleased);
      yield* expectPreviousRelease(installation);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        [previousReleaseId],
      );
    }),
  );

  it.effect.each(["download", "extract", "active pointer"] as const)(
    "preserves the old runtime after an ENOSPC error during %s",
    (stage) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const noSpace = PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method: "write",
          description: "ENOSPC: no space left on device",
        });
        const fileSystem = FileSystem.FileSystem.of({
          ...fs,
          sink: (target, options) =>
            (stage === "download" && target.endsWith("download.zip")) ||
            (stage === "extract" && target.endsWith("agy_acp_server.par"))
              ? fs.sink(target, options).pipe(Sink.mapInputEffect(() => Effect.fail(noSpace)))
              : fs.sink(target, options),
          writeFileString: (target, content, options) =>
            stage === "active pointer" && target.endsWith("contents.tmp")
              ? Effect.fail(noSpace)
              : fs.writeFileString(target, content, options),
        });
        const { installation, stagingReleased, path } = yield* makeHarness({
          previous: true,
          fileSystem,
        });
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("failed");
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(
          (yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).some(
            (name) => name.startsWith(".install-"),
          ),
        ).toBe(false);
        expect(yield* fs.readDirectory(installation.managedDirectory)).toEqual([
          "active.json",
          "versions",
        ]);
      }),
  );

  it.effect.each(["downloading", "extracting", "verifying"] as const)(
    "cancels during %s and waits for open resources to close",
    (phase) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const barrier = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        );
        const { installation, stagingReleased, path, validations } = yield* makeHarness({
          previous: true,
          body:
            phase === "downloading"
              ? Stream.concat(
                  Stream.make(completeArchive.subarray(0, 31)),
                  Stream.fromEffect(barrier.pipe(Effect.as(completeArchive.subarray(31)))),
                )
              : undefined,
          validate: phase === "verifying" ? () => barrier : undefined,
          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            sink: (target, options) =>
              phase === "extracting" && target.endsWith("agy_acp_server.par")
                ? fs
                    .sink(target, options)
                    .pipe(
                      Sink.mapInputEffect((chunk: Uint8Array) => barrier.pipe(Effect.as(chunk))),
                    )
                : fs.sink(target, options),
          }),
        });
        const started = yield* installation.start;
        yield* Deferred.await(entered);
        expect((yield* installation.state).phase).toBe(phase);
        expect(
          (yield* installation.cancel(started.operationId ?? "missing-operation-id")).phase,
        ).toBe("cancelled");
        yield* Deferred.await(interrupted);
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(validations).toHaveLength(phase === "verifying" ? 1 : 0);
        expect(
          yield* fs.readDirectory(path.join(installation.managedDirectory, "versions")),
        ).toEqual([previousReleaseId]);
      }),
  );

  it.effect.each([
    { name: "the committed install", restart: false },
    { name: "a newer install", restart: true },
  ])("does not fail $name when old pointer cleanup fails", (testCase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cleanupStarted = yield* Deferred.make<void>();
      const releaseCleanup = yield* Deferred.make<void>();
      const nextValidationStarted = yield* Deferred.make<void>();
      const releaseNextValidation = yield* Deferred.make<void>();
      const firstWorker = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const cleanupError = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "remove",
        description: "EPERM: pointer temp directory is in use",
      });
      let firstPointer = true;
      let validationCount = 0;
      const { installation, stagingReleased } = yield* makeHarness({
        previous: true,
        validate: () => {
          validationCount += 1;
          return validationCount === 2
            ? Deferred.succeed(nextValidationStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseNextValidation)),
              )
            : Effect.void;
        },
        fileSystem: FileSystem.FileSystem.of({
          ...fs,
          makeTempDirectoryScoped: (settings) => {
            if (settings?.prefix !== "active.json." || !firstPointer) {
              return fs.makeTempDirectoryScoped(settings);
            }
            firstPointer = false;
            return Effect.fiber.pipe(
              Effect.tap((worker) => Deferred.succeed(firstWorker, worker)),
              Effect.andThen(
                Effect.acquireRelease(fs.makeTempDirectory(settings), () =>
                  Deferred.succeed(cleanupStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseCleanup)),
                    Effect.andThen(Effect.die(cleanupError)),
                  ),
                ),
              ),
            );
          },
        }),
      });
      yield* Effect.gen(function* () {
        const first = yield* installation.start;
        yield* Deferred.await(cleanupStarted);
        expect(yield* installation.state).toMatchObject({
          operationId: first.operationId,
          phase: "succeeded",
          installedVersion: "fixture-new",
        });
        const current = testCase.restart ? yield* installation.start : first;
        if (testCase.restart) yield* Deferred.await(nextValidationStarted);

        yield* Deferred.succeed(releaseCleanup, undefined);
        yield* Fiber.await(yield* Deferred.await(firstWorker));
        yield* Deferred.await(stagingReleased);
        expect(yield* installation.state).toMatchObject({
          operationId: current.operationId,
          phase: testCase.restart ? "verifying" : "succeeded",
          installedVersion: "fixture-new",
        });
        expect((yield* installation.resolve()).version).toBe("fixture-new");

        yield* Deferred.succeed(releaseNextValidation, undefined);
        expect(yield* terminalState(installation)).toMatchObject({
          operationId: current.operationId,
          phase: "succeeded",
          installedVersion: "fixture-new",
        });
      }).pipe(
        Effect.ensuring(
          Deferred.succeed(releaseCleanup, undefined).pipe(
            Effect.andThen(Deferred.succeed(releaseNextValidation, undefined)),
          ),
        ),
      );
    }),
  );

  it.effect(
    "shares one install across callers and keeps it alive after the caller scope closes",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { installation, requests, stagingReleased } = yield* makeHarness({
          body: Stream.fromEffect(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(completeArchive),
            ),
          ),
        });
        const callerScope = yield* Scope.make();
        const started = yield* installation.start.pipe(Scope.provide(callerScope));
        yield* Deferred.await(entered);
        yield* Scope.close(callerScope, Exit.void);
        const concurrent = yield* Effect.all([installation.start, installation.start], {
          concurrency: "unbounded",
        });
        expect(concurrent.map((state) => state.operationId)).toEqual([
          started.operationId,
          started.operationId,
        ]);
        expect(
          yield* installation.changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        ).toMatchObject({ phase: "downloading", operationId: started.operationId });
        yield* Deferred.succeed(release, undefined);
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        yield* Deferred.await(stagingReleased);

        const next = yield* installation.start;
        expect(next.operationId).not.toBe(started.operationId);
        expect(
          yield* installation
            .cancel(started.operationId ?? "missing-operation-id")
            .pipe(Effect.flip),
        ).toMatchObject({ operation: "cancel" });
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        expect(requests).toHaveLength(1);
      }),
  );

  it.effect("honors explicit paths and reports invalid overrides without falling back", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-agy-path-test-" });
      const externalDirectory = path.join(baseDir, "external");
      const externalExecutable = path.join(externalDirectory, "agy_acp_server.par");
      const externalHarness = path.join(externalDirectory, "localharness_external");
      yield* fs.makeDirectory(externalDirectory);
      yield* fs.writeFileString(externalExecutable, "external server", { mode: 0o755 });
      yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
      const { installation } = yield* makeHarness({
        baseDir,
        path: externalDirectory,
        previous: true,
      });
      yield* expectPreviousRelease(installation);
      expect(yield* installation.resolve(undefined, { PATH: externalDirectory })).toMatchObject({
        source: "managed",
        version: previousVersion,
      });
      expect(yield* installation.resolve(externalExecutable)).toMatchObject({
        executablePath: yield* fs.realPath(externalExecutable),
        source: "override",
        managedVersionDirectory: null,
      });
      expect(yield* installation.resolve("agy_acp_server.par")).toMatchObject({
        source: "override",
      });
      yield* fs.remove(externalHarness);
      expect(yield* installation.resolve(externalExecutable).pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
      expect(
        yield* installation.resolve(path.join(baseDir, "missing")).pipe(Effect.flip),
      ).toMatchObject({
        operation: "resolve",
      });
      yield* expectPreviousRelease(installation);
      yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
      yield* installation.remove();
      expect(yield* installation.resolve()).toMatchObject({
        source: "path",
        executablePath: yield* fs.realPath(externalExecutable),
      });
      const isolated = yield* makeHarness({ baseDir });
      expect(yield* isolated.installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
      expect(
        yield* isolated.installation.resolve(undefined, { PATH: externalDirectory }),
      ).toMatchObject({
        source: "path",
        executablePath: yield* fs.realPath(externalExecutable),
      });
      expect(
        yield* isolated.installation.resolve("agy_acp_server.par", { PATH: externalDirectory }),
      ).toMatchObject({
        source: "override",
        executablePath: yield* fs.realPath(externalExecutable),
      });
    }),
  );

  it.effect("keeps leased releases available while new sessions resolve the new release", () =>
    Effect.gen(function* () {
      const { installation, fs, stagingReleased } = yield* makeHarness({ previous: true });
      const processScope = yield* Scope.make();
      const oldExecutable = yield* installation.acquire().pipe(Scope.provide(processScope));
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      yield* Deferred.await(stagingReleased);
      const current = yield* installation.resolve();
      expect(current.version).toBe("fixture-new");
      expect(current.executablePath).not.toBe(oldExecutable.executablePath);
      expect(yield* fs.readFileString(oldExecutable.executablePath)).toBe(serverContents);
      expect(yield* installation.remove().pipe(Effect.flip)).toMatchObject({ operation: "remove" });
      yield* Scope.close(processScope, Exit.void);
      yield* installation.remove();
      expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    }),
  );

  it.effect(
    "removes an incomplete active release before reinstalling without a PATH fallback",
    () =>
      Effect.gen(function* () {
        const { installation, baseDir, fs, path } = yield* makeHarness({ previous: true });
        const previous = yield* installation.resolve();
        yield* fs.remove(previous.harnessPath!);
        const externalDirectory = path.join(baseDir, "external");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.writeFileString(
          path.join(externalDirectory, "agy_acp_server.par"),
          "external server",
          {
            mode: 0o755,
          },
        );
        yield* fs.writeFileString(
          path.join(externalDirectory, "localharness_external"),
          "external harness",
          {
            mode: 0o755,
          },
        );
        const restarted = yield* makeHarness({ baseDir, path: externalDirectory });
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "failed",
          installedVersion: null,
          canRemove: true,
        });
        expect(yield* restarted.installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        yield* restarted.installation.remove();
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "idle",
          canRemove: false,
        });
        expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
        yield* restarted.installation.start;
        expect(yield* terminalState(restarted.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "fixture-new",
          canRemove: true,
        });
        yield* Deferred.await(restarted.stagingReleased);
        expect((yield* restarted.installation.resolve()).source).toBe("managed");
      }),
  );

  it.effect("keeps the signed-in profile when the managed runtime is updated", () =>
    Effect.gen(function* () {
      const { installation, fs, path, baseDir, stagingReleased } = yield* makeHarness({
        previous: true,
      });
      // The sign-in lives in the instance profile, outside the managed runtime directory.
      const acpDirectory = path.join(
        baseDir,
        "providers",
        "antigravity",
        "instance",
        "antigravity-acp",
      );
      const tokenPath = path.join(acpDirectory, "acp_token.json");
      const settingsPath = path.join(acpDirectory, "settings.json");
      yield* fs.makeDirectory(acpDirectory, { recursive: true });
      yield* fs.writeFileString(tokenPath, '{"refresh_token":"signed-in"}');
      yield* fs.writeFileString(settingsPath, '{"auth":{"type":"oauth-personal"}}');
      const before = yield* installation.resolve();
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      yield* Deferred.await(stagingReleased);
      const after = yield* installation.resolve();
      expect(after.version).toBe("fixture-new");
      expect(after.executablePath).not.toBe(before.executablePath);
      expect(yield* fs.readFileString(tokenPath)).toBe('{"refresh_token":"signed-in"}');
      expect(yield* fs.readFileString(settingsPath)).toBe('{"auth":{"type":"oauth-personal"}}');
    }),
  );

  it.effect(
    "blocks removal of custom managed paths and leaves external executables and profiles intact",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir } = yield* makeHarness({ previous: true });
        const managed = yield* installation.resolve();
        const externalDirectory = path.join(baseDir, "external");
        const profileDirectory = path.join(baseDir, "providers", "antigravity", "profile");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.makeDirectory(profileDirectory, { recursive: true });
        const externalExecutable = path.join(externalDirectory, "agy_acp_server.par");
        const externalHarness = path.join(externalDirectory, "localharness_external");
        const profilePath = path.join(profileDirectory, "preferences.json");
        yield* fs.writeFileString(externalExecutable, "external server", { mode: 0o755 });
        yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
        yield* fs.writeFileString(profilePath, "{}");
        expect(
          yield* installation.remove([managed.executablePath]).pipe(Effect.flip),
        ).toMatchObject({
          operation: "remove",
        });
        yield* expectPreviousRelease(installation);
        yield* installation.remove([externalExecutable]);
        expect(yield* installation.state).toMatchObject({
          phase: "idle",
          operationId: null,
          installedVersion: null,
        });
        expect(yield* fs.readFileString(externalExecutable)).toBe("external server");
        expect(yield* fs.readFileString(externalHarness)).toBe("external harness");
        expect(yield* fs.readFileString(profilePath)).toBe("{}");
      }),
  );

  it.effect(
    "reuses an immutable Windows release and preserves the pointer when rename is denied",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const archive = Buffer.from(zipFixtures.windows, "base64");
        const asset = releaseAsset(archive, "win32");
        let denyPointerRename = true;
        const renameTargets: string[] = [];
        const { installation, requests, validations } = yield* makeHarness({
          previous: true,
          platform: "win32",
          archive,
          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            rename: (source, target) => {
              renameTargets.push(target);
              return denyPointerRename
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "rename",
                      pathOrDescriptor: target,
                      description: "EPERM: file is in use",
                    }),
                  )
                : fs.rename(source, target);
            },
          }),
        });
        yield* writeRelease(installation.managedDirectory, asset, false);
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("failed");
        yield* expectPreviousRelease(installation);
        expect(renameTargets).toEqual([path.join(installation.managedDirectory, "active.json")]);

        denyPointerRename = false;
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        expect((yield* installation.resolve()).version).toBe("fixture-new");
        expect(requests).toEqual([]);
        expect(validations).toHaveLength(2);
        expect(renameTargets).toEqual([
          path.join(installation.managedDirectory, "active.json"),
          path.join(installation.managedDirectory, "active.json"),
        ]);
      }),
  );

  it.effect.each(["tar.gz", "executable"] as const)(
    "installs the standalone agy CLI from a sha512-verified %s download",
    (format) =>
      Effect.gen(function* () {
        const platform = format === "executable" ? "win32" : "linux";
        const archive = format === "executable" ? Buffer.from(cliContents) : cliTarball();
        const { installation, fs, path, validations, requests } = yield* makeHarness({
          platform,
          archive,
          body: Stream.make(archive),
          asset: cliReleaseAsset(archive, platform),
        });
        const started = yield* installation.start;
        expect(started).toMatchObject({ phase: "downloading", version: "1.5.7" });
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: "1.5.7",
        });
        expect(validations[0]?.executable.harnessPath).toBeNull();
        expect(validations[0]?.version).toBe("1.5.7");
        const selected = yield* installation.resolve();
        expect(selected).toMatchObject({ source: "managed", version: "1.5.7", harnessPath: null });
        expect(path.basename(selected.executablePath)).toBe(
          platform === "win32" ? "agy.exe" : "antigravity",
        );
        expect(yield* fs.readFileString(selected.executablePath)).toBe(cliContents);
        expect(requests).toHaveLength(1);
      }),
  );

  it.effect("rejects a CLI download whose sha512 does not match the manifest", () =>
    Effect.gen(function* () {
      const archive = Buffer.from(cliContents);
      const { installation, validations } = yield* makeHarness({
        platform: "win32",
        archive,
        body: Stream.make(archive),
        asset: { ...cliReleaseAsset(archive, "win32"), sha512: "0".repeat(128) },
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({ phase: "failed" });
      expect(validations).toHaveLength(0);
      expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
    }),
  );

  it.effect("runs a custom agy CLI without a localharness_external sibling", () =>
    Effect.gen(function* () {
      const { installation, fs, path } = yield* makeHarness({ asset: null });
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-agy-cli-" });
      const cli = path.join(directory, "agy");
      yield* fs.writeFileString(cli, "#!/bin/sh\n", { mode: 0o755 });
      const selected = yield* installation.resolve(cli);
      expect(selected).toMatchObject({
        executablePath: cli,
        harnessPath: null,
        source: "override",
        version: null,
      });
    }),
  );

  it.effect("reports unsupported hosts without downloading or changing state", () =>
    Effect.gen(function* () {
      const { installation, requests } = yield* makeHarness({ asset: null, platform: "darwin" });
      expect(yield* installation.start.pipe(Effect.flip)).toMatchObject({ operation: "start" });
      expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
      expect(yield* installation.state).toMatchObject({ phase: "idle", operationId: null });
      expect(requests).toEqual([]);
    }),
  );
});
