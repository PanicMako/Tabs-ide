import { EnvironmentId, OpenRouterSignInError } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  PrimaryConnectionTarget,
  SshConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import { finishOpenRouterSignIn, startOpenRouterSignIn } from "./environment.ts";

const base = {
  environmentId: EnvironmentId.make("studio"),
  label: "Studio",
  httpBaseUrl: "http://localhost:4321",
  wsBaseUrl: "ws://localhost:4321",
};
const prepared: PreparedConnection = {
  ...base,
  socketUrl: base.wsBaseUrl,
  httpAuthorization: { _tag: "Bearer", token: "fixture" },
  target: new PrimaryConnectionTarget(base),
};
const state = "s".repeat(43);
const query = new URLSearchParams({
  key_label: "Tabs Voice",
  state,
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
});
const url = "https://openrouter.ai/auth?" + query;
const callback = "http://localhost:4312/api/voice/cloud/openrouter/callback";
afterEach(() => vi.unstubAllGlobals());

it("uses a loopback callback only on the local desktop, even when SSH forwards localhost", async () => {
  const seen: boolean[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      expect(req.redirect).toBe("error");
      expect(req.credentials).toBe("omit");
      expect(req.headers.get("authorization")).toBe("Bearer fixture");
      const { loopback } = (await req.json()) as { loopback: boolean };
      seen.push(loopback);
      return Response.json({
        state,
        pasteCode: !loopback,
        authorizationUrl: loopback ? url + "&callback_url=" + encodeURIComponent(callback) : url,
      });
    }),
  );
  await Effect.runPromise(startOpenRouterSignIn(prepared, true));
  await Effect.runPromise(startOpenRouterSignIn(prepared, false));
  await Effect.runPromise(
    startOpenRouterSignIn(
      { ...prepared, target: new SshConnectionTarget({ ...base, connectionId: "ssh:test" }) },
      true,
    ),
  );
  expect(seen).toEqual([true, false, false]);
});

it.each([
  url.replace("openrouter.ai", "wrong.test"),
  url + "&callback_url=https://other.test",
  url + "&state=" + state,
  url.replace(state, "other"),
  "file:///tmp/login",
])(
  "refuses an unexpected authorization destination or duplicate parameters",
  async (authorizationUrl) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ state, pasteCode: true, authorizationUrl })),
    );
    const error = await Effect.runPromise(startOpenRouterSignIn(prepared, false).pipe(Effect.flip));
    expect(error).toBeInstanceOf(OpenRouterSignInError);
  },
);

it("reports a refused code without including the internal endpoint URL", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ _tag: "OpenRouterSignInError", reason: "rejected" }, { status: 422 }),
    ),
  );
  const error = await Effect.runPromise(
    finishOpenRouterSignIn(prepared, state, "fixture").pipe(Effect.flip),
  );
  expect(error).toBeInstanceOf(OpenRouterSignInError);
  expect(error.message).toContain("declined");
  expect(error.message).not.toContain("localhost");
});
