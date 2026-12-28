import { voiceInputBlocksSubmission } from "@tabs/client-runtime/voice-input";
import { parseCodexGoalCommand } from "@tabs/shared/codexGoalCommand";
import {
  appendCodexArtifactTemplateUsePrompt,
  type CodexArtifactTemplate,
} from "@tabs/client-runtime/codex-artifact-templates";
import {
  resolveThreadHandoffSnapshot,
  resolveScopedThreadHandoffSnapshot,
  resolveThreadLinkOriginSnapshot,
} from "../state/threadHandoff";
import { compareSemverVersions } from "@tabs/shared/semver";
import {
  collectProviderUsageLimits,
  hasProviderUsageLimits,
  isUsageLimitsCommand,
  resolveUsageFallback,
  USAGE_LIMITS_COMMAND,
} from "@tabs/shared/usageLimits";
import type { UsageLimitsReport } from "@tabs/contracts";
import { deriveDisplayedUserMessageState } from "@tabs/shared/userPromptText";
import {
  appendWorkspaceAgentGuidance,
  WORKSPACE_AGENT_ACTIONS,
  workspaceAgentAction,
} from "@tabs/shared/workspaceAgentAction";
import { CheckpointRewindDialog } from "./chat/CheckpointRewindDialog";
import { IssueTaskContext } from "./chat/IssueTaskContext";
import { readIssueIntakePrompt } from "./chat/issueIntake";
import {
  beginCheckpointRewind,
  canRestoreCheckpointFiles,
  checkpointRewindTargets,
  finishCheckpointRewind,
  loadRewindAttachments,
  useCheckpointRewindPending,
  waitForCheckpointRewind,
} from "./chat/checkpointRewind";
import {
  WORKTREE_LAYOUT_CANCELLED,
  useWorktreeLayoutApproval,
} from "./chat/WorktreeLayoutApproval";
import { ComposerUsageReport } from "./chat/ComposerUsageReport";
import { usePromptSuggestion } from "./chat/usePromptSuggestion";
import { Kbd } from "./ui/kbd";
import { visibleChatTimeline } from "./chat/visibleChatTimeline";
import { withoutActiveLimitError, withoutDisabledMcpSignIns } from "../state/turnItemActivities";
import { WorkspaceAgents, type WorkspaceAgentContext } from "./chat/WorkspaceAgents";
import { NativeChildWorkDialog } from "./chat/NativeChildWorkDialog";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import { MotionEnter } from "./ui/motion-enter";
import { ensureDraftThreadExists, type DraftThreadCreation } from "../stores/ensureDraftThread";
import { AgentCliSurface } from "./chat/AgentCliSurface";
import {
  resolveThreadSurface,
  threadSurfaceKey,
  useThreadSurfaceStore,
  type ThreadSurface,
} from "../stores/threadSurfaceStore";
import { useAgentCliStore } from "../stores/agentCliStore";
import { useAgentCliActivityStore } from "../stores/agentCliActivity";
import {
  AGENT_THREAD_DRAG_MIME,
  isAgentThreadDragEvent,
  parseAgentThreadDrag,
} from "./agents/agentDragPayload";
import { composerThreadReference } from "../lib/composerThreadReference";
import { onApiServerProvidersUpdated } from "../wsNativeApi";
import {
  ADD_WORKSPACE_FILE_EVENT,
  WORKSPACE_FILE_MIME,
  parseWorkspaceFileContext,
  workspaceFileMention,
  type WorkspaceFileContext,
} from "~/lib/workspaceFileContext";
import { BROWSER_SELECTION_DRAG_MIME } from "@tabs/shared/preview";
import { browserQuickActionPage } from "@tabs/shared/browserQuickAction";
import {
  BROWSER_SELECTION_DROP_EVENT,
  type BrowserSelectionDrop,
} from "~/lib/browserSelectionDrag";
import {
  type ApprovalRequestId,
  RuntimeRequestId,
  type ClaudeCodeEffort,
  type CommandId,
  type KeybindingCommand,
  type MessageId,
  type ModelSelection,
  type ProjectScript,
  type ProjectId,
  type ModelSlug,
  type ProviderKind,
  type ProviderDriverKind,
  type ProjectEntry,
  type ProviderApprovalDecision,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type EditorId,
  EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ServerProvider,
  type ThreadId,
  type TurnId,
  RunId,
  OrchestrationThreadActivity,
  ProviderInteractionMode,
  ChatAttachmentId,
  RuntimeMode,
  DEFAULT_MODEL,
  type ServerProviderModel,
  ProviderInstanceId,
  type ServerProviderSlashCommand,
  type ProviderOptionSelection,
  type ServerProviderSkill,
  type AssistantCitation,
  type DeviceAccessRequestRef,
  type DeviceComparisonViewRef,
  type BrowserQuickAction,
  type BrowserQuickActionRequestRef,
  type BrowserQuickActionFileResultRef,
  type BrowserWorkflowResultRef,
  type FigmaCanvasResultRef,
  type OrchestrationV2ThreadProjection,
  isProviderNativeSubagentThread,
} from "@tabs/contracts";
import {
  formatProviderSkillDisplayName,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@tabs/client-runtime/providerSkills";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./chat/composerSlashCommandSearch";
import { ThreadGoalStatus } from "./chat/ThreadGoalStatus";
import { ThreadBackgroundWork } from "./chat/ThreadBackgroundWork";
import {
  readFreshSessionArmed,
  setFreshSessionArmed,
  useFreshSessionArmed,
} from "./chat/freshSessionArms";
import { searchProviderSkills } from "../providerSkillSearch";
import {
  applyClaudePromptEffortPrefix,
  isClaudeUltrathinkPrompt,
  normalizeModelSlug,
  modelSelectionsEqual,
  getProviderOptionDescriptors,
  splitClaudeUltrathinkPrefix,
} from "@tabs/shared/model";
import { resolveThreadCurrentPullRequest } from "@tabs/shared/threadPullRequests";
import { currentPullRequestNumber } from "~/lib/pullRequestNumber";
import { ThreadActivityStatus } from "./chat/ThreadActivityStatus";
import { McpSignInNotices } from "./chat/McpSignInNotices";
import { useWindowTitle, windowTitleFor, type WindowTitleStatus } from "~/lib/windowTitle";
import { showCustomConfirm } from "~/lib/customConfirm";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import {
  openComposerControl,
  openComposerHostPicker,
  openComposerModelPicker,
} from "~/lib/composerControls";
import {
  COMPOSER_CYCLE_HOST_EVENT,
  connectedComposerMachines,
} from "./BranchToolbarEnvironmentSelector";
import { requestQueueShortcut } from "~/lib/queueShortcuts";
import { previousWorktreeChoice } from "~/lib/previousWorktree";
import { captureDesktopToComposer } from "~/lib/desktopCapture";
import { openDeviceComparisonRequest, openDeviceComparisonResult } from "~/device/comparisonResult";
import { openSavedBrowserWorkflowResult } from "~/lib/browserWorkflowResult";
import { openSavedFigmaCanvasResult } from "~/lib/figmaCanvasResult";
import { revealSavedBrowserResult } from "~/lib/savedBrowserResult";
import { RunBrowserQuickActionDialog } from "./browser/RunBrowserQuickActionDialog";
import { useWorkspaceShellStore } from "../workspaceShellStore";
import { stepEffort } from "~/lib/effortStep";
import { ChatFindBar, type ChatFindHistory } from "./ChatFindBar";
import { useAtomValue } from "@effect/atom-react";
import { useShallow } from "zustand/react/shallow";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { projectUiStateKey, useProjectAgentsState } from "~/state/scopedStateStore";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useNavigate, useSearch, useLocation } from "@tanstack/react-router";
import {
  gitBranchesQueryOptions,
  gitCreateWorktreeMutationOptions,
  invalidateGitQueries,
} from "~/lib/gitReactQuery";
import {
  projectSearchEntriesQueryOptions,
  projectWorkspaceFoldersQueryOptions,
} from "~/lib/projectReactQuery";
import { serverConfigQueryOptions, serverQueryKeys } from "~/lib/serverReactQuery";
import { isElectron } from "../env";
import { parseDiffRouteSearch, stripDiffSearchParams } from "../diffRouteSearch";
import {
  type ComposerTrigger,
  collapseExpandedComposerCursor,
  detectComposerTrigger as detectBaseComposerTrigger,
  expandCollapsedComposerCursor,
  isOvermindComposerPrompt,
  overmindSendText,
  parseOvermindSlashCommand,
  parseStandaloneComposerSlashCommand,
  replaceTextRange,
} from "../composer-logic";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  derivePhase,
  deriveActiveWorkStartedAt,
  deriveActivePlanState,
  deriveActiveTaskNodes,
  deriveTaskGroups,
  deriveLatestTaskDescription,
  findSidebarProposedPlan,
  findLatestProposedPlan,
  deriveTimelineEntries,
  deriveWorkLogEntries,
  hasActionableProposedPlan,
  hasToolActivityForTurn,
  isLatestTurnSettled,
  formatElapsed,
  type ProviderPickerKind,
} from "../session-logic";
import { isScrollContainerNearBottom } from "../chat-scroll";
import {
  buildPendingUserInputAnswers,
  carryDisplacedCustomAnswerIntoPrompt,
  derivePendingUserInputProgress,
  setPendingUserInputCustomAnswer,
  withdrawDisplacedCustomAnswerFromPrompt,
  type PendingUserInputDraftAnswer,
} from "../pendingUserInput";
import {
  addQuestionAttachments,
  emptyQuestionAttachmentDraft,
  filesForQuestion,
  loadQuestionAttachments,
  reconcileQuestionAttachments,
  replaceQuestionAttachment,
  retainRecoveredQuestionAttachments,
  trackQuestionScreenshotTarget,
  updateQuestionAttachments,
  uploadQuestionAttachments,
  useQuestionAttachmentDrafts,
  type QuestionAttachmentDraft,
} from "./chat/questionAttachmentDrafts";
import {
  markThreadVisitedInAtoms,
  setThreadBranchInAtoms,
  setThreadErrorInAtoms,
  syncServerReadModelToAtoms,
} from "../state/readModel";
import {
  buildPlanImplementationThreadTitle,
  buildPlanImplementationPrompt,
  proposedPlanTitle,
  resolvePlanFollowUpSubmission,
} from "../proposedPlan";
import { truncateTitle } from "../truncateTitle";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type ChatMessage,
  type TerminalSplitDirection,
  type TurnDiffSummary,
} from "../types";
import { basenameOfPath } from "../vscode-icons";
import { useTheme } from "../hooks/useTheme";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { useConfirm } from "~/hooks/useConfirm";
import { WorkspaceProjectScripts } from "./chat/WorkspaceProjectScripts";
import { ComposerDictationButton } from "./chat/ComposerDictationButton";
import {
  cancelComposerDictation,
  finishComposerDictationForSend,
  useComposerDictationSession,
  type DictationCommitOptions,
} from "../speech/composerDictationSession";
import { resolveEffectiveReducedMotion } from "../panelAnimations";
import { isCommandPaletteOpen } from "../commandPaletteContext";
import type { Project } from "../types";
import { workspaceShellActions } from "../state/workspaceShell";
import BranchToolbar from "./BranchToolbar";
import { isEditableTarget } from "../lib/editContextMenu";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../keybindings";
import PlanSidebar from "./PlanSidebar";
import { RetainedThreadTerminalDrawer } from "./chat/RetainedThreadTerminalDrawer";
import {
  ArchiveIcon,
  BookmarkIcon,
  BookmarkPlusIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  FileTextIcon,
  ImageIcon,
  ListOrderedIcon,
  ListTodoIcon,
  LockIcon,
  LockOpenIcon,
  MousePointer2Icon,
  PaperclipIcon,
  PenIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useMessageQueueStore,
  getThreadQueuedMessages,
  migrateLocalQueueToServer,
  type QueuedMessage,
} from "../stores/messageQueueStore";
import { useRightPanelStore, type RightPanelTab } from "../stores/rightPanelStore";
import { Button } from "./ui/button";
import { Separator } from "./ui/separator";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { RuntimeModePicker } from "./chat/RuntimeModePicker";
import { useT } from "~/i18n/I18nProvider";
import { draftSupportedRuntimeModes, planRestriction } from "./chat/runtimeModeConfig";
import { runtimeModeTarget } from "@tabs/client-runtime/state/runtime-mode-limits";
import { useProviderRuntimeModeLimits } from "../state/runtimeModeLimits";
import { ComposerLayout } from "./chat/composer/ComposerLayout";
import { NativeWindowAccess } from "./chat/NativeWindowAccess";
import { COMPUTER_USE_SETTING } from "./settings/settingsSearch";
import { goToSetting } from "~/lib/settingsLayerStore";
import { NATIVE_WINDOW_DRAG_MIME, takeNativeWindowDrop } from "~/lib/nativeWindowHandoff";
import {
  addSurfaceFileToDraft,
  canAttachNativeWindow,
  isNativeWindowAttachment,
  SURFACE_ATTACHMENT_TYPE,
  terminalSurfaceAttachmentFile,
  prepareDroppedSurfaceAttachment,
} from "~/lib/threadSurfaceAttachment";
import { WorktreeRepositoriesControl } from "./chat/composer/WorktreeRepositoriesControl";
import { resolveWorktreeRepositories } from "./chat/composer/worktreeRepositories";
import { SettingsNavIcon } from "./settings/SettingsNavIcon";
import { SchedulePicker } from "./ui/SchedulePicker";
import { Dialog, DialogTrigger, DialogPopup, DialogTitle } from "./ui/dialog";
import { cn, randomUUID } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { toastManager } from "./ui/toast";
import { useChatRunStop } from "./chat/useChatRunStop";
import { parseSideChatCommand, serializeComposerFileLink } from "@tabs/shared/composerTrigger";
import { ownsFocusedShortcut } from "~/lib/sideChatPane";
import { registerSideChatSettings, sideChatScope, startSideChat } from "./chat/useSideChat";
import { isSettled } from "../state/threadLifecycle";
import { useServerConfig } from "../state/settings";
import { capRuntimeMode, runtimeModeExceeds } from "@tabs/shared/serverSettings";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  projectScriptIdFromCommand,
  setupProjectScript,
} from "~/projectScripts";
import { SidebarTrigger } from "./ui/sidebar";
import { newCommandId, newMessageId, newThreadId } from "~/lib/utils";
import {
  connectedEnvironmentApi,
  environmentApi,
  environmentKind,
  isPrimaryEnvironment,
  remoteEnvironmentConfigsAtom,
  useEnvironmentKind,
} from "~/connection/environmentApiRegistry";
import {
  justSwitchedMachine,
  markMachineSwitch,
  pickBalancedComposerMachine,
} from "~/lib/loadBalancing";
import {
  sendT3WorkerMessage,
  T3_ACTIVE_RUN_MESSAGE,
  T3_UNBORN_CHECKOUT_CONFIRMATION,
} from "~/lib/t3WorkerThread";
import {
  getProviderModelCapabilities,
  getProviderModels,
  getProviderSnapshot,
  resolveSelectableProvider,
} from "../providerModels";
import { useSettings, useUpdateSettings } from "../hooks/useSettings";
import {
  getAppModelOptions,
  modelSettingsForEnvironment,
  makeAppModelSelection,
  resolveAppModelSelection,
} from "../modelSelection";
import { isTerminalFocused } from "../lib/terminalFocus";
import {
  type ComposerImageAttachment,
  type ComposerFileAttachment,
  type DraftThreadEnvMode,
  type PersistedComposerImageAttachment,
  hydrateImagesFromPersisted,
  useComposerDraftStore,
  useEffectiveComposerModelState,
} from "../composerDraftStore";
import {
  composerDraftActions,
  createScopedComposerDraftActions,
  composerDraftsAtom,
  readComposerDraft,
  scopedComposerThreadId,
  useComposerDraftSelection,
  useDraftThread,
} from "../state/composerDrafts";
import {
  partitionStashAttachments,
  promptStashSnippet,
  stashEntryImageBudgetChars,
  usePromptStashStore,
} from "../promptStashStore";
import {
  encodeImageForStash,
  shrinkToBudget,
  stashImageBudgetChars,
} from "../lib/stashImageShrink";
import { appAtomRegistry } from "../state/atomRegistry";
import {
  appendTerminalContextsToPrompt,
  formatTerminalContextLabel,
  insertInlineTerminalContextPlaceholder,
  removeInlineTerminalContextPlaceholder,
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../lib/terminalContext";
import {
  deriveLatestContextWindowSnapshot,
  deriveProjectionContextWindowSnapshot,
  type ContextWindowSnapshot,
} from "../lib/contextWindow";
import { shouldUseCompactComposerFooter } from "./composerFooterLayout";
import { terminalActions, useThreadTerminalState } from "../state/terminal";
import { projectsAtom, threadsAtom, waitForThread } from "../state/threads";
import { applyThreadProjectionToAtoms, readModelStateAtom } from "~/state/readModel";
import { applyThreadProjection } from "~/state/readModelTransitions";
import { subscribeThreadProjection } from "../connection/threadProjectionSubscriptions";
import { type ComposerPromptEditorHandle } from "./ComposerPromptEditor";
import { ThreadComposerEditor } from "./chat/ThreadComposerEditor";
import { ComposerPromptLengthValidation } from "./chat/ComposerPromptLengthValidation";
import { isRelayMessage, parseRelayCommand } from "@tabs/shared/relayCommand";
import { outgoingRelayText, runRelayQuickIntent } from "~/relay/relayCommands";
import { presentRelayRun } from "~/relay/relayFeedback";
import { RelayComposerHint } from "~/relay/RelayComposerHint";
import { getComposerPromptLengthValidationMessage } from "./chat/composerSubmission";
import {
  ADD_REVIEW_COMMENT_TO_ANSWER_EVENT,
  appendReviewCommentsToPrompt,
  inlineReviewComment,
  projectInlineReviewComments,
  type AddReviewCommentToAnswerDetail,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { ComposerPendingReviewComments } from "./chat/ComposerPendingReviewComments";
import {
  appendPreviewAnnotationPrompt,
  PREVIEW_ANNOTATION_PICKED_EVENT,
  previewAnnotationScreenshotFile,
  type PreviewAnnotationPickedDetail,
} from "../lib/previewAnnotation";
import { PullRequestThreadDialog } from "./PullRequestThreadDialog";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { useIncrementalTimelineEntries } from "./chat/useIncrementalTimelineEntries";
import { CHAT_TIMELINE_ANCHOR_OFFSET } from "./chat/timelineScrollAnchoring";
import {
  createStreamingAssistantText,
  streamingAssistantTextChange,
} from "./chat/streamingAssistantText";
import { browserWorkflowResultSupersedes } from "./chat/MessagesTimeline.logic";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { assistantCitationFromLocation } from "~/lib/assistantCitationNavigation";
import { type AssistantCitationRequest } from "./chat/AssistantCitationSource";
import { formatAssistantCitationForComposer } from "~/composer-logic";
import { ChatHeader } from "./chat/ChatHeader";
import { ContextWindowMeter } from "./chat/ContextWindowMeter";
import {
  isCompactCommandMessage,
  providerSupportsManualCompaction,
  autoCompactSettingForFraction,
} from "./chat/ContextWindowMeter.logic";
import { buildExpandedImagePreview, ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import { confirmProviderBilling } from "./chat/providerBilling";
import {
  launchModelBatch,
  sameModelTarget,
  toggleModelTarget,
} from "@tabs/client-runtime/state/multiple-model-send";
import {
  readMultipleModelDraft,
  sameDraftContent,
  offerModelDraftRestore,
  restoreModelDraft,
  useModelDraftRestore,
  dismissModelDraftRestore,
  setMultipleModelDraft,
  useMultipleModelDraft,
} from "./chat/multipleModelDraft";
import { MultipleModelStrip, modelTargetName } from "./chat/MultipleModelStrip";
import { AVAILABLE_PROVIDER_OPTIONS } from "./chat/ProviderModelPicker";
import { canSetUpProvider } from "./settings/providerSetupConnection";
import { CompactModelPicker } from "./chat/CompactModelPicker";
import { ModeAccessPicker } from "./chat/ModeAccessPicker";
import { FusedModelPicker } from "./chat/FusedModelPicker";
import { ComposerCommandItem, ComposerCommandMenu } from "./chat/ComposerCommandMenu";
import {
  buildComposerModelChipLabels,
  deriveMentionableModelOptions,
  formatComposerModelMention,
  rankComposerModelMentions,
} from "./chat/composerModelMentions";
import { composerPullRequestLink, useComposerPullRequests } from "./chat/useComposerPullRequests";
import { OvermindComposerChip } from "./chat/OvermindComposerChip";
import { ReadAloudBar } from "./chat/ReadAloudControls";
import { UltrathinkComposerBanner } from "./chat/UltrathinkComposerBanner";
import { ComposerPendingApprovalActions } from "./chat/ComposerPendingApprovalActions";
import { ComposerPendingApprovalPanel } from "./chat/ComposerPendingApprovalPanel";
import { ComposerPendingUserInputPanel } from "./chat/ComposerPendingUserInputPanel";
import { QuestionAttachmentItem } from "./chat/QuestionAttachmentItem";
import { ComposerPlanFollowUpBanner } from "./chat/ComposerPlanFollowUpBanner";
import { HandoffRequestCard } from "./chat/HandoffRequestCard";
import { GuestShareControls } from "./guest/GuestShareControls";
import {
  ThreadHandoffBanner,
  ThreadHandoffFollower,
  threadHandoffSendBlockReason,
} from "./chat/ThreadHandoffBanner";
import type { ThreadHandoffLiveSnapshot } from "@tabs/contracts";
import { connectedEnvironmentIds } from "~/connection/environmentApiRegistry";
import { openLinkedThread } from "~/connection/peerLinks";
import { TaskListPanel } from "./chat/TaskListPanel";
import { getComposerProviderState } from "./chat/composerProviderRegistry";
import { TraitsMenuContent, TraitsPicker } from "./chat/TraitsPicker";

function renderProviderTraitsMenuContent(input: {
  provider: ProviderKind;
  threadId: ThreadId;
  model: ModelSlug;
  models: ReadonlyArray<ServerProviderModel>;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  prompt: string;
  onPromptChange: (prompt: string) => void;
}): ReactNode {
  return (
    <TraitsMenuContent
      provider={input.provider}
      models={input.models}
      threadId={input.threadId}
      model={input.model}
      modelOptions={input.modelOptions}
      prompt={input.prompt}
      onPromptChange={input.onPromptChange}
    />
  );
}

function renderProviderTraitsPicker(input: {
  provider: ProviderKind;
  threadId: ThreadId;
  model: ModelSlug;
  models: ReadonlyArray<ServerProviderModel>;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  prompt: string;
  onPromptChange: (prompt: string) => void;
}): ReactNode {
  return (
    <TraitsPicker
      provider={input.provider}
      models={input.models}
      threadId={input.threadId}
      model={input.model}
      modelOptions={input.modelOptions}
      prompt={input.prompt}
      onPromptChange={input.onPromptChange}
    />
  );
}
import {
  getProviderStatusBannerKey,
  ProviderStatusBanner,
  shouldShowProviderStatusBanner,
} from "./chat/ProviderStatusBanner";
import { ThreadErrorBanner } from "./chat/ThreadErrorBanner";
import {
  availableForContinuation,
  UsageLimitRecoveryBanner,
} from "./chat/UsageLimitRecoveryBanner";
import {
  buildExpiredTerminalContextToastCopy,
  buildLocalDraftThread,
  buildTemporaryWorktreeBranchName,
  cloneComposerImageForRetry,
  collectUserMessageBlobPreviewUrls,
  composerRequiresModifier,
  deriveComposerSendState,
  isPaintOnlyThreadTimeline,
  LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
  LastInvokedScriptByProjectSchema,
  peekHeldThreadTimeline,
  peekRememberedThreadScrollTop,
  peekTimelineReadingPosition,
  peekRememberedThreadTimeline,
  PullRequestDialogState,
  readFileAsDataUrl,
  rememberReadyThreadTimeline,
  rememberThreadScrollTop,
  resolveBaseComposerPlaceholder,
  resolveThreadSwitchTimeline,
  revokeBlobPreviewUrl,
  revokeUserMessagePreviewUrls,
  SendPhase,
  shouldPauseAutoScrollOnUserScrollIntent,
  shouldUseCenteredEmptyComposer,
  timelineHasEphemeralPreviewUrls,
} from "./ChatView.logic";
import { scopedThreadKey, scopeThreadRef } from "@tabs/client-runtime/environment";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  claimsMachineMention,
  resolveMentionAtSend,
} from "./remoteMachines/agents/mentionRegistry";

const ComposerAddProviderDialog = lazy(() =>
  import("./chat/ComposerAddProviderDialog").then(({ ComposerAddProviderDialog }) => ({
    default: ComposerAddProviderDialog,
  })),
);

const noop = () => {};

function atWorkspaceActionStart(text: string, start: number): boolean {
  return splitClaudeUltrathinkPrefix(text.slice(0, start)).body.trim() === "";
}

function workspaceActionItems(prefix: "@" | "/", query: string) {
  const search = query.trim().toLowerCase();
  return WORKSPACE_AGENT_ACTIONS.flatMap(({ name, description }) => {
    const alias = name === "devices" && search && "simulators".startsWith(search);
    const label = `${prefix}${alias ? "simulators" : name}`;
    if (prefix === "@" && !label.slice(1).startsWith(search)) return [];
    return [
      {
        id: `workspace-action:${label}`,
        type: "workspace-action",
        name,
        label,
        description,
      } satisfies ComposerCommandItem,
    ];
  });
}

function detectComposerTrigger(text: string, cursor: number) {
  const trigger = detectBaseComposerTrigger(text, cursor);
  if (trigger?.kind !== "path" || !trigger.query || !claimsMachineMention(trigger.query)) {
    return trigger;
  }
  return atWorkspaceActionStart(text, trigger.rangeStart) &&
    workspaceActionItems("@", trigger.query).length > 0
    ? trigger
    : null;
}

function workspaceActionPrompt(text: string, projectId: ProjectId | "", providerDriver?: string) {
  const presetLabels =
    projectId && workspaceAgentAction(text) === "dock"
      ? (
          useWorkspaceShellStore.getState().projectSettingsByProjectId[projectId]?.serverPresets ??
          []
        ).map((preset) => preset.label)
      : undefined;
  return appendWorkspaceAgentGuidance(text, presetLabels, providerDriver);
}

const ATTACHMENT_PREVIEW_HANDOFF_TTL_MS = 5000;
const ANSWER_BEFORE_ATTACHING = "Attach files after answering plan questions.";
const IMAGE_SIZE_LIMIT_LABEL = `${Math.round(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / (1024 * 1024))}MB`;
const FILE_SIZE_LIMIT_LABEL = `${Math.round(PROVIDER_SEND_TURN_MAX_FILE_BYTES / (1024 * 1024))}MB`;
const IMAGE_ONLY_BOOTSTRAP_PROMPT =
  "[User attached one or more images without additional text. Respond using the conversation context and the attached image(s).]";
const EMPTY_ACTIVITIES: OrchestrationThreadActivity[] = [];
const EMPTY_AVAILABLE_EDITORS: EditorId[] = [];
const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];
const EMPTY_PROJECT_ENTRIES: ProjectEntry[] = [];
const EMPTY_PROVIDERS: ServerProvider[] = [];
const EMPTY_PROVIDER_SKILLS: ServerProviderSkill[] = [];
const EMPTY_PROVIDER_SLASH_COMMANDS: ServerProviderSlashCommand[] = [];
const EMPTY_PENDING_USER_INPUT_ANSWERS: Record<string, PendingUserInputDraftAnswer> = {};
const EMPTY_MAP = new Map();

function formatOutgoingPrompt(params: {
  provider: ProviderKind;
  model: string | null;
  models: ReadonlyArray<ServerProvider["models"][number]>;
  effort: string | null;
  text: string;
}): string {
  if (parseCodexGoalCommand(params.text) !== null) return params.text;
  const caps = getProviderModelCapabilities(params.models, params.model, params.provider);
  if (params.effort && caps.promptInjectedEffortLevels?.includes(params.effort)) {
    return applyClaudePromptEffortPrefix(params.text, params.effort as ClaudeCodeEffort | null);
  }
  return params.text;
}
function readTurnAttachments(
  images: readonly ComposerImageAttachment[],
  files: readonly ComposerFileAttachment[],
) {
  return Promise.all([
    ...images.map(async (image) => ({
      type: "image" as const,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      dataUrl: await readFileAsDataUrl(image.file),
    })),
    ...files.map(async (file) => ({
      type: "file" as const,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      dataUrl: await readFileAsDataUrl(file.file),
    })),
  ]);
}
const COMPOSER_PATH_QUERY_DEBOUNCE_MS = 120;
const SCRIPT_TERMINAL_COLS = 120;
const SCRIPT_TERMINAL_ROWS = 30;

const extendReplacementRangeForTrailingSpace = (
  text: string,
  rangeEnd: number,
  replacement: string,
): number => {
  if (!replacement.endsWith(" ")) {
    return rangeEnd;
  }
  return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
};

const syncTerminalContextsByIds = (
  contexts: ReadonlyArray<TerminalContextDraft>,
  ids: ReadonlyArray<string>,
): TerminalContextDraft[] => {
  const contextsById = new Map(contexts.map((context) => [context.id, context]));
  return ids.flatMap((id) => {
    const context = contextsById.get(id);
    return context ? [context] : [];
  });
};

const terminalContextIdListsEqual = (
  contexts: ReadonlyArray<TerminalContextDraft>,
  ids: ReadonlyArray<string>,
): boolean =>
  contexts.length === ids.length && contexts.every((context, index) => context.id === ids[index]);

interface ChatViewProps {
  environmentId?: EnvironmentId;
  threadId: ThreadId;
  /**
   * Compact embed mode (the Code-tab AI side chat): hides the top toolbar
   * (project/branch picker, GitHub, terminal, diff) — that chrome belongs to the
   * full Agents tab. The conversation + composer stay.
   */
  compact?: boolean;
  hostedSideThread?: boolean;
  /**
   * Compact-mode thread router. When the embed needs to switch the rendered
   * thread (e.g. a draft was promoted to a new thread id), it calls this instead
   * of navigating the app to the `/$threadId` route. This keeps the side chat in
   * the Code tab and decoupled from the Agents tab — so it keeps working even
   * when the Agents tool is toggled off in settings (its route would be hidden).
   * Ignored unless `compact` is set; the full Agents tab navigates as normal.
   */
  onRequestThread?: (threadId: ThreadId) => void;
  isActivePane?: boolean | undefined;
  onActivatePane?: (() => void) | undefined;
  onToggleDiff?: (() => void) | undefined;
  diffOpen?: boolean | undefined;
  routedRightPanelOpen?: boolean | undefined;
  onToggleRightPanel?: (() => void) | undefined;
  hideCompanionToggle?: boolean | undefined;
  isSplitActive?: boolean | undefined;
  isMaximized?: boolean | undefined;
  onToggleMaximize?: (() => void) | undefined;
  onClosePane?: (() => void) | undefined;
}

export default function ChatView({
  environmentId,
  threadId,
  compact = false,
  hostedSideThread = false,
  onRequestThread,
  isActivePane = true,
  onActivatePane,
  onToggleDiff: propOnToggleDiff,
  diffOpen: propDiffOpen,
  routedRightPanelOpen,
  onToggleRightPanel: propOnToggleRightPanel,
  hideCompanionToggle,
  isSplitActive = false,
  isMaximized = false,
  onToggleMaximize,
  onClosePane,
}: ChatViewProps) {
  const translate = useT();
  const serverConfig = useServerConfig();
  const isT3Worker = useEnvironmentKind(environmentId) === "t3";
  const overmindProviders = isT3Worker ? undefined : serverConfig?.providers;
  const [threadApi, setThreadApi] = useState<Awaited<ReturnType<typeof environmentApi>> | null>(
    () => (environmentId ? connectedEnvironmentApi(environmentId) : null),
  );
  useEffect(() => {
    let active = true;
    setThreadApi(environmentId ? connectedEnvironmentApi(environmentId) : null);
    void environmentApi(environmentId)
      .then((api) => {
        if (active) {
          setThreadApi(api);
          if (environmentKind(environmentId) === "tabs")
            void migrateLocalQueueToServer(environmentId, api);
        }
      })
      .catch((error: unknown) => {
        if (active)
          toastManager.add({
            type: "error",
            title: "Could not connect to this environment",
            description: error instanceof Error ? error.message : String(error),
          });
      });
    return () => {
      active = false;
    };
  }, [environmentId, isT3Worker]);
  const { confirm, confirmDialog } = useConfirm();
  const worktreeLayoutApproval = useWorktreeLayoutApproval();
  const threads = useAtomValue(threadsAtom);
  const projects = useAtomValue(projectsAtom);
  const markThreadVisited = markThreadVisitedInAtoms;
  const syncServerReadModel = syncServerReadModelToAtoms;
  const setStoreThreadError = setThreadErrorInAtoms;
  const setStoreThreadBranch = setThreadBranchInAtoms;
  const settings = useSettings();
  const { handleNewThread } = useHandleNewThread();
  const { updateSettings } = useUpdateSettings();
  const setStickyComposerModelSelection = composerDraftActions.setStickyModelSelection;
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  // Route to a thread. In the full Agents tab this navigates the app to the
  // thread's `/$threadId` route; in the compact Code-tab side chat it asks the
  // host to swap the rendered thread instead, so the embed never leaves the Code
  // tab and never depends on the Agents route (which can be hidden via the
  // project's tool-visibility settings).
  const routeToThread = useCallback(
    (nextThreadId: ThreadId): Promise<unknown> | void => {
      if (compact) {
        onRequestThread?.(nextThreadId);
        return;
      }
      if (!environmentId) return;
      return navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: nextThreadId },
      });
    },
    [compact, environmentId, navigate, onRequestThread],
  );
  const rawSearch = useSearch({
    strict: false,
    select: (params) => parseDiffRouteSearch(params),
  });
  const { resolvedTheme } = useTheme();
  const queryClient = useQueryClient();
  // The editor owns the live text subscription. The conversation reacts to attachment/model
  // changes and prompt-derived controls, which ordinarily stay stable across keystrokes.
  const composerDraft = useComposerDraftSelection(
    threadId,
    environmentId,
    useShallow(({ prompt, ...metadata }) => ({
      ...metadata,
      hasPrompt: prompt.length > 0,
      hasTrimmedPrompt: prompt.trim().length > 0,
      canSendPrompt: deriveComposerSendState({ prompt, imageCount: 0, terminalContexts: [] })
        .hasSendableContent,
      isOvermind: isOvermindComposerPrompt(prompt),
      isComputerTask: workspaceAgentAction(prompt) === "computer",
      isUltrathink: isClaudeUltrathinkPrompt(prompt),
      relayPrompt: isRelayMessage(prompt) ? prompt : "",
      lengthWarning: getComposerPromptLengthValidationMessage(
        prompt.includes("tabs-review://") ? projectInlineReviewComments(prompt) : prompt,
      ),
    })),
  );
  const prompt = readComposerDraft(threadId, environmentId).prompt;
  const overmindComposerActive = !isT3Worker && composerDraft.isOvermind;
  const composerImages = composerDraft.images;
  const composerFiles = composerDraft.files;
  const composerTerminalContexts = composerDraft.terminalContexts;
  const composerPreviewAnnotations = composerDraft.previewAnnotations;
  const composerReviewComments = composerDraft.reviewComments;
  const composerSendState = useMemo(
    () =>
      deriveComposerSendState({
        prompt,
        imageCount: composerImages.length,
        fileCount: composerFiles.length,
        contextCount: composerPreviewAnnotations.length + composerReviewComments.length,
        terminalContexts: composerTerminalContexts,
      }),
    [
      composerFiles.length,
      composerImages.length,
      composerPreviewAnnotations.length,
      composerReviewComments.length,
      composerTerminalContexts,
      prompt,
    ],
  );
  const nonPersistedComposerImageIds = composerDraft.nonPersistedImageIds;
  const {
    setPrompt: setComposerDraftPrompt,
    setModelSelection: setComposerDraftModelSelection,
    setRuntimeMode: setComposerDraftRuntimeMode,
    setInteractionMode: setComposerDraftInteractionMode,
    addImage: addComposerDraftImage,
    addImages: addComposerDraftImages,
    removeImage: removeComposerDraftImage,
    addFiles: addComposerDraftFiles,
    removeFile: removeComposerDraftFile,
    insertTerminalContext: insertComposerDraftTerminalContext,
    addTerminalContexts: addComposerDraftTerminalContexts,
    removeTerminalContext: removeComposerDraftTerminalContext,
    setTerminalContexts: setComposerDraftTerminalContexts,
    addPreviewAnnotation: addComposerDraftPreviewAnnotation,
    setPreviewAnnotations: setComposerDraftPreviewAnnotations,
    removePreviewAnnotation: removeComposerDraftPreviewAnnotation,
    setReviewComments: setComposerDraftReviewComments,
    removeReviewComment: removeComposerDraftReviewComment,
    clearPersistedAttachments: clearComposerDraftPersistedAttachments,
    syncPersistedAttachments: syncComposerDraftPersistedAttachments,
    clearComposerContent: clearComposerDraftContent,
    setDraftThreadContext,
    getDraftThreadByProjectId,
    getDraftThread,
    setProjectDraftThreadId,
    clearProjectDraftThreadId,
    setProviderModelOptions: setComposerProviderModelOptions,
  } = useMemo(
    () => (environmentId ? createScopedComposerDraftActions(environmentId) : composerDraftActions),
    [environmentId],
  );
  const draftThread = useDraftThread(threadId, environmentId);
  const promptRef = useRef(prompt);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [optimisticUserMessages, setOptimisticUserMessages] = useState<ChatMessage[]>([]);
  const optimisticUserMessagesRef = useRef(optimisticUserMessages);
  optimisticUserMessagesRef.current = optimisticUserMessages;
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>(composerTerminalContexts);
  const composerReviewCommentsRef = useRef<ReviewCommentContext[]>(composerReviewComments);
  useEffect(() => {
    composerReviewCommentsRef.current = composerReviewComments;
  }, [composerReviewComments]);
  const [localDraftErrorsByThreadId, setLocalDraftErrorsByThreadId] = useState<
    Record<ThreadId, string | null>
  >({});
  const [sendPhase, setSendPhase] = useState<SendPhase>("idle");
  const [submissionValidationMessage, setSubmissionValidationMessage] = useState<string | null>(
    null,
  );
  const [sendStartedAt, setSendStartedAt] = useState<string | null>(null);
  const [isConnecting, _setIsConnecting] = useState(false);
  const rewindKey = JSON.stringify([environmentId, threadId]);
  const localRewindPending = useCheckpointRewindPending((pending) => pending.has(rewindKey));
  const [rewindSelection, setRewindSelection] = useState<{
    key: string;
    messageId: MessageId;
    checkpoint: OrchestrationV2ThreadProjection["checkpoints"][number];
    fileRestore: "files" | "repositories" | null;
  } | null>(null);
  const [respondingRequestIds, setRespondingRequestIds] = useState<ApprovalRequestId[]>([]);
  const [respondingUserInputRequestIds, setRespondingUserInputRequestIds] = useState<
    ApprovalRequestId[]
  >([]);
  const activeProjectId =
    threads.find(
      (candidate) =>
        candidate.id === threadId &&
        (environmentId === undefined || candidate.environmentId === environmentId),
    )?.projectId ??
    draftThread?.projectId ??
    projects.find(
      (candidate) => environmentId === undefined || candidate.environmentId === environmentId,
    )?.id ??
    "";
  const [agentsState, setAgentsState] = useProjectAgentsState(
    projectUiStateKey(environmentId, activeProjectId),
  );
  const pendingUserInputAnswersByRequestId =
    (agentsState.pendingUserInputAnswersByRequestId as Record<
      string,
      Record<string, PendingUserInputDraftAnswer>
    >) ?? {};
  const setPendingUserInputAnswersByRequestId = useCallback(
    (
      updater:
        | Record<string, Record<string, PendingUserInputDraftAnswer>>
        | ((
            prev: Record<string, Record<string, PendingUserInputDraftAnswer>>,
          ) => Record<string, Record<string, PendingUserInputDraftAnswer>>),
    ) => {
      setAgentsState((prev) => ({
        pendingUserInputAnswersByRequestId:
          typeof updater === "function"
            ? updater(
                (prev.pendingUserInputAnswersByRequestId as Record<
                  string,
                  Record<string, PendingUserInputDraftAnswer>
                >) ?? {},
              )
            : updater,
      }));
    },
    [setAgentsState],
  );
  const [pendingUserInputQuestionIndexByRequestId, setPendingUserInputQuestionIndexByRequestId] =
    useState<Record<string, number>>({});
  const displacedQuestionAnswersRef = useRef<
    Array<{ draftId: string; requestId: string; questionId: string; text: string }>
  >([]);
  const expandedWorkGroups = agentsState.expandedWorkGroups;
  const setExpandedWorkGroups = useCallback(
    (
      updater:
        | Record<string, boolean>
        | ((prev: Record<string, boolean>) => Record<string, boolean>),
    ) => {
      setAgentsState((prev) => ({
        expandedWorkGroups:
          typeof updater === "function" ? updater(prev.expandedWorkGroups) : updater,
      }));
    },
    [setAgentsState],
  );
  const planSidebarOpen = agentsState.planSidebarOpen;
  const setPlanSidebarOpen = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setAgentsState((prev) => ({
        planSidebarOpen: typeof updater === "function" ? updater(prev.planSidebarOpen) : updater,
      }));
    },
    [setAgentsState],
  );
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] = useState(false);
  const [providerSetupFor, setProviderSetupFor] = useState<string | null>(null);
  const [browseAccount, setBrowseAccount] = useState<ProviderPickerKind | null>(null);
  // Tracks whether the user explicitly dismissed the sidebar for the active turn.
  const planSidebarDismissedForTurnRef = useRef<string | null>(null);
  // When set, the thread-change reset effect will open the sidebar instead of closing it.
  // Used by "Implement in a new thread" to carry the sidebar-open intent across navigation.
  const planSidebarOpenOnNextThreadRef = useRef(false);
  const [terminalFocusRequestId, setTerminalFocusRequestId] = useState(0);
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);
  const [pullRequestDialogState, setPullRequestDialogState] =
    useState<PullRequestDialogState | null>(null);
  const [attachmentPreviewHandoffByMessageId, setAttachmentPreviewHandoffByMessageId] = useState<
    Record<string, string[]>
  >({});
  const composerCursorRef = useRef(collapseExpandedComposerCursor(prompt, prompt.length));
  const [, setComposerCursorRevision] = useState(0);
  const setComposerCursor = useCallback((cursor: number) => {
    if (composerCursorRef.current === cursor) return;
    composerCursorRef.current = cursor;
    setComposerCursorRevision((revision) => revision + 1);
  }, []);
  const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger | null>(() =>
    detectComposerTrigger(prompt, prompt.length),
  );
  const [, setLastInvokedScriptByProjectId] = useLocalStorage(
    LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
    {},
    LastInvokedScriptByProjectSchema,
  );
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const [messagesScrollElement, setMessagesScrollElement] = useState<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const lastKnownScrollTopRef = useRef(0);
  const isPointerScrollActiveRef = useRef(false);
  const lastTouchClientYRef = useRef<number | null>(null);
  const pendingUserScrollUpIntentRef = useRef(false);
  const pendingAutoScrollFrameRef = useRef<number | null>(null);
  const pendingInteractionAnchorRef = useRef<{
    element: HTMLElement;
    top: number;
  } | null>(null);
  const pendingInteractionAnchorFrameRef = useRef<number | null>(null);
  const composerSuggestionsId = useId();
  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerCardRef = useRef<HTMLDivElement>(null);
  const composerFooterRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentPickerTarget = useRef<{
    target: string;
    replaceId: string | undefined;
  } | null>(null);
  const questionResponsesInFlight = useRef(new Set<string>());
  const composerFormHeightRef = useRef(0);
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerFilesRef = useRef<ComposerFileAttachment[]>([]);
  const composerSelectLockRef = useRef(false);
  const composerMenuOpenRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const attachmentPreviewHandoffByMessageIdRef = useRef<Record<string, string[]>>({});
  const attachmentPreviewHandoffTimeoutByMessageIdRef = useRef<Record<string, number>>({});
  const sendInFlightRef = useRef(false);
  const t3SubmissionRef = useRef<{
    fingerprint: string;
    commandId: CommandId;
    messageId: MessageId;
    existingThread: { worktreePath: string | null } | null;
  } | null>(null);
  const dragDepthRef = useRef(0);
  const terminalOpenByThreadRef = useRef<Record<string, boolean>>({});
  const setMessagesScrollContainerRef = useCallback((element: HTMLDivElement | null) => {
    messagesScrollRef.current = element;
    setMessagesScrollElement(element);
  }, []);

  const terminalState = useThreadTerminalState(threadId)!;
  const terminalInCompanion = useRightPanelStore(
    (state) =>
      terminalState.terminalOpen &&
      propOnToggleRightPanel !== undefined &&
      state.isOpen &&
      !state.choosingSurface &&
      state.activeTab === "terminal",
  );
  const storeSetTerminalOpen = terminalActions.setOpen;
  const storeSetTerminalHeight = terminalActions.setHeight;
  const storeSplitTerminal = terminalActions.split;
  const storeNewTerminal = terminalActions.new;
  const storeSetActiveTerminal = terminalActions.setActive;
  const storeCloseTerminal = terminalActions.close;

  const setPrompt = useCallback(
    (nextPrompt: string) => {
      setComposerDraftPrompt(threadId, nextPrompt);
    },
    [setComposerDraftPrompt, threadId],
  );
  const stashPanelOpen = useRightPanelStore((state) => state.isOpen && state.activeTab === "stash");
  const [stashPulsing, setStashPulsing] = useState(false);
  const stashPulseTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (stashPulseTimeoutRef.current !== null) {
        window.clearTimeout(stashPulseTimeoutRef.current);
      }
    };
  }, []);

  const pulseStashBadge = useCallback(() => {
    setStashPulsing(true);
    if (stashPulseTimeoutRef.current !== null) {
      window.clearTimeout(stashPulseTimeoutRef.current);
    }
    stashPulseTimeoutRef.current = window.setTimeout(() => {
      stashPulseTimeoutRef.current = null;
      setStashPulsing(false);
    }, 1200);
  }, []);

  const promptStashEntries = usePromptStashStore((state) => state.entries);
  const stashPrompt = usePromptStashStore((state) => state.stashEntry);
  const takeStashedPrompt = usePromptStashStore((state) => state.take);
  const removeStashedPrompt = usePromptStashStore((state) => state.remove);
  const clearPromptStash = usePromptStashStore((state) => state.clear);

  const queueByThread = useMessageQueueStore((state) => state.queueByThread);
  const enqueueMessage = useMessageQueueStore((state) => state.enqueueMessage);
  const peekNextReadyMessage = useMessageQueueStore((state) => state.peekNextReadyMessage);
  const threadQueuedMessages = getThreadQueuedMessages(queueByThread, threadId);
  const [isSchedulePopoverOpen, setIsSchedulePopoverOpen] = useState(false);
  const interruptRef = useRef<(() => Promise<void>) | null>(null);
  const sendRef = useRef<(() => Promise<boolean | undefined>) | null>(null);
  const stepEffortRef = useRef<((direction: 1 | -1) => void) | null>(null);
  const previousWorktreeRef = useRef<(() => void) | null>(null);
  const queueMessageRef = useRef<((steer: boolean) => void) | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusTick, setFindFocusTick] = useState(0);
  // A search belongs to the thread it was opened in.
  useEffect(() => setFindOpen(false), [environmentId, threadId]);
  const isWorkingRef = useRef(false);

  const openRightPanelSurface = useCallback(
    (surface: RightPanelTab) => {
      if (compact || !environmentId) return;
      useRightPanelStore.getState().setActiveTab(surface);
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        replace: true,
        search: (previous) => {
          const rest = stripDiffSearchParams(previous);
          return { ...rest, diff: "1" };
        },
      });
    },
    [compact, environmentId, navigate, threadId],
  );

  const queueThreadCreationRef = useRef<DraftThreadCreation | null>(null);
  const prepareQueuedWorktreeRef = useRef<
    ((creation: DraftThreadCreation) => Promise<DraftThreadCreation>) | null
  >(null);
  const queueModelSelectionRef = useRef<ModelSelection | null>(null);
  const composerScopeRef = useRef(`${environmentId}:${threadId}`);
  composerScopeRef.current = `${environmentId}:${threadId}`;
  const persistingDraftRef = useRef(false);
  const stashCurrentPrompt = useCallback(async () => {
    if (persistingDraftRef.current) return false;
    const scopeForStash = composerScopeRef.current;
    const draftKey = environmentId ? scopedComposerThreadId(environmentId, threadId) : threadId;
    const draftForStash = useComposerDraftStore.getState().draftsByThreadId[draftKey];
    const prompt = readComposerDraft(threadId, environmentId).prompt;
    const trimmed = prompt.trim();
    if (
      !trimmed &&
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      composerTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0
    ) {
      if (promptStashEntries.length === 1 && promptStashEntries[0]) {
        await restoreStashedPrompt(promptStashEntries[0].id);
      } else {
        openRightPanelSurface("stash");
      }
      return false;
    }

    persistingDraftRef.current = true;
    try {
      // A Cmd+Shift+3 screenshot is several megabytes, more than a draft's share of browser
      // storage, so oversized images are re-encoded smaller rather than refusing the draft.
      const entryImageBudget = stashEntryImageBudgetChars();
      const imageBudget = stashImageBudgetChars(entryImageBudget, composerImages.length);
      const candidateAttachments = await Promise.all(
        composerImages.map(async (image) => {
          const original = {
            id: image.id,
            name: image.name,
            mimeType: image.mimeType,
            sizeBytes: image.sizeBytes,
            dataUrl: await readFileAsDataUrl(image.file),
          };
          if (original.dataUrl.length <= imageBudget) return original;
          const shrunk = await shrinkToBudget(imageBudget, (step) =>
            encodeImageForStash(image.file, step),
          );
          return shrunk
            ? { ...original, dataUrl: shrunk.dataUrl, mimeType: shrunk.mimeType }
            : original;
        }),
      );

      const { kept, droppedNames } = partitionStashAttachments(
        candidateAttachments,
        entryImageBudget,
      );
      if (droppedNames.length) {
        toastManager.add({
          type: "error",
          title: "Images are too large to stash",
          description: "Your draft is unchanged. Use smaller images before saving it to Stash.",
        });
        return false;
      }

      const stashedFiles = await Promise.all(
        composerFiles.map(async (file) => ({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          dataUrl: await readFileAsDataUrl(file.file),
          ...(environmentId ? { environmentId } : {}),
        })),
      );

      const entryId = randomUUID();
      const { evicted, written, durable } = stashPrompt({
        id: entryId,
        createdAt: new Date().toISOString(),
        prompt: appendReviewCommentsToPrompt(
          composerPreviewAnnotations.reduce(
            (text, annotation) => appendPreviewAnnotationPrompt(text, annotation),
            appendTerminalContextsToPrompt(prompt, composerTerminalContexts),
          ),
          composerReviewComments,
        ),
        attachments: kept,
        ...(stashedFiles.length > 0 ? { files: stashedFiles } : {}),
        ...(environmentId ? { environmentId } : {}),
        threadId,
        droppedImageNames: droppedNames,
      });

      if (!written) {
        toastManager.add({
          type: "error",
          title: "Could not stash prompt",
          description: "Storage quota exceeded or browser storage blocked.",
        });
        return false;
      }

      if (!durable) {
        toastManager.add({
          type: "warning",
          title: "Stashed prompt will not survive a reload",
          description: "Browser storage is unavailable; stash is kept in memory for this session.",
        });
      }

      if (
        composerScopeRef.current === scopeForStash &&
        useComposerDraftStore.getState().draftsByThreadId[draftKey] === draftForStash
      ) {
        clearComposerDraftContent(threadId);
        promptRef.current = "";
        setComposerCursor(0);
        setComposerTrigger(null);
      }
      pulseStashBadge();

      toastManager.add({
        type: "success",
        title: "Prompt stashed",
        description: evicted
          ? "Saved this prompt and discarded the oldest stash entry."
          : "You can restore it from the stash menu.",
      });
      return true;
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Could not stash prompt",
        description: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    } finally {
      persistingDraftRef.current = false;
    }
  }, [
    composerPreviewAnnotations,
    composerReviewComments,
    composerTerminalContexts,
    clearComposerDraftContent,
    composerFiles,
    composerImages,
    environmentId,
    promptStashEntries,
    pulseStashBadge,
    stashPrompt,
    threadId,
  ]);

  const restoreStashedPrompt = useCallback(
    async (entryId: string) => {
      const targetEntry = promptStashEntries.find((candidate) => candidate.id === entryId);
      if (
        targetEntry?.environmentId &&
        environmentId &&
        targetEntry.environmentId !== environmentId
      ) {
        toastManager.add({
          type: "warning",
          title: "Stashed prompt belongs to another environment",
          description: `This prompt was stashed under environment "${targetEntry.environmentId}".`,
        });
      }

      if (
        readComposerDraft(threadId, environmentId).prompt.trim() ||
        composerImages.length > 0 ||
        composerFiles.length > 0
      ) {
        const stashed = await stashCurrentPrompt();
        if (!stashed) return;
      }

      const entry = takeStashedPrompt(entryId);
      if (!entry) return;

      clearComposerDraftContent(threadId);
      setPrompt(entry.prompt);
      const restoredImages = hydrateImagesFromPersisted(entry.attachments);
      if (restoredImages.length > 0) addComposerDraftImages(threadId, restoredImages);
      const restoredFiles = hydrateImagesFromPersisted(
        (entry.files ?? []).flatMap((file) =>
          file.dataUrl ? [{ ...file, dataUrl: file.dataUrl }] : [],
        ),
      ).map((file) => ({ ...file, type: "file" as const }));
      if (restoredFiles.length) addComposerDraftFiles(threadId, restoredFiles);
      if (entry.files?.some((file) => !file.dataUrl))
        toastManager.add({
          type: "warning",
          title: "Reattach saved file references",
          description: entry.files
            .filter((file) => !file.dataUrl)
            .map((file) => file.name)
            .join(", "),
        });
      promptRef.current = entry.prompt;
      const cursor = collapseExpandedComposerCursor(entry.prompt, entry.prompt.length);
      setComposerCursor(cursor);
      setComposerTrigger(null);
      window.requestAnimationFrame(() => composerEditorRef.current?.focusAtEnd());
    },
    [
      addComposerDraftImages,
      addComposerDraftFiles,
      clearComposerDraftContent,
      composerFiles.length,
      composerImages.length,
      environmentId,
      promptStashEntries,
      setPrompt,
      stashCurrentPrompt,
      takeStashedPrompt,
      threadId,
    ],
  );

  const clearAllStashedPrompts = useCallback(() => {
    clearPromptStash(environmentId ?? undefined);
    toastManager.add({
      type: "info",
      title: "Stash cleared",
      description: "All stashed prompts have been removed.",
    });
  }, [clearPromptStash, environmentId]);

  const freshSessionKey = JSON.stringify([environmentId, threadId]);
  const freshSessionArmed = useFreshSessionArmed(freshSessionKey);
  const multipleDraft = useMultipleModelDraft(freshSessionKey);
  const composerDraftKey = environmentId
    ? scopedComposerThreadId(environmentId, threadId)
    : threadId;
  const canRestoreModelDraft = useModelDraftRestore(composerDraftKey);
  const dictationActive = useComposerDictationSession(
    (snapshot) =>
      snapshot.ownerKey === freshSessionKey && voiceInputBlocksSubmission(snapshot.state),
  );

  const onQueueMessage = useCallback(
    async (scheduledFor?: string | null, steer?: boolean) => {
      if (
        isT3Worker ||
        readMultipleModelDraft(freshSessionKey) ||
        !threadId ||
        persistingDraftRef.current ||
        sendInFlightRef.current ||
        useCheckpointRewindPending.getState().has(rewindKey) ||
        projectionRef.current?.thread.rollbackPending === true
      )
        return;
      const scopeForQueue = composerScopeRef.current;
      const modelForQueue = queueModelSelectionRef.current;
      let creationForQueue = queueThreadCreationRef.current;
      const prepareQueuedWorktree = prepareQueuedWorktreeRef.current;
      const finishing = finishComposerDictationForSend(freshSessionKey);
      const dictatedText = finishing ? await finishing : undefined;
      if (dictatedText === null || composerScopeRef.current !== scopeForQueue) return;
      const draftForQueue = useComposerDraftStore.getState().draftsByThreadId[composerDraftKey];
      if (dictatedText !== undefined && draftForQueue?.prompt !== dictatedText) return;
      const dictatedDraft = dictatedText === undefined ? undefined : draftForQueue;
      const imagesForQueue = dictatedDraft?.images ?? composerImages;
      const filesForQueue = dictatedDraft?.files ?? composerFiles;
      const terminalContextsForQueue = dictatedDraft?.terminalContexts ?? composerTerminalContexts;
      const previewAnnotationsForQueue =
        dictatedDraft?.previewAnnotations ?? composerPreviewAnnotations;
      const reviewCommentsForQueue = dictatedDraft?.reviewComments ?? composerReviewComments;
      const promptForQueue = dictatedText ?? promptRef.current;
      const {
        trimmedPrompt: trimmed,
        sendableTerminalContexts,
        hasSendableContent,
      } = deriveComposerSendState({
        prompt: promptForQueue,
        imageCount: imagesForQueue.length,
        fileCount: filesForQueue.length,
        contextCount: previewAnnotationsForQueue.length + reviewCommentsForQueue.length,
        terminalContexts: terminalContextsForQueue,
      });

      if (!hasSendableContent || ["/clear", "/compact"].includes(trimmed.toLowerCase())) return;
      const providerForQueue = modelForQueue?.instanceId;
      const queueAccount = providerForQueue
        ? getProviderSnapshot(
            queryClient.getQueryData(serverConfigQueryOptions(environmentId).queryKey)?.providers ??
              EMPTY_PROVIDERS,
            providerForQueue,
          )
        : undefined;
      if (
        providerForQueue &&
        (!queueAccount?.enabled || queueAccount.availability === "unavailable")
      ) {
        toastManager.add({
          type: "warning",
          title: "Choose an available account before queueing a message",
        });
        return;
      }
      // A queued turn in an existing thread runs with the server’s saved mode.
      const queuedPlanRestriction = planRestriction(queueAccount?.driver ?? providerForQueue);
      if (
        queuedPlanRestriction &&
        (draftForQueue?.interactionMode === "plan" ||
          creationForQueue?.interactionMode === "plan" ||
          projectionRef.current?.thread.interactionMode === "plan")
      ) {
        toastManager.add({ type: "warning", title: queuedPlanRestriction });
        return;
      }
      if (queueAccount && !(await confirmProviderBilling(environmentId, queueAccount, confirm)))
        return;
      if (composerScopeRef.current !== scopeForQueue) return;
      const queueProviderDriver = queueAccount?.driver ?? providerForQueue;
      const queuedText = workspaceActionPrompt(
        appendReviewCommentsToPrompt(
          previewAnnotationsForQueue.reduce(
            (text, annotation) => appendPreviewAnnotationPrompt(text, annotation),
            appendTerminalContextsToPrompt(trimmed, sendableTerminalContexts),
          ),
          reviewCommentsForQueue,
        ),
        activeProjectId,
        queueProviderDriver,
      );
      const validation = getComposerPromptLengthValidationMessage(queuedText);
      if (validation) {
        setSubmissionValidationMessage(validation);
        return;
      }
      setSubmissionValidationMessage(null);

      let attachments, files;
      persistingDraftRef.current = true;
      try {
        const persistAttachment = async (
          item: ComposerImageAttachment | ComposerFileAttachment,
          type: "image" | "file",
        ) => ({
          id: item.id,
          type,
          name: item.name,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          dataUrl: await readFileAsDataUrl(item.file),
        });
        [attachments, files] = await Promise.all([
          Promise.all(imagesForQueue.map((img) => persistAttachment(img, "image"))),
          Promise.all(filesForQueue.map((file) => persistAttachment(file, "file"))),
        ]);
      } catch {
        persistingDraftRef.current = false;
        toastManager.add({
          type: "error",
          title: "Could not save queued attachments",
          description: "Your draft is still in the composer.",
        });
        return;
      }
      if (creationForQueue && prepareQueuedWorktree) {
        try {
          creationForQueue = await prepareQueuedWorktree(creationForQueue);
        } catch (error) {
          persistingDraftRef.current = false;
          if (error === WORKTREE_LAYOUT_CANCELLED) return;
          toastManager.add({
            type: "error",
            title: "Could not prepare the worktree",
            description: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }
      const threadModel = modelForQueue ?? threads.find((t) => t.id === threadId)?.modelSelection;
      const freshContext = readFreshSessionArmed(freshSessionKey);
      const queuedItem: QueuedMessage = {
        attachments,
        files,
        id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        threadId,
        environmentId,
        text: queuedText,
        terminalContextIds: sendableTerminalContexts.map((c) => c.id),
        createdAt: new Date().toISOString(),
        scheduledFor: scheduledFor ?? undefined,
        modelSelection: threadModel,
        threadCreation: creationForQueue ?? undefined,
        ...(freshContext ? { freshContext: true } : steer ? { deliveryIntent: "steer" } : {}),
      };
      try {
        enqueueMessage(queuedItem);
        if (freshContext) setFreshSessionArmed(freshSessionKey, false);
      } catch {
        toastManager.add({
          type: "error",
          title: "Could not save queued message",
          description: "Storage is full or unavailable. Your draft has been kept.",
        });
        return;
      } finally {
        persistingDraftRef.current = false;
      }

      // Immediately sync queued message to authoritative server V2 intake
      const intake = (
        threadApi
          ? migrateLocalQueueToServer(environmentId, threadApi, threadModel)
          : environmentApi(environmentId).then((api) =>
              migrateLocalQueueToServer(environmentId, api, threadModel),
            )
      ).catch((error: unknown) => {
        useMessageQueueStore
          .getState()
          .setMessageError(
            threadId,
            queuedItem.id,
            error instanceof Error ? error.message : String(error),
          );
      });
      // Leave a newer draft or a newly selected thread intact after serialization.
      if (
        composerScopeRef.current !== scopeForQueue ||
        useComposerDraftStore.getState().draftsByThreadId[composerDraftKey] !== draftForQueue ||
        (dictatedText === undefined && promptRef.current !== promptForQueue)
      )
        return;
      // Reset composer
      promptRef.current = "";
      setPrompt("");
      clearComposerDraftContent(threadId);
      setComposerHighlightedItemId(null);
      setComposerCursor(0);
      setComposerTrigger(null);

      try {
        await intake;
      } catch (error: unknown) {
        useMessageQueueStore
          .getState()
          .setMessageError(
            threadId,
            queuedItem.id,
            error instanceof Error ? error.message : String(error),
          );
      }
      const retained = useMessageQueueStore
        .getState()
        .queueByThread[threadId]?.find((message) => message.id === queuedItem.id);
      if (retained) {
        toastManager.add({
          type: "error",
          title: "Message retained in Queue",
          description: `Reconnect the owning environment and choose Retry. ${retained.dispatchError ?? "Server intake has not been confirmed."}`,
        });
        return;
      }
      toastManager.add({
        type: "info",
        title: scheduledFor ? "Message scheduled" : "Message queued",
        description: scheduledFor
          ? `Will dispatch on ${new Date(scheduledFor).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
          : "Will send automatically when the active turn completes.",
      });
    },
    [
      activeProjectId,
      clearComposerDraftContent,
      composerFiles,
      composerImages,
      composerPreviewAnnotations,
      composerReviewComments,
      composerTerminalContexts,
      composerDraftKey,
      confirm,
      enqueueMessage,
      environmentId,
      freshSessionKey,
      isT3Worker,
      queryClient,
      rewindKey,
      setPrompt,
      threadId,
    ],
  );
  const addComposerImage = useCallback(
    (image: ComposerImageAttachment) => {
      addComposerDraftImage(threadId, image);
    },
    [addComposerDraftImage, threadId],
  );
  const addComposerImagesToDraft = useCallback(
    (images: ComposerImageAttachment[]) => {
      addComposerDraftImages(threadId, images);
    },
    [addComposerDraftImages, threadId],
  );
  const addComposerTerminalContextsToDraft = useCallback(
    (contexts: TerminalContextDraft[]) => {
      addComposerDraftTerminalContexts(threadId, contexts);
    },
    [addComposerDraftTerminalContexts, threadId],
  );
  const removeComposerImageFromDraft = useCallback(
    (imageId: string) => {
      removeComposerDraftImage(threadId, imageId);
    },
    [removeComposerDraftImage, threadId],
  );
  const addComposerFilesToDraft = useCallback(
    (files: ComposerFileAttachment[]) => {
      addComposerDraftFiles(threadId, files);
    },
    [addComposerDraftFiles, threadId],
  );
  const removeComposerFileFromDraft = useCallback(
    (fileId: string) => {
      removeComposerDraftFile(threadId, fileId);
    },
    [removeComposerDraftFile, threadId],
  );
  const removeComposerTerminalContextFromDraft = useCallback(
    (contextId: string) => {
      const contextIndex = composerTerminalContexts.findIndex(
        (context) => context.id === contextId,
      );
      if (contextIndex < 0) {
        return;
      }
      const nextPrompt = removeInlineTerminalContextPlaceholder(promptRef.current, contextIndex);
      promptRef.current = nextPrompt.prompt;
      setPrompt(nextPrompt.prompt);
      removeComposerDraftTerminalContext(threadId, contextId);
      setComposerCursor(nextPrompt.cursor);
      setComposerTrigger(
        detectComposerTrigger(
          nextPrompt.prompt,
          expandCollapsedComposerCursor(nextPrompt.prompt, nextPrompt.cursor),
        ),
      );
    },
    [composerTerminalContexts, removeComposerDraftTerminalContext, setPrompt, threadId],
  );

  const serverThread = threads.find(
    (thread) =>
      thread.id === threadId &&
      (environmentId === undefined || thread.environmentId === environmentId),
  );
  const fallbackDraftProject = projects.find(
    (project) =>
      project.id === draftThread?.projectId &&
      (environmentId === undefined || project.environmentId === environmentId),
  );
  const localDraftError = serverThread ? null : (localDraftErrorsByThreadId[threadId] ?? null);
  const localDraftThread = useMemo(
    () =>
      draftThread
        ? buildLocalDraftThread(
            threadId,
            draftThread,
            fallbackDraftProject?.defaultModelSelection ??
              makeAppModelSelection("codex", DEFAULT_MODEL),
            localDraftError,
            environmentId,
          )
        : undefined,
    [
      draftThread,
      fallbackDraftProject?.defaultModelSelection,
      localDraftError,
      threadId,
      environmentId,
    ],
  );
  const activeThread = serverThread ?? localDraftThread;
  const activeLifecycle = activeThread ?? null;
  const activeThreadIsSettled = Boolean(
    activeThread &&
    activeLifecycle &&
    isSettled(activeLifecycle, activeThread.updatedAt ?? activeThread.createdAt),
  );
  const serverConfigQuery = useQuery(serverConfigQueryOptions(environmentId));
  const maxRuntimeMode = serverConfigQuery.data?.managedPolicy?.limits?.maxRuntimeMode;
  const requestedRuntimeMode =
    composerDraft.runtimeMode ?? activeThread?.runtimeMode ?? settings.defaultRuntimeMode;
  const runtimeMode =
    serverThread === undefined
      ? capRuntimeMode(requestedRuntimeMode, maxRuntimeMode)
      : requestedRuntimeMode;
  const interactionMode =
    composerDraft.interactionMode ?? activeThread?.interactionMode ?? DEFAULT_INTERACTION_MODE;
  const isServerThread = serverThread !== undefined;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const canCheckoutPullRequestIntoThread = isLocalDraftThread && !isT3Worker;
  const diffOpen = propDiffOpen !== undefined ? propDiffOpen : rawSearch.diff === "1";
  const activeThreadId = activeThread?.id ?? null;
  const projectionRef = useRef<OrchestrationV2ThreadProjection | null>(null);
  const [workspaceActionsContainer, setWorkspaceActionsContainer] = useState<HTMLElement | null>(
    null,
  );
  const [workspaceActionsOpen, setWorkspaceActionsOpen] = useState(false);
  useLayoutEffect(() => {
    const host = workspaceActionsContainer;
    const header = host?.closest("header");
    const root = host?.closest(".chat-workspace-root");
    const composer = composerFormRef.current;
    if (!host || !header || !root || !workspaceActionsOpen) return;
    const measure = () => {
      const bottom = composer?.getBoundingClientRect().top ?? root.getBoundingClientRect().bottom;
      const availableHeight = Math.max(80, bottom - header.getBoundingClientRect().bottom - 24);
      host.style.setProperty("--workspace-actions-max-height", `${availableHeight}px`);
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(root);
    observer.observe(header);
    if (composer) observer.observe(composer);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      host.style.removeProperty("--workspace-actions-max-height");
    };
  }, [workspaceActionsContainer, workspaceActionsOpen, activeThreadId]);
  const [workspaceAgentContext, setWorkspaceAgentContext] = useState<WorkspaceAgentContext | null>(
    null,
  );
  const projectionKey = JSON.stringify([environmentId, activeThreadId]);
  useEffect(() => {
    setProviderSetupFor(null);
    setBrowseAccount(null);
  }, [projectionKey]);
  const streamingAssistantText = useMemo(createStreamingAssistantText, [projectionKey]);
  const [cachedHistory, setCachedHistory] = useState<{
    key: string;
    entries: Readonly<ReturnType<typeof deriveTimelineEntries>>;
  } | null>(null);
  const [loadedProjectionKey, setLoadedProjectionKey] = useState<string | null>(null);
  const [rewindTargets, setRewindTargets] = useState(() => checkpointRewindTargets(null));
  const [runtimeRequests, setRuntimeRequests] = useState<
    OrchestrationV2ThreadProjection["runtimeRequests"]
  >([]);
  const [projectionContextWindow, setProjectionContextWindow] =
    useState<ContextWindowSnapshot | null>(null);
  useEffect(() => {
    if (!threadApi || !activeThreadId || !isServerThread) {
      projectionRef.current = null;
      setRewindTargets(checkpointRewindTargets(null));
      setProjectionContextWindow(null);
      setWorkspaceAgentContext(null);
      return;
    }
    let pendingProjection: OrchestrationV2ThreadProjection | null = null;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const publish = (projection: OrchestrationV2ThreadProjection) => {
      clearTimeout(publishTimer);
      pendingProjection = null;
      applyThreadProjectionToAtoms(projection, environmentId);
      streamingAssistantText.finish(projection);
    };
    const unsubscribe = subscribeThreadProjection(
      threadApi,
      activeThreadId,
      (next, previous) => {
        projectionRef.current = next;
        const streamingChange = streamingAssistantTextChange(previous, next);
        if (streamingChange !== null) {
          if (streamingChange !== "turn-item") {
            streamingAssistantText.write(streamingChange.id, streamingChange.text);
          }
          pendingProjection = next;
          clearTimeout(publishTimer);
          publishTimer = setTimeout(() => publish(next), 300);
          return;
        }
        if (
          !previous ||
          next.checkpoints !== previous.checkpoints ||
          next.checkpointScopes !== previous.checkpointScopes ||
          next.runs !== previous.runs ||
          next.providerTurns !== previous.providerTurns ||
          next.providerThreads !== previous.providerThreads ||
          next.providerSessions !== previous.providerSessions ||
          next.attempts !== previous.attempts ||
          next.thread !== previous.thread
        ) {
          setRewindTargets(checkpointRewindTargets(next));
        }
        if (!previous || next.runtimeRequests !== previous.runtimeRequests) {
          setRuntimeRequests(next.runtimeRequests);
        }
        if (
          !previous ||
          next.providerTurns !== previous.providerTurns ||
          next.providerThreads !== previous.providerThreads ||
          next.contextTransfers !== previous.contextTransfers ||
          next.runs !== previous.runs ||
          next.attempts !== previous.attempts ||
          next.thread !== previous.thread
        ) {
          setProjectionContextWindow(deriveProjectionContextWindowSnapshot(next));
        }
        if (
          !previous ||
          next.subagents !== previous.subagents ||
          next.runs !== previous.runs ||
          next.thread !== previous.thread ||
          next.contextTransfers !== previous.contextTransfers
        ) {
          setWorkspaceAgentContext({
            thread: next.thread,
            runs: next.runs,
            subagents: next.subagents,
            contextTransfers: next.contextTransfers,
          });
        }
        if (!previous) {
          setLoadedProjectionKey(projectionKey);
          setCachedHistory(null);
        }
        publish(next);
      },
      false,
      {
        environmentId,
        onCachedProjection: (projection) => {
          const current = appAtomRegistry.get(readModelStateAtom);
          const mapped = applyThreadProjection(current, projection, environmentId);
          const thread = mapped.threads.find(
            (candidate) =>
              candidate.id === activeThreadId && candidate.environmentId === environmentId,
          );
          if (thread?.messages.length) {
            // Keep cached history out of the live model and leave controls bound to the server.
            setCachedHistory({
              key: projectionKey,
              entries: deriveTimelineEntries(thread.messages, [], [], []),
            });
          }
        },
      },
    );
    return () => {
      unsubscribe();
      clearTimeout(publishTimer);
      if (pendingProjection) publish(pendingProjection);
      projectionRef.current = null;
    };
  }, [
    activeThreadId,
    environmentId,
    threadApi,
    isServerThread,
    projectionKey,
    streamingAssistantText,
  ]);
  const activeLatestTurn = activeThread?.latestTurn ?? null;
  const loadedActiveProjection = loadedProjectionKey === projectionKey;
  const isRevertingCheckpoint =
    localRewindPending ||
    (loadedActiveProjection && workspaceAgentContext?.thread.rollbackPending === true);
  const currentContextStartRunId = loadedActiveProjection
    ? workspaceAgentContext?.thread.contextStartRunId
    : undefined;
  const activeContextWindow = useMemo(
    () =>
      (loadedActiveProjection ? projectionContextWindow : null) ??
      (currentContextStartRunId === undefined
        ? deriveLatestContextWindowSnapshot(activeThread?.activities ?? [])
        : null),
    [
      activeThread?.activities,
      currentContextStartRunId,
      loadedActiveProjection,
      projectionContextWindow,
    ],
  );
  const latestTurnSettled = isLatestTurnSettled(activeLatestTurn, activeThread?.session ?? null);

  const citationLocation = useLocation({
    select: (location) => ({
      href: location.href,
      threadFindRequest: location.state.threadFindRequest,
      key:
        (location.state as unknown as Record<string, unknown> | undefined)
          ?.assistantCitationActivation ??
        (location.state as unknown as Record<string, unknown> | undefined)?.__TSR_key,
    }),
  });
  const resolvedEnvironmentId =
    environmentId ?? activeThread?.environmentId ?? EnvironmentId.make("local");
  const requestedFind = citationLocation.threadFindRequest;
  const threadFindRequest =
    requestedFind?.environmentId === resolvedEnvironmentId &&
    requestedFind.threadId === activeThreadId
      ? requestedFind
      : undefined;
  useEffect(() => {
    if (threadFindRequest) setFindOpen(true);
  }, [threadFindRequest]);
  const citationRequest = useMemo<AssistantCitationRequest | null>(() => {
    const citation = assistantCitationFromLocation(citationLocation.href);
    return citation &&
      citation.environmentId === resolvedEnvironmentId &&
      citation.threadId === activeThread?.id
      ? { citation, key: String(citationLocation.key ?? citationLocation.href) }
      : null;
  }, [citationLocation.href, citationLocation.key, resolvedEnvironmentId, activeThread?.id]);
  const activeProject = projects.find(
    (project) =>
      project.id === activeThread?.projectId &&
      (activeThread?.environmentId === undefined ||
        project.environmentId === activeThread.environmentId),
  );
  const createWorktreeMutation = useMutation(
    gitCreateWorktreeMutationOptions({
      queryClient,
      environmentId: activeProject?.environmentId,
    }),
  );

  const openPullRequestDialog = useCallback(
    (reference?: string) => {
      if (!canCheckoutPullRequestIntoThread) {
        return;
      }
      setPullRequestDialogState({
        initialReference: reference ?? null,
        key: Date.now(),
      });
      setComposerHighlightedItemId(null);
    },
    [canCheckoutPullRequestIntoThread],
  );

  const closePullRequestDialog = useCallback(() => {
    setPullRequestDialogState(null);
  }, []);

  const openOrReuseProjectDraftThread = useCallback(
    async (input: { branch: string; worktreePath: string | null; envMode: DraftThreadEnvMode }) => {
      if (!activeProject) {
        throw new Error("No active project is available for this pull request.");
      }
      const storedDraftThread = getDraftThreadByProjectId(activeProject.id);
      if (storedDraftThread) {
        setDraftThreadContext(storedDraftThread.threadId, input);
        setProjectDraftThreadId(activeProject.id, storedDraftThread.threadId, input);
        if (storedDraftThread.threadId !== threadId) {
          await routeToThread(storedDraftThread.threadId);
        }
        return;
      }

      const activeDraftThread = getDraftThread(threadId);
      if (!isServerThread && activeDraftThread?.projectId === activeProject.id) {
        setDraftThreadContext(threadId, input);
        setProjectDraftThreadId(activeProject.id, threadId, input);
        return;
      }

      clearProjectDraftThreadId(activeProject.id);
      const nextThreadId = newThreadId();
      setProjectDraftThreadId(activeProject.id, nextThreadId, {
        createdAt: new Date().toISOString(),
        runtimeMode: settings.defaultRuntimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        ...input,
      });
      await routeToThread(nextThreadId);
    },
    [
      activeProject,
      clearProjectDraftThreadId,
      getDraftThread,
      getDraftThreadByProjectId,
      routeToThread,
      isServerThread,
      navigate,
      setDraftThreadContext,
      setProjectDraftThreadId,
      settings.defaultRuntimeMode,
      threadId,
    ],
  );

  const handlePreparedPullRequestThread = useCallback(
    async (input: { branch: string; worktreePath: string | null }) => {
      await openOrReuseProjectDraftThread({
        branch: input.branch,
        worktreePath: input.worktreePath,
        envMode: input.worktreePath ? "worktree" : "local",
      });
    },
    [openOrReuseProjectDraftThread],
  );

  useEffect(() => {
    if (!activeThread?.id) return;
    if (!latestTurnSettled) return;
    if (!activeLatestTurn?.completedAt) return;
    const turnCompletedAt = Date.parse(activeLatestTurn.completedAt);
    if (Number.isNaN(turnCompletedAt)) return;
    const lastVisitedAt = activeThread.lastVisitedAt ? Date.parse(activeThread.lastVisitedAt) : NaN;
    if (!Number.isNaN(lastVisitedAt) && lastVisitedAt >= turnCompletedAt) return;

    markThreadVisited(activeThread.id, undefined, environmentId);
  }, [
    activeThread?.id,
    activeThread?.lastVisitedAt,
    activeLatestTurn?.completedAt,
    latestTurnSettled,
    markThreadVisited,
    environmentId,
  ]);

  const threadProvider =
    activeThread?.modelSelection.instanceId ??
    activeProject?.defaultModelSelection?.instanceId ??
    null;
  const hasThreadStarted = Boolean(
    activeThread &&
    (activeThread.latestTurn !== null ||
      activeThread.messages.length > 0 ||
      activeThread.session !== null),
  );
  // A runtime session names a driver, not an account. Only an explicit, pending
  // selection can take precedence over the server's choice in a conversation.
  const selectedProviderByThreadId =
    !hasThreadStarted || composerDraft.modelSelectionExplicit ? composerDraft.activeProvider : null;
  const providerStatuses = serverConfigQuery.data?.providers ?? EMPTY_PROVIDERS;
  useEffect(() => {
    if (!threadApi) return;
    return onApiServerProvidersUpdated(threadApi, () => {
      void queryClient.invalidateQueries({ queryKey: serverQueryKeys.config(environmentId) });
    });
  }, [threadApi, queryClient, environmentId]);
  // For new threads, default to the provider the user configured in Settings.
  const environmentSettings = serverConfigQuery.data?.settings;
  const modelSettings = useMemo(
    () =>
      modelSettingsForEnvironment(
        settings,
        environmentSettings,
        isPrimaryEnvironment(environmentId),
      ),
    [settings, environmentSettings, environmentId],
  );
  const settingsDefaultProvider = modelSettings.textGenerationModelSelection?.instanceId ?? "codex";
  const draftDefaultSelection =
    activeProject?.defaultModelSelection ??
    environmentSettings?.defaultModelSelection ??
    activeThread?.modelSelection ??
    null;
  const usageFallback =
    isLocalDraftThread && !hasThreadStarted && selectedProviderByThreadId === null
      ? resolveUsageFallback({
          defaultSelection: draftDefaultSelection,
          fallbackSelection: (environmentSettings ?? settings).fallbackModelSelection ?? null,
          providers: providerStatuses,
          now: Date.now(),
        })
      : null;
  // Automatic fallback is for new, uncommitted defaults only. Never send a
  // conversation through a different subscription if the chosen one disappears.
  const selectedProvider = (selectedProviderByThreadId ??
    (isLocalDraftThread ? null : threadProvider) ??
    resolveSelectableProvider(
      providerStatuses,
      usageFallback?.instanceId ?? draftDefaultSelection?.instanceId ?? settingsDefaultProvider,
    )) as ProviderKind;
  const { modelOptions: composerModelOptions, selectedModel } = useEffectiveComposerModelState({
    threadId: composerDraftKey,
    providers: providerStatuses,
    selectedProvider,
    threadModelSelection:
      usageFallback ?? (isLocalDraftThread ? draftDefaultSelection : activeThread?.modelSelection),
    projectModelSelection: activeProject?.defaultModelSelection,
    isNewThread: !hasThreadStarted,
    settings: modelSettings,
  });
  const selectedProviderModels = getProviderModels(providerStatuses, selectedProvider);
  const composerProviderState = useMemo(
    () =>
      getComposerProviderState({
        provider: selectedProvider,
        model: selectedModel,
        models: selectedProviderModels,
        prompt,
        modelOptions: composerModelOptions?.[selectedProvider],
      }),
    [composerModelOptions, prompt, selectedModel, selectedProvider, selectedProviderModels],
  );
  const selectedPromptEffort = composerProviderState.promptEffort;
  const selectedModelOptionsForDispatch = composerProviderState.modelOptionsForDispatch;
  const selectedModelSelection = useMemo<ModelSelection>(
    () => makeAppModelSelection(selectedProvider, selectedModel, selectedModelOptionsForDispatch),
    [selectedModel, selectedModelOptionsForDispatch, selectedProvider],
  );
  const pendingPick =
    composerDraft.modelSelectionExplicit && composerDraft.activeProvider
      ? composerDraft.modelSelectionByProvider[composerDraft.activeProvider]
      : undefined;
  useEffect(() => {
    if (!serverThread || !pendingPick) return;
    if (
      modelSelectionsEqual(serverThread.modelSelection, pendingPick) ||
      modelSelectionsEqual(serverThread.modelSelection, selectedModelSelection)
    ) {
      useComposerDraftStore.getState().releaseModelSelection(composerDraftKey, pendingPick);
    }
  }, [composerDraftKey, pendingPick, selectedModelSelection, serverThread]);
  queueModelSelectionRef.current = selectedModelSelection;
  // The surface chooser starts side chats with what this composer shows.
  const sideChatSettingsRef = useRef({ runtimeMode, modelSelection: selectedModelSelection });
  sideChatSettingsRef.current = { runtimeMode, modelSelection: selectedModelSelection };
  useEffect(
    () =>
      compact || !environmentId
        ? undefined
        : registerSideChatSettings(
            sideChatScope(environmentId, threadId),
            () => sideChatSettingsRef.current,
          ),
    [compact, environmentId, threadId],
  );
  queueThreadCreationRef.current =
    isLocalDraftThread && activeThread
      ? {
          projectId: activeThread.projectId,
          modelSelection: selectedModelSelection,
          runtimeMode,
          interactionMode,
          branch: activeThread.branch,
          worktreePath: activeThread.worktreePath,
        }
      : null;
  const selectedModelForPicker = selectedModel;

  // Chat or CLI: how this thread's conversation area is shown.
  const surfaceKey = threadSurfaceKey(environmentId, threadId);
  // The CLI surface is opt-in (Settings → General → Agent CLI).
  const agentCliEnabled = settings.agentCliEnabled;
  const storedThreadSurface = useThreadSurfaceStore((state) =>
    resolveThreadSurface(state, surfaceKey, hasThreadStarted),
  );
  const threadSurface: ThreadSurface =
    agentCliEnabled && !isT3Worker ? storedThreadSurface : "chat";
  const setThreadSurface = useCallback(
    (surface: ThreadSurface) => useThreadSurfaceStore.getState().setSurface(surfaceKey, surface),
    [surfaceKey],
  );
  const cliSessionIds = useAgentCliStore((state) =>
    (state.workspaces[surfaceKey]?.sessions ?? []).map((session) => session.terminalId).join("\n"),
  );
  const cliNeedsAttention = useAgentCliActivityStore((state) =>
    cliSessionIds.split("\n").some((id) => id !== "" && state.activity[id] === "waiting"),
  );
  const ensureThreadForCli = useCallback(
    async (agentLabel: string) => {
      const creation = queueThreadCreationRef.current;
      if (!isLocalDraftThread || !creation) return;
      const api = await environmentApi(environmentId);
      await ensureDraftThreadExists(api.orchestration, threadId, {
        ...creation,
        title: `${agentLabel} CLI`,
      });
    },
    [environmentId, isLocalDraftThread, threadId],
  );

  // If the user manually removes the Ultrathink prefix from the prompt, revert the model selection
  // to avoid being stuck in an effort mode that doesn't match the prompt content.
  useEffect(() => {
    if (selectedPromptEffort === "ultrathink" && !isClaudeUltrathinkPrompt(prompt)) {
      const nextOptions = (composerModelOptions?.[selectedProvider] ?? []).filter(
        (o) => o.value !== "ultrathink",
      );
      setComposerDraftModelSelection(
        threadId,
        makeAppModelSelection(selectedProvider, selectedModel, nextOptions),
      );
    }
  }, [
    prompt,
    selectedPromptEffort,
    composerModelOptions,
    selectedProvider,
    selectedModel,
    threadId,
    setComposerDraftModelSelection,
  ]);

  const phase = derivePhase(activeThread?.session ?? null);
  const isSendBusy = sendPhase !== "idle" || multipleDraft?.busy === true;
  const isPreparingWorktree = sendPhase === "preparing-worktree";
  const optimisticCompactionMessage = optimisticUserMessages.at(-1);
  const pendingCompactionMessage =
    isSendBusy &&
    optimisticCompactionMessage !== undefined &&
    isCompactCommandMessage(optimisticCompactionMessage)
      ? optimisticCompactionMessage
      : activeThread?.messages.findLast(isCompactCommandMessage);
  const compactRequestIsActive =
    pendingCompactionMessage !== undefined &&
    (pendingCompactionMessage.createdAt >
      (activeLatestTurn?.requestedAt ?? pendingCompactionMessage.createdAt) ||
      (activeLatestTurn?.state === "running" &&
        pendingCompactionMessage.createdAt === activeLatestTurn.requestedAt));
  const compactionSettled =
    pendingCompactionMessage !== undefined &&
    Boolean(
      activeThread?.activities.some((activity) => {
        if (
          activity.kind !== "context-compaction" &&
          activity.kind !== "provider.turn.start.failed"
        ) {
          return false;
        }
        const payload = activity.payload as { readonly requestId?: unknown } | null | undefined;
        return payload?.requestId === pendingCompactionMessage.id;
      }),
    );
  const isCompacting =
    (isSendBusy || phase === "connecting" || phase === "running") &&
    Boolean(compactRequestIsActive) &&
    !compactionSettled;
  const isWorking =
    phase === "running" || isSendBusy || isConnecting || isRevertingCheckpoint || isCompacting;
  isWorkingRef.current = isWorking;
  const activeWorkStartedAt = deriveActiveWorkStartedAt(
    activeLatestTurn,
    activeThread?.session ?? null,
    sendStartedAt,
  );
  const rawThreadActivities = activeThread?.activities ?? EMPTY_ACTIVITIES;
  const providerInstanceConfig =
    environmentSettings?.providerInstances[ProviderInstanceId.make(selectedProvider)];
  const codexInstanceConfig =
    providerInstanceConfig?.driver === "codex" ? providerInstanceConfig.config : undefined;
  const codexLaunchArgs =
    providerInstanceConfig === undefined && selectedProvider === "codex"
      ? environmentSettings?.providers.codex.launchArgs
      : codexInstanceConfig &&
          typeof codexInstanceConfig === "object" &&
          "launchArgs" in codexInstanceConfig &&
          typeof codexInstanceConfig.launchArgs === "string"
        ? codexInstanceConfig.launchArgs
        : undefined;
  const activeNoticeProviderThreadId = loadedActiveProjection
    ? (workspaceAgentContext?.thread.activeProviderThreadId ?? null)
    : null;
  const threadActivities = useMemo(
    () =>
      withoutDisabledMcpSignIns(rawThreadActivities, codexLaunchArgs, activeNoticeProviderThreadId),
    [rawThreadActivities, codexLaunchArgs, activeNoticeProviderThreadId],
  );
  const activeTaskNodes = useMemo(
    () => deriveActiveTaskNodes(threadActivities, activeLatestTurn?.turnId ?? undefined),
    [activeLatestTurn?.turnId, threadActivities],
  );
  const taskGroups = useMemo(() => deriveTaskGroups(threadActivities), [threadActivities]);
  const latestTaskDescription = useMemo(
    () => deriveLatestTaskDescription(activeTaskNodes),
    [activeTaskNodes],
  );
  const latestTurnHasToolActivity = useMemo(
    () => hasToolActivityForTurn(threadActivities, activeLatestTurn?.turnId),
    [activeLatestTurn?.turnId, threadActivities],
  );
  const pendingApprovals = useMemo(
    () => derivePendingApprovals(threadActivities),
    [threadActivities],
  );
  const pendingUserInputs = useMemo(
    () => derivePendingUserInputs(threadActivities),
    [threadActivities],
  );
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const hasPendingUserInputRef = useRef(false);
  useLayoutEffect(() => {
    hasPendingUserInputRef.current = pendingUserInputs.length > 0;
  }, [pendingUserInputs.length]);
  const environmentCapabilities =
    serverConfigQuery.data?.environment.capabilities ??
    (environmentId === undefined || serverConfig?.environment.environmentId === environmentId
      ? serverConfig?.environment.capabilities
      : undefined);
  const questionAttachmentsSupported =
    environmentCapabilities?.questionAttachments === true &&
    environmentCapabilities?.attachmentUploads === true;
  const questionAttachmentsReady = useQuestionAttachmentDrafts(
    (state) => state[projectionKey] !== undefined,
  );
  const questionAttachmentDraft = useQuestionAttachmentDrafts((state) =>
    activePendingUserInput
      ? (state[projectionKey]?.requests[activePendingUserInput.requestId] ??
        emptyQuestionAttachmentDraft)
      : emptyQuestionAttachmentDraft,
  );
  const attachedQuestionIds = useMemo(
    () =>
      new Set(
        questionAttachmentsSupported
          ? Object.entries(questionAttachmentDraft)
              .filter(([, files]) => files.length > 0)
              .map(([id]) => id)
          : [],
      ),
    [questionAttachmentDraft, questionAttachmentsSupported],
  );
  useEffect(() => {
    if (activeThreadId && isServerThread) void loadQuestionAttachments(projectionKey);
  }, [activeThreadId, isServerThread, projectionKey]);
  const attachmentDraftThreadId = environmentId
    ? scopedComposerThreadId(environmentId, threadId)
    : threadId;
  const getThreadDraftPrompt = useCallback(() => {
    const drafts = useComposerDraftStore.getState().draftsByThreadId;
    return (drafts[attachmentDraftThreadId] ?? drafts[threadId])?.prompt ?? "";
  }, [attachmentDraftThreadId, threadId]);
  useEffect(() => {
    if (!loadedActiveProjection || !questionAttachmentsReady) return;
    reconcileQuestionAttachments(projectionKey, runtimeRequests, (returned) => {
      if (returned.length === 0) return;
      const drafts = useComposerDraftStore.getState().draftsByThreadId;
      const draft = drafts[attachmentDraftThreadId] ?? drafts[threadId];
      const existingIds = new Set([
        ...(draft?.images ?? []).map(({ id }) => id),
        ...(draft?.files ?? []).map(({ id }) => id),
      ]);
      const images: ComposerImageAttachment[] = [];
      const files: ComposerFileAttachment[] = [];
      for (const attachment of returned) {
        if (existingIds.has(attachment.id)) continue;
        if (attachment.type === "image") {
          images.push({
            ...attachment,
            type: "image",
            id: ChatAttachmentId.make(attachment.id),
            previewUrl: URL.createObjectURL(attachment.file),
          });
        } else {
          files.push({ ...attachment, type: "file" });
        }
      }
      if (images.length > 0) addComposerDraftImages(threadId, images);
      if (files.length > 0) addComposerDraftFiles(threadId, files);
    });
  }, [
    addComposerDraftFiles,
    addComposerDraftImages,
    attachmentDraftThreadId,
    loadedActiveProjection,
    projectionKey,
    questionAttachmentsReady,
    runtimeRequests,
    threadId,
  ]);
  useEffect(() => {
    if (!loadedActiveProjection || isSendBusy || sendInFlightRef.current) return;
    // Sending can clear the composer optimistically. Keep the saved copies while it can roll back.
    const drafts = useComposerDraftStore.getState().draftsByThreadId;
    const draft = drafts[attachmentDraftThreadId] ?? drafts[threadId];
    retainRecoveredQuestionAttachments(
      projectionKey,
      new Set([...(draft?.images ?? []), ...(draft?.files ?? [])].map(({ id }) => id)),
    );
  }, [
    attachmentDraftThreadId,
    composerFiles,
    composerImages,
    isSendBusy,
    loadedActiveProjection,
    projectionKey,
    threadId,
  ]);
  useEffect(() => {
    if (!loadedActiveProjection || isSendBusy || sendInFlightRef.current) return;
    if (pendingUserInputs.length === 0) {
      displacedQuestionAnswersRef.current = displacedQuestionAnswersRef.current.filter(
        (entry) => entry.draftId !== attachmentDraftThreadId,
      );
    }
    const settled = runtimeRequests.filter(
      (request) =>
        request.kind === "user_input" &&
        request.status !== "pending" &&
        Object.hasOwn(pendingUserInputAnswersByRequestId, request.id),
    );
    if (settled.length === 0) return;
    const returned: PendingUserInputDraftAnswer[] = [];
    setPendingUserInputAnswersByRequestId((current) => {
      const next = { ...current };
      for (const { id, status } of settled) {
        if (!Object.hasOwn(current, id)) continue;
        if (status === "cancelled" || status === "expired") {
          returned.push(...Object.values(current[id] ?? {}));
        }
        delete next[id];
      }
      return next;
    });
    const current = getThreadDraftPrompt();
    const restored = returned.reduce(
      (value, answer) => carryDisplacedCustomAnswerIntoPrompt(value, answer.customAnswer),
      current,
    );
    if (restored !== current) setComposerDraftPrompt(threadId, restored);
    setPendingUserInputQuestionIndexByRequestId((currentIndexes) => {
      if (!settled.some(({ id }) => Object.hasOwn(currentIndexes, id))) return currentIndexes;
      const next = { ...currentIndexes };
      for (const { id } of settled) delete next[id];
      return next;
    });
  }, [
    attachmentDraftThreadId,
    getThreadDraftPrompt,
    isSendBusy,
    loadedActiveProjection,
    pendingUserInputAnswersByRequestId,
    pendingUserInputs.length,
    runtimeRequests,
    setComposerDraftPrompt,
    setPendingUserInputAnswersByRequestId,
    threadId,
  ]);
  const threadActivityStatus: WindowTitleStatus =
    pendingApprovals.length > 0
      ? "needs-approval"
      : pendingUserInputs.length > 0
        ? "needs-input"
        : isWorking
          ? "working"
          : null;
  useWindowTitle(
    activeThread && isActivePane
      ? windowTitleFor({
          threadTitle: activeThread.title,
          projectTitle: settings.screenReaderWindowTitle ? activeProject?.name : undefined,
          status: settings.screenReaderWindowTitle ? threadActivityStatus : null,
        })
      : null,
  );
  const activePendingDraftAnswers = useMemo(
    () =>
      activePendingUserInput
        ? (pendingUserInputAnswersByRequestId[activePendingUserInput.requestId] ??
          EMPTY_PENDING_USER_INPUT_ANSWERS)
        : EMPTY_PENDING_USER_INPUT_ANSWERS,
    [activePendingUserInput, pendingUserInputAnswersByRequestId],
  );
  const activePendingQuestionIndex = activePendingUserInput
    ? (pendingUserInputQuestionIndexByRequestId[activePendingUserInput.requestId] ?? 0)
    : 0;
  const activePendingProgress = useMemo(
    () =>
      activePendingUserInput
        ? derivePendingUserInputProgress(
            activePendingUserInput.questions,
            activePendingDraftAnswers,
            activePendingQuestionIndex,
            attachedQuestionIds,
          )
        : null,
    [
      activePendingDraftAnswers,
      activePendingQuestionIndex,
      activePendingUserInput,
      attachedQuestionIds,
    ],
  );
  const activePendingResolvedAnswers = useMemo(
    () =>
      activePendingUserInput
        ? buildPendingUserInputAnswers(
            activePendingUserInput.questions,
            activePendingDraftAnswers,
            attachedQuestionIds,
          )
        : null,
    [activePendingDraftAnswers, activePendingUserInput, attachedQuestionIds],
  );
  const activePendingIsResponding = activePendingUserInput
    ? respondingUserInputRequestIds.includes(activePendingUserInput.requestId)
    : false;
  const activePendingAllowsCustomAnswer =
    activePendingProgress?.activeQuestion?.allowCustomAnswer !== false;
  const activePendingQuestion = activePendingProgress?.activeQuestion;
  const canAttachToQuestion =
    questionAttachmentsSupported &&
    questionAttachmentsReady &&
    activePendingQuestion != null &&
    activePendingAllowsCustomAnswer &&
    !activePendingIsResponding &&
    pendingApprovals.length === 0;
  const activeQuestionAttachments = activePendingQuestion
    ? filesForQuestion(questionAttachmentDraft, activePendingQuestion.id)
    : [];
  const currentAttachmentTarget = JSON.stringify([
    projectionKey,
    activePendingUserInput?.requestId,
    activePendingQuestion?.id,
  ]);
  const pendingDictationOwner =
    activePendingUserInput && activePendingQuestion && activePendingAllowsCustomAnswer
      ? JSON.stringify([
          "pending-answer",
          projectionKey,
          activePendingUserInput.requestId,
          activePendingQuestion.id,
        ])
      : null;
  const pendingDictationPhase = useComposerDictationSession((snapshot) =>
    pendingDictationOwner && snapshot.ownerKey === pendingDictationOwner
      ? snapshot.state.phase
      : null,
  );
  const pendingDictationActive =
    pendingDictationPhase === "preparing" ||
    pendingDictationPhase === "recording" ||
    pendingDictationPhase === "transcribing" ||
    pendingDictationPhase === "post-processing";
  const pendingDictationScope = useRef(pendingDictationOwner);
  useLayoutEffect(() => {
    pendingDictationScope.current = pendingDictationOwner;
    return () => {
      pendingDictationScope.current = null;
    };
  }, [pendingDictationOwner]);
  const screenshotQuestionRequestId = activePendingUserInput?.requestId;
  const screenshotQuestionId = activePendingQuestion?.id;
  useLayoutEffect(() => {
    if (
      !isActivePane ||
      threadSurface !== "chat" ||
      !canAttachToQuestion ||
      !screenshotQuestionRequestId ||
      !screenshotQuestionId
    ) {
      return;
    }
    return trackQuestionScreenshotTarget(attachmentDraftThreadId, (file) => {
      const responseKey = JSON.stringify([projectionKey, screenshotQuestionRequestId]);
      if (questionResponsesInFlight.current.has(responseKey)) return false;
      const scope = useQuestionAttachmentDrafts.getState()[projectionKey];
      if (!scope) return false;
      const current = scope.requests[screenshotQuestionRequestId] ?? emptyQuestionAttachmentDraft;
      const next = addQuestionAttachments(current, screenshotQuestionId, [file]);
      if (next.error) throw new Error(next.error);
      updateQuestionAttachments(projectionKey, screenshotQuestionRequestId, () => next.draft);
      return true;
    });
  }, [
    attachmentDraftThreadId,
    canAttachToQuestion,
    isActivePane,
    projectionKey,
    screenshotQuestionId,
    screenshotQuestionRequestId,
    threadSurface,
  ]);
  const activeProposedPlan = useMemo(() => {
    if (!latestTurnSettled) {
      return null;
    }
    return findLatestProposedPlan(
      activeThread?.proposedPlans ?? [],
      activeLatestTurn?.turnId ?? null,
    );
  }, [activeLatestTurn?.turnId, activeThread?.proposedPlans, latestTurnSettled]);
  const sidebarProposedPlan = useMemo(
    () =>
      findSidebarProposedPlan({
        threads,
        latestTurn: activeLatestTurn,
        latestTurnSettled,
        threadId: activeThread?.id ?? null,
        ...(environmentId ? { environmentId } : {}),
      }),
    [activeLatestTurn, activeThread?.id, environmentId, latestTurnSettled, threads],
  );
  const issueIntake = useMemo(() => {
    for (const message of activeThread?.messages ?? []) {
      if (message.role !== "user" || !message.text.includes("Acceptance criteria")) continue;
      const issue = readIssueIntakePrompt(message.text);
      if (issue) return issue;
    }
    return null;
  }, [activeThread?.messages]);
  const activePlan = useMemo(
    () => deriveActivePlanState(threadActivities, activeLatestTurn?.turnId ?? undefined),
    [activeLatestTurn?.turnId, threadActivities],
  );
  const showPlanFollowUpPrompt =
    pendingUserInputs.length === 0 &&
    interactionMode === "plan" &&
    latestTurnSettled &&
    hasActionableProposedPlan(activeProposedPlan);
  const activePendingApproval = pendingApprovals[0] ?? null;
  const isComposerApprovalState = activePendingApproval !== null;
  useLayoutEffect(() => {
    if (isComposerApprovalState || activePendingUserInput !== null) {
      cancelComposerDictation(freshSessionKey);
    }
  }, [activePendingUserInput, freshSessionKey, isComposerApprovalState]);
  const hasComposerHeader =
    isComposerApprovalState ||
    pendingUserInputs.length > 0 ||
    (showPlanFollowUpPrompt && activeProposedPlan !== null);
  const composerFooterHasWideActions = showPlanFollowUpPrompt || phase === "running";
  const lastSyncedPendingInputRef = useRef<{
    requestId: string | null;
    questionId: string | null;
  } | null>(null);
  useEffect(() => {
    const nextCustomAnswer = activePendingProgress?.customAnswer;
    if (typeof nextCustomAnswer !== "string") {
      lastSyncedPendingInputRef.current = null;
      return;
    }
    const nextRequestId = activePendingUserInput?.requestId ?? null;
    const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
    const questionChanged =
      lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
      lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
    const textChangedExternally = promptRef.current !== nextCustomAnswer;

    lastSyncedPendingInputRef.current = {
      requestId: nextRequestId,
      questionId: nextQuestionId,
    };

    if (!questionChanged && !textChangedExternally) {
      return;
    }

    promptRef.current = nextCustomAnswer;
    const nextCursor = collapseExpandedComposerCursor(nextCustomAnswer, nextCustomAnswer.length);
    setComposerCursor(nextCursor);
    setComposerTrigger(
      detectComposerTrigger(
        nextCustomAnswer,
        expandCollapsedComposerCursor(nextCustomAnswer, nextCursor),
      ),
    );
    setComposerHighlightedItemId(null);
  }, [
    activePendingProgress?.customAnswer,
    activePendingUserInput?.requestId,
    activePendingProgress?.activeQuestion?.id,
  ]);
  useEffect(() => {
    attachmentPreviewHandoffByMessageIdRef.current = attachmentPreviewHandoffByMessageId;
  }, [attachmentPreviewHandoffByMessageId]);
  const clearAttachmentPreviewHandoffs = useCallback(() => {
    for (const timeoutId of Object.values(attachmentPreviewHandoffTimeoutByMessageIdRef.current)) {
      window.clearTimeout(timeoutId);
    }
    attachmentPreviewHandoffTimeoutByMessageIdRef.current = {};
    for (const previewUrls of Object.values(attachmentPreviewHandoffByMessageIdRef.current)) {
      for (const previewUrl of previewUrls) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    attachmentPreviewHandoffByMessageIdRef.current = {};
    setAttachmentPreviewHandoffByMessageId({});
  }, []);
  useEffect(() => {
    return () => {
      clearAttachmentPreviewHandoffs();
      for (const message of optimisticUserMessagesRef.current) {
        revokeUserMessagePreviewUrls(message);
      }
    };
  }, [clearAttachmentPreviewHandoffs]);
  const handoffAttachmentPreviews = useCallback((messageId: MessageId, previewUrls: string[]) => {
    if (previewUrls.length === 0) return;

    const previousPreviewUrls = attachmentPreviewHandoffByMessageIdRef.current[messageId] ?? [];
    for (const previewUrl of previousPreviewUrls) {
      if (!previewUrls.includes(previewUrl)) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    setAttachmentPreviewHandoffByMessageId((existing) => {
      const next = {
        ...existing,
        [messageId]: previewUrls,
      };
      attachmentPreviewHandoffByMessageIdRef.current = next;
      return next;
    });

    const existingTimeout = attachmentPreviewHandoffTimeoutByMessageIdRef.current[messageId];
    if (typeof existingTimeout === "number") {
      window.clearTimeout(existingTimeout);
    }
    attachmentPreviewHandoffTimeoutByMessageIdRef.current[messageId] = window.setTimeout(() => {
      const currentPreviewUrls = attachmentPreviewHandoffByMessageIdRef.current[messageId];
      if (currentPreviewUrls) {
        for (const previewUrl of currentPreviewUrls) {
          revokeBlobPreviewUrl(previewUrl);
        }
      }
      setAttachmentPreviewHandoffByMessageId((existing) => {
        if (!(messageId in existing)) return existing;
        const next = { ...existing };
        delete next[messageId];
        attachmentPreviewHandoffByMessageIdRef.current = next;
        return next;
      });
      delete attachmentPreviewHandoffTimeoutByMessageIdRef.current[messageId];
    }, ATTACHMENT_PREVIEW_HANDOFF_TTL_MS);
  }, []);
  const serverMessages = activeThread?.messages;
  const timelineMessages = useMemo(() => {
    const messages = serverMessages ?? [];
    const serverMessagesWithPreviewHandoff =
      Object.keys(attachmentPreviewHandoffByMessageId).length === 0
        ? messages
        : // Spread only fires for the few messages that actually changed;
          // unchanged ones early-return their original reference.
          // In-place mutation would break React's immutable state contract.
          // oxlint-disable-next-line no-map-spread
          messages.map((message) => {
            if (
              message.role !== "user" ||
              !message.attachments ||
              message.attachments.length === 0
            ) {
              return message;
            }
            const handoffPreviewUrls = attachmentPreviewHandoffByMessageId[message.id];
            if (!handoffPreviewUrls || handoffPreviewUrls.length === 0) {
              return message;
            }

            let changed = false;
            let imageIndex = 0;
            const attachments = message.attachments.map((attachment) => {
              if (attachment.type !== "image") {
                return attachment;
              }
              const handoffPreviewUrl = handoffPreviewUrls[imageIndex];
              imageIndex += 1;
              if (!handoffPreviewUrl || attachment.previewUrl === handoffPreviewUrl) {
                return attachment;
              }
              changed = true;
              return {
                ...attachment,
                previewUrl: handoffPreviewUrl,
              };
            });

            return changed ? { ...message, attachments } : message;
          });

    if (optimisticUserMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    const serverIds = new Set(serverMessagesWithPreviewHandoff.map((message) => message.id));
    const pendingMessages = optimisticUserMessages.filter((message) => !serverIds.has(message.id));
    if (pendingMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    return [...serverMessagesWithPreviewHandoff, ...pendingMessages];
  }, [serverMessages, attachmentPreviewHandoffByMessageId, optimisticUserMessages]);
  const activeEnvironmentId =
    environmentId ?? activeThread?.environmentId ?? EnvironmentId.make("local");
  const [scopedLiveHandoffSnapshot, setScopedLiveHandoffSnapshot] = useState<{
    readonly scopeKey: string;
    readonly snapshot: ThreadHandoffLiveSnapshot;
  } | null>(null);
  const handoffScopeKey = JSON.stringify([activeEnvironmentId, activeThreadId]);
  useEffect(() => {
    const subscribe = threadApi?.threadHandoff?.subscribe;
    if (!subscribe || !activeThreadId || !isServerThread) return;
    let subscribed = true;
    const unsubscribe = subscribe({ threadId: activeThreadId }, (snapshot) => {
      if (subscribed) setScopedLiveHandoffSnapshot({ scopeKey: handoffScopeKey, snapshot });
    });
    return () => {
      subscribed = false;
      unsubscribe();
    };
  }, [activeEnvironmentId, activeThreadId, handoffScopeKey, isServerThread, threadApi]);
  const liveHandoffSnapshot = resolveScopedThreadHandoffSnapshot(
    scopedLiveHandoffSnapshot,
    handoffScopeKey,
    activeThreadId,
  );
  const activeThreadHandoff = resolveThreadHandoffSnapshot(
    liveHandoffSnapshot,
    serverThread?.handoff,
  );
  const activeThreadLinkOrigin = resolveThreadLinkOriginSnapshot(
    liveHandoffSnapshot,
    serverThread?.linkOrigin,
  );
  const activeHandoffRequests =
    liveHandoffSnapshot?.requests ??
    (loadedProjectionKey === projectionKey ? projectionRef.current?.handoffRequests : undefined) ??
    [];
  const handoffSendBlockReason = threadHandoffSendBlockReason({
    handoff: activeThreadHandoff,
    linkOrigin: activeThreadLinkOrigin,
  });
  const activeThreadKey = activeThreadId
    ? scopedThreadKey(scopeThreadRef(activeEnvironmentId, activeThreadId))
    : null;
  const [observedBrowserWorkflowResultsByThread, setObservedBrowserWorkflowResultsByThread] =
    useState<ReadonlyMap<string, ReadonlyMap<string, BrowserWorkflowResultRef>>>(() => new Map());
  const surfaceRevealRequest = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      surfaceRevealRequest.current = null;
    },
    [activeThreadKey, activeProject?.id],
  );
  const [quickActionReview, setQuickActionReview] = useState<{
    threadKey: string;
    projectId: string;
    action: BrowserQuickAction;
    pause?: BrowserQuickActionRequestRef["pause"];
  } | null>(null);
  const reviewCurrentQuickAction = useCallback(
    ({ actionId, pause }: BrowserQuickActionRequestRef) => {
      if (!activeThreadId || !activeThreadKey || !activeProject?.id) return;
      const action = useWorkspaceShellStore
        .getState()
        .projectSettingsByProjectId[activeProject.id]?.browserQuickActions?.find(
          (entry) => entry.id === actionId,
        );
      if (!action) {
        toastManager.add({
          type: "error",
          title: "This Quick Action is no longer available in the project",
        });
        return;
      }
      const review = { threadKey: activeThreadKey, projectId: activeProject.id, action };
      const token = Symbol();
      surfaceRevealRequest.current = token;
      if (!pause) {
        setQuickActionReview(review);
        return;
      }
      const bridge = window.desktopBridge;
      if (!bridge || !isPrimaryEnvironment(activeEnvironmentId)) return;
      const isCurrent = () => surfaceRevealRequest.current === token;
      void revealSavedBrowserResult({
        bridge,
        environmentId: activeEnvironmentId,
        threadId: activeThreadId,
        projectId: activeProject.id,
        tabId: pause.tabId,
        profileId: pause.profileId,
        operation: "enterQuickActionPause",
        input: { actionId, pauseId: pause.pauseId },
        restoreGuest: false,
        validateUrl: (url, originalUrl) => url === originalUrl,
        invalidResultMessage: "The original paused page is no longer available.",
        isCurrent,
      })
        .then(() => {
          if (isCurrent()) setQuickActionReview({ ...review, pause });
        })
        .catch((cause: unknown) => {
          if (isCurrent())
            toastManager.add({
              type: "error",
              title: "Could not open the paused Quick Action",
              description: cause instanceof Error ? cause.message : String(cause),
            });
        });
    },
    [activeEnvironmentId, activeProject?.id, activeThreadId, activeThreadKey],
  );
  const openCurrentDeviceComparison = useCallback(
    (result: DeviceComparisonViewRef) => {
      if (activeThreadId) openDeviceComparisonResult(activeEnvironmentId, activeThreadId, result);
    },
    [activeEnvironmentId, activeThreadId],
  );
  const reviewCurrentDeviceComparison = useCallback(
    (request: DeviceAccessRequestRef) => {
      if (!activeThreadId) return;
      const token = Symbol();
      surfaceRevealRequest.current = token;
      const isCurrent = () => surfaceRevealRequest.current === token;
      void openDeviceComparisonRequest(
        activeEnvironmentId,
        activeThreadId,
        request,
        isCurrent,
      ).catch((cause: unknown) => {
        if (isCurrent())
          toastManager.add({
            type: "error",
            title: "Could not open the device access request",
            description: cause instanceof Error ? cause.message : String(cause),
          });
      });
    },
    [activeEnvironmentId, activeThreadId],
  );
  const openCurrentBrowserWorkflow = useCallback(
    (result: BrowserWorkflowResultRef) => {
      if (!activeThreadId || !activeThreadKey || !activeProject?.id) return;
      const token = Symbol();
      surfaceRevealRequest.current = token;
      const isCurrent = () => surfaceRevealRequest.current === token;
      void openSavedBrowserWorkflowResult(
        activeEnvironmentId,
        activeThreadId,
        activeProject.id,
        result,
        isCurrent,
      )
        .then((observed) => {
          if (!observed || !isCurrent() || !browserWorkflowResultSupersedes(observed, result))
            return;
          setObservedBrowserWorkflowResultsByThread((current) => {
            const previous = current.get(activeThreadKey);
            const previousResult = previous?.get(observed.workflowId);
            if (previousResult && !browserWorkflowResultSupersedes(observed, previousResult))
              return current;
            const threadResults = new Map(previous);
            threadResults.set(observed.workflowId, observed);
            const next = new Map(current);
            next.set(activeThreadKey, threadResults);
            return next;
          });
        })
        .catch((cause) => {
          if (isCurrent())
            toastManager.add({
              type: "error",
              title: "Could not open the browser result",
              description: cause instanceof Error ? cause.message : String(cause),
            });
        });
    },
    [activeEnvironmentId, activeProject?.id, activeThreadId, activeThreadKey],
  );

  const openCurrentFigmaCanvasResult = useCallback(
    (result: FigmaCanvasResultRef) => {
      if (!activeThreadId || !activeThreadKey || !activeProject?.id) return;
      const token = Symbol();
      surfaceRevealRequest.current = token;
      const isCurrent = () => surfaceRevealRequest.current === token;
      void openSavedFigmaCanvasResult(
        activeEnvironmentId,
        activeThreadId,
        activeProject.id,
        result,
        isCurrent,
      ).catch((cause: unknown) => {
        if (isCurrent())
          toastManager.add({
            type: "error",
            title: "Could not open the Figma frame",
            description: cause instanceof Error ? cause.message : String(cause),
          });
      });
    },
    [activeEnvironmentId, activeProject?.id, activeThreadId, activeThreadKey],
  );
  const openCurrentQuickActionFile = useCallback(
    ({ resultId, tabId, profileId, restorable }: BrowserQuickActionFileResultRef) => {
      const bridge = window.desktopBridge;
      if (
        !bridge ||
        !isPrimaryEnvironment(activeEnvironmentId) ||
        !activeThreadId ||
        !activeThreadKey ||
        !activeProject?.id
      )
        return;
      const token = Symbol();
      surfaceRevealRequest.current = token;
      const isCurrent = () => surfaceRevealRequest.current === token;
      void revealSavedBrowserResult({
        bridge,
        environmentId: activeEnvironmentId,
        threadId: activeThreadId,
        projectId: activeProject.id,
        tabId,
        profileId,
        operation: "enterQuickActionFileResult",
        input: { resultId },
        restoreGuest: restorable === true,
        validateUrl: (url, originalUrl) =>
          url === originalUrl || (restorable === true && browserQuickActionPage(url)?.href === url),
        invalidResultMessage: "The browser did not confirm the verified file.",
        isCurrent,
      }).catch((cause: unknown) => {
        if (isCurrent())
          toastManager.add({
            type: "error",
            title: "Could not open the verified file",
            description: cause instanceof Error ? cause.message : String(cause),
          });
      });
    },
    [activeEnvironmentId, activeProject?.id, activeThreadId, activeThreadKey],
  );

  const activeLimit =
    isServerThread && !isT3Worker && !isWorking && threadSurface !== "cli" && threadApi
      ? activeThread?.usageLimit
      : null;
  const workLogEntries = useMemo(
    () => deriveWorkLogEntries(withoutActiveLimitError(threadActivities, activeLimit), undefined),
    [threadActivities, activeLimit],
  );
  const timelineEntries = useIncrementalTimelineEntries(activeThreadKey, {
    messages: timelineMessages,
    plans: activeThread?.proposedPlans,
    work: workLogEntries,
    tasks: taskGroups,
  });

  const threadDetailLoading =
    loadedProjectionKey !== projectionKey &&
    !isLocalDraftThread &&
    !activeThread?.error &&
    !localDraftError &&
    timelineEntries.length === 0 &&
    Boolean(activeThreadId);

  const cachedEntries =
    threadDetailLoading && cachedHistory?.key === projectionKey ? cachedHistory.entries : null;
  const displayedTimeline = resolveThreadSwitchTimeline({
    loading: threadDetailLoading,
    activeThreadKey,
    nextEntries: timelineEntries,
    rememberedForActive:
      cachedEntries ?? peekRememberedThreadTimeline<typeof timelineEntries>(activeThreadKey),
  });
  const displayedTimelineKey = displayedTimeline.displayThreadKey ?? activeThreadKey;
  const holdingPreviousThread = isPaintOnlyThreadTimeline(
    displayedTimeline.displayThreadKey,
    activeThreadKey,
  );
  const paintOnlyDisplayedTimeline = holdingPreviousThread || cachedEntries !== null;
  const heldPaintContext = holdingPreviousThread
    ? peekHeldThreadTimeline<typeof timelineEntries>()
    : null;
  const zenResponseRunning = phase === "running" || phase === "connecting";
  const zenActiveRunId = activeThread?.activeRunId ?? null;
  const visibleTimeline = useMemo(
    () =>
      visibleChatTimeline(
        displayedTimeline.entries,
        threadActivities,
        findOpen || citationRequest || paintOnlyDisplayedTimeline
          ? "showAll"
          : settings.toolCallVisibility,
        zenResponseRunning ? { runId: zenActiveRunId } : null,
      ),
    [
      displayedTimeline.entries,
      zenResponseRunning,
      zenActiveRunId,
      threadActivities,
      findOpen,
      citationRequest,
      paintOnlyDisplayedTimeline,
      settings.toolCallVisibility,
    ],
  );
  const hasTimelineEntries = visibleTimeline.length > 0;
  const hasConversationHistory = hasTimelineEntries || activeLatestTurn !== null;
  const baseComposerPlaceholder = resolveBaseComposerPlaceholder({
    hasConversationHistory,
    phase,
  });
  const { turnDiffSummaries } = useTurnDiffSummaries(activeThread);
  const turnDiffSummaryByAssistantMessageId = useMemo(() => {
    const byMessageId = new Map<MessageId, TurnDiffSummary>();
    for (const summary of turnDiffSummaries) {
      if (!summary.assistantMessageId) continue;
      byMessageId.set(summary.assistantMessageId, summary);
    }
    return byMessageId;
  }, [turnDiffSummaries]);
  const revertTurnCountByUserMessageId = useMemo(() => {
    const byMessage = new Map<MessageId, number>();
    if (loadedActiveProjection) {
      for (const [messageId, target] of rewindTargets) {
        byMessage.set(messageId, target.checkpoint.appRunOrdinal ?? 0);
      }
    }
    return byMessage;
  }, [loadedActiveProjection, rewindTargets]);

  const completionSummary = useMemo(() => {
    if (!latestTurnSettled) return null;
    if (!activeLatestTurn?.startedAt) return null;
    if (!activeLatestTurn.completedAt) return null;
    if (!latestTurnHasToolActivity) return null;

    const elapsed = formatElapsed(activeLatestTurn.startedAt, activeLatestTurn.completedAt);
    return elapsed ? `Worked for ${elapsed}` : null;
  }, [
    activeLatestTurn?.completedAt,
    activeLatestTurn?.startedAt,
    latestTurnHasToolActivity,
    latestTurnSettled,
  ]);
  const completionDividerBeforeEntryId = useMemo(() => {
    if (!latestTurnSettled) return null;
    if (!activeLatestTurn?.startedAt) return null;
    if (!activeLatestTurn.completedAt) return null;
    if (!completionSummary) return null;

    const turnStartedAt = Date.parse(activeLatestTurn.startedAt);
    const turnCompletedAt = Date.parse(activeLatestTurn.completedAt);
    if (Number.isNaN(turnStartedAt)) return null;
    if (Number.isNaN(turnCompletedAt)) return null;

    let inRangeMatch: string | null = null;
    let fallbackMatch: string | null = null;
    for (const timelineEntry of timelineEntries) {
      if (timelineEntry.kind !== "message") continue;
      if (timelineEntry.message.role !== "assistant") continue;
      const messageAt = Date.parse(timelineEntry.message.createdAt);
      if (Number.isNaN(messageAt) || messageAt < turnStartedAt) continue;
      fallbackMatch = timelineEntry.id;
      if (messageAt <= turnCompletedAt) {
        inRangeMatch = timelineEntry.id;
      }
    }
    return inRangeMatch ?? fallbackMatch;
  }, [
    activeLatestTurn?.completedAt,
    activeLatestTurn?.startedAt,
    completionSummary,
    latestTurnSettled,
    timelineEntries,
  ]);
  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.cwd },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeProviderStatus = useMemo(
    () => getProviderSnapshot(providerStatuses, selectedProvider) ?? null,
    [selectedProvider, providerStatuses],
  );
  const activeDriver =
    activeProviderStatus?.driver ?? providerInstanceConfig?.driver ?? selectedProvider;
  const planUnavailable = planRestriction(
    activeDriver,
    multipleDraft?.selections,
    providerStatuses,
    translate,
  );
  const planConflict = interactionMode === "plan" ? planUnavailable : undefined;
  const supportedRuntimeModes = draftSupportedRuntimeModes(
    activeProviderStatus?.supportedRuntimeModes,
    multipleDraft?.selections,
    providerStatuses,
  );
  const permissionProvider = multipleDraft?.selections.length
    ? providerStatuses.find(
        (provider) => provider.instanceId === multipleDraft.selections[0]?.instanceId,
      )
    : activeProviderStatus;
  const permissionRestrictions = useProviderRuntimeModeLimits(
    runtimeModeTarget(
      environmentId ?? activeThread?.environmentId,
      permissionProvider?.enabled && permissionProvider.driver === "claudeAgent"
        ? permissionProvider.instanceId
        : undefined,
      gitCwd,
      multipleDraft?.selections,
    ),
  );
  const prefersCodexComputer =
    !isT3Worker &&
    settings.computerUsePreferredProvider === "codex" &&
    (activeProviderStatus?.driver ?? providerInstanceConfig?.driver ?? selectedProvider) ===
      "codex";
  const lastComputerRequest =
    prefersCodexComputer &&
    settings.computerUseEnabled &&
    interactionMode !== "plan" &&
    !composerDraft.hasTrimmedPrompt &&
    !composerFiles.length &&
    !composerImages.length &&
    !isSendBusy &&
    activeLatestTurn?.state !== "interrupted" &&
    activeLatestTurn?.state !== "error" &&
    activeThread?.session?.status !== "error" &&
    activeThread?.session?.orchestrationStatus !== "interrupted"
      ? activeThread?.messages.findLast((message) => message.role === "user")
      : undefined;
  const lastComputerRequestId =
    lastComputerRequest &&
    (!activeThread?.activeRunId ||
      !activeThread.activeRunUserMessageId ||
      activeThread.activeRunUserMessageId === lastComputerRequest.id) &&
    workspaceAgentAction(lastComputerRequest.text) === "computer"
      ? lastComputerRequest.id
      : undefined;
  const goalProjection =
    loadedActiveProjection && activeThread?.goal ? projectionRef.current : null;
  const goalOwner = goalProjection?.providerThreads.find(
    (providerThread) =>
      providerThread.id === goalProjection.thread.activeProviderThreadId &&
      providerThread.goal != null,
  );
  const goalModelSelection = goalOwner
    ? activeThread?.modelSelection.instanceId === goalOwner.providerInstanceId
      ? activeThread.modelSelection
      : goalProjection?.runs.findLast((run) => run.providerThreadId === goalOwner.id)
          ?.modelSelection
    : undefined;
  const selectedProviderSkills = useMemo(() => {
    if (!activeProviderStatus) return EMPTY_PROVIDER_SKILLS;
    return resolveProviderSkillsForCwd(activeProviderStatus, gitCwd);
  }, [activeProviderStatus, gitCwd]);
  const findSkills = useMemo(
    () =>
      selectedProviderSkills.map(({ name, displayName }) =>
        displayName ? { name, displayName } : { name },
      ),
    [selectedProviderSkills],
  );
  const findHistory = useMemo<ChatFindHistory | undefined>(() => {
    if (!environmentId || !activeThreadId || !isServerThread) return undefined;
    return {
      search: async (query, signal, onProgress) => {
        const api = await environmentApi(environmentId);
        signal.throwIfAborted();
        return api.orchestration.searchThread(
          {
            threadId: activeThreadId,
            query,
            includePlans: true,
            ...(findSkills.length ? { skills: findSkills } : {}),
            ...(gitCwd ? { cwd: gitCwd } : {}),
            ...(activeProject?.cwd ? { workspaceRoot: activeProject.cwd } : {}),
          },
          { signal, ...(onProgress ? { onProgress } : {}) },
        );
      },
      context: async (match, signal) => {
        const api = await environmentApi(environmentId);
        signal.throwIfAborted();
        return api.orchestration.getThreadFindContext(
          {
            threadId: activeThreadId,
            sourceThreadId: match.sourceThreadId,
            sourceItemId: match.sourceItemId,
            includePlans: true,
          },
          { signal },
        );
      },
    };
  }, [activeProject?.cwd, activeThreadId, environmentId, findSkills, gitCwd, isServerThread]);
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProject?.cwd ?? undefined;
  useLayoutEffect(() => {
    if (
      threadDetailLoading ||
      !activeThread ||
      timelineEntries.length === 0 ||
      timelineHasEphemeralPreviewUrls(timelineEntries)
    ) {
      return;
    }
    rememberReadyThreadTimeline({
      threadKey: activeThreadKey,
      entries: timelineEntries,
      markdownCwd: gitCwd ?? null,
      skills: selectedProviderSkills,
      workspaceRoot: activeWorkspaceRoot ?? null,
    });
  }, [
    activeThread,
    activeThreadKey,
    activeWorkspaceRoot,
    gitCwd,
    selectedProviderSkills,
    threadDetailLoading,
    timelineEntries,
  ]);
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery = composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const isPathTrigger = composerTriggerKind === "path";
  const [debouncedPathQuery, composerPathQueryDebouncer] = useDebouncedValue(
    pathTriggerQuery,
    { wait: COMPOSER_PATH_QUERY_DEBOUNCE_MS },
    (debouncerState) => ({ isPending: debouncerState.isPending }),
  );
  const effectivePathQuery = pathTriggerQuery.length > 0 ? debouncedPathQuery : "";
  const branchesQuery = useQuery(
    gitBranchesQueryOptions(isT3Worker ? null : gitCwd, activeProject?.environmentId),
  );
  const t3ProjectCwd = isT3Worker ? activeProject?.cwd : undefined;
  const t3ProjectStatus = useQuery({
    queryKey: ["t3-project-status", environmentId, t3ProjectCwd],
    enabled: Boolean(threadApi && t3ProjectCwd),
    queryFn: () => {
      if (!threadApi || !t3ProjectCwd) throw new Error("The T3 project is unavailable.");
      return threadApi.vcs.refreshStatus({ cwd: t3ProjectCwd });
    },
    staleTime: 15_000,
  });
  const workspaceFoldersOptions = projectWorkspaceFoldersQueryOptions({
    projectId: isLocalDraftThread && !isT3Worker ? (activeProject?.id ?? null) : null,
    environmentId: activeProject?.environmentId,
  });
  const workspaceFoldersQuery = useQuery(workspaceFoldersOptions);
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const availableEditors = serverConfigQuery.data?.availableEditors ?? EMPTY_AVAILABLE_EDITORS;
  const modelOptionsByProvider = useMemo(() => {
    const result: Partial<
      Record<ProviderPickerKind, ReadonlyArray<{ slug: string; name: string }>>
    > = {};
    for (const snapshot of providerStatuses) {
      if (!snapshot.enabled || snapshot.capabilities?.agentSessions === "unsupported") continue;
      result[snapshot.instanceId as ProviderPickerKind] = getAppModelOptions(
        modelSettings,
        providerStatuses,
        snapshot.instanceId,
      );
    }
    return result;
  }, [providerStatuses, modelSettings]);
  const selectedModelForPickerWithCustomFallback = useMemo(() => {
    const currentOptions = modelOptionsByProvider[selectedProvider] ?? [];
    return currentOptions.some((option) => option.slug === selectedModelForPicker)
      ? selectedModelForPicker
      : (normalizeModelSlug(selectedModelForPicker, selectedProvider) ?? selectedModelForPicker);
  }, [modelOptionsByProvider, selectedModelForPicker, selectedProvider]);
  const supportedMentionProviderDrivers = useMemo(
    () =>
      new Set<ProviderDriverKind>(
        AVAILABLE_PROVIDER_OPTIONS.map((option) => option.value as ProviderDriverKind),
      ),
    [],
  );
  const mentionableModelOptions = useMemo(
    () => deriveMentionableModelOptions(providerStatuses, supportedMentionProviderDrivers),
    [providerStatuses, supportedMentionProviderDrivers],
  );
  const modelMentionChipLabels = useMemo(
    () => buildComposerModelChipLabels(mentionableModelOptions),
    [mentionableModelOptions],
  );
  const searchableModelOptions = useMemo(
    () =>
      providerStatuses.flatMap((snapshot) => {
        const provider = snapshot.instanceId as ProviderPickerKind;
        const providerLabel = snapshot.displayName?.trim() || snapshot.instanceId;
        return (modelOptionsByProvider[provider] ?? []).map(({ slug, name }) => ({
          provider,
          providerLabel,
          slug,
          name,
          searchSlug: slug.toLowerCase(),
          searchName: name.toLowerCase(),
          searchProvider: (providerLabel + " " + provider).toLowerCase(),
        }));
      }),
    [providerStatuses, modelOptionsByProvider],
  );
  const providerStatusBannerKey = getProviderStatusBannerKey(activeProviderStatus);
  const [dismissedProviderStatusBannerKey, setDismissedProviderStatusBannerKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (providerStatusBannerKey === null && dismissedProviderStatusBannerKey !== null) {
      setDismissedProviderStatusBannerKey(null);
    }
  }, [dismissedProviderStatusBannerKey, providerStatusBannerKey]);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    dismissedProviderStatusBannerKey,
  )
    ? activeProviderStatus
    : null;
  const manualCompactionProviderAvailable = useMemo(() => {
    if (!activeProviderStatus) return false;
    return (
      providerSupportsManualCompaction(activeProviderStatus) ||
      activeProviderStatus.driver === "codex" ||
      activeProviderStatus.driver === "claudeAgent" ||
      activeProviderStatus.driver === "opencode"
    );
  }, [activeProviderStatus]);

  const activeThreadHasConversation =
    activeThread?.messages.some(
      (message) => message.role === "user" && !isCompactCommandMessage(message),
    ) ?? false;
  const activeThreadHasCompactableConversation =
    currentContextStartRunId === undefined
      ? activeThreadHasConversation
      : (workspaceAgentContext?.runs.some(
          (run) => run.contextStartRunId === currentContextStartRunId && run.startedAt !== null,
        ) ?? false);

  const freshSessionAvailable =
    isServerThread &&
    environmentCapabilities?.freshContext === true &&
    activeThreadHasConversation &&
    pendingApprovals.length === 0 &&
    pendingUserInputs.length === 0 &&
    !showPlanFollowUpPrompt;
  const compactThreadUnavailable =
    !activeThread ||
    !activeThreadHasCompactableConversation ||
    !activeProject ||
    !isServerThread ||
    !manualCompactionProviderAvailable ||
    isRevertingCheckpoint ||
    phase === "running" ||
    isSendBusy ||
    isConnecting ||
    isCompacting ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0 ||
    showPlanFollowUpPrompt;
  const compactDisabled = compactThreadUnavailable || freshSessionArmed || Boolean(planConflict);
  const compactDisabledReason =
    planConflict ??
    (compactDisabled
      ? freshSessionArmed
        ? "Keep the current session before compacting"
        : !activeProject
          ? "Choose a project before compacting"
          : !manualCompactionProviderAvailable
            ? "Compaction is unavailable for this provider"
            : !activeThreadHasCompactableConversation
              ? "Start a conversation before compacting"
              : "Compacting is unavailable right now"
      : null);
  const quotaMachineId = environmentId ?? activeThread?.environmentId;
  const remoteQuotaConfig = useAtomValue(remoteEnvironmentConfigsAtom, (configs) =>
    quotaMachineId ? configs.get(quotaMachineId) : undefined,
  );
  const quotaConfig = isPrimaryEnvironment(quotaMachineId)
    ? (serverConfig ?? serverConfigQuery.data)
    : remoteQuotaConfig;
  const usageLimitSources = quotaConfig?.usageLimitSources;
  const quotaInstances = quotaConfig?.settings.providerInstances;
  const offersUsageLimits =
    activeProviderStatus !== null &&
    hasProviderUsageLimits(
      activeProviderStatus.driver,
      providerStatuses,
      usageLimitSources ?? [],
      activeProviderStatus.instanceId,
      selectedModel,
      quotaInstances,
    );
  const [usageReport, setUsageReport] = useState<{ key: string; report: UsageLimitsReport } | null>(
    null,
  );
  const showUsageLimits = useCallback(() => {
    if (!activeProviderStatus) return false;
    const report = collectProviderUsageLimits(
      activeProviderStatus.instanceId,
      providerStatuses,
      usageLimitSources ?? [],
      Date.now(),
      selectedModel,
      quotaInstances,
    );
    if (!report) return false;
    setUsageReport({ key: projectionKey, report });
    return true;
  }, [
    activeProviderStatus,
    projectionKey,
    providerStatuses,
    usageLimitSources,
    selectedModel,
    quotaInstances,
  ]);
  const selectedProviderSlashCommands = useMemo(() => {
    if (!activeProviderStatus) return EMPTY_PROVIDER_SLASH_COMMANDS;
    return resolveProviderSlashCommandsForCwd(activeProviderStatus, gitCwd);
  }, [activeProviderStatus, gitCwd]);
  const workspaceProviderRefreshRef = useRef<{
    key: string;
    inFlight: boolean;
    retryAfter: number;
  } | null>(null);
  const hadWorkspaceProviderSnapshotRef = useRef(false);
  useEffect(() => {
    if (!threadApi || !activeProviderStatus || !gitCwd || !activeProviderStatus.enabled) return;
    const hasWorkspaceSnapshot = Boolean(
      activeProviderStatus.workspaceSnapshots?.some((snapshot) => snapshot.cwd === gitCwd),
    );
    if (hadWorkspaceProviderSnapshotRef.current && !hasWorkspaceSnapshot) {
      workspaceProviderRefreshRef.current = null;
    }
    hadWorkspaceProviderSnapshotRef.current = hasWorkspaceSnapshot;
    if (hasWorkspaceSnapshot) {
      return;
    }
    const key = `${activeProviderStatus.instanceId}:${gitCwd}`;
    const previousRefresh = workspaceProviderRefreshRef.current;
    if (
      previousRefresh?.key === key &&
      (previousRefresh.inFlight || previousRefresh.retryAfter > Date.now())
    ) {
      return;
    }
    workspaceProviderRefreshRef.current = { key, inFlight: true, retryAfter: 0 };
    void threadApi.server
      .refreshProviders({ instanceId: activeProviderStatus.instanceId, cwd: gitCwd })
      .then((payload) => {
        queryClient.setQueryData(
          serverQueryKeys.config(environmentId),
          (current: typeof serverConfigQuery.data) =>
            current ? { ...current, providers: payload.providers } : current,
        );
        const refreshed = payload.providers
          .find((provider) => provider.instanceId === activeProviderStatus.instanceId)
          ?.workspaceSnapshots?.some((snapshot) => snapshot.cwd === gitCwd);
        if (workspaceProviderRefreshRef.current?.key === key) {
          workspaceProviderRefreshRef.current = refreshed
            ? { key, inFlight: false, retryAfter: Number.POSITIVE_INFINITY }
            : { key, inFlight: false, retryAfter: Date.now() + 30_000 };
        }
      })
      .catch(() => {
        if (workspaceProviderRefreshRef.current?.key === key) {
          workspaceProviderRefreshRef.current = {
            key,
            inFlight: false,
            retryAfter: Date.now() + 30_000,
          };
        }
      });
  }, [activeProviderStatus, gitCwd, queryClient, serverConfigQuery.data, threadApi, environmentId]);
  const workspaceEntriesQuery = useQuery(
    projectSearchEntriesQueryOptions({
      environmentId: activeProject?.environmentId,
      cwd: gitCwd,
      query: effectivePathQuery,
      enabled: isPathTrigger,
      limit: 80,
    }),
  );
  const workspaceEntries = workspaceEntriesQuery.data?.entries ?? EMPTY_PROJECT_ENTRIES;
  const composerPullRequests = useComposerPullRequests({
    environmentId: activeProject?.environmentId ?? environmentId,
    projectId: activeProject?.id,
    repositoryKey: activeProject?.repositoryIdentity?.canonicalKey,
    query: composerTrigger?.kind === "pull-request" ? composerTrigger.query : null,
  });
  const referenceEnvironmentId = environmentId ?? activeProject?.environmentId;
  const composerMenuItems = useMemo<ComposerCommandItem[]>(() => {
    if (!composerTrigger) return [];
    const atActionStart = !isT3Worker && atWorkspaceActionStart(prompt, composerTrigger.rangeStart);
    if (composerTrigger.kind === "path") {
      const actionItems = atActionStart ? workspaceActionItems("@", composerTrigger.query) : [];
      const relayItems: ComposerCommandItem[] = "relay".startsWith(
        composerTrigger.query.trim().toLowerCase(),
      )
        ? [
            {
              id: "relay:notebook",
              type: "relay",
              label: "Relay",
              description: "Text your notebook: to-dos, reminders, context",
            },
          ]
        : [];
      const files = workspaceEntries.map(
        (entry): ComposerCommandItem => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path",
          path: entry.path,
          pathKind: entry.kind,
          label: basenameOfPath(entry.path),
          description: entry.path.includes("/")
            ? entry.path.substring(0, entry.path.lastIndexOf("/"))
            : "",
        }),
      );
      const modelMentions: ComposerCommandItem[] = rankComposerModelMentions(
        mentionableModelOptions,
        composerTrigger.query,
        (option) => ({
          name: option.name,
          ...(option.shortName ? { shortName: option.shortName } : {}),
          ...(option.subProvider ? { subProvider: option.subProvider } : {}),
          slug: option.slug,
          instanceId: option.instanceId,
          provider: option.driverKind,
          providerLabel: option.providerLabel,
        }),
      ).map(
        ({
          instanceId,
          driverKind,
          providerLabel,
          accentColor,
          showInstanceBadge,
          slug,
          name,
        }) => ({
          id: `model:${instanceId}:${slug}`,
          type: "model",
          instanceId,
          provider: driverKind as ProviderPickerKind,
          driverKind,
          providerDisplayName: providerLabel,
          accentColor,
          showInstanceBadge,
          model: slug as ModelSlug,
          label: name,
          description: `${providerLabel} · ${slug}`,
        }),
      );
      if (!referenceEnvironmentId) {
        return [
          ...actionItems,
          ...relayItems,
          ...files.slice(0, 5),
          ...modelMentions,
          ...files.slice(5),
        ];
      }
      const query = composerTrigger.query.trim().toLowerCase();
      const conversations = threads
        .filter(
          (thread) =>
            thread.id !== threadId &&
            thread.environmentId === referenceEnvironmentId &&
            !thread.isSideChat &&
            !thread.isTeammate &&
            (query.length > 0
              ? thread.title.toLowerCase().includes(query) ||
                thread.id.toLowerCase().includes(query)
              : thread.archivedAt === null),
        )
        .sort(
          (left, right) =>
            Number(right.projectId === activeProjectId) -
              Number(left.projectId === activeProjectId) ||
            (right.updatedAt ?? right.createdAt).localeCompare(left.updatedAt ?? left.createdAt),
        )
        .slice(0, 8)
        .map(
          (thread): ComposerCommandItem => ({
            id: `thread:${thread.id}`,
            type: "thread",
            label: thread.title || "Untitled conversation",
            description: thread.archivedAt ? "Archived conversation" : "Conversation",
            replacement: composerThreadReference(referenceEnvironmentId, thread.id, thread.title),
          }),
        );
      return [
        ...actionItems,
        ...relayItems,
        ...files.slice(0, 5),
        ...conversations,
        ...modelMentions,
        ...files.slice(5),
      ];
    }

    if (composerTrigger.kind === "pull-request") {
      return composerPullRequests.matches.flatMap((pullRequest) => {
        const replacement = composerPullRequestLink(pullRequest);
        return replacement === null
          ? []
          : [
              {
                id: `pull-request:${pullRequest.number}`,
                type: "pull-request" as const,
                replacement,
                query: composerTrigger.query,
                label: `#${pullRequest.number}`,
                description: pullRequest.title,
              },
            ];
      });
    }

    if (composerTrigger.kind === "slash-command") {
      const slashCommandItems = [
        ...(freshSessionAvailable
          ? ([
              {
                id: "slash:clear",
                type: "slash-command",
                command: "clear",
                label: "/clear",
                description: "Start a fresh session and keep earlier messages visible",
              },
            ] as const)
          : []),
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: "Switch response model for this thread",
        },
        ...(isT3Worker
          ? []
          : ([
              {
                id: "slash:overmind",
                type: "slash-command",
                command: "overmind",
                label: "/overmind",
                description: "Plan a big goal and run it as parallel sub-threads",
              },
            ] as const)),
        ...(compact || isT3Worker
          ? []
          : [
              {
                id: "slash:side",
                type: "slash-command" as const,
                command: "side" as const,
                label: "/side",
                description: "Ask about this thread without adding to it",
              },
              {
                id: "slash:btw",
                type: "slash-command" as const,
                command: "btw" as const,
                label: "/btw",
                description: "Same as /side",
              },
            ]),
        ...(planUnavailable
          ? []
          : [
              {
                id: "slash:plan",
                type: "slash-command" as const,
                command: "plan" as const,
                label: "/plan",
                description: "Switch this thread into plan mode",
              },
            ]),
        {
          id: "slash:default",
          type: "slash-command",
          command: "default",
          label: "/default",
          description: "Switch this thread back to normal chat mode",
        },
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const skills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        settings.showSkillsInSlashMenu,
      );
      const providerCommands = getProviderSlashCommandsForSlashMenu(
        offersUsageLimits
          ? [
              ...selectedProviderSlashCommands.filter(
                (command) => command.name !== USAGE_LIMITS_COMMAND.name,
              ),
              USAGE_LIMITS_COMMAND,
            ]
          : selectedProviderSlashCommands,
        skills,
      )
        .filter((command) => {
          const name = command.name.toLowerCase();
          return (
            name !== "clear" &&
            (name !== "compact" || !compactDisabled) &&
            (name !== "plan" || !planUnavailable)
          );
        })
        .map((command) => ({
          id: `provider-slash-command:${selectedProvider}:${command.name}`,
          type: "provider-slash-command" as const,
          command,
          label: `/${command.name}`,
          description: command.description ?? command.input?.hint ?? "Run provider command",
        }));
      const skillItems = skills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        skill,
        label: `/skill:${skill.name}`,
        description: skill.shortDescription ?? skill.description ?? "Run provider skill",
      }));
      return searchSlashCommandItems(
        [
          ...(atActionStart ? workspaceActionItems("/", composerTrigger.query) : []),
          ...slashCommandItemsForPromptPosition(
            [...slashCommandItems, ...providerCommands, ...skillItems],
            composerTrigger.rangeStart === 0,
          ),
        ],
        composerTrigger.query,
      );
    }

    if (composerTrigger.kind === "skill") {
      const skills = searchProviderSkills(selectedProviderSkills, composerTrigger.query);
      return skills.map((skill: ServerProviderSkill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description: skill.shortDescription ?? skill.description ?? "Run provider skill",
      }));
    }

    return searchableModelOptions
      .filter(({ searchSlug, searchName, searchProvider }) => {
        const query = composerTrigger.query.trim().toLowerCase();
        if (!query) return true;
        return (
          searchSlug.includes(query) || searchName.includes(query) || searchProvider.includes(query)
        );
      })
      .map(({ provider, providerLabel, slug, name }) => ({
        id: `model:${provider}:${slug}`,
        type: "model",
        provider,
        model: slug,
        label: name,
        description: `${providerLabel} · ${slug}`,
      }));
  }, [
    activeProjectId,
    composerPullRequests.matches,
    composerTrigger,
    compact,
    compactDisabled,
    planUnavailable,
    freshSessionAvailable,
    isT3Worker,
    mentionableModelOptions,
    offersUsageLimits,
    prompt,
    referenceEnvironmentId,
    settings.showSkillsInSlashMenu,
    searchableModelOptions,
    selectedProvider,
    selectedProviderSkills,
    selectedProviderSlashCommands,
    threadId,
    threads,
    workspaceEntries,
  ]);
  const composerMenuOpen = Boolean(composerTrigger);
  const activeComposerMenuItem = useMemo(
    () =>
      composerMenuItems.find((item) => item.id === composerHighlightedItemId) ??
      composerMenuItems[0] ??
      null,
    [composerHighlightedItemId, composerMenuItems],
  );
  composerMenuOpenRef.current = composerMenuOpen;
  composerMenuItemsRef.current = composerMenuItems;
  activeComposerMenuItemRef.current = activeComposerMenuItem;
  const nonPersistedComposerImageIdSet = useMemo(
    () => new Set(nonPersistedComposerImageIds),
    [nonPersistedComposerImageIds],
  );
  const activeProjectCwd = activeProject?.cwd ?? null;
  const threadTerminalRuntimeEnv = useMemo(() => {
    if (!activeProjectCwd) return {};
    return projectScriptRuntimeEnv({
      project: {
        cwd: activeProjectCwd,
      },
      worktreePath: activeThreadWorktreePath,
    });
  }, [activeProjectCwd, activeThreadWorktreePath]);
  // Default true while loading to avoid toolbar flicker.
  const isGitRepo =
    (isT3Worker ? t3ProjectStatus.data?.isRepo : branchesQuery.data?.isRepo) ?? true;
  const projectIsRepository = workspaceFoldersQuery.data?.projectIsRepository ?? isGitRepo;
  const worktreeRepositories = resolveWorktreeRepositories(
    workspaceFoldersQuery.data?.folders,
    activeProject?.cwd,
    draftThread?.worktreeRepositoryPaths,
  );
  const terminalToggleShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.toggle"),
    [keybindings],
  );
  const threadSurfaceShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "thread.toggleSurface"),
    [keybindings],
  );
  const splitTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.split"),
    [keybindings],
  );
  const newTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.new"),
    [keybindings],
  );
  const closeTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.close"),
    [keybindings],
  );
  const diffPanelShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "diff.toggle"),
    [keybindings],
  );
  const onToggleDiff = useCallback(() => {
    if (propOnToggleDiff) {
      propOnToggleDiff();
      return;
    }
    // The diff panel is a full Agents-tab feature driven by route search params.
    // The compact side chat has no diff route, so don't navigate the app there.
    if (compact || !environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
      replace: true,
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return diffOpen ? { ...rest, diff: undefined } : { ...rest, diff: "1" };
      },
    });
  }, [compact, diffOpen, environmentId, navigate, propOnToggleDiff, threadId]);

  const envLocked = Boolean(
    activeThread &&
    (activeThread.messages.length > 0 ||
      (activeThread.session !== null && activeThread.session.status !== "closed")),
  );
  const activeTerminalGroup =
    terminalState.terminalGroups.find(
      (group) => group.id === terminalState.activeTerminalGroupId,
    ) ??
    terminalState.terminalGroups.find((group) =>
      group.terminalIds.includes(terminalState.activeTerminalId),
    ) ??
    null;
  const hasReachedSplitLimit =
    (activeTerminalGroup?.terminalIds.length ?? 0) >= MAX_TERMINALS_PER_GROUP;
  const setThreadError = useCallback(
    (targetThreadId: ThreadId | null, error: string | null) => {
      if (!targetThreadId) return;
      if (
        threads.some(
          (thread) =>
            thread.id === targetThreadId &&
            (environmentId === undefined || thread.environmentId === environmentId),
        )
      ) {
        setStoreThreadError(targetThreadId, error, environmentId);
        return;
      }
      setLocalDraftErrorsByThreadId((existing) => {
        if ((existing[targetThreadId] ?? null) === error) {
          return existing;
        }
        return {
          ...existing,
          [targetThreadId]: error,
        };
      });
    },
    [environmentId, setStoreThreadError, threads],
  );

  const focusComposer = useCallback(() => {
    composerEditorRef.current?.focusAtEnd();
  }, []);
  const scheduleComposerFocus = useCallback(() => {
    window.requestAnimationFrame(() => {
      focusComposer();
    });
  }, [focusComposer]);
  const addTerminalContextToDraft = useCallback(
    (selection: TerminalContextSelection) => {
      if (!activeThread) {
        return;
      }
      const snapshot = composerEditorRef.current?.readSnapshot() ?? {
        value: promptRef.current,
        cursor: composerCursorRef.current,
        expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursorRef.current),
        terminalContextIds: composerTerminalContexts.map((context) => context.id),
      };
      const insertion = insertInlineTerminalContextPlaceholder(
        snapshot.value,
        snapshot.expandedCursor,
      );
      const nextCollapsedCursor = collapseExpandedComposerCursor(
        insertion.prompt,
        insertion.cursor,
      );
      const inserted = insertComposerDraftTerminalContext(
        activeThread.id,
        insertion.prompt,
        {
          id: randomUUID(),
          threadId: activeThread.id,
          createdAt: new Date().toISOString(),
          ...selection,
        },
        insertion.contextIndex,
      );
      if (!inserted) {
        return;
      }
      promptRef.current = insertion.prompt;
      setComposerCursor(nextCollapsedCursor);
      setComposerTrigger(detectComposerTrigger(insertion.prompt, insertion.cursor));
      window.requestAnimationFrame(() => {
        composerEditorRef.current?.focusAt(nextCollapsedCursor);
      });
    },
    [activeThread, composerTerminalContexts, insertComposerDraftTerminalContext, setComposerCursor],
  );
  const readDictationDraft = useCallback(() => {
    const snapshot = composerEditorRef.current?.readSnapshot();
    const text = snapshot?.value ?? promptRef.current;
    const cursor =
      snapshot?.expandedCursor ??
      expandCollapsedComposerCursor(promptRef.current, composerCursorRef.current);
    const selection = composerEditorRef.current?.readSelectionRange();
    return { text, selection: selection ?? { start: cursor, end: cursor } };
  }, []);
  const finishDictatedEdit = useCallback(
    (text: string, cursor: number, pendingOwner: string | null) => {
      const editor = composerEditorRef.current;
      if (!editor) return;
      window.requestAnimationFrame(() => {
        if (
          composerEditorRef.current !== editor ||
          pendingDictationScope.current !== pendingOwner ||
          editor.readSnapshot().value !== text
        ) {
          return;
        }
        editor.focusAt(cursor);
        if (
          resolveEffectiveReducedMotion(
            settings.reducedMotion,
            window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          )
        ) {
          return;
        }
        const field = composerFormRef.current?.querySelector("[data-composer-editable]");
        field?.animate(
          [
            { opacity: 0.58, translate: "0 3px" },
            { opacity: 1, translate: "0 0" },
          ],
          {
            id: "composer-dictation-arrival",
            duration: 180,
            easing: "cubic-bezier(0.2, 0.75, 0.25, 1)",
          },
        );
      });
    },
    [settings.reducedMotion],
  );
  const commitDictationDraft = useCallback(
    (text: string, selection: { readonly end: number }, options: DictationCommitOptions) => {
      const nextCollapsedCursor = collapseExpandedComposerCursor(text, selection.end);
      promptRef.current = text;
      setPrompt(text);
      setComposerCursor(nextCollapsedCursor);
      if (!options.sendRequested) finishDictatedEdit(text, nextCollapsedCursor, null);
    },
    [finishDictatedEdit, setPrompt],
  );
  const persistentDictationDraft = useMemo(() => {
    if (compact || !environmentId) return undefined;
    return {
      readText: () => {
        const store = useComposerDraftStore.getState();
        const exists =
          store.draftThreadsByThreadId[composerDraftKey] ||
          appAtomRegistry
            .get(threadsAtom)
            .some((thread) => thread.id === threadId && thread.environmentId === environmentId);
        return exists
          ? ((store.draftsByThreadId[composerDraftKey] ?? store.draftsByThreadId[threadId])
              ?.prompt ?? "")
          : null;
      },
      commitText: setPrompt,
      open: () => {
        void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
      },
    };
  }, [compact, composerDraftKey, environmentId, navigate, setPrompt, threadId]);
  const setTerminalOpen = useCallback(
    (open: boolean) => {
      if (!activeThreadId) return;
      storeSetTerminalOpen(activeThreadId, open);
    },
    [activeThreadId, storeSetTerminalOpen],
  );
  const setTerminalHeight = useCallback(
    (height: number) => {
      if (!activeThreadId) return;
      storeSetTerminalHeight(activeThreadId, height);
    },
    [activeThreadId, storeSetTerminalHeight],
  );
  const toggleTerminalVisibility = useCallback(() => {
    if (!activeThreadId) return;
    setTerminalOpen(!terminalState.terminalOpen);
  }, [activeThreadId, setTerminalOpen, terminalState.terminalOpen]);
  const splitTerminal = useCallback(
    (direction: TerminalSplitDirection) => {
      if (!activeThreadId || hasReachedSplitLimit) return;
      const terminalId = `terminal-${randomUUID()}`;
      storeSplitTerminal(activeThreadId, terminalId, direction);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeThreadId, hasReachedSplitLimit, storeSplitTerminal],
  );
  const createNewTerminal = useCallback(() => {
    if (!activeThreadId) return;
    const terminalId = `terminal-${randomUUID()}`;
    storeNewTerminal(activeThreadId, terminalId);
    setTerminalFocusRequestId((value) => value + 1);
  }, [activeThreadId, storeNewTerminal]);
  const activateTerminal = useCallback(
    (terminalId: string) => {
      if (!activeThreadId) return;
      storeSetActiveTerminal(activeThreadId, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeThreadId, storeSetActiveTerminal],
  );
  const closeTerminal = useCallback(
    (terminalId: string) => {
      const api = threadApi;
      if (!activeThreadId || !api) return;
      const isFinalTerminal = terminalState.terminalIds.length <= 1;
      const fallbackExitWrite = () =>
        api.terminal
          .write({ threadId: activeThreadId, terminalId, data: "exit\n" })
          .catch(() => undefined);
      if ("close" in api.terminal && typeof api.terminal.close === "function") {
        void (async () => {
          if (isFinalTerminal) {
            await api.terminal
              .clear({ threadId: activeThreadId, terminalId })
              .catch(() => undefined);
          }
          await api.terminal.close({
            threadId: activeThreadId,
            terminalId,
            deleteHistory: true,
          });
        })().catch(() => fallbackExitWrite());
      } else {
        void fallbackExitWrite();
      }
      storeCloseTerminal(activeThreadId, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeThreadId, storeCloseTerminal, terminalState.terminalIds.length, threadApi],
  );
  const runProjectScript = useCallback(
    async (
      script: ProjectScript,
      options?: {
        cwd?: string;
        env?: Record<string, string>;
        worktreePath?: string | null;
        preferNewTerminal?: boolean;
        rememberAsLastInvoked?: boolean;
      },
    ) => {
      const api = threadApi;
      if (!api || !activeThreadId || !activeProject || !activeThread) return;
      if (options?.rememberAsLastInvoked !== false) {
        setLastInvokedScriptByProjectId((current) => {
          if (current[activeProject.id] === script.id) return current;
          return { ...current, [activeProject.id]: script.id };
        });
      }
      const targetCwd = options?.cwd ?? gitCwd ?? activeProject.cwd;
      const baseTerminalId =
        terminalState.activeTerminalId ||
        terminalState.terminalIds[0] ||
        DEFAULT_THREAD_TERMINAL_ID;
      const isBaseTerminalBusy = terminalState.runningTerminalIds.includes(baseTerminalId);
      // A stop-on-settle action owns its terminal, so settling never closes a shared shell.
      const wantsNewTerminal =
        Boolean(options?.preferNewTerminal) || isBaseTerminalBusy || script.stopOnSettle === true;
      const shouldCreateNewTerminal = wantsNewTerminal;
      const targetTerminalId = shouldCreateNewTerminal
        ? `terminal-${randomUUID()}`
        : baseTerminalId;

      setTerminalOpen(true);
      if (shouldCreateNewTerminal) {
        storeNewTerminal(activeThreadId, targetTerminalId);
      } else {
        storeSetActiveTerminal(activeThreadId, targetTerminalId);
      }
      setTerminalFocusRequestId((value) => value + 1);

      const runtimeEnv = projectScriptRuntimeEnv({
        project: {
          cwd: activeProject.cwd,
        },
        worktreePath: options?.worktreePath ?? activeThread.worktreePath ?? null,
        ...(options?.env ? { extraEnv: options.env } : {}),
      });
      const openTerminalInput: Parameters<typeof api.terminal.open>[0] = shouldCreateNewTerminal
        ? {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            env: runtimeEnv,
            cols: SCRIPT_TERMINAL_COLS,
            rows: SCRIPT_TERMINAL_ROWS,
            stopOnSettle: script.stopOnSettle ?? false,
          }
        : {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            env: runtimeEnv,
          };

      try {
        await api.terminal.open(openTerminalInput);
        await api.terminal.write({
          threadId: activeThreadId,
          terminalId: targetTerminalId,
          data: projectScriptTerminalInput(script.command),
        });
      } catch (error) {
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : `Failed to run script "${script.name}".`,
        );
      }
    },
    [
      activeProject,
      activeThread,
      activeThreadId,
      gitCwd,
      setTerminalOpen,
      setThreadError,
      storeNewTerminal,
      storeSetActiveTerminal,
      setLastInvokedScriptByProjectId,
      terminalState.activeTerminalId,
      terminalState.runningTerminalIds,
      terminalState.terminalIds,
      threadApi,
    ],
  );

  const handleRuntimeModeChange = useCallback(
    (mode: RuntimeMode) => {
      if (mode === runtimeMode || runtimeModeExceeds(mode, maxRuntimeMode)) return;
      setComposerDraftRuntimeMode(threadId, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(threadId, { runtimeMode: mode });
      }
      // A started thread takes the new access level now, not on the next send: work in
      // progress and queued or scheduled messages run with what is on screen.
      if (serverThread && threadApi && serverThread.runtimeMode !== mode) {
        void threadApi.orchestration
          .dispatchCommand({
            type: "thread.runtime-mode.set",
            commandId: newCommandId(),
            threadId,
            runtimeMode: mode,
            createdAt: new Date().toISOString(),
          })
          .catch((error: unknown) => {
            setComposerDraftRuntimeMode(threadId, null);
            toastManager.add({
              type: "error",
              title: "Couldn't change access",
              description: error instanceof Error ? error.message : String(error),
            });
          });
      }
      scheduleComposerFocus();
    },
    [
      isLocalDraftThread,
      maxRuntimeMode,
      runtimeMode,
      scheduleComposerFocus,
      serverThread,
      setComposerDraftRuntimeMode,
      setDraftThreadContext,
      threadApi,
      threadId,
    ],
  );

  const handleInteractionModeChange = useCallback(
    (mode: ProviderInteractionMode) => {
      if (mode === "plan" && planUnavailable) {
        toastManager.add({ type: "warning", title: planUnavailable });
        return false;
      }
      if (mode === interactionMode) return true;
      setComposerDraftInteractionMode(threadId, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(threadId, { interactionMode: mode });
      }

      const currentOptions = composerModelOptions?.[selectedProvider] ?? [];
      if (currentOptions.some((o) => o.id === "mode")) {
        const nextOptions = currentOptions.map((o) =>
          o.id === "mode" ? { ...o, currentValue: mode } : o,
        );
        setComposerProviderModelOptions(threadId, selectedProvider, nextOptions, {
          persistSticky: true,
          model: selectedModel,
        });
      }

      scheduleComposerFocus();
      return true;
    },
    [
      interactionMode,
      planUnavailable,
      isLocalDraftThread,
      scheduleComposerFocus,
      setComposerDraftInteractionMode,
      setDraftThreadContext,
      threadId,
      composerModelOptions,
      selectedProvider,
      selectedModel,
      setComposerProviderModelOptions,
    ],
  );
  const toggleInteractionMode = useCallback(() => {
    handleInteractionModeChange(interactionMode === "plan" ? "default" : "plan");
  }, [handleInteractionModeChange, interactionMode]);
  const toggleRuntimeMode = useCallback(() => {
    void handleRuntimeModeChange(
      runtimeMode === "full-access" ? "approval-required" : "full-access",
    );
  }, [handleRuntimeModeChange, runtimeMode]);
  const togglePlanSidebar = useCallback(() => {
    setPlanSidebarOpen((open) => {
      if (open) {
        const turnKey = activePlan?.turnId ?? sidebarProposedPlan?.turnId ?? null;
        if (turnKey) {
          planSidebarDismissedForTurnRef.current = turnKey;
        }
      } else {
        planSidebarDismissedForTurnRef.current = null;
      }
      return !open;
    });
  }, [activePlan?.turnId, sidebarProposedPlan?.turnId]);

  const persistThreadSettingsForNextTurn = useCallback(
    async (input: {
      threadId: ThreadId;
      createdAt: string;
      runtimeMode: RuntimeMode;
      interactionMode: ProviderInteractionMode;
    }) => {
      if (!serverThread) {
        return;
      }
      const api = threadApi;
      if (!api) {
        return;
      }

      // message.dispatch carries the exact selection. A separate switch here
      // could release a live session before intake accepts the user's message.
      if (input.runtimeMode !== serverThread.runtimeMode) {
        await api.orchestration.dispatchCommand({
          type: "thread.runtime-mode.set",
          commandId: newCommandId(),
          threadId: input.threadId,
          runtimeMode: input.runtimeMode,
          createdAt: input.createdAt,
        });
      }

      if (input.interactionMode !== serverThread.interactionMode) {
        await api.orchestration.dispatchCommand({
          type: "thread.interaction-mode.set",
          commandId: newCommandId(),
          threadId: input.threadId,
          interactionMode: input.interactionMode,
          createdAt: input.createdAt,
        });
      }
    },
    [serverThread, threadApi],
  );

  // Auto-scroll on new messages
  const messageCount = timelineMessages.length;
  const scrollMessagesToBottom = useCallback(
    (
      behavior: ScrollBehavior = "auto",
      options?: {
        enableAutoScroll?: boolean;
      },
    ) => {
      const scrollContainer = messagesScrollRef.current;
      if (!scrollContainer) return;
      scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior });
      lastKnownScrollTopRef.current = scrollContainer.scrollTop;
      if (options?.enableAutoScroll ?? true) {
        shouldAutoScrollRef.current = true;
      }
    },
    [],
  );
  const cancelPendingStickToBottom = useCallback(() => {
    const pendingFrame = pendingAutoScrollFrameRef.current;
    if (pendingFrame === null) return;
    pendingAutoScrollFrameRef.current = null;
    window.cancelAnimationFrame(pendingFrame);
  }, []);
  const cancelPendingInteractionAnchorAdjustment = useCallback(() => {
    const pendingFrame = pendingInteractionAnchorFrameRef.current;
    if (pendingFrame === null) return;
    pendingInteractionAnchorFrameRef.current = null;
    window.cancelAnimationFrame(pendingFrame);
  }, []);
  const pauseAutoScrollForUserNavigation = useCallback(() => {
    if (!shouldAutoScrollRef.current) return;
    shouldAutoScrollRef.current = false;
    pendingUserScrollUpIntentRef.current = false;
    setShowScrollToBottom(true);
    cancelPendingStickToBottom();
  }, [cancelPendingStickToBottom]);
  const scheduleStickToBottom = useCallback(() => {
    if (pendingAutoScrollFrameRef.current !== null) return;
    pendingAutoScrollFrameRef.current = window.requestAnimationFrame(() => {
      pendingAutoScrollFrameRef.current = null;
      if (!shouldAutoScrollRef.current) return;
      scrollMessagesToBottom("auto", { enableAutoScroll: false });
    });
  }, [scrollMessagesToBottom]);
  const onMessagesClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const scrollContainer = messagesScrollRef.current;
      if (!scrollContainer || !(event.target instanceof Element)) return;

      const trigger = event.target.closest<HTMLElement>(
        "button, summary, [role='button'], [data-scroll-anchor-target]",
      );
      if (!trigger || !scrollContainer.contains(trigger)) return;
      if (trigger.closest("[data-scroll-anchor-ignore]")) return;

      pendingInteractionAnchorRef.current = {
        element: trigger,
        top: trigger.getBoundingClientRect().top,
      };

      cancelPendingInteractionAnchorAdjustment();
      pendingInteractionAnchorFrameRef.current = window.requestAnimationFrame(() => {
        pendingInteractionAnchorFrameRef.current = null;
        const anchor = pendingInteractionAnchorRef.current;
        pendingInteractionAnchorRef.current = null;
        const activeScrollContainer = messagesScrollRef.current;
        if (!anchor || !activeScrollContainer) return;
        if (!anchor.element.isConnected || !activeScrollContainer.contains(anchor.element)) return;

        const nextTop = anchor.element.getBoundingClientRect().top;
        const delta = nextTop - anchor.top;
        if (Math.abs(delta) < 0.5) return;

        activeScrollContainer.scrollTop += delta;
        lastKnownScrollTopRef.current = activeScrollContainer.scrollTop;
      });
    },
    [cancelPendingInteractionAnchorAdjustment],
  );
  const forceStickToBottom = useCallback(() => {
    cancelPendingStickToBottom();
    scrollMessagesToBottom();
    scheduleStickToBottom();
  }, [cancelPendingStickToBottom, scheduleStickToBottom, scrollMessagesToBottom]);
  const onMessagesScroll = useCallback(() => {
    const scrollContainer = messagesScrollRef.current;
    if (!scrollContainer) return;
    const currentScrollTop = scrollContainer.scrollTop;
    const isNearBottom = isScrollContainerNearBottom(scrollContainer);
    const scrollDelta = currentScrollTop - lastKnownScrollTopRef.current;
    const scrolledUp = scrollDelta < -1;
    const userMovedViewportAwayFromBottom =
      !isNearBottom &&
      (scrolledUp ||
        pendingUserScrollUpIntentRef.current ||
        (isPointerScrollActiveRef.current && Math.abs(scrollDelta) > 1));

    if (!shouldAutoScrollRef.current && isNearBottom && !scrolledUp) {
      shouldAutoScrollRef.current = true;
      pendingUserScrollUpIntentRef.current = false;
    } else if (shouldAutoScrollRef.current && userMovedViewportAwayFromBottom) {
      shouldAutoScrollRef.current = false;
      pendingUserScrollUpIntentRef.current = false;
      cancelPendingStickToBottom();
    } else if (shouldAutoScrollRef.current && !isNearBottom && scrolledUp) {
      // Catch-all for keyboard/assistive scroll interactions.
      shouldAutoScrollRef.current = false;
      pendingUserScrollUpIntentRef.current = false;
      cancelPendingStickToBottom();
    }

    setShowScrollToBottom(!shouldAutoScrollRef.current);
    lastKnownScrollTopRef.current = currentScrollTop;
    if (activeThreadKey && !paintOnlyDisplayedTimeline) {
      const viewport = scrollContainer.getBoundingClientRect();
      const firstVisible = isNearBottom
        ? undefined
        : Array.from(scrollContainer.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find(
            (row) => {
              const bounds = row.getBoundingClientRect();
              return (
                bounds.bottom > viewport.top + CHAT_TIMELINE_ANCHOR_OFFSET &&
                bounds.top < viewport.bottom
              );
            },
          );
      const rowId = firstVisible?.dataset.timelineRowId;
      // A scroll event can arrive before the virtual window catches up to that viewport.
      if (!isNearBottom && !rowId) return;
      rememberThreadScrollTop(
        activeThreadKey,
        currentScrollTop,
        rowId && firstVisible
          ? {
              rowId,
              offsetWithinRow: viewport.top - firstVisible.getBoundingClientRect().top,
            }
          : undefined,
      );
    }
  }, [activeThreadKey, cancelPendingStickToBottom, paintOnlyDisplayedTimeline]);

  useEffect(() => {
    const scrollContainer = messagesScrollRef.current;
    if (!scrollContainer || !displayedTimelineKey) return;
    const savedScrollTop = peekRememberedThreadScrollTop(displayedTimelineKey);
    if (savedScrollTop !== null) {
      scrollContainer.scrollTop = savedScrollTop;
      lastKnownScrollTopRef.current = scrollContainer.scrollTop;
      const isNearBottom =
        !peekTimelineReadingPosition(displayedTimelineKey) &&
        isScrollContainerNearBottom(scrollContainer);
      shouldAutoScrollRef.current = isNearBottom;
      setShowScrollToBottom(!isNearBottom);
    }
  }, [displayedTimelineKey]);
  useLayoutEffect(() => {
    const scrollContainer = messagesScrollRef.current;
    if (!scrollContainer || scrollContainer.clientHeight === 0) return;
    // A cached timeline can be replaced by shorter content without a scroll event.
    if (
      !peekTimelineReadingPosition(displayedTimelineKey) &&
      scrollContainer.scrollHeight <= scrollContainer.clientHeight
    ) {
      shouldAutoScrollRef.current = true;
      pendingUserScrollUpIntentRef.current = false;
      setShowScrollToBottom(false);
    }
  }, [displayedTimeline.entries, displayedTimelineKey, messagesScrollElement]);
  const onMessagesWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      const scrollContainer = messagesScrollRef.current;
      if (scrollContainer && scrollContainer.scrollHeight <= scrollContainer.clientHeight) {
        shouldAutoScrollRef.current = true;
        pendingUserScrollUpIntentRef.current = false;
        setShowScrollToBottom(false);
        return;
      }
      if (
        shouldPauseAutoScrollOnUserScrollIntent({
          shouldAutoScroll: shouldAutoScrollRef.current,
          intentDirection: event.deltaY < 0 ? "up" : "down",
          canScrollUp: (scrollContainer?.scrollTop ?? 0) > 0,
        })
      ) {
        pendingUserScrollUpIntentRef.current = true;
        pauseAutoScrollForUserNavigation();
      }
    },
    [pauseAutoScrollForUserNavigation],
  );
  const onMessagesPointerDown = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = true;
  }, []);
  const onMessagesPointerUp = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = false;
  }, []);
  const onMessagesPointerCancel = useCallback((_event: React.PointerEvent<HTMLDivElement>) => {
    isPointerScrollActiveRef.current = false;
  }, []);
  const onMessagesTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    if (!touch) return;
    lastTouchClientYRef.current = touch.clientY;
  }, []);
  const onMessagesTouchMove = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      const scrollContainer = messagesScrollRef.current;
      const touch = event.touches[0];
      if (!touch) return;
      const previousTouchY = lastTouchClientYRef.current;
      if (
        previousTouchY !== null &&
        shouldPauseAutoScrollOnUserScrollIntent({
          shouldAutoScroll: shouldAutoScrollRef.current,
          intentDirection: touch.clientY > previousTouchY + 1 ? "up" : "down",
          canScrollUp: (scrollContainer?.scrollTop ?? 0) > 0,
        })
      ) {
        pendingUserScrollUpIntentRef.current = true;
        pauseAutoScrollForUserNavigation();
      }
      lastTouchClientYRef.current = touch.clientY;
    },
    [pauseAutoScrollForUserNavigation],
  );
  const onMessagesTouchEnd = useCallback((_event: React.TouchEvent<HTMLDivElement>) => {
    lastTouchClientYRef.current = null;
  }, []);
  useEffect(() => {
    return () => {
      cancelPendingStickToBottom();
      cancelPendingInteractionAnchorAdjustment();
    };
  }, [cancelPendingInteractionAnchorAdjustment, cancelPendingStickToBottom]);
  useLayoutEffect(() => {
    if (!activeThread?.id) return;
    if (peekTimelineReadingPosition(activeThreadKey)) {
      shouldAutoScrollRef.current = false;
      cancelPendingStickToBottom();
      return;
    }
    shouldAutoScrollRef.current = true;
    scheduleStickToBottom();
    const timeout = window.setTimeout(() => {
      const scrollContainer = messagesScrollRef.current;
      if (!scrollContainer) return;
      if (isScrollContainerNearBottom(scrollContainer)) return;
      scheduleStickToBottom();
    }, 96);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [activeThread?.id, activeThreadKey, cancelPendingStickToBottom, scheduleStickToBottom]);
  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureComposerFormWidth = () => composerForm.clientWidth;

    composerFormHeightRef.current = composerForm.getBoundingClientRect().height;
    setIsComposerFooterCompact(
      shouldUseCompactComposerFooter(measureComposerFormWidth(), {
        hasWideActions: composerFooterHasWideActions,
      }),
    );
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const [entry] = entries;
      if (!entry) return;

      const nextCompact = shouldUseCompactComposerFooter(measureComposerFormWidth(), {
        hasWideActions: composerFooterHasWideActions,
      });
      setIsComposerFooterCompact((previous) => (previous === nextCompact ? previous : nextCompact));

      const nextHeight = entry.contentRect.height;
      const previousHeight = composerFormHeightRef.current;
      composerFormHeightRef.current = nextHeight;

      if (previousHeight > 0 && Math.abs(nextHeight - previousHeight) < 0.5) return;
      if (!shouldAutoScrollRef.current) return;
      scheduleStickToBottom();
    });

    observer.observe(composerForm);
    return () => {
      observer.disconnect();
    };
  }, [activeThread?.id, composerFooterHasWideActions, scheduleStickToBottom]);
  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    scheduleStickToBottom();
  }, [messageCount, scheduleStickToBottom]);
  useEffect(() => {
    if (phase !== "running") return;
    if (!shouldAutoScrollRef.current) return;
    scheduleStickToBottom();
  }, [phase, scheduleStickToBottom, timelineEntries]);

  useEffect(() => {
    // Reset send-in-flight flag so the send button is never permanently stuck
    // after switching away from a thread mid-send.
    sendInFlightRef.current = false;
    setSendPhase("idle");
    setSendStartedAt(null);

    // Clear optimistic messages — they belong to the previous thread.
    setOptimisticUserMessages([]);

    setExpandedWorkGroups({});
    setPullRequestDialogState(null);
    if (planSidebarOpenOnNextThreadRef.current) {
      planSidebarOpenOnNextThreadRef.current = false;
      setPlanSidebarOpen(true);
    } else {
      setPlanSidebarOpen(false);
    }
    planSidebarDismissedForTurnRef.current = null;

    // On cleanup (when switching away from this thread), remove its entry
    // from the terminal-open tracking ref to prevent unbounded growth.
    const threadIdForCleanup = activeThread?.id;
    return () => {
      if (threadIdForCleanup) {
        delete terminalOpenByThreadRef.current[threadIdForCleanup];
      }
    };
  }, [activeThread?.id]);

  useEffect(() => {
    if (!composerMenuOpen) {
      setComposerHighlightedItemId(null);
      return;
    }
    setComposerHighlightedItemId((existing) =>
      existing && composerMenuItems.some((item) => item.id === existing)
        ? existing
        : (composerMenuItems[0]?.id ?? null),
    );
  }, [composerMenuItems, composerMenuOpen]);

  useEffect(() => {
    if (!activeThread?.id || terminalState.terminalOpen || !isActivePane) return;
    const frame = window.requestAnimationFrame(() => {
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeThread?.id, focusComposer, isActivePane, terminalState.terminalOpen]);

  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages]);

  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles]);

  useEffect(() => {
    composerTerminalContextsRef.current = composerTerminalContexts;
  }, [composerTerminalContexts]);

  useEffect(() => {
    if (!activeThread?.id) return;
    if (activeThread.messages.length === 0) {
      return;
    }
    const serverIds = new Set(activeThread.messages.map((message) => message.id));
    const removedMessages = optimisticUserMessages.filter((message) => serverIds.has(message.id));
    if (removedMessages.length === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      setOptimisticUserMessages((existing) =>
        existing.filter((message) => !serverIds.has(message.id)),
      );
    }, 0);
    for (const removedMessage of removedMessages) {
      const previewUrls = collectUserMessageBlobPreviewUrls(removedMessage);
      if (previewUrls.length > 0) {
        handoffAttachmentPreviews(removedMessage.id, previewUrls);
        continue;
      }
      revokeUserMessagePreviewUrls(removedMessage);
    }
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeThread?.id, activeThread?.messages, handoffAttachmentPreviews, optimisticUserMessages]);

  useEffect(() => {
    setOptimisticUserMessages((existing) => {
      for (const message of existing) {
        revokeUserMessagePreviewUrls(message);
      }
      return [];
    });
    setSendPhase("idle");
    setSendStartedAt(null);
    setComposerHighlightedItemId(null);
    setComposerCursor(collapseExpandedComposerCursor(promptRef.current, promptRef.current.length));
    setComposerTrigger(detectComposerTrigger(promptRef.current, promptRef.current.length));
    dragDepthRef.current = 0;
    setIsDragOverComposer(false);
    setExpandedImage(null);
  }, [threadId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        clearComposerDraftPersistedAttachments(threadId);
        return;
      }
      const composerStorageThreadId = environmentId
        ? scopedComposerThreadId(environmentId, threadId)
        : threadId;
      const getPersistedAttachmentsForThread = () =>
        appAtomRegistry.get(composerDraftsAtom).draftsByThreadId[composerStorageThreadId]
          ?.persistedAttachments ?? [];
      try {
        const currentPersistedAttachments = getPersistedAttachmentsForThread();
        const existingPersistedById = new Map(
          currentPersistedAttachments.map((attachment) => [attachment.id, attachment]),
        );
        const stagedAttachmentById = new Map<string, PersistedComposerImageAttachment>();
        await Promise.all(
          composerImages.map(async (image) => {
            try {
              const dataUrl = await readFileAsDataUrl(image.file);
              stagedAttachmentById.set(image.id, {
                id: image.id,
                name: image.name,
                mimeType: image.mimeType,
                sizeBytes: image.sizeBytes,
                dataUrl,
              });
            } catch {
              const existingPersisted = existingPersistedById.get(image.id);
              if (existingPersisted) {
                stagedAttachmentById.set(image.id, existingPersisted);
              }
            }
          }),
        );
        const serialized = Array.from(stagedAttachmentById.values());
        if (cancelled) {
          return;
        }
        // Stage attachments in persisted draft state first so persist middleware can write them.
        syncComposerDraftPersistedAttachments(threadId, serialized);
      } catch {
        const currentImageIds = new Set(composerImages.map((image) => image.id));
        const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
        const fallbackPersistedIds = fallbackPersistedAttachments
          .map((attachment) => attachment.id)
          .filter((id) => currentImageIds.has(id));
        const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
        const fallbackAttachments = fallbackPersistedAttachments.filter((attachment) =>
          fallbackPersistedIdSet.has(attachment.id),
        );
        if (cancelled) {
          return;
        }
        syncComposerDraftPersistedAttachments(threadId, fallbackAttachments);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    clearComposerDraftPersistedAttachments,
    composerImages,
    syncComposerDraftPersistedAttachments,
    threadId,
    environmentId,
  ]);

  const closeExpandedImage = useCallback(() => {
    setExpandedImage(null);
  }, []);

  const activeWorktreePath = activeThread?.worktreePath;
  const envMode: DraftThreadEnvMode = activeWorktreePath
    ? "worktree"
    : isLocalDraftThread
      ? (draftThread?.envMode ?? "local")
      : "local";
  const startsNewWorktree = envMode === "worktree" && !activeWorktreePath;

  const canChooseMultipleModels =
    isLocalDraftThread &&
    !isT3Worker &&
    !activeWorktreePath &&
    !overmindComposerActive &&
    (projectIsRepository || worktreeRepositories.choices.length > 0);

  const resolveNewWorktree = async (api: NonNullable<typeof threadApi>, project: Project) => {
    const folders = await queryClient.fetchQuery(workspaceFoldersOptions);
    const rootIsRepository = folders.projectIsRepository ?? projectIsRepository;
    const { selected, needsChoice } = resolveWorktreeRepositories(
      folders.folders,
      project.cwd,
      draftThread?.worktreeRepositoryPaths,
    );
    if (needsChoice)
      throw new Error("Choose the repositories for the new worktree before sending.");
    if (!rootIsRepository && selected.length === 0) {
      throw new Error("Select at least one Git repository before sending in New worktree mode.");
    }
    const baseRef = rootIsRepository ? activeThread?.branch : draftThread?.worktreeBaseRef?.trim();
    if ((selected.length > 0 || folders.declaresWorktreeLayout) && (!rootIsRepository || baseRef)) {
      if (folders.declaresWorktreeLayout) {
        const { commands } = await api.workspace.layoutCommands({ projectId: project.id });
        const unapproved = commands.filter((command) => !command.approved);
        if (unapproved.length > 0) {
          if (!(await worktreeLayoutApproval.confirm(project.title ?? project.name, unapproved))) {
            throw WORKTREE_LAYOUT_CANCELLED;
          }
          await api.workspace.approveLayoutCommands({
            projectId: project.id,
            approvals: unapproved.map(({ kind, command }) => ({ kind, command })),
          });
        }
      }
      return { selected, baseRef, taskFolder: true };
    }
    return { selected, baseRef, taskFolder: false };
  };

  const prepareNewWorktree = async (api: NonNullable<typeof threadApi>, project: Project) => {
    const { selected, baseRef, taskFolder } = await resolveNewWorktree(api, project);
    if (taskFolder) {
      const folder = await api.workspace.createTaskFolder({
        projectId: project.id,
        threadId,
        repositoryPaths: selected,
        branch: buildTemporaryWorktreeBranchName(threadId),
        ...(baseRef ? { baseRef } : {}),
      });
      void invalidateGitQueries(queryClient);
      return { branch: folder.branch, worktreePath: folder.projectPath };
    }
    if (!baseRef) throw new Error("Select a base branch before sending in New worktree mode.");
    const result = await createWorktreeMutation.mutateAsync({
      cwd: project.cwd,
      branch: baseRef,
      newBranch: buildTemporaryWorktreeBranchName(),
      environmentId: project.environmentId,
    });
    return { branch: result.worktree.branch, worktreePath: result.worktree.path };
  };

  const runWorktreeSetup = async (project: Project, worktreePath: string) => {
    const setupScript = setupProjectScript(project.scripts);
    if (setupScript) {
      await runProjectScript(setupScript, {
        cwd: worktreePath,
        worktreePath,
        rememberAsLastInvoked: false,
      });
    }
  };

  prepareQueuedWorktreeRef.current =
    startsNewWorktree && isLocalDraftThread && activeProject
      ? async (creation) => {
          const api = threadApi ?? (await environmentApi(environmentId));
          beginSendPhase("preparing-worktree");
          try {
            const worktree = await prepareNewWorktree(api, activeProject);
            setDraftThreadContext(threadId, worktree);
            const prepared = { ...creation, ...worktree };
            await ensureDraftThreadExists(api.orchestration, threadId, prepared);
            await runWorktreeSetup(activeProject, worktree.worktreePath);
            return prepared;
          } finally {
            resetSendPhase();
          }
        }
      : null;

  const beginSendPhase = useCallback((nextPhase: Exclude<SendPhase, "idle">) => {
    setSendStartedAt((current) => current ?? new Date().toISOString());
    setSendPhase(nextPhase);
  }, []);

  const resetSendPhase = useCallback(() => {
    setSendPhase("idle");
    setSendStartedAt(null);
  }, []);

  useEffect(() => {
    if (sendPhase === "idle") {
      return;
    }
    if (
      phase === "running" ||
      activePendingApproval !== null ||
      activePendingUserInput !== null ||
      activeThread?.error
    ) {
      resetSendPhase();
    }
  }, [
    activePendingApproval,
    activePendingUserInput,
    activeThread?.error,
    phase,
    resetSendPhase,
    sendPhase,
  ]);

  useEffect(() => {
    if (!activeThreadId) return;
    const previous = terminalOpenByThreadRef.current[activeThreadId] ?? false;
    const current = Boolean(terminalState.terminalOpen);

    if (!previous && current) {
      terminalOpenByThreadRef.current[activeThreadId] = current;
      setTerminalFocusRequestId((value) => value + 1);
      return;
    } else if (previous && !current) {
      terminalOpenByThreadRef.current[activeThreadId] = current;
      const frame = window.requestAnimationFrame(() => {
        focusComposer();
      });
      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    terminalOpenByThreadRef.current[activeThreadId] = current;
  }, [activeThreadId, focusComposer, terminalState.terminalOpen]);

  const hasQueuedMessage =
    !isT3Worker && (threadQueuedMessages.length > 0 || (activeThread?.queuedRuns?.length ?? 0) > 0);
  const t3RunActive =
    isT3Worker &&
    (phase === "running" || phase === "connecting" || activeThread?.activeRunId != null);
  const composerShortcutContext = useCallback(
    (target: EventTarget | null) => ({
      terminalFocus: isTerminalFocused(),
      terminalOpen: Boolean(terminalState.terminalOpen),
      editableFocus: isEditableTarget(target instanceof Element ? target : null),
      composerFocus:
        target instanceof HTMLElement &&
        target.closest('[data-testid="composer-editor"]') !== null &&
        composerFormRef.current?.contains(target) === true,
      draftThreadRoute: !isServerThread,
      turnRunning: isWorkingRef.current,
      composerRequiresModifier: composerRequiresModifier(settings.sendShortcut, promptRef.current),
    }),
    [isServerThread, settings.sendShortcut, terminalState.terminalOpen],
  );

  const runComposerSendShortcut = useCallback(
    (command: KeybindingCommand | null, event: KeyboardEvent) => {
      if (command === "composer.sendAlternate") {
        if (!event.repeat) {
          if (isWorkingRef.current) {
            queueMessageRef.current?.(settings.followUpBehavior !== "steer");
          } else {
            void sendRef.current?.();
          }
        }
        return true;
      }
      if (
        (command === "composer.sendAndNewThread" && isServerThread) ||
        (command === "composer.sendBackground" && !isServerThread)
      ) {
        if (activeProject && !event.repeat) {
          const { id: projectId, environmentId } = activeProject;
          void (async () => {
            if ((await sendRef.current?.()) !== true) return;
            await handleNewThread(projectId, {
              environmentId,
              envMode: settings.defaultThreadEnvMode ?? "local",
            });
          })();
        }
        return true;
      }
      return false;
    },
    [
      activeProject,
      handleNewThread,
      isServerThread,
      settings.defaultThreadEnvMode,
      settings.followUpBehavior,
    ],
  );

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (!activeThreadId || event.defaultPrevented || !isActivePane) return;
      // The main chat and an embedded side chat both listen on the window.
      if (!ownsFocusedShortcut({ isSideChat: hostedSideThread }, document.activeElement)) return;

      if (event.isComposing) return;
      const shortcutContext = composerShortcutContext(event.target);
      const command = resolveShortcutCommand(event, keybindings, { context: shortcutContext });
      if (!command) return;

      if (command === "pullRequest.copyNumber") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || event.repeat) return;
        const number = currentPullRequestNumber(activeThread);
        if (number === null) {
          toastManager.add({
            type: "info",
            title: "No pull request yet",
            description: "Link or open a pull request for this thread to copy its number.",
          });
          return;
        }
        const reference = `#${number}`;
        void navigator.clipboard.writeText(reference).then(
          () =>
            toastManager.add({
              type: "success",
              title: "PR number copied",
              description: reference,
            }),
          (error: unknown) =>
            toastManager.add({
              type: "error",
              title: "Failed to copy the PR number",
              description: error instanceof Error ? error.message : "Clipboard access failed.",
            }),
        );
        return;
      }

      if (command === "thread.copyReference") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || event.repeat) return;
        const currentPr = resolveThreadCurrentPullRequest(activeThread.pullRequests ?? []);
        const prUrl = currentPr
          ? currentPr.kind === "stack"
            ? currentPr.top.url
            : currentPr.link.url
          : activeThread.linkedPullRequest?.url;
        const reference = prUrl ?? activeThread.id;
        const label = prUrl ? "PR link" : "Thread ID";
        void navigator.clipboard.writeText(reference).then(
          () => {
            toastManager.add({
              type: "success",
              title: `${label} copied`,
              description: reference,
            });
          },
          (error: unknown) => {
            toastManager.add({
              type: "error",
              title: `Failed to copy ${label.toLowerCase()}`,
              description: error instanceof Error ? error.message : "Clipboard access failed.",
            });
          },
        );
        return;
      }

      if (command === "thread.settle") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || event.repeat) return;
        if (!threadApi) return;
        void threadApi.orchestration
          .dispatchCommand(
            activeThreadIsSettled
              ? {
                  type: "thread.unsettle",
                  commandId: newCommandId(),
                  threadId: activeThread.id,
                  reason: "user",
                }
              : {
                  type: "thread.settle",
                  commandId: newCommandId(),
                  threadId: activeThread.id,
                },
          )
          .catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: activeThreadIsSettled
                ? "Could not unsettle thread"
                : "Could not mark the thread done",
              description: error instanceof Error ? error.message : "The thread action failed.",
            });
          });
        return;
      }

      if (command === "composer.mode") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        toggleInteractionMode();
        return;
      }

      if (command === "chat.find") {
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(true);
        setFindFocusTick((tick) => tick + 1);
        return;
      }

      if (command === "composer.increaseEffort" || command === "composer.decreaseEffort") {
        event.preventDefault();
        event.stopPropagation();
        stepEffortRef.current?.(command === "composer.increaseEffort" ? 1 : -1);
        return;
      }

      if (command === "snapshot.capture") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat || !window.desktopBridge?.captureDesktopScreen) return;
        // The capture reports its own failure to the user, so there is nothing more to say here.
        void captureDesktopToComposer(activeThreadId, { environmentId }).catch(() => undefined);
        return;
      }

      if (command === "threadPanel.toggle") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        togglePlanSidebar();
        return;
      }

      if (command === "composer.effort" || command === "modelPicker.toggle") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openComposerModelPicker();
        return;
      }

      if (command === "composer.branch" || command === "composer.workspace") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openComposerControl(command === "composer.branch" ? "branch" : "workspace");
        return;
      }

      if (command === "thread.editQueuedMessage" || command === "thread.steerQueuedMessage") {
        if (
          command === "thread.editQueuedMessage" &&
          shortcutContext.composerFocus &&
          event.key === "ArrowUp" &&
          !hasQueuedMessage
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openRightPanelSurface("queue");
        requestQueueShortcut(threadId, command === "thread.editQueuedMessage" ? "edit" : "sendNow");
        return;
      }

      if (command === "composer.host" || command === "composer.cycleHost") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (command === "composer.host") openComposerHostPicker();
        else window.dispatchEvent(new Event(COMPOSER_CYCLE_HOST_EVENT));
        return;
      }

      if (command === "composer.previousWorktree") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        previousWorktreeRef.current?.();
        return;
      }

      if (runComposerSendShortcut(command, event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (command === "composer.stash") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        void stashCurrentPrompt();
        return;
      }

      if (command === "thread.stop") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || event.repeat) return;
        if (isWorkingRef.current) void interruptRef.current?.();
        return;
      }

      if (command === "thread.regenerateTitle") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || !threadApi || event.repeat) return;
        void threadApi.orchestration
          .dispatchCommand({
            type: "thread.metadata.update",
            commandId: newCommandId(),
            threadId: activeThread.id,
            regenerateTitle: true,
          })
          .catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: "Could not rewrite the thread title",
              description: error instanceof Error ? error.message : "The thread action failed.",
            });
          });
        return;
      }

      if (command === "thread.pin") {
        event.preventDefault();
        event.stopPropagation();
        if (!isServerThread || !activeThread || event.repeat) return;
        const isPinned = activeThread.pinnedAt != null;
        if (!threadApi) return;
        void (async () => {
          if (
            isPinned &&
            settings.confirmThreadUnpin &&
            !(await showCustomConfirm(`Unpin thread "${activeThread.title}"?`))
          )
            return;
          await threadApi.orchestration.dispatchCommand({
            type: isPinned ? "thread.unpin" : "thread.pin",
            commandId: newCommandId(),
            threadId: activeThread.id,
          });
        })().catch((error: unknown) => {
          toastManager.add({
            type: "error",
            title: isPinned ? "Could not unpin thread" : "Could not pin thread",
            description: error instanceof Error ? error.message : "The thread action failed.",
          });
        });
        return;
      }

      if (command === "terminal.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleTerminalVisibility();
        return;
      }

      if (command === "thread.toggleSurface") {
        if (!activeProject || !agentCliEnabled) return;
        event.preventDefault();
        event.stopPropagation();
        setThreadSurface(threadSurface === "cli" ? "chat" : "cli");
        return;
      }

      if (command === "terminal.split" || command === "terminal.splitVertical") {
        if (shortcutContext.terminalFocus) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (!terminalState.terminalOpen) {
          setTerminalOpen(true);
        }
        splitTerminal(command === "terminal.splitVertical" ? "vertical" : "horizontal");
        return;
      }

      if (command === "terminal.close") {
        event.preventDefault();
        event.stopPropagation();
        if (!terminalState.terminalOpen) return;
        closeTerminal(terminalState.activeTerminalId);
        return;
      }

      if (command === "terminal.new") {
        event.preventDefault();
        event.stopPropagation();
        if (!terminalState.terminalOpen) {
          setTerminalOpen(true);
        }
        createNewTerminal();
        return;
      }

      if (command === "diff.toggle") {
        event.preventDefault();
        event.stopPropagation();
        onToggleDiff();
        return;
      }

      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject) return;
      const script = activeProject.scripts.find((entry) => entry.id === scriptId);
      if (!script) return;
      event.preventDefault();
      event.stopPropagation();
      void runProjectScript(script);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    activeProject,
    activeThread,
    activeThreadIsSettled,
    terminalState.terminalOpen,
    terminalState.activeTerminalId,
    activeThreadId,
    closeTerminal,
    createNewTerminal,
    environmentId,
    setTerminalOpen,
    runProjectScript,
    splitTerminal,
    keybindings,
    onToggleDiff,
    stashCurrentPrompt,
    composerShortcutContext,
    hasQueuedMessage,
    runComposerSendShortcut,
    settings.confirmThreadUnpin,
    toggleInteractionMode,
    toggleTerminalVisibility,
    isServerThread,
    isActivePane,
    hostedSideThread,
    threadApi,
    threadSurface,
    setThreadSurface,
    agentCliEnabled,
  ]);

  const openComposerAttachmentPicker = (replaceId?: string) => {
    const input = fileInputRef.current;
    if (!input) return;
    attachmentPickerTarget.current = { target: currentAttachmentTarget, replaceId };
    input.multiple = replaceId === undefined;
    input.click();
  };

  const addComposerImages = (files: File[], replaceId?: string) => {
    if (!activeThreadId || files.length === 0) return;

    if (pendingUserInputs.length > 0) {
      if (!canAttachToQuestion || !activePendingUserInput || !activePendingQuestion) {
        toastManager.add({ type: "error", title: "This question cannot accept attachments." });
        return;
      }
      const requestId = activePendingUserInput.requestId;
      if (questionResponsesInFlight.current.has(JSON.stringify([projectionKey, requestId]))) return;
      const existing =
        useQuestionAttachmentDrafts.getState()[projectionKey]?.requests[requestId] ??
        emptyQuestionAttachmentDraft;
      const next =
        replaceId === undefined
          ? addQuestionAttachments(existing, activePendingQuestion.id, files)
          : replaceQuestionAttachment(existing, activePendingQuestion.id, replaceId, files[0]!);
      updateQuestionAttachments(projectionKey, requestId, () => next.draft);
      setThreadError(activeThreadId, next.error);
      return;
    }
    if (replaceId !== undefined) return;

    const nextImages: ComposerImageAttachment[] = [];
    const nextFiles: ComposerFileAttachment[] = [];
    let nextAttachmentCount = composerImagesRef.current.length + composerFilesRef.current.length;
    let error: string | null = null;
    for (const file of files) {
      if (nextAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
        break;
      }
      if (file.type.startsWith("image/")) {
        if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          error = `'${file.name}' exceeds the ${IMAGE_SIZE_LIMIT_LABEL} image limit.`;
          continue;
        }
        nextImages.push({
          type: "image",
          id: randomUUID(),
          name: file.name || "image",
          mimeType: file.type,
          sizeBytes: file.size,
          previewUrl: URL.createObjectURL(file),
          file,
        });
      } else {
        if (file.size === 0 || file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          error = `'${file.name}' is empty or exceeds the ${FILE_SIZE_LIMIT_LABEL} file limit.`;
          continue;
        }
        const normalizedFile = file.type
          ? file
          : new File([file], file.name, {
              type: "application/octet-stream",
              lastModified: file.lastModified,
            });
        nextFiles.push({
          type: "file",
          id: randomUUID(),
          name: normalizedFile.name || "attachment",
          mimeType: normalizedFile.type,
          sizeBytes: normalizedFile.size,
          file: normalizedFile,
        });
      }
      nextAttachmentCount += 1;
    }

    if (nextImages.length === 1 && nextImages[0]) {
      addComposerImage(nextImages[0]);
    } else if (nextImages.length > 1) {
      addComposerImagesToDraft(nextImages);
    }
    if (nextFiles.length > 0) addComposerFilesToDraft(nextFiles);
    setThreadError(activeThreadId, error);
  };

  useEffect(() => {
    const handlePickedAnnotation = (event: Event) => {
      if (!isActivePane) return;
      const detail = (event as CustomEvent<PreviewAnnotationPickedDetail>).detail;
      if (!detail || detail.projectId !== activeProject?.id || !activeThreadId) return;
      const annotation = detail.annotation;
      addComposerDraftPreviewAnnotation(activeThreadId, annotation);
      void previewAnnotationScreenshotFile(annotation)
        .then((file) => {
          if (!file) return;
          if (file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
            setThreadError(
              activeThreadId,
              "The captured browser screenshot exceeds the attachment limit.",
            );
            return;
          }
          if (composerImagesRef.current.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
            setThreadError(
              activeThreadId,
              `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} images per message.`,
            );
            return;
          }
          addComposerImage({
            type: "image",
            id: annotation.id,
            name: file.name,
            mimeType: file.type,
            sizeBytes: file.size,
            previewUrl: URL.createObjectURL(file),
            file,
          });
        })
        .catch((cause: unknown) => {
          setThreadError(
            activeThreadId,
            cause instanceof Error ? cause.message : "Could not attach the browser screenshot.",
          );
        });
      focusComposer();
    };
    window.addEventListener(PREVIEW_ANNOTATION_PICKED_EVENT, handlePickedAnnotation);
    return () =>
      window.removeEventListener(PREVIEW_ANNOTATION_PICKED_EVENT, handlePickedAnnotation);
  }, [
    activeProject?.id,
    activeThreadId,
    addComposerDraftPreviewAnnotation,
    addComposerImage,
    focusComposer,
    isActivePane,
    setThreadError,
  ]);

  const removeComposerImage = (imageId: string) => {
    removeComposerImageFromDraft(imageId);
  };

  const removeComposerFile = (fileId: string) => {
    removeComposerFileFromDraft(fileId);
  };

  const onComposerPaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    addComposerImages(files);
  };

  const isComposerAttachmentDrag = (dataTransfer: DataTransfer) =>
    dataTransfer.types.some(
      (type) =>
        type === "Files" ||
        type === WORKSPACE_FILE_MIME ||
        type === BROWSER_SELECTION_DRAG_MIME ||
        type === NATIVE_WINDOW_DRAG_MIME,
    );
  const composerAttachmentLocation =
    activeProject && activeThreadId
      ? {
          environmentId: environmentId ?? activeThread?.environmentId ?? null,
          projectId: activeProject.id,
          threadId: activeThreadId,
        }
      : null;

  const onComposerDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isComposerAttachmentDrag(event.dataTransfer) && !isAgentThreadDragEvent(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOverComposer(true);
  };

  const onComposerDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isComposerAttachmentDrag(event.dataTransfer) && !isAgentThreadDragEvent(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setIsDragOverComposer(true);
  };

  const onComposerDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isComposerAttachmentDrag(event.dataTransfer) && !isAgentThreadDragEvent(event)) return;
    event.preventDefault();
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) {
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOverComposer(false);
    }
  };

  const onComposerDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (isAgentThreadDragEvent(event)) {
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOverComposer(false);
      const target = parseAgentThreadDrag(event.dataTransfer.getData(AGENT_THREAD_DRAG_MIME));
      if (target) addDroppedThreadContext(target);
      return;
    }
    if (event.dataTransfer.types.includes(WORKSPACE_FILE_MIME)) {
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOverComposer(false);
      const context = parseWorkspaceFileContext(event.dataTransfer.getData(WORKSPACE_FILE_MIME));
      if (context) addWorkspaceFileContext(context);
      return;
    }
    const nativeWindowDrop = event.dataTransfer.types.includes(NATIVE_WINDOW_DRAG_MIME);
    if (!nativeWindowDrop && !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOverComposer(false);
    const files = nativeWindowDrop ? [] : Array.from(event.dataTransfer.files);
    if (!nativeWindowDrop) focusComposer();
    const surfaceFiles = files.filter((file) => file.type === SURFACE_ATTACHMENT_TYPE);
    if (!nativeWindowDrop && surfaceFiles.length === 0) {
      addComposerImages(files);
      return;
    }
    if (!composerAttachmentLocation) return;
    const requiresReplacement =
      composerFilesRef.current.length + composerImagesRef.current.length + files.length >
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
    if (
      pendingUserInputs.length > 0 ||
      ((nativeWindowDrop || requiresReplacement) &&
        (files.length > 1 || !canAttachNativeWindow(composerAttachmentLocation)))
    ) {
      toastManager.add({
        type: "error",
        title: pendingUserInputs.length
          ? ANSWER_BEFORE_ATTACHING
          : `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`,
      });
      return;
    }
    const approveWindow = nativeWindowDrop
      ? takeNativeWindowDrop(event.dataTransfer, composerAttachmentLocation)
      : undefined;
    if (nativeWindowDrop && !approveWindow) return;
    const attachmentRequest = Symbol();
    surfaceRevealRequest.current = attachmentRequest;
    const isCurrent = () => surfaceRevealRequest.current === attachmentRequest;
    if (approveWindow) {
      void approveWindow(() => isCurrent() && !hasPendingUserInputRef.current);
      return;
    }
    void (async () => {
      // Confirm sequentially: the custom confirm dialog can display one resource at a time.
      const prepared: File[] = [];
      for (const file of files) {
        const attachment =
          file.type === SURFACE_ATTACHMENT_TYPE
            ? await prepareDroppedSurfaceAttachment(
                composerAttachmentLocation,
                file,
                isCurrent,
                requiresReplacement,
              )
            : file;
        if (!attachment) return;
        prepared.push(attachment);
      }
      if (!isCurrent() || hasPendingUserInputRef.current) return;
      const nativeWindow = prepared.find((file) =>
        isNativeWindowAttachment(composerAttachmentLocation, file),
      );
      if (nativeWindow) {
        addSurfaceFileToDraft(composerAttachmentLocation, nativeWindow);
        addComposerImages(
          prepared.filter((file) => !isNativeWindowAttachment(composerAttachmentLocation, file)),
        );
      } else addComposerImages(prepared);
    })().catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : "Could not attach target.",
      }),
    );
  };

  const onComposerDropCapture = (event: React.DragEvent<HTMLDivElement>) => {
    const { dataTransfer } = event;
    if (dataTransfer.types.includes(WORKSPACE_FILE_MIME) || isAgentThreadDragEvent(event)) {
      onComposerDrop(event);
      return;
    }
    if (dataTransfer.types.includes(NATIVE_WINDOW_DRAG_MIME)) {
      event.stopPropagation();
      onComposerDrop(event);
      return;
    }
    if (
      dataTransfer.types.includes("Files") ||
      !dataTransfer.types.includes(BROWSER_SELECTION_DRAG_MIME)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOverComposer(false);
    if (!composerAttachmentLocation) return;
    window.dispatchEvent(
      new CustomEvent<BrowserSelectionDrop>(BROWSER_SELECTION_DROP_EVENT, {
        detail: {
          dragToken: dataTransfer.getData(BROWSER_SELECTION_DRAG_MIME),
          droppedText: dataTransfer.getData("text/plain"),
          location: composerAttachmentLocation,
        },
      }),
    );
  };

  const onConfirmRewind = async (restoreFiles: boolean) => {
    const selection = rewindSelection?.key === rewindKey ? rewindSelection : null;
    const api = threadApi;
    const projection = projectionRef.current;
    setRewindSelection(null);
    if (!selection || !api || !activeThread || !projection || isRevertingCheckpoint) return;
    const threadId = activeThread.id;
    const currentTarget = checkpointRewindTargets(projection).get(selection.messageId);
    const message = activeThread.messages.find((item) => item.id === selection.messageId);
    if (
      !currentTarget ||
      currentTarget.checkpoint.id !== selection.checkpoint.id ||
      !message ||
      message.role !== "user" ||
      (restoreFiles && !canRestoreCheckpointFiles(currentTarget.checkpoint, projection))
    ) {
      setThreadError(threadId, "The thread has changed. Select a message to rewind again.");
      return;
    }
    if (
      phase === "running" ||
      phase === "connecting" ||
      isConnecting ||
      sendInFlightRef.current ||
      persistingDraftRef.current ||
      projection.runs.some((run) =>
        ["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
      )
    ) {
      setThreadError(
        threadId,
        "Stop the current run and clear the message queue before rewinding.",
      );
      return;
    }
    if (!beginCheckpointRewind(rewindKey)) return;

    const scope = composerScopeRef.current;
    const draftKey = environmentId ? scopedComposerThreadId(environmentId, threadId) : threadId;
    const readDraft = () => useComposerDraftStore.getState().draftsByThreadId[draftKey];
    setThreadError(threadId, null);
    try {
      const attachments = await loadRewindAttachments(api.assets, message.attachments ?? []);
      const draft = readDraft();
      if (
        (draft?.images.length ?? 0) + (draft?.files.length ?? 0) + attachments.length >
        PROVIDER_SEND_TURN_MAX_ATTACHMENTS
      ) {
        throw new Error(
          "Make room for this message’s attachments in the composer before rewinding.",
        );
      }
      await waitForCheckpointRewind({
        api: api.orchestration,
        threadId,
        target: currentTarget,
        requestId: newCommandId(),
        restoreFiles,
      });

      const priorPrompt = readDraft()?.prompt ?? "";
      const restoredPrompt = deriveDisplayedUserMessageState(message.text).copyText;
      const nextPrompt = [priorPrompt, restoredPrompt].filter(Boolean).join("\n\n");
      setComposerDraftPrompt(threadId, nextPrompt);
      addComposerDraftImages(
        threadId,
        attachments.flatMap((attachment) =>
          attachment.type === "image"
            ? [
                {
                  ...attachment,
                  id: crypto.randomUUID(),
                  previewUrl: URL.createObjectURL(attachment.file),
                },
              ]
            : [],
        ),
      );
      addComposerDraftFiles(
        threadId,
        attachments.flatMap((attachment) =>
          attachment.type === "file" ? [{ ...attachment, id: crypto.randomUUID() }] : [],
        ),
      );
      if (composerScopeRef.current === scope) {
        promptRef.current = nextPrompt;
        scheduleComposerFocus();
      }
      toastManager.add({ type: "success", title: "Conversation rewound" });
    } catch (error) {
      setThreadError(
        threadId,
        error instanceof Error ? error.message : "Could not rewind the conversation.",
      );
    } finally {
      finishCheckpointRewind(rewindKey);
    }
  };

  const onCompactContext = useCallback(async () => {
    if (compactDisabled || !activeThread || sendInFlightRef.current) {
      return;
    }
    const api = threadApi;
    if (!api) return;

    // Compaction is a standalone command; the draft and its attachments stay local.
    const threadId = activeThread.id;
    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    sendInFlightRef.current = true;
    beginSendPhase("sending-turn");
    setThreadError(threadId, null);
    setOptimisticUserMessages((messages) => [
      ...messages,
      {
        id: messageId,
        role: "user",
        text: "/compact",
        turnId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      },
    ]);
    scrollMessagesToBottom();
    try {
      await persistThreadSettingsForNextTurn({
        threadId,
        createdAt,
        runtimeMode,
        interactionMode,
      });
      await api.orchestration.dispatchCommand({
        type: "message.dispatch",
        commandId: newCommandId(),
        threadId,
        messageId,
        text: "/compact",
        attachments: [],
        modelSelection: selectedModelSelection,
        dispatchMode: { type: "start_immediately" },
      });
    } catch (err) {
      setOptimisticUserMessages((messages) =>
        messages.filter((message) => message.id !== messageId),
      );
      setThreadError(threadId, err instanceof Error ? err.message : "Failed to compact context.");
    } finally {
      sendInFlightRef.current = false;
      resetSendPhase();
    }
  }, [
    activeThread,
    beginSendPhase,
    compactDisabled,
    interactionMode,
    persistThreadSettingsForNextTurn,
    resetSendPhase,
    runtimeMode,
    scrollMessagesToBottom,
    selectedModelSelection,
    setThreadError,
    threadApi,
  ]);

  const currentPreviewAnnotations = composerPreviewAnnotations;
  const sendMessage = async (
    e?: { preventDefault: () => void },
    queued?: QueuedMessage,
    dictatedDraft?: ReturnType<typeof useComposerDraftStore.getState>["draftsByThreadId"][ThreadId],
  ) => {
    const composerImages = queued
      ? hydrateImagesFromPersisted(queued.attachments ?? [])
      : (dictatedDraft?.images ?? composerImagesRef.current);
    const composerFiles: ComposerFileAttachment[] = queued
      ? hydrateImagesFromPersisted(queued.files ?? []).map((file) => ({
          type: "file" as const,
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          file: file.file,
        }))
      : (dictatedDraft?.files ?? composerFilesRef.current);
    if (
      queued &&
      (composerImages.length !== (queued.attachments?.length ?? 0) ||
        composerFiles.length !== (queued.files?.length ?? 0))
    )
      throw new Error("A queued attachment could not be restored. Reattach it before retrying.");
    const composerTerminalContexts = queued
      ? []
      : (dictatedDraft?.terminalContexts ?? composerTerminalContextsRef.current);
    const composerPreviewAnnotations = queued
      ? []
      : (dictatedDraft?.previewAnnotations ?? currentPreviewAnnotations);
    const composerReviewComments = queued
      ? []
      : (dictatedDraft?.reviewComments ?? composerReviewCommentsRef.current);
    e?.preventDefault();
    const api = threadApi;
    if (!api || !activeThread) {
      toastManager.add({
        type: "error",
        title: "Message retained",
        description: "This thread's environment is not connected. Reconnect it and retry sending.",
      });
      return false;
    }
    if (
      isSendBusy ||
      isConnecting ||
      isRevertingCheckpoint ||
      useCheckpointRewindPending.getState().has(rewindKey) ||
      sendInFlightRef.current ||
      persistingDraftRef.current
    )
      return;
    if (activePendingProgress) {
      onAdvanceActivePendingUserInput();
      return;
    }
    const promptBeforeRouting = queued?.text ?? dictatedDraft?.prompt ?? promptRef.current;
    const modeCommand = parseStandaloneComposerSlashCommand(promptBeforeRouting);
    const standaloneModeCommand =
      !queued &&
      !composerImages.length &&
      !composerFiles.length &&
      !composerTerminalContexts.length &&
      !composerReviewComments.length &&
      !composerPreviewAnnotations.length;
    if (planConflict && standaloneModeCommand && modeCommand === "default") {
      handleInteractionModeChange("default");
      promptRef.current = "";
      setPrompt("");
      setComposerTrigger(null);
      setComposerCursor(0);
      setComposerHighlightedItemId(null);
      return false;
    }
    const implementingPlan =
      showPlanFollowUpPrompt && !promptBeforeRouting.trim() && !queued && !isT3Worker;
    if (planUnavailable && (modeCommand === "plan" || (planConflict && !implementingPlan))) {
      toastManager.add({ type: "warning", title: planUnavailable });
      return false;
    }
    // A message that ends in `@machine` or `@auto` is routed there and sent without that word.
    const actionWithoutArguments =
      workspaceAgentAction(promptBeforeRouting) !== null &&
      /^[@/]\S+$/.test(splitClaudeUltrathinkPrefix(promptBeforeRouting).body.trim());
    const mentionRoute =
      queued || dictatedDraft || isT3Worker || actionWithoutArguments
        ? null
        : resolveMentionAtSend(promptBeforeRouting);
    if (
      multipleDraft &&
      !queued &&
      (mentionRoute || !canChooseMultipleModels || isOvermindComposerPrompt(promptBeforeRouting))
    ) {
      toastManager.add({
        type: "warning",
        title: "Choose one model for this action",
        description:
          "Multiple models run in separate worktrees on the current machine. Remove the machine mention or choose one model.",
      });
      return false;
    }
    if (mentionRoute) {
      promptRef.current = mentionRoute.text;
      setPrompt(mentionRoute.text);
      if (mentionRoute.warning) {
        toastManager.add({ type: "warning", ...mentionRoute.warning });
        return false;
      }
      if (mentionRoute.target && mentionRoute.target.environmentId !== environmentId) {
        void onMachineChange(mentionRoute.target);
        return false;
      }
    }
    const promptForSend = mentionRoute?.text ?? promptBeforeRouting;
    if (isT3Worker) {
      if (t3RunActive || queued || !activeProject) return false;
      if (
        composerImages.length ||
        composerFiles.length ||
        composerTerminalContexts.length ||
        composerPreviewAnnotations.length ||
        composerReviewComments.length
      ) {
        setThreadError(threadId, "Remove attachments and workspace context before sending to T3.");
        return false;
      }
      if (isOvermindComposerPrompt(promptForSend)) {
        setThreadError(threadId, "Overmind is available on Tabs machines.");
        return false;
      }
      const text = promptForSend.trim();
      if (!text) return false;
      if (workspaceAgentAction(text)) {
        setThreadError(threadId, "Workspace actions are available on Tabs machines.");
        return false;
      }
      const validationMessage = getComposerPromptLengthValidationMessage(text);
      if (validationMessage) {
        setSubmissionValidationMessage(validationMessage);
        return false;
      }
      const scopeForSend = composerScopeRef.current;
      const fingerprint = JSON.stringify([
        scopeForSend,
        text,
        selectedModelSelection,
        runtimeMode,
        interactionMode,
      ]);
      // A lost acknowledgment can leave the initial launch accepted. Resend the
      // same stock command and message IDs when retrying the same submission.
      const submission =
        t3SubmissionRef.current?.fingerprint === fingerprint
          ? t3SubmissionRef.current
          : {
              fingerprint,
              commandId: newCommandId(),
              messageId: newMessageId(),
              existingThread: isServerThread ? { worktreePath: activeThread.worktreePath } : null,
            };
      t3SubmissionRef.current = submission;
      setSubmissionValidationMessage(null);
      sendInFlightRef.current = true;
      beginSendPhase("sending-turn");
      setThreadError(threadId, null);
      try {
        const projection = await sendT3WorkerMessage(
          await environmentApi(environmentId),
          {
            threadId,
            projectId: activeProject.id,
            commandId: submission.commandId,
            creationSource: "web",
            title: truncateTitle(text),
            modelSelection: selectedModelSelection,
            runtimeMode,
            interactionMode,
            initialMessage: { messageId: submission.messageId, text, attachments: [] },
          },
          activeProject.cwd,
          submission.existingThread,
          async () =>
            (await confirm(T3_UNBORN_CHECKOUT_CONFIRMATION)) &&
            composerScopeRef.current === scopeForSend,
        );
        if (projection === undefined) return false;
        if (projection) applyThreadProjectionToAtoms(projection, environmentId);
        if (t3SubmissionRef.current === submission) t3SubmissionRef.current = null;
        if (composerScopeRef.current === scopeForSend && promptRef.current === promptForSend) {
          promptRef.current = "";
          clearComposerDraftContent(threadId);
        }
        return true;
      } finally {
        sendInFlightRef.current = false;
        resetSendPhase();
      }
    }
    const {
      trimmedPrompt: trimmed,
      sendableTerminalContexts: sendableComposerTerminalContexts,
      expiredTerminalContextCount,
      hasSendableContent,
    } = deriveComposerSendState({
      prompt: promptForSend,
      imageCount: composerImages.length,
      fileCount: composerFiles.length,
      contextCount: composerPreviewAnnotations.length + composerReviewComments.length,
      terminalContexts: composerTerminalContexts,
    });
    const actionProviderDriver = activeProviderStatus?.driver ?? selectedProvider;
    if (
      !queued &&
      isUsageLimitsCommand(trimmed) &&
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      composerTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0 &&
      showUsageLimits()
    ) {
      promptRef.current = "";
      setPrompt("");
      setComposerCursor(0);
      setComposerTrigger(null);
      setComposerHighlightedItemId(null);
      return false;
    }
    if (trimmed.toLowerCase() === "/clear") {
      if (!queued && freshSessionAvailable) {
        promptRef.current = "";
        setPrompt("");
        setComposerHighlightedItemId(null);
        setComposerCursor(0);
        setComposerTrigger(null);
        setFreshSessionArmed(freshSessionKey, true);
      }
      return false;
    }
    if (queued && showPlanFollowUpPrompt && activeProposedPlan) return false;
    if (showPlanFollowUpPrompt && activeProposedPlan) {
      const followUp = resolvePlanFollowUpSubmission({
        draftText: trimmed,
        planMarkdown: activeProposedPlan.planMarkdown,
      });
      const followUpText = workspaceActionPrompt(
        followUp.text,
        activeProjectId,
        actionProviderDriver,
      );
      const validationMessage = getComposerPromptLengthValidationMessage(followUpText);
      if (validationMessage) {
        setSubmissionValidationMessage(validationMessage);
        return;
      }
      setSubmissionValidationMessage(null);
      promptRef.current = "";
      clearComposerDraftContent(activeThread.id);
      setComposerHighlightedItemId(null);
      setComposerCursor(0);
      setComposerTrigger(null);
      await onSubmitPlanFollowUp({
        text: followUpText,
        interactionMode: followUp.interactionMode,
      });
      return;
    }
    const standaloneSlashCommand =
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      sendableComposerTerminalContexts.length === 0
        ? parseStandaloneComposerSlashCommand(trimmed)
        : null;
    // `/side` and `/btw` ask about this thread in a side chat, never in the thread itself.
    const sideChatCommand =
      !compact &&
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      sendableComposerTerminalContexts.length === 0
        ? parseSideChatCommand(trimmed)
        : null;
    if (sideChatCommand && multipleDraft) {
      toastManager.add({ type: "warning", title: "Choose one model to start a side chat" });
      return false;
    }
    if (sideChatCommand) {
      if (queued)
        throw new Error("Run composer commands directly; queued messages send agent follow-ups.");
      const started = await startSideChat({
        environmentId,
        parentThreadId: activeThread.id,
        settings: { runtimeMode, modelSelection: selectedModelSelection },
        prompt: sideChatCommand.prompt,
        navigate: (childId) => {
          if (environmentId)
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: childId },
            });
        },
        onError: (description) =>
          toastManager.add({ type: "error", title: "Could not start a side chat", description }),
      });
      if (started) {
        promptRef.current = "";
        clearComposerDraftContent(activeThread.id);
        setComposerHighlightedItemId(null);
        setComposerCursor(0);
        setComposerTrigger(null);
      }
      return;
    }
    if (queued && (standaloneSlashCommand || trimmed.toLowerCase() === "/compact"))
      throw new Error("Run composer commands directly; queued messages send agent follow-ups.");
    if (standaloneSlashCommand) {
      if (!handleInteractionModeChange(standaloneSlashCommand)) return false;
      promptRef.current = "";
      clearComposerDraftContent(activeThread.id);
      setComposerHighlightedItemId(null);
      setComposerCursor(0);
      setComposerTrigger(null);
      return;
    }
    if (trimmed.toLowerCase() === "/compact") {
      if (!compactDisabled) {
        promptRef.current = "";
        setPrompt("");
        setComposerHighlightedItemId(null);
        setComposerCursor(0);
        setComposerTrigger(null);
        void onCompactContext();
      }
      return;
    }
    // `@relay` texts the notebook: quick things are saved here without an agent turn.
    if (
      !queued &&
      isRelayMessage(promptForSend) &&
      composerImages.length === 0 &&
      composerFiles.length === 0 &&
      sendableComposerTerminalContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0
    ) {
      const relayIntent = parseRelayCommand(promptForSend);
      if (relayIntent.type === "empty") return;
      if (relayIntent.type !== "agent") {
        promptRef.current = "";
        clearComposerDraftContent(activeThread.id);
        setComposerHighlightedItemId(null);
        setComposerCursor(0);
        setComposerTrigger(null);
        const saved = await presentRelayRun(
          runRelayQuickIntent(relayIntent, {
            api: api.relayNotebook,
            projectId: activeThread.projectId,
            threadId: isServerThread ? activeThread.id : null,
          }),
        );
        if (!saved && promptRef.current.length === 0) {
          promptRef.current = promptForSend;
          setPrompt(promptForSend);
          setComposerCursor(collapseExpandedComposerCursor(promptForSend, promptForSend.length));
        }
        return;
      }
    }
    if (!hasSendableContent) {
      if (expiredTerminalContextCount > 0) {
        const toastCopy = buildExpiredTerminalContextToastCopy(
          expiredTerminalContextCount,
          "empty",
        );
        toastManager.add({
          type: "warning",
          title: toastCopy.title,
          description: toastCopy.description,
        });
      }
      return;
    }
    const providerInputWithContexts = composerPreviewAnnotations.reduce(
      (text, annotation) => appendPreviewAnnotationPrompt(text, annotation),
      appendTerminalContextsToPrompt(promptForSend, sendableComposerTerminalContexts),
    );
    if (multipleDraft && !queued && activeProject) {
      if (readMultipleModelDraft(freshSessionKey) !== multipleDraft || multipleDraft.busy)
        return false;
      const startingDraft = useComposerDraftStore.getState().draftsByThreadId[composerDraftKey];
      const scope = composerScopeRef.current;
      const text = outgoingRelayText(
        appendReviewCommentsToPrompt(providerInputWithContexts, composerReviewComments),
      );
      const targets = multipleDraft.selections.map((picked) => {
        const target = sameModelTarget(picked, selectedModelSelection)
          ? selectedModelSelection
          : picked;
        const provider = target.instanceId as ProviderKind;
        const account = getProviderSnapshot(providerStatuses, provider);
        if (
          !account?.enabled ||
          account.availability === "unavailable" ||
          account.capabilities?.agentSessions === "unsupported" ||
          account.auth.status === "authenticated_unentitled" ||
          account.auth.status === "unauthenticated"
        ) {
          throw new Error(
            (account?.displayName ?? provider) +
              " is unavailable. Check this account or remove it from the selection.",
          );
        }
        const state = getComposerProviderState({
          provider,
          model: target.model,
          models: account.models,
          prompt: promptForSend,
          modelOptions: target.options,
        });
        const outgoing = formatOutgoingPrompt({
          provider,
          model: target.model,
          models: account.models,
          effort: state.promptEffort,
          text:
            workspaceActionPrompt(text, activeProjectId, account.driver) ||
            IMAGE_ONLY_BOOTSTRAP_PROMPT,
        });
        const warning = getComposerPromptLengthValidationMessage(outgoing);
        if (warning) throw new Error(warning);
        const { label, name } = modelTargetName(target, providerStatuses);
        const subject =
          trimmed || composerImages[0]?.name || composerFiles[0]?.name || "New thread";
        return {
          title: truncateTitle(label + " · " + name + " — " + subject, 90),
          account,
          selection: makeAppModelSelection(provider, target.model, state.modelOptionsForDispatch),
          text: outgoing,
        };
      });
      setSubmissionValidationMessage(null);
      const busy = { ...multipleDraft, busy: true };
      setMultipleModelDraft(freshSessionKey, busy);
      sendInFlightRef.current = true;
      try {
        const accounts = new Set(targets.map((item) => item.account));
        for (const account of accounts) {
          if (
            !(await confirmProviderBilling(environmentId, account, confirm)) ||
            composerScopeRef.current !== scope
          )
            return false;
        }
        const client = await environmentApi(activeProject.environmentId);
        if (composerScopeRef.current !== scope) return false;
        const workspace = await resolveNewWorktree(client, activeProject);
        const baseRef =
          workspace.baseRef?.trim() ||
          (workspace.taskFolder
            ? "HEAD"
            : (await client.vcs.refreshStatus({ cwd: activeProject.cwd })).refName);
        if (!baseRef) throw new Error("Choose a base branch for the new worktrees.");
        const attachments = await readTurnAttachments(composerImages, composerFiles);
        if (composerScopeRef.current !== scope || readMultipleModelDraft(freshSessionKey) !== busy)
          return false;
        const { launched, failed } = await launchModelBatch(client, {
          scope: freshSessionKey,
          projectId: activeProject.id,
          runtimeMode,
          interactionMode,
          baseRef,
          repositoryPaths: workspace.selected,
          attachments,
          attachmentKeys: [...composerImages, ...composerFiles].map((file) => file.id),
          targets,
          retries: multipleDraft.retries,
          newIds: () => ({
            threadId: newThreadId(),
            messageId: newMessageId(),
            commandId: newCommandId(),
          }),
        });
        const store = useComposerDraftStore.getState();
        const unchanged = sameDraftContent(store.draftsByThreadId[composerDraftKey], startingDraft);
        const ownsSelection = readMultipleModelDraft(freshSessionKey) === busy;
        if (launched.length) void invalidateGitQueries(queryClient);
        if (failed.length > 0) {
          const retryDraft = {
            selections: failed.map(({ retry }) => retry.selection),
            retries: failed.map(({ retry }) => retry),
            busy: false,
          };
          if (ownsSelection && !unchanged && startingDraft) {
            setMultipleModelDraft(freshSessionKey);
            offerModelDraftRestore(composerDraftKey, startingDraft, retryDraft);
            return false;
          }
          if (ownsSelection) setMultipleModelDraft(freshSessionKey, retryDraft);
          const first = failed[0]!;
          const { label, name } = modelTargetName(first.retry.selection, providerStatuses);
          toastManager.add({
            type: "warning",
            title:
              launched.length +
              " of " +
              targets.length +
              " started · " +
              failed.length +
              " to retry",
            description:
              label +
              " · " +
              name +
              " — " +
              (first.error instanceof Error ? first.error.message : "Launch was not confirmed."),
          });
          return false;
        }
        if (ownsSelection) {
          setMultipleModelDraft(freshSessionKey);
          if (unchanged) {
            if (composerScopeRef.current === scope) {
              promptRef.current = "";
              setComposerHighlightedItemId(null);
              setComposerCursor(0);
              setComposerTrigger(null);
            }
            store.clearComposerContent(composerDraftKey);
          }
        }
        toastManager.add({
          type: "success",
          title:
            launched.length === 1
              ? "Thread started in a new worktree"
              : launched.length + " threads started in separate worktrees",
        });
        return true;
      } catch (error) {
        if (error !== WORKTREE_LAYOUT_CANCELLED)
          toastManager.add({
            type: "error",
            title: "Could not start worktrees",
            description: error instanceof Error ? error.message : String(error),
          });
        return false;
      } finally {
        if (readMultipleModelDraft(freshSessionKey) === busy)
          setMultipleModelDraft(freshSessionKey, multipleDraft);
        if (composerScopeRef.current === scope) sendInFlightRef.current = false;
      }
    }
    const providerInputForValidation = formatOutgoingPrompt({
      provider: selectedProvider,
      model: selectedModel,
      models: selectedProviderModels,
      effort: selectedPromptEffort,
      text:
        workspaceActionPrompt(
          appendReviewCommentsToPrompt(providerInputWithContexts, composerReviewComments),
          activeProjectId,
          actionProviderDriver,
        ) || IMAGE_ONLY_BOOTSTRAP_PROMPT,
    });
    const validationMessage = getComposerPromptLengthValidationMessage(providerInputForValidation);
    if (validationMessage) {
      setSubmissionValidationMessage(validationMessage);
      return;
    }
    setSubmissionValidationMessage(null);
    if (!activeProject) return;

    // Check provider entitlement & authentication before initiating turn dispatch
    const activeProviderSnapshot = getProviderSnapshot(providerStatuses, selectedProvider);
    if (!activeProviderSnapshot?.enabled || activeProviderSnapshot.availability === "unavailable") {
      setThreadError(
        activeThread.id,
        "This account is unavailable on this machine. Choose an account in the model picker to continue.",
      );
      return;
    }
    if (activeProviderSnapshot.capabilities?.agentSessions === "unsupported") {
      setThreadError(
        activeThread.id,
        `${activeProviderSnapshot?.displayName ?? selectedProvider} provides text generation only. Select an agent provider to send this draft.`,
      );
      return;
    }
    if (
      activeProviderSnapshot &&
      activeProviderSnapshot.auth?.status === "authenticated_unentitled"
    ) {
      toastManager.add({
        type: "warning",
        title: "No active Copilot seat",
        description:
          "Your connected GitHub account does not have an active Copilot subscription. Configure authentication in Settings → Providers.",
      });
      return;
    }
    if (
      activeProviderSnapshot &&
      activeProviderSnapshot.installed &&
      activeProviderSnapshot.auth?.status === "unauthenticated"
    ) {
      toastManager.add({
        type: "warning",
        title: `${activeProviderSnapshot.displayName ?? selectedProvider} not authenticated`,
        description: `Please sign in to ${activeProviderSnapshot.displayName ?? selectedProvider} in Settings → Providers before sending a message.`,
      });
      return;
    }
    const billingScope = composerScopeRef.current;
    if (!(await confirmProviderBilling(environmentId, activeProviderSnapshot, confirm))) return;
    if (composerScopeRef.current !== billingScope) return;

    const threadIdForSend = activeThread.id;
    if (activeThreadIsSettled) {
      await api.orchestration.dispatchCommand({
        type: "thread.unsettle",
        commandId: newCommandId(),
        threadId: activeThread.id,
        reason: "user",
      });
    }
    const isFirstMessage = !isServerThread || activeThread.messages.length === 0;
    const shouldCreateWorktree = isFirstMessage && startsNewWorktree;

    sendInFlightRef.current = true;
    beginSendPhase(shouldCreateWorktree ? "preparing-worktree" : "sending-turn");

    const composerImagesSnapshot = [...composerImages];
    const composerFilesSnapshot = [...composerFiles];
    const composerTerminalContextsSnapshot = [...sendableComposerTerminalContexts];
    const composerPreviewAnnotationsSnapshot = [...composerPreviewAnnotations];
    const composerReviewCommentsSnapshot = [...composerReviewComments];
    // The goal seeds the thread title; the sent text keeps any Ultrathink line on top.
    const overmindGoal = parseOvermindSlashCommand(promptForSend);
    const messageTextWithContexts = appendTerminalContextsToPrompt(
      overmindSendText(promptForSend) ?? promptForSend,
      composerTerminalContextsSnapshot,
    );
    const messageTextWithPreviewAnnotations = composerPreviewAnnotationsSnapshot.reduce(
      (text, annotation) => appendPreviewAnnotationPrompt(text, annotation),
      messageTextWithContexts,
    );
    // An `@relay` message that reaches the agent carries a note about the `relay` tool.
    const messageTextForSend = outgoingRelayText(
      appendReviewCommentsToPrompt(
        messageTextWithPreviewAnnotations,
        composerReviewCommentsSnapshot,
      ),
    );
    const messageIdForSend = queued ? (queued.id as MessageId) : newMessageId();
    const messageCreatedAt = new Date().toISOString();
    const outgoingMessageText = formatOutgoingPrompt({
      provider: selectedProvider,
      model: selectedModel,
      models: selectedProviderModels,
      effort: selectedPromptEffort,
      text:
        workspaceActionPrompt(messageTextForSend, activeProjectId, actionProviderDriver) ||
        IMAGE_ONLY_BOOTSTRAP_PROMPT,
    });
    const turnAttachmentsPromise = readTurnAttachments(
      composerImagesSnapshot,
      composerFilesSnapshot,
    );
    const optimisticAttachments = [
      ...composerImagesSnapshot.map((image) => ({
        type: "image" as const,
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        previewUrl: image.previewUrl,
      })),
      ...composerFilesSnapshot.map((file) => ({
        type: "file" as const,
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      })),
    ];
    setOptimisticUserMessages((existing) => [
      ...existing,
      {
        id: messageIdForSend,
        role: "user",
        text: outgoingMessageText,
        ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
        createdAt: messageCreatedAt,
        streaming: false,
      },
    ]);
    // Sending a message should always bring the latest user turn into view.
    shouldAutoScrollRef.current = true;
    forceStickToBottom();

    setThreadError(threadIdForSend, null);
    if (expiredTerminalContextCount > 0) {
      const toastCopy = buildExpiredTerminalContextToastCopy(
        expiredTerminalContextCount,
        "omitted",
      );
      toastManager.add({
        type: "warning",
        title: toastCopy.title,
        description: toastCopy.description,
      });
    }
    setComposerHighlightedItemId(null);
    setComposerCursor(0);
    setComposerTrigger(null);

    let turnStartSucceeded = false;
    let nextThreadBranch = activeThread.branch;
    let nextThreadWorktreePath = activeThread.worktreePath;
    await (async () => {
      // On first message: lock in branch + create worktree if needed.
      if (shouldCreateWorktree) {
        const worktree = await prepareNewWorktree(api, activeProject);
        nextThreadBranch = worktree.branch;
        nextThreadWorktreePath = worktree.worktreePath;
        if (isLocalDraftThread) setDraftThreadContext(threadIdForSend, worktree);
        if (isServerThread) {
          await api.orchestration.dispatchCommand({
            type: "thread.metadata.update",
            commandId: newCommandId(),
            threadId: threadIdForSend,
            ...worktree,
          });
          // Keep local thread state in sync immediately so terminal drawer opens
          // with the worktree cwd/env instead of briefly using the project root.
          setStoreThreadBranch(
            threadIdForSend,
            worktree.branch,
            worktree.worktreePath,
            environmentId,
          );
        }
      }

      let firstComposerImageName: string | null = null;
      if (composerImagesSnapshot.length > 0) {
        const firstComposerImage = composerImagesSnapshot[0];
        if (firstComposerImage) {
          firstComposerImageName = firstComposerImage.name;
        }
      }
      let titleSeed = overmindGoal ?? trimmed;
      if (!titleSeed) {
        if (firstComposerImageName) {
          titleSeed = `Image: ${firstComposerImageName}`;
        } else if (composerFilesSnapshot[0]) {
          titleSeed = `File: ${composerFilesSnapshot[0].name}`;
        } else if (composerTerminalContextsSnapshot.length > 0) {
          titleSeed = formatTerminalContextLabel(composerTerminalContextsSnapshot[0]!);
        } else {
          titleSeed = "New thread";
        }
      }
      const title = truncateTitle(titleSeed);
      const threadCreateModelSelection: ModelSelection = makeAppModelSelection(
        selectedProvider,
        selectedModel || activeProject.defaultModelSelection?.model || DEFAULT_MODEL,
        selectedModelSelection.options,
      );

      if (isLocalDraftThread) {
        await ensureDraftThreadExists(api.orchestration, threadIdForSend, {
          title,
          projectId: activeProject.id,
          modelSelection: threadCreateModelSelection,
          runtimeMode,
          interactionMode,
          branch: nextThreadBranch,
          worktreePath: nextThreadWorktreePath,
        });
      }

      if (shouldCreateWorktree && nextThreadWorktreePath) {
        await runWorktreeSetup(activeProject, nextThreadWorktreePath);
      }

      // Auto-title from first message
      if (isFirstMessage && isServerThread) {
        await api.orchestration.dispatchCommand({
          type: "thread.metadata.update",
          commandId: newCommandId(),
          threadId: threadIdForSend,
          title,
        });
      }

      if (isServerThread) {
        await persistThreadSettingsForNextTurn({
          threadId: threadIdForSend,
          createdAt: messageCreatedAt,
          runtimeMode,
          interactionMode,
        });
      }

      beginSendPhase("sending-turn");
      const turnAttachments = await turnAttachmentsPromise;
      // Direct sends use the same durable outbox as scheduled intake. Persist
      // identity and attachment bytes before clearing the composer or sending.
      // Retry/reconnect can then replay exactly this message after a lost ACK.
      const freshContext = queued
        ? queued.freshContext === true
        : readFreshSessionArmed(freshSessionKey);
      enqueueMessage({
        id: messageIdForSend,
        threadId: threadIdForSend,
        environmentId,
        text: outgoingMessageText,
        createdAt: messageCreatedAt,
        attachments: turnAttachments.map((attachment, index) => ({
          ...attachment,
          id: optimisticAttachments[index]!.id,
        })),
        modelSelection: selectedModelSelection,
        dispatchMode: "start_immediately",
        ...(freshContext ? { freshContext: true } : {}),
      });
      if (!queued && freshContext) setFreshSessionArmed(freshSessionKey, false);
      const sameDraft = dictatedDraft
        ? useComposerDraftStore.getState().draftsByThreadId[composerDraftKey] === dictatedDraft
        : promptRef.current === promptForSend;
      if (!queued && sameDraft) {
        promptRef.current = "";
        clearComposerDraftContent(threadIdForSend);
      }
      await migrateLocalQueueToServer(environmentId, api, selectedModelSelection);
      const retained = useMessageQueueStore
        .getState()
        .queueByThread[threadIdForSend]?.find((message) => message.id === messageIdForSend);
      if (retained)
        throw new Error(
          retained.dispatchError ??
            "Message intake is still uncertain. Open Queue and retry this message to reconcile its delivery.",
        );
      turnStartSucceeded = true;
      void api.orchestration
        .getThreadProjection({ threadId: threadIdForSend })
        .then((projection) => applyThreadProjectionToAtoms(projection, environmentId))
        .catch((error: unknown) =>
          setThreadError(threadIdForSend, error instanceof Error ? error.message : String(error)),
        );
    })().catch(async (err: unknown) => {
      const retainedInOutbox = useMessageQueueStore
        .getState()
        .queueByThread[threadIdForSend]?.some((message) => message.id === messageIdForSend);
      if (retainedInOutbox) {
        setOptimisticUserMessages((existing) =>
          existing.filter((message) => message.id !== messageIdForSend),
        );
        toastManager.add({
          type: "error",
          title: "Message retained in Queue",
          description: `Open Queue and choose Retry. ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      if (
        !queued &&
        !retainedInOutbox &&
        !turnStartSucceeded &&
        promptRef.current.length === 0 &&
        composerImagesRef.current.length === 0 &&
        composerFilesRef.current.length === 0 &&
        composerTerminalContextsRef.current.length === 0 &&
        (useComposerDraftStore.getState().draftsByThreadId[activeThread.id]?.previewAnnotations
          .length ?? 0) === 0
      ) {
        setOptimisticUserMessages((existing) => {
          const removed = existing.filter((message) => message.id === messageIdForSend);
          for (const message of removed) {
            revokeUserMessagePreviewUrls(message);
          }
          const next = existing.filter((message) => message.id !== messageIdForSend);
          return next.length === existing.length ? existing : next;
        });
        promptRef.current = promptForSend;
        setPrompt(promptForSend);
        setComposerCursor(collapseExpandedComposerCursor(promptForSend, promptForSend.length));
        addComposerImagesToDraft(composerImagesSnapshot.map(cloneComposerImageForRetry));
        addComposerFilesToDraft(composerFilesSnapshot);
        addComposerTerminalContextsToDraft(composerTerminalContextsSnapshot);
        setComposerDraftPreviewAnnotations(activeThread.id, composerPreviewAnnotationsSnapshot);
        setComposerDraftReviewComments(activeThread.id, composerReviewCommentsSnapshot);
        setComposerTrigger(detectComposerTrigger(promptForSend, promptForSend.length));
      }
      if (!retainedInOutbox && !turnStartSucceeded) {
        setOptimisticUserMessages((existing) =>
          existing.filter((message) => message.id !== messageIdForSend),
        );
      }
      if (err !== WORKTREE_LAYOUT_CANCELLED) {
        setThreadError(
          threadIdForSend,
          err instanceof Error ? err.message : "Failed to send message.",
        );
      }
    });
    sendInFlightRef.current = false;
    if (!turnStartSucceeded) {
      resetSendPhase();
    }
    return turnStartSucceeded;
  };

  const onSend = async (e?: { preventDefault: () => void }, queued?: QueuedMessage) => {
    if (handoffSendBlockReason !== null) {
      e?.preventDefault();
      toastManager.add({ type: "info", title: handoffSendBlockReason });
      return false;
    }
    try {
      const finishing = !queued && finishComposerDictationForSend(freshSessionKey);
      if (!finishing) return await sendMessage(e, queued);
      e?.preventDefault();
      const startedScope = composerScopeRef.current;
      const text = await finishing;
      if (text === null || composerScopeRef.current !== startedScope) return false;
      const draft = useComposerDraftStore.getState().draftsByThreadId[composerDraftKey];
      if (draft?.prompt !== text) return false;
      return await sendMessage(undefined, undefined, draft);
    } catch (error: unknown) {
      sendInFlightRef.current = false;
      resetSendPhase();
      const detail = error instanceof Error ? error.message : String(error);
      setThreadError(threadId, detail);
      toastManager.add({ type: "error", title: "Could not send message", description: detail });
      return false;
    }
  };

  const stopRunId = activeThread
    ? (activeThread.activeRunId ??
      RunId.make(activeThread.session?.activeTurnId ?? activeThread.id))
    : undefined;
  const runStop = useChatRunStop({
    api: threadApi?.orchestration,
    environmentId,
    threadId: activeThread?.id,
    runId: stopRunId,
    running: phase === "running",
    canForce:
      environmentCapabilities?.threadForceStop === true && activeThread?.activeRunId != null,
  });
  const onInterrupt = runStop.stop;
  interruptRef.current = onInterrupt;
  sendRef.current = () => onSend();

  const onRespondToApproval = useCallback(
    async (requestId: ApprovalRequestId, decision: ProviderApprovalDecision) => {
      const api = threadApi;
      if (!api || !activeThreadId) return;

      setRespondingRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      await api.orchestration
        .dispatchCommand({
          type: "runtime-request.respond",
          commandId: newCommandId(),
          threadId: activeThreadId,
          requestId: RuntimeRequestId.make(requestId),
          decision,
        })
        .catch((err: unknown) => {
          setStoreThreadError(
            activeThreadId,
            err instanceof Error ? err.message : "Failed to submit approval decision.",
            environmentId,
          );
        });
      setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
    },
    [activeThreadId, environmentId, setStoreThreadError, threadApi],
  );

  const onRespondToUserInput = useCallback(
    async (
      requestId: ApprovalRequestId,
      answers: Record<string, unknown>,
      questionIds: readonly string[],
      draft: QuestionAttachmentDraft,
    ) => {
      const api = threadApi;
      if (!api || !activeThreadId) return;

      const responseKey = JSON.stringify([projectionKey, requestId]);
      const inFlight = questionResponsesInFlight.current;
      if (inFlight.has(responseKey)) return;
      inFlight.add(responseKey);
      setRespondingUserInputRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      let uploaded: Awaited<ReturnType<typeof uploadQuestionAttachments>> | undefined;
      let sent = false;
      try {
        setStoreThreadError(activeThreadId, null, environmentId);
        if (questionIds.some((id) => filesForQuestion(draft, id).length > 0)) {
          if (!questionAttachmentsSupported)
            throw new Error("This environment does not support question attachments.");
          uploaded = await uploadQuestionAttachments(api.assets, questionIds, draft);
          if (
            useQuestionAttachmentDrafts.getState()[projectionKey]?.requests[requestId] !== draft
          ) {
            throw new Error("The question changed while uploading attachments.");
          }
        }
        sent = true;
        await api.orchestration.dispatchCommand({
          type: "runtime-request.respond",
          commandId: newCommandId(),
          threadId: activeThreadId,
          requestId: RuntimeRequestId.make(requestId),
          answers,
          ...(uploaded ? { attachmentsByQuestionId: uploaded.attachmentsByQuestionId } : {}),
        });
        if (uploaded) void uploaded.release();
      } catch (err) {
        if (uploaded && !sent) void uploaded.release();
        setStoreThreadError(
          activeThreadId,
          err instanceof Error ? err.message : "Failed to submit user input.",
          environmentId,
        );
      } finally {
        inFlight.delete(responseKey);
        setRespondingUserInputRequestIds((existing) => existing.filter((id) => id !== requestId));
      }
    },
    [
      activeThreadId,
      environmentId,
      projectionKey,
      questionAttachmentsSupported,
      setStoreThreadError,
      threadApi,
    ],
  );

  const setActivePendingUserInputQuestionIndex = useCallback(
    (nextQuestionIndex: number) => {
      if (!activePendingUserInput) {
        return;
      }
      setPendingUserInputQuestionIndexByRequestId((existing) => ({
        ...existing,
        [activePendingUserInput.requestId]: nextQuestionIndex,
      }));
    },
    [activePendingUserInput],
  );

  const onSelectActivePendingUserInputOption = useCallback(
    (questionId: string, optionLabel: string, optionValue?: string) => {
      if (!activePendingUserInput) {
        return;
      }
      if (pendingDictationOwner) cancelComposerDictation(pendingDictationOwner);
      const requestId = activePendingUserInput.requestId;
      const previous: { customAnswer?: string } = {};
      setPendingUserInputAnswersByRequestId((existing) => {
        const customAnswer = existing[requestId]?.[questionId]?.customAnswer?.trim();
        if (customAnswer) previous.customAnswer = customAnswer;
        return {
          ...existing,
          [requestId]: {
            ...existing[requestId],
            [questionId]: {
              selectedOptionLabel: optionLabel,
              ...(optionValue ? { selectedOptionValue: optionValue } : {}),
              customAnswer: "",
            },
          },
        };
      });
      const displaced = previous.customAnswer;
      if (displaced) {
        setComposerDraftPrompt(
          threadId,
          carryDisplacedCustomAnswerIntoPrompt(getThreadDraftPrompt(), displaced),
        );
        displacedQuestionAnswersRef.current.push({
          draftId: attachmentDraftThreadId,
          requestId,
          questionId,
          text: displaced,
        });
        toastManager.add({
          type: "info",
          title: "Your typed text was set aside",
          description: "It will be back in the composer once the question is answered.",
        });
      }
      promptRef.current = "";
      setComposerCursor(0);
      setComposerTrigger(null);
    },
    [
      activePendingUserInput,
      attachmentDraftThreadId,
      getThreadDraftPrompt,
      pendingDictationOwner,
      setComposerDraftPrompt,
      setPendingUserInputAnswersByRequestId,
      threadId,
    ],
  );

  const onChangeActivePendingUserInputCustomAnswer = useCallback(
    (
      questionId: string,
      value: string,
      nextCursor: number,
      expandedCursor: number,
      cursorAdjacentToMention: boolean,
    ) => {
      if (!activePendingUserInput) {
        return;
      }
      const requestId = activePendingUserInput.requestId;
      const entries = displacedQuestionAnswersRef.current;
      const index = entries.findLastIndex(
        (entry) =>
          entry.draftId === attachmentDraftThreadId &&
          entry.requestId === requestId &&
          entry.questionId === questionId &&
          entry.text === value.trim(),
      );
      const displaced = entries[index];
      if (displaced) {
        const later = entries
          .slice(index + 1)
          .filter((entry) => entry.draftId === attachmentDraftThreadId)
          .map((entry) => entry.text);
        entries.splice(index, 1);
        const current = getThreadDraftPrompt();
        const next = withdrawDisplacedCustomAnswerFromPrompt(current, displaced.text, later);
        if (next !== current) setComposerDraftPrompt(threadId, next);
      }
      promptRef.current = value;
      setPendingUserInputAnswersByRequestId((existing) => ({
        ...existing,
        [activePendingUserInput.requestId]: {
          ...existing[activePendingUserInput.requestId],
          [questionId]: setPendingUserInputCustomAnswer(
            existing[activePendingUserInput.requestId]?.[questionId],
            value,
          ),
        },
      }));
      setComposerCursor(nextCursor);
      setComposerTrigger(
        cursorAdjacentToMention ? null : detectComposerTrigger(value, expandedCursor),
      );
    },
    [
      activePendingUserInput,
      attachmentDraftThreadId,
      getThreadDraftPrompt,
      setComposerDraftPrompt,
      setPendingUserInputAnswersByRequestId,
      threadId,
    ],
  );

  const advancePendingUserInput = useCallback(
    (dictatedText?: string) => {
      if (
        !activePendingUserInput ||
        !activePendingProgress ||
        activePendingIsResponding ||
        (questionAttachmentsSupported && !questionAttachmentsReady)
      ) {
        return;
      }
      const question = activePendingProgress.activeQuestion;
      const dictatedAnswers =
        dictatedText !== undefined && question
          ? {
              ...activePendingDraftAnswers,
              [question.id]: setPendingUserInputCustomAnswer(
                activePendingDraftAnswers[question.id],
                dictatedText,
              ),
            }
          : null;
      if (activePendingProgress.isLastQuestion) {
        const answers = dictatedAnswers
          ? buildPendingUserInputAnswers(
              activePendingUserInput.questions,
              dictatedAnswers,
              attachedQuestionIds,
            )
          : activePendingResolvedAnswers;
        if (answers) {
          void onRespondToUserInput(
            activePendingUserInput.requestId,
            answers,
            activePendingUserInput.questions.map((question) => question.id),
            questionAttachmentDraft,
          );
        }
        return;
      }
      const canAdvance = dictatedAnswers
        ? derivePendingUserInputProgress(
            activePendingUserInput.questions,
            dictatedAnswers,
            activePendingProgress.questionIndex,
            attachedQuestionIds,
          ).canAdvance
        : activePendingProgress.canAdvance;
      if (canAdvance) {
        setActivePendingUserInputQuestionIndex(activePendingProgress.questionIndex + 1);
      }
    },
    [
      activePendingDraftAnswers,
      activePendingIsResponding,
      activePendingProgress,
      activePendingResolvedAnswers,
      activePendingUserInput,
      attachedQuestionIds,
      onRespondToUserInput,
      questionAttachmentDraft,
      questionAttachmentsReady,
      questionAttachmentsSupported,
      setActivePendingUserInputQuestionIndex,
    ],
  );

  const advancePendingUserInputRef = useRef(advancePendingUserInput);
  useLayoutEffect(() => {
    advancePendingUserInputRef.current = advancePendingUserInput;
  }, [advancePendingUserInput]);
  const onAdvanceActivePendingUserInput = useCallback(() => {
    const finishing =
      pendingDictationOwner && finishComposerDictationForSend(pendingDictationOwner);
    if (!finishing) {
      advancePendingUserInputRef.current();
      return;
    }
    void finishing.then((text) => {
      if (text !== null && pendingDictationScope.current === pendingDictationOwner) {
        advancePendingUserInputRef.current(text);
      }
    });
  }, [pendingDictationOwner]);

  const commitPendingAnswerDictation = (
    text: string,
    selection: { readonly end: number },
    options: DictationCommitOptions,
  ) => {
    if (
      !activePendingQuestion ||
      !pendingDictationOwner ||
      pendingDictationScope.current !== pendingDictationOwner
    )
      return;
    const cursor = collapseExpandedComposerCursor(text, selection.end);
    onChangeActivePendingUserInputCustomAnswer(
      activePendingQuestion.id,
      text,
      cursor,
      selection.end,
      false,
    );
    if (!options.sendRequested) finishDictatedEdit(text, cursor, pendingDictationOwner);
  };

  const onPreviousActivePendingUserInputQuestion = useCallback(() => {
    if (!activePendingProgress) {
      return;
    }
    setActivePendingUserInputQuestionIndex(Math.max(activePendingProgress.questionIndex - 1, 0));
  }, [activePendingProgress, setActivePendingUserInputQuestionIndex]);

  const onSubmitPlanFollowUp = useCallback(
    async ({
      text,
      interactionMode: nextInteractionMode,
    }: {
      text: string;
      interactionMode: "default" | "plan";
    }) => {
      const api = threadApi;
      if (
        !api ||
        !activeThread ||
        !isServerThread ||
        isSendBusy ||
        isConnecting ||
        sendInFlightRef.current
      ) {
        return;
      }

      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }

      const threadIdForSend = activeThread.id;
      const messageIdForSend = newMessageId();
      const messageCreatedAt = new Date().toISOString();
      const outgoingMessageText = formatOutgoingPrompt({
        provider: selectedProvider,
        model: selectedModel,
        models: selectedProviderModels,
        effort: selectedPromptEffort,
        text: trimmed,
      });

      sendInFlightRef.current = true;
      beginSendPhase("sending-turn");
      setThreadError(threadIdForSend, null);
      setOptimisticUserMessages((existing) => [
        ...existing,
        {
          id: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          createdAt: messageCreatedAt,
          streaming: false,
        },
      ]);
      shouldAutoScrollRef.current = true;
      forceStickToBottom();

      try {
        await persistThreadSettingsForNextTurn({
          threadId: threadIdForSend,
          createdAt: messageCreatedAt,
          runtimeMode,
          interactionMode: nextInteractionMode,
        });

        // Keep the mode toggle and plan-follow-up banner in sync immediately
        // while the same-thread implementation turn is starting.
        setComposerDraftInteractionMode(threadIdForSend, nextInteractionMode);

        await api.orchestration.dispatchCommand({
          type: "message.dispatch",
          commandId: newCommandId(),
          threadId: threadIdForSend,
          messageId: messageIdForSend,
          text: outgoingMessageText,
          attachments: [],
          modelSelection: selectedModelSelection,
          dispatchMode: { type: "start_immediately" },
          ...(nextInteractionMode === "default" && activeProposedPlan
            ? {
                sourcePlanRef: {
                  threadId: activeThread.id,
                  planId: activeProposedPlan.id as any,
                },
              }
            : {}),
        });
        // Optimistically open the plan sidebar when implementing (not refining).
        // "default" mode here means the agent is executing the plan, which produces
        // step-tracking activities that the sidebar will display.
        if (nextInteractionMode === "default") {
          planSidebarDismissedForTurnRef.current = null;
          setPlanSidebarOpen(true);
        }
        sendInFlightRef.current = false;
      } catch (err) {
        setOptimisticUserMessages((existing) =>
          existing.filter((message) => message.id !== messageIdForSend),
        );
        setThreadError(
          threadIdForSend,
          err instanceof Error ? err.message : "Failed to send plan follow-up.",
        );
        sendInFlightRef.current = false;
        resetSendPhase();
      }
    },
    [
      activeThread,
      activeProposedPlan,
      beginSendPhase,
      forceStickToBottom,
      isConnecting,
      isSendBusy,
      isServerThread,
      persistThreadSettingsForNextTurn,
      resetSendPhase,
      runtimeMode,
      selectedPromptEffort,
      selectedModelSelection,
      selectedProvider,
      selectedProviderModels,
      setComposerDraftInteractionMode,
      setThreadError,
      selectedModel,
      threadApi,
    ],
  );

  const onImplementPlanInNewThread = useCallback(async () => {
    const api = threadApi;
    if (
      !api ||
      !activeThread ||
      !activeProject ||
      !activeProposedPlan ||
      !isServerThread ||
      isSendBusy ||
      isConnecting ||
      sendInFlightRef.current
    ) {
      return;
    }

    const createdAt = new Date().toISOString();
    const nextThreadId = newThreadId();
    const planMarkdown = activeProposedPlan.planMarkdown;
    const implementationPrompt = buildPlanImplementationPrompt(planMarkdown);
    const outgoingImplementationPrompt = formatOutgoingPrompt({
      provider: selectedProvider,
      model: selectedModel,
      models: selectedProviderModels,
      effort: selectedPromptEffort,
      text: implementationPrompt,
    });
    const nextThreadTitle = truncateTitle(buildPlanImplementationThreadTitle(planMarkdown));
    const nextThreadModelSelection: ModelSelection = selectedModelSelection;

    sendInFlightRef.current = true;
    beginSendPhase("sending-turn");
    const finish = () => {
      sendInFlightRef.current = false;
      resetSendPhase();
    };

    await api.orchestration
      .dispatchCommand({
        type: "thread.create",
        commandId: newCommandId(),
        threadId: nextThreadId,
        projectId: activeProject.id,
        title: nextThreadTitle,
        modelSelection: nextThreadModelSelection,
        runtimeMode,
        interactionMode: "default",
        branch: activeThread.branch,
        worktreePath: activeThread.worktreePath,
        createdAt,
      })
      .then(() => {
        return api.orchestration.dispatchCommand({
          type: "message.dispatch",
          commandId: newCommandId(),
          threadId: nextThreadId,
          messageId: newMessageId(),
          text: outgoingImplementationPrompt,
          attachments: [],
          modelSelection: selectedModelSelection,
          dispatchMode: { type: "start_immediately" },
          ...(activeProposedPlan
            ? {
                sourcePlanRef: {
                  threadId: activeThread.id,
                  planId: activeProposedPlan.id as any,
                },
              }
            : {}),
        });
      })
      .then(() => {
        // Signal that the plan sidebar should open on the new thread.
        planSidebarOpenOnNextThreadRef.current = true;
        return routeToThread(nextThreadId);
      })
      .catch(async (err) => {
        await api.orchestration
          .dispatchCommand({
            type: "thread.delete",
            commandId: newCommandId(),
            threadId: nextThreadId,
          })
          .catch(() => undefined);
        toastManager.add({
          type: "error",
          title: "Could not start implementation thread",
          description:
            err instanceof Error ? err.message : "An error occurred while creating the new thread.",
        });
      })
      .then(finish, finish);
  }, [
    activeProject,
    activeProposedPlan,
    activeThread,
    beginSendPhase,
    isConnecting,
    isSendBusy,
    isServerThread,
    routeToThread,
    resetSendPhase,
    runtimeMode,
    selectedPromptEffort,
    selectedModelSelection,
    selectedProvider,
    selectedProviderModels,
    syncServerReadModel,
    selectedModel,
    threadApi,
  ]);

  const applyThreadModelPick = useCallback(() => {
    if (isT3Worker || !threadApi || !serverThread) return;
    const draft = useComposerDraftStore.getState().draftsByThreadId[composerDraftKey];
    if (!draft?.modelSelectionExplicit || !draft.activeProvider) return;
    const pick = draft.modelSelectionByProvider[draft.activeProvider];
    // Another account may require a handoff. Leave outstanding questions and
    // approvals on the current session until a message is actually submitted.
    if (!pick || pick.instanceId !== serverThread.modelSelection.instanceId) return;
    void threadApi.orchestration
      .dispatchCommand({
        type: "thread.model-selection.set",
        commandId: newCommandId(),
        threadId,
        modelSelection: pick,
      })
      .catch((error: unknown) => {
        const current = useComposerDraftStore.getState().draftsByThreadId[composerDraftKey];
        if (
          !current?.activeProvider ||
          current.modelSelectionByProvider[current.activeProvider] !== pick
        )
          return;
        toastManager.add({
          type: "error",
          title: "Could not save this model for the thread",
          description: error instanceof Error ? error.message : "Try selecting it again.",
        });
      });
  }, [composerDraftKey, isT3Worker, serverThread, threadApi, threadId]);

  const onProviderModelSelect = useCallback(
    (
      provider: ProviderPickerKind,
      model: ModelSlug,
      options?: ReadonlyArray<import("@tabs/contracts").ProviderOptionSelection>,
    ) => {
      if (!activeThread || readMultipleModelDraft(freshSessionKey)?.busy) return;
      const account = getProviderSnapshot(providerStatuses, provider);
      if (
        !account?.enabled ||
        account.availability === "unavailable" ||
        account.capabilities?.agentSessions === "unsupported"
      ) {
        toastManager.add({ type: "warning", title: "This account is unavailable on this machine" });
        return;
      }
      const resolvedModel = resolveAppModelSelection(provider, settings, providerStatuses, model);
      const nextModelSelection: ModelSelection = makeAppModelSelection(
        provider,
        resolvedModel,
        options,
      );
      if (readMultipleModelDraft(freshSessionKey)) setMultipleModelDraft(freshSessionKey);
      setComposerDraftModelSelection(activeThread.id, nextModelSelection, { explicit: true });
      setStickyComposerModelSelection(nextModelSelection);
      applyThreadModelPick();
      scheduleComposerFocus();
    },
    [
      activeThread,
      freshSessionKey,
      applyThreadModelPick,
      scheduleComposerFocus,
      setComposerDraftModelSelection,
      setStickyComposerModelSelection,
      providerStatuses,
      settings,
    ],
  );
  const setPromptFromTraits = useCallback(
    (nextPrompt: string) => {
      const currentPrompt = promptRef.current;
      if (nextPrompt === currentPrompt) {
        scheduleComposerFocus();
        return;
      }
      promptRef.current = nextPrompt;
      setSubmissionValidationMessage(null);
      setPrompt(nextPrompt);
      const nextCursor = collapseExpandedComposerCursor(nextPrompt, nextPrompt.length);
      setComposerCursor(nextCursor);
      setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
      scheduleComposerFocus();
    },
    [scheduleComposerFocus, setPrompt],
  );
  const onFusedModelOptionsChange = useCallback(
    (nextOptions: ReadonlyArray<import("@tabs/contracts").ProviderOptionSelection> | undefined) => {
      const newMode = nextOptions?.find((o) => o.id === "mode")?.value;
      if (
        typeof newMode === "string" &&
        (newMode === "plan" || newMode === "default") &&
        newMode !== interactionMode
      ) {
        if (!handleInteractionModeChange(newMode)) return;
      }

      setComposerProviderModelOptions(threadId, selectedProvider, nextOptions, {
        persistSticky: true,
        model: selectedModel,
        explicit: true,
      });
      applyThreadModelPick();
    },
    [
      applyThreadModelPick,
      threadId,
      selectedProvider,
      selectedModel,
      interactionMode,
      handleInteractionModeChange,
      setComposerProviderModelOptions,
    ],
  );
  stepEffortRef.current = (direction) => {
    const caps = getProviderModelCapabilities(
      selectedProviderModels,
      selectedModel,
      selectedProvider,
    );
    const descriptors = getProviderOptionDescriptors({
      caps,
      selections: composerModelOptions?.[selectedProvider],
    });
    const next = stepEffort(descriptors, direction);
    if (next) onFusedModelOptionsChange(next);
  };
  const providerTraitsMenuContent = renderProviderTraitsMenuContent({
    provider: selectedProvider,
    threadId,
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedProvider],
    prompt,
    onPromptChange: setPromptFromTraits,
  });
  const providerTraitsPicker = renderProviderTraitsPicker({
    provider: selectedProvider,
    threadId,
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedProvider],
    prompt,
    onPromptChange: setPromptFromTraits,
  });
  previousWorktreeRef.current = () => {
    if (!activeProject) return;
    if (!isLocalDraftThread) {
      toastManager.add({
        type: "info",
        title: "Pick a worktree before the first message",
        description: "A started thread keeps the worktree it began in.",
      });
      return;
    }
    const choice = previousWorktreeChoice(
      threads,
      activeProject.id,
      activeProject.environmentId,
      draftThread?.worktreePath ?? null,
    );
    if (!choice) {
      toastManager.add({ type: "info", title: "No other worktree to go back to" });
      return;
    }
    setDraftThreadContext(threadId, {
      envMode: "worktree",
      branch: choice.branch,
      worktreePath: choice.worktreePath,
    });
    toastManager.add({
      type: "success",
      title: "Using the previous worktree",
      description: choice.branch ?? choice.worktreePath,
    });
    scheduleComposerFocus();
  };
  queueMessageRef.current = (steer) => void onQueueMessage(undefined, steer);
  const onEnvModeChange = useCallback(
    (mode: DraftThreadEnvMode) => {
      if (isLocalDraftThread) {
        setDraftThreadContext(threadId, { envMode: mode });
      }
      scheduleComposerFocus();
    },
    [isLocalDraftThread, scheduleComposerFocus, setDraftThreadContext, threadId],
  );

  const onMachineChange = useCallback(
    async (target: Project) => {
      if (
        !isLocalDraftThread ||
        envLocked ||
        !activeProject ||
        !target.environmentId ||
        target.environmentId === environmentId
      )
        return;
      if (
        composerImages.length ||
        composerFiles.length ||
        composerTerminalContexts.length ||
        composerPreviewAnnotations.length ||
        composerReviewComments.length
      ) {
        toastManager.add({
          type: "info",
          title: "Keep attached context on its machine",
          description:
            "Remove attachments and workspace context before changing machines. Your draft was kept.",
        });
        return;
      }
      markMachineSwitch();
      const actions = createScopedComposerDraftActions(target.environmentId);
      const existing = actions.getDraftThreadByProjectId(target.id);
      if (existing) {
        toastManager.add({
          type: "info",
          title: "A draft already exists on that machine",
          description: "Finish or clear that draft first. Your current message was kept.",
        });
        return;
      }
      try {
        const nextId = newThreadId();
        actions.setProjectDraftThreadId(target.id, nextId, {
          createdAt: new Date().toISOString(),
          runtimeMode,
          interactionMode,
          envMode: draftThread?.envMode ?? "local",
          branch: null,
          worktreePath: null,
        });
        actions.setPrompt(nextId, getThreadDraftPrompt());
        actions.setModelSelection(nextId, selectedModelSelection);
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: target.environmentId, threadId: nextId },
        });
        workspaceShellActions.setActiveProject(target.id);
        workspaceShellActions.rememberThread(target.id, nextId);
        clearProjectDraftThreadId(activeProject.id);
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not change machines",
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [
      isLocalDraftThread,
      envLocked,
      activeProject,
      environmentId,
      composerImages.length,
      composerFiles.length,
      composerTerminalContexts.length,
      composerPreviewAnnotations.length,
      composerReviewComments.length,
      runtimeMode,
      interactionMode,
      draftThread?.envMode,
      getThreadDraftPrompt,
      selectedModelSelection,
      navigate,
      clearProjectDraftThreadId,
    ],
  );

  // With "Choose the machine for me" on, a fresh draft that exists on several
  // machines is moved to one picked in proportion to the saved weights, once.
  const balancedDraftsRef = useRef(new Set<string>());
  useEffect(() => {
    if (!isLocalDraftThread || envLocked || !activeProject || isT3Worker) return;
    if (!settings.loadBalancingEnabled) return;
    if (balancedDraftsRef.current.has(threadId)) return;
    balancedDraftsRef.current.add(threadId);
    if (justSwitchedMachine()) return;
    if (draftThread?.branch || draftThread?.worktreePath) return;
    if (
      composerImagesRef.current.length ||
      composerFilesRef.current.length ||
      composerTerminalContextsRef.current.length ||
      composerReviewCommentsRef.current.length
    )
      return;
    const target = pickBalancedComposerMachine(
      settings.loadBalancingEnabled,
      connectedComposerMachines(activeProject, projects),
      settings.loadBalancingWeights,
      Math.random(),
    )?.project;
    if (!target || target.environmentId === environmentId) return;
    if (
      createScopedComposerDraftActions(target.environmentId!).getDraftThreadByProjectId(target.id)
    )
      return;
    markMachineSwitch();
    void onMachineChange(target);
  }, [
    activeProject,
    draftThread?.branch,
    draftThread?.worktreePath,
    envLocked,
    environmentId,
    isLocalDraftThread,
    isT3Worker,
    onMachineChange,
    projects,
    settings.loadBalancingEnabled,
    settings.loadBalancingWeights,
    threadId,
  ]);

  const extendReplacementRangeForTrailingSpace = (
    text: string,
    rangeEnd: number,
    replacement: string,
  ): number => {
    if (!replacement.endsWith(" ")) {
      return rangeEnd;
    }
    return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
  };

  const applyPromptReplacement = useCallback(
    (
      rangeStart: number,
      rangeEnd: number,
      replacement: string,
      options?: {
        expectedText?: string;
        focusEditorAfterReplace?: boolean;
        citationComment?: { start: number; sourceAnchor: AssistantCitationSourceAnchor };
      },
    ): boolean => {
      if (
        isComposerApprovalState ||
        (activePendingProgress && (!activePendingAllowsCustomAnswer || activePendingIsResponding))
      ) {
        return false;
      }
      const currentText = promptRef.current;
      const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
      const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
      if (
        options?.expectedText !== undefined &&
        currentText.slice(safeStart, safeEnd) !== options.expectedText
      ) {
        return false;
      }
      const next = replaceTextRange(promptRef.current, rangeStart, rangeEnd, replacement);
      const nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
      const nextExpandedCursor = expandCollapsedComposerCursor(next.text, nextCursor);
      if (options?.citationComment) {
        composerEditorRef.current?.requestCitationComment({
          previousValue: currentText,
          value: next.text,
          citationStart: options.citationComment.start,
          sourceAnchor: options.citationComment.sourceAnchor,
        });
      }
      promptRef.current = next.text;
      const activePendingQuestion = activePendingProgress?.activeQuestion;
      if (activePendingQuestion && activePendingUserInput) {
        setPendingUserInputAnswersByRequestId((existing) => ({
          ...existing,
          [activePendingUserInput.requestId]: {
            ...existing[activePendingUserInput.requestId],
            [activePendingQuestion.id]: setPendingUserInputCustomAnswer(
              existing[activePendingUserInput.requestId]?.[activePendingQuestion.id],
              next.text,
            ),
          },
        }));
      } else {
        setPrompt(next.text);
      }
      setComposerCursor(nextCursor);
      setComposerTrigger(detectComposerTrigger(next.text, nextExpandedCursor));
      if (options?.focusEditorAfterReplace !== false) {
        window.requestAnimationFrame(() => {
          if (promptRef.current !== next.text) return;
          composerEditorRef.current?.focusAt(nextCursor);
        });
      }
      return true;
    },
    [
      activePendingAllowsCustomAnswer,
      activePendingIsResponding,
      activePendingProgress,
      activePendingUserInput,
      isComposerApprovalState,
      setPendingUserInputAnswersByRequestId,
      setPrompt,
    ],
  );

  const canUseArtifactTemplate =
    !paintOnlyDisplayedTimeline &&
    !isComposerApprovalState &&
    pendingUserInputs.length === 0 &&
    !(
      loadedActiveProjection &&
      workspaceAgentContext &&
      isProviderNativeSubagentThread(workspaceAgentContext.thread)
    );
  const insertArtifactTemplate = useCallback(
    (template: CodexArtifactTemplate) => {
      if (!canUseArtifactTemplate) return;
      const draft = promptRef.current;
      const next = appendCodexArtifactTemplateUsePrompt(draft, template);
      if (next === draft) {
        scheduleComposerFocus();
        return;
      }
      applyPromptReplacement(draft.length, draft.length, next.slice(draft.length));
    },
    [applyPromptReplacement, canUseArtifactTemplate, scheduleComposerFocus],
  );
  const onUseArtifactTemplate = canUseArtifactTemplate ? insertArtifactTemplate : undefined;

  const readComposerSnapshot = useCallback((): {
    value: string;
    cursor: number;
    expandedCursor: number;
    terminalContextIds: string[];
  } => {
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursorRef.current,
      expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursorRef.current),
      terminalContextIds: composerTerminalContexts.map((context) => context.id),
    };
  }, [composerTerminalContexts]);

  const insertWorkspaceContext = useCallback(
    (text: string) => {
      const snapshot = readComposerSnapshot();
      const cursor = snapshot.expandedCursor;
      const prefix = cursor > 0 && !/\s/.test(snapshot.value[cursor - 1] ?? "") ? " " : "";
      const replacement = prefix + text;
      const inserted = applyPromptReplacement(cursor, cursor, replacement);
      if (!inserted) {
        toastManager.add({
          type: "warning",
          title: "Finish the pending request before adding context",
        });
      }
      return inserted;
    },
    [applyPromptReplacement, readComposerSnapshot],
  );
  useLayoutEffect(() => {
    if (
      !isActivePane ||
      threadSurface !== "chat" ||
      isComposerApprovalState ||
      !activePendingQuestion ||
      !activePendingAllowsCustomAnswer ||
      activePendingIsResponding
    ) {
      return;
    }
    const add = (event: Event) => {
      if (event.defaultPrevented) return;
      const detail = (event as CustomEvent<AddReviewCommentToAnswerDetail>).detail;
      if (detail?.threadId !== threadId || detail.environmentId !== referenceEnvironmentId) return;
      if (insertWorkspaceContext(`${inlineReviewComment(detail.comment)} `)) {
        event.preventDefault();
      }
    };
    window.addEventListener(ADD_REVIEW_COMMENT_TO_ANSWER_EVENT, add);
    return () => window.removeEventListener(ADD_REVIEW_COMMENT_TO_ANSWER_EVENT, add);
  }, [
    activePendingAllowsCustomAnswer,
    activePendingIsResponding,
    activePendingQuestion,
    insertWorkspaceContext,
    isActivePane,
    isComposerApprovalState,
    referenceEnvironmentId,
    threadId,
    threadSurface,
  ]);
  const addDroppedThreadContext = (
    target: NonNullable<ReturnType<typeof parseAgentThreadDrag>>,
  ) => {
    if (target.environmentId !== referenceEnvironmentId) {
      toastManager.add({
        type: "warning",
        title: "Choose a conversation in the same environment",
      });
      return;
    }
    if (target.threadId === threadId) return;
    const source = threads.find(
      (thread) => thread.id === target.threadId && thread.environmentId === target.environmentId,
    );
    if (source) {
      insertWorkspaceContext(
        `${composerThreadReference(target.environmentId, source.id, source.title)} `,
      );
    }
  };

  const addWorkspaceFileContext = useCallback(
    (context: WorkspaceFileContext) => {
      if (context.environmentId !== (activeProject?.environmentId ?? null)) {
        toastManager.add({
          type: "warning",
          title: "Choose a chat in the same environment",
          description: "This path belongs to a different machine.",
        });
        return;
      }
      insertWorkspaceContext(workspaceFileMention(context, activeWorkspaceRoot));
    },
    [activeProject?.environmentId, activeWorkspaceRoot, insertWorkspaceContext],
  );
  useEffect(() => {
    const add = (event: Event) => {
      const context = parseWorkspaceFileContext(JSON.stringify((event as CustomEvent).detail));
      if (!context || (context.threadId ? context.threadId !== threadId : !isActivePane)) return;
      addWorkspaceFileContext(context);
    };
    window.addEventListener(ADD_WORKSPACE_FILE_EVENT, add);
    return () => window.removeEventListener(ADD_WORKSPACE_FILE_EVENT, add);
  }, [threadId, isActivePane, addWorkspaceFileContext]);

  const citeAssistantText = useCallback(
    (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor): boolean => {
      if (isComposerApprovalState || pendingUserInputs.length > 0 || !composerEditorRef.current) {
        toastManager.add({
          type: "warning",
          title: "The composer is not ready",
          description:
            "Try citing the selection after the connection or pending input is resolved.",
        });
        return false;
      }

      const text = formatAssistantCitationForComposer(citation, citation.comment);
      const prompt = promptRef.current;
      const cursor = readComposerSnapshot().expandedCursor;
      const needsLeadingSpace = cursor > 0 && !/\s/.test(prompt[cursor - 1] ?? "");
      const replacement = needsLeadingSpace ? ` ${text}` : text;
      const rangeEnd = extendReplacementRangeForTrailingSpace(prompt, cursor, text);

      return applyPromptReplacement(cursor, rangeEnd, replacement, {
        citationComment: {
          start: cursor + (needsLeadingSpace ? 1 : 0),
          sourceAnchor,
        },
        focusEditorAfterReplace: false,
      });
    },
    [
      applyPromptReplacement,
      isComposerApprovalState,
      pendingUserInputs.length,
      readComposerSnapshot,
    ],
  );

  const resolveActiveComposerTrigger = useCallback((): {
    snapshot: { value: string; cursor: number; expandedCursor: number };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: detectComposerTrigger(snapshot.value, snapshot.expandedCursor),
    };
  }, [readComposerSnapshot]);

  const onSelectComposerItem = useCallback(
    (item: ComposerCommandItem) => {
      if (composerSelectLockRef.current) return;
      composerSelectLockRef.current = true;
      window.requestAnimationFrame(() => {
        composerSelectLockRef.current = false;
      });
      const { snapshot, trigger } = resolveActiveComposerTrigger();
      if (!trigger || (trigger.kind === "pull-request" && item.type !== "pull-request")) return;
      if (item.type === "workspace-action") {
        if (
          (trigger.kind !== "path" && trigger.kind !== "slash-command") ||
          !atWorkspaceActionStart(snapshot.value, trigger.rangeStart)
        )
          return;
        const replacement = `${item.label} `;
        const rangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        if (
          applyPromptReplacement(trigger.rangeStart, rangeEnd, replacement, {
            expectedText: snapshot.value.slice(trigger.rangeStart, rangeEnd),
          })
        )
          setComposerHighlightedItemId(null);
        return;
      }
      if (item.type === "pull-request") {
        if (trigger.kind !== "pull-request" || trigger.query !== item.query) return;
        const next = snapshot.value[trigger.rangeEnd] ?? "";
        const replacement = /[.,;:!?\p{Pe}]/u.test(next)
          ? item.replacement
          : `${item.replacement} `;
        const rangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        if (
          applyPromptReplacement(trigger.rangeStart, rangeEnd, replacement, {
            expectedText: snapshot.value.slice(trigger.rangeStart, rangeEnd),
          })
        )
          setComposerHighlightedItemId(null);
        return;
      }
      if (item.type === "path" || item.type === "relay") {
        const mention = item.type === "relay" ? "@relay" : `@${item.path}`;
        const replacement =
          item.type === "path" &&
          atWorkspaceActionStart(snapshot.value, trigger.rangeStart) &&
          workspaceAgentAction(mention)
            ? `${serializeComposerFileLink(item.path)} `
            : `${mention} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          {
            expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
          },
        );
        if (applied) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      if (item.type === "thread") {
        if (trigger.kind !== "path") return;
        const replacement = `${item.replacement} `;
        const rangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        if (
          applyPromptReplacement(trigger.rangeStart, rangeEnd, replacement, {
            expectedText: snapshot.value.slice(trigger.rangeStart, rangeEnd),
          })
        ) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      if (item.type === "slash-command") {
        if (item.command === "model") {
          if (
            applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
              focusEditorAfterReplace: false,
            })
          ) {
            setComposerHighlightedItemId(null);
            setIsComposerModelPickerOpen(true);
          }
          return;
        }
        if (item.command === "clear") {
          if (
            freshSessionAvailable &&
            applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
            })
          ) {
            setFreshSessionArmed(freshSessionKey, true);
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (item.command === "overmind" || item.command === "side" || item.command === "btw") {
          const replacement = `/${item.command} `;
          const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
            snapshot.value,
            trigger.rangeEnd,
            replacement,
          );
          const applied = applyPromptReplacement(
            trigger.rangeStart,
            replacementRangeEnd,
            replacement,
            {
              expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
            },
          );
          if (applied) {
            setComposerHighlightedItemId(null);
          }
          return;
        }
        if (!handleInteractionModeChange(item.command === "plan" ? "plan" : "default")) return;
        const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
          expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
        });
        if (applied) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      if (item.type === "provider-slash-command") {
        if (item.command.name === USAGE_LIMITS_COMMAND.name && offersUsageLimits) {
          if (
            applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
              expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
            })
          ) {
            showUsageLimits();
            setComposerHighlightedItemId(null);
          }
          return;
        }
        const replacement = `/${item.command.name} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        if (
          applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
            expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
          })
        ) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      if (item.type === "skill") {
        const replacement = `$${item.skill.name} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        if (
          applyPromptReplacement(trigger.rangeStart, replacementRangeEnd, replacement, {
            expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
          })
        ) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      if (item.type === "model" && trigger.kind === "path") {
        const replacement = `${formatComposerModelMention(item.instanceId ?? item.provider, item.model)} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          snapshot.value,
          trigger.rangeEnd,
          replacement,
        );
        const applied = applyPromptReplacement(
          trigger.rangeStart,
          replacementRangeEnd,
          replacement,
          {
            expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
          },
        );
        if (applied) {
          setComposerHighlightedItemId(null);
        }
        return;
      }
      onProviderModelSelect(item.provider, item.model);
      const applied = applyPromptReplacement(trigger.rangeStart, trigger.rangeEnd, "", {
        expectedText: snapshot.value.slice(trigger.rangeStart, trigger.rangeEnd),
      });
      if (applied) {
        setComposerHighlightedItemId(null);
      }
    },
    [
      applyPromptReplacement,
      freshSessionAvailable,
      freshSessionKey,
      handleInteractionModeChange,
      offersUsageLimits,
      showUsageLimits,
      onProviderModelSelect,
      resolveActiveComposerTrigger,
    ],
  );
  const onComposerMenuItemHighlighted = useCallback((itemId: string | null) => {
    setComposerHighlightedItemId(itemId);
  }, []);
  const nudgeComposerMenuHighlight = useCallback(
    (key: "ArrowDown" | "ArrowUp") => {
      if (composerMenuItems.length === 0) {
        return;
      }
      const highlightedIndex = composerMenuItems.findIndex(
        (item) => item.id === composerHighlightedItemId,
      );
      const normalizedIndex =
        highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
      const offset = key === "ArrowDown" ? 1 : -1;
      const nextIndex =
        (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
      const nextItem = composerMenuItems[nextIndex];
      setComposerHighlightedItemId(nextItem?.id ?? null);
    },
    [composerHighlightedItemId, composerMenuItems],
  );
  const isComposerMenuLoading =
    (composerTriggerKind === "pull-request" && composerPullRequests.isLoading) ||
    (composerTriggerKind === "path" &&
      ((pathTriggerQuery.length > 0 && composerPathQueryDebouncer.state.isPending) ||
        workspaceEntriesQuery.isLoading ||
        workspaceEntriesQuery.isFetching));

  const onPromptChange = useCallback(
    (
      nextPrompt: string,
      nextCursor: number,
      expandedCursor: number,
      cursorAdjacentToMention: boolean,
      terminalContextIds: string[],
    ) => {
      if (activePendingProgress?.activeQuestion && activePendingUserInput) {
        onChangeActivePendingUserInputCustomAnswer(
          activePendingProgress.activeQuestion.id,
          nextPrompt,
          nextCursor,
          expandedCursor,
          cursorAdjacentToMention,
        );
        return;
      }
      promptRef.current = nextPrompt;
      composerCursorRef.current = nextCursor;
      setPrompt(nextPrompt);
      if (!terminalContextIdListsEqual(composerTerminalContexts, terminalContextIds)) {
        setComposerDraftTerminalContexts(
          threadId,
          syncTerminalContextsByIds(composerTerminalContexts, terminalContextIds),
        );
      }
      const trigger = cursorAdjacentToMention
        ? null
        : detectComposerTrigger(nextPrompt, expandedCursor);
      setComposerTrigger((previous) =>
        previous?.kind === trigger?.kind &&
        previous?.query === trigger?.query &&
        previous?.rangeStart === trigger?.rangeStart &&
        previous?.rangeEnd === trigger?.rangeEnd
          ? previous
          : trigger,
      );
    },
    [
      activePendingProgress?.activeQuestion,
      activePendingUserInput,
      composerTerminalContexts,
      onChangeActivePendingUserInputCustomAnswer,
      setPrompt,
      setComposerDraftTerminalContexts,
      threadId,
    ],
  );

  const promptSuggestion = usePromptSuggestion({
    api: threadApi,
    threadId: isServerThread ? activeThreadId : null,
    projectionKey,
    enabled:
      (environmentId === undefined || serverConfig?.environment.environmentId === environmentId
        ? settings.promptSuggestionsEnabled
        : serverConfigQuery.data?.settings.promptSuggestionsEnabled) === true,
    runs: loadedProjectionKey === projectionKey ? workspaceAgentContext?.runs : undefined,
  });
  const offeredPromptSuggestion =
    !composerDraft.hasPrompt &&
    phase !== "running" &&
    !isConnecting &&
    !isSendBusy &&
    !isRevertingCheckpoint &&
    !isCompacting &&
    !showPlanFollowUpPrompt &&
    !composerMenuOpen &&
    pendingApprovals.length === 0 &&
    pendingUserInputs.length === 0 &&
    composerImages.length === 0 &&
    composerFiles.length === 0 &&
    composerTerminalContexts.length === 0 &&
    composerPreviewAnnotations.length === 0 &&
    composerReviewComments.length === 0
      ? promptSuggestion.text
      : null;
  const acceptPromptSuggestion = () =>
    offeredPromptSuggestion !== null &&
    promptRef.current.length === 0 &&
    applyPromptReplacement(0, 0, offeredPromptSuggestion);

  const onComposerCommandKey = (
    key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" | "Tab",
    event: KeyboardEvent,
  ) => {
    if (key === "Tab" && event.shiftKey) {
      toggleInteractionMode();
      return true;
    }

    const { trigger } = resolveActiveComposerTrigger();
    const menuIsActive =
      !dictationActive &&
      !pendingDictationActive &&
      (composerMenuOpenRef.current || trigger !== null);

    if (menuIsActive) {
      const currentItems = composerMenuItemsRef.current;
      if (key === "ArrowDown" && currentItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowDown");
        return true;
      }
      if (key === "ArrowUp" && currentItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowUp");
        return true;
      }
      if (key === "Tab" || key === "Enter") {
        const selectedItem = activeComposerMenuItemRef.current ?? currentItems[0];
        if (selectedItem) {
          onSelectComposerItem(selectedItem);
          return true;
        }
      }
    }

    const requiresModifier = composerRequiresModifier(
      settings.sendShortcut,
      activePendingProgress?.customAnswer ?? promptRef.current,
    );
    if (event.isComposing || event.keyCode === 229) return false;
    if (!menuIsActive && !event.isComposing && isActivePane && pendingUserInputs.length === 0) {
      const command = resolveShortcutCommand(event, keybindings, {
        context: { ...composerShortcutContext(event.target), composerFocus: true },
      });
      if (runComposerSendShortcut(command, event)) return true;
      if (command === "thread.editQueuedMessage" && key === "ArrowUp") {
        if (hasQueuedMessage) {
          if (!event.repeat) {
            openRightPanelSurface("queue");
            requestQueueShortcut(threadId, "edit");
          }
          return true;
        }
        return false;
      }
    }

    if (!menuIsActive && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing) {
      if (key === "Tab" && acceptPromptSuggestion()) return true;
      if (key === "Escape" && offeredPromptSuggestion !== null) {
        promptSuggestion.dismiss();
        return true;
      }
    }

    if (
      key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      (!requiresModifier || event.metaKey || event.ctrlKey)
    ) {
      if (event.repeat) return true;
      if (activePendingProgress) {
        if (!isComposerApprovalState) onAdvanceActivePendingUserInput();
        return true;
      }
      if (promptRef.current.trim().toLowerCase() === "/clear") {
        void onSend();
        return true;
      }
      if (phase === "running" || isSendBusy) {
        const goalDriver = activeProviderStatus?.driver ?? selectedProvider;
        const openCodeVersion = activeProviderStatus?.version;
        const supportsGoalControl =
          goalDriver === "codex" ||
          goalDriver === "claudeAgent" ||
          (goalDriver === "opencode" &&
            (goalOwner?.providerInstanceId === selectedProvider ||
              (openCodeVersion != null && compareSemverVersions(openCodeVersion, "2.2.5") >= 0)));
        const nativeGoalControl =
          supportsGoalControl &&
          composerImagesRef.current.length === 0 &&
          composerFilesRef.current.length === 0 &&
          composerTerminalContextsRef.current.length === 0 &&
          composerPreviewAnnotations.length === 0 &&
          composerReviewCommentsRef.current.length === 0 &&
          parseCodexGoalCommand(promptRef.current) !== null;
        onQueueMessage(undefined, nativeGoalControl || settings.followUpBehavior === "steer");
        return true;
      }
      void onSend();
      return true;
    }
    return false;
  };
  const dictationSubmitKey = useRef(onComposerCommandKey);
  dictationSubmitKey.current = onComposerCommandKey;
  useEffect(() => {
    if ((!dictationActive && !pendingDictationActive) || !isActivePane) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.defaultPrevented || isCommandPaletteOpen()) return;
      if (isTerminalFocused()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (
        target !== document.body &&
        target !== document.documentElement &&
        (!composerFormRef.current?.contains(target) ||
          !target.closest('[data-testid="composer-editor"]') ||
          target.closest("button, input, textarea"))
      )
        return;
      if (!dictationSubmitKey.current("Enter", event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [dictationActive, isActivePane, pendingDictationActive]);
  const onToggleWorkGroup = useCallback((groupId: string) => {
    setExpandedWorkGroups((existing) => ({
      ...existing,
      [groupId]: !existing[groupId],
    }));
  }, []);
  const onExpandTimelineImage = useCallback((preview: ExpandedImagePreview) => {
    setExpandedImage(preview);
  }, []);
  const onOpenTurnDiff = useCallback(
    (turnId: TurnId, filePath?: string) => {
      // The diff panel is a full Agents-tab feature driven by route search
      // params; the compact side chat has no diff route, so don't navigate there.
      if (compact || !environmentId) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
        search: (previous) => {
          const rest = stripDiffSearchParams(previous);
          return filePath
            ? { ...rest, diff: "1", diffTurnId: turnId, diffFilePath: filePath }
            : { ...rest, diff: "1", diffTurnId: turnId };
        },
      });
    },
    [compact, environmentId, navigate, threadId],
  );
  const canForkFromResponse =
    loadedActiveProjection &&
    !isT3Worker &&
    !isRevertingCheckpoint &&
    (!compact || onRequestThread !== undefined) &&
    workspaceAgentContext !== null &&
    !isProviderNativeSubagentThread(workspaceAgentContext.thread);
  const [pendingResponseFork, setPendingResponseFork] = useState<{
    scope: string;
    messageId: MessageId;
  } | null>(null);
  const responseForkRequest = useRef<typeof pendingResponseFork>(null);
  useLayoutEffect(() => {
    setPendingResponseFork(null);
    return () => {
      responseForkRequest.current = null;
    };
  }, [projectionKey]);
  const onForkFromResponse = useCallback(
    async (source: NonNullable<ChatMessage["forkSource"]>, messageId: MessageId) => {
      if (!canForkFromResponse || !threadApi || responseForkRequest.current) return;
      const request = { scope: projectionKey, messageId };
      responseForkRequest.current = request;
      setPendingResponseFork(request);
      const targetThreadId = newThreadId();
      try {
        await threadApi.orchestration.dispatchCommand({
          type: "thread.fork",
          commandId: newCommandId(),
          sourceThreadId: source.threadId,
          targetThreadId,
          sourcePoint: { type: "run", runId: source.runId },
          createdBy: "user",
          creationSource: "web",
        });
        if (responseForkRequest.current !== request) return;
        const ready = await waitForThread(activeEnvironmentId, targetThreadId);
        if (responseForkRequest.current !== request) return;
        if (!ready) {
          toastManager.add({
            type: "warning",
            title: "The fork was created",
            description: "Open it from the sidebar when it appears.",
          });
          return;
        }
        await routeToThread(targetThreadId);
      } catch (error) {
        if (responseForkRequest.current === request) {
          toastManager.add({
            type: "error",
            title: "Could not open the fork",
            description: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (responseForkRequest.current === request) {
          responseForkRequest.current = null;
          setPendingResponseFork(null);
        }
      }
    },
    [activeEnvironmentId, canForkFromResponse, projectionKey, routeToThread, threadApi],
  );
  const onRevertUserMessage = (messageId: MessageId) => {
    const projection = projectionRef.current;
    const target = rewindTargets.get(messageId);
    if (!projection || !loadedActiveProjection || !target || isRevertingCheckpoint) return;
    setRewindSelection({
      key: rewindKey,
      messageId,
      checkpoint: target.checkpoint,
      fileRestore: canRestoreCheckpointFiles(target.checkpoint, projection)
        ? target.checkpoint.repositories?.length
          ? "repositories"
          : "files"
        : null,
    });
  };

  // Empty state: no active thread
  if (!activeThread) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-muted-foreground/40">
        {!isElectron && (
          <header className="border-b border-border px-3 py-2 md:hidden">
            <div className="flex items-center gap-2">
              <SidebarTrigger className="size-7 shrink-0" />
              <span className="text-sm font-medium text-foreground">Threads</span>
            </div>
          </header>
        )}
        {isElectron && (
          <div className="drag-region flex h-[52px] shrink-0 items-center border-b border-border px-5">
            <span className="text-xs text-muted-foreground/50">No active thread</span>
          </div>
        )}
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <p className="text-sm text-muted-foreground/50">
              Select a thread or create a new one to get started.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const limitedRun = paintOnlyDisplayedTimeline ? null : activeLimit;
  const shouldCenterEmptyThreadComposer =
    !paintOnlyDisplayedTimeline &&
    shouldUseCenteredEmptyComposer({
      isLocalDraftThread,
      hasTimelineEntries,
      isWorking,
      // Queuing or scheduling the first message creates the thread, but nothing has been sent,
      // so it keeps its greeting until a message goes out, also after that message is removed.
      // A thread whose history is still loading is not judged empty.
      nothingSentYet:
        isServerThread &&
        !threadDetailLoading &&
        (activeThread?.messages.length ?? 0) === 0 &&
        activeThread?.latestTurn == null,
    });
  const composerPromptLengthValidationMessage =
    submissionValidationMessage ??
    composerDraft.lengthWarning ??
    (showPlanFollowUpPrompt && !composerDraft.hasTrimmedPrompt ? null : (planConflict ?? null));
  const toggleModel = (target: ModelSelection) => {
    const current = readMultipleModelDraft(freshSessionKey);
    if (current?.busy) return;
    const selections = toggleModelTarget(current?.selections ?? [], selectedModelSelection, target);
    if (selections.length === 0) {
      if (current) setMultipleModelDraft(freshSessionKey);
      return;
    }
    const retries =
      current?.retries.filter((retry) =>
        selections.some((entry) => sameModelTarget(entry, retry.selection)),
      ) ?? [];
    if (selections.length === 1 && !retries.length) {
      const remaining = selections[0]!;
      onProviderModelSelect(
        remaining.instanceId as ProviderPickerKind,
        remaining.model,
        remaining.options,
      );
      return;
    }
    setMultipleModelDraft(freshSessionKey, { selections, retries, busy: false });
  };
  const multiplePickerProps = {
    ...(multipleDraft ? { multipleModels: multipleDraft.selections } : {}),
    ...(canChooseMultipleModels
      ? {
          onToggleModel: (
            provider: ProviderPickerKind,
            model: ModelSlug,
            options?: ModelSelection["options"],
          ) => {
            toggleModel(makeAppModelSelection(provider, model, options));
          },
        }
      : {}),
  };
  const composerHasContent = Boolean(
    prompt ||
    composerImages.length ||
    composerFiles.length ||
    composerTerminalContexts.length ||
    composerPreviewAnnotations.length ||
    composerReviewComments.length,
  );
  const composerBannerSlot = multipleDraft ? (
    <MultipleModelStrip draft={multipleDraft} providers={providerStatuses} onRemove={toggleModel} />
  ) : canRestoreModelDraft && isLocalDraftThread ? (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 px-3 pt-2 text-xs text-muted-foreground"
    >
      <span className="mr-auto">
        {composerHasContent
          ? "Save or clear this draft to retry the earlier prompt."
          : "An earlier prompt needs another try."}
      </span>
      <Button
        type="button"
        size="xs"
        variant="secondary"
        disabled={composerHasContent || isSendBusy}
        onClick={() => restoreModelDraft(freshSessionKey, composerDraftKey)}
      >
        Restore prompt
      </Button>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={() => dismissModelDraftRestore(composerDraftKey)}
      >
        Dismiss
      </Button>
    </div>
  ) : overmindComposerActive ? (
    <OvermindComposerChip
      providers={overmindProviders}
      lead={selectedModelSelection}
      ultrathink={composerProviderState.ultrathinkActive}
    />
  ) : (
    composerProviderState.ultrathinkActive && <UltrathinkComposerBanner />
  );
  // A narrow composer (side chat, split panes) takes the compact picker; otherwise the full one.
  const accountSetupProps = {
    onOpenChange: (open: boolean) => {
      if (!open) setBrowseAccount(null);
      setIsComposerModelPickerOpen(open);
    },
    browseAccount,
    ...(canSetUpProvider(serverConfigQuery.data, environmentId)
      ? { onAddProvider: () => setProviderSetupFor(projectionKey) }
      : {}),
  };
  const composerModelSlot = isComposerFooterCompact ? (
    <CompactModelPicker
      environmentId={environmentId}
      open={isComposerModelPickerOpen}
      {...accountSetupProps}
      provider={selectedProvider}
      model={selectedModelForPickerWithCustomFallback}
      lockedProvider={null}
      providers={providerStatuses}
      modelOptionsByProvider={modelOptionsByProvider}
      modelOptions={composerModelOptions?.[selectedProvider]}
      prompt={prompt}
      onPromptChange={setPromptFromTraits}
      {...(composerProviderState.modelPickerIconClassName
        ? { activeProviderIconClassName: composerProviderState.modelPickerIconClassName }
        : {})}
      onProviderModelChange={onProviderModelSelect}
      onModelOptionsChange={onFusedModelOptionsChange}
      {...multiplePickerProps}
    />
  ) : (
    <FusedModelPicker
      environmentId={environmentId}
      open={isComposerModelPickerOpen}
      {...accountSetupProps}
      provider={selectedProvider}
      model={selectedModelForPickerWithCustomFallback}
      lockedProvider={null}
      providers={providerStatuses}
      prompt={prompt}
      onPromptChange={setPromptFromTraits}
      modelOptions={composerModelOptions?.[selectedProvider]}
      onProviderModelChange={onProviderModelSelect}
      onModelOptionsChange={onFusedModelOptionsChange}
      {...multiplePickerProps}
      popupAnchorRef={composerFooterRef}
    />
  );
  const composerRuntimeSlot = (
    <RuntimeModePicker
      runtimeMode={runtimeMode}
      maxRuntimeMode={maxRuntimeMode}
      supportedRuntimeModes={supportedRuntimeModes}
      restrictions={permissionRestrictions}
      onChange={(mode) => void handleRuntimeModeChange(mode)}
    />
  );
  const composerModeAccessSlot = (
    <ModeAccessPicker
      interactionMode={interactionMode === "plan" ? "plan" : "default"}
      onToggleInteractionMode={toggleInteractionMode}
      planRestriction={planUnavailable}
      runtimeMode={runtimeMode}
      maxRuntimeMode={maxRuntimeMode}
      supportedRuntimeModes={supportedRuntimeModes}
      restrictions={permissionRestrictions}
      onRuntimeModeChange={(mode) => void handleRuntimeModeChange(mode)}
    />
  );
  const claudeAutoCompactTokens = Number(settings.providers?.claudeAgent?.autoCompactWindow);
  const meterUsage = useMemo(
    () =>
      activeContextWindow &&
      selectedProvider === "claudeAgent" &&
      activeContextWindow.autoCompactThreshold == null &&
      Number.isFinite(claudeAutoCompactTokens) &&
      claudeAutoCompactTokens > 0
        ? {
            ...activeContextWindow,
            compactsAutomatically: true,
            autoCompactThreshold: claudeAutoCompactTokens,
          }
        : activeContextWindow,
    [activeContextWindow, selectedProvider, claudeAutoCompactTokens],
  );
  const onAutoCompactFractionChange = useCallback(
    (fraction: number) => {
      const maxTokens = activeContextWindow?.maxTokens;
      if (!maxTokens) return;
      void updateSettings({
        providers: {
          claudeAgent: {
            autoCompactWindow: autoCompactSettingForFraction(fraction, maxTokens),
          },
        },
      });
    },
    [activeContextWindow?.maxTokens, updateSettings],
  );
  const composerContextMeterSlot =
    activeContextWindow && !freshSessionArmed ? (
      <ContextWindowMeter
        usage={meterUsage ?? activeContextWindow}
        onAutoCompactFractionChange={
          selectedProvider === "claudeAgent" ? onAutoCompactFractionChange : undefined
        }
        modelDisplayName={selectedModel}
        onCompact={onCompactContext}
        compactDisabled={compactDisabled}
        compactDisabledReason={compactDisabledReason}
      />
    ) : null;
  const composerPendingPanelsSlot = activePendingApproval ? (
    <MotionEnter key="pending-approval" className="border-b border-border/65 bg-muted/20">
      <ComposerPendingApprovalPanel
        approval={activePendingApproval}
        pendingCount={pendingApprovals.length}
      />
    </MotionEnter>
  ) : showPlanFollowUpPrompt && activeProposedPlan ? (
    <MotionEnter
      key={`plan-follow-up:${activeProposedPlan.id}`}
      className="border-b border-border/65 bg-muted/20"
    >
      <ComposerPlanFollowUpBanner
        key={activeProposedPlan.id}
        planTitle={proposedPlanTitle(activeProposedPlan.planMarkdown) ?? null}
      />
    </MotionEnter>
  ) : null;
  const composerAttachmentsSlot = (
    <>
      {!isComposerApprovalState &&
        activePendingUserInput &&
        activePendingQuestion &&
        activeQuestionAttachments.length > 0 && (
          <ul className="flex min-w-0 flex-wrap gap-2" aria-label="Attachments for this question">
            {activeQuestionAttachments.map((attachment) => (
              <QuestionAttachmentItem
                key={attachment.id}
                attachment={attachment}
                isResponding={activePendingIsResponding}
                onReplace={() => openComposerAttachmentPicker(attachment.id)}
                onRemove={() => {
                  const requestId = activePendingUserInput.requestId;
                  if (
                    questionResponsesInFlight.current.has(
                      JSON.stringify([projectionKey, requestId]),
                    )
                  ) {
                    return;
                  }
                  updateQuestionAttachments(projectionKey, requestId, (draft) => ({
                    ...draft,
                    [activePendingQuestion.id]: filesForQuestion(
                      draft,
                      activePendingQuestion.id,
                    ).filter((file) => file.id !== attachment.id),
                  }));
                }}
              />
            ))}
          </ul>
        )}
      {!isComposerApprovalState &&
        pendingUserInputs.length === 0 &&
        composerPreviewAnnotations.length > 0 && (
          <div className="mb-2.5 flex flex-wrap gap-2" aria-label="Preview annotations">
            {composerPreviewAnnotations.map((annotation) => (
              <div
                key={annotation.id}
                className="flex max-w-full items-center gap-2 rounded-md border border-border/80 bg-muted/30 px-2.5 py-1.5 text-xs"
              >
                <MousePointer2Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">
                  {annotation.pageTitle || annotation.pageUrl || "Preview element"}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => {
                    removeComposerDraftPreviewAnnotation(activeThread.id, annotation.id);
                  }}
                  aria-label={`Remove preview annotation from ${annotation.pageTitle || annotation.pageUrl}`}
                >
                  <XIcon />
                </Button>
              </div>
            ))}
          </div>
        )}

      {!isComposerApprovalState && pendingUserInputs.length === 0 && composerImages.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-2">
          {composerImages.map((image) => (
            <div
              key={image.id}
              data-shape="tile"
              className="relative h-16 w-16 overflow-hidden rounded-lg border border-border/80 bg-background"
            >
              {image.previewUrl ? (
                <button
                  type="button"
                  className="h-full w-full cursor-zoom-in"
                  aria-label={`Preview ${image.name}`}
                  onClick={() => {
                    const preview = buildExpandedImagePreview(composerImages, image.id);
                    if (!preview) return;
                    setExpandedImage(preview);
                  }}
                >
                  <img
                    src={image.previewUrl}
                    alt={image.name}
                    className="h-full w-full object-cover"
                  />
                </button>
              ) : (
                <div className="flex h-full w-full items-center justify-center px-1 text-center text-[10px] text-muted-foreground/70">
                  {image.name}
                </div>
              )}
              {nonPersistedComposerImageIdSet.has(image.id) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        role="img"
                        aria-label="Draft attachment may not persist"
                        className="absolute left-1 top-1 inline-flex items-center justify-center rounded bg-background/85 p-0.5 text-amber-600"
                      >
                        <CircleAlertIcon className="size-3" />
                      </span>
                    }
                  />
                  <TooltipPopup side="top" className="max-w-64 whitespace-normal leading-tight">
                    Draft attachment could not be saved locally and may be lost on navigation.
                  </TooltipPopup>
                </Tooltip>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute right-1 top-1 bg-background/80 hover:bg-background/90"
                onClick={() => removeComposerImage(image.id)}
                aria-label={`Remove ${image.name}`}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      )}

      {!isComposerApprovalState && pendingUserInputs.length === 0 && composerFiles.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-2">
          {composerFiles.map((file) => (
            <div
              key={file.id}
              className="flex max-w-64 items-center gap-2 rounded-lg border border-border/80 bg-background px-2.5 py-2 text-xs"
            >
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate" title={file.name}>
                {file.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => removeComposerFile(file.id)}
                aria-label={`Remove ${file.name}`}
              >
                <XIcon />
              </Button>
            </div>
          ))}
        </div>
      )}

      {!isComposerApprovalState &&
        pendingUserInputs.length === 0 &&
        composerReviewComments.length > 0 && (
          <ComposerPendingReviewComments
            comments={composerReviewComments}
            onRemove={(commentId) => removeComposerDraftReviewComment(threadId, commentId)}
            className="mb-2.5"
          />
        )}
    </>
  );
  const composerEditorSlot = (
    <>
      <span className="sr-only" role="status">
        {offeredPromptSuggestion !== null
          ? "A suggested prompt is available. Press Tab to use it or Escape to dismiss it."
          : ""}
      </span>
      <ThreadComposerEditor
        ref={composerEditorRef}
        threadId={threadId}
        environmentId={environmentId}
        promptRef={promptRef}
        cursorRef={composerCursorRef}
        pageScrollTarget={paintOnlyDisplayedTimeline ? null : messagesScrollElement}
        ariaLabel={
          activePendingProgress && !isComposerApprovalState ? "Reply to question" : undefined
        }
        suggestions={
          composerMenuOpen && !isComposerApprovalState
            ? {
                listId: composerSuggestionsId,
                activeOptionId: activeComposerMenuItem
                  ? `${composerSuggestionsId}-${activeComposerMenuItem.id}`
                  : undefined,
              }
            : undefined
        }
        overrideValue={
          isComposerApprovalState
            ? ""
            : activePendingProgress
              ? activePendingProgress.customAnswer
              : undefined
        }
        terminalContexts={
          !isComposerApprovalState && pendingUserInputs.length === 0 ? composerTerminalContexts : []
        }
        modelMentionLabels={modelMentionChipLabels}
        onRemoveTerminalContext={removeComposerTerminalContextFromDraft}
        historyMessages={activeThread?.messages ?? []}
        onChange={onPromptChange}
        onCommandKeyDown={onComposerCommandKey}
        onCitationSubmitAndSend={() => void onSend()}
        onPaste={onComposerPaste}
        placeholder={
          isComposerApprovalState
            ? (activePendingApproval?.detail ?? "Resolve this approval request to continue")
            : activePendingProgress
              ? activePendingAllowsCustomAnswer
                ? activePendingProgress.activeQuestion?.options.length
                  ? "Or write your own answer"
                  : "Write your reply"
                : "Choose one of the available options"
              : showPlanFollowUpPrompt && activeProposedPlan
                ? "Add feedback to refine the plan, or leave this blank to implement it"
                : (offeredPromptSuggestion ?? baseComposerPlaceholder)
        }
        placeholderSuffix={
          offeredPromptSuggestion !== null ? (
            <button
              type="button"
              aria-label="Use suggested prompt"
              className="pointer-events-auto ml-2 cursor-pointer rounded-control align-middle text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => acceptPromptSuggestion()}
            >
              <Kbd>Tab</Kbd>
            </button>
          ) : undefined
        }
        disabled={
          dictationActive ||
          pendingDictationActive ||
          isConnecting ||
          isComposerApprovalState ||
          activePendingIsResponding ||
          (activePendingProgress !== null && !activePendingAllowsCustomAnswer)
        }
      />
    </>
  );
  const composerDictationSlot = isComposerApprovalState ? null : pendingDictationOwner ? (
    <ComposerDictationButton
      key={pendingDictationOwner}
      ownerKey={pendingDictationOwner}
      label="custom answer"
      {...(!isActivePane ? { targetRef: composerFormRef } : {})}
      projectName={activeProject?.name ?? null}
      disabled={isConnecting || !threadApi || threadDetailLoading || activePendingIsResponding}
      keybindings={keybindings}
      terminalOpen={Boolean(terminalState.terminalOpen)}
      readDraft={readDictationDraft}
      commitDraft={commitPendingAnswerDictation}
    />
  ) : pendingUserInputs.length === 0 ? (
    <ComposerDictationButton
      key={freshSessionKey}
      ownerKey={freshSessionKey}
      label={activeThread.title}
      persistentDraft={persistentDictationDraft}
      {...(!isActivePane ? { targetRef: composerFormRef } : {})}
      projectName={activeProject?.name ?? null}
      disabled={isSendBusy || isConnecting || threadDetailLoading}
      keybindings={keybindings}
      terminalOpen={Boolean(terminalState.terminalOpen)}
      readDraft={readDictationDraft}
      commitDraft={commitDictationDraft}
    />
  ) : null;
  const composerQuestionSlot =
    !activePendingApproval && activePendingUserInput && activePendingProgress?.activeQuestion ? (
      <ComposerPendingUserInputPanel
        key={activePendingUserInput.requestId}
        progress={activePendingProgress}
        questionCount={activePendingUserInput.questions.length}
        isResponding={activePendingIsResponding}
        nextDisabled={
          activePendingIsResponding ||
          (questionAttachmentsSupported && !questionAttachmentsReady) ||
          pendingDictationPhase === "preparing" ||
          (!pendingDictationActive &&
            (activePendingProgress.isLastQuestion
              ? !activePendingResolvedAnswers
              : !activePendingProgress.canAdvance))
        }
        editor={activePendingAllowsCustomAnswer ? composerEditorSlot : null}
        attachments={composerAttachmentsSlot}
        tools={
          canAttachToQuestion || composerDictationSlot ? (
            <>
              {canAttachToQuestion && !isT3Worker && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Attach files to this answer"
                  title="Attach files to this answer"
                  onClick={() => openComposerAttachmentPicker()}
                >
                  <PaperclipIcon aria-hidden="true" />
                </Button>
              )}
              {composerDictationSlot}
            </>
          ) : null
        }
        onSelectOption={onSelectActivePendingUserInputOption}
        onAdvance={onAdvanceActivePendingUserInput}
        onPrevious={onPreviousActivePendingUserInputQuestion}
      />
    ) : null;
  const composerPrimaryActionSlot = activePendingApproval ? (
    <ComposerPendingApprovalActions
      requestId={activePendingApproval.requestId}
      isResponding={respondingRequestIds.includes(activePendingApproval.requestId)}
      options={activePendingApproval.options}
      onRespondToApproval={onRespondToApproval}
    />
  ) : isPreparingWorktree ? (
    <span className="text-muted-foreground/70 text-xs">Preparing worktree...</span>
  ) : phase === "running" ? (
    <div className="flex min-w-0 flex-col items-end gap-1.5">
      {!isT3Worker && runStop.waiting && activeThread && threadApi && stopRunId && (
        <div className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300 dark:border-amber-400/20 dark:bg-amber-400/10">
          <span role="status">Agent may be stuck.</span>
          {runStop.canEscalate && (
            <button
              type="button"
              className="font-medium underline underline-offset-2 cursor-pointer hover:text-amber-950 dark:hover:text-amber-200 transition-colors"
              onClick={() => void runStop.forceStop()}
            >
              Force stop
            </button>
          )}
          <button
            type="button"
            className="font-medium underline underline-offset-2 cursor-pointer hover:text-amber-950 dark:hover:text-amber-200 transition-colors"
            onClick={async () => {
              try {
                await threadApi.orchestration.dispatchCommand({
                  type: "run.interrupt",
                  commandId: newCommandId(),
                  threadId: activeThread.id,
                  runId: stopRunId,
                  holdQueue: true,
                  reason: "User stopped and marked thread done",
                });
                await threadApi.orchestration.dispatchCommand({
                  type: "thread.settle",
                  commandId: newCommandId(),
                  threadId: activeThread.id,
                });
                runStop.reset();
              } catch {
                toastManager.add({
                  type: "error",
                  title: "Could not mark the thread done",
                  description: "Please try again from the thread menu.",
                });
              }
            }}
          >
            Mark done
          </button>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {isT3Worker && (
          <span role="status" className="text-xs text-muted-foreground">
            {T3_ACTIVE_RUN_MESSAGE}
          </span>
        )}
        {!isT3Worker &&
          !multipleDraft &&
          (composerSendState.hasSendableContent || dictationActive) && (
            <Button
              type="button"
              size={isComposerFooterCompact ? "icon" : "sm"}
              variant="secondary"
              onClick={() => onQueueMessage()}
              className={cn(
                "h-8 gap-1.5 border-border/80 bg-secondary/90 text-xs text-foreground hover:bg-secondary",
                isComposerFooterCompact ? "w-8" : "px-2.5",
              )}
              aria-label="Queue"
              title="Queue message for when agent finishes"
            >
              <ListOrderedIcon className="size-3.5" aria-hidden="true" />
              {!isComposerFooterCompact && <span>Queue</span>}
            </Button>
          )}
        <button
          type="button"
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-rose-500/90 text-white transition duration-150 hover:bg-rose-500 hover:scale-105 sm:h-8 sm:w-8"
          onClick={() => void onInterrupt()}
          disabled={runStop.forcing}
          aria-label={
            runStop.forcing
              ? "Stopping session"
              : runStop.canEscalate
                ? "Force stop session"
                : "Stop generation"
          }
          title={runStop.canEscalate ? "Force stop the current turn" : "Stop generation"}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
            <rect x="2" y="2" width="8" height="8" rx="1.5" />
          </svg>
        </button>
      </div>
    </div>
  ) : pendingUserInputs.length === 0 ? (
    showPlanFollowUpPrompt && !isT3Worker ? (
      composerDraft.hasTrimmedPrompt || dictationActive ? (
        <Button
          type="submit"
          size="sm"
          className="h-9 rounded-full px-4 sm:h-8"
          disabled={isSendBusy || isConnecting || Boolean(composerPromptLengthValidationMessage)}
        >
          {isConnecting || isSendBusy ? "Sending..." : "Refine"}
        </Button>
      ) : (
        <div data-slot="joined-control" className="flex items-center">
          <Button
            type="submit"
            size="sm"
            className="h-9 rounded-l-full rounded-r-none px-4 sm:h-8"
            disabled={isSendBusy || isConnecting}
          >
            {isConnecting || isSendBusy ? "Sending..." : "Implement"}
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="sm"
                  variant="default"
                  className="h-9 rounded-l-none rounded-r-full border-l-white/12 px-2 sm:h-8"
                  aria-label="Implementation actions"
                  disabled={isSendBusy || isConnecting}
                >
                  <ChevronDownIcon className="size-3.5" />
                </Button>
              }
            />
            <MenuPopup align="end" side="top">
              <MenuItem
                disabled={isSendBusy || isConnecting}
                onClick={() => void onImplementPlanInNewThread()}
              >
                Implement in a new thread
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      )
    ) : (
      // Send and schedule are separate controls with equal hit targets.
      <div className="composer-send-actions flex items-center gap-1.5">
        <button
          type="submit"
          data-workspace-action="send-message"
          className="composer-send-button flex size-9 shrink-0 enabled:cursor-pointer items-center justify-center bg-primary text-primary-foreground transition-colors duration-150 hover:bg-primary/90 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          disabled={
            isSendBusy ||
            isConnecting ||
            t3RunActive ||
            threadDetailLoading ||
            (!composerSendState.hasSendableContent && !dictationActive) ||
            Boolean(composerPromptLengthValidationMessage)
          }
          aria-label={
            threadDetailLoading
              ? "Messages loading"
              : isConnecting
                ? "Connecting"
                : isPreparingWorktree
                  ? "Preparing worktree"
                  : isSendBusy
                    ? "Sending"
                    : multipleDraft
                      ? "Start " +
                        multipleDraft.selections.length +
                        (multipleDraft.selections.length === 1 ? " worktree" : " worktrees")
                      : "Send message"
          }
        >
          {isConnecting || isSendBusy ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              className="animate-spin"
              aria-hidden="true"
            >
              <circle
                cx="7"
                cy="7"
                r="5.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="28"
                strokeDashoffset="10"
              />
            </svg>
          ) : (
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M7 11.5V2.5" />
              <path d="M2.5 7L7 2.5L11.5 7" />
            </svg>
          )}
        </button>
      </div>
    )
  ) : null;
  const composerPlanSidebarSlot =
    activePlan || sidebarProposedPlan || planSidebarOpen ? (
      <Button
        variant="ghost"
        className={cn(
          "shrink-0 whitespace-nowrap px-2.5 sm:px-3 text-xs font-medium transition-colors",
          planSidebarOpen
            ? "text-foreground font-semibold"
            : "text-muted-foreground/70 hover:text-foreground/80",
        )}
        size="sm"
        type="button"
        onClick={togglePlanSidebar}
        title={planSidebarOpen ? "Hide plan sidebar" : "Show plan sidebar"}
      >
        <ListTodoIcon />
        <span className="sr-only sm:not-sr-only">Plan</span>
      </Button>
    ) : null;

  const branchToolbar = (
    <BranchToolbar
      threadId={activeThread.id}
      {...(environmentId ? { environmentId } : {})}
      onEnvModeChange={onEnvModeChange}
      envLocked={envLocked || isPreparingWorktree || Boolean(multipleDraft?.busy)}
      separateWorktrees={Boolean(multipleDraft)}
      showGitControls={
        !isT3Worker &&
        !isPreparingWorktree &&
        (isLocalDraftThread ? projectIsRepository : isGitRepo)
      }
      showWorkspaceMode={
        !isT3Worker &&
        (isLocalDraftThread
          ? projectIsRepository || worktreeRepositories.choices.length > 0 || envMode === "worktree"
          : isGitRepo || Boolean(activeWorktreePath))
      }
      worktreeRepositories={
        !isT3Worker &&
        isLocalDraftThread &&
        (startsNewWorktree || Boolean(multipleDraft)) &&
        !isPreparingWorktree &&
        worktreeRepositories.choices.length > 0 ? (
          <WorktreeRepositoriesControl
            {...worktreeRepositories}
            projectIsRepository={projectIsRepository}
            baseRef={draftThread?.worktreeBaseRef ?? ""}
            onChange={(paths) =>
              setDraftThreadContext(threadId, { worktreeRepositoryPaths: paths })
            }
            onBaseRefChange={(ref) => setDraftThreadContext(threadId, { worktreeBaseRef: ref })}
          />
        ) : null
      }
      showMachineSelector={!compact}
      onMachineChange={onMachineChange}
      onComposerFocusRequest={scheduleComposerFocus}
      {...(canCheckoutPullRequestIntoThread && !multipleDraft
        ? { onCheckoutPullRequestRequest: openPullRequestDialog }
        : {})}
      look="studio"
    />
  );

  const composerSection = (
    <div className="px-3 pb-3 pt-1.5 sm:px-5 sm:pb-4 sm:pt-2">
      <form
        ref={composerFormRef}
        onSubmit={onSend}
        className="mx-auto w-full min-w-0 max-w-(--composer-column-width)"
        data-chat-composer-form="true"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            const picker = attachmentPickerTarget.current;
            attachmentPickerTarget.current = null;
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (picker?.target === currentAttachmentTarget) {
              addComposerImages(files, picker.replaceId);
            }
          }}
        />
        {isT3Worker && isLocalDraftThread && t3ProjectStatus.data?.isRepo === false && (
          <p role="status" className="px-2 pb-2 text-xs text-muted-foreground">
            This T3 project is outside a Git repository. You can run the agent here without a branch
            handoff.
          </p>
        )}
        {freshSessionArmed && (
          <div className="mb-2 flex items-center justify-between gap-3 px-2 text-xs">
            <p role="status" className="text-muted-foreground">
              Your next message starts a fresh session. Earlier messages stay visible.
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setFreshSessionArmed(freshSessionKey, false);
                scheduleComposerFocus();
              }}
            >
              Keep current session
            </Button>
          </div>
        )}
        {activeThreadIsSettled && (
          <div className="mb-1.5 flex justify-center px-2">
            <div
              className="flex max-w-full items-center gap-2 rounded-full border border-border/70 bg-card/95 py-1.5 pl-2.5 pr-1.5 text-xs shadow-sm backdrop-blur"
              role="status"
              aria-label="This thread is done. Sending a message will reopen it."
            >
              <CircleCheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-foreground" />
              <span className="truncate font-medium text-foreground">Thread done</span>
              <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">
                Send a message to resume
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 rounded-full px-2 text-xs"
                onClick={() => {
                  const api = threadApi;
                  if (!api) return;
                  void api.orchestration.dispatchCommand({
                    type: "thread.unsettle",
                    commandId: newCommandId(),
                    threadId: activeThread.id,
                    reason: "user",
                  });
                }}
              >
                Reopen
              </Button>
            </div>
          </div>
        )}
        {(isServerThread || isLocalDraftThread) &&
        activeProject &&
        composerAttachmentLocation &&
        threadApi &&
        typeof window !== "undefined" &&
        window.desktopBridge &&
        isPrimaryEnvironment(environmentId) ? (
          <NativeWindowAccess
            key={JSON.stringify(composerAttachmentLocation)}
            enabled={settings.computerUseEnabled}
            task={
              isT3Worker || !composerDraft.isComputerTask
                ? undefined
                : interactionMode === "plan"
                  ? "plan"
                  : prefersCodexComputer &&
                      !composerFiles.some((file) => file.mimeType === SURFACE_ATTACHMENT_TYPE)
                    ? "codex"
                    : "tabs"
            }
            lastComputerRequestId={lastComputerRequestId}
            onOpenSettings={() => goToSetting(navigate, COMPUTER_USE_SETTING)}
            location={composerAttachmentLocation}
            isActivePane={isActivePane}
            activeAgentTurn={phase === "running" || activeLatestTurn?.state === "running"}
            request={threadApi.server.nativeComputer}
            checkDraft={() => {
              if (hasPendingUserInputRef.current) throw new Error(ANSWER_BEFORE_ATTACHING);
            }}
            {...(!isServerThread
              ? {
                  prepareThread: () =>
                    ensureDraftThreadExists(threadApi.orchestration, threadId, {
                      title: "New thread",
                      projectId: activeProject.id,
                      modelSelection: makeAppModelSelection(
                        selectedProvider,
                        selectedModel ||
                          activeProject.defaultModelSelection?.model ||
                          DEFAULT_MODEL,
                        selectedModelSelection.options,
                      ),
                      runtimeMode,
                      interactionMode,
                      branch: activeThread.branch,
                      worktreePath: activeThread.worktreePath,
                    }),
                }
              : {})}
            attachToDraft={(file) => addSurfaceFileToDraft(composerAttachmentLocation, file)}
          />
        ) : null}
        {activeThreadId ? (
          <>
            <ThreadHandoffFollower
              threadId={activeThreadId}
              sourceEnvironmentId={activeEnvironmentId}
              handoff={activeThreadHandoff}
              connectedEnvironmentIds={
                new Set(connectedEnvironmentIds() as ReadonlyArray<EnvironmentId>)
              }
            />
            <div className="space-y-2 pb-2">
              <ThreadHandoffBanner
                threadId={activeThreadId}
                environmentId={activeEnvironmentId}
                handoff={activeThreadHandoff}
                linkOrigin={activeThreadLinkOrigin}
                onOpenMovedThread={(target) => {
                  const isConnected = connectedEnvironmentIds().includes(target.environmentId);
                  if (isConnected) {
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: {
                        environmentId: target.environmentId,
                        threadId: target.threadId,
                      },
                    });
                  } else {
                    openLinkedThread({
                      environmentId: target.environmentId,
                      threadId: target.threadId,
                      viaEnvironmentId: activeEnvironmentId,
                    });
                  }
                }}
              />
              {activeHandoffRequests.map((request) => (
                <HandoffRequestCard
                  key={request.id}
                  request={request}
                  environmentId={activeEnvironmentId}
                />
              ))}
            </div>
          </>
        ) : null}
        {activeThreadId &&
        serverThread &&
        loadedActiveProjection &&
        isPrimaryEnvironment(activeEnvironmentId) &&
        threadApi ? (
          <GuestShareControls
            threadId={activeThreadId}
            share={projectionRef.current?.thread.guestShare ?? null}
            dispatchCommand={(command) => threadApi.orchestration.dispatchCommand(command)}
          />
        ) : null}
        {serverThread && (
          <ThreadBackgroundWork
            key={projectionKey}
            environmentId={environmentId ?? serverThread.environmentId}
            threadId={serverThread.id}
            tasks={serverThread.pendingBackgroundTasks ?? []}
            turnItems={
              loadedProjectionKey === projectionKey ? projectionRef.current?.turnItems : undefined
            }
            stopDisabled={
              !threadApi ||
              isWorking ||
              phase === "connecting" ||
              pendingApprovals.length > 0 ||
              pendingUserInputs.length > 0
            }
            onOpenThread={(childId) => void routeToThread(childId)}
          />
        )}
        <div
          className={cn("group relative isolate rounded-2xl p-0.5 transition duration-200")}
          onDragEnter={onComposerDragEnter}
          onDragOver={onComposerDragOver}
          onDragLeave={onComposerDragLeave}
          onDropCapture={onComposerDropCapture}
          onDrop={onComposerDrop}
        >
          {composerMenuOpen && !isComposerApprovalState && (
            <MotionEnter
              preset="popover"
              data-side="top"
              className="absolute inset-x-0 bottom-full z-30 mb-2 origin-bottom px-1"
            >
              <ComposerCommandMenu
                listId={composerSuggestionsId}
                items={composerMenuItems}
                resolvedTheme={resolvedTheme}
                isLoading={isComposerMenuLoading}
                pullRequestError={composerPullRequests.error}
                triggerKind={composerTriggerKind}
                activeItemId={activeComposerMenuItem?.id ?? null}
                onHighlightedItemChange={onComposerMenuItemHighlighted}
                onSelect={onSelectComposerItem}
              />
            </MotionEnter>
          )}
          <ComposerLayout
            pendingApproval={isComposerApprovalState}
            compact={isComposerFooterCompact}
            cardRef={composerCardRef}
            controlsRef={composerFooterRef}
            isDragOver={isDragOverComposer}
            frameClassName={cn(
              composerProviderState.composerFrameClassName,
              composerProviderState.composerSurfaceClassName,
              overmindComposerActive && "overmind-frame",
            )}
            interactionMode={interactionMode === "plan" ? "plan" : "default"}
            onToggleInteractionMode={toggleInteractionMode}
            planRestriction={planUnavailable}
            drafts={{
              entries: promptStashEntries.map((entry) => ({
                id: entry.id,
                prompt: entry.prompt,
                createdAt: entry.createdAt,
                attachmentCount: entry.attachments.length + (entry.files?.length ?? 0),
              })),
              canSave:
                composerDraft.hasTrimmedPrompt ||
                composerImages.length > 0 ||
                composerFiles.length > 0,
              saveShortcut:
                typeof navigator === "undefined"
                  ? null
                  : shortcutLabelForCommand(keybindings, "composer.stash"),
              onSave: () => void stashCurrentPrompt(),
              onRestore: (id) => void restoreStashedPrompt(id),
              onDelete: (id) => removeStashedPrompt(id),
              onOpenAll: () => openRightPanelSurface("stash"),
            }}
            queue={
              isT3Worker || multipleDraft
                ? undefined
                : {
                    // The server's queue, plus anything still syncing from this device. A message
                    // moves from the second to the first once the server has it.
                    items: [
                      ...(activeThread.queuedRuns ?? []).map((run) => ({
                        id: run.userMessageId as string,
                        text: run.text,
                        scheduledFor: run.scheduledFor ?? null,
                        failed: false,
                      })),
                      ...threadQueuedMessages
                        .filter(
                          (message) =>
                            !(activeThread.queuedRuns ?? []).some(
                              (run) => run.userMessageId === message.id,
                            ),
                        )
                        .map((message) => ({
                          id: message.id,
                          text: message.text,
                          scheduledFor: message.scheduledFor ?? null,
                          failed: Boolean(message.dispatchError),
                        })),
                    ],
                    onOpenAll: () => openRightPanelSurface("queue"),
                  }
            }
            onAttach={
              !isT3Worker && (pendingUserInputs.length === 0 || canAttachToQuestion)
                ? () => openComposerAttachmentPicker()
                : undefined
            }
            onSchedule={
              !isT3Worker &&
              !multipleDraft &&
              !isComposerApprovalState &&
              pendingUserInputs.length === 0 &&
              composerSendState.hasSendableContent &&
              !isSendBusy &&
              !isConnecting &&
              !threadDetailLoading &&
              !composerPromptLengthValidationMessage
                ? () => setIsSchedulePopoverOpen(true)
                : undefined
            }
            slots={{
              banner: (
                <>
                  {composerBannerSlot}
                  <ReadAloudBar scopeKey={displayedTimelineKey ?? null} />
                </>
              ),
              model: composerModelSlot,
              runtime: composerRuntimeSlot,
              modeAccess: composerModeAccessSlot,
              planSidebar: composerPlanSidebarSlot,
              contextMeter: composerContextMeterSlot,
              pendingPanels: composerPendingPanelsSlot,
              pendingQuestion: composerQuestionSlot,
              attachments: composerAttachmentsSlot,
              editor: composerEditorSlot,
              dictation: composerDictationSlot,
              primaryAction:
                composerQuestionSlot && phase !== "running" ? null : composerPrimaryActionSlot,
              lengthValidation: (
                <>
                  <RelayComposerHint prompt={composerDraft.relayPrompt} />
                  <ComposerPromptLengthValidation message={composerPromptLengthValidationMessage} />
                </>
              ),
              workspace: branchToolbar,
            }}
          />
        </div>
      </form>
    </div>
  );

  return (
    <div
      onPointerDownCapture={onActivatePane}
      onFocusCapture={onActivatePane}
      data-chat-pane="true"
      data-issue-environment={environmentId ?? undefined}
      data-issue-project={activeProject?.id}
      className="chat-workspace-root relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {providerSetupFor === projectionKey && serverConfigQuery.data ? (
        <Suspense fallback={null}>
          <ComposerAddProviderDialog
            key={projectionKey}
            config={serverConfigQuery.data}
            environmentId={environmentId}
            onClose={() => setProviderSetupFor(null)}
            onBrowse={(instanceId) => {
              setProviderSetupFor(null);
              setBrowseAccount(String(instanceId) as ProviderPickerKind);
              setIsComposerModelPickerOpen(true);
            }}
          />
        </Suspense>
      ) : null}
      {/* Top bar — hidden in the compact side-chat embed (the Code tab provides
          its own chrome; the branch/github/terminal/diff tools live in Agents). */}
      {compact ? null : (
        <header
          className={cn(
            "chat-workspace-header @container/chat-header relative z-30 shrink-0 transition-colors",
            isSplitActive ? "px-2.5 sm:px-3" : "px-3 sm:px-5",
            isElectron ? "drag-region flex min-h-12 items-center py-1" : "py-2 sm:py-3",
            isSplitActive && !isActivePane && "opacity-80 hover:opacity-100 transition-opacity",
          )}
        >
          <ChatHeader
            workspaceActionsContainer={workspaceActionsContainer}
            onWorkspaceActionsOpenChange={setWorkspaceActionsOpen}
            pullRequestLinks={activeThread.pullRequests}
            contextUsage={activeContextWindow}
            onCompactContext={onCompactContext}
            onFreshSession={
              freshSessionAvailable && !freshSessionArmed
                ? () => {
                    setFreshSessionArmed(freshSessionKey, true);
                    scheduleComposerFocus();
                  }
                : undefined
            }
            compactDisabled={compactDisabled}
            compactDisabledReason={compactDisabledReason}
            overmindProviders={overmindProviders}
            overmindLead={selectedModelSelection}
            onStartOvermind={
              isT3Worker
                ? undefined
                : (goal) => {
                    setPrompt(`/overmind ${goal.trim()}`);
                    window.requestAnimationFrame(() => composerEditorRef.current?.focusAtEnd());
                  }
            }
            agentWorkflow={
              loadedProjectionKey === projectionKey &&
              workspaceAgentContext?.thread.id === activeThread.id ? (
                <WorkspaceAgents
                  key={`${resolvedEnvironmentId}:${activeThread.id}`}
                  context={workspaceAgentContext}
                  environmentId={environmentId ?? resolvedEnvironmentId}
                  onOpenThread={(childId) => {
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId: resolvedEnvironmentId, threadId: childId },
                    });
                  }}
                />
              ) : null
            }
            workspaceControls={
              <BranchToolbar
                threadId={activeThread.id}
                {...(environmentId ? { environmentId } : {})}
                onEnvModeChange={onEnvModeChange}
                envLocked={envLocked}
                showGitControls={false}
                onMachineChange={onMachineChange}
              />
            }
            scriptManagement={
              activeProject ? (
                <WorkspaceProjectScripts
                  project={activeProject}
                  cwd={gitCwd ?? activeProject.cwd}
                  keybindings={keybindings}
                  onRunScript={(script) => {
                    void runProjectScript(script);
                  }}
                />
              ) : null
            }
            scripts={activeProject?.scripts}
            onRunScript={(script) => {
              void runProjectScript(script);
            }}
            projectId={activeProject?.id}
            activeThreadId={activeThread.id}
            threadEnvironmentId={activeThread.environmentId ?? environmentId}
            activeThreadTitle={activeThread.title}
            activeProjectName={activeProject?.name}
            activeProjectFavicon={
              activeProject
                ? {
                    workspaceRoot: activeProject.cwd,
                    title: activeProject.name,
                    faviconPath: activeProject.faviconPath,
                    projectIcon: activeProject.projectIcon,
                    environmentId: activeProject.environmentId,
                  }
                : null
            }
            isGitRepo={isGitRepo}
            openInCwd={gitCwd}
            keybindings={keybindings}
            availableEditors={availableEditors}
            terminalAvailable={!isT3Worker && activeProject !== undefined}
            terminalOpen={terminalState.terminalOpen}
            terminalToggleShortcutLabel={terminalToggleShortcutLabel}
            diffToggleShortcutLabel={diffPanelShortcutLabel}
            gitCwd={gitCwd}
            environmentId={activeProject?.environmentId}
            diffOpen={diffOpen}
            routedRightPanelOpen={routedRightPanelOpen}
            onToggleTerminal={toggleTerminalVisibility}
            onToggleDiff={onToggleDiff}
            onToggleRightPanel={propOnToggleRightPanel}
            hideCompanionToggle={hideCompanionToggle}
            isSplitActive={isSplitActive}
            isActivePane={isActivePane}
            isMaximized={isMaximized}
            onToggleMaximize={onToggleMaximize}
            onClosePane={onClosePane}
            {...(activeProject && agentCliEnabled
              ? {
                  surface: threadSurface,
                  onSurfaceChange: setThreadSurface,
                  surfaceAttention: cliNeedsAttention,
                  surfaceShortcutLabel: threadSurfaceShortcutLabel,
                }
              : {})}
          />
          <aside
            ref={setWorkspaceActionsContainer}
            hidden={!workspaceActionsOpen || compact}
            className="workspace-actions-rail"
            aria-label="Workspace action rail"
          />
        </header>
      )}

      {/* Main content area with optional plan sidebar */}
      <div
        className="chat-workspace-body relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
        data-workspace-open={(!compact && workspaceActionsOpen) || undefined}
      >
        {/* Chat column */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="chat-status-area">
            {usageFallback && (
              <div role="status" className="px-4 py-2 text-sm text-muted-foreground">
                Default model usage limit reached. Using {usageFallback.model} for this
                conversation.
              </div>
            )}
            {isRevertingCheckpoint && (
              <div role="status" className="px-4 py-2 text-sm text-muted-foreground">
                Rewinding conversation…
              </div>
            )}
            {/* Error banner */}
            <ProviderStatusBanner
              status={visibleProviderStatus}
              onDismiss={() => setDismissedProviderStatusBannerKey(providerStatusBannerKey)}
            />
            {limitedRun && threadApi && (
              <UsageLimitRecoveryBanner
                key={projectionKey + limitedRun.runId}
                limit={limitedRun}
                providers={providerStatuses}
                selected={activeProviderStatus}
                timestampFormat={timestampFormat}
                busy={
                  isSendBusy ||
                  isConnecting ||
                  threadDetailLoading ||
                  freshSessionArmed ||
                  pendingApprovals.length > 0 ||
                  pendingUserInputs.length > 0
                }
                onSwitch={() => setIsComposerModelPickerOpen(true)}
                onChange={async (limitRecovery) => {
                  await threadApi.orchestration.dispatchCommand({
                    type: "thread.metadata.update",
                    threadId: activeThread.id,
                    commandId: newCommandId(),
                    limitRecovery,
                  });
                }}
                onContinue={async () => {
                  if (!activeProviderStatus || !availableForContinuation(activeProviderStatus))
                    return;
                  const blocked =
                    activeThread.interactionMode === "plan" &&
                    planRestriction(activeProviderStatus.driver);
                  if (blocked) {
                    toastManager.add({ type: "warning", title: blocked });
                    return;
                  }
                  const scope = composerScopeRef.current;
                  if (!(await confirmProviderBilling(environmentId, activeProviderStatus, confirm)))
                    return;
                  if (
                    composerScopeRef.current !== scope ||
                    sendInFlightRef.current ||
                    readFreshSessionArmed(freshSessionKey)
                  )
                    return;
                  // The server verifies this is still the stopped run. Do not read, send
                  // or clear the unsent prompt and attachments in the current composer.
                  await threadApi.orchestration.dispatchCommand({
                    type: "message.dispatch",
                    commandId: newCommandId(),
                    threadId: activeThread.id,
                    messageId: newMessageId(),
                    modelSelection: selectedModelSelection,
                    manualContinuationOfRunId: limitedRun.runId,
                    text: "Continue where you left off.",
                    attachments: [],
                    dispatchMode: { type: "start_immediately" },
                  });
                }}
              />
            )}
            <ThreadErrorBanner
              error={
                limitedRun && activeThread.error === limitedRun.error ? null : activeThread.error
              }
              onDismiss={() => setThreadError(activeThread.id, null)}
            />
            {threadApi?.providerMcpSignIn && (
              <McpSignInNotices
                key={projectionKey}
                activities={threadActivities}
                threadId={activeThread.id}
                api={threadApi.providerMcpSignIn}
                activeProviderThreadId={activeNoticeProviderThreadId}
              />
            )}
            {issueIntake ? (
              <IssueTaskContext
                issue={issueIntake}
                hasPlan={Boolean(sidebarProposedPlan || activePlan)}
                reviewingPlan={Boolean(sidebarProposedPlan && !sidebarProposedPlan.implementedAt)}
                hasChanges={activeThread.turnDiffSummaries.some(
                  (summary) => summary.files.length > 0,
                )}
                onOpenPlan={() => setPlanSidebarOpen(true)}
              />
            ) : null}
          </div>
          {threadSurface === "cli" && activeProject && !compact ? (
            <AgentCliSurface
              key={surfaceKey}
              threadId={activeThread.id}
              environmentId={environmentId ?? null}
              cwd={gitCwd ?? activeProject.cwd}
              runtimeEnv={threadTerminalRuntimeEnv}
              instanceId={selectedProvider}
              model={selectedModel || null}
              hasConversation={hasThreadStarted}
              ensureThread={ensureThreadForCli}
              onSwitchToChat={() => setThreadSurface("chat")}
            />
          ) : (
            <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden")}>
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {findOpen && !paintOnlyDisplayedTimeline ? (
                  <ChatFindBar
                    key={threadFindRequest?.key ?? projectionKey}
                    root={messagesScrollRef}
                    focusTick={findFocusTick}
                    history={findHistory}
                    onUseArtifactTemplate={onUseArtifactTemplate}
                    skills={selectedProviderSkills}
                    historyRevision={activeThread.updatedAt}
                    environmentId={environmentId ?? undefined}
                    cwd={gitCwd ?? undefined}
                    workspaceRoot={activeProject?.cwd}
                    initialTarget={
                      threadFindRequest && {
                        ...threadFindRequest.target,
                        threadId: threadFindRequest.threadId,
                      }
                    }
                    onClose={() => {
                      setFindOpen(false);
                      scheduleComposerFocus();
                    }}
                  />
                ) : null}
                <div
                  ref={setMessagesScrollContainerRef}
                  className={cn(
                    "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain py-3",
                    isSplitActive ? "px-2.5 sm:px-3" : "px-3 sm:px-5 sm:py-4",
                  )}
                  data-chat-messages="true"
                  onScroll={onMessagesScroll}
                  onClickCapture={onMessagesClickCapture}
                  onWheel={onMessagesWheel}
                  onPointerDown={onMessagesPointerDown}
                  onPointerUp={onMessagesPointerUp}
                  onPointerCancel={onMessagesPointerCancel}
                  onTouchStart={onMessagesTouchStart}
                  onTouchMove={onMessagesTouchMove}
                  onTouchEnd={onMessagesTouchEnd}
                  onTouchCancel={onMessagesTouchEnd}
                >
                  {isActivePane && !paintOnlyDisplayedTimeline && (
                    <ThreadActivityStatus
                      key={projectionKey}
                      status={threadActivityStatus}
                      requestId={pendingApprovals[0]?.requestId ?? pendingUserInputs[0]?.requestId}
                      outcome={activeLatestTurn?.state}
                      level={settings.screenReaderAnnouncements}
                      entries={displayedTimeline.entries}
                    />
                  )}
                  <MessagesTimeline
                    projectId={activeProject?.id}
                    dockPresetProject={
                      !paintOnlyDisplayedTimeline &&
                      !isT3Worker &&
                      activeThread.projectId === activeProject?.id
                        ? activeProject
                        : undefined
                    }
                    key={displayedTimelineKey ?? activeThread.id}
                    hasMessages={hasTimelineEntries}
                    showEmptyPrompt={!shouldCenterEmptyThreadComposer}
                    isWorking={!paintOnlyDisplayedTimeline && isWorking}
                    activeTurnInProgress={
                      !paintOnlyDisplayedTimeline && (isWorking || !latestTurnSettled)
                    }
                    activeTurnStartedAt={paintOnlyDisplayedTimeline ? null : activeWorkStartedAt}
                    scrollContainer={messagesScrollElement}
                    findActive={findOpen && !paintOnlyDisplayedTimeline}
                    timelineEntries={visibleTimeline}
                    routeThreadKey={displayedTimelineKey ?? undefined}
                    streamingAssistantText={
                      paintOnlyDisplayedTimeline ? undefined : streamingAssistantText
                    }
                    onTimelineResize={scheduleStickToBottom}
                    onManualNavigation={pauseAutoScrollForUserNavigation}
                    htmlPreviewWidth={settings.htmlPreviewWidth}
                    completionDividerBeforeEntryId={
                      paintOnlyDisplayedTimeline ? null : completionDividerBeforeEntryId
                    }
                    completionSummary={paintOnlyDisplayedTimeline ? null : completionSummary}
                    turnDiffSummaryByAssistantMessageId={
                      paintOnlyDisplayedTimeline
                        ? (EMPTY_MAP as Map<MessageId, TurnDiffSummary>)
                        : turnDiffSummaryByAssistantMessageId
                    }
                    expandedWorkGroups={expandedWorkGroups}
                    onToggleWorkGroup={onToggleWorkGroup}
                    onOpenTurnDiff={paintOnlyDisplayedTimeline ? noop : onOpenTurnDiff}
                    onOpenDeviceComparison={
                      paintOnlyDisplayedTimeline ? undefined : openCurrentDeviceComparison
                    }
                    onOpenDeviceComparisonRequest={
                      paintOnlyDisplayedTimeline ? undefined : reviewCurrentDeviceComparison
                    }
                    terminalInputEnvironmentId={
                      paintOnlyDisplayedTimeline || isT3Worker ? undefined : activeEnvironmentId
                    }
                    observedBrowserWorkflowResults={
                      paintOnlyDisplayedTimeline || !activeThreadKey
                        ? undefined
                        : observedBrowserWorkflowResultsByThread.get(activeThreadKey)
                    }
                    onOpenBrowserWorkflow={
                      paintOnlyDisplayedTimeline || !isPrimaryEnvironment(activeEnvironmentId)
                        ? undefined
                        : openCurrentBrowserWorkflow
                    }
                    onOpenFigmaCanvasResult={
                      paintOnlyDisplayedTimeline ||
                      !window.desktopBridge ||
                      !isPrimaryEnvironment(activeEnvironmentId)
                        ? undefined
                        : openCurrentFigmaCanvasResult
                    }
                    onOpenBrowserQuickActionRequest={
                      paintOnlyDisplayedTimeline ||
                      !window.desktopBridge ||
                      !isPrimaryEnvironment(activeEnvironmentId)
                        ? undefined
                        : reviewCurrentQuickAction
                    }
                    onOpenBrowserQuickActionFile={
                      paintOnlyDisplayedTimeline ||
                      !window.desktopBridge ||
                      !isPrimaryEnvironment(activeEnvironmentId)
                        ? undefined
                        : openCurrentQuickActionFile
                    }
                    onUseArtifactTemplate={onUseArtifactTemplate}
                    revertTurnCountByUserMessageId={
                      paintOnlyDisplayedTimeline
                        ? (EMPTY_MAP as Map<MessageId, number>)
                        : revertTurnCountByUserMessageId
                    }
                    onRevertUserMessage={paintOnlyDisplayedTimeline ? noop : onRevertUserMessage}
                    onForkFromResponse={
                      !paintOnlyDisplayedTimeline && canForkFromResponse
                        ? onForkFromResponse
                        : undefined
                    }
                    forkingResponseId={
                      pendingResponseFork?.scope === projectionKey
                        ? pendingResponseFork.messageId
                        : undefined
                    }
                    isRevertingCheckpoint={!paintOnlyDisplayedTimeline && isRevertingCheckpoint}
                    onImageExpand={onExpandTimelineImage}
                    markdownCwd={
                      isT3Worker
                        ? undefined
                        : ((paintOnlyDisplayedTimeline ? heldPaintContext?.markdownCwd : gitCwd) ??
                          undefined)
                    }
                    skills={
                      paintOnlyDisplayedTimeline ? heldPaintContext?.skills : selectedProviderSkills
                    }
                    resolvedTheme={resolvedTheme}
                    timestampFormat={timestampFormat}
                    workspaceRoot={
                      (paintOnlyDisplayedTimeline
                        ? heldPaintContext?.workspaceRoot
                        : activeProject?.cwd) ?? undefined
                    }
                    environmentId={environmentId ?? undefined}
                    threadId={activeThread.id}
                    citationRequest={citationRequest}
                    onCiteAssistantText={citeAssistantText}
                    latestTaskDescription={
                      paintOnlyDisplayedTimeline
                        ? null
                        : activePendingApproval
                          ? "Waiting for approval"
                          : latestTaskDescription
                    }
                    providers={paintOnlyDisplayedTimeline ? EMPTY_PROVIDERS : providerStatuses}
                    {...(!paintOnlyDisplayedTimeline
                      ? { providerInstanceId: activeThread.modelSelection.instanceId }
                      : {})}
                  />
                  {!paintOnlyDisplayedTimeline && activeThread.goal && (
                    <ThreadGoalStatus
                      key={goalOwner?.id ?? activeThread.id}
                      goal={activeThread.goal}
                      working={isWorking}
                      canPauseOrResume={
                        goalOwner?.driver === "codex" || goalOwner?.driver === "opencode"
                      }
                      disabled={isConnecting || isSendBusy || !threadApi || !goalModelSelection}
                      onCommand={async (text) => {
                        if (!threadApi || !goalModelSelection)
                          throw new Error("Reconnect this environment and try again.");
                        await threadApi.orchestration.dispatchCommand({
                          type: "message.dispatch",
                          commandId: newCommandId(),
                          threadId: activeThread.id,
                          messageId: newMessageId(),
                          text,
                          attachments: [],
                          modelSelection: goalModelSelection,
                          dispatchMode: { type: "start_immediately" },
                          deliveryIntent: "auto",
                        });
                      }}
                    />
                  )}
                </div>

                {shouldCenterEmptyThreadComposer ? (
                  <div
                    data-wallpaper-empty-heading="true"
                    className="chat-empty-greeting pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
                  >
                    <h2 className="wrap-anywhere text-balance text-3xl font-medium tracking-tight text-foreground">
                      {activeProject?.name
                        ? `What should we build in ${activeProject.name}?`
                        : "What should we build?"}
                    </h2>
                  </div>
                ) : null}

                {showScrollToBottom && (
                  <div className="pointer-events-none absolute bottom-1 left-1/2 z-30 flex -translate-x-1/2 justify-center py-1.5">
                    <button
                      type="button"
                      onClick={() => scrollMessagesToBottom("smooth")}
                      className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border/60 bg-card px-3 py-1 text-muted-foreground text-xs shadow-sm transition-colors hover:border-border hover:text-foreground hover:cursor-pointer"
                    >
                      <ChevronDownIcon className="size-3.5" />
                      Scroll to bottom
                    </button>
                  </div>
                )}
              </div>

              <div className="relative w-full">
                <ChildThreadApprovals
                  parentThreadId={activeThreadId}
                  environmentId={resolvedEnvironmentId}
                  onOpenThread={(childThreadId, childEnvironmentId) => {
                    if (
                      compact &&
                      onRequestThread &&
                      (childEnvironmentId === undefined ||
                        childEnvironmentId === resolvedEnvironmentId)
                    ) {
                      onRequestThread(childThreadId);
                      return;
                    }
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: {
                        environmentId: childEnvironmentId ?? resolvedEnvironmentId,
                        threadId: childThreadId,
                      },
                    });
                  }}
                />
                <div className="w-full">
                  {loadedProjectionKey === projectionKey &&
                  workspaceAgentContext &&
                  isProviderNativeSubagentThread(workspaceAgentContext.thread) ? (
                    <div className="mx-4 mb-4 flex items-center gap-3 rounded-2xl border border-border bg-card p-4 text-sm">
                      <p className="min-w-0 flex-1 text-muted-foreground">
                        Provider sub-agent · read only. Reply to questions and approvals in the
                        parent conversation.
                      </p>
                      {providerStatuses.some(
                        (provider) =>
                          provider.driver === "antigravity" &&
                          provider.instanceId ===
                            workspaceAgentContext.thread.modelSelection.instanceId,
                      ) && (
                        <NativeChildWorkDialog
                          environmentId={resolvedEnvironmentId}
                          threadId={workspaceAgentContext.thread.id}
                        />
                      )}
                      {workspaceAgentContext.thread.lineage.parentThreadId && (
                        <button
                          type="button"
                          className="shrink-0 rounded-lg px-3 py-2 font-medium hover:bg-muted"
                          onClick={() => {
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: {
                                environmentId: resolvedEnvironmentId,
                                threadId: workspaceAgentContext.thread.lineage.parentThreadId!,
                              },
                            });
                          }}
                        >
                          Open parent
                        </button>
                      )}
                    </div>
                  ) : (
                    composerSection
                  )}
                </div>
              </div>
            </div>
          )}
          {pullRequestDialogState ? (
            <PullRequestThreadDialog
              key={pullRequestDialogState.key}
              open
              cwd={activeProject?.cwd ?? null}
              initialReference={pullRequestDialogState.initialReference}
              onOpenChange={(open) => {
                if (!open) {
                  closePullRequestDialog();
                }
              }}
              onPrepared={handlePreparedPullRequestThread}
            />
          ) : null}
        </div>
        {/* end chat column */}

        {/* Plan sidebar */}
        {planSidebarOpen ? (
          <PlanSidebar
            activePlan={activePlan}
            activeProposedPlan={sidebarProposedPlan}
            markdownCwd={gitCwd ?? undefined}
            workspaceRoot={activeProject?.cwd ?? undefined}
            environmentId={environmentId ?? undefined}
            timestampFormat={timestampFormat}
            onClose={() => {
              setPlanSidebarOpen(false);
              // Track that the user explicitly dismissed for this turn so auto-open won't fight them.
              const turnKey = activePlan?.turnId ?? sidebarProposedPlan?.turnId ?? null;
              if (turnKey) {
                planSidebarDismissedForTurnRef.current = turnKey;
              }
            }}
          />
        ) : null}
      </div>
      {/* end horizontal flex container */}

      {(() => {
        if (!activeProject) {
          return null;
        }
        const terminalLocation = {
          environmentId: environmentId ?? activeThread.environmentId ?? null,
          projectId: activeProject.id,
          threadId: activeThread.id,
        };
        return (
          <RetainedThreadTerminalDrawer
            key={activeThread.id}
            open={terminalState.terminalOpen && !terminalInCompanion}
            onActivate={onActivatePane}
            threadId={activeThread.id}
            environmentId={terminalLocation.environmentId}
            attachmentFor={(id) => terminalSurfaceAttachmentFile(terminalLocation, id)}
            onAttachFile={(file) => {
              try {
                if (!file) throw new Error("Wait for the terminal session to start.");
                addSurfaceFileToDraft(terminalLocation, file);
                focusComposer();
              } catch (error) {
                toastManager.add({
                  type: "error",
                  title: error instanceof Error ? error.message : "Could not attach terminal.",
                });
              }
            }}
            cwd={gitCwd ?? activeProject.cwd}
            runtimeEnv={threadTerminalRuntimeEnv}
            height={terminalState.terminalHeight}
            terminalIds={terminalState.terminalIds}
            activeTerminalId={terminalState.activeTerminalId}
            terminalGroups={terminalState.terminalGroups}
            activeTerminalGroupId={terminalState.activeTerminalGroupId}
            focusRequestId={terminalFocusRequestId}
            onSplitTerminal={splitTerminal}
            onNewTerminal={createNewTerminal}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
            onActiveTerminalChange={activateTerminal}
            onCloseTerminal={closeTerminal}
            onHeightChange={setTerminalHeight}
            onAddTerminalContext={addTerminalContextToDraft}
          />
        );
      })()}

      {expandedImage && (
        <ExpandedImageDialog preview={expandedImage} onClose={closeExpandedImage} />
      )}
      {quickActionReview &&
        activeThreadId &&
        activeThreadKey === quickActionReview.threadKey &&
        activeProject?.id === quickActionReview.projectId && (
          <RunBrowserQuickActionDialog
            key={quickActionReview.pause?.pauseId ?? quickActionReview.action.id}
            projectId={quickActionReview.projectId}
            initialAction={quickActionReview.action}
            threads={[{ id: activeThreadId, title: activeThread?.title ?? "This conversation" }]}
            currentThreadId={activeThreadId}
            requestEnvironmentId={activeEnvironmentId}
            pauseRequest={quickActionReview.pause}
            onClose={() => setQuickActionReview(null)}
          />
        )}
      {usageReport?.key === projectionKey && (
        <ComposerUsageReport
          report={usageReport.report}
          environmentId={quotaConfig?.environment.environmentId ?? resolvedEnvironmentId}
          onClose={() => setUsageReport(null)}
        />
      )}
      <Dialog open={isSchedulePopoverOpen} onOpenChange={setIsSchedulePopoverOpen}>
        <DialogPopup
          showCloseButton={false}
          bottomStickOnMobile={false}
          className="max-w-[620px] overflow-auto"
        >
          <DialogTitle className="sr-only">Schedule message</DialogTitle>
          <SchedulePicker
            onConfirm={(scheduledDate) => {
              void onQueueMessage(scheduledDate.toISOString());
              setIsSchedulePopoverOpen(false);
            }}
            onCancel={() => setIsSchedulePopoverOpen(false)}
          />
        </DialogPopup>
      </Dialog>
      <CheckpointRewindDialog
        open={rewindSelection?.key === rewindKey}
        fileRestore={rewindSelection?.fileRestore ?? null}
        onClose={() => setRewindSelection(null)}
        onConfirm={(restoreFiles) => void onConfirmRewind(restoreFiles)}
      />
      {confirmDialog}
      {worktreeLayoutApproval.dialog}
    </div>
  );
}
