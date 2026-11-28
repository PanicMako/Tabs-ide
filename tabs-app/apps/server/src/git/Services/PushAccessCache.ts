import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { runProcess } from "../../processRunner.ts";
import {
  DEFAULT_GITHUB_HOST,
  environmentGitHubToken,
  fingerprintGitHubToken,
  hasExplicitGitHubHostSetting,
  isGitHubHost,
  normalizeGitHubHost,
  type GitHubCredentials,
  type GitHubSourceControlSettings,
} from "../../sourceControl/GitHubCredentials.ts";
import {
  githubGraphql,
  parseGitHubRemote,
  resolveGitHubRepository,
  type GitHubRemote,
} from "./GitHubDirect.ts";

export type GitPushAccess = "write" | "read_only" | "unknown";

interface CacheEntry {
  readonly key: string;
  readonly access: GitPushAccess;
  readonly cachedAt: number;
}

let pushAccessCache = new Map<string, CacheEntry>();
const PUSH_ACCESS_TTL_MS = 10 * 60 * 1000;

export function clearPushAccessCache(): void {
  pushAccessCache = new Map();
}

const permissionToAccess = (permission: string): GitPushAccess =>
  ["ADMIN", "MAINTAIN", "WRITE"].includes(permission.toUpperCase()) ? "write" : "read_only";

export function hasGitHubHostSettings(settings: GitHubSourceControlSettings): boolean {
  return (
    Object.keys(settings.hosts ?? {}).length > 0 || Object.keys(settings.tokens ?? {}).length > 0
  );
}

function isPushAccessHost(host: string, settings: GitHubSourceControlSettings): boolean {
  return (
    host === DEFAULT_GITHUB_HOST ||
    host.endsWith(".ghe.com") ||
    normalizeGitHubHost(process.env.GH_HOST ?? "") === host ||
    Object.keys(settings.hosts ?? {}).some((key) => normalizeGitHubHost(key) === host) ||
    Object.keys(settings.tokens ?? {}).some((key) => normalizeGitHubHost(key) === host)
  );
}

const repositorySlug = (repository: GitHubRemote): string =>
  `${repository.host}/${repository.owner}/${repository.name}`;

function pushAccessKey(
  repository: GitHubRemote,
  credentialFingerprint: string | undefined,
): string {
  const ambient = environmentGitHubToken(repository.host, process.env);
  const fingerprint =
    credentialFingerprint ?? (ambient === undefined ? null : fingerprintGitHubToken(ambient.token));
  return JSON.stringify([
    repositorySlug(repository).toLowerCase(),
    credentialFingerprint !== undefined,
    fingerprint,
  ]);
}

// The transport's credentials may differ from the GitHub integration's configured account.
export const recordPushDenied = Effect.fn("git.recordPushDenied")(function* (
  cwd: string,
  remoteUrl: string,
  credentials: GitHubCredentials["Service"],
) {
  const cache = pushAccessCache;
  const repository = parseGitHubRemote(remoteUrl);
  if (repository === null) return;
  const settings = yield* credentials.settings();
  if (
    !isPushAccessHost(repository.host, settings) ||
    hasExplicitGitHubHostSetting(settings, repository.host)
  ) {
    return;
  }
  cache.set(cwd, {
    key: pushAccessKey(repository, undefined),
    access: "read_only",
    cachedAt: Date.now(),
  });
});

async function cliPushAccess(cwd: string, repo?: string): Promise<GitPushAccess> {
  try {
    const result = await runProcess("gh", ["repo", "view", "--json", "viewerPermission"], {
      cwd,
      timeoutMs: 3_000,
      allowNonZeroExit: true,
      ...(repo === undefined ? {} : { env: { ...process.env, GH_REPO: repo } }),
    });
    if (result.timedOut) return "unknown";
    if (result.code !== 0) {
      const stderr = result.stderr.trim();
      if (/not logged into|authentication required|Please log in|401/i.test(stderr)) {
        return "unknown";
      }
      return /Could not resolve to a Repository|HTTP 404|Not Found/i.test(stderr)
        ? "read_only"
        : "unknown";
    }
    const parsed = JSON.parse(result.stdout.trim()) as { viewerPermission?: string | null };
    return typeof parsed.viewerPermission === "string"
      ? permissionToAccess(parsed.viewerPermission)
      : "unknown";
  } catch {
    return "unknown";
  }
}

export const resolvePushAccess = Effect.fn("git.resolvePushAccess")(function* (
  cwd: string,
  remoteUrl: string | null,
  credentials: GitHubCredentials["Service"],
): Effect.fn.Return<GitPushAccess> {
  const cache = pushAccessCache;
  const settings = yield* credentials.settings();
  const repository = yield* Effect.promise(() => resolveGitHubRepository(cwd));
  if (repository === null) {
    const remote = remoteUrl === null ? null : parseGitHubRemote(remoteUrl);
    return remote !== null &&
      isPushAccessHost(remote.host, settings) &&
      !hasGitHubHostSettings(settings)
      ? yield* Effect.promise(() => cliPushAccess(cwd))
      : "unknown";
  }
  if (!isGitHubHost(repository.host) || !isPushAccessHost(repository.host, settings))
    return "unknown";

  const configured = hasExplicitGitHubHostSetting(settings, repository.host);
  const credential = configured
    ? yield* credentials.get(repository.host).pipe(Effect.orElseSucceed(() => null))
    : null;
  if (configured && credential === null) return "unknown";

  const key = pushAccessKey(repository, credential?.credentialFingerprint);
  const cached = cache.get(cwd);
  if (cached?.key === key && Date.now() - cached.cachedAt <= PUSH_ACCESS_TTL_MS)
    return cached.access;

  const access = yield* Effect.tryPromise({
    try: async () => {
      const body = await githubGraphql({
        cwd,
        host: repository.host,
        settings,
        ...(credential === null ? {} : { token: Redacted.value(credential.token) }),
        query:
          "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){viewerPermission}}",
        variables: { owner: repository.owner, name: repository.name },
      });
      const permission = (
        JSON.parse(body) as { data?: { repository?: { viewerPermission?: string | null } | null } }
      ).data?.repository?.viewerPermission;
      if (typeof permission !== "string") throw new Error("Missing GitHub viewer permission.");
      return permissionToAccess(permission);
    },
    catch: () => undefined,
  }).pipe(
    Effect.catch(() =>
      Effect.gen(function* () {
        const fallbackSettings = yield* credentials.settings();
        if (configured || hasExplicitGitHubHostSetting(fallbackSettings, repository.host)) {
          return "unknown" as const;
        }
        return yield* Effect.promise(() =>
          cliPushAccess(
            cwd,
            hasGitHubHostSettings(fallbackSettings) ? repositorySlug(repository) : undefined,
          ),
        );
      }),
    ),
  );
  if (cache !== pushAccessCache) return "unknown";
  const current = cache.get(cwd);
  if (current !== cached && current?.key === key) return current.access;
  if (current === cached && access !== "unknown") {
    cache.set(cwd, { key, access, cachedAt: Date.now() });
  }
  return access;
});
