import type {
  IssueCandidates,
  IssueCommentsPage,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueLinkedPullRequest,
  IssueListInput,
  IssueReactionInput,
  IssueScopeRef,
  IssueTemplate,
  IssueTemplateList,
  IssueUpdateInput,
} from "@tabs/contracts";
import { decodeJsonResult } from "@tabs/shared/schemaJson";
import { isForgejoRepositorySlug } from "@tabs/shared/threadIssueLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  FORGEJO_REACTIONS,
  ForgejoComment,
  ForgejoLabel,
  ForgejoReaction,
  ForgejoUser,
  forgejoActor,
  forgejoReactions,
} from "../pullRequest/forgejoPullRequestJson.ts";
import type * as ForgejoCli from "../sourceControl/ForgejoCli.ts";
import { issueError } from "./GitHubIssues.ts";
import {
  ForgejoIssue,
  ForgejoIssueConfig,
  ForgejoIssueTemplate,
  ForgejoTimelineEntry,
  ISSUE_STATES,
  MAX_FORGEJO_TEMPLATES,
  forgejoIssueComment,
  forgejoIssueEvent,
  forgejoIssueSummary,
  forgejoIssueTemplate,
} from "./forgejoIssueJson.ts";

/** Forgejo's own ceiling on a page, which a self-hosted server may lower. */
const PAGE_SIZE = 50;
/** How many pages of a listing with no cursor of its own are read before giving up on the rest. */
const MAX_PAGES = 10;

export const FORGEJO_ISSUE_CAPABILITIES = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: true,
  templates: true,
  yamlForms: true,
  linkedPullRequests: true,
  closingPullRequestDetection: false,
  events: true,
  search: true,
  managedAccounts: false,
  multiScope: false,
} as const;

const repoPath = (repository: string) =>
  `repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
const issuePath = (repository: string, number: number) =>
  `${repoPath(repository)}/issues/${number}`;

function parseNumber(key: string): number | null {
  return /^[1-9]\d{0,11}$/.test(key) ? Number(key) : null;
}

function parsePage(cursor: string | undefined): number | null {
  if (cursor === undefined) return 1;
  return /^[1-9]\d{0,6}$/.test(cursor) ? Number(cursor) : null;
}

const decodeForgejoIssueTemplate = Schema.decodeUnknownOption(ForgejoIssueTemplate);

export function forgejoIssues(
  forgejo: Pick<ForgejoCli.ForgejoCli["Service"], "api">,
  cwd: string,
  scope: IssueScopeRef,
) {
  const request = (
    input: Omit<ForgejoCli.ForgejoApiInput, "cwd" | "host" | "repository"> & {
      readonly repository?: string;
    },
  ) =>
    forgejo
      .api({
        cwd,
        host: scope.host,
        repository: input.repository ?? scope.scope,
        path: input.path,
        ...(input.method === undefined ? {} : { method: input.method }),
        ...(input.body === undefined ? {} : { body: input.body }),
      })
      .pipe(Effect.mapError((error) => issueError(error.detail)));

  const read = <A>(
    input: Omit<ForgejoCli.ForgejoApiInput, "cwd" | "host" | "repository"> & {
      readonly repository?: string;
    },
    schema: Schema.Codec<A>,
  ) =>
    request(input).pipe(
      Effect.flatMap((result) => {
        if (result.stdoutTruncated) {
          return Effect.fail(
            issueError("Forgejo returned an issue response that exceeded the size limit."),
          );
        }
        const decoded = decodeJsonResult(schema)(result.stdout);
        return Result.isSuccess(decoded)
          ? Effect.succeed(decoded.success)
          : Effect.fail(issueError("Forgejo returned an unreadable issue response."));
      }),
    );

  const readArray = <A>(path: string, schema: Schema.Codec<A>) =>
    read({ path }, Schema.NullOr(Schema.Array(schema))).pipe(Effect.map((rows) => rows ?? []));

  /** One page of a listing, and whether Forgejo's `Link` header announced another. */
  const readPage = <A>(path: string, page: number, limit: number, schema: Schema.Codec<A>) =>
    request({
      path: `${path}${path.includes("?") ? "&" : "?"}limit=${limit}&page=${page}`,
    }).pipe(
      Effect.flatMap((result) => {
        if (result.stdoutTruncated) {
          return Effect.fail(
            issueError("Forgejo returned an issue response that exceeded the size limit."),
          );
        }
        const decoded = decodeJsonResult(Schema.NullOr(Schema.Array(schema)))(result.stdout);
        if (Result.isFailure(decoded)) {
          return Effect.fail(issueError("Forgejo returned an unreadable issue response."));
        }
        const rows = decoded.success ?? [];
        const links = /^link:\s*(.*)$/im.exec(result.stderr)?.[1];
        const more = rows.length > 0 && (links === undefined || /rel="?next"?/i.test(links));
        return Effect.succeed({ rows, nextCursor: more ? String(page + 1) : null });
      }),
    );

  const write = (input: Omit<ForgejoCli.ForgejoApiInput, "cwd" | "host" | "repository">) =>
    request(input).pipe(Effect.asVoid);

  const getViewer = () =>
    read({ path: "user" }, ForgejoUser).pipe(Effect.map((user) => user.login));

  const issueTarget = (key: string) => {
    const number = parseNumber(key);
    return number === null
      ? Effect.fail(issueError("Invalid Forgejo issue reference."))
      : Effect.succeed({ number, path: issuePath(scope.scope, number) });
  };

  const getIssue = (path: string) =>
    read({ path }, ForgejoIssue).pipe(
      // The issues API answers for a pull request's number too; that is not an issue here.
      Effect.filterOrFail(
        (issue) => !issue.pull_request,
        () => issueError("This reference points to a pull request."),
      ),
    );

  /** Every page of a listing the caller gets no cursor for, up to `MAX_PAGES`. */
  const readEveryPage = Effect.fn("ForgejoIssues.readEveryPage")(function* <A>(
    path: string,
    schema: Schema.Codec<A>,
  ) {
    const rows: A[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const next = yield* readPage(path, page, PAGE_SIZE, schema);
      rows.push(...next.rows);
      if (next.nextCursor === null) break;
    }
    return rows;
  });

  /**
   * Labels are written by id, so names are resolved against the repository's own, page by page
   * until each is found. A name the repository lacks refuses the write rather than dropping it.
   */
  const labelIds = Effect.fn("ForgejoIssues.labelIds")(function* (names: ReadonlyArray<string>) {
    const unique = [...new Set(names)];
    if (unique.length === 0) return [];
    const ids = new Map<string, number>();
    for (let page = 1; ids.size < unique.length && page <= MAX_PAGES; page++) {
      const next = yield* readPage(
        `${repoPath(scope.scope)}/labels`,
        page,
        PAGE_SIZE,
        ForgejoLabel,
      );
      for (const label of next.rows) {
        if (unique.includes(label.name)) ids.set(label.name, label.id);
      }
      if (next.nextCursor === null) break;
    }
    if (unique.some((name) => !ids.has(name))) {
      return yield* issueError("Forgejo found no label by one of the names given.");
    }
    return unique.map((name) => ids.get(name)!);
  });

  /** `/comments` takes no page and answers with every comment, so the pages are cut here. */
  const commentsPage = (
    path: string,
    page: number,
    viewer: string,
  ): Effect.Effect<IssueCommentsPage, ReturnType<typeof issueError>> =>
    readArray(`${path}/comments`, ForgejoComment).pipe(
      Effect.flatMap((rows) => {
        const end = page * PAGE_SIZE;
        return Effect.forEach(
          rows.slice(end - PAGE_SIZE, end),
          (comment) =>
            readArray(
              `${repoPath(scope.scope)}/issues/comments/${comment.id}/reactions`,
              ForgejoReaction,
            ).pipe(
              Effect.map((reactions) =>
                forgejoIssueComment(comment, forgejoReactions(reactions, viewer)),
              ),
              Effect.orElseSucceed(() => forgejoIssueComment(comment)),
            ),
          { concurrency: 4 },
        ).pipe(
          Effect.map((comments) => ({
            comments,
            nextCursor: rows.length > end ? String(page + 1) : null,
          })),
        );
      }),
    );

  /** Pull requests the timeline shows citing this issue, each read once on the same Forgejo host. */
  const linkedPullRequests = (
    timeline: ReadonlyArray<typeof ForgejoTimelineEntry.Type>,
  ): Effect.Effect<ReadonlyArray<IssueLinkedPullRequest>, ReturnType<typeof issueError>> => {
    const cited = new Map<string, { readonly repository: string; readonly number: number }>();
    for (const entry of timeline) {
      if (
        entry.type !== "pull_ref" ||
        !entry.ref_issue?.pull_request ||
        entry.ref_issue.number < 1
      ) {
        continue;
      }
      const named = entry.ref_issue.repository?.full_name?.trim();
      const repository =
        named === undefined ||
        named.length === 0 ||
        named.toLowerCase() === scope.scope.toLowerCase() ||
        scope.scope.toLowerCase().endsWith(`/${named.toLowerCase()}`)
          ? scope.scope
          : named;
      if (!isForgejoRepositorySlug(repository)) continue;
      cited.set(`${repository.toLowerCase()}#${entry.ref_issue.number}`, {
        repository,
        number: entry.ref_issue.number,
      });
    }
    return Effect.forEach(
      cited.values(),
      ({ repository, number }) =>
        read(
          { repository, path: `${repoPath(repository)}/pulls/${number}` },
          Schema.Struct({
            number: Schema.Int,
            title: Schema.String,
            html_url: Schema.String,
            state: Schema.String,
            merged: Schema.Boolean,
            draft: Schema.optional(Schema.Boolean),
          }),
        ).pipe(
          Effect.map((pull) => {
            const title = pull.title.trim();
            const url = pull.html_url.trim();
            if (!title || !url || pull.number < 1) return [];
            return [
              {
                repository,
                number: pull.number,
                title,
                url,
                state: pull.merged
                  ? ("merged" as const)
                  : pull.state === "closed"
                    ? ("closed" as const)
                    : ("open" as const),
                isDraft: pull.draft ?? false,
                // Forgejo's timeline cites the pull request without saying whether it closes the issue.
                closesIssue: false,
              },
            ];
          }),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 2 },
    ).pipe(Effect.map((links) => links.flat()));
  };

  return {
    capabilities: FORGEJO_ISSUE_CAPABILITIES,

    list: Effect.fn("ForgejoIssues.list")(function* (input: IssueListInput) {
      const page = parsePage(input.cursor);
      if (page === null) return yield* issueError("Invalid Forgejo page cursor.");
      const limit = Math.min(input.limit ?? PAGE_SIZE, PAGE_SIZE);
      const params = new URLSearchParams({
        type: "issues",
        state: input.state,
        sort: input.sort === "created" ? "latest" : "recentupdate",
      });
      const labels = input.labels ?? [];
      if (labels.length > 0) params.set("labels", labels.join(","));
      const text = input.query?.trim() ?? "";
      if (text.length > 0) params.set("q", text);
      if (input.assignee !== undefined) params.set("assigned_by", input.assignee);

      const { rows, nextCursor } = yield* readPage(
        `${repoPath(scope.scope)}/issues?${params}`,
        page,
        limit,
        ForgejoIssue,
      );
      return {
        entries: rows
          .flatMap((issue) => (issue.pull_request ? [] : [forgejoIssueSummary(issue, scope)]))
          // Forgejo matches any of the labels it is sent; every one is what was asked.
          .filter((issue) => labels.every((label) => issue.labels.includes(label))),
        nextCursor,
      };
    }),

    detail: Effect.fn("ForgejoIssues.detail")(function* (key: string) {
      const { path } = yield* issueTarget(key);
      const [issue, viewer, timeline, rawReactions] = yield* Effect.all(
        [
          getIssue(path),
          getViewer().pipe(Effect.orElseSucceed(() => "")),
          readEveryPage(`${path}/timeline`, ForgejoTimelineEntry).pipe(
            Effect.orElseSucceed(() => null),
          ),
          readArray(`${path}/reactions`, ForgejoReaction).pipe(
            Effect.orElseSucceed(() => undefined),
          ),
        ],
        { concurrency: 4 },
      );
      const [conversation, links] = yield* Effect.all(
        [
          commentsPage(path, 1, viewer),
          timeline === null ? Effect.succeed([]) : linkedPullRequests(timeline),
        ],
        { concurrency: 2 },
      );
      return {
        ...forgejoIssueSummary(issue, scope),
        body: issue.body ?? "",
        ...(rawReactions === undefined
          ? {}
          : { reactions: forgejoReactions(rawReactions, viewer) }),
        comments: conversation.comments,
        events:
          timeline === null
            ? null
            : timeline.flatMap((entry) => forgejoIssueEvent(entry, scope) ?? []),
        linkedPullRequests: [...links],
        nextCommentCursor: conversation.nextCursor,
        states: [...ISSUE_STATES],
      } satisfies IssueDetail;
    }),

    comments: Effect.fn("ForgejoIssues.comments")(function* (key: string, cursor: string) {
      const page = parsePage(cursor);
      if (page === null) return yield* issueError("Invalid Forgejo page cursor.");
      const { path } = yield* issueTarget(key);
      const [, viewer] = yield* Effect.all(
        [getIssue(path), getViewer().pipe(Effect.orElseSucceed(() => ""))],
        { concurrency: 2 },
      );
      return yield* commentsPage(path, page, viewer);
    }),

    candidates: Effect.fn("ForgejoIssues.candidates")(function* () {
      const [labels, assignees] = yield* Effect.all(
        [
          readPage(`${repoPath(scope.scope)}/labels`, 1, PAGE_SIZE, ForgejoLabel),
          readPage(`${repoPath(scope.scope)}/assignees`, 1, PAGE_SIZE, ForgejoUser),
        ],
        { concurrency: 2 },
      );
      return {
        labels: labels.rows.map((label) => ({
          name: label.name,
          color: label.color ?? null,
          description: label.description ?? null,
        })),
        assignees: assignees.rows.flatMap((user) => {
          const actor = forgejoActor(user);
          return actor === null ? [] : [{ ...actor, id: actor.login }];
        }),
        truncated: labels.nextCursor !== null || assignees.nextCursor !== null,
      } satisfies IssueCandidates;
    }),

    templates: Effect.fn("ForgejoIssues.templates")(function* () {
      const [rawTemplates, blankIssuesEnabled] = yield* Effect.all(
        [
          readArray(`${repoPath(scope.scope)}/issue_templates`, Schema.Unknown).pipe(
            Effect.orElseSucceed(() => []),
          ),
          // A repository with no config leaves the blank issue where Forgejo puts it.
          read({ path: `${repoPath(scope.scope)}/issue_config` }, ForgejoIssueConfig).pipe(
            Effect.map((config) => config.blank_issues_enabled !== false),
            Effect.orElseSucceed(() => true),
          ),
        ],
        { concurrency: 2 },
      );
      const templates: IssueTemplate[] = [];
      for (const rawTemplate of rawTemplates) {
        if (templates.length >= MAX_FORGEJO_TEMPLATES) break;
        const decoded = decodeForgejoIssueTemplate(rawTemplate);
        if (Option.isNone(decoded)) continue;
        const converted = forgejoIssueTemplate(decoded.value);
        if (converted !== null) templates.push(converted);
      }
      return {
        templates,
        blankIssuesEnabled,
      } satisfies IssueTemplateList;
    }),

    create: Effect.fn("ForgejoIssues.create")(function* (input: IssueCreateInput) {
      const labels = yield* labelIds(input.labels);
      const issue = yield* read(
        {
          path: `${repoPath(scope.scope)}/issues`,
          method: "POST",
          body: {
            title: input.title,
            body: input.body,
            labels,
            assignees: input.assignees,
          },
        },
        ForgejoIssue,
      );
      return {
        key: String(issue.number),
        displayKey: `#${issue.number}`,
        url: issue.html_url,
      } satisfies IssueCreateResult;
    }),

    comment: Effect.fn("ForgejoIssues.comment")(function* (key: string, body: string) {
      const { path } = yield* issueTarget(key);
      yield* getIssue(path);
      yield* write({ path: `${path}/comments`, method: "POST", body: { body } });
    }),

    update: Effect.fn("ForgejoIssues.update")(function* (key: string, input: IssueUpdateInput) {
      const { path } = yield* issueTarget(key);
      // Resolve labels before touching the issue so an unknown label changes nothing.
      const labels = input.labels === undefined ? undefined : yield* labelIds(input.labels);
      yield* getIssue(path);
      yield* Effect.all(
        [
          input.title === undefined && input.body === undefined && input.assignees === undefined
            ? Effect.void
            : write({
                path,
                method: "PATCH",
                body: {
                  ...(input.title === undefined ? {} : { title: input.title }),
                  ...(input.body === undefined ? {} : { body: input.body }),
                  ...(input.assignees === undefined ? {} : { assignees: input.assignees }),
                },
              }),
          labels === undefined
            ? Effect.void
            : write({
                path: `${path}/labels`,
                method: "PUT",
                body: { labels },
              }),
        ],
        { concurrency: 2 },
      );
    }),

    setState: Effect.fn("ForgejoIssues.setState")(function* (key: string, state: string) {
      const wanted = ISSUE_STATES.find((candidate) => candidate.name === state);
      if (wanted === undefined) {
        return yield* issueError("Choose a state supported by Forgejo.");
      }
      const { path } = yield* issueTarget(key);
      yield* getIssue(path);
      yield* write({ path, method: "PATCH", body: { state: wanted.category } });
    }),

    setReaction: Effect.fn("ForgejoIssues.setReaction")(function* (input: IssueReactionInput) {
      const { path } = yield* issueTarget(input.key);
      if (input.subjectId !== undefined && !/^[1-9]\d{0,15}$/.test(input.subjectId)) {
        return yield* issueError("Invalid Forgejo comment reference.");
      }
      const issue = yield* getIssue(path);
      let target = path;
      if (input.subjectId !== undefined) {
        target = `${repoPath(scope.scope)}/issues/comments/${input.subjectId}`;
        const comment = yield* read({ path: target }, Schema.Struct({ html_url: Schema.String }));
        const issueUrl = URL.parse(issue.html_url);
        const commentUrl = URL.parse(comment.html_url);
        if (
          !issueUrl ||
          !commentUrl ||
          commentUrl.origin !== issueUrl.origin ||
          commentUrl.pathname !== issueUrl.pathname ||
          commentUrl.hash !== `#issuecomment-${input.subjectId}`
        ) {
          return yield* issueError("This comment does not belong to the selected Forgejo issue.");
        }
      }
      yield* write({
        path: `${target}/reactions`,
        method: input.reacted ? "POST" : "DELETE",
        body: { content: FORGEJO_REACTIONS[input.content] },
      });
    }),
  };
}
