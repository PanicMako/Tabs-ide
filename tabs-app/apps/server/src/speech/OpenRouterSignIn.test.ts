// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off - real loopback receiver, no external requests.
// Adapted from T3 Code. Copyright (c) 2026 T3 Tools Inc. MIT license.
import * as NodeCrypto from "node:crypto";
import { it } from "@effect/vitest";
import { AuthSessionId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse, FetchHttpClient } from "effect/unstable/http";
import { expect, vi } from "vitest";
import * as CloudSpeech from "./CloudSpeech.ts";
import * as OpenRouterSignIn from "./OpenRouterSignIn.ts";

const session = Schema.decodeUnknownSync(AuthSessionId);
const owner = session("voice-owner");
const other = session("another-window");
const setup = (response = () => Response.json({ key: "sk-or-fixture" })) =>
  Effect.gen(function* () {
    const saved = vi.fn();
    const posts: { url: string; body: Record<string, string> }[] = [];
    const client = HttpClient.make((request) =>
      Effect.withFiber((fiber) =>
        Effect.sync(() => {
          expect(fiber.context.mapUnsafe.get(FetchHttpClient.RequestInit.key)).toMatchObject({
            redirect: "error",
            credentials: "omit",
          });
          const body =
            request.body._tag === "Uint8Array"
              ? JSON.parse(new TextDecoder().decode(request.body.body))
              : {};
          posts.push({ url: request.url, body });
          return HttpClientResponse.fromWeb(request, response());
        }),
      ),
    );
    const signIn = yield* OpenRouterSignIn.make.pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.provideService(CloudSpeech.CloudSpeech, {
        configured: Effect.succeed({ openai: false, xai: false }),
        transcribe: () => Effect.die("unexpected audio"),
        models: Effect.succeed([]),
        setKey: (provider, key) =>
          Effect.sync(() => {
            saved(provider, key);
          }),
      }),
    );
    return { signIn, posts, saved };
  });
it.effect(
  "exchanges a one-use code under the same session and never exposes the verifier or key",
  () =>
    Effect.gen(function* () {
      const { signIn, posts, saved } = yield* setup();
      const { authorizationUrl, state, pasteCode } = yield* signIn.start(owner, false);
      const url = new URL(authorizationUrl);
      expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
      expect(url.searchParams.get("key_label")).toBe("Tabs Voice");
      expect(url.searchParams.has("callback_url")).toBe(false);
      expect(url.searchParams.get("state")).toBe(state);
      expect(pasteCode).toBe(true);
      const code = Redacted.make("test-code");
      expect(yield* signIn.status(other, state)).toBe("expired");
      expect((yield* signIn.finish(other, state, code).pipe(Effect.flip)).reason).toBe("expired");
      yield* signIn.cancel(other, state);
      expect(yield* signIn.status(owner, state)).toBe("pending");
      yield* signIn.finish(owner, state, code);
      expect(yield* signIn.status(owner, state)).toBe("signed-in");
      expect((yield* signIn.finish(owner, state, code).pipe(Effect.flip)).reason).toBe("expired");
      expect(yield* signIn.status(owner, state)).toBe("signed-in");
      expect(posts).toHaveLength(1);
      expect(posts[0]!.url).toBe("https://openrouter.ai/api/v1/auth/keys");
      expect(posts[0]!.body).toMatchObject({ code: "test-code", code_challenge_method: "S256" });
      const verifier = posts[0]!.body.code_verifier!;
      expect(authorizationUrl).not.toContain(verifier);
      expect(NodeCrypto.createHash("sha256").update(verifier).digest("base64url")).toBe(
        url.searchParams.get("code_challenge"),
      );
      expect(saved).toHaveBeenCalledExactlyOnceWith("openrouter", Redacted.make("sk-or-fixture"));
    }),
);

it.live(
  "receives one exact loopback response and waits for the original authenticated client",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { signIn, saved, posts } = yield* setup();
        const { authorizationUrl, state, pasteCode } = yield* signIn.start(owner, true);
        expect(pasteCode).toBe(false);
        const callback = new URL(new URL(authorizationUrl).searchParams.get("callback_url")!);
        expect(callback.hostname).toBe("localhost");
        const visit = (query: string) => Effect.promise(() => fetch(callback.href + "?" + query));
        for (const invalid of [
          "state=invalid&code=example",
          "state=" + state + "&code=example&code=other",
          "state=" + state + "&code=example&error=denied",
        ]) {
          const response = yield* visit(invalid);
          expect(response.status).toBe(400);
          expect(yield* Effect.promise(() => response.text())).not.toContain("example");
        }
        expect(
          (yield* signIn.finish(owner, state, Redacted.make("bypass")).pipe(Effect.flip)).reason,
        ).toBe("expired");
        const response = yield* visit("state=" + state + "&code=returned");
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(yield* signIn.status(owner, state)).toBe("received");
        expect(posts).toHaveLength(0);
        expect(saved).not.toHaveBeenCalled();
        yield* signIn.finish(owner, state, null);
        expect(posts[0]!.body.code).toBe("returned");
        expect(saved).toHaveBeenCalledOnce();
      }),
    ),
);

it.effect(
  "expires abandoned, superseded and cancelled attempts and honors a later manual key",
  () =>
    Effect.gen(function* () {
      const { signIn, posts, saved } = yield* setup();
      const old = yield* signIn.start(owner, false);
      const current = yield* signIn.start(owner, false);
      expect(yield* signIn.status(owner, old.state)).toBe("expired");
      yield* signIn.cancel(owner, current.state);
      expect(yield* signIn.status(owner, current.state)).toBe("expired");
      const expired = yield* signIn.start(owner, false);
      yield* TestClock.adjust("10 minutes");
      expect(
        (yield* signIn.finish(owner, expired.state, Redacted.make("test")).pipe(Effect.flip))
          .reason,
      ).toBe("expired");
      const remote = yield* signIn.start(other, false);
      yield* signIn.setKey(Redacted.make("manual"));
      expect(yield* signIn.status(other, remote.state)).toBe("expired");
      expect(posts).toHaveLength(0);
      expect(saved).toHaveBeenCalledExactlyOnceWith("openrouter", Redacted.make("manual"));
    }),
);

for (const [status, reason] of [
  [403, "rejected"],
  [503, "unavailable"],
  [200, "unavailable"],
] as const) {
  it.effect("hides unsuccessful key exchange details for status " + status, () =>
    Effect.gen(function* () {
      const { signIn, saved } = yield* setup(() => new Response("private-data", { status }));
      const { state } = yield* signIn.start(owner, false);
      const failure = yield* signIn
        .finish(owner, state, Redacted.make("example"))
        .pipe(Effect.flip);
      expect(failure.reason).toBe(reason);
      expect(yield* signIn.status(owner, state)).toBe(reason);
      expect(JSON.stringify(failure)).not.toContain("private-data");
      expect(saved).not.toHaveBeenCalled();
    }),
  );
}
