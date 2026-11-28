import { HostProcessEnvironment, HostProcessWorkingDirectory } from "@tabs/shared/hostProcess";
import { TANSTACK_SOURCE_HOST } from "@tabs/shared/sourceControl";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";

import * as VcsProcess from "../vcs/VcsProcess.ts";

const ORIGIN = `https://${TANSTACK_SOURCE_HOST}`;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
export const TANSTACK_SOURCE_SIGN_IN =
  "Set SRC_TOKEN on the server or install the src CLI and run src auth login --web.";

export class TanStackSourceApiError extends Schema.TaggedError<TanStackSourceApiError>()(
  "TanStackSourceApiError",
  {
    reason: Schema.Literals(["unauthenticated", "not-found", "rate-limited", "failed"]),
    detail: Schema.String,
    retryAt: Schema.optional(Schema.Number),
  },
) {}

export interface TanStackSourceApiRequest {
  /** Below `/api/v1`, starting with `/`. */
  readonly path: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: unknown;
}

export class TanStackSourceApi extends Context.Service<
  TanStackSourceApi,
  {
    readonly request: (
      input: string | TanStackSourceApiRequest,
    ) => Effect.Effect<string, TanStackSourceApiError>;
  }
>()("tabs/sourceControl/TanStackSourceApi") {}

const fail = (detail: string) => new TanStackSourceApiError({ reason: "failed", detail });
const authFailure = () =>
  new TanStackSourceApiError({ reason: "unauthenticated", detail: TANSTACK_SOURCE_SIGN_IN });

function validToken(value: string | undefined): Redacted.Redacted<string> | null {
  const token = value?.trim();
  return token && /^[!-~]+$/u.test(token) ? Redacted.make(token) : null;
}

export const make = Effect.gen(function* () {
  const process = yield* VcsProcess.VcsProcess;
  const env = yield* HostProcessEnvironment;
  const cwd = yield* HostProcessWorkingDirectory;
  const http = yield* HttpClient.HttpClient;

  const cliToken = yield* Cache.makeWith(
    (_key: string) =>
      process
        .run({
          operation: "TanStackSource.authToken",
          command: "src",
          args: ["auth", "token", "--hostname", TANSTACK_SOURCE_HOST],
          cwd,
          env: { ...env, SRC_TOKEN: "", SRC_HOST: TANSTACK_SOURCE_HOST, SRC_NO_TELEMETRY: "1" },
          timeoutMs: 10_000,
          maxOutputBytes: 8_192,
        })
        .pipe(
          Effect.mapError(() => authFailure()),
          Effect.flatMap((output) => {
            const token = validToken(output.stdout);
            return token === null || output.stdoutTruncated || output.stdoutInvalidUtf8
              ? Effect.fail(authFailure())
              : Effect.succeed(token);
          }),
        ),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.seconds(5)),
    },
  );

  const request = Effect.fn("TanStackSourceApi.request")(function* (
    input: string | TanStackSourceApiRequest,
  ) {
    const {
      path,
      method = "GET",
      body: requestBody,
    } = typeof input === "string" ? { path: input } : input;
    const url = URL.parse(`${ORIGIN}/api/v1${path}`);
    if (
      !path.startsWith("/") ||
      url === null ||
      url.origin !== ORIGIN ||
      !url.pathname.startsWith("/api/v1/") ||
      url.hash !== ""
    )
      return yield* fail("Invalid TanStack Source API path.");
    const envHost = env.SRC_HOST?.trim().toLowerCase() || TANSTACK_SOURCE_HOST;
    const configured = envHost === TANSTACK_SOURCE_HOST ? validToken(env.SRC_TOKEN) : null;
    const token = configured ?? (yield* Cache.get(cliToken, TANSTACK_SOURCE_HOST));

    const authorizedRequest = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.bearerToken(Redacted.value(token)),
      HttpClientRequest.setHeaders({ accept: "application/json", "user-agent": "tabs" }),
    );
    const request =
      requestBody === undefined
        ? authorizedRequest
        : yield* HttpClientRequest.bodyJson(authorizedRequest, requestBody).pipe(
            Effect.mapError(() => fail("Could not encode the TanStack Source request.")),
          );
    const reply = yield* http
      .execute(request)
      .pipe(Effect.mapError(() => fail("Could not reach TanStack Source.")));

    if (reply.status === 403 && method !== "GET")
      return yield* fail("TanStack Source denied permission for this operation.");
    if (reply.status === 401 || reply.status === 403) {
      if (configured === null) yield* Cache.invalidate(cliToken, TANSTACK_SOURCE_HOST);
      return yield* authFailure();
    }
    if (reply.status === 404) {
      return yield* new TanStackSourceApiError({
        reason: "not-found",
        detail: "TanStack Source could not find the requested resource.",
      });
    }
    if (reply.status === 429) {
      const seconds = Number(reply.headers["retry-after"] ?? NaN);
      const now = yield* Clock.currentTimeMillis;
      return yield* new TanStackSourceApiError({
        reason: "rate-limited",
        detail: "TanStack Source is rate limiting requests.",
        ...(Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400
          ? { retryAt: now + seconds * 1_000 }
          : {}),
      });
    }
    if (reply.status < 200 || reply.status >= 300) {
      return yield* fail(`TanStack Source returned HTTP ${reply.status}.`);
    }

    if (reply.status === 204 || reply.status === 205) return "";

    const decoder = new TextDecoder();
    const body: string[] = [];
    let size = 0;
    yield* Stream.runForEach(reply.stream, (chunk) =>
      Effect.suspend(() => {
        size += chunk.byteLength;
        if (size > MAX_BODY_BYTES)
          return Effect.fail(fail("TanStack Source response was too large."));
        body.push(decoder.decode(chunk, { stream: true }));
        return Effect.void;
      }),
    ).pipe(
      Effect.mapError((error) =>
        error instanceof TanStackSourceApiError
          ? error
          : fail("Could not read the TanStack Source response."),
      ),
    );
    body.push(decoder.decode());
    return body.join("");
  });

  return TanStackSourceApi.of({
    request: (input) =>
      request(input).pipe(
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.timeoutOrElse({
          duration: Duration.seconds(30),
          orElse: () => Effect.fail(fail("TanStack Source did not respond in time.")),
        }),
      ),
  });
});

export const layer = Layer.effect(TanStackSourceApi, make).pipe(
  Layer.provide(Layer.mergeAll(FetchHttpClient.layer, VcsProcess.layer)),
);

export function read<S extends Schema.Codec<unknown, unknown, never, never>>(
  api: TanStackSourceApi["Service"],
  path: string,
  schema: S,
) {
  return api.request(path).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(schema))),
    Effect.mapError((error) =>
      error instanceof TanStackSourceApiError
        ? error
        : fail("TanStack Source returned an unreadable response."),
    ),
  );
}
