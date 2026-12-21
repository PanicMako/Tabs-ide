// Adapted from T3 Code, copyright (c) 2026 T3 Tools Inc. (MIT).
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  PROVIDER_SECRET_REDACTED,
  RpcClientId,
  SecretProviderId,
  SecretProviderKind,
  ServerConfigStreamEvent,
  UsageLimitSourceId,
  type ServerSettings,
  type ServerSettingsPatch,
  type UsageLimitSourceConfig,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/unstable/http";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import { SecretResolver } from "../secrets/SecretResolver.ts";
import * as Settings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";

const hubId = UsageLimitSourceId.make("hub");
const quotaId = UsageLimitSourceId.make("quota");
const providerId = SecretProviderId.make("homelab");
const keyReference = { provider: providerId, reference: "hub#key" };
const hub = {
  kind: "cliproxy",
  url: "https://hub.test/team-a/management.html",
  managementKey: "test-key",
  enabled: true,
} as const;
const quota = {
  kind: "http",
  url: "https://quota.test/v1/",
  managementKey: "",
  enabled: true,
} as const;
const quotaWindow = { id: "monthly", label: "Monthly", kind: "monthly", usedPercent: 35 };
const quotaAccount = {
  id: "plan",
  label: "External plan",
  providerInstanceId: "work-codex",
  windows: [quotaWindow],
};
const quotaBody = { version: 1, accounts: [quotaAccount] };
const reset = { sourceId: hubId, accountId: "first.json", creditId: "first-credit" };

const testEnv = (
  sources: ServerSettings["usageLimitSources"],
  client: HttpClient.HttpClient,
  read: SecretResolver["Service"]["read"] = (refs) => Effect.succeed(refs.map(() => undefined)),
) =>
  Layer.mergeAll(
    BackgroundPolicy.layer.pipe(
      Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
    ),
    Layer.succeed(HttpClient.HttpClient, client),
    Layer.succeed(
      SecretResolver,
      SecretResolver.of({
        label: (provider) => Effect.succeed(provider),
        read,
        invalidate: () => Effect.void,
      }),
    ),
  ).pipe(Layer.provideMerge(Settings.layerTest({ usageLimitSources: sources })));

const firstSnapshot = (sources: UsageLimitSources.UsageLimitSources["Service"]) =>
  sources.streamChanges.pipe(
    Stream.filter((rows) => rows.length > 0),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
  );

// The settings test layer is in-memory. Deliver each edit through the same subscription as production.
const watchSettings = Effect.gen(function* () {
  const settings = yield* Settings.ServerSettingsService;
  const updates = yield* Queue.unbounded<ServerSettings>();
  const seen = yield* Queue.unbounded<void>();
  const sources = yield* UsageLimitSources.make.pipe(
    Effect.provideService(
      Settings.ServerSettingsService,
      Settings.ServerSettingsService.of({
        ...settings,
        subscribeChanges: Effect.succeed(
          Stream.fromQueue(updates).pipe(Stream.tap(() => Queue.offer(seen, undefined))),
        ),
      }),
    ),
  );
  const edit = (patch: ServerSettingsPatch) =>
    Effect.gen(function* () {
      const next = yield* settings.updateSettings(patch);
      yield* Queue.offer(updates, {
        ...next,
        usageLimitSources: structuredClone(next.usageLimitSources),
        secretProviders: structuredClone(next.secretProviders),
      });
      yield* Queue.take(seen);
      yield* Effect.yieldNow;
    });
  return { sources, edit };
});

it.effect("keeps malformed hub URLs encodable and publishes only a canonical hub endpoint", () =>
  Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    const rows = yield* firstSnapshot(sources);
    expect(rows.map((source) => source.label)).toEqual([
      "local",
      "Named hub",
      "Usage limit source",
      "hub.test",
    ]);
    expect(rows.map((source) => source.origin)).toEqual([
      undefined,
      undefined,
      undefined,
      "https://hub.test",
    ]);
    expect(rows[3]?.endpoint).toBe("https://hub.test/team-a");
    expect(rows.every((source) => source.error === "No management key configured.")).toBe(true);
    const encoded = Schema.encodeSync(ServerConfigStreamEvent)({
      version: 1,
      type: "usageLimitSourcesUpdated",
      payload: { sources: rows },
    });
    expect(JSON.stringify(encoded)).not.toContain("query-secret");
  }).pipe(
    Effect.provide(
      testEnv(
        {
          [UsageLimitSourceId.make("local")]: { ...hub, url: "localhost:8317", managementKey: "" },
          [UsageLimitSourceId.make("file")]: {
            ...hub,
            url: "file:///tmp/hub",
            label: "Named hub",
            managementKey: "",
          },
          [UsageLimitSourceId.make(" ")]: { ...hub, url: "localhost:8317", managementKey: "" },
          [hubId]: { ...hub, url: hub.url + "?key=query-secret#panel", managementKey: "" },
        },
        HttpClient.make(() => Effect.die("Unexpected request")),
      ),
    ),
  ),
);

it.effect(
  "sends optional bearer credentials without sharing scoped URLs or extra response fields",
  () => {
    const requests: Array<{
      url: string;
      auth: string | undefined;
      redirect: string | undefined;
      accept: string | undefined;
    }> = [];
    const http = HttpClient.make((request, url) =>
      Effect.map(Effect.serviceOption(FetchHttpClient.RequestInit), (init) => {
        requests.push({
          url: url.href,
          auth: request.headers.authorization,
          accept: request.headers.accept,
          redirect: Option.getOrUndefined(init)?.redirect,
        });
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            ...quotaBody,
            accounts: [{ ...quotaAccount, token: "upstream-secret" }],
          }),
        );
      }),
    );
    const filtered = "https://quota.test/other?team=query-secret";
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      const rows = yield* firstSnapshot(sources);
      expect(requests).toHaveLength(3);
      expect(requests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ url: quota.url, auth: undefined }),
          expect.objectContaining({ url: filtered, auth: undefined }),
          expect.objectContaining({ url: "https://quota.test/private", auth: "Bearer test-token" }),
        ]),
      );
      expect(
        requests.every(
          (request) => request.redirect === "error" && request.accept === "application/json",
        ),
      ).toBe(true);
      expect(rows.map((row) => row.endpoint)).toEqual([quota.url, undefined, undefined]);
      for (const row of rows) {
        expect(row).toMatchObject({ kind: "http", accounts: [], quotaAccounts: [quotaAccount] });
        expect(row.origin).toBeUndefined();
      }
      expect(JSON.stringify(rows)).not.toMatch(/query-secret|test-token|upstream-secret/);
      expect(
        (yield* Effect.flip(sources.consumeResetCredit({ ...reset, sourceId: quotaId }))).detail,
      ).toMatch(/missing or disabled/);
      expect(requests).toHaveLength(3);
    }).pipe(
      Effect.provide(
        testEnv(
          {
            [quotaId]: quota,
            [UsageLimitSourceId.make("query")]: { ...quota, url: filtered + "#panel" },
            [UsageLimitSourceId.make("token")]: {
              ...quota,
              url: "https://quota.test/private",
              managementKey: "test-token",
            },
          },
          http,
        ),
      ),
    );
  },
);

it.effect("rejects invalid URLs, userinfo and missing named tokens before making a request", () => {
  let requests = 0;
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    const rows = yield* firstSnapshot(sources);
    expect(rows.map((row) => row.error)).toEqual([
      "Invalid HTTP quota source URL.",
      "Invalid HTTP quota source URL.",
      "Invalid HTTP quota source URL.",
      "Invalid HTTP quota source URL.",
      "Could not resolve the quota source token.",
      "Could not resolve the quota source token.",
    ]);
    expect(requests).toBe(0);
    expect(rows.every((row) => !row.endpoint && !row.origin)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/private-user|secret-password|query-secret|hub#key/);
  }).pipe(
    Effect.provide(
      testEnv(
        {
          [quotaId]: { ...quota, url: "http://[" },
          [UsageLimitSourceId.make("file")]: { ...quota, url: "file:///tmp/usage" },
          [UsageLimitSourceId.make("key")]: {
            ...quota,
            url: "https://quota.test/v1?apiKey=query-secret",
          },
          [UsageLimitSourceId.make("user")]: {
            ...quota,
            url: "https://private-user:secret-password@quota.test/v1?key=query-secret",
          },
          [UsageLimitSourceId.make("missing")]: { ...quota, managementKey: keyReference },
          [UsageLimitSourceId.make("redacted")]: {
            ...quota,
            managementKey: PROVIDER_SECRET_REDACTED,
          },
          [UsageLimitSourceId.make("disabled")]: { ...quota, enabled: false },
        },
        HttpClient.make((request) =>
          Effect.sync(() => {
            requests++;
            return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
          }),
        ),
      ),
    ),
  );
});

it.effect(
  "validates every quota window, enforces the streaming byte limit and hides upstream errors",
  () => {
    const body = new TextEncoder().encode(JSON.stringify(quotaBody));
    const padded = (extra: number) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(body);
            controller.enqueue(new Uint8Array(1024 * 1024 - body.length + extra).fill(32));
            controller.close();
          },
        }),
      );
    let response = () => padded(0);
    const client = HttpClient.make((request) =>
      Effect.sync(() => HttpClientResponse.fromWeb(request, response())),
    );
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      expect((yield* firstSnapshot(sources))[0]?.quotaAccounts).toEqual([quotaAccount]);
      for (const [invalid, expected] of [
        [() => padded(1), /1 MiB/],
        [() => Response.json({ ...quotaBody, version: 2 }), /version 1/],
        [
          () => Response.json({ ...quotaBody, accounts: [quotaAccount, quotaAccount] }),
          /duplicate/i,
        ],
        [
          () =>
            Response.json({
              ...quotaBody,
              accounts: [{ ...quotaAccount, windows: [quotaWindow, quotaWindow] }],
            }),
          /duplicate/i,
        ],
        [
          () =>
            Response.json({
              version: 1,
              accounts: [{ ...quotaAccount, windows: [{ ...quotaWindow, usedPercent: 101 }] }],
            }),
          /windows/,
        ],
        [() => new Response("upstream-secret", { status: 401 }), /401.*token/],
        [() => new Response("upstream-secret", { status: 403 }), /403.*token/],
        [() => new Response("upstream-secret", { status: 404 }), /404.*path/],
        [() => new Response("upstream-secret", { status: 429 }), /429.*later/],
        [() => new Response("upstream-secret", { status: 503 }), /503/],
        [() => Response.redirect("https://elsewhere.test/"), /redirect/i],
        [() => new Response("invalid JSON upstream-secret"), /JSON/],
      ] as const) {
        response = invalid;
        yield* sources.refresh;
        const [failed] = yield* sources.current;
        expect(failed).toMatchObject({
          accounts: [],
          error: expect.stringMatching(expected),
        });
        expect(failed?.quotaAccounts).toBeUndefined();
        expect(JSON.stringify(failed)).not.toMatch(
          /test-token|query-secret|upstream-secret|elsewhere\.test/,
        );
        expect(failed?.error).not.toContain("quota.test");
      }
    }).pipe(
      Effect.provide(
        testEnv(
          {
            [quotaId]: {
              ...quota,
              url: quota.url + "?team=query-secret",
              managementKey: "test-token",
            },
          },
          client,
        ),
      ),
    );
  },
);

it.effect("cancels rejected responses and keeps quota requests out of propagated traces", () => {
  const requests: Array<{ signal: AbortSignal; traceparent?: string | undefined }> = [];
  const client = HttpClient.make((request, _url, signal) =>
    Effect.sync(() => {
      requests.push({ signal, traceparent: request.headers.traceparent });
      return HttpClientResponse.fromWeb(request, new Response("private", { status: 403 }));
    }),
  );
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    expect((yield* firstSnapshot(sources))[0]?.error).toMatch(/403.*token/);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.traceparent).toBeUndefined();
    expect(requests[0]?.signal.aborted).toBe(true);
  }).pipe(Effect.provide(testEnv({ [quotaId]: quota }, client)));
});

it.effect("stops a stalled quota request after ten seconds", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const client = HttpClient.make(() =>
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const sources = yield* UsageLimitSources.make.pipe(
      Effect.provide(testEnv({ [quotaId]: quota }, client)),
    );
    yield* Deferred.await(started);
    yield* TestClock.adjust("9 seconds");
    expect(yield* sources.current).toEqual([]);
    yield* TestClock.adjust("1 second");
    expect((yield* firstSnapshot(sources))[0]?.error).toMatch(/10 seconds/);
  }),
);

it.effect(
  "isolates unexpected transport failures without exposing raw request or response details",
  () => {
    let fail = false;
    const client = HttpClient.make((request, url) =>
      fail && url.host === "bad.test"
        ? Effect.die(new Error("upstream-secret"))
        : Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(quotaBody))),
    );
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      yield* firstSnapshot(sources);
      fail = true;
      yield* sources.refresh;
      const rows = yield* sources.current;
      expect(rows[0]?.error).toBeDefined();
      expect(rows[0]?.quotaAccounts).toBeUndefined();
      expect(rows[1]?.quotaAccounts).toEqual([quotaAccount]);
      expect(JSON.stringify(rows)).not.toContain("upstream-secret");
    }).pipe(
      Effect.provide(
        testEnv(
          {
            [UsageLimitSourceId.make("bad")]: { ...quota, url: "https://bad.test/v1" },
            [quotaId]: quota,
          },
          client,
        ),
      ),
    );
  },
);

const decodeCall = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ url: Schema.String, data: Schema.optional(Schema.String) }),
  ),
);

function hubFixture() {
  const state = {
    email: "first@example.test",
    workspace: "workspace-a",
    driver: "codex",
    probeFailed: false,
    modelsFailed: false,
    usedPercent: 35,
    polls: 0,
    redemptions: 0,
    auth: [] as Array<string | undefined>,
  };
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      state.auth.push(request.headers.authorization);
      const respond = (body: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, Response.json(body, { status }));
      if (url.pathname.endsWith("/auth-files")) {
        state.polls++;
        return respond({
          files: [
            {
              id: reset.accountId,
              auth_index: "a",
              provider: state.driver,
              email: state.email,
              id_token: { chatgpt_account_id: state.workspace },
            },
            { id: "unknown.json", auth_index: "b", provider: "other" },
          ],
        });
      }
      if (url.pathname.endsWith("/auth-files/models")) {
        return state.modelsFailed ? respond({}, 404) : respond({ models: [{ id: "gpt-5" }] });
      }
      if (url.pathname.endsWith("/reset-quota")) return respond({});
      if (!url.pathname.endsWith("/api-call") || request.body._tag !== "Uint8Array") {
        return respond({}, 400);
      }
      const call = decodeCall(new TextDecoder().decode(request.body.body));
      const upstream = (body: unknown, status_code = 200) =>
        respond({ status_code, body: JSON.stringify(body) });
      if (call.url.endsWith("/consume")) {
        state.redemptions++;
        return upstream({ code: "reset" });
      }
      if (call.url.endsWith("/rate-limit-reset-credits")) {
        return upstream({
          credits: [
            {
              id: reset.creditId,
              status: "available",
              reset_type: "codex_rate_limits",
              expires_at: "2099-01-01T00:00:00Z",
            },
          ],
        });
      }
      if (state.probeFailed) return upstream({ error: "upstream-secret" }, 403);
      return upstream({
        plan_type: "pro",
        rate_limit: {
          secondary_window: { used_percent: state.usedPercent, limit_window_seconds: 604800 },
        },
      });
    }),
  );
  return { state, client };
}

it.effect("keeps the last successful account probe without reusing stale model routing", () => {
  const { state, client } = hubFixture();
  return Effect.gen(function* () {
    const sources = yield* UsageLimitSources.make;
    const [initial] = yield* firstSnapshot(sources);
    expect(initial).toMatchObject({
      unreadProviders: ["other"],
      accounts: [{ models: ["gpt-5"], usageLimits: { windows: [{ usedPercent: 35 }] } }],
    });
    yield* TestClock.adjust("1 minute");
    yield* sources.refresh;
    const [fresh] = yield* sources.current;
    expect(fresh?.checkedAt).not.toBe(initial?.checkedAt);
    expect(fresh?.accounts[0]?.usageLimits.checkedAt).toBe(fresh?.checkedAt);

    state.probeFailed = true;
    state.modelsFailed = true;
    yield* TestClock.adjust("1 minute");
    yield* sources.refresh;
    const [failed] = yield* sources.current;
    expect(failed?.checkedAt).not.toBe(fresh?.checkedAt);
    expect(failed?.accounts[0]?.usageLimits).toEqual(fresh?.accounts[0]?.usageLimits);
    expect(failed?.accounts[0]?.models).toBeUndefined();
    expect(JSON.stringify(failed)).not.toMatch(/test-key|upstream-secret|hubCredential/);

    state.probeFailed = false;
    state.usedPercent = 52;
    yield* sources.refresh;
    expect((yield* sources.current)[0]?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(52);
  }).pipe(Effect.provide(testEnv({ [hubId]: hub }, client)));
});

it.effect.each(["email", "workspace", "anonymous", "driver", "endpoint", "key", "resolved key"])(
  "does not reuse a hub reading across a change of %s",
  (change) => {
    const { state, client } = hubFixture();
    let secret = "original";
    const source: UsageLimitSourceConfig =
      change === "resolved key" ? { ...hub, managementKey: keyReference } : hub;
    if (change === "anonymous") {
      state.email = "";
      state.workspace = "";
    }
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const sources = yield* UsageLimitSources.make;
      const [initial] = yield* firstSnapshot(sources);
      expect(initial?.accounts[0]?.usageLimits.windows[0]?.usedPercent).toBe(35);

      state.probeFailed = true;
      if (change === "email") state.email = "other@example.test";
      if (change === "workspace") state.workspace = "workspace-b";
      if (change === "driver") state.driver = "claude";
      if (change === "resolved key") secret = "other";
      if (change === "endpoint" || change === "key") {
        const changed =
          change === "endpoint"
            ? { ...hub, url: "https://hub.test/team-b" }
            : { ...hub, managementKey: "other" };
        yield* settings.updateSettings({ usageLimitSources: { [hubId]: changed } });
      }
      yield* sources.refresh;
      const [failed] = yield* sources.current;
      expect(failed?.accounts[0]?.usageLimits).toMatchObject({
        windows: [],
        unavailable: { reason: "probeFailed" },
      });
      expect(JSON.stringify(failed)).not.toContain("upstream-secret");
    }).pipe(Effect.provide(testEnv({ [hubId]: source }, client, () => Effect.succeed([secret]))));
  },
);

it.effect(
  "refuses an unlisted, stale or already consumed credit without sending it to the hub",
  () => {
    const { state, client } = hubFixture();
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      yield* firstSnapshot(sources);
      for (const stale of [
        { ...reset, accountId: "other.json" },
        { ...reset, creditId: "old" },
      ]) {
        expect((yield* Effect.flip(sources.consumeResetCredit(stale))).detail).toMatch(
          /credit changed/i,
        );
      }
      expect(state.polls).toBe(1);
      state.probeFailed = true;
      yield* sources.consumeResetCredit(reset);
      expect((yield* Effect.flip(sources.consumeResetCredit(reset))).detail).toMatch(
        /credit changed/i,
      );
      expect(state.redemptions).toBe(1);
    }).pipe(Effect.provide(testEnv({ [hubId]: hub }, client)));
  },
);

it.effect(
  "redeems using the resolved credential and clears the spent reading even if the follow-up fails",
  () => {
    const { state, client } = hubFixture();
    let key = "first-key";
    return Effect.gen(function* () {
      const sources = yield* UsageLimitSources.make;
      const [initial] = yield* firstSnapshot(sources);
      expect(initial?.accounts[0]?.usageLimits.resetCredits?.nextCreditId).toBe(reset.creditId);
      key = "rotated-key";
      expect((yield* Effect.flip(sources.consumeResetCredit(reset))).detail).toMatch(/changed/);
      expect(state.redemptions).toBe(0);
      key = "first-key";
      state.probeFailed = true;
      expect(yield* sources.consumeResetCredit(reset)).toEqual({ outcome: "reset" });
      expect(state.redemptions).toBe(1);
      expect(new Set(state.auth)).toEqual(new Set(["Bearer first-key"]));
      const [after] = yield* sources.current;
      expect(after?.accounts[0]?.usageLimits.resetCredits).toBeUndefined();
      expect(after?.accounts[0]?.usageLimits.unavailable?.reason).toBe("probeFailed");
      yield* sources.refresh;
      expect((yield* sources.current)[0]?.accounts[0]?.usageLimits.resetCredits).toBeUndefined();
    }).pipe(
      Effect.provide(
        testEnv({ [hubId]: { ...hub, managementKey: keyReference } }, client, () =>
          Effect.succeed([key]),
        ),
      ),
    );
  },
);

it.effect(
  "retries a referenced key when its provider changes and ignores unrelated settings edits",
  () => {
    const { state, client } = hubFixture();
    let key: string | undefined;
    let lookups = 0;
    return Effect.gen(function* () {
      const { sources, edit } = yield* watchSettings;
      const [initial] = yield* firstSnapshot(sources);
      expect(initial?.error).toBe("Could not read the management key from its secret provider.");
      expect(state.polls).toBe(0);
      yield* edit({ defaultAutoPull: true });
      expect(lookups).toBe(1);
      key = "named-key";
      yield* edit({
        secretProviders: {
          [providerId]: { kind: SecretProviderKind.make("vault"), label: "Homelab", config: {} },
        },
      });
      const next = yield* sources.streamChanges.pipe(
        Stream.filter((rows) => rows[0]?.accounts.length === 1),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );
      expect(next[0]?.error).toBeUndefined();
      expect(state.polls).toBe(1);
      expect(new Set(state.auth)).toEqual(new Set(["Bearer named-key"]));
      yield* edit({ defaultAutoPull: false });
      expect(state.polls).toBe(1);
      yield* edit({ usageLimitSources: { [hubId]: null } });
      yield* sources.streamChanges.pipe(
        Stream.filter((rows) => rows.length === 0),
        Stream.runHead,
      );
      expect(yield* sources.current).toEqual([]);
      expect((yield* Effect.flip(sources.consumeResetCredit(reset))).detail).toMatch(
        /missing or disabled/,
      );
    }).pipe(
      Effect.provide(
        testEnv({ [hubId]: { ...hub, managementKey: keyReference } }, client, () =>
          Effect.sync(() => {
            lookups++;
            return [key];
          }),
        ),
      ),
    );
  },
);

it.effect("never sends a key to a source replaced while the secret provider was unlocking", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const calls: Array<[string, string | undefined]> = [];
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        calls.push([url.href, request.headers.authorization]);
        return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
      }),
    );
    const { sources, edit } = yield* watchSettings.pipe(
      Effect.provide(
        testEnv({ [quotaId]: { ...quota, managementKey: keyReference } }, client, () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(["named-key"]),
          ),
        ),
      ),
    );
    yield* Deferred.await(started);
    yield* edit({
      usageLimitSources: {
        [quotaId]: { ...quota, url: "https://new.test/v1", managementKey: keyReference },
      },
    });
    yield* Deferred.succeed(release, undefined);
    expect((yield* firstSnapshot(sources))[0]?.label).toBe("new.test");
    expect(calls).toEqual([["https://new.test/v1", "Bearer named-key"]]);
  }),
);

it.effect("ignores a credential from a vault replaced while the unlock was pending", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const calls: Array<string | undefined> = [];
    let reads = 0;
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        calls.push(request.headers.authorization);
        return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
      }),
    );
    const { sources, edit } = yield* watchSettings.pipe(
      Effect.provide(
        testEnv({ [quotaId]: { ...quota, managementKey: keyReference } }, client, () =>
          Effect.suspend(() =>
            ++reads === 1
              ? Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(["stale"]),
                )
              : Effect.succeed(["fresh"]),
          ),
        ),
      ),
    );
    yield* Deferred.await(started);
    yield* edit({
      secretProviders: {
        [providerId]: {
          kind: SecretProviderKind.make("vault"),
          label: "New",
          config: { account: "new" },
        },
      },
    });
    yield* Deferred.succeed(release, undefined);
    expect((yield* firstSnapshot(sources))[0]?.quotaAccounts).toEqual([quotaAccount]);
    expect(calls).toEqual(["Bearer fresh"]);
  }),
);

it.effect(
  "discards a completed request if settings replaced its source while it was in flight",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const client = HttpClient.make((request, url) =>
        Effect.gen(function* () {
          if (url.host === "quota.test") {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
          }
          return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
        }),
      );
      const { sources, edit } = yield* watchSettings.pipe(
        Effect.provide(testEnv({ [quotaId]: quota }, client)),
      );
      yield* Deferred.await(started);
      yield* edit({ usageLimitSources: { [quotaId]: { ...quota, url: "https://new.test/v1" } } });
      yield* Deferred.succeed(release, undefined);
      expect((yield* firstSnapshot(sources))[0]?.label).toBe("new.test");
    }),
);

it.effect("subscribes before the initial settings reads so a startup edit cannot be missed", () =>
  Effect.gen(function* () {
    const settings = yield* Settings.ServerSettingsService;
    const changes = yield* PubSub.unbounded<ServerSettings>();
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const initial = yield* settings.getSettings;
    let pending = 0;
    const sources = yield* UsageLimitSources.make.pipe(
      Effect.provideService(
        Settings.ServerSettingsService,
        Settings.ServerSettingsService.of({
          ...settings,
          getSettings: Effect.suspend(() => {
            if (pending >= 3) return settings.getSettings;
            pending++;
            return Effect.gen(function* () {
              if (pending === 3) yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return initial;
            });
          }),
          subscribeChanges: PubSub.subscribe(changes).pipe(
            Effect.map((subscription) => Stream.fromSubscription(subscription)),
          ),
        }),
      ),
    );
    yield* Deferred.await(started);
    const changed = yield* settings.updateSettings({ usageLimitSources: { [quotaId]: quota } });
    yield* PubSub.publish(changes, changed);
    yield* Deferred.succeed(release, undefined);
    expect((yield* firstSnapshot(sources))[0]?.quotaAccounts).toEqual([quotaAccount]);
  }).pipe(
    Effect.provide(
      testEnv(
        {},
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(quotaBody))),
        ),
      ),
    ),
  ),
);

const reportDemand = Effect.gen(function* () {
  const policy = yield* BackgroundPolicy.BackgroundPolicy;
  yield* policy.reportClientActivity(AuthSessionId.make("session"), RpcClientId.make(1), {
    clientId: "desktop",
    clientKind: "desktop-renderer",
    visible: true,
    focused: true,
    recentlyInteracted: true,
    scopes: [{ type: "provider-status" }],
    ttlMs: 120_000,
    observedAt: yield* DateTime.now,
  });
});

const profile = (value: "battery-saver" | "performance" | "disabled"): ServerSettingsPatch => ({
  backgroundActivity: {
    schemaVersion: 1,
    profile: value === "disabled" ? "custom" : value,
    overrides: value === "disabled" ? { providerHealthRefreshInterval: Duration.zero } : {},
  },
});

it.effect.each([
  { from: "battery-saver", to: "performance", expected: 2 },
  { from: "performance", to: "battery-saver", expected: 1 },
  { from: "performance", to: "disabled", expected: 1 },
  { from: "disabled", to: "performance", expected: 2 },
] as const)("reschedules automatic quota reads from $from to $to", ({ from, to, expected }) => {
  let requests = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests++;
      return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
    }),
  );
  return Effect.gen(function* () {
    const settings = yield* Settings.ServerSettingsService;
    yield* settings.updateSettings(profile(from));
    yield* reportDemand;
    const { sources, edit } = yield* watchSettings;
    yield* firstSnapshot(sources);
    yield* TestClock.adjust("10 seconds");
    yield* edit(profile(to));
    yield* TestClock.adjust("55 seconds");
    expect(requests).toBe(1);
    yield* TestClock.adjust("10 seconds");
    expect(requests).toBe(expected);
  }).pipe(Effect.provide(testEnv({ [quotaId]: quota }, client)));
});

it.effect(
  "throttles demanded automatic hub reads to five minutes and lets manual refresh bypass the throttle",
  () => {
    let hubs = 0;
    let quotas = 0;
    const client = HttpClient.make((request, url) =>
      Effect.sync(() => {
        if (url.host === "hub.test") {
          hubs++;
          return HttpClientResponse.fromWeb(request, Response.json({ files: [] }));
        }
        quotas++;
        return HttpClientResponse.fromWeb(request, Response.json(quotaBody));
      }),
    );
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      yield* settings.updateSettings(profile("performance"));
      const sources = yield* UsageLimitSources.make;
      yield* firstSnapshot(sources);
      yield* TestClock.adjust("1 minute");
      expect([hubs, quotas]).toEqual([1, 1]);
      for (let i = 0; i < 3; i++) {
        yield* reportDemand;
        yield* TestClock.adjust("1 minute");
      }
      expect([hubs, quotas]).toEqual([1, 4]);
      yield* reportDemand;
      yield* TestClock.adjust("1 minute");
      expect([hubs, quotas]).toEqual([2, 5]);
      yield* sources.refresh;
      expect([hubs, quotas]).toEqual([3, 6]);
    }).pipe(Effect.provide(testEnv({ [hubId]: hub, [quotaId]: quota }, client)));
  },
);
