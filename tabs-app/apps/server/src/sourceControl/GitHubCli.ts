import {
  directGraphqlFromGhArgs,
  encodeGitHubLabelPathSegment,
  githubGraphqlResponse,
  githubRestResponse,
} from "../git/Services/GitHubDirect.ts";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  SettingsSecretUnresolvedError,
  TrimmedNonEmptyString,
  type SourceControlRepositoryVisibility,
  type VcsError,
} from "@tabs/contracts";
import { HostProcessEnvironment } from "@tabs/shared/hostProcess";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { ChildProcessSpawner } from "effect/unstable/process";
import { decodeJsonResult } from "@tabs/shared/schemaJson";

import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubGraphQlBudget from "./githubGraphQlBudget.ts";
import * as SourceControlRateLimit from "./SourceControlRateLimit.ts";
import {
  decodeGitHubPullRequestEntries,
  decodeGitHubPullRequestJson,
  decodeGitHubPullRequestListJson,
  type NormalizedGitHubPullRequestRecord,
} from "./gitHubPullRequests.ts";

import { decodePullRequestReadinessJson } from "../pullRequest/gitHubPullRequestJson.ts";

const DEFAULT_TIMEOUT_MS = 30_000;

const decodeGraphqlDocument = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.optionalKey(Schema.Unknown),
      errors: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            type: Schema.optionalKey(Schema.String),
            path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
          }),
        ),
      ),
    }),
  ),
);

/** Server-local credential scope; never put its value in RPC payloads or cache keys. */
export const PinnedGitHubCredential = Context.Reference<{
  readonly host: string;
  readonly token: Redacted.Redacted<string>;
  readonly credentialFingerprint: string;
} | null>("t3/sourceControl/PinnedGitHubCredential", { defaultValue: () => null });

export const AllowGitHubReserve = Context.Reference<boolean>(
  "t3/sourceControl/AllowGitHubReserve",
  { defaultValue: () => false },
);

function commandHosts(args: ReadonlyArray<string>): Array<string | null> {
  const hosts: Array<string | null> = [];
  const repositoryHost = (repository: string | undefined) => {
    if (repository === undefined) return null;
    if (/^https?:\/\//i.test(repository)) {
      try {
        return new URL(repository).host.toLowerCase();
      } catch {
        return null;
      }
    }
    const parts = repository.split("/");
    return parts.length === 3 ? parts[0]!.toLowerCase() : null;
  };
  if (args[0] === "repo" && args[1] === "view") hosts.push(repositoryHost(args[2]));
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--hostname") hosts.push(args[++index]?.toLowerCase() ?? null);
    else if (arg.startsWith("--hostname=")) hosts.push(arg.slice(11).toLowerCase());
    else if (arg === "--repo" || arg === "-R") hosts.push(repositoryHost(args[++index]));
    else if (arg.startsWith("--repo=")) hosts.push(repositoryHost(arg.slice(7)));
    else if (arg.startsWith("-R")) hosts.push(repositoryHost(arg.slice(2)));
    else if (/^https?:\/\//i.test(arg)) hosts.push(repositoryHost(arg));
  }
  return hosts;
}

function targetsVerifiedHost(args: ReadonlyArray<string>, host: string): boolean {
  const hosts = commandHosts(args);
  return hosts.length > 0 && hosts.every((target) => target === host);
}

const gitHubCliFailureFields = {
  command: Schema.Literal("gh"),
  cwd: Schema.String,
  cause: Schema.Defect(),
} as const;

export class GitHubCliUnavailableError extends Schema.TaggedError<GitHubCliUnavailableError>()(
  "GitHubCliUnavailableError",
  gitHubCliFailureFields,
) {
  get detail(): string {
    return "GitHub CLI (`gh`) is required but not available on PATH.";
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubCliAuthenticationError extends Schema.TaggedError<GitHubCliAuthenticationError>()(
  "GitHubCliAuthenticationError",
  gitHubCliFailureFields,
) {
  get detail(): string {
    return "GitHub CLI is not authenticated. Run `gh auth login` and retry.";
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubCliRateLimitError extends Schema.TaggedError<GitHubCliRateLimitError>()(
  "GitHubCliRateLimitError",
  { ...gitHubCliFailureFields, retryAt: Schema.optionalKey(Schema.Finite) },
) {
  get detail(): string {
    return "GitHub API rate limit exceeded. For the GraphQL quota and reset time, run `gh api graphql -f query='{rateLimit{remaining resetAt}}'`; `gh api rate_limit` reports REST.";
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubPullRequestNotFoundError extends Schema.TaggedError<GitHubPullRequestNotFoundError>()(
  "GitHubPullRequestNotFoundError",
  gitHubCliFailureFields,
) {
  get detail(): string {
    return "Pull request not found. Check the PR number or URL and try again.";
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubCliCommandError extends Schema.TaggedError<GitHubCliCommandError>()(
  "GitHubCliCommandError",
  { ...gitHubCliFailureFields, httpStatus: Schema.optional(Schema.Int) },
) {
  get detail(): string {
    return "GitHub CLI command failed.";
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubCliHostDisabledError extends Schema.TaggedError<GitHubCliHostDisabledError>()(
  "GitHubCliHostDisabledError",
  { ...gitHubCliFailureFields, host: Schema.String },
) {
  get detail(): string {
    return `GitHub integration is disabled for ${this.host} in Settings.`;
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

export class GitHubCliSecretUnresolvedError extends Schema.TaggedError<GitHubCliSecretUnresolvedError>()(
  "GitHubCliSecretUnresolvedError",
  { ...gitHubCliFailureFields, provider: Schema.String },
) {
  get detail(): string {
    return `Could not read the credential from the secret provider "${this.provider}". Unlock or fix it in Settings, then try again.`;
  }

  override get message(): string {
    return `GitHub CLI failed in execute: ${this.detail}`;
  }
}

const gitHubCliDecodeFields = {
  command: Schema.Literal("gh"),
  cwd: Schema.String,
  cause: Schema.Defect(),
} as const;

export class GitHubPullRequestListDecodeError extends Schema.TaggedError<GitHubPullRequestListDecodeError>()(
  "GitHubPullRequestListDecodeError",
  gitHubCliDecodeFields,
) {
  get detail(): string {
    return "GitHub CLI returned invalid PR list JSON.";
  }

  override get message(): string {
    return `GitHub CLI failed in listOpenPullRequests: ${this.detail}`;
  }
}

export class GitHubChangeRequestListDecodeError extends Schema.TaggedError<GitHubChangeRequestListDecodeError>()(
  "GitHubChangeRequestListDecodeError",
  gitHubCliDecodeFields,
) {
  get detail(): string {
    return "GitHub CLI returned invalid change request JSON.";
  }

  override get message(): string {
    return `GitHub CLI failed in listChangeRequests: ${this.detail}`;
  }
}

export class GitHubPullRequestDecodeError extends Schema.TaggedError<GitHubPullRequestDecodeError>()(
  "GitHubPullRequestDecodeError",
  gitHubCliDecodeFields,
) {
  get detail(): string {
    return "GitHub CLI returned invalid pull request JSON.";
  }

  override get message(): string {
    return `GitHub CLI failed in getPullRequest: ${this.detail}`;
  }
}

export class GitHubRepositoryDecodeError extends Schema.TaggedError<GitHubRepositoryDecodeError>()(
  "GitHubRepositoryDecodeError",
  gitHubCliDecodeFields,
) {
  get detail(): string {
    return "GitHub CLI returned invalid repository JSON.";
  }

  override get message(): string {
    return `GitHub CLI failed in getRepositoryCloneUrls: ${this.detail}`;
  }
}

export const GitHubCliError = Schema.Union([
  GitHubCliUnavailableError,
  GitHubCliAuthenticationError,
  GitHubCliRateLimitError,
  GitHubPullRequestNotFoundError,
  GitHubCliCommandError,
  GitHubCliHostDisabledError,
  GitHubCliSecretUnresolvedError,
  GitHubPullRequestListDecodeError,
  GitHubChangeRequestListDecodeError,
  GitHubPullRequestDecodeError,
  GitHubRepositoryDecodeError,
]);
export type GitHubCliError = typeof GitHubCliError.Type;

export const isGitHubCliError = Schema.is(GitHubCliError);

export function fromVcsError(
  context: {
    readonly command: "gh";
    readonly cwd: string;
  },
  error: VcsError,
): GitHubCliError {
  if (
    error._tag === "VcsProcessSpawnError" &&
    error.cause instanceof PlatformError.PlatformError &&
    error.cause.reason._tag === "NotFound" &&
    error.cause.reason.module === "ChildProcess" &&
    error.cause.reason.method === "spawn"
  ) {
    return new GitHubCliUnavailableError({ ...context, cause: error });
  }

  if (error._tag === "VcsProcessExitError") {
    if (error.failureKind === "authentication") {
      return new GitHubCliAuthenticationError({ ...context, cause: error });
    }
    if (error.failureKind === "rate-limited") {
      return new GitHubCliRateLimitError({ ...context, cause: error });
    }
    if (error.failureKind === "not-found") {
      return new GitHubPullRequestNotFoundError({ ...context, cause: error });
    }
  }

  return new GitHubCliCommandError({ ...context, cause: error });
}

export interface GitHubPullRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly state?: "open" | "closed" | "merged";
  readonly isDraft?: boolean;
  readonly closedAt?: string | null;
  readonly mergedAt?: string | null;
  readonly updatedAt?: string;
  readonly isCrossRepository?: boolean | undefined;
  readonly headRepositoryNameWithOwner?: string | null | undefined;
  readonly headRepositoryOwnerLogin?: string | null | undefined;
  readonly reviewDecision?: "approved" | "changes_requested" | "review_required" | null | undefined;
  readonly checksState?: "passing" | "failing" | "pending" | null | undefined;
  readonly mergeability?: "mergeable" | "conflicting" | "unknown" | null | undefined;
}

function pullRequestSummary(input: NormalizedGitHubPullRequestRecord): GitHubPullRequestSummary {
  const { updatedAt, ...summary } = input;
  return {
    ...summary,
    ...(Option.isSome(updatedAt) ? { updatedAt: DateTime.formatIso(updatedAt.value) } : {}),
  };
}

export interface GitHubRepositoryCloneUrls {
  readonly nameWithOwner: string;
  readonly url: string;
  readonly sshUrl: string;
}

type GitHubExecuteOutput = VcsProcess.VcsProcessOutput & {
  readonly conditionalResponse?: {
    readonly status: number;
    readonly etag: string | undefined;
    readonly hasNextPage: boolean;
  };
};

export class GitHubCli extends Context.Service<
  GitHubCli,
  {
    readonly execute: (input: {
      readonly cwd: string;
      readonly args: ReadonlyArray<string>;
      readonly timeoutMs?: number;
      /** Piped to the child's stdin, for payloads that must never appear in argv. */
      readonly stdin?: string;
      readonly env?: NodeJS.ProcessEnv;
      readonly maxOutputBytes?: number;
      readonly rateLimitHost?: string;
      readonly allowReserve?: boolean;
      readonly acceptNotModified?: boolean;
      /** Opt-in for an internal, explicit-host GET whose CLI fallback is in args. */
      readonly restRead?: {
        readonly host: string;
        readonly path: string;
        readonly accept?: "application/vnd.github.diff";
        readonly conditional?: {
          readonly etag?: string | undefined;
          readonly headersOnly: boolean;
        };
      };
      /** Explicit token read for a caller that has already pinned its host credential. */
      readonly graphqlRead?: {
        readonly host: string;
        readonly query: string;
        readonly variables: Readonly<Record<string, unknown>>;
        readonly ignoreMissingPath?: string | undefined;
      };
      /** GraphQL writes are direct only with an explicitly pinned credential. */
      readonly graphqlMutation?: {
        readonly host: string;
        readonly query: string;
        readonly variables: Readonly<Record<string, unknown>>;
      };
      /** Posts only to the workflow approval endpoint with a pinned host credential. */
      readonly workflowApproval?: {
        readonly host: string;
        readonly repository: string;
        readonly runId: number;
      };
      /** Posts one complete review with a pinned host credential. The JSON body comes from stdin. */
      readonly reviewSubmission?: {
        readonly host: string;
        readonly repository: string;
        readonly number: number;
      };
      /** Adds labels or removes one named label with a pinned host credential. */
      readonly labelMutation?: {
        readonly host: string;
        readonly repository: string;
        readonly number: number;
        readonly removeLabel?: string;
      };
    }) => Effect.Effect<GitHubExecuteOutput, GitHubCliError>;

    readonly listOpenPullRequests: (input: {
      readonly cwd: string;
      readonly headSelector: string;
      readonly limit?: number;
      readonly rateLimitHost?: string;
    }) => Effect.Effect<ReadonlyArray<GitHubPullRequestSummary>, GitHubCliError>;

    /**
     * Pull requests whose head is `headSelector`, in the repository `gh pr list` would read in
     * `cwd`. Lookups on one repository that arrive together share one GraphQL document; a
     * checkout whose repository gh could pick another way is asked through `gh pr list`.
     */
    readonly listPullRequestsByHead: (input: {
      readonly cwd: string;
      readonly headSelector: string;
      readonly state: "open" | "closed" | "merged" | "all";
      readonly limit: number;
      /** The checkout's GitHub host. Without it the lookup is not batched. */
      readonly rateLimitHost?: string;
    }) => Effect.Effect<ReadonlyArray<NormalizedGitHubPullRequestRecord>, GitHubCliError>;

    readonly getPullRequest: (input: {
      readonly cwd: string;
      readonly reference: string;
      readonly rateLimitHost?: string;
    }) => Effect.Effect<GitHubPullRequestSummary, GitHubCliError>;

    readonly getRepositoryCloneUrls: (input: {
      readonly cwd: string;
      readonly repository: string;
    }) => Effect.Effect<GitHubRepositoryCloneUrls, GitHubCliError>;

    readonly createRepository: (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly visibility: SourceControlRepositoryVisibility;
    }) => Effect.Effect<GitHubRepositoryCloneUrls, GitHubCliError>;

    readonly createPullRequest: (input: {
      readonly cwd: string;
      readonly baseBranch: string;
      readonly headSelector: string;
      readonly title: string;
      readonly bodyFile: string;
    }) => Effect.Effect<void, GitHubCliError>;

    readonly getDefaultBranch: (input: {
      readonly cwd: string;
      readonly rateLimitHost?: string;
    }) => Effect.Effect<string | null, GitHubCliError>;

    readonly checkoutPullRequest: (input: {
      readonly cwd: string;
      readonly reference: string;
      readonly force?: boolean;
    }) => Effect.Effect<void, GitHubCliError>;
  }
>()("t3/sourceControl/GitHubCli") {}

const RawGitHubRepositoryCloneUrlsSchema = Schema.Struct({
  nameWithOwner: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  sshUrl: TrimmedNonEmptyString,
});
const decodeRawGitHubRepositoryCloneUrls = Schema.decodeEffect(
  Schema.fromJsonString(RawGitHubRepositoryCloneUrlsSchema),
);

const decodeRestRepository = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      full_name: TrimmedNonEmptyString,
      html_url: TrimmedNonEmptyString,
      ssh_url: TrimmedNonEmptyString,
    }),
  ),
);

function explicitGitHubRepository(repository: string) {
  const value = repository.trim();
  const url = URL.parse(value);
  if (
    url !== null &&
    (url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash)
  )
    return null;
  const [host, owner, rawName, ...rest] = (url ? `${url.host}${url.pathname}` : value)
    .replace(/\/$/, "")
    .split("/");
  const name = rawName?.replace(/\.git$/i, "");
  if (
    !host ||
    !GitHubCredentials.isGitHubHost(host) ||
    !owner ||
    !/^[a-z0-9-]+$/i.test(owner) ||
    !name ||
    !/^[\w.-]+$/.test(name) ||
    name === "." ||
    name === ".." ||
    rest.length > 0
  ) {
    return null;
  }
  return { host: GitHubCredentials.normalizeGitHubHost(host), path: `repos/${owner}/${name}` };
}

function normalizeRepositoryCloneUrls(
  raw: Schema.Schema.Type<typeof RawGitHubRepositoryCloneUrlsSchema>,
): GitHubRepositoryCloneUrls {
  return {
    nameWithOwner: raw.nameWithOwner,
    url: raw.url,
    sshUrl: raw.sshUrl,
  };
}

/**
 * `gh repo create` prints the canonical URL of the new repository on stdout
 * (e.g. `https://github.com/owner/repo`). Reading it back here avoids a
 * follow-up `gh repo view`, which can race GitHub's GraphQL eventual
 * consistency window and falsely report the just-created repo as missing.
 */
function deriveRepositoryCloneUrlsFromCreateOutput(
  stdout: string,
  repository: string,
): GitHubRepositoryCloneUrls {
  const fallbackHost = "github.com";
  const match = stdout.match(/https?:\/\/[^\s]+/);
  if (match) {
    const cleaned = match[0].replace(/\.git$/, "");
    try {
      const parsed = new URL(cleaned);
      const pathname = parsed.pathname.replace(/^\/+|\/+$/g, "");
      const segments = pathname.split("/").filter(Boolean);
      if (segments.length === 2) {
        const nameWithOwner = `${segments[0]}/${segments[1]}`;
        return {
          nameWithOwner,
          url: `${parsed.origin}/${nameWithOwner}`,
          sshUrl: `git@${parsed.host}:${nameWithOwner}.git`,
        };
      }
    } catch {
      // Fall through to the input-derived defaults below.
    }
  }
  return {
    nameWithOwner: repository,
    url: `https://${fallbackHost}/${repository}`,
    sshUrl: `git@${fallbackHost}:${repository}.git`,
  };
}

type PullRequestListState = "open" | "closed" | "merged" | "all";

const PULL_REQUEST_LIST_JSON_FIELDS =
  "number,title,url,baseRefName,headRefName,state,isDraft,mergedAt,closedAt,updatedAt,isCrossRepository,headRepository,headRepositoryOwner";
/** The `gh pr list --json` fields above, as GraphQL selects them. */
const PULL_REQUEST_NODE_SELECTION =
  "number title url baseRefName headRefName state isDraft mergedAt closedAt updatedAt isCrossRepository headRepository { name nameWithOwner } headRepositoryOwner { login }";
const GRAPHQL_STATES: Record<PullRequestListState, ReadonlyArray<string>> = {
  open: ["OPEN"],
  closed: ["CLOSED"],
  merged: ["MERGED"],
  all: ["OPEN", "CLOSED", "MERGED"],
};
/**
 * Head lookups per GraphQL document. A document of a hundred costs one point, the same as one
 * `gh pr list`, but half that keeps each answer near half a second.
 */
const HEAD_LOOKUPS_PER_DOCUMENT = 50;
/**
 * How long a head lookup waits for company. Branch discovery reaches GitHub only after each
 * branch's own git reads, so lookups started together arrive tens of milliseconds apart.
 */
const HEAD_LOOKUP_BATCH_WINDOW = "50 millis";
/** A full document is 5,000 rows of well under 2 KB each. */
const HEAD_LOOKUP_MAX_OUTPUT_BYTES = 16_000_000;
const RATE_LIMIT_READING = "query { rateLimit { cost limit remaining resetAt } }";

class PullRequestsByHeadRead extends Request.Class<
  {
    readonly cwd: string;
    readonly host: string;
    readonly owner: string;
    readonly name: string;
    readonly headRefName: string;
    readonly state: PullRequestListState;
    readonly limit: number;
    readonly credentialScope: string;
  },
  ReadonlyArray<NormalizedGitHubPullRequestRecord>,
  GitHubCliError
> {}

const GraphQlVariables = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);
/** A GraphQL request body for `gh api graphql --input -`. */
const encodeGraphQlRequest = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ query: Schema.String, variables: GraphQlVariables })),
);

/** One aliased `pullRequests` connection per lookup, each head and state passed as a variable. */
function buildPullRequestsByHeadQuery(
  lookups: ReadonlyArray<Pick<PullRequestsByHeadRead, "headRefName" | "state" | "limit">>,
): { readonly document: string; readonly variables: typeof GraphQlVariables.Type } {
  const variables: Record<string, string | ReadonlyArray<string>> = {};
  const declarations: string[] = ["$owner: String!", "$name: String!"];
  const selections: string[] = [];
  for (const [index, lookup] of lookups.entries()) {
    variables[`h${index}`] = lookup.headRefName;
    variables[`s${index}`] = GRAPHQL_STATES[lookup.state];
    declarations.push(`$h${index}: String!`, `$s${index}: [PullRequestState!]`);
    // `gh pr list` orders the same way, so a head with more matches than the limit keeps the
    // same rows.
    selections.push(
      `    h${index}: pullRequests(headRefName: $h${index}, states: $s${index}, first: ${lookup.limit}, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${PULL_REQUEST_NODE_SELECTION} } }`,
    );
  }
  return {
    document: `query PullRequestsByHead(${declarations.join(", ")}) {\n  repository(owner: $owner, name: $name) {\n${selections.join("\n")}\n  }\n}`,
    variables,
  };
}

/** The reset time of a `rateLimit` reading, which sets when the next one is due. */
const decodeRateLimitReading = (raw: string) =>
  Result.map(
    decodeJsonResult(
      Schema.Struct({
        data: Schema.Struct({ rateLimit: Schema.Struct({ resetAt: Schema.String }) }),
      }),
    )(raw),
    (reading) => reading.data.rateLimit.resetAt,
  );

const decodePullRequestsByHead = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Record(
        Schema.String,
        Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })),
      ),
    }),
  }),
);

/**
 * The repository `gh pr list` reads in a checkout, picked the way gh picks one without a
 * prompt: the remote `gh repo set-default` marked, else the first of upstream, github, origin
 * (in any case), else the only remote. `remotes` is `git remote -v` output and `resolved` is the output of
 * `git config --get-regexp '^remote\..*\.gh-resolved$'`.
 *
 * Null whenever gh might weigh the remotes differently: a remote on another host or under an
 * SSH alias, more than one mark, or several remotes with none of those names. Callers then
 * ask gh itself.
 */
export function selectGitHubBaseRepository(input: {
  readonly remotes: string;
  readonly resolved: string;
  readonly host: string;
}): { readonly owner: string; readonly name: string } | null {
  const host = input.host.toLowerCase();
  const repositories = new Map<string, { readonly owner: string; readonly name: string }>();
  for (const line of input.remotes.split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/u.exec(line.trim());
    if (!match) continue;
    const [remoteHost, owner, name, ...rest] = normalizeGitRemoteUrl(match[2]!).split("/");
    if (remoteHost !== host || !owner || !name || rest.length > 0) return null;
    repositories.set(match[1]!, { owner, name });
  }
  const marks = input.resolved
    .split("\n")
    .map((line) => /^remote\.(.+)\.gh-resolved\s+(\S+)$/u.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null && repositories.has(match[1]!));
  if (marks.length > 1) return null;
  const [mark] = marks;
  if (mark) {
    if (mark[2] === "base") return repositories.get(mark[1]!) ?? null;
    const [owner, name, ...rest] = mark[2]!.toLowerCase().split("/");
    return owner && name && rest.length === 0 ? { owner, name } : null;
  }
  // gh sorts remotes by these names, case-insensitively, and takes the first. A tie for the
  // top place has no defined winner.
  const score = (remoteName: string) =>
    ["origin", "github", "upstream"].indexOf(remoteName.toLowerCase()) + 1;
  const ranked = [...repositories.entries()].toSorted(
    ([left], [right]) => score(right) - score(left),
  );
  const [top, next] = ranked;
  return top !== undefined && (next === undefined || score(top[0]) > score(next[0]))
    ? top[1]
    : null;
}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const process = yield* VcsProcess.VcsProcess;
  const budget = yield* GitHubGraphQlBudget.GitHubGraphQlBudget;
  const limits = yield* SourceControlRateLimit.SourceControlRateLimit;
  const directRequests = yield* Semaphore.make(4);
  const credentials = yield* Effect.serviceOption(GitHubCredentials.GitHubCredentials).pipe(
    Effect.flatMap((existing) =>
      Option.isSome(existing) ? Effect.succeed(existing.value) : GitHubCredentials.make,
    ),
  );

  const mapCredentialError = (
    cwd: string,
    error: GitHubCredentials.GitHubCredentialError | SettingsSecretUnresolvedError,
  ): GitHubCliError => {
    switch (error._tag) {
      case "GitHubHostDisabledError":
        return new GitHubCliHostDisabledError({
          command: "gh",
          cwd,
          host: error.host,
          cause: error,
        });
      case "SettingsSecretUnresolvedError":
        return new GitHubCliSecretUnresolvedError({
          command: "gh",
          cwd,
          provider: error.provider,
          cause: error,
        });
      case "GitHubCliMissingError":
        return new GitHubCliUnavailableError({ command: "gh", cwd, cause: error });
      case "GitHubNotSignedInError":
        return new GitHubCliAuthenticationError({ command: "gh", cwd, cause: error });
      default:
        return new GitHubCliCommandError({ command: "gh", cwd, cause: error });
    }
  };

  const git = (cwd: string, args: ReadonlyArray<string>) =>
    process.run({
      operation: "GitHubCli.baseRepository",
      command: "git",
      args,
      cwd,
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    });

  /** The repository gh reads in `cwd`, or null when gh could pick it another way. */
  const resolveBaseRepository = (cwd: string, host: string) =>
    globalThis.process.env.GH_REPO
      ? Effect.succeed(null)
      : Effect.all([
          git(cwd, ["remote", "-v"]),
          git(cwd, ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"]),
        ]).pipe(
          Effect.map(([remotes, resolved]) =>
            remotes.exitCode === 0
              ? selectGitHubBaseRepository({
                  remotes: remotes.stdout,
                  resolved: resolved.exitCode === 0 ? resolved.stdout : "",
                  host,
                })
              : null,
          ),
          Effect.orElseSucceed(() => null),
        );

  const resolveCwdHost = (cwd: string): Effect.Effect<string | null> => {
    const ghRepo = globalThis.process.env.GH_REPO?.trim() ?? "";
    if (ghRepo.length > 0) {
      const parts = ghRepo.split("/");
      if (parts.length === 3 && parts[0]) return Effect.succeed(parts[0].toLowerCase());
      if (parts.length === 2) return Effect.succeed(GitHubCredentials.DEFAULT_GITHUB_HOST);
    }
    return Effect.all([
      git(cwd, ["remote", "-v"]),
      git(cwd, ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"]),
    ]).pipe(
      Effect.map(([remotes, resolved]) => {
        if (remotes.exitCode !== 0) return null;
        const resolvedNames = new Set<string>();
        if (resolved.exitCode === 0) {
          for (const line of resolved.stdout.split(/\r?\n/)) {
            const match = /^remote\.(.+)\.gh-resolved\s+\S+$/.exec(line.trim());
            if (match?.[1]) resolvedNames.add(match[1]);
          }
        }
        let preferredHost: string | null = null;
        for (const line of remotes.stdout.split(/\r?\n/)) {
          const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
          if (!match?.[1] || !match[2]) continue;
          const normalizedUrl = normalizeGitRemoteUrl(match[2]);
          const host = normalizedUrl
            ? (URL.parse(normalizedUrl)?.host.toLowerCase() ?? null)
            : null;
          if (host === null || !GitHubCredentials.isGitHubHost(host)) continue;
          if (resolvedNames.has(match[1])) return host;
          if (match[1] === "origin") preferredHost = host;
          else if (preferredHost === null) preferredHost = host;
        }
        return preferredHost;
      }),
      Effect.orElseSucceed(() => null),
    );
  };

  interface ResolvedInvocationAuth {
    readonly targetHost?: string;
    readonly token?: string;
    readonly credentialFingerprint?: string;
  }

  const resolveInvocationAuth = (input: {
    readonly cwd: string;
    readonly args: ReadonlyArray<string>;
    readonly env?: NodeJS.ProcessEnv;
    readonly rateLimitHost?: string;
    readonly restRead?: { readonly host: string };
  }): Effect.Effect<ResolvedInvocationAuth, GitHubCliError> =>
    Effect.gen(function* () {
      const credential = yield* PinnedGitHubCredential;
      if (credential !== null && !targetsVerifiedHost(input.args, credential.host)) {
        return yield* new GitHubCliCommandError({
          command: "gh",
          cwd: input.cwd,
          cause: new Error("The GitHub command does not target the verified credential's host."),
        });
      }

      const [settings, processEnv] = yield* Effect.all([
        credentials.settings(),
        HostProcessEnvironment,
      ]);

      const explicitHosts = commandHosts(input.args).filter(
        (host): host is string => host !== null,
      );
      const uniqueExplicit = new Set(explicitHosts);
      for (const host of uniqueExplicit) {
        if (!GitHubCredentials.isGitHubHostEnabled(settings, host)) {
          return yield* new GitHubCliHostDisabledError({
            command: "gh",
            cwd: input.cwd,
            host,
            cause: new GitHubCredentials.GitHubHostDisabledError({ host }),
          });
        }
      }

      if (credential !== null) {
        if (!GitHubCredentials.isGitHubHostEnabled(settings, credential.host)) {
          return yield* new GitHubCliHostDisabledError({
            command: "gh",
            cwd: input.cwd,
            host: credential.host,
            cause: new GitHubCredentials.GitHubHostDisabledError({ host: credential.host }),
          });
        }
        return {
          targetHost: credential.host,
          token: Redacted.value(credential.token),
          credentialFingerprint: credential.credentialFingerprint,
        };
      }

      const hasAnySettings =
        Object.keys(settings.hosts ?? {}).length > 0 ||
        Object.keys(settings.tokens ?? {}).length > 0;

      let candidateHost: string | undefined;
      if (uniqueExplicit.size === 1) {
        [candidateHost] = uniqueExplicit;
      } else if (uniqueExplicit.size === 0) {
        const hint =
          input.rateLimitHost?.trim() || input.env?.GH_HOST?.trim() || processEnv.GH_HOST?.trim();
        if (hint && hint.length > 0) {
          candidateHost = GitHubCredentials.normalizeGitHubHost(hint);
        } else if (hasAnySettings) {
          candidateHost =
            (yield* resolveCwdHost(input.cwd)) ?? GitHubCredentials.DEFAULT_GITHUB_HOST;
        }
      }

      if (candidateHost !== undefined) {
        if (!GitHubCredentials.isGitHubHostEnabled(settings, candidateHost)) {
          return yield* new GitHubCliHostDisabledError({
            command: "gh",
            cwd: input.cwd,
            host: candidateHost,
            cause: new GitHubCredentials.GitHubHostDisabledError({ host: candidateHost }),
          });
        }
        const implicitRepoSelector =
          input.args[0] === "repo" &&
          input.args[1] === "view" &&
          input.args[2] !== undefined &&
          !input.args[2].startsWith("-") &&
          (explicitGitHubRepository(input.args[2])?.host !== candidateHost ||
            !targetsVerifiedHost(input.args, candidateHost));
        if (
          !implicitRepoSelector &&
          GitHubCredentials.hasExplicitGitHubHostSetting(settings, candidateHost) &&
          (uniqueExplicit.size === 0 ||
            (uniqueExplicit.size === 1 && targetsVerifiedHost(input.args, candidateHost)) ||
            (input.args[0] === "auth" && input.args[1] === "token"))
        ) {
          const resolved = yield* credentials
            .get(candidateHost)
            .pipe(Effect.mapError((error) => mapCredentialError(input.cwd, error)));
          return {
            targetHost: resolved.host,
            token: Redacted.value(resolved.token),
            credentialFingerprint: resolved.credentialFingerprint,
          };
        }
        if (input.restRead?.host === candidateHost) {
          const env = GitHubCredentials.environmentGitHubToken(candidateHost, processEnv);
          if (env !== undefined) {
            return {
              targetHost: candidateHost,
              token: env.token,
              credentialFingerprint: GitHubCredentials.fingerprintGitHubToken(env.token),
            };
          }
        }
      }

      return candidateHost === undefined ? {} : { targetHost: candidateHost };
    });

  const requestDirect = (
    input: Parameters<GitHubCli["Service"]["execute"]>[0],
    target:
      | NonNullable<typeof input.restRead | typeof input.graphqlRead>
      | {
          readonly host: string;
          readonly path: string;
          readonly method: "POST" | "DELETE";
          readonly body?: string;
          readonly label?: string;
        },
    token: string,
    credentialFingerprint: string,
  ): Effect.Effect<GitHubExecuteOutput, GitHubCliError> =>
    Effect.gen(function* () {
      const context = { command: "gh" as const, cwd: input.cwd, cause: undefined };
      const key = { provider: "github" as const, host: target.host };
      const conditional = "conditional" in target ? target.conditional : undefined;
      const method = "method" in target ? target.method : undefined;
      const allowPaused = input.allowReserve ?? (yield* AllowGitHubReserve);
      const lease = yield* limits.check(key, { allowPaused });
      const response = yield* Effect.tryPromise({
        try: (signal) => {
          const request = {
            ...target,
            token,
            signal,
            timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
            maxResponseBytes: input.maxOutputBytes ?? VcsProcess.DEFAULT_MAX_OUTPUT_BYTES,
          };
          return "query" in target
            ? githubGraphqlResponse({
                ...request,
                query: target.query,
                variables: target.variables,
              })
            : githubRestResponse({
                ...request,
                path: target.path,
                method,
                body: "body" in target ? target.body : undefined,
                label: "label" in target ? target.label : undefined,
                accept: "accept" in target ? target.accept : undefined,
                ifNoneMatch: conditional?.etag,
                discardSuccessBody: method !== undefined || conditional?.headersOnly,
              });
        },
        catch: () => new GitHubCliCommandError(context),
      });
      const { status, headers } = response;
      const graphqlDocument =
        "query" in target ? Option.getOrUndefined(decodeGraphqlDocument(response.text)) : undefined;
      const graphqlErrors =
        "query" in target
          ? (graphqlDocument?.errors?.filter(
              (error) =>
                error.type !== "NOT_FOUND" ||
                target.ignoreMissingPath === undefined ||
                error.path?.join(".") !== target.ignoreMissingPath,
            ) ?? [])
          : [];
      if (
        status === 429 ||
        graphqlErrors.some((error) => error.type === "RATE_LIMITED") ||
        (status === 403 &&
          (headers.get("x-ratelimit-remaining") === "0" ||
            headers.has("retry-after") ||
            /rate limit|abuse detection mechanism/i.test(response.text)))
      ) {
        const now = yield* Clock.currentTimeMillis;
        const reset = Number(headers.get("x-ratelimit-reset")) * 1_000;
        const retryAt =
          SourceControlRateLimit.retryAtFromHeader(headers.get("retry-after") ?? undefined, now) ??
          (Number.isFinite(reset) && reset > now ? reset : undefined);
        yield* limits.recordRateLimit({ ...key, lease, retryAt });
        return yield* new GitHubCliRateLimitError({
          ...context,
          ...(retryAt === undefined ? {} : { retryAt }),
        });
      }
      if (status === 401) return yield* new GitHubCliAuthenticationError(context);
      if (
        (status === 404 && input.args[0] !== "repo") ||
        (graphqlErrors.length > 0 && graphqlErrors.every((error) => error.type === "NOT_FOUND"))
      ) {
        return yield* new GitHubPullRequestNotFoundError(context);
      }
      if ((status < 200 || status >= 300) && !(status === 304 && conditional?.etag)) {
        return yield* new GitHubCliCommandError({ ...context, httpStatus: status });
      }
      if (
        "query" in target &&
        (graphqlErrors.length > 0 || response.truncated || response.invalidUtf8)
      ) {
        return yield* new GitHubCliCommandError(context);
      }
      if (input.graphqlMutation !== undefined) {
        const data = graphqlDocument?.data;
        if (
          typeof data !== "object" ||
          data === null ||
          Array.isArray(data) ||
          Object.keys(data).length === 0 ||
          Object.values(data).some((value) => value == null)
        ) {
          return yield* new GitHubCliCommandError(context);
        }
      }
      yield* limits.recordSuccess({ ...key, lease });
      return {
        exitCode: ChildProcessSpawner.ExitCode(0),
        stdout: response.text,
        stderr: "",
        stdoutTruncated: response.truncated,
        stdoutInvalidUtf8: response.invalidUtf8,
        stderrTruncated: false,
        ...(conditional === undefined
          ? {}
          : {
              conditionalResponse: {
                status,
                etag: headers.get("etag")?.trim(),
                hasNextPage: /\brel="next"/i.test(headers.get("link") ?? ""),
              },
            }),
      };
    }).pipe(
      directRequests.withPermit,
      Effect.provideService(SourceControlRateLimit.CredentialScope, credentialFingerprint),
      Effect.catchTag("SourceControlRateLimitPausedError", (cause) =>
        Effect.fail(
          new GitHubCliRateLimitError({
            command: "gh",
            cwd: input.cwd,
            retryAt: cause.retryAt,
            cause,
          }),
        ),
      ),
    );

  const runWithResolvedAuth = (
    input: Parameters<GitHubCli["Service"]["execute"]>[0],
    auth: ResolvedInvocationAuth,
  ): Effect.Effect<VcsProcess.VcsProcessOutput, GitHubCliError> =>
    Effect.gen(function* () {
      if (auth.token !== undefined && input.args[0] === "auth" && input.args[1] === "token") {
        return {
          exitCode: 0,
          stdout: `${auth.token}\n`,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        } as unknown as VcsProcess.VcsProcessOutput;
      }
      const token = auth.token;
      const host = auth.targetHost;
      const env =
        token === undefined || host === undefined
          ? input.env
          : {
              ...input.env,
              GH_HOST: host,
              GH_TOKEN: token,
              GITHUB_TOKEN: token,
              GH_ENTERPRISE_TOKEN: token,
              GITHUB_ENTERPRISE_TOKEN: token,
              GH_DEBUG: "",
            };
      // Plain `gh api graphql` reads go over the in-process connection: starting `gh` costs
      // ~0.35s a call, and a page makes several. Anything it cannot reproduce exactly, and any
      // GraphQL error, returns null here and runs through the CLI below as it always did.
      const directBody =
        input.acceptNotModified === true
          ? null
          : yield* Effect.promise(() =>
              directGraphqlFromGhArgs({
                cwd: input.cwd,
                args: input.args,
                stdin: input.stdin,
                targetHost: host,
                ...(token === undefined ? {} : { token }),
              }),
            );
      if (directBody !== null) {
        return {
          exitCode: 0,
          stdout: directBody,
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        } as unknown as VcsProcess.VcsProcessOutput;
      }
      const result = yield* process
        .run({
          operation: "GitHubCli.execute",
          command: "gh",
          args: input.args,
          cwd: input.cwd,
          timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          ...(input.acceptNotModified ? { allowNonZeroExit: true } : {}),
          ...(input.stdin !== undefined ? { stdin: input.stdin } : {}),
          ...(env !== undefined ? { env } : {}),
          ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
        })
        .pipe(Effect.mapError((error) => fromVcsError({ command: "gh", cwd: input.cwd }, error)));
      if (result.exitCode !== 0 && input.acceptNotModified) {
        const status = /^HTTP\/\S+ (\d+)/.exec(result.stdout)?.[1];
        if (status !== "304" || !input.args.includes("--include")) {
          const context = { command: "gh" as const, cwd: input.cwd, cause: undefined };
          const headers = result.stdout.split(/\r?\n\r?\n/, 1)[0] ?? "";
          const header = (name: string) =>
            new RegExp(`^${name}:\\s*(.*)$`, "im").exec(headers)?.[1]?.trim();
          if (
            status === "429" ||
            (status === "403" &&
              (header("x-ratelimit-remaining") === "0" ||
                header("retry-after") !== undefined ||
                /rate limit/i.test(result.stderr)))
          ) {
            const now = DateTime.toEpochMillis(yield* DateTime.now);
            const reset = Number(header("x-ratelimit-reset")) * 1_000;
            const retryAt =
              SourceControlRateLimit.retryAtFromHeader(header("retry-after"), now) ??
              (Number.isFinite(reset) && reset > now ? reset : undefined);
            return yield* new GitHubCliRateLimitError({
              ...context,
              ...(retryAt === undefined ? {} : { retryAt }),
            });
          }
          if (status === "401") return yield* new GitHubCliAuthenticationError(context);
          return yield* new GitHubCliCommandError({
            ...context,
            ...(status === undefined ? {} : { httpStatus: Number(status) }),
          });
        }
      }
      return result;
    });

  const executeRaw: GitHubCli["Service"]["execute"] = Effect.fn("GitHubCli.executeRaw")(
    function* (input) {
      const auth = yield* resolveInvocationAuth(input);
      return yield* runWithResolvedAuth(input, auth);
    },
  );

  /**
   * A GraphQL `rateLimit` reading per host and credential, so the budget knows the balance
   * before reads that cannot report their own cost (`gh pr list`). GraphQL documents keep it
   * current in between. Each reading costs one point and is redone at the reset, or after ten
   * minutes so a `gh auth switch` is not priced against the old account for a whole hour.
   */
  const budgetReading = yield* Cache.makeWith(
    (key: string) => {
      const host = key.split("\0")[0]!;
      return executeRaw({
        cwd: globalThis.process.cwd(),
        args: ["api", "graphql", "--hostname", host, "-f", `query=${RATE_LIMIT_READING}`],
      }).pipe(
        Effect.tap((result) => budget.observe(host, result.stdout)),
        Effect.flatMap((result) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((now) => {
              const resetAtMs = Date.parse(
                decodeRateLimitReading(result.stdout).pipe(
                  Result.match({ onFailure: () => "", onSuccess: (reading) => reading }),
                ),
              );
              // A reset that is missing or already past (a skewed clock) waits a minute, so a
              // bad reading cannot ask again on every read.
              return Duration.millis(
                Number.isFinite(resetAtMs) && resetAtMs > now
                  ? Math.min(resetAtMs - now, 600_000)
                  : 60_000,
              );
            }),
          ),
        ),
      );
    },
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? exit.value : Duration.minutes(1)),
    },
  );

  /**
   * Runs a GraphQL-priced read under its host's pause and the GraphQL budget. `run` receives
   * the document with `rateLimit` added, so a GraphQL read can report what it spent; a CLI read
   * ignores it and is priced at one point.
   */
  const guardedRead = <A>(input: {
    readonly cwd: string;
    readonly host: string;
    readonly document: string;
    readonly allowReserve: boolean;
    readonly credentialFingerprint?: string;
    readonly run: (document: string) => Effect.Effect<A, GitHubCliError>;
  }) =>
    Effect.gen(function* () {
      const credential = yield* PinnedGitHubCredential;
      const key = { provider: "github" as const, host: input.host };
      const guarded = Effect.gen(function* () {
        const lease = yield* limits.check(
          key,
          input.allowReserve ? { allowPaused: true } : undefined,
        );
        // A failed reading leaves the budget unknown; it never blocks the read itself.
        yield* Cache.get(
          budgetReading,
          `${input.host}\0${yield* SourceControlRateLimit.CredentialScope}`,
        ).pipe(Effect.ignore);
        return yield* budget
          .query(
            input.host,
            input.document,
            input.allowReserve ? { allowReserve: true } : undefined,
          )
          .pipe(
            Effect.flatMap(input.run),
            Effect.tap(() => limits.recordSuccess({ ...key, lease })),
            Effect.tapError((error) =>
              error._tag === "GitHubCliRateLimitError"
                ? limits.recordRateLimit({ ...key, lease })
                : Effect.void,
            ),
          );
      });
      return yield* guarded.pipe(
        Effect.provideService(
          SourceControlRateLimit.CredentialScope,
          credential?.credentialFingerprint ??
            input.credentialFingerprint ??
            (yield* SourceControlRateLimit.CredentialScope),
        ),
        Effect.catchTags({
          SourceControlRateLimitPausedError: (cause) =>
            Effect.fail(
              new GitHubCliRateLimitError({
                command: "gh",
                cwd: input.cwd,
                retryAt: cause.retryAt,
                cause,
              }),
            ),
        }),
      );
    });

  const execute: GitHubCli["Service"]["execute"] = Effect.fn("GitHubCli.execute")(
    function* (input) {
      const [command, action] = input.args;
      const graphqlMutation = input.graphqlMutation;
      const approval = input.workflowApproval;
      const review = input.reviewSubmission;
      const labels = input.labelMutation;
      const mutation = approval ?? review ?? labels;
      if (mutation !== undefined) {
        const credential = yield* PinnedGitHubCredential;
        const number = approval?.runId ?? review?.number ?? labels?.number;
        if (
          credential?.host !== mutation.host ||
          !/^[\w.-]+\/[\w.-]+$/.test(mutation.repository) ||
          mutation.repository.split("/").some((part) => part === "." || part === "..") ||
          number === undefined ||
          !Number.isSafeInteger(number) ||
          number <= 0 ||
          (review !== undefined && (approval !== undefined || input.stdin === undefined)) ||
          (labels !== undefined &&
            (approval !== undefined ||
              review !== undefined ||
              (labels.removeLabel === undefined
                ? input.stdin === undefined
                : input.stdin !== undefined ||
                  encodeGitHubLabelPathSegment(labels.removeLabel) === null))) ||
          input.graphqlRead !== undefined ||
          graphqlMutation !== undefined ||
          input.restRead !== undefined
        ) {
          return yield* new GitHubCliCommandError({
            command: "gh",
            cwd: input.cwd,
            cause: new Error("The GitHub write does not target a verified resource."),
          });
        }
      }
      if (graphqlMutation !== undefined) {
        const credential = yield* PinnedGitHubCredential;
        if (
          credential?.host !== graphqlMutation.host ||
          input.graphqlRead !== undefined ||
          input.restRead !== undefined
        ) {
          return yield* new GitHubCliCommandError({
            command: "gh",
            cwd: input.cwd,
            cause: new Error("The GitHub GraphQL mutation does not target the verified host."),
          });
        }
      }
      const target =
        approval !== undefined
          ? {
              host: approval.host,
              path: `repos/${approval.repository}/actions/runs/${approval.runId}/approve`,
              method: "POST" as const,
            }
          : review !== undefined
            ? {
                host: review.host,
                path: `repos/${review.repository}/pulls/${review.number}/reviews`,
                method: "POST" as const,
                ...(input.stdin === undefined ? {} : { body: input.stdin }),
              }
            : labels !== undefined
              ? {
                  host: labels.host,
                  path: `repos/${labels.repository}/issues/${labels.number}/labels`,
                  ...(labels.removeLabel === undefined
                    ? { method: "POST" as const, body: input.stdin! }
                    : { method: "DELETE" as const, label: labels.removeLabel }),
                }
              : (graphqlMutation ?? input.graphqlRead ?? input.restRead);
      if (
        target !== undefined &&
        (!GitHubCredentials.isGitHubHost(target.host) ||
          !targetsVerifiedHost(input.args, target.host) ||
          ((graphqlMutation !== undefined || input.graphqlRead !== undefined) &&
            (command !== "api" || action !== "graphql")))
      ) {
        return yield* new GitHubCliCommandError({
          command: "gh",
          cwd: input.cwd,
          cause: new Error("The GitHub request does not target the credential's host."),
        });
      }
      const auth = yield* resolveInvocationAuth(input);
      if (
        target !== undefined &&
        auth.targetHost === target.host &&
        auth.token !== undefined &&
        auth.credentialFingerprint !== undefined
      ) {
        return yield* requestDirect(input, target, auth.token, auth.credentialFingerprint);
      }
      if (
        input.graphqlRead !== undefined ||
        graphqlMutation !== undefined ||
        mutation !== undefined
      ) {
        return yield* new GitHubCliAuthenticationError({
          command: "gh",
          cwd: input.cwd,
          cause: undefined,
        });
      }
      if (
        !(
          (command === "pr" && (action === "list" || action === "view")) ||
          (command === "repo" && action === "view")
        )
      )
        return yield* runWithResolvedAuth(input, auth);
      const credential = yield* PinnedGitHubCredential;
      return yield* guardedRead({
        cwd: input.cwd,
        host: (
          auth.targetHost ??
          credential?.host ??
          commandHosts(input.args).find((host) => host !== null) ??
          input.rateLimitHost ??
          input.env?.GH_HOST ??
          globalThis.process.env.GH_HOST ??
          "github.com"
        ).toLowerCase(),
        document: "query {}",
        allowReserve: input.allowReserve ?? (yield* AllowGitHubReserve),
        ...(auth.credentialFingerprint === undefined
          ? {}
          : { credentialFingerprint: auth.credentialFingerprint }),
        run: () => runWithResolvedAuth(input, auth),
      });
    },
  );

  const listPullRequestsWithCli = (input: {
    readonly cwd: string;
    readonly headSelector: string;
    readonly state: PullRequestListState;
    readonly limit: number;
    readonly rateLimitHost?: string | undefined;
  }) =>
    execute({
      cwd: input.cwd,
      ...(input.rateLimitHost === undefined ? {} : { rateLimitHost: input.rateLimitHost }),
      args: [
        "pr",
        "list",
        "--head",
        input.headSelector,
        "--state",
        input.state,
        "--limit",
        String(input.limit),
        "--json",
        PULL_REQUEST_LIST_JSON_FIELDS,
      ],
    }).pipe(
      Effect.flatMap((result) => {
        const raw = result.stdout.trim();
        if (raw.length === 0) return Effect.succeed([]);
        const decoded = decodeGitHubPullRequestListJson(raw);
        return Result.isSuccess(decoded)
          ? Effect.succeed(decoded.success)
          : Effect.fail(
              new GitHubChangeRequestListDecodeError({
                command: "gh",
                cwd: input.cwd,
                cause: decoded.failure,
              }),
            );
      }),
    );

  const headResolver = RequestResolver.makeGrouped<PullRequestsByHeadRead, string>({
    key: ({ request, context }) =>
      JSON.stringify([
        request.host,
        request.owner,
        request.name,
        Context.getOrElse(context, PinnedGitHubCredential, () => null)?.credentialFingerprint ??
          request.credentialScope,
        Context.getOrElse(context, SourceControlRateLimit.CredentialScope, () => ""),
      ]),
    resolver: (entries) => {
      const [first] = entries;
      const { cwd, host, owner, name } = first.request;
      const query = buildPullRequestsByHeadQuery(entries.map((entry) => entry.request));
      const readCli = (entry: (typeof entries)[number]) =>
        listPullRequestsWithCli({
          cwd: entry.request.cwd,
          headSelector: entry.request.headRefName,
          state: entry.request.state,
          limit: entry.request.limit,
          rateLimitHost: entry.request.host,
        }).pipe(
          Effect.exit,
          Effect.map((exit) => entry.completeUnsafe(exit)),
        );
      return guardedRead({
        cwd,
        host,
        document: query.document,
        allowReserve: false,
        ...(first.request.credentialScope.length > 0
          ? { credentialFingerprint: first.request.credentialScope }
          : {}),
        run: (document) =>
          executeRaw({
            cwd,
            args: ["api", "graphql", "--hostname", host, "--input", "-"],
            // Up to 50 heads of 100 rows each. A default branch such as `main` can match a
            // hundred fork pull requests, so the 1 MB default would cut the answer short.
            maxOutputBytes: HEAD_LOOKUP_MAX_OUTPUT_BYTES,
            stdin: encodeGraphQlRequest({
              query: document,
              variables: { owner, name, ...query.variables },
            }),
          }).pipe(Effect.tap((result) => budget.observe(host, result.stdout))),
      }).pipe(
        Effect.flatMap((result) => {
          const decoded = decodePullRequestsByHead(result.stdout);
          if (!Result.isSuccess(decoded)) {
            return Effect.forEach(entries, readCli, { discard: true });
          }
          const aliases = decoded.success.data.repository;
          return Effect.forEach(
            entries,
            (entry, index) => {
              const alias = aliases[`h${index}`];
              if (alias == null) return readCli(entry);
              entry.completeUnsafe(Exit.succeed(decodeGitHubPullRequestEntries(alias.nodes)));
              return Effect.void;
            },
            { discard: true },
          );
        }),
        // A document GitHub refused as a whole (a renamed repository, a field an older
        // Enterprise host lacks) leaves each lookup to gh. A rate limit fails them all:
        // asking one at a time would only spend what the pause is saving.
        Effect.catchIf(
          (error) =>
            error._tag !== "GitHubCliRateLimitError" &&
            error._tag !== "GitHubCliHostDisabledError" &&
            error._tag !== "GitHubCliSecretUnresolvedError",
          () => Effect.forEach(entries, readCli, { discard: true }),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            for (const entry of entries) entry.completeUnsafe(Exit.failCause(cause));
          }),
        ),
      );
    },
  }).pipe(
    RequestResolver.setDelay(HEAD_LOOKUP_BATCH_WINDOW),
    RequestResolver.batchN(HEAD_LOOKUPS_PER_DOCUMENT),
  );

  const listPullRequestsByHead: GitHubCli["Service"]["listPullRequestsByHead"] = Effect.fn(
    "GitHubCli.listPullRequestsByHead",
  )(function* (input) {
    const host = input.rateLimitHost?.toLowerCase();
    const settings = yield* credentials.settings();
    if (host !== undefined && !GitHubCredentials.isGitHubHostEnabled(settings, host)) {
      return yield* new GitHubCliHostDisabledError({
        command: "gh",
        cwd: input.cwd,
        host,
        cause: new GitHubCredentials.GitHubHostDisabledError({ host }),
      });
    }
    const credential = yield* PinnedGitHubCredential;
    // `owner:branch` selectors and other hosts keep gh's own handling.
    const repository =
      host === undefined ||
      input.headSelector.includes(":") ||
      (credential !== null && credential.host !== host)
        ? null
        : yield* resolveBaseRepository(input.cwd, host);
    if (host === undefined || repository === null) {
      return yield* listPullRequestsWithCli(input);
    }
    const resolvedScope =
      credential?.credentialFingerprint ??
      (GitHubCredentials.hasExplicitGitHubHostSetting(settings, host)
        ? yield* credentials.get(host).pipe(
            Effect.map((resolved) => resolved.credentialFingerprint),
            Effect.mapError((error) => mapCredentialError(input.cwd, error)),
          )
        : "");
    return yield* Effect.request(
      new PullRequestsByHeadRead({
        cwd: input.cwd,
        host,
        owner: repository.owner,
        name: repository.name,
        headRefName: input.headSelector,
        state: input.state,
        limit: Math.min(Math.max(Math.trunc(input.limit), 1), 100),
        credentialScope: resolvedScope,
      }),
      headResolver,
    );
  });

  return GitHubCli.of({
    execute,
    listPullRequestsByHead,
    listOpenPullRequests: (input) =>
      execute({
        cwd: input.cwd,
        ...(input.rateLimitHost === undefined ? {} : { rateLimitHost: input.rateLimitHost }),
        allowReserve: true,
        args: [
          "pr",
          "list",
          "--head",
          input.headSelector,
          "--state",
          "open",
          "--limit",
          String(input.limit ?? 1),
          "--json",
          "number,title,url,baseRefName,headRefName,state,isDraft,mergedAt,closedAt,isCrossRepository,headRepository,headRepositoryOwner",
        ],
      }).pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((raw) =>
          raw.length === 0
            ? Effect.succeed([])
            : Effect.sync(() => decodeGitHubPullRequestListJson(raw)).pipe(
                Effect.flatMap((decoded) => {
                  if (!Result.isSuccess(decoded)) {
                    return Effect.fail(
                      new GitHubPullRequestListDecodeError({
                        command: "gh",
                        cwd: input.cwd,
                        cause: decoded.failure,
                      }),
                    );
                  }

                  return Effect.succeed(decoded.success.map(pullRequestSummary));
                }),
              ),
        ),
      ),
    getPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        ...(input.rateLimitHost === undefined ? {} : { rateLimitHost: input.rateLimitHost }),
        allowReserve: true,
        args: [
          "pr",
          "view",
          input.reference,
          "--json",
          "number,title,url,baseRefName,headRefName,state,isDraft,mergedAt,closedAt,updatedAt,isCrossRepository,headRepository,headRepositoryOwner,reviewDecision,mergeable,statusCheckRollup",
        ],
      }).pipe(
        Effect.map((result) => result.stdout.trim()),
        Effect.flatMap((raw) =>
          Effect.sync(() => decodeGitHubPullRequestJson(raw)).pipe(
            Effect.flatMap((decoded) => {
              if (!Result.isSuccess(decoded)) {
                return Effect.fail(
                  new GitHubPullRequestDecodeError({
                    command: "gh",
                    cwd: input.cwd,
                    cause: decoded.failure,
                  }),
                );
              }

              const readiness = decodePullRequestReadinessJson(raw);
              if (!Result.isSuccess(readiness)) {
                return Effect.fail(
                  new GitHubPullRequestDecodeError({
                    command: "gh",
                    cwd: input.cwd,
                    cause: readiness.failure,
                  }),
                );
              }
              return Effect.succeed({
                ...pullRequestSummary(decoded.success),
                ...readiness.success,
              });
            }),
          ),
        ),
      ),
    getRepositoryCloneUrls: (input) => {
      const args = ["repo", "view", input.repository, "--json", "nameWithOwner,url,sshUrl"];
      const target = explicitGitHubRepository(input.repository);
      const explicit = target !== null && targetsVerifiedHost(args, target.host);
      const read = Effect.gen(function* () {
        if (explicit) {
          const auth = yield* resolveInvocationAuth({ cwd: input.cwd, args, restRead: target });
          if (
            auth.targetHost === target.host &&
            auth.token !== undefined &&
            auth.credentialFingerprint !== undefined
          ) {
            const result = yield* requestDirect(
              { cwd: input.cwd, args },
              target,
              auth.token,
              auth.credentialFingerprint,
            );
            return yield* decodeRestRepository(result.stdout).pipe(
              Effect.map((repo) => ({
                nameWithOwner: repo.full_name,
                url: repo.html_url,
                sshUrl: repo.ssh_url,
              })),
            );
          }
        }
        // The quota probe must also have an explicit host before it can use a saved token.
        const result = yield* (explicit ? execute : executeRaw)({ cwd: input.cwd, args });
        return yield* decodeRawGitHubRepositoryCloneUrls(result.stdout).pipe(
          Effect.map(normalizeRepositoryCloneUrls),
        );
      });
      return read.pipe(
        Effect.catchTag("SchemaError", (cause) =>
          Effect.fail(new GitHubRepositoryDecodeError({ command: "gh", cwd: input.cwd, cause })),
        ),
      );
    },
    createRepository: (input) =>
      execute({
        cwd: input.cwd,
        args: ["repo", "create", input.repository, `--${input.visibility}`],
      }).pipe(
        Effect.map((result) =>
          deriveRepositoryCloneUrlsFromCreateOutput(result.stdout, input.repository),
        ),
      ),
    createPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        args: [
          "pr",
          "create",
          "--base",
          input.baseBranch,
          "--head",
          input.headSelector,
          "--title",
          input.title,
          "--body-file",
          input.bodyFile,
        ],
      }).pipe(Effect.asVoid),
    getDefaultBranch: (input) =>
      execute({
        cwd: input.cwd,
        ...(input.rateLimitHost === undefined ? {} : { rateLimitHost: input.rateLimitHost }),
        args: ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"],
      }).pipe(
        Effect.map((value) => {
          const trimmed = value.stdout.trim();
          return trimmed.length > 0 ? trimmed : null;
        }),
      ),
    checkoutPullRequest: (input) =>
      execute({
        cwd: input.cwd,
        args: ["pr", "checkout", input.reference, ...(input.force ? ["--force"] : [])],
      }).pipe(Effect.asVoid),
  });
});

export const layer = Layer.effect(GitHubCli, make).pipe(
  Layer.provideMerge(GitHubCredentials.layer),
  Layer.provideMerge(GitHubGraphQlBudget.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
