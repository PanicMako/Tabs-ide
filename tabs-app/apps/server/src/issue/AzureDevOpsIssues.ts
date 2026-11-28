import type {
  IssueCandidates,
  IssueCommentsPage,
  IssueCreateInput,
  IssueDetail,
  IssueListEntry,
  IssueListInput,
  IssueScopeRef,
  IssueState,
  IssueUpdateInput,
} from "@tabs/contracts";
import { decodeJsonResult } from "@tabs/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { AzureDevOpsCli } from "../sourceControl/AzureDevOpsCli.ts";
import { issueError } from "./GitHubIssues.ts";

const PAGE_SIZE = 100;
const MAX_AZURE_OUTPUT_BYTES = 4 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const KEY = /^[1-9]\d{0,9}$/;

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));
const Identity = Schema.Struct({ displayName: optionalText, uniqueName: optionalText });
const WorkItem = Schema.Struct({
  id: Schema.Int,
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
    }),
  ),
});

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
const unsupported = () =>
  Effect.fail(issueError("This Azure DevOps operation is unavailable in Tabs."));

function displayName(identity: typeof Identity.Type | string | null | undefined): string {
  return typeof identity === "string"
    ? identity.trim()
    : identity?.displayName?.trim() || identity?.uniqueName?.trim() || "";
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
      method?: "POST";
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
        "{value: value[].{name: name, states: (states || `[]`)[].{name: name, category: category}}}",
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
      labels: (fields["System.Tags"] ?? "")
        .split(";")
        .map((tag) => tag.trim())
        .filter(Boolean),
      assignees: assignee ? [assignee] : [],
    };
  };

  const workItem = (key: string) =>
    KEY.test(key)
      ? read(["boards", "work-item", "show", ...common, "--id", key], WorkItem).pipe(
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
      const [types, conversation] = yield* Effect.all([getWorkflow(), readComments(key)], {
        concurrency: 2,
      });
      const entry = listEntry(item, new Set(closedNames(types).map((name) => name.toLowerCase())));
      if (!entry) return yield* issueError("Azure DevOps returned incomplete work item fields.");
      const states = workflowStates(types, item, entry.state);
      return {
        ...entry,
        state: states.find(({ name }) => name === entry.state.name) ?? entry.state,
        body:
          item.fields["System.Description"] || item.fields["Microsoft.VSTS.TCM.ReproSteps"] || "",
        comments: conversation.comments,
        nextCommentCursor: conversation.nextCursor,
        states,
      } satisfies IssueDetail;
    }),
    comments: (key: string, cursor: string) =>
      workItem(key).pipe(Effect.flatMap(() => readComments(key, cursor))),
    templates: () => Effect.succeed({ templates: [], blankIssuesEnabled: false }),
    candidates: (): Effect.Effect<IssueCandidates> =>
      Effect.succeed({ labels: [], assignees: [], truncated: false }),
    create: (_input: IssueCreateInput) => unsupported(),
    update: (_key: string, _input: IssueUpdateInput) => unsupported(),
    setReaction: () => unsupported(),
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
