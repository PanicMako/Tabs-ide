import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import { resolveLatestProviderVersion } from "../providerMaintenance.modern.ts";
import { DROID_MAINTENANCE, DroidDriver } from "./DroidDriver.ts";

describe("Droid maintenance routing", () => {
  it("uses the standalone updater for Factory's native install path", () => {
    expect(
      DROID_MAINTENANCE.resolve({
        binaryPath: "/Users/test/.local/bin/droid",
        platform: "darwin",
        env: { PATH: "" },
      }).update?.command,
    ).toBe("/Users/test/.local/bin/droid update");
  });

  it("uses Homebrew for a Homebrew-managed binary", () => {
    expect(
      DROID_MAINTENANCE.resolve({
        binaryPath: "/opt/homebrew/bin/droid",
        platform: "darwin",
        env: { PATH: "" },
      }).update?.command,
    ).toBe("brew upgrade droid");
  });

  it("does not update an explicitly managed custom binary", () => {
    expect(
      DROID_MAINTENANCE.resolve({
        binaryPath: "/company/mdm/bin/droid",
        platform: "darwin",
        env: { PATH: "" },
      }),
    ).toEqual({
      provider: "droid" as ProviderDriverKind,
      packageName: "droid",
      update: null,
    });
  });

  it("never infers an npm package from the name droid", () => {
    for (const binaryPath of ["droid", "", "/opt/team/lib/node_modules/droid/bin/droid"]) {
      expect(DROID_MAINTENANCE.resolve({ binaryPath }).update).toBeNull();
    }
    expect(
      DROID_MAINTENANCE.resolve({
        binaryPath: "/Users/test/.local/bin/droid",
        realCommandPath: "/company/mdm/bin/droid",
      }).update,
    ).toBeNull();
  });

  it("quotes the native executable for Windows PowerShell", () => {
    const binaryPath = "C:\\Users\\A B\\AppData\\Local\\Droid\\bin\\droid.exe";
    expect(DROID_MAINTENANCE.resolve({ binaryPath, platform: "win32" }).update?.command).toBe(
      `& '${binaryPath}' update`,
    );
  });
});

const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "tabs-droid-maintenance-" }),
  IdAllocator.layer,
  ServerSettings.layerTest(),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    shouldRunScopeWork: () => Effect.succeed(false),
  }),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected Droid network call")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const fixture = Effect.fn("DroidDriver.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "Droid home " })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const write = Effect.fnUntraced(function* (relative: string, contents = "#!/bin/sh\n") {
    const file = path.join(root, relative);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, contents, { mode: 0o755 });
    return file;
  });
  const native = yield* write(".local/bin/droid");
  const create = (
    spawner = ChildProcessSpawner.make(() => Effect.die("Unexpected Droid command")),
  ) =>
    DroidDriver.create({
      instanceId: ProviderInstanceId.make("droid-fixture"),
      displayName: undefined,
      enabled: false,
      environment: [
        {
          name: "PATH",
          value: path.dirname(native),
          sensitive: false,
        },
      ],
      config: { ...DroidDriver.defaultConfig(), binaryPath: "droid" },
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcessEnvironment, {
        HOME: root,
        PATH: "",
        HOMEBREW_NO_AUTO_UPDATE: "1",
        FACTORY_API_KEY: "secret",
      }),
    );
  return { fs, root, native, create, write };
});

const windows = HostProcessPlatform.defaultValue() === "win32";
it.layer(layer)("Droid installed updates", (it) => {
  it.effect.skipIf(windows)("updates the instance's native executable without querying npm", () =>
    Effect.gen(function* () {
      const { root, native, create } = yield* fixture();
      const instance = yield* create();
      expect(instance.capabilities?.installation).toBe("external");
      const owner = yield* instance.snapshot.resolveMaintenance();
      expect(owner).toMatchObject({
        commandPath: native,
        packageName: null,
        update: {
          executable: native,
          command: `'${native}' update`,
          lockKey: "droid-native",
          env: { HOME: root },
        },
      });
      expect(owner.update?.env).not.toHaveProperty("FACTORY_API_KEY");
      expect(yield* resolveLatestProviderVersion(owner)).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "withdraws a stale native action for unrelated packages, wrappers and missing binaries",
    () =>
      Effect.gen(function* () {
        const { fs, native, create, write } = yield* fixture();
        const { resolveMaintenance: resolve } = (yield* create()).snapshot;
        expect((yield* resolve()).update?.executable).toBe(native);
        for (const file of [
          "custom/droid",
          "node/lib/node_modules/droid/bin/droid",
          "tools/node_modules/.bin/droid",
        ]) {
          const target = yield* write(file);
          yield* fs.remove(native);
          yield* fs.symlink(target, native);
          const owner = yield* resolve({ fresh: true });
          expect(owner).toMatchObject({ commandPath: target, packageName: null, update: null });
          expect(yield* resolveLatestProviderVersion(owner)).toBeNull();
        }
        yield* fs.remove(native);
        yield* write(".local/bin/droid", "#!/bin/sh\nexec mise x droid\n");
        expect((yield* resolve({ fresh: true })).update).toBeNull();
        yield* fs.remove(native);
        expect((yield* resolve({ fresh: true })).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("only offers the Homebrew release returned by the owning prefix", () =>
    Effect.gen(function* () {
      const { fs, root, native, create, write } = yield* fixture();
      const brew = yield* write("bin/brew");
      const target = yield* write("Caskroom/droid/1.0.0/droid");
      yield* fs.remove(native);
      yield* fs.symlink(target, native);
      let prefix = root;
      const calls: string[][] = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
        expect(command.command).toBe(brew);
        expect(command.options.env).not.toHaveProperty("FACTORY_API_KEY");
        expect(command.options.extendEnv).toBe(false);
        calls.push([...command.args]);
        const output =
          command.args[0] === "--prefix"
            ? prefix
            : JSON.stringify({
                casks: [{ token: "droid", installed: "1.0.0", version: "1.0.1" }],
              });
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.encodeText(Stream.make(output)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const { resolveMaintenance: resolve } = (yield* create(spawner)).snapshot;
      const owner = yield* resolve();
      expect(owner).toMatchObject({
        commandPath: target,
        requireVerifiedLatestVersion: true,
        update: { executable: brew, args: ["upgrade", "--cask", "droid"], lockKey: "homebrew" },
      });
      expect(calls).toEqual([["--prefix"]]);
      expect(yield* resolveLatestProviderVersion(owner)).toBe("1.0.1");
      expect(calls).toEqual([["--prefix"], ["info", "--json=v2", "droid"]]);
      prefix = "/";
      expect((yield* resolve({ fresh: true })).update).toBeNull();
    }).pipe(Effect.scoped),
  );
});
