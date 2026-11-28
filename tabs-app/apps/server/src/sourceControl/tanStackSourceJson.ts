import type {
  PullRequestActor,
  PullRequestCheck,
  PullRequestChecksState,
  PullRequestReviewCommentDraft,
  PullRequestState,
} from "@tabs/contracts";
import { PositiveInt, NonNegativeInt, TrimmedNonEmptyString } from "@tabs/contracts";
import { TANSTACK_SOURCE_HOST } from "@tabs/shared/sourceControl";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { dedupeChecks } from "../pullRequest/pullRequestChecks.ts";
import type { ProviderChangeRequestStack } from "../pullRequest/PullRequestProvider.ts";

const EpochMillis = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }));
const Login = Schema.NullOr(TrimmedNonEmptyString);

export const User = Schema.Struct({ username: TrimmedNonEmptyString });
export const Repository = Schema.Struct({
  owner: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  defaultBranch: Schema.NullOr(TrimmedNonEmptyString),
  cloneUrl: Schema.optional(Schema.String),
});

export const Pull = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  state: Schema.Literals(["open", "closed", "merged"]),
  draft: Schema.Boolean,
  author: Login,
  labels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  head: TrimmedNonEmptyString,
  createdAt: EpochMillis,
});
export type Pull = typeof Pull.Type;
export const Pulls = Schema.Struct({
  items: Schema.Array(Pull),
  next: Schema.NullOr(Schema.String),
});

const AutoMerge = Schema.Struct({ method: Schema.optional(Schema.String) });

export const PullDetail = Schema.Struct({
  ...Pull.fields,
  body: Schema.NullOr(Schema.String),
  base: TrimmedNonEmptyString,
  headRepo: Schema.NullOr(TrimmedNonEmptyString),
  headSha: Schema.NullOr(Schema.String),
  baseSha: Schema.optional(Schema.NullOr(Schema.String)),
  mergeCommitSha: Schema.optional(Schema.NullOr(Schema.String)),
  mergedBy: Schema.optional(Login),
  mergedAt: Schema.NullOr(EpochMillis),
  mergeable: Schema.NullOr(Schema.Boolean),
  changedFiles: Schema.NullOr(NonNegativeInt),
  reviewRequests: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  autoMerge: Schema.optional(Schema.NullOr(AutoMerge)),
  locked: Schema.optional(Schema.Boolean),
});
export type PullDetail = typeof PullDetail.Type;

export const MergeChecks = Schema.Struct({
  headSha: Schema.optional(Schema.NullOr(Schema.String)),
  checks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      state: Schema.String,
      reason: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  upToDate: Schema.optional(Schema.NullOr(Schema.Boolean)),
  mayMerge: Schema.Boolean,
  refusal: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MergeChecks = typeof MergeChecks.Type;

export const CheckRun = Schema.Struct({
  jobId: Schema.optional(Schema.String),
  name: Schema.String,
  view: Schema.optional(Schema.String),
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  startedAt: Schema.optional(Schema.NullOr(EpochMillis)),
  completedAt: Schema.optional(Schema.NullOr(EpochMillis)),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  source: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CheckRun = typeof CheckRun.Type;
export const CheckRuns = Schema.Array(CheckRun);

export const CiRuns = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      workflow: Schema.String,
      headSha: Schema.String,
      createdAt: EpochMillis,
      htmlUrl: Schema.String,
    }),
  ),
  next: Schema.NullOr(Schema.String),
});
export type CiRun = (typeof CiRuns.Type)["items"][number];

export const CiRunDetail = Schema.Struct({
  id: Schema.String,
  jobs: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      name: Schema.String,
      jobId: Schema.NullOr(Schema.String),
    }),
  ),
});

export interface CiJob {
  readonly runId: string;
  readonly workflow: string;
  readonly key: string;
  readonly runUrl: string;
}

export const Files = Schema.Struct({
  baseSha: Schema.optional(Schema.NullOr(Schema.String)),
  headSha: Schema.optional(Schema.NullOr(Schema.String)),
  mergeBaseSha: Schema.optional(Schema.NullOr(Schema.String)),
  available: Schema.Boolean,
  truncated: Schema.NullOr(Schema.Boolean),
  files: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        path: TrimmedNonEmptyString,
        oldPath: Schema.optional(Schema.NullOr(Schema.String)),
        additions: Schema.optional(NonNegativeInt),
        deletions: Schema.optional(NonNegativeInt),
      }),
    ),
  ),
});

export const Diff = Schema.Struct({
  available: Schema.Boolean,
  truncated: Schema.NullOr(Schema.Boolean),
  patch: Schema.NullOr(Schema.String),
});

export const Contents = Schema.Struct({
  binary: Schema.Boolean,
  truncated: Schema.Boolean,
  content: Schema.NullOr(Schema.String),
});

export const Stack = Schema.Struct({
  members: Schema.Array(
    Schema.Struct({
      number: PositiveInt,
      title: Schema.String,
      headRef: Schema.String,
      baseRef: Schema.String,
      draft: Schema.Boolean,
    }),
  ),
});
export type Stack = typeof Stack.Type;

export const Labels = Schema.Array(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    color: Schema.NullOr(Schema.String),
    description: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

const ConversationEntry = Schema.Struct({
  id: PositiveInt,
  comment: Schema.NullOr(Schema.String),
  author: Login,
  at: EpochMillis,
  updatedAt: Schema.optional(Schema.NullOr(EpochMillis)),
});

export const TimelineEntry = Schema.Struct({
  ...ConversationEntry.fields,
  moderation: Schema.optional(Schema.String),
  review: Schema.optional(Schema.NullOr(Schema.String)),
  path: Schema.optional(Schema.NullOr(Schema.String)),
});
export const Timeline = Schema.Struct({
  timeline: Schema.Array(Schema.Union([TimelineEntry, Schema.Struct({ event: Schema.String })])),
  next: Schema.NullOr(Schema.String),
});
export const Threads = Schema.Array(
  Schema.Struct({
    id: PositiveInt,
    path: TrimmedNonEmptyString,
    side: Schema.Literals(["old", "new"]),
    line: Schema.NullOr(Schema.Int),
    resolved: Schema.Boolean,
    outdated: Schema.Boolean,
    comments: Schema.Array(ConversationEntry),
  }),
);
export const Commits = Schema.Struct({
  commits: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        sha: TrimmedNonEmptyString,
        title: Schema.String,
        author: Schema.Struct({ timestamp: EpochMillis }),
      }),
    ),
  ),
});

export const headBranchName = (head: string) =>
  head.replace(/^refs\/heads\//u, "").replace(/^[^/:]+:/u, "");

export const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

export const pullUrl = (repository: string, number: number) =>
  `https://${TANSTACK_SOURCE_HOST}/@${repository}/pull/${number}`;

export function actor(login: string | null): PullRequestActor | null {
  return login === null
    ? null
    : {
        login,
        name: null,
        avatarUrl: `https://${TANSTACK_SOURCE_HOST}/avatars/${encodeURIComponent(login)}`,
        ...(login.endsWith("[bot]") ? { isBot: true } : {}),
      };
}

export function comment(entry: typeof ConversationEntry.Type, url: string) {
  return {
    id: String(entry.id),
    author: actor(entry.author),
    body: entry.comment ?? "",
    createdAt: iso(entry.at),
    ...(entry.updatedAt != null && entry.updatedAt > entry.at
      ? { editedAt: iso(entry.updatedAt) }
      : {}),
    url: `${url}#comment-${entry.id}`,
  };
}

const COMPLETED_STATUS: Readonly<Record<string, PullRequestCheck["status"]>> = {
  success: "success",
  neutral: "neutral",
  skipped: "skipped",
  cancelled: "cancelled",
  action_required: "action-required",
  stale: "neutral",
};

function checkStatus(run: CheckRun): PullRequestCheck["status"] {
  if (run.status !== "completed") return run.status === "waiting" ? "action-required" : "pending";
  return COMPLETED_STATUS[run.conclusion ?? ""] ?? "failure";
}

const ciJobUrl = (job: CiJob) => `${job.runUrl}?${new URLSearchParams({ job: job.key })}`;

export function toChecks(input: {
  readonly runs: ReadonlyArray<CheckRun>;
  readonly jobs: ReadonlyMap<string, CiJob>;
  readonly required: ReadonlySet<string>;
}): ReadonlyArray<PullRequestCheck> {
  return dedupeChecks(
    input.runs
      .filter((run) => run.view !== "superseded")
      .map((run) => {
        const job = run.jobId ? input.jobs.get(run.jobId) : undefined;
        const name = job === undefined ? run.name : `${job.workflow}/${run.name}`;
        const at = run.startedAt ?? run.completedAt ?? 0;
        return {
          check: {
            name,
            status: checkStatus(run),
            description: run.summary?.split("\n", 1)[0]?.replace(/^#+\s*/u, "") || null,
            url: job === undefined ? (run.url ?? null) : ciJobUrl(job),
            ...(input.required.has(name) ? { required: true } : {}),
          } satisfies PullRequestCheck,
          workflowName: null,
          at: at > 0 ? iso(at) : null,
        };
      }),
  );
}

export function checksStateOf(
  checks: ReadonlyArray<PullRequestCheck>,
): PullRequestChecksState | null {
  const statuses = new Set(checks.map((check) => check.status));
  if (statuses.has("failure") || statuses.has("cancelled")) return "failing";
  if (statuses.has("pending") || statuses.has("action-required")) return "pending";
  return statuses.has("success") ? "passing" : null;
}

export function toStack(
  stack: Stack,
  repository: string,
  states: ReadonlyMap<number, PullRequestState>,
): ProviderChangeRequestStack | null {
  const bottom = stack.members[0];
  if (bottom === undefined || stack.members.length < 2) return null;
  return {
    id: `${repository}#${bottom.number}`,
    number: bottom.number,
    url: pullUrl(repository, bottom.number),
    base: bottom.baseRef,
    layers: stack.members.map((member) => ({
      number: member.number,
      title: member.title,
      headBranch: headBranchName(member.headRef),
      state: states.get(member.number) ?? "open",
      isDraft: member.draft,
    })),
  };
}

/** The line comment a review draft names, as Source's review takes it. */
export function toReviewComment(draft: PullRequestReviewCommentDraft, commitId: string) {
  const line = (position: PullRequestReviewCommentDraft["position"]) =>
    position.kind === "added"
      ? { side: "new" as const, line: position.newLine }
      : position.kind === "deleted"
        ? { side: "old" as const, line: position.oldLine }
        : position.side === "left"
          ? { side: "old" as const, line: position.oldLine }
          : { side: "new" as const, line: position.newLine };
  const target = line(draft.position);
  return {
    path: draft.path,
    side: target.side,
    line: target.line,
    commitId,
    body: draft.body,
  };
}
