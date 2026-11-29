import { stripVTControlCharacters } from "node:util";
import {
  VcsProcessExitError,
  VcsProcessTimeoutError,
  type SourceControlProviderAuthAccount,
} from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessWorkingDirectory } from "@tabs/shared/hostProcess";
import { parseStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { TANSTACK_SOURCE_HOST } from "@tabs/shared/sourceControl";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";

import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

const ORIGIN = `https://${TANSTACK_SOURCE_HOST}`;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_PROBLEM_TEXT = 300;
export const TANSTACK_SOURCE_SIGN_IN =
  "Save a TanStack Source token in Settings, set SRC_TOKEN on the server, or install the src CLI and run src auth login --web.";

export class TanStackSourceApiError extends Schema.TaggedError<TanStackSourceApiError>()(
  "TanStackSourceApiError",
  {
    reason: Schema.Literals(["unauthenticated", "not-found", "rate-limited", "failed"]),
    detail: Schema.String,
    retryAt: Schema.optional(Schema.Number),
  },
) {}

export interface TanStackSourceApiRequest {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Below `/api/v1`, starting with `/`. */
  readonly path: string;
  readonly body?: unknown;
  readonly accept?: string;
}

export class TanStackSourceApi extends Context.Service<
  TanStackSourceApi,
  {
    readonly request: (
      input: string | TanStackSourceApiRequest,
    ) => Effect.Effect<string, TanStackSourceApiError>;
    readonly discoverAccounts?: Effect.Effect<ReadonlyArray<SourceControlProviderAuthAccount>>;
  }
>()("tabs/sourceControl/TanStackSourceApi") {}

const fail = (detail: string) => new TanStackSourceApiError({ reason: "failed", detail });
const authFailure = (detail: string = TANSTACK_SOURCE_SIGN_IN) =>
  new TanStackSourceApiError({ reason: "unauthenticated", detail });

const decodeProblem = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
    }),
  ),
);

function boundedProblemText(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > MAX_PROBLEM_TEXT ? `${line.slice(0, MAX_PROBLEM_TEXT)}…` : line;
}

function validToken(value: string | undefined): Redacted.Redacted<string> | null {
  const token = value?.trim();
  return token && /^[!-~]+$/u.test(token) ? Redacted.make(token) : null;
}

function parseCliAccounts(text: string): ReadonlyArray<SourceControlProviderAuthAccount> {
  const accounts = new Map<string, SourceControlProviderAuthAccount>();
  let account: string | undefined;
  for (const line of stripVTControlCharacters(text).split(/\r?\n/u)) {
    const login = /^\s*\u2713\s+Logged in to (\S+) account ([a-z0-9_][a-z0-9_.-]*)(?:\s|$)/iu.exec(
      line,
    );
    if (login?.[1]?.toLowerCase() === TANSTACK_SOURCE_HOST && login[2]) {
      account = login[2];
      if (!accounts.has(account)) {
        accounts.set(account, { host: TANSTACK_SOURCE_HOST, account, active: false });
      }
    } else if (account && /^\s*-\s+Active account:\s+true\s*$/u.test(line)) {
      accounts.set(account, { host: TANSTACK_SOURCE_HOST, account, active: true });
    } else if (!/^\s*-/u.test(line)) {
      account = undefined;
    }
  }
  return [...accounts.values()];
}

export const make = Effect.gen(function* () {
  const process = yield* VcsProcess.VcsProcess;
  const env = yield* HostProcessEnvironment;
  const cwd = yield* HostProcessWorkingDirectory;
  const http = yield* HttpClient.HttpClient;

  const settings = yield* ServerSettingsService;
  const resolver = yield* SecretResolver;

  // Read on each operation so disabling the host or changing a credential takes effect immediately.
  const readHostSettings = settings.getSettings.pipe(
    Effect.map((current) => current.sourceControlHosts["tanstack-source"]),
    Effect.mapError(() => fail("Could not read TanStack Source settings on this environment.")),
  );
  const enabledHostSettings = readHostSettings.pipe(
    Effect.filterOrFail(
      ({ hosts }) => hosts[TANSTACK_SOURCE_HOST]?.enabled !== false,
      () => authFailure("TanStack Source is turned off for this environment in Settings."),
    ),
  );
  const cliEnv = { ...env, SRC_TOKEN: "", SRC_HOST: TANSTACK_SOURCE_HOST, SRC_NO_TELEMETRY: "1" };
  const cliToken = yield* Cache.makeWith(
    (account: string) => {
      const missing = () =>
        authFailure(
          account
            ? "The TanStack Source account pinned in Settings has no usable src login. Sign in to that account on this environment or change the pin."
            : TANSTACK_SOURCE_SIGN_IN,
        );
      return process
        .run({
          operation: "TanStackSource.authToken",
          command: "src",
          args: [
            "auth",
            "token",
            "--hostname",
            TANSTACK_SOURCE_HOST,
            ...(account ? ["--user", account] : []),
          ],
          cwd,
          env: cliEnv,
          timeoutMs: 10_000,
          maxOutputBytes: 8_192,
        })
        .pipe(
          Effect.mapError((error) => {
            if (error instanceof VcsProcessTimeoutError) {
              return fail("The src CLI timed out while reading its TanStack Source login.");
            }
            if (
              error instanceof VcsProcessExitError &&
              error.failureKind !== "authentication" &&
              error.exitCode !== 1
            ) {
              return fail("The src CLI could not read its TanStack Source login.");
            }
            return missing();
          }),
          Effect.flatMap((output) => {
            const token = validToken(output.stdout);
            return token === null || output.stdoutTruncated || output.stdoutInvalidUtf8
              ? Effect.fail(missing())
              : Effect.succeed(token);
          }),
        );
    },
    {
      capacity: 8,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.seconds(5)),
    },
  );

  const credential = Effect.gen(function* () {
    const { hosts, tokens } = yield* enabledHostSettings;
    const saved = tokens[TANSTACK_SOURCE_HOST]?.trim();
    if (saved) {
      const reference = parseStoredReference(saved);
      const rawToken = reference
        ? yield* requireSettingsSecret(resolver, reference).pipe(
            Effect.mapError((error) => authFailure(error.message)),
          )
        : saved;
      const token = validToken(rawToken);
      if (token === null) {
        return yield* authFailure("The TanStack Source token saved in Settings is invalid.");
      }
      return { token, source: "settings" } as const;
    }
    const envHost = env.SRC_HOST?.trim().toLowerCase() || TANSTACK_SOURCE_HOST;
    const configured = envHost === TANSTACK_SOURCE_HOST ? validToken(env.SRC_TOKEN) : null;
    if (configured) return { token: configured, source: "env" } as const;

    const account = hosts[TANSTACK_SOURCE_HOST]?.account || "";
    if (account && !/^[a-z0-9_][a-z0-9_.-]*$/iu.test(account)) {
      return yield* authFailure("The TanStack Source CLI account pinned in Settings is invalid.");
    }
    const token = yield* Cache.get(cliToken, account);
    return { token, source: "cli", account } as const;
  });

  const discoverAccounts = enabledHostSettings.pipe(
    // A rescan should see a CLI login switched or renewed since the last API request.
    Effect.tap(({ hosts }) =>
      Cache.invalidate(cliToken, hosts[TANSTACK_SOURCE_HOST]?.account || ""),
    ),
    Effect.andThen(() =>
      process.run({
        operation: "TanStackSource.authStatus",
        command: "src",
        args: ["auth", "status", "--hostname", TANSTACK_SOURCE_HOST],
        cwd,
        env: cliEnv,
        allowNonZeroExit: true,
        timeoutMs: 5_000,
        maxOutputBytes: 16_384,
      }),
    ),
    Effect.map((output) =>
      output.stdoutTruncated ||
      output.stderrTruncated ||
      output.stdoutInvalidUtf8 ||
      output.stderrInvalidUtf8
        ? []
        : parseCliAccounts(`${output.stdout}
${output.stderr}`),
    ),
    Effect.orElseSucceed(() => []),
  );

  const readText = (stream: Stream.Stream<Uint8Array, unknown>) =>
    Effect.gen(function* () {
      const decoder = new TextDecoder();
      const body: string[] = [];
      let size = 0;
      yield* Stream.runForEach(stream, (chunk) =>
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

  const request = Effect.fn("TanStackSourceApi.request")(function* (
    input: string | TanStackSourceApiRequest,
  ) {
    const req: TanStackSourceApiRequest = typeof input === "string" ? { path: input } : input;
    const method = req.method ?? "GET";
    const url = URL.parse(`${ORIGIN}/api/v1${req.path}`);
    if (
      !req.path.startsWith("/") ||
      url === null ||
      url.origin !== ORIGIN ||
      !url.pathname.startsWith("/api/v1/") ||
      url.hash !== ""
    )
      return yield* fail("Invalid TanStack Source API path.");
    const selected = yield* credential;
    const { token } = selected;

    const base = HttpClientRequest.make(method)(url).pipe(
      HttpClientRequest.bearerToken(Redacted.value(token)),
      HttpClientRequest.setHeaders({
        accept: req.accept ?? "application/json",
        "user-agent": "tabs",
      }),
    );
    const httpRequest =
      req.body === undefined
        ? base
        : yield* HttpClientRequest.bodyJson(base, req.body).pipe(
            Effect.mapError(() => fail("Could not encode the TanStack Source request.")),
          );

    const reply = yield* http
      .execute(httpRequest)
      .pipe(Effect.mapError(() => fail("Could not reach TanStack Source.")));

    if (reply.status === 401) {
      if (selected.source === "settings") {
        return yield* authFailure(
          "TanStack Source refused the token saved in Settings. Replace or remove it.",
        );
      }
      if (selected.source === "env") {
        return yield* authFailure("TanStack Source refused SRC_TOKEN on this environment.");
      }
      yield* Cache.invalidate(cliToken, selected.account);
      return yield* authFailure(
        selected.account
          ? "TanStack Source refused the pinned src login. Sign in again or change the pin in Settings."
          : TANSTACK_SOURCE_SIGN_IN,
      );
    }

    const text = reply.status === 204 || reply.status === 205 ? "" : yield* readText(reply.stream);
    if (reply.status >= 200 && reply.status < 300) {
      return text;
    }

    const problem = Option.getOrUndefined(decodeProblem(text));
    const problemText = boundedProblemText(
      (problem?.error ?? problem?.message)?.replaceAll(Redacted.value(token), "[redacted]"),
    );

    if (reply.status === 403) {
      return yield* fail(problemText ?? "TanStack Source refused the request.");
    }
    if (reply.status === 404) {
      return yield* new TanStackSourceApiError({
        reason: "not-found",
        detail: problemText ?? "TanStack Source could not find the requested resource.",
      });
    }
    if (reply.status === 429) {
      const seconds = Number(reply.headers["retry-after"] ?? NaN);
      const now = yield* Clock.currentTimeMillis;
      return yield* new TanStackSourceApiError({
        reason: "rate-limited",
        detail: problemText ?? "TanStack Source is rate limiting requests.",
        ...(Number.isFinite(seconds) && seconds >= 0 && seconds <= 86_400
          ? { retryAt: now + seconds * 1_000 }
          : {}),
      });
    }
    return yield* fail(problemText ?? `TanStack Source returned HTTP ${reply.status}.`);
  });

  return TanStackSourceApi.of({
    discoverAccounts,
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
  input: string | TanStackSourceApiRequest,
  schema: S,
) {
  return api.request(input).pipe(
    Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(schema))),
    Effect.mapError((error) =>
      error instanceof TanStackSourceApiError
        ? error
        : fail("TanStack Source returned an unreadable response."),
    ),
  );
}
