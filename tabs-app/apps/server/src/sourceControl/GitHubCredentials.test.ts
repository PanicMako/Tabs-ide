import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  SecretProviderId,
  SettingsSecretUnresolvedError,
  type SecretReference,
  type ServerSettings,
} from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { encodeStoredReference } from "@tabs/shared/secretProviders/storedReference";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { ChildProcessSpawner } from "effect/unstable/process";
import { expect, vi } from "vitest";

import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";

const makeSecretRef = (
  provider = "op",
  reference = "op://vault/github/token",
): SecretReference => ({
  provider: SecretProviderId.make(provider),
  reference,
});

function settingsLayer(ref: Ref.Ref<GitHubCredentials.GitHubSourceControlSettings>) {
  return Layer.succeed(ServerSettingsService.ServerSettingsService, {
    getSettings: Ref.get(ref).pipe(
      Effect.map(
        (github) =>
          ({
            ...DEFAULT_SERVER_SETTINGS,
            sourceControlHosts: {
              ...DEFAULT_SERVER_SETTINGS.sourceControlHosts,
              github,
            },
          }) as ServerSettings,
      ),
    ),
  } as unknown as ServerSettingsService.ServerSettingsService["Service"]);
}

it.effect("uses non-mutating gh --user account pin and respects env precedence", () =>
  Effect.gen(function* () {
    const calls: Array<{ args: ReadonlyArray<string>; env: NodeJS.ProcessEnv | undefined }> = [];
    const settingsRef = yield* Ref.make<GitHubCredentials.GitHubSourceControlSettings>({
      hosts: { "github.com": { account: "work-user" } },
      tokens: {},
    });

    const mockVcs = Layer.succeed(VcsProcess.VcsProcess, {
      run: (input) =>
        Effect.sync(() => {
          calls.push({ args: input.args, env: input.env });
          return {
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: input.args.includes("work-user") ? "gho_pinned\n" : "gho_active\n",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        }),
    });

    const layer = GitHubCredentials.layer.pipe(
      Layer.provide(Layer.mergeAll(mockVcs, settingsLayer(settingsRef))),
    );

    const cred = yield* GitHubCredentials.GitHubCredentials.pipe(
      Effect.flatMap((service) => service.get("github.com")),
      Effect.provide(layer),
      Effect.provideService(HostProcessEnvironment, {}),
    );
    assert.strictEqual(Redacted.value(cred.token), "gho_pinned");
    assert.strictEqual(cred.source, "gh");
    expect(calls[0]?.args).toEqual([
      "auth",
      "token",
      "--hostname",
      "github.com",
      "--user",
      "work-user",
    ]);
    expect(calls[0]?.env?.GH_PROMPT_DISABLED).toBe("1");
    expect(calls[0]?.env?.GH_TOKEN).toBe("");
    expect(calls[0]?.env?.GH_ENTERPRISE_TOKEN).toBe("");

    // Env token outranks pinned gh account for github.com
    const envCred = yield* GitHubCredentials.GitHubCredentials.pipe(
      Effect.flatMap((service) => service.get("github.com")),
      Effect.provide(layer),
      Effect.provideService(HostProcessEnvironment, { GH_TOKEN: "ghp_env_wins" }),
    );
    assert.strictEqual(Redacted.value(envCred.token), "ghp_env_wins");
    assert.strictEqual(envCred.source, "env");
  }),
);

it.effect("falls back to active gh login when pinned account is not signed in", () =>
  Effect.gen(function* () {
    const calls: Array<ReadonlyArray<string>> = [];
    const settingsRef = yield* Ref.make<GitHubCredentials.GitHubSourceControlSettings>({
      hosts: { "github.com": { account: "stale-user" } },
      tokens: {},
    });
    const mockVcs = Layer.succeed(VcsProcess.VcsProcess, {
      run: (input) =>
        Effect.sync(() => {
          calls.push(input.args);
          if (input.args.includes("stale-user")) {
            return {
              exitCode: ChildProcessSpawner.ExitCode(1),
              stdout: "",
              stderr: "no oauth token found for stale-user",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }
          return {
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: "gho_active_fallback\n",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        }),
    });

    const layer = GitHubCredentials.layer.pipe(
      Layer.provide(Layer.mergeAll(mockVcs, settingsLayer(settingsRef))),
    );
    const cred = yield* GitHubCredentials.GitHubCredentials.pipe(
      Effect.flatMap((service) => service.get("github.com")),
      Effect.provide(layer),
      Effect.provideService(HostProcessEnvironment, {}),
    );
    assert.strictEqual(Redacted.value(cred.token), "gho_active_fallback");
    expect(calls).toEqual([
      ["auth", "token", "--hostname", "github.com", "--user", "stale-user"],
      ["auth", "token", "--hostname", "github.com"],
    ]);
  }),
);

it.effect(
  "reacts immediately to disabling a host and saving literal or secret-reference tokens",
  () =>
    Effect.gen(function* () {
      const spawnSpy = vi.fn();
      const settingsRef = yield* Ref.make<GitHubCredentials.GitHubSourceControlSettings>({
        hosts: { "github.com": { enabled: false } },
        tokens: { "github.com": "ghp_should_not_be_used" },
      });
      const mockVcs = Layer.succeed(VcsProcess.VcsProcess, {
        run: (input) =>
          Effect.sync(() => {
            spawnSpy(input.args);
            return {
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: "gho_cli",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      });
      const secretRef = makeSecretRef();
      let secretValue: string | undefined = "ghp_from_1password";
      const mockSecrets = Layer.succeed(SecretResolver, {
        read: (refs) => Effect.succeed(refs.map(() => secretValue)),
        invalidate: () => Effect.void,
        label: () => Effect.succeed("1Password"),
      });

      const layer = GitHubCredentials.layer.pipe(
        Layer.provide(Layer.mergeAll(mockVcs, settingsLayer(settingsRef), mockSecrets)),
      );

      yield* Effect.gen(function* () {
        const creds = yield* GitHubCredentials.GitHubCredentials;
        // Disabled overrides saved token and never invokes CLI
        const disabledExit = yield* Effect.flip(creds.get("github.com"));
        assert.strictEqual(disabledExit._tag, "GitHubHostDisabledError");
        expect(spawnSpy).not.toHaveBeenCalled();

        // Enable host -> saved literal wins over env and gh
        yield* Ref.set(settingsRef, {
          hosts: {},
          tokens: { "github.com": "ghp_saved_literal" },
        });
        const literalCred = yield* creds.get("github.com");
        assert.strictEqual(literalCred.source, "settings");
        assert.strictEqual(Redacted.value(literalCred.token), "ghp_saved_literal");
        expect(spawnSpy).not.toHaveBeenCalled();

        // Switch to encoded secret reference -> resolves via SecretResolver
        yield* Ref.set(settingsRef, {
          hosts: {},
          tokens: { "github.com": encodeStoredReference(secretRef) },
        });
        const secretCred = yield* creds.get("github.com");
        assert.strictEqual(secretCred.source, "settings");
        assert.strictEqual(Redacted.value(secretCred.token), "ghp_from_1password");

        // Unresolved secret fails loudly instead of falling back to env or gh
        secretValue = undefined;
        const unresolved = yield* Effect.flip(creds.get("github.com"));
        expect(unresolved).toBeInstanceOf(SettingsSecretUnresolvedError);
        expect(spawnSpy).not.toHaveBeenCalled();
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(HostProcessEnvironment, { GH_TOKEN: "ghp_ambient" }),
      );
    }),
);

it.effect("scopes GH_ENTERPRISE_TOKEN to matching GH_HOST and rejects malformed hosts", () =>
  Effect.gen(function* () {
    assert.strictEqual(GitHubCredentials.isGitHubHost("ghe.example.com"), true);
    assert.strictEqual(GitHubCredentials.isGitHubHost("evil.com#.ghe.com"), false);
    assert.strictEqual(
      GitHubCredentials.environmentGitHubToken("ghe.example.com", {
        GH_TOKEN: "dotcom_only",
        GH_ENTERPRISE_TOKEN: "ent_token",
        GH_HOST: "other.example.com",
      }),
      undefined,
    );
    expect(
      GitHubCredentials.environmentGitHubToken("ghe.example.com", {
        GH_TOKEN: "dotcom_only",
        GH_ENTERPRISE_TOKEN: "ent_token",
        GH_HOST: "ghe.example.com",
      }),
    ).toEqual({ source: "env", token: "ent_token" });
    expect(
      GitHubCredentials.environmentGitHubToken("acme.ghe.com", {
        GH_TOKEN: "ghe_cloud_token",
      }),
    ).toEqual({ source: "env", token: "ghe_cloud_token" });
  }),
);
