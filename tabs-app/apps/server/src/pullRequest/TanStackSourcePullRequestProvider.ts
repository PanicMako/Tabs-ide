import {
  resolvePullRequestAuthorFilter,
  type PullRequestCapabilities,
  type PullRequestComment,
  type PullRequestViewerPermissions,
} from "@tabs/contracts";
import { TANSTACK_SOURCE_HOST, tanStackSourceRepositoryPath } from "@tabs/shared/sourceControl";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import * as Api from "../sourceControl/TanStackSourceApi.ts";
import * as Json from "../sourceControl/tanStackSourceJson.ts";
import { parseDiffFilePaths } from "./bitbucketDiffRevisions.ts";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type ProviderChangeRequestDetail,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "./PullRequestProvider.ts";
import { readMerged } from "./tanStackSourceListing.ts";

type PullRef = ProviderRepositoryRef & { readonly number: number };

const KIND = "tanstack-source";
const PAGE_LIMIT = 5;
const VIEWER_TTL = Duration.minutes(5);
const CI_RUNS_LIMIT = 30;
const CI_RUN_PAGES = 3;
const MAX_CI_RUNS = 12;

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [
    "merge",
    "ready",
    "draft",
    "close",
    "reopen",
    "update-branch",
    "enable-auto-merge",
    "disable-auto-merge",
  ],
  mergeMethods: ["merge", "squash"],
  updateMethods: ["merge", "rebase"],
  search: true,
  stacks: true,
  stackActions: false,
  reactions: false,
  labels: true,
  review: {
    inlineComment: true,
    reply: true,
    resolve: true,
    verdicts: ["approve", "request-changes", "comment"],
  },
  // Source lists no collaborators to pick from; reviewers are requested by username.
  reviewers: { request: true, listCandidates: false },
  edit: { changeRequest: true, comment: true },
};

const REVIEW_STATES: Readonly<Record<string, string>> = {
  approved: "approved",
  changes_requested: "changes_requested",
  commented: "commented",
};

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
    updatedAt: Json.iso(pull.mergedAt ?? pull.createdAt),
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

function permissionsOf(pull: Json.PullDetail, viewer: string | null): PullRequestViewerPermissions {
  const open = pull.state === "open";
  const authored = viewer !== null && pull.author?.toLowerCase() === viewer.toLowerCase();
  return {
    actions: open
      ? [
          pull.draft ? "ready" : "draft",
          "close",
          ...(pull.draft ? [] : (["merge"] as const)),
          "update-branch",
          pull.autoMerge == null ? "enable-auto-merge" : "disable-auto-merge",
        ]
      : pull.state === "closed"
        ? ["reopen"]
        : [],
    comment: pull.locked !== true,
    resolve: true,
    // Source refuses an author's approval and request for changes, as GitHub does.
    verdicts: authored ? ["comment"] : ["approve", "request-changes", "comment"],
    requestReviewers: open,
    labels: true,
    updateMethods: open ? ["merge", "rebase"] : [],
  };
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
      cause,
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

  const send = (operation: string, input: string | Api.TanStackSourceApiRequest) =>
    api.request(input).pipe(Effect.mapError((error) => mapFailure(operation, error)));

  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(
    operation: string,
    input: string | Api.TanStackSourceApiRequest,
    schema: S,
  ) => Api.read(api, input, schema).pipe(Effect.mapError((error) => mapFailure(operation, error)));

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

  const viewers = yield* Cache.makeWith(
    (_host: string) =>
      read("getViewer", "/user", Json.User).pipe(Effect.map((viewer) => viewer.username)),
    {
      capacity: 4,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? VIEWER_TTL : Duration.zero),
    },
  );

  const viewerOf = (host: string | undefined) =>
    host !== undefined && host.toLowerCase() !== TANSTACK_SOURCE_HOST
      ? Effect.fail(fail("getViewer", "Invalid TanStack Source host."))
      : Cache.get(viewers, TANSTACK_SOURCE_HOST);

  const readCiJobs = Effect.fn("TanStackSourcePullRequestProvider.readCiJobs")(function* (
    operation: string,
    base: string,
    number: number,
    headSha: string,
  ) {
    const runs: Array<Json.CiRun> = [];
    let cursor: string | null = null;
    for (let page = 0; page < CI_RUN_PAGES; page++) {
      const query = new URLSearchParams({
        pull: String(number),
        limit: String(CI_RUNS_LIMIT),
      });
      if (cursor !== null) query.set("cursor", cursor);
      const listed: typeof Json.CiRuns.Type = yield* read(
        operation,
        `${base}/ci/runs?${query}`,
        Json.CiRuns,
      );
      const atHead = listed.items.filter((run) => run.headSha === headSha);
      runs.push(...atHead);
      if (listed.next === null || (atHead.length === 0 && runs.length > 0)) break;
      cursor = listed.next;
    }
    const details = yield* Effect.forEach(
      runs.slice(0, MAX_CI_RUNS),
      (run) =>
        read(operation, `${base}/ci/runs/${run.id}`, Json.CiRunDetail).pipe(
          Effect.map((detail) => ({ run, detail })),
        ),
      { concurrency: 4 },
    );
    const jobs = new Map<string, Json.CiJob>();
    for (const { run, detail } of details) {
      for (const job of detail.jobs) {
        if (job.jobId !== null) {
          jobs.set(job.jobId, {
            runId: run.id,
            workflow: run.workflow,
            key: job.key,
            runUrl: run.htmlUrl,
          });
        }
      }
    }
    return jobs;
  });

  const readChecks = Effect.fn("TanStackSourcePullRequestProvider.readChecks")(function* (
    operation: string,
    target: NonNullable<ReturnType<typeof reference>>,
    number: number,
    headSha: string | null,
  ) {
    if (headSha === null) return { checks: [], merge: null };
    const [runs, jobs, merge] = yield* Effect.all(
      [
        read(
          operation,
          `${target.base}/check-runs?${new URLSearchParams({ sha: headSha })}`,
          Json.CheckRuns,
        ),
        readCiJobs(operation, target.base, number, headSha).pipe(
          Effect.orElseSucceed(() => new Map<string, Json.CiJob>()),
        ),
        read(operation, `${target.path}/checks`, Json.MergeChecks),
      ],
      { concurrency: 3 },
    );
    const required = new Set(merge.checks.map((check) => check.name));
    return { checks: Json.toChecks({ runs, jobs, required }), merge };
  });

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

  const readStack = Effect.fn("TanStackSourcePullRequestProvider.readStack")(function* (
    operation: string,
    input: PullRef,
  ) {
    const target = yield* route(operation, input);
    return {
      target,
      stack: yield* read(operation, `${target.path}/stack`, Json.Stack),
    };
  });

  const merge = Effect.fn("TanStackSourcePullRequestProvider.merge")(function* (
    input: Parameters<PullRequestProviderApi["runAction"]>[0],
  ) {
    const { target, row } = yield* pull("merge", input);
    if (row.state === "merged") return;
    if (row.headSha === null)
      return yield* fail("merge", "TanStack Source has not reported the pull request's head yet.");
    yield* send("merge", {
      method: "PUT",
      path: `${target.path}/merge`,
      body: {
        merge_method: input.mergeMethod === "squash" ? "squash" : "merge",
        sha: row.headSha,
      },
    });
  });

  const provider: PullRequestProviderApi = {
    kind: KIND,
    capabilities: CAPABILITIES,
    getViewer: ({ host }) => viewerOf(host),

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
            maxPages: PAGE_LIMIT,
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

    getChangeRequestSummary: Effect.fn("TanStackSourcePullRequestProvider.getChangeRequestSummary")(
      function* (input) {
        const { row, target } = yield* pull("getChangeRequestSummary", input);
        const { checks } = yield* readChecks(
          "getChangeRequestSummary",
          target,
          input.number,
          row.headSha,
        ).pipe(Effect.orElseSucceed(() => ({ checks: [] })));
        const checksState = Json.checksStateOf(checks);
        return {
          ...toSummary(row, target.repository),
          ...(row.changedFiles === null ? {} : { changedFiles: row.changedFiles }),
          ...(checksState === null ? {} : { checksState }),
        };
      },
    ),

    getChangeRequestChecks: Effect.fn("TanStackSourcePullRequestProvider.getChangeRequestChecks")(
      function* (input) {
        const { row, target } = yield* pull("getChangeRequestChecks", input);
        const { checks } = yield* readChecks(
          "getChangeRequestChecks",
          target,
          input.number,
          row.headSha,
        );
        return { checks, state: row.state };
      },
    ),

    getChangeRequestStack: Effect.fn("TanStackSourcePullRequestProvider.getChangeRequestStack")(
      function* (input) {
        const { target, stack } = yield* readStack("getChangeRequestStack", input);
        if (stack.members.length < 2) return null;
        return Json.toStack(stack, target.repository, new Map());
      },
    ),

    getChangeRequest: Effect.fn("TanStackSourcePullRequestProvider.getChangeRequest")(
      function* (input) {
        const operation = "getChangeRequest";
        const { row, target } = yield* pull(operation, input);
        const [{ checks, merge: mergeChecks }, stats, viewer, stackResult] = yield* Effect.all(
          [
            readChecks(operation, target, input.number, row.headSha).pipe(
              Effect.orElseSucceed(() => ({ checks: [], merge: null })),
            ),
            fileStats(input).pipe(Effect.orElseSucceed(() => null)),
            viewerOf(input.host).pipe(Effect.orElseSucceed(() => null)),
            readStack(operation, input).pipe(Effect.orElseSucceed(() => null)),
          ],
          { concurrency: 4 },
        );
        const permissions = permissionsOf(row, viewer);
        const mayMerge = mergeChecks?.mayMerge !== false;
        const checksState = Json.checksStateOf(checks);
        const stack = stackResult?.stack ?? null;
        const index = stack?.members.findIndex((member) => member.number === row.number) ?? -1;
        const detail: ProviderChangeRequestDetail = {
          ...toSummary(row, target.repository),
          ...(stack !== null && stack.members.length > 1 && index >= 0
            ? {
                stack: {
                  number: stack.members[0]!.number,
                  position: index + 1,
                  size: stack.members.length,
                  base: stack.members[0]!.baseRef,
                },
              }
            : {}),
          ...counts(stats?.truncated === false ? stats.files : []),
          body: row.body ?? "",
          ...(row.headSha === null ? {} : { headSha: row.headSha }),
          changedFiles: row.changedFiles ?? stats?.files.length ?? 0,
          mergedAt: row.mergedAt === null ? null : Json.iso(row.mergedAt),
          closedAt: null,
          reviewers: (row.reviewRequests ?? []).flatMap((login) => {
            const actor = Json.actor(login);
            return actor === null ? [] : [actor];
          }),
          checks,
          ...(checksState === null ? {} : { checksState }),
          mergeCapabilities: { merge: mayMerge, squash: mayMerge, rebase: false },
          baseComparison:
            mergeChecks?.upToDate === true
              ? "up-to-date"
              : mergeChecks?.upToDate === false
                ? "behind"
                : "unknown",
          autoMergeEnabled: row.autoMerge != null,
          ...(row.autoMerge?.method === "merge" || row.autoMerge?.method === "squash"
            ? { autoMergeMethod: row.autoMerge.method }
            : {}),
          viewerPermissions: mayMerge
            ? permissions
            : {
                ...permissions,
                actions: permissions.actions.filter((action) => action !== "merge"),
              },
        };
        return detail;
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
            reviewState:
              entry.review == null ? null : (REVIEW_STATES[entry.review] ?? entry.review),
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

    getViewerPermissions: Effect.fn("TanStackSourcePullRequestProvider.getViewerPermissions")(
      function* (input) {
        const [{ row }, viewer] = yield* Effect.all(
          [pull("getViewerPermissions", input), viewerOf(input.host)],
          { concurrency: 2 },
        );
        return permissionsOf(row, viewer);
      },
    ),

    getFileStats: fileStats,

    getDiffFilePaths: (input) =>
      input.commit !== undefined
        ? Effect.fail(
            fail("getDiffFilePaths", "TanStack Source cannot list one commit's files here yet."),
          )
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

    getDiffFileContents: Effect.fn("TanStackSourcePullRequestProvider.getDiffFileContents")(
      function* (input) {
        const operation = "getDiffFileContents";
        if (input.commit !== undefined)
          return yield* fail(operation, "TanStack Source cannot read one commit's files here yet.");
        const target = yield* route(operation, input);
        const [{ row }, files] = yield* Effect.all(
          [pull(operation, input), read(operation, `${target.path}/files`, Json.Files)],
          { concurrency: 2 },
        );
        const oldRevision = files.mergeBaseSha ?? null;
        const newRevision = files.headSha ?? null;
        if (oldRevision === null || newRevision === null)
          return yield* fail(operation, "TanStack Source has not reported the diff's commits.");

        const readFile = (repository: string, revision: string, filePath: string) =>
          route(operation, { ...input, repository }).pipe(
            Effect.flatMap((repoTarget) =>
              read(
                operation,
                `${repoTarget.base}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}?${new URLSearchParams({ ref: revision })}`,
                Json.Contents,
              ),
            ),
            Effect.flatMap((file) =>
              file.binary || file.truncated || file.content === null
                ? Effect.fail(fail(operation, `${filePath} is too large or binary to show.`))
                : Effect.succeed(file.content),
            ),
          );

        const [oldContents, newContents] = yield* Effect.all(
          [
            input.changeType === "new"
              ? Effect.succeed("")
              : readFile(target.repository, oldRevision, input.oldPath),
            input.changeType === "deleted"
              ? Effect.succeed("")
              : readFile(row.headRepo ?? target.repository, newRevision, input.newPath),
          ],
          { concurrency: 2 },
        );
        return { oldContents, newContents };
      },
    ),

    runAction: Effect.fn("TanStackSourcePullRequestProvider.runAction")(function* (input) {
      const target = yield* route(input.action, input);
      switch (input.action) {
        case "merge":
          return yield* merge(input);
        case "ready":
        case "draft":
          yield* send(input.action, {
            method: input.action === "ready" ? "PUT" : "DELETE",
            path: `${target.path}/ready`,
          });
          return;
        case "close":
        case "reopen":
          yield* send(input.action, {
            method: "PATCH",
            path: target.path,
            body: { state: input.action === "close" ? "closed" : "open" },
          });
          return;
        case "update-branch": {
          const { row } = yield* pull(input.action, input);
          yield* send(input.action, {
            method: "POST",
            path: `${target.path}/update-branch`,
            body: {
              rebase: input.updateMethod === "rebase",
              ...(row.headSha === null ? {} : { sha: row.headSha }),
            },
          });
          return;
        }
        case "enable-auto-merge":
          yield* send(input.action, {
            method: "PUT",
            path: `${target.path}/auto-merge`,
            body: { merge_method: input.mergeMethod === "squash" ? "squash" : "merge" },
          });
          return;
        case "disable-auto-merge":
          yield* send(input.action, {
            method: "DELETE",
            path: `${target.path}/auto-merge`,
          });
          return;
        default:
          return yield* fail(input.action, `TanStack Source cannot ${input.action} from Tabs.`);
      }
    }),

    updateChangeRequest: Effect.fn("TanStackSourcePullRequestProvider.updateChangeRequest")(
      function* (input) {
        const target = yield* route("updateChangeRequest", input);
        yield* send("updateChangeRequest", {
          method: "PATCH",
          path: target.path,
          body: {
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.body === undefined ? {} : { body: input.body }),
          },
        });
      },
    ),

    comment: Effect.fn("TanStackSourcePullRequestProvider.comment")(function* (input) {
      const target = yield* route("comment", input);
      yield* send("comment", {
        method: "POST",
        path: `${target.base}/issues/${input.number}/comments`,
        body: { body: input.body },
      });
    }),

    updateComment: Effect.fn("TanStackSourcePullRequestProvider.updateComment")(function* (input) {
      if (!/^\d+$/u.test(input.commentId))
        return yield* fail("updateComment", "TanStack Source comment ids are numbers.");
      const target = yield* route("updateComment", input);
      yield* send("updateComment", {
        method: "PATCH",
        path: `${target.base}/issues/comments/${input.commentId}`,
        body: { body: input.body },
      });
    }),

    submitReview: Effect.fn("TanStackSourcePullRequestProvider.submitReview")(function* (input) {
      const { target, row } = yield* pull("submitReview", input);
      if (input.comments.length > 0 && row.headSha === null)
        return yield* fail(
          "submitReview",
          "TanStack Source has not reported the pull request's head, which line comments pin to.",
        );
      yield* send("submitReview", {
        method: "POST",
        path: `${target.path}/reviews`,
        body: {
          verdict:
            input.verdict === "approve"
              ? "approved"
              : input.verdict === "request-changes"
                ? "changes_requested"
                : "commented",
          ...(input.body.length === 0 ? {} : { body: input.body }),
          ...(input.comments.length === 0
            ? {}
            : {
                comments: input.comments.map((comment) =>
                  Json.toReviewComment(comment, row.headSha!),
                ),
              }),
        },
      });
    }),

    listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),

    setReviewerRequest: Effect.fn("TanStackSourcePullRequestProvider.setReviewerRequest")(
      function* (input) {
        const target = yield* route("setReviewerRequest", input);
        const usernames = input.reviewers.map((reviewer) => reviewer.id);
        yield* send("setReviewerRequest", {
          method: "POST",
          path: `${target.path}/reviewers`,
          body: input.requested ? { add: usernames } : { remove: usernames },
        });
      },
    ),

    listLabelCandidates: Effect.fn("TanStackSourcePullRequestProvider.listLabelCandidates")(
      function* (input) {
        const target = yield* route("listLabelCandidates", input);
        const [labels, { row }] = yield* Effect.all(
          [
            read("listLabelCandidates", `${target.base}/labels`, Json.Labels),
            pull("listLabelCandidates", input),
          ],
          { concurrency: 2 },
        );
        const applied = new Set(row.labels ?? []);
        return {
          candidates: labels.map((label) => ({
            name: label.name,
            color: label.color,
            description: label.description ?? null,
            isApplied: applied.has(label.name),
          })),
          truncated: false,
        };
      },
    ),

    listRepositoryLabels: Effect.fn("TanStackSourcePullRequestProvider.listRepositoryLabels")(
      function* (input) {
        const target = yield* route("listRepositoryLabels", input);
        const labels = yield* read("listRepositoryLabels", `${target.base}/labels`, Json.Labels);
        return {
          items: labels.map((label) => ({ name: label.name, color: label.color })),
          truncated: false,
        };
      },
    ),

    setLabels: Effect.fn("TanStackSourcePullRequestProvider.setLabels")(function* (input) {
      const target = yield* route("setLabels", input);
      const path = `${target.base}/issues/${input.number}/labels`;
      if (input.applied) {
        yield* send("setLabels", { method: "POST", path, body: { labels: input.labels } });
        return;
      }
      yield* Effect.forEach(
        input.labels,
        (label) =>
          send("setLabels", {
            method: "DELETE",
            path: `${path}/${encodeURIComponent(label)}`,
          }),
        { concurrency: 2, discard: true },
      );
    }),

    replyToThread: Effect.fn("TanStackSourcePullRequestProvider.replyToThread")(function* (input) {
      if (!/^\d+$/u.test(input.threadId))
        return yield* fail("replyToThread", "TanStack Source thread ids are numbers.");
      const target = yield* route("replyToThread", input);
      yield* send("replyToThread", {
        method: "POST",
        path: `${target.path}/comments`,
        body: { replyTo: Number(input.threadId), body: input.body },
      });
    }),

    setReaction: () =>
      Effect.fail(fail("setReaction", "TanStack Source reactions are not supported here yet.")),

    setThreadResolution: Effect.fn("TanStackSourcePullRequestProvider.setThreadResolution")(
      function* (input) {
        if (!/^\d+$/u.test(input.threadId))
          return yield* fail("setThreadResolution", "TanStack Source thread ids are numbers.");
        const target = yield* route("setThreadResolution", input);
        yield* send("setThreadResolution", {
          method: "PUT",
          path: `${target.path}/threads/${input.threadId}`,
          body: { resolved: input.resolved },
        });
      },
    ),
  };
  return provider;
});
