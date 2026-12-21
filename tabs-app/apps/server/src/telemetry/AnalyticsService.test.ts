import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Layer } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { ServerConfig } from "../config.ts";
import { layerTest, ServerSettingsService } from "../serverSettings.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { AnalyticsServiceLayerLive } from "./Layers/AnalyticsService.ts";
import { telemetryDestination } from "./TelemetryConfig.ts";

type Marker = { event: string; distinct_id: string; timestamp: string; uuid: string };
type Batch = { api_key: string; batch: Marker[] };

function fixture(
  requests: Batch[],
  options: {
    env?: Record<string, string>;
    send?: () => Effect.Effect<number>;
    allowed?: boolean;
  } = {},
) {
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      assert.equal(request.url, "http://localhost/batch/");
      assert.equal(request.body._tag, "Uint8Array");
      if (request.body._tag !== "Uint8Array") return yield* Effect.die("Missing batch");
      requests.push(JSON.parse(new TextDecoder().decode(request.body.body)) as Batch);
      const status = options.send ? yield* options.send() : 200;
      return HttpClientResponse.fromWeb(request, new Response(null, { status }));
    }),
  );
  return AnalyticsService.layer.pipe(
    Layer.provideMerge(layerTest({ enableUsageAnalytics: options.allowed ?? true })),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-basic-usage-" })),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, http),
        ConfigProvider.layer(
          ConfigProvider.fromUnknown(
            {
              TABS_POSTHOG_KEY: "local-test",
              TABS_POSTHOG_HOST: "http://localhost/",
              T3CODE_POSTHOG_HOST: "https://unrelated.invalid",
              T3CODE_POSTHOG_KEY: "ignored",
              ...options.env,
            },
            { preserveEmptyStrings: true },
          ),
        ),
      ),
    ),
  );
}

it("wires one consent-aware implementation through both import paths", () => {
  assert.strictEqual(AnalyticsService.layer, AnalyticsServiceLayerLive);
});

it.layer(NodeServices.layer)("production usage analytics", (it) => {
  it.effect(
    "sends only coarse daily markers and discards properties, legacy destinations and unknown events",
    () => {
      const requests: Batch[] = [];
      return Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("server.boot.heartbeat", { projectCount: 14 });
        yield* analytics.record("client.connected", { private: "private" });
        yield* analytics.record("client.turn.requested");
        yield* analytics.record("provider.turn.completed");
        for (let i = 0; i < 25; i++) {
          yield* analytics.record("client.interacted", { path: "private" });
          yield* analytics.record("provider.turn.sent", { model: "private" });
        }
        yield* analytics.flush;
        assert.equal(requests.length, 2);
        assert.equal(requests[0]?.api_key, "local-test");
        assert.deepEqual(
          requests.flatMap((r) => r.batch.map((m) => m.event)),
          ["tabs.installation.opened", "tabs.installation.active"],
        );
        assert.notInclude(JSON.stringify(requests), "private");
        assert.notInclude(JSON.stringify(requests), "projectCount");
        assert.isTrue(requests.every((r) => r.batch[0]?.timestamp.endsWith("T00:00:00.000Z")));
        yield* TestClock.setTime(86_400_000);
        yield* analytics.record("client.interacted");
        yield* analytics.flush;
        assert.equal(requests.length, 3);
        assert.notEqual(requests[1]?.batch[0]?.uuid, requests[2]?.batch[0]?.uuid);
      }).pipe(Effect.provide(fixture(requests, { env: { TABS_TELEMETRY_FLUSH_BATCH_SIZE: "1" } })));
    },
  );

  for (const [name, env] of Object.entries({
    disabled: { TABS_TELEMETRY_ENABLED: "false" },
    malformed: { TABS_TELEMETRY_ENABLED: "invalid" },
    legacy: { T3CODE_TELEMETRY_ENABLED: "false", TABS_TELEMETRY_ENABLED: "true" },
    dnt: { DO_NOT_TRACK: "1", TABS_TELEMETRY_ENABLED: "true" },
    ci: { CI: "true" },
    runner: { GITHUB_ACTIONS: "1" },
    noProject: { TABS_POSTHOG_KEY: "" },
    noDestination: { TABS_POSTHOG_HOST: "" },
    wrongScheme: { TABS_POSTHOG_HOST: "file:///tmp/out" },
    insecureDestination: { TABS_POSTHOG_HOST: "http://remote.invalid" },
    embeddedCredential: { TABS_POSTHOG_HOST: "https://test:example@remote.invalid" },
    invalidDestination: { TABS_POSTHOG_HOST: "not a URL" },
    preference: {},
  })) {
    it.effect(`does not collect, create an ID or transmit while disabled (${name})`, () => {
      const requests: Batch[] = [];
      return Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("server.boot.heartbeat");
        yield* analytics.record("provider.turn.sent");
        yield* analytics.flush;
        const { anonymousIdPath } = yield* ServerConfig;
        assert.isFalse(yield* (yield* FileSystem.FileSystem).exists(anonymousIdPath));
        assert.isEmpty(requests);
      }).pipe(Effect.provide(fixture(requests, { env, allowed: name !== "preference" })));
    });
  }

  it.effect(
    "honors an explicitly empty environment key even through the default config provider",
    () =>
      Effect.gen(function* () {
        const destination = yield* telemetryDestination;
        assert.isNull(destination);
      }).pipe(
        Effect.provide(layerTest()),
        Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-empty-key-" })),
        Effect.provideService(HostProcessEnvironment, { TABS_POSTHOG_KEY: "" }),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({ TABS_POSTHOG_KEY: "" }),
        ),
      ),
  );

  it.effect("development servers require an explicit local opt-in", () =>
    Effect.gen(function* () {
      const dev = { ...(yield* ServerConfig), devUrl: new URL("http://localhost:5733") };
      for (const enabled of [undefined, false, true]) {
        const destination = yield* telemetryDestination.pipe(
          Effect.provideService(ServerConfig, dev),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({
              ...(enabled === undefined ? {} : { TABS_TELEMETRY_ENABLED: enabled }),
              TABS_POSTHOG_KEY: "local-test",
              TABS_POSTHOG_HOST: "http://localhost",
            }),
          ),
        );
        assert.equal(!!destination, enabled === true);
      }
    }).pipe(
      Effect.provide(layerTest()),
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-dev-usage-" })),
    ),
  );

  it.effect("never overrides a managed opt-out and never forces consent on", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      for (const telemetry of [true, false]) {
        const destination = yield* telemetryDestination.pipe(
          Effect.provideService(ServerSettingsService, {
            ...settings,
            managedPolicy: { organization: "Test", lockedSettings: [], limits: { telemetry } },
          }),
        );
        assert.equal(!!destination, telemetry);
      }
    }).pipe(
      Effect.provide(layerTest()),
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "tabs-policy-" })),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          TABS_TELEMETRY_ENABLED: "true",
          TABS_POSTHOG_KEY: "local-test",
        }),
      ),
    ),
  );

  it.effect("drops unsent markers and rotates the ID even for an immediate off-on edit", () => {
    const requests: Batch[] = [];
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { anonymousIdPath } = yield* ServerConfig;
      const analytics = yield* AnalyticsService.AnalyticsService;
      const settings = yield* ServerSettingsService;
      const old = yield* fs.readFileString(anonymousIdPath);
      yield* analytics.record("server.boot.heartbeat");
      yield* settings.updateSettings({ enableUsageAnalytics: false });
      yield* settings.updateSettings({ enableUsageAnalytics: true });
      yield* analytics.record("provider.turn.sent");
      yield* analytics.flush;
      assert.lengthOf(requests, 1);
      assert.lengthOf(requests[0]!.batch, 1);
      assert.equal(requests[0]!.batch[0]!.event, "tabs.installation.active");
      assert.notEqual(requests[0]!.batch[0]!.distinct_id, old);
      yield* settings.updateSettings({ enableUsageAnalytics: false });
      yield* TestClock.adjust("1 second");
      // The timer has fired. Give the real filesystem operation time to finish.
      const present = yield* fs
        .exists(anonymousIdPath)
        .pipe(Effect.repeat({ while: (exists) => exists, times: 100 }));
      assert.isFalse(present);
    }).pipe(Effect.provide(fixture(requests)));
  });

  it.effect("does not restore a failed in-flight batch after the old identity is revoked", () =>
    Effect.gen(function* () {
      const requests: Batch[] = [];
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const service = yield* AnalyticsService.AnalyticsService;
        const settings = yield* ServerSettingsService;
        yield* service.record("server.boot.heartbeat");
        const flush = yield* service.flush.pipe(Effect.forkScoped);
        yield* Deferred.await(started);
        yield* settings.updateSettings({ enableUsageAnalytics: false });
        yield* settings.updateSettings({ enableUsageAnalytics: true });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(flush);
        yield* service.record("client.interacted");
        yield* service.flush;
        assert.lengthOf(requests, 2);
        assert.notEqual(requests[0]!.batch[0]!.distinct_id, requests[1]!.batch[0]!.distinct_id);
        assert.equal(requests[1]!.batch[0]!.event, "tabs.installation.active");
      }).pipe(
        Effect.provide(
          fixture(requests, {
            send: () =>
              requests.length === 1
                ? Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.as(503),
                  )
                : Effect.succeed(200),
          }),
        ),
      );
    }),
  );

  for (const status of [400, 401, 413, 429, 503]) {
    it.effect(`bounds retries and preserves daily UUIDs for HTTP ${status}`, () => {
      const requests: Batch[] = [];
      return Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("server.boot.heartbeat");
        yield* analytics.flush;
        yield* TestClock.adjust("120 seconds");
        assert.lengthOf(requests, status < 429 ? 1 : 5);
        assert.equal(new Set(requests.map((r) => r.batch[0]?.uuid)).size, 1);
      }).pipe(Effect.provide(fixture(requests, { send: () => Effect.succeed(status) })));
    });
  }
});
