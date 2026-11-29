import { createHash } from "node:crypto";

export const DEFAULT_GITHUB_HOST = "github.com";

export interface GitHubHostSettings {
  readonly enabled?: boolean;
  readonly account?: string;
}

export interface GitHubSourceControlSettings {
  readonly hosts?: Readonly<Record<string, GitHubHostSettings | undefined>>;
  readonly tokens?: Readonly<Record<string, string | undefined>>;
}

/** DNS hostname check (`host.domain`) matching gh's `--hostname`; blocks crafted host prefixes. */
const HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const normalizeGitHubHost = (host: string): string => host.trim().toLowerCase();

export const isGitHubHost = (host: string): boolean => HOSTNAME.test(normalizeGitHubHost(host));

export const fingerprintGitHubToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

function findHostEntry<T>(
  record: Readonly<Record<string, T | undefined>> | undefined,
  normalizedHost: string,
): T | undefined {
  if (record === undefined) return undefined;
  if (Object.hasOwn(record, normalizedHost)) return record[normalizedHost];
  for (const [key, value] of Object.entries(record)) {
    if (normalizeGitHubHost(key) === normalizedHost) return value;
  }
  return undefined;
}

export function isGitHubHostEnabled(
  settings: GitHubSourceControlSettings | undefined,
  host: string,
): boolean {
  const normalized = normalizeGitHubHost(host);
  return findHostEntry(settings?.hosts, normalized)?.enabled !== false;
}

export function pinnedGitHubAccount(
  settings: GitHubSourceControlSettings | undefined,
  host: string,
): string | undefined {
  const normalized = normalizeGitHubHost(host);
  const account = findHostEntry(settings?.hosts, normalized)?.account?.trim() ?? "";
  return account.length > 0 ? account : undefined;
}

export function rawSavedGitHubToken(
  settings: GitHubSourceControlSettings | undefined,
  host: string,
): string | undefined {
  const normalized = normalizeGitHubHost(host);
  const raw = findHostEntry(settings?.tokens, normalized);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function hasExplicitGitHubHostSetting(
  settings: GitHubSourceControlSettings | undefined,
  host: string,
): boolean {
  if (settings === undefined) return false;
  return (
    !isGitHubHostEnabled(settings, host) ||
    rawSavedGitHubToken(settings, host) !== undefined ||
    pinnedGitHubAccount(settings, host) !== undefined
  );
}

/**
 * Env vars matching `gh`'s own host precedence.
 * `GH_TOKEN`/`GITHUB_TOKEN` apply to `github.com` and `*.ghe.com` data residency hosts.
 * `GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` apply only when `GH_HOST` explicitly names `host`.
 */
export function environmentGitHubToken(
  host: string,
  env: NodeJS.ProcessEnv,
): { readonly source: "env"; readonly token: string } | undefined {
  const normalized = normalizeGitHubHost(host);
  if (!isGitHubHost(normalized)) return undefined;
  const isDotComOrGhe = normalized === DEFAULT_GITHUB_HOST || normalized.endsWith(".ghe.com");
  const dotCom = isDotComOrGhe
    ? (env.GH_TOKEN ?? "").trim() || (env.GITHUB_TOKEN ?? "").trim()
    : "";
  const ghHost = normalizeGitHubHost(env.GH_HOST ?? "");
  const enterprise =
    ghHost === normalized
      ? (env.GH_ENTERPRISE_TOKEN ?? "").trim() || (env.GITHUB_ENTERPRISE_TOKEN ?? "").trim()
      : "";
  const token = isDotComOrGhe ? dotCom || enterprise : enterprise;
  return token.length > 0 ? { source: "env", token } : undefined;
}
