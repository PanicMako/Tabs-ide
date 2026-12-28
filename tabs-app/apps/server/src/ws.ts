import { CommandOutputHub } from "./orchestration-v2/CommandOutputHub.ts";
import { listLocalCommitModels } from "./textGeneration/LocalCommitDraft.ts";
import * as TextGenerators from "./textGeneration/TextGenerators.ts";
import { checkOtlpEndpoint } from "./observability/OtlpEndpointCheck.ts";
import { resolveProjectSettings } from "@tabs/shared/projectSettings";
import { makeMcpSignIn } from "./providerMcp/McpSignIn.ts";
import { makeMcpAppRequests } from "./mcpApps/McpAppRequests.ts";
import { reviewWorkflow } from "./pullRequest/ReviewWorkflow.ts";
import { reviewEvidence } from "./pullRequest/ReviewEvidence.ts";
import { readThreadFamilyPage } from "./orchestration-v2/ThreadFamilyQuery.ts";
import {
  readPartnerCenterConnection,
  writePartnerCenterConnection,
} from "./mcp/toolkits/browserWorkflow/partnerCenterConnection.ts";
import {
  BrowserWorkflowError,
  reconcileBrowserWorkflowSubmission,
  resolveBrowserWorkflowPending,
  readBrowserWorkflowResult,
} from "./mcp/toolkits/browserWorkflow/workflow.ts";
import { figmaCanvasJournal } from "./mcp/toolkits/figmaCanvas/journal.ts";
import { isDeepStrictEqual } from "node:util";
import { readThreadLinkMetadata, readThreadTitles } from "./orchestration-v2/ThreadTitleQuery.ts";
import { readWorktreeThreadIds } from "./orchestration-v2/WorktreeThreadQuery.ts";
import type {
  OrchestrationV2ForceStopThreadInput,
  OrchestrationV2ThreadStreamItem,
} from "@tabs/contracts";
import * as nodePath from "node:path";
import { deepSeekHarnessHome } from "./provider/deepSeekProfiles";
import { dedupeSnapshotBodies } from "@tabs/shared/orchestrationV2DedupedBodies";
import {
  omitProviderWorkspaceSnapshots,
  scopedProviderWorkspaceSnapshots,
} from "@tabs/shared/providerWorkspaceSnapshots";
import { makeWorkspaceCompatibilityHandlers } from "./workspaceCompatibilityHandlers.ts";
import { makeGitCore } from "./git/Layers/GitCore.ts";
import { GitEnvironment } from "./git/Services/GitEnvironment.ts";
import { GitEnvironmentLive } from "./git/Layers/GitEnvironment.ts";
import { GitCommandError as LegacyGitCommandError } from "./git/Errors.ts";
import {
  BrowserWorkflowResultError,
  BrowserWorkflowReceipt,
  BrowserWorkflowRpcGroup,
  CoreWsRpcGroup,
  FigmaCanvasResultError,
  type FigmaCanvasResultInput,
  TeammatesRpcGroup,
  RelayNotebookRpcGroup,
  TerminalInputDeclineRpcGroup,
  TerminalInputReviewRpcGroup,
  PullRequestsRpcGroup,
  PullRequestReviewRpcGroup,
  PreviewControlsRpcGroup,
  TerminalObservationRpcGroup,
  VcsBranchRpcGroup,
  ThreadFindRpcGroup,
  ThreadHandoffRpcGroup,
  ThreadForceStopRpcGroup,
  ClaudeWorkflowStopRpcGroup,
  PromptSuggestionRpcGroup,
  ObservabilityRpcGroup,
  TextGeneratorCatalogRpcGroup,
  WorkflowRequestError,
  WorkflowsRpcGroup,
  IssuesRpcGroup,
  TestingWsRpcGroup,
  WorkspaceCompatibilityRpcGroup,
  SourceControlAccountRpcGroup,
  WorkspaceFoldersRpcGroup,
  ProviderMcpSignInRpcGroup,
  McpAppsRpcGroup,
  ProviderAuthMethodRpcGroup,
} from "@tabs/contracts";
import { TestingRuntime } from "./testing/TestingRuntime.ts";
import { testingRpcHandlers } from "./testing/TestingRpcHandlers.ts";
import {
  OrchestrationDispatchCommandError,
  PullRequestOperationError,
  ThreadHandoffError,
  type ThreadPullRequestKey,
} from "@tabs/contracts";
import * as Crypto from "effect/Crypto";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ThreadHandoff from "./peer/handoff/ThreadHandoff.ts";
import * as ThreadHandoffStore from "./peer/handoff/ThreadHandoffStore.ts";
import { makeClaudeWorkflowStop } from "./orchestration-v2/ClaudeWorkflowStop.ts";
import { makeSubagentStop } from "./orchestration-v2/SubagentStop.ts";
import * as EffectOutbox from "./orchestration-v2/EffectOutbox.ts";

import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Base64 from "@tabs/shared/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { rpcInitialItems } from "./rpcInitialItems.ts";
import { subscribeChatGptHandoff } from "./provider/CodexChatGptHandoff.ts";
import { subscribeCodexAuthCallback } from "./provider/CodexAuthCallback.ts";
import {
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL,
  AcpRegistryOperationError,
  CommandId,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  NativeComputerError,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  type PreviewReportProfilesInput,
  type AuthEnvironmentScope,
  type ScheduledTaskListResult,
  textGeneratorForSelection,
  AuthSessionId,
  ClientConnectionMethod,
  ClientDeviceType,
  ClientOs,
  ClientSurface,
  ClientWebDeployment,
  type DiscoveredLocalServerList,
  DeviceComparisonError,
  type EditorId,
  type FileManagerRevealKind,
  type OrchestrationClientOrigin,
  type OrchestrationV2Command,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  MessageId,
  type AcpRegistryImportSessionInput,
  type AcpRegistryDeleteSessionInput,
  type AcpRegistryDisableProviderInput,
  type AcpRegistryListProvidersInput,
  type AcpRegistryListSessionsInput,
  type AcpRegistrySetProviderInput,
  OrchestrationGetFullThreadDiffError,
  OrchestrationSearchThreadsError,
  OrchestrationGetTurnDiffError,
  ORCHESTRATION_V2_WS_METHODS,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  isLiveSubagentShell,
  isListedThreadLineage,
  OrchestrationV2ThreadFindError,
  OrchestrationV2ThreadLaunchError,
  OrchestrationV2ReconcileIntakeError,
  OrchestrationV2RecordCancellationIntentError,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type ApplicationStoredEvent,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  type ProjectMutation,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  ProjectMutationError,
  AgentFeedbackRequestError,
  ProviderUploadFeedbackError,
  ProviderSetupError,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  ServerSelfUpdateError,
  type ServerSelfUpdateProgressEvent,
  type ServerConfig as ClientServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  type FilesystemBrowseFailure,
  FilesystemBrowseError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  ChatAttachmentId,
  PersistChatAttachmentsError,
  type PersistChatAttachmentsInput,
  RpcClientId,
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  ThreadId,
  TerminalAgentInputReviewUnavailableError,
  type TerminalAttachStreamEvent,
  type TerminalError,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  type PullRequestRef,
  WorkspaceFoldersError,
  type WorkspaceListFoldersInput,
  type WorkspaceScanFoldersInput,
  type WorkspaceAddTaskFolderRepositoryInput,
  type WorkspaceCreateTaskFolderInput,
  type WorkspaceTaskFolderInput,
  TaskFolderError,
  WS_METHODS,
  WsRpcGroup,
} from "@tabs/contracts";
import { resolveServerBackgroundActivitySettings } from "@tabs/shared/backgroundActivitySettings";
import { cliArchivePlatformKey } from "@tabs/shared/cliRelease";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/unstable/http";
import { RpcSerialization, RpcServer } from "effect/unstable/rpc";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import * as SecretCheck from "./secrets/SecretCheck.ts";
import * as ComputerUse from "./computerUse/ComputerUseService.ts";
import { readCodexComputerCheck } from "./mcp/McpProviderSession.ts";
import * as NativeChildWorkQuery from "./orchestration-v2/NativeChildWorkQuery.ts";
import * as ThreadManagementService from "./orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";
import * as ThreadMessageIntake from "./orchestration-v2/ThreadMessageIntake.ts";
import * as CancellationIntentStore from "./orchestration-v2/CancellationIntentStore.ts";
import * as OrchestrationCommandReceipts from "./persistence/OrchestrationCommandReceipts.ts";
import * as IdAllocator from "./orchestration-v2/IdAllocator.ts";
import * as Workflows from "./workflows/Workflows.ts";
import { makeWorkflowCliHandlers } from "./workflows/WorkflowCliRpc.ts";
import * as WorkflowRuntime from "./workflows/WorkflowRuntime.ts";
import * as ScheduledTasks from "./scheduledTasks/ScheduledTaskService.ts";
import { makeTeammatesHandlers } from "./teammates/teammatesHandlers.ts";
import { makeRelayNotebookHandlers } from "./relayNotebook/relayNotebookHandlers.ts";
import * as AgentFeedback from "./feedback/AgentFeedback.ts";
import * as SecretRequests from "./secrets/SecretRequests.ts";
import {
  archivedShellStreamItemFromThreadShell,
  buildActiveShellSnapshot,
  coalesceShellApplicationEvents,
  coalesceStoredThreadEvents,
  composeShellStreamWithEnrichment,
  dedupeShellEnrichment,
  loadOlderSettledThreadsPage,
  shellSnapshotForSubscriber,
  shellStreamItemFromEnrichmentRefresh,
  shellStreamItemFromThreadShell,
  shellStreamItemsFromInitialSnapshot,
  shellStreamItemsFromResumeSnapshot,
  shouldPublishShellApplicationEvent,
  skipUnchangedThreadShells,
  toShellApplicationEvent,
  type ShellApplicationEvent,
} from "./orchestration-v2/ShellStream.ts";
import { shellReplayFromChanges } from "./orchestration-v2/ShellChangeLog.ts";
import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "./orchestration-v2/ProjectionStore.ts";
import { bufferLiveStream } from "./orchestration-v2/LiveStreamBudget.ts";
import { coalesceThreadLiveStream } from "./orchestration-v2/ThreadLiveEventCoalescer.ts";
import {
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  threadReplayEncodedBytes,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
} from "./orchestration-v2/ThreadStream.ts";
import {
  buildBoundedThreadProjection,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "./orchestration-v2/threadHistoryPaging.ts";
import {
  projectDomainEventForWire,
  projectThreadProjectionForWire,
  makeLiveBodyDeduper,
} from "./orchestration-v2/WireProjection.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import { makeDatabaseStorage } from "./persistence/DatabaseStorage.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import { userFacingDispatchErrorMessage } from "./orchestration-v2/UserFacingErrors.ts";
import {
  observeRpcEffect,
  observeRpcStream,
  observeRpcStreamEffect,
} from "./observability/RpcInstrumentation.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import * as ProviderInstanceRegistry from "./provider/ProviderInstanceRegistry.ts";
import { disallowedDriverReason } from "./policy/managedProviders.ts";
import * as AcpRegistrySupport from "./provider/acp/AcpRegistrySupport.ts";
import * as AcpRegistryRuntimeCoordinator from "./provider/acp/AcpRegistryRuntimeCoordinator.ts";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as ProviderMaintenance from "./provider/providerMaintenance.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import * as ProviderAuthService from "./provider/ProviderAuthService.ts";
import { makeProviderInstallation } from "./provider/providerInstallation.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import { loadStandaloneReleaseTracks } from "./cloud/standaloneReleaseTracks.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as ServerSettings from "./serverSettings.ts";
import { providerAccountVersions } from "./provider/ProviderAccountEdit.ts";
import { withMobileSettings } from "./mobileSettingsProtocol.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { terminalOutputStream, withTerminalOutputWindow } from "./terminal/OutputProtocol.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import * as DeviceService from "./device/DeviceService.ts";
import * as SessionSearch from "./sessionSearch/SessionSearchService.ts";
import { remoteSshDeviceHosts } from "./device/localSshDeviceHost.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import { attachmentRelativePath, queuedAttachmentId } from "./attachmentStore.ts";
import { parseBase64DataUrl } from "./imageMime.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import { makeProjectTransfer } from "./project/ProjectTransfer.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import { listWorkspaceFolders, scanWorkspaceFolders } from "./workspace/WorkspaceFolders.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import { readWorkflowScript } from "./orchestration-v2/workflowScriptQuery.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import { makeCheckoutGuard } from "./git/checkoutGuard.ts";
import { refreshPushedPullRequests } from "./git/refreshPushedPullRequests.ts";
import { linkCreatedPullRequest } from "./git/linkCreatedPullRequest.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as PullRequestReviewGuideService from "./pullRequest/PullRequestReviewGuideService.ts";
import { ScratchThreadPromotion } from "./project/ScratchThreadPromotion.ts";
import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";
import { projectMutationOperation } from "./project/ProjectMutation.ts";
import * as ProjectSetupScriptRunner from "./project/ProjectSetupScriptRunner.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as DirectEndpoints from "./environment/DirectEndpoints.ts";
import * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { requiredScopeForDeviceList, rpcAuthorizationError } from "./auth/RpcAuthorization.ts";
import * as RpcAuthorization from "./auth/RpcAuthorization.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import { isActiveUsageReport } from "./telemetry/UsageEvents.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as TriageService from "./diagnostics/TriageSession.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import { listLinkedPullRequestThreads } from "./pullRequest/linkedThreads.ts";
import { pullRequestSyncKey } from "./pullRequest/pullRequestSyncKey.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { listLinkedIssueThreads } from "./issue/linkedThreads.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as IssueService from "./issue/IssueService.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import { githubRepositoryStar } from "./sourceControl/GitHubRepositoryStar.ts";
import * as GitHubRepositorySignIn from "./sourceControl/GitHubRepositorySignIn.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "./auth/http.ts";
import * as RelayClient from "@tabs/shared/relayClient";
import { sameUsageLimitCommandCoverage, withUsageLimitsCommands } from "@tabs/shared/usageLimits";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import * as AgentSessionImporter from "./project/AgentSessionImporter.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import { usageSourceProtocol } from "./usage/usageSourceProtocol.ts";

const CONFIG_DISCOVERY_TIMEOUT = Duration.seconds(5);
/**
 * Editor discovery budget for the subscription snapshot. That stream re-sends
 * the editors once the shared scan lands (`withLateEditorConfig`), so the first
 * config never waits seconds on a busy host's PATH walk to paint the app.
 */
export const SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT = Duration.millis(300);
const isProviderUploadFeedbackError = Schema.is(ProviderUploadFeedbackError);

const resolveDiscoveryForConfig = <A, E, R>(
  discovery: Effect.Effect<A, E, R>,
  onTimeout: () => A,
  timeout: Duration.Input = CONFIG_DISCOVERY_TIMEOUT,
) => discovery.pipe(Effect.timeoutOption(timeout), Effect.map(Option.getOrElse(onTimeout)));

export const resolveAvailableEditorsForConfig = <A, E, R>(
  discovery: Effect.Effect<ReadonlyArray<A>, E, R>,
  timeout: Duration.Input = CONFIG_DISCOVERY_TIMEOUT,
) => resolveDiscoveryForConfig(discovery, () => [], timeout);

const resolveFileManagerRevealKindForConfig = <E, R>(
  discovery: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
  timeout: Duration.Input = CONFIG_DISCOVERY_TIMEOUT,
) => resolveDiscoveryForConfig(discovery, () => undefined, timeout);

type EditorDiscovery = Pick<
  ExternalLauncher.ExternalLauncher["Service"],
  "resolveAvailableEditors" | "resolveFileManagerRevealKind"
>;

// The config fields that follow from which editors are installed.
const resolveEditorConfig = <E, R>(
  availableEditors: ReadonlyArray<EditorId>,
  revealKind: Effect.Effect<FileManagerRevealKind | undefined, E, R>,
) =>
  Effect.gen(function* () {
    const fileManagerRevealKind = availableEditors.includes("file-manager")
      ? yield* revealKind
      : undefined;
    return {
      availableEditors,
      ...(fileManagerRevealKind === undefined
        ? {}
        : {
            shellRevealInFileManager: true,
            shellRevealInFileManagerKind: fileManagerRevealKind,
          }),
    };
  });

/**
 * Live config updates that follow a snapshot of `config`. A busy host can
 * outlast the snapshot's discovery timeouts, which send no editors, or no
 * reveal kind for the file manager. The scan keeps running, so once it lands
 * this resends the config: clients replace theirs on any snapshot. The resent
 * config is folded from the live updates already sent, so it cannot roll back
 * a change that landed while the scan ran.
 */
export const withLateEditorConfig = <E, R>(
  config: ClientServerConfig,
  liveUpdates: Stream.Stream<ServerConfigStreamEvent, E, R>,
  launcher: EditorDiscovery,
) => {
  const lateEditorConfig = Stream.fromEffect(launcher.resolveAvailableEditors()).pipe(
    Stream.filter(
      (editors) =>
        editors.join() !== config.availableEditors.join() ||
        (editors.includes("file-manager") && config.shellRevealInFileManagerKind === undefined),
    ),
    // Unbounded, unlike the snapshot: the reveal-kind probe is not shared, so
    // a timeout here would cancel a probe that outlasts it every time.
    Stream.mapEffect((editors) =>
      resolveEditorConfig(editors, launcher.resolveFileManagerRevealKind()),
    ),
    Stream.filter(
      (editorConfig) =>
        editorConfig.availableEditors.join() !== config.availableEditors.join() ||
        editorConfig.shellRevealInFileManagerKind !== config.shellRevealInFileManagerKind,
    ),
    Stream.map((editorConfig) => ({ type: "editorsResolved" as const, editorConfig })),
  );

  return Stream.merge(liveUpdates, lateEditorConfig).pipe(
    Stream.mapAccum(
      (): ClientServerConfig => config,
      (current, event): readonly [ClientServerConfig, ReadonlyArray<ServerConfigStreamEvent>] => {
        switch (event.type) {
          case "editorsResolved": {
            const {
              availableEditors: _editors,
              shellRevealInFileManager: _reveal,
              shellRevealInFileManagerKind: _revealKind,
              ...rest
            } = current;
            const next = { ...rest, ...event.editorConfig };
            return [next, [{ version: 1, type: "snapshot", config: next }]];
          }
          case "keybindingsUpdated":
            return [{ ...current, ...event.payload }, [event]];
          case "providerStatuses":
            return [{ ...current, providers: event.payload.providers }, [event]];
          case "settingsUpdated":
            return [{ ...current, settings: event.payload.settings }, [event]];
          case "usageLimitSourcesUpdated":
            return [{ ...current, usageLimitSources: event.payload.sources }, [event]];
          default:
            return [current, [event]];
        }
      },
    ),
  );
};

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

export const persistChatAttachments = Effect.fn("ws.assets.persistChatAttachments")(function* (
  input: PersistChatAttachmentsInput,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.forEach(
    input.attachments.map((attachment, index) => ({ attachment, index })),
    Effect.fn("ws.assets.persistChatAttachment")(function* ({ attachment, index }) {
      const parsed = parseBase64DataUrl(attachment.dataUrl);
      if (parsed === null) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} has an invalid payload.`,
        });
      }
      if (attachment.type === "image" && parsed.mimeType !== attachment.mimeType.toLowerCase()) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} has an invalid image payload.`,
        });
      }
      const bytes = yield* Effect.fromResult(Base64.decode(parsed.base64)).pipe(
        Effect.mapError(
          (cause) =>
            new PersistChatAttachmentsError({
              message: `Attachment ${attachment.name} is not valid base64.`,
              cause,
            }),
        ),
      );
      if (bytes.byteLength !== attachment.sizeBytes) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} size does not match its payload.`,
        });
      }
      const rawId = queuedAttachmentId({
        threadId: input.threadId,
        messageId: input.messageId,
        index,
        bytes,
        attachment,
      });
      if (rawId === null) {
        return yield* new PersistChatAttachmentsError({
          message: "Could not allocate an attachment identifier.",
        });
      }
      const persisted =
        attachment.type === "file"
          ? {
              type: "file" as const,
              id: ChatAttachmentId.make(rawId),
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              source: attachment.source,
            }
          : {
              type: "image" as const,
              id: ChatAttachmentId.make(rawId),
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
              source: attachment.source,
            };
      yield* fileSystem
        .writeFile(path.join(config.attachmentsDir, attachmentRelativePath(persisted)!), bytes)
        .pipe(
          Effect.mapError(
            (cause) =>
              new PersistChatAttachmentsError({
                message: `Could not persist attachment ${attachment.name}.`,
                cause,
              }),
          ),
        );
      return persisted;
    }),
    { concurrency: 2 },
  );
});

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "directory_list_failed",
        ...(error.cwd !== undefined ? { normalizedCwd: error.cwd } : {}),
        detail: error.message,
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return { failure: "read_directory_failed", parentPath: error.parentPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspacePaths.WorkspacePathOutsideRootError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
      };
    case "WorkspaceFilePathEscapeError":
      return {
        failure: "resolved_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    default:
      return unexpectedCompatibilityError(error);
  }
}

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

const ServerWsRpcGroup = WsRpcGroup;
// Bound persisted replay. Larger ranges use the committed shell change log
// when it covers the cursor, or an authoritative snapshot.
// Matches the event store's default page size (DEFAULT_READ_FROM_SEQUENCE_LIMIT).
const SHELL_RESUME_MAX_GAP = 1_000;
// Row count alone does not bound replay memory: a few events with large tool
// payloads can decode to gigabytes. Before replaying, sum the serialized
// payload bytes of the range in SQL and reset with a snapshot past this budget.
const ORCHESTRATION_REPLAY_PAYLOAD_BUDGET_BYTES = 8 * 1024 * 1024;

function toAuthAccessStreamEvent(
  change: PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: change.pairingLink,
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

const isClientSurface = Schema.is(ClientSurface);
const isClientConnectionMethod = Schema.is(ClientConnectionMethod);
const isClientDeviceType = Schema.is(ClientDeviceType);
const isClientOs = Schema.is(ClientOs);
const isClientWebDeployment = Schema.is(ClientWebDeployment);
const MAX_CLIENT_APP_VERSION_LENGTH = 64;
const MAX_CLIENT_BROWSER_LENGTH = 64;
const MAX_CLIENT_DEVICE_MODEL_LENGTH = 80;

export function hasCompatibleOrchestrationProtocol(url: URL): boolean {
  return (
    url.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) ===
    String(ORCHESTRATION_PROTOCOL_VERSION)
  );
}

export const serveSessionWebSocket = <R>(
  session: Pick<EnvironmentAuth.AuthenticatedSession, "sessionId" | "expiresAt">,
  changes: PubSub.Subscription<SessionStore.SessionCredentialChange>,
  socket: Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>,
) =>
  Effect.gen(function* () {
    const wasRemoved = (change: SessionStore.SessionCredentialChange) =>
      change.type === "clientRemoved" && change.sessionId === session.sessionId;
    const queued = yield* PubSub.takeUpTo(changes, Number.POSITIVE_INFINITY);
    if (queued.some(wasRemoved)) return HttpServerResponse.empty({ status: 401 });

    let revoked = PubSub.take(changes).pipe(Effect.repeat({ until: wasRemoved }), Effect.asVoid);
    if (session.expiresAt) {
      const remaining =
        session.expiresAt.epochMilliseconds - (yield* DateTime.now).epochMilliseconds;
      if (remaining <= 0) return HttpServerResponse.empty({ status: 401 });
      revoked = Effect.raceFirst(revoked, Effect.sleep(Duration.millis(remaining)));
    }
    return yield* Effect.raceFirst(revoked.pipe(Effect.as(HttpServerResponse.empty())), socket);
  });

export function shouldUseBoundedThreadSnapshot(input: {
  readonly acceptBoundedSnapshot?: boolean;
}): boolean {
  return input.acceptBoundedSnapshot === true;
}

// Optional client identity announced on the /ws upgrade URL next to wsTicket.
// Lenient by design: absent or malformed values degrade to {} so a connection
// never fails over attribution metadata.
function readClientConnectionOrigin(
  request: HttpServerRequest.HttpServerRequest,
): OrchestrationClientOrigin {
  const url = HttpServerRequest.toURL(request);
  if (Option.isNone(url)) {
    return {};
  }
  const surface = url.value.searchParams.get("clientSurface");
  const appVersion = url.value.searchParams.get("clientAppVersion")?.trim() ?? "";
  return {
    ...(isClientSurface(surface) ? { surface } : {}),
    ...(appVersion !== "" && appVersion.length <= MAX_CLIENT_APP_VERSION_LENGTH
      ? { appVersion }
      : {}),
  };
}

// Client telemetry stays in this socket's RPC layer. It must not become a
// server-global "current client" because several client types can connect at once.
function readClientAnalyticsProps(request: HttpServerRequest.HttpServerRequest) {
  const url = HttpServerRequest.toURL(request);
  if (Option.isNone(url)) {
    return {};
  }

  const surface = url.value.searchParams.get("clientSurface");
  const appVersion = url.value.searchParams.get("clientAppVersion")?.trim() ?? "";
  const deviceType = url.value.searchParams.get("clientDeviceType");
  const os = url.value.searchParams.get("clientOs");
  const webDeployment = url.value.searchParams.get("clientWebDeployment");
  const browser = url.value.searchParams.get("clientBrowser")?.trim() ?? "";
  const connectionMethod = url.value.searchParams.get("connectionMethod");
  const rawOsMajorVersion = url.value.searchParams.get("clientOsMajorVersion") ?? "";
  const osMajorVersion = Number(rawOsMajorVersion);
  const deviceModel = url.value.searchParams.get("clientDeviceModel")?.trim() ?? "";
  const isMobile = surface === "mobile";
  const hasOsMajorVersion =
    isMobile && rawOsMajorVersion !== "" && Number.isInteger(osMajorVersion) && osMajorVersion > 0;
  const hasDeviceModel =
    isMobile && deviceModel !== "" && deviceModel.length <= MAX_CLIENT_DEVICE_MODEL_LENGTH;

  return {
    ...(isClientSurface(surface) ? { surface } : {}),
    ...(appVersion !== "" && appVersion.length <= MAX_CLIENT_APP_VERSION_LENGTH
      ? { appVersion, clientAppVersion: appVersion }
      : {}),
    ...(isClientOs(os)
      ? {
          clientOs: os,
          ...(isMobile && (os === "iOS" || os === "Android") ? { os } : {}),
        }
      : {}),
    ...(isClientDeviceType(deviceType) ? { clientDeviceType: deviceType } : {}),
    ...(surface === "web" && isClientWebDeployment(webDeployment) ? { webDeployment } : {}),
    ...(surface === "web" && browser !== "" && browser.length <= MAX_CLIENT_BROWSER_LENGTH
      ? { clientBrowser: browser }
      : {}),
    ...(hasOsMajorVersion ? { osMajorVersion, clientOsMajorVersion: osMajorVersion } : {}),
    ...(hasDeviceModel ? { deviceModel, clientDeviceModel: deviceModel } : {}),
    ...(isClientConnectionMethod(connectionMethod) ? { connectionMethod } : {}),
  };
}

const canReplayPersistedRange = Effect.fnUntraced(function* (
  afterSequence: number,
  headSequence: number,
  maxGap: number,
) {
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;

  const replayGap = headSequence - afterSequence;
  if (replayGap < 0 || replayGap > maxGap) {
    return false;
  }
  const stats = yield* applicationEvents.getReplayStats({
    afterSequence,
    throughSequence: headSequence,
  });
  if (stats.rawPayloadBytes > ORCHESTRATION_REPLAY_PAYLOAD_BUDGET_BYTES) {
    yield* Effect.logDebug("orchestration replay over its payload budget", {
      afterSequence,
      headSequence,
      replayGap,
      eventCount: stats.eventCount,
      payloadBytes: stats.rawPayloadBytes,
      payloadBudgetBytes: ORCHESTRATION_REPLAY_PAYLOAD_BUDGET_BYTES,
    });
    return false;
  }
  return true;
});

const enrichProjectShells = Effect.fn("ws.orchestrationV2.enrichProjectShells")(
  (projects: ReadonlyArray<OrchestrationProjectShell>) =>
    Effect.flatMap(ProjectEnrichmentService.ProjectEnrichmentService, (projectEnrichment) =>
      Effect.forEach(
        projects,
        (project) =>
          // Non-blocking: emit with cached identity (or null) and schedule
          // background resolution. subscribeChanges is attached before
          // loadSnapshot, so later identity completions push refreshed
          // shells for multi-env grouping without blocking the initial
          // snapshot or completion marker on slow git probes.
          projectEnrichment.getAvailable(project.workspaceRoot).pipe(
            Effect.map((enrichment) => ({
              project: {
                ...project,
                repositoryIdentity: enrichment.repositoryIdentity,
              },
              repositoryIdentityResolved: enrichment.repositoryIdentityResolved,
            })),
          ),
        { concurrency: 16 },
      ).pipe(
        Effect.map((enriched) => ({
          projects: enriched.map((entry) => entry.project),
          resolvedRepositoryIdentityRoots: enriched
            .filter((entry) => entry.repositoryIdentityResolved)
            .map((entry) => entry.project.workspaceRoot),
        })),
      ),
    ),
);

export const subscribeOrchestrationV2Thread = Effect.fn("ws.orchestrationV2.subscribeThread")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly afterSequence?: number;
    readonly requestCompletionMarker?: boolean;
    readonly acceptBoundedSnapshot?: boolean;
    readonly acceptDedupedBodies?: boolean;
    readonly acceptVersionedLiveBodies?: boolean;
  }) {
    const deduper = makeLiveBodyDeduper(true);
    const projectLiveItem = (item: OrchestrationV2ThreadStreamItem) =>
      input.acceptDedupedBodies && input.acceptVersionedLiveBodies ? deduper(item) : item;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;

    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
    });
    yield* threadManagement.ensureLegacyTranscript(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadProjectionError({
            threadId: input.threadId,
            message: `Failed to hydrate migrated thread ${input.threadId}`,
            cause,
          }),
      ),
    );

    const eventStreamFrom = (afterSequence: number) =>
      threadManagement
        .streamStoredEventsFrom({
          threadId: input.threadId,
          afterSequence,
        })
        .pipe(
          Stream.map((stored) => ({
            kind: "event" as const,
            sequence: stored.sequence,
            event: projectDomainEventForWire(stored.event),
          })),
          coalesceThreadLiveStream,
          Stream.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while streaming orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );

    const loadReplayThrough = (afterSequence: number, throughSequence: number) =>
      applicationEvents
        .readAgentEvents({
          threadId: input.threadId,
          afterSequence,
          throughSequence,
          limit: THREAD_RESUME_MAX_REPLAY_EVENTS + 1,
        })
        .pipe(
          Stream.map((stored) => ({
            kind: "event" as const,
            sequence: stored.sequence,
            event: projectDomainEventForWire(stored.event),
          })),
          Stream.runCollect,
          Effect.map((items) => Array.from(items)),
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while replaying orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );

    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;

    const snapshotThenLive = Effect.fn("ws.orchestrationV2.threadSnapshotThenLive")(function* () {
      const useBoundedSnapshot = shouldUseBoundedThreadSnapshot(input);
      const snapshot = yield* (
        useBoundedSnapshot
          ? threadManagement.getThreadSnapshotWindow(input.threadId, {
              rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
              userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
            })
          : threadManagement.getThreadSnapshot(input.threadId)
      ).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to load orchestration V2 thread ${input.threadId}`,
              cause,
            }),
        ),
      );
      const { snapshotSequence } = snapshot;
      const snapshotItem = useBoundedSnapshot
        ? buildBoundedThreadStreamSnapshot(snapshot)
        : {
            kind: "snapshot" as const,
            snapshotSequence,
            projection: projectThreadProjectionForWire(snapshot.projection),
          };
      return Stream.concat(
        Stream.concat(
          rpcInitialItems([
            input.acceptDedupedBodies
              ? { ...snapshotItem, projection: dedupeSnapshotBodies(snapshotItem.projection) }
              : snapshotItem,
          ]),
          completionMarker,
        ),
        eventStreamFrom(snapshotSequence),
      ).pipe(Stream.map(projectLiveItem));
    });

    // When the client already holds the projection (cached, or loaded over
    // HTTP) it passes that snapshot's sequence, and we resume by replaying
    // persisted events after it instead of re-sending the (potentially
    // multi-KB) snapshot frame over the socket. The event sink subscribes
    // to live events before reading the persisted tail, so no event
    // published during the replay window is lost; overlapping events are
    // deduped by sequence on the client.
    if (input.afterSequence !== undefined) {
      const highWater = yield* applicationEvents.latestAgentSequence(input.threadId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to prepare orchestration V2 thread ${input.threadId} replay`,
              cause,
            }),
        ),
      );
      if (input.afterSequence > highWater) {
        return yield* snapshotThenLive();
      }
      const stats = yield* applicationEvents
        .getAgentReplayStats({
          threadId: input.threadId,
          afterSequence: input.afterSequence,
          throughSequence: highWater,
          maxEvents: THREAD_RESUME_MAX_REPLAY_EVENTS,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed to measure orchestration V2 thread ${input.threadId} replay`,
                cause,
              }),
          ),
        );
      // Bound stored JSON before decoding, then check projected event
      // size separately. Neither byte count is a bound on process memory.
      if (
        stats.eventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
        !isThreadReplayRawPayloadSafe(stats.rawPayloadBytes)
      ) {
        return yield* snapshotThenLive();
      }
      if (stats.hasCreateEvent) {
        const shell = yield* threadManagement.getThreadShell(input.threadId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed to locate recreated orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );
        // A retained creation can belong to a thread already deleted.
        // Only replace its bounded replay when a snapshot can exist.
        if (shell !== null) return yield* snapshotThenLive();
      }
      const replay = yield* loadReplayThrough(input.afterSequence, highWater);
      const plan = decideThreadResume({
        afterSequence: input.afterSequence,
        highWater,
        replayEventCount: replay.length,
        replayEncodedBytes: threadReplayEncodedBytes(replay),
      });
      if (plan.mode === "snapshot") {
        return yield* snapshotThenLive();
      }
      return Stream.concat(
        Stream.concat(rpcInitialItems(replay), completionMarker),
        eventStreamFrom(highWater),
      ).pipe(Stream.map(projectLiveItem));
    }

    return yield* snapshotThenLive();
  },
);

export const subscribeOrchestrationV2Shell = Effect.fn("ws.orchestrationV2.subscribeShell")(
  function* (input: {
    readonly afterSequence?: number;
    readonly requestCompletionMarker?: boolean;
    readonly omitIdleSubagents?: boolean;
    readonly omitOlderSettled?: boolean;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const projectService = yield* ProjectService.ProjectService;
    const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
    let subagentThreadIds = new Set<string>();
    const filterSubagentTranscript = (stored: ApplicationStoredEvent) =>
      shouldPublishShellApplicationEvent(stored, subagentThreadIds);

    const enrichmentChanges = yield* projectEnrichment.subscribeChanges;
    const loadProjectMetadataSnapshot = Effect.fn("ws.orchestrationV2.loadProjectMetadataSnapshot")(
      function* (snapshotSequence: number) {
        const enriched = yield* enrichProjectShells(yield* projects.listShells());
        return {
          snapshot: {
            schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence,
            projects: enriched.projects,
            threads: [],
            archivedThreads: [],
          } as OrchestrationV2ShellSnapshot,
          resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
        };
      },
    );
    const loadSnapshot = Effect.fn("ws.orchestrationV2.loadShellSnapshot")(function* () {
      const base = yield* sql.withTransaction(
        Effect.gen(function* () {
          const threads = yield* threadManagement.getShellSnapshot({ location: "active" });
          return buildActiveShellSnapshot({
            projects: yield* projects.listShells(),
            threads,
            snapshotSequence: yield* applicationEvents.latestApplicationSequence,
          });
        }),
      );
      const forSubscriber = shellSnapshotForSubscriber(base, {
        omitIdleSubagents: input.omitIdleSubagents === true,
        omitOlderSettled: input.omitOlderSettled === true,
        now: yield* DateTime.now,
      });
      subagentThreadIds = forSubscriber.subagentThreadIds;
      const enriched = yield* enrichProjectShells(base.projects);
      return {
        snapshot: {
          ...forSubscriber.snapshot,
          projects: enriched.projects,
        } as OrchestrationV2ShellSnapshot,
        resolvedRepositoryIdentityRoots: enriched.resolvedRepositoryIdentityRoots,
      };
    });
    const projectItem = Effect.fn("ws.orchestrationV2.projectShellItem")(function* (
      stored: Extract<ShellApplicationEvent, { readonly aggregateKind: "project" }>,
    ) {
      if (stored.type === "project.deleted") {
        return {
          kind: "project.removed" as const,
          sequence: stored.sequence,
          projectId: stored.aggregateId,
        };
      }
      const project = yield* projectService.getShell(stored.aggregateId);
      return Option.match(project, {
        onNone: () => ({
          kind: "project.removed" as const,
          sequence: stored.sequence,
          projectId: stored.aggregateId,
        }),
        onSome: (value) => ({
          kind: "project.updated" as const,
          sequence: stored.sequence,
          project: value,
        }),
      });
    });

    // Coalescing makes each per-thread shell read represent every event
    // for that thread in the current window; reading only the affected
    // threads keeps the cost of a busy stream independent of how many
    // threads exist overall.
    const projectShellItems = Effect.fn("ws.orchestrationV2.projectShellItems")(function* (
      events: ReadonlyArray<ShellApplicationEvent>,
    ) {
      return yield* Effect.forEach(
        coalesceShellApplicationEvents(events),
        (stored) =>
          Effect.gen(function* () {
            if ("aggregateKind" in stored) {
              return yield* projectItem(stored);
            }
            const shell = yield* threadManagement.getThreadShell(stored.event.threadId);
            return shellStreamItemFromThreadShell({ stored, shell });
          }),
        { concurrency: 8 },
      );
    });

    const toShellStream = <E, R>(stream: Stream.Stream<ShellApplicationEvent, E, R>) =>
      stream.pipe(
        Stream.groupedWithin(512, Duration.millis(50)),
        Stream.mapEffect((events) => projectShellItems(Array.from(events))),
        Stream.flatMap(Stream.fromIterable),
        skipUnchangedThreadShells,
      );

    const liveFrom = (afterSequence: number) =>
      bufferLiveStream(
        toShellStream(
          applicationEvents.streamProjectedApplicationEvents({
            afterSequence,
            project: toShellApplicationEvent,
            filter: filterSubagentTranscript,
          }),
        ),
      );

    const enrichmentRefreshes = Stream.fromSubscription(enrichmentChanges).pipe(
      Stream.filter((change) => change.repositoryIdentityResolved),
      Stream.groupedWithin(64, Duration.millis(25)),
      // Build the refresh from the identities the changes carry. Re-enriching
      // every project here re-requested each expired root, whose resolution
      // published again, so one expiry kept every subscriber reloading every
      // project's metadata once a minute.
      Stream.mapEffect((changes) =>
        Effect.gen(function* () {
          const identities = new Map(
            Array.from(changes, (change) => [
              change.workspaceRoot,
              change.enrichment.repositoryIdentity,
            ]),
          );
          const snapshotSequence = yield* applicationEvents.latestApplicationSequence;
          const changedProjects = (yield* projects.listShells()).flatMap((project) =>
            identities.has(project.workspaceRoot)
              ? [{ ...project, repositoryIdentity: identities.get(project.workspaceRoot) ?? null }]
              : [],
          );
          return shellStreamItemFromEnrichmentRefresh({
            snapshot: {
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence,
              projects: changedProjects,
              threads: [],
              archivedThreads: [],
            } as OrchestrationV2ShellSnapshot,
            changes: Array.from(changes),
          });
        }),
      ),
    );

    // Always attach the enrichment subscription before the first load so
    // completions that race HTTP snapshot fetch still push a refresh.
    // When the client already holds a shell snapshot (cached, or loaded
    // over HTTP) it passes that snapshot's sequence. We still emit one
    // compact metadata refresh up front: getAvailable may have been cold on the
    // HTTP path (null identity), and enrichment PubSub events published
    // before this subscribe attached are dropped. Rehydrating here fills
    // repositoryIdentity for cross-environment project grouping even on
    // afterSequence resumes. Application events after the sequence still
    // stream as deltas; overlapping events are deduped by sequence on the
    // client.
    //
    // After the unmarked authoritative frame, emit a same-sequence
    // metadata-only frame for roots that already resolved successfully
    // (including cached null). Cold/failed roots stay unmarked and use
    // the PubSub enrichment path when they complete later.
    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;
    const initialSnapshotItems = (loaded: {
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
    }) =>
      rpcInitialItems(
        shellStreamItemsFromInitialSnapshot({
          snapshot: loaded.snapshot,
          resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
        }),
      );
    const initialEnrichmentItems = (loaded: {
      readonly snapshot: OrchestrationV2ShellSnapshot;
      readonly resolvedRepositoryIdentityRoots: ReadonlyArray<string>;
    }) =>
      rpcInitialItems(
        shellStreamItemsFromResumeSnapshot({
          snapshot: loaded.snapshot,
          resolvedRepositoryIdentityRoots: loaded.resolvedRepositoryIdentityRoots,
        }),
      );
    // Initial unmarked (+ optional same-load marked) always drains first.
    // Enrichment merges only with the post-prefix tail so a ready marked
    // refresh cannot interleave before the authoritative initial frame.
    const completionThenLive = (afterSequence: number) =>
      Stream.concat(completionMarker, liveFrom(afterSequence));

    const fromSnapshot = Effect.gen(function* () {
      const loaded = yield* loadSnapshot();
      return composeShellStreamWithEnrichment({
        initial: initialSnapshotItems(loaded),
        tail: completionThenLive(loaded.snapshot.snapshotSequence),
        enrichment: enrichmentRefreshes,
      });
    });

    const stream = yield* Effect.gen(function* () {
      const { afterSequence } = input;
      if (afterSequence === undefined) return yield* fromSnapshot;

      const highWater = yield* applicationEvents.latestApplicationSequence;
      if (!(yield* canReplayPersistedRange(afterSequence, highWater, SHELL_RESUME_MAX_GAP))) {
        const changes = yield* applicationEvents.shellChangesAfter(afterSequence);
        if (changes?.throughSequence !== highWater) return yield* fromSnapshot;

        const changedRows = yield* projectShellItems(
          shellReplayFromChanges(changes.changes, afterSequence, subagentThreadIds),
        );
        // A trimmed baseline can omit an ancestor that has no event in this range.
        // Refresh the shell if a live child might need one of those rows.
        if (
          (input.omitIdleSubagents === true || input.omitOlderSettled === true) &&
          changedRows.some(
            (item) =>
              item.kind === "thread.updated" &&
              !isListedThreadLineage(item.thread.lineage) &&
              isLiveSubagentShell(item.thread),
          )
        ) {
          return yield* fromSnapshot;
        }
        const loaded = yield* loadProjectMetadataSnapshot(highWater);
        return composeShellStreamWithEnrichment({
          initial: Stream.concat(initialEnrichmentItems(loaded), rpcInitialItems(changedRows)),
          tail: completionThenLive(highWater),
          enrichment: enrichmentRefreshes,
        });
      }

      const loaded = yield* loadProjectMetadataSnapshot(highWater);
      const replay = toShellStream(
        applicationEvents.readApplicationEvents({
          afterSequence,
          throughSequence: highWater,
        }),
      );
      return composeShellStreamWithEnrichment({
        initial: initialEnrichmentItems(loaded),
        tail: Stream.concat(Stream.concat(replay, completionMarker), liveFrom(highWater)),
        enrichment: enrichmentRefreshes,
      });
    }).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed to prepare the application shell stream",
            cause,
          }),
      ),
    );

    return stream.pipe(
      dedupeShellEnrichment,
      Stream.mapError(
        (cause) =>
          new OrchestrationV2GetShellSnapshotError({
            message: "Failed while streaming the application shell",
            cause,
          }),
      ),
    );
  },
);

export function readOwnedFigmaCanvasResult(
  stateDir: string,
  owner: { environmentId: EnvironmentId; projectId: ProjectId },
  { operationId, threadId }: typeof FigmaCanvasResultInput.Type,
) {
  const unavailable = new FigmaCanvasResultError({
    message: "The saved Figma frame is unavailable in this thread.",
  });
  return Effect.gen(function* () {
    const saved = yield* Effect.tryPromise({
      try: () =>
        figmaCanvasJournal(stateDir, operationId).state({
          environmentId: owner.environmentId,
          threadId,
        }),
      catch: () => unavailable,
    });
    if (
      !saved?.receipt ||
      saved.target.projectId !== owner.projectId ||
      !isDeepStrictEqual(saved.receipt.target, saved.target)
    )
      return yield* unavailable;
    return saved.receipt;
  });
}

const layerWorkflowRpc = (
  session: { readonly sessionId: string },
  workflows: Workflows.Workflows["Service"],
  definitions: WorkflowRuntime.WorkflowDefinitions["Service"] | undefined,
) =>
  WorkflowsRpcGroup.toLayer(
    Effect.sync(() => {
      const requestError = (error: Workflows.WorkflowError) =>
        new WorkflowRequestError({ message: error.message });
      const unavailable = { changed: false, problems: [{ message: Workflows.OFF }] };
      return WorkflowsRpcGroup.of({
        ...makeWorkflowCliHandlers(session, workflows),
        [WS_METHODS.workflowsSubscribe]: (input) =>
          input.changes === true ? workflows.watch : Workflows.wholeLists(workflows.watch),
        [WS_METHODS.workflowsCounts]: () => workflows.counts,
        [WS_METHODS.workflowsGet]: (input) =>
          workflows.get(input.runId).pipe(Effect.mapError(requestError)),
        [WS_METHODS.workflowsAnswer]: ({ runId, name, choice, reason }) =>
          workflows
            .answer(
              runId,
              name,
              { choice, ...(reason === undefined ? {} : { reason }) },
              { label: "Tabs", sessionId: session.sessionId },
            )
            .pipe(Effect.mapError(requestError)),
        [WS_METHODS.workflowsResume]: (input) =>
          workflows.resume(input.runId).pipe(Effect.mapError(requestError)),
        [WS_METHODS.workflowsCancel]: (input) =>
          workflows.cancel(input.runId, input.reason).pipe(Effect.mapError(requestError)),
        [WS_METHODS.workflowsGetDefinition]: () =>
          definitions?.read ??
          Effect.succeed({
            directory: "",
            single: false,
            files: [],
            revision: 0,
            problem: null,
            problems: unavailable.problems,
          }),
        [WS_METHODS.workflowsSaveDefinition]: ({ name, source }) =>
          definitions?.save(name, source) ?? Effect.succeed(unavailable),
        [WS_METHODS.workflowsDeleteDefinition]: ({ name }) =>
          definitions?.remove(name) ?? Effect.succeed(unavailable),
        [WS_METHODS.workflowsStart]: ({ workflow, input, idempotencyKey }) =>
          workflows.start(workflow, input, { idempotencyKey }).pipe(Effect.mapError(requestError)),
        [WS_METHODS.workflowsHooks]: () => workflows.hooks.pipe(Effect.mapError(requestError)),
      });
    }),
  );

const layerIssueRpc = IssuesRpcGroup.toLayer(
  Effect.gen(function* () {
    const issues = yield* IssueService.IssueService;
    return IssuesRpcGroup.of({
      [WS_METHODS.issueTrackersList]: () =>
        observeRpcEffect(WS_METHODS.issueTrackersList, issues.connections.list, {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issueTrackersConnect]: (input) =>
        observeRpcEffect(WS_METHODS.issueTrackersConnect, issues.connections.connect(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issueTrackersBindProject]: (input) =>
        observeRpcEffect(
          WS_METHODS.issueTrackersBindProject,
          issues.connections.bindProject(input),
          {
            "rpc.aggregate": "issues",
          },
        ),
      [WS_METHODS.issuesTrackers]: (input) =>
        observeRpcEffect(WS_METHODS.issuesTrackers, issues.trackers(input.projectId), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesConnectLinear]: (input) =>
        observeRpcEffect(WS_METHODS.issuesConnectLinear, issues.connectLinear(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesList]: (input) =>
        observeRpcEffect(WS_METHODS.issuesList, issues.list(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesResolveUrl]: (input) =>
        observeRpcEffect(
          WS_METHODS.issuesResolveUrl,
          issues.resolveUrl(input.url, input.projectId),
          {
            "rpc.aggregate": "issues",
          },
        ),
      [WS_METHODS.issuesDetail]: (input) =>
        observeRpcEffect(WS_METHODS.issuesDetail, issues.detail(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesLinkedThreads]: (input) =>
        observeRpcEffect(WS_METHODS.issuesLinkedThreads, listLinkedIssueThreads(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesComments]: (input) =>
        observeRpcEffect(WS_METHODS.issuesComments, issues.comments(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesCandidates]: (input) =>
        observeRpcEffect(WS_METHODS.issuesCandidates, issues.candidates(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesTemplates]: (input) =>
        observeRpcEffect(WS_METHODS.issuesTemplates, issues.templates(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesCreate]: (input) =>
        observeRpcEffect(WS_METHODS.issuesCreate, issues.create(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesUpdate]: (input) =>
        observeRpcEffect(WS_METHODS.issuesUpdate, issues.update(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesComment]: (input) =>
        observeRpcEffect(WS_METHODS.issuesComment, issues.comment(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesReact]: (input) =>
        observeRpcEffect(WS_METHODS.issuesReact, issues.setReaction(input), {
          "rpc.aggregate": "issues",
        }),
      [WS_METHODS.issuesSetState]: (input) =>
        observeRpcEffect(WS_METHODS.issuesSetState, issues.setState(input), {
          "rpc.aggregate": "issues",
        }),
    });
  }),
);

const layerWsRpc = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  usageProtocol: ReturnType<typeof usageSourceProtocol>,
  agentFeedback: Option.Option<AgentFeedback.AgentFeedback["Service"]>,
  clientOrigin: OrchestrationClientOrigin,
  clientAnalyticsProps: Readonly<Record<string, unknown>>,
  previewAutomationBroker: PreviewAutomationBroker.PreviewAutomationBroker["Service"],
  threadHandoff?: ThreadHandoff.ThreadHandoff["Service"],
  threadHandoffStore?: ThreadHandoffStore.ThreadHandoffStore["Service"],
) =>
  Layer.mergeAll(
    WorkspaceCompatibilityRpcGroup.toLayer(makeWorkspaceCompatibilityHandlers),
    TerminalInputDeclineRpcGroup.toLayer(
      Effect.gen(function* () {
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const terminalManager = yield* TerminalManager.TerminalManager;
        return {
          [WS_METHODS.terminalAgentInputDeclinePending]: (input) =>
            observeRpcEffect(
              WS_METHODS.terminalAgentInputDeclinePending,
              Effect.gen(function* () {
                const unavailable = new TerminalAgentInputReviewUnavailableError();
                const thread = yield* threadManagement
                  .getThreadShell(ThreadId.make(input.threadId))
                  .pipe(Effect.mapError(() => unavailable));
                if (!thread || thread.deletedAt !== null || thread.archivedAt !== null) {
                  return yield* unavailable;
                }
                return {
                  declined: [...(yield* terminalManager.declinePendingAgentInput(input.threadId))],
                };
              }),
              { "rpc.aggregate": "terminal" },
            ),
        };
      }),
    ),
    TerminalInputReviewRpcGroup.toLayer(
      Effect.gen(function* () {
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const terminalManager = yield* TerminalManager.TerminalManager;
        return {
          [WS_METHODS.terminalAgentInputReview]: (input) =>
            observeRpcEffect(
              WS_METHODS.terminalAgentInputReview,
              Effect.gen(function* () {
                const unavailable = new TerminalAgentInputReviewUnavailableError();
                const thread = yield* threadManagement
                  .getThreadShell(ThreadId.make(input.threadId))
                  .pipe(Effect.mapError(() => unavailable));
                if (!thread || thread.deletedAt !== null || thread.archivedAt !== null) {
                  return yield* unavailable;
                }
                return yield* terminalManager.reviewAgentInput(input);
              }),
              { "rpc.aggregate": "terminal" },
            ),
        };
      }),
    ),
    BrowserWorkflowRpcGroup.toLayer(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        return {
          [WS_METHODS.previewAutomationAuthorizeDeviceScreenshot]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewAutomationAuthorizeDeviceScreenshot,
              previewAutomationBroker.authorizeDeviceScreenshot(input, currentSession.sessionId),
              { "rpc.aggregate": "preview-automation" },
            ),
          [WS_METHODS.previewPartnerCenterConnection]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewPartnerCenterConnection,
              Effect.gen(function* () {
                if (currentSession.subject !== "desktop-bootstrap")
                  return yield* new BrowserWorkflowResultError({
                    message: "Manage the Partner Center connection in the local Tabs desktop app.",
                  });
                if (input.action !== "configure") {
                  if (input.action === "read")
                    return { configured: (yield* readPartnerCenterConnection) !== undefined };
                  yield* writePartnerCenterConnection(null);
                  return { configured: false };
                }
                const { clientSecret, ...registration } = input.connection;
                const secret = Redacted.value(clientSecret);
                if (!secret.trim())
                  return yield* new BrowserWorkflowResultError({
                    message: "Enter the Entra client secret.",
                  });
                yield* writePartnerCenterConnection({ ...registration, clientSecret: secret });
                return { configured: true };
              }),
              { "rpc.aggregate": "preview" },
            ),
          [WS_METHODS.previewGetFigmaCanvasResult]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewGetFigmaCanvasResult,
              Effect.gen(function* () {
                if (currentSession.subject !== "desktop-bootstrap")
                  return yield* new FigmaCanvasResultError({
                    message: "Open this result in the Tabs desktop app on its original machine.",
                  });
                const unavailable = new FigmaCanvasResultError({
                  message: "The saved Figma frame is unavailable in this thread.",
                });
                const thread = yield* threadManagement
                  .getThreadShell(input.threadId)
                  .pipe(Effect.mapError(() => unavailable));
                if (!thread || thread.deletedAt !== null) return yield* unavailable;
                const { environmentId } = yield* serverEnvironment.getDescriptor;
                return yield* readOwnedFigmaCanvasResult(
                  config.stateDir,
                  { environmentId, projectId: thread.projectId },
                  input,
                );
              }),
              { "rpc.aggregate": "preview" },
            ),
          [WS_METHODS.previewGetWorkflowResult]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewGetWorkflowResult,
              Effect.gen(function* () {
                if (currentSession.subject !== "desktop-bootstrap")
                  return yield* new BrowserWorkflowResultError({
                    message: "Open this result in the Tabs desktop app on its original machine.",
                  });
                const unavailable = new BrowserWorkflowResultError({
                  message: "The saved browser result is unavailable in this thread.",
                });
                const thread = yield* threadManagement
                  .getThreadShell(input.threadId)
                  .pipe(Effect.mapError(() => unavailable));
                if (!thread || thread.deletedAt !== null) return yield* unavailable;
                const { environmentId } = yield* serverEnvironment.getDescriptor;
                const owner = { environmentId, threadId: input.threadId };
                return yield* Effect.tryPromise({
                  try: (signal) => {
                    if (input.resolvePending)
                      return resolveBrowserWorkflowPending(
                        config.stateDir,
                        owner,
                        input,
                        thread.projectId,
                        input.resolvePending,
                      );
                    if (!input.reconcileSubmission)
                      return readBrowserWorkflowResult(config.stateDir, owner, input);
                    return reconcileBrowserWorkflowSubmission(
                      config.stateDir,
                      owner,
                      input,
                      thread.projectId,
                      (saved) =>
                        Effect.runPromise(
                          previewAutomationBroker
                            .invoke({
                              scope: { environmentId, thread: { threadId: input.threadId } },
                              desktopSessionId: currentSession.sessionId,
                              tabId: saved.target.tabId,
                              operation: "readWorkflowReceipt",
                              input: saved,
                            })
                            .pipe(
                              Effect.flatMap(Schema.decodeUnknownEffect(BrowserWorkflowReceipt)),
                              Effect.mapError(
                                () =>
                                  new BrowserWorkflowError(
                                    "The original browser could not verify the draft status. Check the draft again.",
                                  ),
                              ),
                            ),
                          { signal },
                        ),
                    );
                  },
                  catch: (cause) =>
                    cause instanceof BrowserWorkflowError
                      ? new BrowserWorkflowResultError({ message: cause.message })
                      : unavailable,
                });
              }),
              { "rpc.aggregate": "preview" },
            ),
        };
      }),
    ),
    SourceControlAccountRpcGroup.toLayer(
      Effect.gen(function* () {
        const githubCli = yield* GitHubCli.GitHubCli;
        const signIn = yield* GitHubRepositorySignIn.GitHubRepositorySignIn;
        const { cwd } = yield* ServerConfig.ServerConfig;
        const owner = currentSession.sessionId;
        return SourceControlAccountRpcGroup.of({
          [WS_METHODS.sourceControlStarred]: (input) =>
            githubRepositoryStar(githubCli, cwd, input, "GET"),
          [WS_METHODS.sourceControlStar]: (input) =>
            githubRepositoryStar(githubCli, cwd, input, "PUT"),
          [WS_METHODS.sourceControlSignInStart]: () => signIn.start(owner),
          [WS_METHODS.sourceControlSignInWait]: ({ flowId }) => signIn.wait(owner, flowId),
          [WS_METHODS.sourceControlSignInCancel]: ({ flowId }) => signIn.cancel(owner, flowId),
          [WS_METHODS.sourceControlAppAccess]: (input) =>
            GitHubRepositorySignIn.repositoryAccess(githubCli, cwd, input),
        });
      }),
    ),
    WorkspaceFoldersRpcGroup.toLayer(
      Effect.gen(function* () {
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const taskFolders = yield* TaskFolders.TaskFolders;
        const taskSettings = yield* ServerSettings.ServerSettingsService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const resolveLayoutProject = Effect.fn("workspace.layoutProject")(function* (
          projectId: ProjectId,
        ) {
          const project = yield* projectStore.get(projectId).pipe(
            Effect.mapError(
              () =>
                new TaskFolderError({
                  operation: "read",
                  detail: "Could not read the project.",
                }),
            ),
          );
          if (Option.isNone(project)) {
            return yield* new TaskFolderError({
              operation: "read",
              detail: "Project was not found.",
            });
          }
          return { id: project.value.projectId, workspaceRoot: project.value.workspaceRoot };
        });
        return WorkspaceFoldersRpcGroup.of({
          [WS_METHODS.workspaceLayoutCommands]: ({ projectId }) =>
            observeRpcEffect(
              WS_METHODS.workspaceLayoutCommands,
              resolveLayoutProject(projectId).pipe(Effect.flatMap(taskFolders.layoutCommands)),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceApproveLayoutCommands]: ({ projectId, approvals }) =>
            observeRpcEffect(
              WS_METHODS.workspaceApproveLayoutCommands,
              resolveLayoutProject(projectId).pipe(
                Effect.flatMap((project) => taskFolders.approveLayoutCommands(project, approvals)),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.filesystemGetMetadata]: (input) =>
            observeRpcEffect(
              WS_METHODS.filesystemGetMetadata,
              workspaceFileSystem.getMetadata(input, stateDir),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceListFolders]: ({ projectId }: WorkspaceListFoldersInput) =>
            observeRpcEffect(
              WS_METHODS.workspaceListFolders,
              Effect.gen(function* () {
                const project = yield* projectStore.get(projectId).pipe(
                  Effect.mapError(
                    () =>
                      new WorkspaceFoldersError({
                        operation: "list",
                        detail: "Could not read the project.",
                      }),
                  ),
                );
                if (Option.isNone(project)) {
                  return yield* new WorkspaceFoldersError({
                    operation: "list",
                    detail: "Project was not found.",
                  });
                }
                return yield* listWorkspaceFolders(
                  project.value.workspaceRoot,
                  project.value.trackedFolders,
                );
              }),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceScanFolders]: ({ workspaceRoot }: WorkspaceScanFoldersInput) =>
            observeRpcEffect(
              WS_METHODS.workspaceScanFolders,
              scanWorkspaceFolders(
                workspaceRoot,
                currentSession.scopes.includes(AuthOrchestrationOperateScope),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceCreateTaskFolder]: (input: WorkspaceCreateTaskFolderInput) =>
            observeRpcEffect(
              WS_METHODS.workspaceCreateTaskFolder,
              Effect.gen(function* () {
                const project = yield* projectStore.get(input.projectId).pipe(
                  Effect.mapError(
                    () =>
                      new TaskFolderError({
                        operation: "create",
                        detail: "Could not read the project.",
                      }),
                  ),
                );
                if (Option.isNone(project))
                  return yield* new TaskFolderError({
                    operation: "create",
                    detail: "Project was not found.",
                  });
                return yield* taskFolders.create({
                  project: {
                    id: project.value.projectId,
                    workspaceRoot: project.value.workspaceRoot,
                    trackedFolders: project.value.trackedFolders,
                  },
                  threadId: input.threadId,
                  repositoryPaths: input.repositoryPaths,
                  branch: input.branch,
                  projectCommands: currentSession.scopes.includes(AuthTerminalOperateScope),
                  worktreesDirectory: (yield* taskSettings.getSettings.pipe(
                    Effect.mapError(
                      () =>
                        new TaskFolderError({
                          operation: "create",
                          detail: "Could not read worktree storage settings.",
                        }),
                    ),
                  )).worktreesDirectory,
                  ...(input.baseRef === undefined ? {} : { baseRef: input.baseRef }),
                });
              }),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceAddTaskFolderRepository]: (
            input: WorkspaceAddTaskFolderRepositoryInput,
          ) =>
            observeRpcEffect(
              WS_METHODS.workspaceAddTaskFolderRepository,
              Effect.gen(function* () {
                const failure = (detail: string) =>
                  new TaskFolderError({ operation: "add-repository", detail });
                const { thread } = yield* threads
                  .getThreadRecords(input.threadId, ["runs"])
                  .pipe(Effect.mapError(() => failure("Could not read the thread.")));
                if (
                  thread.projectId !== input.projectId ||
                  thread.deletedAt !== null ||
                  thread.archivedAt !== null ||
                  thread.worktreePath === null
                ) {
                  return yield* failure(
                    "The thread is no longer active in this project’s task folder.",
                  );
                }
                const task = yield* taskFolders.findByPath(thread.projectId, thread.worktreePath);
                if (task === null) return yield* failure("This thread has no task folder.");
                const project = yield* projectStore
                  .get(thread.projectId)
                  .pipe(Effect.mapError(() => failure("Could not read the project.")));
                if (Option.isNone(project)) return yield* failure("Project was not found.");
                const { settings } = resolveProjectSettings(
                  yield* taskSettings.getSettings.pipe(
                    Effect.mapError(() => failure("Could not read worktree settings.")),
                  ),
                  thread.projectId,
                );
                return yield* taskFolders.addRepository({
                  project: {
                    id: project.value.projectId,
                    workspaceRoot: project.value.workspaceRoot,
                    trackedFolders: project.value.trackedFolders,
                  },
                  threadId: task.threadId,
                  repositoryPath: input.repositoryPath,
                  startFromOrigin: settings.newWorktreesStartFromOrigin,
                });
              }),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.workspaceTaskFolder]: (input: WorkspaceTaskFolderInput) =>
            observeRpcEffect(
              WS_METHODS.workspaceTaskFolder,
              Effect.gen(function* () {
                const direct = yield* taskFolders.find(input);
                if (direct !== null) return direct;
                const projection = yield* threads
                  .getThreadRecords(input.threadId, ["runs"])
                  .pipe(Effect.option);
                const thread = Option.map(projection, (value) => value.thread);
                if (
                  Option.isNone(thread) ||
                  thread.value.projectId !== input.projectId ||
                  thread.value.worktreePath === null
                )
                  return null;
                return yield* taskFolders.findByPath(input.projectId, thread.value.worktreePath);
              }),
              { "rpc.aggregate": "workspace" },
            ),
        });
      }),
    ),
    ProviderAuthMethodRpcGroup.toLayer(
      Effect.map(ProviderAuthService.ProviderAuthService, (providerAuth) =>
        ProviderAuthMethodRpcGroup.of({
          [WS_METHODS.providerAuthRemoveMethod]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerAuthRemoveMethod,
              providerAuth.removeMethod(input),
              { "rpc.aggregate": "provider" },
            ),
        }),
      ),
    ),
    ProviderMcpSignInRpcGroup.toLayer(
      Effect.map(makeMcpSignIn, (signIn) => ({
        [WS_METHODS.providerMcpSignInStart]: signIn.start,
        [WS_METHODS.providerMcpSignInComplete]: signIn.complete,
      })),
    ),
    McpAppsRpcGroup.toLayer(
      Effect.map(makeMcpAppRequests, (apps) => ({
        [WS_METHODS.mcpAppsInitialState]: apps.initialState,
        [WS_METHODS.mcpAppsToolInfo]: apps.toolInfo,
        [WS_METHODS.mcpAppsCallTool]: apps.callTool,
        [WS_METHODS.mcpAppsReadResource]: apps.readResource,
        [WS_METHODS.mcpAppsUpdateModelContext]: apps.updateModelContext,
      })),
    ),
    layerIssueRpc,
    ThreadForceStopRpcGroup.toLayer(
      Effect.map(ThreadManagementService.ThreadManagementService, (threads) => ({
        [ORCHESTRATION_V2_WS_METHODS.forceStopThread]: (
          input: OrchestrationV2ForceStopThreadInput,
        ) =>
          observeRpcEffect(
            ORCHESTRATION_V2_WS_METHODS.forceStopThread,
            threads.forceStopThread(input),
            { "rpc.aggregate": "orchestration" },
          ),
      })),
    ),
    ClaudeWorkflowStopRpcGroup.toLayer(
      Effect.map(
        Effect.all({ stop: makeClaudeWorkflowStop, stopSubagent: makeSubagentStop }),
        ({ stop, stopSubagent }) =>
          ClaudeWorkflowStopRpcGroup.of({
            [ORCHESTRATION_V2_WS_METHODS.stopSubagent]: (input) =>
              observeRpcEffect(ORCHESTRATION_V2_WS_METHODS.stopSubagent, stopSubagent(input), {
                "rpc.aggregate": "orchestration",
              }),
            [ORCHESTRATION_V2_WS_METHODS.stopWorkflow]: (input) =>
              observeRpcEffect(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, stop(input), {
                "rpc.aggregate": "orchestration",
              }),
          }),
      ),
    ).pipe(Layer.provide(EffectOutbox.layer)),
    TextGeneratorCatalogRpcGroup.toLayer(
      Effect.gen(function* () {
        const textGenerators = yield* TextGenerators.TextGenerators;
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        return TextGeneratorCatalogRpcGroup.of({
          [WS_METHODS.serverListTextGeneratorModels]: (input) =>
            Effect.gen(function* () {
              if (
                (input.config !== undefined || input.test === true) &&
                !currentSession.scopes.includes(AuthOrchestrationOperateScope)
              ) {
                return yield* rpcAuthorizationError(AuthOrchestrationOperateScope);
              }
              if (input.id === "ollama" && input.config === undefined && input.test !== true) {
                const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
                if (textGeneratorForSelection(settings, input.id) === undefined) {
                  return yield* listLocalCommitModels;
                }
              }
              return yield* textGenerators.listModels(input);
            }),
        });
      }),
    ),
    ObservabilityRpcGroup.toLayer(
      Effect.succeed(
        ObservabilityRpcGroup.of({
          [WS_METHODS.serverCheckOtlpEndpoint]: (input) => checkOtlpEndpoint(input),
        }),
      ),
    ),
    PromptSuggestionRpcGroup.toLayer(
      Effect.gen(function* () {
        const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const commandOutput = yield* CommandOutputHub;
        return PromptSuggestionRpcGroup.of({
          [ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]: (input) =>
            observeRpcStream(
              ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
              commandOutput.subscribe(input),
              { "rpc.aggregate": "orchestrationV2" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion]: ({ threadId }) =>
            observeRpcStreamEffect(
              ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
              sessions.subscribePromptSuggestion(threadId).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2GetThreadProjectionError({
                      threadId,
                      message: "Could not open prompt suggestions for this thread",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestrationV2" },
            ),
        });
      }),
    ),
    PullRequestsRpcGroup.toLayer(
      Effect.gen(function* () {
        const pullRequests = yield* PullRequestService.PullRequestService;
        const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
        const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
        const projectService = yield* ProjectService.ProjectService;
        const sql = yield* SqlClient.SqlClient;
        const withPullRequestViewer = pullRequests.withRoutingCredential;
        const resolvePullRequestSyncKey = (reference: PullRequestRef) =>
          reference.host !== undefined && reference.repository.includes("/")
            ? Effect.succeed(pullRequestSyncKey(reference))
            : projectService.getShell(reference.projectId).pipe(
                Effect.map((project) =>
                  pullRequestSyncKey(reference, Option.getOrUndefined(project)?.repositoryIdentity),
                ),
                Effect.orElseSucceed(() => null),
              );
        // A guide is stored per host, repository and number; a reference that cannot be named
        // that way cannot have one.
        const withReviewGuideKey = <A, E, R>(
          input: PullRequestRef,
          use: (key: ThreadPullRequestKey) => Effect.Effect<A, E, R>,
        ): Effect.Effect<A, E | PullRequestOperationError, R> =>
          Effect.gen(function* () {
            const key = yield* resolvePullRequestSyncKey(input);
            if (key === null) {
              return yield* new PullRequestOperationError({
                operation: "reviewGuide",
                detail: "Could not identify this pull request's host.",
              });
            }
            return yield* use(key);
          });
        return PullRequestsRpcGroup.of({
          [WS_METHODS.pullRequestsList]: (input) =>
            observeRpcEffect(WS_METHODS.pullRequestsList, pullRequests.list(input), {
              "rpc.aggregate": "pull-requests",
            }),
          [WS_METHODS.pullRequestsListStats]: (input) =>
            observeRpcEffect(WS_METHODS.pullRequestsListStats, pullRequests.listStats(input), {
              "rpc.aggregate": "pull-requests",
            }),
          [WS_METHODS.pullRequestsRoutingIdentity]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsRoutingIdentity,
              pullRequests.routingIdentity(input),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsRouting]: (input) =>
            observeRpcEffect(WS_METHODS.pullRequestsRouting, pullRequests.routing(input), {
              "rpc.aggregate": "pull-requests",
            }),
          [WS_METHODS.pullRequestsSummary]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSummary,
              withPullRequestViewer(input, pullRequests.summary(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsStack]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsStack,
              withPullRequestViewer(input, pullRequests.stack(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsLinkedThreads]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsLinkedThreads,
              resolvePullRequestSyncKey(input).pipe(
                Effect.flatMap((key) =>
                  key === null
                    ? Effect.succeed({ threads: [] })
                    : listLinkedPullRequestThreads(key).pipe(
                        Effect.provideService(SqlClient.SqlClient, sql),
                      ),
                ),
              ),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsDetail]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsDetail,
              withPullRequestViewer(input, pullRequests.detail(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsPreview]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsPreview,
              withPullRequestViewer(input, pullRequests.preview(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsChecks]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsChecks,
              withPullRequestViewer(input, pullRequests.checks(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsActivity]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsActivity,
              withPullRequestViewer(input, pullRequests.activity(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsThreadComments]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsThreadComments,
              withPullRequestViewer(input, pullRequests.threadComments(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsDiff]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsDiff,
              withPullRequestViewer(input, pullRequests.diff(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsDiffFileContents,
              withPullRequestViewer(input, pullRequests.diffFileContents(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsFilesViewed]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsFilesViewed,
              withPullRequestViewer(input, pullRequests.filesViewed(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsSetFilesViewed]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSetFilesViewed,
              withPullRequestViewer(input, pullRequests.setFilesViewed(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsRunAction]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsRunAction,
              withPullRequestViewer(input, pullRequests.runAction(input)).pipe(
                Effect.tap(() =>
                  resolvePullRequestSyncKey(input).pipe(
                    Effect.flatMap((key) =>
                      key === null ? Effect.void : pullRequestSync.requestSync(key),
                    ),
                  ),
                ),
              ),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsUpdate]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsUpdate,
              withPullRequestViewer(input, pullRequests.update(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsComment]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsComment,
              withPullRequestViewer(input, pullRequests.comment(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsUpdateComment]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsUpdateComment,
              withPullRequestViewer(input, pullRequests.updateComment(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsSubmitReview]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSubmitReview,
              withPullRequestViewer(input, pullRequests.submitReview(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsReplyToThread]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsReplyToThread,
              withPullRequestViewer(input, pullRequests.replyToThread(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSetThreadResolution,
              withPullRequestViewer(input, pullRequests.setThreadResolution(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsListReviewEvidence]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests
                  .detail(input)
                  .pipe(
                    Effect.flatMap((detail) =>
                      reviewEvidence(sql, input, key).list(detail.headSha ?? null),
                    ),
                  ),
              ),
            ),
          [WS_METHODS.pullRequestsReadReviewEvidence]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests
                  .detail(input)
                  .pipe(Effect.andThen(reviewEvidence(sql, input, key).read(input))),
              ),
            ),
          [WS_METHODS.pullRequestsWriteReviewEvidence]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests.invalidate({ reference: input }).pipe(
                  Effect.andThen(pullRequests.detail({ ...input, allowStale: false })),
                  Effect.flatMap((detail) =>
                    reviewEvidence(sql, input, key).write(input, detail.headSha ?? null),
                  ),
                ),
              ),
            ),
          [WS_METHODS.pullRequestsRemoveReviewEvidence]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests
                  .detail(input)
                  .pipe(
                    Effect.flatMap((detail) =>
                      reviewEvidence(sql, input, key).remove(input.id, detail.headSha ?? null),
                    ),
                  ),
              ),
            ),

          [WS_METHODS.pullRequestsListReviewWorkflow]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests
                  .detail(input)
                  .pipe(
                    Effect.flatMap((detail) =>
                      reviewWorkflow(sql, input, key).list(detail.headSha ?? null),
                    ),
                  ),
              ),
            ),
          [WS_METHODS.pullRequestsAdvanceReviewWorkflow]: (input) =>
            withPullRequestViewer(
              input,
              withReviewGuideKey(input, (key) =>
                pullRequests.invalidate({ reference: input }).pipe(
                  Effect.andThen(pullRequests.detail({ ...input, allowStale: false })),
                  Effect.flatMap((detail) =>
                    reviewWorkflow(sql, input, key).apply(input.action, detail.headSha ?? null),
                  ),
                ),
              ),
            ),
          [WS_METHODS.pullRequestsReviewGuide]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsReviewGuide,
              withPullRequestViewer(
                input,
                withReviewGuideKey(input, (key) => reviewGuides.get(input, key)),
              ),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsGenerateReviewGuide]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsGenerateReviewGuide,
              withPullRequestViewer(
                input,
                withReviewGuideKey(input, (key) => reviewGuides.generate(input, key)),
              ),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsSetReaction]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSetReaction,
              withPullRequestViewer(input, pullRequests.setReaction(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
          [WS_METHODS.pullRequestsInvalidate]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsInvalidate,
              pullRequests.invalidate(input, { notifyReaders: true }).pipe(
                // A reader asking for fresh host state also wants the thread badges it feeds to
                // catch up, including a merged link the sweep would otherwise never revisit.
                Effect.andThen(
                  input.reference === undefined || input.filesViewedOnly === true
                    ? Effect.void
                    : resolvePullRequestSyncKey(input.reference).pipe(
                        Effect.flatMap((key) =>
                          key === null ? Effect.void : pullRequestSync.requestSync(key),
                        ),
                      ),
                ),
              ),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
            observeRpcStream(
              WS_METHODS.pullRequestsSubscribeRefreshes,
              pullRequests.subscribeRefreshes,
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsReviewerCandidates,
              withPullRequestViewer(input, pullRequests.reviewerCandidates(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsRequestReviewers,
              withPullRequestViewer(input, pullRequests.requestReviewers(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsLabelCandidates]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsLabelCandidates,
              withPullRequestViewer(input, pullRequests.labelCandidates(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsAuthorCandidates]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsAuthorCandidates,
              withPullRequestViewer(input, pullRequests.authorCandidates(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsReferenceCandidates]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsReferenceCandidates,
              withPullRequestViewer(input, pullRequests.referenceCandidates(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsSetLabels]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsSetLabels,
              withPullRequestViewer(input, pullRequests.setLabels(input)),
              {
                "rpc.aggregate": "pull-requests",
              },
            ),
        });
      }),
    ),
    PullRequestReviewRpcGroup.toLayer(
      Effect.map(PullRequestService.PullRequestService, (pullRequests) =>
        PullRequestReviewRpcGroup.of({
          [WS_METHODS.pullRequestsReportState]: (input) =>
            observeRpcEffect(WS_METHODS.pullRequestsReportState, pullRequests.reportState(input), {
              "rpc.aggregate": "pull-requests",
            }),
          [WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes]: () =>
            observeRpcStream(
              WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
              pullRequests.subscribeLinkedThreadRefreshes,
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsFilterOptions]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsFilterOptions,
              pullRequests.filterOptions(input),
              { "rpc.aggregate": "pull-requests" },
            ),
          [WS_METHODS.pullRequestsChangeBreakdown]: (input) =>
            observeRpcEffect(
              WS_METHODS.pullRequestsChangeBreakdown,
              pullRequests.withRoutingCredential(input, pullRequests.changeBreakdown(input)),
              { "rpc.aggregate": "pull-requests" },
            ),
        }),
      ),
    ),
    PreviewControlsRpcGroup.toLayer(
      Effect.gen(function* () {
        const previewManager = yield* PreviewManager.PreviewManager;
        const portDiscovery = yield* PortScanner.PortDiscovery;
        const currentSessionId = currentSession.sessionId;
        // The Electron profile catalog belongs to the reporting connection.
        let previewProfiles: PreviewReportProfilesInput | undefined;
        return PreviewControlsRpcGroup.of({
          [WS_METHODS.previewOpen]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewOpen,
              previewManager.open(input, previewProfiles, currentSessionId),
              { "rpc.aggregate": "preview" },
            ),
          [WS_METHODS.previewAdjust]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewAdjust,
              previewManager.adjust(input, currentSessionId),
              { "rpc.aggregate": "preview" },
            ),
          [WS_METHODS.previewReportProfiles]: (input) =>
            Effect.sync(() => {
              previewProfiles = input;
            }),
          [WS_METHODS.previewStopLocalServer]: (input) =>
            observeRpcEffect(WS_METHODS.previewStopLocalServer, portDiscovery.stopServer(input), {
              "rpc.aggregate": "preview",
            }),
        });
      }),
    ),
    TerminalObservationRpcGroup.toLayer(
      Effect.map(TerminalManager.TerminalManager, (terminalManager) =>
        TerminalObservationRpcGroup.of({
          [WS_METHODS.terminalObserve]: (input) =>
            observeRpcStream(
              WS_METHODS.terminalObserve,
              terminalOutputStream(
                (listener, registerCleanup) =>
                  terminalManager.observeStream(input, listener, registerCleanup),
                (listener, registerCleanup) =>
                  terminalManager.observeStream(input, listener, registerCleanup, true),
              ),
              { "rpc.aggregate": "terminal" },
            ),
        }),
      ),
    ),
    VcsBranchRpcGroup.toLayer(
      Effect.map(VcsStatusBroadcaster.VcsStatusBroadcaster, (vcsStatusBroadcaster) =>
        VcsBranchRpcGroup.of({
          [WS_METHODS.subscribeVcsBranch]: (input) =>
            observeRpcStream(
              WS_METHODS.subscribeVcsBranch,
              vcsStatusBroadcaster.streamBranchStatus(input),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsRefreshBranch]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsRefreshBranch,
              vcsStatusBroadcaster.refreshBranchStatus(input),
              { "rpc.aggregate": "vcs" },
            ),
        }),
      ),
    ),
    ThreadFindRpcGroup.toLayer(
      Effect.map(ThreadManagementService.ThreadManagementService, (threadManagement) =>
        ThreadFindRpcGroup.of({
          [ORCHESTRATION_V2_WS_METHODS.searchThread]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.searchThread,
              threadManagement.searchThread(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2ThreadFindError({
                      threadId: input.threadId,
                      message: "Could not search thread messages.",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: (input) =>
            observeRpcStream(
              ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
              threadManagement.searchThreadStream(input).pipe(
                Stream.mapError(
                  (cause) =>
                    new OrchestrationV2ThreadFindError({
                      threadId: input.threadId,
                      message: "Could not search the conversation.",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getThreadFindContext]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getThreadFindContext,
              threadManagement.getThreadFindContext(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2ThreadFindError({
                      threadId: input.threadId,
                      message: "Could not load the matching message.",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
        }),
      ),
    ),
    ThreadHandoffRpcGroup.toLayer(
      Effect.succeed(
        (() => {
          const requireLocalClient = <A, E>(
            effect: Effect.Effect<A, E | ThreadHandoffError>,
          ): Effect.Effect<A, E | ThreadHandoffError> =>
            currentSession.subject === "peer-link"
              ? Effect.fail(
                  new ThreadHandoffError({
                    reason: "refused",
                    message: "Peer link sessions cannot initiate cross-machine thread handoffs.",
                  }),
                )
              : effect;
          const runWithHandoff = <A>(
            fn: (
              svc: ThreadHandoff.ThreadHandoff["Service"],
            ) => Effect.Effect<A, ThreadHandoffError>,
          ): Effect.Effect<A, ThreadHandoffError> =>
            threadHandoff === undefined
              ? Effect.fail(
                  new ThreadHandoffError({
                    reason: "failed",
                    message: "Cross-machine thread handoff is unavailable on this server.",
                  }),
                )
              : requireLocalClient(fn(threadHandoff));
          return ThreadHandoffRpcGroup.of({
            [WS_METHODS.threadHandoffOptions]: (input) =>
              observeRpcEffect(
                WS_METHODS.threadHandoffOptions,
                runWithHandoff((svc) => svc.options(input)),
                { "rpc.aggregate": "threadHandoff", "orchestration_v2.thread_id": input.threadId },
              ),
            [WS_METHODS.threadHandoffStart]: (input) =>
              observeRpcEffect(
                WS_METHODS.threadHandoffStart,
                runWithHandoff((svc) => svc.start(input)),
                { "rpc.aggregate": "threadHandoff", "orchestration_v2.thread_id": input.threadId },
              ),
            [WS_METHODS.threadHandoffCancel]: (input) =>
              observeRpcEffect(
                WS_METHODS.threadHandoffCancel,
                runWithHandoff((svc) => svc.cancel(input).pipe(Effect.as({}))),
                { "rpc.aggregate": "threadHandoff", "orchestration_v2.thread_id": input.threadId },
              ),
            [WS_METHODS.threadHandoffAdopt]: (input) =>
              observeRpcEffect(
                WS_METHODS.threadHandoffAdopt,
                runWithHandoff((svc) => svc.adopt(input).pipe(Effect.as({}))),
                { "rpc.aggregate": "threadHandoff", "orchestration_v2.thread_id": input.threadId },
              ),
            [WS_METHODS.threadHandoffSubscribe]: (input) =>
              observeRpcStream(
                WS_METHODS.threadHandoffSubscribe,
                threadHandoffStore === undefined
                  ? Stream.fail(
                      new ThreadHandoffError({
                        reason: "failed",
                        message: "Cross-machine thread handoff state is unavailable.",
                      }),
                    )
                  : threadHandoffStore.subscribe(input.threadId).pipe(
                      Stream.mapError(
                        (cause) =>
                          new ThreadHandoffError({
                            reason: "failed",
                            message: cause.message,
                            cause,
                          }),
                      ),
                    ),
                { "rpc.aggregate": "threadHandoff", "orchestration_v2.thread_id": input.threadId },
              ),
          });
        })(),
      ),
    ),
    CoreWsRpcGroup.toLayer(
      Effect.gen(function* () {
        const currentSessionId = currentSession.sessionId;
        const computerUse = yield* ComputerUse.ComputerUse;
        const sql = yield* SqlClient.SqlClient;
        const databaseStorage = makeDatabaseStorage(sql);
        const storageCleanup = yield* StorageCleanup.StorageCleanup;
        const threadManagement = yield* ThreadManagementService.ThreadManagementService;
        const nativeChildWork = yield* NativeChildWorkQuery.NativeChildWorkQuery;
        const secretCheck = yield* SecretCheck.SecretCheck;
        const intakeContext = yield* Effect.context<
          | ThreadManagementService.ThreadManagementService
          | ThreadLaunchService.ThreadLaunchService
          | FileSystem.FileSystem
          | ServerConfig.ServerConfig
          | CancellationIntentStore.CancellationIntentStoreV2
          | OrchestrationCommandReceipts.OrchestrationCommandReceiptRepository
        >();
        const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const projectService = yield* ProjectService.ProjectService;
        const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
        const scratchThreadPromotion = yield* ScratchThreadPromotion;
        const threadSearch = yield* ThreadSearch.ThreadSearch;

        const providerSessionsV2 = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const analytics = yield* AnalyticsService.AnalyticsService;
        // Client-origin attribution (#7774): every thread/turn the connecting
        // client starts is credited to its surface + app version. Best-effort:
        // attribution must never fail the user's command.
        const originProps = clientAnalyticsProps;
        const recordClientCommandAnalytics = (command: OrchestrationV2Command) => {
          switch (command.type) {
            case "message.dispatch":
              return analytics.record("client.turn.requested", originProps).pipe(Effect.ignore);
            default:
              return Effect.void;
          }
        };
        const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
        const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
        const sessionSearch = yield* SessionSearch.SessionSearchService;
        const secretRequests = yield* SecretRequests.SecretRequests;
        const pullRequests = yield* PullRequestService.PullRequestService;
        const deviceService = yield* DeviceService.DeviceService;
        const deviceHostContext =
          yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
        const orchestrationEngine = yield* Orchestrator.OrchestratorV2;
        const crypto = yield* Crypto.Crypto;
        const serverCommandId = (tag: string) =>
          crypto.randomUUIDv4.pipe(
            Effect.orDie,
            Effect.map((id) => CommandId.make(`server:${tag}:${id}`)),
          );
        const usage = yield* UsageService.UsageService;
        const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
        const clientSettings = (value: ClientServerConfig["settings"]) =>
          usageProtocol.settings(ServerSettings.redactServerSettingsForClient(value));
        const projectSetupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
        const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const projectCloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
        const repositoryIdentityResolver =
          yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
        const agentSessionScanner = yield* AgentSessionScanner.AgentSessionScanner;
        const agentSessionImporter = yield* AgentSessionImporter.AgentSessionImporter;
        const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
        const keybindings = yield* Keybindings.Keybindings;
        const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
        const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
        const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
        const directEndpoints = yield* DirectEndpoints.DirectEndpoints;
        const legacyGit = yield* makeGitCore();
        const legacyGitEnvironment = yield* GitEnvironment.pipe(Effect.provide(GitEnvironmentLive));
        const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
        const withIdleCheckout = yield* makeCheckoutGuard(gitWorkflow);
        const review = yield* ReviewService.ReviewService;
        const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
        const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
        const terminalManager = yield* TerminalManager.TerminalManager;
        const previewManager = yield* PreviewManager.PreviewManager;
        const portDiscovery = yield* PortScanner.PortDiscovery;
        const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
        const modelManifest = yield* ModelManifest.ModelManifest;
        const providerVersionCache = yield* ProviderMaintenance.ProviderVersionCache;
        const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
        const acpRegistryCatalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
        const acpRegistryRuntimeCoordinator =
          yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
        const providerMaintenanceRunner =
          yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
        const providerAuth = yield* ProviderAuthService.ProviderAuthService;
        const providerInstallation = yield* makeProviderInstallation();
        const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
        const config = yield* ServerConfig.ServerConfig;
        const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
        const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
        const projectTransfer = makeProjectTransfer(
          projectService,
          repositoryIdentityResolver,
          legacyGit,
          workspaceFileSystem,
          serverEnvironment.getEnvironmentId,
        );
        const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
        const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
        yield* Effect.addFinalizer(() =>
          Ref.get(rpcClientIds).pipe(
            Effect.flatMap((clientIds) =>
              Effect.forEach(
                clientIds,
                (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
                {
                  discard: true,
                },
              ),
            ),
            Effect.ignore,
          ),
        );
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
        const automaticGitFetchInterval = serverSettings.getSettings.pipe(
          Effect.map(
            (settings) =>
              resolveServerBackgroundActivitySettings(settings).automaticGitFetchInterval,
          ),
          Effect.catch((cause) =>
            Effect.logWarning("Failed to read automatic Git fetch interval setting", {
              detail: cause.message,
            }).pipe(Effect.as(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL)),
          ),
        );
        const sourceControlRepositories =
          yield* SourceControlRepositoryService.SourceControlRepositoryService;
        const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
        const sessions = yield* SessionStore.SessionStore;
        const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
        const triage = yield* TriageService.TriageService;
        const hostResources = yield* HostResources.HostResources;
        const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
        const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
        const relayClient = yield* RelayClient.RelayClient;
        // A webhook URL starts agent runs, so only sessions that may operate
        // see it; read-only sessions still see the task itself.
        const withVisibleWebhookUrls = (result: ScheduledTaskListResult): ScheduledTaskListResult =>
          currentSession.scopes.includes(AuthOrchestrationOperateScope)
            ? result
            : {
                tasks: result.tasks.map(({ webhook: _webhook, ...task }) => task),
              };
        // RpcScopeAuthorization checks each RPC's declared scope before its handler
        // runs. This covers the one RPC whose scope depends on its input.
        const authorizeEffect = <A, E, R>(
          requiredScope: AuthEnvironmentScope,
          effect: Effect.Effect<A, E, R>,
        ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
          currentSession.scopes.includes(requiredScope)
            ? effect
            : Effect.fail(rpcAuthorizationError(requiredScope));

        const acpRegistryProject = Effect.fn("ws.acpRegistry.project")(function* (
          projectId: ProjectId,
        ) {
          const project = yield* projectService.getById(projectId).pipe(
            Effect.mapError(
              (cause) =>
                new AcpRegistryOperationError({
                  reason: "project_not_found",
                  message: `Project ${projectId} is unavailable.`,
                  cause,
                }),
            ),
          );
          return yield* Option.match(project, {
            onNone: () =>
              Effect.fail(
                new AcpRegistryOperationError({
                  reason: "project_not_found",
                  message: `Project ${projectId} was not found.`,
                }),
              ),
            onSome: Effect.succeed,
          });
        });

        const withAcpPolicy = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
          const reason = disallowedDriverReason(serverSettings.managedPolicy, "acpRegistry");
          return reason === undefined
            ? effect
            : Effect.fail(
                new AcpRegistryOperationError({ reason: "provider_disabled", message: reason }),
              );
        };

        const acpSessionManager = Effect.fn("ws.acpRegistry.sessionManager")(function* (
          instanceId: ProviderInstanceId,
        ) {
          const denied = yield* (
            providerInstances.policyDenial?.(instanceId) ?? Effect.succeed(undefined)
          );
          if (denied !== undefined) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_disabled",
              message: denied,
            });
          }
          const instance = yield* providerInstances.getInstance(instanceId);
          if (instance === undefined) {
            return yield* new AcpRegistryOperationError({
              reason: "instance_not_found",
              message: `Provider instance ${instanceId} was not found.`,
            });
          }
          if (instance.acpSessionManagement === undefined) {
            return yield* new AcpRegistryOperationError({
              reason: "session_list_unsupported",
              message: `Provider instance ${instanceId} does not expose ACP session management.`,
            });
          }
          return { instance, manager: instance.acpSessionManagement };
        });

        const importedAcpThreadId = (input: {
          readonly driver: ProviderDriverKind;
          readonly instanceId: ProviderInstanceId;
          readonly sessionId: string;
        }) =>
          IdAllocator.deriveThreadFromProviderThread({
            driver: input.driver,
            providerInstanceId: input.instanceId,
            nativeThreadId: input.sessionId,
          });

        const listAcpRegistrySessions = Effect.fn("ws.acpRegistry.listSessions")(function* (
          input: AcpRegistryListSessionsInput,
        ) {
          const project = yield* acpRegistryProject(input.projectId);
          const { instance, manager } = yield* acpSessionManager(input.instanceId);
          const listed = yield* manager.listSessions({
            cwd: project.workspaceRoot,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          });
          const sessions = yield* Effect.forEach(
            listed.sessions,
            (session) => {
              const threadId = importedAcpThreadId({
                driver: instance.driverKind,
                instanceId: input.instanceId,
                sessionId: session.sessionId,
              });
              return threadManagement.getThreadShell(threadId).pipe(
                Effect.map((thread) => ({
                  ...session,
                  importedThreadId: thread === null ? null : threadId,
                })),
                Effect.mapError(
                  (cause) =>
                    new AcpRegistryOperationError({
                      reason: "session_import_failed",
                      message: "Could not inspect existing imported ACP sessions.",
                      cause,
                    }),
                ),
              );
            },
            { concurrency: 16 },
          );
          return { ...listed, sessions };
        });

        const importAcpRegistrySession = Effect.fn("ws.acpRegistry.importSession")(function* (
          input: AcpRegistryImportSessionInput,
        ) {
          return yield* acpRegistryRuntimeCoordinator.withSessionMutation(
            Effect.gen(function* () {
              yield* acpRegistryProject(input.projectId);
              const { instance } = yield* acpSessionManager(input.instanceId);
              const providerSnapshot = yield* instance.snapshot.getSnapshot;
              if (
                providerSnapshot.nativeSessions?.canLoad !== true &&
                providerSnapshot.nativeSessions?.canResume !== true
              ) {
                return yield* new AcpRegistryOperationError({
                  reason: "session_resume_unsupported",
                  message: "The ACP agent cannot load or resume native sessions.",
                });
              }
              const threadId = importedAcpThreadId({
                driver: instance.driverKind,
                instanceId: input.instanceId,
                sessionId: input.sessionId,
              });
              const existing = yield* threadManagement.getThreadShell(threadId).pipe(
                Effect.mapError(
                  (cause) =>
                    new AcpRegistryOperationError({
                      reason: "session_import_failed",
                      message: "Could not inspect the imported ACP session mapping.",
                      cause,
                    }),
                ),
              );
              if (existing !== null) return { threadId, imported: false } as const;

              const provider = (yield* providerRegistry.getProviders).find(
                (candidate) => candidate.instanceId === input.instanceId,
              );
              const model =
                provider?.models.find((candidate) => candidate.isDefault)?.slug ??
                provider?.models[0]?.slug ??
                "default";
              const commandId = CommandId.make(yield* crypto.randomUUIDv4.pipe(Effect.orDie));
              const launched = yield* Effect.result(
                startup.enqueueCommand(
                  threadLaunch.launch({
                    commandId,
                    threadId,
                    projectId: input.projectId,
                    title: input.title ?? "Imported ACP session",
                    modelSelection: { instanceId: input.instanceId, model },
                    runtimeMode: "approval-required",
                    interactionMode: "default",
                    workspaceStrategy: { type: "root" },
                    importedNativeThread: {
                      ref: {
                        driver: instance.driverKind,
                        nativeId: input.sessionId,
                        strength: "strong",
                      },
                      metadata: {
                        itemIdentityVersion: 2,
                        ...(input.title === undefined ? {} : { title: input.title }),
                        ...(input.updatedAt === undefined ? {} : { updatedAt: input.updatedAt }),
                      },
                    },
                    createdBy: "user",
                    creationSource: "web",
                  }),
                ),
              );
              if (Result.isFailure(launched)) {
                const racedImport = yield* threadManagement.getThreadShell(threadId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new AcpRegistryOperationError({
                        reason: "session_import_failed",
                        message: "Could not inspect the imported ACP session after launch failed.",
                        cause,
                      }),
                  ),
                );
                if (racedImport !== null) return { threadId, imported: false } as const;
                return yield* new AcpRegistryOperationError({
                  reason: "session_import_failed",
                  message: "Could not create a Tabs thread for the ACP session.",
                  cause: launched.failure,
                });
              }
              return { threadId, imported: true } as const;
            }),
          );
        });

        const deleteAcpRegistrySession = Effect.fn("ws.acpRegistry.deleteSession")(function* (
          input: AcpRegistryDeleteSessionInput,
        ) {
          return yield* acpRegistryRuntimeCoordinator.withSessionMutation(
            Effect.gen(function* () {
              const project = yield* acpRegistryProject(input.projectId);
              const { instance, manager } = yield* acpSessionManager(input.instanceId);
              const snapshot = yield* instance.snapshot.getSnapshot;
              if (snapshot.nativeSessions?.canDelete !== true) {
                return yield* new AcpRegistryOperationError({
                  reason: "session_delete_unsupported",
                  message: "The ACP agent does not advertise session deletion.",
                });
              }
              const threadId = importedAcpThreadId({
                driver: instance.driverKind,
                instanceId: input.instanceId,
                sessionId: input.sessionId,
              });
              const importedThread = yield* threadManagement.getThreadShell(threadId).pipe(
                Effect.mapError(
                  (cause) =>
                    new AcpRegistryOperationError({
                      reason: "session_delete_failed",
                      message: "Could not inspect the imported ACP session mapping.",
                      cause,
                    }),
                ),
              );
              if (importedThread !== null) {
                return yield* new AcpRegistryOperationError({
                  reason: "session_delete_failed",
                  message:
                    "Delete the imported Tabs thread before deleting its native ACP session.",
                });
              }
              yield* manager.deleteSession({
                cwd: project.workspaceRoot,
                sessionId: input.sessionId,
              });
              return { deleted: true } as const;
            }),
          );
        });

        const listAcpRegistryProviders = Effect.fn("ws.acpRegistry.listProviders")(function* (
          input: AcpRegistryListProvidersInput,
        ) {
          const project = yield* acpRegistryProject(input.projectId);
          const { instance, manager } = yield* acpSessionManager(input.instanceId);
          const snapshot = yield* instance.snapshot.getSnapshot;
          if (snapshot.configurableProviders !== true) {
            return yield* new AcpRegistryOperationError({
              reason: "providers_unsupported",
              message: "The ACP agent does not advertise provider configuration.",
            });
          }
          return yield* manager.listProviders(project.workspaceRoot);
        });

        const setAcpRegistryProvider = Effect.fn("ws.acpRegistry.setProvider")(function* (
          input: AcpRegistrySetProviderInput,
        ) {
          const project = yield* acpRegistryProject(input.projectId);
          const { manager } = yield* acpSessionManager(input.instanceId);
          if (input.headers !== undefined && Object.keys(input.headers).length > 32) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message: "ACP provider configuration accepts at most 32 headers.",
            });
          }
          const listed = yield* manager.listProviders(project.workspaceRoot);
          const provider = listed.providers.find(
            (candidate) => candidate.providerId === input.providerId,
          );
          if (provider === undefined || !provider.supported.includes(input.apiType)) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message: `Provider ${input.providerId} does not support ${input.apiType}.`,
            });
          }
          yield* providerSessionManager.closeInstance(input.instanceId).pipe(
            Effect.mapError(
              (cause) =>
                new AcpRegistryOperationError({
                  reason: "provider_configuration_failed",
                  message: "Could not stop live sessions before updating the ACP provider.",
                  cause,
                }),
            ),
          );
          yield* manager.setProvider({
            cwd: project.workspaceRoot,
            providerId: input.providerId,
            apiType: input.apiType,
            baseUrl: input.baseUrl,
            ...(input.headers === undefined ? {} : { headers: input.headers }),
          });
          yield* providerRegistry.refreshInstance(input.instanceId);
          return { configured: true } as const;
        });

        const disableAcpRegistryProvider = Effect.fn("ws.acpRegistry.disableProvider")(function* (
          input: AcpRegistryDisableProviderInput,
        ) {
          const project = yield* acpRegistryProject(input.projectId);
          const { manager } = yield* acpSessionManager(input.instanceId);
          const listed = yield* manager.listProviders(project.workspaceRoot);
          const provider = listed.providers.find(
            (candidate) => candidate.providerId === input.providerId,
          );
          if (provider === undefined || provider.required) {
            return yield* new AcpRegistryOperationError({
              reason: "provider_configuration_failed",
              message:
                provider === undefined
                  ? `Provider ${input.providerId} was not advertised by the ACP agent.`
                  : `Provider ${input.providerId} is required and cannot be disabled.`,
            });
          }
          yield* providerSessionManager.closeInstance(input.instanceId).pipe(
            Effect.mapError(
              (cause) =>
                new AcpRegistryOperationError({
                  reason: "provider_configuration_failed",
                  message: "Could not stop live sessions before disabling the ACP provider.",
                  cause,
                }),
            ),
          );
          yield* manager.disableProvider({
            cwd: project.workspaceRoot,
            providerId: input.providerId,
          });
          yield* providerRegistry.refreshInstance(input.instanceId);
          return { disabled: true } as const;
        });
        const loadAuthAccessSnapshot = () =>
          Effect.all({
            pairingLinks: serverAuth.listPairingLinks(),
            clientSessions: serverAuth.listClientSessions(currentSessionId),
          }).pipe(
            Effect.mapError(
              (error) =>
                new AuthAccessStreamError({
                  message: error.message,
                }),
            ),
          );

        const loadServerConfig = (options: {
          readonly usageLimitsCommand: boolean;
          readonly workspaceSnapshotsOnDemand?: boolean;
          /** Only for callers that receive late editor updates afterwards. */
          readonly editorDiscoveryTimeout?: Duration.Input;
        }) =>
          Effect.gen(function* () {
            const keybindingsConfig = yield* keybindings.loadConfigState;
            const currentProviders = yield* providerRegistry.getProviders;
            const sources = usageProtocol.snapshots(yield* usageLimitSources.current);
            const fullProviders = options.usageLimitsCommand
              ? withUsageLimitsCommands(currentProviders, sources)
              : currentProviders;
            const providers = options.workspaceSnapshotsOnDemand
              ? omitProviderWorkspaceSnapshots(fullProviders)
              : fullProviders;
            const effective = yield* serverSettings.getSettings;
            const settings = clientSettings(effective);
            const canManageProviders = RpcAuthorization.canManageProviders(currentSession.scopes);
            const environment = yield* serverEnvironment.getDescriptor;
            const auth = yield* serverAuth.getDescriptor();
            const scratchWorkspaceRoot = yield* managedFolders.scratchRoot;
            const editorTimeout = options.editorDiscoveryTimeout ?? CONFIG_DISCOVERY_TIMEOUT;
            // Independent probes run together, so a slow host costs the longest
            // wait once rather than every timeout in sequence.
            const [editorConfig, resolvedRemoteOpenTargets, resolvedDirectEndpoints] =
              yield* Effect.all(
                [
                  Effect.flatMap(
                    resolveAvailableEditorsForConfig(
                      externalLauncher.resolveAvailableEditors(),
                      editorTimeout,
                    ),
                    (editors) =>
                      resolveEditorConfig(
                        editors,
                        resolveFileManagerRevealKindForConfig(
                          externalLauncher.resolveFileManagerRevealKind(),
                          editorTimeout,
                        ),
                      ),
                  ),
                  // Same discovery-with-timeout treatment as editors: a slow probe
                  // must not stall server.getConfig, so it degrades to no targets.
                  resolveAvailableEditorsForConfig(remoteOpenTargets.resolveTargets()),
                  resolveAvailableEditorsForConfig(directEndpoints.resolve()),
                ],
                { concurrency: "unbounded" },
              );

            return {
              environment,
              auth,
              cwd: config.cwd,
              deepSeekProfiles: providers
                .filter((provider) => provider.driver === "openrouter")
                .flatMap((provider) => {
                  const entry = settings.providerInstances[provider.instanceId];
                  const providerConfig = (entry?.config ?? settings.providers.openrouter) as {
                    harness?: string;
                    deepseekBinaryPath?: string;
                  };
                  const home = deepSeekHarnessHome(config.stateDir, provider.instanceId);
                  return [
                    {
                      instanceId: provider.instanceId,
                      name: provider.displayName ?? provider.instanceId,
                      home,
                      profileDirectory: nodePath.join(home, "profiles", "acp"),
                      executable: providerConfig.deepseekBinaryPath || "dsh",
                    },
                  ];
                }),
              keybindingsConfigPath: config.keybindingsConfigPath,
              keybindings: keybindingsConfig.keybindings,
              issues: keybindingsConfig.issues,
              providers,
              ...(usageProtocol.modern ? { usageLimitSources: sources } : {}),
              ...(options.workspaceSnapshotsOnDemand ? { workspaceSnapshotsOmitted: true } : {}),
              ...editorConfig,
              remoteOpenTargets: resolvedRemoteOpenTargets,
              directEndpoints: resolvedDirectEndpoints,
              observability: {
                logsDirectoryPath: config.logsDir,
                localTracingEnabled: true,
                ...(config.otlpTracesUrl !== undefined
                  ? { otlpTracesUrl: config.otlpTracesUrl }
                  : {}),
                otlpTracesEnabled: config.otlpTracesUrl !== undefined,
                ...(config.otlpMetricsUrl !== undefined
                  ? { otlpMetricsUrl: config.otlpMetricsUrl }
                  : {}),
                otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
                ...(config.otlpLogsUrl !== undefined ? { otlpLogsUrl: config.otlpLogsUrl } : {}),
                otlpLogsEnabled: config.otlpLogsUrl !== undefined,
              },
              settings,
              ...(serverSettings.managedPolicy === undefined
                ? {}
                : { managedPolicy: serverSettings.managedPolicy }),
              shellResumeCompletionMarker: true,
              shellThreadFamilies: true,
              canStopClaudeWorkflow: currentSession.scopes.includes(AuthOrchestrationOperateScope),
              canStopSubagent: currentSession.scopes.includes(AuthOrchestrationOperateScope),
              canManageProviders,
              ...(canManageProviders
                ? { providerAccountVersions: providerAccountVersions(effective) }
                : {}),
              canPrepareTriage:
                Option.isSome(scratchWorkspaceRoot) &&
                currentSession.scopes.includes(AuthOrchestrationOperateScope),
              shellOlderSettled: true,
              threadResumeCompletionMarker: true,
              threadSnapshotPagination: true,
              ...Option.match(scratchWorkspaceRoot, {
                onNone: () => ({}),
                onSome: (root) => ({
                  scratchWorkspaceRoot: root,
                  canCreateProjectFromThread: currentSession.scopes.includes(
                    AuthOrchestrationOperateScope,
                  ),
                }),
              }),
              newProjectsRoot: managedFolders.namedProjectsRoot,
            };
          });

        const refreshGitStatus = (cwd: string) =>
          vcsStatusBroadcaster
            .refreshStatus(cwd)
            .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);

        const getOrchestrationV2ArchivedShellSnapshot = sql
          .withTransaction(
            Effect.gen(function* () {
              const threads = yield* threadManagement.getShellSnapshot({ location: "archive" });
              return {
                schemaVersion: threads.schemaVersion,
                snapshotSequence: yield* applicationEvents.latestApplicationSequence,
                projects: yield* projectStore.listShells(),
                threads: threads.archivedThreads,
              } as const;
            }),
          )
          .pipe(
            Effect.flatMap((snapshot) =>
              enrichProjectShells(snapshot.projects).pipe(
                Effect.map(({ projects }) => ({ ...snapshot, projects })),
              ),
            ),
            Effect.mapError(
              (cause) =>
                new OrchestrationV2GetShellSnapshotError({
                  message: "Failed to load archived thread snapshot",
                  cause,
                }),
            ),
          );

        const subscribeOrchestrationV2ArchivedShell = Effect.fn(
          "ws.orchestrationV2.subscribeArchivedShell",
        )(function* () {
          const snapshot = yield* getOrchestrationV2ArchivedShellSnapshot;
          const live = threadManagement
            .streamStoredEventsFrom({ afterSequence: snapshot.snapshotSequence })
            .pipe(
              Stream.groupedWithin(512, Duration.millis(50)),
              Stream.mapEffect((events) =>
                Effect.forEach(
                  coalesceStoredThreadEvents(Array.from(events)),
                  (stored) =>
                    threadManagement
                      .getThreadShell(stored.event.threadId)
                      .pipe(
                        Effect.map((shell) =>
                          archivedShellStreamItemFromThreadShell({ stored, shell }),
                        ),
                      ),
                  { concurrency: 8 },
                ),
              ),
              Stream.flatMap(Stream.fromIterable),
              Stream.filterMap((item) => (item === null ? Result.failVoid : Result.succeed(item))),
              (stream) => bufferLiveStream(stream),
              Stream.mapError(
                (cause) =>
                  new OrchestrationV2GetShellSnapshotError({
                    message: "Failed while streaming archived threads",
                    cause,
                  }),
              ),
            );
          return Stream.concat(rpcInitialItems([{ kind: "snapshot" as const, snapshot }]), live);
        });

        const mutateProject = Effect.fn("ws.projects.mutate")(function* (
          mutation: ProjectMutation,
        ) {
          const result = yield* projectMutationOperation(projectService, mutation);
          if (mutation.type === "project.delete")
            yield* projectCloneTracker.discard(mutation.projectId);
          return result;
        });

        const handlers = CoreWsRpcGroup.of({
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
              startup
                .enqueueCommand(
                  // A retry also restarts the preparation work the launch owns.
                  (command.type === "prepared-run.retry"
                    ? threadLaunch.retryPreparation({
                        ...command,
                        projectCommands: currentSession.scopes.includes(AuthTerminalOperateScope),
                      })
                    : ThreadMessageIntake.dispatchCommand(
                        ThreadManagementService.withCreationProvenance(command, {
                          createdBy: "user",
                          creationSource:
                            "creationSource" in command && command.creationSource
                              ? command.creationSource
                              : "web",
                        }),
                      )
                  ).pipe(Effect.provide(intakeContext)),
                )
                .pipe(
                  Effect.tap(() => recordClientCommandAnalytics(command)),
                  Effect.map((result) => {
                    const runEvent = result.storedEvents.find(
                      (e) => e.event.type === "run.created",
                    );
                    const runId =
                      runEvent && "runId" in runEvent.event ? runEvent.event.runId : undefined;
                    return {
                      sequence: result.sequence,
                      ...(runId ? { runId } : {}),
                    };
                  }),
                  Effect.mapError((cause) => {
                    const detail = userFacingDispatchErrorMessage(cause);
                    return new OrchestrationV2DispatchCommandError({
                      commandId: command.commandId,
                      commandType: command.type,
                      message: detail ?? "Failed to dispatch orchestration V2 command",
                      ...(detail === undefined ? {} : { detail }),
                      cause,
                    });
                  }),
                ),
              {
                "rpc.aggregate": "orchestrationV2",
                "orchestration_v2.command_id": command.commandId,
                "orchestration_v2.command_type": command.type,
                "orchestration_v2.thread_id":
                  command.type === "thread.fork" || command.type === "thread.merge_back"
                    ? command.targetThreadId
                    : command.type === "delegated_task.request" ||
                        command.type === "delegated_task.wake-policy" ||
                        command.type === "delegated_task.completion-delivery.acknowledge" ||
                        command.type === "delegated_task.completion-delivery.dispose" ||
                        command.type === "thread.created.record"
                      ? command.parentThreadId
                      : command.threadId,
                ...(command.type === "thread.fork" || command.type === "thread.merge_back"
                  ? { "orchestration_v2.source_thread_id": command.sourceThreadId }
                  : {}),
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getNativeChildWork]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
              nativeChildWork.getNativeChildWork(input),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getWorkflowScript]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
              readWorkflowScript({ scriptPath: input.scriptPath }),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getTurnItem]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getTurnItem,
              threadManagement.getTurnItem(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2GetThreadProjectionError({
                      threadId: input.threadId,
                      message: "Failed to load turn item",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getTurnDiff]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
              checkpointDiffQuery.getTurnDiff(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationGetTurnDiffError({
                      message: "Failed to load turn diff",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
              checkpointDiffQuery.getFullThreadDiff(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationGetFullThreadDiffError({
                      message: "Failed to load full thread diff",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.searchThreads]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.searchThreads,
              threadSearch.search(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationSearchThreadsError({
                      message: "Failed to search threads",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: (_input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
              getOrchestrationV2ArchivedShellSnapshot,
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getThreadFamily]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getThreadFamily,
              readThreadFamilyPage(input),
              {
                "rpc.aggregate": "orchestration",
                "orchestration_v2.thread_id": input.threadId,
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: (input) =>
            observeRpcEffect(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, readThreadTitles(input), {
              "rpc.aggregate": "orchestration",
            }),
          [ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
              readThreadLinkMetadata(input),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
              readWorktreeThreadIds(input),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
              loadOlderSettledThreadsPage({
                sql,
                listThreads: threadManagement.listOlderSettledThreads(input),
                getShellSnapshot: (options) => threadManagement.getShellSnapshot(options),
                latestSequence: applicationEvents.latestApplicationSequence,
              }).pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationV2GetShellSnapshotError({
                      message: "Failed to load older settled threads",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
              // Pre-pagination clients still call this compatibility endpoint.
              // Keep stale clients from materializing an unbounded transcript.
              threadManagement
                .getThreadSnapshotWindow(input.threadId, {
                  rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
                })
                .pipe(
                  Effect.map((snapshot) =>
                    projectThreadProjectionForWire(
                      buildBoundedThreadProjection({
                        projection: snapshot.projection,
                        snapshotSequence: snapshot.snapshotSequence,
                      }).projection,
                    ),
                  ),
                  Effect.map((projection) =>
                    input.acceptDedupedBodies ? dedupeSnapshotBodies(projection) : projection,
                  ),
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationV2GetThreadProjectionError({
                        threadId: input.threadId,
                        message: `Failed to load orchestration V2 thread ${input.threadId}`,
                        cause,
                      }),
                  ),
                ),
              {
                "rpc.aggregate": "orchestrationV2",
                "orchestration_v2.thread_id": input.threadId,
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.launchThread]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.launchThread,
              startup
                .enqueueCommand(
                  ThreadMessageIntake.launchThread({
                    commandId: input.commandId,
                    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
                    ...(input.reuseExistingThread === undefined
                      ? {}
                      : { reuseExistingThread: input.reuseExistingThread }),
                    projectId: input.projectId,
                    title: input.title,
                    ...(input.generateTitle === undefined
                      ? {}
                      : { generateTitle: input.generateTitle }),
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    workspaceStrategy: input.workspaceStrategy,
                    projectCommands: currentSession.scopes.includes(AuthTerminalOperateScope),
                    ...(input.initialMessage === undefined
                      ? {}
                      : {
                          initialMessage: {
                            ...(input.initialMessage.messageId === undefined
                              ? {}
                              : { messageId: input.initialMessage.messageId }),
                            text: input.initialMessage.text,
                            attachments: input.initialMessage.attachments,
                            ...(input.initialMessage.context === undefined
                              ? {}
                              : { context: input.initialMessage.context }),
                          },
                        }),
                    createdBy: "user",
                    creationSource: input.creationSource ?? "web",
                  }).pipe(Effect.provide(intakeContext)),
                )
                .pipe(
                  Effect.tap(() =>
                    analytics
                      .record("client.thread.started", originProps)
                      .pipe(
                        Effect.andThen(
                          input.initialMessage === undefined
                            ? Effect.void
                            : analytics.record("client.turn.requested", originProps),
                        ),
                        Effect.ignore,
                      ),
                  ),
                  Effect.map((result) => ({
                    ...result,
                    projection: projectThreadProjectionForWire(result.projection),
                  })),
                  Effect.catchTags({
                    AttachmentClaimError: (cause) =>
                      new OrchestrationV2ThreadLaunchError({
                        commandId: input.commandId,
                        projectId: input.projectId,
                        message: cause.message,
                        cause,
                      }),
                    ThreadLaunchError: (cause) =>
                      new OrchestrationV2ThreadLaunchError({
                        commandId: input.commandId,
                        projectId: input.projectId,
                        message: cause.policyReason ?? "Failed to launch thread",
                        cause,
                      }),
                    ServerRuntimeStartupError: (cause) =>
                      new OrchestrationV2ThreadLaunchError({
                        commandId: input.commandId,
                        projectId: input.projectId,
                        message: "Failed to launch thread",
                        cause,
                      }),
                  }),
                ),
              {
                "rpc.aggregate": "orchestration",
                "orchestration_v2.command_id": input.commandId,
                "orchestration_v2.project_id": input.projectId,
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.subscribeArchivedShell]: (_input) =>
            observeRpcStreamEffect(
              ORCHESTRATION_V2_WS_METHODS.subscribeArchivedShell,
              subscribeOrchestrationV2ArchivedShell(),
              { "rpc.aggregate": "orchestration" },
            ),
          [ORCHESTRATION_V2_WS_METHODS.subscribeShell]: (input) =>
            observeRpcStreamEffect(
              ORCHESTRATION_V2_WS_METHODS.subscribeShell,
              subscribeOrchestrationV2Shell(input),
              {
                "rpc.aggregate": "orchestrationV2",
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input) =>
            observeRpcStreamEffect(
              ORCHESTRATION_V2_WS_METHODS.subscribeThread,
              subscribeOrchestrationV2Thread(input),
              {
                "rpc.aggregate": "orchestrationV2",
                "orchestration_v2.thread_id": input.threadId,
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.reconcileIntake]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.reconcileIntake,
              ThreadMessageIntake.reconcileIntake(input)
                .pipe(Effect.provide(intakeContext))
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationV2ReconcileIntakeError({
                        threadId: input.threadId,
                        messageId: input.messageId,
                        message: "Failed to reconcile intake",
                        cause,
                      }),
                  ),
                ),
              {
                "rpc.aggregate": "orchestrationV2",
                "orchestration_v2.thread_id": input.threadId,
                "orchestration_v2.message_id": input.messageId,
              },
            ),
          [ORCHESTRATION_V2_WS_METHODS.recordCancellationIntent]: (input) =>
            observeRpcEffect(
              ORCHESTRATION_V2_WS_METHODS.recordCancellationIntent,
              ThreadMessageIntake.recordCancellationIntent(input)
                .pipe(Effect.provide(intakeContext))
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationV2RecordCancellationIntentError({
                        threadId: input.threadId,
                        messageId: input.messageId,
                        message: "Failed to record cancellation intent",
                        cause,
                      }),
                  ),
                ),
              {
                "rpc.aggregate": "orchestrationV2",
                "orchestration_v2.thread_id": input.threadId,
                "orchestration_v2.message_id": input.messageId,
              },
            ),
          [WS_METHODS.sessionSearchQuery]: (input) =>
            observeRpcEffect(WS_METHODS.sessionSearchQuery, sessionSearch.query(input), {
              "rpc.aggregate": "sessionSearch",
            }),
          [WS_METHODS.sessionSearchStatus]: (_input) =>
            observeRpcEffect(WS_METHODS.sessionSearchStatus, sessionSearch.status, {
              "rpc.aggregate": "sessionSearch",
            }),
          [WS_METHODS.sessionSearchReindex]: (input) =>
            observeRpcEffect(WS_METHODS.sessionSearchReindex, sessionSearch.reindex(input), {
              "rpc.aggregate": "sessionSearch",
            }),
          [WS_METHODS.sessionSearchResume]: (input) =>
            observeRpcEffect(WS_METHODS.sessionSearchResume, sessionSearch.resume(input), {
              "rpc.aggregate": "sessionSearch",
            }),
          [WS_METHODS.sessionSearchPreview]: (input) =>
            observeRpcEffect(WS_METHODS.sessionSearchPreview, sessionSearch.preview(input), {
              "rpc.aggregate": "sessionSearch",
            }),
          [WS_METHODS.scheduledTasksList]: (_input) =>
            observeRpcEffect(
              WS_METHODS.scheduledTasksList,
              scheduledTasks.list().pipe(Effect.map(withVisibleWebhookUrls)),
              { "rpc.aggregate": "scheduledTasks" },
            ),
          [WS_METHODS.scheduledTasksSubscribe]: (_input) =>
            observeRpcStream(
              WS_METHODS.scheduledTasksSubscribe,
              scheduledTasks.subscribeList().pipe(Stream.map(withVisibleWebhookUrls)),
              { "rpc.aggregate": "scheduledTasks" },
            ),
          [WS_METHODS.scheduledTasksUpsert]: (input) =>
            observeRpcEffect(WS_METHODS.scheduledTasksUpsert, scheduledTasks.upsert(input), {
              "rpc.aggregate": "scheduledTasks",
            }),
          [WS_METHODS.scheduledTasksSetEnabled]: (input) =>
            observeRpcEffect(
              WS_METHODS.scheduledTasksSetEnabled,
              scheduledTasks.setEnabled(input),
              {
                "rpc.aggregate": "scheduledTasks",
                "scheduled_task.id": input.id,
              },
            ),
          [WS_METHODS.scheduledTasksDelete]: (input) =>
            observeRpcEffect(WS_METHODS.scheduledTasksDelete, scheduledTasks.delete(input), {
              "rpc.aggregate": "scheduledTasks",
              "scheduled_task.id": input.id,
            }),
          [WS_METHODS.scheduledTasksRunNow]: (input) =>
            observeRpcEffect(WS_METHODS.scheduledTasksRunNow, scheduledTasks.runNow(input), {
              "rpc.aggregate": "scheduledTasks",
              "scheduled_task.id": input.id,
            }),
          [WS_METHODS.scheduledTasksRotateWebhookToken]: (input) =>
            observeRpcEffect(
              WS_METHODS.scheduledTasksRotateWebhookToken,
              scheduledTasks.rotateWebhookToken(input),
              { "rpc.aggregate": "scheduledTasks", "scheduled_task.id": input.id },
            ),
          [WS_METHODS.agentFeedbackAnswerRequest]: (input) =>
            Option.isSome(agentFeedback)
              ? agentFeedback.value.answer(input)
              : Effect.fail(new AgentFeedbackRequestError({ reason: "feedback_off" })),
          [WS_METHODS.secretsAnswerRequest]: (input) =>
            observeRpcEffect(WS_METHODS.secretsAnswerRequest, secretRequests.answer(input), {
              "rpc.aggregate": "secrets",
              "orchestration_v2.thread_id": input.threadId,
            }),
          [WS_METHODS.scheduledTasksListWebhookDeliveries]: (input) =>
            observeRpcEffect(
              WS_METHODS.scheduledTasksListWebhookDeliveries,
              scheduledTasks.listWebhookDeliveries(input),
              { "rpc.aggregate": "scheduledTasks", "scheduled_task.id": input.id },
            ),
          [WS_METHODS.scheduledTasksGetWebhookDelivery]: (input) =>
            observeRpcEffect(
              WS_METHODS.scheduledTasksGetWebhookDelivery,
              scheduledTasks.getWebhookDelivery(input),
              { "rpc.aggregate": "scheduledTasks", "scheduled_task.id": input.id },
            ),
          [WS_METHODS.serverProbe]: (_input) =>
            observeRpcEffect(WS_METHODS.serverProbe, Effect.succeed({}), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverGetConfig]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverGetConfig,
              loadServerConfig({
                usageLimitsCommand: false,
                ...(input.workspaceSnapshotsOnDemand ? { workspaceSnapshotsOnDemand: true } : {}),
              }),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverSearchAcpRegistry]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverSearchAcpRegistry,
              withAcpPolicy(
                acpRegistryCatalog
                  .search(input)
                  .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
              ),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverPrepareAcpRegistryAgent]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverPrepareAcpRegistryAgent,
              withAcpPolicy(
                acpRegistryCatalog
                  .prepare(input)
                  .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
              ),
              {
                "rpc.aggregate": "server",
                "acp_registry.agent_id": input.agentId,
              },
            ),
          [WS_METHODS.serverUninstallAcpRegistryManagedBinary]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverUninstallAcpRegistryManagedBinary,
              acpRegistryCatalog
                .uninstallManagedBinary(input)
                .pipe(Effect.mapError(AcpRegistrySupport.toAcpRegistryOperationError)),
              {
                "rpc.aggregate": "server",
                "acp_registry.agent_id": input.agentId,
              },
            ),
          [WS_METHODS.serverAcceptAcpRegistryUrlAuth]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverAcceptAcpRegistryUrlAuth,
              Effect.gen(function* () {
                const reason = yield* (
                  providerInstances.policyDenial?.(input.instanceId) ?? Effect.succeed(undefined)
                );
                if (reason !== undefined) return { accepted: false };
                const accepted =
                  yield* acpRegistryRuntimeCoordinator.acceptUrlAuthentication(input);
                return { accepted };
              }),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
              },
            ),
          [WS_METHODS.serverListAcpRegistrySessions]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverListAcpRegistrySessions,
              listAcpRegistrySessions(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverImportAcpRegistrySession]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverImportAcpRegistrySession,
              importAcpRegistrySession(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverDeleteAcpRegistrySession]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverDeleteAcpRegistrySession,
              deleteAcpRegistrySession(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverListAcpRegistryProviders]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverListAcpRegistryProviders,
              listAcpRegistryProviders(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverSetAcpRegistryProvider]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverSetAcpRegistryProvider,
              setAcpRegistryProvider(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverDisableAcpRegistryProvider]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverDisableAcpRegistryProvider,
              disableAcpRegistryProvider(input),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
                "project.id": input.projectId,
              },
            ),
          [WS_METHODS.serverLogoutAcpRegistry]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverLogoutAcpRegistry,
              Effect.gen(function* () {
                const { instance, manager } = yield* acpSessionManager(input.instanceId);
                const snapshot = yield* instance.snapshot.getSnapshot;
                if (snapshot.auth.canLogout !== true) {
                  return yield* new AcpRegistryOperationError({
                    reason: "logout_unsupported",
                    message: "The ACP agent does not advertise logout.",
                  });
                }
                if (instance.auth) {
                  yield* providerAuth.logout(input).pipe(
                    Effect.mapError(
                      (cause) =>
                        new AcpRegistryOperationError({
                          reason: "logout_failed",
                          message: "Could not sign out of the ACP agent.",
                          cause,
                        }),
                    ),
                  );
                } else {
                  yield* providerSessionManager.closeInstance(input.instanceId).pipe(
                    Effect.mapError(
                      (cause) =>
                        new AcpRegistryOperationError({
                          reason: "logout_failed",
                          message: "Could not stop live sessions before ACP logout.",
                          cause,
                        }),
                    ),
                  );
                  yield* manager.logout(config.cwd);
                }
                yield* providerRegistry.refreshInstance(input.instanceId);
                return { loggedOut: true } as const;
              }),
              {
                "rpc.aggregate": "server",
                "provider.instance_id": input.instanceId,
              },
            ),
          [WS_METHODS.serverGetProviderRuntimeModeLimits]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverGetProviderRuntimeModeLimits,
              Effect.gen(function* () {
                const instance = yield* providerInstances.getInstance(input.instanceId);
                if (!instance?.enabled || !instance.runtimeModeLimitsForCwd) return { limits: [] };
                return { limits: yield* instance.runtimeModeLimitsForCwd(input.cwd) };
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverRefreshProviders]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverRefreshProviders,
              Effect.gen(function* () {
                if (input.checkForUpdates)
                  return yield* providerMaintenanceRunner.checkForUpdates(input.instanceId);
                // Only explicit catalog refreshes bypass the model caches. Workspace
                // discovery and background status checks retain their timers.
                if (input.refreshModels) {
                  yield* modelManifest.forceRefresh;
                  const instances = yield* providerInstances.listInstances;
                  yield* Effect.forEach(
                    instances.filter(
                      (instance) =>
                        input.instanceId === undefined || input.instanceId === instance.instanceId,
                    ),
                    (instance) =>
                      Effect.gen(function* () {
                        yield* instance.invalidateCaches ?? Effect.void;
                        const maintenance = yield* instance.snapshot.resolveMaintenance({
                          fresh: true,
                        });
                        // Modern package probes and the compatibility resolver share a cache
                        // but historically used different keys.
                        if (maintenance.packageName) {
                          providerVersionCache.delete(maintenance.packageName);
                          providerVersionCache.delete(`npm:${maintenance.packageName}`);
                        }
                        if (maintenance.update?.lockKey === "homebrew") {
                          const name = maintenance.update.args.at(-1);
                          if (name) providerVersionCache.delete(`brew:${name}`);
                        }
                      }),
                    { concurrency: "unbounded", discard: true },
                  );
                }
                // An untargeted refresh is "re-read everything's status", which
                // includes quota from configured usage-limit sources. Awaited,
                // not forked: the RPC scope closes on return and would
                // interrupt a fork before the hub answered.
                if (input.instanceId === undefined) {
                  yield* usageLimitSources.refresh;
                }
                let providers = yield* input.cwd !== undefined && input.instanceId !== undefined
                  ? providerRegistry.refreshWorkspaceSnapshot({
                      instanceId: input.instanceId,
                      cwd: input.cwd,
                      fresh: input.fresh === true,
                    })
                  : input.instanceId !== undefined
                    ? providerRegistry.refreshInstance(input.instanceId)
                    : providerRegistry.refresh();
                if (input.refreshModels) {
                  const instances = yield* providerInstances.listInstances;
                  for (const instance of instances) {
                    if (
                      !instance.refreshModels ||
                      (input.instanceId !== undefined &&
                        input.instanceId !== instance.instanceId) ||
                      !providers.some(
                        (provider) =>
                          provider.instanceId === instance.instanceId &&
                          provider.enabled &&
                          provider.installed,
                      )
                    )
                      continue;
                    yield* instance.refreshModels().pipe(
                      Effect.mapError(
                        (error) =>
                          new ProviderSetupError({
                            instanceId: instance.instanceId,
                            operation: "refresh-models",
                            detail: error.detail,
                          }),
                      ),
                    );
                    providers = yield* providerRegistry.refreshInstance(instance.instanceId);
                  }
                }
                return input.workspaceSnapshotsOnDemand && input.instanceId && input.cwd
                  ? scopedProviderWorkspaceSnapshots(providers, {
                      instanceId: input.instanceId,
                      cwd: input.cwd,
                      fresh: input.fresh === true,
                    })
                  : { providers };
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.providerUploadFeedback]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerUploadFeedback,
              Effect.gen(function* () {
                const projection = yield* threadManagement.getThreadRecords(input.threadId, [
                  "providerThreads",
                ]);
                const providerThread =
                  projection.providerThreads.find(
                    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
                  ) ?? projection.providerThreads.at(-1);
                const providerSessionId = providerThread?.providerSessionId ?? null;
                if (providerThread === undefined || providerSessionId === null) {
                  return yield* Effect.fail(
                    new ProviderUploadFeedbackError({
                      threadId: input.threadId,
                      cause: "No provider session has run in this thread yet.",
                    }),
                  );
                }
                const runtime = Option.getOrNull(yield* providerSessionsV2.get(providerSessionId));
                if (runtime === null) {
                  return yield* Effect.fail(
                    new ProviderUploadFeedbackError({
                      threadId: input.threadId,
                      cause: "The provider session is no longer running. Send a message first.",
                    }),
                  );
                }
                if (runtime.uploadFeedback === undefined) {
                  return yield* Effect.fail(
                    new ProviderUploadFeedbackError({
                      threadId: input.threadId,
                      cause: `Provider '${runtime.driver}' does not support feedback uploads.`,
                    }),
                  );
                }
                return yield* runtime.uploadFeedback({
                  providerThread,
                  ...(input.reason === undefined ? {} : { reason: input.reason }),
                });
              }).pipe(
                Effect.mapError((cause) =>
                  isProviderUploadFeedbackError(cause)
                    ? cause
                    : new ProviderUploadFeedbackError({
                        threadId: input.threadId,
                        cause,
                      }),
                ),
              ),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.serverUpdateProvider]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverUpdateProvider,
              providerMaintenanceRunner.updateProvider({
                provider: input.provider,
                instanceId: input.instanceId,
                targetVersion: input.targetVersion,
                expected: input.expected,
              }),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverRunProviderMaintenance]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverRunProviderMaintenance,
              Effect.gen(function* () {
                const reason = yield* (
                  providerInstances.policyDenial?.(input.instanceId) ?? Effect.succeed(undefined)
                );
                if (reason !== undefined) {
                  return yield* new ProviderSetupError({
                    instanceId: input.instanceId,
                    operation: "maintenance",
                    detail: reason,
                  });
                }
                const instance = yield* providerInstances.getInstance(input.instanceId);
                if (!instance) {
                  return yield* new ProviderSetupError({
                    instanceId: input.instanceId,
                    operation: "maintenance",
                    detail: "Provider instance was not found.",
                  });
                }
                const target = { provider: instance.driverKind, instanceId: input.instanceId };
                return yield* input.action === "install"
                  ? providerMaintenanceRunner.installProvider(target)
                  : providerMaintenanceRunner.updateProvider(target);
              }),
              { "rpc.aggregate": "server", "provider.instance_id": input.instanceId },
            ),
          [WS_METHODS.providerConsumeResetCredit]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerConsumeResetCredit,
              Effect.gen(function* () {
                if ("sourceId" in input) return yield* usageLimitSources.consumeResetCredit(input);
                const instance = yield* providerInstances.getInstance(input.instanceId);
                // A disabled instance must not spend anything on its account.
                if (instance === undefined || !instance.enabled) {
                  return yield* new ProviderSetupError({
                    instanceId: input.instanceId,
                    operation: "consume-reset-credit",
                    detail: instance
                      ? "This provider is disabled."
                      : "Provider instance not found.",
                  });
                }
                if (instance.consumeResetCredit === undefined) {
                  return yield* new ProviderSetupError({
                    instanceId: input.instanceId,
                    operation: "consume-reset-credit",
                    detail: "This provider does not bank reset credits.",
                  });
                }
                const outcome = yield* instance.consumeResetCredit().pipe(
                  Effect.mapError(
                    (error) =>
                      new ProviderSetupError({
                        instanceId: input.instanceId,
                        operation: "consume-reset-credit",
                        detail: error.detail,
                        cause: error,
                      }),
                  ),
                );
                return { outcome };
              }),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.providerAuthStart]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerAuthStart,
              providerAuth.start(input, currentSessionId),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.providerAuthRespond]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerAuthRespond,
              providerAuth.respond(input, currentSessionId),
              {
                "rpc.aggregate": "provider",
                instanceId: input.instanceId,
              },
            ),
          [WS_METHODS.providerAuthComplete]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerAuthComplete,
              providerAuth.complete(input, currentSessionId),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.chatGptReconnectProfile]: (input) => providerAuth.reconnectProfile(input),
          [WS_METHODS.chatGptImportProfile]: (input) => providerAuth.importProfile(input),
          [WS_METHODS.chatGptHandoffSubscribe]: (input) =>
            subscribeChatGptHandoff(input, currentSessionId),
          [WS_METHODS.codexAuthCallbackSubscribe]: (input) =>
            observeRpcStream(
              WS_METHODS.codexAuthCallbackSubscribe,
              subscribeCodexAuthCallback(input),
              {
                "rpc.aggregate": "provider",
              },
            ),
          [WS_METHODS.providerAuthCancel]: (input) =>
            observeRpcEffect(
              WS_METHODS.providerAuthCancel,
              providerAuth.cancel(input, currentSessionId),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.providerAuthLogout]: (input) =>
            observeRpcEffect(WS_METHODS.providerAuthLogout, providerAuth.logout(input), {
              "rpc.aggregate": "provider",
            }),
          [WS_METHODS.providerAuthSubscribe]: (input) =>
            observeRpcStream(
              WS_METHODS.providerAuthSubscribe,
              providerAuth.subscribe(input, currentSessionId),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.providerInstallStart]: (input) =>
            observeRpcEffect(WS_METHODS.providerInstallStart, providerInstallation.start(input), {
              "rpc.aggregate": "provider",
            }),
          [WS_METHODS.providerInstallCancel]: (input) =>
            observeRpcEffect(WS_METHODS.providerInstallCancel, providerInstallation.cancel(input), {
              "rpc.aggregate": "provider",
            }),
          [WS_METHODS.providerInstallSubscribe]: (input) =>
            observeRpcStream(
              WS_METHODS.providerInstallSubscribe,
              providerInstallation.subscribe(input),
              { "rpc.aggregate": "provider" },
            ),
          [WS_METHODS.providerInstallRemove]: (input) =>
            observeRpcEffect(WS_METHODS.providerInstallRemove, providerInstallation.remove(input), {
              "rpc.aggregate": "provider",
            }),
          [WS_METHODS.serverListStandaloneReleaseTracks]: () =>
            observeRpcEffect(
              WS_METHODS.serverListStandaloneReleaseTracks,
              Effect.gen(function* () {
                const { capabilities } = yield* serverEnvironment.getDescriptor;
                if (capabilities.standaloneServerReleaseTracks !== true) {
                  return yield* new ServerSelfUpdateError({
                    reason: "Release tracks require a standalone Tabs background service.",
                  });
                }
                const channels = ["stable", "nightly"] as const;
                const platform = cliArchivePlatformKey(process.platform, process.arch);
                const tracks = platform
                  ? yield* loadStandaloneReleaseTracks(platform, channels).pipe(
                      Effect.provide(FetchHttpClient.layer),
                    )
                  : new Map();
                return channels.map((channel) => ({
                  channel,
                  targetVersion: tracks.get(channel) ?? null,
                }));
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverUpdateServer]: (input) =>
            observeRpcEffect(WS_METHODS.serverUpdateServer, serverSelfUpdate.update(input), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
            observeRpcStream(
              WS_METHODS.serverUpdateServerWithProgress,
              Stream.callback<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>((queue) =>
                serverSelfUpdate
                  .update(input, (stage) =>
                    Queue.offer(queue, {
                      type: "progress",
                      stage,
                    }).pipe(Effect.asVoid),
                  )
                  .pipe(
                    Effect.flatMap((result) =>
                      Queue.offer(queue, {
                        type: "complete",
                        result,
                      }),
                    ),
                    Effect.catchTags({
                      ServerSelfUpdateError: (error) => Queue.fail(queue, error),
                    }),
                    Effect.andThen(Queue.end(queue)),
                    Effect.forkScoped,
                  ),
              ),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverCommitDesktopUpdate,
              serverSelfUpdate.commitDesktopUpdate(input.requestId),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverUpsertKeybinding]: (rule) =>
            observeRpcEffect(
              WS_METHODS.serverUpsertKeybinding,
              Effect.gen(function* () {
                const keybindingsConfig = yield* keybindings.upsertKeybindingRule(rule);
                return { keybindings: keybindingsConfig, issues: [] };
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverRemoveKeybinding]: (rule) =>
            observeRpcEffect(
              WS_METHODS.serverRemoveKeybinding,
              Effect.gen(function* () {
                const keybindingsConfig = yield* keybindings.removeKeybindingRule(rule);
                return { keybindings: keybindingsConfig, issues: [] };
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverGetSettings]: (_input) =>
            observeRpcEffect(
              WS_METHODS.serverGetSettings,
              serverSettings.getSettings.pipe(Effect.map(clientSettings)),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverGetStorageCleanupReport]: () =>
            observeRpcStream(WS_METHODS.serverGetStorageCleanupReport, storageCleanup.reports, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverRunStorageCleanup]: () =>
            observeRpcEffect(
              WS_METHODS.serverRunStorageCleanup,
              authorizeEffect(AuthTerminalOperateScope, storageCleanup.runNow),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverGetDatabaseStorage]: () =>
            observeRpcStream(
              WS_METHODS.serverGetDatabaseStorage,
              databaseStorage.changes(currentSession.scopes.includes(AuthTerminalOperateScope)),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverReclaimDatabaseSpace]: () =>
            observeRpcEffect(WS_METHODS.serverReclaimDatabaseSpace, databaseStorage.reclaim, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverUpdateSettings]: ({ patch, providerInstanceMutation }) =>
            observeRpcEffect(
              WS_METHODS.serverUpdateSettings,
              Effect.gen(function* () {
                if (
                  patch.workflowsEnabled !== undefined ||
                  patch.workflowSkippedRunsKept !== undefined
                ) {
                  yield* authorizeEffect(AuthTerminalOperateScope, Effect.void);
                }
                const deviceHosts = patch.deviceHosts
                  ? yield* remoteSshDeviceHosts(patch.deviceHosts).pipe(
                      Effect.provide(deviceHostContext),
                    )
                  : undefined;
                const nextPatch = { ...patch, ...(deviceHosts ? { deviceHosts } : {}) };
                const settings = yield* providerInstanceMutation === undefined
                  ? serverSettings.updateSettings(nextPatch)
                  : serverSettings.updateProviderInstance(providerInstanceMutation, nextPatch);
                if (!settings.computerUseEnabled) yield* computerUse.revokeAll;
                return clientSettings(settings);
              }),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverCheckSecretSource]: ({ source }) =>
            observeRpcEffect(WS_METHODS.serverCheckSecretSource, secretCheck.check(source), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverComputerUsePermissions]: (_input) =>
            observeRpcEffect(WS_METHODS.serverComputerUsePermissions, ComputerUse.readPermissions, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverNativeComputer]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverNativeComputer,
              Effect.gen(function* () {
                if (currentSession.subject !== "desktop-bootstrap") {
                  return yield* new NativeComputerError({
                    code: "local_desktop_required",
                    message:
                      "Manage desktop window access from the Tabs desktop app on this machine.",
                  });
                }
                const authorize = Effect.gen(function* () {
                  const settings = yield* serverSettings.getSettings.pipe(
                    Effect.mapError(
                      () =>
                        new ComputerUse.ComputerUseError({
                          code: "settings_unavailable",
                          message: "Computer use settings are unavailable.",
                        }),
                    ),
                  );
                  if (!settings.computerUseEnabled)
                    return yield* new ComputerUse.ComputerUseError({
                      code: "disabled",
                      message: "Enable Computer use in Settings > Labs.",
                    });
                  if (
                    input.op !== "attach" &&
                    input.op !== "attachReadOnly" &&
                    input.op !== "resume"
                  )
                    return;
                  const thread = yield* threadManagement.getThreadShell(input.threadId).pipe(
                    Effect.mapError(
                      () =>
                        new ComputerUse.ComputerUseError({
                          code: "thread_unavailable",
                          message: "The thread could not be loaded.",
                        }),
                    ),
                  );
                  if (!thread || thread.deletedAt !== null || thread.archivedAt !== null)
                    return yield* new ComputerUse.ComputerUseError({
                      code: "thread_unavailable",
                      message: "Open a saved thread before attaching a desktop window.",
                    });
                });
                return yield* computerUse.control(input, authorize).pipe(
                  Effect.map((state) => {
                    if (input.op !== "status" || state.grant) return state;
                    const codexCheck = readCodexComputerCheck(input.threadId);
                    return codexCheck ? { ...state, codexCheck } : state;
                  }),
                  Effect.mapError(
                    ({ code, message }) => new NativeComputerError({ code, message }),
                  ),
                );
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverDiscoverSourceControl]: (_input) =>
            observeRpcEffect(
              WS_METHODS.serverDiscoverSourceControl,
              sourceControlDiscovery.discover,
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverPrepareTriage]: () =>
            observeRpcEffect(WS_METHODS.serverPrepareTriage, triage.prepare(), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
            observeRpcEffect(
              WS_METHODS.serverGetTraceDiagnostics,
              TraceDiagnostics.readTraceDiagnostics({
                traceFilePath: config.serverTracePath,
                maxFiles: config.traceMaxFiles,
              }),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
            observeRpcEffect(WS_METHODS.serverGetProcessDiagnostics, processDiagnostics.read, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverGetResourceTelemetry]: (_input) =>
            observeRpcEffect(WS_METHODS.serverGetResourceTelemetry, resourceTelemetry.latest, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverGetHostResources]: (_input) =>
            observeRpcEffect(WS_METHODS.serverGetHostResources, hostResources.read, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverGetProcessResourceHistory,
              processResourceMonitor.readHistory(input),
              {
                "rpc.aggregate": "server",
              },
            ),
          [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverGetResourceTelemetryHistory,
              resourceTelemetry.readHistory(input),
              {
                "rpc.aggregate": "server",
              },
            ),
          "git.environment": (input) =>
            legacyGitEnvironment.detect(input).pipe(
              Effect.mapError(
                (error) =>
                  new LegacyGitCommandError({
                    operation: "environment",
                    command: "git/gh environment",
                    cwd: input.cwd,
                    detail: error.message,
                    cause: error,
                  }),
              ),
            ),
          "git.status": (input) => legacyGit.status(input),
          "git.listBranches": (input) => legacyGit.listBranches(input),
          "git.history": (input) => legacyGit.history(input),
          "git.stashList": (input) => legacyGit.listStashes(input),
          "git.listTags": (input) => legacyGit.listTags(input),
          [WS_METHODS.serverGetUsageSummary]: (input) =>
            observeRpcEffect(WS_METHODS.serverGetUsageSummary, usage.readSummary(input), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverRefreshUsageRates]: (_input) =>
            observeRpcEffect(WS_METHODS.serverRefreshUsageRates, usage.refreshRates, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverRetryResourceTelemetry]: (_input) =>
            observeRpcEffect(WS_METHODS.serverRetryResourceTelemetry, resourceTelemetry.retry, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverSignalProcess]: (input) =>
            observeRpcEffect(WS_METHODS.serverSignalProcess, processDiagnostics.signal(input), {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
            Ref.update(rpcClientIds, (clientIds) => {
              const next = new Set(clientIds);
              next.add(RpcClientId.make(metadata.client.id));
              return next;
            }).pipe(
              Effect.andThen(
                observeRpcEffect(
                  WS_METHODS.serverReportClientActivity,
                  backgroundPolicy.reportClientActivity(
                    currentSessionId,
                    RpcClientId.make(metadata.client.id),
                    input,
                  ),
                  { "rpc.aggregate": "server" },
                ),
              ),
              Effect.tap(() =>
                isActiveUsageReport(input)
                  ? analytics.record("client.interacted").pipe(Effect.ignoreCause)
                  : Effect.void,
              ),
            ),
          [WS_METHODS.serverReportHostPowerState]: (input) =>
            observeRpcEffect(
              WS_METHODS.serverReportHostPowerState,
              backgroundPolicy.reportHostPowerState(input),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.serverGetBackgroundPolicy]: (_input) =>
            observeRpcEffect(WS_METHODS.serverGetBackgroundPolicy, backgroundPolicy.snapshot, {
              "rpc.aggregate": "server",
            }),
          [WS_METHODS.cloudGetRelayClientStatus]: (_input) =>
            observeRpcEffect(WS_METHODS.cloudGetRelayClientStatus, relayClient.resolve, {
              "rpc.aggregate": "cloud",
            }),
          [WS_METHODS.cloudInstallRelayClient]: (_input) =>
            observeRpcStream(
              WS_METHODS.cloudInstallRelayClient,
              Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>(
                (queue) =>
                  relayClient
                    .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
                    .pipe(
                      Effect.flatMap((status) =>
                        Queue.offer(queue, {
                          type: "complete",
                          status,
                        }),
                      ),
                      Effect.catchTags({
                        RelayClientInstallError: (error) =>
                          Queue.fail(
                            queue,
                            new RelayClientInstallFailedError({
                              reason: error.reason,
                              message: error.message,
                            }),
                          ),
                      }),
                      Effect.andThen(Queue.end(queue)),
                      Effect.forkScoped,
                    ),
              ),
              { "rpc.aggregate": "cloud" },
            ),
          [WS_METHODS.sourceControlLookupRepository]: (input) =>
            observeRpcEffect(
              WS_METHODS.sourceControlLookupRepository,
              sourceControlRepositories.lookupRepository(input),
              {
                "rpc.aggregate": "source-control",
              },
            ),
          [WS_METHODS.sourceControlCloneRepository]: (input) =>
            observeRpcEffect(
              WS_METHODS.sourceControlCloneRepository,
              sourceControlRepositories.cloneRepository(input),
              {
                "rpc.aggregate": "source-control",
              },
            ),
          [WS_METHODS.projectCloneStart]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectCloneStart,
              Effect.gen(function* () {
                if (
                  input.expectedEnvironmentId !== undefined &&
                  input.expectedEnvironmentId !== (yield* serverEnvironment.getEnvironmentId)
                ) {
                  return yield* new OrchestrationDispatchCommandError({
                    message: "The connected environment does not match the selected environment.",
                  });
                }
                return yield* projectCloneTracker.start(input, {
                  createProject: (project) =>
                    projectService
                      .create({
                        commandId: CommandId.make(`project-clone-create:${project.projectId}`),
                        projectId: project.projectId,
                        title: project.title,
                        workspaceRoot: project.workspaceRoot,
                        createWorkspaceRootIfMissing: true,
                      })
                      .pipe(
                        Effect.asVoid,
                        Effect.mapError(
                          (cause) =>
                            new OrchestrationDispatchCommandError({
                              message: "Failed to create clone project.",
                              cause,
                            }),
                        ),
                      ),
                  onCloned: (project) =>
                    repositoryIdentityResolver
                      .resolve(project.workspaceRoot, { refresh: true })
                      .pipe(
                        Effect.andThen(
                          projectService.update({
                            commandId: CommandId.make(`project-clone-done:${project.projectId}`),
                            projectId: project.projectId,
                          }),
                        ),
                        Effect.andThen(refreshGitStatus(project.workspaceRoot)),
                        Effect.ignoreCause({ log: true }),
                      ),
                });
              }),
              { "rpc.aggregate": "source-control" },
            ),
          [WS_METHODS.projectsEnsureScratch]: () =>
            observeRpcEffect(
              WS_METHODS.projectsEnsureScratch,
              managedFolders.ensureScratchProject.pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [WS_METHODS.projectsCreateFromThread]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsCreateFromThread,
              scratchThreadPromotion
                .promote(input)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                  ),
                ),
              { "rpc.aggregate": "orchestration" },
            ),
          [WS_METHODS.projectsCreateNew]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsCreateNew,
              managedFolders
                .createNamedProject(input)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationDispatchCommandError({ message: cause.message, cause }),
                  ),
                ),
              { "rpc.aggregate": "orchestration" },
            ),
          [WS_METHODS.projectCloneCancel]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectCloneCancel,
              projectCloneTracker
                .cancel(input.projectId)
                .pipe(Effect.map((applied) => ({ applied }))),
              { "rpc.aggregate": "source-control" },
            ),
          [WS_METHODS.projectCloneRetry]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectCloneRetry,
              projectCloneTracker
                .retry(input.projectId)
                .pipe(Effect.map((applied) => ({ applied }))),
              { "rpc.aggregate": "source-control" },
            ),
          [WS_METHODS.subscribeProjectClones]: () =>
            observeRpcStream(WS_METHODS.subscribeProjectClones, projectCloneTracker.stream, {
              "rpc.aggregate": "source-control",
            }),
          [WS_METHODS.sourceControlPublishRepository]: (input) =>
            observeRpcEffect(
              WS_METHODS.sourceControlPublishRepository,
              sourceControlRepositories.publishRepository(input).pipe(
                // A new remote can change the cached identity. Only the `cwd` entry
                // refreshes, so after a publish from a linked worktree the project
                // root entry waits for its TTL.
                Effect.tap(() => repositoryIdentityResolver.resolve(input.cwd, { refresh: true })),
                Effect.tap(() => refreshGitStatus(input.cwd)),
              ),
              {
                "rpc.aggregate": "source-control",
              },
            ),
          [WS_METHODS.projectsSearchEntries]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsSearchEntries,
              workspaceEntries.search(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectSearchEntriesError({
                      cwd: input.cwd,
                      queryLength: input.query.length,
                      limit: input.limit,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.projectsSearchContents]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsSearchContents,
              workspaceEntries.searchContents(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectSearchContentsError({
                      cwd: input.cwd,
                      queryLength: input.query.length,
                      limit: input.limit,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.projectsListEntries]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsListEntries,
              workspaceEntries.list(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectListEntriesError({
                      ...input,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.projectsTransferSource]: (input) =>
            observeRpcEffect(WS_METHODS.projectsTransferSource, projectTransfer.source(input), {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.projectsListIgnoredFiles]: (input) =>
            observeRpcEffect(WS_METHODS.projectsListIgnoredFiles, projectTransfer.list(input), {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.projectsTransferReadFile]: (input) =>
            observeRpcEffect(WS_METHODS.projectsTransferReadFile, projectTransfer.read(input), {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.projectsTransferWriteFile]: (input) =>
            observeRpcEffect(WS_METHODS.projectsTransferWriteFile, projectTransfer.write(input), {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.projectsReadFile]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsReadFile,
              workspaceFileSystem.readFile(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectReadFileError({
                      ...input,
                      ...projectFileFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.projectsWriteFile]: (input) =>
            observeRpcEffect(
              WS_METHODS.projectsWriteFile,
              workspaceFileSystem.writeFile(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectWriteFileError({
                      cwd: input.cwd,
                      relativePath: input.relativePath,
                      ...projectFileFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.projectsMutate]: (mutation) =>
            observeRpcEffect(
              WS_METHODS.projectsMutate,
              startup.enqueueCommand(mutateProject(mutation)).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectMutationError({
                      commandId: mutation.commandId,
                      message:
                        cause._tag === "ProjectNotEmptyError" ||
                        cause._tag === "ProjectTrackedFoldersError"
                          ? cause.message
                          : "Failed to mutate project.",
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "orchestration" },
            ),
          [WS_METHODS.shellOpenInEditor]: (input) =>
            observeRpcEffect(WS_METHODS.shellOpenInEditor, externalLauncher.launchEditor(input), {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.filesystemBrowse]: (input) =>
            observeRpcEffect(
              WS_METHODS.filesystemBrowse,
              workspaceEntries.browse(input).pipe(
                Effect.mapError(
                  (cause) =>
                    new FilesystemBrowseError({
                      ...input,
                      ...filesystemBrowseFailureContext(cause),
                      cause,
                    }),
                ),
              ),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.attachmentsCreateUploadUrl]: (input) =>
            observeRpcEffect(
              WS_METHODS.attachmentsCreateUploadUrl,
              issueAttachmentUploadUrl(input),
              {
                "rpc.aggregate": "workspace",
              },
            ),
          [WS_METHODS.attachmentsDelete]: (input) =>
            observeRpcEffect(
              WS_METHODS.attachmentsDelete,
              deletePendingAttachment(input.attachmentId),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.agentSessionsScan]: () =>
            observeRpcEffect(WS_METHODS.agentSessionsScan, agentSessionScanner.scan, {
              "rpc.aggregate": "workspace",
            }),
          [WS_METHODS.agentSessionsImport]: (input) =>
            observeRpcEffect(
              WS_METHODS.agentSessionsImport,
              agentSessionImporter.importRecentAgentThreads(input),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.assetsCreateUrl]: (input) =>
            observeRpcEffect(
              WS_METHODS.assetsCreateUrl,
              Effect.gen(function* () {
                const path = yield* Path.Path;
                // An absolute media path can be linked from a thread on another environment.
                if (
                  input.resource._tag === "attachment" ||
                  input.resource._tag === "native-app-icon" ||
                  input.resource._tag === "tool-output-image" ||
                  // GitHub media names the repository it authenticates through itself.
                  input.resource._tag === "github-media" ||
                  (input.resource._tag === "media-file" && path.isAbsolute(input.resource.path))
                ) {
                  return yield* issueAssetUrl({ resource: input.resource });
                }
                if (input.resource._tag === "draft-workspace-file") {
                  // A project draft names its workspace directly; there is no
                  // thread to resolve one from.
                  return yield* issueAssetUrl({
                    resource: input.resource,
                    workspaceRoot: input.resource.cwd,
                  });
                }
                if (input.resource._tag === "project-favicon") {
                  const project = yield* projectStore
                    .findActiveByWorkspaceRoot(input.resource.cwd)
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new AssetWorkspaceContextResolutionError({
                            resource: input.resource,
                            cause,
                          }),
                      ),
                    );
                  if (Option.isNone(project)) {
                    return yield* new AssetWorkspaceContextNotFoundError({
                      resource: input.resource,
                    });
                  }
                  // A cloned project exists before its files do. Clients ask again
                  // when the clone lands (see createProjectFaviconUrlAtomFamily).
                  const clone = yield* projectCloneTracker.get(project.value.projectId);
                  return yield* issueAssetUrl({
                    resource: input.resource,
                    ...(project.value.faviconPath
                      ? { projectFaviconPath: project.value.faviconPath }
                      : {}),
                    projectCheckoutPending:
                      clone !== null &&
                      clone.phase !== "done" &&
                      clone.destinationPath === project.value.workspaceRoot,
                  });
                }
                const thread = yield* threadManagement
                  .getThreadRecords(input.resource.threadId, [])
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new AssetWorkspaceContextResolutionError({
                          resource: input.resource,
                          cause,
                        }),
                    ),
                  );
                const project = yield* projectService.getById(thread.thread.projectId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
                if (Option.isNone(project)) {
                  return yield* new AssetWorkspaceContextNotFoundError({
                    resource: input.resource,
                  });
                }
                return yield* issueAssetUrl({
                  resource: input.resource,
                  workspaceRoot: thread.thread.worktreePath ?? project.value.workspaceRoot,
                });
              }),
              { "rpc.aggregate": "workspace" },
            ),
          [WS_METHODS.assetsPersistChatAttachments]: (input) =>
            observeRpcEffect(
              WS_METHODS.assetsPersistChatAttachments,
              persistChatAttachments(input).pipe(Effect.map((attachments) => ({ attachments }))),
              { "rpc.aggregate": "orchestration" },
            ),
          [WS_METHODS.subscribeVcsStatus]: (input) =>
            observeRpcStream(
              WS_METHODS.subscribeVcsStatus,
              vcsStatusBroadcaster.streamStatus(input, {
                automaticRemoteRefreshInterval: automaticGitFetchInterval,
              }),
              {
                "rpc.aggregate": "vcs",
              },
            ),
          [WS_METHODS.subscribeWorktreeSetup]: (input) =>
            observeRpcStream(
              WS_METHODS.subscribeWorktreeSetup,
              worktreeSetupTracker.stream(input.threadId),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.worktreeSetupCancel]: (input) =>
            observeRpcEffect(
              WS_METHODS.worktreeSetupCancel,
              worktreeSetupTracker
                .cancel(input.threadId)
                .pipe(Effect.map((cancelled) => ({ cancelled }))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsRefreshStatus]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsRefreshStatus,
              vcsStatusBroadcaster.refreshStatus(input.cwd),
              {
                "rpc.aggregate": "vcs",
              },
            ),
          [WS_METHODS.vcsPull]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsPull,
              gitWorkflow.pullCurrentBranch(input.cwd).pipe(
                Effect.matchCauseEffect({
                  onFailure: (cause) => Effect.failCause(cause),
                  onSuccess: (result) =>
                    refreshGitStatus(input.cwd).pipe(
                      Effect.ignore({ log: true }),
                      Effect.as(result),
                    ),
                }),
              ),
              { "rpc.aggregate": "git" },
            ),
          [WS_METHODS.gitRunStackedAction]: (input) =>
            observeRpcStream(
              WS_METHODS.gitRunStackedAction,
              Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
                gitWorkflow
                  .runStackedAction(input, {
                    withCheckout: withIdleCheckout("GitWorkflowService.runStackedAction"),
                    actionId: input.actionId,
                    progressReporter: {
                      publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
                    },
                  })
                  .pipe(
                    Effect.matchCauseEffect({
                      onFailure: (cause) => Queue.failCause(queue, cause),
                      onSuccess: (result) =>
                        (input.threadId === undefined
                          ? Effect.void
                          : linkCreatedPullRequest({
                              threadId: input.threadId,
                              result,
                              commandId: serverCommandId("pr-created-link"),
                            }).pipe(
                              Effect.provideService(
                                Orchestrator.OrchestratorV2,
                                orchestrationEngine,
                              ),
                              Effect.provideService(ProjectService.ProjectService, projectService),
                            )
                        ).pipe(
                          Effect.andThen(
                            refreshPushedPullRequests(input, result).pipe(
                              Effect.provideService(
                                Orchestrator.OrchestratorV2,
                                orchestrationEngine,
                              ),
                              Effect.provideService(ProjectStore.ProjectStoreV2, projectStore),
                              Effect.provideService(
                                PullRequestService.PullRequestService,
                                pullRequests,
                              ),
                            ),
                          ),
                          Effect.andThen(refreshGitStatus(input.cwd)),
                          Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                        ),
                    }),
                  ),
              ),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.gitResolvePullRequest]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitResolvePullRequest,
              gitWorkflow.resolvePullRequest(input),
              {
                "rpc.aggregate": "git",
              },
            ),
          [WS_METHODS.gitPreparePullRequestThread]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitPreparePullRequestThread,
              gitWorkflow
                .preparePullRequestThread(input, {
                  withCheckout: withIdleCheckout("GitWorkflowService.preparePullRequestThread"),
                })
                .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "git" },
            ),
          [WS_METHODS.gitGeneratePullRequestDraft]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitGeneratePullRequestDraft,
              gitWorkflow.generatePullRequestDraft(input),
              { "rpc.aggregate": "git" },
            ),
          [WS_METHODS.gitGenerateCommitDraft]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitGenerateCommitDraft,
              gitWorkflow.generateCommitDraft(input),
              {
                "rpc.aggregate": "git",
              },
            ),
          [WS_METHODS.gitGenerateDiffSummary]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitGenerateDiffSummary,
              gitWorkflow.generateDiffSummary(input),
              { "rpc.aggregate": "git" },
            ),
          [WS_METHODS.gitGenerateReview]: (input) =>
            observeRpcEffect(WS_METHODS.gitGenerateReview, gitWorkflow.generateReview(input), {
              "rpc.aggregate": "git",
            }),
          [WS_METHODS.gitSubmitFindingFeedback]: (input) =>
            observeRpcEffect(
              WS_METHODS.gitSubmitFindingFeedback,
              gitWorkflow.submitFindingFeedback(input),
              { "rpc.aggregate": "git" },
            ),
          [WS_METHODS.gitGetReviewHistory]: (input) =>
            observeRpcEffect(WS_METHODS.gitGetReviewHistory, gitWorkflow.getReviewHistory(input), {
              "rpc.aggregate": "git",
            }),
          [WS_METHODS.vcsListRefs]: (input) =>
            observeRpcEffect(WS_METHODS.vcsListRefs, gitWorkflow.listRefs(input), {
              "rpc.aggregate": "vcs",
            }),
          [WS_METHODS.vcsCreateWorktree]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsCreateWorktree,
              gitWorkflow.createWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsRemoveWorktree]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsRemoveWorktree,
              gitWorkflow.removeWorktree(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsCreateRef]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsCreateRef,
              (input.switchRef
                ? withIdleCheckout("GitWorkflowService.createRef")(
                    input.cwd,
                    gitWorkflow.createRef(input),
                  )
                : gitWorkflow.createRef(input)
              ).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsSwitchRef]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsSwitchRef,
              withIdleCheckout("GitWorkflowService.switchRef")(
                input.cwd,
                gitWorkflow.switchRef(input),
              ).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.vcsInit]: (input) =>
            observeRpcEffect(
              WS_METHODS.vcsInit,
              vcsProvisioning
                .initRepository(input)
                .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              { "rpc.aggregate": "vcs" },
            ),
          [WS_METHODS.reviewGetDiffPreview]: (input) =>
            observeRpcEffect(WS_METHODS.reviewGetDiffPreview, review.getDiffPreview(input), {
              "rpc.aggregate": "review",
            }),
          [WS_METHODS.reviewGetDiffFileContents]: (input) =>
            observeRpcEffect(
              WS_METHODS.reviewGetDiffFileContents,
              review.getDiffFileContents(input),
              { "rpc.aggregate": "review" },
            ),
          [WS_METHODS.reviewGetBranchCommits]: (input) =>
            observeRpcEffect(WS_METHODS.reviewGetBranchCommits, review.getBranchCommits(input), {
              "rpc.aggregate": "review",
            }),
          [WS_METHODS.terminalOpen]: (input) =>
            observeRpcEffect(WS_METHODS.terminalOpen, terminalManager.open(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.terminalAttach]: (input) =>
            observeRpcStream(
              WS_METHODS.terminalAttach,
              Stream.callback<TerminalAttachStreamEvent, TerminalError>((queue) =>
                Effect.acquireRelease(
                  terminalManager.attachStream(input, (event) => Queue.offer(queue, event)),
                  (unsubscribe) => Effect.sync(unsubscribe),
                ),
              ),
              { "rpc.aggregate": "terminal" },
            ),
          [WS_METHODS.terminalWrite]: (input) =>
            observeRpcEffect(WS_METHODS.terminalWrite, terminalManager.write(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.terminalResize]: (input) =>
            observeRpcEffect(WS_METHODS.terminalResize, terminalManager.resize(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.terminalClear]: (input) =>
            observeRpcEffect(WS_METHODS.terminalClear, terminalManager.clear(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.terminalRestart]: (input) =>
            observeRpcEffect(WS_METHODS.terminalRestart, terminalManager.restart(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.terminalClose]: (input) =>
            observeRpcEffect(WS_METHODS.terminalClose, terminalManager.close(input), {
              "rpc.aggregate": "terminal",
            }),
          [WS_METHODS.subscribeTerminalEvents]: (_input) =>
            observeRpcStream(
              WS_METHODS.subscribeTerminalEvents,
              Stream.callback<TerminalEvent>((queue) =>
                Effect.acquireRelease(
                  terminalManager.subscribe((event) => Queue.offer(queue, event)),
                  (unsubscribe) => Effect.sync(unsubscribe),
                ),
              ),
              { "rpc.aggregate": "terminal" },
            ),
          [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
            observeRpcStream(
              WS_METHODS.subscribeTerminalMetadata,
              Stream.callback<TerminalMetadataStreamEvent>((queue) =>
                Effect.acquireRelease(
                  terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
                  (unsubscribe) => Effect.sync(unsubscribe),
                ),
              ),
              { "rpc.aggregate": "terminal" },
            ),
          [WS_METHODS.previewNavigate]: (input) =>
            observeRpcEffect(WS_METHODS.previewNavigate, previewManager.navigate(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewResize]: (input) =>
            observeRpcEffect(WS_METHODS.previewResize, previewManager.resize(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewRefresh]: (input) =>
            observeRpcEffect(WS_METHODS.previewRefresh, previewManager.refresh(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewClose]: (input) =>
            observeRpcEffect(WS_METHODS.previewClose, previewManager.close(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewList]: (input) =>
            observeRpcEffect(WS_METHODS.previewList, previewManager.list(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewReportStatus]: (input) =>
            observeRpcEffect(WS_METHODS.previewReportStatus, previewManager.reportStatus(input), {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.previewAutomationConnect]: (input) =>
            observeRpcStreamEffect(
              WS_METHODS.previewAutomationConnect,
              previewAutomationBroker.connect(input, currentSessionId),
              { "rpc.aggregate": "preview-automation" },
            ),
          [WS_METHODS.previewAutomationRespond]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewAutomationRespond,
              previewAutomationBroker.respond(input, currentSessionId),
              { "rpc.aggregate": "preview-automation" },
            ),
          [WS_METHODS.previewAutomationFocusHost]: (input) =>
            observeRpcEffect(
              WS_METHODS.previewAutomationFocusHost,
              previewAutomationBroker.focusHost(input, currentSessionId),
              { "rpc.aggregate": "preview-automation" },
            ),
          [WS_METHODS.subscribePreviewEvents]: (_input) =>
            observeRpcStream(WS_METHODS.subscribePreviewEvents, previewManager.events, {
              "rpc.aggregate": "preview",
            }),
          [WS_METHODS.deviceConfigure]: (input) =>
            observeRpcEffect(WS_METHODS.deviceConfigure, deviceService.configure(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceTestHost]: (input) =>
            observeRpcEffect(WS_METHODS.deviceTestHost, deviceService.testHost(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceList]: (input) =>
            observeRpcEffect(
              WS_METHODS.deviceList,
              input.inspectOnly && !input.updateTool
                ? deviceService.inspect
                : authorizeEffect(
                    requiredScopeForDeviceList(input),
                    input.updateTool
                      ? deviceService.updateTool(input.updateTool)
                      : input.retryHostId
                        ? deviceService.retryHost(input.retryHostId)
                        : deviceService.list,
                  ),
              {
                "rpc.aggregate": "device",
              },
            ),
          [WS_METHODS.deviceOpen]: (input) =>
            observeRpcEffect(WS_METHODS.deviceOpen, deviceService.open(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceClose]: (input) =>
            observeRpcEffect(WS_METHODS.deviceClose, deviceService.close(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceShutdown]: (input) =>
            observeRpcEffect(WS_METHODS.deviceShutdown, deviceService.shutdown(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceDetail]: (input) =>
            observeRpcEffect(WS_METHODS.deviceDetail, deviceService.detail(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceAction]: (input) =>
            observeRpcEffect(WS_METHODS.deviceAction, deviceService.action(input), {
              "rpc.aggregate": "device",
            }),
          [WS_METHODS.deviceComparison]: (input) => {
            const returning = input.action === "returnAgentControl" || input.action === "resume";
            const comparison = returning
              ? deviceService.comparison(
                  input,
                  currentSessionId,
                  undefined,
                  (receipt, isCurrent) => {
                    const change =
                      receipt.changed === undefined
                        ? ""
                        : receipt.changed
                          ? " Tabs observed a change in the app's accessibility structure."
                          : " Tabs observed the same accessibility structure.";
                    const meaning = receipt.meaning
                      ? ` My description of the correction is ${JSON.stringify(receipt.meaning)}.`
                      : "";
                    const text = receipt.comparisonRunId
                      ? `I returned control of the destination in comparison ${receipt.comparisonRunId}. Replay has resumed. Call device_comparison_status with this runId and waitForCheckpoint=true. Continue from that checkpoint and finish the requested work, including any outstanding approved evidence transfer. If replay pauses again, show the reason and ask for a correction.`
                      : `I returned control of ${JSON.stringify({ ...receipt.target, appId: receipt.appId })} to this conversation.${change}${meaning} Call device_open for these exact host and device IDs. Take a fresh snapshot in the retained app and check whether the previous step already took effect before acting.`;
                    return startup
                      .enqueueCommand(
                        Effect.gen(function* () {
                          if (!isCurrent())
                            return yield* new DeviceComparisonError({
                              reason: "Device control changed before the continuation was queued.",
                            });
                          return yield* ThreadMessageIntake.dispatchCommand({
                            type: "message.dispatch",
                            commandId: CommandId.make(receipt.id),
                            messageId: MessageId.make(receipt.id),
                            threadId: receipt.threadId,
                            text,
                            attachments: [],
                            dispatchMode: { type: "queue_after_active" },
                          }).pipe(Effect.provide(intakeContext));
                        }),
                      )
                      .pipe(
                        Effect.asVoid,
                        Effect.mapError(
                          () =>
                            new DeviceComparisonError({
                              reason:
                                "The device returned, but Tabs could not confirm the continuation. Retry from the Device panel.",
                            }),
                        ),
                      );
                  },
                )
              : deviceService.comparison(input, currentSessionId);
            return observeRpcEffect(
              WS_METHODS.deviceComparison,
              input.action === "returnAgentControl"
                ? comparison.pipe(Effect.uninterruptible)
                : comparison,
              { "rpc.aggregate": "device" },
            );
          },
          [WS_METHODS.subscribeDeviceState]: (_input) =>
            observeRpcStream(
              WS_METHODS.subscribeDeviceState,
              DeviceService.stateStream(deviceService),
              { "rpc.aggregate": "device" },
            ),
          [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
            observeRpcStream(
              WS_METHODS.subscribeDiscoveredLocalServers,
              Stream.callback<DiscoveredLocalServerList>((queue) =>
                Effect.gen(function* () {
                  const configuredUrls = input.configuredUrls ?? [];
                  yield* portDiscovery.retain;
                  const initial = yield* portDiscovery.scan(configuredUrls);
                  const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
                  yield* Queue.offer(queue, {
                    servers: initial,
                    scannedAt: initialScannedAt,
                    configuredUrlProbing: true,
                  });
                  yield* portDiscovery.subscribe(
                    { configuredUrls, initialSnapshot: initial },
                    (servers) =>
                      Effect.gen(function* () {
                        const scannedAt = DateTime.formatIso(yield* DateTime.now);
                        yield* Queue.offer(queue, {
                          servers,
                          scannedAt,
                          configuredUrlProbing: true,
                        });
                      }),
                  );
                }),
              ),
              { "rpc.aggregate": "preview" },
            ),
          [WS_METHODS.subscribeServerConfig]: (input) =>
            observeRpcStreamEffect(
              WS_METHODS.subscribeServerConfig,
              Effect.gen(function* () {
                const usageLimitsCommand = input.usageLimitsCommand === true;
                const config = yield* loadServerConfig({
                  usageLimitsCommand,
                  ...(input.workspaceSnapshotsOnDemand ? { workspaceSnapshotsOnDemand: true } : {}),
                  // withLateEditorConfig below re-sends editors once they resolve.
                  editorDiscoveryTimeout: SNAPSHOT_EDITOR_DISCOVERY_TIMEOUT,
                });
                const keybindingsUpdates = keybindings.streamChanges.pipe(
                  Stream.map((event) => ({
                    version: 1 as const,
                    type: "keybindingsUpdated" as const,
                    payload: {
                      keybindings: event.keybindings,
                      issues: event.issues,
                    },
                  })),
                );
                const providerStatuses = Stream.zipLatestWith(
                  // The registry stream carries changes only. Seed it with the current
                  // providers so a source refresh that lands before any provider change
                  // still pairs up and reaches the client.
                  Stream.concat(
                    Stream.fromEffect(providerRegistry.getProviders),
                    providerRegistry.streamChanges,
                  ),
                  usageLimitSources.streamChanges.pipe(
                    // Quota updates already have their own stream. Republish the model
                    // catalog only when the set of providers offered the command changes.
                    Stream.changesWith(
                      usageLimitsCommand ? sameUsageLimitCommandCoverage : () => true,
                    ),
                  ),
                  (providers, sources) =>
                    usageLimitsCommand ? withUsageLimitsCommands(providers, sources) : providers,
                ).pipe(
                  // Both sides replay their current value, so the first pairing normally
                  // repeats the snapshot the client already holds. Compare against that
                  // snapshot rather than dropping blindly: a refresh that landed between
                  // the snapshot and the subscription still goes out.
                  Stream.map((providers) =>
                    input.workspaceSnapshotsOnDemand
                      ? omitProviderWorkspaceSnapshots(providers)
                      : providers,
                  ),
                  (updates) => Stream.concat(rpcInitialItems([config.providers]), updates),
                  Stream.changesWith(
                    (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
                  ),
                  Stream.drop(1),
                  Stream.map((providers) => ({
                    version: 1 as const,
                    type: "providerStatuses" as const,
                    payload: {
                      providers,
                      ...(input.workspaceSnapshotsOnDemand
                        ? { workspaceSnapshotsOmitted: true }
                        : {}),
                    },
                  })),
                  Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
                );
                // The only source of published themes: the stream emits the
                // current set before any change, so the snapshot carrying it too
                // would just send every client the same array twice per connect.
                // Gated on the subscriber's capability flag because an
                // already-shipped client decodes this stream against the old
                // event union and its whole config subscription dies on an
                // unknown member.
                const environmentThemeUpdates =
                  input.environmentThemes === true
                    ? environmentTheme.streamChanges.pipe(
                        Stream.map((themes) => ({
                          version: 1 as const,
                          type: "environmentThemesUpdated" as const,
                          payload: { themes },
                        })),
                      )
                    : Stream.empty;
                const usageLimitSourceUpdates =
                  input.usageLimitSources === true
                    ? usageLimitSources.streamChanges.pipe(
                        Stream.map((sources) => ({
                          version: 1 as const,
                          type: "usageLimitSourcesUpdated" as const,
                          payload: { sources: usageProtocol.snapshots(sources) },
                        })),
                      )
                    : Stream.empty;
                const settingsUpdates = serverSettings.streamChanges.pipe(
                  Stream.map(clientSettings),
                  Stream.map((settings) => ({
                    version: 1 as const,
                    type: "settingsUpdated" as const,
                    payload: { settings },
                  })),
                );

                const liveUpdates = Stream.merge(
                  keybindingsUpdates,
                  Stream.merge(
                    providerStatuses,
                    Stream.merge(
                      settingsUpdates,
                      Stream.merge(environmentThemeUpdates, usageLimitSourceUpdates),
                    ),
                  ),
                );

                return Stream.concat(
                  rpcInitialItems([{ version: 1 as const, type: "snapshot" as const, config }]),
                  withLateEditorConfig(config, liveUpdates, externalLauncher),
                );
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.subscribeServerLifecycle]: (_input) =>
            observeRpcStreamEffect(
              WS_METHODS.subscribeServerLifecycle,
              Effect.gen(function* () {
                const liveBuffer = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
                yield* Effect.forkScoped(
                  lifecycleEvents.stream.pipe(
                    Stream.runForEach((event) => Queue.offer(liveBuffer, event)),
                  ),
                  { startImmediately: true },
                );
                const snapshot = yield* lifecycleEvents.snapshot;
                const snapshotEvents = Array.from(snapshot.events).toSorted(
                  (left, right) => left.sequence - right.sequence,
                );
                const liveEvents = Stream.fromQueue(liveBuffer).pipe(
                  Stream.filter((event) => event.sequence > snapshot.sequence),
                );
                return Stream.concat(rpcInitialItems(snapshotEvents), liveEvents);
              }),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.subscribeAuthAccess]: (_input) =>
            observeRpcStreamEffect(
              WS_METHODS.subscribeAuthAccess,
              Effect.gen(function* () {
                const initialSnapshot = yield* loadAuthAccessSnapshot();
                const revisionRef = yield* Ref.make(1);
                const accessChanges: Stream.Stream<
                  PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
                > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

                const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
                  Stream.mapEffect((change) =>
                    Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                      Effect.map((revision) =>
                        toAuthAccessStreamEvent(change, revision, currentSessionId),
                      ),
                    ),
                  ),
                );

                return Stream.concat(
                  rpcInitialItems([
                    {
                      version: 1 as const,
                      revision: 1,
                      type: "snapshot" as const,
                      payload: initialSnapshot,
                    },
                  ]),
                  liveEvents,
                );
              }),
              { "rpc.aggregate": "auth" },
            ),
          [WS_METHODS.subscribeBackgroundPolicy]: (_input) =>
            observeRpcStream(
              WS_METHODS.subscribeBackgroundPolicy,
              Stream.unwrap(
                Effect.map(backgroundPolicy.subscribe, ({ latest, changes }) =>
                  Stream.concat(Stream.make(latest), changes),
                ),
              ),
              { "rpc.aggregate": "server" },
            ),
          [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
            observeRpcStream(
              WS_METHODS.subscribeResourceTelemetry,
              Stream.unwrap(
                Effect.map(resourceTelemetry.subscribe, ({ latest, changes }) =>
                  Stream.concat(Stream.make(latest), changes),
                ),
              ),
              { "rpc.aggregate": "server" },
            ),
        });
        return handlers;
      }),
    ),
    TestingWsRpcGroup.toLayer(Effect.map(TestingRuntime, testingRpcHandlers)),
  );

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const agentFeedback = yield* Effect.serviceOption(AgentFeedback.AgentFeedback);
    const previewAutomationBroker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const computerUse = yield* ComputerUse.ComputerUse;
    const serverSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    // Each connection rebuilds its RPC handlers, so server-lifetime services are captured here.
    const runner = yield* Effect.serviceOption(ProviderMaintenanceRunner.ProviderMaintenanceRunner);
    const maintenance = Option.isSome(runner)
      ? runner.value
      : yield* ProviderMaintenanceRunner.make();
    const textGenerators = yield* TextGenerators.TextGenerators;
    const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
    const pullRequests = yield* PullRequestService.PullRequestService;
    const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
    const sql = yield* SqlClient.SqlClient;
    const threadHandoff = Option.getOrUndefined(
      yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff),
    );
    const threadHandoffStore = Option.getOrUndefined(
      yield* Effect.serviceOption(ThreadHandoffStore.ThreadHandoffStore),
    );
    const workflows = Option.getOrElse(
      yield* Effect.serviceOption(Workflows.Workflows),
      () => Workflows.off,
    );
    const workflowDefinitions = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkflowRuntime.WorkflowDefinitions),
    );
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const requestUrl = HttpServerRequest.toURL(request);
        if (Option.isNone(requestUrl) || !hasCompatibleOrchestrationProtocol(requestUrl.value)) {
          return HttpServerResponse.jsonUnsafe(
            {
              code: "orchestration_protocol_incompatible",
              message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
            },
            { status: 426 },
          );
        }
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const analytics = yield* AnalyticsService.AnalyticsService;
        // Register before verification to include revocations during socket setup.
        const sessionChanges = yield* sessions.subscribeChanges;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        const clientOrigin = readClientConnectionOrigin(request);
        const clientAnalyticsProps = readClientAnalyticsProps(request);
        yield* sessions.recordClientConnection(session.sessionId, clientOrigin);
        yield* analytics.record("client.connected", clientAnalyticsProps);
        const rpcWebSocketHttpEffect = yield* Effect.gen(function* () {
          const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
          yield* RpcServer.make(ServerWsRpcGroup, { disableTracing: true }).pipe(
            Effect.provideService(
              RpcServer.Protocol,
              withTerminalOutputWindow(
                clientOrigin.surface === "mobile" ? withMobileSettings(protocol) : protocol,
              ),
            ),
            Effect.provide(RpcAuthorization.layer(session.scopes)),
            Effect.forkScoped,
          );
          // @effect-diagnostics-next-line returnEffectInGen:off
          return httpEffect;
        }).pipe(
          Effect.provide(
            layerWsRpc(
              session,
              usageSourceProtocol(requestUrl.value),
              agentFeedback,
              clientOrigin,
              clientAnalyticsProps,
              previewAutomationBroker,
              threadHandoff,
              threadHandoffStore,
            ).pipe(
              Layer.merge(TeammatesRpcGroup.toLayer(makeTeammatesHandlers)),
              Layer.merge(RelayNotebookRpcGroup.toLayer(makeRelayNotebookHandlers)),
              Layer.merge(layerWorkflowRpc(session, workflows, workflowDefinitions)),
              Layer.provideMerge(RpcSerialization.layerJson),
              Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
              Layer.provide(AgentSessionScanner.layer),
              Layer.provide(
                Layer.succeed(ProviderMaintenanceRunner.ProviderMaintenanceRunner, maintenance),
              ),
              Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
              Layer.provide(Layer.succeed(ComputerUse.ComputerUse, computerUse)),
              Layer.provide(Layer.succeed(TextGenerators.TextGenerators, textGenerators)),
              // One server-lifetime service means clients share the same PR caches, and a WS
              // mutation invalidates the HTTP diff cache that every client reads from.
              Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
              Layer.provide(
                Layer.succeed(
                  PullRequestReviewGuideService.PullRequestReviewGuideService,
                  reviewGuides,
                ),
              ),
              Layer.provide(
                Layer.succeed(
                  SourceControlDiscovery.SourceControlDiscovery,
                  sourceControlDiscovery,
                ),
              ),
            ),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () => serveSessionWebSocket(session, sessionChanges, rpcWebSocketHttpEffect),
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
);
