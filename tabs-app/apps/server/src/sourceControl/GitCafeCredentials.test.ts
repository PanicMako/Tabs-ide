import { assert, it } from "@effect/vitest";
import { SettingsSecretUnresolvedError, type GitCafeSettings } from "@tabs/contracts";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ExitCode } from "effect/unstable/process/ChildProcessSpawner";
import { afterEach, vi } from "vitest";

import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitCafeCredentials from "./GitCafeCredentials.ts";

const layer = (
  gitcafe: Partial<GitCafeSettings>,
  process = Layer.mock(VcsProcess.VcsProcess)({}),
) =>
  GitCafeCredentials.layer.pipe(
    Layer.provide(process),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest({ gitcafe })),
  );

const reference = encodeStoredReference({ provider: "op" as never, reference: "op://v/i/f" });
const resolver = (value: string | undefined) =>
  Layer.succeed(
    SecretResolver,
    SecretResolver.of({
      read: (references) => Effect.succeed(references.map(() => value)),
      invalidate: () => Effect.void,
      label: () => Effect.succeed("Test vault"),
    }),
  );

afterEach(() => vi.unstubAllEnvs());

it.effect("uses each host's own saved token before the environment", () => {
  vi.stubEnv("CAFE_TOKEN", "env-token");
  vi.stubEnv("CAFE_HOST", "https://staging.git.cafe/api");
  return Effect.gen(function* () {
    const credentials = yield* GitCafeCredentials.GitCafeCredentials;
    for (const [host, token] of [
      ["git.cafe", "production-token"],
      [" STAGING.git.cafe ", "staging-token"],
    ] as const) {
      const credential = yield* credentials.get(host);
      assert.strictEqual(credential.source, "settings");
      assert.strictEqual(Redacted.value(credential.token), token);
    }
  }).pipe(Effect.provide(layer({ token: "production-token", stagingToken: "staging-token" })));
});

it.effect("falls back to the matching host's environment token when its slot is empty", () => {
  vi.stubEnv("CAFE_TOKEN", "env-token");
  vi.stubEnv("CAFE_HOST", "staging.git.cafe");
  return Effect.gen(function* () {
    const credentials = yield* GitCafeCredentials.GitCafeCredentials;
    const credential = yield* credentials.get("staging.git.cafe");
    assert.strictEqual(credential.source, "env");
    assert.strictEqual(Redacted.value(credential.token), "env-token");
    const failure = yield* Effect.flip(credentials.get("other.example"));
    assert.instanceOf(failure, GitCafeCredentials.GitCafeNotSignedInError);
  }).pipe(Effect.provide(layer({ token: "production-token" })));
});

it.effect("reads a token saved as a secret reference from its provider", () =>
  Effect.gen(function* () {
    const credential = yield* (yield* GitCafeCredentials.GitCafeCredentials).get(
      "staging.git.cafe",
    );
    assert.strictEqual(credential.source, "settings");
    assert.strictEqual(Redacted.value(credential.token), "from-provider");
  }).pipe(
    Effect.provide(
      layer({ stagingToken: reference }).pipe(Layer.provide(resolver("from-provider"))),
    ),
  ),
);

it.effect("reports an unreadable reference without falling back to another credential", () => {
  vi.stubEnv("CAFE_TOKEN", "env-token");
  vi.stubEnv("CAFE_HOST", "staging.git.cafe");
  return Effect.gen(function* () {
    const credentials = yield* GitCafeCredentials.GitCafeCredentials;
    const failure = yield* Effect.flip(credentials.get("staging.git.cafe"));
    assert.instanceOf(failure, SettingsSecretUnresolvedError);
    assert.include(failure.message, "Test vault");
    assert.notInclude(failure.message, "op://");
  }).pipe(
    Effect.provide(layer({ stagingToken: reference }).pipe(Layer.provide(resolver(undefined)))),
  );
});

it.effect("does not expose an environment token for another host to the CLI fallback", () => {
  vi.stubEnv("CAFE_TOKEN", "production-env-token");
  vi.stubEnv("CAFE_HOST", "git.cafe");
  const process = Layer.mock(VcsProcess.VcsProcess)({
    run: (input) => {
      assert.deepEqual(input.args, [
        "auth",
        "http",
        "credential",
        "--host",
        "https://staging.git.cafe/api",
        "get",
      ]);
      assert.strictEqual(input.env?.CAFE_TOKEN, "");
      return Effect.succeed({
        exitCode: ExitCode(0),
        stdout: "password=staging-cli-token",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    },
  });
  return Effect.gen(function* () {
    const credentials = yield* GitCafeCredentials.GitCafeCredentials;
    const credential = yield* credentials.get("staging.git.cafe");
    assert.strictEqual(credential.source, "cafe");
    assert.strictEqual(Redacted.value(credential.token), "staging-cli-token");
  }).pipe(Effect.provide(layer({}, process)));
});
