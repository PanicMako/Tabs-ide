// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
/**
 * Live CLIProxyAPI and read-only HTTP quota snapshots for config subscribers.
 * Source failures keep a visible row with a credential-free error.
 *
 * @module usage/UsageLimitSources
 */
import { createHash } from "node:crypto";

import {
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL,
  HttpQuotaResponse,
  PROVIDER_SECRET_REDACTED,
  UsageLimitSourceError,
  type ProviderConsumeResetCreditResult,
  type ProviderDriverKind,
  type ServerSettings,
  type UsageLimitSourceAccount,
  type UsageLimitSourceConfig,
  type UsageLimitSourceConsumeResetCreditInput,
  type UsageLimitSourceId,
  type UsageLimitSourceSnapshot,
} from "@tabs/contracts";
import { resolveServerBackgroundActivitySettings } from "@tabs/shared/backgroundActivitySettings";
import {
  hubRoutes,
  matchingHubs,
  normalizeHttpQuotaEndpoint,
  normalizeHubEndpoint,
  windowLimitsModel,
} from "@tabs/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as SecretResolver from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { makeCliproxyApi } from "./cliproxyApi.ts";

export class UsageLimitSources extends Context.Service<
  UsageLimitSources,
  {
    readonly current: Effect.Effect<ReadonlyArray<UsageLimitSourceSnapshot>>;
    /** The current set followed by every change, with repeats dropped. */
    readonly streamChanges: Stream.Stream<ReadonlyArray<UsageLimitSourceSnapshot>>;
    /** Re-read every source now. Never fails; failures land on the snapshot. */
    readonly refresh: Effect.Effect<void>;
    /** Read the routed hub without borrowing previous account usage for recovery. */
    readonly readHubForRecovery: (
      endpoint: string,
    ) => Effect.Effect<UsageLimitSourceSnapshot | null>;
    readonly consumeResetCredit: (
      input: UsageLimitSourceConsumeResetCreditInput,
    ) => Effect.Effect<ProviderConsumeResetCreditResult, UsageLimitSourceError>;
  }
>()("tabs/usage/UsageLimitSources") {}

// Hub reads fan out to every account. Manual refreshes bypass this interval.
const HUB_AUTOMATIC_READ_INTERVAL_MS = 5 * 60_000;
const HTTP_QUOTA_MAX_BYTES = 1024 * 1024;
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeQuota = Schema.decodeUnknownEffect(HttpQuotaResponse);
const isSourceError = Schema.is(UsageLimitSourceError);

/** Do not pass through an upstream error body, exception message or request URL. */
function httpFailure(error: unknown): string {
  if (isSourceError(error)) return error.detail;
  if (Cause.isTimeoutError(error)) return "The quota source did not respond within 10 seconds.";
  if (HttpClientError.isHttpClientError(error) && error.reason._tag === "StatusCodeError") {
    const status = error.reason.response.status;
    if (status === 401 || status === 403)
      return `HTTP ${status}. Check the bearer token and its permissions.`;
    if (status === 404) return "HTTP 404. Check the quota endpoint path.";
    if (status === 429) return "HTTP 429. Too many requests. Try again later.";
    if (status >= 300 && status < 400) return "The quota endpoint redirected. Enter its final URL.";
    return `The quota source returned HTTP ${status}.`;
  }
  return "Could not reach the quota source. Check the connection and use a URL without redirects.";
}

function duplicateIds(entries: ReadonlyArray<{ readonly id: string }>) {
  return new Set(entries.map((entry) => entry.id)).size !== entries.length;
}

// HTTP tracing records full URLs, and a schema error can contain the raw response.
// Keep both inside the source boundary, including calls made through a hub.
const privateRequest = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchDefect(() =>
      Effect.fail(
        new UsageLimitSourceError({
          detail: "The request to the quota source failed. Check the connection and refresh.",
        }),
      ),
    ),
    Effect.provideService(Tracer.DisablePropagation, true),
    Effect.withTracerEnabled(false),
  );

const readQuotaBody = Effect.fn("UsageLimitSources.readQuotaBody")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  let bytes = 0;
  const text = yield* response.stream.pipe(
    Stream.mapEffect((chunk) => {
      bytes += chunk.byteLength;
      return bytes > HTTP_QUOTA_MAX_BYTES
        ? Effect.fail(new UsageLimitSourceError({ detail: "HTTP quota response exceeds 1 MiB." }))
        : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );
  const json = yield* decodeJson(text).pipe(
    Effect.mapError(
      () => new UsageLimitSourceError({ detail: "The quota source did not return valid JSON." }),
    ),
  );
  const quota = yield* decodeQuota(json).pipe(
    Effect.mapError(
      () =>
        new UsageLimitSourceError({
          detail: "Expected a version 1 quota document with valid accounts and windows.",
        }),
    ),
  );
  if (
    duplicateIds(quota.accounts) ||
    quota.accounts.some((account) => duplicateIds(account.windows))
  ) {
    return yield* new UsageLimitSourceError({ detail: "Duplicate quota account or window ID." });
  }
  return quota;
});

function watchedSettings(settings: ServerSettings) {
  const { usageLimitSources, secretProviders } = settings;
  const referencedProviders = Object.values(usageLimitSources).flatMap((source) =>
    source.enabled && typeof source.managementKey !== "string"
      ? [[source.managementKey.provider, secretProviders[source.managementKey.provider]] as const]
      : [],
  );
  return { usageLimitSources, secretProviders: Object.fromEntries(referencedProviders) };
}

interface Reading {
  readonly snapshot: UsageLimitSourceSnapshot;
  /** A private comparison key. Never sent to config subscribers. */
  readonly hubCredential?: string;
}

function hubCredential(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function keepLastGoodReadings(
  previous: ReadonlyArray<UsageLimitSourceAccount>,
  next: ReadonlyArray<UsageLimitSourceAccount>,
) {
  return next.map((account) => {
    // A hub can reuse an auth file name. Without a listed login, a failed probe
    // cannot establish that the old reading still belongs to this account.
    if (
      account.usageLimits.unavailable?.reason !== "probeFailed" ||
      account.usageLimits.credentialFingerprint !== undefined ||
      (!account.email && !account.workspaceId)
    )
      return account;
    const last = previous.find(
      (candidate) =>
        candidate.id === account.id &&
        candidate.driver === account.driver &&
        candidate.email === account.email &&
        candidate.workspaceId === account.workspaceId &&
        candidate.usageLimits.credentialFingerprint === undefined,
    );
    if (!last || last.usageLimits.unavailable) return account;
    // Preserve the original check time, but use only the current model list.
    return { ...last, models: account.models };
  });
}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const api = yield* makeCliproxyApi;
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const settingsService = yield* ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const stateRef = yield* Ref.make<ReadonlyArray<Reading>>([]);
  const current = Ref.get(stateRef).pipe(Effect.map((rows) => rows.map((row) => row.snapshot)));
  const changes = yield* Effect.acquireRelease(
    PubSub.unbounded<ReadonlyArray<UsageLimitSourceSnapshot>>(),
    PubSub.shutdown,
  );

  const resolveKey = Effect.fn("UsageLimitSources.resolveKey")(function* (
    id: UsageLimitSourceId,
    config: UsageLimitSourceConfig,
    vaults: ServerSettings["secretProviders"],
  ) {
    const key = yield* requireSettingsSecret(secrets, config.managementKey).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (key === PROVIDER_SECRET_REDACTED || (!key && config.managementKey !== "")) {
      return yield* new UsageLimitSourceError({
        detail:
          config.kind === "http"
            ? "Could not resolve the quota source token."
            : "Could not read the management key from its secret provider.",
      });
    }
    if (config.kind === "cliproxy" && !key) {
      return yield* new UsageLimitSourceError({ detail: "No management key configured." });
    }
    // An unlock can outlive a settings edit. Never send the newly resolved key to an old URL.
    if (typeof config.managementKey !== "string") {
      const provider = config.managementKey.provider;
      const latest = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => undefined));
      if (
        !latest ||
        !Equal.equals(config, latest.usageLimitSources[id]) ||
        !Equal.equals(vaults[provider], latest.secretProviders[provider])
      ) {
        return yield* new UsageLimitSourceError({ detail: "The usage limit source changed." });
      }
    }
    return key;
  }, privateRequest);

  const readSource = Effect.fn("UsageLimitSources.readSource")(function* (
    id: UsageLimitSourceId,
    config: UsageLimitSourceConfig,
    vaults: ServerSettings["secretProviders"],
    previous?: Reading,
    automatic = false,
  ): Effect.fn.Return<Reading> {
    const now = yield* DateTime.now;
    const endpoint =
      config.kind === "cliproxy"
        ? normalizeHubEndpoint(config.url)
        : normalizeHttpQuotaEndpoint(config.url);
    const url = endpoint ? new URL(endpoint) : null;
    const base: UsageLimitSourceSnapshot = {
      id,
      kind: config.kind,
      label: config.label || url?.host || id.trim() || "Usage limit source",
      checkedAt: DateTime.formatIso(now),
      accounts: [],
      ...(endpoint && url && config.kind === "cliproxy" ? { origin: url.origin, endpoint } : {}),
      // A query or token may select a different account on each machine.
      ...(config.kind === "http" && url && !url.search && config.managementKey === ""
        ? { endpoint: url.origin + url.pathname }
        : {}),
    };
    const failed = (error: string) => ({ snapshot: { ...base, error } });
    if (config.kind === "http") {
      if (!endpoint) return failed("Invalid HTTP quota source URL.");
      const token = yield* resolveKey(id, config, vaults).pipe(Effect.result);
      if (token._tag === "Failure") return failed(token.failure.detail);
      const request = HttpClientRequest.get(endpoint).pipe(HttpClientRequest.acceptJson);
      const response = yield* http
        .execute(token.success ? HttpClientRequest.bearerToken(request, token.success) : request)
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(readQuotaBody),
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.scoped,
          Effect.timeout("10 seconds"),
          privateRequest,
          Effect.result,
        );
      if (response._tag === "Failure") return failed(httpFailure(response.failure));
      return { snapshot: { ...base, quotaAccounts: response.success.accounts } };
    }
    const key = yield* resolveKey(id, config, vaults).pipe(Effect.result);
    if (key._tag === "Failure") return failed(key.failure.detail);
    if (!endpoint) return failed("The hub URL is not valid.");
    const credential = hubCredential(key.success);
    const last =
      previous?.hubCredential === credential && previous.snapshot.endpoint === endpoint
        ? previous
        : undefined;
    if (
      automatic &&
      last &&
      last.snapshot.label === base.label &&
      DateTime.toEpochMillis(now) - Date.parse(last.snapshot.checkedAt) <
        HUB_AUTOMATIC_READ_INTERVAL_MS
    ) {
      return last;
    }
    const result = yield* api
      .readAccounts({ url: endpoint, managementKey: key.success })
      .pipe(privateRequest, Effect.result);
    if (result._tag === "Failure") {
      return { ...failed(result.failure.detail), hubCredential: credential };
    }
    const { accounts, unreadProviders } = result.success;
    return {
      hubCredential: credential,
      snapshot: {
        ...base,
        accounts: last ? keepLastGoodReadings(last.snapshot.accounts, accounts) : accounts,
        ...(unreadProviders.length ? { unreadProviders } : {}),
      },
    };
  });

  // Compare and publish under the settings write lock, without holding it across network calls.
  const publish = (settings: ServerSettings, next: ReadonlyArray<Reading>) =>
    settingsService
      .withSettingsSnapshot((latest) =>
        Effect.gen(function* () {
          if (!Equal.equals(watchedSettings(settings), watchedSettings(latest))) return false;
          const previous = yield* Ref.getAndSet(stateRef, next);
          if (!Equal.equals(previous, next))
            yield* PubSub.publish(
              changes,
              next.map((row) => row.snapshot),
            );
          return true;
        }),
      )
      .pipe(
        Effect.catch(() =>
          Effect.logDebug("Could not verify usage limit source settings.").pipe(Effect.as(false)),
        ),
      );

  // Serialize refreshes with redemptions so a slow read cannot restore a spent credit.
  const refreshLock = yield* Semaphore.make(1);
  const refreshSources = Effect.fn("UsageLimitSources.refresh")(
    function* (automatic: boolean) {
      const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (!settings) return;
      const previous = yield* Ref.get(stateRef);
      const entries = Object.entries(settings.usageLimitSources).filter(
        ([, config]) => config.enabled,
      );
      const readings = yield* Effect.forEach(
        entries,
        ([id, config]) =>
          readSource(
            id as UsageLimitSourceId,
            config,
            settings.secretProviders,
            previous.find((row) => row.snapshot.id === id),
            automatic,
          ),
        { concurrency: 4 },
      );
      yield* publish(settings, readings);
    },
    refreshLock.withPermits(1),
    Effect.ignoreCause({ log: true }),
  );
  const refresh = refreshSources(false);

  const readHubForRecovery = Effect.fn("UsageLimitSources.readHubForRecovery")(
    function* (endpoint: string) {
      const route = normalizeHubEndpoint(endpoint);
      if (!route) return null;
      const settings = yield* settingsService.getSettings;
      const hubs = Object.entries(settings.usageLimitSources).flatMap(([id, config]) => {
        if (!config.enabled || config.kind !== "cliproxy") return [];
        const endpoint = normalizeHubEndpoint(config.url);
        return endpoint
          ? [{ id: id as UsageLimitSourceId, kind: config.kind, endpoint, config }]
          : [];
      });
      // Two management keys on the same route can name different tenants.
      const matches = matchingHubs(hubs, route);
      if (matches.length !== 1) return null;
      const { id, config } = matches[0]!;
      const fresh = yield* readSource(id, config, settings.secretProviders);
      if (fresh.snapshot.error) return null;
      // A vault can rotate the key without changing the reference stored in settings.
      if (typeof config.managementKey !== "string") {
        const key = yield* resolveKey(id, config, settings.secretProviders);
        if (fresh.hubCredential !== hubCredential(key)) return null;
      }
      // The UI may retain a last good bar on probe failure. Only the raw response
      // can supply an automatic deadline, and only after rechecking the settings.
      const previous = yield* Ref.get(stateRef);
      const next = previous.map((row) => {
        if (row.snapshot.id !== id) return row;
        if (
          row.hubCredential !== fresh.hubCredential ||
          row.snapshot.endpoint !== fresh.snapshot.endpoint
        ) {
          return fresh;
        }
        return {
          ...fresh,
          snapshot: {
            ...fresh.snapshot,
            accounts: keepLastGoodReadings(row.snapshot.accounts, fresh.snapshot.accounts),
          },
        };
      });
      return (yield* publish(settings, next)) ? fresh.snapshot : null;
    },
    refreshLock.withPermits(1),
    // Include secret resolution, any wait behind a credit redemption and all
    // account probes in one deadline. Failure delivery must remain bounded.
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => null),
  );

  const consumeResetCredit = Effect.fn("UsageLimitSources.consumeResetCredit")(function* (
    input: UsageLimitSourceConsumeResetCreditInput,
  ) {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError(() => new UsageLimitSourceError({ detail: "Could not read hub settings." })),
    );
    const config = settings.usageLimitSources[input.sourceId];
    if (!config?.enabled || config.kind !== "cliproxy") {
      return yield* new UsageLimitSourceError({
        detail: "The usage limit source is missing or disabled.",
      });
    }
    const url = normalizeHubEndpoint(config.url);
    if (!url) return yield* new UsageLimitSourceError({ detail: "The hub URL is not valid." });
    const previous = yield* Ref.get(stateRef);
    const target = previous.find((row) => row.snapshot.id === input.sourceId);
    const account = target?.snapshot.accounts.find((candidate) => candidate.id === input.accountId);
    const credit = account?.usageLimits.resetCredits;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (
      !target ||
      account?.driver !== "codex" ||
      credit?.nextCreditId !== input.creditId ||
      (credit.nextExpiresAt && Date.parse(credit.nextExpiresAt) <= now)
    ) {
      return yield* new UsageLimitSourceError({
        detail: "The reset credit changed. Refresh before retrying.",
      });
    }
    const managementKey = yield* resolveKey(input.sourceId, config, settings.secretProviders);
    if (target.snapshot.endpoint !== url || target.hubCredential !== hubCredential(managementKey)) {
      return yield* new UsageLimitSourceError({
        detail: "The usage limit source changed. Refresh before retrying.",
      });
    }
    const result = yield* api
      .consume({ url, managementKey }, input.accountId, input.creditId)
      .pipe(privateRequest);
    // A refused post-redemption probe must never lend the pre-redemption reading.
    const fresh = yield* readSource(input.sourceId, config, settings.secretProviders);
    yield* publish(
      settings,
      previous.map((row) => (row === target ? fresh : row)),
    );
    return result;
  }, refreshLock.withPermits(1));

  // Subscribe before the initial reads so edits that land during startup cannot be lost.
  const settingsChanges = yield* settingsService.subscribeChanges;
  const intervalChanges = yield* Queue.sliding<Duration.Duration>(1);
  const intervalOf = (settings: ServerSettings) =>
    resolveServerBackgroundActivitySettings(settings).providerHealthRefreshInterval;
  yield* Stream.concat(
    Stream.fromEffect(
      settingsService.getSettings.pipe(
        Effect.map(watchedSettings),
        Effect.orElseSucceed(() => ({ usageLimitSources: {}, secretProviders: {} })),
      ),
    ),
    settingsChanges.pipe(
      Stream.tap((settings) => Queue.offer(intervalChanges, intervalOf(settings))),
      Stream.map(watchedSettings),
    ),
  ).pipe(
    Stream.changes,
    Stream.drop(1),
    Stream.runForEach(() => refresh),
    Effect.forkScoped,
  );

  const interval = settingsService.getSettings.pipe(
    Effect.map(intervalOf),
    Effect.orElseSucceed(() => DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL),
  );
  yield* Stream.concat(Stream.fromEffect(interval), Stream.fromQueue(intervalChanges)).pipe(
    Stream.changes,
    Stream.switchMap((wait) =>
      Duration.isPositive(wait) ? Stream.tick(wait).pipe(Stream.drop(1)) : Stream.empty,
    ),
    Stream.runForEach(() =>
      backgroundPolicy.shouldRunScopeWork({ type: "provider-status" }).pipe(
        Effect.flatMap((shouldRun) => (shouldRun ? refreshSources(true) : Effect.void)),
        Effect.ignoreCause({ log: true }),
      ),
    ),
    Effect.forkScoped,
  );
  yield* refresh.pipe(Effect.forkScoped);

  return {
    current,
    consumeResetCredit,
    readHubForRecovery,
    refresh,
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = yield* current;
          return Stream.concat(Stream.make(snapshot), Stream.fromSubscription(subscription)).pipe(
            Stream.changes,
          );
        }),
      );
    },
  } satisfies UsageLimitSources["Service"];
});

export const layer = Layer.effect(UsageLimitSources, make).pipe(
  Layer.provide(SecretResolver.layer),
);

/** A hub can retry when one routed account has cleared every blocking window. */
export function hubPoolResetAt(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  driver: ProviderDriverKind,
  model: string | null,
  now: number,
): string | null {
  const hubs = sources.filter((source) => source.kind === "cliproxy");
  const routes = hubRoutes(hubs, driver, model, "recovery");
  let earliest = Infinity;
  for (const hub of hubs) {
    if (hub.error || duplicateIds(hub.accounts)) return null;
    const checkedAt = Date.parse(hub.checkedAt);
    for (const account of hub.accounts) {
      if (!routes(account)) continue;
      const { windows, unavailable, checkedAt: probedAt } = account.usageLimits;
      if (unavailable || !(Date.parse(probedAt) >= checkedAt)) return null;
      const rolling =
        account.driver === "claudeAgent" &&
        windows.some(({ id }) => id === "five_hour" || id === "seven_day");
      const plan =
        account.driver === "codex" &&
        windows.some(({ id }) => id === "primary" || id === "secondary");
      let latest: number | null = null;
      for (const window of windows) {
        if (
          window.usedPercent < 100 ||
          (rolling && window.id === "monthly_spend") ||
          (plan && window.id === "individual") ||
          !windowLimitsModel(window, model) ||
          (window.modelIds && (!model || !window.modelIds.includes(model))) ||
          (window.providerIds &&
            (!model || !window.providerIds.includes(model.split("/")[0] ?? "")))
        )
          continue;
        const reset = Date.parse(window.resetsAt ?? "");
        if (!Number.isFinite(reset) || reset <= now) return null;
        latest = latest === null ? reset : Math.max(latest, reset);
      }
      // An account with room is inconsistent with a pool-wide rejection.
      if (latest === null) return null;
      earliest = Math.min(earliest, latest);
    }
  }
  return Number.isFinite(earliest) ? DateTime.formatIso(DateTime.makeUnsafe(earliest)) : null;
}

export class UsageLimitResetFallback extends Context.Reference<{
  readonly resetAt: (
    driver: ProviderDriverKind,
    endpoint: string,
    model: string | null,
  ) => Effect.Effect<string | null>;
}>("tabs/usage/UsageLimitResetFallback", {
  defaultValue: () => ({ resetAt: () => Effect.succeed(null) }),
}) {}

export const layerResetFallback = Layer.effect(
  UsageLimitResetFallback,
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources;
    return {
      resetAt: Effect.fn("UsageLimitResetFallback.resetAt")(function* (driver, endpoint, model) {
        const hub = yield* sources.readHubForRecovery(endpoint);
        if (!hub) return null;
        return hubPoolResetAt([hub], driver, model, DateTime.toEpochMillis(yield* DateTime.now));
      }),
    };
  }),
);
