import { createHash } from "node:crypto";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  IssueTrackerConnectInput,
  IssueTrackerConnectionList,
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
import { GitHubCli } from "../sourceControl/GitHubCli.ts";
import { GitLabCli } from "../sourceControl/GitLabCli.ts";
import type { SourceControlProvider } from "../sourceControl/SourceControlProvider.ts";
import { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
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

function fixture() {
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
              context: {
                provider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
                remoteName: "origin",
                remoteUrl: "git@github.com:tabs/example.git",
              },
            }),
        }),
        Layer.mock(GitHubCli)({}),
        Layer.mock(GitLabCli)({}),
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
