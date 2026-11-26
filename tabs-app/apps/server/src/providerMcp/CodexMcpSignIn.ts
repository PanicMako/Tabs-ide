import { ProviderMcpSignInError } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { authorizationPage, pastedCallback } from "./McpOAuthUrls.ts";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ATTEMPT_TTL_MS = 10 * 60 * 1000;

export function codexMcpCallback(value: string, redirectUri: string, state: string): URL {
  const expected = authorizationPage(redirectUri);
  const callback = pastedCallback(value, expected.protocol);
  const states = callback.searchParams.getAll("state");
  const codes = callback.searchParams.getAll("code");
  const errors = callback.searchParams.getAll("error");
  if (
    !LOOPBACK_HOSTS.has(callback.hostname) ||
    callback.origin !== expected.origin ||
    callback.pathname !== expected.pathname ||
    callback.hash ||
    states.length !== 1 ||
    states[0] !== state ||
    !(
      (codes.length === 1 && codes[0] && errors.length === 0) ||
      (errors.length === 1 && errors[0] && codes.length === 0)
    )
  ) {
    throw new Error("This address is not from the current MCP sign-in.");
  }
  return callback;
}

export const makeCodexMcpSignIn = Effect.gen(function* () {
  const permit = yield* Semaphore.make(1);
  const attempts = new Map<
    string,
    {
      readonly nativeThreadId: string;
      page: URL | null;
      readonly result: Deferred.Deferred<boolean>;
      readonly expiresAt: number;
    }
  >();
  const now = DateTime.now.pipe(Effect.map(DateTime.toEpochMillis));

  return {
    start: <E>(input: {
      readonly server: string;
      readonly nativeThreadId: string;
      readonly connected: Effect.Effect<boolean, E>;
      readonly login: Effect.Effect<string, E>;
    }) =>
      permit.withPermit(
        Effect.gen(function* () {
          const time = yield* now;
          const previous = attempts.get(input.server);
          if (
            previous?.page &&
            previous.expiresAt > time &&
            !(yield* Deferred.isDone(previous.result))
          ) {
            if (previous.nativeThreadId === input.nativeThreadId) {
              return { authorizationUrl: previous.page.toString() };
            }
            return yield* new ProviderMcpSignInError({
              server: input.server,
              detail: "A sign-in for this MCP server is already underway in another thread.",
            });
          }
          if (yield* input.connected) return { authorizationUrl: null };
          const attempt = {
            nativeThreadId: input.nativeThreadId,
            page: null as URL | null,
            result: yield* Deferred.make<boolean>(),
            expiresAt: time + ATTEMPT_TTL_MS,
          };
          attempts.set(input.server, attempt);
          return yield* input.login.pipe(
            Effect.flatMap((url) => Effect.try(() => authorizationPage(url))),
            Effect.map((page) => {
              attempt.page = page;
              return { authorizationUrl: page.toString() };
            }),
            Effect.ensuring(
              Effect.sync(() => {
                if (!attempt.page) attempts.delete(input.server);
              }),
            ),
          );
        }),
      ),
    notify: (server: string, success: boolean, nativeThreadId?: string | null) =>
      Effect.suspend(() => {
        const attempt = attempts.get(server);
        return attempt && (nativeThreadId == null || attempt.nativeThreadId === nativeThreadId)
          ? Deferred.succeed(attempt.result, success).pipe(Effect.asVoid)
          : Effect.void;
      }),
    complete: (input: { server: string; nativeThreadId: string; callbackUrl: string }) =>
      Effect.gen(function* () {
        const fail = (detail: string) =>
          new ProviderMcpSignInError({ server: input.server, detail });
        const attempt = attempts.get(input.server);
        if (
          !attempt?.page ||
          attempt.nativeThreadId !== input.nativeThreadId ||
          attempt.expiresAt < (yield* now)
        ) {
          return yield* fail("Start this MCP sign-in again.");
        }
        if (input.callbackUrl.trim() && !(yield* Deferred.isDone(attempt.result))) {
          const redirect = attempt.page.searchParams.get("redirect_uri");
          const state = attempt.page.searchParams.get("state");
          if (!redirect || !state) {
            return yield* fail("Complete this sign-in in a browser that can reach the provider.");
          }
          const callback = yield* Effect.try({
            try: () => codexMcpCallback(input.callbackUrl, redirect, state),
            catch: () => fail("Paste the full callback address from this sign-in."),
          });
          yield* Effect.tryPromise({
            try: async (signal) => {
              const response = await fetch(callback, { redirect: "manual", signal });
              await response.body?.cancel();
            },
            catch: () => fail("The provider did not receive the callback."),
          }).pipe(Effect.timeout("5 seconds"), Effect.ignore);
        }
        const success = yield* Deferred.await(attempt.result).pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(fail("Codex did not finish the sign-in. Try again.")),
          }),
        );
        if (attempts.get(input.server) === attempt) attempts.delete(input.server);
        if (!success) return yield* fail("The MCP server declined the sign-in.");
      }),
  };
});
