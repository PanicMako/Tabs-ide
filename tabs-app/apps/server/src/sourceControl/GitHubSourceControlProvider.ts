import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { SourceControlProviderError, type ChangeRequest } from "@tabs/contracts";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitHubCli from "./GitHubCli.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import { effectiveGitHubAccount, parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";
import * as SourceControlProvider from "./SourceControlProvider.ts";
import {
  combinedAuthOutput,
  firstSafeAuthLine,
  providerAuth,
  type SourceControlAuthProbeInput,
  type SourceControlCliDiscoverySpec,
  type SourceControlManagedCliDiscoverySpec,
} from "./SourceControlProviderDiscovery.ts";

const decodeLinkSubject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ title: Schema.String, body: Schema.NullOr(Schema.String) }),
  ),
);

function toChangeRequest(summary: GitHubCli.GitHubPullRequestSummary): ChangeRequest {
  return {
    provider: "github",
    number: summary.number,
    title: summary.title,
    url: summary.url,
    baseRefName: summary.baseRefName,
    headRefName: summary.headRefName,
    state: summary.state ?? "open",
    ...(summary.isDraft === true ? { isDraft: true } : {}),
    closedAt: summary.closedAt ?? null,
    mergedAt: summary.mergedAt ?? null,
    updatedAt:
      summary.updatedAt === undefined
        ? Option.none()
        : Option.some(DateTime.makeUnsafe(summary.updatedAt)),
    ...(summary.isCrossRepository !== undefined
      ? { isCrossRepository: summary.isCrossRepository }
      : {}),
    ...(summary.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: summary.headRepositoryNameWithOwner }
      : {}),
    ...(summary.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: summary.headRepositoryOwnerLogin }
      : {}),
    ...(summary.reviewDecision ? { reviewDecision: summary.reviewDecision } : {}),
    ...(summary.checksState ? { checksState: summary.checksState } : {}),
    ...(summary.mergeability ? { mergeability: summary.mergeability } : {}),
  };
}

const GITHUB_INSTALL_HINT =
  "Install the GitHub command-line tool (`gh`) via https://cli.github.com/ or your package manager (for example `brew install gh`).";

const DISABLED_GITHUB_DETAIL = `GitHub integration is disabled for ${GitHubCredentials.DEFAULT_GITHUB_HOST} in Settings.`;

export function parseGitHubAuth(
  input: SourceControlAuthProbeInput,
  settings?: GitHubCredentials.GitHubSourceControlSettings,
) {
  if (!GitHubCredentials.isGitHubHostEnabled(settings, GitHubCredentials.DEFAULT_GITHUB_HOST)) {
    return providerAuth({
      status: "unauthenticated",
      host: GitHubCredentials.DEFAULT_GITHUB_HOST,
      detail: DISABLED_GITHUB_DETAIL,
    });
  }
  const output = combinedAuthOutput(input);
  const authStatus = parseGitHubAuthStatus(input.stdout);
  const authenticatedAccount = effectiveGitHubAccount(
    GitHubCredentials.DEFAULT_GITHUB_HOST,
    authStatus.accounts,
    settings,
  );
  const host = authenticatedAccount?.host;

  if (authenticatedAccount) {
    return providerAuth({
      status: "authenticated",
      account: authenticatedAccount.account,
      host,
    });
  }

  const failedAccount = authStatus.accounts.find((entry) => entry.active) ?? authStatus.accounts[0];
  if (authStatus.parsed) {
    return providerAuth({
      status: "unauthenticated",
      host: failedAccount?.host,
      detail:
        failedAccount?.error ??
        "Run `gh auth login` to authenticate GitHub CLI with an active account.",
    });
  }

  // gh gained `auth status --json` in 2.81.0. Older versions reject the flag and exit
  // non-zero, which reads exactly like a signed-out CLI. Name the real problem instead.
  if (input.exitCode !== 0 && output.includes("unknown flag: --json")) {
    return providerAuth({
      status: "unknown",
      detail:
        "GitHub CLI is too old to report sign-in status. Update `gh` to 2.81.0 or newer (for example `brew upgrade gh`) and rescan.",
    });
  }

  if (input.exitCode !== 0) {
    return providerAuth({
      status: "unauthenticated",
      host,
      detail: firstSafeAuthLine(output) ?? "Run `gh auth login` to authenticate GitHub CLI.",
    });
  }

  return providerAuth({
    status: "unknown",
    host,
    detail: firstSafeAuthLine(output) ?? "GitHub CLI auth status could not be parsed.",
  });
}

export const discovery = {
  type: "cli",
  kind: "github",
  label: "GitHub",
  executable: "gh",
  versionArgs: ["--version"],
  authArgs: ["auth", "status", "--json", "hosts"],
  parseAuth: (input: SourceControlAuthProbeInput) => parseGitHubAuth(input),
  installHint: GITHUB_INSTALL_HINT,
} satisfies SourceControlCliDiscoverySpec;

const decodeUserLogin = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ login: Schema.String })),
);

export const makeDiscovery = Effect.gen(function* () {
  const process = yield* VcsProcess.VcsProcess;
  const credentials = yield* Effect.serviceOption(GitHubCredentials.GitHubCredentials).pipe(
    Effect.flatMap((existing) =>
      Option.isSome(existing) ? Effect.succeed(existing.value) : GitHubCredentials.make,
    ),
  );
  const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);

  const probeCliVersion = (cwd: string) =>
    process
      .run({
        operation: "source-control.discovery.probe",
        command: "gh",
        args: ["--version"],
        cwd,
        timeoutMs: 5_000,
        maxOutputBytes: 8_000,
        appendTruncationMarker: true,
      })
      .pipe(
        Effect.map((result) => ({
          status: "available" as const,
          version: Option.fromNullishOr(
            (
              result.stdout.split(/\r?\n/, 1)[0] ??
              result.stderr.split(/\r?\n/, 1)[0] ??
              ""
            ).trim() || null,
          ),
          detail: Option.none<string>(),
        })),
        Effect.catch(() =>
          Effect.succeed({
            status: "missing" as const,
            version: Option.none<string>(),
            detail: Option.some("GitHub CLI (`gh`) was not found on the server PATH."),
          }),
        ),
      );

  const probeUserWithToken = (
    cwd: string,
    credential: GitHubCredentials.GitHubCredential,
    cliAvailable: boolean,
  ) =>
    Effect.gen(function* () {
      const apiBase =
        credential.host === GitHubCredentials.DEFAULT_GITHUB_HOST
          ? "https://api.github.com"
          : `https://${credential.host}/api/v3`;
      const viaHttp = (client: HttpClient.HttpClient) =>
        HttpClient.withScope(client)
          .execute(
            HttpClientRequest.get(`${apiBase}/user`).pipe(
              HttpClientRequest.setHeaders({
                authorization: `Bearer ${Redacted.value(credential.token)}`,
                accept: "application/vnd.github+json",
                "user-agent": "tabs-source-control",
              }),
            ),
          )
          .pipe(
            Effect.flatMap((response) =>
              response.status === 401 || response.status === 403
                ? Effect.succeed(
                    providerAuth({
                      status: "unauthenticated",
                      host: credential.host,
                      detail: "The configured GitHub token was rejected by GitHub.",
                    }),
                  )
                : response.status >= 200 && response.status < 300
                  ? response.text.pipe(
                      Effect.flatMap(decodeUserLogin),
                      Effect.map(({ login }) =>
                        providerAuth({
                          status: "authenticated",
                          host: credential.host,
                          ...(login.trim() ? { account: login.trim() } : {}),
                        }),
                      ),
                    )
                  : Effect.succeed(
                      providerAuth({
                        status: "unknown",
                        host: credential.host,
                        detail: `GitHub returned HTTP ${response.status} while checking the configured token.`,
                      }),
                    ),
            ),
            Effect.scoped,
            Effect.catch(() =>
              Effect.succeed(
                providerAuth({
                  status: "unknown",
                  host: credential.host,
                  detail: "Could not verify the configured GitHub token.",
                }),
              ),
            ),
          );

      if (Option.isSome(httpClientOption)) {
        return yield* viaHttp(httpClientOption.value);
      }
      if (cliAvailable) {
        return yield* process
          .run({
            operation: "source-control.discovery.user",
            command: "gh",
            args: ["api", "user", "--hostname", credential.host, "--jq", ".login"],
            cwd,
            allowNonZeroExit: true,
            timeoutMs: 5_000,
            env: {
              GH_HOST: credential.host,
              GH_TOKEN: Redacted.value(credential.token),
              GITHUB_TOKEN: Redacted.value(credential.token),
              GH_ENTERPRISE_TOKEN: Redacted.value(credential.token),
              GITHUB_ENTERPRISE_TOKEN: Redacted.value(credential.token),
              GH_DEBUG: "",
              GH_PROMPT_DISABLED: "1",
            },
          })
          .pipe(
            Effect.map((result) => {
              const login = result.stdout.trim();
              if (result.exitCode === 0 && login.length > 0) {
                return providerAuth({
                  status: "authenticated",
                  host: credential.host,
                  account: login,
                });
              }
              if (result.exitCode !== 0) {
                return providerAuth({
                  status: "unauthenticated",
                  host: credential.host,
                  detail:
                    firstSafeAuthLine(combinedAuthOutput(result)) ??
                    "The configured GitHub token was rejected by GitHub.",
                });
              }
              return providerAuth({
                status: "authenticated",
                host: credential.host,
              });
            }),
            Effect.catch(() =>
              Effect.succeed(
                providerAuth({
                  status: "unknown",
                  host: credential.host,
                  detail: "Could not verify the configured GitHub token.",
                }),
              ),
            ),
          );
      }
      return yield* Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        return yield* viaHttp(client);
      }).pipe(Effect.provide(FetchHttpClient.layer));
    });

  return {
    type: "managed-cli",
    kind: "github",
    label: "GitHub",
    installHint: GITHUB_INSTALL_HINT,
    probe: (cwd) =>
      Effect.gen(function* () {
        const [cli, settings, env] = yield* Effect.all([
          probeCliVersion(cwd),
          credentials.settings(),
          HostProcessEnvironment,
        ]);
        const baseItem = {
          kind: "github" as const,
          label: "GitHub",
          status: cli.status,
          version: cli.version,
          installHint: GITHUB_INSTALL_HINT,
          detail: cli.detail,
        };

        if (
          !GitHubCredentials.isGitHubHostEnabled(settings, GitHubCredentials.DEFAULT_GITHUB_HOST)
        ) {
          return {
            ...baseItem,
            auth: providerAuth({
              status: "unauthenticated",
              host: GitHubCredentials.DEFAULT_GITHUB_HOST,
              detail: DISABLED_GITHUB_DETAIL,
            }),
          };
        }

        const savedCheck = yield* credentials
          .saved(GitHubCredentials.DEFAULT_GITHUB_HOST)
          .pipe(Effect.result);
        if (Result.isFailure(savedCheck)) {
          const err = savedCheck.failure;
          return {
            ...baseItem,
            auth: providerAuth({
              status: "unauthenticated",
              host: GitHubCredentials.DEFAULT_GITHUB_HOST,
              detail: err.message,
            }),
          };
        }

        const envHit = GitHubCredentials.environmentGitHubToken(
          GitHubCredentials.DEFAULT_GITHUB_HOST,
          env,
        );
        const directCredential: GitHubCredentials.GitHubCredential | null =
          savedCheck.success ??
          (envHit === undefined
            ? null
            : {
                host: GitHubCredentials.DEFAULT_GITHUB_HOST,
                token: Redacted.make(envHit.token),
                source: "env",
                credentialFingerprint: GitHubCredentials.fingerprintGitHubToken(envHit.token),
              });

        if (directCredential !== null) {
          const auth = yield* probeUserWithToken(cwd, directCredential, cli.status === "available");
          return {
            ...baseItem,
            status:
              cli.status === "available" || auth.status === "authenticated"
                ? "available"
                : cli.status,
            auth,
          };
        }

        if (cli.status !== "available") {
          return {
            ...baseItem,
            auth: providerAuth({
              status: "unknown",
              detail: "Hosting integration command was not found on the server PATH.",
            }),
          };
        }

        const authResult = yield* process
          .run({
            operation: "source-control.discovery.auth",
            command: "gh",
            args: ["auth", "status", "--json", "hosts"],
            cwd,
            allowNonZeroExit: true,
            timeoutMs: 5_000,
            maxOutputBytes: 8_000,
            appendTruncationMarker: true,
          })
          .pipe(Effect.result);

        if (Result.isFailure(authResult)) {
          return {
            ...baseItem,
            auth: providerAuth({
              status: "unknown",
              detail: "GitHub CLI auth status could not be checked.",
            }),
          };
        }

        return {
          ...baseItem,
          auth: parseGitHubAuth(authResult.success, settings),
        };
      }),
    refineUnknownRemote: ({ context }) =>
      Effect.gen(function* () {
        const parsedUrl = URL.parse(context.provider.baseUrl);
        const host = parsedUrl?.host ? GitHubCredentials.normalizeGitHubHost(parsedUrl.host) : "";
        if (!host || !GitHubCredentials.isGitHubHost(host)) return null;
        const exit = yield* credentials.get(host).pipe(Effect.exit);
        if (exit._tag === "Success") {
          return {
            kind: "github" as const,
            name: host === GitHubCredentials.DEFAULT_GITHUB_HOST ? "GitHub" : "GitHub Enterprise",
            baseUrl: context.provider.baseUrl,
          };
        }
        const isClaimedError = exit.cause.reasons.some(
          (reason) =>
            reason._tag === "Fail" &&
            (reason.error._tag === "GitHubHostDisabledError" ||
              reason.error._tag === "SettingsSecretUnresolvedError"),
        );
        return isClaimedError
          ? {
              kind: "github" as const,
              name: host === GitHubCredentials.DEFAULT_GITHUB_HOST ? "GitHub" : "GitHub Enterprise",
              baseUrl: context.provider.baseUrl,
            }
          : null;
      }),
  } satisfies SourceControlManagedCliDiscoverySpec;
});

export const make = Effect.gen(function* () {
  const github = yield* GitHubCli.GitHubCli;

  const listChangeRequests: SourceControlProvider.SourceControlProvider["Service"]["listChangeRequests"] =
    (input) => {
      if (input.state === "open") {
        return github
          .listOpenPullRequests({
            cwd: input.cwd,
            headSelector: input.headSelector,
            ...(input.context === undefined
              ? {}
              : { rateLimitHost: new URL(input.context.provider.baseUrl).host }),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          })
          .pipe(
            Effect.map((items) => items.map(toChangeRequest)),
            Effect.mapError(
              (error) =>
                new SourceControlProviderError({
                  provider: "github",
                  operation: "listChangeRequests",
                  command: error.command,
                  cwd: input.cwd,
                  reference: SourceControlProvider.transportSafeSourceControlErrorValue(
                    input.headSelector,
                  ),
                  detail: error.detail,
                  cause: error,
                }),
            ),
          );
      }

      return github
        .listPullRequestsByHead({
          cwd: input.cwd,
          headSelector: input.headSelector,
          state: input.state,
          limit: input.limit ?? 20,
          ...(input.context === undefined
            ? {}
            : { rateLimitHost: new URL(input.context.provider.baseUrl).host }),
        })
        .pipe(
          Effect.map((items) =>
            items.map(({ updatedAt, ...summary }) => ({
              ...toChangeRequest({
                ...summary,
                ...(Option.isSome(updatedAt)
                  ? { updatedAt: DateTime.formatIso(updatedAt.value) }
                  : {}),
              }),
              updatedAt,
            })),
          ),
          Effect.mapError(
            (error) =>
              new SourceControlProviderError({
                provider: "github",
                operation: "listChangeRequests",
                command: error.command,
                cwd: input.cwd,
                reference: SourceControlProvider.transportSafeSourceControlErrorValue(
                  input.headSelector,
                ),
                detail: error.detail,
                cause: error,
              }),
          ),
        );
    };

  const readLinkSubject = Effect.fn("GitHubSourceControlProvider.readLinkSubject")(function* (
    input: { readonly cwd: string; readonly url: URL },
    endpoint: string,
  ) {
    const result = yield* github
      .execute({
        cwd: input.cwd,
        args: ["api", "--hostname", input.url.host, endpoint, "--jq", "{title, body}"],
        env: { GH_PROMPT_DISABLED: "1" },
        timeoutMs: 3_000,
        maxOutputBytes: 32_000,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SourceControlProviderError({
              provider: "github",
              operation: "resolveLink",
              cwd: input.cwd,
              detail: "The linked subject could not be read.",
              cause,
            }),
        ),
      );
    const subject = yield* decodeLinkSubject(result.stdout).pipe(
      Effect.mapError(
        (cause) =>
          new SourceControlProviderError({
            provider: "github",
            operation: "resolveLink.decode",
            cwd: input.cwd,
            detail: "The linked subject could not be read.",
            cause,
          }),
      ),
    );
    return { title: subject.title, body: subject.body };
  });

  return SourceControlProvider.SourceControlProvider.of({
    kind: "github",
    resolveLink: (input) => {
      // Automatic enrichment must not send ambient CLI credentials to a host from message text.
      if (input.url.host !== "github.com") return undefined;
      const match = /^\/([\w.-]+)\/([\w.-]+)\/(?:pull|issues)\/([1-9]\d*)(?:\/.*)?$/.exec(
        input.url.pathname,
      );
      if (!match) return undefined;
      return readLinkSubject(input, `repos/${match[1]}/${match[2]}/issues/${match[3]}`);
    },
    listChangeRequests,
    getChangeRequest: (input) =>
      github
        .getPullRequest({
          ...input,
          ...(input.context === undefined
            ? {}
            : { rateLimitHost: new URL(input.context.provider.baseUrl).host }),
        })
        .pipe(
          Effect.map(toChangeRequest),
          Effect.mapError(
            (error) =>
              new SourceControlProviderError({
                provider: "github",
                operation: "getChangeRequest",
                command: error.command,
                cwd: input.cwd,
                reference: SourceControlProvider.transportSafeSourceControlErrorValue(
                  input.reference,
                ),
                detail: error.detail,
                cause: error,
              }),
          ),
        ),
    createChangeRequest: (input) =>
      github
        .createPullRequest({
          cwd: input.cwd,
          baseBranch: input.baseRefName,
          headSelector: input.headSelector,
          title: input.title,
          bodyFile: input.bodyFile,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new SourceControlProviderError({
                provider: "github",
                operation: "createChangeRequest",
                command: error.command,
                cwd: input.cwd,
                reference: SourceControlProvider.transportSafeSourceControlErrorValue(
                  input.headSelector,
                ),
                detail: error.detail,
                cause: error,
              }),
          ),
        ),
    getRepositoryCloneUrls: (input) =>
      github.getRepositoryCloneUrls(input).pipe(
        Effect.mapError(
          (error) =>
            new SourceControlProviderError({
              provider: "github",
              operation: "getRepositoryCloneUrls",
              command: error.command,
              cwd: input.cwd,
              repository: SourceControlProvider.transportSafeSourceControlErrorValue(
                input.repository,
              ),
              detail: error.detail,
              cause: error,
            }),
        ),
      ),
    createRepository: (input) =>
      github.createRepository(input).pipe(
        Effect.mapError(
          (error) =>
            new SourceControlProviderError({
              provider: "github",
              operation: "createRepository",
              command: error.command,
              cwd: input.cwd,
              repository: SourceControlProvider.transportSafeSourceControlErrorValue(
                input.repository,
              ),
              detail: error.detail,
              cause: error,
            }),
        ),
      ),
    getDefaultBranch: (input) =>
      github
        .getDefaultBranch({
          ...input,
          ...(input.context === undefined
            ? {}
            : { rateLimitHost: new URL(input.context.provider.baseUrl).host }),
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new SourceControlProviderError({
                provider: "github",
                operation: "getDefaultBranch",
                command: error.command,
                cwd: input.cwd,
                detail: error.detail,
                cause: error,
              }),
          ),
        ),
    checkoutChangeRequest: (input) =>
      github.checkoutPullRequest(input).pipe(
        Effect.mapError(
          (error) =>
            new SourceControlProviderError({
              provider: "github",
              operation: "checkoutChangeRequest",
              command: error.command,
              cwd: input.cwd,
              reference: SourceControlProvider.transportSafeSourceControlErrorValue(
                input.reference,
              ),
              detail: error.detail,
              cause: error,
            }),
        ),
      ),
  });
});
