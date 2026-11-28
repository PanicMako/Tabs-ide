import type {
  IssueCandidates,
  IssueCommentsPage,
  IssueCreateInput,
  IssueDetail,
  IssueEvent,
  IssueLinkedPullRequest,
  IssueReactionInput,
  IssueListEntry,
  IssueListInput,
  IssueScopeRef,
  IssueState,
  IssueUpdateInput,
} from "@tabs/contracts";
import { parseChangeRequestUrl } from "@tabs/shared/changeRequestUrl";
import { canonicalRepositoryKey } from "@tabs/shared/sourceControl";
import { decodeJsonResult } from "@tabs/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { AzureDevOpsCli } from "../sourceControl/AzureDevOpsCli.ts";
import { decodeAzureDevOpsPullRequestJson } from "../sourceControl/azureDevOpsPullRequests.ts";
import {
  AzureDevOpsCommentReactions,
  AzureDevOpsIssueUpdates,
  azureDevOpsCommentReaction,
  azureDevOpsCommentReactions,
  azureDevOpsIssueEvents,
  azureDevOpsIssueTags,
} from "./AzureDevOpsIssueActivity.ts";
import { issueError } from "./GitHubIssues.ts";

const PAGE_SIZE = 100;
const UPDATE_PAGE_LIMIT = 5;
const LINKED_PULL_REQUEST_LIMIT = 10;
const TEAM_LIMIT = 4;
const MEMBER_LIMIT = 75;
const CANDIDATE_LIMIT = 250;
const CREATE_TYPES = ["Issue", "Bug", "Task", "User Story", "Product Backlog Item"];
const DESCRIPTION_FIELD = "System.Description";
const REPRO_STEPS_FIELD = "Microsoft.VSTS.TCM.ReproSteps";
const MAX_AZURE_OUTPUT_BYTES = 4 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const KEY = /^[1-9]\d{0,9}$/;

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));
const Identity = Schema.Struct({ displayName: optionalText, uniqueName: optionalText });
const WorkItem = Schema.Struct({
  id: Schema.Int,
  relations: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          rel: Schema.String,
          url: Schema.String,
        }),
      ),
    ),
  ),
  fields: Schema.Struct({
    "System.TeamProject": Schema.String,
    "System.Title": Schema.String,
    "System.State": Schema.String,
    "System.CreatedDate": Schema.String,
    "System.ChangedDate": Schema.String,
    "System.WorkItemType": optionalText,
    "System.Description": optionalText,
    "Microsoft.VSTS.TCM.ReproSteps": optionalText,
    "System.Tags": optionalText,
    "System.AssignedTo": Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Identity]))),
  }),
});
const Workflow = Schema.Struct({
  value: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      isDisabled: Schema.optionalKey(Schema.Boolean),
      states: Schema.Array(Schema.Struct({ name: Schema.String, category: Schema.String })),
    }),
  ),
});
const Comments = Schema.Struct({
  continuationToken: optionalText,
  comments: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      text: optionalText,
      createdBy: Schema.optionalKey(Schema.NullOr(Identity)),
      createdDate: Schema.String,
      isDeleted: Schema.optionalKey(Schema.Boolean),
      reactions: Schema.optionalKey(Schema.NullOr(AzureDevOpsCommentReactions)),
    }),
  ),
});

const Tags = Schema.Struct({ value: Schema.Array(Schema.Struct({ name: Schema.String })) });
const Teams = Schema.Array(Schema.Struct({ id: Schema.String }));
const Members = Schema.Array(
  Schema.Struct({
    identity: Schema.Struct({
      uniqueName: Schema.String,
      displayName: optionalText,
      isContainer: Schema.optionalKey(Schema.Boolean),
    }),
  }),
);
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const WIQL = Schema.Struct({ workItems: Schema.Array(Schema.Struct({ id: Schema.Int })) });
const WorkItems = Schema.Struct({ value: Schema.Array(WorkItem) });
const queryFields = [
  "System.TeamProject",
  "System.Title",
  "System.State",
  "System.CreatedDate",
  "System.ChangedDate",
  "System.WorkItemType",
  "System.Tags",
  "System.AssignedTo",
];
const defaultClosed = ["Closed", "Completed", "Done", "Removed", "Resolved"];
const closedCategories = new Set(["completed", "removed", "resolved"]);
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const validDate = (value: string) => DATE.test(value) && Number.isFinite(Date.parse(value));

function displayName(identity: typeof Identity.Type | string | null | undefined): string {
  return typeof identity === "string"
    ? identity.trim()
    : identity?.displayName?.trim() || identity?.uniqueName?.trim() || "";
}

function pullRequestNumber(relation: {
  readonly rel: string;
  readonly url: string;
}): string | null {
  if (relation.rel !== "ArtifactLink") return null;
  const match = /^vstfs:\/\/\/Git\/PullRequestId\/(.+)$/i.exec(relation.url);
  if (!match?.[1]) return null;
  try {
    const parts = decodeURIComponent(match[1]).split("/");
    const id = parts[2];
    return parts.length === 3 && id && KEY.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function azureDevOpsIssues(
  azure: Pick<AzureDevOpsCli["Service"], "execute">,
  fileSystem: FileSystem.FileSystem,
  cwd: string,
  scope: IssueScopeRef,
) {
  const [organizationName, project] = scope.scope.split("/") as [string, string];
  const organization = `https://${scope.host}/${encodeURIComponent(organizationName)}`;
  const common = ["--detect", "false", "--organization", organization];
  const send = (args: readonly string[]) =>
    azure
      .execute({
        cwd,
        args: [...args, "--only-show-errors", "--output", "json"],
        maxOutputBytes: MAX_AZURE_OUTPUT_BYTES,
      })
      .pipe(
        Effect.mapError((failure) =>
          issueError(
            failure._tag === "AzureDevOpsPullRequestNotFoundError"
              ? "Azure DevOps did not find this work item or project."
              : failure.detail,
          ),
        ),
        Effect.flatMap((result) =>
          result.stdoutTruncated
            ? Effect.fail(issueError("The Azure DevOps response exceeded the size limit."))
            : Effect.succeed(result.stdout),
        ),
      );

  const read = <A>(args: readonly string[], schema: Schema.Codec<A>) =>
    send(args).pipe(Effect.flatMap((data) => decode(data, schema)));
  const decode = <A>(data: string, schema: Schema.Codec<A>) => {
    const decoded = decodeJsonResult(schema)(data);
    return Result.isSuccess(decoded)
      ? Effect.succeed(decoded.success)
      : Effect.fail(issueError("Azure DevOps returned an unreadable work item response."));
  };

  const invoke = (
    resource: string,
    options: {
      route?: readonly string[];
      query?: readonly string[];
      method?: "POST" | "PUT" | "DELETE";
      version?: string;
    } = {},
  ) => [
    "devops",
    "invoke",
    ...common,
    "--area",
    "wit",
    "--resource",
    resource,
    "--api-version",
    options.version ?? "7.1",
    "--route-parameters",
    `project=${project}`,
    ...(options.route ?? []),
    ...(options.query ? ["--query-parameters", ...options.query] : []),
    ...(options.method ? ["--http-method", options.method] : []),
  ];

  const post = Effect.fn("AzureDevOpsIssues.post")(function* (
    args: readonly string[],
    body: object,
  ) {
    const temporaryFileError = () => issueError("Could not prepare the Azure DevOps request.");
    const file = yield* fileSystem
      .makeTempFileScoped({ prefix: "tabs-azure-issues-" })
      .pipe(Effect.mapError(temporaryFileError));
    yield* fileSystem
      .writeFileString(file, JSON.stringify(body))
      .pipe(Effect.mapError(temporaryFileError));
    return yield* send([...args, "--in-file", file, "--media-type", "application/json"]);
  }, Effect.scoped);

  const getWorkflow = () =>
    read(
      [
        ...invoke("workitemtypes"),
        "--query",
        "{value: value[].{name: name, isDisabled: isDisabled || `false`, states: (states || `[]`)[].{name: name, category: category}}}",
      ],
      Workflow,
    ).pipe(Effect.map(({ value }) => value));

  const closedNames = (workflow: readonly (typeof Workflow.Type)["value"][number][]) => {
    const names = [
      ...new Set(
        workflow.flatMap((type) =>
          type.states
            .filter((state) => closedCategories.has(state.category.toLowerCase()))
            .map((state) => state.name),
        ),
      ),
    ];
    return names.length ? names : defaultClosed;
  };
  const getState = (name: string, closed: ReadonlySet<string>): IssueState => ({
    name,
    category: closed.has(name.toLowerCase()) ? "closed" : "open",
  });
  const listEntry = (
    item: typeof WorkItem.Type,
    closed: ReadonlySet<string>,
  ): IssueListEntry | null => {
    const fields = item.fields;
    const title = fields["System.Title"].trim();
    const state = fields["System.State"].trim();
    const createdAt = fields["System.CreatedDate"];
    const updatedAt = fields["System.ChangedDate"];
    if (
      !KEY.test(String(item.id)) ||
      !title ||
      !state ||
      !validDate(createdAt) ||
      !validDate(updatedAt) ||
      fields["System.TeamProject"].toLowerCase() !== project.toLowerCase()
    )
      return null;
    const assignee = displayName(fields["System.AssignedTo"]);
    return {
      ...scope,
      key: String(item.id),
      displayKey: `#${item.id}`,
      title,
      url: `${organization}/${encodeURIComponent(project)}/_workitems/edit/${item.id}`,
      state: getState(state, closed),
      createdAt,
      updatedAt,
      labels: azureDevOpsIssueTags(fields["System.Tags"]),
      assignees: assignee ? [assignee] : [],
    };
  };

  const workItem = (key: string) =>
    KEY.test(key)
      ? read(
          ["boards", "work-item", "show", ...common, "--id", key, "--expand", "relations"],
          WorkItem,
        ).pipe(
          Effect.filterOrFail(
            (item) =>
              String(item.id) === key &&
              item.fields["System.TeamProject"].toLowerCase() === project.toLowerCase(),
            () =>
              issueError("This Azure DevOps work item does not belong to the selected project."),
          ),
        )
      : Effect.fail(issueError("Invalid Azure DevOps work item ID."));

  const workflowStates = (
    workflow: readonly (typeof Workflow.Type)["value"][number][],
    item: typeof WorkItem.Type,
    currentState: IssueState,
  ): IssueState[] => {
    const type = workflow.find((entry) => entry.name === item.fields["System.WorkItemType"]);
    const states = (type?.states ?? []).map(
      ({ name, category }): IssueState => ({
        name,
        category: closedCategories.has(category.toLowerCase()) ? "closed" : "open",
      }),
    );
    if (!states.some(({ name }) => name === currentState.name)) states.push(currentState);
    return states;
  };
  const readComments = Effect.fn("AzureDevOpsIssues.commentsPage")(function* (
    key: string,
    cursor?: string,
  ) {
    if (
      cursor !== undefined &&
      (cursor.length > 1_024 || cursor.startsWith("@") || /[\u0000-\u001f\u007f]/u.test(cursor))
    ) {
      return yield* issueError("Invalid Azure DevOps comments cursor.");
    }
    const page = yield* read(
      invoke("comments", {
        route: [`workItemId=${key}`],
        query: [
          `$top=${PAGE_SIZE}`,
          "order=desc",
          "$expand=reactions",
          "api-version=7.1-preview.4",
          ...(cursor ? [`continuationToken=${cursor}`] : []),
        ],
        version: "7.1-preview",
      }),
      Comments,
    );
    return {
      comments: page.comments
        .slice(0, PAGE_SIZE)
        .filter((comment) => !comment.isDeleted && comment.id > 0)
        .map((comment) => ({
          id: String(comment.id),
          author: displayName(comment.createdBy),
          body: comment.text ?? "",
          createdAt: comment.createdDate,
          reactions: azureDevOpsCommentReactions(comment.reactions ?? []),
        }))
        .reverse(),
      nextCursor:
        page.continuationToken &&
        page.continuationToken.length <= 1_024 &&
        page.continuationToken !== cursor &&
        !page.continuationToken.startsWith("@")
          ? page.continuationToken
          : null,
    } satisfies IssueCommentsPage;
  });

  const writeWorkItem = Effect.fn("AzureDevOpsIssues.writeWorkItem")(function* (
    target: readonly string[],
    input: Pick<IssueUpdateInput, "title" | "body" | "labels" | "assignees">,
    bodyField: typeof DESCRIPTION_FIELD | typeof REPRO_STEPS_FIELD,
  ) {
    if ((input.assignees?.length ?? 0) > 1) {
      return yield* issueError("An Azure DevOps work item has one assignee at most.");
    }
    if (input.labels?.some((tag) => tag.includes(";"))) {
      return yield* issueError("An Azure DevOps tag cannot include a semicolon.");
    }
    const fields = [
      ...(input.labels === undefined ? [] : [["System.Tags", input.labels.join("; ")] as const]),
      ...(input.assignees === undefined
        ? []
        : [["System.AssignedTo", input.assignees[0] ?? ""] as const]),
      ...(input.body === undefined || bodyField !== REPRO_STEPS_FIELD
        ? []
        : [[bodyField, input.body] as const]),
    ];

    // az interprets an option value of @path as a file. Use filenames generated by Tabs so
    // a supplied @path stays data, and keep large or multiline values out of process arguments.
    const textArg = Effect.fn("AzureDevOpsIssues.textArg")(function* (name: string, value: string) {
      if (/\u0000/u.test(value))
        return yield* issueError("Azure DevOps text cannot contain a NUL character.");
      if (!value.startsWith("@") && value.length <= 256 && !/[\r\n]/u.test(value)) {
        return `${name}=${value}`;
      }
      const temporaryFileError = () => issueError("Could not prepare the Azure DevOps request.");
      const file = yield* fileSystem
        .makeTempFileScoped({ prefix: "tabs-azure-issue-text-" })
        .pipe(Effect.mapError(temporaryFileError));
      yield* fileSystem.writeFileString(file, value).pipe(Effect.mapError(temporaryFileError));
      return `${name}=@${file}`;
    });
    const title = input.title === undefined ? [] : [yield* textArg("--title", input.title)];
    const description =
      input.body === undefined || bodyField !== DESCRIPTION_FIELD
        ? []
        : [yield* textArg("--description", input.body)];
    const fieldArgs = yield* Effect.forEach(fields, ([name, value]) => textArg(name, value));
    return yield* send([
      ...target,
      ...title,
      ...description,
      ...(fieldArgs.length > 0 ? ["--fields", ...fieldArgs] : []),
    ]);
  }, Effect.scoped);

  const readHistory = Effect.fn("AzureDevOpsIssues.history")(
    function* (key: string, closed: ReadonlySet<string>) {
      const events: IssueEvent[] = [];
      for (let page = 0; page < UPDATE_PAGE_LIMIT; page += 1) {
        const updates = yield* read(
          invoke("updates", {
            route: [`id=${key}`],
            query: [`$top=${PAGE_SIZE}`, `$skip=${page * PAGE_SIZE}`],
          }),
          AzureDevOpsIssueUpdates,
        );
        events.push(...azureDevOpsIssueEvents(updates.value.slice(0, PAGE_SIZE), closed));
        if (updates.value.length < PAGE_SIZE) break;
      }
      return events;
    },
    Effect.timeoutOrElse({
      duration: "12 seconds",
      orElse: () => Effect.fail(issueError("Azure DevOps activity took too long to load.")),
    }),
  );

  const linkedPullRequests = (
    relations: NonNullable<(typeof WorkItem.Type)["relations"]>,
  ): Effect.Effect<IssueLinkedPullRequest[]> => {
    const ids = [
      ...new Set(relations.flatMap((relation) => pullRequestNumber(relation) ?? [])),
    ].slice(0, LINKED_PULL_REQUEST_LIMIT);
    const prefix = `${scope.host}/${organizationName.toLowerCase()}/`;
    return Effect.forEach(
      ids,
      (id) =>
        send(["repos", "pr", "show", ...common, "--id", id]).pipe(
          Effect.map((raw): IssueLinkedPullRequest[] => {
            const decoded = decodeAzureDevOpsPullRequestJson(raw);
            if (Result.isFailure(decoded)) return [];
            const pull = decoded.success;
            const url = URL.parse(pull.url);
            const target = parseChangeRequestUrl(pull.url, "azure-devops");
            if (
              !url ||
              url.protocol !== "https:" ||
              url.username ||
              url.password ||
              url.port ||
              !target ||
              pull.number !== Number(id) ||
              target.number !== Number(id)
            )
              return [];
            const identity = canonicalRepositoryKey(`${target.host}/${target.repository}`);
            if (!identity.startsWith(prefix)) return [];
            const repository = identity.slice(prefix.length);
            if (!/^[^/]+\/_git\/[^/]+$/.test(repository)) return [];
            return [
              {
                repository: repository.replace("/_git/", "/"),
                number: pull.number,
                title: pull.title,
                url: `https://${identity}/pullrequest/${pull.number}`,
                state: pull.state,
                isDraft: pull.isDraft ?? false,
                closesIssue: false,
              },
            ];
          }),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 2 },
    ).pipe(
      Effect.map((links) => links.flat()),
      Effect.timeoutOrElse({ duration: "12 seconds", orElse: () => Effect.succeed([]) }),
    );
  };

  const listAssignees = Effect.fn("AzureDevOpsIssues.assignees")(function* () {
    const teams = yield* read(
      ["devops", "team", "list", ...common, `--project=${project}`, "--top", String(TEAM_LIMIT)],
      Teams,
    );
    const members = yield* Effect.forEach(
      teams.slice(0, TEAM_LIMIT).filter(({ id }) => GUID.test(id)),
      ({ id }) =>
        read(
          [
            "devops",
            "team",
            "list-member",
            ...common,
            `--project=${project}`,
            "--team",
            id,
            "--top",
            String(MEMBER_LIMIT),
          ],
          Members,
        ),
      { concurrency: 2 },
    );
    const people = new Map<string, IssueCandidates["assignees"][number]>();
    for (const group of members) {
      for (const { identity } of group.slice(0, MEMBER_LIMIT)) {
        const login = identity.uniqueName.trim();
        if (identity.isContainer || !login || people.has(login.toLowerCase())) continue;
        people.set(login.toLowerCase(), {
          id: login,
          login,
          name: identity.displayName?.trim() || null,
          avatarUrl: null,
        });
      }
    }
    return [...people.values()];
  });

  return {
    verify: (key: string) => workItem(key).pipe(Effect.asVoid),
    list: Effect.fn("AzureDevOpsIssues.list")(function* (input: IssueListInput) {
      const cursor = input.cursor?.split("|");
      const [before, beforeKey] = cursor ?? [];
      if (
        cursor &&
        (cursor.length !== 2 || !before || !validDate(before) || !beforeKey || !KEY.test(beforeKey))
      ) {
        return yield* issueError("Invalid Azure DevOps issue page cursor.");
      }
      const limit = Math.min(input.limit ?? 40, PAGE_SIZE);
      const workflow = yield* getWorkflow();
      const closed = closedNames(workflow);
      const date = input.sort === "created" ? "[System.CreatedDate]" : "[System.ChangedDate]";
      const title = input.query?.trim();
      const issueNumber = title?.replace(/^#/, "");
      const conditions = [
        `[System.TeamProject] = ${quote(project)}`,
        ...(input.state === "all"
          ? []
          : [
              `[System.State] ${input.state === "closed" ? "IN" : "NOT IN"} (${closed.map(quote).join(", ")})`,
            ]),
        ...(title
          ? [
              issueNumber && KEY.test(issueNumber)
                ? `([System.Id] = ${issueNumber} OR [System.Title] CONTAINS ${quote(title)})`
                : `[System.Title] CONTAINS ${quote(title)}`,
            ]
          : []),
        ...(input.labels ?? []).map((tag) => `[System.Tags] CONTAINS ${quote(tag)}`),
        ...(input.assignee ? [`[System.AssignedTo] = ${quote(input.assignee)}`] : []),
        ...(before && beforeKey
          ? [
              `(${date} < ${quote(before)} OR (${date} = ${quote(before)} AND [System.Id] < ${beforeKey}))`,
            ]
          : []),
      ];
      const query = `SELECT [System.Id] FROM WorkItems WHERE ${conditions.join(" AND ")} ORDER BY ${date} DESC, [System.Id] DESC`;
      const idResponse = yield* post(
        invoke("wiql", {
          method: "POST",
          query: ["timePrecision=true", `$top=${limit + 1}`],
        }),
        { query },
      );
      const { workItems: items } = yield* decode(idResponse, WIQL);
      const ids = [...new Set(items.slice(0, limit).map(({ id }) => id))].filter((id) =>
        KEY.test(String(id)),
      );
      if (ids.length === 0) return { entries: [], nextCursor: null };
      const raw = yield* post(invoke("workitemsbatch", { method: "POST" }), {
        ids,
        fields: queryFields,
      });
      const { value } = yield* decode(raw, WorkItems);
      const byId = new Map(value.map((item) => [item.id, item] as const));
      const closedSet = new Set(closed.map((name) => name.toLowerCase()));
      const entries = ids.flatMap((id) => {
        const item = byId.get(id);
        const entry = item && listEntry(item, closedSet);
        return entry ? [entry] : [];
      });
      const last = entries.at(-1);
      const next =
        last && items.length > limit
          ? `${input.sort === "created" ? last.createdAt : last.updatedAt}|${last.key}`
          : null;
      return { entries, nextCursor: next === input.cursor ? null : next };
    }),
    detail: Effect.fn("AzureDevOpsIssues.detail")(function* (key: string) {
      const item = yield* workItem(key);
      const types = yield* getWorkflow();
      const closed = new Set(closedNames(types).map((name) => name.toLowerCase()));
      const [conversation, events, links] = yield* Effect.all(
        [
          readComments(key),
          readHistory(key, closed).pipe(Effect.orElseSucceed(() => null)),
          linkedPullRequests(item.relations ?? []),
        ],
        { concurrency: 3 },
      );
      const entry = listEntry(item, closed);
      if (!entry) return yield* issueError("Azure DevOps returned incomplete work item fields.");
      const states = workflowStates(types, item, entry.state);
      return {
        ...entry,
        state: states.find(({ name }) => name === entry.state.name) ?? entry.state,
        body:
          item.fields["System.Description"] || item.fields["Microsoft.VSTS.TCM.ReproSteps"] || "",
        comments: conversation.comments,
        events,
        linkedPullRequests: links,
        nextCommentCursor: conversation.nextCursor,
        states,
      } satisfies IssueDetail;
    }),
    comments: (key: string, cursor: string) =>
      workItem(key).pipe(Effect.flatMap(() => readComments(key, cursor))),
    templates: () => Effect.succeed({ templates: [], blankIssuesEnabled: true }),
    candidates: Effect.fn("AzureDevOpsIssues.candidates")(function* () {
      const [tags, assignees] = yield* Effect.all(
        [read(invoke("tags"), Tags).pipe(Effect.result), listAssignees().pipe(Effect.result)],
        { concurrency: 2 },
      );
      if (Result.isFailure(tags) && Result.isFailure(assignees)) return yield* tags.failure;
      const labels = Result.isSuccess(tags)
        ? [...new Set(tags.success.value.map(({ name }) => name.trim()).filter(Boolean))]
            .slice(0, CANDIDATE_LIMIT)
            .map((name) => ({ name, color: null, description: null }))
        : [];
      return {
        labels,
        assignees: Result.isSuccess(assignees) ? assignees.success.slice(0, CANDIDATE_LIMIT) : [],
        // Team enumeration is a sample of assignable identities.
        truncated: true,
      } satisfies IssueCandidates;
    }),
    create: Effect.fn("AzureDevOpsIssues.create")(function* (input: IssueCreateInput) {
      const workflow = yield* getWorkflow();
      const available = workflow
        .filter(({ name, isDisabled }) => !isDisabled && name.trim() && !name.startsWith("@"))
        .map(({ name }) => name);
      const type = CREATE_TYPES.find((name) => available.includes(name)) ?? available[0];
      if (!type) return yield* issueError("This Azure DevOps project offers no work item type.");
      const raw = yield* writeWorkItem(
        ["boards", "work-item", "create", ...common, `--project=${project}`, `--type=${type}`],
        {
          title: input.title,
          ...(input.body ? { body: input.body } : {}),
          ...(input.labels.length ? { labels: input.labels } : {}),
          ...(input.assignees.length ? { assignees: input.assignees } : {}),
        },
        type.toLowerCase() === "bug" ? REPRO_STEPS_FIELD : DESCRIPTION_FIELD,
      );
      const item = yield* decode(raw, WorkItem);
      const entry = listEntry(item, new Set());
      if (!entry)
        return yield* issueError(
          "Azure DevOps returned incomplete work item fields after creation.",
        );
      return { key: entry.key, displayKey: entry.displayKey, url: entry.url };
    }),
    update: Effect.fn("AzureDevOpsIssues.update")(function* (key: string, input: IssueUpdateInput) {
      const item = yield* workItem(key);
      const fields = item.fields;
      const bodyField =
        !fields[DESCRIPTION_FIELD]?.trim() &&
        (fields[REPRO_STEPS_FIELD]?.trim() ||
          fields["System.WorkItemType"]?.toLowerCase() === "bug")
          ? REPRO_STEPS_FIELD
          : DESCRIPTION_FIELD;
      yield* writeWorkItem(
        ["boards", "work-item", "update", ...common, "--id", key],
        input,
        bodyField,
      );
    }),
    setReaction: Effect.fn("AzureDevOpsIssues.setReaction")(function* (input: IssueReactionInput) {
      const commentId = input.subjectId;
      const reaction = Object.hasOwn(azureDevOpsCommentReaction, input.content)
        ? azureDevOpsCommentReaction[input.content as keyof typeof azureDevOpsCommentReaction]
        : undefined;
      if (!commentId || !KEY.test(commentId) || !reaction) {
        return yield* issueError("Choose a supported Azure DevOps comment reaction.");
      }
      yield* workItem(input.key);
      yield* send(
        invoke("commentsReactions", {
          route: [`workItemId=${input.key}`, `commentId=${commentId}`, `reactionType=${reaction}`],
          method: input.reacted ? "PUT" : "DELETE",
          version: "7.1-preview",
          query: ["api-version=7.1-preview.1"],
        }),
      );
    }),
    comment: Effect.fn("AzureDevOpsIssues.comment")(function* (key: string, body: string) {
      yield* workItem(key);
      yield* post(
        invoke("comments", {
          route: [`workItemId=${key}`],
          query: ["format=markdown", "api-version=7.1-preview.4"],
          method: "POST",
          version: "7.1-preview",
        }),
        { text: body },
      );
    }),
    setState: Effect.fn("AzureDevOpsIssues.setState")(function* (key: string, state: string) {
      const item = yield* workItem(key);
      const workflow = yield* getWorkflow();
      const type = workflow.find(({ name }) => name === item.fields["System.WorkItemType"]);
      if (state.startsWith("@") || !type?.states.some(({ name }) => name === state)) {
        return yield* issueError("Choose a state supported by this Azure DevOps work item.");
      }
      yield* send(["boards", "work-item", "update", ...common, "--id", key, `--state=${state}`]);
    }),
  };
}
