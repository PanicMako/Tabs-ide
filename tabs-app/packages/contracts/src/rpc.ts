import { AgentFeedbackAnswerInput, AgentFeedbackRequestError } from "./agentFeedback.ts";
import {
  McpAppCallToolInput,
  McpAppCallToolResult,
  McpAppInitialState,
  McpAppInitialStateInput,
  McpAppReadResourceInput,
  McpAppReadResourceResult,
  McpAppToolInfo,
  McpAppToolInfoInput,
  McpAppUpdateModelContextInput,
  McpAppRequestError,
} from "./mcpApps.ts";
import {
  ProviderMcpSignInCompleteInput,
  ProviderMcpSignInCompleteResult,
  ProviderMcpSignInError,
  ProviderMcpSignInStartInput,
  ProviderMcpSignInStartResult,
} from "./provider.ts";
import { ReviewWorkflowList, ReviewWorkflowActionInput } from "./reviewWorkflow.ts";
import {
  ReviewEvidenceDownload,
  ReviewEvidenceList,
  ReviewEvidenceReadInput,
  ReviewEvidenceWriteInput,
} from "./reviewEvidence.ts";
import { PullRequestReviewGuideResult } from "./pullRequestReviewGuide.ts";
import { WorkspaceCompatibilityRpcs } from "./workspaceCompatibilityRpc.ts";
import {
  DatabaseReclaimError,
  DatabaseStorageStatus,
  StorageCleanupReport,
} from "./workspaceMaintenance.ts";
import { SecretReference } from "./secretReference.ts";
import { SecretSourceCheckResult } from "./settingsSecretValue.ts";
import {
  ComputerUsePermissionStatus,
  NativeComputerCommand,
  NativeComputerState,
  NativeComputerError,
} from "./computerUse.ts";
import { TESTING_WS_METHODS, TestingRpcs } from "./testingRpc.ts";
import {
  ThreadHandoffAdoptInput,
  ThreadHandoffCancelInput,
  ThreadHandoffError,
  ThreadHandoffLiveSnapshot,
  ThreadHandoffOptionsInput,
  ThreadHandoffOptionsResult,
  ThreadHandoffStartInput,
  ThreadHandoffState,
  ThreadHandoffSubscribeInput,
} from "./threadHandoff.ts";
import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import * as RpcMiddleware from "effect/unstable/rpc/RpcMiddleware";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  CodexAuthCallbackInput,
  CodexAuthCallbackState,
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthRemoveMethodInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallStartInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import {
  AcpRegistryAcceptUrlAuthInput,
  AcpRegistryAcceptUrlAuthResult,
  AcpRegistryDeleteSessionInput,
  AcpRegistryDeleteSessionResult,
  AcpRegistryDisableProviderInput,
  AcpRegistryDisableProviderResult,
  AcpRegistryImportSessionInput,
  AcpRegistryImportSessionResult,
  AcpRegistryListSessionsInput,
  AcpRegistryListSessionsResult,
  AcpRegistryListProvidersInput,
  AcpRegistryListProvidersResult,
  AcpRegistryLogoutInput,
  AcpRegistryLogoutResult,
  AcpRegistryManagedBinaryUninstallInput,
  AcpRegistryManagedBinaryUninstallResult,
  AcpRegistryOperationError,
  AcpRegistryPrepareInput,
  AcpRegistryPrepareResult,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistrySetProviderInput,
  AcpRegistrySetProviderResult,
} from "./acpRegistry.ts";
import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  BackgroundPolicySnapshot,
  ClientActivityReportInput,
  HostPowerSnapshot,
} from "./background.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
} from "./filesystem.ts";
import {
  WorkspaceFoldersError,
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceCreateTaskFolderInput,
  WorkspaceTaskFolderInput,
  WorkspaceListFoldersInput,
  WorkspaceListFoldersResult,
  WorkspaceScanFoldersInput,
  WorkspaceScanFoldersResult,
} from "./workspaceFolders.ts";
import {
  TaskFolder,
  TaskFolderError,
  WorkspaceApproveLayoutCommandsInput,
  WorkspaceLayoutCommandsInput,
  WorkspaceLayoutCommandsResult,
} from "./workspaceTaskFolder.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  PersistChatAttachmentsError,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
} from "./chatAttachment.ts";
import {
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetTurnDiffError,
} from "./checkpointDiff.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitEnvironmentInput,
  GitEnvironmentResult,
  GitStatusInput,
  GitStatusResult,
  GitListBranchesInput,
  GitListBranchesResult,
  GitHistoryInput,
  GitHistoryResult,
  GitStashListInput,
  GitStashListResult,
  GitListTagsInput,
  GitListTagsResult,
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitGenerateCommitDraftInput,
  GitGeneratePullRequestDraftInput,
  GitGeneratePullRequestDraftResult,
  GitGenerateDiffSummaryInput,
  GitGenerateCommitDraftResult,
  GitGenerateDiffSummaryResult,
  GitGenerateReviewInput,
  GitGenerateReviewResult,
  GitSubmitFindingFeedbackInput,
  GitSubmitFindingFeedbackResult,
  GitGetReviewHistoryInput,
  GitGetReviewHistoryResult,
  VcsBranchStatus,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewBranchCommitsInput,
  ReviewBranchCommitsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  OrchestrationSearchThreadsError,
  OrchestrationSearchThreadsInput,
  OrchestrationSearchThreadsResult,
} from "./threadSearch.ts";
import {
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId, ProviderInstanceMutation } from "./providerInstance.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestChecks,
  PullRequestDiffFileContentsInput,
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestChangeBreakdown,
  PullRequestFilterOptions,
  PullRequestFilterOptionsInput,
  PullRequestInvalidateInput,
  PullRequestReportStateInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerRequestInput,
  PullRequestAuthorCandidateList,
  PullRequestAuthorSearchInput,
  PullRequestReferenceCandidateList,
  PullRequestReferenceSearchInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationGetWorkflowScriptError,
  OrchestrationV2GetNativeChildWorkError,
  OrchestrationV2DispatchCommandError,
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2StopWorkflowError,
  OrchestrationV2StopWorkflowInput,
  OrchestrationV2StopSubagentInput,
  OrchestrationV2StopSubagentError,
  OrchestrationV2GetShellSnapshotError,
  OrchestrationV2GetThreadProjectionError,
  OrchestrationV2ThreadFindError,
  OrchestrationV2SearchThreadProgress,
  OrchestrationV2ReconcileIntakeError,
  OrchestrationV2RecordCancellationIntentError,
  OrchestrationV2RpcSchemas,
  OrchestrationV2PromptSuggestionUpdate,
  OrchestrationV2SubscribePromptSuggestionInput,
  OrchestrationV2SubscribeCommandOutputInput,
  OrchestrationV2CommandOutputError,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2ThreadLaunchError,
} from "./orchestrationV2.ts";
import {
  ProjectCreateFromThreadInput,
  ProjectCreateFromThreadResult,
  ProjectCreateNewInput,
  ProjectCreateNewResult,
  ProjectEnsureScratchResult,
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  TerminalThreadInput,
  TerminalAgentInputDeclinePendingResult,
  TerminalAgentInputReview,
  TerminalAgentInputReviewCommand,
  TerminalAgentInputReviewUnavailableError,
  TerminalAttachInput,
  TerminalObserveInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalEvent,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  PreviewAdjustInput,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewNavigateInput,
  PreviewOpenInput,
  PreviewRefreshInput,
  PreviewReportProfilesInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewStopLocalServerError,
  PreviewStopLocalServerInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  BrowserWorkflowResultError,
  BrowserWorkflowResultInput,
  BrowserWorkflowSavedResult,
  PartnerCenterConnectionInput,
  PartnerCenterConnectionStatus,
} from "./browserWorkflow.ts";
import {
  FigmaCanvasReceipt,
  FigmaCanvasResultError,
  FigmaCanvasResultInput,
} from "./figmaCanvas.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  DeviceComparisonError,
  DeviceComparisonInput,
  DeviceComparisonStatus,
} from "./deviceComparison.ts";
import {
  PreviewAutomationDeviceScreenshotAuthorization,
  PreviewAutomationError,
  PreviewAutomationHost,
  PreviewAutomationHostFocus,
  PreviewAutomationResponse,
  PreviewAutomationStreamEvent,
} from "./previewAutomation.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  OtlpEndpointCheckInput,
  ListTextGeneratorModelsInput,
  OtlpEndpointCheckResult,
  ListTextGeneratorModelsResult,
  ServerConfig,
  ServerProviderUpdateError,
  ProviderRuntimeModeLimitsInput,
  ProviderRuntimeModeLimitsResult,
  ServerProviderUpdateInput,
  ServerRunProviderMaintenanceInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerSelfUpdateError,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  StandaloneServerReleaseTracks,
  ServerPrepareTriageError,
  ServerPrepareTriageResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import {
  ServerSettings,
  ServerSettingsError,
  ServerSettingsPatch,
  TextGeneratorError,
} from "./settings.ts";
import {
  ScheduledTaskDeleteInput,
  ScheduledTaskDeleteResult,
  ScheduledTaskError,
  ScheduledTaskListInput,
  ScheduledTaskListResult,
  ScheduledTaskRunNowInput,
  ScheduledTaskRotateWebhookTokenInput,
  ScheduledTaskListWebhookDeliveriesInput,
  ScheduledTaskListWebhookDeliveriesResult,
  ScheduledTaskGetWebhookDeliveryInput,
  ScheduledTaskGetWebhookDeliveryResult,
  ScheduledTaskRunNowResult,
  ScheduledTaskSetEnabledInput,
  ScheduledTaskUpsertInput,
  ScheduledTaskMutationResult,
} from "./scheduledTask.ts";
import {
  RelayNotebookApplyInput,
  RelayNotebookApplyResult,
  RelayNotebookDelegateInput,
  RelayNotebookDelegateResult,
  RelayNotebookError,
  RelayNotebookListInput,
  RelayNotebookSnapshot,
} from "./relayNotebook.ts";
import {
  TeammateError,
  TeammatesCreateInput,
  TeammatesDeleteInput,
  TeammatesDeleteResult,
  TeammatesItemsUpdateInput,
  TeammatesItemsUpdateResult,
  TeammatesListInput,
  TeammatesLookAroundNowInput,
  TeammatesLookAroundNowResult,
  TeammatesMemoryForgetInput,
  TeammatesMemoryForgetResult,
  TeammatesMemoryListInput,
  TeammatesMemoryListResult,
  TeammatesMutationResult,
  TeammatesOpenHomeInput,
  TeammatesOpenHomeResult,
  TeammatesSnapshot,
  TeammatesProfileGenerateInput,
  TeammatesProfileGenerateResult,
  TeammatesSoulGetInput,
  TeammatesSoulGetResult,
  TeammatesSoulSetInput,
  TeammatesSoulSetResult,
  TeammatesSuggestionsDismissInput,
  TeammatesSuggestionsDismissResult,
  TeammatesSuggestionsStartInput,
  TeammatesSuggestionsStartResult,
  TeammatesUpdateInput,
} from "./teammates.ts";
import {
  SessionSearchError,
  SessionSearchPreviewInput,
  SessionSearchPreviewResult,
  SessionSearchQueryInput,
  SessionSearchQueryResult,
  SessionSearchReindexInput,
  SessionSearchResumeInput,
  SessionSearchResumeResult,
  SessionSearchStatus,
  SessionSearchStatusInput,
} from "./sessionSearch.ts";
import { SecretRequestAnswerInput, SecretRequestError } from "./secretRequest.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  ProjectIgnoredFilesInput,
  ProjectIgnoredFilesResult,
  ProjectTransferError,
  ProjectTransferFile,
  ProjectTransferReadFileInput,
  ProjectTransferSource,
  ProjectTransferSourceInput,
  ProjectTransferWriteFileInput,
} from "./projectTransfer.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlStarredInput,
  SourceControlSignInInput,
  SourceControlSignInFlowInput,
  SourceControlSignInPrompt,
  SourceControlAppAccess,
} from "./sourceControl.ts";
import {
  IssueCommentInput,
  IssueCommentsInput,
  IssueCommentsPage,
  IssueCreateInput,
  IssueCreateResult,
  IssueDetail,
  IssueLinearConnectionInput,
  IssueTrackerBindProjectInput,
  IssueTrackerConnectInput,
  IssueTrackerConnection,
  IssueTrackerConnectionError,
  IssueTrackerConnectionList,
  IssueListInput,
  IssueListResult,
  IssueLinkedThreadsResult,
  IssueOperationError,
  IssueProjectInput,
  IssueProjectTrackers,
  IssueRef,
  IssueResolveUrlInput,
  IssueReactionInput,
  IssueScopeRef,
  IssueSetStateInput,
  IssueTemplateList,
  IssueCandidates,
  IssueUpdateInput,
} from "./issue.ts";
import { VcsError } from "./vcs.ts";
import { Project, ProjectMutation, ProjectMutationError } from "./project.ts";

import {
  WorkflowAnswerInput,
  WorkflowRequestError,
  WorkflowDefinitionChangeResult,
  WorkflowDefinitionDeleteInput,
  WorkflowDefinitionFiles,
  WorkflowDefinitionGetInput,
  WorkflowDefinitionSaveInput,
  WorkflowRun,
  WorkflowRunCancelInput,
  WorkflowRunDetail,
  WorkflowRunGetInput,
  WorkflowRunResumeInput,
  WorkflowRunsListInput,
  WorkflowCounts,
  WorkflowRunsUpdate,
  WorkflowRunsSubscribeInput,
  WorkflowHook,
  WorkflowRunStartInput,
  WorkflowRunStartResult,
  WorkflowSignalInput,
  WorkflowSignalResult,
  WorkflowStoreDeleteInput,
  WorkflowStoreEntry,
  WorkflowStoreListInput,
  WorkflowStoreSetInput,
  WorkflowWithdrawInput,
  WorkflowWithdrawResult,
} from "./workflow.ts";

export const WS_METHODS = {
  ...TESTING_WS_METHODS,
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsListEntries: "projects.listEntries",
  projectsReadFile: "projects.readFile",
  projectsTransferSource: "projects.transferSource",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsTransferReadFile: "projects.transferReadFile",
  projectsTransferWriteFile: "projects.transferWriteFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  projectsMutate: "projects.mutate",
  projectsEnsureScratch: "projects.ensureScratch",
  projectsCreateFromThread: "projects.createFromThread",
  projectsCreateNew: "projects.createNew",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  filesystemBrowse: "filesystem.browse",
  filesystemGetMetadata: "filesystem.getMetadata",
  workspaceListFolders: "workspace.listFolders",
  workspaceScanFolders: "workspace.scanFolders",
  workspaceCreateTaskFolder: "workspace.createTaskFolder",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  workspaceTaskFolder: "workspace.taskFolder",
  workspaceLayoutCommands: "workspace.layoutCommands",
  workspaceApproveLayoutCommands: "workspace.approveLayoutCommands",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  assetsPersistChatAttachments: "assets.persistChatAttachments",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  // Provider methods
  providerUploadFeedback: "provider.uploadFeedback",
  mcpAppsInitialState: "mcpApps.initialState",
  mcpAppsToolInfo: "mcpApps.toolInfo",
  mcpAppsCallTool: "mcpApps.callTool",
  mcpAppsReadResource: "mcpApps.readResource",
  mcpAppsUpdateModelContext: "mcpApps.updateModelContext",
  providerMcpSignInStart: "provider.mcpSignIn.start",
  providerMcpSignInComplete: "provider.mcpSignIn.complete",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  codexAuthCallbackSubscribe: "provider.codex.auth-callback.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthLogout: "provider.auth.logout",
  providerAuthRemoveMethod: "provider.auth.removeMethod",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsRefreshBranch: "vcs.refreshBranch",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",
  gitGenerateCommitDraft: "git.generateCommitDraft",
  gitGeneratePullRequestDraft: "git.generatePullRequestDraft",
  gitGenerateDiffSummary: "git.generateDiffSummary",
  gitGenerateReview: "git.generateReview",
  gitSubmitFindingFeedback: "git.submitFindingFeedback",
  gitGetReviewHistory: "git.getReviewHistory",

  // Review methods
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",
  reviewGetBranchCommits: "review.getBranchCommits",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalWrite: "terminal.write",
  terminalAgentInputReview: "terminal.agentInputReview",
  terminalAgentInputDeclinePending: "terminal.agentInputDeclinePending",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",

  // Preview methods
  previewOpen: "preview.open",
  previewNavigate: "preview.navigate",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewReportProfiles: "preview.reportProfiles",
  previewStopLocalServer: "preview.stopLocalServer",
  previewRefresh: "preview.refresh",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewReportStatus: "preview.reportStatus",
  previewGetWorkflowResult: "preview.getWorkflowResult",
  previewGetFigmaCanvasResult: "preview.getFigmaCanvasResult",
  previewPartnerCenterConnection: "preview.partnerCenterConnection",
  previewAutomationConnect: "previewAutomation.connect",
  previewAutomationRespond: "previewAutomation.respond",
  previewAutomationAuthorizeDeviceScreenshot: "previewAutomation.authorizeDeviceScreenshot",
  previewAutomationFocusHost: "previewAutomation.focusHost",

  // Device methods
  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",
  deviceComparison: "device.comparison",

  // Server meta
  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverGetProviderRuntimeModeLimits: "server.getProviderRuntimeModeLimits",
  serverRefreshProviders: "server.refreshProviders",
  serverUpdateProvider: "server.updateProvider",
  serverRunProviderMaintenance: "server.runProviderMaintenance",
  serverListStandaloneReleaseTracks: "server.listStandaloneReleaseTracks",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverGetSettings: "server.getSettings",
  serverGetDatabaseStorage: "server.getDatabaseStorage",
  serverGetStorageCleanupReport: "server.getStorageCleanupReport",
  serverRunStorageCleanup: "server.runStorageCleanup",
  serverReclaimDatabaseSpace: "server.reclaimDatabaseSpace",
  serverUpdateSettings: "server.updateSettings",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverCheckSecretSource: "server.checkSecretSource",
  serverComputerUsePermissions: "server.computerUsePermissions",
  serverNativeComputer: "server.nativeComputer",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverPrepareAcpRegistryAgent: "server.prepareAcpRegistryAgent",
  serverUninstallAcpRegistryManagedBinary: "server.uninstallAcpRegistryManagedBinary",
  serverAcceptAcpRegistryUrlAuth: "server.acceptAcpRegistryUrlAuth",
  serverListAcpRegistrySessions: "server.listAcpRegistrySessions",
  serverImportAcpRegistrySession: "server.importAcpRegistrySession",
  serverDeleteAcpRegistrySession: "server.deleteAcpRegistrySession",
  serverListAcpRegistryProviders: "server.listAcpRegistryProviders",
  serverSetAcpRegistryProvider: "server.setAcpRegistryProvider",
  serverDisableAcpRegistryProvider: "server.disableAcpRegistryProvider",
  serverLogoutAcpRegistry: "server.logoutAcpRegistry",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverPrepareTriage: "server.prepareTriage",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetResourceTelemetry: "server.getResourceTelemetry",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverReportHostPowerState: "server.reportHostPowerState",
  serverGetBackgroundPolicy: "server.getBackgroundPolicy",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",

  workflowsSubscribe: "workflows.subscribe",
  workflowsCounts: "workflows.counts",
  workflowsGet: "workflows.get",
  workflowsAnswer: "workflows.answer",
  workflowsResume: "workflows.resume",
  workflowsCancel: "workflows.cancel",
  workflowsGetDefinition: "workflows.getDefinition",
  workflowsSaveDefinition: "workflows.saveDefinition",
  workflowsDeleteDefinition: "workflows.deleteDefinition",
  workflowsStart: "workflows.start",
  workflowsHooks: "workflows.hooks",
  workflowsList: "workflows.list",
  workflowsSignal: "workflows.signal",
  workflowsWithdraw: "workflows.withdraw",
  workflowsStoreList: "workflows.storeList",
  workflowsStoreSet: "workflows.storeSet",
  workflowsStoreDelete: "workflows.storeDelete",

  // Scheduled tasks
  scheduledTasksList: "scheduledTasks.list",
  scheduledTasksSubscribe: "scheduledTasks.subscribe",
  scheduledTasksUpsert: "scheduledTasks.upsert",
  scheduledTasksSetEnabled: "scheduledTasks.setEnabled",
  scheduledTasksDelete: "scheduledTasks.delete",
  scheduledTasksRunNow: "scheduledTasks.runNow",
  scheduledTasksRotateWebhookToken: "scheduledTasks.rotateWebhookToken",
  secretsAnswerRequest: "secrets.answerRequest",
  agentFeedbackAnswerRequest: "agentFeedback.answerRequest",
  scheduledTasksListWebhookDeliveries: "scheduledTasks.listWebhookDeliveries",
  scheduledTasksGetWebhookDelivery: "scheduledTasks.getWebhookDelivery",
  teammatesList: "teammates.list",
  teammatesSubscribe: "teammates.subscribe",
  teammatesCreate: "teammates.create",
  teammatesUpdate: "teammates.update",
  teammatesDelete: "teammates.delete",
  teammatesOpenHome: "teammates.openHome",
  teammatesItemsUpdate: "teammates.items.update",
  teammatesSuggestionsStart: "teammates.suggestions.start",
  teammatesSuggestionsDismiss: "teammates.suggestions.dismiss",
  teammatesMemoryList: "teammates.memory.list",
  teammatesMemoryForget: "teammates.memory.forget",
  teammatesLookAroundNow: "teammates.lookAroundNow",
  teammatesSoulGet: "teammates.soul.get",
  teammatesSoulSet: "teammates.soul.set",
  teammatesProfileGenerate: "teammates.profile.generate",

  // Relay notebook (to-dos, reminders, context and notes shared with agents)
  relayNotebookList: "relayNotebook.list",
  relayNotebookSubscribe: "relayNotebook.subscribe",
  relayNotebookApply: "relayNotebook.apply",
  relayNotebookDelegate: "relayNotebook.delegate",

  // Cross-agent session search
  sessionSearchQuery: "sessionSearch.query",
  sessionSearchStatus: "sessionSearch.status",
  sessionSearchReindex: "sessionSearch.reindex",
  sessionSearchResume: "sessionSearch.resume",
  sessionSearchPreview: "sessionSearch.preview",

  // Cloud environment methods
  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  // Pull request methods
  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsFilterOptions: "pullRequests.filterOptions",
  pullRequestsChangeBreakdown: "pullRequests.changeBreakdown",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsChecks: "pullRequests.checks",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiff: "pullRequests.diff",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsListReviewEvidence: "pullRequests.listReviewEvidence",
  pullRequestsReadReviewEvidence: "pullRequests.readReviewEvidence",
  pullRequestsWriteReviewEvidence: "pullRequests.writeReviewEvidence",
  pullRequestsRemoveReviewEvidence: "pullRequests.removeReviewEvidence",
  pullRequestsListReviewWorkflow: "pullRequests.listReviewWorkflow",
  pullRequestsAdvanceReviewWorkflow: "pullRequests.advanceReviewWorkflow",
  pullRequestsReviewGuide: "pullRequests.reviewGuide",
  pullRequestsGenerateReviewGuide: "pullRequests.generateReviewGuide",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsReportState: "pullRequests.reportState",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsSubscribeLinkedThreadRefreshes: "pullRequests.subscribeLinkedThreadRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsAuthorCandidates: "pullRequests.authorCandidates",
  pullRequestsReferenceCandidates: "pullRequests.referenceCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Source control methods
  issuesTrackers: "issues.trackers",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",
  issuesConnectLinear: "issues.connectLinear",
  issuesList: "issues.list",
  issuesResolveUrl: "issues.resolveUrl",
  issuesDetail: "issues.detail",
  issuesLinkedThreads: "issues.linkedThreads",
  issuesComments: "issues.comments",
  issuesCandidates: "issues.candidates",
  issuesTemplates: "issues.templates",
  issuesCreate: "issues.create",
  issuesUpdate: "issues.update",
  issuesComment: "issues.comment",
  issuesSetState: "issues.setState",
  issuesReact: "issues.react",
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlStarred: "sourceControl.starred",
  sourceControlStar: "sourceControl.star",
  sourceControlSignInStart: "sourceControl.signInStart",
  sourceControlSignInWait: "sourceControl.signInWait",
  sourceControlSignInCancel: "sourceControl.signInCancel",
  sourceControlAppAccess: "sourceControl.appAccess",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  // Streaming subscriptions
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeBackgroundPolicy: "subscribeBackgroundPolicy",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",

  // Cross-machine thread handoff methods
  threadHandoffOptions: "threadHandoff.options",
  threadHandoffStart: "threadHandoff.start",
  threadHandoffCancel: "threadHandoff.cancel",
  threadHandoffAdopt: "threadHandoff.adopt",
  threadHandoffSubscribe: "threadHandoff.subscribe",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({ workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean) }),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerGetProviderRuntimeModeLimitsRpc = Rpc.make(
  WS_METHODS.serverGetProviderRuntimeModeLimits,
  {
    payload: ProviderRuntimeModeLimitsInput,
    success: ProviderRuntimeModeLimitsResult,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    /** With `instanceId` and `cwd`: rescan the workspace's skills and slash
     * commands even when a snapshot for that cwd already exists. */
    fresh: Schema.optional(Schema.Boolean),
    /** Explicit user request: bypass T3-owned caches and rediscover models.
     * Background status refreshes must not open agent sessions. */
    refreshModels: Schema.optional(Schema.Boolean),
    /** Check only enabled provider installations for new releases. */
    checkForUpdates: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const WsServerRunProviderMaintenanceRpc = Rpc.make(WS_METHODS.serverRunProviderMaintenance, {
  payload: ServerRunProviderMaintenanceInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([
    ServerProviderUpdateError,
    ProviderSetupError,
    EnvironmentAuthorizationError,
  ]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});
const WsCodexAuthCallbackSubscribeRpc = Rpc.make(WS_METHODS.codexAuthCallbackSubscribe, {
  payload: CodexAuthCallbackInput,
  success: CodexAuthCallbackState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRemoveMethodRpc = Rpc.make(WS_METHODS.providerAuthRemoveMethod, {
  payload: ProviderAuthRemoveMethodInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderInstallStartInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerListStandaloneReleaseTracksRpc = Rpc.make(
  WS_METHODS.serverListStandaloneReleaseTracks,
  {
    payload: Schema.Struct({}),
    success: StandaloneServerReleaseTracks,
    error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  },
);

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerListTextGeneratorModelsRpc = Rpc.make(WS_METHODS.serverListTextGeneratorModels, {
  payload: ListTextGeneratorModelsInput,
  success: ListTextGeneratorModelsResult,
  error: Schema.Union([TextGeneratorError, EnvironmentAuthorizationError]),
});
const WsServerCheckOtlpEndpointRpc = Rpc.make(WS_METHODS.serverCheckOtlpEndpoint, {
  payload: OtlpEndpointCheckInput,
  success: OtlpEndpointCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({
    patch: ServerSettingsPatch,
    providerInstanceMutation: Schema.optionalKey(ProviderInstanceMutation),
  }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerGetStorageCleanupReportRpc = Rpc.make(WS_METHODS.serverGetStorageCleanupReport, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(StorageCleanupReport),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsServerRunStorageCleanupRpc = Rpc.make(WS_METHODS.serverRunStorageCleanup, {
  payload: Schema.Struct({}),
  success: StorageCleanupReport,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerGetDatabaseStorageRpc = Rpc.make(WS_METHODS.serverGetDatabaseStorage, {
  payload: Schema.Struct({}),
  success: Schema.NullOr(DatabaseStorageStatus),
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsServerReclaimDatabaseSpaceRpc = Rpc.make(WS_METHODS.serverReclaimDatabaseSpace, {
  payload: Schema.Struct({}),
  error: Schema.Union([DatabaseReclaimError, EnvironmentAuthorizationError]),
});

const WsServerCheckSecretSourceRpc = Rpc.make(WS_METHODS.serverCheckSecretSource, {
  payload: Schema.Struct({ source: SecretReference }),
  success: SecretSourceCheckResult,
  error: EnvironmentAuthorizationError,
});

const WsServerComputerUsePermissionsRpc = Rpc.make(WS_METHODS.serverComputerUsePermissions, {
  payload: Schema.Struct({}),
  success: ComputerUsePermissionStatus,
  error: EnvironmentAuthorizationError,
});

const WsServerNativeComputerRpc = Rpc.make(WS_METHODS.serverNativeComputer, {
  payload: NativeComputerCommand,
  success: NativeComputerState,
  error: Schema.Union([NativeComputerError, EnvironmentAuthorizationError]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareAcpRegistryAgentRpc = Rpc.make(WS_METHODS.serverPrepareAcpRegistryAgent, {
  payload: AcpRegistryPrepareInput,
  success: AcpRegistryPrepareResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerUninstallAcpRegistryManagedBinaryRpc = Rpc.make(
  WS_METHODS.serverUninstallAcpRegistryManagedBinary,
  {
    payload: AcpRegistryManagedBinaryUninstallInput,
    success: AcpRegistryManagedBinaryUninstallResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerAcceptAcpRegistryUrlAuthRpc = Rpc.make(WS_METHODS.serverAcceptAcpRegistryUrlAuth, {
  payload: AcpRegistryAcceptUrlAuthInput,
  success: AcpRegistryAcceptUrlAuthResult,
  error: EnvironmentAuthorizationError,
});

const WsServerListAcpRegistrySessionsRpc = Rpc.make(WS_METHODS.serverListAcpRegistrySessions, {
  payload: AcpRegistryListSessionsInput,
  success: AcpRegistryListSessionsResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerImportAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverImportAcpRegistrySession, {
  payload: AcpRegistryImportSessionInput,
  success: AcpRegistryImportSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDeleteAcpRegistrySessionRpc = Rpc.make(WS_METHODS.serverDeleteAcpRegistrySession, {
  payload: AcpRegistryDeleteSessionInput,
  success: AcpRegistryDeleteSessionResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerListAcpRegistryProvidersRpc = Rpc.make(WS_METHODS.serverListAcpRegistryProviders, {
  payload: AcpRegistryListProvidersInput,
  success: AcpRegistryListProvidersResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerSetAcpRegistryProviderRpc = Rpc.make(WS_METHODS.serverSetAcpRegistryProvider, {
  payload: AcpRegistrySetProviderInput,
  success: AcpRegistrySetProviderResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerDisableAcpRegistryProviderRpc = Rpc.make(
  WS_METHODS.serverDisableAcpRegistryProvider,
  {
    payload: AcpRegistryDisableProviderInput,
    success: AcpRegistryDisableProviderResult,
    error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
  },
);

const WsServerLogoutAcpRegistryRpc = Rpc.make(WS_METHODS.serverLogoutAcpRegistry, {
  payload: AcpRegistryLogoutInput,
  success: AcpRegistryLogoutResult,
  error: Schema.Union([AcpRegistryOperationError, EnvironmentAuthorizationError]),
});

const WsServerPrepareTriageRpc = Rpc.make(WS_METHODS.serverPrepareTriage, {
  payload: Schema.Struct({}),
  success: ServerPrepareTriageResult,
  error: Schema.Union([ServerPrepareTriageError, EnvironmentAuthorizationError]),
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryRpc = Rpc.make(WS_METHODS.serverGetResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

/**
 * Refetches the model rate table ahead of its daily TTL, so a model released
 * since the last fetch gets priced. The next usage summary uses the new table.
 */
const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const WsServerReportHostPowerStateRpc = Rpc.make(WS_METHODS.serverReportHostPowerState, {
  payload: HostPowerSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetBackgroundPolicyRpc = Rpc.make(WS_METHODS.serverGetBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

/**
 * The line counts for rows already on the page. Its own call because on GitHub the pair costs
 * 40-60% of the listing read that answers everything else on the row, so the rows arrive first
 * and their stats a moment later.
 */
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsFilterOptionsRpc = Rpc.make(WS_METHODS.pullRequestsFilterOptions, {
  payload: PullRequestFilterOptionsInput,
  success: PullRequestFilterOptions,
  error: PullRequestRpcError,
});

const WsPullRequestsChangeBreakdownRpc = Rpc.make(WS_METHODS.pullRequestsChangeBreakdown, {
  payload: PullRequestRef,
  success: PullRequestChangeBreakdown,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsChecksRpc = Rpc.make(WS_METHODS.pullRequestsChecks, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestChecks),
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

/** One slice of a change request's patch; the next slice's cursor comes back with it. */
const WsPullRequestsDiffRpc = Rpc.make(WS_METHODS.pullRequestsDiff, {
  payload: PullRequestDiffInput,
  success: PullRequestDiffResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsListReviewEvidenceRpc = Rpc.make(WS_METHODS.pullRequestsListReviewEvidence, {
  payload: PullRequestRef,
  success: ReviewEvidenceList,
  error: PullRequestRpcError,
});

const WsReadReviewEvidenceRpc = Rpc.make(WS_METHODS.pullRequestsReadReviewEvidence, {
  payload: ReviewEvidenceReadInput,
  success: ReviewEvidenceDownload,
  error: PullRequestRpcError,
});

const WsWriteReviewEvidenceRpc = Rpc.make(WS_METHODS.pullRequestsWriteReviewEvidence, {
  payload: ReviewEvidenceWriteInput,
  success: ReviewEvidenceList,
  error: PullRequestRpcError,
});

const WsRemoveReviewEvidenceRpc = Rpc.make(WS_METHODS.pullRequestsRemoveReviewEvidence, {
  payload: ReviewEvidenceReadInput,
  success: ReviewEvidenceList,
  error: PullRequestRpcError,
});

const WsListReviewWorkflowRpc = Rpc.make(WS_METHODS.pullRequestsListReviewWorkflow, {
  payload: PullRequestRef,
  success: ReviewWorkflowList,
  error: PullRequestRpcError,
});

const WsAdvanceReviewWorkflowRpc = Rpc.make(WS_METHODS.pullRequestsAdvanceReviewWorkflow, {
  payload: ReviewWorkflowActionInput,
  success: ReviewWorkflowList,
  error: PullRequestRpcError,
});

const WsPullRequestsReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsGenerateReviewGuideRpc = Rpc.make(WS_METHODS.pullRequestsGenerateReviewGuide, {
  payload: PullRequestRef,
  success: PullRequestReviewGuideResult,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReportStateRpc = Rpc.make(WS_METHODS.pullRequestsReportState, {
  payload: PullRequestReportStateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeLinkedThreadRefreshesRpc = Rpc.make(
  WS_METHODS.pullRequestsSubscribeLinkedThreadRefreshes,
  {
    payload: Schema.Struct({}),
    success: NonNegativeInt,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Read on its own rather than as part of the detail: the people who may be asked are only wanted
 * once somebody opens the menu, and reading them with every change request would spend a request
 * per host on a list nobody looked at.
 */
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestRef,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

/** Read when the label menu opens, for the same reason the reviewer candidates are. */
const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

/** Read while somebody types in the author filter. */
const WsPullRequestsAuthorCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsAuthorCandidates, {
  payload: PullRequestAuthorSearchInput,
  success: PullRequestAuthorCandidateList,
  error: PullRequestRpcError,
});

/** Read while somebody types `#` or `!` in a comment composer. */
const WsPullRequestsReferenceCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReferenceCandidates, {
  payload: PullRequestReferenceSearchInput,
  success: PullRequestReferenceCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const IssueTrackerRpcError = Schema.Union([
  IssueTrackerConnectionError,
  EnvironmentAuthorizationError,
]);

const WsIssueTrackersListRpc = Rpc.make(WS_METHODS.issueTrackersList, {
  payload: Schema.Struct({}),
  success: IssueTrackerConnectionList,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersConnectRpc = Rpc.make(WS_METHODS.issueTrackersConnect, {
  payload: IssueTrackerConnectInput,
  success: IssueTrackerConnection,
  error: IssueTrackerRpcError,
});

const WsIssueTrackersBindProjectRpc = Rpc.make(WS_METHODS.issueTrackersBindProject, {
  payload: IssueTrackerBindProjectInput,
  success: Schema.Void,
  error: IssueTrackerRpcError,
});

const WsIssuesTrackersRpc = Rpc.make(WS_METHODS.issuesTrackers, {
  payload: IssueProjectInput,
  success: IssueProjectTrackers,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesConnectLinearRpc = Rpc.make(WS_METHODS.issuesConnectLinear, {
  payload: IssueLinearConnectionInput,
  success: Schema.Void,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssueListInput,
  success: IssueListResult,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesResolveUrlRpc = Rpc.make(WS_METHODS.issuesResolveUrl, {
  payload: IssueResolveUrlInput,
  success: IssueRef,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesDetailRpc = Rpc.make(WS_METHODS.issuesDetail, {
  payload: IssueRef,
  success: IssueDetail,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesLinkedThreadsRpc = Rpc.make(WS_METHODS.issuesLinkedThreads, {
  payload: IssueRef,
  success: IssueLinkedThreadsResult,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesCommentsRpc = Rpc.make(WS_METHODS.issuesComments, {
  payload: IssueCommentsInput,
  success: IssueCommentsPage,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesCandidatesRpc = Rpc.make(WS_METHODS.issuesCandidates, {
  payload: IssueScopeRef,
  success: IssueCandidates,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesTemplatesRpc = Rpc.make(WS_METHODS.issuesTemplates, {
  payload: IssueScopeRef,
  success: IssueTemplateList,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesCreateRpc = Rpc.make(WS_METHODS.issuesCreate, {
  payload: IssueCreateInput,
  success: IssueCreateResult,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesUpdateRpc = Rpc.make(WS_METHODS.issuesUpdate, {
  payload: IssueUpdateInput,
  success: Schema.Void,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesCommentRpc = Rpc.make(WS_METHODS.issuesComment, {
  payload: IssueCommentInput,
  success: Schema.Void,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesReactRpc = Rpc.make(WS_METHODS.issuesReact, {
  payload: IssueReactionInput,
  success: Schema.Void,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsIssuesSetStateRpc = Rpc.make(WS_METHODS.issuesSetState, {
  payload: IssueSetStateInput,
  success: Schema.Void,
  error: Schema.Union([IssueOperationError, EnvironmentAuthorizationError]),
});

const WsSourceControlStarredRpc = Rpc.make(WS_METHODS.sourceControlStarred, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlStarRpc = Rpc.make(WS_METHODS.sourceControlStar, {
  payload: SourceControlStarredInput,
  success: Schema.Boolean,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlSignInStartRpc = Rpc.make(WS_METHODS.sourceControlSignInStart, {
  payload: SourceControlSignInInput,
  success: SourceControlSignInPrompt,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlSignInWaitRpc = Rpc.make(WS_METHODS.sourceControlSignInWait, {
  payload: SourceControlSignInFlowInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlSignInCancelRpc = Rpc.make(WS_METHODS.sourceControlSignInCancel, {
  payload: SourceControlSignInFlowInput,
  success: Schema.Void,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlAppAccessRpc = Rpc.make(WS_METHODS.sourceControlAppAccess, {
  payload: SourceControlStarredInput,
  success: SourceControlAppAccess,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Clone-backed project creation. `start` returns once the project exists and
// the clone is running; progress arrives on the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsTransferSourceRpc = Rpc.make(WS_METHODS.projectsTransferSource, {
  payload: ProjectTransferSourceInput,
  success: ProjectTransferSource,
  error: Schema.Union([ProjectTransferError, EnvironmentAuthorizationError]),
});

const WsProjectsListIgnoredFilesRpc = Rpc.make(WS_METHODS.projectsListIgnoredFiles, {
  payload: ProjectIgnoredFilesInput,
  success: ProjectIgnoredFilesResult,
  error: Schema.Union([ProjectTransferError, EnvironmentAuthorizationError]),
});

const WsProjectsTransferReadFileRpc = Rpc.make(WS_METHODS.projectsTransferReadFile, {
  payload: ProjectTransferReadFileInput,
  success: ProjectTransferFile,
  error: Schema.Union([ProjectTransferError, EnvironmentAuthorizationError]),
});

const WsProjectsTransferWriteFileRpc = Rpc.make(WS_METHODS.projectsTransferWriteFile, {
  payload: ProjectTransferWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectTransferError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectsMutateRpc = Rpc.make(WS_METHODS.projectsMutate, {
  payload: ProjectMutation,
  success: Project,
  error: Schema.Union([ProjectMutationError, EnvironmentAuthorizationError]),
});

// Finds or creates the Scratch project rooted at ServerConfig.scratchWorkspaceRoot.
const WsProjectsEnsureScratchRpc = Rpc.make(WS_METHODS.projectsEnsureScratch, {
  payload: Schema.Struct({}),
  success: ProjectEnsureScratchResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

// Makes a folder under ServerConfig.newProjectsRoot with a first commit, then the project.
const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {
  payload: ProjectCreateFromThreadInput,
  success: ProjectCreateFromThreadResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsProjectsCreateNewRpc = Rpc.make(WS_METHODS.projectsCreateNew, {
  payload: ProjectCreateNewInput,
  success: ProjectCreateNewResult,
  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsFilesystemGetMetadataRpc = Rpc.make(WS_METHODS.filesystemGetMetadata, {
  payload: FilesystemGetMetadataInput,
  success: FilesystemGetMetadataResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkspaceListFoldersRpc = Rpc.make(WS_METHODS.workspaceListFolders, {
  payload: WorkspaceListFoldersInput,
  success: WorkspaceListFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceScanFoldersRpc = Rpc.make(WS_METHODS.workspaceScanFolders, {
  payload: WorkspaceScanFoldersInput,
  success: WorkspaceScanFoldersResult,
  error: Schema.Union([WorkspaceFoldersError, EnvironmentAuthorizationError]),
});

const WsWorkspaceCreateTaskFolderRpc = Rpc.make(WS_METHODS.workspaceCreateTaskFolder, {
  payload: WorkspaceCreateTaskFolderInput,
  success: TaskFolder,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceAddTaskFolderRepositoryRpc = Rpc.make(
  WS_METHODS.workspaceAddTaskFolderRepository,
  {
    payload: WorkspaceAddTaskFolderRepositoryInput,
    success: TaskFolder,
    error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
  },
);

const WsWorkspaceTaskFolderRpc = Rpc.make(WS_METHODS.workspaceTaskFolder, {
  payload: WorkspaceTaskFolderInput,
  success: Schema.NullOr(TaskFolder),
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceLayoutCommands, {
  payload: WorkspaceLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsWorkspaceApproveLayoutCommandsRpc = Rpc.make(WS_METHODS.workspaceApproveLayoutCommands, {
  payload: WorkspaceApproveLayoutCommandsInput,
  success: WorkspaceLayoutCommandsResult,
  error: Schema.Union([TaskFolderError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAssetsPersistChatAttachmentsRpc = Rpc.make(WS_METHODS.assetsPersistChatAttachments, {
  payload: PersistChatAttachmentsInput,
  success: PersistChatAttachmentsResult,
  error: Schema.Union([PersistChatAttachmentsError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsGitEnvironmentCompatibilityRpc = Rpc.make("git.environment", {
  payload: GitEnvironmentInput,
  success: GitEnvironmentResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});
const WsGitStatusCompatibilityRpc = Rpc.make("git.status", {
  payload: GitStatusInput,
  success: GitStatusResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});
const WsGitListBranchesCompatibilityRpc = Rpc.make("git.listBranches", {
  payload: GitListBranchesInput,
  success: GitListBranchesResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});
const WsGitHistoryCompatibilityRpc = Rpc.make("git.history", {
  payload: GitHistoryInput,
  success: GitHistoryResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});
const WsGitStashListCompatibilityRpc = Rpc.make("git.stashList", {
  payload: GitStashListInput,
  success: GitStashListResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});
const WsGitListTagsCompatibilityRpc = Rpc.make("git.listTags", {
  payload: GitListTagsInput,
  success: GitListTagsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsBranchRpc = Rpc.make(WS_METHODS.subscribeVcsBranch, {
  payload: VcsStatusInput,
  success: VcsBranchStatus,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsRefreshBranchRpc = Rpc.make(WS_METHODS.vcsRefreshBranch, {
  payload: VcsStatusInput,
  success: Schema.Void,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitGeneratePullRequestDraftRpc = Rpc.make(WS_METHODS.gitGeneratePullRequestDraft, {
  payload: GitGeneratePullRequestDraftInput,
  success: GitGeneratePullRequestDraftResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitGenerateCommitDraftRpc = Rpc.make(WS_METHODS.gitGenerateCommitDraft, {
  payload: GitGenerateCommitDraftInput,
  success: GitGenerateCommitDraftResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitGenerateDiffSummaryRpc = Rpc.make(WS_METHODS.gitGenerateDiffSummary, {
  payload: GitGenerateDiffSummaryInput,
  success: GitGenerateDiffSummaryResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitGenerateReviewRpc = Rpc.make(WS_METHODS.gitGenerateReview, {
  payload: GitGenerateReviewInput,
  success: GitGenerateReviewResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitSubmitFindingFeedbackRpc = Rpc.make(WS_METHODS.gitSubmitFindingFeedback, {
  payload: GitSubmitFindingFeedbackInput,
  success: GitSubmitFindingFeedbackResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitGetReviewHistoryRpc = Rpc.make(WS_METHODS.gitGetReviewHistory, {
  payload: GitGetReviewHistoryInput,
  success: GitGetReviewHistoryResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

/**
 * Ephemeral live diff preview for compact/mobile surfaces.
 * Not the persisted T3 Review model. Future review sessions should use
 * review.open* + review.getSnapshot.
 */
const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetBranchCommitsRpc = Rpc.make(WS_METHODS.reviewGetBranchCommits, {
  payload: ReviewBranchCommitsInput,
  success: ReviewBranchCommitsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalObserveRpc = Rpc.make(WS_METHODS.terminalObserve, {
  payload: TerminalObserveInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAgentInputReviewRpc = Rpc.make(WS_METHODS.terminalAgentInputReview, {
  payload: TerminalAgentInputReviewCommand,
  success: TerminalAgentInputReview,
  error: Schema.Union([TerminalAgentInputReviewUnavailableError, EnvironmentAuthorizationError]),
});

const WsTerminalAgentInputDeclinePendingRpc = Rpc.make(
  WS_METHODS.terminalAgentInputDeclinePending,
  {
    payload: TerminalThreadInput,
    success: TerminalAgentInputDeclinePendingResult,
    error: Schema.Union([TerminalAgentInputReviewUnavailableError, EnvironmentAuthorizationError]),
  },
);

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewNavigateRpc = Rpc.make(WS_METHODS.previewNavigate, {
  payload: PreviewNavigateInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAdjustRpc = Rpc.make(WS_METHODS.previewAdjust, {
  payload: PreviewAdjustInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewReportProfilesRpc = Rpc.make(WS_METHODS.previewReportProfiles, {
  payload: PreviewReportProfilesInput,
  error: EnvironmentAuthorizationError,
});

const WsPreviewStopLocalServerRpc = Rpc.make(WS_METHODS.previewStopLocalServer, {
  payload: PreviewStopLocalServerInput,
  error: Schema.Union([PreviewStopLocalServerError, EnvironmentAuthorizationError]),
});

const WsPreviewRefreshRpc = Rpc.make(WS_METHODS.previewRefresh, {
  payload: PreviewRefreshInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewGetWorkflowResultRpc = Rpc.make(WS_METHODS.previewGetWorkflowResult, {
  payload: BrowserWorkflowResultInput,
  success: BrowserWorkflowSavedResult,
  error: Schema.Union([BrowserWorkflowResultError, EnvironmentAuthorizationError]),
});

const WsPreviewGetFigmaCanvasResultRpc = Rpc.make(WS_METHODS.previewGetFigmaCanvasResult, {
  payload: FigmaCanvasResultInput,
  success: FigmaCanvasReceipt,
  error: Schema.Union([FigmaCanvasResultError, EnvironmentAuthorizationError]),
});

const WsPreviewPartnerCenterConnectionRpc = Rpc.make(WS_METHODS.previewPartnerCenterConnection, {
  payload: PartnerCenterConnectionInput,
  success: PartnerCenterConnectionStatus,
  error: Schema.Union([BrowserWorkflowResultError, EnvironmentAuthorizationError]),
});

const WsPreviewAutomationConnectRpc = Rpc.make(WS_METHODS.previewAutomationConnect, {
  payload: PreviewAutomationHost,
  success: PreviewAutomationStreamEvent,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPreviewAutomationRespondRpc = Rpc.make(WS_METHODS.previewAutomationRespond, {
  payload: PreviewAutomationResponse,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
});

const WsPreviewAutomationAuthorizeDeviceScreenshotRpc = Rpc.make(
  WS_METHODS.previewAutomationAuthorizeDeviceScreenshot,
  {
    payload: PreviewAutomationDeviceScreenshotAuthorization,
    success: Schema.Boolean,
    error: EnvironmentAuthorizationError,
  },
);

const WsPreviewAutomationFocusHostRpc = Rpc.make(WS_METHODS.previewAutomationFocusHost, {
  payload: PreviewAutomationHostFocus,
  error: EnvironmentAuthorizationError,
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceComparisonRpc = Rpc.make(WS_METHODS.deviceComparison, {
  payload: DeviceComparisonInput,
  success: DeviceComparisonStatus,
  error: Schema.Union([DeviceComparisonError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationV2DispatchCommandRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
  payload: OrchestrationV2RpcSchemas.dispatchCommand.input,
  success: OrchestrationV2RpcSchemas.dispatchCommand.output,
  error: Schema.Union([OrchestrationV2DispatchCommandError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetTurnDiffRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnDiff, {
  payload: OrchestrationV2RpcSchemas.getTurnDiff.input,
  success: OrchestrationV2RpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationV2RpcSchemas.getFullThreadDiff.input,
    success: OrchestrationV2RpcSchemas.getFullThreadDiff.output,
    error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThread, {
  payload: OrchestrationV2RpcSchemas.searchThread.input,
  success: OrchestrationV2RpcSchemas.searchThread.output,
  error: Schema.Union([OrchestrationV2ThreadFindError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SearchThreadStreamRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
  {
    payload: OrchestrationV2RpcSchemas.searchThread.input,
    success: OrchestrationV2SearchThreadProgress,
    error: Schema.Union([OrchestrationV2ThreadFindError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2GetThreadFindContextRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadFindContext,
  {
    payload: OrchestrationV2RpcSchemas.getThreadFindContext.input,
    success: OrchestrationV2RpcSchemas.getThreadFindContext.output,
    error: Schema.Union([OrchestrationV2ThreadFindError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2SearchThreadsRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.searchThreads, {
  payload: OrchestrationSearchThreadsInput,
  success: OrchestrationSearchThreadsResult,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationV2RpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadFamilyRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, {
  payload: OrchestrationV2RpcSchemas.getThreadFamily.input,
  success: OrchestrationV2RpcSchemas.getThreadFamily.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadTitlesRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getThreadTitles, {
  payload: OrchestrationV2RpcSchemas.getThreadTitles.input,
  success: OrchestrationV2RpcSchemas.getThreadTitles.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetThreadLinkMetadataRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
  {
    payload: OrchestrationV2RpcSchemas.getThreadLinkMetadata.input,
    success: OrchestrationV2RpcSchemas.getThreadLinkMetadata.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorktreeThreadIdsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorktreeThreadIds,
  {
    payload: OrchestrationV2RpcSchemas.getWorktreeThreadIds.input,
    success: OrchestrationV2RpcSchemas.getWorktreeThreadIds.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetOlderSettledThreadsRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads,
  {
    payload: OrchestrationV2RpcSchemas.getOlderSettledThreads.input,
    success: OrchestrationV2RpcSchemas.getOlderSettledThreads.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetThreadProjectionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
  {
    payload: OrchestrationV2RpcSchemas.getThreadProjection.input,
    success: OrchestrationV2RpcSchemas.getThreadProjection.output,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2ForceStopThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.forceStopThread, {
  payload: OrchestrationV2RpcSchemas.forceStopThread.input,
  success: OrchestrationV2RpcSchemas.forceStopThread.output,
  error: Schema.Union([OrchestrationV2ForceStopThreadError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2StopSubagentRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopSubagent, {
  payload: OrchestrationV2StopSubagentInput,
  success: Schema.Void,
  error: Schema.Union([OrchestrationV2StopSubagentError, EnvironmentAuthorizationError]),
});
const WsOrchestrationV2StopWorkflowRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.stopWorkflow, {
  payload: OrchestrationV2StopWorkflowInput,
  success: Schema.Void,
  error: Schema.Union([OrchestrationV2StopWorkflowError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2GetNativeChildWorkRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getNativeChildWork,
  {
    payload: OrchestrationV2RpcSchemas.getNativeChildWork.input,
    success: OrchestrationV2RpcSchemas.getNativeChildWork.output,
    error: Schema.Union([OrchestrationV2GetNativeChildWorkError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationV2RpcSchemas.getWorkflowScript.input,
    success: OrchestrationV2RpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationV2GetTurnItemRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.getTurnItem, {
  payload: OrchestrationV2RpcSchemas.getTurnItem.input,
  success: OrchestrationV2RpcSchemas.getTurnItem.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2LaunchThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.launchThread, {
  payload: OrchestrationV2RpcSchemas.launchThread.input,
  success: OrchestrationV2RpcSchemas.launchThread.output,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2SubscribeArchivedShellRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeArchivedShell,
  {
    payload: OrchestrationV2RpcSchemas.subscribeArchivedShell.input,
    success: OrchestrationV2RpcSchemas.subscribeArchivedShell.output,
    error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeShellRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeShell, {
  payload: OrchestrationV2RpcSchemas.subscribeShell.input,
  success: OrchestrationV2RpcSchemas.subscribeShell.output,
  error: Schema.Union([OrchestrationV2GetShellSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2SubscribeCommandOutputRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput,
  {
    payload: OrchestrationV2SubscribeCommandOutputInput,
    success: OrchestrationV2CommandOutputFrame,
    error: Schema.Union([OrchestrationV2CommandOutputError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribePromptSuggestionRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  {
    payload: OrchestrationV2SubscribePromptSuggestionInput,
    success: OrchestrationV2PromptSuggestionUpdate,
    error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
    stream: true,
  },
);

const WsOrchestrationV2SubscribeThreadRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.subscribeThread, {
  payload: OrchestrationV2RpcSchemas.subscribeThread.input,
  success: OrchestrationV2RpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationV2GetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationV2ReconcileIntakeRpc = Rpc.make(ORCHESTRATION_V2_WS_METHODS.reconcileIntake, {
  payload: OrchestrationV2RpcSchemas.reconcileIntake.input,
  success: OrchestrationV2RpcSchemas.reconcileIntake.output,
  error: Schema.Union([OrchestrationV2ReconcileIntakeError, EnvironmentAuthorizationError]),
});

const WsOrchestrationV2RecordCancellationIntentRpc = Rpc.make(
  ORCHESTRATION_V2_WS_METHODS.recordCancellationIntent,
  {
    payload: OrchestrationV2RpcSchemas.recordCancellationIntent.input,
    success: OrchestrationV2RpcSchemas.recordCancellationIntent.output,
    error: Schema.Union([
      OrchestrationV2RecordCancellationIntentError,
      EnvironmentAuthorizationError,
    ]),
  },
);

const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    workspaceSnapshotsOnDemand: Schema.optional(Schema.Boolean),
    /**
     * Whether this client understands `environmentThemesUpdated` events.
     * Already-shipped clients decode the stream against the old event union
     * and would die on an unknown member, so the server emits the theme
     * stream only to subscribers that ask for it. Absent on old clients;
     * dropped by old servers.
     */
    environmentThemes: Schema.optional(Schema.Boolean),
    /** Whether this client understands `usageLimitSourcesUpdated` events. */
    usageLimitSources: Schema.optional(Schema.Boolean),
    /**
     * Whether this client answers `/usage-limits` itself. The server injects
     * that command into provider catalogs only for such clients; an older
     * client would send it to the provider as an ordinary prompt.
     */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsSubscribeRpc = Rpc.make(WS_METHODS.workflowsSubscribe, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowRunsUpdate,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsCountsRpc = Rpc.make(WS_METHODS.workflowsCounts, {
  payload: WorkflowRunsSubscribeInput,
  success: WorkflowCounts,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorkflowsGetRpc = Rpc.make(WS_METHODS.workflowsGet, {
  payload: WorkflowRunGetInput,
  success: WorkflowRunDetail,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsAnswerRpc = Rpc.make(WS_METHODS.workflowsAnswer, {
  payload: WorkflowAnswerInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsResumeRpc = Rpc.make(WS_METHODS.workflowsResume, {
  payload: WorkflowRunResumeInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsCancelRpc = Rpc.make(WS_METHODS.workflowsCancel, {
  payload: WorkflowRunCancelInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsGetDefinitionRpc = Rpc.make(WS_METHODS.workflowsGetDefinition, {
  payload: WorkflowDefinitionGetInput,
  success: WorkflowDefinitionFiles,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsSaveDefinitionRpc = Rpc.make(WS_METHODS.workflowsSaveDefinition, {
  payload: WorkflowDefinitionSaveInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsDeleteDefinitionRpc = Rpc.make(WS_METHODS.workflowsDeleteDefinition, {
  payload: WorkflowDefinitionDeleteInput,
  success: WorkflowDefinitionChangeResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkflowsStartRpc = Rpc.make(WS_METHODS.workflowsStart, {
  payload: WorkflowRunStartInput,
  success: WorkflowRunStartResult,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsHooksRpc = Rpc.make(WS_METHODS.workflowsHooks, {
  payload: Schema.Struct({}),
  success: Schema.Array(WorkflowHook),
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsListRpc = Rpc.make(WS_METHODS.workflowsList, {
  payload: WorkflowRunsListInput,
  success: Schema.Array(WorkflowRun),
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsSignalRpc = Rpc.make(WS_METHODS.workflowsSignal, {
  payload: WorkflowSignalInput,
  success: WorkflowSignalResult,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsWithdrawRpc = Rpc.make(WS_METHODS.workflowsWithdraw, {
  payload: WorkflowWithdrawInput,
  success: WorkflowWithdrawResult,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsStoreListRpc = Rpc.make(WS_METHODS.workflowsStoreList, {
  payload: WorkflowStoreListInput,
  success: Schema.Array(WorkflowStoreEntry),
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsStoreSetRpc = Rpc.make(WS_METHODS.workflowsStoreSet, {
  payload: WorkflowStoreSetInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsWorkflowsStoreDeleteRpc = Rpc.make(WS_METHODS.workflowsStoreDelete, {
  payload: WorkflowStoreDeleteInput,
  error: Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListRpc = Rpc.make(WS_METHODS.scheduledTasksList, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

/** Streams the full scheduled-task list: one snapshot on subscribe, then a fresh list after every change. */
const WsScheduledTasksSubscribeRpc = Rpc.make(WS_METHODS.scheduledTasksSubscribe, {
  payload: ScheduledTaskListInput,
  success: ScheduledTaskListResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsScheduledTasksUpsertRpc = Rpc.make(WS_METHODS.scheduledTasksUpsert, {
  payload: ScheduledTaskUpsertInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksSetEnabledRpc = Rpc.make(WS_METHODS.scheduledTasksSetEnabled, {
  payload: ScheduledTaskSetEnabledInput,
  success: ScheduledTaskMutationResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksDeleteRpc = Rpc.make(WS_METHODS.scheduledTasksDelete, {
  payload: ScheduledTaskDeleteInput,
  success: ScheduledTaskDeleteResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRunNowRpc = Rpc.make(WS_METHODS.scheduledTasksRunNow, {
  payload: ScheduledTaskRunNowInput,
  success: ScheduledTaskRunNowResult,
  error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksRotateWebhookTokenRpc = Rpc.make(
  WS_METHODS.scheduledTasksRotateWebhookToken,
  {
    payload: ScheduledTaskRotateWebhookTokenInput,
    success: ScheduledTaskMutationResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const SessionSearchRpcError = Schema.Union([SessionSearchError, EnvironmentAuthorizationError]);

const WsSessionSearchQueryRpc = Rpc.make(WS_METHODS.sessionSearchQuery, {
  payload: SessionSearchQueryInput,
  success: SessionSearchQueryResult,
  error: SessionSearchRpcError,
});

const WsSessionSearchStatusRpc = Rpc.make(WS_METHODS.sessionSearchStatus, {
  payload: SessionSearchStatusInput,
  success: SessionSearchStatus,
  error: SessionSearchRpcError,
});

const WsSessionSearchReindexRpc = Rpc.make(WS_METHODS.sessionSearchReindex, {
  payload: SessionSearchReindexInput,
  success: SessionSearchStatus,
  error: SessionSearchRpcError,
});

const WsSessionSearchResumeRpc = Rpc.make(WS_METHODS.sessionSearchResume, {
  payload: SessionSearchResumeInput,
  success: SessionSearchResumeResult,
  error: SessionSearchRpcError,
});

const WsSessionSearchPreviewRpc = Rpc.make(WS_METHODS.sessionSearchPreview, {
  payload: SessionSearchPreviewInput,
  success: SessionSearchPreviewResult,
  error: SessionSearchRpcError,
});

const WsRelayNotebookListRpc = Rpc.make(WS_METHODS.relayNotebookList, {
  payload: RelayNotebookListInput,
  success: RelayNotebookSnapshot,
  error: Schema.Union([RelayNotebookError, EnvironmentAuthorizationError]),
});

const WsRelayNotebookSubscribeRpc = Rpc.make(WS_METHODS.relayNotebookSubscribe, {
  payload: RelayNotebookListInput,
  success: RelayNotebookSnapshot,
  error: Schema.Union([RelayNotebookError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsRelayNotebookApplyRpc = Rpc.make(WS_METHODS.relayNotebookApply, {
  payload: RelayNotebookApplyInput,
  success: RelayNotebookApplyResult,
  error: Schema.Union([RelayNotebookError, EnvironmentAuthorizationError]),
});

const WsRelayNotebookDelegateRpc = Rpc.make(WS_METHODS.relayNotebookDelegate, {
  payload: RelayNotebookDelegateInput,
  success: RelayNotebookDelegateResult,
  error: Schema.Union([RelayNotebookError, EnvironmentAuthorizationError]),
});

const WsTeammatesListRpc = Rpc.make(WS_METHODS.teammatesList, {
  payload: TeammatesListInput,
  success: TeammatesSnapshot,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesSubscribeRpc = Rpc.make(WS_METHODS.teammatesSubscribe, {
  payload: TeammatesListInput,
  success: TeammatesSnapshot,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTeammatesCreateRpc = Rpc.make(WS_METHODS.teammatesCreate, {
  payload: TeammatesCreateInput,
  success: TeammatesMutationResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesUpdateRpc = Rpc.make(WS_METHODS.teammatesUpdate, {
  payload: TeammatesUpdateInput,
  success: TeammatesMutationResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesDeleteRpc = Rpc.make(WS_METHODS.teammatesDelete, {
  payload: TeammatesDeleteInput,
  success: TeammatesDeleteResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesOpenHomeRpc = Rpc.make(WS_METHODS.teammatesOpenHome, {
  payload: TeammatesOpenHomeInput,
  success: TeammatesOpenHomeResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesItemsUpdateRpc = Rpc.make(WS_METHODS.teammatesItemsUpdate, {
  payload: TeammatesItemsUpdateInput,
  success: TeammatesItemsUpdateResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesSuggestionsStartRpc = Rpc.make(WS_METHODS.teammatesSuggestionsStart, {
  payload: TeammatesSuggestionsStartInput,
  success: TeammatesSuggestionsStartResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesSuggestionsDismissRpc = Rpc.make(WS_METHODS.teammatesSuggestionsDismiss, {
  payload: TeammatesSuggestionsDismissInput,
  success: TeammatesSuggestionsDismissResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesMemoryListRpc = Rpc.make(WS_METHODS.teammatesMemoryList, {
  payload: TeammatesMemoryListInput,
  success: TeammatesMemoryListResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesMemoryForgetRpc = Rpc.make(WS_METHODS.teammatesMemoryForget, {
  payload: TeammatesMemoryForgetInput,
  success: TeammatesMemoryForgetResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesLookAroundNowRpc = Rpc.make(WS_METHODS.teammatesLookAroundNow, {
  payload: TeammatesLookAroundNowInput,
  success: TeammatesLookAroundNowResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesSoulGetRpc = Rpc.make(WS_METHODS.teammatesSoulGet, {
  payload: TeammatesSoulGetInput,
  success: TeammatesSoulGetResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesSoulSetRpc = Rpc.make(WS_METHODS.teammatesSoulSet, {
  payload: TeammatesSoulSetInput,
  success: TeammatesSoulSetResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsTeammatesProfileGenerateRpc = Rpc.make(WS_METHODS.teammatesProfileGenerate, {
  payload: TeammatesProfileGenerateInput,
  success: TeammatesProfileGenerateResult,
  error: Schema.Union([TeammateError, EnvironmentAuthorizationError]),
});

const WsAgentFeedbackAnswerRequestRpc = Rpc.make(WS_METHODS.agentFeedbackAnswerRequest, {
  payload: AgentFeedbackAnswerInput,
  error: Schema.Union([AgentFeedbackRequestError, EnvironmentAuthorizationError]),
});

const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  error: Schema.Union([SecretRequestError, EnvironmentAuthorizationError]),
});

const WsScheduledTasksListWebhookDeliveriesRpc = Rpc.make(
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  {
    payload: ScheduledTaskListWebhookDeliveriesInput,
    success: ScheduledTaskListWebhookDeliveriesResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsScheduledTasksGetWebhookDeliveryRpc = Rpc.make(
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  {
    payload: ScheduledTaskGetWebhookDeliveryInput,
    success: ScheduledTaskGetWebhookDeliveryResult,
    error: Schema.Union([ScheduledTaskError, EnvironmentAuthorizationError]),
  },
);

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeBackgroundPolicyRpc = Rpc.make(WS_METHODS.subscribeBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Checks the connection's scopes against the scope each RPC declares, before
 * the handler runs. Every RPC in `WsRpcGroup` carries it, so a handler cannot
 * be added without authorization.
 */
export class RpcScopeAuthorization extends RpcMiddleware.Service<RpcScopeAuthorization>()(
  "tabs/contracts/RpcScopeAuthorization",
  { error: EnvironmentAuthorizationError },
) {}

export const CoreWsRpcGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerGetProviderRuntimeModeLimitsRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpdateProviderRpc,
  WsServerRunProviderMaintenanceRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsCodexAuthCallbackSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerListStandaloneReleaseTracksRpc,
  WsServerUpdateServerRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerGetStorageCleanupReportRpc,
  WsServerRunStorageCleanupRpc,
  WsServerGetDatabaseStorageRpc,
  WsServerReclaimDatabaseSpaceRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerCheckSecretSourceRpc,
  WsServerComputerUsePermissionsRpc,
  WsServerNativeComputerRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerPrepareAcpRegistryAgentRpc,
  WsServerUninstallAcpRegistryManagedBinaryRpc,
  WsServerAcceptAcpRegistryUrlAuthRpc,
  WsServerListAcpRegistrySessionsRpc,
  WsServerImportAcpRegistrySessionRpc,
  WsServerDeleteAcpRegistrySessionRpc,
  WsServerListAcpRegistryProvidersRpc,
  WsServerSetAcpRegistryProviderRpc,
  WsServerDisableAcpRegistryProviderRpc,
  WsServerLogoutAcpRegistryRpc,
  WsServerPrepareTriageRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetResourceTelemetryRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerGetUsageSummaryRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerSignalProcessRpc,
  WsScheduledTasksListRpc,
  WsScheduledTasksSubscribeRpc,
  WsScheduledTasksUpsertRpc,
  WsScheduledTasksSetEnabledRpc,
  WsScheduledTasksDeleteRpc,
  WsScheduledTasksRunNowRpc,
  WsScheduledTasksRotateWebhookTokenRpc,
  WsSecretsAnswerRequestRpc,
  WsAgentFeedbackAnswerRequestRpc,
  WsScheduledTasksListWebhookDeliveriesRpc,
  WsScheduledTasksGetWebhookDeliveryRpc,
  WsSessionSearchQueryRpc,
  WsSessionSearchStatusRpc,
  WsSessionSearchReindexRpc,
  WsSessionSearchResumeRpc,
  WsSessionSearchPreviewRpc,
  WsServerReportClientActivityRpc,
  WsServerReportHostPowerStateRpc,
  WsServerGetBackgroundPolicyRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsReadFileRpc,
  WsProjectsTransferSourceRpc,
  WsProjectsListIgnoredFilesRpc,
  WsProjectsTransferReadFileRpc,
  WsProjectsTransferWriteFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsEnsureScratchRpc,
  WsProjectsCreateNewRpc,
  WsProjectsCreateFromThreadRpc,
  WsProjectsWriteFileRpc,
  WsProjectsMutateRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAssetsPersistChatAttachmentsRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsProviderUploadFeedbackRpc,
  WsGitEnvironmentCompatibilityRpc,
  WsGitStatusCompatibilityRpc,
  WsGitListBranchesCompatibilityRpc,
  WsGitHistoryCompatibilityRpc,
  WsGitStashListCompatibilityRpc,
  WsGitListTagsCompatibilityRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsGitGenerateCommitDraftRpc,
  WsGitGeneratePullRequestDraftRpc,
  WsGitGenerateDiffSummaryRpc,
  WsGitGenerateReviewRpc,
  WsGitSubmitFindingFeedbackRpc,
  WsGitGetReviewHistoryRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsReviewGetBranchCommitsRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewNavigateRpc,
  WsPreviewResizeRpc,
  WsPreviewRefreshRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewReportStatusRpc,
  WsPreviewAutomationConnectRpc,
  WsPreviewAutomationRespondRpc,
  WsPreviewAutomationFocusHostRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsDeviceComparisonRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeBackgroundPolicyRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationV2DispatchCommandRpc,
  WsOrchestrationV2GetWorkflowScriptRpc,
  WsOrchestrationV2GetNativeChildWorkRpc,
  WsOrchestrationV2GetTurnItemRpc,
  WsOrchestrationV2GetTurnDiffRpc,
  WsOrchestrationV2GetFullThreadDiffRpc,
  WsOrchestrationV2SearchThreadsRpc,
  WsOrchestrationV2GetArchivedShellSnapshotRpc,
  WsOrchestrationV2GetThreadFamilyRpc,
  WsOrchestrationV2GetThreadTitlesRpc,
  WsOrchestrationV2GetThreadLinkMetadataRpc,
  WsOrchestrationV2GetWorktreeThreadIdsRpc,
  WsOrchestrationV2GetOlderSettledThreadsRpc,
  WsOrchestrationV2GetThreadProjectionRpc,
  WsOrchestrationV2LaunchThreadRpc,
  WsOrchestrationV2SubscribeArchivedShellRpc,
  WsOrchestrationV2SubscribeShellRpc,
  WsOrchestrationV2SubscribeThreadRpc,
  WsOrchestrationV2ReconcileIntakeRpc,
  WsOrchestrationV2RecordCancellationIntentRpc,
).middleware(RpcScopeAuthorization);

export const WorkspaceFoldersRpcGroup = RpcGroup.make(
  WsFilesystemGetMetadataRpc,
  WsWorkspaceListFoldersRpc,
  WsWorkspaceScanFoldersRpc,
  WsWorkspaceCreateTaskFolderRpc,
  WsWorkspaceAddTaskFolderRepositoryRpc,
  WsWorkspaceTaskFolderRpc,
  WsWorkspaceLayoutCommandsRpc,
  WsWorkspaceApproveLayoutCommandsRpc,
).middleware(RpcScopeAuthorization);
export const TestingWsRpcGroup = RpcGroup.make(...TestingRpcs).middleware(RpcScopeAuthorization);
export const BrowserWorkflowRpcGroup = RpcGroup.make(
  WsPreviewAutomationAuthorizeDeviceScreenshotRpc,
  WsPreviewGetWorkflowResultRpc,
  WsPreviewGetFigmaCanvasResultRpc,
  WsPreviewPartnerCenterConnectionRpc,
).middleware(RpcScopeAuthorization);
export const TerminalInputReviewRpcGroup = RpcGroup.make(WsTerminalAgentInputReviewRpc).middleware(
  RpcScopeAuthorization,
);
export const TerminalInputDeclineRpcGroup = RpcGroup.make(
  WsTerminalAgentInputDeclinePendingRpc,
).middleware(RpcScopeAuthorization);
export const WorkspaceCompatibilityRpcGroup = RpcGroup.make(
  ...WorkspaceCompatibilityRpcs,
).middleware(RpcScopeAuthorization);
/** Kept apart from the core group: past a size, one group's handler type exceeds the compiler's instantiation depth. */
export const RelayNotebookRpcGroup = RpcGroup.make(
  WsRelayNotebookListRpc,
  WsRelayNotebookSubscribeRpc,
  WsRelayNotebookApplyRpc,
  WsRelayNotebookDelegateRpc,
).middleware(RpcScopeAuthorization);

export const TeammatesRpcGroup = RpcGroup.make(
  WsTeammatesListRpc,
  WsTeammatesSubscribeRpc,
  WsTeammatesCreateRpc,
  WsTeammatesUpdateRpc,
  WsTeammatesDeleteRpc,
  WsTeammatesOpenHomeRpc,
  WsTeammatesItemsUpdateRpc,
  WsTeammatesSuggestionsStartRpc,
  WsTeammatesSuggestionsDismissRpc,
  WsTeammatesMemoryListRpc,
  WsTeammatesMemoryForgetRpc,
  WsTeammatesLookAroundNowRpc,
  WsTeammatesSoulGetRpc,
  WsTeammatesProfileGenerateRpc,
  WsTeammatesSoulSetRpc,
).middleware(RpcScopeAuthorization);
export const IssuesRpcGroup = RpcGroup.make(
  WsIssueTrackersListRpc,
  WsIssueTrackersConnectRpc,
  WsIssueTrackersBindProjectRpc,
  WsIssuesTrackersRpc,
  WsIssuesConnectLinearRpc,
  WsIssuesListRpc,
  WsIssuesResolveUrlRpc,
  WsIssuesDetailRpc,
  WsIssuesLinkedThreadsRpc,
  WsIssuesCommentsRpc,
  WsIssuesTemplatesRpc,
  WsIssuesCandidatesRpc,
  WsIssuesCreateRpc,
  WsIssuesUpdateRpc,
  WsIssuesCommentRpc,
  WsIssuesSetStateRpc,
  WsIssuesReactRpc,
).middleware(RpcScopeAuthorization);
export const WorkflowsRpcGroup = RpcGroup.make(
  WsWorkflowsSubscribeRpc,
  WsWorkflowsCountsRpc,
  WsWorkflowsGetRpc,
  WsWorkflowsAnswerRpc,
  WsWorkflowsResumeRpc,
  WsWorkflowsCancelRpc,
  WsWorkflowsGetDefinitionRpc,
  WsWorkflowsSaveDefinitionRpc,
  WsWorkflowsDeleteDefinitionRpc,
  WsWorkflowsStartRpc,
  WsWorkflowsHooksRpc,
  WsWorkflowsListRpc,
  WsWorkflowsSignalRpc,
  WsWorkflowsWithdrawRpc,
  WsWorkflowsStoreListRpc,
  WsWorkflowsStoreSetRpc,
  WsWorkflowsStoreDeleteRpc,
).middleware(RpcScopeAuthorization);
export const SourceControlAccountRpcGroup = RpcGroup.make(
  WsSourceControlStarredRpc,
  WsSourceControlStarRpc,
  WsSourceControlSignInStartRpc,
  WsSourceControlSignInWaitRpc,
  WsSourceControlSignInCancelRpc,
  WsSourceControlAppAccessRpc,
).middleware(RpcScopeAuthorization);

export const ProviderAuthMethodRpcGroup = RpcGroup.make(WsProviderAuthRemoveMethodRpc).middleware(
  RpcScopeAuthorization,
);

export const McpAppsRpcGroup = RpcGroup.make(
  Rpc.make(WS_METHODS.mcpAppsInitialState, {
    payload: McpAppInitialStateInput,
    success: McpAppInitialState,
    error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WS_METHODS.mcpAppsToolInfo, {
    payload: McpAppToolInfoInput,
    success: McpAppToolInfo,
    error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WS_METHODS.mcpAppsCallTool, {
    payload: McpAppCallToolInput,
    success: McpAppCallToolResult,
    error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WS_METHODS.mcpAppsReadResource, {
    payload: McpAppReadResourceInput,
    success: McpAppReadResourceResult,
    error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WS_METHODS.mcpAppsUpdateModelContext, {
    payload: McpAppUpdateModelContextInput,
    success: Schema.Void,
    error: Schema.Union([McpAppRequestError, EnvironmentAuthorizationError]),
  }),
).middleware(RpcScopeAuthorization);

export const ProviderMcpSignInRpcGroup = RpcGroup.make(
  Rpc.make(WS_METHODS.providerMcpSignInStart, {
    payload: ProviderMcpSignInStartInput,
    success: ProviderMcpSignInStartResult,
    error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(WS_METHODS.providerMcpSignInComplete, {
    payload: ProviderMcpSignInCompleteInput,
    success: ProviderMcpSignInCompleteResult,
    error: Schema.Union([ProviderMcpSignInError, EnvironmentAuthorizationError]),
  }),
).middleware(RpcScopeAuthorization);

export const ThreadForceStopRpcGroup = RpcGroup.make(
  WsOrchestrationV2ForceStopThreadRpc,
).middleware(RpcScopeAuthorization);

export const ClaudeWorkflowStopRpcGroup = RpcGroup.make(
  WsOrchestrationV2StopWorkflowRpc,
  WsOrchestrationV2StopSubagentRpc,
).middleware(RpcScopeAuthorization);

export const PromptSuggestionRpcGroup = RpcGroup.make(
  WsOrchestrationV2SubscribePromptSuggestionRpc,
  WsOrchestrationV2SubscribeCommandOutputRpc,
).middleware(RpcScopeAuthorization);

export const TextGeneratorCatalogRpcGroup = RpcGroup.make(
  WsServerListTextGeneratorModelsRpc,
).middleware(RpcScopeAuthorization);

export const ObservabilityRpcGroup = RpcGroup.make(WsServerCheckOtlpEndpointRpc).middleware(
  RpcScopeAuthorization,
);

export const PullRequestsRpcGroup = RpcGroup.make(
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsChecksRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsListReviewEvidenceRpc,
  WsReadReviewEvidenceRpc,
  WsWriteReviewEvidenceRpc,
  WsRemoveReviewEvidenceRpc,
  WsListReviewWorkflowRpc,
  WsAdvanceReviewWorkflowRpc,
  WsPullRequestsReviewGuideRpc,
  WsPullRequestsGenerateReviewGuideRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsAuthorCandidatesRpc,
  WsPullRequestsReferenceCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
).middleware(RpcScopeAuthorization);

export const PullRequestReviewRpcGroup = RpcGroup.make(
  WsPullRequestsChangeBreakdownRpc,
  WsPullRequestsFilterOptionsRpc,
  WsPullRequestsReportStateRpc,
  WsPullRequestsSubscribeLinkedThreadRefreshesRpc,
).middleware(RpcScopeAuthorization);

export const TerminalObservationRpcGroup =
  RpcGroup.make(WsTerminalObserveRpc).middleware(RpcScopeAuthorization);

export const PreviewControlsRpcGroup = RpcGroup.make(
  WsPreviewOpenRpc,
  WsPreviewAdjustRpc,
  WsPreviewReportProfilesRpc,
  WsPreviewStopLocalServerRpc,
).middleware(RpcScopeAuthorization);

export const VcsBranchRpcGroup = RpcGroup.make(
  WsSubscribeVcsBranchRpc,
  WsVcsRefreshBranchRpc,
).middleware(RpcScopeAuthorization);

export const ThreadFindRpcGroup = RpcGroup.make(
  WsOrchestrationV2SearchThreadRpc,
  WsOrchestrationV2SearchThreadStreamRpc,
  WsOrchestrationV2GetThreadFindContextRpc,
).middleware(RpcScopeAuthorization);

const WsThreadHandoffOptionsRpc = Rpc.make(WS_METHODS.threadHandoffOptions, {
  payload: ThreadHandoffOptionsInput,
  success: ThreadHandoffOptionsResult,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffStartRpc = Rpc.make(WS_METHODS.threadHandoffStart, {
  payload: ThreadHandoffStartInput,
  success: ThreadHandoffState,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffCancelRpc = Rpc.make(WS_METHODS.threadHandoffCancel, {
  payload: ThreadHandoffCancelInput,
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffAdoptRpc = Rpc.make(WS_METHODS.threadHandoffAdopt, {
  payload: ThreadHandoffAdoptInput,
  success: Schema.Struct({}),
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
});

const WsThreadHandoffSubscribeRpc = Rpc.make(WS_METHODS.threadHandoffSubscribe, {
  payload: ThreadHandoffSubscribeInput,
  success: ThreadHandoffLiveSnapshot,
  error: Schema.Union([ThreadHandoffError, EnvironmentAuthorizationError]),
  stream: true,
});

export const ThreadHandoffRpcGroup = RpcGroup.make(
  WsThreadHandoffOptionsRpc,
  WsThreadHandoffStartRpc,
  WsThreadHandoffCancelRpc,
  WsThreadHandoffAdoptRpc,
  WsThreadHandoffSubscribeRpc,
).middleware(RpcScopeAuthorization);

export const WsRpcGroup = CoreWsRpcGroup.merge(
  BrowserWorkflowRpcGroup,
  TerminalInputReviewRpcGroup,
  TerminalInputDeclineRpcGroup,
  VcsBranchRpcGroup,
  ThreadFindRpcGroup,
  ThreadHandoffRpcGroup,
  SourceControlAccountRpcGroup,
  TerminalObservationRpcGroup,
  PreviewControlsRpcGroup,
  PullRequestsRpcGroup,
  PullRequestReviewRpcGroup,
  ObservabilityRpcGroup,
  TextGeneratorCatalogRpcGroup,
  ThreadForceStopRpcGroup,
  ClaudeWorkflowStopRpcGroup,
  PromptSuggestionRpcGroup,
  ProviderMcpSignInRpcGroup,
  McpAppsRpcGroup,
  ProviderAuthMethodRpcGroup,
  TestingWsRpcGroup,
  WorkspaceCompatibilityRpcGroup,
  WorkspaceFoldersRpcGroup,
  TeammatesRpcGroup,
  RelayNotebookRpcGroup,
  WorkflowsRpcGroup,
  IssuesRpcGroup,
);
