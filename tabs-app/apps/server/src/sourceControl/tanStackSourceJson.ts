import type { PullRequestActor } from "@tabs/contracts";
import { PositiveInt, NonNegativeInt, TrimmedNonEmptyString } from "@tabs/contracts";
import { TANSTACK_SOURCE_HOST } from "@tabs/shared/sourceControl";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const EpochMillis = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }));
const Login = Schema.NullOr(TrimmedNonEmptyString);

export const User = Schema.Struct({ username: TrimmedNonEmptyString });
export const Repository = Schema.Struct({
  owner: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  defaultBranch: Schema.NullOr(TrimmedNonEmptyString),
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

export const PullDetail = Schema.Struct({
  ...Pull.fields,
  body: Schema.NullOr(Schema.String),
  base: TrimmedNonEmptyString,
  headRepo: Schema.NullOr(TrimmedNonEmptyString),
  headSha: Schema.NullOr(Schema.String),
  mergedAt: Schema.NullOr(EpochMillis),
  mergeable: Schema.NullOr(Schema.Boolean),
  changedFiles: Schema.NullOr(NonNegativeInt),
  reviewRequests: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type PullDetail = typeof PullDetail.Type;

export const Files = Schema.Struct({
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
