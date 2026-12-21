import { randomUUID } from "node:crypto";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  AuthTerminalOperateScope,
  ORCHESTRATION_V2_WS_METHODS,
  TerminalInputReviewRpcGroup,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  WsRpcGroup,
} from "@tabs/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/unstable/rpc/RpcTest";

import {
  RPC_REQUIRED_SCOPES,
  requiredScopeForRpcMethod,
  requiredScopeForDeviceList,
} from "./RpcAuthorization.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it("requires orchestration read scope to inspect provider permission limits", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverGetProviderRuntimeModeLimits)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("applies the server update scope to release discovery", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverListStandaloneReleaseTracks)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverUpdateServerWithProgress)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires orchestration read scope for workspace repository discovery", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceListFolders)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceScanFolders)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.filesystemBrowse),
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.workspaceAddTaskFolderRepository)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.vcsCreateWorktree),
    );
  });

  it("requires the same permission for thread worktree cleanup as for workspace cleanup", () => {
    expect(requiredScopeForRpcMethod("workspaceCleanup.threadWorktree")).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("authorizes background policy reporting and observation deliberately", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportClientActivity)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportHostPowerState)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverGetBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("requires orchestration read access for a saved Figma receipt", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.previewGetFigmaCanvasResult)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("requires orchestration operation permission to force stop a thread", () => {
    expect(requiredScopeForRpcMethod(ORCHESTRATION_V2_WS_METHODS.forceStopThread)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires orchestration operation permission to stop an individual subagent", () => {
    expect(requiredScopeForRpcMethod(ORCHESTRATION_V2_WS_METHODS.stopSubagent)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires orchestration operation permission to stop a workflow", () => {
    expect(requiredScopeForRpcMethod(ORCHESTRATION_V2_WS_METHODS.stopWorkflow)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires host operation permission to reclaim database space", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverGetDatabaseStorage)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReclaimDatabaseSpace)).toBe(
      AuthTerminalOperateScope,
    );
  });

  it("keeps webhook delivery logs, which hold request bodies, behind operate scope", () => {
    for (const method of [
      WS_METHODS.scheduledTasksListWebhookDeliveries,
      WS_METHODS.scheduledTasksGetWebhookDelivery,
      WS_METHODS.scheduledTasksRotateWebhookToken,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("allows relay status reads without granting relay installation access", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.cloudGetRelayClientStatus)).toBe(
      AuthRelayReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.cloudInstallRelayClient)).toBe(AuthRelayWriteScope);
  });

  it("requires permission to operate on a thread before uploading feedback", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.providerUploadFeedback)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires write access to import agent session history", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.agentSessionsScan)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.agentSessionsImport)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("separates ACP Registry discovery from provisioning", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverSearchAcpRegistry)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverPrepareAcpRegistryAgent)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverUninstallAcpRegistryManagedBinary)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverAcceptAcpRegistryUrlAuth)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverListAcpRegistrySessions)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverImportAcpRegistrySession)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverLogoutAcpRegistry)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("reads the reviewer menu under the same scope as the pull request it belongs to", () => {
    // The candidate list is a read like the detail beside it, and asking somebody for a review is
    // a write like every other pull request operation.
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestsChecks)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestsReviewerCandidates)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.pullRequestsDetail),
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestsRequestReviewers)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.pullRequestsComment),
    );
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });
});

it.effect(
  "requires settings access for account operations, including saved logins and callbacks",
  () =>
    Effect.gen(function* () {
      const method = WS_METHODS.providerAuthStart;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
        ),
      );
      const instanceId = ProviderInstanceId.make("codex_work");
      const handlers = group.toLayerHandler(method, () =>
        Effect.succeed({
          instanceId,
          phase: "starting" as const,
          flowId: "flow",
          expiresAt: null,
          authorizationUrl: null,
          message: null,
        }),
      );
      const operator = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(AuthStandardClientScopes))),
      );
      const manager = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            handlers,
            RpcAuthorization.layer([...AuthStandardClientScopes, AuthSettingsWriteScope]),
          ),
        ),
      );
      expect(yield* operator[method]({ instanceId }).pipe(Effect.flip)).toMatchObject({
        requiredScope: AuthSettingsWriteScope,
      });
      expect(yield* manager[method]({ instanceId })).toMatchObject({ phase: "starting" });
      for (const tag of [
        WS_METHODS.providerAuthStart,
        WS_METHODS.providerAuthRespond,
        WS_METHODS.providerAuthSubscribe,
        WS_METHODS.providerAuthCancel,
        WS_METHODS.providerAuthComplete,
        WS_METHODS.providerAuthLogout,
        WS_METHODS.providerAuthRemoveMethod,
        WS_METHODS.chatGptHandoffSubscribe,
        WS_METHODS.chatGptReconnectProfile,
        WS_METHODS.chatGptImportProfile,
        WS_METHODS.codexAuthCallbackSubscribe,
        WS_METHODS.providerInstallStart,
        WS_METHODS.providerInstallCancel,
        WS_METHODS.providerInstallSubscribe,
        WS_METHODS.providerInstallRemove,
      ]) {
        expect(RpcAuthorization.requiresProviderManagement(tag, {}), tag).toBe(true);
      }
      expect(
        RpcAuthorization.requiresProviderManagement(WS_METHODS.serverRefreshProviders, {}),
      ).toBe(false);
      expect(
        RpcAuthorization.requiresProviderManagement(WS_METHODS.serverRefreshProviders, {
          checkForUpdates: true,
        }),
      ).toBe(true);
      expect(
        RpcAuthorization.requiresProviderManagement(WS_METHODS.serverRefreshProviders, {
          checkForUpdates: false,
        }),
      ).toBe(false);
    }).pipe(Effect.scoped),
);

it.effect(
  "reserves account setup for settings editors while leaving operator preferences available",
  () =>
    Effect.gen(function* () {
      const method = WS_METHODS.serverUpdateSettings;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof method> => tag !== method,
        ),
      );
      let handled = 0;
      const handlers = group.toLayerHandler(method, () =>
        Effect.sync(() => {
          handled++;
          return DEFAULT_SERVER_SETTINGS;
        }),
      );
      const operator = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(AuthStandardClientScopes))),
      );
      const scopes = [...AuthStandardClientScopes, AuthSettingsWriteScope] as const;
      const manager = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
      );
      expect(RpcAuthorization.canManageProviders(scopes)).toBe(true);
      expect(RpcAuthorization.canManageProviders(AuthStandardClientScopes)).toBe(false);
      expect(RpcAuthorization.canManageProviders([AuthSettingsWriteScope])).toBe(false);
      const providerInstanceMutation = {
        operation: "remove" as const,
        instanceId: ProviderInstanceId.make("codex_work"),
      };
      for (const update of [
        { patch: {}, providerInstanceMutation },
        { patch: { providerInstances: {} } },
        { patch: { autoUpdateProviders: true } },
        { patch: { autoUpdateProviders: false } },
        { patch: { enableProviderUpdateChecks: true } },
        { patch: { usagePriceOverrides: { cedar: null } } },
        { patch: { usageLimitSources: { orchard: null } } },
        {
          patch: {
            usageLimitSources: {
              orchard: {
                kind: "http",
                enabled: true,
                url: "https://team.test/quota",
                managementKey: "",
              },
            },
          },
        },
        { patch: { usageModelAliases: { beta: "cedar" } } },
        { patch: { providers: { codex: { binaryPath: "/custom" } } } },
        { patch: { continueThreadsAfterServerUpdate: false }, providerInstanceMutation },
      ]) {
        expect(yield* operator[method](update).pipe(Effect.flip)).toMatchObject({
          requiredScope: AuthSettingsWriteScope,
        });
        yield* manager[method](update);
      }
      yield* operator[method]({
        patch: {
          setModelFavorites: [
            { provider: ProviderInstanceId.make("codex"), model: "example", favorite: true },
          ],
        },
      });
      expect(handled).toBe(12);
    }).pipe(Effect.scoped),
);

it("requires operate permission for host retry while preserving read-only listing", () => {
  expect(requiredScopeForDeviceList({})).toBe(AuthOrchestrationReadScope);
  expect(requiredScopeForDeviceList({ retryHostId: "remote-host" })).toBe(
    AuthOrchestrationOperateScope,
  );
});

it("requires operate permission for tool updates even alongside a read-only check", () => {
  expect(requiredScopeForDeviceList({ updateTool: "agent", inspectOnly: true })).toBe(
    AuthOrchestrationOperateScope,
  );
  expect(requiredScopeForDeviceList({ updateTool: "hub" })).toBe(AuthOrchestrationOperateScope);
});

describe("RPC scope middleware", () => {
  const tested = [
    WS_METHODS.serverProbe,
    WS_METHODS.serverRetryResourceTelemetry,
    WS_METHODS.serverPrepareTriage,
  ] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect("checks each RPC's declared scope before its handler runs", () =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () => Effect.succeed({})),
            group.toLayerHandler(WS_METHODS.serverRetryResourceTelemetry, () =>
              Effect.sync(() => handled.push("retry")).pipe(Effect.andThen(Effect.never)),
            ),
            group.toLayerHandler(WS_METHODS.serverPrepareTriage, () =>
              Effect.sync(() => {
                handled.push("triage");
                return { prompt: "prepared" };
              }),
            ),
            RpcAuthorization.layer([AuthOrchestrationReadScope]),
          ),
        ),
      );

      expect(yield* client[WS_METHODS.serverProbe]({})).toEqual({});
      expect(
        yield* client[WS_METHODS.serverRetryResourceTelemetry]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthOrchestrationOperateScope,
      });
      expect(yield* client[WS_METHODS.serverPrepareTriage]({}).pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthOrchestrationOperateScope,
      });
      expect(handled).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

it.effect("gates thread search, context, titles, and worktree threads on read access", () => {
  const { searchThread, getThreadFindContext, getThreadTitles, getWorktreeThreadIds } =
    ORCHESTRATION_V2_WS_METHODS;
  const tested = [
    searchThread,
    getThreadFindContext,
    getThreadTitles,
    getWorktreeThreadIds,
  ] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );
  const threadId = ThreadId.make("thread:find");
  const query = { threadId, query: "needle" };
  const worktree = { worktreePath: "/worktrees/task" };
  const anchor = { threadId, sourceThreadId: threadId, sourceItemId: TurnItemId.make("item:old") };
  let reads = 0;
  const handlers = Layer.mergeAll(
    group.toLayerHandler(searchThread, () =>
      Effect.sync(() => {
        reads += 1;
        return { matches: [], truncated: false };
      }),
    ),
    group.toLayerHandler(getThreadFindContext, () =>
      Effect.sync(() => {
        reads += 1;
        return { items: [] };
      }),
    ),
    group.toLayerHandler(getThreadTitles, () =>
      Effect.sync(() => {
        reads += 1;
        return { [threadId]: "Conversation" };
      }),
    ),
    group.toLayerHandler(getWorktreeThreadIds, () =>
      Effect.sync(() => {
        reads += 1;
        return { threadIds: [threadId] };
      }),
    ),
  );

  return Effect.gen(function* () {
    const denied = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.mergeAll(handlers, RpcAuthorization.layer([AuthRelayReadScope]))),
    );
    for (const result of [
      yield* denied[searchThread](query).pipe(Effect.flip),
      yield* denied[getThreadFindContext](anchor).pipe(Effect.flip),
      yield* denied[getThreadTitles]({ threadIds: [threadId] }).pipe(Effect.flip),
      yield* denied[getWorktreeThreadIds](worktree).pipe(Effect.flip),
    ]) {
      expect(result).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthOrchestrationReadScope,
      });
    }
    expect(reads).toBe(0);

    const allowed = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope])),
      ),
    );
    expect(yield* allowed[searchThread](query)).toEqual({ matches: [], truncated: false });
    expect(yield* allowed[getThreadFindContext](anchor)).toEqual({ items: [] });
    expect(yield* allowed[getThreadTitles]({ threadIds: [threadId] })).toEqual({
      [threadId]: "Conversation",
    });
    expect(yield* allowed[getWorktreeThreadIds](worktree)).toEqual({ threadIds: [threadId] });
    expect(reads).toBe(4);
  }).pipe(Effect.scoped);
});

it.effect("denies restored Git writes to read-only clients before executing them", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, "git.stageFiles"> =>
        tag !== "git.stageFiles",
    ),
  );
  return Effect.gen(function* () {
    let ran = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler("git.stageFiles", () =>
            Effect.sync(() => {
              ran = true;
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    const error = yield* client["git.stageFiles"]({ cwd: "/fixture", paths: ["file.txt"] }).pipe(
      Effect.flip,
    );
    expect(error).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredScope: AuthOrchestrationOperateScope,
    });
    expect(ran).toBe(false);
  }).pipe(Effect.scoped);
});

it.effect("requires terminal operate scope for every agent input review action", () => {
  const method = WS_METHODS.terminalAgentInputReview;
  const group = TerminalInputReviewRpcGroup;
  return Effect.gen(function* () {
    const actions: string[] = [];
    const handlers = group.toLayerHandler(method, (input) =>
      Effect.sync(() => {
        actions.push(input.action);
        return {
          requestId: input.requestId,
          terminalId: "term-1",
          instanceId: randomUUID(),
          cwd: "/fixture",
          status: "pending",
          text: "hello",
          pressEnter: false,
        };
      }),
    );
    const readOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    const operate = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthTerminalOperateScope]))),
    );
    const request = { threadId: "thread-1", requestId: randomUUID() };
    for (const action of ["review", "approve", "decline"] as const) {
      const error = yield* readOnly[method]({ ...request, action }).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredScope: AuthTerminalOperateScope,
      });
    }
    expect(actions).toEqual([]);
    expect(yield* operate[method]({ ...request, action: "review" })).toMatchObject({
      text: "hello",
    });
    expect(actions).toEqual(["review"]);
  }).pipe(Effect.scoped);
});
