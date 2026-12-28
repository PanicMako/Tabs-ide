import { legacySocketTarget } from "./connection/legacySocket";
import {
  getCustomerProfiles,
  includeCreatedLocalProject,
  PERSONAL_PROFILE_ID,
} from "./connection/customerProfiles";
import type {
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlSignInFlowInput,
  SourceControlSignInInput,
  SourceControlStarredInput,
} from "@tabs/contracts";
import {
  VcsBranchStatus,
  VcsCreateRefResult,
  VcsSwitchRefResult,
  type VcsCreateRefInput,
  type VcsSwitchRefInput,
  VcsListRefsResult,
  VcsStatusResult,
  type VcsListRefsInput,
  type VcsStatusInput,
} from "@tabs/contracts";
import { mergeProviderWorkspaceSnapshots } from "@tabs/shared/providerWorkspaceSnapshots";
import {
  hasOmittedBodies,
  stripBodySourceSequence,
  turnItemBodySourceKey,
  restoreSnapshotBodies,
  restoreSubagentBodies,
  restoreTurnItemBodies,
} from "@tabs/shared/orchestrationV2DedupedBodies";
import {
  GitActionProgressEvent,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  type GitRunStackedActionResult,
  type ReviewProgressEvent,
  ORCHESTRATION_WS_CHANNELS,
  ORCHESTRATION_WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2PromptSuggestionUpdate,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2SearchThreadProgress,
  type OrchestrationV2ThreadFindMatch,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2ThreadProjection,
  type CheckpointId,
  type MessageId,
  type NodeId,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2Subagent,
  type ContextMenuItem,
  type NativeApi,
  DatabaseStorageStatus,
  StorageCleanupReport,
  type ServerConfig,
  type ServerSettings,
  ProviderInstanceEnvironmentVariable,
  ProviderInstanceConfigMap,
  ProviderInstanceMutation,
  type AssetCreateUrlResult,
  DeviceServiceState as DeviceServiceStateSchema,
  DiscoveredLocalServerList,
  ThreadHandoffLiveSnapshot,
  PreviewAutomationStreamEvent,
  PreviewEvent,
  ProjectCloneListEvent,
  ServerConfigStreamEvent,
  ServerConfigUpdatedPayload,
  ServerProviderUpdatedPayload,
  WS_CHANNELS,
  WS_METHODS,
  ServerSelfUpdateProgressEvent,
  StandaloneServerReleaseTracks,
  type ServerSelfUpdateResult,
  type WsWelcomePayload,
  type TerminalEvent,
  TerminalEvent as TerminalEventSchema,
  TerminalMetadataStreamEvent,
  TerminalAttachStreamEvent as TerminalAttachStreamEventSchema,
  type TerminalAttachStreamEvent,
  ResourceTelemetrySnapshot,
  type OrchestrationReadModel,
  ScheduledTaskListResult,
  TeammatesSnapshot,
  RelayNotebookSnapshot,
  WorkflowRunsUpdate,
} from "@tabs/contracts";
import { providerUsageSnapshots } from "./providerUsageSnapshots";
import * as Schema from "effect/Schema";

import { showContextMenuFallback } from "./contextMenuFallback";
import {
  decodeT3ServerConfig,
  decodeT3ServerConfigStreamEvent,
} from "./connection/sshEnvironmentCompatibility";
import { WsTransport } from "./wsTransport";
import { createProviderSetupConnection } from "./connection/providerSetup";
import { showCustomConfirm } from "./lib/customConfirm";

// Unary requests use raw JSON. Stream events already go through the RPC
// schema. Decode only the transformed environment rows so unknown settings
// from a newer server still round-trip.
const decodeEnvironmentRow = Schema.decodeUnknownSync(ProviderInstanceEnvironmentVariable);
function decodeProviderReferences(settings: ServerSettings) {
  if (!settings?.providerInstances) return settings;
  const instances = Object.entries(settings.providerInstances);
  if (!instances.some(([, account]) => account.environment?.some((row) => "secret" in row)))
    return settings;
  return {
    ...settings,
    providerInstances: Object.fromEntries(
      instances.map(([id, account]) => [
        id,
        !account.environment
          ? account
          : {
              ...account,
              environment: account.environment.map((row) =>
                "secret" in row ? decodeEnvironmentRow(row) : row,
              ),
            },
      ]),
    ) as ServerSettings["providerInstances"],
  };
}
const encodeAccountMutation = Schema.encodeSync(ProviderInstanceMutation);
const encodeProviderInstances = Schema.encodeSync(ProviderInstanceConfigMap);

const decodeShellStreamItem = Schema.decodeUnknownSync(OrchestrationV2ShellStreamItem);
const decodeFindProgress = Schema.decodeUnknownSync(OrchestrationV2SearchThreadProgress);
const decodeThreadStreamItem = Schema.decodeUnknownSync(OrchestrationV2ThreadStreamItem);

/** About half a minute of backoff before a terminal stream gives up. */
const MAX_TERMINAL_ATTACH_RETRIES = 20;

export function normalizeOrchestrationCommand(command: any): any {
  if (!command || typeof command !== "object") return command;
  if (command.type === "project.meta.update") {
    return {
      ...command,
      type: "project.update",
    };
  }
  if (command.type === "thread.create") {
    return {
      ...command,
      interactionMode:
        command.interactionMode === "chat" || !command.interactionMode
          ? "default"
          : command.interactionMode,
    };
  }
  if (command.type === "thread.turn.start") {
    const text = command.input?.text ?? command.text ?? "";
    const attachments = command.input?.attachments ?? command.attachments ?? [];
    return {
      type: "message.dispatch",
      commandId:
        command.commandId ??
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `cmd-${Date.now()}`),
      threadId: command.threadId,
      messageId:
        command.messageId ??
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `msg-${Date.now()}`),
      text,
      attachments,
      dispatchMode: { type: "start_immediately" },
      ...(command.context ? { context: command.context } : {}),
      ...(command.modelSelection ? { modelSelection: command.modelSelection } : {}),
      ...(command.sourcePlanRef ? { sourcePlanRef: command.sourcePlanRef } : {}),
    };
  }
  if (command.type === "thread.approval.respond") {
    return {
      type: "runtime-request.respond",
      commandId:
        command.commandId ??
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `cmd-${Date.now()}`),
      threadId: command.threadId,
      requestId: command.requestId ?? command.approvalId,
      decision: command.decision,
    };
  }
  if (command.type === "thread.user-input.respond") {
    return {
      type: "runtime-request.respond",
      commandId:
        command.commandId ??
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `cmd-${Date.now()}`),
      threadId: command.threadId,
      requestId: command.requestId,
      answers: command.answers,
      ...(command.attachmentsByQuestionId
        ? { attachmentsByQuestionId: command.attachmentsByQuestionId }
        : {}),
    };
  }
  if (command.type === "thread.meta.update") {
    const cmdId =
      command.commandId ??
      (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `cmd-${Date.now()}`);
    if (command.modelSelection && !command.title && !command.branch && !command.worktreePath) {
      return {
        type: "thread.model-selection.set",
        commandId: cmdId,
        threadId: command.threadId,
        modelSelection: command.modelSelection,
      };
    }
    return {
      type: "thread.metadata.update",
      commandId: cmdId,
      threadId: command.threadId,
      ...(command.title !== undefined ? { title: command.title } : {}),
      ...(command.branch !== undefined ? { branch: command.branch } : {}),
      ...(command.worktreePath !== undefined ? { worktreePath: command.worktreePath } : {}),
    };
  }
  return command;
}

let instance: { api: NativeApi; transport: WsTransport } | null = null;
const welcomeListeners = new Set<(payload: WsWelcomePayload) => void>();
let latestV2Config: ServerConfigUpdatedPayload | null = null;
let latestV2Providers: ServerProviderUpdatedPayload | null = null;
const serverConfigUpdatedListeners = new Set<(payload: ServerConfigUpdatedPayload) => void>();
const providersUpdatedListeners = new Set<(payload: ServerProviderUpdatedPayload) => void>();
const gitActionProgressListeners = new Set<(payload: GitActionProgressEvent) => void>();
const reviewProgressListeners = new Set<(payload: ReviewProgressEvent) => void>();
const usageUpdatedListeners = new Set<(payload: any) => void>();

/**
 * Subscribe to the server welcome message. If a welcome was already received
 * before this call, the listener fires synchronously with the cached payload.
 * This avoids the race between WebSocket connect and React effect registration.
 */
export function onServerWelcome(listener: (payload: WsWelcomePayload) => void): () => void {
  welcomeListeners.add(listener);

  const latestWelcome = instance?.transport.getLatestPush(WS_CHANNELS.serverWelcome)?.data ?? null;
  if (latestWelcome) {
    try {
      listener(latestWelcome);
    } catch {
      // Swallow listener errors
    }
  }

  return () => {
    welcomeListeners.delete(listener);
  };
}

/**
 * Subscribe to server config update events. Replays the latest update for
 * late subscribers to avoid missing config validation feedback.
 */
export function onServerConfigUpdated(
  listener: (payload: ServerConfigUpdatedPayload) => void,
): () => void {
  serverConfigUpdatedListeners.add(listener);

  const latestConfig =
    latestV2Config ??
    instance?.transport.getLatestPush(WS_CHANNELS.serverConfigUpdated)?.data ??
    null;
  if (latestConfig) {
    try {
      listener(latestConfig);
    } catch {
      // Swallow listener errors
    }
  }

  return () => {
    serverConfigUpdatedListeners.delete(listener);
  };
}

export function onServerProvidersUpdated(
  listener: (payload: ServerProviderUpdatedPayload) => void,
): () => void {
  providersUpdatedListeners.add(listener);

  const latestProviders =
    latestV2Providers ??
    instance?.transport.getLatestPush(WS_CHANNELS.serverProvidersUpdated)?.data ??
    null;
  if (latestProviders) {
    try {
      listener(latestProviders);
    } catch {
      // Swallow listener errors
    }
  }

  return () => {
    providersUpdatedListeners.delete(listener);
  };
}

const apiProviderUpdates = new WeakMap<
  NativeApi,
  {
    listeners: Set<(payload: ServerProviderUpdatedPayload) => void>;
    latest: () => ServerProviderUpdatedPayload | null;
  }
>();

export function onApiServerProvidersUpdated(
  api: NativeApi,
  listener: (payload: ServerProviderUpdatedPayload) => void,
): () => void {
  const updates = apiProviderUpdates.get(api);
  if (!updates) return () => {};
  updates.listeners.add(listener);
  const latest = updates.latest();
  if (latest) listener(latest);
  return () => updates.listeners.delete(listener);
}

export function onUsageUpdated(listener: (payload: any) => void): () => void {
  usageUpdatedListeners.add(listener);
  return () => {
    usageUpdatedListeners.delete(listener);
  };
}

export function getWsTransport(): WsTransport | null {
  return instance?.transport ?? null;
}

export function createWsNativeApi(options?: {
  readonly transport?: WsTransport;
  readonly singleton?: boolean;
  readonly onUsageProvidersUpdated?: (
    providers: ServerConfig["providers"],
    environmentId: string,
  ) => void;
  readonly onUsageSourcesUpdated?: (
    sources: NonNullable<ServerConfig["usageLimitSources"]>,
    environmentId: string,
  ) => void;
  readonly onServerSettingsUpdated?: (
    settings: NonNullable<ServerConfigUpdatedPayload["settings"]>,
    environmentId?: string,
  ) => void;
}): NativeApi {
  const singleton = options?.singleton !== false;
  if (singleton && instance) return instance.api;

  const transport =
    options?.transport ??
    new WsTransport({
      clientCapabilities: [HTTP_USAGE_LIMIT_SOURCES_CAPABILITY],
    });
  const stockT3 = transport.environmentKind === "t3";
  function trackNewProject<T>(projectId: string, request: Promise<T>): Promise<T> {
    if (transport.environmentId !== undefined || legacySocketTarget()) return request;
    const { activeId } = getCustomerProfiles();
    if (activeId === PERSONAL_PROFILE_ID) return request;
    return request.then((response) => {
      includeCreatedLocalProject(activeId, projectId);
      return response;
    });
  }

  let verifiedTransferConnection: {
    environmentId: string;
    generation: number;
  } | null = null;
  const transferRequestOptions = (environmentId: string) => {
    if (verifiedTransferConnection?.environmentId !== environmentId) {
      throw new Error("Verify the environment before transferring the project.");
    }
    return { connectionGeneration: verifiedTransferConnection.generation };
  };
  let verifiedStandaloneServer: { environmentId: string; generation: number } | null = null;
  const standaloneRequestOptions = (environmentId: string) => {
    if (verifiedStandaloneServer?.environmentId !== environmentId) {
      throw new Error("Verify the standalone server connection and try again.");
    }
    return { connectionGeneration: verifiedStandaloneServer.generation };
  };
  let terminalObservationSupported: boolean | undefined;
  let threadFindStreamingSupported = false;
  const subscribeTerminalStream = (
    method: typeof WS_METHODS.terminalAttach | typeof WS_METHODS.terminalObserve,
    input: object,
    callback: (event: TerminalAttachStreamEvent) => void,
    onError?: (error: Error) => void,
  ) => {
    // The terminal can be opened moments after this view first subscribes.
    let stop: (() => void) | null = null;
    let closed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const decode = Schema.decodeUnknownSync(TerminalAttachStreamEventSchema);
    const connect = () => {
      const useLegacyAttach =
        method === WS_METHODS.terminalObserve && terminalObservationSupported === false;
      stop = transport.subscribeRpc(
        useLegacyAttach ? WS_METHODS.terminalAttach : method,
        () => (useLegacyAttach ? { ...input, restartIfNotRunning: false } : input),
        decode,
        (event) => {
          attempt = 0;
          callback(event);
        },
        (error) => {
          stop?.();
          stop = null;
          if (closed) return;
          if (attempt >= MAX_TERMINAL_ATTACH_RETRIES) {
            onError?.(error);
            return;
          }
          retry = setTimeout(connect, Math.min(2_000, 150 * 2 ** attempt++));
        },
      );
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      stop?.();
    };
  };

  const subscribePreviewStream = <T>(
    method: string,
    input: () => unknown,
    decode: (value: unknown) => T,
    callback: (value: T) => void,
    options?: { onResubscribe?: () => void },
  ) => {
    const stop = transport.subscribeRpc(method, input, decode, callback, () => undefined);
    if (!options?.onResubscribe) return stop;
    let connected = false;
    const stopOpen = transport.onOpen(() => {
      if (connected) options.onResubscribe?.();
      connected = true;
    });
    return () => {
      stop();
      stopOpen();
    };
  };
  const activeWelcomeListeners = singleton
    ? welcomeListeners
    : new Set<(payload: WsWelcomePayload) => void>();
  const activeServerConfigUpdatedListeners = singleton
    ? serverConfigUpdatedListeners
    : new Set<(payload: ServerConfigUpdatedPayload) => void>();
  const activeProvidersUpdatedListeners = singleton
    ? providersUpdatedListeners
    : new Set<(payload: ServerProviderUpdatedPayload) => void>();
  const activeGitActionProgressListeners = singleton
    ? gitActionProgressListeners
    : new Set<(payload: GitActionProgressEvent) => void>();
  const activeReviewProgressListeners = singleton
    ? reviewProgressListeners
    : new Set<(payload: ReviewProgressEvent) => void>();
  const activeUsageUpdatedListeners = singleton
    ? usageUpdatedListeners
    : new Set<(payload: any) => void>();

  if (singleton) {
    window.desktopBridge?.onSystemResume?.(() => {
      transport.reconnectAfterSystemResume();
    });
  }

  let branchStatusSupported: boolean | undefined;
  let branchCapabilityRequest: Promise<boolean> | undefined;
  const supportsBranchStatus = () => {
    if (branchStatusSupported !== undefined) return Promise.resolve(branchStatusSupported);
    return (branchCapabilityRequest ??= api.server
      .getConfig()
      .then((config) => config.environment.capabilities.vcsBranchStatus === true)
      .finally(() => {
        branchCapabilityRequest = undefined;
      }));
  };

  const linkedThreadRefreshListeners = new Set<() => void>();
  let linkedThreadRefreshesSupported: boolean | undefined;
  let stopLinkedThreadRefreshes: (() => void) | undefined;
  const emitLinkedThreadRefresh = () => {
    for (const callback of linkedThreadRefreshListeners) callback();
  };
  const startLinkedThreadRefreshes = () => {
    if (stopLinkedThreadRefreshes || linkedThreadRefreshListeners.size === 0) return;
    if (linkedThreadRefreshesSupported === undefined) return;
    if (linkedThreadRefreshesSupported) {
      stopLinkedThreadRefreshes = transport.subscribeRpc(
        WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
        () => ({}),
        Schema.decodeUnknownSync(Schema.Number),
        emitLinkedThreadRefresh,
        (error) => console.error("Linked thread refresh stream failed", error),
      );
    } else {
      const timer = window.setInterval(emitLinkedThreadRefresh, 10_000);
      stopLinkedThreadRefreshes = () => window.clearInterval(timer);
    }
  };
  const configureLinkedThreadRefreshes = (config: ServerConfig) => {
    branchStatusSupported = config.environment.capabilities.vcsBranchStatus === true;
    const supported = config.environment.capabilities.linkedThreadRefreshes === true;
    if (linkedThreadRefreshesSupported === supported) return;
    linkedThreadRefreshesSupported = supported;
    stopLinkedThreadRefreshes?.();
    stopLinkedThreadRefreshes = undefined;
    startLinkedThreadRefreshes();
  };

  let streamConfig: ServerConfigUpdatedPayload | null = null;
  let streamConfigEnvironmentId: string | undefined;
  let workspaceProviders = singleton ? (latestV2Providers?.providers ?? []) : [];
  transport.subscribeRpc<ServerConfigStreamEvent>(
    WS_METHODS.subscribeServerConfig,
    () => (stockT3 ? {} : { workspaceSnapshotsOnDemand: true, usageLimitSources: true }),
    stockT3 ? decodeT3ServerConfigStreamEvent : Schema.decodeUnknownSync(ServerConfigStreamEvent),
    (event) => {
      if (event.type === "snapshot") {
        streamConfigEnvironmentId = event.config.environment.environmentId;
        terminalObservationSupported =
          event.config.environment.capabilities.terminalObservation === true;
        threadFindStreamingSupported =
          event.config.environment.capabilities.threadFindStreaming === true;
        configureLinkedThreadRefreshes(event.config);
        streamConfig = {
          issues: event.config.issues,
          providers: (workspaceProviders = mergeProviderWorkspaceSnapshots(
            workspaceProviders,
            event.config,
          )),
          settings: event.config.settings,
          environmentThemes: event.config.environmentThemes,
          usageLimitSources: event.config.usageLimitSources,
        };
      } else if (streamConfig) {
        if (event.type === "providerStatuses")
          streamConfig = {
            ...streamConfig,
            providers: (workspaceProviders = mergeProviderWorkspaceSnapshots(
              workspaceProviders,
              event.payload,
            )),
          };
        else if (event.type === "settingsUpdated")
          streamConfig = { ...streamConfig, settings: event.payload.settings };
        else if (event.type === "keybindingsUpdated")
          streamConfig = { ...streamConfig, issues: event.payload.issues };
        else if (event.type === "environmentThemesUpdated")
          streamConfig = { ...streamConfig, environmentThemes: event.payload.themes };
        else if (event.type === "usageLimitSourcesUpdated")
          streamConfig = { ...streamConfig, usageLimitSources: event.payload.sources };
      }
      if (!streamConfig) return;
      if (
        (event.type === "snapshot" || event.type === "usageLimitSourcesUpdated") &&
        streamConfigEnvironmentId &&
        streamConfig.usageLimitSources
      ) {
        options?.onUsageSourcesUpdated?.(streamConfig.usageLimitSources, streamConfigEnvironmentId);
      }
      if (
        (event.type === "snapshot" || event.type === "settingsUpdated") &&
        streamConfig.settings
      ) {
        options?.onServerSettingsUpdated?.(streamConfig.settings, streamConfigEnvironmentId);
      }
      if (singleton) latestV2Config = streamConfig;
      // Keybinding reloads are notifications, not settings changes. Keep the
      // complete cached snapshot for replay without suppressing validation toasts.
      const { settings: _settings, ...keybindingsUpdate } = streamConfig;
      const notification = event.type === "keybindingsUpdated" ? keybindingsUpdate : streamConfig;
      for (const listener of activeServerConfigUpdatedListeners) listener(notification);
      if (event.type === "snapshot" || event.type === "providerStatuses") {
        if (streamConfigEnvironmentId) {
          options?.onUsageProvidersUpdated?.(streamConfig.providers, streamConfigEnvironmentId);
        }
        const payload = { providers: streamConfig.providers };
        if (singleton) latestV2Providers = payload;
        for (const listener of activeProvidersUpdatedListeners) listener(payload);
      }
    },
    () => undefined,
  );

  transport.subscribe(WS_CHANNELS.serverWelcome, (message) => {
    const payload = message.data;
    for (const listener of activeWelcomeListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });
  transport.subscribe(WS_CHANNELS.serverConfigUpdated, (message) => {
    const payload = message.data;
    if (payload.settings) options?.onServerSettingsUpdated?.(payload.settings);
    for (const listener of activeServerConfigUpdatedListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });
  transport.subscribe(WS_CHANNELS.serverProvidersUpdated, (message) => {
    const payload = message.data;
    for (const listener of activeProvidersUpdatedListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });
  transport.subscribe(WS_CHANNELS.gitActionProgress, (message) => {
    const payload = message.data;
    for (const listener of activeGitActionProgressListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });
  transport.subscribe(WS_CHANNELS.reviewProgress, (message) => {
    const payload = message.data;
    for (const listener of activeReviewProgressListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });
  transport.subscribe(WS_CHANNELS.usageUpdated, (message) => {
    const payload = message.data;
    for (const listener of activeUsageUpdatedListeners) {
      try {
        listener(payload);
      } catch {
        // Swallow listener errors
      }
    }
  });

  const api: NativeApi = {
    testing: {
      getStatus: (input) => transport.request(WS_METHODS.testingGetStatus, input),
      getLocatorLibrary: (input) => transport.request(WS_METHODS.testingGetLocatorLibrary, input),
      setDiscoveryExperience: (input) =>
        transport.request(WS_METHODS.testingSetDiscoveryExperience, input),
      getCaseIdPolicy: (input) => transport.request(WS_METHODS.testingGetCaseIdPolicy, input),
      setCaseIdPolicy: (input) => transport.request(WS_METHODS.testingSetCaseIdPolicy, input),
      getTestInventory: (input) => transport.request(WS_METHODS.testingGetTestInventory, input),
      startLocatorDiscovery: (input) =>
        transport.request(WS_METHODS.testingStartLocatorDiscovery, input, { timeoutMs: null }),
      navigateLocatorDiscovery: (input) =>
        transport.request(WS_METHODS.testingNavigateLocatorDiscovery, input, { timeoutMs: null }),
      captureLocatorPage: (input) =>
        transport.request(WS_METHODS.testingCaptureLocatorPage, input, { timeoutMs: null }),
      finishLocatorDiscovery: (input) =>
        transport.request(WS_METHODS.testingFinishLocatorDiscovery, input, { timeoutMs: null }),
      cancelLocatorDiscovery: (input) =>
        transport.request(WS_METHODS.testingCancelLocatorDiscovery, input, { timeoutMs: null }),
      reviewLocatorEntry: (input) => transport.request(WS_METHODS.testingReviewLocatorEntry, input),
      updateLocatorPage: (input) => transport.request(WS_METHODS.testingUpdateLocatorPage, input),
      setLocatorPageSelection: (input) =>
        transport.request(WS_METHODS.testingSetLocatorPageSelection, input),
      deleteLocatorPage: (input) => transport.request(WS_METHODS.testingDeleteLocatorPage, input),
      updatePageObjectCode: (input) =>
        transport.request(WS_METHODS.testingUpdatePageObjectCode, input),
      previewLocatorRepositoryWrite: (input) =>
        transport.request(WS_METHODS.testingPreviewLocatorRepositoryWrite, input),
      applyLocatorRepositoryWrite: (input) =>
        transport.request(WS_METHODS.testingApplyLocatorRepositoryWrite, input),
      previewLocatorSync: (input) => transport.request(WS_METHODS.testingPreviewLocatorSync, input),
      resolveLocatorSync: (input) => transport.request(WS_METHODS.testingResolveLocatorSync, input),
      disconnectLocatorFolder: (input) =>
        transport.request(WS_METHODS.testingDisconnectLocatorFolder, input),
      indexLocatorFolder: (input) =>
        transport.request(WS_METHODS.testingIndexLocatorFolder, input, { timeoutMs: null }),
      verifyLocators: (input) =>
        transport.request(WS_METHODS.testingVerifyLocators, input, { timeoutMs: null }),
      importUserStory: (input) =>
        transport.request(WS_METHODS.testingImportUserStory, input, { timeoutMs: null }),
      startAuthCapture: (input) =>
        transport.request(WS_METHODS.testingStartAuthCapture, input, { timeoutMs: null }),
      finishAuthCapture: (input) =>
        transport.request(WS_METHODS.testingFinishAuthCapture, input, { timeoutMs: null }),
      startExploration: (input) =>
        transport.request(WS_METHODS.testingStartExploration, input, { timeoutMs: null }),
      importWorkbook: (input) =>
        transport.request(WS_METHODS.testingImportWorkbook, input, { timeoutMs: null }),
      listCases: (input) => transport.request(WS_METHODS.testingListCases, input),
      createCase: (input) => transport.request(WS_METHODS.testingCreateCase, input),
      reviewCase: (input) => transport.request(WS_METHODS.testingReviewCase, input),
      deleteCase: (input) => transport.request(WS_METHODS.testingDeleteCase, input),
      updateCaseGroup: (input) => transport.request(WS_METHODS.testingUpdateCaseGroup, input),
      createCaseGroup: (input) => transport.request(WS_METHODS.testingCreateCaseGroup, input),
      deleteCaseGroup: (input) => transport.request(WS_METHODS.testingDeleteCaseGroup, input),
      generateScenarios: (input) =>
        transport.request(WS_METHODS.testingGenerateScenarios, input, { timeoutMs: null }),
      clearGraph: (input) => transport.request(WS_METHODS.testingClearGraph, input),
      generateTests: (input) =>
        transport.request(WS_METHODS.testingGenerateTests, input, { timeoutMs: null }),
      listGenerationJobs: (input) => transport.request(WS_METHODS.testingListGenerationJobs, input),
      cancelGenerationJob: (input) =>
        transport.request(WS_METHODS.testingCancelGenerationJob, input),
      readArtifact: (input) => transport.request(WS_METHODS.testingReadArtifact, input),
      runTests: (input) =>
        transport.request(WS_METHODS.testingRunTests, input, { timeoutMs: null }),
      cancelExecutionRun: (input) => transport.request(WS_METHODS.testingCancelExecutionRun, input),
      listExecutionRuns: (input) => transport.request(WS_METHODS.testingListExecutionRuns, input),
      decideHealingProposal: (input) =>
        transport.request(WS_METHODS.testingDecideHealingProposal, input),
      createSchedule: (input) => transport.request(WS_METHODS.testingCreateSchedule, input),
      listSchedules: (input) => transport.request(WS_METHODS.testingListSchedules, input),
      generateReport: (input) =>
        transport.request(WS_METHODS.testingGenerateReport, input, { timeoutMs: null }),
      getTraceability: (input) => transport.request(WS_METHODS.testingGetTraceability, input),
      draftBug: (input) => transport.request(WS_METHODS.testingDraftBug, input),
      getGraphExplorer: (input) => transport.request(WS_METHODS.testingGetGraphExplorer, input),
      triageFailure: (input) =>
        transport.request(WS_METHODS.testingTriageFailure, input, { timeoutMs: null }),
    },
    dialogs: {
      pickFolder: async (options) => {
        if (!window.desktopBridge) return null;
        return window.desktopBridge.pickFolder(options);
      },
      pickFile: async (options) => {
        if (!window.desktopBridge) return null;
        return window.desktopBridge.pickFile(options);
      },
      confirm: async (message) => {
        return showCustomConfirm(message);
      },
    },
    terminal: {
      open: (input) => transport.request(WS_METHODS.terminalOpen, input),
      list: () => transport.request(WS_METHODS.terminalList, {}),
      write: (input) => transport.request(WS_METHODS.terminalWrite, input),
      reviewAgentInput: (input) => transport.request(WS_METHODS.terminalAgentInputReview, input),
      declinePendingAgentInput: (input) =>
        transport.request(WS_METHODS.terminalAgentInputDeclinePending, input).then((result) => ({
          declined: [...(result as { declined: readonly string[] }).declined],
        })),
      resize: (input) => transport.request(WS_METHODS.terminalResize, input),
      clear: (input) => transport.request(WS_METHODS.terminalClear, input),
      restart: (input) => transport.request(WS_METHODS.terminalRestart, input),
      close: (input) => transport.request(WS_METHODS.terminalClose, input),
      onEvent: (callback) => {
        const unsubscribePush = transport.subscribe(WS_CHANNELS.terminalEvent, (message) =>
          callback(message.data),
        );
        const unsubscribeRpc = transport.subscribeRpc(
          WS_METHODS.subscribeTerminalEvents,
          () => ({}),
          Schema.decodeUnknownSync(TerminalEventSchema),
          callback,
          (error) => console.error("Terminal event subscription failed:", error),
        );
        return () => {
          unsubscribePush();
          unsubscribeRpc();
        };
      },
      attach: (input, callback) =>
        subscribeTerminalStream(WS_METHODS.terminalAttach, input, callback),
      observe: (input, callback, options) =>
        subscribeTerminalStream(WS_METHODS.terminalObserve, input, callback, options?.onError),
      onMetadata: (callback, options) =>
        transport.subscribeRpc(
          WS_METHODS.subscribeTerminalMetadata,
          () => {
            options?.onResubscribe?.();
            return {};
          },
          Schema.decodeUnknownSync(TerminalMetadataStreamEvent),
          callback,
          (error) => console.error("Terminal metadata subscription failed:", error),
        ),
    },
    projects: {
      searchEntries: (input) => transport.request(WS_METHODS.projectsSearchEntries, input),
      searchContents: (input) => transport.request(WS_METHODS.projectsSearchContents, input),
      readFile: (input) => transport.request(WS_METHODS.projectsReadFile, input),
      transferSource: async (input) =>
        transport.request(
          WS_METHODS.projectsTransferSource,
          input,
          transferRequestOptions(input.environmentId),
        ),
      listIgnoredFiles: async (input) =>
        transport.request(
          WS_METHODS.projectsListIgnoredFiles,
          input,
          transferRequestOptions(input.environmentId),
        ),
      transferReadFile: async (input) =>
        transport.request(
          WS_METHODS.projectsTransferReadFile,
          input,
          transferRequestOptions(input.environmentId),
        ),
      transferWriteFile: async (input) =>
        transport.request(
          WS_METHODS.projectsTransferWriteFile,
          input,
          transferRequestOptions(input.environmentId),
        ),
      startClone: async (input) =>
        trackNewProject(
          input.projectId,
          transport.request(
            WS_METHODS.projectCloneStart,
            input,
            input.expectedEnvironmentId
              ? transferRequestOptions(input.expectedEnvironmentId)
              : undefined,
          ),
        ),
      onClones: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.subscribeProjectClones,
          () => ({}),
          Schema.decodeUnknownSync(ProjectCloneListEvent),
          callback,
          onError,
        ),
      ensureScratch: () => transport.request(WS_METHODS.projectsEnsureScratch, {}),
      createFromThread: (input) => transport.request(WS_METHODS.projectsCreateFromThread, input),
      writeFile: (input) => transport.request(WS_METHODS.projectsWriteFile, input),
      filesystemBrowse: (input) => transport.request(WS_METHODS.filesystemBrowse, input),
      listEntries: (input) => transport.request(WS_METHODS.projectsListEntries, input),
    },
    filesystem: {
      browse: (input) => transport.request(WS_METHODS.filesystemBrowse, input),
      getMetadata: (input) => transport.request(WS_METHODS.filesystemGetMetadata, input),
    },
    workspace: {
      listFolders: (input) => transport.request(WS_METHODS.workspaceListFolders, input),
      scanFolders: (input) => transport.request(WS_METHODS.workspaceScanFolders, input),
      createTaskFolder: (input) => transport.request(WS_METHODS.workspaceCreateTaskFolder, input),
      layoutCommands: (input) => transport.request(WS_METHODS.workspaceLayoutCommands, input),
      approveLayoutCommands: (input) =>
        transport.request(WS_METHODS.workspaceApproveLayoutCommands, input),
      addTaskFolderRepository: (input) =>
        transport.request(WS_METHODS.workspaceAddTaskFolderRepository, input),
      taskFolder: (input) => transport.request(WS_METHODS.workspaceTaskFolder, input),
    },
    repositories: {
      clone: async (input) => {
        if (!window.desktopBridge) {
          return { ok: false, error: "Cloning a repository requires the desktop app." };
        }
        return window.desktopBridge.cloneRepository(input);
      },
    },
    shell: {
      openInEditor: (cwd, editor) =>
        transport.request(WS_METHODS.shellOpenInEditor, { cwd, editor }),
      openExternal: async (url) => {
        if (window.desktopBridge) {
          const opened = await window.desktopBridge.openExternal(url);
          if (!opened) {
            throw new Error("Unable to open link.");
          }
          return;
        }

        // Some mobile browsers can return null here even when the tab opens.
        // Avoid false negatives and let the browser handle popup policy.
        window.open(url, "_blank", "noopener,noreferrer");
      },
    },
    maintenance: {
      inspectStorage: () => transport.request("storage.inspect", {}),
      subscribeStorageCleanupReport: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.serverGetStorageCleanupReport,
          () => ({}),
          Schema.decodeUnknownSync(Schema.NullOr(StorageCleanupReport)),
          callback,
          onError,
        ),
      runStorageCleanup: () =>
        transport.request(WS_METHODS.serverRunStorageCleanup, {}, { timeoutMs: 300_000 }),
      subscribeDatabaseStorage: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.serverGetDatabaseStorage,
          () => ({}),
          Schema.decodeUnknownSync(Schema.NullOr(DatabaseStorageStatus)),
          callback,
          onError,
        ),
      reclaimDatabaseSpace: () => transport.request(WS_METHODS.serverReclaimDatabaseSpace, {}),
      cleanStorage: (ids) => transport.request("storage.clean", { ids }),
      inspectWorktrees: (cwd) => transport.request("worktrees.inspect", { cwd }),
      removeWorktree: (cwd, path) =>
        transport.request("worktrees.remove", { cwd, path, force: false }),
      cleanupScan: (input) => transport.request("workspaceCleanup.scan", input),
      cleanupApply: (input) =>
        transport.request("workspaceCleanup.apply", input, { timeoutMs: 300_000 }),
      cleanupThreadWorktree: (input) =>
        transport.request("workspaceCleanup.threadWorktree", input, { timeoutMs: 120_000 }),
      cleanupHistory: (limit) =>
        transport.request("workspaceCleanup.history", limit === undefined ? {} : { limit }),
    },
    pullRequests: {
      list: (input) => transport.request(WS_METHODS.pullRequestsList, input),
      detail: (input) => transport.request(WS_METHODS.pullRequestsDetail, input),
      activity: (input) => transport.request(WS_METHODS.pullRequestsActivity, input),
      diff: (input) => transport.request(WS_METHODS.pullRequestsDiff, input),
      runAction: (input) =>
        transport.request(WS_METHODS.pullRequestsRunAction, input).then(() => undefined),
      update: (input) =>
        transport.request(WS_METHODS.pullRequestsUpdate, input).then(() => undefined),
      comment: (input) =>
        transport.request(WS_METHODS.pullRequestsComment, input).then(() => undefined),
      submitReview: (input) =>
        transport.request(WS_METHODS.pullRequestsSubmitReview, input).then(() => undefined),
      replyToThread: (input) =>
        transport.request(WS_METHODS.pullRequestsReplyToThread, input).then(() => undefined),
      setThreadResolution: (input) =>
        transport.request(WS_METHODS.pullRequestsSetThreadResolution, input).then(() => undefined),
      requestReviewers: (input) =>
        transport.request(WS_METHODS.pullRequestsRequestReviewers, input).then(() => undefined),
      setLabels: (input) =>
        transport.request(WS_METHODS.pullRequestsSetLabels, input).then(() => undefined),
      authorCandidates: (input) =>
        transport.request(WS_METHODS.pullRequestsAuthorCandidates, input),
      labelCandidates: (input) => transport.request(WS_METHODS.pullRequestsLabelCandidates, input),
      reviewerCandidates: (input) =>
        transport.request(WS_METHODS.pullRequestsReviewerCandidates, input),
      referenceCandidates: (input) =>
        transport.request(WS_METHODS.pullRequestsReferenceCandidates, input),
      updateComment: (input) =>
        transport.request(WS_METHODS.pullRequestsUpdateComment, input).then(() => undefined),
      filterOptions: (input) => transport.request(WS_METHODS.pullRequestsFilterOptions, input),
      getChangeBreakdown: (input) =>
        transport.request(WS_METHODS.pullRequestsChangeBreakdown, input),
      filesViewed: (input) => transport.request(WS_METHODS.pullRequestsFilesViewed, input),
      setFilesViewed: (input) =>
        transport.request(WS_METHODS.pullRequestsSetFilesViewed, input).then(() => undefined),
      setReaction: (input) =>
        transport.request(WS_METHODS.pullRequestsSetReaction, input).then(() => undefined),
      preview: (input) => transport.request(WS_METHODS.pullRequestsPreview, input),
      invalidate: (input) =>
        transport.request(WS_METHODS.pullRequestsInvalidate, input).then(() => undefined),
      linkedThreads: (input) => transport.request(WS_METHODS.pullRequestsLinkedThreads, input),
      reportState: (input) =>
        transport.request(WS_METHODS.pullRequestsReportState, input).then(() => undefined),
      subscribeLinkedThreadRefreshes: (callback) => {
        linkedThreadRefreshListeners.add(callback);
        startLinkedThreadRefreshes();
        return () => {
          linkedThreadRefreshListeners.delete(callback);
          if (linkedThreadRefreshListeners.size > 0) return;
          stopLinkedThreadRefreshes?.();
          stopLinkedThreadRefreshes = undefined;
        };
      },
      listReviewEvidence: (input) =>
        transport.request(WS_METHODS.pullRequestsListReviewEvidence, input),
      readReviewEvidence: (input) =>
        transport.request(WS_METHODS.pullRequestsReadReviewEvidence, input),
      writeReviewEvidence: (input) =>
        transport.request(WS_METHODS.pullRequestsWriteReviewEvidence, input),
      removeReviewEvidence: (input) =>
        transport.request(WS_METHODS.pullRequestsRemoveReviewEvidence, input),
      listReviewWorkflow: (input) =>
        transport.request(WS_METHODS.pullRequestsListReviewWorkflow, input),
      advanceReviewWorkflow: (input) =>
        transport.request(WS_METHODS.pullRequestsAdvanceReviewWorkflow, input),
      reviewGuide: (input) => transport.request(WS_METHODS.pullRequestsReviewGuide, input),
      generateReviewGuide: (input) =>
        transport.request(WS_METHODS.pullRequestsGenerateReviewGuide, input),
    },
    git: {
      fetch: (input) => transport.request(WS_METHODS.gitFetch, input),
      pull: (input) => transport.request(WS_METHODS.gitPull, input),
      status: (input) => transport.request(WS_METHODS.gitStatus, input),
      runStackedAction: async (input) => {
        let completed: GitRunStackedActionResult | undefined;
        const legacyResult = await transport.request<GitRunStackedActionResult>(
          WS_METHODS.gitRunStackedAction,
          input,
          {
            timeoutMs: null,
            onChunk: (values) => {
              for (const value of values) {
                const event = Schema.decodeUnknownSync(GitActionProgressEvent)(value);
                if (event.kind === "action_finished") completed = event.result;
                for (const listener of activeGitActionProgressListeners) listener(event);
              }
            },
          },
        );
        if (completed) return completed;
        if (legacyResult) return legacyResult;
        throw new Error(
          "Git operation ended without a completion result. Refresh repository status before retrying.",
        );
      },
      listBranches: (input) => transport.request(WS_METHODS.gitListBranches, input),
      listWorkflowRuns: (input) => transport.request(WS_METHODS.gitListWorkflowRuns, input),
      createWorktree: (input) => transport.request(WS_METHODS.gitCreateWorktree, input),
      removeWorktree: (input) => transport.request(WS_METHODS.gitRemoveWorktree, input),
      createBranch: (input) => transport.request(WS_METHODS.gitCreateBranch, input),
      createFork: (input) =>
        transport.request(WS_METHODS.gitCreateFork, input, { timeoutMs: 45_000 }),
      checkout: (input) => transport.request(WS_METHODS.gitCheckout, input),
      renameBranch: (input) => transport.request(WS_METHODS.gitRenameBranch, input),
      deleteBranch: (input) => transport.request(WS_METHODS.gitDeleteBranch, input),
      setBranchUpstream: (input) => transport.request(WS_METHODS.gitSetBranchUpstream, input),
      init: (input) => transport.request(WS_METHODS.gitInit, input),
      history: (input) => transport.request(WS_METHODS.gitHistory, input),
      diff: (input) => transport.request(WS_METHODS.gitDiff, input),
      stageFiles: (input) => transport.request(WS_METHODS.gitStageFiles, input),
      unstageFiles: (input) => transport.request(WS_METHODS.gitUnstageFiles, input),
      discardChanges: (input) => transport.request(WS_METHODS.gitDiscardChanges, input),
      saveStash: (input) => transport.request(WS_METHODS.gitSaveStash, input),
      listStashes: (input) => transport.request(WS_METHODS.gitListStashes, input),
      applyStash: (input) => transport.request(WS_METHODS.gitApplyStash, input),
      dropStash: (input) => transport.request(WS_METHODS.gitDropStash, input),
      resolveConflict: (input) => transport.request(WS_METHODS.gitResolveConflict, input),
      readConflictSnapshot: (input) => transport.request(WS_METHODS.gitConflictSnapshot, input),
      applyHunk: (input) => transport.request(WS_METHODS.gitApplyHunk, input),
      merge: (input) => transport.request(WS_METHODS.gitMerge, input),
      rebase: (input) => transport.request(WS_METHODS.gitRebase, input),
      continueOperation: (input) => transport.request(WS_METHODS.gitContinueOperation, input),
      abortOperation: (input) => transport.request(WS_METHODS.gitAbortOperation, input),
      skipRebase: (input) => transport.request(WS_METHODS.gitSkipRebase, input),
      resolvePullRequest: (input) => transport.request(WS_METHODS.gitResolvePullRequest, input),
      listPullRequests: (input) => transport.request(WS_METHODS.gitListPullRequests, input),
      mutatePullRequest: (input) => transport.request(WS_METHODS.gitMutatePullRequest, input),
      createPullRequest: (input) => transport.request(WS_METHODS.gitCreatePullRequest, input),
      preparePullRequestThread: (input) =>
        transport.request(WS_METHODS.gitPreparePullRequestThread, input),
      push: (input) => transport.request(WS_METHODS.gitPush, input),
      performRepositoryAction: (input) =>
        transport.request(WS_METHODS.gitPerformRepositoryAction, input),
      publishRelease: (input) => transport.request(WS_METHODS.gitPublishRelease, input),
      triggerReleaseWorkflow: (input) =>
        transport.request(WS_METHODS.gitTriggerReleaseWorkflow, input),
      environment: (input) => transport.request(WS_METHODS.gitEnvironment, input),
      gitHubSwitchAccount: (input) =>
        transport.request(WS_METHODS.gitHubSwitchAccount, input, { timeoutMs: null }),
      gitHubLogout: (input) => transport.request(WS_METHODS.gitHubLogout, input),
      amendCommit: (input) => transport.request(WS_METHODS.gitAmendCommit, input),
      undoLastCommit: (input) => transport.request(WS_METHODS.gitUndoLastCommit, input),
      revertCommit: (input) => transport.request(WS_METHODS.gitRevertCommit, input),
      cherryPick: (input) => transport.request(WS_METHODS.gitCherryPick, input),
      createTag: (input) => transport.request(WS_METHODS.gitCreateTag, input),
      listTags: (input) => transport.request(WS_METHODS.gitListTags, input),
      watchedBranchStatuses: (input) =>
        transport.request(WS_METHODS.gitWatchedBranchStatuses, input),
      generateCommitDraft: (input) =>
        transport.request(WS_METHODS.gitGenerateCommitDraft, input, { timeoutMs: 90_000 }),
      generatePullRequestDraft: (input) =>
        transport.request(WS_METHODS.gitGeneratePullRequestDraft, input, { timeoutMs: 90_000 }),
      generateDiffSummary: (input) => transport.request(WS_METHODS.gitGenerateDiffSummary, input),
      generateReview: (input) =>
        transport.request(WS_METHODS.gitGenerateReview, input, { timeoutMs: null }),
      submitFindingFeedback: (input) =>
        transport.request(WS_METHODS.gitSubmitFindingFeedback, input),
      getReviewHistory: (input) => transport.request(WS_METHODS.gitGetReviewHistory, input),

      onActionProgress: (callback) => {
        activeGitActionProgressListeners.add(callback);
        return () => {
          activeGitActionProgressListeners.delete(callback);
        };
      },
      onReviewProgress: (callback) => {
        activeReviewProgressListeners.add(callback);
        return () => {
          activeReviewProgressListeners.delete(callback);
        };
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
      ): Promise<T | null> => {
        // Always the themed in-app menu: never the operating system's native menu.
        return showContextMenuFallback(items, position);
      },
    },
    server: {
      getConfig: async () => {
        const rawConfig = await transport.request<ServerConfig>(
          WS_METHODS.serverGetConfig,
          stockT3 ? {} : { workspaceSnapshotsOnDemand: true },
        );
        const config = stockT3
          ? decodeT3ServerConfig(rawConfig)
          : { ...rawConfig, settings: decodeProviderReferences(rawConfig.settings) };
        const generation =
          config.environment.capabilities.projectTransfer === true
            ? transport.getOpenConnectionGeneration()
            : null;
        verifiedTransferConnection =
          generation !== null
            ? { environmentId: config.environment.environmentId, generation }
            : null;
        const standaloneGeneration =
          config.environment.capabilities.standaloneServerReleaseTracks === true &&
          config.environment.capabilities.serverSelfUpdate === "boot-service"
            ? transport.getOpenConnectionGeneration()
            : null;
        verifiedStandaloneServer =
          standaloneGeneration !== null
            ? { environmentId: config.environment.environmentId, generation: standaloneGeneration }
            : null;
        terminalObservationSupported = config.environment.capabilities.terminalObservation === true;
        threadFindStreamingSupported = config.environment.capabilities.threadFindStreaming === true;
        configureLinkedThreadRefreshes(config);
        workspaceProviders = mergeProviderWorkspaceSnapshots(workspaceProviders, config);
        return { ...config, providers: workspaceProviders };
      },
      listStandaloneReleaseTracks: async (environmentId) => {
        const tracks = await transport.request(
          WS_METHODS.serverListStandaloneReleaseTracks,
          {},
          {
            ...standaloneRequestOptions(environmentId),
            timeoutMs: 25_000,
          },
        );
        return Schema.decodeUnknownSync(StandaloneServerReleaseTracks)(tracks);
      },
      updateStandaloneServer: async (environmentId, input, onProgress) => {
        let complete: ServerSelfUpdateResult | undefined;
        try {
          await transport.request(WS_METHODS.serverUpdateServerWithProgress, input, {
            ...standaloneRequestOptions(environmentId),
            timeoutMs: null,
            onChunk: (values) => {
              for (const value of values) {
                const event = Schema.decodeUnknownSync(ServerSelfUpdateProgressEvent)(value);
                if (event.type === "complete") complete = event.result;
                else onProgress(event.stage);
              }
            },
          });
        } catch (cause) {
          // The verified acknowledgement may arrive just before the server
          // closes the socket, before the stream's terminal envelope.
          if (
            !(
              complete &&
              cause instanceof Error &&
              cause.message === "WebSocket connection closed."
            )
          ) {
            throw cause;
          }
        }
        if (complete?.method !== "boot-service" || complete.targetVersion !== input.targetVersion) {
          throw new Error(
            "The server did not acknowledge the requested release. Check its version before retrying.",
          );
        }
        return complete;
      },
      getProviderRuntimeModeLimits: (input) =>
        transport.request(WS_METHODS.serverGetProviderRuntimeModeLimits, input),
      refreshProviders: async (input) => {
        const payload = await transport.request<ServerProviderUpdatedPayload>(
          WS_METHODS.serverRefreshProviders,
          { ...input, workspaceSnapshotsOnDemand: true },
          ...(input?.checkForUpdates
            ? ([{ connectedOnly: true, timeoutMs: 90_000 }] as const)
            : []),
        );
        workspaceProviders = mergeProviderWorkspaceSnapshots(workspaceProviders, payload);
        if (streamConfig) streamConfig = { ...streamConfig, providers: workspaceProviders };
        return { ...payload, providers: workspaceProviders };
      },
      runProviderMaintenance: (input) =>
        transport.request(WS_METHODS.serverRunProviderMaintenance, input, {
          timeoutMs: 310_000,
          connectedOnly: true,
        }),
      upsertKeybinding: (input) => transport.request(WS_METHODS.serverUpsertKeybinding, input),
      batchUpsertKeybindings: (input) =>
        transport.request(WS_METHODS.serverBatchUpsertKeybindings, input),
      batchRemoveKeybindings: (input) =>
        transport.request(WS_METHODS.serverBatchRemoveKeybindings, input),
      removeKeybinding: (input) => transport.request(WS_METHODS.serverRemoveKeybinding, input),
      getSettings: async () =>
        decodeProviderReferences(
          await transport.request<ServerSettings>(WS_METHODS.serverGetSettings),
        ),
      answerAgentFeedbackRequest: (input) =>
        transport.request(WS_METHODS.agentFeedbackAnswerRequest, input),
      updateSettings: async (patch) => {
        const payload =
          patch.providerInstances === undefined
            ? patch
            : {
                ...patch,
                providerInstances: encodeProviderInstances(patch.providerInstances),
              };
        const response =
          patch.providers !== undefined ||
          patch.providerInstances !== undefined ||
          patch.autoUpdateProviders !== undefined ||
          patch.enableProviderUpdateChecks !== undefined ||
          patch.usagePriceOverrides !== undefined ||
          patch.usageLimitSources !== undefined ||
          patch.usageModelAliases !== undefined
            ? await transport.request<ServerSettings>(
                WS_METHODS.serverUpdateSettings,
                { patch: payload },
                { connectedOnly: true },
              )
            : await transport.request<ServerSettings>(WS_METHODS.serverUpdateSettings, {
                patch: payload,
              });
        return decodeProviderReferences(response);
      },
      listTextGeneratorModels: (input) =>
        transport.request(WS_METHODS.serverListTextGeneratorModels, input),
      checkOtlpEndpoint: (input) => transport.request(WS_METHODS.serverCheckOtlpEndpoint, input),
      mutateProviderInstance: async (mutation) =>
        decodeProviderReferences(
          await transport.request<ServerSettings>(
            WS_METHODS.serverUpdateSettings,
            { patch: {}, providerInstanceMutation: encodeAccountMutation(mutation) },
            { connectedOnly: true },
          ),
        ),
      providerSetup: () => createProviderSetupConnection(transport),
      searchAcpRegistry: (input) => transport.request(WS_METHODS.serverSearchAcpRegistry, input),
      prepareAcpRegistryAgent: (input) =>
        transport.request(WS_METHODS.serverPrepareAcpRegistryAgent, input, { connectedOnly: true }),
      discoverSourceControl: () => transport.request(WS_METHODS.serverDiscoverSourceControl),
      checkSecretSource: (source) =>
        transport.request(WS_METHODS.serverCheckSecretSource, { source }),
      computerUsePermissions: () => transport.request(WS_METHODS.serverComputerUsePermissions, {}),
      nativeComputer: (command, options) =>
        transport.request(WS_METHODS.serverNativeComputer, command, {
          // A preview or approval must never wait in the offline queue and
          // reach a later desktop session. Recovery and Stop stay available.
          connectedOnly:
            command.op !== "status" && command.op !== "take" && command.op !== "revoke",
          signal: options?.signal,
        }),
      cloneRepository: (input) => transport.request(WS_METHODS.serverCloneRepository, input),
      lookupRepository: (input) => transport.request(WS_METHODS.serverLookupRepository, input),
      updateProvider: (input) =>
        transport.request(WS_METHODS.serverUpdateProvider, input, {
          timeoutMs: 310_000,
          connectedOnly: true,
        }),
      prepareTriage: () => transport.request(WS_METHODS.serverPrepareTriage, {}),
      getTraceDiagnostics: () => transport.request(WS_METHODS.serverGetTraceDiagnostics),
      getProcessDiagnostics: () => transport.request(WS_METHODS.serverGetProcessDiagnostics),
      getProcessResourceHistory: (input) =>
        transport.request(WS_METHODS.serverGetProcessResourceHistory, input),
      getResourceTelemetry: () => transport.request(WS_METHODS.serverGetResourceTelemetry),
      getHostResources: () => transport.request(WS_METHODS.serverGetHostResources),
      getResourceTelemetryHistory: (input) =>
        transport.request(WS_METHODS.serverGetResourceTelemetryHistory, input),
      retryResourceTelemetry: () => transport.request(WS_METHODS.serverRetryResourceTelemetry),
      signalProcess: (input) => transport.request(WS_METHODS.serverSignalProcess, input),
      createSupportBundle: () => transport.request(WS_METHODS.serverCreateSupportBundle),
      reportClientActivity: (input) =>
        transport.request(WS_METHODS.serverReportClientActivity, input, {
          timeoutMs: 10_000,
          coalesceKey: `clientActivity:${input.clientId}`,
        }),
      reportHostPowerState: (input) =>
        transport.request(WS_METHODS.serverReportHostPowerState, input, {
          timeoutMs: 10_000,
          coalesceKey: "hostPowerState",
        }),
      getBackgroundPolicy: () => transport.request(WS_METHODS.serverGetBackgroundPolicy, {}),
      onBackgroundPolicy: (callback) =>
        transport.subscribe(WS_CHANNELS.backgroundPolicyUpdated, (message) =>
          callback(message.data),
        ),
      onResourceTelemetry: (callback) =>
        transport.subscribeRpc(
          WS_METHODS.subscribeResourceTelemetry,
          () => ({}),
          Schema.decodeUnknownSync(ResourceTelemetrySnapshot),
          callback,
          (error) => console.error("Resource telemetry stream failed", error),
        ),
      readUsageSummary: (input) => transport.request("server.getUsageSummary", input),
      listUsageSnapshots: async (input = {}) => {
        if (input.forceRefresh)
          await transport.request<ServerProviderUpdatedPayload>(
            WS_METHODS.serverRefreshProviders,
            {},
          );
        const config = await transport.request<ServerConfigUpdatedPayload>(
          WS_METHODS.serverGetConfig,
        );
        return providerUsageSnapshots(config.providers, input.provider);
      },
      refreshAllUsageSnapshots: async () => {
        await transport.request<ServerProviderUpdatedPayload>(
          WS_METHODS.serverRefreshProviders,
          {},
        );
        const config = await transport.request<ServerConfigUpdatedPayload>(
          WS_METHODS.serverGetConfig,
        );
        return providerUsageSnapshots(config.providers);
      },
      consumeResetCredit: (input) =>
        transport.request(WS_METHODS.providerConsumeResetCredit, input, { connectedOnly: true }),
    },
    sessionSearch: {
      query: (input) => transport.request(WS_METHODS.sessionSearchQuery, input),
      status: () => transport.request(WS_METHODS.sessionSearchStatus, {}),
      reindex: (input) => transport.request(WS_METHODS.sessionSearchReindex, input),
      resume: (input) => transport.request(WS_METHODS.sessionSearchResume, input),
      preview: (input) => transport.request(WS_METHODS.sessionSearchPreview, input),
    },
    relayNotebook: {
      list: () => transport.request(WS_METHODS.relayNotebookList, {}),
      subscribe: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.relayNotebookSubscribe,
          () => ({}),
          Schema.decodeUnknownSync(RelayNotebookSnapshot),
          callback,
          onError,
        ),
      apply: (input) => transport.request(WS_METHODS.relayNotebookApply, input),
      delegate: (input) => transport.request(WS_METHODS.relayNotebookDelegate, input),
    },
    teammates: {
      list: () => transport.request(WS_METHODS.teammatesList, {}),
      subscribe: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.teammatesSubscribe,
          () => ({}),
          Schema.decodeUnknownSync(TeammatesSnapshot),
          callback,
          onError,
        ),
      create: (input) => transport.request(WS_METHODS.teammatesCreate, input),
      update: (input) => transport.request(WS_METHODS.teammatesUpdate, input),
      delete: (input) => transport.request(WS_METHODS.teammatesDelete, input),
      openHome: (input) => transport.request(WS_METHODS.teammatesOpenHome, input),
      updateItem: (input) => transport.request(WS_METHODS.teammatesItemsUpdate, input),
      startSuggestion: (input) => transport.request(WS_METHODS.teammatesSuggestionsStart, input),
      dismissSuggestion: (input) =>
        transport.request(WS_METHODS.teammatesSuggestionsDismiss, input),
      listMemory: (input) => transport.request(WS_METHODS.teammatesMemoryList, input),
      forgetMemory: (input) => transport.request(WS_METHODS.teammatesMemoryForget, input),
      lookAroundNow: (input) => transport.request(WS_METHODS.teammatesLookAroundNow, input),
      getSoul: (input) => transport.request(WS_METHODS.teammatesSoulGet, input),
      setSoul: (input) => transport.request(WS_METHODS.teammatesSoulSet, input),
      generateProfile: (input) => transport.request(WS_METHODS.teammatesProfileGenerate, input),
    },
    mcpApps: {
      initialState: (input) => transport.request(WS_METHODS.mcpAppsInitialState, input),
      toolInfo: (input) => transport.request(WS_METHODS.mcpAppsToolInfo, input),
      callTool: (input) => transport.request(WS_METHODS.mcpAppsCallTool, input),
      readResource: (input) => transport.request(WS_METHODS.mcpAppsReadResource, input),
      updateModelContext: (input) => transport.request(WS_METHODS.mcpAppsUpdateModelContext, input),
    },
    providerMcpSignIn: {
      start: (input) => transport.request(WS_METHODS.providerMcpSignInStart, input),
      complete: (input) => transport.request(WS_METHODS.providerMcpSignInComplete, input),
    },
    workflows: {
      subscribe: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.workflowsSubscribe,
          () => ({ changes: true }),
          Schema.decodeUnknownSync(WorkflowRunsUpdate),
          callback,
          onError,
        ),
      get: (input) => transport.request(WS_METHODS.workflowsGet, input),
      answer: (input) => transport.request(WS_METHODS.workflowsAnswer, input),
      resume: (input) => transport.request(WS_METHODS.workflowsResume, input),
      cancel: (input) => transport.request(WS_METHODS.workflowsCancel, input),
      start: (input) => transport.request(WS_METHODS.workflowsStart, input),
      hooks: () => transport.request(WS_METHODS.workflowsHooks, {}),
      getDefinitions: () => transport.request(WS_METHODS.workflowsGetDefinition, {}),
      saveDefinition: (input) => transport.request(WS_METHODS.workflowsSaveDefinition, input),
      deleteDefinition: (input) => transport.request(WS_METHODS.workflowsDeleteDefinition, input),
    },
    scheduledTasks: {
      list: () => transport.request(WS_METHODS.scheduledTasksList, {}),
      subscribe: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.scheduledTasksSubscribe,
          () => ({}),
          Schema.decodeUnknownSync(ScheduledTaskListResult),
          callback,
          onError,
        ),
      upsert: (input) => transport.request(WS_METHODS.scheduledTasksUpsert, input),
      setEnabled: (input) => transport.request(WS_METHODS.scheduledTasksSetEnabled, input),
      delete: (input) => transport.request(WS_METHODS.scheduledTasksDelete, input),
      runNow: (input) => transport.request(WS_METHODS.scheduledTasksRunNow, input),
      rotateWebhookToken: (input) =>
        transport.request(WS_METHODS.scheduledTasksRotateWebhookToken, input),
      listWebhookDeliveries: (input) =>
        transport.request(WS_METHODS.scheduledTasksListWebhookDeliveries, input),
      getWebhookDelivery: (input) =>
        transport.request(WS_METHODS.scheduledTasksGetWebhookDelivery, input),
    },
    orchestration: {
      launchThread: (input) => {
        const workspaceStrategy = input.workspaceStrategy;
        if (!stockT3 || workspaceStrategy.type !== "worktree") {
          return transport.request(ORCHESTRATION_V2_WS_METHODS.launchThread, input);
        }
        const { repositoryPaths: _repositoryPaths, ...rootWorktree } = workspaceStrategy;
        return transport.request(ORCHESTRATION_V2_WS_METHODS.launchThread, {
          ...input,
          workspaceStrategy: { ...rootWorktree, repositories: [] },
        });
      },
      getSnapshot: async (environmentId?: string) => {
        const { appAtomRegistry } = await import("./state/atomRegistry");
        const { readModelStateAtom } = await import("./state/readModel");
        const { getPrimaryEnvironmentId, isPrimaryEnvironment } =
          await import("./connection/environmentApiRegistry");
        const state = appAtomRegistry.get(readModelStateAtom);
        const primaryEnv = getPrimaryEnvironmentId();
        const targetEnv = environmentId ?? transport.environmentId ?? primaryEnv ?? "primary";

        const meta =
          state.environmentSnapshots?.[targetEnv] ??
          (targetEnv === "primary" || isPrimaryEnvironment(targetEnv)
            ? (state.environmentSnapshots?.["primary"] ??
              (primaryEnv ? state.environmentSnapshots?.[primaryEnv] : undefined))
            : undefined);

        if (!meta || !meta.initialized) {
          throw new Error(
            `Orchestration snapshot unavailable: initial snapshot has not been received for environment ${targetEnv}.`,
          );
        }

        const isTargetPrimary = targetEnv === "primary" || isPrimaryEnvironment(targetEnv);
        const envProjects = state.projects.filter((p) =>
          isTargetPrimary
            ? p.environmentId === undefined || isPrimaryEnvironment(p.environmentId)
            : p.environmentId === targetEnv,
        );
        const envThreads = state.threads.filter((t) =>
          isTargetPrimary
            ? t.environmentId === undefined || isPrimaryEnvironment(t.environmentId)
            : t.environmentId === targetEnv,
        );

        return {
          snapshotSequence: meta.snapshotSequence,
          projects: envProjects as unknown as any[],
          threads: envThreads as unknown as any[],
          updatedAt: meta.updatedAt,
        } as unknown as OrchestrationReadModel;
      },
      dispatchCommand: (command) => {
        const normalized = normalizeOrchestrationCommand(command);
        if (
          normalized &&
          (normalized.type === "project.create" ||
            normalized.type === "project.update" ||
            normalized.type === "project.meta.update" ||
            normalized.type === "project.delete")
        ) {
          const type =
            normalized.type === "project.meta.update" ? "project.update" : normalized.type;
          const request: ReturnType<NativeApi["orchestration"]["dispatchCommand"]> =
            transport.request(WS_METHODS.projectsMutate, {
              type,
              commandId: normalized.commandId,
              projectId: normalized.projectId,
              ...(normalized.title !== undefined ? { title: normalized.title } : {}),
              ...(normalized.workspaceRoot !== undefined
                ? { workspaceRoot: normalized.workspaceRoot }
                : {}),
              ...(normalized.createWorkspaceRootIfMissing !== undefined
                ? { createWorkspaceRootIfMissing: normalized.createWorkspaceRootIfMissing }
                : {}),
              ...(normalized.defaultModelSelection !== undefined
                ? { defaultModelSelection: normalized.defaultModelSelection }
                : {}),
              ...(normalized.autoPull !== undefined ? { autoPull: normalized.autoPull } : {}),
              ...(normalized.projectIcon !== undefined
                ? { projectIcon: normalized.projectIcon }
                : {}),
              ...(normalized.faviconPath !== undefined
                ? { faviconPath: normalized.faviconPath }
                : {}),
              ...(normalized.defaultThreadEnvMode !== undefined
                ? { defaultThreadEnvMode: normalized.defaultThreadEnvMode }
                : {}),
              ...(normalized.scripts !== undefined ? { scripts: normalized.scripts } : {}),
              ...(normalized.trackedFolders !== undefined
                ? { trackedFolders: normalized.trackedFolders }
                : {}),
              ...(normalized.trackFolders !== undefined
                ? { trackFolders: normalized.trackFolders }
                : {}),
              ...(normalized.untrackFolders !== undefined
                ? { untrackFolders: normalized.untrackFolders }
                : {}),
              ...(normalized.force !== undefined ? { force: normalized.force } : {}),
            });
          return type === "project.create"
            ? trackNewProject(normalized.projectId, request)
            : request;
        }
        if (stockT3 && normalized?.type === "run.interrupt") {
          const { holdQueue: _holdQueue, ...interrupt } = normalized;
          return transport.request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, interrupt);
        }
        return transport.request(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, normalized);
      },
      getTurnDiff: (input) => transport.request(ORCHESTRATION_WS_METHODS.getTurnDiff, input),
      getFullThreadDiff: (input) =>
        transport.request(ORCHESTRATION_WS_METHODS.getFullThreadDiff, input),
      replayEvents: (fromSequenceExclusive) =>
        transport.request(ORCHESTRATION_WS_METHODS.replayEvents, { fromSequenceExclusive }),
      onDomainEvent: (callback) =>
        transport.subscribe(ORCHESTRATION_WS_CHANNELS.domainEvent, (message) =>
          callback(message.data),
        ),
      getArchivedShellSnapshot: () =>
        transport.request(ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot, {}),
      getThreadTitles: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, input),
      getThreadLinkMetadata: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata, input),
      getThreadFamily: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, input),
      getNativeChildWork: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getNativeChildWork, input),
      getWorktreeThreadIds: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds, input),
      getOlderSettledThreads: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads, input),
      searchThreads: (input, options) =>
        transport.request(
          ORCHESTRATION_V2_WS_METHODS.searchThreads,
          stockT3 ? { query: input.query, limit: input.limit } : input,
          options,
        ),
      searchThread: async (input, options) => {
        const onProgress = options?.onProgress;
        if (!threadFindStreamingSupported || !onProgress)
          return transport.request(ORCHESTRATION_V2_WS_METHODS.searchThread, input, options);

        const matches: OrchestrationV2ThreadFindMatch[] = [];
        let counted = 0;
        let total: number | undefined;
        await transport.request<void>(ORCHESTRATION_V2_WS_METHODS.searchThreadStream, input, {
          signal: options?.signal,
          onChunk: (values) => {
            for (const value of values) {
              const event = decodeFindProgress(value);
              if (total !== undefined) throw new Error("Received matches after search completed.");
              if (event._tag === "Complete") {
                total = event.totalMatches;
              } else {
                if (matches.length === 0) onProgress({ matches: event.matches, truncated: true });
                matches.push(...event.matches);
                counted += event.matches.reduce(
                  (sum, match) => sum + (match.occurrenceCount ?? 1),
                  0,
                );
              }
            }
          },
        });
        if (total !== counted) throw new Error("Conversation search returned an incomplete count.");
        return { matches, truncated: false };
      },
      getThreadFindContext: (input, options) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.getThreadFindContext, input, options),
      forceStopThread: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.forceStopThread, input),
      stopWorkflow: (input) => transport.request(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, input),
      stopSubagent: (input) => transport.request(ORCHESTRATION_V2_WS_METHODS.stopSubagent, input),
      getThreadProjection: async (input) => {
        if (stockT3) {
          return transport.request(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, {
            threadId: input.threadId,
          });
        }
        const complete = (projection: OrchestrationV2ThreadProjection) =>
          !(projection.turnItems ?? []).some(hasOmittedBodies) &&
          !(projection.visibleTurnItems ?? []).some((row) => hasOmittedBodies(row.item)) &&
          !(projection.subagents ?? []).some(hasOmittedBodies);
        const projection = restoreSnapshotBodies(
          await transport.request<OrchestrationV2ThreadProjection>(
            ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
            { ...input, acceptDedupedBodies: true },
          ),
        );
        if (complete(projection)) return projection;
        const full = await transport.request<OrchestrationV2ThreadProjection>(
          ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
          { ...input, acceptDedupedBodies: false },
        );
        if (!complete(full))
          throw new Error("The server returned an incomplete conversation. Reconnect and retry.");
        return full;
      },
      reconcileIntake: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.reconcileIntake, input),
      recordCancellationIntent: (input) =>
        transport.request(ORCHESTRATION_V2_WS_METHODS.recordCancellationIntent, input),
      subscribeShell: (callback, options) => {
        let lastSeenSequence: number | undefined = undefined;
        let isFirst = true;
        return transport.subscribeRpc(
          ORCHESTRATION_V2_WS_METHODS.subscribeShell,
          () => {
            if (!isFirst) {
              options?.onResubscribe?.();
            }
            isFirst = false;
            return {
              ...(lastSeenSequence !== undefined ? { afterSequence: lastSeenSequence } : {}),
              ...(options?.omitIdleSubagents ? { omitIdleSubagents: true } : {}),
              ...(options?.omitOlderSettled ? { omitOlderSettled: true } : {}),
            };
          },
          (value) => {
            try {
              return decodeShellStreamItem(value);
            } catch {
              return value as any;
            }
          },
          (item) => {
            if ("sequence" in item && typeof item.sequence === "number") {
              lastSeenSequence = item.sequence;
            } else if (
              "kind" in item &&
              item.kind === "snapshot" &&
              "snapshot" in item &&
              typeof (item.snapshot as any)?.snapshotSequence === "number"
            ) {
              lastSeenSequence = (item.snapshot as any).snapshotSequence;
            }
            callback(item);
          },
          (error) => {
            console.error("Shell subscription error:", error);
          },
        );
      },
      subscribeCommandOutput: (input, callback, onError) =>
        transport.subscribeRpc(
          ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
          () => input,
          Schema.decodeUnknownSync(OrchestrationV2CommandOutputFrame),
          callback,
          onError,
        ),
      subscribePromptSuggestion: (input, callback) =>
        transport.subscribeRpc(
          ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
          () => input,
          Schema.decodeUnknownSync(OrchestrationV2PromptSuggestionUpdate),
          callback,
          () => callback({ suggestion: null }),
        ),
      subscribeThread: (input, callback, options) => {
        let lastSeenSequence: number | undefined =
          "afterSequence" in input && typeof input.afterSequence === "number"
            ? input.afterSequence
            : undefined;
        const threadId = "threadId" in input ? input.threadId : undefined;
        if (!threadId) return () => {};
        let isFirst = true;
        let stopped = false;
        let recovering = false;
        let generation = 0;
        let unsubscribe: (() => void) | undefined;
        const messageText = new Map<MessageId, string>();
        const checkpointFiles = new Map<CheckpointId, OrchestrationV2Checkpoint["files"]>();
        const subagents = new Map<NodeId, Pick<OrchestrationV2Subagent, "prompt" | "result">>();
        const versions = new Map<string, number>();
        const remember = <K, V>(cache: Map<K, V>, key: K, value: V) => {
          cache.delete(key);
          cache.set(key, value);
          if (cache.size > 32) cache.delete(cache.keys().next().value!);
        };
        const clear = () => {
          messageText.clear();
          checkpointFiles.clear();
          subagents.clear();
          versions.clear();
        };
        const source = {
          messageText: (id: MessageId) => messageText.get(id),
          checkpointFiles: (id: CheckpointId) => checkpointFiles.get(id),
          subagent: (id: NodeId) => subagents.get(id),
        };
        const rememberSubagent = (
          record: Pick<OrchestrationV2Subagent, "id" | "prompt" | "result">,
          sequence: number,
        ) => {
          remember(subagents, record.id, { prompt: record.prompt, result: record.result });
          remember(versions, `subagent:${record.id}`, sequence);
        };
        const sourceMatches = (payload: object, key: string | null) =>
          !hasOmittedBodies(payload) ||
          (key !== null &&
            "bodySourceSequence" in payload &&
            typeof payload.bodySourceSequence === "number" &&
            versions.get(key) === payload.bodySourceSequence);
        const recover = () => {
          // Suppress the incomplete event and all late callbacks from this subscription.
          generation++;
          recovering = true;
          lastSeenSequence = undefined;
          clear();
          const cancel = unsubscribe;
          cancel?.();
          queueMicrotask(() => {
            if (!cancel) unsubscribe?.();
            if (!stopped) start();
          });
        };
        const start = () => {
          const currentGeneration = ++generation;
          unsubscribe = transport.subscribeRpc(
            ORCHESTRATION_V2_WS_METHODS.subscribeThread,
            () => {
              if (!isFirst) options?.onResubscribe?.();
              isFirst = false;
              const resume = {
                threadId,
                ...(lastSeenSequence !== undefined ? { afterSequence: lastSeenSequence } : {}),
              };
              if (stockT3) return resume;
              return {
                ...resume,
                ...("requestCompletionMarker" in input &&
                  input.requestCompletionMarker && { requestCompletionMarker: true }),
                // A new subscriber resuming a persisted projection has no retained wire bodies.
                acceptDedupedBodies: !recovering && input.afterSequence === undefined,
                acceptVersionedLiveBodies: !recovering && input.afterSequence === undefined,
                acceptBoundedSnapshot: recovering
                  ? false
                  : "acceptBoundedSnapshot" in input
                    ? input.acceptBoundedSnapshot
                    : true,
              };
            },
            (value) => {
              try {
                return decodeThreadStreamItem(value);
              } catch {
                return value as OrchestrationV2ThreadStreamItem;
              }
            },
            (item) => {
              if (stopped || currentGeneration !== generation) return;
              if (item.kind === "snapshot") {
                const projection = restoreSnapshotBodies(item.projection);
                if (
                  projection.turnItems.some(hasOmittedBodies) ||
                  projection.visibleTurnItems.some((row) => hasOmittedBodies(row.item)) ||
                  projection.subagents.some(hasOmittedBodies)
                ) {
                  if (!recovering) recover();
                  else console.error(`Thread snapshot contains unresolved bodies for ${threadId}`);
                  return;
                }
                clear();
                for (const message of projection.messages) {
                  remember(messageText, message.id, message.text);
                  remember(versions, `message:${message.id}`, item.snapshotSequence);
                }
                for (const checkpoint of projection.checkpoints) {
                  remember(checkpointFiles, checkpoint.id, checkpoint.files);
                  remember(versions, `checkpoint:${checkpoint.id}`, item.snapshotSequence);
                }
                for (const record of projection.subagents)
                  rememberSubagent(record, item.snapshotSequence);
                lastSeenSequence = item.snapshotSequence;
                callback({ ...item, projection });
                return;
              }
              if (item.kind === "event") {
                if (lastSeenSequence !== undefined && item.sequence <= lastSeenSequence) return;
                const { event } = item;
                if (event.type === "subagent.updated" || event.type === "turn-item.updated") {
                  const key =
                    event.type === "subagent.updated"
                      ? `subagent:${event.payload.id}`
                      : turnItemBodySourceKey(event.payload);
                  if (!sourceMatches(event.payload, key)) {
                    recover();
                    return;
                  }
                  const payload = stripBodySourceSequence(
                    event.type === "subagent.updated"
                      ? restoreSubagentBodies(event.payload, subagents.get(event.payload.id))
                      : restoreTurnItemBodies(event.payload, source),
                  );
                  if (hasOmittedBodies(payload)) {
                    recover();
                    return;
                  }
                  lastSeenSequence = item.sequence;
                  if (event.type === "subagent.updated") {
                    const restored = payload as OrchestrationV2Subagent;
                    rememberSubagent(restored, item.sequence);
                    callback({ ...item, event: { ...event, payload: restored } });
                  } else
                    callback({
                      ...item,
                      event: { ...event, payload: payload as typeof event.payload },
                    });
                  return;
                }
                if (event.type === "message.updated") {
                  remember(messageText, event.payload.id, event.payload.text);
                  remember(versions, `message:${event.payload.id}`, item.sequence);
                } else if (event.type === "checkpoint.captured") {
                  remember(checkpointFiles, event.payload.id, event.payload.files);
                  remember(versions, `checkpoint:${event.payload.id}`, item.sequence);
                }
              }
              if ("sequence" in item)
                lastSeenSequence = Math.max(lastSeenSequence ?? 0, item.sequence);
              callback(item);
            },
            (error) => {
              if (!stopped && currentGeneration === generation)
                console.error(`Thread subscription error for ${threadId}:`, error);
            },
          );
        };
        start();
        return () => {
          stopped = true;
          generation++;
          clear();
          unsubscribe?.();
        };
      },
    },
    persistence: {
      getClientSettings: async () => null,
      setClientSettings: async () => {},
    } as any,
    assets: {
      createUrl: async (input) => {
        const result = await transport.request<AssetCreateUrlResult>(
          WS_METHODS.assetsCreateUrl,
          input,
        );
        return { ...result, relativeUrl: transport.resolveHttpUrl(result.relativeUrl) };
      },
      createAttachmentUploadUrl: async (input) => {
        const result = await transport.request<
          import("@tabs/contracts").AttachmentCreateUploadUrlResult
        >(WS_METHODS.attachmentsCreateUploadUrl, input);
        return { ...result, relativeUrl: transport.resolveHttpUrl(result.relativeUrl) };
      },
      deletePendingAttachment: (input) => transport.request(WS_METHODS.attachmentsDelete, input),
      persistChatAttachments: (input) =>
        transport.request(WS_METHODS.assetsPersistChatAttachments, input),
    },
    issueTrackers: {
      list: () => transport.request(WS_METHODS.issueTrackersList, {}),
      connect: (input) => transport.request(WS_METHODS.issueTrackersConnect, input),
      bindProject: (input) => transport.request(WS_METHODS.issueTrackersBindProject, input),
    },
    issues: {
      trackers: (input) => transport.request(WS_METHODS.issuesTrackers, input),
      connectLinear: (input) => transport.request(WS_METHODS.issuesConnectLinear, input),
      list: (input) => transport.request(WS_METHODS.issuesList, input),
      resolveUrl: (input) => transport.request(WS_METHODS.issuesResolveUrl, input),
      detail: (input) => transport.request(WS_METHODS.issuesDetail, input),
      linkedThreads: (input) => transport.request(WS_METHODS.issuesLinkedThreads, input),
      comments: (input) => transport.request(WS_METHODS.issuesComments, input),
      candidates: (input) => transport.request(WS_METHODS.issuesCandidates, input),
      templates: (input) => transport.request(WS_METHODS.issuesTemplates, input),
      create: (input) => transport.request(WS_METHODS.issuesCreate, input),
      update: (input) => transport.request(WS_METHODS.issuesUpdate, input),
      comment: (input) => transport.request(WS_METHODS.issuesComment, input),
      setState: (input) => transport.request(WS_METHODS.issuesSetState, input),
      setReaction: (input) => transport.request(WS_METHODS.issuesReact, input),
    },
    sourceControl: {
      starred: (input: SourceControlStarredInput) =>
        transport.request(WS_METHODS.sourceControlStarred, input),
      star: (input: SourceControlStarredInput) =>
        transport.request(WS_METHODS.sourceControlStar, input),
      signInStart: (input: SourceControlSignInInput) =>
        transport.request(WS_METHODS.sourceControlSignInStart, input),
      signInWait: (input: SourceControlSignInFlowInput) =>
        transport.request(WS_METHODS.sourceControlSignInWait, input, { timeoutMs: null }),
      signInCancel: (input: SourceControlSignInFlowInput) =>
        transport.request(WS_METHODS.sourceControlSignInCancel, input),
      appAccess: (input: SourceControlStarredInput) =>
        transport.request(WS_METHODS.sourceControlAppAccess, input),
      lookupRepository: async () => {
        throw new Error("Unsupported in web");
      },
      cloneRepository: async () => {
        throw new Error("Unsupported in web");
      },
      publishRepository: (input: SourceControlPublishRepositoryInput) =>
        transport.request<SourceControlPublishRepositoryResult>(
          WS_METHODS.sourceControlPublishRepository,
          input,
          { timeoutMs: 180_000 },
        ),
    } as any,
    vcs: {
      listRefs: async (input: VcsListRefsInput) => {
        if (!stockT3) return { refs: [], activeRef: null };
        const result = await transport.request(WS_METHODS.vcsListRefs, input);
        return Schema.decodeUnknownSync(VcsListRefsResult)(result);
      },
      createWorktree: async () => ({ path: "", branch: "" }),
      removeWorktree: async () => {},
      createRef: async (input: VcsCreateRefInput) =>
        Schema.decodeUnknownSync(VcsCreateRefResult)(
          await transport.request(WS_METHODS.vcsCreateRef, input),
        ),
      switchRef: async (input: VcsSwitchRefInput) =>
        Schema.decodeUnknownSync(VcsSwitchRefResult)(
          await transport.request(WS_METHODS.vcsSwitchRef, input),
        ),
      init: async () => {},
      pull: async () => ({ success: true }),
      refreshStatus: async (input: VcsStatusInput) => {
        if (!stockT3) return { clean: true, changes: [] };
        const status = await transport.request(WS_METHODS.vcsRefreshStatus, {
          cwd: input.cwd,
          localOnly: true,
        });
        return Schema.decodeUnknownSync(VcsStatusResult)(status);
      },
      onStatus: () => () => {},
      refreshBranch: async (input: VcsStatusInput) => {
        if (await supportsBranchStatus())
          await transport.request(WS_METHODS.vcsRefreshBranch, input);
      },
      onBranch: (
        input: VcsStatusInput,
        callback: (status: VcsBranchStatus) => void,
        onError: (error: Error) => void = () => undefined,
      ) => {
        let canceled = false;
        let unsubscribe: (() => void) | undefined;
        void supportsBranchStatus()
          .then((supported) => {
            if (canceled || !supported) return;
            unsubscribe = transport.subscribeRpc(
              WS_METHODS.subscribeVcsBranch,
              () => input,
              Schema.decodeUnknownSync(VcsBranchStatus),
              callback,
              onError,
            );
          })
          .catch((error) => {
            if (!canceled) onError(error instanceof Error ? error : new Error(String(error)));
          });
        return () => {
          canceled = true;
          unsubscribe?.();
        };
      },
    } as any,
    review: {
      getDiffPreview: (input) => transport.request(WS_METHODS.reviewGetDiffPreview, input),
      getBranchCommits: (input) => transport.request(WS_METHODS.reviewGetBranchCommits, input),
    },
    device: {
      mediaOrigin: () => new URL(transport.resolveHttpUrl("/")).origin,
      authorizeMediaUrl: (url) => transport.authorizeDeviceMedia(url),
      list: (input) => transport.request(WS_METHODS.deviceList, input),
      configure: (input) => transport.request(WS_METHODS.deviceConfigure, input),
      testHost: (input) => transport.request(WS_METHODS.deviceTestHost, input),
      open: (input) => transport.request(WS_METHODS.deviceOpen, input, { timeoutMs: null }),
      close: (input) => transport.request(WS_METHODS.deviceClose, input),
      shutdown: (input) => transport.request(WS_METHODS.deviceShutdown, input),
      detail: (input) => transport.request(WS_METHODS.deviceDetail, input),
      action: (input) => transport.request(WS_METHODS.deviceAction, input),
      comparison: (input) =>
        transport.request(
          WS_METHODS.deviceComparison,
          input,
          input.action === "sourceTap" ? { connectedOnly: true } : undefined,
        ),
      subscribe: (callback, onError) =>
        transport.subscribeRpc(
          WS_METHODS.subscribeDeviceState,
          () => ({}),
          Schema.decodeUnknownSync(DeviceServiceStateSchema),
          callback,
          onError,
        ),
    },
    preview: {
      open: (input) => transport.request(WS_METHODS.previewOpen, input),
      navigate: (input) => transport.request(WS_METHODS.previewNavigate, input),
      resize: (input) => transport.request(WS_METHODS.previewResize, input),
      adjust: (input) => transport.request(WS_METHODS.previewAdjust, input),
      clearProfile: async (input) => {
        const bridge = window.desktopBridge;
        if (!bridge?.clearBrowserProfileData) {
          throw new Error("Browser profile data can only be cleared in the desktop app.");
        }
        await bridge.clearBrowserProfileData(input);
      },
      reportProfiles: (input) => transport.request(WS_METHODS.previewReportProfiles, input),
      stopLocalServer: (input) => transport.request(WS_METHODS.previewStopLocalServer, input),
      refresh: (input) => transport.request(WS_METHODS.previewRefresh, input),
      close: (input) => transport.request(WS_METHODS.previewClose, input),
      list: (input) => transport.request(WS_METHODS.previewList, input),
      reportStatus: (input) => transport.request(WS_METHODS.previewReportStatus, input),
      getWorkflowResult: (input) => transport.request(WS_METHODS.previewGetWorkflowResult, input),
      getFigmaCanvasResult: (input) =>
        transport.request(WS_METHODS.previewGetFigmaCanvasResult, input),
      partnerCenterConnection: (input) =>
        transport.request(WS_METHODS.previewPartnerCenterConnection, input),
      automation: {
        connect: (input, callback, options) => {
          let subscribed = false;
          let stop: (() => void) | undefined;
          let retry: ReturnType<typeof setTimeout> | undefined;
          const decode = Schema.decodeUnknownSync(PreviewAutomationStreamEvent);
          const connect = () => {
            stop = transport.subscribeRpc(
              WS_METHODS.previewAutomationConnect,
              () => {
                if (subscribed) options?.onResubscribe?.();
                subscribed = true;
                return input;
              },
              decode,
              callback,
              (error) => {
                options?.onDisconnect?.();
                console.error("Preview automation stream failed:", error);
              },
              () => {
                // A timed-out request can retire the host without closing its socket.
                options?.onDisconnect?.();
                stop?.();
                retry = setTimeout(connect, 250);
              },
              options?.onDisconnect,
            );
          };
          connect();
          return () => {
            clearTimeout(retry);
            stop?.();
          };
        },
        respond: (input) => transport.request(WS_METHODS.previewAutomationRespond, input),
        authorizeDeviceScreenshot: (input) =>
          transport.request(WS_METHODS.previewAutomationAuthorizeDeviceScreenshot, input),
        focusHost: (input) => transport.request(WS_METHODS.previewAutomationFocusHost, input),
      },
      onEvent: (callback, options) =>
        subscribePreviewStream(
          WS_METHODS.subscribePreviewEvents,
          () => ({}),
          Schema.decodeUnknownSync(PreviewEvent),
          callback,
          options,
        ),
      subscribePorts: (callback, options) =>
        subscribePreviewStream(
          WS_METHODS.subscribeDiscoveredLocalServers,
          () => ({}),
          Schema.decodeUnknownSync(DiscoveredLocalServerList),
          callback,
          options,
        ),
    },
    agentSessions: {
      scan: () => transport.request(WS_METHODS.agentSessionsScan, {}),
      import: (input) => transport.request(WS_METHODS.agentSessionsImport, input),
    },
    threadHandoff: {
      options: (input) => transport.request(WS_METHODS.threadHandoffOptions, input),
      start: (input) => transport.request(WS_METHODS.threadHandoffStart, input),
      cancel: (input) =>
        transport.request(WS_METHODS.threadHandoffCancel, input).then(() => undefined),
      adopt: (input) =>
        transport.request(WS_METHODS.threadHandoffAdopt, input).then(() => undefined),
      subscribe: (input, callback, onError) => {
        const decode = Schema.decodeUnknownSync(ThreadHandoffLiveSnapshot);
        return transport.subscribeRpc(
          WS_METHODS.threadHandoffSubscribe,
          () => input,
          decode,
          callback,
          onError ?? ((error) => console.error("Thread handoff subscription failed:", error)),
        );
      },
    },
  };

  apiProviderUpdates.set(api, {
    listeners: activeProvidersUpdatedListeners,
    latest: () => (streamConfig ? { providers: streamConfig.providers } : null),
  });
  if (singleton) instance = { api, transport };
  return api;
}
