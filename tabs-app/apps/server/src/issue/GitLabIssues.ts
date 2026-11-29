import {
  PositiveInt,
  TrimmedNonEmptyString,
  type IssueCandidates,
  type IssueCommentsPage,
  type IssueCreateInput,
  type IssueDetail,
  type IssueEvent,
  type IssueListEntry,
  type IssueListInput,
  type IssueReactionInput,
  type IssueScopeRef,
  type IssueState,
  type IssueTemplateList,
  type IssueUpdateInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import {
  decodeAwardEmojiJson,
  gitLabAwardName,
  gitLabRestAwardReactions,
} from "../pullRequest/gitLabMergeRequestJson.ts";
import type { GitLabCli } from "../sourceControl/GitLabCli.ts";
import { issueError } from "./GitHubIssues.ts";

const User = Schema.Struct({
  id: PositiveInt,
  username: TrimmedNonEmptyString,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  avatar_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const Label = Schema.Struct({
  name: TrimmedNonEmptyString,
  color: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const TemplateEntry = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const Template = Schema.Struct({ content: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const CreatedIssue = Schema.Struct({
  iid: PositiveInt,
  web_url: TrimmedNonEmptyString,
});
const Issue = Schema.Struct({
  ...CreatedIssue.fields,
  title: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  created_at: Schema.String,
  updated_at: Schema.String,
  state: Schema.Literals(["opened", "closed"]),
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(User),
});
const Note = Schema.Struct({
  id: PositiveInt,
  author: Schema.NullOr(User),
  body: Schema.String,
  created_at: Schema.String,
  system: Schema.Boolean,
});

const LabelEvent = Schema.Struct({
  id: PositiveInt,
  action: Schema.Literals(["add", "remove"]),
  created_at: Schema.String,
  user: Schema.NullOr(User),
  label: Schema.NullOr(Label),
});

function noteEvent(note: typeof Note.Type, issueUrl: string): IssueEvent | null {
  if (!note.system || !Number.isFinite(Date.parse(note.created_at))) return null;
  const body = note.body.trim();
  const base = {
    id: `note-${note.id}`,
    actor: note.author?.username ?? null,
    createdAt: note.created_at,
  };
  if (body === "closed" || body === "reopened") return { ...base, kind: body, detail: null };
  const assignee = /^(assigned to|unassigned) @?(.+)$/.exec(body);
  if (assignee) {
    return {
      ...base,
      kind: assignee[1] === "assigned to" ? "assigned" : "unassigned",
      detail: assignee[2]?.trim() || null,
    };
  }
  if (body.startsWith("changed title")) {
    return { ...base, kind: "renamed", detail: /\{\+(.+)\+\}/.exec(body)?.[1]?.trim() ?? null };
  }
  const mention = /^mentioned in (merge request !|issue #)([1-9]\d*)$/.exec(body);
  if (mention) {
    const resource = mention[1] === "merge request !" ? "merge_requests" : "issues";
    const project = issueUrl.split("/-/")[0];
    const referenceUrl = project ? `${project}/-/${resource}/${mention[2]}` : undefined;
    return {
      ...base,
      kind: "referenced",
      detail: body.slice("mentioned in ".length),
      ...(referenceUrl ? { referenceUrl } : {}),
    };
  }
  return null;
}

const Award = Schema.Struct({
  id: PositiveInt,
  name: TrimmedNonEmptyString,
  user: Schema.Struct({ username: TrimmedNonEmptyString }),
});
const Viewer = Schema.Struct({ username: TrimmedNonEmptyString });

const noteAwardQuery = `query($fullPath: ID!, $iid: String!, $cursor: String) {
  currentUser { username }
  project(fullPath: $fullPath) {
    mergeRequest: issue(iid: $iid) {
      notes(first: 30, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id awardEmoji { nodes { name user { username } } } }
      }
    }
  }
}`;

const states = {
  opened: { category: "open", name: "Open" },
  closed: { category: "closed", name: "Closed" },
} as const satisfies Record<string, IssueState>;

const candidateLimit = 100;
const commentLimit = 30;
const templateLimit = 20;
const awardPageLimit = 10;
const historyPageLimit = 4;

function pageNumber(
  cursor: string | undefined,
): Effect.Effect<number, ReturnType<typeof issueError>> {
  if (cursor === undefined) return Effect.succeed(1);
  return /^[1-9]\d{0,6}$/.test(cursor)
    ? Effect.succeed(Number(cursor))
    : Effect.fail(issueError("Invalid GitLab page cursor."));
}

function pageBody(stdout: string, page: number, limit: number) {
  const separator = /^HTTP\/[\s\S]*?\r?\n\r?\n/.exec(stdout)?.[0];
  const header = /^x-next-page:[ \t]*([1-9]\d{0,6})?[ \t]*\r?$/im.exec(separator ?? "");
  return {
    body: separator === undefined ? stdout : stdout.slice(separator.length),
    next(size: number) {
      if (header !== null) return header[1] && Number(header[1]) > page ? header[1] : null;
      return size >= limit && page < 9_999_999 ? String(page + 1) : null;
    },
  };
}

function pagedPath(
  path: string,
  page: number,
  limit: number,
  params: Record<string, string> = {},
): string {
  return `${path}?${new URLSearchParams({ ...params, page: String(page), per_page: String(limit) })}`;
}

export function gitlabIssues(
  glab: Pick<GitLabCli["Service"], "execute">,
  cwd: string,
  scope: IssueScopeRef,
) {
  const project = `projects/${encodeURIComponent(scope.scope)}`;
  const issues = `${project}/issues`;

  const request = (
    path: string,
    options: {
      method?: "PUT" | "POST" | "DELETE";
      body?: object;
      includeHeaders?: boolean;
    } = {},
  ) =>
    glab
      .execute({
        cwd,
        args: [
          "api",
          "--hostname",
          scope.host,
          path,
          ...(options.includeHeaders ? ["--include"] : []),
          ...(options.method ? ["--method", options.method] : []),
          ...(options.body === undefined
            ? []
            : ["--input", "-", "--header", "Content-Type: application/json"]),
        ],
        ...(options.body === undefined ? {} : { stdin: JSON.stringify(options.body) }),
      })
      .pipe(
        Effect.mapError((error) => issueError(error.detail)),
        Effect.flatMap(({ stdout, stdoutTruncated }) =>
          stdoutTruncated
            ? Effect.fail(
                issueError("GitLab returned an issue response that exceeded the size limit."),
              )
            : Effect.succeed(stdout),
        ),
      );

  const decode = <A>(schema: Schema.Codec<A>, body: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
      Effect.mapError(() => issueError("GitLab returned an unreadable issue response.")),
    );

  const read = <A>(path: string, schema: Schema.Codec<A>) =>
    request(path).pipe(Effect.flatMap((body) => decode(schema, body)));

  const readPage = <A>(
    path: string,
    schema: Schema.Codec<A>,
    page: number,
    limit: number,
    params?: Record<string, string>,
  ) =>
    request(pagedPath(path, page, limit, params), { includeHeaders: true }).pipe(
      Effect.flatMap((stdout) => {
        const { body, next } = pageBody(stdout, page, limit);
        return decode(Schema.Array(schema), body).pipe(
          Effect.map((rows) => ({ rows, nextCursor: next(rows.length) })),
        );
      }),
    );

  const viewer = () => read("user", Viewer).pipe(Effect.map(({ username }) => username));
  const collectAwards = Effect.fn("GitLabIssues.collectAwards")(function* (path: string) {
    const awards: Array<typeof Award.Type> = [];
    let page = 1;
    for (let count = 0; count < awardPageLimit; count++) {
      const result = yield* readPage(path, Award, page, candidateLimit);
      awards.push(...result.rows);
      if (result.nextCursor === null) return awards;
      page = Number(result.nextCursor);
    }
    return yield* issueError("GitLab returned too many issue reactions to load safely.");
  });

  const noteAwards = (key: string, cursor: string | null) =>
    request("graphql", {
      method: "POST",
      body: {
        query: noteAwardQuery,
        variables: { fullPath: scope.scope, iid: key, cursor },
      },
    }).pipe(
      Effect.flatMap((body) => {
        const decoded = decodeAwardEmojiJson(body);
        // Older GitLab installations omit awards from Note. Leave their comments readable.
        if (!Result.isSuccess(decoded)) {
          return Effect.fail(issueError("Could not load GitLab comment reactions."));
        }
        return Effect.succeed(decoded.success);
      }),
    );

  const summary = (row: typeof Issue.Type): IssueListEntry => ({
    ...scope,
    key: String(row.iid),
    displayKey: `#${row.iid}`,
    title: row.title,
    url: row.web_url,
    state: states[row.state],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    labels: row.labels,
    assignees: row.assignees.map((user) => user.username),
  });

  const notePage = (key: string, page: number) =>
    readPage(`${issues}/${key}/notes`, Note, page, commentLimit, {
      order_by: "created_at",
      sort: "asc",
    });

  const issueHistory = Effect.fn("GitLabIssues.issueHistory")(function* (
    key: string,
    url: string,
    initial: { rows: ReadonlyArray<typeof Note.Type>; nextCursor: string | null },
  ) {
    const events: IssueEvent[] = [];
    let page = initial;
    for (let read = 1; read <= historyPageLimit; read++) {
      for (const note of page.rows) {
        const event = noteEvent(note, url);
        if (event !== null) events.push(event);
      }
      if (page.nextCursor === null || read === historyPageLimit) break;
      page = yield* notePage(key, Number(page.nextCursor)).pipe(
        Effect.orElseSucceed(() => ({ rows: [], nextCursor: null })),
      );
    }

    let nextLabelPage: string | null = "1";
    for (let read = 0; read < historyPageLimit && nextLabelPage !== null; read++) {
      const pageNumber: number = Number(nextLabelPage);
      const labels = yield* readPage(
        `${issues}/${key}/resource_label_events`,
        LabelEvent,
        pageNumber,
        candidateLimit,
      ).pipe(Effect.orElseSucceed(() => null));
      if (labels === null) break;
      for (const event of labels.rows) {
        if (!Number.isFinite(Date.parse(event.created_at))) continue;
        events.push({
          id: `label-${event.id}`,
          actor: event.user?.username ?? null,
          createdAt: event.created_at,
          kind: event.action === "add" ? "labeled" : "unlabeled",
          detail: event.label?.name ?? null,
        });
      }
      nextLabelPage = labels.nextCursor;
    }

    return events;
  });

  const notes = (key: string, page: number, awardCursor: string | null | undefined) =>
    Effect.all(
      [
        notePage(key, page),
        awardCursor === undefined
          ? Effect.succeed(null)
          : noteAwards(key, awardCursor).pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: 2 },
    ).pipe(
      Effect.map(([page, awards]) => ({
        page,
        comments: page.rows
          .filter((note) => !note.system)
          .map((note) => {
            const id = String(note.id);
            return {
              id,
              author: note.author?.username ?? "",
              body: note.body,
              createdAt: note.created_at,
              ...(awards ? { reactions: awards.reactionsByNoteId.get(id) ?? [] } : {}),
            };
          }),
        nextCursor:
          page.nextCursor !== null && awards?.nextCursor
            ? `${page.nextCursor}:${encodeURIComponent(awards.nextCursor)}`
            : page.nextCursor,
      })),
    );

  // Candidate picks carry a numeric ID. Existing assignees and typed values use usernames.
  const assigneeIds = (names: readonly string[]) =>
    Effect.forEach(
      names,
      (name) => {
        const id = Number(name);
        if (/^[1-9]\d*$/.test(name) && Number.isSafeInteger(id)) return Effect.succeed(id);
        return read(`users?${new URLSearchParams({ username: name })}`, Schema.Array(User)).pipe(
          Effect.flatMap((users) => {
            const user = users.find(
              (candidate) => candidate.username.toLowerCase() === name.toLowerCase(),
            );
            return user === undefined
              ? Effect.fail(issueError(`GitLab could not find the user "${name}".`))
              : Effect.succeed(user.id);
          }),
        );
      },
      { concurrency: 4 },
    ).pipe(Effect.map((ids) => [...new Set(ids)]));

  return {
    list: Effect.fn("GitLabIssues.list")(function* (input: IssueListInput) {
      const page = yield* pageNumber(input.cursor);
      const { rows, nextCursor } = yield* readPage(issues, Issue, page, input.limit ?? 30, {
        scope: "all",
        order_by: input.sort === "created" ? "created_at" : "updated_at",
        sort: "desc",
        ...(input.state === "all" ? {} : { state: input.state === "open" ? "opened" : "closed" }),
        ...(input.query === undefined ? {} : { search: input.query, in: "title,description" }),
        ...(input.labels?.length ? { labels: input.labels.join(",") } : {}),
        ...(input.assignee === undefined ? {} : { assignee_username: input.assignee }),
      });
      return { entries: rows.map(summary), nextCursor };
    }),
    detail: Effect.fn("GitLabIssues.detail")(function* (key: string) {
      const [row, notesResult, reactions] = yield* Effect.all(
        [
          read(`${issues}/${key}`, Issue),
          notes(key, 1, null),
          Effect.all([viewer(), collectAwards(`${issues}/${key}/award_emoji`)], {
            concurrency: 2,
          }).pipe(
            Effect.map(([login, awards]) => gitLabRestAwardReactions(awards, login)),
            Effect.orElseSucceed(() => undefined),
          ),
        ],
        { concurrency: 3 },
      );
      const events = yield* issueHistory(key, row.web_url, notesResult.page).pipe(
        Effect.timeout("3 seconds"),
        Effect.orElseSucceed(() =>
          notesResult.page.rows.flatMap((note) => noteEvent(note, row.web_url) ?? []),
        ),
      );
      return {
        ...summary(row),
        body: row.description ?? "",
        ...(reactions === undefined ? {} : { reactions }),
        states: [states.opened, states.closed],
        comments: notesResult.comments,
        nextCommentCursor: notesResult.nextCursor,
        events,
      } satisfies IssueDetail;
    }),
    comments: Effect.fn("GitLabIssues.comments")(function* (key: string, cursor: string) {
      const separator = cursor.indexOf(":");
      const page = yield* pageNumber(separator === -1 ? cursor : cursor.slice(0, separator));
      const awardCursor =
        separator === -1
          ? undefined
          : yield* Effect.try({
              try: () => decodeURIComponent(cursor.slice(separator + 1)),
              catch: () => issueError("Invalid GitLab comment cursor."),
            });
      const { comments, nextCursor } = yield* notes(key, page, awardCursor);
      return { comments, nextCursor } satisfies IssueCommentsPage;
    }),
    candidates: () =>
      Effect.all(
        [
          readPage(`${project}/labels`, Label, 1, candidateLimit),
          readPage(`${project}/members/all`, User, 1, candidateLimit),
        ],
        { concurrency: 2 },
      ).pipe(
        Effect.map(
          ([labels, members]): IssueCandidates => ({
            labels: labels.rows.map((label) => ({
              name: label.name,
              color: label.color ?? null,
              description: label.description ?? null,
            })),
            assignees: members.rows.map((member) => ({
              id: String(member.id),
              login: member.username,
              name: member.name ?? null,
              avatarUrl: member.avatar_url ?? null,
            })),
            truncated: labels.nextCursor !== null || members.nextCursor !== null,
          }),
        ),
      ),
    create: Effect.fn("GitLabIssues.create")(function* (input: IssueCreateInput) {
      const assignee_ids = yield* assigneeIds(input.assignees);
      const body = yield* request(issues, {
        method: "POST",
        body: {
          title: input.title,
          description: input.body,
          labels: input.labels.join(","),
          assignee_ids,
        },
      });
      const created = yield* decode(CreatedIssue, body);
      return { key: String(created.iid), displayKey: `#${created.iid}`, url: created.web_url };
    }),
    update: Effect.fn("GitLabIssues.update")(function* (key: string, input: IssueUpdateInput) {
      const assignee_ids =
        input.assignees === undefined ? undefined : yield* assigneeIds(input.assignees);
      yield* request(`${issues}/${key}`, {
        method: "PUT",
        body: {
          title: input.title,
          description: input.body,
          labels: input.labels?.join(","),
          assignee_ids,
        },
      });
    }),
    comment: (key: string, body: string) =>
      request(`${issues}/${key}/notes`, { method: "POST", body: { body } }).pipe(Effect.asVoid),
    setState: (key: string, state: string) => {
      const stateEvent =
        state === states.closed.name ? "close" : state === states.opened.name ? "reopen" : null;
      return stateEvent === null
        ? Effect.fail(issueError("Choose a state supported by GitLab."))
        : request(`${issues}/${key}`, {
            method: "PUT",
            body: { state_event: stateEvent },
          }).pipe(Effect.asVoid);
    },
    templates: Effect.fn("GitLabIssues.templates")(function* () {
      const path = `${project}/templates/issues`;
      const entries = yield* read(path, Schema.Array(TemplateEntry));
      const templates = yield* Effect.forEach(
        entries.filter(({ key }) => key !== "." && key !== "..").slice(0, templateLimit),
        ({ key, name }) =>
          read(`${path}/${encodeURIComponent(key)}`, Template).pipe(
            Effect.map(({ content }) => ({
              key,
              name: name?.trim() || key,
              about: "",
              title: "",
              body: (content ?? "").slice(0, 65_536),
              labels: [],
              assignees: [],
            })),
          ),
        { concurrency: 4 },
      );
      return { templates, blankIssuesEnabled: true } satisfies IssueTemplateList;
    }),
    setReaction: Effect.fn("GitLabIssues.setReaction")(function* (input: IssueReactionInput) {
      const { subjectId, key } = input;
      if (subjectId !== undefined && !/^[1-9]\d{0,15}$/.test(subjectId)) {
        return yield* issueError("Invalid GitLab comment reference.");
      }
      const issue = `${issues}/${key}`;
      const path = `${subjectId === undefined ? issue : `${issue}/notes/${subjectId}`}/award_emoji`;
      const name = gitLabAwardName(input.content);
      if (input.reacted) {
        return yield* request(`${path}?${new URLSearchParams({ name })}`, { method: "POST" }).pipe(
          Effect.asVoid,
        );
      }

      const login = (yield* viewer()).toLowerCase();
      const awards = yield* collectAwards(path);
      const ownedAward = awards.find(
        (award) => award.name.toLowerCase() === name && award.user.username.toLowerCase() === login,
      );
      if (ownedAward) {
        yield* request(`${path}/${ownedAward.id}`, { method: "DELETE" });
      }
    }),
  };
}
