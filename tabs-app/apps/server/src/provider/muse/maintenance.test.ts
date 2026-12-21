// Native launcher fixtures adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. (MIT).
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, ServerSettingsError } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@tabs/shared/hostProcess";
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
import { vi } from "vitest";
import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { MuseDriver } from "../Drivers/MuseDriver.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../ProviderEventLoggers.ts";
import { providerUpdateEnvironment } from "../providerInstallationIdentity.ts";
import {
  compareMuseVersions,
  latestMuseVersion,
  museMaintenance,
  parseMuseVersion,
} from "./maintenance.ts";
import * as sdk from "./sdk.ts";

const launcher = "#!/usr/bin/env bash\n# muse-code/launcher-2\n# MUSE_SYNC_UPDATE\nexit 1\n";
const windows = HostProcessPlatform.defaultValue() === "win32";
const layer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-muse-updates-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
  ),
);

const makeLauncher = Effect.fn("test.makeLauncher")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-muse-launcher-" });
  const directory = path.join(yield* fs.realPath(root), "owner's bin");
  yield* fs.makeDirectory(directory);
  const executable = path.join(directory, "muse");
  yield* fs.writeFileString(executable, launcher);
  yield* fs.chmod(executable, 0o755);
  return { directory, executable };
});

const makeDriver = Effect.fn("test.makeMuseDriver")(function* (
  options: {
    enabled?: boolean;
    checks?: boolean;
    channel?: string;
    accountKey?: string;
    custom?: boolean;
    unavailable?: boolean;
  } = {},
) {
  const { directory, executable } = yield* makeLauncher();
  const preferences = yield* SubscriptionRef.make({
    ...DEFAULT_SERVER_SETTINGS,
    enableProviderUpdateChecks: options.checks ?? true,
  });
  const requests: string[] = [];
  let release: string | null = "1.0.3-R10.1";
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: release })));
  });
  const host = vi.spyOn(sdk, "createMuseSdkHost").mockResolvedValue({
    initializeResult: { grantedCapabilities: [] },
    connection: {
      request: vi.fn(async () => ({ providerId: "meta", models: [] })),
      command: vi.fn(async () => ({})),
      mintCommandId: () => "test-command",
      onNotification: () => {},
      onServerRequest: () => {},
      onProtocolError: () => {},
      closed: new Promise(() => {}),
    },
    exited: new Promise(() => {}),
    close: async () => {},
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => host.mockRestore()));
  const probes: Array<NodeJS.ProcessEnv | undefined> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    if (!ChildProcess.isStandardCommand(command) || command.args.join(" ") !== "--version")
      return Effect.die("Unexpected Muse invocation");
    probes.push(command.options.env);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make("muse 1.0.3-R9.12")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  const instance = yield* MuseDriver.create({
    instanceId: ProviderInstanceId.make("muse-channel"),
    displayName: "Muse",
    environment: [
      ...(options.channel
        ? [{ name: "MUSE_CHANNEL", value: options.channel, sensitive: false }]
        : []),
      ...(options.accountKey
        ? [{ name: "META_API_KEY", value: options.accountKey, sensitive: true }]
        : []),
    ],
    enabled: options.enabled ?? true,
    config: { ...MuseDriver.defaultConfig(), binaryPath: options.custom ? executable : "muse" },
  }).pipe(
    Effect.provideService(HostProcessEnvironment, {
      PATH: directory,
      HOME: directory,
      META_API_KEY: "unrelated-test-key",
      MUSE_NO_AUTO_UPDATE: "0",
      MUSE_SYNC_UPDATE: "1",
    }),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provide(
      Layer.mock(ServerSettingsService)({
        getSettings: options.unavailable
          ? Effect.fail(
              new ServerSettingsError({ operation: "read-file", settingsPath: "fixture" }),
            )
          : SubscriptionRef.get(preferences),
        subscribeChanges: Effect.succeed(
          options.unavailable ? Stream.empty : SubscriptionRef.changes(preferences),
        ),
      }),
    ),
  );
  return {
    snapshot: instance.snapshot,
    host,
    executable,
    probes,
    requests,
    setRelease: (version: string | null) => {
      release = version;
    },
    setChecks: (enableProviderUpdateChecks: boolean) =>
      SubscriptionRef.update(preferences, (state) => ({ ...state, enableProviderUpdateChecks })),
  };
});

it.layer(layer)("Muse release channels", (it) => {
  it("compares release revisions numerically and preserves the precision of older CLIs", () => {
    expect(parseMuseVersion("launcher 2.5.0\nmuse v1.0.3-R2198.1")).toBe("1.0.3-R2198.1");
    expect(parseMuseVersion("Muse 1.0.3")).toBe("1.0.3");
    expect(parseMuseVersion("muse 1.2.3-Rbad")).toBeNull();
    expect(parseMuseVersion("muse 1.2.3-R12.3.4")).toBeNull();
    expect(compareMuseVersions("1.2.3-R9.99", "1.2.3-R10")).toBeLessThan(0);
    expect(compareMuseVersions("1.2.3-R10.11", "1.2.3-R10.9")).toBeGreaterThan(0);
    expect(compareMuseVersions("1.2.3-R10", "1.2.3-R10.0")).toBe(0);
    expect(compareMuseVersions("1.2.3", "1.2.3-R10")).toBe(0);
    expect(compareMuseVersions("1.2.4-R1", "1.2.3")).toBeGreaterThan(0);
  });

  it.effect("rejects invalid, oversized and unavailable release manifests", () =>
    Effect.gen(function* () {
      for (const response of [
        Response.json({ version: 12 }),
        Response.json({ version: "1.2.3" }),
        Response.json({ version: "1.2.3-R1; bad" }),
        Response.json({ version: "1.2.3-R9007199254740992" }),
        Response.json({ version: "1.2.3-R1", extra: "x".repeat(64 * 1024) }),
        new Response("unavailable", { status: 503 }),
        new Response("invalid JSON"),
      ]) {
        const version = yield* latestMuseVersion({}).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              expect(request.url).toBe("https://api.meta.ai/muse-code/channels/muse-stable");
              return Effect.succeed(HttpClientResponse.fromWeb(request, response));
            }),
          ),
        );
        expect(version).toBeNull();
      }
    }),
  );

  it.effect("bounds an unresponsive channel", () =>
    Effect.gen(function* () {
      const lookup = yield* latestMuseVersion({}).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.never),
        ),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("4 seconds");
      expect(yield* Fiber.join(lookup)).toBeNull();
    }),
  );

  it.effect.skipIf(windows)(
    "recognizes the default launcher without trusting wrappers or custom paths",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { directory, executable } = yield* makeLauncher();
        const context = {
          binaryPath: "muse",
          resolvedCommandPath: executable,
          realCommandPath: executable,
          platform: "linux" as const,
          env: { MUSE_CHANNEL: "muse-canary", META_API_KEY: "secret" },
        };
        const result = yield* museMaintenance.resolve(context);
        expect(result.update).toMatchObject({
          executable,
          args: ["--version"],
          lockKey: "muse:" + executable,
          env: {
            MUSE_CHANNEL: "muse-canary",
            MUSE_NO_AUTO_UPDATE: "0",
            MUSE_SYNC_UPDATE: "1",
            MUSE_UPDATE_INTERVAL_SECONDS: "0",
          },
        });
        expect(result.update?.env).not.toHaveProperty("META_API_KEY");
        expect(result.update?.command).toContain("owner'\\''s bin/muse' --version");
        expect(result.compareVersions).toBe(compareMuseVersions);
        expect(result.requireVerifiedLatestVersion).toBe(true);
        for (const other of [
          null,
          { ...context, binaryPath: executable },
          { ...context, platform: "win32" as const },
          { ...context, resolvedCommandPath: "/tools/mise/installs/muse/1.2/muse" },
          { ...context, env: { MISE_DATA_DIR: directory } },
          { ...context, env: { MUSE_CHANNEL: "../other" } },
        ])
          expect((yield* museMaintenance.resolve(other)).update).toBeNull();
        for (const content of [
          "standalone binary",
          "#!/bin/bash\n# MUSE_SYNC_UPDATE",
          launcher + "exec mise x muse -- muse\n",
          launcher + "a".repeat(128 * 1024),
        ]) {
          yield* fs.writeFileString(executable, content);
          expect((yield* museMaintenance.resolve(context)).update).toBeNull();
        }
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)(
    "caches passive checks but revalidates both channel and launcher before an update",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* makeDriver({ channel: "muse-canary" });
        const current = yield* fixture.snapshot.refresh;
        expect(current.versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: "1.0.3-R9.12",
          latestVersion: "1.0.3-R10.1",
          canUpdate: true,
        });
        expect(fixture.probes[0]).toMatchObject({
          MUSE_NO_AUTO_UPDATE: "1",
          MUSE_SYNC_UPDATE: "0",
          MISE_OFFLINE: "1",
        });
        expect(fixture.probes[0]).not.toHaveProperty("META_API_KEY");
        yield* fixture.snapshot.refresh;
        yield* fixture.snapshot.resolveMaintenance();
        expect(fixture.requests).toEqual(["https://api.meta.ai/muse-code/channels/muse-canary"]);
        fixture.setRelease("1.0.3-R11");
        expect((yield* fixture.snapshot.resolveMaintenance({ fresh: true })).latestVersion).toBe(
          "1.0.3-R11",
        );
        fixture.setRelease(null);
        expect(
          (yield* fixture.snapshot.resolveMaintenance({ fresh: true })).latestVersion,
        ).toBeNull();
        expect((yield* fixture.snapshot.refresh).versionAdvisory?.canUpdate).toBe(false);
        yield* fs.writeFileString(fixture.executable, "standalone binary");
        expect((yield* fixture.snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
        expect(fixture.requests).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("keeps an explicit account key out of the launcher update", () =>
    Effect.gen(function* () {
      const fixture = yield* makeDriver({ accountKey: "instance-test-key" });
      yield* fixture.snapshot.refresh;
      expect(fixture.host.mock.calls[0]?.[0].environment).toMatchObject({
        META_API_KEY: "instance-test-key",
        MUSE_NO_AUTO_UPDATE: "1",
        MUSE_SYNC_UPDATE: "0",
      });
      const { update } = yield* fixture.snapshot.resolveMaintenance({ fresh: true });
      expect(update).toBeTruthy();
      expect(update?.env).not.toHaveProperty("META_API_KEY");
      const env = providerUpdateEnvironment(
        { META_API_KEY: "host-test-key", MUSE_CHANNEL: "muse-canary" },
        update?.env,
        update?.lockKey,
      );
      expect(env).not.toHaveProperty("META_API_KEY");
      expect(env).toMatchObject({
        MUSE_CHANNEL: "muse-stable",
        MUSE_NO_AUTO_UPDATE: "0",
        MUSE_SYNC_UPDATE: "1",
        MUSE_UPDATE_INTERVAL_SECONDS: "0",
      });
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windows)("recomputes only the advisory when checks change", () =>
    Effect.gen(function* () {
      const fixture = yield* makeDriver({ checks: false });
      yield* fixture.snapshot.refresh;
      expect((yield* fixture.snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
      expect(fixture.requests).toHaveLength(0);
      const probes = fixture.probes.length;
      const offered = yield* Stream.toPull(
        fixture.snapshot.streamChanges.pipe(
          Stream.filter((current) => !!current.versionAdvisory?.canUpdate),
        ),
      );
      yield* fixture.setChecks(true);
      yield* offered;
      expect(fixture.requests).toEqual(["https://api.meta.ai/muse-code/channels/muse-stable"]);
      const cleared = yield* Stream.toPull(
        fixture.snapshot.streamChanges.pipe(
          Stream.filter((current) => current.versionAdvisory?.canUpdate === false),
        ),
      );
      yield* fixture.setChecks(false);
      expect((yield* cleared)[0].versionAdvisory?.latestVersion).toBeNull();
      expect(fixture.probes).toHaveLength(probes);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "unknown channel", channel: "muse-test" },
    { name: "disabled instance", enabled: false },
    { name: "custom binary", custom: true },
    { name: "unavailable settings", unavailable: true },
  ])("stays offline for $name", (options) =>
    Effect.gen(function* () {
      const fixture = yield* makeDriver(options);
      expect((yield* fixture.snapshot.refresh).versionAdvisory?.canUpdate).not.toBe(true);
      expect((yield* fixture.snapshot.resolveMaintenance({ fresh: true })).update).toBeNull();
      expect(fixture.requests).toEqual([]);
      if (options.enabled === false) expect(fixture.probes).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
