import { ListTextGeneratorModelsInput, OtlpEndpointCheckInput } from "./server.ts";
import { ProviderMcpSignInCompleteInput, ProviderMcpSignInStartInput } from "./provider.ts";
import * as Schema from "effect/Schema";

import {
  ProjectIgnoredFilesInput,
  ProjectTransferReadFileInput,
  ProjectTransferSourceInput,
  ProjectTransferWriteFileInput,
} from "./projectTransfer.ts";
import * as Struct from "effect/Struct";
import {
  BackgroundPolicySnapshot,
  ClientActivityReportInput,
  HostPowerSnapshot,
} from "./background.ts";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
} from "./agentSessions.ts";

import {
  ClientOrchestrationCommand,
  OrchestrationEvent,
  ORCHESTRATION_WS_CHANNELS,
  ORCHESTRATION_WS_METHODS,
  OrchestrationGetSnapshotInput,
  OrchestrationReplayEventsInput,
} from "./orchestration.ts";
import {
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetTurnDiffInput,
} from "./checkpointDiff.ts";
import {
  GitApplyHunkInput,
  GitApplyStashInput,
  GitAbortOperationInput,
  GitActionProgressEvent,
  GitCheckoutInput,
  GitContinueOperationInput,
  GitConflictSnapshotInput,
  GitCreateBranchInput,
  GitCreateForkInput,
  GitDeleteBranchInput,
  GitDiscardChangesInput,
  GitDiffInput,
  GitFetchInput,
  GitHistoryInput,
  GitMergeInput,
  GitPreparePullRequestThreadInput,
  GitCreateWorktreeInput,
  GitDropStashInput,
  GitInitInput,
  GitListBranchesInput,
  GitListPullRequestsInput,
  GitMutatePullRequestInput,
  GitCreatePullRequestInput,
  GitListWorkflowRunsInput,
  GitPullInput,
  GitPushInput,
  GitRepositoryActionInput,
  GitPublishReleaseInput,
  GitTriggerReleaseWorkflowInput,
  GitPullRequestRefInput,
  GitRemoveWorktreeInput,
  GitRenameBranchInput,
  GitRunStackedActionInput,
  GitResolveConflictInput,
  GitSetBranchUpstreamInput,
  GitSkipRebaseInput,
  GitStageFilesInput,
  GitStashListInput,
  GitStashSaveInput,
  GitStatusInput,
  GitRebaseInput,
  GitUnstageFilesInput,
  GitEnvironmentInput,
  GitHubSwitchAccountInput,
  GitHubLogoutInput,
  GitAmendCommitInput,
  GitUndoLastCommitInput,
  GitRevertCommitInput,
  GitCherryPickInput,
  GitCreateTagInput,
  GitListTagsInput,
  GitWatchedBranchStatusesInput,
  GitGenerateCommitDraftInput,
  GitGeneratePullRequestDraftInput,
  GitGenerateDiffSummaryInput,
  GitGenerateReviewInput,
  GitSubmitFindingFeedbackInput,
  GitGetReviewHistoryInput,
  ReviewCostPreviewEvent,
} from "./git.ts";
import {
  TerminalClearInput,
  TerminalCloseInput,
  TerminalEvent,
  TerminalObserveInput,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalWriteInput,
} from "./terminal.ts";
import { KeybindingRule } from "./keybindings.ts";
import {
  ProjectListEntriesInput,
  ProjectReadFileInput,
  ProjectSearchContentsInput,
  ProjectSearchEntriesInput,
  ProjectWriteFileInput,
} from "./project.ts";
import { AssetCreateUrlInput } from "./assets.ts";
import { FilesystemBrowseInput, FilesystemGetMetadataInput } from "./filesystem.ts";
import {
  WorkspaceAddTaskFolderRepositoryInput,
  WorkspaceCreateTaskFolderInput,
  WorkspaceListFoldersInput,
  WorkspaceScanFoldersInput,
  WorkspaceTaskFolderInput,
} from "./workspaceFolders.ts";
import {
  WorkspaceApproveLayoutCommandsInput,
  WorkspaceLayoutCommandsInput,
} from "./workspaceTaskFolder.ts";
import { OpenInEditorInput } from "./editor.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderConsumeResetCreditInput } from "./providerUsageLimits.ts";
import { UsageLimitSourceId } from "./usageLimitSourceId.ts";
import {
  ServerBatchUpsertKeybindingsInput,
  ServerBatchRemoveKeybindingsInput,
  ServerConfigUpdatedPayload,
  ServerProviderUpdatedPayload,
  ProviderRuntimeModeLimitsInput,
  ServerRunProviderMaintenanceInput,
  ServerProcessResourceHistoryInput,
  ServerSignalProcessInput,
} from "./server.ts";
import { ServerSettingsPatch } from "./settings.ts";
import { ResourceTelemetryHistoryInput, ResourceTelemetrySnapshot } from "./resourceTelemetry.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlRepositoryLookupInput,
  SourceControlStarredInput,
  SourceControlSignInInput,
  SourceControlSignInFlowInput,
} from "./sourceControl.ts";
import { ReviewProgressEvent } from "./review.ts";
import {
  ConfiguredLocalServerUrls,
  DiscoveredLocalServerList,
  PreviewAdjustInput,
  PreviewCloseInput,
  PreviewEvent,
  PreviewListInput,
  PreviewNavigateInput,
  PreviewOpenInput,
  PreviewRefreshInput,
  PreviewReportProfilesInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewStopLocalServerInput,
} from "./preview.ts";
import {
  PreviewAutomationDeviceScreenshotAuthorization,
  PreviewAutomationHost,
  PreviewAutomationHostFocus,
  PreviewAutomationResponse,
  PreviewAutomationStreamEvent,
} from "./previewAutomation.ts";
import {
  TestingCaseCreateInput,
  TestingCaseDeleteInput,
  TestingCaseGroupUpdateInput,
  TestingCaseGroupCreateInput,
  TestingCaseGroupDeleteInput,
  TestingCaseReviewInput,
  TestingCaseIdPolicyInput,
  TestingBugDraftInput,
  TestingDiscoveryExperienceInput,
  TestingExplorationInput,
  TestingExecutionInput,
  TestingExecutionRunInput,
  TestingGenerationInput,
  TestingGenerationJobInput,
  TestingArtifactReadInput,
  TestingHealingDecisionInput,
  TestingLocatorDiscoveryInput,
  TestingLocatorDiscoveryNavigateInput,
  TestingLocatorDiscoverySessionInput,
  TestingLocatorEntryReviewInput,
  TestingLocatorPageDeleteInput,
  TestingLocatorPageSelectionInput,
  TestingLocatorPageUpdateInput,
  TestingPageObjectCodeUpdateInput,
  TestingLocatorRepositoryApplyInput,
  TestingLocatorRepositoryPreviewInput,
  TestingLocatorSyncDecisionInput,
  TestingLocatorFolderInput,
  TestingLocatorVerificationInput,
  TestingProjectInput,
  TestingReportInput,
  TestingScheduleInput,
  TestingTargetInput,
  TestingStoryImportInput,
  TestingTraceabilityInput,
  TestingTriageInput,
  TestingWorkbookImportInput,
} from "./testing.ts";
import {
  ServerListProviderUsageInput,
  ServerListProviderUsageResult,
  UsageSummaryInput,
} from "./usage.ts";
import { WS_METHODS as RPC_WS_METHODS } from "./rpc.ts";

// ── WebSocket RPC Method Names ───────────────────────────────────────

export const WS_METHODS = {
  ...RPC_WS_METHODS,
  testingGetStatus: "testing.getStatus",
  testingGetLocatorLibrary: "testing.getLocatorLibrary",
  testingSetDiscoveryExperience: "testing.setDiscoveryExperience",
  testingGetCaseIdPolicy: "testing.getCaseIdPolicy",
  testingSetCaseIdPolicy: "testing.setCaseIdPolicy",
  testingGetTestInventory: "testing.getTestInventory",
  testingStartLocatorDiscovery: "testing.startLocatorDiscovery",
  testingNavigateLocatorDiscovery: "testing.navigateLocatorDiscovery",
  testingCaptureLocatorPage: "testing.captureLocatorPage",
  testingFinishLocatorDiscovery: "testing.finishLocatorDiscovery",
  testingCancelLocatorDiscovery: "testing.cancelLocatorDiscovery",
  testingReviewLocatorEntry: "testing.reviewLocatorEntry",
  testingUpdateLocatorPage: "testing.updateLocatorPage",
  testingSetLocatorPageSelection: "testing.setLocatorPageSelection",
  testingDeleteLocatorPage: "testing.deleteLocatorPage",
  testingUpdatePageObjectCode: "testing.updatePageObjectCode",
  testingPreviewLocatorRepositoryWrite: "testing.previewLocatorRepositoryWrite",
  testingApplyLocatorRepositoryWrite: "testing.applyLocatorRepositoryWrite",
  testingPreviewLocatorSync: "testing.previewLocatorSync",
  testingResolveLocatorSync: "testing.resolveLocatorSync",
  testingDisconnectLocatorFolder: "testing.disconnectLocatorFolder",
  testingIndexLocatorFolder: "testing.indexLocatorFolder",
  testingVerifyLocators: "testing.verifyLocators",
  testingImportUserStory: "testing.importUserStory",
  testingStartAuthCapture: "testing.startAuthCapture",
  testingFinishAuthCapture: "testing.finishAuthCapture",
  testingStartExploration: "testing.startExploration",
  testingImportWorkbook: "testing.importWorkbook",
  testingListCases: "testing.listCases",
  testingCreateCase: "testing.createCase",
  testingReviewCase: "testing.reviewCase",
  testingDeleteCase: "testing.deleteCase",
  testingUpdateCaseGroup: "testing.updateCaseGroup",
  testingCreateCaseGroup: "testing.createCaseGroup",
  testingDeleteCaseGroup: "testing.deleteCaseGroup",
  testingGenerateScenarios: "testing.generateScenarios",
  testingClearGraph: "testing.clearGraph",
  testingGenerateTests: "testing.generateTests",
  testingListGenerationJobs: "testing.listGenerationJobs",
  testingCancelGenerationJob: "testing.cancelGenerationJob",
  testingReadArtifact: "testing.readArtifact",
  testingRunTests: "testing.runTests",
  testingCancelExecutionRun: "testing.cancelExecutionRun",
  testingListExecutionRuns: "testing.listExecutionRuns",
  testingDecideHealingProposal: "testing.decideHealingProposal",
  testingCreateSchedule: "testing.createSchedule",
  testingListSchedules: "testing.listSchedules",
  testingGenerateReport: "testing.generateReport",
  testingGetTraceability: "testing.getTraceability",
  testingDraftBug: "testing.draftBug",
  testingGetGraphExplorer: "testing.getGraphExplorer",
  testingTriageFailure: "testing.triageFailure",
  projectsAdd: "projects.add",
  projectsList: "projects.list",
  projectsListEntries: "projects.listEntries",
  projectsReadFile: "projects.readFile",
  projectsTransferSource: "projects.transferSource",
  projectsListIgnoredFiles: "projects.listIgnoredFiles",
  projectsTransferReadFile: "projects.transferReadFile",
  projectsTransferWriteFile: "projects.transferWriteFile",
  projectsRemove: "projects.remove",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",
  shellOpenInEditor: "shell.openInEditor",
  filesystemBrowse: "filesystem.browse",
  filesystemGetMetadata: "filesystem.getMetadata",
  workspaceListFolders: "workspace.listFolders",
  workspaceScanFolders: "workspace.scanFolders",
  workspaceCreateTaskFolder: "workspace.createTaskFolder",
  workspaceAddTaskFolderRepository: "workspace.addTaskFolderRepository",
  workspaceTaskFolder: "workspace.taskFolder",
  workspaceLayoutCommands: "workspace.layoutCommands",
  workspaceApproveLayoutCommands: "workspace.approveLayoutCommands",
  assetsCreateUrl: "assets.createUrl",
  gitAbortOperation: "git.abortOperation",
  gitAmendCommit: "git.amendCommit",
  gitApplyHunk: "git.applyHunk",
  gitApplyStash: "git.applyStash",
  gitCheckout: "git.checkout",
  gitCherryPick: "git.cherryPick",
  gitConflictSnapshot: "git.conflictSnapshot",
  gitContinueOperation: "git.continueOperation",
  gitCreateBranch: "git.createBranch",
  gitCreateFork: "git.createFork",
  gitCreateTag: "git.createTag",
  gitListTags: "git.listTags",
  gitWatchedBranchStatuses: "git.watchedBranchStatuses",
  gitGenerateCommitDraft: "git.generateCommitDraft",
  gitGeneratePullRequestDraft: "git.generatePullRequestDraft",
  gitGenerateDiffSummary: "git.generateDiffSummary",
  gitGenerateReview: "git.generateReview",
  gitSubmitFindingFeedback: "git.submitFindingFeedback",
  gitGetReviewHistory: "git.getReviewHistory",

  gitCreateWorktree: "git.createWorktree",
  gitDeleteBranch: "git.deleteBranch",
  gitDiff: "git.diff",
  gitDiscardChanges: "git.discardChanges",
  gitDropStash: "git.dropStash",
  gitEnvironment: "git.environment",
  gitFetch: "git.fetch",
  gitHistory: "git.history",
  gitHubLogout: "git.gitHubLogout",
  gitHubSwitchAccount: "git.gitHubSwitchAccount",
  gitInit: "git.init",
  gitListBranches: "git.listBranches",
  gitListPullRequests: "git.listPullRequests",
  gitMutatePullRequest: "git.mutatePullRequest",
  gitCreatePullRequest: "git.createPullRequest",
  gitListStashes: "git.listStashes",
  gitListWorkflowRuns: "git.listWorkflowRuns",
  gitMerge: "git.merge",
  gitPreparePullRequestThread: "git.preparePullRequestThread",
  gitPull: "git.pull",
  gitPush: "git.push",
  gitPerformRepositoryAction: "git.performRepositoryAction",
  gitPublishRelease: "git.publishRelease",
  gitTriggerReleaseWorkflow: "git.triggerReleaseWorkflow",
  gitRebase: "git.rebase",
  gitRemoveWorktree: "git.removeWorktree",
  gitRenameBranch: "git.renameBranch",
  gitResolveConflict: "git.resolveConflict",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitRevertCommit: "git.revertCommit",
  gitRunStackedAction: "git.runStackedAction",
  gitSaveStash: "git.saveStash",
  gitSetBranchUpstream: "git.setBranchUpstream",
  gitSkipRebase: "git.skipRebase",
  gitStageFiles: "git.stageFiles",
  gitStatus: "git.status",
  gitUndoLastCommit: "git.undoLastCommit",
  gitUnstageFiles: "git.unstageFiles",
  vcsCreateRef: "vcs.createRef",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsInit: "vcs.init",
  vcsListRefs: "vcs.listRefs",
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsRefreshBranch: "vcs.refreshBranch",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsSwitchRef: "vcs.switchRef",
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetBranchCommits: "review.getBranchCommits",
  terminalAttach: "terminal.attach",
  terminalObserve: "terminal.observe",
  terminalClear: "terminal.clear",
  terminalClose: "terminal.close",
  terminalList: "terminal.list",
  terminalOpen: "terminal.open",
  terminalResize: "terminal.resize",
  terminalRestart: "terminal.restart",
  terminalWrite: "terminal.write",
  previewAutomationConnect: "previewAutomation.connect",
  previewAutomationFocusHost: "previewAutomation.focusHost",
  previewAutomationRespond: "previewAutomation.respond",
  previewAutomationAuthorizeDeviceScreenshot: "previewAutomation.authorizeDeviceScreenshot",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewNavigate: "preview.navigate",
  previewOpen: "preview.open",
  previewRefresh: "preview.refresh",
  previewReportStatus: "preview.reportStatus",
  previewResize: "preview.resize",
  previewAdjust: "preview.adjust",
  previewReportProfiles: "preview.reportProfiles",
  previewStopLocalServer: "preview.stopLocalServer",
  serverCloneRepository: "server.cloneRepository",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  providerMcpSignInStart: "provider.mcpSignIn.start",
  providerMcpSignInComplete: "provider.mcpSignIn.complete",
  serverGetConfig: "server.getConfig",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetry: "server.getResourceTelemetry",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverGetSettings: "server.getSettings",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverLookupRepository: "server.lookupRepository",
  serverGetProviderRuntimeModeLimits: "server.getProviderRuntimeModeLimits",
  serverRefreshProviders: "server.refreshProviders",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverRunProviderMaintenance: "server.runProviderMaintenance",
  serverSignalProcess: "server.signalProcess",
  serverCreateSupportBundle: "server.createSupportBundle",
  serverReportClientActivity: "server.reportClientActivity",
  serverReportHostPowerState: "server.reportHostPowerState",
  serverGetBackgroundPolicy: "server.getBackgroundPolicy",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateSettings: "server.updateSettings",
  serverListTextGeneratorModels: "server.listTextGeneratorModels",
  serverCheckOtlpEndpoint: "server.checkOtlpEndpoint",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverBatchUpsertKeybindings: "server.batchUpsertKeybindings",
  serverBatchRemoveKeybindings: "server.batchRemoveKeybindings",
  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  projectCloneStart: "projectClone.start",
  subscribeProjectClones: "subscribeProjectClones",
  issuesTrackers: "issues.trackers",
  issueTrackersList: "issueTrackers.list",
  issueTrackersConnect: "issueTrackers.connect",
  issueTrackersBindProject: "issueTrackers.bindProject",
  issuesConnectLinear: "issues.connectLinear",
  issuesList: "issues.list",
  issuesResolveUrl: "issues.resolveUrl",
  issuesDetail: "issues.detail",
  issuesLinkedThreads: "issues.linkedThreads",
  issuesCandidates: "issues.candidates",
  issuesTemplates: "issues.templates",
  issuesComments: "issues.comments",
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
  sourceControlPublishRepository: "sourceControl.publishRepository",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  usageReadSummary: "usage.readSummary",
  usageListSnapshots: "usage.listSnapshots",
  usageRefreshAll: "usage.refreshAll",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeVcsBranch: "subscribeVcsBranch",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
} as const;

// ── Push Event Channels ──────────────────────────────────────────────

export const WS_CHANNELS = {
  gitActionProgress: "git.actionProgress",
  reviewCostPreview: "review.costPreview",
  reviewProgress: "review.progress",
  terminalEvent: "terminal.event",
  serverWelcome: "server.welcome",
  serverConfigUpdated: "server.configUpdated",
  serverProvidersUpdated: "server.providersUpdated",
  usageUpdated: "usage.updated",
  previewEvent: "preview.event",
  previewAutomationEvent: "preview.automationEvent",
  backgroundPolicyUpdated: "server.backgroundPolicyUpdated",
  discoveredLocalServers: "preview.discoveredLocalServers",
  resourceTelemetryUpdated: "resourceTelemetry.updated",
} as const;

// -- Tagged Union of all request body schemas ─────────────────────────

const tagRequestBody = <const Tag extends string, const Fields extends Schema.Struct.Fields>(
  tag: Tag,
  schema: Schema.Struct<Fields>,
) =>
  schema.mapFields(
    Struct.assign({ _tag: Schema.tag(tag) }),
    // PreserveChecks is safe here. No existing schema should have checks depending on the tag
    { unsafePreserveChecks: true },
  );

const WebSocketRequestBody = Schema.Union([
  // Orchestration methods
  tagRequestBody(
    ORCHESTRATION_WS_METHODS.dispatchCommand,
    Schema.Struct({ command: ClientOrchestrationCommand }),
  ),
  tagRequestBody(ORCHESTRATION_WS_METHODS.getSnapshot, OrchestrationGetSnapshotInput),
  tagRequestBody(ORCHESTRATION_WS_METHODS.getTurnDiff, OrchestrationGetTurnDiffInput),
  tagRequestBody(ORCHESTRATION_WS_METHODS.getFullThreadDiff, OrchestrationGetFullThreadDiffInput),
  tagRequestBody(ORCHESTRATION_WS_METHODS.replayEvents, OrchestrationReplayEventsInput),

  // Testing crawler
  tagRequestBody(WS_METHODS.testingGetStatus, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingGetLocatorLibrary, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingSetDiscoveryExperience, TestingDiscoveryExperienceInput),
  tagRequestBody(WS_METHODS.testingGetCaseIdPolicy, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingSetCaseIdPolicy, TestingCaseIdPolicyInput),
  tagRequestBody(
    WS_METHODS.testingGetTestInventory,
    Schema.Struct({ projectId: Schema.String, projectPath: Schema.String }),
  ),
  tagRequestBody(WS_METHODS.testingStartLocatorDiscovery, TestingLocatorDiscoveryInput),
  tagRequestBody(WS_METHODS.testingNavigateLocatorDiscovery, TestingLocatorDiscoveryNavigateInput),
  tagRequestBody(WS_METHODS.testingCaptureLocatorPage, TestingLocatorDiscoverySessionInput),
  tagRequestBody(WS_METHODS.testingFinishLocatorDiscovery, TestingLocatorDiscoverySessionInput),
  tagRequestBody(WS_METHODS.testingCancelLocatorDiscovery, TestingLocatorDiscoverySessionInput),
  tagRequestBody(WS_METHODS.testingReviewLocatorEntry, TestingLocatorEntryReviewInput),
  tagRequestBody(WS_METHODS.testingUpdateLocatorPage, TestingLocatorPageUpdateInput),
  tagRequestBody(WS_METHODS.testingSetLocatorPageSelection, TestingLocatorPageSelectionInput),
  tagRequestBody(WS_METHODS.testingDeleteLocatorPage, TestingLocatorPageDeleteInput),
  tagRequestBody(WS_METHODS.testingUpdatePageObjectCode, TestingPageObjectCodeUpdateInput),
  tagRequestBody(
    WS_METHODS.testingPreviewLocatorRepositoryWrite,
    TestingLocatorRepositoryPreviewInput,
  ),
  tagRequestBody(WS_METHODS.testingApplyLocatorRepositoryWrite, TestingLocatorRepositoryApplyInput),
  tagRequestBody(WS_METHODS.testingPreviewLocatorSync, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingResolveLocatorSync, TestingLocatorSyncDecisionInput),
  tagRequestBody(WS_METHODS.testingDisconnectLocatorFolder, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingIndexLocatorFolder, TestingLocatorFolderInput),
  tagRequestBody(WS_METHODS.testingVerifyLocators, TestingLocatorVerificationInput),
  tagRequestBody(WS_METHODS.testingImportUserStory, TestingStoryImportInput),
  tagRequestBody(WS_METHODS.testingStartAuthCapture, TestingTargetInput),
  tagRequestBody(WS_METHODS.testingFinishAuthCapture, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingStartExploration, TestingExplorationInput),
  tagRequestBody(WS_METHODS.testingImportWorkbook, TestingWorkbookImportInput),
  tagRequestBody(WS_METHODS.testingListCases, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingCreateCase, TestingCaseCreateInput),
  tagRequestBody(WS_METHODS.testingReviewCase, TestingCaseReviewInput),
  tagRequestBody(WS_METHODS.testingDeleteCase, TestingCaseDeleteInput),
  tagRequestBody(WS_METHODS.testingUpdateCaseGroup, TestingCaseGroupUpdateInput),
  tagRequestBody(WS_METHODS.testingCreateCaseGroup, TestingCaseGroupCreateInput),
  tagRequestBody(WS_METHODS.testingDeleteCaseGroup, TestingCaseGroupDeleteInput),
  tagRequestBody(WS_METHODS.testingGenerateScenarios, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingClearGraph, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingGenerateTests, TestingGenerationInput),
  tagRequestBody(WS_METHODS.testingListGenerationJobs, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingCancelGenerationJob, TestingGenerationJobInput),
  tagRequestBody(WS_METHODS.testingReadArtifact, TestingArtifactReadInput),
  tagRequestBody(WS_METHODS.testingRunTests, TestingExecutionInput),
  tagRequestBody(WS_METHODS.testingCancelExecutionRun, TestingExecutionRunInput),
  tagRequestBody(WS_METHODS.testingListExecutionRuns, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingDecideHealingProposal, TestingHealingDecisionInput),
  tagRequestBody(WS_METHODS.testingCreateSchedule, TestingScheduleInput),
  tagRequestBody(WS_METHODS.testingListSchedules, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingGenerateReport, TestingReportInput),
  tagRequestBody(WS_METHODS.testingGetTraceability, TestingTraceabilityInput),
  tagRequestBody(WS_METHODS.testingDraftBug, TestingBugDraftInput),
  tagRequestBody(WS_METHODS.testingGetGraphExplorer, TestingProjectInput),
  tagRequestBody(WS_METHODS.testingTriageFailure, TestingTriageInput),

  // Workspace companion requests
  tagRequestBody(WS_METHODS.projectsListEntries, ProjectListEntriesInput),
  tagRequestBody(WS_METHODS.assetsCreateUrl, AssetCreateUrlInput),

  // Project Search
  tagRequestBody(WS_METHODS.projectsSearchContents, ProjectSearchContentsInput),
  tagRequestBody(WS_METHODS.projectsSearchEntries, ProjectSearchEntriesInput),
  tagRequestBody(WS_METHODS.projectsReadFile, ProjectReadFileInput),
  tagRequestBody(WS_METHODS.projectsTransferSource, ProjectTransferSourceInput),
  tagRequestBody(WS_METHODS.projectsListIgnoredFiles, ProjectIgnoredFilesInput),
  tagRequestBody(WS_METHODS.projectsTransferReadFile, ProjectTransferReadFileInput),
  tagRequestBody(WS_METHODS.projectsTransferWriteFile, ProjectTransferWriteFileInput),
  tagRequestBody(WS_METHODS.projectsWriteFile, ProjectWriteFileInput),
  tagRequestBody(WS_METHODS.filesystemBrowse, FilesystemBrowseInput),
  tagRequestBody(WS_METHODS.filesystemGetMetadata, FilesystemGetMetadataInput),
  tagRequestBody(WS_METHODS.workspaceListFolders, WorkspaceListFoldersInput),
  tagRequestBody(WS_METHODS.workspaceScanFolders, WorkspaceScanFoldersInput),
  tagRequestBody(WS_METHODS.workspaceCreateTaskFolder, WorkspaceCreateTaskFolderInput),
  tagRequestBody(
    WS_METHODS.workspaceAddTaskFolderRepository,
    WorkspaceAddTaskFolderRepositoryInput,
  ),
  tagRequestBody(WS_METHODS.workspaceTaskFolder, WorkspaceTaskFolderInput),
  tagRequestBody(WS_METHODS.workspaceLayoutCommands, WorkspaceLayoutCommandsInput),
  tagRequestBody(WS_METHODS.workspaceApproveLayoutCommands, WorkspaceApproveLayoutCommandsInput),

  // Shell methods
  tagRequestBody(WS_METHODS.shellOpenInEditor, OpenInEditorInput),

  // Git methods
  tagRequestBody(WS_METHODS.gitPull, GitPullInput),
  tagRequestBody(WS_METHODS.gitFetch, GitFetchInput),
  tagRequestBody(WS_METHODS.gitStatus, GitStatusInput),
  tagRequestBody(WS_METHODS.gitRunStackedAction, GitRunStackedActionInput),
  tagRequestBody(WS_METHODS.gitListBranches, GitListBranchesInput),
  tagRequestBody(WS_METHODS.gitListWorkflowRuns, GitListWorkflowRunsInput),
  tagRequestBody(WS_METHODS.gitCreateWorktree, GitCreateWorktreeInput),
  tagRequestBody(WS_METHODS.gitRemoveWorktree, GitRemoveWorktreeInput),
  tagRequestBody(WS_METHODS.gitCreateBranch, GitCreateBranchInput),
  tagRequestBody(WS_METHODS.gitCreateFork, GitCreateForkInput),
  tagRequestBody(WS_METHODS.gitCheckout, GitCheckoutInput),
  tagRequestBody(WS_METHODS.gitRenameBranch, GitRenameBranchInput),
  tagRequestBody(WS_METHODS.gitDeleteBranch, GitDeleteBranchInput),
  tagRequestBody(WS_METHODS.gitSetBranchUpstream, GitSetBranchUpstreamInput),
  tagRequestBody(WS_METHODS.gitInit, GitInitInput),
  tagRequestBody(WS_METHODS.gitHistory, GitHistoryInput),
  tagRequestBody(WS_METHODS.gitDiff, GitDiffInput),
  tagRequestBody(WS_METHODS.gitStageFiles, GitStageFilesInput),
  tagRequestBody(WS_METHODS.gitUnstageFiles, GitUnstageFilesInput),
  tagRequestBody(WS_METHODS.gitDiscardChanges, GitDiscardChangesInput),
  tagRequestBody(WS_METHODS.gitSaveStash, GitStashSaveInput),
  tagRequestBody(WS_METHODS.gitListStashes, GitStashListInput),
  tagRequestBody(WS_METHODS.gitApplyStash, GitApplyStashInput),
  tagRequestBody(WS_METHODS.gitDropStash, GitDropStashInput),
  tagRequestBody(WS_METHODS.gitResolveConflict, GitResolveConflictInput),
  tagRequestBody(WS_METHODS.gitConflictSnapshot, GitConflictSnapshotInput),
  tagRequestBody(WS_METHODS.gitApplyHunk, GitApplyHunkInput),
  tagRequestBody(WS_METHODS.gitMerge, GitMergeInput),
  tagRequestBody(WS_METHODS.gitRebase, GitRebaseInput),
  tagRequestBody(WS_METHODS.gitContinueOperation, GitContinueOperationInput),
  tagRequestBody(WS_METHODS.gitAbortOperation, GitAbortOperationInput),
  tagRequestBody(WS_METHODS.gitSkipRebase, GitSkipRebaseInput),
  tagRequestBody(WS_METHODS.gitResolvePullRequest, GitPullRequestRefInput),
  tagRequestBody(WS_METHODS.gitListPullRequests, GitListPullRequestsInput),
  tagRequestBody(WS_METHODS.gitMutatePullRequest, GitMutatePullRequestInput),
  tagRequestBody(WS_METHODS.gitCreatePullRequest, GitCreatePullRequestInput),
  tagRequestBody(WS_METHODS.gitPreparePullRequestThread, GitPreparePullRequestThreadInput),
  tagRequestBody(WS_METHODS.gitPush, GitPushInput),
  tagRequestBody(WS_METHODS.gitPerformRepositoryAction, GitRepositoryActionInput),
  tagRequestBody(WS_METHODS.gitPublishRelease, GitPublishReleaseInput),
  tagRequestBody(WS_METHODS.gitTriggerReleaseWorkflow, GitTriggerReleaseWorkflowInput),
  tagRequestBody(WS_METHODS.gitEnvironment, GitEnvironmentInput),
  tagRequestBody(WS_METHODS.gitHubSwitchAccount, GitHubSwitchAccountInput),
  tagRequestBody(WS_METHODS.gitHubLogout, GitHubLogoutInput),
  tagRequestBody(WS_METHODS.gitAmendCommit, GitAmendCommitInput),
  tagRequestBody(WS_METHODS.gitUndoLastCommit, GitUndoLastCommitInput),
  tagRequestBody(WS_METHODS.gitRevertCommit, GitRevertCommitInput),
  tagRequestBody(WS_METHODS.gitCherryPick, GitCherryPickInput),
  tagRequestBody(WS_METHODS.gitCreateTag, GitCreateTagInput),
  tagRequestBody(WS_METHODS.gitListTags, GitListTagsInput),
  tagRequestBody(WS_METHODS.gitWatchedBranchStatuses, GitWatchedBranchStatusesInput),
  tagRequestBody(WS_METHODS.gitGenerateCommitDraft, GitGenerateCommitDraftInput),
  tagRequestBody(WS_METHODS.gitGeneratePullRequestDraft, GitGeneratePullRequestDraftInput),
  tagRequestBody(WS_METHODS.gitGenerateDiffSummary, GitGenerateDiffSummaryInput),
  tagRequestBody(WS_METHODS.gitGenerateReview, GitGenerateReviewInput),
  tagRequestBody(WS_METHODS.gitSubmitFindingFeedback, GitSubmitFindingFeedbackInput),
  tagRequestBody(WS_METHODS.gitGetReviewHistory, GitGetReviewHistoryInput),

  // Terminal methods
  tagRequestBody(WS_METHODS.terminalOpen, TerminalOpenInput),
  tagRequestBody(WS_METHODS.terminalObserve, TerminalObserveInput),
  tagRequestBody(WS_METHODS.terminalList, Schema.Struct({})),
  tagRequestBody(WS_METHODS.terminalWrite, TerminalWriteInput),
  tagRequestBody(WS_METHODS.terminalResize, TerminalResizeInput),
  tagRequestBody(WS_METHODS.terminalClear, TerminalClearInput),
  tagRequestBody(WS_METHODS.terminalRestart, TerminalRestartInput),
  tagRequestBody(WS_METHODS.terminalClose, TerminalCloseInput),

  tagRequestBody(WS_METHODS.previewOpen, PreviewOpenInput),
  tagRequestBody(WS_METHODS.previewNavigate, PreviewNavigateInput),
  tagRequestBody(WS_METHODS.previewReportStatus, PreviewReportStatusInput),
  tagRequestBody(WS_METHODS.previewResize, PreviewResizeInput),
  tagRequestBody(WS_METHODS.previewAdjust, PreviewAdjustInput),
  tagRequestBody(WS_METHODS.previewReportProfiles, PreviewReportProfilesInput),
  tagRequestBody(WS_METHODS.previewStopLocalServer, PreviewStopLocalServerInput),
  tagRequestBody(WS_METHODS.previewRefresh, PreviewRefreshInput),
  tagRequestBody(WS_METHODS.previewClose, PreviewCloseInput),
  tagRequestBody(WS_METHODS.previewList, PreviewListInput),
  tagRequestBody(WS_METHODS.previewAutomationConnect, PreviewAutomationHost),
  tagRequestBody(WS_METHODS.previewAutomationFocusHost, PreviewAutomationHostFocus),
  tagRequestBody(WS_METHODS.previewAutomationRespond, PreviewAutomationResponse),
  tagRequestBody(
    WS_METHODS.previewAutomationAuthorizeDeviceScreenshot,
    PreviewAutomationDeviceScreenshotAuthorization,
  ),
  tagRequestBody(
    WS_METHODS.subscribeDiscoveredLocalServers,
    Schema.Struct({
      configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
    }),
  ),

  // Server meta
  tagRequestBody(WS_METHODS.providerMcpSignInStart, ProviderMcpSignInStartInput),
  tagRequestBody(WS_METHODS.providerMcpSignInComplete, ProviderMcpSignInCompleteInput),
  tagRequestBody(WS_METHODS.serverGetConfig, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverGetProviderRuntimeModeLimits, ProviderRuntimeModeLimitsInput),
  tagRequestBody(
    WS_METHODS.serverRefreshProviders,
    Schema.Struct({
      instanceId: Schema.optional(ProviderInstanceId),
      cwd: Schema.optional(TrimmedNonEmptyString),
    }),
  ),
  tagRequestBody(WS_METHODS.serverRunProviderMaintenance, ServerRunProviderMaintenanceInput),
  tagRequestBody(WS_METHODS.serverUpsertKeybinding, KeybindingRule),
  tagRequestBody(WS_METHODS.serverBatchUpsertKeybindings, ServerBatchUpsertKeybindingsInput),
  tagRequestBody(WS_METHODS.serverBatchRemoveKeybindings, ServerBatchRemoveKeybindingsInput),
  tagRequestBody(WS_METHODS.serverRemoveKeybinding, KeybindingRule),
  tagRequestBody(WS_METHODS.serverGetSettings, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverListTextGeneratorModels, ListTextGeneratorModelsInput),
  tagRequestBody(WS_METHODS.serverCheckOtlpEndpoint, OtlpEndpointCheckInput),
  tagRequestBody(WS_METHODS.serverUpdateSettings, Schema.Struct({ patch: ServerSettingsPatch })),
  tagRequestBody(WS_METHODS.serverDiscoverSourceControl, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverCloneRepository, SourceControlCloneRepositoryInput),
  tagRequestBody(WS_METHODS.serverLookupRepository, SourceControlRepositoryLookupInput),
  tagRequestBody(WS_METHODS.sourceControlStarred, SourceControlStarredInput),
  tagRequestBody(WS_METHODS.sourceControlStar, SourceControlStarredInput),
  tagRequestBody(WS_METHODS.sourceControlSignInStart, SourceControlSignInInput),
  tagRequestBody(WS_METHODS.sourceControlSignInWait, SourceControlSignInFlowInput),
  tagRequestBody(WS_METHODS.sourceControlSignInCancel, SourceControlSignInFlowInput),
  tagRequestBody(WS_METHODS.sourceControlAppAccess, SourceControlStarredInput),
  tagRequestBody(WS_METHODS.serverGetTraceDiagnostics, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverGetProcessDiagnostics, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverGetProcessResourceHistory, ServerProcessResourceHistoryInput),
  tagRequestBody(WS_METHODS.serverGetResourceTelemetry, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverGetResourceTelemetryHistory, ResourceTelemetryHistoryInput),
  tagRequestBody(WS_METHODS.serverRetryResourceTelemetry, Schema.Struct({})),
  tagRequestBody(WS_METHODS.subscribeResourceTelemetry, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverSignalProcess, ServerSignalProcessInput),
  tagRequestBody(WS_METHODS.serverCreateSupportBundle, Schema.Struct({})),
  tagRequestBody(WS_METHODS.serverReportClientActivity, ClientActivityReportInput),
  tagRequestBody(WS_METHODS.serverReportHostPowerState, HostPowerSnapshot),
  tagRequestBody(WS_METHODS.serverGetBackgroundPolicy, Schema.Struct({})),

  // Usage & Limits
  Schema.Struct({
    _tag: Schema.tag(WS_METHODS.providerConsumeResetCredit),
    instanceId: ProviderInstanceId,
  }),
  Schema.Struct({
    _tag: Schema.tag(WS_METHODS.providerConsumeResetCredit),
    sourceId: UsageLimitSourceId,
    accountId: TrimmedNonEmptyString,
    creditId: TrimmedNonEmptyString,
  }),
  tagRequestBody(WS_METHODS.usageReadSummary, UsageSummaryInput),
  tagRequestBody(WS_METHODS.usageListSnapshots, ServerListProviderUsageInput),
  tagRequestBody(WS_METHODS.usageRefreshAll, Schema.Struct({})),

  // Agent sessions
  tagRequestBody(WS_METHODS.agentSessionsScan, Schema.Struct({})),
  tagRequestBody(WS_METHODS.agentSessionsImport, AgentSessionImportInput),
]);

export const WebSocketRequest = Schema.Struct({
  id: TrimmedNonEmptyString,
  body: WebSocketRequestBody,
});
export type WebSocketRequest = typeof WebSocketRequest.Type;

export const WebSocketResponse = Schema.Struct({
  id: TrimmedNonEmptyString,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      message: Schema.String,
      phase: Schema.optional(Schema.NullOr(Schema.String)),
      createdCommitSha: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
export type WebSocketResponse = typeof WebSocketResponse.Type;

export const WsPushSequence = NonNegativeInt;
export type WsPushSequence = typeof WsPushSequence.Type;

export const WsWelcomePayload = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  projectName: TrimmedNonEmptyString,
  bootstrapProjectId: Schema.optional(ProjectId),
  bootstrapThreadId: Schema.optional(ThreadId),
});
export type WsWelcomePayload = typeof WsWelcomePayload.Type;

export interface WsPushPayloadByChannel {
  readonly [WS_CHANNELS.serverWelcome]: WsWelcomePayload;
  readonly [WS_CHANNELS.serverConfigUpdated]: typeof ServerConfigUpdatedPayload.Type;
  readonly [WS_CHANNELS.serverProvidersUpdated]: typeof ServerProviderUpdatedPayload.Type;
  readonly [WS_CHANNELS.gitActionProgress]: typeof GitActionProgressEvent.Type;
  readonly [WS_CHANNELS.reviewCostPreview]: ReviewCostPreviewEvent;
  readonly [WS_CHANNELS.reviewProgress]: ReviewProgressEvent;
  readonly [WS_CHANNELS.terminalEvent]: typeof TerminalEvent.Type;
  readonly [WS_CHANNELS.usageUpdated]: ServerListProviderUsageResult;
  readonly [WS_CHANNELS.previewEvent]: PreviewEvent;
  readonly [WS_CHANNELS.previewAutomationEvent]: PreviewAutomationStreamEvent;
  readonly [WS_CHANNELS.backgroundPolicyUpdated]: typeof BackgroundPolicySnapshot.Type;
  readonly [WS_CHANNELS.discoveredLocalServers]: DiscoveredLocalServerList;
  readonly [WS_CHANNELS.resourceTelemetryUpdated]: ResourceTelemetrySnapshot;
  readonly [ORCHESTRATION_WS_CHANNELS.domainEvent]: OrchestrationEvent;
}

export type WsPushChannel = keyof WsPushPayloadByChannel;
export type WsPushData<C extends WsPushChannel> = WsPushPayloadByChannel[C];

const makeWsPushSchema = <const Channel extends string, Payload extends Schema.Schema<any>>(
  channel: Channel,
  payload: Payload,
) =>
  Schema.Struct({
    type: Schema.Literal("push"),
    sequence: WsPushSequence,
    channel: Schema.Literal(channel),
    data: payload,
  });

export const WsPushServerWelcome = makeWsPushSchema(WS_CHANNELS.serverWelcome, WsWelcomePayload);
export const WsPushServerConfigUpdated = makeWsPushSchema(
  WS_CHANNELS.serverConfigUpdated,
  ServerConfigUpdatedPayload,
);
export const WsPushServerProvidersUpdated = makeWsPushSchema(
  WS_CHANNELS.serverProvidersUpdated,
  ServerProviderUpdatedPayload,
);
export const WsPushGitActionProgress = makeWsPushSchema(
  WS_CHANNELS.gitActionProgress,
  GitActionProgressEvent,
);
export const WsPushReviewCostPreview = makeWsPushSchema(
  WS_CHANNELS.reviewCostPreview,
  ReviewCostPreviewEvent,
);
export const WsPushReviewProgress = makeWsPushSchema(
  WS_CHANNELS.reviewProgress,
  ReviewProgressEvent,
);
export const WsPushTerminalEvent = makeWsPushSchema(WS_CHANNELS.terminalEvent, TerminalEvent);
export const WsPushUsageUpdated = makeWsPushSchema(
  WS_CHANNELS.usageUpdated,
  ServerListProviderUsageResult,
);
export const WsPushPreviewEvent = makeWsPushSchema(WS_CHANNELS.previewEvent, PreviewEvent);
export const WsPushPreviewAutomationEvent = makeWsPushSchema(
  WS_CHANNELS.previewAutomationEvent,
  PreviewAutomationStreamEvent,
);
export const WsPushBackgroundPolicyUpdated = makeWsPushSchema(
  WS_CHANNELS.backgroundPolicyUpdated,
  BackgroundPolicySnapshot,
);
export const WsPushDiscoveredLocalServers = makeWsPushSchema(
  WS_CHANNELS.discoveredLocalServers,
  DiscoveredLocalServerList,
);
export const WsPushResourceTelemetryUpdated = makeWsPushSchema(
  WS_CHANNELS.resourceTelemetryUpdated,
  ResourceTelemetrySnapshot,
);
export const WsPushOrchestrationDomainEvent = makeWsPushSchema(
  ORCHESTRATION_WS_CHANNELS.domainEvent,
  OrchestrationEvent,
);

export const WsPushChannelSchema = Schema.Literals([
  WS_CHANNELS.gitActionProgress,
  WS_CHANNELS.reviewCostPreview,
  WS_CHANNELS.reviewProgress,
  WS_CHANNELS.serverWelcome,
  WS_CHANNELS.serverConfigUpdated,
  WS_CHANNELS.serverProvidersUpdated,
  WS_CHANNELS.terminalEvent,
  WS_CHANNELS.usageUpdated,
  WS_CHANNELS.previewEvent,
  WS_CHANNELS.previewAutomationEvent,
  WS_CHANNELS.backgroundPolicyUpdated,
  WS_CHANNELS.discoveredLocalServers,
  WS_CHANNELS.resourceTelemetryUpdated,
  ORCHESTRATION_WS_CHANNELS.domainEvent,
]);
export type WsPushChannelSchema = typeof WsPushChannelSchema.Type;

export const WsPush = Schema.Union([
  WsPushServerWelcome,
  WsPushServerConfigUpdated,
  WsPushServerProvidersUpdated,
  WsPushGitActionProgress,
  WsPushReviewCostPreview,
  WsPushReviewProgress,
  WsPushTerminalEvent,
  WsPushUsageUpdated,
  WsPushPreviewEvent,
  WsPushPreviewAutomationEvent,
  WsPushBackgroundPolicyUpdated,
  WsPushDiscoveredLocalServers,
  WsPushResourceTelemetryUpdated,
  WsPushOrchestrationDomainEvent,
]);
export type WsPush = typeof WsPush.Type;

export type WsPushMessage<C extends WsPushChannel> = Extract<WsPush, { channel: C }>;

export const WsPushEnvelopeBase = Schema.Struct({
  type: Schema.Literal("push"),
  sequence: WsPushSequence,
  channel: WsPushChannelSchema,
  data: Schema.Unknown,
});
export type WsPushEnvelopeBase = typeof WsPushEnvelopeBase.Type;

// ── Union of all server → client messages ─────────────────────────────

export const WsResponse = Schema.Union([WebSocketResponse, WsPush]);
export type WsResponse = typeof WsResponse.Type;
