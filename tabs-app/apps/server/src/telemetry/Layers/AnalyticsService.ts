/** Daily adoption markers for installations that allow Tabs usage analytics. */
import { HostProcessArchitecture, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
import packageJson from "../../../package.json" with { type: "json" };
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  clearLegacyTelemetryIdentifier,
  clearTelemetryIdentifier,
  getTelemetryIdentifier,
} from "../Identify.ts";
import { AnalyticsService, type AnalyticsServiceShape } from "../Services/AnalyticsService.ts";
import { telemetryDestination } from "../TelemetryConfig.ts";
import { basicUsageEvent, dailyUsageEventUuid } from "../UsageEvents.ts";

interface BufferedAnalyticsEvent {
  readonly event: string;
  readonly uuid: string;
  readonly capturedAt: string;
}

const TELEMETRY_RETRY_BASE_MS = 5_000;
const TELEMETRY_RETRY_MAX_MS = 5 * 60_000;
const REJECTED_BATCH_STATUSES = new Set([400, 401, 413]);
const MAX_BATCH_ATTEMPTS = 5;

export function telemetryRetryDelayMs(consecutiveFailures: number): number {
  const exponent = Math.max(0, Math.min(16, Math.floor(consecutiveFailures) - 1));
  return Math.min(TELEMETRY_RETRY_MAX_MS, TELEMETRY_RETRY_BASE_MS * 2 ** exponent);
}

const disabled: AnalyticsServiceShape = { record: () => Effect.void, flush: Effect.void };
const bufferSize = (name: string, fallback: number) =>
  Config.number(name).pipe(
    Effect.map((n) => (Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1_000) : fallback)),
    Effect.orElseSucceed(() => fallback),
  );

export const makeAnalyticsService = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  const destination = yield* telemetryDestination;
  yield* clearLegacyTelemetryIdentifier.pipe(Effect.ignore);
  if (!destination || !settings.observeCommits) {
    yield* clearTelemetryIdentifier.pipe(Effect.ignore);
    return disabled;
  }
  const http = yield* HttpClient.HttpClient;
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcessPlatform;
  const arch = yield* HostProcessArchitecture;
  const batchSize = yield* bufferSize("TABS_TELEMETRY_FLUSH_BATCH_SIZE", 20);
  const capacity = yield* bufferSize("TABS_TELEMETRY_MAX_BUFFERED_EVENTS", 1_000);
  const clientType = config.mode === "desktop" ? "desktop-app" : "cli-web-client";
  const identityLock = yield* Semaphore.make(1);
  const deliveryLock = yield* Semaphore.make(1);
  const recordedDays = new Map<string, string>();
  const buffer: BufferedAnalyticsEvent[] = [];
  let identifier: string | null = null;
  let enabled = false;
  let generation = 0;
  let clearPending = false;
  let attempts = 0;
  let retryAt = 0;
  let retry: BufferedAnalyticsEvent[] = [];

  // The observer runs under the settings write lock. Invalidate synchronously,
  // even if a second edit restores consent before the next scheduled flush.
  const observing = yield* settings
    .observeCommits((next) => {
      enabled = next.enableUsageAnalytics === true;
      if (enabled) return;
      generation++;
      identifier = null;
      clearPending = true;
      recordedDays.clear();
      buffer.length = 0;
      retry = [];
      attempts = retryAt = 0;
    })
    .pipe(Effect.result);
  if (Result.isFailure(observing)) {
    yield* clearTelemetryIdentifier.pipe(Effect.ignore);
    return disabled;
  }

  const currentIdentifier = Effect.gen(function* () {
    const before = generation;
    if (clearPending) {
      const removed = yield* Effect.result(clearTelemetryIdentifier);
      if (Result.isFailure(removed) || before !== generation) return null;
      clearPending = false;
    }
    if (!enabled) return null;
    if (!identifier) {
      const id = yield* getTelemetryIdentifier;
      if (before !== generation) return null;
      identifier = id;
    }
    return identifier;
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(ServerConfig, config),
    identityLock.withPermit,
  );
  yield* currentIdentifier;

  const record: AnalyticsServiceShape["record"] = (name) => {
    const event = basicUsageEvent(name);
    if (!event) return Effect.void;
    return Effect.gen(function* () {
      const day = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
      if (!enabled || recordedDays.get(event) === day) return;
      const id = yield* currentIdentifier;
      if (!id || id !== identifier || recordedDays.get(event) === day) return;
      recordedDays.set(event, day);
      buffer.push({
        event,
        uuid: dailyUsageEventUuid(id, event, day),
        capturedAt: `${day}T00:00:00.000Z`,
      });
      if (buffer.length > capacity) buffer.splice(0, buffer.length - capacity);
    });
  };

  const sendBatch = (events: readonly BufferedAnalyticsEvent[], id: string) =>
    HttpClientRequest.post(`${destination.host}/batch/`).pipe(
      HttpClientRequest.bodyJson({
        api_key: destination.key,
        batch: events.map((marker) => ({
          event: marker.event,
          uuid: marker.uuid,
          distinct_id: id,
          properties: {
            $geoip_disable: true,
            $process_person_profile: false,
            platform,
            arch,
            tabsVersion: packageJson.version,
            clientType,
          },
          timestamp: marker.capturedAt,
        })),
      }),
      Effect.flatMap((request) =>
        identifier === id && enabled
          ? http
              .execute(request)
              .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.asVoid)
          : Effect.void,
      ),
      Effect.timeout("5 seconds"),
    );

  const flush = Effect.gen(function* () {
    const id = yield* currentIdentifier;
    if (!id || (yield* Clock.currentTimeMillis) < retryAt) return;
    while (enabled && id === identifier) {
      const batch = retry.length ? retry : buffer.splice(0, batchSize);
      if (batch.length === 0) return;
      const sent = yield* Effect.result(sendBatch(batch, id));
      // A late failure must not put opted-out markers back in the queue.
      if (identifier !== id) return;
      retry = [];
      if (Result.isSuccess(sent)) {
        attempts = retryAt = 0;
        continue;
      }
      const error = sent.failure;
      const rejected =
        error._tag === "HttpClientError" &&
        error.reason._tag === "StatusCodeError" &&
        REJECTED_BATCH_STATUSES.has(error.reason.response.status);
      const now = yield* Clock.currentTimeMillis;
      if (identifier !== id) return;
      attempts++;
      retryAt = now + telemetryRetryDelayMs(attempts);
      if (rejected || attempts >= MAX_BATCH_ATTEMPTS) attempts = 0;
      else retry = batch;
      return;
    }
  }).pipe(deliveryLock.withPermit);

  yield* Effect.forever(Effect.sleep("1 second").pipe(Effect.andThen(flush))).pipe(
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() => flush.pipe(Effect.timeout("1 second"), Effect.ignore));
  return AnalyticsService.of({ record, flush });
});

export const AnalyticsServiceLayerLive = Layer.effect(AnalyticsService, makeAnalyticsService);
