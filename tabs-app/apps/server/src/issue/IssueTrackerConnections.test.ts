import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { createHash } from "node:crypto";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  IssueTrackerConnectInput,
  IssueTrackerConnectionList,
  MAX_ISSUE_LIST_CURSOR_LENGTH,
  IssuesRpcGroup,
  ProjectId,
  WS_METHODS,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import * as RpcTest from "effect/unstable/rpc/RpcTest";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { afterEach, expect, it, vi } from "vitest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { SecretStoreRemoveError, ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { layerMemory } from "../persistence/Sqlite.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { AzureDevOpsCli } from "../sourceControl/AzureDevOpsCli.ts";
import { ForgejoCli } from "../sourceControl/ForgejoCli.ts";
import { GitHubCli } from "../sourceControl/GitHubCli.ts";
import { GitLabCli } from "../sourceControl/GitLabCli.ts";
import type { SourceControlProvider } from "../sourceControl/SourceControlProvider.ts";
import { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
import { TanStackSourceApi } from "../sourceControl/TanStackSourceApi.ts";
import { IssueService, layer } from "./IssueService.ts";

const projectId = ProjectId.make("project-a");
const otherProjectId = ProjectId.make("project-b");
const legacyName = `linear-issues-${createHash("sha256").update(projectId).digest("hex")}`;
const firstToken = "lin_api_fixture_first";
const secondToken = "lin_api_fixture_second";
const replacementToken = "lin_api_fixture_replacement";
const rejectedToken = "lin_api_fixture_rejected";
const linear = "linear" as const;
const legacyKey = "LEGACY";

afterEach(() => vi.unstubAllGlobals());

function fixture(source?: {
  readonly remoteUrl: string;
  readonly request: TanStackSourceApi["Service"]["request"];
}) {
  const encoder = new TextEncoder();
  const secrets = new Map<string, Uint8Array>([
    [legacyName, encoder.encode(JSON.stringify({ token: "legacy-key", team: legacyKey }))],
  ]);
  let failRemoval = false;
  let beforeDiscovery: (() => Promise<void>) | undefined;
  const env = layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === projectId || id === otherProjectId
                ? Option.some({
                    id,
                    title: "Project",
                    workspaceRoot: "/mock-project",
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-11-25T10:00:00Z",
                    updatedAt: "2026-11-25T10:00:00Z",
                    deletedAt: null,
                  })
                : Option.none(),
            ),
        }),
        Layer.mock(SourceControlProviderRegistry)({
          resolveLink: () => undefined,
          resolveHandle: () =>
            Effect.succeed({
              provider: { kind: "github" } as SourceControlProvider["Service"],
              context: source
                ? {
                    provider: {
                      kind: "tanstack-source",
                      name: "TanStack Source",
                      baseUrl: "https://source.tanstack.com",
                    },
                    remoteName: "origin",
                    remoteUrl: source.remoteUrl,
                  }
                : {
                    provider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
                    remoteName: "origin",
                    remoteUrl: "git@github.com:tabs/example.git",
                  },
            }),
        }),
        NodeFileSystem.layer,
        Layer.mock(AzureDevOpsCli)({}),
        Layer.mock(GitHubCli)({}),
        Layer.mock(GitLabCli)({}),
        Layer.mock(ForgejoCli)({}),
        Layer.mock(TanStackSourceApi)(source ? { request: source.request } : {}),
        Layer.mock(ServerSecretStore)({
          get: (name) => Effect.sync(() => Option.fromUndefinedOr(secrets.get(name))),
          set: (name, bytes) =>
            Effect.sync(() => {
              secrets.set(name, bytes);
            }),
          remove: (name) =>
            Effect.suspend(() => {
              if (failRemoval)
                return Effect.fail(
                  new SecretStoreRemoveError({ resource: name, cause: firstToken }),
                );
              secrets.delete(name);
              return Effect.void;
            }),
        }),
        layerMemory,
      ),
    ),
  );
  const fetch = vi.fn(async (_url: string, request: RequestInit) => {
    const token = new Headers(request.headers).get("authorization");
    const { query, variables } = JSON.parse(String(request.body)) as {
      query: string;
      variables: { after?: string | null; filter?: unknown };
    };
    if (query.includes("TabsIssues(")) {
      expect(token).toBe(firstToken);
      expect(variables.filter).toMatchObject({
        team: { key: { eq: "ENG" }, id: { eq: "team-eng" } },
      });
      return Response.json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false } } } });
    }
    if (query.includes("TabsIssue(")) {
      return Response.json({
        data: { issue: { id: "collision", team: { id: "other-eng", key: "ENG" } } },
      });
    }
    expect(query).toContain("TabsLinearAccount");
    await beforeDiscovery?.();
    if (token === rejectedToken) return Response.json({ message: rejectedToken }, { status: 401 });
    const firstAccount = token === firstToken || token === replacementToken;
    const firstPage = firstAccount && variables.after === null;
    return Response.json({
      data: {
        viewer: { displayName: firstAccount ? "First User" : "Second User", name: "User" },
        organization: { urlKey: firstAccount ? "first-workspace" : "second-workspace" },
        teams: {
          nodes: firstPage
            ? [{ id: "team-ops", key: "OPS", name: "Operations" }]
            : [{ id: firstAccount ? "team-eng" : "other-eng", key: "ENG", name: "Engineering" }],
          pageInfo: { hasNextPage: firstPage, endCursor: firstPage ? "next-page" : null },
        },
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return {
    env,
    secrets,
    beforeDiscovery: (hook: () => Promise<void>) => {
      beforeDiscovery = hook;
    },
    denyRemoval: () => {
      failRemoval = true;
    },
    allowRemoval: () => {
      failRemoval = false;
    },
  };
}

it("discovers paginated authorized teams, routes issues through bindings, and restores legacy routing on removal", async () => {
  const { env, secrets } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      const sql = yield* SqlClient.SqlClient;
      const { connect, bindProject, list } = service.connections;
      expect((yield* service.trackers(projectId)).map(({ scope }) => scope)).toEqual([
        "tabs/example",
        legacyKey,
      ]);
      expect((yield* list).trackers[0]?.connected).toBe(false);

      const first = yield* connect({ tracker: linear, token: Redacted.make(firstToken) });
      expect(first.scopes.map(({ key }) => key)).toEqual(["OPS", "ENG"]);
      expect(first).toMatchObject({
        connected: true,
        account: "First User",
        workspace: "first-workspace",
      });
      const second = yield* connect({
        tracker: linear,
        addAccount: true,
        token: Redacted.make(secondToken),
      });
      const secondId = second.accountId!;
      expect(secondId).toBeDefined();

      const unauthorized = yield* Effect.flip(
        bindProject({ projectId, binding: { tracker: linear, scope: "NOPE" } }),
      );
      expect(unauthorized.detail).toContain("cannot access");
      const missingProject = yield* Effect.flip(
        bindProject({
          projectId: ProjectId.make("missing"),
          binding: { tracker: linear, scope: "ENG" },
        }),
      );
      expect(missingProject.detail).toBe("Project not found.");
      yield* bindProject({ projectId, binding: { tracker: linear, scope: "eng" } });
      yield* bindProject({
        projectId: otherProjectId,
        binding: { tracker: linear, accountId: secondId, scope: "ENG" },
      });
      yield* bindProject({ projectId: otherProjectId, binding: null });
      const saved = yield* list;
      const wire = yield* Schema.encodeEffect(IssueTrackerConnectionList)(saved);
      expect(JSON.stringify(wire)).not.toContain("lin_api_fixture");
      expect(saved.bindings[projectId]).toEqual({ tracker: linear, scope: "ENG" });
      expect(saved.accountBindings[otherProjectId]).toEqual({
        tracker: linear,
        accountId: secondId,
        scope: "ENG",
      });
      expect((yield* service.trackers(projectId)).map(({ scope }) => scope)).toEqual([
        "tabs/example",
        "ENG",
      ]);
      expect((yield* service.projectScope(projectId)).scope).toBe("ENG");
      expect((yield* service.list({ projectId, tracker: linear, state: "all" })).entries).toEqual(
        [],
      );
      const wrongTeam = yield* Effect.flip(
        service.comment({
          projectId,
          tracker: linear,
          host: "linear.app",
          scope: "ENG",
          key: "ENG-1",
          body: "Never write to a team that reused this key.",
        }),
      );
      expect(wrongTeam.detail).toContain("does not belong");

      yield* connect({ tracker: linear, token: null });
      expect((yield* service.projectScope(projectId)).scope).toBe(legacyKey);
      expect((yield* list).accountBindings[otherProjectId]?.accountId).toBe(secondId);

      const accountRows = yield* sql`SELECT * FROM linear_issue_accounts`;
      const bindingRows = yield* sql`SELECT * FROM linear_issue_project_bindings`;
      expect(JSON.stringify({ accountRows, bindingRows })).not.toContain("lin_api_fixture");
      expect(secrets.has(legacyName)).toBe(true);
      expect(secrets.has("linear-issues-account-default")).toBe(false);
      yield* bindProject({ projectId: otherProjectId, binding: null, accountId: secondId });
      expect((yield* list).accountBindings[otherProjectId]).toBeUndefined();
    }).pipe(Effect.provide(env)),
  );
});

it("rejects unsafe rotation, keeps a failed removal retryable, and sanitizes errors", async () => {
  const { env, secrets, denyRemoval, allowRemoval } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      const { connect, bindProject, list } = service.connections;
      const payload = yield* Schema.decodeUnknownEffect(IssueTrackerConnectInput)({
        tracker: linear,
        token: rejectedToken,
      });
      expect(String(payload.token)).not.toContain(rejectedToken);
      const rejected = yield* Effect.flip(connect(payload));
      expect(rejected.reason).toBe("rejected");
      expect(JSON.stringify(rejected)).not.toContain(rejectedToken);
      expect(secrets.size).toBe(1);
      const malformed = yield* Schema.decodeUnknownEffect(IssueTrackerConnectInput)({
        tracker: linear,
        token: { credential: rejectedToken },
      });
      expect(JSON.stringify(yield* Effect.flip(connect(malformed)))).not.toContain(rejectedToken);

      const first = yield* connect({
        tracker: linear,
        addAccount: true,
        token: Redacted.make(firstToken),
      });
      const accountId = first.accountId!;
      yield* bindProject({ projectId, binding: { tracker: linear, accountId, scope: "ENG" } });
      const wrongAccount = yield* Effect.flip(
        connect({ tracker: linear, accountId, token: Redacted.make(secondToken) }),
      );
      expect(wrongAccount.detail).toContain("every team");
      yield* connect({ tracker: linear, accountId, token: Redacted.make(replacementToken) });
      const duplicate = yield* Effect.flip(
        connect({ tracker: linear, token: Redacted.make(replacementToken) }),
      );
      expect(duplicate.detail).toContain("already connected");

      denyRemoval();
      const remove = { tracker: linear, accountId, token: null };
      const failure = yield* Effect.flip(connect(remove));
      expect(JSON.stringify(failure)).not.toContain(firstToken);
      expect((yield* list).accountBindings[projectId]?.accountId).toBe(accountId);
      allowRemoval();
      yield* connect(remove);
      yield* connect(remove);
      expect((yield* list).accounts).toHaveLength(0);
      expect((yield* list).accountBindings[projectId]).toBeUndefined();
      expect(secrets.size).toBe(1);
    }).pipe(Effect.provide(env)),
  );
});

it("requires settings-write authorization before account or binding mutations", async () => {
  const methods = [WS_METHODS.issueTrackersConnect, WS_METHODS.issueTrackersBindProject] as const;
  const group = IssuesRpcGroup.omit(
    ...[...IssuesRpcGroup.requests.keys()].filter(
      (
        method,
      ): method is Exclude<
        RpcGroup.Rpcs<typeof IssuesRpcGroup>["_tag"],
        (typeof methods)[number]
      > => method !== methods[0] && method !== methods[1],
    ),
  );
  const { env } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      const handlers = group.toLayer({
        [WS_METHODS.issueTrackersConnect]: service.connections.connect,
        [WS_METHODS.issueTrackersBindProject]: service.connections.bindProject,
      });
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(handlers, RpcAuthorization.layer([AuthOrchestrationOperateScope])),
        ),
      );
      const connect = yield* Effect.flip(
        client[WS_METHODS.issueTrackersConnect]({
          tracker: linear,
          token: Redacted.make(firstToken),
        }),
      );
      const bind = yield* Effect.flip(
        client[WS_METHODS.issueTrackersBindProject]({ projectId, binding: null }),
      );
      expect(connect).toMatchObject({ requiredScope: AuthSettingsWriteScope });
      expect(bind).toMatchObject({ requiredScope: AuthSettingsWriteScope });

      const authorized = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handlers, RpcAuthorization.layer([AuthSettingsWriteScope]))),
      );
      expect(
        (yield* authorized[WS_METHODS.issueTrackersConnect]({
          tracker: linear,
          token: Redacted.make(firstToken),
        })).connected,
      ).toBe(true);
      yield* authorized[WS_METHODS.issueTrackersBindProject]({
        projectId,
        binding: { tracker: linear, scope: "ENG" },
      });
    }).pipe(Effect.scoped, Effect.provide(env)),
  );
});

it("rejects a binding if the account is removed during team discovery", async () => {
  const { env, beforeDiscovery } = fixture();
  await Effect.runPromise(
    Effect.gen(function* () {
      const { connections } = yield* IssueService;
      const { connect, bindProject, list } = connections;
      yield* connect({ tracker: linear, token: Redacted.make(secondToken) });

      let resume!: () => void;
      const waiting = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let markActive!: () => void;
      const active = new Promise<void>((resolve) => {
        markActive = resolve;
      });
      beforeDiscovery(() => {
        markActive();
        return waiting;
      });
      const bind = yield* Effect.forkScoped(
        Effect.flip(
          bindProject({
            projectId,
            binding: { tracker: linear, scope: "ENG" },
          }),
        ),
      );
      yield* Effect.promise(() => active);
      yield* connect({ tracker: linear, token: null });
      resume();

      expect((yield* Fiber.join(bind)).detail).toContain("account changed");
      expect((yield* list).bindings[projectId]).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(env)),
  );
});

it("verifies, persists, lists, and resolves issues across additional Linear teams while preserving legacy fallback", async () => {
  const { env, secrets } = fixture();
  const encoder = new TextEncoder();
  const missingOpsToken = "lin_api_fixture_only_eng";
  let oversizedCursor = false;
  const allTeamQueries: Array<{ query: string; variables: object }> = [];
  const multiFetch = vi.fn(async (_url: string, request: RequestInit) => {
    const token = new Headers(request.headers).get("authorization");
    const body = JSON.parse(String(request.body)) as {
      query: string;
      variables: {
        after?: string | null;
        filter?: { team?: { key?: { eq?: string }; id?: { eq?: string; in?: string[] } } };
        first?: number;
        key?: string;
      };
    };
    if (body.query.includes("TabsLinearAccount")) {
      if (token === missingOpsToken) {
        return Response.json({
          data: {
            viewer: { displayName: "First User", name: "User" },
            organization: { urlKey: "first-workspace" },
            teams: {
              nodes: [{ id: "team-eng", key: "ENG", name: "Engineering" }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      }
      return Response.json({
        data: {
          viewer: { displayName: "First User", name: "User" },
          organization: { urlKey: "first-workspace" },
          teams: {
            nodes: [
              { id: "team-ops", key: "OPS", name: "Operations" },
              { id: "team-eng", key: "ENG", name: "Engineering" },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    }
    if (body.query.includes("TabsIssues(")) {
      const teamIds = body.variables.filter?.team?.id?.in;
      if (teamIds) {
        expect(token).toBe(firstToken);
        expect(teamIds).toEqual(["team-eng", "team-ops"]);
        allTeamQueries.push(body);
        const cursor = body.variables.after ?? null;
        expect(body.variables.first).toBe(3);
        const issue = (key: string, id: string, team: string) => ({
          id,
          identifier: key,
          title: key,
          url: `https://linear.app/first-workspace/issue/${key}`,
          createdAt: "2026-11-28T01:00:00Z",
          updatedAt: "2026-11-28T02:00:00Z",
          state: { id: "s1", name: "Todo", type: "unstarted", position: 1 },
          team: { id, key: team },
          assignee: null,
          labels: { nodes: [] },
        });
        return Response.json({
          data: {
            issues: {
              nodes: cursor
                ? [issue("ENG-2", "team-eng", "ENG")]
                : [
                    issue("OPS-1", "team-ops", "OPS"),
                    issue("LEAK-1", "other-eng", "ENG"),
                    issue("ENG-1", "team-eng", "ENG"),
                    issue("OPS-3", "team-ops", "OPS"),
                  ],
              pageInfo: {
                hasNextPage: cursor === null,
                endCursor: cursor
                  ? null
                  : oversizedCursor
                    ? "x".repeat(MAX_ISSUE_LIST_CURSOR_LENGTH)
                    : "all-page-2",
              },
            },
          },
        });
      }
      const teamKey = body.variables.filter?.team?.key?.eq;
      const teamId = body.variables.filter?.team?.id?.eq;
      if (teamKey === "ENG") {
        expect(teamId).toBe("team-eng");
        const cursor = body.variables.after ?? null;
        return Response.json({
          data: {
            issues: {
              nodes:
                cursor === null
                  ? [
                      {
                        id: "eng-1",
                        identifier: "ENG-1",
                        title: "Primary team issue",
                        url: "https://linear.app/first-workspace/issue/ENG-1",
                        createdAt: "2026-11-28T01:00:00Z",
                        updatedAt: "2026-11-28T01:00:00Z",
                        state: { id: "s1", name: "Todo", type: "unstarted", position: 1 },
                        team: { id: "team-eng", key: "ENG" },
                        assignee: null,
                        labels: { nodes: [] },
                      },
                    ]
                  : [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        });
      }
      expect(teamKey).toBe("OPS");
      expect(teamId).toBe("team-ops");
      const cursor = body.variables.after ?? null;
      return Response.json({
        data: {
          issues: {
            nodes: [
              {
                id: cursor ? "ops-2" : "ops-1",
                identifier: cursor ? "OPS-2" : "OPS-1",
                title: cursor ? "Second page ops issue" : "Additional team issue",
                url: `https://linear.app/first-workspace/issue/${cursor ? "OPS-2" : "OPS-1"}`,
                createdAt: cursor ? "2026-11-27T01:00:00Z" : "2026-11-28T02:00:00Z",
                updatedAt: cursor ? "2026-11-27T01:00:00Z" : "2026-11-28T02:00:00Z",
                state: { id: "s1", name: "Todo", type: "unstarted", position: 1 },
                team: { id: "team-ops", key: "OPS" },
                assignee: null,
                labels: { nodes: [] },
              },
            ],
            pageInfo: {
              hasNextPage: cursor === null,
              endCursor: cursor === null ? "ops-page-2" : null,
            },
          },
        },
      });
    }
    if (body.query.includes("TabsIssueViewer")) {
      return Response.json({ data: { viewer: { id: "viewer-1" } } });
    }
    if (body.query.includes("TabsIssue(")) {
      if (body.variables.key === "OPS-99") {
        return Response.json({
          data: {
            issue: {
              id: "ops-99",
              identifier: "OPS-99",
              title: "Ops detail",
              url: "https://linear.app/first-workspace/issue/OPS-99",
              createdAt: "2026-11-28T02:00:00Z",
              updatedAt: "2026-11-28T02:00:00Z",
              description: "Additional team description",
              state: { id: "s1", name: "Todo", type: "unstarted", position: 1 },
              team: {
                id: "team-ops",
                key: "OPS",
                states: { nodes: [{ id: "s1", name: "Todo", type: "unstarted", position: 1 }] },
              },
              assignee: null,
              labels: { nodes: [] },
              comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
            },
          },
        });
      }
      return Response.json({
        data: { issue: { id: "collision", team: { id: "other-ops", key: "OPS" } } },
      });
    }
    throw new Error(`Unexpected Linear query: ${body.query}`);
  });
  vi.stubGlobal("fetch", multiFetch);
  secrets.set(legacyName, encoder.encode(JSON.stringify({ token: "legacy-key", team: legacyKey })));

  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      const { connect, bindProject, list } = service.connections;
      yield* connect({ tracker: linear, token: Redacted.make(firstToken) });

      const unverifiedExtra = yield* Effect.flip(
        bindProject({
          projectId,
          binding: { tracker: linear, scope: "ENG", additionalScopes: ["NOPE"] },
        }),
      );
      expect(unverifiedExtra.detail).toContain("cannot access");

      yield* bindProject({
        projectId,
        binding: { tracker: linear, scope: "eng", additionalScopes: ["ops", "ENG"] },
      });
      const saved = yield* list;
      expect(saved.bindings[projectId]).toEqual({
        tracker: linear,
        scope: "ENG",
        additionalScopes: ["OPS"],
      });

      const losingExtraTeam = yield* Effect.flip(
        connect({ tracker: linear, token: Redacted.make(missingOpsToken) }),
      );
      expect(losingExtraTeam.detail).toContain("every team");

      expect((yield* service.trackers(projectId)).map(({ scope }) => scope)).toEqual([
        "tabs/example",
        "ENG",
        "OPS",
      ]);
      expect((yield* service.projectScope(projectId)).scope).toBe("ENG");

      const opsOnly = yield* service.list({
        projectId,
        tracker: linear,
        scope: "OPS",
        state: "all",
      });
      expect(opsOnly.entries.map(({ key }) => key)).toEqual(["OPS-1"]);
      expect(opsOnly.nextCursor).toBe("ops-page-2");

      const primary = yield* service.list({ projectId, tracker: linear, state: "all" });
      expect(primary.entries.map(({ key }) => key)).toEqual(["ENG-1"]);
      expect(primary.nextCursor).toBeNull();

      const page2 = yield* service.list({
        projectId,
        tracker: linear,
        state: "all",
        scope: "OPS",
        cursor: opsOnly.nextCursor!,
      });
      expect(page2.entries.map(({ key }) => key)).toEqual(["OPS-2"]);
      expect(page2.nextCursor).toBeNull();

      const allTeams = {
        projectId,
        tracker: linear,
        state: "all",
        allLinearTeams: true,
        limit: 3,
      } as const;
      const aggregate = yield* service.list(allTeams);
      expect(aggregate.entries.map(({ scope, key }) => [scope, key])).toEqual([
        ["OPS", "OPS-1"],
        ["ENG", "ENG-1"],
      ]);
      const aggregateCursor = aggregate.nextCursor!;
      expect(aggregateCursor.length).toBeLessThanOrEqual(MAX_ISSUE_LIST_CURSOR_LENGTH);

      const second = yield* service.list({ ...allTeams, cursor: aggregateCursor });
      expect(second.entries.map(({ scope, key }) => [scope, key])).toEqual([["ENG", "ENG-2"]]);
      expect(second.nextCursor).toBeNull();
      expect(allTeamQueries).toHaveLength(2);
      expect(allTeamQueries[1]?.variables).toMatchObject({ after: "all-page-2" });

      const invalid = yield* Effect.flip(service.list({ ...allTeams, scope: "OPS" }));
      expect(invalid.detail).toContain("omit the team");
      const stale = yield* Effect.flip(
        service.list({ ...allTeams, sort: "created", cursor: aggregateCursor }),
      );
      expect(stale.detail).toContain("Refresh");
      expect(allTeamQueries).toHaveLength(2);
      yield* service.list({ ...allTeams, query: "OPS-1", sort: "created" });
      expect(allTeamQueries[2]?.variables).toMatchObject({
        order: "createdAt",
        filter: {
          or: [
            { title: { containsIgnoreCase: "OPS-1" } },
            { description: { containsIgnoreCase: "OPS-1" } },
            { team: { key: { eq: "OPS" } }, number: { eq: 1 } },
          ],
        },
      });
      oversizedCursor = true;
      const tooLong = yield* Effect.flip(service.list(allTeams));
      expect(tooLong.detail).toContain("cursor that exceeded");
      oversizedCursor = false;

      const resolved = yield* service.resolveUrl(
        "https://linear.app/first-workspace/issue/OPS-99/ops-detail",
        projectId,
      );
      expect(resolved).toEqual({
        projectId,
        tracker: linear,
        host: "linear.app",
        scope: "OPS",
        key: "OPS-99",
      });

      const wrongWorkspace = yield* Effect.flip(
        service.resolveUrl("https://linear.app/other-workspace/issue/OPS-99", projectId),
      );
      expect(wrongWorkspace.detail).toContain("different Linear workspace");

      const unknownTeam = yield* Effect.flip(
        service.resolveUrl("https://linear.app/first-workspace/issue/OTHER-1", projectId),
      );
      expect(unknownTeam.detail).toContain("does not identify an issue");

      const detail = yield* service.detail(resolved);
      expect(detail.title).toBe("Ops detail");

      const collision = yield* Effect.flip(
        service.comment({
          projectId,
          tracker: linear,
          host: "linear.app",
          scope: "OPS",
          key: "OPS-1",
          body: "Should reject wrong team id.",
        }),
      );
      expect(collision.detail).toContain("does not belong");

      yield* bindProject({ projectId, binding: { tracker: linear, scope: "ENG" } });
      expect((yield* list).bindings[projectId]).toEqual({ tracker: linear, scope: "ENG" });
      const removedTeam = yield* Effect.flip(
        service.list({ ...allTeams, cursor: aggregateCursor }),
      );
      expect(removedTeam.detail).toContain("Refresh");

      expect((yield* service.trackers(projectId)).map(({ scope }) => scope)).toEqual([
        "tabs/example",
        "ENG",
      ]);

      yield* bindProject({ projectId, binding: null });
      expect((yield* service.projectScope(projectId)).scope).toBe(legacyKey);
    }).pipe(Effect.provide(env)),
  );
});

it("routes Forgejo remotes, resolves subpath/ported Forgejo URLs, and rejects Forgejo managed accounts", async () => {
  const forgejoProjectId = ProjectId.make("forgejo-project");
  const forgejoApi = vi.fn((input: { path: string; host?: string; repository?: string }) => {
    expect(input.host).toBe("git.acme.test:8443");
    expect(input.repository).toBe("acme/web");
    if (input.path.startsWith("repos/acme/web/issues?")) {
      return Effect.succeed({
        exitCode: 0 as never,
        stdout: JSON.stringify([
          {
            number: 12,
            title: "Subpath issue",
            html_url: "https://git.acme.test:8443/forgejo/acme/web/issues/12",
            user: { login: "alice" },
            state: "open",
            created_at: "2026-11-28T01:00:00Z",
            updated_at: "2026-11-28T01:00:00Z",
          },
        ]),
        stderr: "link: \n",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    }
    if (input.path === "repos/acme/web/issues/12") {
      return Effect.succeed({
        exitCode: 0 as never,
        stdout: JSON.stringify({
          number: 12,
          title: "Subpath issue",
          body: "Body",
          html_url: "https://git.acme.test:8443/forgejo/acme/web/issues/12",
          user: { login: "alice" },
          state: "open",
          created_at: "2026-11-28T01:00:00Z",
          updated_at: "2026-11-28T01:00:00Z",
        }),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    }
    if (input.path === "user") {
      return Effect.succeed({
        exitCode: 0 as never,
        stdout: JSON.stringify({ login: "alice" }),
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
      });
    }
    return Effect.succeed({
      exitCode: 0 as never,
      stdout: "[]",
      stderr: "link: \n",
      stdoutTruncated: false,
      stderrTruncated: false,
    });
  });

  const env = layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === forgejoProjectId
                ? Option.some({
                    id,
                    title: "Forgejo",
                    workspaceRoot: "/forgejo-project",
                    defaultModelSelection: null,
                    scripts: [],
                    createdAt: "2026-11-25T10:00:00Z",
                    updatedAt: "2026-11-25T10:00:00Z",
                    deletedAt: null,
                  })
                : Option.none(),
            ),
        }),
        Layer.mock(SourceControlProviderRegistry)({
          resolveLink: () => undefined,
          resolveHandle: () =>
            Effect.succeed({
              provider: { kind: "forgejo" } as SourceControlProvider["Service"],
              context: {
                provider: {
                  kind: "forgejo",
                  name: "Forgejo",
                  baseUrl: "https://git.acme.test:8443/forgejo",
                },
                remoteName: "origin",
                remoteUrl: "https://git.acme.test:8443/forgejo/acme/web.git",
              },
            }),
        }),
        NodeFileSystem.layer,
        Layer.mock(AzureDevOpsCli)({}),
        Layer.mock(GitHubCli)({}),
        Layer.mock(GitLabCli)({}),
        Layer.mock(ForgejoCli)({ api: forgejoApi }),
        Layer.mock(TanStackSourceApi)({}),
        Layer.mock(ServerSecretStore)({
          get: () => Effect.succeed(Option.none()),
          set: () => Effect.void,
          remove: () => Effect.void,
        }),
        layerMemory,
      ),
    ),
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      expect(yield* service.trackers(forgejoProjectId)).toEqual([
        {
          projectId: forgejoProjectId,
          tracker: "forgejo",
          host: "git.acme.test:8443",
          scope: "acme/web",
        },
      ]);
      const listed = yield* service.list({ projectId: forgejoProjectId, state: "open" });
      expect(listed.entries.map((entry) => entry.key)).toEqual(["12"]);

      const resolved = yield* service.resolveUrl(
        "https://git.acme.test:8443/forgejo/acme/web/issues/12",
        forgejoProjectId,
      );
      expect(resolved).toEqual({
        projectId: forgejoProjectId,
        tracker: "forgejo",
        host: "git.acme.test:8443",
        scope: "acme/web",
        key: "12",
      });

      const wrongHost = yield* Effect.flip(
        service.resolveUrl("https://evil.example/forgejo/acme/web/issues/12", forgejoProjectId),
      );
      expect(wrongHost.detail).toContain("different host");

      const managedConnect = yield* Effect.flip(
        service.connections.connect({ tracker: "forgejo", token: Redacted.make("tok") }),
      );
      expect(managedConnect.reason).toBe("unknown-tracker");
      const managedBind = yield* Effect.flip(
        service.connections.bindProject({
          projectId: forgejoProjectId,
          binding: { tracker: "forgejo", scope: "acme/web" },
        }),
      );
      expect(managedBind.reason).toBe("unknown-tracker");
    }).pipe(Effect.provide(env)),
  );
});

it("resolves Source issues only inside the repository selected by the project", async () => {
  const request = vi.fn(() =>
    Effect.succeed(
      JSON.stringify({
        number: 42,
        kind: "issue",
        title: "Test issue",
        state: "open",
        createdAt: 1_000,
        body: "Test body",
        timeline: [],
        next: null,
      }),
    ),
  );
  const { env } = fixture({
    remoteUrl: "https://source.tanstack.com/@Acme/Example.git",
    request,
  });
  const scope = {
    projectId,
    tracker: "tanstack-source",
    host: "source.tanstack.com",
    scope: "Acme/Example",
  } as const;
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* IssueService;
      expect(yield* service.trackers(projectId)).toContainEqual(scope);
      expect(
        yield* service.resolveUrl("https://source.tanstack.com/@acme/example/issues/42", projectId),
      ).toEqual({ ...scope, key: "42" });
      for (const url of [
        "https://source.tanstack.com/@Acme/Other/issues/42",
        "https://source.tanstack.com/@Acme/Example/pull/42",
        "https://source.tanstack.com:8443/@Acme/Example/issues/42",
        "https://user:secret@source.tanstack.com/@Acme/Example/issues/42",
        "https://source.tanstack.com.evil.test/@Acme/Example/issues/42",
      ]) {
        yield* Effect.flip(service.resolveUrl(url, projectId));
      }
      yield* Effect.flip(service.detail({ ...scope, key: "42", host: "elsewhere.test" }));
      yield* Effect.flip(service.detail({ ...scope, key: "42", scope: "Acme/Other" }));
      yield* Effect.flip(
        service.list({ projectId, tracker: scope.tracker, scope: "Acme/Other", state: "open" }),
      );
      expect(request.mock.calls).toEqual([["/repos/Acme/Example/issues/42"]]);
    }).pipe(Effect.provide(env)),
  );
});
