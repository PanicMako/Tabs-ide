import {
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  ServerConfig,
  EnvironmentId,
  type OrchestrationReadModel,
  type OrchestrationV2AppThreadLineage,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2TurnItemJson,
  type RunId,
} from "@tabs/contracts";
import { Schema } from "effect";
import { createModelCapabilities } from "@tabs/shared/model";
import { makeTestServerProvider } from "./serverProviderFixture";

export const BROWSER_ENVIRONMENT_ID = EnvironmentId.makeUnsafe("browser-test-environment");

export function browserTestProviders(checkedAt: string) {
  return ["codex", "claudeAgent"].map((instanceId) => {
    const codex = instanceId === "codex";
    return makeTestServerProvider({
      instanceId,
      checkedAt,
      models: (codex
        ? ["gpt-5", "gpt-5-codex", "gpt-5.3-codex", "gpt-5.4"]
        : ["claude-opus-4-6", "claude-sonnet-4-6"]
      ).map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: codex ? "reasoningEffort" : "effort",
              label: "Effort",
              type: "select",
              options: (codex
                ? ["low", "medium", "high", "xhigh"]
                : ["low", "medium", "high", "max"]
              ).map((id) => ({ id, label: id, isDefault: id === "high" })),
            },
            { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false },
          ],
        }),
      })),
    });
  });
}

export function withBrowserEnvironment(config: ServerConfig) {
  return Schema.encodeSync(ServerConfig)({
    ...config,
    environment: {
      environmentId: BROWSER_ENVIRONMENT_ID,
      label: "Browser test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "2.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: {
        freshContext: true,
        ...(config.environment?.capabilities ?? { repositoryIdentity: false }),
      },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "test-session",
    },
    observability: {
      logsDirectoryPath: "/tmp/browser-test-logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
  });
}

function threadShell(
  thread: OrchestrationReadModel["threads"][number] & {
    activeRunId?: RunId;
    lineage?: OrchestrationV2AppThreadLineage;
  },
) {
  return {
    ...thread,
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: thread.modelSelection.instanceId,
    lineage: thread.lineage ?? {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: thread.id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: thread.activeRunId ?? null,
    activeRunId: thread.activeRunId ?? null,
    status: thread.session?.status === "running" ? "running" : "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    visibleItemCount: thread.messages.length,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
  };
}

function shellSnapshot(snapshot: OrchestrationReadModel) {
  return {
    schemaVersion: 2,
    snapshotSequence: snapshot.snapshotSequence,
    projects: snapshot.projects,
    threads: snapshot.threads.map(threadShell),
    archivedThreads: [],
  };
}

type FixturePendingRequests = {
  activeProviderThreadId?: string;
  runtimeRequests: readonly (typeof OrchestrationV2RuntimeRequestJson.Encoded)[];
  turnItems: readonly (typeof OrchestrationV2TurnItemJson.Encoded)[];
};
type BrowserFixture = {
  snapshot: OrchestrationReadModel;
  serverConfig: ServerConfig;
  pendingRequests?: { threadId: string; records: FixturePendingRequests };
};

function projection({ snapshot, pendingRequests }: BrowserFixture, threadId: unknown) {
  const thread = snapshot.threads.find((thread) => thread.id === threadId);
  if (!thread) throw new Error(`Unknown fixture thread: ${String(threadId)}`);
  const shell = threadShell(thread);
  const userMessage = thread.messages.findLast((message) => message.role === "user");
  const pending = pendingRequests?.threadId === threadId ? pendingRequests?.records : undefined;
  return {
    thread: { ...shell, activeProviderThreadId: pending?.activeProviderThreadId ?? null },
    runs:
      shell.activeRunId && userMessage
        ? [
            {
              id: shell.activeRunId,
              threadId: shell.id,
              ordinal: 1,
              providerInstanceId: shell.providerInstanceId,
              modelSelection: shell.modelSelection,
              providerThreadId: null,
              userMessageId: userMessage.id,
              rootNodeId: null,
              activeAttemptId: null,
              status: "running",
              requestedAt: userMessage.createdAt,
              startedAt: userMessage.createdAt,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ]
        : [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: pending?.runtimeRequests ?? [],
    plans: thread.proposedPlans.map((plan) => ({
      ...plan,
      kind: "proposed_plan",
      markdown: plan.planMarkdown,
    })),
    turnItems: pending?.turnItems ?? [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems:
      pending?.turnItems.map((item, position) => ({
        position,
        visibility: "local",
        sourceThreadId: item.threadId,
        sourceItemId: item.id,
        item,
      })) ?? [],
    messages: thread.messages.map((message) => ({
      ...message,
      threadId: thread.id,
      runId: null,
      nodeId: null,
      createdBy: message.role === "user" ? "user" : "agent",
      creationSource: "web",
      attachments: message.attachments ?? [],
    })),
    updatedAt: thread.updatedAt,
  };
}

export interface BrowserRpcClient {
  send: (data: string) => void;
  addEventListener: (type: "message", listener: (event: { data: unknown }) => void) => void;
}

/** Real RPC envelopes around existing content fixtures, including stream subscriptions. */
export function attachBrowserRpcFixture(
  client: BrowserRpcClient,
  fixture: () => BrowserFixture,
  resolve: (body: { _tag: string; [key: string]: unknown }) => unknown,
  onRequest?: (body: { _tag: string; [key: string]: unknown }) => void,
) {
  let configSubscription: string | undefined;
  const threadSubscriptions = new Map<string, string>();
  const chunk = (id: string, value: unknown) =>
    client.send(JSON.stringify({ _tag: "Chunk", requestId: id, values: [value] }));
  client.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    const request = JSON.parse(event.data);
    if (request._tag !== "Request") return;
    const body = { ...request.payload, _tag: request.tag };
    onRequest?.(body);
    const current = fixture();
    if (request.tag === WS_METHODS.subscribeServerConfig) {
      configSubscription = request.id;
      chunk(request.id, {
        version: 1,
        type: "snapshot",
        config: withBrowserEnvironment(current.serverConfig),
      });
      return;
    }
    if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
      chunk(request.id, { kind: "snapshot", snapshot: shellSnapshot(current.snapshot) });
      return;
    }
    if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
      threadSubscriptions.set(String(body.threadId), request.id);
      if (!current.snapshot.threads.some((thread) => thread.id === body.threadId)) return;
      chunk(request.id, {
        kind: "snapshot",
        snapshotSequence: current.snapshot.snapshotSequence,
        projection: projection(current, body.threadId),
      });
      return;
    }
    if (request.tag === WS_METHODS.scheduledTasksSubscribe) {
      chunk(request.id, { tasks: [] });
      return;
    }
    if (request.tag.startsWith("subscribe") || request.tag.includes(".subscribe")) return;
    const value =
      request.tag === WS_METHODS.serverGetConfig
        ? withBrowserEnvironment(current.serverConfig)
        : request.tag === ORCHESTRATION_V2_WS_METHODS.getThreadProjection
          ? projection(current, body.threadId)
          : request.tag === WS_METHODS.serverRefreshProviders
            ? { providers: current.serverConfig.providers }
            : request.tag === WS_METHODS.scheduledTasksList
              ? { tasks: [] }
              : resolve(body);
    client.send(
      JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value } }),
    );
  });
  return {
    streamLatestMessage(threadId: string, source: BrowserFixture, sequence: number) {
      const id = threadSubscriptions.get(threadId);
      if (!id) throw new Error(`Thread stream is not subscribed: ${threadId}`);
      const message = projection(source, threadId).messages.at(-1);
      if (!message) throw new Error(`Thread has no message to stream: ${threadId}`);
      chunk(id, {
        kind: "event",
        sequence,
        event: {
          id: `fixture-message-update-${sequence}`,
          type: "message.updated",
          threadId,
          occurredAt: message.updatedAt,
          payload: message,
        },
      });
    },
    updateThread(threadId: string) {
      const id = threadSubscriptions.get(threadId);
      if (!id) throw new Error(`Thread stream is not subscribed: ${threadId}`);
      const current = fixture();
      chunk(id, {
        kind: "snapshot",
        snapshotSequence: current.snapshot.snapshotSequence,
        projection: projection(current, threadId),
      });
    },
    keybindingsUpdated(issues: ReadonlyArray<unknown>) {
      if (!configSubscription) throw new Error("Config stream is not subscribed.");
      chunk(configSubscription, {
        version: 1,
        type: "keybindingsUpdated",
        payload: { keybindings: fixture().serverConfig.keybindings, issues },
      });
    },
  };
}
