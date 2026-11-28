import { resolvePullRequestAuthorFilter, type PullRequestComment } from "@tabs/contracts";
import { TANSTACK_SOURCE_HOST, tanStackSourceRepositoryPath } from "@tabs/shared/sourceControl";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";

import * as Api from "../sourceControl/TanStackSourceApi.ts";
import * as Json from "../sourceControl/tanStackSourceJson.ts";
import { parseDiffFilePaths } from "./bitbucketDiffRevisions.ts";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "./PullRequestProvider.ts";
import { readMerged } from "./tanStackSourceListing.ts";

type PullRef = ProviderRepositoryRef & { readonly number: number };

const KIND = "tanstack-source";
const PERMISSIONS = {
  actions: [],
  comment: false,
  resolve: false,
  verdicts: [],
  requestReviewers: false,
  labels: false,
} as const;

function reference(input: ProviderRepositoryRef & { readonly number?: number }) {
  const repository = tanStackSourceRepositoryPath(input.repository);
  if (input.host.toLowerCase() !== TANSTACK_SOURCE_HOST || repository === null) return null;
  if (input.number !== undefined && (!Number.isSafeInteger(input.number) || input.number < 1))
    return null;
  const base = `/repos/${repository}`;
  return {
    repository,
    base,
    path: input.number === undefined ? base : `${base}/pulls/${input.number}`,
  };
}

function toSummary(
  pull: Json.PullDetail,
  repository: string,
): Omit<ProviderChangeRequest, "additions" | "deletions"> {
  return {
    number: pull.number,
    title: pull.title,
    url: Json.pullUrl(repository, pull.number),
    author: Json.actor(pull.author),
    headBranch: Json.headBranchName(pull.head),
    headRepositoryNameWithOwner: pull.headRepo,
    baseBranch: pull.base,
    state: pull.state,
    isDraft: pull.draft,
    mergeability:
      pull.mergeable === null ? "unknown" : pull.mergeable ? "mergeable" : "conflicting",
    createdAt: Json.iso(pull.createdAt),
    updatedAt: Json.iso(pull.createdAt),
    mergedAt: pull.mergedAt === null ? null : Json.iso(pull.mergedAt),
    reviewRequestLogins: pull.reviewRequests ?? [],
    labels: (pull.labels ?? []).map((name) => ({ name, color: null })),
  };
}

function counts(
  files: ReadonlyArray<{ readonly additions?: number; readonly deletions?: number }>,
) {
  return files.reduce<{ additions: number; deletions: number }>(
    (total, file) => ({
      additions: total.additions + (file.additions ?? 0),
      deletions: total.deletions + (file.deletions ?? 0),
    }),
    { additions: 0, deletions: 0 },
  );
}

export const make = Effect.gen(function* () {
  const api = yield* Api.TanStackSourceApi;
  const fail = (operation: string, detail: string) =>
    new PullRequestProviderError({ provider: KIND, operation, reason: "failed", detail });
  const mapFailure = (operation: string, cause: Api.TanStackSourceApiError) =>
    new PullRequestProviderError({
      provider: KIND,
      operation,
      reason: cause.reason,
      detail: cause.detail,
      ...(cause.retryAt === undefined ? {} : { retryAt: cause.retryAt }),
    });

  const route = (
    operation: string,
    input: ProviderRepositoryRef & { readonly number?: number },
  ): Effect.Effect<NonNullable<ReturnType<typeof reference>>, PullRequestProviderError> => {
    const target = reference(input);
    return target === null
      ? Effect.fail(
          fail(
            operation,
            "TanStack Source requires an owner/name repository on source.tanstack.com.",
          ),
        )
      : Effect.succeed(target);
  };
  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    path: string,
    schema: S,
  ) => Api.read(api, path, schema).pipe(Effect.mapError((error) => mapFailure(operation, error)));
  const pull = (operation: string, input: PullRef) =>
    route(operation, input).pipe(
      Effect.flatMap((target) =>
        read(operation, target.path, Json.PullDetail).pipe(
          Effect.filterOrFail(
            (row) => row.number === input.number,
            () => fail(operation, "TanStack Source returned a different pull request."),
          ),
          Effect.map((row) => ({ target, row })),
        ),
      ),
    );

  const fileStats = Effect.fn("TanStackSourcePullRequestProvider.fileStats")(function* (
    input: PullRef,
  ) {
    const operation = "getFileStats";
    const target = yield* route(operation, input);
    const page = yield* read(operation, `${target.path}/files`, Json.Files);
    return {
      files: (page.available ? (page.files ?? []) : []).map((file) => ({
        path: file.path,
        oldPath: file.oldPath ?? file.path,
        additions: file.additions ?? 0,
        deletions: file.deletions ?? 0,
      })),
      truncated: !page.available || page.files === null || page.truncated === true,
    };
  });

  const unsupported = (operation: string) => () =>
    Effect.fail(
      fail(operation, "Tabs currently provides read-only TanStack Source pull requests."),
    );

  const provider: PullRequestProviderApi = {
    kind: KIND,
    capabilities: {
      diff: true,
      comment: false,
      actions: [],
      mergeMethods: [],
      search: true,
      review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
      reviewers: { request: false, listCandidates: false },
    },
    getViewer: ({ host }) =>
      host !== undefined && host.toLowerCase() !== TANSTACK_SOURCE_HOST
        ? Effect.fail(fail("getViewer", "Invalid TanStack Source host."))
        : read("getViewer", "/user", Json.User).pipe(Effect.map((viewer) => viewer.username)),
    listChangeRequests: Effect.fn("TanStackSourcePullRequestProvider.listChangeRequests")(
      function* (input) {
        const operation = "listChangeRequests";
        const target = yield* route(operation, input);
        const states =
          input.state === "all" ? ["open", "closed"] : [input.state === "open" ? "open" : "closed"];
        const filters = new URLSearchParams();
        if (input.query?.trim()) filters.set("query", input.query.trim());
        if (input.involvement === "authored") filters.set("author", "@me");
        else if (input.filters?.author)
          filters.set("author", resolvePullRequestAuthorFilter(input.filters.author, input.viewer));
        if (input.involvement === "reviewing") filters.set("reviewRequested", "@me");
        if (input.filters?.labels?.[0]?.length === 1)
          filters.set("label", input.filters.labels[0][0]!);
        if (input.filters?.draft !== undefined)
          filters.set("draft", input.filters.draft === "only" ? "true" : "false");

        const list = (cursor: string | undefined) =>
          readMerged<Json.Pull, PullRequestProviderError>({
            states,
            limit: Math.max(1, input.limit),
            maxPages: 5,
            cursor,
            keep: (row) => input.state === "all" || row.state === input.state,
            readPage: (state, page) => {
              const query = new URLSearchParams(filters);
              query.set("state", state);
              if (page !== null) query.set("cursor", page);
              return read(operation, `${target.base}/pulls?${query}`, Json.Pulls);
            },
          });
        let page = yield* list(input.cursor?.resumeAfter);
        for (let scan = 1; scan < 4 && page.items.length === 0 && page.next !== null; scan++)
          page = yield* list(page.next);
        const items = yield* Effect.forEach(
          page.items,
          (item) => {
            const ref = { ...input, number: item.number };
            return Effect.all(
              [pull(operation, ref), fileStats(ref).pipe(Effect.orElseSucceed(() => null))],
              { concurrency: 2 },
            ).pipe(
              Effect.map(([{ row }, stats]) => ({
                ...toSummary(row, target.repository),
                ...counts(stats?.truncated === false ? stats.files : []),
              })),
            );
          },
          { concurrency: 4 },
        );
        return {
          items,
          truncated: page.next !== null,
          continues: page.next !== null,
          ...(page.next === null ? {} : { resumeAfter: page.next }),
        };
      },
    ),
    getChangeRequestSummary: (input) =>
      pull("getChangeRequestSummary", input).pipe(
        Effect.map(({ row, target }) => ({
          ...toSummary(row, target.repository),
          ...(row.changedFiles === null ? {} : { changedFiles: row.changedFiles }),
        })),
      ),
    getChangeRequest: Effect.fn("TanStackSourcePullRequestProvider.getChangeRequest")(
      function* (input) {
        const [{ row, target }, stats] = yield* Effect.all(
          [
            pull("getChangeRequest", input),
            fileStats(input).pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 2 },
        );
        return {
          ...toSummary(row, target.repository),
          ...counts(stats?.truncated === false ? stats.files : []),
          body: row.body ?? "",
          headSha: row.headSha,
          changedFiles: row.changedFiles ?? stats?.files.length ?? 0,
          mergedAt: row.mergedAt === null ? null : Json.iso(row.mergedAt),
          closedAt: null,
          reviewers: [],
          checks: [],
          mergeCapabilities: { merge: false, squash: false, rebase: false },
          viewerPermissions: PERMISSIONS,
        };
      },
    ),
    getChangeRequestActivity: Effect.fn(
      "TanStackSourcePullRequestProvider.getChangeRequestActivity",
    )(function* (input) {
      const operation = "getChangeRequestActivity";
      const target = yield* route(operation, input);
      const url = Json.pullUrl(target.repository, input.number);
      const [timeline, threads, commits] = yield* Effect.all(
        [
          read(operation, `${target.base}/issues/${input.number}`, Json.Timeline),
          read(operation, `${target.path}/comments`, Json.Threads),
          read(operation, `${target.path}/commits`, Json.Commits).pipe(
            Effect.orElseSucceed(() => null),
          ),
        ],
        { concurrency: 3 },
      );
      const comments = timeline.timeline.flatMap((entry): ReadonlyArray<PullRequestComment> => {
        if (!("id" in entry) || (entry.moderation !== undefined && entry.moderation !== "visible"))
          return [];
        return [
          {
            ...Json.comment(entry, url),
            kind:
              entry.review != null
                ? "review"
                : entry.path != null
                  ? "review-comment"
                  : "issue-comment",
            path: entry.path ?? null,
            reviewState: entry.review ?? null,
          },
        ];
      });
      return {
        comments,
        commentCount: comments.length,
        commentsTruncated: timeline.next !== null,
        reviewThreads: threads
          .filter((thread) => thread.comments.length > 0)
          .map((thread) => ({
            id: String(thread.id),
            path: thread.path,
            line: thread.line !== null && thread.line > 0 ? thread.line : null,
            side: thread.side === "old" ? ("left" as const) : ("right" as const),
            isResolved: thread.resolved,
            isOutdated: thread.outdated,
            comments: thread.comments.map((entry) => Json.comment(entry, url)),
          })),
        commits: (commits?.commits ?? []).map((commit) => ({
          oid: commit.sha,
          messageHeadline: commit.title,
          committedDate: Json.iso(commit.author.timestamp * 1_000),
        })),
      };
    }),
    getViewerPermissions: () => Effect.succeed(PERMISSIONS),
    getFileStats: fileStats,
    getDiffFilePaths: (input) =>
      input.commit !== undefined
        ? unsupported("getDiffFilePaths")()
        : fileStats(input).pipe(
            Effect.map(({ files }) => ({
              files: files.map(({ path, oldPath }) => ({ oldPath, newPath: path })),
              nextCursor: null,
            })),
          ),
    getDiff: Effect.fn("TanStackSourcePullRequestProvider.getDiff")(function* (input) {
      const operation = "getDiff";
      if (input.commit !== undefined)
        return yield* fail(operation, "TanStack Source does not provide commit diffs here.");
      const target = yield* route(operation, input);
      const [diff, stats] = yield* Effect.all(
        [
          read(operation, `${target.path}/diff`, Json.Diff),
          fileStats(input).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: 2 },
      );
      if (!diff.available || diff.patch === null)
        return yield* fail(operation, "TanStack Source has no diff for this pull request.");
      const paths = new Set(
        parseDiffFilePaths(diff.patch).map(({ oldPath, newPath }) => newPath ?? oldPath),
      );
      const omittedFileStats = (stats?.files ?? []).filter(({ path }) => !paths.has(path));
      return {
        patch: diff.patch,
        truncated:
          diff.truncated === true || stats?.truncated === true || omittedFileStats.length > 0,
        nextCursor: null,
        ...(omittedFileStats.length === 0 ? {} : { omittedFileStats }),
      };
    }),
    runAction: unsupported("runAction"),
    comment: unsupported("comment"),
    submitReview: unsupported("submitReview"),
    listReviewerCandidates: unsupported("listReviewerCandidates"),
    setReviewerRequest: unsupported("setReviewerRequest"),
    replyToThread: unsupported("replyToThread"),
    setReaction: unsupported("setReaction"),
    setThreadResolution: unsupported("setThreadResolution"),
  };
  return provider;
});
