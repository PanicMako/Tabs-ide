// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/unstable/http";

import { creditRedeemRequestId, makeCliproxyApi } from "./cliproxyApi.ts";

const config = {
  url: "http://hub.test:8317",
  managementKey: "management-secret",
} as const;
const accounts = [
  {
    id: "first.json",
    auth_index: "a",
    provider: "codex",
    email: "first@example.com",
    id_token: { chatgpt_account_id: "account-a" },
  },
  {
    id: "second.json",
    auth_index: "b",
    provider: "codex",
    email: "second@example.com",
    id_token: { chatgpt_account_id: "account-b" },
  },
];
const credit = (id: string, expires_at = "2099-01-01T00:00:00Z") => ({
  id,
  expires_at,
  status: "available",
  reset_type: "codex_rate_limits",
});
const RequestBody = Schema.Struct({
  auth_index: Schema.String,
  method: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  header: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  data: Schema.optional(Schema.String),
});
type RequestBody = typeof RequestBody.Type;
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(RequestBody));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function fixture(
  options: {
    accounts?: Array<{
      id: string;
      auth_index: string;
      provider: string;
      email?: string;
      disabled?: boolean;
      id_token?: { chatgpt_account_id?: string; plan_type?: string; chatgpt_plan_type?: string };
    }>;
    upstream?: (request: RequestBody) => { status: number; body: unknown };
    cooldownStatus?: number;
    models?: (name: string) => Response;
  } = {},
) {
  const requests: Array<{ path: string; body?: RequestBody }> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      expect(request.headers.authorization).toBe("Bearer management-secret");
      const path = new URL(request.url).pathname;
      const body =
        request.body._tag === "Uint8Array"
          ? decodeRequest(new TextDecoder().decode(request.body.body))
          : undefined;
      requests.push({ path, ...(body ? { body } : {}) });
      if (path.endsWith("/auth-files/models"))
        return HttpClientResponse.fromWeb(
          request,
          options.models?.(new URL(request.url).searchParams.get("name")!) ??
            Response.json({}, { status: 404 }),
        );
      if (path.endsWith("/auth-files"))
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ files: options.accounts ?? accounts }),
        );
      if (path.endsWith("/reset-quota"))
        return HttpClientResponse.fromWeb(
          request,
          Response.json({}, { status: options.cooldownStatus ?? 200 }),
        );
      expect(path).toMatch(/\/v0\/management\/api-call$/);
      expect(body?.header?.Authorization).toBe("Bearer $TOKEN$");
      const upstream = options.upstream?.(body!) ?? {
        status: 200,
        body: body?.url?.endsWith("/consume")
          ? { code: "reset" }
          : body?.url?.endsWith("/rate-limit-reset-credits")
            ? {
                credits: [
                  credit("later", "2099-02-01T00:00:00Z"),
                  credit("first"),
                  credit("expired", "2000-01-01T00:00:00Z"),
                  { ...credit("used"), status: "redeemed" },
                ],
              }
            : {
                plan_type: "pro",
                rate_limit: {
                  secondary_window: {
                    used_percent: 78,
                    reset_at: 4070908800,
                    limit_window_seconds: 604800,
                  },
                },
              },
      };
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ status_code: upstream.status, body: encodeJson(upstream.body) }),
      );
    }),
  );
  return {
    requests,
    api: makeCliproxyApi.pipe(Effect.provideService(HttpClient.HttpClient, http)),
  };
}

describe("CLIProxyAPI hub failures", () => {
  const readWithFetch = (
    fetch: (...args: Parameters<typeof globalThis.fetch>) => Promise<Response>,
  ) =>
    makeCliproxyApi.pipe(
      Effect.flatMap((api) => api.readAccounts(config)),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(fetch, { preconnect: () => undefined }),
      ),
    );

  it.effect("rejects invalid hub URLs before sending the management key", () =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      for (const url of ["file:///tmp/usage", "https://user:password@hub.test", "not a URL"]) {
        const error = yield* Effect.flip(api.readAccounts({ ...config, url }));
        expect(error.detail).toBe("The hub URL is not valid.");
      }
      expect(test.requests).toHaveLength(0);
    }),
  );

  it.effect("refuses redirects and suppresses fetch error text", () =>
    Effect.gen(function* () {
      const redirectModes: Array<string | undefined> = [];
      const error = yield* Effect.flip(
        readWithFetch(async (_input, init) => {
          redirectModes.push(init?.redirect);
          if (init?.redirect === "error") throw new TypeError("management-secret");
          return Response.json({ files: [] });
        }),
      );
      expect(redirectModes).toEqual(["error"]);
      expect(error.detail).toBe("The hub management request failed.");
    }),
  );

  it.effect("describes HTTP and transport failures without leaking headers or bodies", () =>
    Effect.gen(function* () {
      const denied = yield* Effect.flip(
        readWithFetch(async () => Response.json({ error: "management-secret" }, { status: 403 })),
      );
      expect(denied.detail).toBe(
        "HTTP 403. Check the management key and whether this machine can access the hub.",
      );
      const missing = yield* Effect.flip(
        readWithFetch(async () => new Response("management-secret", { status: 404 })),
      );
      expect(missing.detail).toBe("HTTP 404. Check the hub URL and enable its management API.");
      const failed = (code: string) =>
        Effect.flip(
          readWithFetch(async () => {
            throw new TypeError("management-secret", {
              cause: Object.assign(new Error("management-secret"), { code }),
            });
          }),
        );
      expect((yield* failed("ECONNREFUSED")).detail).toBe("The hub request failed (ECONNREFUSED).");
      expect((yield* failed("CERT_HAS_EXPIRED")).detail).toBe(
        "The hub request failed (CERT_HAS_EXPIRED).",
      );
      const untrusted = yield* failed("SELF_SIGNED_CERT_IN_CHAIN");
      expect(untrusted.detail).toContain("NODE_EXTRA_CA_CERTS");
      expect(untrusted.detail).not.toContain("management-secret");
      expect((yield* failed("management-secret")).detail).toBe(
        "The hub management request failed.",
      );
    }),
  );

  it.effect("bounds a hanging account list request", () =>
    Effect.gen(function* () {
      const api = yield* makeCliproxyApi.pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.never),
        ),
      );
      const reading = yield* Effect.flip(api.readAccounts(config)).pipe(Effect.forkChild);
      yield* TestClock.adjust("15 seconds");
      expect((yield* Fiber.join(reading)).detail).toBe("The hub did not answer within 15 seconds.");
    }),
  );
});

describe("CLIProxyAPI built-in management API", () => {
  it.effect(
    "reads both accounts and their earliest unexpired credits without plugin endpoints",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1788710400000);
        const test = fixture();
        const api = yield* test.api;
        const { accounts: result } = yield* api.readAccounts(config);
        expect(result.map((account) => account.usageLimits.resetCredits)).toEqual([
          { availableCount: 2, nextCreditId: "first", nextExpiresAt: "2099-01-01T00:00:00.000Z" },
          { availableCount: 2, nextCreditId: "first", nextExpiresAt: "2099-01-01T00:00:00.000Z" },
        ]);
        expect(result[0]?.usageLimits.windows).toMatchObject([
          { id: "secondary", usedPercent: 78, kind: "weekly" },
        ]);
        const calls = test.requests.filter((request) => request.body?.url);
        expect(calls.map((request) => request.body?.auth_index).sort()).toEqual([
          "a",
          "a",
          "b",
          "b",
        ]);
        expect(
          calls.find((request) => request.body?.auth_index === "b")?.body?.header?.[
            "Chatgpt-Account-Id"
          ],
        ).toBe("account-b");
      }),
  );

  it.effect("names the models the hub routes to each account, when the hub lists them", () =>
    Effect.gen(function* () {
      const id = "a+b & c?#.json";
      const test = fixture({
        accounts: [...accounts, { ...accounts[1]!, id, auth_index: "c" }],
        models: (name) =>
          name === "first.json"
            ? Response.json({ models: [{ id: " gpt-5.6-sol " }, { id: " " }] })
            : name === id
              ? Response.json({ models: [] })
              : Response.json({}, { status: 404 }),
      });
      const api = yield* test.api;
      const { accounts: result } = yield* api.readAccounts(config);
      expect(result.map((account) => account.models)).toEqual([["gpt-5.6-sol"], undefined, []]);
      expect(result[1]?.usageLimits.windows).toHaveLength(1);
    }),
  );

  it.effect.each([
    "https://tools.test/cliproxy",
    "https://tools.test/cliproxy/v0/management/",
    "https://tools.test/cliproxy/management.html",
    "https://tools.test/cliproxy/management.html?tab=accounts#/quota",
  ])("keeps the path of a hub served under a prefix: %s", (url) =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      yield* api.readAccounts({ ...config, url });
      expect(new Set(test.requests.map(({ path }) => path))).toEqual(
        new Set([
          "/cliproxy/v0/management/auth-files",
          "/cliproxy/v0/management/auth-files/models",
          "/cliproxy/v0/management/api-call",
        ]),
      );
    }),
  );

  it.effect("reads plan and workspace metadata from Codex tokens when usage omits the plan", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [
          {
            ...accounts[0]!,
            id_token: {
              chatgpt_account_id: " account-a ",
              plan_type: "free",
              chatgpt_plan_type: "plus",
            },
          },
          { ...accounts[1]!, id_token: { chatgpt_plan_type: "go" } },
        ],
        upstream: () => ({
          status: 200,
          body: { plan_type: null, rate_limit: { primary_window: { used_percent: 10 } } },
        }),
      });
      const { accounts: result } = yield* (yield* test.api).readAccounts(config);
      expect(result[0]).toMatchObject({
        workspaceId: "account-a",
        plan: "ChatGPT Free Subscription",
      });
      expect(result[1]?.plan).toBe("ChatGPT Go Subscription");
      expect(result.map((account) => account.usageLimits.windows[0]?.kind)).toEqual([
        "monthly",
        "monthly",
      ]);
      expect(
        test.requests.find(({ body }) => body?.auth_index === "a")?.body?.header?.[
          "Chatgpt-Account-Id"
        ],
      ).toBe("account-a");
    }),
  );

  it.effect("bounds optional lookups and retains completed model lists and quotas", () =>
    Effect.gen(function* () {
      let modelsStarted = 0;
      const files = Array.from({ length: 32 }, (_, i) => ({
        id: `account-${i}.json`,
        auth_index: String(i),
        provider: i === 0 ? "codex" : "claude",
      }));
      const http = HttpClient.make((request) => {
        const url = new URL(request.url);
        const respond = (body: unknown) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
        if (url.pathname.endsWith("/auth-files")) return respond({ files });
        if (url.pathname.endsWith("/models")) {
          modelsStarted += 1;
          return url.searchParams.get("name") === "account-0.json"
            ? respond({ models: [{ id: "gpt-5" }] })
            : Effect.never;
        }
        const body =
          request.body._tag === "Uint8Array"
            ? decodeRequest(new TextDecoder().decode(request.body.body))
            : undefined;
        if (body?.url?.endsWith("/rate-limit-reset-credits")) return Effect.never;
        return respond({
          status_code: 200,
          body: encodeJson({
            rate_limit: { primary_window: { used_percent: 12 } },
            five_hour: { utilization: 12, resets_at: null },
          }),
        });
      });
      const api = yield* makeCliproxyApi.pipe(Effect.provideService(HttpClient.HttpClient, http));
      const reading = yield* api.readAccounts(config).pipe(Effect.forkChild);
      yield* TestClock.adjust("2 seconds");
      const { accounts: result } = yield* Fiber.join(reading);
      expect(modelsStarted).toBeLessThan(files.length);
      expect(result).toHaveLength(files.length);
      expect(result[0]?.models).toEqual(["gpt-5"]);
      expect(result[1]?.models).toBeUndefined();
      expect(result[0]?.usageLimits.resetCredits).toBeUndefined();
      expect(result.every((account) => account.usageLimits.windows[0]?.usedPercent === 12)).toBe(
        true,
      );
    }),
  );

  it.effect("keeps usage when the credits endpoint fails", () =>
    Effect.gen(function* () {
      const test = fixture({
        upstream: (request) =>
          request.url?.endsWith("rate-limit-reset-credits")
            ? { status: 503, body: { token: "do-not-publish" } }
            : { status: 200, body: { rate_limit: { primary_window: { used_percent: 12 } } } },
      });
      const api = yield* test.api;
      const { accounts: result } = yield* api.readAccounts(config);
      expect(result[0]?.usageLimits.windows[0]?.usedPercent).toBe(12);
      expect(result[0]?.usageLimits.resetCredits).toBeUndefined();
    }),
  );

  it.effect("isolates a failed account and never publishes upstream error bodies", () =>
    Effect.gen(function* () {
      const test = fixture({
        upstream: (request) =>
          request.auth_index === "a"
            ? { status: 401, body: { token: "do-not-publish" } }
            : {
                status: 200,
                body: request.url?.endsWith("rate-limit-reset-credits")
                  ? { credits: [] }
                  : { rate_limit: { primary_window: { used_percent: 12 } } },
              },
      });
      const api = yield* test.api;
      const { accounts: result } = yield* api.readAccounts(config);
      expect(result[0]?.workspaceId).toBe("account-a");
      expect(result[0]?.usageLimits.unavailable).toEqual({
        reason: "probeFailed",
        message: "The provider refused the hub request (HTTP 401).",
      });
      expect(result[1]?.usageLimits.windows[0]?.usedPercent).toBe(12);
      expect(encodeJson(result)).not.toContain("do-not-publish");
    }),
  );

  it.effect("maps Claude scoped windows without a scheduler plugin", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [{ ...accounts[0]!, provider: "claude" }],
        // The usage endpoint answers 429 to requests without a Claude Code user agent.
        upstream: (request) => ({
          status: request.header?.["User-Agent"]?.startsWith("claude-code/") ? 200 : 429,
          body: {
            five_hour: { utilization: 10, resets_at: null },
            seven_day: { utilization: 50, resets_at: "2099-01-01T00:00:00Z" },
            limits: [
              {
                kind: "weekly_scoped",
                percent: 80,
                resets_at: null,
                scope: { model: { display_name: "Fable" } },
              },
            ],
          },
        }),
      });
      const api = yield* test.api;
      const { accounts: result } = yield* api.readAccounts(config);
      expect(
        result[0]?.usageLimits.windows.map((window) => [window.id, window.usedPercent]),
      ).toEqual([
        ["five_hour", 10],
        ["seven_day", 50],
        ["seven_day_fable", 80],
      ]);
    }),
  );

  it.effect(
    "retains Claude monthly spend and weekly readings beside null session utilization",
    () =>
      Effect.gen(function* () {
        const test = fixture({
          accounts: [{ id: "claude.json", auth_index: "c", provider: "claude" }],
          upstream: () => ({
            status: 200,
            body: {
              five_hour: { utilization: null, resets_at: null },
              seven_day: { utilization: 10, resets_at: null },
              spend: {
                enabled: true,
                used: { amount_minor: 35, currency: "USD", exponent: 2 },
                limit: { amount_minor: 200, currency: "USD", exponent: 2 },
              },
              extra_usage: {
                is_enabled: true,
                monthly_limit: 0,
                used_credits: null,
                utilization: null,
              },
            },
          }),
        });
        const {
          accounts: [account],
        } = yield* (yield* test.api).readAccounts(config);
        expect(account?.usageLimits).toMatchObject({
          windows: [
            { id: "seven_day", usedPercent: 10 },
            { id: "monthly_spend", usedPercent: 17.5 },
          ],
          zeroSpendCap: true,
        });
      }),
  );

  it.effect("handles sparse legacy Claude extra usage without losing rolling windows", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [{ id: "legacy.json", auth_index: "c", provider: "claude" }],
        upstream: () => ({
          status: 200,
          body: {
            five_hour: { utilization: 4, resets_at: null },
            seven_day: { utilization: null },
            extra_usage: { is_enabled: true, utilization: 23 },
          },
        }),
      });
      const { accounts: result } = yield* (yield* test.api).readAccounts(config);
      expect(result[0]?.usageLimits.windows).toMatchObject([
        { id: "five_hour", usedPercent: 4 },
        { id: "monthly_spend", usedPercent: 23 },
      ]);
    }),
  );

  it.effect("reads an xAI account as Grok with Grok CLI headers", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [{ id: "xai.json", auth_index: "x", provider: "xai", email: "x@example.com" }],
        upstream: () => ({
          status: 200,
          body: {
            config: {
              creditUsagePercent: 40,
              currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2099-01-01T00:00:00Z" },
            },
          },
        }),
      });
      const {
        accounts: [account],
      } = yield* (yield* test.api).readAccounts(config);
      expect(account).toMatchObject({ driver: "grok", email: "x@example.com" });
      expect(account?.usageLimits.windows).toMatchObject([
        { id: "subscription", kind: "weekly", usedPercent: 40 },
      ]);
      const call = test.requests.find((request) => request.body?.url)?.body;
      expect(call?.method).toBe("GET");
      expect(call?.url).toBe("https://cli-chat-proxy.grok.com/v1/billing?format=credits");
      expect(call?.header).toMatchObject({
        "x-xai-token-auth": "xai-grok-cli",
        "x-grok-client-version": expect.any(String),
        "User-Agent": expect.stringMatching(/^grok-cli\//),
      });
    }),
  );

  it.effect("only infers zero Grok usage for complete, valid subscription periods", () =>
    Effect.gen(function* () {
      const period = {
        type: "MONTHLY",
        start: "2028-02-01T00:00:00Z",
        end: "2028-03-01T00:00:00Z",
      };
      const periods = [
        period,
        { ...period, type: "OTHER" },
        { ...period, start: "2028-02-30T00:00:00Z" },
        { ...period, start: period.end },
        { type: "WEEKLY", end: period.end },
      ];
      const test = fixture({
        accounts: periods.map((_, i) => ({
          id: `xai-${i}.json`,
          auth_index: String(i),
          provider: "xai",
        })),
        upstream: (request) => ({
          status: 200,
          body: { config: { currentPeriod: periods[Number(request.auth_index)] } },
        }),
      });
      const { accounts: result } = yield* (yield* test.api).readAccounts(config);
      expect(result[0]?.usageLimits.windows).toMatchObject([
        {
          kind: "monthly",
          usedPercent: 0,
          windowDurationMins: 29 * 24 * 60,
          resetsAt: "2028-03-01T00:00:00.000Z",
        },
      ]);
      expect(result.slice(1).every((account) => account.usageLimits.windows.length === 0)).toBe(
        true,
      );
    }),
  );

  it.effect("pins redemption to the displayed credit and clears only that account's cooldown", () =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      expect(yield* api.consume(config, "second.json", "credit-b")).toEqual({ outcome: "reset" });
      expect(yield* api.consume(config, "second.json", "credit-b")).toEqual({ outcome: "reset" });
      const redemptions = test.requests.filter((request) =>
        request.body?.url?.endsWith("/consume"),
      );
      expect(redemptions).toHaveLength(2);
      expect(creditRedeemRequestId("account-b", "credit-b")).toBe(
        "519d5243-011a-5b7b-91f3-44d85f095705",
      );
      expect(redemptions[0]?.body?.data).toBe(redemptions[1]?.body?.data);
      expect(redemptions[0]?.body?.data).toBe(
        encodeJson({
          redeem_request_id: creditRedeemRequestId("account-b", "credit-b"),
          credit_id: "credit-b",
        }),
      );
      expect(
        test.requests
          .filter((request) => request.path.endsWith("/reset-quota"))
          .map((request) => request.body?.auth_index),
      ).toEqual(["b", "b"]);
    }),
  );

  for (const [code, outcome] of [
    ["nothing_to_reset", "nothingToReset"],
    ["no_credit", "noCredit"],
    ["already_redeemed", "alreadyRedeemed"],
  ] as const) {
    it.effect(`reports ${code} accurately`, () =>
      Effect.gen(function* () {
        const test = fixture({ upstream: () => ({ status: 200, body: { code } }) });
        const api = yield* test.api;
        expect(yield* api.consume(config, "first.json", "credit")).toEqual({ outcome });
        expect(test.requests.some((request) => request.path.endsWith("/reset-quota"))).toBe(
          code === "already_redeemed",
        );
      }),
    );
  }

  it.effect("reports redemption success even if cooldown clearing fails", () =>
    Effect.gen(function* () {
      const api = yield* fixture({ cooldownStatus: 404 }).api;
      const result = yield* api.consume(config, "first.json", "credit");
      expect(result.outcome).toBe("reset");
      expect(result.warning).toContain("cooldown");
    }),
  );

  it.effect("skips disabled accounts and rejects redemption on them", () =>
    Effect.gen(function* () {
      const test = fixture({ accounts: [{ ...accounts[0]!, disabled: true }] });
      const api = yield* test.api;
      expect(yield* api.readAccounts(config)).toEqual({ accounts: [], unreadProviders: [] });
      expect((yield* api.consume(config, "first.json", "credit").pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      expect(test.requests.every((request) => request.path.endsWith("/auth-files"))).toBe(true);
    }),
  );

  it.effect("keeps the same redemption id after an uncertain upstream failure", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const test = fixture({
        upstream: () =>
          ++attempts === 1
            ? { status: 503, body: {} }
            : { status: 200, body: { code: "already_redeemed" } },
      });
      const api = yield* test.api;
      expect((yield* api.consume(config, "first.json", "credit").pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      expect(yield* api.consume(config, "first.json", "credit")).toEqual({
        outcome: "alreadyRedeemed",
      });
      const data = test.requests
        .filter((request) => request.body?.url?.endsWith("/consume"))
        .map((request) => request.body?.data);
      expect(data[0]).toBe(data[1]);
      expect(test.requests.filter((request) => request.path.endsWith("/reset-quota"))).toHaveLength(
        1,
      );
    }),
  );

  it.effect("names the providers of enabled accounts it cannot read", () =>
    Effect.gen(function* () {
      const test = fixture({
        accounts: [
          { id: "kimi.json", auth_index: "k", provider: "kimi-ai" },
          { id: "gemini.json", auth_index: "g", provider: "antigravity" },
          { id: "other.json", auth_index: "o", provider: "kimi-ai" },
          { id: "off.json", auth_index: "x", provider: "qwen", disabled: true },
        ],
      });
      const api = yield* test.api;
      expect(yield* api.readAccounts(config)).toEqual({
        accounts: [],
        unreadProviders: ["antigravity", "kimi-ai"],
      });
      expect(test.requests.every((request) => request.path.endsWith("/auth-files"))).toBe(true);
    }),
  );

  it.effect("rejects unknown accounts without forwarding a redemption", () =>
    Effect.gen(function* () {
      const test = fixture();
      const api = yield* test.api;
      const result = yield* api.consume(config, "missing.json", "credit").pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      expect(test.requests).toHaveLength(1);
    }),
  );
});
