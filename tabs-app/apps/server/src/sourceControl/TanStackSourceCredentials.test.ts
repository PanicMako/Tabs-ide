import { SecretProviderId, SourceControlProviderAuth } from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import { TANSTACK_SOURCE_HOST as host } from "@tabs/shared/sourceControl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";
import { expect, it, vi } from "vitest";

import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as Api from "./TanStackSourceApi.ts";
import * as Provider from "./TanStackSourceSourceControlProvider.ts";

const fakeOutput = (stdout: string, stderr = ""): VcsProcess.VcsProcessOutput => ({
  exitCode: ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr,
  stdoutTruncated: false,
  stderrTruncated: false,
});

const provider = SecretProviderId.make("fixture-vault");
const reference = encodeStoredReference({ provider, reference: "op://dev/source/token" });

function fixture(secret?: string) {
  let activeLogin = "active";
  const run = vi.fn((input: VcsProcess.VcsProcessInput) =>
    Effect.succeed(
      input.args[1] === "status"
        ? fakeOutput(
            [
              `  ✓ Logged in to ${host} account alice (/src/hosts.json)`,
              "    - Active account: true",
              "    - Token: fixture-do-not-expose",
              `  ✓ Logged in to ${host} account bob (/src/hosts.json)`,
              "    - Active account: false",
              "  ✓ Logged in to other.example account foreign (/src/hosts.json)",
              "    - Active account: true",
              `  X Failed to log in to ${host} account stale (/src/hosts.json)`,
            ].join("\n"),
          )
        : fakeOutput(
            input.args.includes("stale") ? "" : `${input.args[5] ?? activeLogin}-cli-token\n`,
          ),
    ),
  );
  const fetch = vi.fn(async (...[input, init]: Parameters<typeof globalThis.fetch>) => {
    expect(String(input)).toBe(`https://${host}/api/v1/user`);
    expect(init?.redirect).toBe("error");
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /u, "") ?? "";
    if (token === "refused-token") return new Response(null, { status: 401 });
    if (token === "empty-204" || token === "empty-205") {
      return new Response(null, { status: Number(token.slice(-3)) });
    }
    if (token === "echo-token") {
      return Response.json({ message: "Cannot use echo-token" }, { status: 403 });
    }
    return Response.json({ username: token.replace(/-cli-token$/u, "") });
  });
  const read = vi.fn(() => Effect.succeed([secret]));
  const layers = Layer.mergeAll(
    Layer.mock(VcsProcess.VcsProcess)({ run }),
    Layer.mock(SecretResolver)({ read, label: () => Effect.succeed("Fixture Vault") }),
    ServerSettings.layerTest(),
    FetchHttpClient.layer.pipe(
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, Object.assign(fetch, { preconnect() {} })),
      ),
    ),
  );
  return {
    run,
    fetch,
    read,
    layers,
    switchActiveLogin: (account: string) => {
      activeLogin = account;
    },
  };
}

it("reads the saved token first, disables all lookups, and never falls back on rejected settings", async () => {
  const { run, fetch, read, layers } = fixture("vault-token");
  await Effect.runPromise(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const api = yield* Api.make;
      const setToken = (token: string | null) =>
        settings.updateSettings({
          sourceControlHosts: { "tanstack-source": { tokens: { [host]: token } } },
        });
      yield* setToken(reference);
      expect(yield* api.request("/user")).toBe('{"username":"vault-token"}');
      expect(read).toHaveBeenCalledOnce();

      yield* setToken("refused-token");
      const refused = yield* Effect.flip(api.request("/user"));
      expect(refused.detail).toContain("refused the token saved in Settings");
      expect(run).not.toHaveBeenCalled();

      yield* settings.updateSettings({
        sourceControlHosts: { "tanstack-source": { hosts: { [host]: { enabled: false } } } },
      });
      expect((yield* Effect.flip(api.request("/user"))).detail).toContain("turned off");
      const discovery = yield* Provider.makeDiscovery.pipe(
        Effect.provideService(Api.TanStackSourceApi, api),
      );
      expect((yield* discovery.probeAuth).accounts).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(run).not.toHaveBeenCalled();

      yield* setToken(null);
      yield* settings.updateSettings({
        sourceControlHosts: {
          "tanstack-source": { hosts: { [host]: { enabled: true, account: "bob" } } },
        },
      });
      expect(yield* api.request("/user")).toBe('{"username":"env-token"}');
      expect(run).not.toHaveBeenCalled();

      for (const status of [204, 205]) {
        yield* setToken(`empty-${status}`);
        expect(yield* api.request("/user")).toBe("");
      }
      yield* setToken("echo-token");
      expect((yield* Effect.flip(api.request("/user"))).detail).toBe("Cannot use [redacted]");
    }).pipe(
      Effect.provideService(HostProcessEnvironment, { SRC_TOKEN: "env-token" }),
      Effect.provide(layers),
    ),
  );
});

it("reports unresolved references without using the environment variable or CLI", async () => {
  const { run, fetch, layers } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({
        sourceControlHosts: { "tanstack-source": { tokens: { [host]: reference } } },
      });
      const api = yield* Api.make;
      expect((yield* Effect.flip(api.request("/user"))).detail).toContain("Fixture Vault");
      expect(run).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    }).pipe(
      Effect.provideService(HostProcessEnvironment, { SRC_TOKEN: "env-token" }),
      Effect.provide(layers),
    ),
  );
});

it("discovers only usable Source logins and keeps the CLI cache scoped to the account pin", async () => {
  const { run, fetch, layers, switchActiveLogin } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const api = yield* Api.make;
      const changeAccount = (account: string | null) =>
        settings.updateSettings({
          sourceControlHosts: { "tanstack-source": { hosts: { [host]: { account } } } },
        });
      yield* changeAccount("bob");
      const discovery = yield* Provider.makeDiscovery.pipe(
        Effect.provideService(Api.TanStackSourceApi, api),
      );
      const detected = yield* discovery.probeAuth;
      const auth = Schema.decodeUnknownSync(SourceControlProviderAuth)(
        Schema.encodeSync(SourceControlProviderAuth)(detected),
      );
      expect(auth.account).toEqual(Option.some("bob"));
      expect(auth.accounts).toEqual([
        { host, account: "alice", active: true },
        { host, account: "bob", active: false },
      ]);
      expect(yield* api.request("/user")).toBe('{"username":"bob"}');

      yield* changeAccount("alice");
      expect(yield* api.request("/user")).toBe('{"username":"alice"}');
      yield* changeAccount("stale");
      expect((yield* Effect.flip(api.request("/user"))).detail).toContain("pinned in Settings");
      expect(fetch).toHaveBeenCalledTimes(3);

      yield* changeAccount(null);
      expect(yield* api.request("/user")).toBe('{"username":"active"}');
      const tokenCalls = run.mock.calls
        .map(([input]) => input)
        .filter((input) => input.args[1] === "token");
      expect(tokenCalls.map(({ args }) => args.slice(4))).toEqual([
        ["--user", "bob"],
        ["--user", "alice"],
        ["--user", "stale"],
        [],
      ]);
      expect(run.mock.calls.every(([input]) => input.env?.SRC_TOKEN === "")).toBe(true);

      switchActiveLogin("bob");
      expect(yield* api.request("/user")).toBe('{"username":"active"}');
      expect((yield* discovery.probeAuth).account).toEqual(Option.some("bob"));
    }).pipe(
      Effect.provideService(HostProcessEnvironment, {
        SRC_HOST: "other.example",
        SRC_TOKEN: "foreign-token",
      }),
      Effect.provide(layers),
    ),
  );
});
