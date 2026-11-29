import type { OtlpEndpointCheckInput, OtlpEndpointCheckResult } from "@tabs/contracts";
import { layerOtlpSerialization } from "@tabs/shared/observability";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";
import { OtlpSerialization } from "effect/unstable/observability";
import * as ServerConfig from "../config.ts";

export function checkOtlpEndpoint({ signal, url }: OtlpEndpointCheckInput) {
  return Effect.gen(function* (): Effect.fn.Return<
    OtlpEndpointCheckResult,
    never,
    ServerConfig.ServerConfig | HttpClient.HttpClient
  > {
    const config = yield* ServerConfig.ServerConfig;
    const http = yield* HttpClient.HttpClient;
    const targets: Record<
      typeof signal,
      readonly [string | undefined, typeof config.otlpTracesExport]
    > = {
      traces: [config.otlpTracesUrl, config.otlpTracesExport],
      metrics: [config.otlpMetricsUrl, config.otlpMetricsExport],
      logs: [config.otlpLogsUrl, config.otlpLogsExport],
    };
    const [runningUrl, settings] = targets[signal];
    const body = yield* Effect.gen(function* () {
      const serializer = yield* OtlpSerialization.OtlpSerialization;
      switch (signal) {
        case "traces":
          return serializer.traces({ resourceSpans: [] });
        case "metrics":
          return serializer.metrics({ resourceMetrics: [] });
        case "logs":
          return serializer.logs({ resourceLogs: [] });
      }
    }).pipe(Effect.provide(layerOtlpSerialization(settings.protocol)));

    const startedAt = yield* Clock.currentTimeMillis;
    const response = yield* HttpClient.withScope(http)
      .post(url, {
        body,
        ...(url === runningUrl ? { headers: settings.headers } : {}),
      })
      .pipe(
        Effect.map(({ status }) => status),
        Effect.scoped,
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.withTracerEnabled(false),
        Effect.timeoutOption("5 seconds"),
        Effect.option,
      );
    if (Option.isNone(response)) return { _tag: "Unreachable", timedOut: false };
    if (Option.isNone(response.value)) return { _tag: "Unreachable", timedOut: true };
    const status = response.value.value;
    if (status < 200 || status >= 300) return { _tag: "Rejected", status };
    return {
      _tag: "Accepted",
      latencyMs: Math.max(0, (yield* Clock.currentTimeMillis) - startedAt),
    };
  }).pipe(Effect.provide(FetchHttpClient.layer));
}
