import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { OpenCodeRuntime } from "../opencodeRuntime.ts";
import * as ProviderEventLoggers from "../ProviderEventLoggers.ts";
import { installationTargetKey } from "../providerInstallationIdentity.ts";
import { resolveLatestProviderVersion } from "../providerMaintenance.modern.ts";
import { KiloDriver } from "./KiloDriver.ts";

const layer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "tabs-kilo-maintenance-" }),
  IdAllocator.layer,
  ServerSettings.layerTest(),
  Layer.mock(BackgroundPolicy.BackgroundPolicy)({
    shouldRunScopeWork: () => Effect.succeed(false),
  }),
  Layer.mock(OpenCodeRuntime)({
    createOpenCodeSdkClient: () => {
      throw new Error("A disabled Kilo instance must not start a client");
    },
  }),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected Kilo network call")),
  ),
).pipe(Layer.provideMerge(NodeServices.layer));

const fixture = Effect.fn("KiloDriver.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "Kilo home " })
    .pipe(Effect.flatMap((dir) => fs.realPath(dir)));
  const write = Effect.fnUntraced(function* (relative: string) {
    const file = path.join(root, relative);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "#!/bin/sh\n", { mode: 0o755 });
    return file;
  });
  const native = yield* write(".kilo/bin/kilo");
  const create = (serverUrl = "") =>
    KiloDriver.create({
      instanceId: ProviderInstanceId.make("kilo-fixture"),
      displayName: undefined,
      enabled: false,
      environment: [
        {
          name: "PATH",
          value: [path.join(root, "first"), path.dirname(native)].join(":"),
          sensitive: false,
        },
      ],
      config: { ...KiloDriver.defaultConfig(), binaryPath: "kilo", serverUrl },
    }).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() => Effect.die("Unexpected process while resolving Kilo")),
      ),
      Effect.provideService(HostProcessEnvironment, { HOME: root, PATH: "" }),
      Effect.map((instance) => instance.snapshot.resolveMaintenance),
    );
  return { fs, root, native, create, write };
});

// The fixtures use POSIX executables and symlinks.
const windows = HostProcessPlatform.defaultValue() === "win32";
it.layer(layer)("Kilo maintenance", (it) => {
  it.effect.skipIf(windows)("rechecks a native launcher and its new global package owner", () =>
    Effect.gen(function* () {
      const { fs, root, native, create, write } = yield* fixture();
      const resolve = yield* create();
      const original = yield* resolve();
      expect(original).toMatchObject({
        commandPath: native,
        update: {
          executable: native,
          command: `'${native}' upgrade`,
          lockKey: "kilo-native",
          env: { HOME: root },
        },
      });
      const target = yield* write("node/lib/node_modules/@kilocode/cli/bin/kilo");
      yield* fs.remove(native);
      yield* fs.symlink(target, native);
      expect((yield* resolve()).commandPath).toBe(native);
      const current = yield* resolve({ fresh: true });
      expect(current).toMatchObject({
        commandPath: target,
        packageName: "@kilocode/cli",
        requireVerifiedLatestVersion: true,
        update: {
          executable: "npm",
          args: [
            "install",
            "-g",
            "--prefix",
            root + "/node",
            "--allow-scripts=@kilocode/cli",
            "@kilocode/cli@latest",
          ],
        },
      });
      expect(installationTargetKey(current)).not.toBe(installationTargetKey(original));
      expect((yield* resolve()).commandPath).toBe(target);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "does not upgrade a shadowing binary, custom symlink or project dependency",
    () =>
      Effect.gen(function* () {
        const { fs, native, create, write } = yield* fixture();
        const resolve = yield* create();
        expect((yield* resolve()).update?.executable).toBe(native);
        const shadow = yield* write("first/kilo");
        expect(yield* resolve({ fresh: true })).toMatchObject({
          commandPath: shadow,
          update: null,
        });
        yield* fs.remove(shadow);
        for (const relative of ["custom/kilo", "project/node_modules/@kilocode/cli/bin/kilo"]) {
          const target = yield* write(relative);
          yield* fs.remove(native);
          yield* fs.symlink(target, native);
          const owner = yield* resolve({ fresh: true });
          expect(owner).toMatchObject({ commandPath: target, update: null });
          expect(yield* resolveLatestProviderVersion(owner)).toBeNull();
        }
        yield* fs.remove(native);
        expect((yield* resolve({ fresh: true })).update).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "keeps an external server independent from the installed local CLI",
    () =>
      Effect.gen(function* () {
        const { create } = yield* fixture();
        const resolve = yield* create("https://example.invalid/kilo");
        const remote = yield* resolve({ fresh: true });
        expect(remote).toMatchObject({ packageName: null, update: null });
        expect(remote.commandPath).toBeUndefined();
        expect(yield* resolveLatestProviderVersion(remote)).toBeNull();
      }).pipe(Effect.scoped),
  );
});
