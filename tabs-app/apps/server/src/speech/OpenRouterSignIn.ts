// @effect-diagnostics nodeBuiltinImport:off - a one-use browser callback must bind only to this host.
// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import {
  type AuthSessionId,
  CloudSpeechApiKey,
  OpenRouterCode,
  type OpenRouterSignIn,
  OpenRouterSignInError,
  type OpenRouterSignInStatus,
} from "@tabs/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";
import * as CloudSpeech from "./CloudSpeech.ts";

const lifetime = 10 * 60_000;
const maxAttempts = 16;
const callbackPath = "/api/voice/cloud/openrouter/callback";
const isCode = Schema.is(OpenRouterCode);
const keyResponse = Schema.Struct({ key: Schema.RedactedFromValue(CloudSpeechApiKey) });
type Status = OpenRouterSignInStatus["status"];
type Attempt = {
  owner: AuthSessionId;
  expiresAt: number;
  verifier: string;
  status: Status;
  code?: Redacted.Redacted<string>;
  server?: NodeHttp.Server;
  timer?: ReturnType<typeof setTimeout>;
};

function clear(attempt: Attempt) {
  clearTimeout(attempt.timer);
  attempt.server?.close();
  delete attempt.server;
  delete attempt.code;
  attempt.verifier = "";
}

// The public callback can only park the code. The initiating client must return
// with the same live session and both grants before a key is exchanged or saved.
// A dedicated loopback listener keeps query parameters out of HTTP diagnostics.
function listen(state: string, attempt: Attempt) {
  return Effect.callback<string | null>((resume) => {
    const server = NodeHttp.createServer(
      { maxHeaderSize: 8192, requestTimeout: 5000 },
      (request, response) => {
        const address = server.address();
        const host = address && typeof address !== "string" ? "localhost:" + address.port : "";
        const url = URL.parse(request.url ?? "", "http://" + (host || "localhost"));
        const codes = url?.searchParams.getAll("code") ?? [];
        const valid =
          request.method === "GET" &&
          !!host &&
          request.headers.host === host &&
          url?.origin === "http://" + host &&
          url.pathname === callbackPath &&
          url.searchParams.getAll("state").length === 1 &&
          url.searchParams.get("state") === state &&
          !url.searchParams.has("error") &&
          codes.length === 1 &&
          isCode(codes[0]) &&
          attempt.status === "pending" &&
          !!attempt.verifier;
        response.writeHead(valid ? 200 : 400, {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
          "Referrer-Policy": "no-referrer",
          Connection: "close",
        });
        if (!valid) {
          response.end("This response could not be verified. Return to Tabs.");
          return;
        }
        attempt.code = Redacted.make(codes[0]!);
        attempt.status = "received";
        response.end("Return to Tabs to finish connecting OpenRouter. You can close this page.");
        server.close();
        delete attempt.server;
      },
    );
    server.maxConnections = 4;
    server.unref();
    server.on("error", () => {
      server.close();
      resume(Effect.succeed(null));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string" || !attempt.verifier) {
        server.close();
        resume(Effect.succeed(null));
        return;
      }
      attempt.server = server;
      resume(Effect.succeed("http://localhost:" + address.port + callbackPath));
    });
    return Effect.sync(() => {
      server.close();
    });
  });
}

const expired = () => new OpenRouterSignInError({ reason: "expired" });
const unavailable = () => new OpenRouterSignInError({ reason: "unavailable" });

export const make = Effect.gen(function* () {
  const cloud = yield* CloudSpeech.CloudSpeech;
  const http = yield* HttpClient.HttpClient;
  const lock = yield* Semaphore.make(1);
  const attempts = new Map<string, Attempt>();
  const drop = (state: string) => {
    const attempt = attempts.get(state);
    if (attempt) clear(attempt);
    attempts.delete(state);
  };
  const invalidate = () => {
    for (const [state, entry] of attempts)
      if (entry.status === "pending" || entry.status === "received") drop(state);
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const state of attempts.keys()) drop(state);
    }),
  );
  const lookup = Effect.fnUntraced(function* (owner: AuthSessionId, state: string) {
    const entry = attempts.get(state);
    if (!entry || entry.owner !== owner) return;
    if (entry.expiresAt <= (yield* Clock.currentTimeMillis)) {
      drop(state);
      return;
    }
    return entry;
  });

  const start = (owner: AuthSessionId, loopback: boolean) =>
    lock.withPermit(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        for (const [state, entry] of attempts) {
          if (entry.expiresAt <= now || entry.owner === owner) drop(state);
        }
        while (attempts.size >= maxAttempts) drop(attempts.keys().next().value!);
        const state = NodeCrypto.randomBytes(32).toString("base64url");
        const verifier = NodeCrypto.randomBytes(64).toString("base64url");
        const entry: Attempt = { owner, expiresAt: now + lifetime, verifier, status: "pending" };
        attempts.set(state, entry);
        entry.timer = setTimeout(() => drop(state), lifetime);
        entry.timer.unref();
        const callback = loopback
          ? yield* listen(state, entry).pipe(
              Effect.onInterrupt(() => Effect.sync(() => drop(state))),
            )
          : null;
        const url = new URL("https://openrouter.ai/auth");
        url.search = new URLSearchParams({
          key_label: "Tabs Voice",
          state,
          code_challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          ...(callback ? { callback_url: callback } : {}),
        }).toString();
        return {
          state,
          authorizationUrl: url.href,
          pasteCode: !callback,
        } satisfies OpenRouterSignIn;
      }),
    );

  const exchange = Effect.fnUntraced(function* (verifier: string, code: Redacted.Redacted<string>) {
    const response = yield* http
      .execute(
        HttpClientRequest.post("https://openrouter.ai/api/v1/auth/keys").pipe(
          HttpClientRequest.bodyJsonUnsafe({
            code: Redacted.value(code),
            code_verifier: verifier,
            code_challenge_method: "S256",
          }),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
        }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(unavailable),
      );
    if (response.status === 400 || response.status === 401 || response.status === 403)
      return yield* new OpenRouterSignInError({ reason: "rejected" });
    if (response.status < 200 || response.status >= 300) return yield* unavailable();
    const { key } = yield* HttpClientResponse.schemaBodyJson(keyResponse)(response).pipe(
      Effect.mapError(unavailable),
    );
    return key;
  });
  const finish = (owner: AuthSessionId, state: string, pasted: Redacted.Redacted<string> | null) =>
    lock.withPermit(
      Effect.gen(function* () {
        const entry = yield* lookup(owner, state);
        if (
          !entry ||
          !entry.verifier ||
          (entry.status !== "pending" && entry.status !== "received")
        )
          return yield* expired();
        const code = pasted ?? entry.code;
        if (!code || (pasted && (entry.server || entry.code))) return yield* expired();
        const verifier = entry.verifier;
        clear(entry);
        // Consume before the first request. A second completion cannot replace a saved key.
        entry.status = "expired";
        const result = yield* Effect.gen(function* () {
          const key = yield* exchange(verifier, code).pipe(
            Effect.timeoutOrElse({
              duration: "15 seconds",
              orElse: () => Effect.fail(unavailable()),
            }),
          );
          if (!(yield* lookup(owner, state))) return yield* expired();
          yield* cloud.setKey("openrouter", key).pipe(Effect.mapError(unavailable));
        }).pipe(Effect.result);
        if (result._tag === "Failure") {
          entry.status = result.failure.reason;
          return yield* result.failure;
        }
        entry.status = "signed-in";
        invalidate();
      }),
    );
  const status = (owner: AuthSessionId, state: string) =>
    lock.withPermit(
      Effect.gen(function* () {
        return (yield* lookup(owner, state))?.status ?? ("expired" as const);
      }),
    );
  const cancel = (owner: AuthSessionId, state: string) =>
    lock.withPermit(
      Effect.sync(() => {
        if (attempts.get(state)?.owner === owner) drop(state);
      }),
    );
  const setKey = (key: Parameters<typeof cloud.setKey>[1]) =>
    lock.withPermit(
      cloud.setKey("openrouter", key).pipe(Effect.tap(() => Effect.sync(invalidate))),
    );
  return { start, finish, status, cancel, setKey };
});
