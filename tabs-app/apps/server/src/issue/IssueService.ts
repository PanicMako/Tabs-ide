import { createHash } from "node:crypto";
import {
  IssueOperationError,
  MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES,
  type IssueCandidates,
  type IssueCommentInput,
  type IssueCommentsInput,
  type IssueCommentsPage,
  type IssueCreateInput,
  type IssueCreateResult,
  type IssueDetail,
  type IssueLinearConnectionInput,
  type IssueListInput,
  type IssueListResult,
  type IssueReactionInput,
  type IssueRef,
  type IssueScopeRef,
  type IssueSetStateInput,
  type IssueTemplateList,
  type IssueTrackerKind,
  type IssueUpdateInput,
  type ProjectId,
} from "@tabs/contracts";
import { normalizeGitRemoteUrl } from "@tabs/shared/git";
import { TANSTACK_SOURCE_HOST, parseTanStackSourceRemote } from "@tabs/shared/sourceControl";
import {
  AZURE_DEVOPS_ISSUE_HOST,
  azureDevOpsIssueScopeFromRemote,
  isForgejoHost,
  isForgejoRepositorySlug,
  isGitLabProjectPath,
  parseAzureDevOpsIssueUrl,
  parseForgejoIssuePath,
  parseGitLabIssuePath,
  parseTanStackSourceIssueUrl,
} from "@tabs/shared/threadIssueLinks";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as AzureDevOpsCli from "../sourceControl/AzureDevOpsCli.ts";
import * as ForgejoCli from "../sourceControl/ForgejoCli.ts";
import * as GitHubCli from "../sourceControl/GitHubCli.ts";
import * as GitLabCli from "../sourceControl/GitLabCli.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TanStackSourceApi from "../sourceControl/TanStackSourceApi.ts";
import { azureDevOpsIssues } from "./AzureDevOpsIssues.ts";
import { forgejoIssues } from "./ForgejoIssues.ts";
import { githubIssues, issueError } from "./GitHubIssues.ts";
import { gitlabIssues } from "./GitLabIssues.ts";
import * as IssueTrackerConnections from "./IssueTrackerConnections.ts";
import { findLinearTeam, linearHost, linearIssues, listAllLinearTeams } from "./LinearIssues.ts";
import { tanStackSourceIssues } from "./TanStackSourceIssues.ts";

type IssueEffect<A> = Effect.Effect<A, IssueOperationError>;
type LinearTeamCredentials = {
  readonly team: string;
  readonly teamId?: string | undefined;
};
type LinearProjectCredentials = LinearTeamCredentials & {
  readonly token: string;
  readonly teams?: readonly LinearTeamCredentials[] | undefined;
};
const linearTeamsOf = (credentials: LinearProjectCredentials): readonly LinearTeamCredentials[] =>
  credentials.teams ?? [{ team: credentials.team, teamId: credentials.teamId }];
const storedConnection = Schema.fromJsonString(
  Schema.Struct({ token: Schema.String, team: Schema.String }),
);
const validIssueKey = ({ tracker, key, scope }: IssueRef) =>
  tracker === "linear"
    ? /^[A-Z0-9_-]+-[1-9][0-9]{0,11}$/i.test(key) &&
      key.toUpperCase().startsWith(`${scope.toUpperCase()}-`)
    : /^[1-9][0-9]{0,11}$/.test(key);

export class IssueService extends Context.Service<
  IssueService,
  {
    readonly connections: Effect.Success<ReturnType<typeof IssueTrackerConnections.make>>;
    readonly trackers: (projectId: ProjectId) => IssueEffect<readonly IssueScopeRef[]>;
    readonly connectLinear: (input: IssueLinearConnectionInput) => IssueEffect<void>;
    readonly projectScope: (projectId: ProjectId) => IssueEffect<IssueScopeRef>;
    readonly resolveUrl: (url: string, projectId: ProjectId) => IssueEffect<IssueRef>;
    readonly list: (input: IssueListInput) => IssueEffect<IssueListResult>;
    readonly detail: (ref: IssueRef) => IssueEffect<IssueDetail>;
    readonly comments: (input: IssueCommentsInput) => IssueEffect<IssueCommentsPage>;
    readonly templates: (input: IssueScopeRef) => IssueEffect<IssueTemplateList>;
    readonly candidates: (input: IssueScopeRef) => IssueEffect<IssueCandidates>;
    readonly create: (input: IssueCreateInput) => IssueEffect<IssueCreateResult>;
    readonly update: (input: IssueUpdateInput) => IssueEffect<void>;
    readonly comment: (input: IssueCommentInput) => IssueEffect<void>;
    readonly setReaction: (input: IssueReactionInput) => IssueEffect<void>;
    readonly setState: (input: IssueSetStateInput) => IssueEffect<void>;
  }
>()("tabs/issue/IssueService") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const gh = yield* GitHubCli.GitHubCli;
  const glab = yield* GitLabCli.GitLabCli;
  const forgejo = yield* ForgejoCli.ForgejoCli;
  const azure = yield* AzureDevOpsCli.AzureDevOpsCli;
  const source = yield* TanStackSourceApi.TanStackSourceApi;
  const fileSystem = yield* FileSystem.FileSystem;
  const secrets = yield* ServerSecretStore.ServerSecretStore;

  const projectRoot = Effect.fn("IssueService.projectRoot")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(() => issueError("The project could not be loaded.")));
    if (Option.isNone(project) || project.value.deletedAt)
      return yield* issueError("Project not found.");
    return project.value.workspaceRoot;
  });

  const connections = yield* IssueTrackerConnections.make(projectRoot);
  const secretName = (projectId: ProjectId) =>
    `linear-issues-${createHash("sha256").update(projectId).digest("hex")}`;
  const readLegacyLinear = (projectId: ProjectId) =>
    secrets.get(secretName(projectId)).pipe(
      Effect.mapError(() => issueError("The project's Linear credentials could not be read.")),
      Effect.flatMap((stored) =>
        Option.isSome(stored)
          ? Schema.decodeUnknownEffect(storedConnection, { errors: "first" })(
              new TextDecoder().decode(stored.value),
            ).pipe(
              Effect.mapError(() =>
                issueError("The project's Linear credentials could not be read."),
              ),
              Effect.map(Option.some),
            )
          : Effect.succeed(Option.none<{ token: string; team: string }>()),
      ),
    );

  const readLinear = (projectId: ProjectId) =>
    connections
      .projectCredentials(projectId)
      .pipe(
        Effect.flatMap(
          (managed): IssueEffect<Option.Option<LinearProjectCredentials>> =>
            Option.isSome(managed) ? Effect.succeed(managed) : readLegacyLinear(projectId),
        ),
      );

  const repositoryTarget = Effect.fn("IssueService.repositoryTarget")(function* (
    projectId: ProjectId,
    cwd: string,
  ) {
    const handle = yield* sourceControl.resolveHandle({ cwd }).pipe(Effect.option);
    const context = Option.getOrUndefined(handle)?.context;
    if (
      context?.provider.kind !== "github" &&
      context?.provider.kind !== "gitlab" &&
      context?.provider.kind !== "forgejo" &&
      context?.provider.kind !== "tanstack-source" &&
      context?.provider.kind !== "azure-devops"
    )
      return null;
    if (context.provider.kind === "tanstack-source") {
      const scope = parseTanStackSourceRemote(context.remoteUrl);
      if (!scope) return null;
      return {
        scope: {
          projectId,
          tracker: "tanstack-source",
          host: TANSTACK_SOURCE_HOST,
          scope,
        } satisfies IssueScopeRef,
        baseUrl: `https://${TANSTACK_SOURCE_HOST}`,
        basePath: "",
      };
    }
    if (context.provider.kind === "azure-devops") {
      const projectScope = azureDevOpsIssueScopeFromRemote(context.remoteUrl);
      if (!projectScope) return null;
      return {
        scope: {
          projectId,
          tracker: "azure-devops",
          host: AZURE_DEVOPS_ISSUE_HOST,
          scope: projectScope,
        } satisfies IssueScopeRef,
        baseUrl: context.provider.baseUrl,
        basePath: "",
      };
    }
    const identity = normalizeGitRemoteUrl(context.remoteUrl);
    if (context.provider.kind === "gitlab") {
      const projectPath = identity.slice(identity.indexOf("/") + 1);
      const host = URL.parse(context.provider.baseUrl)?.host;
      if (!host || !isGitLabProjectPath(projectPath)) return null;
      return {
        scope: { projectId, tracker: "gitlab", host, scope: projectPath } satisfies IssueScopeRef,
        baseUrl: context.provider.baseUrl,
        basePath: "",
      };
    }
    if (context.provider.kind === "forgejo") {
      const base = URL.parse(context.provider.baseUrl);
      const host = base?.host;
      const basePath = base?.pathname.replace(/^\/+|\/+$/g, "") ?? "";
      const rawPath = identity.slice(identity.indexOf("/") + 1);
      const projectPath =
        basePath &&
        rawPath.split("/").length > 2 &&
        rawPath.toLowerCase().startsWith(`${basePath.toLowerCase()}/`)
          ? rawPath.slice(basePath.length + 1)
          : rawPath;
      if (!host || !isForgejoRepositorySlug(projectPath)) return null;
      return {
        scope: { projectId, tracker: "forgejo", host, scope: projectPath } satisfies IssueScopeRef,
        baseUrl: context.provider.baseUrl,
        basePath,
      };
    }
    const [host, owner, name] = identity.split("/");
    if (
      !host ||
      !/^[a-z0-9][a-z0-9.-]*$/.test(host) ||
      !owner ||
      !/^[a-z0-9][a-z0-9-]*$/.test(owner) ||
      !name ||
      !/^[a-z0-9_.-]+$/.test(name) ||
      name === "." ||
      name === ".." ||
      identity !== `${host}/${owner}/${name}`
    )
      return null;
    return {
      scope: {
        projectId,
        tracker: "github",
        host,
        scope: `${owner}/${name}`,
      } satisfies IssueScopeRef,
      baseUrl: context.provider.baseUrl,
      basePath: "",
    };
  });

  const repositoryScope = (projectId: ProjectId, cwd: string) =>
    repositoryTarget(projectId, cwd).pipe(Effect.map((target) => target?.scope ?? null));

  const openLinearDrivers = Effect.fn("IssueService.openLinearDrivers")(function* (
    projectId: ProjectId,
  ) {
    const connection = yield* readLinear(projectId);
    if (Option.isNone(connection)) return null;
    const { token } = connection.value;
    return linearTeamsOf(connection.value).map(({ team, teamId }) => {
      const scope = {
        projectId,
        tracker: "linear",
        host: linearHost,
        scope: team,
      } satisfies IssueScopeRef;
      return { scope, api: linearIssues(token, scope, teamId) };
    });
  });

  const trackers = Effect.fn("IssueService.trackers")(function* (projectId: ProjectId) {
    const cwd = yield* projectRoot(projectId);
    const [repository, linear] = yield* Effect.all(
      [repositoryScope(projectId, cwd), readLinear(projectId)],
      { concurrency: "unbounded" },
    );
    const scopes: IssueScopeRef[] = repository ? [repository] : [];
    if (Option.isSome(linear)) {
      for (const { team } of linearTeamsOf(linear.value)) {
        scopes.push({ projectId, tracker: "linear", host: linearHost, scope: team });
      }
    }
    return scopes;
  });

  const openDriver = Effect.fn("IssueService.openDriver")(function* (
    projectId: ProjectId,
    tracker?: IssueTrackerKind,
    requestedScope?: string,
  ) {
    const cwd = yield* projectRoot(projectId);
    if (tracker === undefined || tracker === "linear") {
      const drivers = yield* openLinearDrivers(projectId);
      if (drivers !== null && drivers.length > 0) {
        if (requestedScope !== undefined) {
          const matched = drivers.find(
            ({ scope }) => scope.scope.toLowerCase() === requestedScope.toLowerCase(),
          );
          if (matched) return matched;
          if (tracker === "linear") {
            return yield* issueError(
              "This issue tracker scope is no longer connected to the project.",
            );
          }
        } else {
          return drivers[0]!;
        }
      } else if (tracker === "linear") {
        return yield* issueError("Connect a Linear team in the project's Issues tab.");
      }
    }
    const scope = yield* repositoryScope(projectId, cwd);
    if (scope === null || (tracker !== undefined && scope.tracker !== tracker)) {
      const message =
        tracker === "azure-devops"
          ? "Add an Azure DevOps remote to browse this project's work items."
          : tracker === "gitlab"
            ? "Add a GitLab remote to browse this project's GitLab issues."
            : tracker === "forgejo"
              ? "Add a Forgejo remote to browse this project's Forgejo issues."
              : tracker === "tanstack-source"
                ? "Add a TanStack Source remote to browse this project's issues."
                : tracker === "github"
                  ? "Add a GitHub remote to browse this project's GitHub issues."
                  : "Add a GitHub, GitLab, Azure DevOps, Forgejo, or TanStack Source remote or connect Linear to browse this project's issues.";
      return yield* issueError(message);
    }
    return {
      scope,
      api:
        scope.tracker === "azure-devops"
          ? azureDevOpsIssues(azure, fileSystem, cwd, scope)
          : scope.tracker === "gitlab"
            ? gitlabIssues(glab, cwd, scope)
            : scope.tracker === "forgejo"
              ? forgejoIssues(forgejo, cwd, scope)
              : scope.tracker === "tanstack-source"
                ? tanStackSourceIssues(source, scope)
                : githubIssues(gh, cwd, scope),
    };
  });

  const forScope = Effect.fn("IssueService.forScope")(function* (ref: IssueScopeRef) {
    const driver = yield* openDriver(ref.projectId, ref.tracker, ref.scope);
    if (
      driver.scope.host !== ref.host.toLowerCase() ||
      driver.scope.scope.toLowerCase() !== ref.scope.toLowerCase()
    ) {
      return yield* issueError("This issue tracker scope is no longer connected to the project.");
    }
    return driver.api;
  });

  const forIssue = (ref: IssueRef) =>
    validIssueKey(ref) ? forScope(ref) : Effect.fail(issueError("Invalid issue reference."));

  return IssueService.of({
    connections,
    trackers,
    connectLinear: Effect.fn("IssueService.connectLinear")(function* ({ projectId, connection }) {
      yield* projectRoot(projectId);
      if (yield* connections.projectBinding(projectId)) {
        return yield* issueError("Manage this project's Linear binding in environment settings.");
      }
      const name = secretName(projectId);
      if (connection === null) {
        yield* secrets
          .remove(name)
          .pipe(Effect.mapError(() => issueError("Linear could not be disconnected.")));
        return;
      }
      const token = Redacted.value(connection.token);
      const team = yield* findLinearTeam(token, connection.team.toUpperCase());
      yield* secrets
        .set(name, new TextEncoder().encode(JSON.stringify({ token, team: team.key })))
        .pipe(
          Effect.mapError(() => issueError("The project's Linear credentials could not be saved.")),
        );
    }),
    projectScope: (projectId) => Effect.map(openDriver(projectId), ({ scope }) => scope),
    resolveUrl: Effect.fn("IssueService.resolveUrl")(function* (value, projectId) {
      const url = yield* Effect.try({
        try: () => new URL(value),
        catch: () => issueError("Enter a valid issue URL."),
      });
      if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
        return yield* issueError("Enter a valid issue URL.");
      if (url.hostname === TANSTACK_SOURCE_HOST) {
        const parsed = parseTanStackSourceIssueUrl(url);
        if (!parsed) return yield* issueError("Enter a valid TanStack Source issue URL.");
        const { scope, api } = yield* openDriver(projectId, "tanstack-source", parsed.scope);
        if (scope.scope.toLowerCase() !== parsed.scope.toLowerCase()) {
          return yield* issueError("This issue belongs to a different TanStack Source repository.");
        }
        const issue = yield* api.detail(parsed.key);
        return { ...scope, key: issue.key };
      }
      const azureIssue = parseAzureDevOpsIssueUrl(url);
      if (azureIssue) {
        const cwd = yield* projectRoot(projectId);
        const scope = yield* repositoryScope(projectId, cwd);
        if (
          scope?.tracker !== "azure-devops" ||
          scope.scope.toLowerCase() !== azureIssue.scope.toLowerCase()
        ) {
          return yield* issueError("This work item belongs to a different Azure DevOps project.");
        }
        yield* azureDevOpsIssues(azure, fileSystem, cwd, scope).verify(azureIssue.key);
        return { ...scope, key: azureIssue.key };
      }
      const [owner, name, resource, number] = url.pathname.split("/").slice(1);
      const gitlab = parseGitLabIssuePath(url.pathname);
      if (gitlab) {
        if (url.protocol !== "https:") return yield* issueError("Enter a valid issue URL.");
        const { scope, api } = yield* openDriver(projectId, "gitlab");
        if (url.host !== scope.host)
          return yield* issueError("This issue belongs to a different host.");
        const key =
          gitlab.scope.toLowerCase() === scope.scope.toLowerCase() ? gitlab.key : undefined;
        if (!key)
          return yield* issueError("This URL does not identify an issue in the project's tracker.");
        if (!validIssueKey({ ...scope, key })) return yield* issueError("Invalid issue reference.");
        const issue = yield* api.detail(key);
        return { ...scope, key: issue.key };
      }
      if (url.hostname === linearHost) {
        if (url.protocol !== "https:" || url.port)
          return yield* issueError("Enter a valid issue URL.");
        yield* projectRoot(projectId);
        const drivers = yield* openLinearDrivers(projectId);
        if (drivers === null || drivers.length === 0)
          return yield* issueError("Connect a Linear team in the project's Issues tab.");
        if (url.host !== linearHost)
          return yield* issueError("This issue belongs to a different host.");
        const teamKey =
          name === "issue" ? /^([a-z0-9_-]+)-[1-9]\d{0,11}$/i.exec(resource ?? "")?.[1] : undefined;
        const matched = teamKey
          ? drivers.find(({ scope }) => scope.scope.toLowerCase() === teamKey.toLowerCase())
          : undefined;
        if (!matched || !resource)
          return yield* issueError("This URL does not identify an issue in the project's tracker.");
        if (!validIssueKey({ ...matched.scope, key: resource }))
          return yield* issueError("Invalid issue reference.");
        const issue = yield* matched.api.detail(resource);
        // Linear team keys recur across organizations. Compare the canonical workspace
        // before accepting a URL from a different organization with the same issue key.
        if (issue.url.split("/")[3] !== owner) {
          return yield* issueError("This issue belongs to a different Linear workspace.");
        }
        return { ...matched.scope, key: issue.key };
      }
      const cwd = yield* projectRoot(projectId);
      const repoTarget = yield* repositoryTarget(projectId, cwd);
      if (repoTarget?.scope.tracker === "forgejo") {
        const { scope } = repoTarget;
        if (url.origin !== URL.parse(repoTarget.baseUrl)?.origin) {
          return yield* issueError("This issue belongs to a different host.");
        }
        const api = forgejoIssues(forgejo, cwd, scope);
        const parsed = parseForgejoIssuePath(url.pathname, repoTarget.basePath);
        const key =
          parsed && parsed.scope.toLowerCase() === scope.scope.toLowerCase()
            ? parsed.key
            : undefined;
        if (!key)
          return yield* issueError("This URL does not identify an issue in the project's tracker.");
        if (!validIssueKey({ ...scope, key })) return yield* issueError("Invalid issue reference.");
        const issue = yield* api.detail(key);
        return { ...scope, key: issue.key };
      }
      if (repoTarget === null && isForgejoHost(url.hostname)) {
        return yield* issueError("Add a Forgejo remote to browse this project's Forgejo issues.");
      }
      if (url.protocol !== "https:" || url.port)
        return yield* issueError("Enter a valid issue URL.");
      const { scope, api } = yield* openDriver(projectId, "github");
      if (url.host !== scope.host)
        return yield* issueError("This issue belongs to a different host.");
      const key =
        resource === "issues" && `${owner}/${name}`.toLowerCase() === scope.scope
          ? number
          : undefined;
      if (!key)
        return yield* issueError("This URL does not identify an issue in the project's tracker.");
      if (!validIssueKey({ ...scope, key })) return yield* issueError("Invalid issue reference.");
      const issue = yield* api.detail(key);
      return { ...scope, key: issue.key };
    }),
    list: Effect.fn("IssueService.list")(function* (input) {
      if (input.allLinearTeams) {
        if (input.tracker !== "linear" || input.scope !== undefined) {
          return yield* issueError(
            "Choose Linear and omit the team when listing all Linear teams.",
          );
        }
        yield* projectRoot(input.projectId);
        const credentials = yield* connections.projectCredentials(input.projectId);
        if (Option.isNone(credentials)) {
          return yield* issueError("Bind Linear teams to this project to browse all teams.");
        }
        const { token, teams } = credentials.value;
        if (teams.length === 0 || teams.length > MAX_ISSUE_TRACKER_ADDITIONAL_SCOPES + 1) {
          return yield* issueError("Invalid number of connected Linear teams.");
        }
        const page = yield* listAllLinearTeams(token, teams, input);
        return { ...page, errors: [] };
      }
      const { api, scope } = yield* openDriver(input.projectId, input.tracker, input.scope);
      if (input.scope !== undefined && input.scope.toLowerCase() !== scope.scope.toLowerCase()) {
        return yield* issueError("This issue tracker scope is no longer connected to the project.");
      }
      return yield* api.list(input).pipe(Effect.map((result) => ({ ...result, errors: [] })));
    }),
    detail: (ref) =>
      Effect.flatMap(forIssue(ref), (api): IssueEffect<IssueDetail> => api.detail(ref.key)),
    comments: (input) =>
      Effect.flatMap(forIssue(input), (api) => api.comments(input.key, input.cursor)),
    templates: (input) =>
      Effect.flatMap(forScope(input), (api): IssueEffect<IssueTemplateList> => api.templates()),
    candidates: (input) => Effect.flatMap(forScope(input), (api) => api.candidates()),
    create: (input) => Effect.flatMap(forScope(input), (api) => api.create(input)),
    update: (input) => {
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.labels === undefined &&
        input.assignees === undefined
      ) {
        return Effect.fail(issueError("Provide at least one field to update."));
      }
      return Effect.flatMap(forIssue(input), (api) => api.update(input.key, input));
    },
    comment: (input) =>
      input.body.trim()
        ? Effect.flatMap(forIssue(input), (api) => api.comment(input.key, input.body))
        : Effect.fail(issueError("Enter a comment before posting.")),
    setReaction: (input) => Effect.flatMap(forIssue(input), (api) => api.setReaction(input)),
    setState: (input) =>
      Effect.flatMap(forIssue(input), (api) => api.setState(input.key, input.state)),
  });
});

export const layer = Layer.effect(IssueService, make);
