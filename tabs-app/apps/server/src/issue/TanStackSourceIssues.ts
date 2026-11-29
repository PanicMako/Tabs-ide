import {
  PositiveInt,
  type IssueOperationError,
  TrimmedNonEmptyString,
  type IssueCandidates,
  type IssueCommentsPage,
  type IssueCreateInput,
  type IssueCreateResult,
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
import { TANSTACK_SOURCE_HOST, tanStackSourceRepositoryPath } from "@tabs/shared/sourceControl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeCursor, readMerged } from "../pullRequest/tanStackSourceListing.ts";
import * as Api from "../sourceControl/TanStackSourceApi.ts";
import * as Json from "../sourceControl/tanStackSourceJson.ts";
import { issueError } from "./GitHubIssues.ts";

const STATES = {
  open: { category: "open", name: "Open" },
  closed: { category: "closed", name: "Closed" },
} as const satisfies Record<IssueState["category"], IssueState>;

const EVENT_KINDS = new Map<string, IssueEvent["kind"]>([
  ["closed", "closed"],
  ["reopened", "reopened"],
  ["labeled", "labeled"],
  ["unlabeled", "unlabeled"],
  ["assigned", "assigned"],
  ["unassigned", "unassigned"],
  ["renamed", "renamed"],
  ["linked_from", "referenced"],
  ["referenced", "referenced"],
]);

const IssueNumber = PositiveInt.check(Schema.isLessThan(1e12));
const EpochMillis = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 }));
const IssueRow = Schema.Struct({
  number: IssueNumber,
  title: Schema.String,
  state: Schema.Literals(["open", "closed"]),
  kind: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  assignees: Schema.optional(Schema.Array(Schema.Union([TrimmedNonEmptyString, Json.User]))),
  createdAt: EpochMillis,
  moderation: Schema.optional(Schema.String),
});
type IssueRow = typeof IssueRow.Type;
const IssueRows = Schema.Struct({
  items: Schema.Array(IssueRow),
  next: Schema.NullOr(TrimmedNonEmptyString),
});
const TimelineEntry = Schema.Struct({
  id: Schema.optional(PositiveInt),
  comment: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(Schema.String)),
  actor: Schema.optional(Schema.NullOr(Schema.String)),
  event: Schema.optional(Schema.String),
  moderation: Schema.optional(Schema.String),
  at: EpochMillis,
});
const Detail = Schema.Struct({
  ...IssueRow.fields,
  body: Schema.NullOr(Schema.String),
  locked: Schema.optional(Schema.Boolean),
  timeline: Schema.Array(TimelineEntry),
  next: Schema.NullOr(TrimmedNonEmptyString),
  fixedBy: Schema.optional(
    Schema.Array(
      Schema.Struct({
        number: PositiveInt,
        title: Schema.String,
        state: Schema.Literals(["open", "closed", "merged"]),
      }),
    ),
  ),
});
type Detail = typeof Detail.Type;
const Labels = Schema.Array(
  Schema.Struct({
    name: TrimmedNonEmptyString,
    color: Schema.NullOr(Schema.String),
    description: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const Created = Schema.Struct({ number: IssueNumber });

const isVisible = ({ moderation }: { readonly moderation?: string | undefined }) =>
  moderation === undefined || moderation === "visible";

function conversation(detail: Detail) {
  const comments: Array<IssueCommentsPage["comments"][number]> = [];
  const events: IssueEvent[] = [];
  for (const [index, entry] of detail.timeline.entries()) {
    if (!isVisible(entry)) continue;
    const createdAt = Json.iso(entry.at);
    if (entry.event !== undefined) {
      const kind = EVENT_KINDS.get(entry.event);
      if (kind !== undefined) {
        events.push({
          id: `${detail.number}:${entry.at}:${index}`,
          kind,
          actor: entry.actor ?? null,
          createdAt,
          detail: null,
        });
      }
    } else if (entry.id !== undefined && entry.comment != null) {
      comments.push({
        id: String(entry.id),
        author: entry.author ?? "Unknown",
        body: entry.comment,
        createdAt,
      });
    }
  }
  return { comments, events };
}

function apiError(error: Api.TanStackSourceApiError) {
  // Source responses can contain upstream error text. Keep it out of issue RPC errors.
  switch (error.reason) {
    case "unauthenticated":
      return issueError(Api.TANSTACK_SOURCE_SIGN_IN);
    case "not-found":
      return issueError("TanStack Source could not find the requested issue or repository.");
    case "rate-limited":
      return issueError("TanStack Source is rate limiting requests.");
    case "failed":
      return issueError("TanStack Source could not complete the issue request.");
  }
}

export function tanStackSourceIssues(api: Api.TanStackSourceApi["Service"], scope: IssueScopeRef) {
  const repository = tanStackSourceRepositoryPath(scope.scope);
  const target: Effect.Effect<string, IssueOperationError> =
    scope.tracker === "tanstack-source" &&
    scope.host === TANSTACK_SOURCE_HOST &&
    repository === scope.scope
      ? Effect.succeed(`/repos/${repository}`)
      : Effect.fail(issueError("TanStack Source requires a repository on source.tanstack.com."));
  const issueUrl = (number: number) =>
    `https://${TANSTACK_SOURCE_HOST}/@${scope.scope}/issues/${number}`;
  const pathFor = (key: string) =>
    /^[1-9]\d{0,11}$/u.test(key)
      ? target.pipe(Effect.map((path) => `${path}/issues/${key}`))
      : Effect.fail(issueError("Invalid TanStack Source issue reference."));

  const read = <S extends Schema.Codec<unknown, unknown, never, never>>(path: string, schema: S) =>
    Api.read(api, path, schema).pipe(Effect.mapError(apiError));
  const write = (path: string, method: "POST" | "PATCH" | "PUT", body: unknown) =>
    api.request({ path, method, body }).pipe(Effect.mapError(apiError));

  const readIssue = Effect.fn("TanStackSourceIssues.readIssue")(function* (
    key: string,
    cursor?: string,
  ) {
    const path = yield* pathFor(key);
    const request = cursor === undefined ? path : `${path}?${new URLSearchParams({ cursor })}`;
    const issue = yield* read(request, Detail);
    if (String(issue.number) !== key || issue.kind === "pull" || !isVisible(issue)) {
      return yield* issueError("TanStack Source could not find the requested issue.");
    }
    return { issue, path };
  });

  const summary = (row: IssueRow, updatedAt = row.createdAt): IssueListEntry => ({
    ...scope,
    key: String(row.number),
    displayKey: `#${row.number}`,
    title: row.title.trim() || `#${row.number}`,
    url: issueUrl(row.number),
    state: STATES[row.state],
    createdAt: Json.iso(row.createdAt),
    updatedAt: Json.iso(updatedAt),
    labels: row.labels ?? [],
    assignees: (row.assignees ?? []).map((entry) =>
      typeof entry === "string" ? entry : entry.username,
    ),
  });

  const updateMetadata = Effect.fn("TanStackSourceIssues.updateMetadata")(function* (
    path: string,
    input: Pick<IssueUpdateInput, "labels" | "assignees">,
  ) {
    if (input.labels !== undefined) yield* write(`${path}/labels`, "PUT", { labels: input.labels });
    if (input.assignees !== undefined) {
      yield* write(`${path}/assignees`, "PUT", { assignees: input.assignees });
    }
  });

  return {
    list: Effect.fn("TanStackSourceIssues.list")(function* (input: IssueListInput) {
      const path = yield* target;
      if (input.cursor !== undefined && decodeCursor(input.cursor) === null) {
        return yield* issueError("Invalid TanStack Source issue list cursor.");
      }
      const params = new URLSearchParams();
      if (input.query) params.set("query", input.query);
      if (input.assignee) params.set("assignee", input.assignee);
      const [label, ...moreLabels] = input.labels ?? [];
      if (label) params.set("label", label);
      const result = yield* readMerged({
        states: input.state === "all" ? ["open", "closed"] : [input.state],
        cursor: input.cursor,
        limit: input.limit ?? 30,
        maxPages: 5,
        readPage: (state, cursor) => {
          const query = new URLSearchParams(params);
          query.set("state", state);
          if (cursor !== null) query.set("cursor", cursor);
          return read(`${path}/issues?${query}`, IssueRows);
        },
        keep: (row: IssueRow) =>
          row.kind !== "pull" &&
          isVisible(row) &&
          moreLabels.every((name) => row.labels?.includes(name) === true),
      });
      return { entries: result.items.map((row) => summary(row)), nextCursor: result.next };
    }),

    detail: Effect.fn("TanStackSourceIssues.detail")(function* (key: string) {
      const { issue } = yield* readIssue(key);
      const updatedAt = issue.timeline.reduce(
        (latest, entry) => Math.max(latest, entry.at),
        issue.createdAt,
      );
      return {
        ...summary(issue, updatedAt),
        ...conversation(issue),
        body: issue.body ?? "",
        states: [STATES.open, STATES.closed],
        nextCommentCursor: issue.next,
        linkedPullRequests: (issue.fixedBy ?? []).map((pull) => ({
          repository: scope.scope,
          number: pull.number,
          title: pull.title.trim() || `#${pull.number}`,
          url: Json.pullUrl(scope.scope, pull.number),
          state: pull.state,
          isDraft: false,
          closesIssue: true,
        })),
      } satisfies IssueDetail;
    }),

    comments: Effect.fn("TanStackSourceIssues.comments")(function* (key: string, cursor: string) {
      const { issue } = yield* readIssue(key, cursor);
      return {
        comments: conversation(issue).comments,
        nextCursor: issue.next,
      } satisfies IssueCommentsPage;
    }),

    templates: () =>
      Effect.succeed({ templates: [], blankIssuesEnabled: true } satisfies IssueTemplateList),

    candidates: Effect.fn("TanStackSourceIssues.candidates")(function* () {
      const path = yield* target;
      const [labels, viewer] = yield* Effect.all(
        [
          read(`${path}/labels`, Labels),
          read("/user", Json.User).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: 2 },
      );
      const actor = Json.actor(viewer?.username ?? null);
      return {
        labels: labels.map(({ name, color, description }) => ({
          name,
          color,
          description: description ?? null,
        })),
        // Source has no repository collaborator listing.
        assignees: actor === null ? [] : [{ ...actor, id: actor.login }],
        truncated: true,
      } satisfies IssueCandidates;
    }),

    create: Effect.fn("TanStackSourceIssues.create")(function* (input: IssueCreateInput) {
      const path = yield* target;
      const raw = yield* write(`${path}/issues`, "POST", {
        title: input.title,
        ...(input.body.trim() ? { body: input.body } : {}),
      });
      const { number } = yield* Schema.decodeEffect(Schema.fromJsonString(Created))(raw).pipe(
        Effect.mapError(() =>
          issueError("TanStack Source did not return the created issue's number."),
        ),
      );
      const warning = yield* updateMetadata(`${path}/issues/${number}`, {
        ...(input.labels.length ? { labels: input.labels } : {}),
        ...(input.assignees.length ? { assignees: input.assignees } : {}),
      }).pipe(
        Effect.as(undefined),
        Effect.orElseSucceed(
          () =>
            "Some labels or assignees could not be saved. Edit the issue to finish saving them.",
        ),
      );
      return {
        key: String(number),
        displayKey: `#${number}`,
        url: issueUrl(number),
        ...(warning === undefined ? {} : { warning }),
      } satisfies IssueCreateResult;
    }),

    update: Effect.fn("TanStackSourceIssues.update")(function* (
      key: string,
      input: IssueUpdateInput,
    ) {
      const { path } = yield* readIssue(key);
      const { title, body } = input;
      if (title !== undefined || body !== undefined) {
        yield* write(path, "PATCH", { title, body });
      }
      yield* updateMetadata(path, input);
    }),

    comment: Effect.fn("TanStackSourceIssues.comment")(function* (key: string, body: string) {
      const { issue, path } = yield* readIssue(key);
      if (issue.locked) return yield* issueError("This TanStack Source issue is locked.");
      yield* write(`${path}/comments`, "POST", { body });
    }),

    setState: Effect.fn("TanStackSourceIssues.setState")(function* (key: string, name: string) {
      const state = Object.values(STATES).find((candidate) => candidate.name === name);
      if (!state) return yield* issueError("Choose a state supported by TanStack Source.");
      const { path } = yield* readIssue(key);
      yield* write(path, "PATCH", { state: state.category });
    }),

    setReaction: (_input: IssueReactionInput) =>
      Effect.fail(issueError("TanStack Source does not support issue reactions.")),
  };
}
