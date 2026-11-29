import {
  IssueOperationError,
  type IssueCandidates,
  type IssueCommentsPage,
  type IssueCreateInput,
  type IssueDetail,
  type IssueEvent,
  type IssueLinkedPullRequest,
  type IssueListEntry,
  type IssueListInput,
  type IssueReactionInput,
  type IssueScopeRef,
  type IssueState,
  type IssueUpdateInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import {
  ADD_REACTION_GRAPHQL_MUTATION,
  gitHubReactionContent,
  REACTION_GROUPS_FIELDS,
  REMOVE_REACTION_GRAPHQL_MUTATION,
  toReactions,
} from "../pullRequest/gitHubPullRequestJson.ts";
import type { GitHubCli } from "../sourceControl/GitHubCli.ts";
import {
  ISSUE_TEMPLATES_QUERY,
  readGitHubIssueTemplates,
  type GitHubTemplateRepository,
} from "./GitHubIssueTemplates.ts";

type GitHubIssue = {
  node_id?: string;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: "open" | "closed";
  state_reason?: string | null;
  created_at: string;
  updated_at: string;
  labels: Array<{ name: string }>;
  assignees: Array<{ login: string }>;
  pull_request?: unknown;
};

type GitHubComment = {
  node_id?: string;
  issue_url?: string;
  id: number;
  user: { login: string } | null;
  body: string;
  created_at: string;
};

type GitHubIssueReference = {
  number?: number;
  url?: string;
  repository?: { nameWithOwner: string };
  title?: string;
  state?: "OPEN" | "CLOSED" | "MERGED";
  isDraft?: boolean;
};

type GitHubIssueEvent = {
  __typename: string;
  id?: string;
  createdAt?: string;
  actor?: { login: string } | null;
  label?: { name: string } | null;
  assignee?: { login?: string } | null;
  currentTitle?: string;
  source?: GitHubIssueReference | null;
};

type GitHubClosingPullRequestsPage = {
  nodes: ReadonlyArray<GitHubIssueReference | null> | null;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};

const issueEventKinds = new Map<string, IssueEvent["kind"]>([
  ["ClosedEvent", "closed"],
  ["ReopenedEvent", "reopened"],
  ["LabeledEvent", "labeled"],
  ["UnlabeledEvent", "unlabeled"],
  ["AssignedEvent", "assigned"],
  ["UnassignedEvent", "unassigned"],
  ["RenamedTitleEvent", "renamed"],
  ["CrossReferencedEvent", "referenced"],
]);
const eventFields = "id createdAt actor { login }";
const eventAssigneeFields = "assignee { ... on User { login } ... on Bot { login } }";
const eventReferenceFields = "number url repository { nameWithOwner }";
const linkedPullRequestFields = `${eventReferenceFields} title state isDraft`;
const issueHistoryQuery = `
  query TabsIssueHistory($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        timelineItems(last: 100, itemTypes: [
          CLOSED_EVENT, REOPENED_EVENT, LABELED_EVENT, UNLABELED_EVENT,
          ASSIGNED_EVENT, UNASSIGNED_EVENT, RENAMED_TITLE_EVENT, CROSS_REFERENCED_EVENT
        ]) {
          nodes {
            __typename
            ... on ClosedEvent { ${eventFields} }
            ... on ReopenedEvent { ${eventFields} }
            ... on LabeledEvent { ${eventFields} label { name } }
            ... on UnlabeledEvent { ${eventFields} label { name } }
            ... on AssignedEvent { ${eventFields} ${eventAssigneeFields} }
            ... on UnassignedEvent { ${eventFields} ${eventAssigneeFields} }
            ... on RenamedTitleEvent { ${eventFields} currentTitle }
            ... on CrossReferencedEvent {
              ${eventFields}
              source {
                ... on Issue { ${eventReferenceFields} }
                ... on PullRequest { ${linkedPullRequestFields} }
              }
            }
          }
        }
      }
    }
  }
`;
const issueClosingPullRequestsQuery = `
  query TabsIssueClosingPullRequests($owner: String!, $name: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        closedByPullRequestsReferences(first: 20, after: $cursor, includeClosedPrs: true) {
          nodes { ${linkedPullRequestFields} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
`;

function toLinkedPullRequest(
  reference: GitHubIssueReference | null | undefined,
  closesIssue: boolean,
): IssueLinkedPullRequest | null {
  if (!reference?.state) return null;
  const { number } = reference;
  const repository = reference.repository?.nameWithOwner.trim();
  const url = reference.url?.trim();
  const title = reference.title?.trim();
  if (!repository || !url || !title || !number || !Number.isSafeInteger(number) || number < 1)
    return null;
  return {
    repository,
    number,
    title,
    url,
    state:
      reference.state === "MERGED" ? "merged" : reference.state === "CLOSED" ? "closed" : "open",
    isDraft: reference.isDraft === true,
    closesIssue,
  };
}

function collectLinkedPullRequests(
  closing: readonly IssueLinkedPullRequest[],
  mentioned: readonly IssueLinkedPullRequest[],
): IssueLinkedPullRequest[] {
  const links = new Map<string, IssueLinkedPullRequest>();
  for (const link of [...closing, ...mentioned]) {
    const key = `${link.repository.toLowerCase()}#${link.number}`;
    if (!links.has(key)) links.set(key, link);
  }
  return [...links.values()];
}

function toIssueEvents(rows: ReadonlyArray<GitHubIssueEvent | null>): IssueEvent[] {
  return rows.flatMap((row) => {
    if (!row?.id || !row.createdAt) return [];
    const kind = issueEventKinds.get(row.__typename);
    if (!kind) return [];
    const repository = row.source?.repository?.nameWithOwner;
    const number = row.source?.number;
    const reference = repository && number ? `${repository}#${number}` : null;
    const detail = row.label?.name ?? row.assignee?.login ?? row.currentTitle ?? reference;
    const referenceUrl = row.source?.url;
    return [
      {
        id: row.id,
        actor: row.actor?.login ?? null,
        createdAt: row.createdAt,
        kind,
        detail,
        ...(reference && referenceUrl ? { referenceUrl } : {}),
      },
    ];
  });
}

export const issueError = (detail: string) => new IssueOperationError({ detail });
const open: IssueState = { category: "open", name: "Open" };
const completed: IssueState = { category: "closed", name: "Closed as completed" };
const notPlanned: IssueState = { category: "closed", name: "Closed as not planned" };
const states = [open, completed, notPlanned];
type CandidatePage<A> = {
  nodes: ReadonlyArray<A | null> | null;
  pageInfo: { hasNextPage: boolean };
};

export function githubIssues(
  gh: Pick<GitHubCli["Service"], "execute">,
  cwd: string,
  scope: IssueScopeRef,
) {
  const repository = `repos/${scope.scope}`;
  const request = <A>(endpoint: string, method = "GET", body?: object) =>
    gh
      .execute({
        cwd,
        args: [
          "api",
          "--hostname",
          scope.host,
          "--method",
          method,
          endpoint,
          ...(body === undefined ? [] : ["--input", "-"]),
        ],
        ...(body === undefined ? {} : { stdin: JSON.stringify(body) }),
        maxOutputBytes: 12_000_000,
        rateLimitHost: scope.host,
        ...(method === "GET" && body === undefined
          ? { restRead: { host: scope.host, path: endpoint } }
          : {}),
      })
      .pipe(
        Effect.mapError((error) => {
          switch (error._tag) {
            case "GitHubCliUnavailableError":
            case "GitHubCliAuthenticationError":
            case "GitHubCliRateLimitError":
              return issueError(error.detail);
            case "GitHubPullRequestNotFoundError":
              return issueError("GitHub could not find this issue or repository.");
            default:
              if ("httpStatus" in error && error.httpStatus !== undefined) {
                return issueError(`GitHub returned HTTP ${error.httpStatus}.`);
              }
              return issueError("GitHub could not complete the issue request.");
          }
        }),
        Effect.flatMap(({ stdout }) =>
          Effect.try({
            try: () => JSON.parse(stdout) as A,
            catch: () => issueError("GitHub returned an invalid issue response."),
          }),
        ),
      );

  const graphql = <A>(
    query: string,
    variables: object,
    failure = "GitHub could not complete the issue reaction request.",
  ) =>
    request<{ data?: A; errors?: unknown[] }>("graphql", "POST", { query, variables }).pipe(
      Effect.flatMap(({ data, errors }) =>
        data && !errors?.length ? Effect.succeed(data) : Effect.fail(issueError(failure)),
      ),
    );

  const reactions = Effect.fn("githubIssues.reactions")(function* (ids: readonly string[]) {
    if (ids.length === 0) return new Map<string, ReturnType<typeof toReactions>>();
    const { viewer, nodes } = yield* graphql<{
      viewer: { login: string };
      nodes: ReadonlyArray<{
        id: string;
        reactionGroups: Parameters<typeof toReactions>[0];
      } | null>;
    }>(
      `query($ids: [ID!]!) {
        viewer { login }
        nodes(ids: $ids) { id ... on Reactable { ${REACTION_GROUPS_FIELDS} } }
      }`,
      { ids },
    );
    return new Map(
      nodes.flatMap((node) =>
        node ? [[node.id, toReactions(node.reactionGroups, viewer.login)] as const] : [],
      ),
    );
  });

  function summary(issue: GitHubIssue): IssueListEntry {
    return {
      ...scope,
      key: String(issue.number),
      displayKey: `#${issue.number}`,
      title: issue.title,
      url: issue.html_url,
      state:
        issue.state === "open"
          ? open
          : issue.state_reason === "not_planned"
            ? notPlanned
            : completed,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      labels: issue.labels.map((label) => label.name),
      assignees: issue.assignees.map((assignee) => assignee.login),
    };
  }

  const keyPath = (key: string) => `${repository}/issues/${key}`;
  const read = (key: string) =>
    request<GitHubIssue>(keyPath(key)).pipe(
      Effect.flatMap((issue) =>
        issue.pull_request === undefined
          ? Effect.succeed(issue)
          : Effect.fail(issueError("This reference points to a pull request.")),
      ),
    );

  const history = (number: number) => {
    const [owner, name] = scope.scope.split("/");
    return graphql<{
      repository?: {
        issue: { timelineItems: { nodes: ReadonlyArray<GitHubIssueEvent | null> | null } } | null;
      } | null;
    }>(
      issueHistoryQuery,
      { owner, name, number },
      "GitHub could not load this issue's history.",
    ).pipe(
      Effect.map(({ repository }) => {
        const timeline = repository?.issue?.timelineItems;
        if (!timeline) return null;
        const rows = timeline.nodes ?? [];
        return {
          events: toIssueEvents(rows),
          linkedPullRequests: rows.flatMap((row) => {
            const link = toLinkedPullRequest(row?.source, false);
            return link ? [link] : [];
          }),
        };
      }),
      Effect.catch(() => Effect.succeed(null)),
    );
  };

  const closingPullRequests = Effect.fn("githubIssues.closingPullRequests")(function* (
    number: number,
  ) {
    const [owner, name] = scope.scope.split("/");
    const links: IssueLinkedPullRequest[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    while (true) {
      const page: GitHubClosingPullRequestsPage | null = yield* graphql<{
        repository: {
          issue: { closedByPullRequestsReferences: GitHubClosingPullRequestsPage | null } | null;
        } | null;
      }>(
        issueClosingPullRequestsQuery,
        { owner, name, number, cursor },
        "GitHub could not load the pull requests that close this issue.",
      ).pipe(
        Effect.map(({ repository }) => repository?.issue?.closedByPullRequestsReferences ?? null),
        Effect.catch(() => Effect.succeed(null)),
      );
      if (!page) return links;
      for (const row of page.nodes ?? []) {
        const link = toLinkedPullRequest(row, true);
        if (link) links.push(link);
      }
      const next: string | null = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      if (!next || seen.has(next)) return links;
      seen.add(next);
      cursor = next;
    }
  });

  const comments = Effect.fn("githubIssues.comments")(function* (
    key: string,
    cursor?: string,
    issueId?: string,
  ) {
    const page = paginationPage(cursor);
    if (page === null) return yield* issueError("Invalid issue comments page.");
    const count = 50;
    const rows = yield* request<GitHubComment[]>(
      `${keyPath(key)}/comments?per_page=${count}&page=${page}`,
    );
    const ids = rows.flatMap((row) => (row.node_id ? [row.node_id] : []));
    if (issueId !== undefined) ids.unshift(issueId);
    const grouped = yield* reactions(ids).pipe(Effect.option);
    const byId = grouped._tag === "Some" ? grouped.value : undefined;
    return {
      issueReactions: issueId === undefined ? undefined : byId?.get(issueId),
      comments: rows.map((row) => ({
        id: String(row.id),
        author: row.user?.login ?? "Deleted account",
        body: row.body,
        createdAt: row.created_at,
        ...(row.node_id && byId ? { reactions: byId.get(row.node_id) ?? [] } : {}),
      })),
      nextCursor: rows.length === count ? String(page + 1) : null,
    } satisfies IssueCommentsPage & { issueReactions: ReturnType<typeof toReactions> | undefined };
  });

  const patch = (key: string, body: object) =>
    read(key).pipe(
      Effect.flatMap(() => request<GitHubIssue>(keyPath(key), "PATCH", body)),
      Effect.asVoid,
    );

  return {
    list: Effect.fn("githubIssues.list")(function* (input: IssueListInput) {
      const page = paginationPage(input.cursor);
      if (page === null) return yield* issueError("Invalid issues page.");
      const limit = input.limit ?? 40;
      const params = new URLSearchParams({
        per_page: String(limit),
        page: String(page),
        direction: "desc",
        sort: input.sort ?? "updated",
      });
      const search = input.query;
      const rows = search
        ? yield* Effect.gen(function* () {
            const qualifiers = [
              `repo:${scope.scope}`,
              "is:issue",
              input.state === "all" ? "" : `is:${input.state}`,
              ...(input.labels ?? []).map((label) => `label:"${searchText(label)}"`),
              ...(input.assignee ? [`assignee:"${searchText(input.assignee)}"`] : []),
            ];
            params.set("order", "desc");
            params.delete("direction");
            const query = searchText(search);
            params.set("q", [...qualifiers, query ? `"${query}"` : ""].filter(Boolean).join(" "));
            const result = yield* request<{ items: GitHubIssue[]; total_count: number }>(
              `search/issues?${params}`,
            );
            return {
              items: result.items.filter((issue) =>
                issue.html_url
                  .toLowerCase()
                  .startsWith(`https://${scope.host}/${scope.scope.toLowerCase()}/issues/`),
              ),
              more: page * limit < Math.min(result.total_count, 1_000),
            };
          })
        : yield* Effect.gen(function* () {
            params.set("state", input.state);
            if (input.assignee) params.set("assignee", input.assignee);
            if (input.labels?.length) params.set("labels", input.labels.join(","));
            const items = yield* request<GitHubIssue[]>(`${repository}/issues?${params}`);
            return { items, more: items.length === limit };
          });
      return {
        entries: rows.items.filter((row) => row.pull_request === undefined).map(summary),
        nextCursor: rows.more ? String(page + 1) : null,
      };
    }),
    detail: Effect.fn("githubIssues.detail")(function* (key: string) {
      const issue = yield* read(key);
      const [page, activity, closing] = yield* Effect.all(
        [
          comments(key, undefined, issue.node_id),
          history(issue.number),
          closingPullRequests(issue.number),
        ],
        { concurrency: "unbounded" },
      );
      return {
        ...summary(issue),
        body: issue.body ?? "",
        ...(page.issueReactions ? { reactions: page.issueReactions } : {}),
        comments: page.comments,
        events: activity?.events ?? null,
        linkedPullRequests: collectLinkedPullRequests(closing, activity?.linkedPullRequests ?? []),
        nextCommentCursor: page.nextCursor,
        states,
      } satisfies IssueDetail;
    }),
    comments: (key: string, cursor: string) =>
      read(key).pipe(
        Effect.flatMap(() => comments(key, cursor)),
        Effect.map(({ comments, nextCursor }) => ({ comments, nextCursor })),
      ),
    candidates: Effect.fn("githubIssues.candidates")(function* () {
      const [owner, name] = scope.scope.split("/");
      const { repository } = yield* graphql<{
        repository: {
          labels: CandidatePage<{
            name: string;
            color: string | null;
            description: string | null;
          }> | null;
          assignableUsers: CandidatePage<{
            login: string;
            name: string | null;
            avatarUrl: string | null;
          }>;
        } | null;
      }>(
        `
          query TabsIssueCandidates($owner: String!, $name: String!) {
            repository(owner: $owner, name: $name) {
              labels(first: 100) {
                pageInfo {
                  hasNextPage
                }
                nodes {
                  name
                  color
                  description
                }
              }
              assignableUsers(first: 100) {
                pageInfo {
                  hasNextPage
                }
                nodes {
                  login
                  name
                  avatarUrl
                }
              }
            }
          }
        `,
        { owner, name },
        "GitHub could not load this repository's issue labels or assignees.",
      );
      if (!repository) return yield* issueError("GitHub could not find this repository.");
      const { labels, assignableUsers } = repository;
      return {
        labels: (labels?.nodes ?? []).flatMap((label) => {
          const name = label?.name.trim();
          return label && name ? [{ ...label, name }] : [];
        }),
        assignees: (assignableUsers.nodes ?? []).flatMap((user) => {
          const login = user?.login.trim();
          return user && login ? [{ ...user, login, id: login }] : [];
        }),
        truncated: labels?.pageInfo.hasNextPage === true || assignableUsers.pageInfo.hasNextPage,
      } satisfies IssueCandidates;
    }),
    templates: Effect.fn("githubIssues.templates")(function* () {
      const [owner, name] = scope.scope.split("/");
      const result = yield* graphql<{ repository: GitHubTemplateRepository | null }>(
        ISSUE_TEMPLATES_QUERY,
        { owner, name },
        "GitHub could not load this repository's issue templates.",
      );
      if (!result.repository) return yield* issueError("GitHub could not find this repository.");
      const repository = result.repository;
      return yield* Effect.try({
        try: () => readGitHubIssueTemplates(repository),
        catch: (cause) =>
          issueError(
            cause instanceof Error
              ? cause.message
              : "GitHub returned an invalid issue template response.",
          ),
      });
    }),
    create: (input: IssueCreateInput) =>
      request<GitHubIssue>(`${repository}/issues`, "POST", {
        title: input.title,
        body: input.body,
        ...(input.labels.length ? { labels: input.labels } : {}),
        ...(input.assignees.length ? { assignees: input.assignees } : {}),
      }).pipe(
        Effect.map((issue) => ({
          key: String(issue.number),
          displayKey: `#${issue.number}`,
          url: issue.html_url,
        })),
      ),
    comment: (key: string, body: string) =>
      read(key).pipe(
        Effect.flatMap(() => request<GitHubComment>(`${keyPath(key)}/comments`, "POST", { body })),
        Effect.asVoid,
      ),
    setReaction: Effect.fn("githubIssues.setReaction")(function* (input: IssueReactionInput) {
      const issue = yield* read(input.key);
      let subjectId = issue.node_id;
      if (input.subjectId !== undefined) {
        if (!/^[1-9][0-9]*$/.test(input.subjectId)) {
          return yield* issueError("Invalid GitHub issue comment ID.");
        }
        const comment = yield* request<GitHubComment>(
          `${repository}/issues/comments/${input.subjectId}`,
        );
        if (!comment.issue_url?.toLowerCase().endsWith(`/${keyPath(input.key).toLowerCase()}`)) {
          return yield* issueError("This comment does not belong to the selected issue.");
        }
        subjectId = comment.node_id;
      }
      if (!subjectId) return yield* issueError("GitHub did not return a reaction target.");
      yield* graphql(
        input.reacted ? ADD_REACTION_GRAPHQL_MUTATION : REMOVE_REACTION_GRAPHQL_MUTATION,
        { subjectId, content: gitHubReactionContent(input.content) },
      );
    }),
    update: (key: string, input: IssueUpdateInput) =>
      patch(key, {
        title: input.title,
        body: input.body,
        labels: input.labels,
        assignees: input.assignees,
      }),
    setState: (key: string, state: string) => {
      const target = states.find(
        (candidate) => candidate.name.toLowerCase() === state.toLowerCase(),
      );
      if (!target) return Effect.fail(issueError("Choose a state supported by GitHub."));
      return patch(
        key,
        target === open
          ? { state: "open" }
          : { state: "closed", state_reason: target === notPlanned ? "not_planned" : "completed" },
      );
    },
  };
}

function paginationPage(cursor?: string): number | null {
  if (cursor === undefined) return 1;
  if (!/^[1-9][0-9]{0,5}$/.test(cursor)) return null;
  return Number(cursor);
}

function searchText(value: string): string {
  return value.replace(/["\\\r\n]/g, " ").trim();
}
