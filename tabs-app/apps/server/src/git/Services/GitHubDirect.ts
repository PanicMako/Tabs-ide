import { runProcess } from "../../processRunner";
import { decodeUtf8 } from "../../stream/collectUint8StreamText.ts";
import {
  environmentGitHubToken,
  isGitHubHost,
  isGitHubHostEnabled,
  normalizeGitHubHost,
  pinnedGitHubAccount,
  type GitHubSourceControlSettings,
} from "../../sourceControl/gitHubHostSettings.ts";

/**
 * An in-process GitHub GraphQL client for the Git tool's hot reads.
 *
 * Starting `gh` costs about 0.35s per call before the request even leaves (measured: 0.6s for
 * `gh api graphql` against 0.22s for the same request over a warm connection), and the Git tool
 * makes several reads per page. Node's `fetch` keeps connections alive, so after the first read
 * each one pays only the network.
 *
 * Every caller keeps its `gh` path as the fallback, except when settings explicitly disable a host
 * or leave an unresolved secret reference.
 */
const TOKEN_TTL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

export class GitHubDirectHostDisabledError extends Error {
  readonly host: string;
  constructor(host: string) {
    super(`GitHub integration is disabled for ${host} in Settings.`);
    this.name = "GitHubDirectHostDisabledError";
    this.host = host;
  }
}

const tokens = new Map<string, { readonly at: number; readonly token: string }>();

export function clearGitHubDirectCaches(): void {
  tokens.clear();
}

export interface GitHubRemote {
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

/** `https://host/owner/name(.git)`, `git@host:owner/name(.git)` and `ssh://git@host/owner/name`. */
export function parseGitHubRemote(url: string): GitHubRemote | null {
  const trimmed = url.trim();
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
      trimmed,
    ) ?? /^(?:[^@/]+@)?([^:/]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(trimmed);
  if (!match) return null;
  const [, host, owner, name] = match;
  if (!host || !owner || !name) return null;
  return { host: host.toLowerCase(), owner, name };
}

function githubCloudApiBase(host: string): string | null {
  return host === "github.com" || host.endsWith(".ghe.com") ? `https://api.${host}` : null;
}

function endpointFor(host: string): string {
  return `${githubCloudApiBase(host) ?? `https://${host}/api`}/graphql`;
}

async function runGhAuthToken(host: string, cwd: string, account?: string): Promise<string> {
  const args = ["auth", "token", "--hostname", host, ...(account ? ["--user", account] : [])];
  const result = await runProcess("gh", args, {
    cwd,
    timeoutMs: 5_000,
    allowNonZeroExit: true,
    env: {
      ...process.env,
      GH_DEBUG: "",
      GH_PROMPT_DISABLED: "1",
      GH_TOKEN: "",
      GITHUB_TOKEN: "",
      GH_ENTERPRISE_TOKEN: "",
      GITHUB_ENTERPRISE_TOKEN: "",
    },
  });
  return result.code === 0 ? result.stdout.trim() : "";
}

async function tokenFor(
  host: string,
  cwd: string,
  options?: {
    readonly account?: string;
    readonly settings?: GitHubSourceControlSettings;
  },
): Promise<string | null> {
  const normalized = normalizeGitHubHost(host);
  if (!isGitHubHost(normalized)) return null;
  if (options?.settings !== undefined && !isGitHubHostEnabled(options.settings, normalized)) {
    throw new GitHubDirectHostDisabledError(normalized);
  }
  const envHit = environmentGitHubToken(normalized, process.env);
  if (envHit !== undefined) return envHit.token;
  const account =
    options?.account ??
    (options?.settings !== undefined
      ? pinnedGitHubAccount(options.settings, normalized)
      : undefined);
  const cacheKey = `${normalized}\0${account ?? ""}`;
  const held = tokens.get(cacheKey);
  if (held !== undefined && Date.now() - held.at < TOKEN_TTL_MS) return held.token;
  let token = await runGhAuthToken(normalized, cwd, account);
  if (token.length === 0 && account !== undefined) {
    // Fallback to active login only if pinned account has no token.
    token = await runGhAuthToken(normalized, cwd);
  }
  if (token.length === 0) return null;
  tokens.set(cacheKey, { at: Date.now(), token });
  return token;
}

function invalidateHostTokens(host: string): void {
  const normalized = normalizeGitHubHost(host);
  for (const key of tokens.keys()) {
    if (key === normalized || key.startsWith(`${normalized}\0`)) {
      tokens.delete(key);
    }
  }
}

/** The raw response body of one GraphQL read, or a thrown error for the caller to fall back on. */
export async function githubGraphql(input: {
  readonly cwd: string;
  readonly host: string;
  /** A credential already in hand (pinned to a request or resolved from settings); otherwise env / `gh`. */
  readonly token?: string;
  readonly account?: string;
  readonly settings?: GitHubSourceControlSettings;
  readonly query: string;
  readonly variables: Record<string, unknown>;
}): Promise<string> {
  const normalized = normalizeGitHubHost(input.host);
  if (!isGitHubHost(normalized)) throw new Error("Invalid GitHub host.");
  if (input.settings !== undefined && !isGitHubHostEnabled(input.settings, normalized)) {
    throw new GitHubDirectHostDisabledError(normalized);
  }
  const token =
    input.token ??
    (await tokenFor(normalized, input.cwd, {
      ...(input.account === undefined ? {} : { account: input.account }),
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    }));
  if (token === null) throw new Error("No GitHub token is available.");
  const response = await fetch(endpointFor(normalized), {
    method: "POST",
    headers: {
      authorization: `bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "tabs-git",
    },
    body: JSON.stringify({ query: input.query, variables: input.variables }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 401) invalidateHostTokens(normalized);
  if (!response.ok) throw new Error(`GitHub responded ${response.status}.`);
  const body = await response.text();
  // A partial answer with errors is still a failure here: the CLI path owns reporting them.
  if (/"errors"\s*:/.test(body.slice(0, 200)) && !/"data"\s*:\s*\{\s*"repository"/.test(body)) {
    throw new Error("GitHub returned errors.");
  }
  return body;
}

function restBase(host: string): string {
  return githubCloudApiBase(host) ?? `https://${host}/api/v3`;
}

type BoundedGitHubRequest = {
  readonly host: string;
  readonly token: string;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly signal: AbortSignal;
};

/** A GraphQL read whose caller has resolved and pinned the credential. */
export async function githubGraphqlResponse(
  input: BoundedGitHubRequest & {
    readonly query: string;
    readonly variables: Readonly<Record<string, unknown>>;
  },
) {
  const host = normalizeGitHubHost(input.host);
  if (!isGitHubHost(host)) throw new Error("Invalid GitHub API target.");
  return githubApiResponse(endpointFor(host), input, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: input.query, variables: input.variables }),
  });
}

/** Encodes a label name as one path segment, including labels containing slashes. */
export function encodeGitHubLabelPathSegment(label: string): string | null {
  // Reject dot segments before and after URL decoding. Percent escapes for
  // separators, dots, and percent itself can hide another decoding layer.
  if (
    !label ||
    // eslint-disable-next-line no-control-regex
    /[\\\u0000-\u001f\u007f]|%(?:25|2e|2f|5c)/i.test(label) ||
    label.split("/").some((part) => part === "." || part === "..")
  ) {
    return null;
  }
  try {
    return encodeURIComponent(label);
  } catch {
    return null;
  }
}

/** A REST request with an already resolved credential. */
export async function githubRestResponse(
  input: BoundedGitHubRequest & {
    readonly path: string;
    readonly accept?: "application/vnd.github.diff" | undefined;
    readonly method?: "POST" | "DELETE" | undefined;
    readonly label?: string | undefined;
    readonly body?: string | undefined;
    readonly ifNoneMatch?: string | undefined;
    readonly discardSuccessBody?: boolean | undefined;
  },
) {
  const host = normalizeGitHubHost(input.host);
  const pathname = input.path.split("?", 1)[0] ?? "";
  if (
    !isGitHubHost(host) ||
    // eslint-disable-next-line no-control-regex
    /[#\u0000-\u0020\u007f]/.test(input.path) ||
    pathname
      .split("/")
      .some((segment) => !/^[\w.-]+$/.test(segment) || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid GitHub API target.");
  }

  let path = input.path;
  if (input.method === "DELETE") {
    const label = input.label === undefined ? null : encodeGitHubLabelPathSegment(input.label);
    if (
      label === null ||
      input.body !== undefined ||
      !/^repos\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*\/labels$/.test(path)
    ) {
      throw new Error("Invalid GitHub API target.");
    }
    path += `/${label}`;
  } else if (input.label !== undefined) {
    throw new Error("Invalid GitHub API target.");
  }

  return githubApiResponse(`${restBase(host)}/${path}`, input, {
    ...(input.method === undefined ? {} : { method: input.method }),
    ...(input.body === undefined ? {} : { body: input.body }),
    headers: {
      accept: input.accept ?? "application/vnd.github+json",
      ...(input.body === undefined ? {} : { "content-type": "application/json" }),
      ...(input.ifNoneMatch === undefined ? {} : { "if-none-match": input.ifNoneMatch }),
    },
    discardSuccessBody: input.discardSuccessBody,
  });
}

async function githubApiResponse(
  url: string,
  input: BoundedGitHubRequest,
  request: {
    readonly method?: "POST" | "DELETE";
    readonly body?: string;
    readonly headers: Record<string, string>;
    readonly discardSuccessBody?: boolean | undefined;
  },
) {
  const { discardSuccessBody, ...init } = request;
  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `bearer ${input.token}`,
      "user-agent": "tabs-git",
      ...request.headers,
    },
    redirect: "manual",
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs)]),
  });
  if (response.ok && discardSuccessBody === true) {
    void response.body?.cancel().catch(() => {});
    return {
      status: response.status,
      headers: response.headers,
      truncated: false,
      text: "",
      invalidUtf8: false,
    };
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  if (reader !== undefined) {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const remaining = input.maxResponseBytes - bytes;
        if (chunk.value.byteLength > remaining) {
          chunks.push(chunk.value.subarray(0, remaining));
          bytes += remaining;
          truncated = true;
          void reader.cancel().catch(() => {});
          break;
        }
        chunks.push(chunk.value);
        bytes += chunk.value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
  }
  return {
    status: response.status,
    headers: response.headers,
    truncated,
    ...decodeUtf8(Buffer.concat(chunks, bytes)),
  };
}

/** The parsed JSON of one REST GET, or a thrown error for the caller to fall back on. */
export async function githubRestGet(input: {
  readonly cwd: string;
  readonly host: string;
  readonly token?: string;
  readonly account?: string;
  readonly settings?: GitHubSourceControlSettings;
  /** Path and query, starting with `/`. */
  readonly path: string;
}): Promise<unknown> {
  const normalized = normalizeGitHubHost(input.host);
  if (!isGitHubHost(normalized)) throw new Error("Invalid GitHub host.");
  if (input.settings !== undefined && !isGitHubHostEnabled(input.settings, normalized)) {
    throw new GitHubDirectHostDisabledError(normalized);
  }
  const token =
    input.token ??
    (await tokenFor(normalized, input.cwd, {
      ...(input.account === undefined ? {} : { account: input.account }),
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    }));
  if (token === null) throw new Error("No GitHub token is available.");
  const response = await fetch(`${restBase(normalized)}${input.path}`, {
    headers: {
      authorization: `bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "tabs-git",
    },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 401) invalidateHostTokens(normalized);
  if (!response.ok) throw new Error(`GitHub responded ${response.status}.`);
  return response.json();
}

/**
 * The repository `gh` itself would act on for this checkout. `gh repo set-default` records its
 * choice as `remote.<name>.gh-resolved` in the repository's git config: `base` means that
 * remote's own repository, `owner/name` names another repository on that remote's host. Without
 * one, `gh` falls back to `origin`, as this does. `GH_REPO` wins over both, as it does for `gh`.
 */
export async function resolveGitHubRepository(cwd: string): Promise<GitHubRemote | null> {
  try {
    return await resolveGitHubRepositoryUnchecked(cwd);
  } catch {
    // No remote, no git, not a repository: there is no repository to name.
    return null;
  }
}

async function resolveGitHubRepositoryUnchecked(cwd: string): Promise<GitHubRemote | null> {
  const envRepo = process.env.GH_REPO?.trim();
  if (envRepo) {
    const parts = envRepo.split("/");
    if (parts.length === 2 && parts[0] && parts[1]) {
      return { host: "github.com", owner: parts[0], name: parts[1] };
    }
    if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
      return { host: parts[0].toLowerCase(), owner: parts[1], name: parts[2] };
    }
  }
  const resolved = await runProcess(
    "git",
    ["config", "--local", "--get-regexp", "^remote\\..*\\.gh-resolved$"],
    { cwd, timeoutMs: 5_000, allowNonZeroExit: true },
  );
  let remoteName = "origin";
  let override: string | null = null;
  for (const line of resolved.code === 0 ? resolved.stdout.split("\n") : []) {
    const match = /^remote\.(.+)\.gh-resolved\s+(\S+)$/.exec(line.trim());
    if (match?.[1] && match[2]) {
      remoteName = match[1];
      override = match[2];
      break;
    }
  }
  const remote = await runProcess("git", ["remote", "get-url", remoteName], {
    cwd,
    timeoutMs: 5_000,
  });
  const base = parseGitHubRemote(remote.stdout);
  if (base === null) return null;
  if (override !== null && override !== "base" && override.includes("/")) {
    const [owner, name] = override.split("/");
    if (owner && name) return { host: base.host, owner, name };
  }
  return base;
}

/** What `gh api -F` would send for a value: booleans, null and integers are typed. */
function typedFieldValue(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  return /^-?\d+$/.test(value) ? Number(value) : value;
}

/**
 * Runs a `gh api graphql …` invocation in-process when it is one of the plain shapes this module
 * can reproduce exactly: `--hostname`, `-f`/`-F key=value`, and `--input -` with a JSON document
 * on stdin. Anything else (`--paginate`, `--jq`, `{owner}` placeholders, `@file` values, other
 * flags) answers `null` so the CLI runs it, and so does any GraphQL error, so the CLI keeps
 * owning how failures are reported. A returned string is exactly the body `gh` would have printed.
 */
export async function directGraphqlFromGhArgs(input: {
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string | undefined;
  readonly token?: string | undefined;
  readonly targetHost?: string | undefined;
}): Promise<string | null> {
  const { args } = input;
  if (args[0] !== "api" || args[1] !== "graphql") return null;
  // Unit tests double the CLI; they must never reach the network with the developer's token.
  if (process.env.VITEST !== undefined && process.env.TABS_FORCE_DIRECT_GRAPHQL !== "1") {
    return null;
  }
  const targetHost =
    input.targetHost === undefined ? undefined : normalizeGitHubHost(input.targetHost);
  let host = targetHost;
  let query: string | undefined;
  let variables: Record<string, unknown> = {};
  let usesInput = false;
  for (let index = 2; index < args.length; index += 1) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === "--hostname" && value !== undefined) {
      host = normalizeGitHubHost(value);
      if (targetHost !== undefined && host !== targetHost) return null;
      index += 1;
    } else if (flag === "--input" && value === "-") {
      usesInput = true;
      index += 1;
    } else if ((flag === "-f" || flag === "-F") && value !== undefined) {
      const equals = value.indexOf("=");
      if (equals <= 0) return null;
      const key = value.slice(0, equals);
      const raw = value.slice(equals + 1);
      if (
        key.endsWith("[]") ||
        (flag === "-F" && (raw.startsWith("@") || /\{(owner|repo|branch)\}/.test(raw)))
      ) {
        return null;
      }
      if (key === "query") query = raw;
      else variables = { ...variables, [key]: flag === "-F" ? typedFieldValue(raw) : raw };
      index += 1;
    } else {
      return null;
    }
  }
  if (usesInput) {
    if (query !== undefined || Object.keys(variables).length > 0 || input.stdin === undefined) {
      return null;
    }
    try {
      const document = JSON.parse(input.stdin) as { query?: unknown; variables?: unknown };
      if (typeof document.query !== "string") return null;
      query = document.query;
      variables = (document.variables ?? {}) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (query === undefined || host === undefined || !isGitHubHost(host)) return null;
  try {
    const body = await githubGraphql({
      cwd: input.cwd,
      host,
      query,
      variables,
      ...(input.token === undefined ? {} : { token: input.token }),
    });
    const parsed = JSON.parse(body) as { errors?: unknown };
    return parsed.errors === undefined ? body : null;
  } catch {
    return null;
  }
}
