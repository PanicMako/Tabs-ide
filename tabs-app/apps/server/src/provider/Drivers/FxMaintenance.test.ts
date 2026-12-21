// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, ServerSettingsError } from "@tabs/contracts";
import {
  HostProcessArchitecture,
  HostProcessEnvironment,
  HostProcessPlatform,
  HostProcessUserId,
} from "@tabs/shared/hostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { BUNDLED_MODEL_MANIFEST, ModelManifest } from "../ModelManifest.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../ProviderEventLoggers.ts";
import { installationTargetKey } from "../providerInstallationIdentity.ts";
import { makeTargetedProviderUpdateAction } from "../providerMaintenance.modern.ts";
import { FxDriver } from "./FxDriver.ts";
import { fetchLatestFxVersion, FxKernelRelease, makeFxMaintenance } from "./FxMaintenance.ts";

const channel = "https://releases.fx.sh/latest.txt";
const active = { checkLatest: true };
const darwinMagic = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe]);
const linuxMagic = new Uint8Array([0x7f, 0x45, 0x4c, 0x46]);
const windows = HostProcessPlatform.defaultValue() === "win32";
const driverLayer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-fx-advisory-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
);

const fixture = Effect.fn("fx.fixture")(function* (
  options: {
    readonly real?: string;
    readonly alias?: string;
    readonly header?: Uint8Array;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs
    .makeTempDirectoryScoped({ prefix: "tabs-fx-" })
    .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
  const real = path.join(root, options.real ?? "tools/fx-real");
  const alias = path.join(root, options.alias ?? "bin/custom fx");
  const brew = path.join(root, "bin/brew");
  yield* fs.makeDirectory(path.dirname(real), { recursive: true });
  yield* fs.makeDirectory(path.dirname(alias), { recursive: true });
  yield* fs.writeFile(real, options.header ?? darwinMagic, { mode: 0o755 });
  yield* fs.symlink(real, alias);
  const env = {
    HOME: root,
    PATH: path.join(root, "bin"),
    AI_GATEWAY_API_KEY: "fixture",
    NODE_OPTIONS: "untrusted",
    DYLD_INSERT_LIBRARIES: "untrusted",
  };
  const args: string[] = [];
  const requests: string[] = [];
  const spawned = yield* Deferred.make<void>();
  const state = {
    enabled: true,
    broken: false,
    reply: () => new Response("v0.0.15\n"),
    stall: false,
    outputs: {
      "--version": "fx 0.0.13\n",
      "status --json": JSON.stringify({ kind: "status", auth: "missing", model: "default" }),
      "models --json": JSON.stringify({ kind: "models", ids: [] }),
      "--prefix": root,
      "info --json=v2 fx-agent": JSON.stringify({
        formulae: [
          { name: "fx-agent", installed: [{ version: "0.0.13" }], versions: { stable: "0.0.14" } },
        ],
      }),
    } as Record<string, string>,
  };
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, state.reply()));
  });
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
    const key = command.args.join(" ");
    args.push(key);
    const output = state.outputs[key];
    if (output === undefined) return Effect.die("Update command attempted in a fixture");
    expect(command.command).toBe(key === "--prefix" || key.startsWith("info ") ? brew : alias);
    if (command.options.extendEnv === false) {
      expect(command.options.shell).toBe(false);
      expect(command.options.env).not.toHaveProperty("NODE_OPTIONS");
      expect(command.options.env).not.toHaveProperty("AI_GATEWAY_API_KEY");
    }
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: state.stall
          ? Deferred.succeed(spawned, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed(ChildProcessSpawner.ExitCode(0)),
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
  const services = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, client),
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Layer.succeed(HostProcessEnvironment, env),
    Layer.succeed(HostProcessPlatform, "darwin"),
    Layer.succeed(HostProcessArchitecture, "arm64"),
    Layer.succeed(FxKernelRelease, "24.0.0"),
  );
  const current = Effect.sync(() =>
    state.broken
      ? {
          ...BUNDLED_MODEL_MANIFEST,
          compatibility: [
            {
              driver: "fx",
              t3CodeRange: ">=0.0.0",
              ranges: [{ range: ">=0.0.15", status: "broken" as const }],
            },
          ],
        }
      : BUNDLED_MODEL_MANIFEST,
  );
  const make = (overrides: NodeJS.ProcessEnv = {}, binaryPath: string = alias) =>
    makeFxMaintenance({
      binaryPath,
      env: { ...env, ...overrides },
      checksEnabled: Effect.sync(() => state.enabled),
    }).pipe(
      Effect.provideService(ModelManifest, {
        current,
        refresh: current,
        forceRefresh: current,
        refreshInBackground: Effect.void,
      }),
    );
  return {
    root,
    fs,
    path,
    real,
    alias,
    brew,
    services,
    make,
    state,
    requests,
    args,
    spawned,
    resolver: () => make().pipe(Effect.provide(services)),
  };
});

it.effect("accepts only bounded stable versions from the vendor release channel", () =>
  Effect.gen(function* () {
    for (const [body, status, expected] of [
      ["v0.0.15\n", 200, "0.0.15"],
      ["0.0.14", 200, "0.0.14"],
      ["0.0.15", 404, null],
      ["0.0.15", 302, null],
      ["0.0.15-dev", 200, null],
      ["0.0.15\n0.0.16", 200, null],
      ["0.0.015", 200, null],
      ["0.0.9007199254740992", 200, null],
      ["0.0.15" + " ".repeat(128), 200, null],
      [new Uint8Array([0x30, 0x2e, 0x30, 0x2e, 0x31, 0xff]), 200, null],
    ] as const) {
      const client = HttpClient.make((request) => {
        expect(request.url).toBe(channel);
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status })));
      });
      expect(
        yield* fetchLatestFxVersion().pipe(Effect.provideService(HttpClient.HttpClient, client)),
      ).toBe(expected);
    }
  }),
);

it.effect("bounds stalled release requests", () =>
  Effect.gen(function* () {
    const fetch = yield* fetchLatestFxVersion().pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.never),
      ),
      Effect.forkChild,
    );
    yield* TestClock.adjust("4 seconds");
    expect(yield* Fiber.join(fetch)).toBeNull();
  }),
);

it.layer(NodeServices.layer)("Fx installation ownership", (it) => {
  it.effect.skipIf(windows)(
    "pins a manual-only updater to the configured executable and rechecks withdrawals",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        f.state.enabled = false;
        const resolve = yield* f.resolver();
        expect((yield* resolve({ fresh: true })).update).toBeNull();
        expect(f.requests).toEqual([]);
        expect(f.args).toEqual([]);

        f.state.enabled = true;
        const local = yield* resolve();
        expect(local.latestVersion).toBeNull();
        expect(f.requests).toEqual([]);
        const first = yield* resolve(active);
        expect(first).toMatchObject({
          provider: "fx",
          commandPath: f.real,
          packageName: null,
          latestVersion: "0.0.15",
          requireVerifiedLatestVersion: true,
          update: {
            executable: f.alias,
            args: ["upgrade"],
            lockKey: `fx:${f.real}`,
            env: { HOME: f.root },
            command: `'${f.alias}' upgrade`,
          },
        });
        expect(first.update?.env).not.toHaveProperty("AI_GATEWAY_API_KEY");
        expect(first.update?.env).not.toHaveProperty("DYLD_INSERT_LIBRARIES");
        expect(makeTargetedProviderUpdateAction(first, "0.0.15")).toBeNull();
        const ownerKey = installationTargetKey(first);
        expect(ownerKey).toBeTruthy();
        expect(installationTargetKey(local)).toBe(ownerKey);
        expect(yield* resolve(active)).toEqual(first);
        expect(f.requests).toEqual([channel]);
        expect(f.args).toEqual(["--version", "status --json"]);
        f.state.broken = true;
        expect((yield* resolve(active)).latestVersion).toBeNull();
        f.state.broken = false;
        f.state.enabled = false;
        expect((yield* resolve()).update).toBeNull();
        f.state.enabled = true;
        f.state.reply = () => new Response("gone", { status: 410 });
        const withdrawn = yield* resolve({ fresh: true });
        expect(withdrawn.latestVersion).toBeNull();
        expect(installationTargetKey(withdrawn)).toBe(ownerKey);
        expect((yield* resolve(active)).latestVersion).toBeNull();
        expect(f.requests).toEqual([channel, channel]);
        f.state.reply = () => new Response("0.0.16");
        expect((yield* resolve({ fresh: true })).latestVersion).toBe("0.0.16");
        expect((yield* resolve(active)).latestVersion).toBe("0.0.16");
        expect(f.requests).toHaveLength(3);
        yield* f.fs.remove(f.alias);
        expect((yield* resolve({ fresh: true })).update).toBeNull();
        expect(f.requests).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "ignores unrelated fx programs, malformed status, development builds and launchers",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const resolve = yield* f.resolver();
        for (const version of ["35.0.0", "other 0.0.15", "fx 0.0.15-dev", "fx 0.0.15+modified"]) {
          f.state.outputs["--version"] = version;
          expect((yield* resolve({ fresh: true })).update).toBeNull();
        }
        f.state.outputs["--version"] = "fx 0.0.13";
        for (const status of [
          "{}",
          "not json",
          '{"kind":"status"}',
          '{"kind":"other","auth":"missing","model":"default"}',
        ]) {
          f.state.outputs["status --json"] = status;
          expect((yield* resolve({ fresh: true })).update).toBeNull();
        }
        expect(f.requests).toEqual([]);
        const wrapper = yield* fixture({
          header: new TextEncoder().encode("#!/bin/sh\nexec mise x -- fx"),
        });
        expect((yield* (yield* wrapper.resolver())()).update).toBeNull();
        expect(wrapper.args).toEqual([]);
        expect(wrapper.requests).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("bounds stalled ownership probes without looking up a release", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.state.stall = true;
      const resolve = yield* f.resolver();
      const probe = yield* resolve().pipe(Effect.forkChild);
      yield* Deferred.await(f.spawned);
      yield* TestClock.adjust("4 seconds");
      expect((yield* Fiber.join(probe)).update).toBeNull();
      expect(f.requests).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "checks the host before probing and supports native Linux installs",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ header: linuxMagic });
        for (const make of [
          f.make().pipe(Effect.provideService(FxKernelRelease, "23.6.0")),
          f.make().pipe(Effect.provideService(FxKernelRelease, "unknown")),
          f.make().pipe(Effect.provideService(HostProcessPlatform, "win32")),
          f.make().pipe(Effect.provideService(HostProcessArchitecture, "ia32")),
        ]) {
          const resolve = yield* make.pipe(Effect.provide(f.services));
          expect((yield* resolve(active)).update).toBeNull();
        }
        expect(f.requests).toEqual([]);
        expect(f.args).toEqual([]);
        const linux = yield* f
          .make()
          .pipe(Effect.provideService(HostProcessPlatform, "linux"), Effect.provide(f.services));
        expect((yield* linux(active)).update?.executable).toBe(f.alias);
        expect(f.requests).toEqual([channel]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "uses the owning fx-agent formula and never falls back to another brew or the vendor feed",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ real: "Cellar/fx-agent/0.0.13/bin/fx", alias: "bin/fx" });
        const resolve = yield* f.resolver();
        expect((yield* resolve(active)).update).toBeNull();
        yield* f.fs.writeFileString(f.brew, "mock", { mode: 0o755 });
        f.state.outputs["--prefix"] = f.path.dirname(f.root);
        expect((yield* resolve({ fresh: true })).update).toBeNull();
        expect(f.args).not.toContain("info --json=v2 fx-agent");
        f.state.outputs["--prefix"] = f.root;
        const owned = yield* f.resolver();
        const local = yield* owned();
        expect(local.latestVersion).toBeNull();
        expect(f.args).not.toContain("info --json=v2 fx-agent");
        const current = yield* owned(active);
        expect(current).toMatchObject({
          latestVersion: "0.0.14",
          requireVerifiedLatestVersion: true,
          update: {
            executable: f.brew,
            args: ["upgrade", "fx-agent"],
            lockKey: "homebrew",
            env: { HOMEBREW_NO_AUTO_UPDATE: "1" },
          },
        });
        expect(installationTargetKey(current)).toBe(installationTargetKey(local));
        expect(yield* owned(active)).toEqual(current);
        expect(f.args.filter((arg) => arg.startsWith("info "))).toHaveLength(1);
        for (const [name, version, stable] of [
          ["fx", "0.0.13", "0.0.15"],
          ["fx-agent", "1.0.0", "0.0.15"],
          ["fx-agent", "0.0.13", "dev"],
        ]) {
          f.state.outputs["info --json=v2 fx-agent"] = JSON.stringify({
            formulae: [{ name, installed: [{ version }], versions: { stable } }],
          });
          const invalid = yield* owned({ fresh: true });
          expect(invalid.latestVersion).toBeNull();
          expect(installationTargetKey(invalid)).toBe(installationTargetKey(local));
        }
        expect(f.requests).toEqual([]);
        for (const real of ["Cellar/fx/0.0.13/bin/fx", "Caskroom/fx-agent/0.0.13/bin/fx"]) {
          const other = yield* fixture({ real });
          const check = yield* other.resolver();
          expect((yield* check(active)).update).toBeNull();
          expect(other.requests).toEqual([]);
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("keeps package managers and unknown filesystem owners manual", () =>
    Effect.gen(function* () {
      for (const pattern of [
        "mise/installs/fx/0.0.13/bin/fx",
        "mise/command-wrappers/fx",
        "mise/shims/fx",
        "nix/store/hash-fx/bin/fx",
        "opt/local/bin/fx",
        ".volta/bin/fx",
        "node_modules/fx/bin/fx",
      ]) {
        for (const variant of [{ real: pattern }, { alias: pattern }]) {
          const f = yield* fixture(variant);
          const resolve = yield* f.resolver();
          const vendor = pattern.startsWith("mise/");
          expect(yield* resolve(active)).toMatchObject({
            update: null,
            latestVersion: vendor ? "0.0.15" : null,
          });
          expect(f.requests).toEqual(vendor ? [channel] : []);
        }
      }
      const f = yield* fixture();
      for (const name of [
        "MISE_DATA_DIR",
        "MISE_INSTALLS_DIR",
        "MISE_INSTALL_STORE_DIR",
        "MISE_SHIMS_DIR",
        "MISE_SYSTEM_INSTALLS_DIR",
        "MISE_SYSTEM_SHIMS_DIR",
        "MISE_SYSTEM_DATA_DIR",
      ]) {
        for (const directory of [f.path.dirname(f.real), f.path.dirname(f.alias)]) {
          const resolve = yield* f
            .make({ [name]: directory + "/" })
            .pipe(Effect.provide(f.services));
          expect((yield* resolve(active)).update).toBeNull();
        }
      }
      const otherOwner = yield* f
        .make()
        .pipe(Effect.provideService(HostProcessUserId, -1), Effect.provide(f.services));
      expect((yield* otherOwner(active)).update).toBeNull();
      const resolve = yield* f.resolver();
      yield* f.fs.chmod(f.real, 0o555);
      expect((yield* resolve(active)).update).toBeNull();
      yield* f.fs.chmod(f.real, 0o755);
      yield* f.fs.link(f.real, f.path.join(f.root, "another-fx"));
      expect((yield* resolve({ fresh: true })).update).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "bypasses cached PATH resolution when a new launcher shadows the reviewed agent",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture({ alias: "bin/fx" });
        const shadow = f.path.join(f.root, "other");
        yield* f.fs.makeDirectory(shadow);
        const resolve = yield* f
          .make({ PATH: [shadow, f.path.dirname(f.alias)].join(":") }, "fx")
          .pipe(Effect.provide(f.services));
        const reviewed = yield* resolve(active);
        expect(reviewed.update?.executable).toBe(f.alias);
        const launcher = f.path.join(shadow, "fx");
        yield* f.fs.writeFileString(launcher, "#!/bin/sh\nexit 0", { mode: 0o755 });
        const fresh = yield* resolve({ fresh: true });
        expect(fresh).toMatchObject({ commandPath: launcher, update: null, latestVersion: null });
        expect(f.requests).toEqual([channel]);
      }).pipe(Effect.scoped),
  );
});

const driverFixture = Effect.fn("fx.driverFixture")(function* (
  options: { readonly enabled?: boolean; readonly settingsError?: boolean } = {},
) {
  const f = yield* fixture();
  const settings = yield* SubscriptionRef.make({
    ...DEFAULT_SERVER_SETTINGS,
    enableProviderUpdateChecks: true,
  });
  const instance = yield* FxDriver.create({
    instanceId: ProviderInstanceId.make("fx-fixture"),
    displayName: "Fx test",
    enabled: options.enabled ?? true,
    environment: [],
    config: { ...FxDriver.defaultConfig(), binaryPath: f.alias },
  }).pipe(
    Effect.provide(f.services),
    Effect.provide(
      Layer.mock(ServerSettingsService)({
        getSettings: options.settingsError
          ? Effect.fail(
              new ServerSettingsError({ settingsPath: "fixture", operation: "read-file" }),
            )
          : SubscriptionRef.get(settings),
        subscribeChanges: Effect.succeed(
          options.settingsError ? Stream.empty : SubscriptionRef.changes(settings),
        ),
      }),
    ),
  );
  return { ...f, snapshot: instance.snapshot, settings };
});

it.layer(driverLayer)("Fx driver advisories", (it) => {
  it.effect.skipIf(windows)(
    "publishes the reviewed owner, clears the offer when disabled or withdrawn, and preserves the local version",
    () =>
      Effect.gen(function* () {
        const f = yield* driverFixture();
        const initial = yield* f.snapshot.refresh;
        const owner = installationTargetKey(yield* f.snapshot.resolveMaintenance());
        expect(owner).toBeTruthy();
        expect(initial.versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: "0.0.13",
          latestVersion: "0.0.15",
          canUpdate: true,
          updateCommand: `'${f.alias}' upgrade`,
          installationId: owner,
        });
        expect(f.requests).toEqual([channel]);
        const probes = f.args.length;
        const disabled = yield* Stream.toPull(
          f.snapshot.streamChanges.pipe(
            Stream.filter((value) => value.versionAdvisory?.status === "unknown"),
          ),
        );
        yield* SubscriptionRef.update(f.settings, (settings) => ({
          ...settings,
          enableProviderUpdateChecks: false,
        }));
        expect((yield* disabled)[0].versionAdvisory).toMatchObject({
          currentVersion: "0.0.13",
          latestVersion: null,
          canUpdate: false,
          updateCommand: null,
        });
        expect((yield* f.snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        expect(f.requests).toEqual([channel]);
        expect(f.args).toHaveLength(probes);
        yield* SubscriptionRef.update(f.settings, (settings) => ({
          ...settings,
          enableProviderUpdateChecks: true,
        }));
        f.state.reply = () => new Response("", { status: 503 });
        const withdrawn = yield* f.snapshot.resolveMaintenance({ fresh: true });
        expect(installationTargetKey(withdrawn)).toBe(owner);
        expect((yield* f.snapshot.refresh).versionAdvisory).toMatchObject({
          status: "unknown",
          latestVersion: null,
          canUpdate: false,
          installationId: owner,
        });
        expect(f.requests).toEqual([channel, channel]);
        f.state.reply = () => new Response("0.0.13");
        yield* f.snapshot.resolveMaintenance({ fresh: true });
        expect((yield* f.snapshot.refresh).versionAdvisory).toMatchObject({
          status: "current",
          latestVersion: "0.0.13",
          canUpdate: false,
          installationId: owner,
        });
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("skips the channel when disabled or when settings cannot be read", () =>
    Effect.gen(function* () {
      for (const options of [{ enabled: false }, { settingsError: true }]) {
        const f = yield* driverFixture(options);
        yield* f.snapshot.refresh;
        expect((yield* f.snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        expect(f.requests).toEqual([]);
        if (options.enabled === false) expect(f.args).toEqual([]);
      }
    }).pipe(Effect.scoped),
  );
});
