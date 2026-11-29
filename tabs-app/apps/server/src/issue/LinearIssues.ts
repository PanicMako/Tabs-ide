import { createHash } from "node:crypto";
import {
  IssueOperationError,
  MAX_ISSUE_LIST_CURSOR_LENGTH,
  type IssueCandidates,
  type IssueCommentsPage,
  type IssueCreateInput,
  type IssueDetail,
  type IssueEvent,
  type IssueExternalTemplate,
  type IssueLinkedPullRequest,
  type IssueListEntry,
  type IssueListInput,
  type IssueScopeRef,
  type IssueReaction,
  type IssueReactionContent,
  type IssueReactionInput,
  type IssueState,
  type IssueTemplate,
  type IssueTemplateList,
  type IssueUpdateInput,
} from "@tabs/contracts";
import { changeRequestUrlFor, parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const linearHost = "linear.app";
const endpoint = "https://api.linear.app/graphql";
const closedTypes = ["completed", "canceled", "duplicate"];
const stateFields = "id name type position";
const userFields = "id displayName name email";
const pageFields = "pageInfo { hasNextPage endCursor }";
const candidateLabelFields = "id name color description";
const reactionFields = `id emoji user { ${userFields} }`;
const emojiByContent: Record<IssueReactionContent, [emoji: string, name: string]> = {
  "thumbs-up": ["👍", "+1"],
  "thumbs-down": ["👎", "-1"],
  laugh: ["😄", "smile"],
  hooray: ["🎉", "tada"],
  confused: ["😕", "confused"],
  heart: ["❤️", "heart"],
  rocket: ["🚀", "rocket"],
  eyes: ["👀", "eyes"],
};
const contentByEmoji = new Map(
  Object.entries(emojiByContent).flatMap(([content, spellings]) =>
    spellings.map((emoji) => [emoji, content as IssueReactionContent] as const),
  ),
);
const commentFields = `id body createdAt user { ${userFields} } botActor { name } reactions { ${reactionFields} }`;
const summaryFields = `
  id identifier title url createdAt updatedAt
  state { ${stateFields} }
  team { id key }
  assignee { ${userFields} }
  labels { nodes { id name } }
`;
const historyFields = `
  team { id key }
  attachments(first: 50) { nodes { title url metadata } }
  history(first: 100, orderBy: createdAt) {
    nodes {
      id createdAt fromTitle toTitle
      actor { ${userFields} }
      botActor { name }
      fromState { id name type }
      toState { id name type }
      fromAssignee { ${userFields} }
      toAssignee { ${userFields} }
      addedLabels { id name }
      removedLabels { id name }
    }
  }
`;

type State = { id: string; name: string; type: string; position: number };
type Team = { id: string; key: string };
type User = { id: string; displayName: string; name: string; email: string };
type Label = { id: string; name: string };
type LinearTemplate = {
  id: string;
  name: string;
  description: string | null;
  content: string | null;
  type: string;
  hasFormFields: boolean;
  templateData: unknown;
};
const TemplateData = Schema.Struct({
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  description: Schema.optionalKey(Schema.Unknown),
  descriptionData: Schema.optionalKey(Schema.Unknown),
  labelIds: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  assigneeId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeTemplateData = Schema.decodeUnknownOption(
  Schema.Union([Schema.fromJsonString(TemplateData), TemplateData]),
);
type Reaction = { id: string; emoji: string; user: User | null };
type Comment = {
  id: string;
  body: string;
  createdAt: string;
  user: User | null;
  botActor: { name: string } | null;
  reactions?: Reaction[];
};
type Nodes<A> = { nodes: A[] };
type Page<A> = Nodes<A> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type HistoryEntry = {
  id: string;
  createdAt: string;
  actor: User | null;
  botActor: { name: string } | null;
  fromState: Omit<State, "position"> | null;
  toState: Omit<State, "position"> | null;
  fromAssignee: User | null;
  toAssignee: User | null;
  addedLabels: Label[] | null;
  removedLabels: Label[] | null;
  fromTitle: string | null;
  toTitle: string | null;
};
type Attachment = { title?: string | null; url?: string | null; metadata: unknown };
type Issue = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  state: State;
  team: Team;
  assignee: User | null;
  labels: Nodes<Label>;
};
type Detail = Issue & {
  description: string | null;
  reactions?: Reaction[];
  team: Team & { states: Nodes<State> };
  comments: Page<Comment>;
};

const error = (detail: string) => new IssueOperationError({ detail });

function request<A>(token: string, query: string, variables: object) {
  return Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        headers: { authorization: token, "content-type": "application/json" },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) {
        switch (response.status) {
          case 401:
          case 403:
            throw error("Linear rejected the API key or denied access.");
          case 429:
            throw error("Linear rate limit reached. Try again later.");
          default:
            throw error(`Linear returned HTTP ${response.status}.`);
        }
      }
      const body = (await response.json()) as { data?: A; errors?: unknown[] };
      if (body.errors?.length || !body.data) throw error("Linear could not complete the request.");
      return body.data;
    },
    catch: (cause) =>
      cause instanceof IssueOperationError
        ? cause
        : error("Linear did not return a usable response."),
  });
}

export const findLinearTeam = (token: string, team: string) =>
  request<{ teams: Nodes<Team> }>(
    token,
    "query TabsTeam($key: String!) { teams(first: 1, filter: { key: { eq: $key } }) { nodes { id key } } }",
    { key: team },
  ).pipe(
    Effect.flatMap(({ teams }) =>
      teams.nodes[0]
        ? Effect.succeed(teams.nodes[0])
        : Effect.fail(error(`The Linear key cannot access team ${team}.`)),
    ),
  );

const nonEmpty = Schema.String.check(Schema.isMinLength(1));
const AccountPage = Schema.Struct({
  viewer: Schema.Struct({ displayName: Schema.String, name: Schema.String }),
  organization: Schema.Struct({ urlKey: nonEmpty }),
  teams: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: nonEmpty,
        key: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/)),
        name: nonEmpty,
      }),
    ),
    pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(nonEmpty) }),
  }),
});
const decodeAccountPage = Schema.decodeUnknownEffect(AccountPage);

export const probeLinearAccount = Effect.fn("LinearIssues.probeAccount")(
  function* (token: string) {
    const teams = new Map<string, (typeof AccountPage.Type.teams.nodes)[number]>();
    const seenCursors = new Set<string>();
    let after: string | null = null;
    let account = "";
    let workspace = "";
    do {
      const payload: unknown = yield* request(
        token,
        `query TabsLinearAccount($after: String) {
          viewer { displayName name }
          organization { urlKey }
          teams(first: 100, after: $after) {
            nodes { id key name }
            ${pageFields}
          }
        }`,
        { after },
      );
      const page = yield* decodeAccountPage(payload).pipe(
        Effect.mapError(() => error("Linear did not return usable account information.")),
      );
      const viewer = page.viewer.displayName.trim() || page.viewer.name.trim();
      const urlKey = page.organization.urlKey.trim();
      if (!viewer || !urlKey || (workspace && (workspace !== urlKey || account !== viewer)))
        return yield* error("Linear account information changed during discovery.");
      account = viewer;
      workspace = urlKey;
      for (const team of page.teams.nodes) {
        const name = team.name.trim();
        if (!name || [name, team.key, team.id].some((value) => value.includes(token)))
          return yield* error("Linear did not return usable team information.");
        teams.set(team.id, { ...team, name });
      }
      const { hasNextPage, endCursor } = page.teams.pageInfo;
      if (!hasNextPage) break;
      if (!endCursor || seenCursors.has(endCursor) || seenCursors.size >= 99)
        return yield* error("Linear did not return a complete team list.");
      seenCursors.add(endCursor);
      after = endCursor;
    } while (after !== null);
    if (account.includes(token) || workspace.includes(token))
      return yield* error("Linear did not return usable account information.");
    return { account, workspace, teams: [...teams.values()] };
  },
  Effect.timeoutOrElse({
    duration: "25 seconds",
    orElse: () => Effect.fail(error("Linear team discovery timed out.")),
  }),
);

function stateOf(state: Pick<State, "name" | "type">): IssueState {
  return { category: closedTypes.includes(state.type) ? "closed" : "open", name: state.name };
}

function userName(user: User): string {
  return user.displayName || user.name || user.email || user.id;
}

function nextCursor(page: Page<unknown>): string | null {
  return page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
}

function toReactions(rows: readonly Reaction[], viewerId: string | null): IssueReaction[] {
  const groups = new Map<IssueReactionContent, IssueReaction>();
  for (const row of rows) {
    const content = contentByEmoji.get(row.emoji);
    if (!content) continue;
    const previous = groups.get(content);
    const mine = row.user?.id === viewerId;
    groups.set(content, {
      content,
      count: (previous?.count ?? 0) + 1,
      actors:
        row.user && !mine
          ? [...(previous?.actors ?? []), userName(row.user)]
          : (previous?.actors ?? []),
      viewerHasReacted: mine || (previous?.viewerHasReacted ?? false),
    });
  }
  return [...groups.values()];
}

function toComments(page: Page<Comment>, viewerId: string | null): IssueCommentsPage {
  return {
    comments: page.nodes.map((comment) => ({
      id: comment.id,
      author: comment.user ? userName(comment.user) : (comment.botActor?.name ?? "Deleted account"),
      body: comment.body,
      createdAt: comment.createdAt,
      ...(comment.reactions ? { reactions: toReactions(comment.reactions, viewerId) } : {}),
    })),
    nextCursor: nextCursor(page),
  };
}

function toIssueEvents(rows: readonly HistoryEntry[]): IssueEvent[] {
  const events: IssueEvent[] = [];
  for (const entry of rows) {
    const { id, createdAt, fromState, toState, fromAssignee, toAssignee } = entry;
    const actor = entry.actor ? userName(entry.actor) : (entry.botActor?.name ?? null);
    const add = (kind: IssueEvent["kind"], detail: string, suffix: string) => {
      events.push({ id: `${id}:${suffix}`, actor, createdAt, kind, detail });
    };
    if (toState && toState.id !== fromState?.id) {
      const previous = fromState ? stateOf(fromState).category : "open";
      const current = stateOf(toState);
      const kind =
        previous === current.category
          ? "state-changed"
          : current.category === "closed"
            ? "closed"
            : "reopened";
      add(kind, current.name, "state");
    }
    for (const label of entry.addedLabels ?? []) add("labeled", label.name, `label+${label.id}`);
    for (const label of entry.removedLabels ?? [])
      add("unlabeled", label.name, `label-${label.id}`);
    if (fromAssignee && fromAssignee.id !== toAssignee?.id)
      add("unassigned", userName(fromAssignee), "unassigned");
    if (toAssignee && toAssignee.id !== fromAssignee?.id)
      add("assigned", userName(toAssignee), "assigned");
    if (entry.toTitle && entry.toTitle !== entry.fromTitle) add("renamed", entry.toTitle, "title");
  }
  return events;
}

const isAttachmentMetadata = Schema.is(Schema.Record(Schema.String, Schema.Json));

function toLinkedPullRequests(attachments: readonly Attachment[]): IssueLinkedPullRequest[] {
  const links = new Map<string, IssueLinkedPullRequest>();
  for (const attachment of attachments) {
    if (!attachment.url) continue;
    const url = URL.parse(attachment.url);
    if (url?.protocol !== "https:" || url.username || url.password || url.port) continue;
    const provider =
      url.hostname === "github.com" ? "github" : url.hostname === "gitlab.com" ? "gitlab" : null;
    if (!provider) continue;
    const parsed = parseChangeRequestUrl(url.href);
    if (!parsed) continue;
    const { host, repository, number } = parsed;
    const canonical = changeRequestUrlFor(provider, host, repository, number);
    if (!canonical || url.pathname.replace(/\/$/, "").toLowerCase() !== new URL(canonical).pathname)
      continue;
    if (links.has(canonical)) continue;
    const metadata = isAttachmentMetadata(attachment.metadata) ? attachment.metadata : undefined;
    const status = metadata?.["status"];
    links.set(canonical, {
      repository,
      number,
      title: attachment.title?.trim() || `${repository}#${number}`,
      url: url.href,
      state: status === "merged" ? "merged" : status === "closed" ? "closed" : "open",
      isDraft: status === "draft" || metadata?.["draft"] === true,
      closesIssue: false,
    });
  }
  return [...links.values()];
}

function issueSummary(issue: Issue, scope: IssueScopeRef): IssueListEntry {
  return {
    ...scope,
    key: issue.identifier,
    displayKey: issue.identifier,
    title: issue.title,
    url: issue.url,
    state: stateOf(issue.state),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    labels: issue.labels.nodes.map((label) => label.name),
    assignees: issue.assignee ? [userName(issue.assignee)] : [],
  };
}

function issueListFilters(
  input: IssueListInput,
  matchesKey: (key?: string) => boolean,
  allTeams = false,
) {
  const match = /^(?:([A-Za-z0-9_-]+)-|#)?(\d+)$/.exec(input.query ?? "");
  const key = match?.[1]?.toUpperCase();
  const number = match && matchesKey(key) ? Number(match[2]) : null;
  return {
    ...(input.state === "all"
      ? {}
      : {
          state: {
            type: input.state === "closed" ? { in: closedTypes } : { nin: closedTypes },
          },
        }),
    and: [
      ...(input.assignee ? [{ assignee: { displayName: { eq: input.assignee } } }] : []),
      ...(input.labels ?? []).map((name) => ({ labels: { some: { name: { eq: name } } } })),
    ],
    ...(input.query
      ? {
          or: [
            { title: { containsIgnoreCase: input.query } },
            { description: { containsIgnoreCase: input.query } },
            ...(number === null || number > 2_147_483_647
              ? []
              : [
                  {
                    number: { eq: number },
                    ...(allTeams && key ? { team: { key: { eq: key } } } : {}),
                  },
                ]),
          ],
        }
      : {}),
  };
}

const listIssuesPage = (
  token: string,
  input: IssueListInput,
  filter: object,
  after: string | undefined,
) =>
  request<{ issues: Page<Issue> }>(
    token,
    `query TabsIssues($first: Int!, $after: String, $filter: IssueFilter!, $order: PaginationOrderBy!) {
      issues(first: $first, after: $after, filter: $filter, orderBy: $order) {
        nodes { ${summaryFields} }
        ${pageFields}
      }
    }`,
    {
      filter,
      first: input.limit ?? 40,
      after,
      order: input.sort === "created" ? "createdAt" : "updatedAt",
    },
  ).pipe(Effect.map(({ issues }) => issues));

export const listAllLinearTeams = Effect.fn("listAllLinearTeams")(function* (
  token: string,
  teams: readonly { team: string; teamId: string }[],
  input: IssueListInput,
) {
  const teamsById = new Map(teams.map(({ team, teamId }) => [teamId, team] as const));
  const teamKeys = new Set(teams.map(({ team }) => team.toUpperCase()));
  const sortedTeams = [...teamsById].sort(([left], [right]) => left.localeCompare(right));
  const filter = {
    team: { id: { in: sortedTeams.map(([id]) => id) } },
    ...issueListFilters(input, (key) => key === undefined || teamKeys.has(key), true),
  };
  // GraphQL owns a single pagination stream. Bind each cursor to the active project, query,
  // and exact team IDs so a changed team binding cannot reuse an old page position.
  const queryHash = createHash("sha256")
    .update(
      JSON.stringify([
        input.projectId,
        input.sort ?? "updated",
        input.limit ?? 40,
        sortedTeams,
        filter,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  const prefix = `linear-all-v1.${queryHash}.`;
  const after = input.cursor?.slice(prefix.length);
  if (input.cursor !== undefined && (!input.cursor.startsWith(prefix) || !after)) {
    return yield* error("The Linear issue list changed. Refresh to load the first page.");
  }

  const issues = yield* listIssuesPage(token, input, filter, after);
  const cursor = nextCursor(issues);
  const continuation = cursor ? `${prefix}${cursor}` : null;
  if (continuation !== null && continuation.length > MAX_ISSUE_LIST_CURSOR_LENGTH) {
    return yield* error("Linear returned an issue page cursor that exceeded the size limit.");
  }
  if (issues.pageInfo.hasNextPage && (!cursor || cursor === after)) {
    return yield* error("Linear did not return a new issue page cursor.");
  }
  return {
    entries: issues.nodes.slice(0, input.limit ?? 40).flatMap((issue) => {
      const team = teamsById.get(issue.team.id);
      return team === undefined || issue.team.key !== team
        ? []
        : [
            issueSummary(issue, {
              projectId: input.projectId,
              tracker: "linear",
              host: linearHost,
              scope: team,
            }),
          ];
    }),
    nextCursor: continuation,
  };
});

export function linearIssues(token: string, scope: IssueScopeRef, teamId?: string) {
  const matchesTeam = (team: Team) =>
    team.key === scope.scope && (teamId === undefined || team.id === teamId);

  const read = <A extends { team: Team }>(
    key: string,
    fields: string,
    variables: { cursor?: string } = {},
  ) =>
    request<{ issue: A | null }>(
      token,
      `query TabsIssue($key: String!${variables.cursor === undefined ? "" : ", $cursor: String!"}) {
        issue(id: $key) { ${fields} }
      }`,
      { key, ...variables },
    ).pipe(
      Effect.flatMap(({ issue }) =>
        issue && matchesTeam(issue.team)
          ? Effect.succeed(issue)
          : Effect.fail(error("This Linear issue does not belong to the project's team.")),
      ),
    );

  const viewer = request<{ viewer?: { id: string } }>(
    token,
    "query TabsIssueViewer { viewer { id } }",
    {},
  ).pipe(Effect.map(({ viewer }) => viewer?.id ?? null));

  const write = (id: string, input: object) =>
    request<{ issueUpdate: { success: boolean } }>(
      token,
      "mutation TabsUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }",
      { id, input },
    ).pipe(
      Effect.flatMap(({ issueUpdate }) =>
        issueUpdate.success ? Effect.void : Effect.fail(error("Linear did not update the issue.")),
      ),
    );

  const metadata = Effect.fn("linearIssues.metadata")(function* (
    labels: readonly string[] | undefined,
    assignees: readonly string[] | undefined,
  ) {
    if ((assignees?.length ?? 0) > 1)
      return yield* error("Linear supports one assignee per issue.");
    const fields: { labelIds?: string[]; assigneeId?: string | null } = {};
    if (labels !== undefined) fields.labelIds = [];
    if (assignees !== undefined) fields.assigneeId = null;
    if (!labels?.length && !assignees?.length) return fields;

    const data = yield* request<{
      teams: Nodes<Team & { labels: Nodes<Label>; members: Nodes<User> }>;
      issueLabels: Nodes<Label>;
    }>(
      token,
      `query TabsFields($key: String!) {
        teams(first: 1, filter: { key: { eq: $key } }) {
          nodes { id key labels(first: 250) { nodes { id name } } members(first: 250) { nodes { ${userFields} } } }
        }
        issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name } }
      }`,
      { key: scope.scope },
    );
    const team = data.teams.nodes[0];
    if (!team || (teamId !== undefined && !matchesTeam(team)))
      return yield* error("The Linear team is unavailable.");
    for (const label of labels ?? []) {
      const matches = [...team.labels.nodes, ...data.issueLabels.nodes].filter(
        (candidate) =>
          candidate.id === label || candidate.name.toLowerCase() === label.toLowerCase(),
      );
      const ids = [...new Set(matches.map((candidate) => candidate.id))];
      if (ids.length !== 1)
        return yield* error(`Choose an unambiguous Linear label for "${label}".`);
      fields.labelIds?.push(ids[0]!);
    }
    if (assignees?.[0]) {
      const assignee = assignees[0].toLowerCase();
      const matches = team.members.nodes.filter((user) =>
        [user.id, user.displayName, user.name, user.email].some(
          (candidate) => candidate?.toLowerCase() === assignee,
        ),
      );
      if (matches.length !== 1)
        return yield* error("Choose a unique Linear team member by name or email.");
      fields.assigneeId = matches[0]!.id;
    }
    return fields;
  });

  return {
    list: Effect.fn("linearIssues.list")(function* (input: IssueListInput) {
      const filter = {
        team: { key: { eq: scope.scope }, ...(teamId === undefined ? {} : { id: { eq: teamId } }) },
        ...issueListFilters(input, (key) => key === undefined || key === scope.scope.toUpperCase()),
      };
      const issues = yield* listIssuesPage(token, input, filter, input.cursor);
      return {
        entries: issues.nodes
          .filter((issue) => matchesTeam(issue.team))
          .map((issue) => issueSummary(issue, scope)),
        nextCursor: nextCursor(issues),
      };
    }),
    detail: Effect.fn("linearIssues.detail")(function* (key: string) {
      const issue = yield* read<Detail>(
        key,
        `${summaryFields}
        description
        reactions { ${reactionFields} }
        team { states(first: 100) { nodes { ${stateFields} } } }
        comments(first: 50, orderBy: createdAt) { nodes { ${commentFields} } ${pageFields} }`,
      );
      const [viewerId, activity] = yield* Effect.all(
        [
          Effect.catch(viewer, () => Effect.succeed(null)),
          read<{ team: Team; history?: Nodes<HistoryEntry>; attachments?: Nodes<Attachment> }>(
            key,
            historyFields,
          ).pipe(Effect.catch(() => Effect.succeed(null))),
        ],
        { concurrency: "unbounded" },
      );
      const page = toComments(issue.comments, viewerId);
      return {
        ...issueSummary(issue, scope),
        body: issue.description ?? "",
        ...(issue.reactions ? { reactions: toReactions(issue.reactions, viewerId) } : {}),
        comments: page.comments,
        events: activity?.history ? toIssueEvents(activity.history.nodes) : null,
        linkedPullRequests: toLinkedPullRequests(activity?.attachments?.nodes ?? []),
        nextCommentCursor: page.nextCursor,
        states: issue.team.states.nodes
          .toSorted((left, right) => left.position - right.position)
          .map(stateOf),
      } satisfies IssueDetail;
    }),
    comments: (key: string, cursor: string) =>
      read<{ team: Team; comments: Page<Comment> }>(
        key,
        `team { id key } comments(first: 50, after: $cursor, orderBy: createdAt) { nodes { ${commentFields} } ${pageFields} }`,
        { cursor },
      ).pipe(
        Effect.flatMap((issue) =>
          Effect.map(
            Effect.catch(viewer, () => Effect.succeed(null)),
            (viewerId) => toComments(issue.comments, viewerId),
          ),
        ),
      ),
    candidates: Effect.fn("linearIssues.candidates")(function* () {
      const { teams, issueLabels } = yield* request<{
        teams: Nodes<
          Team & {
            labels: Page<Label & { color: string; description: string | null }>;
            members: Page<User & { avatarUrl: string | null }>;
          }
        >;
        issueLabels: Page<Label & { color: string; description: string | null }>;
      }>(
        token,
        `query TabsIssueCandidates($key: String!) {
          teams(first: 1, filter: { key: { eq: $key } }) {
            nodes {
              id key
              labels(first: 250) { nodes { ${candidateLabelFields} } ${pageFields} }
              members(first: 250) { nodes { id displayName name avatarUrl } ${pageFields} }
            }
          }
          issueLabels(first: 250, filter: { team: { null: true } }) {
            nodes { ${candidateLabelFields} } ${pageFields}
          }
        }`,
        { key: scope.scope },
      );
      const team = teams.nodes[0];
      if (!team || (teamId !== undefined && !matchesTeam(team)))
        return yield* error("The Linear team is unavailable.");

      const labels = new Map(
        [...team.labels.nodes, ...issueLabels.nodes].map(({ id, name, color, description }) => [
          id,
          { name: name.trim(), color, description },
        ]),
      );
      return {
        labels: [...labels.values()].filter((label) => label.name !== ""),
        assignees: team.members.nodes.flatMap((user) => {
          const id = user.id.trim();
          return id
            ? [
                {
                  id,
                  login: user.displayName.trim() || id,
                  name: user.name,
                  avatarUrl: user.avatarUrl,
                },
              ]
            : [];
        }),
        truncated:
          team.labels.pageInfo.hasNextPage ||
          team.members.pageInfo.hasNextPage ||
          issueLabels.pageInfo.hasNextPage,
      } satisfies IssueCandidates;
    }),
    templates: Effect.fn("linearIssues.templates")(function* () {
      const data = yield* request<{
        teams: Nodes<Team & { templates: Nodes<LinearTemplate>; labels: Nodes<Label> }>;
        issueLabels: Nodes<Label>;
      }>(
        token,
        `query TabsIssueTemplates($key: String!) {
          teams(first: 1, filter: { key: { eq: $key } }) {
            nodes {
              id key
              templates { nodes { id name description content type hasFormFields templateData } }
              labels(first: 250) { nodes { id name } }
            }
          }
          issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name } }
        }`,
        { key: scope.scope },
      );
      const team = data.teams.nodes[0];
      if (!team || (teamId !== undefined && !matchesTeam(team)))
        return yield* error("The Linear team is unavailable.");

      const labels = [...team.labels.nodes, ...data.issueLabels.nodes];
      const labelNames = new Map(labels.map((label) => [label.id, label.name.trim()]));
      const templates: IssueTemplate[] = [];
      const externalTemplates: IssueExternalTemplate[] = [];
      for (const template of team.templates.nodes) {
        const key = template.id.trim();
        const name = template.name.trim();
        if (template.type !== "issue" || !key || !name) continue;
        const about = template.description ?? "";
        const decoded = decodeTemplateData(template.templateData);
        const fields: typeof TemplateData.Type = decoded._tag === "Some" ? decoded.value : {};
        const body =
          template.content ?? (typeof fields.description === "string" ? fields.description : null);
        if (template.hasFormFields || (body === null && fields.descriptionData != null)) {
          const url = new URL(`https://linear.app/team/${encodeURIComponent(team.key)}/new`);
          url.searchParams.set("template", key);
          externalTemplates.push({ name, about, url: url.href });
          continue;
        }
        const assignee = fields.assigneeId?.trim();
        templates.push({
          key,
          name,
          about,
          title: fields.title ?? "",
          body: body ?? "",
          labels: (fields.labelIds ?? []).flatMap((id) => {
            const label = labelNames.get(id);
            return label ? [label] : [];
          }),
          assignees: assignee ? [assignee] : [],
        });
      }
      return { templates, externalTemplates, blankIssuesEnabled: true } satisfies IssueTemplateList;
    }),
    create: Effect.fn("linearIssues.create")(function* (input: IssueCreateInput) {
      const team = yield* findLinearTeam(token, scope.scope);
      if (!matchesTeam(team)) return yield* error("The Linear team is unavailable.");
      const fields = yield* metadata(
        input.labels.length ? input.labels : undefined,
        input.assignees.length ? input.assignees : undefined,
      );
      const { issueCreate } = yield* request<{
        issueCreate: { success: boolean; issue: Pick<Issue, "identifier" | "url"> | null };
      }>(
        token,
        `mutation TabsCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }`,
        { input: { teamId: team.id, title: input.title, description: input.body, ...fields } },
      );
      if (!issueCreate.success || !issueCreate.issue)
        return yield* error("Linear did not create the issue.");
      return {
        key: issueCreate.issue.identifier,
        displayKey: issueCreate.issue.identifier,
        url: issueCreate.issue.url,
      };
    }),
    comment: Effect.fn("linearIssues.comment")(function* (key: string, body: string) {
      const issue = yield* read<{ id: string; team: Team }>(key, "id team { id key }");
      const { commentCreate } = yield* request<{ commentCreate: { success: boolean } }>(
        token,
        "mutation TabsComment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }",
        { input: { issueId: issue.id, body } },
      );
      if (!commentCreate.success) return yield* error("Linear did not post the comment.");
    }),
    setReaction: Effect.fn("linearIssues.setReaction")(function* (input: IssueReactionInput) {
      const issue = yield* read<{ id: string; team: Team; reactions: Reaction[] }>(
        input.key,
        `id team { id key } reactions { ${reactionFields} }`,
      );
      const viewerId = yield* viewer;
      if (!viewerId) return yield* error("Linear did not identify the connected account.");
      let reactions = issue.reactions;
      if (input.subjectId !== undefined) {
        const { comment } = yield* request<{
          comment: { issue: { id: string }; reactions: Reaction[] } | null;
        }>(
          token,
          `query TabsReactionComment($id: String!) { comment(id: $id) { issue { id } reactions { ${reactionFields} } } }`,
          { id: input.subjectId },
        );
        if (comment?.issue.id !== issue.id) {
          return yield* error("This comment does not belong to the selected issue.");
        }
        reactions = comment.reactions;
      }
      const current = reactions.find(
        (reaction) =>
          reaction.user?.id === viewerId && contentByEmoji.get(reaction.emoji) === input.content,
      );
      if (Boolean(current) === input.reacted) return;
      if (current) {
        const { reactionDelete } = yield* request<{ reactionDelete: { success: boolean } }>(
          token,
          "mutation TabsReactionRemove($id: String!) { reactionDelete(id: $id) { success } }",
          { id: current.id },
        );
        if (!reactionDelete.success) return yield* error("Linear did not remove the reaction.");
        return;
      }
      const { reactionCreate } = yield* request<{ reactionCreate: { success: boolean } }>(
        token,
        "mutation TabsReactionAdd($input: ReactionCreateInput!) { reactionCreate(input: $input) { success } }",
        {
          input: {
            emoji: emojiByContent[input.content][0],
            ...(input.subjectId === undefined
              ? { issueId: issue.id }
              : { commentId: input.subjectId }),
          },
        },
      );
      if (!reactionCreate.success) return yield* error("Linear did not add the reaction.");
    }),
    update: Effect.fn("linearIssues.update")(function* (key: string, input: IssueUpdateInput) {
      const issue = yield* read<{ id: string; team: Team }>(key, "id team { id key }");
      const fields = yield* metadata(input.labels, input.assignees);
      yield* write(issue.id, { title: input.title, description: input.body, ...fields });
    }),
    setState: Effect.fn("linearIssues.setState")(function* (key: string, state: string) {
      const issue = yield* read<{ id: string; team: Detail["team"] }>(
        key,
        `id team { id key states(first: 100) { nodes { ${stateFields} } } }`,
      );
      const target = issue.team.states.nodes.find(
        (candidate) => candidate.name.toLowerCase() === state.toLowerCase(),
      );
      if (!target) return yield* error("Choose a state supported by the Linear team.");
      yield* write(issue.id, { stateId: target.id });
    }),
  };
}
