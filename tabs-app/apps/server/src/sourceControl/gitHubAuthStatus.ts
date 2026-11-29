import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  isGitHubHostEnabled,
  pinnedGitHubAccount,
  type GitHubSourceControlSettings,
} from "./gitHubHostSettings.ts";

const GitHubAuthStatusAccountSchema = Schema.Struct({
  state: Schema.String,
  error: Schema.optional(Schema.String),
  active: Schema.Boolean,
  host: Schema.String,
  login: Schema.String,
  tokenSource: Schema.optional(Schema.String),
});

const GitHubAuthStatusSchema = Schema.Struct({
  hosts: Schema.Record(Schema.String, Schema.Array(GitHubAuthStatusAccountSchema)),
});

const decodeGitHubAuthStatusJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(GitHubAuthStatusSchema),
);

export interface GitHubAuthStatusAccount {
  readonly host: string;
  readonly account: string;
  readonly authenticated: boolean;
  readonly active: boolean;
  readonly error: string | null;
  readonly environmentVariable?: string;
}

export interface GitHubAuthStatus {
  readonly parsed: boolean;
  readonly accounts: ReadonlyArray<GitHubAuthStatusAccount>;
}

const ENV_TOKEN_VARIABLE = /^(?:GH|GITHUB)_(?:ENTERPRISE_)?TOKEN$/;

function nonEmptyString(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseGitHubAuthStatus(text: string): GitHubAuthStatus {
  return Option.match(decodeGitHubAuthStatusJson(text), {
    onNone: () => ({ parsed: false, accounts: [] }),
    onSome: (status) =>
      ({
        parsed: true,
        accounts: Object.values(status.hosts).flatMap((accounts) =>
          accounts.flatMap((account) => {
            const host = nonEmptyString(account.host);
            const login = nonEmptyString(account.login);
            if (host === null || login === null) return [];
            const tokenSource = account.tokenSource?.trim() ?? "";

            return [
              {
                host: host.toLowerCase(),
                account: login,
                authenticated: account.state === "success",
                active: account.active,
                error: account.error?.trim() || null,
                ...(ENV_TOKEN_VARIABLE.test(tokenSource)
                  ? { environmentVariable: tokenSource }
                  : {}),
              },
            ];
          }),
        ),
      }) satisfies GitHubAuthStatus,
  });
}

export function findAuthenticatedGitHubAccount(
  accounts: ReadonlyArray<GitHubAuthStatusAccount>,
): GitHubAuthStatusAccount | undefined {
  return (
    accounts.find((account) => account.authenticated && account.active) ??
    accounts.find((account) => account.authenticated)
  );
}

/**
 * The account requests on `host` use after applying `settings.hosts[host]`:
 * - `enabled === false` -> none
 * - active authenticated account backed by a token env variable -> that account
 * - pinned `account` matching an authenticated entry on `host` -> that entry
 * - otherwise active/first authenticated entry on `host`
 */
export function effectiveGitHubAccount(
  host: string,
  accounts: ReadonlyArray<GitHubAuthStatusAccount>,
  settings?: GitHubSourceControlSettings,
): GitHubAuthStatusAccount | undefined {
  const normalizedHost = host.trim().toLowerCase();
  if (!isGitHubHostEnabled(settings, normalizedHost)) return undefined;
  const hostAccounts = accounts.filter((account) => account.host === normalizedHost);
  const envAccount = hostAccounts.find(
    (account) =>
      account.authenticated && account.active && account.environmentVariable !== undefined,
  );
  if (envAccount !== undefined) return envAccount;
  const pinned = pinnedGitHubAccount(settings, normalizedHost);
  if (pinned !== undefined) {
    const pinnedLower = pinned.toLowerCase();
    const match = hostAccounts.find(
      (account) => account.authenticated && account.account.toLowerCase() === pinnedLower,
    );
    if (match !== undefined) return match;
  }
  return findAuthenticatedGitHubAccount(hostAccounts);
}
