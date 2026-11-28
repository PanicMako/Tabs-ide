import { SettingsSecretUnresolvedError, type VcsError } from "@tabs/contracts";
import { HostProcessEnvironment, HostProcessWorkingDirectory } from "@tabs/shared/hostProcess";
import { parseStoredReference } from "@tabs/shared/secretProviders/storedReference";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { SecretResolver } from "../secrets/SecretResolverCore.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import {
  DEFAULT_GITHUB_HOST,
  environmentGitHubToken,
  fingerprintGitHubToken,
  hasExplicitGitHubHostSetting,
  isGitHubHost,
  isGitHubHostEnabled,
  normalizeGitHubHost,
  pinnedGitHubAccount,
  rawSavedGitHubToken,
  type GitHubHostSettings,
  type GitHubSourceControlSettings,
} from "./gitHubHostSettings.ts";

export {
  DEFAULT_GITHUB_HOST,
  environmentGitHubToken,
  fingerprintGitHubToken,
  hasExplicitGitHubHostSetting,
  isGitHubHost,
  isGitHubHostEnabled,
  normalizeGitHubHost,
  pinnedGitHubAccount,
  rawSavedGitHubToken,
  type GitHubHostSettings,
  type GitHubSourceControlSettings,
};

export type GitHubCredentialSource = "settings" | "env" | "gh";

export interface GitHubCredential {
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly source: GitHubCredentialSource;
  readonly credentialFingerprint: string;
}

export class GitHubCliMissingError extends Schema.TaggedError<GitHubCliMissingError>()(
  "GitHubCliMissingError",
  {
    command: Schema.Literal("gh"),
    cwd: Schema.String,
  },
) {
  override get message(): string {
    return "GitHub CLI (`gh`) is required but not available on PATH.";
  }
}

export class GitHubNotSignedInError extends Schema.TaggedError<GitHubNotSignedInError>()(
  "GitHubNotSignedInError",
  {
    command: Schema.Literal("gh"),
    cwd: Schema.String,
    host: Schema.String,
  },
) {
  override get message(): string {
    return `GitHub CLI is not authenticated for ${this.host}.`;
  }
}

export class GitHubHostDisabledError extends Schema.TaggedError<GitHubHostDisabledError>()(
  "GitHubHostDisabledError",
  {
    host: Schema.String,
  },
) {
  override get message(): string {
    return `GitHub integration is disabled for ${this.host} in Settings.`;
  }
}

export class GitHubCliFailedError extends Schema.TaggedError<GitHubCliFailedError>()(
  "GitHubCliFailedError",
  {
    command: Schema.Literal("gh"),
    cwd: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class GitHubCliTimeoutError extends Schema.TaggedError<GitHubCliTimeoutError>()(
  "GitHubCliTimeoutError",
  {
    command: Schema.Literal("gh"),
    cwd: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type GitHubCredentialError =
  | GitHubCliMissingError
  | GitHubNotSignedInError
  | GitHubHostDisabledError
  | GitHubCliFailedError
  | GitHubCliTimeoutError;

const GH_TOKEN_TIMEOUT_MS = 5_000;
const POSITIVE_TTL = Duration.minutes(5);
const NEGATIVE_TTL = Duration.seconds(10);

/** DNS hostname check (`host.domain`) matching gh's `--hostname`; blocks crafted host prefixes. */
const NOT_SIGNED_IN_PATTERN =
  /not logged in|no oauth token|failed to log in|no account|account .* not found|auth login|token not found/i;

function isNotSignedInDetail(detail: string): boolean {
  return NOT_SIGNED_IN_PATTERN.test(detail);
}

function classifyTokenStderr(
  host: string,
  cwd: string,
  stderr: string,
  failureKind?: string,
): GitHubCliMissingError | GitHubNotSignedInError | GitHubCliFailedError {
  if (failureKind === "authentication" || isNotSignedInDetail(stderr)) {
    return new GitHubNotSignedInError({ command: "gh", cwd, host });
  }
  const trimmed = stderr.trim();
  return new GitHubCliFailedError({
    command: "gh",
    cwd,
    detail: trimmed.length > 0 ? trimmed : `gh auth token failed for ${host}.`,
  });
}

function fromVcsTokenError(host: string, cwd: string, error: VcsError): GitHubCredentialError {
  if (
    error._tag === "VcsProcessSpawnError" &&
    ((error.cause instanceof PlatformError.PlatformError &&
      error.cause.reason._tag === "NotFound") ||
      (error.cause !== null &&
        typeof error.cause === "object" &&
        "code" in error.cause &&
        error.cause.code === "ENOENT"))
  ) {
    return new GitHubCliMissingError({ command: "gh", cwd });
  }
  if (error._tag === "VcsProcessTimeoutError") {
    return new GitHubCliTimeoutError({
      command: "gh",
      cwd,
      detail: `gh auth token timed out after ${error.timeoutMs}ms.`,
    });
  }
  if (error._tag === "VcsProcessExitError") {
    return classifyTokenStderr(host, cwd, error.detail, error.failureKind);
  }
  return new GitHubCliFailedError({
    command: "gh",
    cwd,
    detail: "gh auth token failed.",
  });
}

function runGhAuthToken(input: {
  readonly process: VcsProcess.VcsProcess["Service"];
  readonly cwd: string;
  readonly host: string;
  readonly account?: string;
}): Effect.Effect<GitHubCredential, GitHubCredentialError> {
  const args = [
    "auth",
    "token",
    "--hostname",
    input.host,
    ...(input.account ? ["--user", input.account] : []),
  ];
  return input.process
    .run({
      operation: "GitHubCredentials.authToken",
      command: "gh",
      args,
      cwd: input.cwd,
      timeoutMs: GH_TOKEN_TIMEOUT_MS,
      allowNonZeroExit: true,
      // Scrub ambient token variables so `gh` reads the keyring/hosts entry for `input.host`
      // (and `input.account`) rather than leaking an unrelated host's env token.
      env: {
        GH_DEBUG: "",
        GH_PROMPT_DISABLED: "1",
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        GH_ENTERPRISE_TOKEN: "",
        GITHUB_ENTERPRISE_TOKEN: "",
      },
    })
    .pipe(
      Effect.mapError((error) => fromVcsTokenError(input.host, input.cwd, error)),
      Effect.flatMap((result) => {
        if (result.exitCode !== 0) {
          return Effect.fail(classifyTokenStderr(input.host, input.cwd, result.stderr));
        }
        const token = result.stdout.trim();
        if (token.length === 0 || /\s/.test(token)) {
          return Effect.fail(
            new GitHubNotSignedInError({ command: "gh", cwd: input.cwd, host: input.host }),
          );
        }
        return Effect.succeed({
          host: input.host,
          token: Redacted.make(token),
          source: "gh" as const,
          credentialFingerprint: fingerprintGitHubToken(token),
        });
      }),
    );
}

/**
 * Resolve a host token from `gh` using non-mutating `--user <account>` when pinned,
 * falling back cleanly to the host's active login only when the pinned account is signed out.
 */
export function resolveGhCliToken(input: {
  readonly process: VcsProcess.VcsProcess["Service"];
  readonly cwd: string;
  readonly host: string;
  readonly account?: string;
}): Effect.Effect<GitHubCredential, GitHubCredentialError> {
  const normalized = normalizeGitHubHost(input.host);
  if (!isGitHubHost(normalized)) {
    return Effect.fail(
      new GitHubNotSignedInError({ command: "gh", cwd: input.cwd, host: normalized }),
    );
  }
  const primary = runGhAuthToken({
    process: input.process,
    cwd: input.cwd,
    host: normalized,
    ...(input.account === undefined ? {} : { account: input.account }),
  });
  return input.account === undefined
    ? primary
    : primary.pipe(
        Effect.catchTag("GitHubNotSignedInError", () =>
          runGhAuthToken({
            process: input.process,
            cwd: input.cwd,
            host: normalized,
          }),
        ),
      );
}

export class GitHubCredentials extends Context.Service<
  GitHubCredentials,
  {
    readonly get: (
      host: string,
    ) => Effect.Effect<GitHubCredential, GitHubCredentialError | SettingsSecretUnresolvedError>;
    readonly saved: (
      host: string,
    ) => Effect.Effect<
      GitHubCredential | null,
      GitHubHostDisabledError | SettingsSecretUnresolvedError
    >;
    readonly settings: () => Effect.Effect<GitHubSourceControlSettings>;
    readonly fingerprint: (host: string) => Effect.Effect<string | null>;
    readonly invalidate: (host?: string) => Effect.Effect<void>;
  }
>()("t3/sourceControl/GitHubCredentials") {}

const cacheKeyFor = (host: string, account: string | undefined) => `${host}\0${account ?? ""}`;

export const make = Effect.gen(function* () {
  const process = yield* VcsProcess.VcsProcess;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const secretResolver = yield* Effect.serviceOption(SecretResolver);

  const readSettings: Effect.Effect<GitHubSourceControlSettings> = Effect.gen(function* () {
    if (Option.isNone(serverSettings)) return {};
    const current = yield* serverSettings.value.getSettings.pipe(Effect.orDie);
    const sourceControlHosts = (
      current as { readonly sourceControlHosts?: { readonly github?: GitHubSourceControlSettings } }
    ).sourceControlHosts;
    return sourceControlHosts?.github ?? {};
  });

  const resolveSavedToken = Effect.fn("GitHubCredentials.resolveSavedToken")(function* (
    raw: string | undefined,
  ): Effect.fn.Return<string | null, SettingsSecretUnresolvedError> {
    if (raw === undefined) return null;
    const reference = parseStoredReference(raw);
    if (reference === null) {
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Option.isNone(secretResolver)) {
      return yield* new SettingsSecretUnresolvedError({ provider: reference.provider });
    }
    const resolved = (yield* requireSettingsSecret(secretResolver.value, reference)).trim();
    if (resolved.length === 0) {
      return yield* new SettingsSecretUnresolvedError({
        provider: yield* secretResolver.value.label(reference.provider),
      });
    }
    return resolved;
  });

  const cache = yield* Cache.makeWith<string, GitHubCredential, GitHubCredentialError>(
    (key: string) => {
      const separator = key.indexOf("\0");
      const host = separator === -1 ? key : key.slice(0, separator);
      const account =
        separator === -1 || separator === key.length - 1 ? undefined : key.slice(separator + 1);
      return Effect.gen(function* () {
        const cwd = yield* HostProcessWorkingDirectory;
        return yield* resolveGhCliToken({
          process,
          cwd,
          host,
          ...(account === undefined ? {} : { account }),
        });
      });
    },
    {
      capacity: 64,
      timeToLive: (exit: Exit.Exit<GitHubCredential, GitHubCredentialError>) =>
        Exit.isSuccess(exit)
          ? POSITIVE_TTL
          : Exit.hasFails(exit) &&
              exit.cause.reasons.some(
                (reason) =>
                  reason._tag === "Fail" && reason.error._tag === "GitHubNotSignedInError",
              )
            ? NEGATIVE_TTL
            : Duration.zero,
    },
  );

  const assertHostEnabled = (
    settings: GitHubSourceControlSettings,
    normalizedHost: string,
  ): Effect.Effect<void, GitHubHostDisabledError> =>
    isGitHubHostEnabled(settings, normalizedHost)
      ? Effect.void
      : Effect.fail(new GitHubHostDisabledError({ host: normalizedHost }));

  const saved: GitHubCredentials["Service"]["saved"] = Effect.fn("GitHubCredentials.saved")(
    function* (
      host: string,
    ): Effect.fn.Return<
      GitHubCredential | null,
      GitHubHostDisabledError | SettingsSecretUnresolvedError
    > {
      const normalized = normalizeGitHubHost(host);
      const settings = yield* readSettings;
      yield* assertHostEnabled(settings, normalized);
      if (!isGitHubHost(normalized)) return null;
      const token = yield* resolveSavedToken(rawSavedGitHubToken(settings, normalized));
      if (token === null) return null;
      return {
        host: normalized,
        token: Redacted.make(token),
        source: "settings",
        credentialFingerprint: fingerprintGitHubToken(token),
      };
    },
  );

  const get: GitHubCredentials["Service"]["get"] = Effect.fn("GitHubCredentials.get")(function* (
    host: string,
  ): Effect.fn.Return<GitHubCredential, GitHubCredentialError | SettingsSecretUnresolvedError> {
    const normalized = normalizeGitHubHost(host);
    const settings = yield* readSettings;
    // Disabled check always runs before any saved secret, env var, or `gh` subprocess.
    yield* assertHostEnabled(settings, normalized);
    if (!isGitHubHost(normalized)) {
      const cwd = yield* HostProcessWorkingDirectory;
      return yield* new GitHubNotSignedInError({ command: "gh", cwd, host: normalized });
    }
    const savedToken = yield* resolveSavedToken(rawSavedGitHubToken(settings, normalized));
    if (savedToken !== null) {
      return {
        host: normalized,
        token: Redacted.make(savedToken),
        source: "settings",
        credentialFingerprint: fingerprintGitHubToken(savedToken),
      };
    }
    const env = yield* HostProcessEnvironment;
    const envToken = environmentGitHubToken(normalized, env);
    if (envToken !== undefined) {
      return {
        host: normalized,
        token: Redacted.make(envToken.token),
        source: "env",
        credentialFingerprint: fingerprintGitHubToken(envToken.token),
      };
    }
    const account = pinnedGitHubAccount(settings, normalized);
    return yield* Cache.get(cache, cacheKeyFor(normalized, account));
  });

  const fingerprint: GitHubCredentials["Service"]["fingerprint"] = Effect.fn(
    "GitHubCredentials.fingerprint",
  )(function* (host: string): Effect.fn.Return<string | null> {
    return yield* get(host).pipe(
      Effect.map((credential) => credential.credentialFingerprint),
      Effect.catch(() => Effect.succeed(null)),
    );
  });

  const invalidate: GitHubCredentials["Service"]["invalidate"] = Effect.fn(
    "GitHubCredentials.invalidate",
  )(function* (host?: string): Effect.fn.Return<void> {
    if (host === undefined) {
      yield* Cache.invalidateAll(cache);
      return;
    }
    const normalized = normalizeGitHubHost(host);
    const keys = yield* Cache.keys(cache);
    yield* Effect.forEach(
      Array.from(keys).filter((key) => key === normalized || key.startsWith(`${normalized}\0`)),
      (key) => Cache.invalidate(cache, key),
      { discard: true },
    );
  });

  return GitHubCredentials.of({
    get,
    saved,
    settings: () => readSettings,
    fingerprint,
    invalidate,
  });
});

export const layer = Layer.effect(GitHubCredentials, make);
