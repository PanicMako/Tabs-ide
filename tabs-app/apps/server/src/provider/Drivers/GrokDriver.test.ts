// Update ownership cases adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import {
  installationTargetKey,
  providerUpdateEnvironment,
} from "../providerInstallationIdentity.ts";
import {
  ProviderVersionCache,
  resolveLatestProviderVersion,
} from "../providerMaintenance.modern.ts";
import { GrokDriver } from "./GrokDriver.ts";

import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";

const layerTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-grok-driver-update-",
}).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Disabled Grok must not make an HTTP request")),
    ),
  ),
);

const noSpawner = ChildProcessSpawner.make(() =>
  Effect.die("Disabled Grok must not spawn a process"),
);

// The `#!/bin/sh` stub below cannot be resolved as an executable on Windows.
const windowsHost = HostProcessPlatform.defaultValue() === "win32";

const fixture = Effect.fn("GrokDriver.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-grok-home-" })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const writeExecutable = (file: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "#!/bin/sh\n", { mode: 0o755 });
      return file;
    });
  const accountHome = path.join(root, ".grok-hub");
  const owned = path.join(root, ".grok");
  const launcher = path.join(owned, "bin", "grok");
  const host = {
    PATH: path.join(root, "tools"),
    HOME: root,
    npm_config_user_agent: "npm/11.6.2 node/v24.11.0",
    GROK_API_KEY: "private",
    NODE_OPTIONS: "untrusted",
  };
  const create = (
    binaryPath: string,
    spawner = noSpawner,
    variables: Record<string, string> = {},
  ) =>
    GrokDriver.create({
      instanceId: ProviderInstanceId.make("grok-fixture"),
      displayName: "Grok test",
      enabled: false,
      environment: Object.entries({ GROK_HOME: accountHome, ...variables }).map(
        ([name, value]) => ({
          name,
          value,
          sensitive: false,
        }),
      ),
      config: { ...GrokDriver.defaultConfig(), binaryPath },
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcessEnvironment, host),
      Effect.map((instance) => instance.snapshot.resolveMaintenance),
    );
  return { fs, path, root, owned, launcher, host, writeExecutable, create };
});

const mockTool = (executable: string, probe: (args: ReadonlyArray<string>) => string) =>
  ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
    expect(command.command).toBe(executable);
    expect(command.options.extendEnv).toBe(false);
    expect(command.options.env).not.toHaveProperty("GROK_API_KEY");
    expect(command.options.env).not.toHaveProperty("NODE_OPTIONS");
    expect(command.options.env).not.toHaveProperty("npm_config_user_agent");
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(probe(command.args))),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

it.layer(layerTest)("GrokDriver", (it) => {
  it.effect.skipIf(windowsHost)("updates through the configured executable's own updater", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-grok-driver-" });
      const grokHome = path.join(tempDir, "Grok Home");
      const binaryPath = path.join(grokHome, "bin", "grok");
      yield* fs.makeDirectory(path.dirname(binaryPath), { recursive: true });
      yield* fs.writeFileString(binaryPath, "#!/bin/sh\n");
      yield* fs.chmod(binaryPath, 0o755);

      const instance = yield* GrokDriver.create({
        instanceId: ProviderInstanceId.make("grok-update"),
        displayName: "Grok test",
        enabled: false,
        environment: [{ name: "GROK_HOME", value: grokHome, sensitive: false }],
        config: { ...GrokDriver.defaultConfig(), binaryPath },
      });

      const capabilities = yield* instance.snapshot.resolveMaintenance();
      expect(capabilities.packageName).toBe("@xai-official/grok");
      expect(capabilities.update).toMatchObject({
        command: `'${binaryPath}' update`,
        executable: binaryPath,
        args: ["update"],
      });
      // `grok update` installs under GROK_HOME, so it must target this instance's home.
      expect(capabilities.update?.env?.GROK_HOME).toBe(grokHome);
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawner),
      Effect.scoped,
    ),
  );

  for (const target of [
    "bin/grok-1.0.77",
    "downloads/grok-linux-x86_64",
    "downloads/grok-1.0.88-darwin-arm64",
    "bin/grok",
  ]) {
    it.effect.skipIf(windowsHost)(
      `updates the home owning ${target} even when launched by npx with another account home`,
      () =>
        Effect.gen(function* () {
          const f = yield* fixture();
          const payload = yield* f.writeExecutable(f.path.join(f.owned, target));
          yield* f.fs.makeDirectory(f.path.dirname(f.launcher), { recursive: true });
          if (payload === f.launcher) yield* f.fs.makeDirectory(f.path.join(f.owned, "downloads"));
          else yield* f.fs.symlink(payload, f.launcher);
          const resolve = yield* f.create(f.launcher);
          const capabilities = yield* resolve();
          expect(capabilities).toMatchObject({
            commandPath: payload,
            requireVerifiedLatestVersion: true,
            releaseChannel: "grok-stable",
            update: {
              executable: f.launcher,
              args: ["update"],
              lockKey: "grok",
              env: { GROK_HOME: f.owned },
            },
          });
          const env = providerUpdateEnvironment(
            f.host,
            capabilities.update?.env,
            capabilities.update?.lockKey,
          );
          expect(env.GROK_HOME).toBe(f.owned);
          expect(env).not.toHaveProperty("npm_config_user_agent");
          expect(env).not.toHaveProperty("GROK_API_KEY");
          expect(env).not.toHaveProperty("NODE_OPTIONS");
        }).pipe(Effect.scoped),
    );
  }

  it.effect.skipIf(windowsHost)(
    "does not update unrelated copies, fixed payloads, escaped symlinks, shims or a local dependency",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        for (const file of [
          f.launcher,
          f.path.join(f.owned, "bin/grok-1.0.88"),
          f.path.join(f.root, "tools/grok"),
          f.path.join(f.root, "mise/shims/grok"),
          f.path.join(f.root, "node_modules/@xai-official/grok/bin/grok"),
        ]) {
          yield* f.writeExecutable(file);
          const resolve = yield* f.create(file);
          expect(yield* resolve()).toMatchObject({ update: null, latestVersion: null });
        }
        yield* f.fs.remove(f.launcher);
        const unrelated = yield* f.writeExecutable(
          f.path.join(f.root, "other/downloads/grok-linux-x86_64"),
        );
        yield* f.fs.symlink(unrelated, f.launcher);
        const resolve = yield* f.create(f.launcher);
        expect((yield* resolve()).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "rechecks the account PATH when another executable shadows Grok",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.writeExecutable(f.launcher);
        yield* f.fs.makeDirectory(f.path.join(f.owned, "downloads"));
        const resolve = yield* f.create("grok", noSpawner, {
          PATH: [f.host.PATH, f.path.dirname(f.launcher)].join(":"),
        });
        const before = yield* resolve();
        expect(before.update?.executable).toBe(f.launcher);
        const shadow = yield* f.writeExecutable(f.path.join(f.host.PATH, "grok"));
        const after = yield* resolve({ fresh: true });
        expect(after).toMatchObject({ commandPath: shadow, update: null });
        expect(installationTargetKey(after)).not.toBe(installationTargetKey(before));
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "keeps npm globals inside a Homebrew Node keg on their own prefix with a scoped postinstall allowance",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const prefix = f.path.join(f.root, "Cellar/node/22");
        const file = yield* f.writeExecutable(
          f.path.join(prefix, "lib/node_modules/@xai-official/grok/bin/grok"),
        );
        const npm = yield* f.writeExecutable(f.path.join(f.host.PATH, "npm"));
        const calls: string[][] = [];
        const resolve = yield* f.create(
          file,
          mockTool(npm, (args) => {
            calls.push([...args]);
            return JSON.stringify({ "@xai-official/grok": { latest: "1.0.88" } });
          }),
        );
        const owner = yield* resolve();
        expect(owner.update).toMatchObject({
          executable: "npm",
          args: [
            "install",
            "-g",
            "--prefix",
            prefix,
            "--allow-scripts=@xai-official/grok",
            "@xai-official/grok@latest",
          ],
        });
        expect(calls).toEqual([]);
        expect(yield* resolveLatestProviderVersion(owner)).toBe("1.0.88");
        expect(calls).toEqual([
          ["outdated", "-g", "--prefix", prefix, "--json", "@xai-official/grok"],
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "uses the owning grok-build cask and never falls back to a second script installation",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const binary = yield* f.writeExecutable(
          f.path.join(f.root, "Caskroom/grok-build/1.2.3,456/grok"),
        );
        const brew = yield* f.writeExecutable(f.path.join(f.root, "bin/brew"));
        const calls: string[][] = [];
        let prefix = f.root;
        const resolve = yield* f.create(
          binary,
          mockTool(brew, (args) => {
            calls.push([...args]);
            if (args[0] === "--prefix") return prefix;
            return JSON.stringify({
              casks: [
                {
                  token: "grok-build",
                  tap: "homebrew/cask",
                  installed: "1.2.3,456",
                  version: "1.2.4,789",
                },
              ],
            });
          }),
          { HOMEBREW_NO_AUTO_UPDATE: "1" },
        );
        const owner = yield* resolve();
        expect(owner.update).toMatchObject({
          executable: brew,
          args: ["upgrade", "--cask", "grok-build"],
          lockKey: "homebrew",
        });
        expect(calls).toEqual([["--prefix"]]);
        expect(yield* resolveLatestProviderVersion(owner)).toBe("1.2.4");
        expect(calls).toEqual([["--prefix"], ["info", "--json=v2", "grok-build"]]);
        prefix = f.path.dirname(f.root);
        const mismatch = yield* resolve({ fresh: true });
        expect(mismatch.update).toBeNull();
        expect(yield* resolveLatestProviderVersion(mismatch)).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "reads stable script releases lazily and drops failed or development-channel results",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.writeExecutable(f.launcher);
        yield* f.fs.makeDirectory(f.path.join(f.owned, "downloads"));
        const resolve = yield* f.create(f.launcher);
        const owner = yield* resolve();
        const urls: string[] = [];
        let version = "1.0.88";
        const cache = new Map();
        const client = HttpClient.make((request) => {
          urls.push(request.url);
          const response = version
            ? Response.json({ version })
            : new Response("gone", { status: 410 });
          return Effect.succeed(HttpClientResponse.fromWeb(request, response));
        });
        const read = (fresh = false) =>
          resolveLatestProviderVersion(owner, { fresh }).pipe(
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.provideService(ProviderVersionCache, cache),
          );
        expect(yield* read()).toBe("1.0.88");
        expect(yield* read()).toBe("1.0.88");
        expect(urls).toEqual(["https://registry.npmjs.org/%40xai-official%2Fgrok/latest"]);
        version = "1.0.89-dev";
        expect(yield* read(true)).toBeNull();
        version = "";
        expect(yield* read(true)).toBeNull();
        expect(yield* read()).toBeNull();
        expect(urls).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect("stays manual-only when the configured executable does not exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-grok-missing-" });
      const instance = yield* GrokDriver.create({
        instanceId: ProviderInstanceId.make("grok-missing"),
        displayName: "Grok test",
        enabled: false,
        environment: [],
        config: { ...GrokDriver.defaultConfig(), binaryPath: path.join(tempDir, "grok") },
      });
      expect((yield* instance.snapshot.resolveMaintenance()).update).toBeNull();
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawner),
      Effect.scoped,
    ),
  );
});
