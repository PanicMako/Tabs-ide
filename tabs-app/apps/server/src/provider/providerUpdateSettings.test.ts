import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CursorSettings,
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettingsError,
  type ServerProvider,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";
import { BackgroundPolicy } from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { CopilotDriver } from "./Drivers/CopilotDriver.ts";
import { enrichCursorSnapshot } from "./Layers/CursorProvider.ts";
import { enrichGrokSnapshot } from "./Layers/GrokProvider.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "./ProviderEventLoggers.ts";
import { ProviderRuntimeGeneration } from "./ProviderRuntimeGeneration.ts";
import {
  ProviderVersionCache,
  makeProviderMaintenanceCapabilities,
} from "./providerMaintenance.ts";

const layer = ServerConfig.layerTest(process.cwd(), { prefix: "tabs-advisory-settings-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
  ),
);

const makeFixture = Effect.fn("advisorySettings.fixture")(function* (
  options: { readonly enabled?: boolean; readonly settingsError?: boolean } = {},
) {
  const settings = yield* SubscriptionRef.make({
    ...DEFAULT_SERVER_SETTINGS,
    enableProviderUpdateChecks: options.enabled === false,
  });
  let probes = 0;
  const requests: string[] = [];
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "1.2.0" })));
  });
  // A nonzero result with a known version stops before the SDK starts model discovery.
  const spawner = ChildProcessSpawner.make(() => {
    probes++;
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make("copilot 1.0.0")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });
  const instance = yield* CopilotDriver.create({
    instanceId: ProviderInstanceId.make("advisory-checks"),
    enabled: options.enabled ?? true,
    displayName: "Test account",
    environment: [],
    config: { ...CopilotDriver.defaultConfig(), binaryPath: "/fixture/missing/copilot" },
  }).pipe(
    Effect.provideService(ProviderRuntimeGeneration, "legacy"),
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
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
  const toggle = (enabled: boolean) =>
    Effect.gen(function* () {
      const next = yield* Stream.toPull(
        instance.snapshot.streamChanges.pipe(
          Stream.filter(
            (snapshot) =>
              snapshot.versionAdvisory?.status === (enabled ? "behind_latest" : "unknown"),
          ),
        ),
      );
      yield* SubscriptionRef.update(settings, (value) => ({
        ...value,
        enableProviderUpdateChecks: enabled,
      }));
      return (yield* next)[0];
    });
  return { snapshot: instance.snapshot, toggle, requests, probes: () => probes };
});

it.layer(layer)("provider update settings", (it) => {
  it.effect(
    "updates Copilot advisories in place and returns the advisory on explicit refresh",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const initial = yield* fixture.snapshot.refresh;
        expect(initial.versionAdvisory).toMatchObject({
          currentVersion: "1.0.0",
          status: "unknown",
          latestVersion: null,
        });
        const probes = fixture.probes();
        expect(probes).toBeGreaterThan(0);
        expect(fixture.requests).toEqual([]);
        const on = yield* fixture.toggle(true);
        expect(on.versionAdvisory).toMatchObject({ latestVersion: "1.2.0", canUpdate: false });
        expect(fixture.requests).toHaveLength(1);
        const off = yield* fixture.toggle(false);
        expect(off.versionAdvisory?.latestVersion).toBeNull();
        expect(off.version).toBe(initial.version);
        expect(off.catalogStatus).toBe(initial.catalogStatus);
        expect(fixture.probes()).toBe(probes);
        expect((yield* fixture.snapshot.refresh).versionAdvisory?.latestVersion).toBeNull();
        yield* fixture.toggle(true);
        expect((yield* fixture.snapshot.refresh).versionAdvisory?.latestVersion).toBe("1.2.0");
        expect(fixture.requests).toHaveLength(1);
      }).pipe(Effect.provideService(ProviderVersionCache, new Map()), Effect.scoped),
  );

  it.effect.each([
    { name: "disabled provider", enabled: false },
    { name: "unavailable settings", settingsError: true },
  ])("suppresses update requests with $name", (options) =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(options);
      const snapshot = yield* fixture.snapshot.refresh;
      expect(snapshot.enabled).toBe(options.enabled ?? true);
      if (options.enabled === false) expect(fixture.probes()).toBe(0);
      else expect(snapshot.version).toBe("1.0.0");
      expect(fixture.requests).toEqual([]);
    }).pipe(Effect.provideService(ProviderVersionCache, new Map()), Effect.scoped),
  );

  it.effect.each(["cursor", "grok"] as const)(
    "gates %s lookups and preserves the updater",
    (driver) =>
      Effect.gen(function* () {
        const provider = ProviderDriverKind.make(driver);
        const snapshot: ServerProvider = {
          instanceId: ProviderInstanceId.make(driver),
          driver: provider,
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-04-10T00:00:01.000Z",
          models: [],
          slashCommands: [],
          skills: [],
        };
        const published: ServerProvider[] = [];
        let requests = 0;
        const input = {
          settings: Schema.decodeSync(CursorSettings)({ enabled: true }),
          snapshot,
          maintenanceCapabilities: makeProviderMaintenanceCapabilities({
            provider,
            packageName: "@fixture/cli",
            updateExecutable: "fixture",
            updateArgs: ["update"],
            updateLockKey: "fixture",
          }),
          publishSnapshot: (value: ServerProvider) =>
            Effect.sync(() => {
              published.push(value);
            }),
          httpClient: HttpClient.make((request) => {
            requests++;
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json({ version: "1.1.0" })),
            );
          }),
        };
        const enrich = driver === "cursor" ? enrichCursorSnapshot : enrichGrokSnapshot;
        yield* enrich({ ...input, enableProviderUpdateChecks: false });
        expect(requests).toBe(0);
        expect(published.at(-1)?.versionAdvisory).toMatchObject({
          latestVersion: null,
          canUpdate: true,
          updateCommand: "fixture update",
        });
        yield* enrich({ ...input, enableProviderUpdateChecks: true });
        expect(requests).toBe(1);
        expect(published.at(-1)?.versionAdvisory?.latestVersion).toBe("1.1.0");
      }).pipe(Effect.provideService(ProviderVersionCache, new Map())),
  );
});
