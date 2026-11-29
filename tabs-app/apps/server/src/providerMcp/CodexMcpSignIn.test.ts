import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { codexMcpCallback, makeCodexMcpSignIn } from "./CodexMcpSignIn.ts";

const redirect = "http://127.0.0.1:50091/callback/replay";
const page = new URL("https://mcp.example.test/authorize");
page.searchParams.set("redirect_uri", redirect);
page.searchParams.set("state", "fixture-state");
const callback = `${redirect}?code=fixture-code&state=fixture-state`;

it("restricts the Codex callback to the exact loopback redirect with matching state", () => {
  assert.equal(codexMcpCallback(callback.slice(7), redirect, "fixture-state").toString(), callback);
  for (const changed of [
    callback.replace("127.0.0.1", "example.test"),
    callback.replace(":50091", ":50092"),
    callback.replace("/replay", "/other"),
    callback.replace("fixture-state", "earlier-state"),
    `${callback}&state=fixture-state`,
    `${callback}#fragment`,
    callback.replace("127.0.0.1", "user@127.0.0.1"),
  ])
    assert.throws(() => codexMcpCallback(changed, redirect, "fixture-state"));
  assert.throws(() =>
    codexMcpCallback(
      callback.replace("127.0.0.1", "example.test"),
      redirect.replace("127.0.0.1", "example.test"),
      "fixture-state",
    ),
  );
});

it.effect("accepts a browser completion emitted while Codex opens the authorization page", () =>
  Effect.gen(function* () {
    const flow = yield* makeCodexMcpSignIn;
    const identity = { server: "calendar", nativeThreadId: "provider-thread" };
    const result = yield* flow.start({
      ...identity,
      connected: Effect.succeed(false),
      login: flow
        .notify(identity.server, true, identity.nativeThreadId)
        .pipe(Effect.as(page.toString())),
    });
    assert.equal(result.authorizationUrl, page.toString());
    yield* flow.complete({ ...identity, callbackUrl: "" });
  }),
);

it.effect("forwards a validated callback once to the provider and waits for its result", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const flow = yield* makeCodexMcpSignIn;
      const identity = { server: "calendar", nativeThreadId: "provider-thread" };
      const fetch = vi.fn(async (_url: URL, _options: RequestInit) => {
        await Effect.runPromise(flow.notify(identity.server, true, identity.nativeThreadId));
        return new Response(null, { status: 204 });
      });
      yield* Effect.acquireRelease(
        Effect.sync(() => vi.stubGlobal("fetch", fetch)),
        () => Effect.sync(() => vi.unstubAllGlobals()),
      );

      const start = {
        ...identity,
        connected: Effect.succeed(false),
        login: Effect.succeed(page.toString()),
      };
      yield* flow.start(start);
      const blocked = yield* Effect.result(
        flow.start({ ...start, nativeThreadId: "another-thread" }),
      );
      assert.equal(blocked._tag, "Failure");
      const safeFailure = yield* Effect.result(
        flow.complete({
          ...identity,
          callbackUrl: callback.replace("fixture-state", "other-state"),
        }),
      );
      assert.equal(safeFailure._tag, "Failure");
      assert.equal(fetch.mock.calls.length, 0);

      yield* flow.complete({ ...identity, callbackUrl: callback });
      assert.equal(fetch.mock.calls.length, 1);
      assert.equal(String(fetch.mock.calls[0]?.[0]), callback);
      assert.equal(fetch.mock.calls[0]?.[1]?.redirect, "manual");
    }),
  ),
);
