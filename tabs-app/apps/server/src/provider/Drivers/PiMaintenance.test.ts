// Pi maintenance fixtures adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import { CommandResolutionCache } from "@tabs/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  ProviderVersionCache,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "../providerMaintenance.modern.ts";
import { PiDriver } from "./PiDriver.ts";
import { PiMaintenanceResolver } from "./PiMaintenance.ts";

const windows = HostProcessPlatform.defaultValue() === "win32";
const noSpawn = ChildProcessSpawner.make(() => Effect.die("Unexpected installer launch"));
const result = (stdout: string) =>
  Effect.succeed(
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(1),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout: Stream.encodeText(Stream.make(stdout)),
      stderr: Stream.empty,
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    }),
  );
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-pi-owner-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
  ),
);
const pkg = "@earendil-works/pi-coding-agent";
const manifest = { name: pkg, version: "0.80.3", bin: { pi: "./dist/cli.js" } };
const setup = Effect.fn("PiMaintenanceTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-pi-home-" })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const write = Effect.fnUntraced(function* (file: string, body: string, executable = false) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, body);
    if (executable) yield* fs.chmod(file, 0o700);
  });
  const binary = path.join(home, ".local/bin/pi");
  const root = path.join(home, ".pi");
  const cli = path.join(root, "dist/cli.js");
  const json = path.join(root, "package.json");
  const settings = path.join(root, "agent/settings.json");
  const install = Effect.fnUntraced(function* () {
    yield* write(cli, "#!/usr/bin/env node\nprocess.exit(82);\n", true);
    yield* write(json, JSON.stringify(manifest));
    yield* fs.makeDirectory(path.dirname(binary), { recursive: true });
    yield* fs.symlink(cli, binary);
  });
  const resolve = (binaryPath: string, env: NodeJS.ProcessEnv = {}) =>
    resolveProviderMaintenanceCapabilitiesEffect(PiMaintenanceResolver, {
      binaryPath,
      env: { HOME: home, PATH: "", ...env },
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
      Effect.provideService(HostProcessEnvironment, { HOME: home, PATH: "" }),
    );
  return { fs, path, home, write, install, resolve, binary, cli, json, settings };
});

it.layer(layer)("Pi installation ownership", (it) => {
  it.effect("never runs --self through an unrecognized Windows command", () =>
    Effect.gen(function* () {
      const file = "C:\\Users\\Alice\\.local\\bin\\pi.cmd";
      const resolved = yield* PiMaintenanceResolver.resolve({
        binaryPath: "pi",
        resolvedCommandPath: file,
        realCommandPath: file,
        env: { USERPROFILE: "C:\\Users\\Alice", PATH: "" },
        platform: "win32",
      });
      expect(resolved.update).toBeNull();
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, FileSystem.makeNoop({})),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, noSpawn),
    ),
  );

  it.effect.skipIf(windows)(
    "keeps standalone Pi and distro wrappers manual, including custom commands",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        const release = f.path.join(f.home, "usr/lib/pi release/pi");
        const wrapper = f.path.join(f.home, ".bun/bin/pi");
        yield* f.write(release, "#!/bin/sh\nexit 83\n", true);
        yield* f.fs.makeDirectory(f.path.join(f.path.dirname(release), "export-html"));
        const env = { PI_SELF_UPDATE_COMMAND: "arbitrary-hook" };
        expect((yield* f.resolve(release)).update).toBeNull();
        expect((yield* f.resolve(release, env)).update).toBeNull();
        for (const quote of ['"', "'"]) {
          yield* f.write(
            wrapper,
            "#!/bin/sh\nexport PI_SKIP_VERSION_CHECK=1\nexec " +
              quote +
              release +
              quote +
              ' "$@"\n',
            true,
          );
          expect((yield* f.resolve(wrapper)).update).toBeNull();
          expect((yield* f.resolve(wrapper, env)).update).toBeNull();
        }
        const alias = f.path.join(f.home, "usr/lib/pi");
        yield* f.fs.symlink(release, alias);
        yield* f.write(wrapper, "#!/bin/sh\nexec " + alias + ' "$@"\n', true);
        expect((yield* f.resolve(wrapper)).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "requires package, entry point, account and hook settings to agree before --self",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        yield* f.install();
        const native = yield* f.resolve(f.binary, { API_KEY: "private" });
        expect(native.update).toMatchObject({
          args: ["update", "--self"],
          executable: f.binary,
          lockKey: "pi-native",
          env: { HOME: f.home },
        });
        expect(native.commandPath).toBe(f.cli);
        expect(native.requireVerifiedLatestVersion).toBe(true);
        expect(native.update?.env).not.toHaveProperty("API_KEY");
        for (const env of [
          { HOME: "/another-account" },
          { PI_SELF_UPDATE_COMMAND: "custom" },
          { PI_CODING_AGENT_DIR: "~/custom-pi" },
        ])
          expect((yield* f.resolve(f.binary, env)).update).toBeNull();
        for (const body of [
          JSON.stringify({ selfUpdateCommand: ["custom", "update"] }),
          JSON.stringify({ selfUpdateCommand: "unexpected" }),
          "invalid json",
          JSON.stringify({ padding: "x".repeat(65536) }),
        ]) {
          yield* f.write(f.settings, body);
          expect((yield* f.resolve(f.binary)).update).toBeNull();
        }
        yield* f.write(f.settings, '{"selfUpdateCommand":[]}');
        expect((yield* f.resolve(f.binary)).update?.lockKey).toBe("pi-native");
        for (const data of [
          { name: "@other/pi" },
          { version: "bad" },
          { bin: { pi: "other.js" } },
        ]) {
          yield* f.write(f.json, JSON.stringify({ ...manifest, ...data }));
          expect((yield* f.resolve(f.binary)).update).toBeNull();
        }
        yield* f.write(f.json, JSON.stringify(manifest));
        yield* f.write(f.cli, "#!/bin/bash\nexit 83\n", true);
        expect((yield* f.resolve(f.binary)).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "lets a proven npm install use its owner and refuses local checkouts and unknown wrappers",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        const global = f.path.join(f.home, "prefix/lib/node_modules", pkg, "dist/cli.js");
        yield* f.write(global, "#!/usr/bin/env node\n", true);
        yield* f.fs.makeDirectory(f.path.join(f.path.dirname(global), "export-html"));
        const owned = yield* f.resolve(global, { PI_SELF_UPDATE_COMMAND: "untrusted" });
        expect(owned.update?.executable).toBe("npm");
        expect(owned.update?.args).toContain(f.path.join(f.home, "prefix"));
        expect(owned.update?.env).not.toHaveProperty("PI_SELF_UPDATE_COMMAND");
        for (const file of [
          f.binary,
          f.path.join(f.home, "work/node_modules", pkg, "dist/cli.js"),
          f.path.join(f.home, "work/bin/pi"),
        ]) {
          yield* f.write(file, "#!/bin/sh\nexit 83\n", true);
          expect((yield* f.resolve(file)).update).toBeNull();
        }
        expect((yield* f.resolve("pi")).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "uses an active, unpinned mise Pi installation with offline ownership probes",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        const manager = f.path.join(f.home, "bin/mise");
        const shim = f.path.join(f.home, ".local/share/mise/shims/pi");
        const install = f.path.join(f.home, ".local/share/mise/installs/pi/0.80.3");
        const binary = f.path.join(install, "bin/pi");
        yield* f.write(manager, "#!/bin/sh\nexit 83\n", true);
        yield* f.write(binary, "#!/bin/sh\nexit 83\n", true);
        yield* f.fs.makeDirectory(f.path.dirname(shim), { recursive: true });
        yield* f.fs.symlink(manager, shim);
        let requested = "latest";
        const spawner = ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command) || command.command !== manager)
            return Effect.die("Unexpected installer");
          expect(command.options.env).toMatchObject({ MISE_OFFLINE: "1", MISE_AUTO_INSTALL: "0" });
          const tools = [{ install_path: install, requested_version: requested, active: true }];
          switch (command.args.join(" ")) {
            case "which pi":
              return result(binary);
            case "ls --json --installed pi":
              return result(JSON.stringify(tools));
            case "ls --json --installed":
              return result(JSON.stringify({ pi: tools }));
            default:
              return Effect.die("Unexpected mise invocation");
          }
        });
        const resolve = resolveProviderMaintenanceCapabilitiesEffect(PiMaintenanceResolver, {
          binaryPath: shim,
          env: { HOME: f.home, PATH: f.path.dirname(manager) },
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        expect((yield* resolve).update).toMatchObject({ lockKey: "mise", args: ["upgrade", "pi"] });
        requested = "0.80.3";
        expect((yield* resolve).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "rechecks owner and settings on demand without running installers or offline lookups",
    () =>
      Effect.gen(function* () {
        const f = yield* setup();
        yield* f.install();
        const preferences = yield* SubscriptionRef.make({
          ...DEFAULT_SERVER_SETTINGS,
          enableProviderUpdateChecks: false,
        });
        const requests: string[] = [];
        const client = HttpClient.make((request) => {
          requests.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, Response.json({ version: "0.88.1" })),
          );
        });
        let probes = 0;
        // A pre-minimum version stops before RPC discovery while retaining a real version.
        const spawner = ChildProcessSpawner.make((command) => {
          if (!ChildProcess.isStandardCommand(command) || command.args.join(" ") !== "--version")
            return Effect.die("Unexpected Pi command");
          expect(command.options.env).toMatchObject({
            HOME: f.home,
            PI_SKIP_VERSION_CHECK: "1",
            MISE_OFFLINE: "1",
            COREPACK_ENABLE_NETWORK: "0",
          });
          probes++;
          return result("pi 0.80.3\n");
        });
        const first = f.path.join(f.home, "first");
        const instance = yield* PiDriver.create({
          instanceId: ProviderInstanceId.make("pi-maintenance-test"),
          displayName: "Pi",
          enabled: true,
          environment: [{ name: "HOME", sensitive: false, value: f.home }],
          config: { ...PiDriver.defaultConfig(), binaryPath: "pi" },
        }).pipe(
          Effect.provideService(HostProcessEnvironment, {
            HOME: "/service",
            PATH: [first, f.path.dirname(f.binary)].join(":"),
          }),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(HttpClient.HttpClient, client),
          Effect.provide(
            Layer.mock(ServerSettingsService)({
              getSettings: SubscriptionRef.get(preferences),
              subscribeChanges: Effect.succeed(SubscriptionRef.changes(preferences)),
            }),
          ),
        );
        const snapshot = instance.snapshot;
        expect((yield* snapshot.refresh).versionAdvisory?.canUpdate).toBe(false);
        expect((yield* snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        expect(requests).toHaveLength(0);
        const before = probes;
        const available = yield* Stream.toPull(
          snapshot.streamChanges.pipe(Stream.filter((s) => !!s.versionAdvisory?.canUpdate)),
        );
        yield* SubscriptionRef.update(preferences, (s) => ({
          ...s,
          enableProviderUpdateChecks: true,
        }));
        expect((yield* available)[0].versionAdvisory).toMatchObject({
          status: "behind_latest",
          latestVersion: "0.88.1",
        });
        expect(requests).toEqual([
          "https://registry.npmjs.org/" + encodeURIComponent(pkg) + "/latest",
        ]);
        expect(probes).toBe(before);
        yield* f.write(f.settings, '{"selfUpdateCommand":["do-not-execute"]}');
        expect((yield* snapshot.resolveMaintenance()).update?.lockKey).toBe("pi-native");
        expect((yield* snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        yield* f.write(f.settings, "{}");
        expect((yield* snapshot.resolveMaintenance({ fresh: true })).update?.lockKey).toBe(
          "pi-native",
        );
        yield* f.write(f.path.join(first, "pi"), "#!/bin/sh\nexit 83\n", true);
        expect((yield* snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        expect((yield* snapshot.resolveMaintenance()).update).toBeNull();
        expect(probes).toBe(before);
        expect(requests).toHaveLength(1);
      }).pipe(
        Effect.provideService(ProviderVersionCache, new Map()),
        Effect.provideService(CommandResolutionCache, new Map()),
        Effect.scoped,
      ),
  );
});
