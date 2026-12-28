import { useVcsBranch } from "../hooks/useVcsBranch";
import { resolveToolbarStyle } from "../lib/toolbarStyles";
import { TeammateDock } from "./teammates/TeammateDock";
import { overmindDisplayTitle } from "@tabs/shared/overmind";
import { resolveThreadCurrentPullRequestLink } from "@tabs/shared/threadPullRequests";
import { composerThreadReference } from "@tabs/shared/threadReference";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { resolveProviderInstanceDisplayName } from "@tabs/client-runtime/state/provider-instance-display";
import {
  buildThreadTree,
  groupSidebarThreads,
  markActiveThreadPath,
  resolveAdjacentThreadId,
  sidebarTaskView,
} from "../lib/threadTree";
import {
  WorkspaceToolActions,
  KeepWorkspaceToolDialog,
  type WorkspaceToolActionTarget,
} from "./WorkspaceToolActions";
import {
  addScratchBrowserTool,
  canCloseWorkspaceTool,
  closeWorkspaceTool,
  findScratchBrowserForUrl,
  isTemporaryWorkspaceTool,
  keepWorkspaceTool,
  SCRATCH_BROWSER_ID_PREFIX,
  scratchBrowserLabelForUrl,
} from "../temporaryWorkspaceTools";
import { registerInAppLinkHost } from "../browserLinkTarget";
import { processTerminalLaunch } from "../processTerminalLaunch";
import { suggestScripts } from "./dock/scriptSuggestions";
import { AgentCliActivityHost } from "./chat/AgentCliActivityHost";
import { releaseWorkspaceTool } from "../releaseWorkspaceTool";
import { BrowserStartupState } from "./BrowserStartupState";
import { TemporaryClipboard } from "./quick-actions/TemporaryClipboard";
import { SessionSearchPanel } from "./session-search/SessionSearchPanel";
import { openSessionSearch, useSessionSearchStore } from "./session-search/sessionSearchStore";
import { useTeammatesUiStore } from "./teammates/teammatesStore";
import { QuickActionsHost } from "./quick-actions/QuickActions";
import {
  DEFAULT_BLANK_BROWSER,
  blankBrowserStartUrl,
  searchTarget,
  type QuickActionId,
} from "./quick-actions/actions";
import { useOlderSettledThreads } from "../hooks/useOlderSettledThreads";
import { DockWorkspace, type DockPreset, type DockWorkspaceProps } from "./dock/DockWorkspace";
import {
  DOCK_TERMINAL_SELECTION_ACTION,
  publishDockTerminalSelection,
} from "./dock/dockTerminalSelection";
import { useComposerDraftStore } from "../composerDraftStore";
import { createScopedComposerDraftActions, scopedComposerThreadId } from "../state/composerDrafts";
import { resolveProviderIcon } from "./providerIcons";
import { InstalledExtensionToolIcon } from "./InstalledExtensionToolIcon";
import { AgentBackground } from "./AgentBackground";
import { CustomerProfileSwitcher } from "./CustomerProfileSwitcher";
import { resolveRouteThread } from "../resolveRouteThread";
import { useDraftThread } from "../state/composerDrafts";
import { projectScopeAtom } from "../state/customerProfiles";
import { rememberedThreadTarget } from "../hooks/useActiveProjectTarget";
import { interfaceStudyAccent } from "../lib/interfaceStudy";
import { useSettingsLabsStore } from "../stores/settingsLabsStore";
import { InterfaceStudyTopBar } from "./InterfaceStudyTopBar";
import "./settings/wallpaper-labs.css";
import { useGsapEnter } from "../hooks/useGsapSurface";
import { navigateUrgently } from "../lib/urgentNavigation";
import { rememberWorkspaceLocation } from "../lib/settingsReturn";
import {
  closeSettingsLayer,
  goToSettings,
  openSettingsLayer,
  useSettingsLayerStore,
} from "../lib/settingsLayerStore";

const LazySettingsScreen = lazy(() =>
  import("./settings/SettingsScreen").then((module) => ({ default: module.SettingsScreen })),
);
import { playScreenEnter, type ScreenPart } from "../lib/motion";
import { useSurfaceMotionSettings } from "../panelAnimations";
import { useWindowControlsInset } from "../hooks/useWindowControlsInset";
import { useWorkspaceToolIndicator } from "../hooks/useWorkspaceToolIndicator";
import { BrowserToolbar } from "./browser/BrowserToolbar";
import { BrowserHandoffControls, BrowserToolActivity } from "./browser/BrowserHandoffControls";
import { BrowserFindBar } from "./agents/companion/BrowserFindBar";
import { useBrowserShortcuts } from "../hooks/useBrowserShortcuts";
import { BrowserViewPanel } from "./browser/BrowserViewPanel";
import { showCustomConfirm } from "../lib/customConfirm";
import { isEditableTarget } from "../lib/editContextMenu";
import { useOpenExtensionToolRequests } from "../extensionToolRequests";
import { PageErrorsChip, pageErrorAnnotation } from "./browser/PageErrorsChip";
import {
  BROWSER_DEVICE_PRESETS,
  formatBrowserViewportLabel,
  stepBrowserZoom,
} from "./browser/browserViewportPresets";
import { ExtensionToolSurface } from "./ExtensionToolSurface";
import { useInstalledExtensions } from "../state/extensions";
import { extensionProfileForProject } from "@tabs/shared/extensions";
import type { FileDiffMetadata, Hunk } from "@pierre/diffs";
import { createPortal } from "react-dom";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  DESKTOP_PHYSICAL_INPUT_STOPPED,
  MessageId,
  CommandId,
  type DesktopBrowserHostState,
  type DesktopBrowserSessionState,
  type DesktopPreviewRecordingArtifact,
  type DesktopPreviewScreenshotArtifact,
  type DesktopCodeHostState,
  type DesktopPreviewTunnelTarget,
  type GitApplyHunkMode,
  type ProjectId,
  type PreviewAnnotationPayload,
  EnvironmentId,
  ThreadId,
  type GitBranch,
  type GitStatusFile,
  type ModelSelection,
  type ModelSlug,
  DEFAULT_MODEL,
} from "@tabs/contracts";
import { makeAppModelSelection } from "../modelSelection";
import { TestingTool } from "./testing/TestingTool";
import {
  isNativeBrowserRecordingActive,
  startNativeBrowserRecording,
  stopNativeBrowserRecording,
} from "./NativePreviewAutomationHost";
import { BrowserAnnotationDraft } from "./BrowserAnnotationDraft";
import { BrowserComparisonView } from "./browser/BrowserComparisonView";
import { BrowserCaptureDialog } from "./browser/BrowserCaptureDialog";
import { RecordIssueDialog } from "./browser/RecordIssueDialog";
import { RunBrowserQuickActionDialog } from "./browser/RunBrowserQuickActionDialog";
import { ServerReadinessBadge } from "./browser/ServerReadinessBadge";
import {
  classifyPreviewEnvironment,
  isLocalPreviewEnvironment,
  isPreviewBindingDiscovered,
  supportsRemotePreviewCompanions,
  parseLoopbackUrlPort,
} from "../browser/browserTargetResolver";
import { connectedEnvironmentApi } from "../connection/environmentApiRegistry";
import {
  assignGroup,
  emptyGroups,
  groupForThread,
  GroupPreferences,
  organizeRows,
  selectRows,
  type Selection as RowSelection,
} from "./agents/sidebarOrganization";
import {
  pendingThreadTriagesAtom,
  pendingThreadTriageKey,
  queueThreadTriageIfOffline,
  cancelQueuedThreadTriage,
} from "../connection/threadTriageOutbox";
import { SidebarTriageDropTargets } from "./agents/SidebarTriageDropTargets";
import { SidebarHostPressure } from "./agents/SidebarHostPressure";
import { useThreadIntentPrefetch } from "./agents/useThreadIntentPrefetch";
import { threadFindNavigationState } from "../lib/threadFindNavigation";
import { useThreadHistorySearch } from "../hooks/useThreadHistorySearch";
import { useDiscoveredPortsState } from "../portDiscoveryState";
import {
  type ProjectToolKind,
  type ProjectWorkspaceSettings,
  type BrowserPartitionMode,
  resolveBrowserPartition,
} from "@tabs/contracts/settings";
import {
  useProjectAgentsState,
  useProjectServerState,
  useProjectBrowserState,
  projectUiStateKey,
} from "~/state/scopedStateStore";
import { agentsLayoutActions } from "../state/agentsLayout";
import {
  ACTIVE_THREAD_DRAG_MIME,
  AGENT_THREAD_DRAG_MIME,
  PINNED_THREAD_DRAG_MIME,
  parseAgentThreadDrag,
  serializeAgentThreadDrag,
  setActiveAgentDrag,
  clearActiveAgentDrag,
  validateAgentDragPayload,
  type AgentThreadDragPayload,
} from "./agents/agentDragPayload";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useLocation,
  useNavigate,
  useParams,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import {
  activateProjectSurface,
  activateProjectThenVerify,
  getInFlightSurfaceActivation,
  isPathAlignedWithSurfaceActivation,
  isPathTargetingThread,
  missingRememberedProjectThread,
  resolveProjectAgentThread,
  resolveProjectAgentThreadId,
  sortProjectThreads,
} from "../lib/projectSurfaceCoordinator";
import { markStartupStage } from "../lib/startupReadiness";
import { PageLoadingState } from "./PageLoadingState";
import { SettingsLoadingState } from "./settings/SettingsLoadingState";
import { IssuesDialog } from "./issues/IssuesDialog";
import { LinkedThreadsHost } from "./chat/LinkedThreadsHost";
import { PeerThreadShareDialog } from "./chat/PeerThreadShareDialog";
import { ThreadHandoffDialog } from "./chat/ThreadHandoffDialog";
import { openThreadHandoffDialog } from "../state/threadHandoff";
import { linkOriginIsFenced, threadCanStartHandoff } from "@tabs/shared/threadHandoff";
import { issueAgentPrompt, issueRef } from "./issues/issueLogic";
import { threadIssueIdentity, threadIssueLinksOf } from "@tabs/shared/threadIssueLinks";
import { matchesIssueTracker, registerIssueLinkHost, resolveIssueLink } from "../lib/openIssueLink";
import type { IssueDetail, IssueRef, IssueScopeRef } from "@tabs/contracts";

import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArchiveIcon,
  CheckIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BugIcon,
  CameraIcon,
  Columns2Icon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CopyIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  FolderIcon,
  FolderSearchIcon,
  GitBranchIcon,
  GlobeIcon,
  HelpCircleIcon,
  HistoryIcon,
  Maximize2Icon,
  MinusIcon,
  Minimize2Icon,
  MoreHorizontalIcon,
  MonitorIcon,
  MousePointer2Icon,
  PlayIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RadioIcon,
  RocketIcon,
  RotateCwIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  TabletIcon,
  Trash2Icon,
  PanelTopCloseIcon,
  PanelTopOpenIcon,
  TerminalSquareIcon,
  XIcon,
  PanelLeftIcon,
  PanelLeftCloseIcon,
  PinIcon,
  PictureInPicture2Icon,
  ShieldAlertIcon,
  Clock3Icon,
  CircleCheckIcon,
  SquareIcon,
  TriangleAlertIcon,
  Volume2Icon,
  VolumeXIcon,
  WrenchIcon,
  CodeIcon,
  CpuIcon,
  DatabaseIcon,
  LayersIcon,
  CompassIcon,
  ZapIcon,
} from "lucide-react";
import {
  Activity,
  memo,
  Fragment,
  type ReactNode,
  useContext,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
} from "react";

import { useDesktopIconThemeSync } from "../hooks/useDesktopIconTheme";
import { useBrowserHistoryStore } from "../browserHistoryStore";
import { BrowserViewportResizeFrame } from "./browser/BrowserViewportResizeFrame";
import {
  NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR,
  shouldSuspendNativeSurfaceForOverlay,
  useNativeSurfaceOverlaySuspension,
} from "../nativeSurfaceOverlay";
import {
  PREVIEW_ANNOTATION_PICKED_EVENT,
  type PreviewAnnotationPickedDetail,
} from "../lib/previewAnnotation";
import { useAutoRefreshModelsOnStartup } from "../hooks/useAutoRefreshModelsOnStartup";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { composerDraftActions } from "../state/composerDrafts";
import { isRelayMessage } from "@tabs/shared/relayCommand";
import { delegateRelayAgent, submitRelayMessage } from "../relay/relayFeedback";
import { resolveRelayDestination } from "../relay/relayDestination";
import { useUnreadNotificationCount } from "../stores/notificationStore";
import { remotePreviewDestination, resolveSearchUrlTemplate } from "@tabs/shared/preview";
import { resolveOmniboxInput } from "./agents/companion/browserOmnibox";
import { useSettings } from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { useAppClosing } from "../hooks/useAppClosing";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { parseDiffRouteSearch } from "../diffRouteSearch";
import { isElectron } from "../env";
import { toGitUserFacingErrorMessage } from "../lib/gitErrorMessages";
import { clipTestingPreviewBounds } from "../lib/testingPreviewBounds";
import {
  gitBranchesQueryOptions,
  gitConflictSnapshotQueryOptions,
  gitDiffQueryOptions,
  gitEnvironmentQueryOptions,
  gitHistoryQueryOptions,
  gitInitMutationOptions,
  gitStashListQueryOptions,
  gitStatusQueryOptions,
  invalidateGitQueries,
} from "../lib/gitReactQuery";
import { GitAccountMenu } from "./git/GitAccountMenu";
import { GitEnvironmentGate } from "./git/GitEnvironmentGate";
import { ToolErrorBoundary } from "./ToolErrorBoundary";
import { GitToolV2 } from "./GitToolV2";
import { BrowserSecurityBadge } from "./BrowserSecurityBadge";
import {
  buildSingleHunkPatch,
  getRenderablePatch,
  resolveFileDiffPath as resolvePatchFilePath,
} from "../lib/patchParsing";
import {
  projectReadFileQueryOptions,
  projectSearchEntriesQueryOptions,
} from "../lib/projectReactQuery";
import {
  cn,
  isConversationPopout,
  newCommandId,
  newProjectId,
  randomUUID,
  newThreadId,
} from "../lib/utils";
import { APP_VERSION } from "../branding";
import {
  environmentApi,
  environmentConfig,
  environmentKind,
  isPrimaryEnvironment,
  useEnvironmentKind,
} from "../connection/environmentApiRegistry";
import {
  BROWSER_SELECTION_REVIEW_EVENT,
  type BrowserSelectionReviewTarget,
} from "~/lib/browserSelectionDrag";
import { AGENT_HANDOFF_LABELS } from "~/lib/agentHandoffLabels";
import { physicalInputOwner } from "~/lib/agentPhysicalInputStore";
import {
  AGENT_CONTROL_EVENT,
  OPEN_THREAD_EVENT,
  agentControlRequestForCommand,
  dispatchAgentControl,
  type AgentControlRequest,
} from "~/lib/agentControl";
import { runDeviceHandoff } from "~/lib/deviceHandoff";
import {
  NATIVE_WINDOW_UPDATED_EVENT,
  requestNativeWindowAttach,
  runNativeWindowHandoff,
  type NativeWindowUpdate,
} from "~/lib/nativeWindowHandoff";

import { ensureNativeApi, readNativeApi } from "../nativeApi";
import { openInPreferredEditor } from "../editorPreferences";
import { ServerPresetFormFields, resolvePresetIconElement } from "./ServerPresetFormFields";
import { TabsExtensionIcon, type Icon } from "./Icons";
import GitCommitComposer from "./GitCommitComposer";
import { FusedModelPicker } from "./chat/FusedModelPicker";
import type { ProviderPickerKind } from "../session-logic";
import { normalizeThreadRenameTitle, sidebarThreadIsWorking } from "./Sidebar.logic";
import { readModelStateAtom } from "../state/readModel";
import { appAtomRegistry } from "../state/atomRegistry";
import { useServerConfig } from "../state/settings";
import { Badge } from "./ui/badge";
import { resetZoom, zoomIn, zoomOut } from "../state/zoom";
import { Button } from "./ui/button";
import {
  CommandPaletteModeContext,
  IssueIntakeContext,
  isCommandPaletteOpen,
  useOpenAddProjectCommandPalette,
} from "../commandPaletteContext";
import { WorkspaceWelcomeScreen } from "./WorkspaceWelcomeScreen";
import { WorkspaceTourHost } from "./tour/WorkspaceTourHost";
import { readTourProjectTool, useGuidedTourStore } from "../stores/guidedTourStore";
import { settingsDraftRegistryAtom } from "../state/settingsDraftRegistry";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./ui/card";
import { Checkbox } from "./ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./ui/menu";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { ScrollArea } from "./ui/scroll-area";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Separator } from "./ui/separator";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";
import { runTerminalQuickCommandById } from "../terminalQuickCommandRunner";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import { toastManager } from "./ui/toast";
import { getPrimaryEnvironmentId } from "~/connection/environmentApiRegistry";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { getGitWorkspaceLayoutSection } from "./GitToolLayout.logic";
import type { GitWorkspaceMode, GitWorkspaceSwitchReason } from "./GitToolLayout.logic";
import { useConfirm } from "~/hooks/useConfirm";
import {
  browserSessionStateKey,
  EMPTY_PROJECT_CODE_TOOL_STATE,
  EMPTY_PROJECT_GIT_TOOL_STATE,
  createDefaultProjectWorkspaceSettings,
  reconcileRememberedThreads,
  resolveProjectTools,
  useWorkspaceShellStore,
} from "../workspaceShellStore";
import {
  DEFAULT_THREAD_TERMINAL_ID,
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type Project,
  type TerminalSplitDirection,
  type Thread,
} from "../types";
import { type ProjectBrowserToolState } from "../workspaceShellStore";
import {
  workspaceShellActions,
  workspaceShellAtom,
  useProjectWorkspaceSettings,
  useWorkspaceShellState,
  useRetainedWorkspaceProjects,
} from "../state/workspaceShell";
import { selectThreadTerminalState } from "../state/terminalTransitions";
import { getThreadTerminalState, terminalActions, useThreadTerminalState } from "../state/terminal";
import { projectScriptRuntimeEnv } from "../projectScripts";
import { PatchViewer } from "./PatchViewer";
import { MercuryChromeLoader } from "./MercuryChromeLoader";
import { Spinner } from "./ui/spinner";
import { AgentPhysicalInputIndicator } from "./chat/AgentPhysicalInputIndicator";
import { NotificationHistoryPanel } from "./NotificationHistoryPanel";
import { threadsForProject } from "../lib/projectThreadIndex";
import { resolveTabActivityIndicator } from "../lib/tabActivityIndicator";
import { WorkspaceProjectFavicon } from "./ProjectFavicon";
import {
  INDEFINITE_SNOOZE_UNTIL,
  isSnoozed,
  isSettled,
  threadWokeAt,
} from "../state/threadLifecycle";
import { resolveSnoozePresets, selectedSnoozeTime } from "../state/snoozePresets";
import {
  activeOrderKeyAt,
  activeThreadSortKey,
  planActiveTierReorder,
  planPinnedMove,
  planPinnedReorder,
  sortActiveThreadsByOrderKey,
  sortPinnedThreads,
} from "../state/pinnedThreadOrder";
// Lazy: ChatView pulls in heavy markdown/syntax-highlight deps (react-markdown,
// @pierre/diffs). It is only needed when the Agents tab or the Code-tab AI side
// chat is actually opened, so keep it out of the always-loaded shell bundle.
const ChatView = lazy(() => import("./ChatView"));
import { VscodeEntryIcon } from "./chat/VscodeEntryIcon";
import {
  getCodeHostUnavailableMessage,
  getDefaultCodeHostUnavailableMessage,
} from "./codeHost.logic";
import { openWelcomeWizard } from "../onboarding/firstRun";
import { CodeActivityRail } from "./code/CodeActivityRail";
import {
  GitCompanionIcon,
  WorkspaceBrowserIcon,
  WorkspaceTerminalIcon,
} from "./WorkspaceToolMarks";
import { nextAppearanceMode } from "~/lib/appearanceCycle";
import { focusWorkspaceArea, installWorkspaceFocusTracking } from "~/lib/workspaceFocus";
import { takeClosedProject } from "~/lib/closedProjects";
import { requestPreviewFind } from "~/lib/previewFind";
import { clearThreadUndo, keyEndsThreadUndo, takeThreadUndo } from "~/lib/threadUndo";
import { applyUsageCommand } from "~/state/usage";
import { useThemeStudioStore } from "~/stores/themeStudioStore";
import { isUsageCommand } from "~/state/usageCommands";
import {
  addSurfaceFileToDraft,
  prepareDroppedSurfaceAttachment,
  projectToolSurfaceAttachmentFile,
  selectedNativeWindowAttachmentFile,
  selectedTerminalSurfaceAttachmentFile,
  surfaceAttachmentFile,
  surfaceScope,
  writeSurfaceDrag,
  type SurfaceLocation,
} from "~/lib/threadSurfaceAttachment";
import { AttachRunningDeviceDialog } from "./device/AttachRunningDeviceDialog";
import { AttachOpenBrowserDialog } from "./browser/AttachOpenBrowserDialog";
import {
  projectBrowserAttachmentTarget,
  projectBrowserSessionId,
  projectToolAttachmentTarget,
  useProjectBrowserAttachmentTargets,
} from "~/lib/projectToolAttachmentTargets";
import {
  browserHandoffOptions,
  runBrowserHandoff,
  type BrowserHandoffCandidate,
} from "~/lib/browserHandoff";
import {
  terminalAttachmentTarget,
  useTerminalAttachmentTargets,
} from "~/lib/terminalAttachmentTargets";
import { useCompanionSurfaceStore } from "~/stores/companionSurfaceStore";
import { runRightPanelCommand, useRightPanelStore } from "~/stores/rightPanelStore";
import { CodeGlyphIcon } from "./CodeGlyphIcon";
import { DockUfoIcon } from "./DockUfoIcon";
import { BrowserPlanetIcon } from "./BrowserPlanetIcon";
import { AssistantBubbleIcon } from "./AssistantBubbleIcon";
import { SidebarSquircleIcon } from "./SidebarSquircleIcon";
import { useAgentsSidebarLayout } from "./useAgentsSidebarLayout";
import { SettledThreadAge, useSnoozeWakeClock } from "./sidebarClock";
import { useSidebarWorkingThreads } from "./useSidebarWorkingThreads";
import { NewThreadComposeIcon } from "./NewThreadComposeIcon";
import { CodeHeaderBar } from "./code/CodeHeaderBar";
import { useCodeAssistantPanels } from "./code/useCodeAssistantPanels";
import {
  CODE_ACTIVITY_ITEMS,
  CODE_CHROME_COMMANDS,
  DEFAULT_CODE_CHROME_STATE,
  type CodeChromeState,
  type CodeRailPresentation,
} from "@tabs/shared/codeChrome";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { useKeybindings } from "../state/settings";
import { tagVisibleThreadsAtom } from "../state/threadVisibility";
import { projectsAtom, threadsAtom, threadsHydratedAtom } from "../state/threads";
import { isTerminalFocused } from "../lib/terminalFocus";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";
import { useCodeHostPrewarm } from "../hooks/useCodeHostPrewarm";
import { isUnderStartupTransform } from "../lib/startupStaging";
import { useT } from "../i18n/I18nProvider";

/** Horizontal step per nesting level in the thread list; the tree guides are drawn against it. */
const THREAD_TREE_INDENT_PX = 20;
const CollapsedSidebarIds = Schema.Array(Schema.String);
const EMPTY_COLLAPSED_SIDEBAR_IDS: readonly string[] = [];
/** Vertical centre of a row's title (py-2 plus half a 20px line), where its branch meets it. */
const THREAD_TREE_TITLE_CENTER_PX = 18;
/** The list's row gap (space-y-0.5), which each guide bridges upward. */
const THREAD_TREE_ROW_GAP_PX = 2;
const THREAD_TREE_BRANCH_RADIUS_PX = 7;
// Opaque mixes, so segments that meet never double up into brighter joins.
const THREAD_TREE_LINE = "color-mix(in srgb, var(--foreground) 20%, var(--background))";
const THREAD_TREE_LINE_LIT = "color-mix(in srgb, var(--foreground) 78%, var(--background))";

/**
 * One nested row's tree guide: the rail from the sibling above, a rounded
 * branch into the title, and (unless last) the rail on to the next sibling.
 * Segments abut exactly, so the rail reads as one unbroken line, and each part
 * lights on its own so only the path down to the open thread is bright.
 */
function ThreadTreeGuide(props: {
  readonly last: boolean;
  readonly railLit: boolean;
  readonly branchLit: boolean;
  readonly branchY: number;
}) {
  const left = -9;
  const radius = THREAD_TREE_BRANCH_RADIUS_PX;
  const upper = props.railLit || props.branchLit ? THREAD_TREE_LINE_LIT : THREAD_TREE_LINE;
  const lower = props.railLit ? THREAD_TREE_LINE_LIT : THREAD_TREE_LINE;
  const branch = props.branchLit ? THREAD_TREE_LINE_LIT : THREAD_TREE_LINE;
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0">
      {/* Rounded branch into the title. */}
      <span
        className="absolute border-b border-l transition-colors duration-150"
        style={{
          left,
          top: props.branchY - radius,
          width: 7,
          height: radius + 1,
          borderColor: branch,
          borderBottomLeftRadius: radius,
          // The curve and the onward rail share their first pixels; whichever is lit sits on top.
          zIndex: props.branchLit && !props.railLit ? 1 : 0,
        }}
      />
      {/* Rail from the sibling above, stopping where the curve begins so the two never overlap. */}
      <span
        className="absolute w-px transition-colors duration-150"
        style={{
          left,
          top: -THREAD_TREE_ROW_GAP_PX,
          height: THREAD_TREE_ROW_GAP_PX + props.branchY - radius,
          backgroundColor: upper,
        }}
      />
      {/* Rail on to the next sibling, from the curve's start. It stays dim unless the open thread
          is further down, so a lit path ends in the curve instead of running on past it. */}
      {!props.last && (
        <span
          className="absolute bottom-0 w-px transition-colors duration-150"
          style={{
            left,
            top: props.branchY - radius,
            backgroundColor: lower,
            zIndex: props.railLit ? 1 : 0,
          }}
        />
      )}
    </span>
  );
}

const GIT_WORKSPACE_MODE_STORAGE_KEY = "tabs:git-workspace-mode";

function BrowserViewportSelector(props: {
  browserState: ProjectBrowserToolState;
  projectId: ProjectId;
  sessionId?: string | undefined;
  setBrowserViewport: (
    projectId: ProjectId,
    input: {
      devicePreset: ProjectBrowserToolState["devicePreset"];
      customWidth?: number | null | undefined;
      customHeight?: number | null | undefined;
      landscape?: boolean | undefined;
    },
    sessionId?: string | undefined,
  ) => void;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const selectedPreset =
    BROWSER_DEVICE_PRESETS.find((preset) => preset.id === props.browserState.devicePreset) ??
    BROWSER_DEVICE_PRESETS[0]!;
  const [customWidthDraft, setCustomWidthDraft] = useState(
    String(props.browserState.customWidth ?? ""),
  );
  const [customHeightDraft, setCustomHeightDraft] = useState(
    String(props.browserState.customHeight ?? ""),
  );

  useEffect(() => {
    if (props.browserState.devicePreset !== "custom") {
      setCustomWidthDraft("");
      setCustomHeightDraft("");
      return;
    }
    setCustomWidthDraft(String(props.browserState.customWidth ?? ""));
    setCustomHeightDraft(String(props.browserState.customHeight ?? ""));
  }, [props.browserState.devicePreset]);

  const updateCustomWidth = (value: string) => {
    setCustomWidthDraft(value);
    const parsedWidth = Number.parseInt(value, 10);
    props.setBrowserViewport(
      props.projectId,
      {
        devicePreset: "custom",
        customWidth: value.trim().length === 0 || Number.isNaN(parsedWidth) ? null : parsedWidth,
      },
      props.sessionId,
    );
  };

  const updateCustomHeight = (value: string) => {
    setCustomHeightDraft(value);
    const parsedHeight = Number.parseInt(value, 10);
    props.setBrowserViewport(
      props.projectId,
      {
        devicePreset: "custom",
        customHeight: value.trim().length === 0 || Number.isNaN(parsedHeight) ? null : parsedHeight,
      },
      props.sessionId,
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Select
        value={props.browserState.devicePreset}
        onValueChange={(devicePreset) =>
          props.setBrowserViewport(
            props.projectId,
            {
              devicePreset: devicePreset as ProjectBrowserToolState["devicePreset"],
            },
            props.sessionId,
          )
        }
        onOpenChange={props.onOpenChange}
      >
        <SelectTrigger
          size="xs"
          className="min-w-[10rem] rounded-full border-border/70 bg-card/70 px-3 text-xs font-medium text-foreground shadow-none hover:bg-accent/50"
        >
          {formatBrowserViewportLabel(props.browserState)}
        </SelectTrigger>
        <SelectPopup align="end" className="w-56">
          {BROWSER_DEVICE_PRESETS.map((preset) => (
            <SelectItem key={preset.id} value={preset.id}>
              <div className="flex min-w-0 flex-col">
                <span className="truncate">{preset.label}</span>
                {preset.width && preset.height ? (
                  <span className="truncate text-[10px] text-muted-foreground/60">
                    {preset.width} x {preset.height}
                  </span>
                ) : null}
              </div>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {selectedPreset.id === "custom" ? (
        <div className="flex items-center gap-1.5">
          <Input
            className="h-7 w-20"
            inputMode="numeric"
            value={customWidthDraft}
            onChange={(event) => updateCustomWidth(event.target.value)}
            placeholder="Width"
          />
          <Input
            className="h-7 w-20"
            inputMode="numeric"
            value={customHeightDraft}
            onChange={(event) => updateCustomHeight(event.target.value)}
            placeholder="Height"
          />
        </div>
      ) : null}
    </div>
  );
}

const EMBED_LOAD_TIMEOUT_MS = 5000;
const DEFAULT_DESKTOP_CODE_HOST_STATE: DesktopCodeHostState = {
  available: false,
  mode: "external",
  entry: null,
  reason: null,
};
const DEFAULT_DESKTOP_BROWSER_HOST_STATE: DesktopBrowserHostState = {
  available: false,
  reason: null,
};
const CODE_HOST_OVERLAY_SELECTOR = NATIVE_SURFACE_BLOCKING_OVERLAY_SELECTOR;

type EmbeddedWorkspaceMode = {
  enabled: boolean;
  workspaceRoot: string | null;
  tool: "agents" | "server" | "browser" | "code" | "git";
};

function WorkspaceThreadCheckout({
  cwd,
  environmentId,
  worktree,
  taskBranch,
  cachedBranch,
}: {
  cwd: string;
  environmentId: string | undefined;
  worktree: boolean;
  taskBranch: string | null | undefined;
  cachedBranch: string | null | undefined;
}) {
  const live = useVcsBranch(cwd, environmentId);
  const checkedOut = live === null ? cachedBranch : live.isRepo ? live.refName : null;
  const unavailable = live?.isRepo === false && worktree;
  const detached = live?.isRepo === true && live.refName === null;
  if (!checkedOut || !taskBranch) {
    const label = unavailable
      ? "Worktree unavailable"
      : detached
        ? "Detached HEAD"
        : checkedOut
          ? `Checked out: ${checkedOut}`
          : null;
    return label ? (
      <p className="flex items-center gap-2 text-muted-foreground">
        <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </p>
    ) : null;
  }
  const isBranchMatch = taskBranch === checkedOut;
  return (
    <div
      className={cn(
        "rounded-control border px-3.5 py-2.5 text-xs transition-colors",
        isBranchMatch ? "border-success/25 bg-success/10" : "border-warning/25 bg-warning/10",
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 font-semibold leading-none",
          isBranchMatch ? "text-success" : "text-warning",
        )}
      >
        {isBranchMatch ? (
          <CircleCheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
        ) : (
          <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
        )}
        <span>{isBranchMatch ? "On task branch" : "Different branch checked out"}</span>
      </div>
      <div className="mt-2 space-y-1 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="shrink-0 text-muted-foreground">Checked out:</span>
          <code
            title={checkedOut}
            className={cn(
              "max-w-[150px] truncate rounded-small px-1.5 py-0.5 font-mono text-[11px] font-medium leading-tight",
              isBranchMatch ? "bg-success/15 text-success" : "bg-warning/15 text-warning",
            )}
          >
            {checkedOut}
          </code>
        </div>
        {!isBranchMatch && (
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-muted-foreground">Task branch:</span>
            <code
              title={taskBranch}
              className="max-w-[150px] truncate rounded-small bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium leading-tight text-foreground/80"
            >
              {taskBranch}
            </code>
          </div>
        )}
      </div>
    </div>
  );
}

function resolveEmbeddedWorkspaceMode(): EmbeddedWorkspaceMode {
  if (typeof window === "undefined") {
    return { enabled: false, workspaceRoot: null, tool: "agents" };
  }

  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("embed") !== "1") {
      return { enabled: false, workspaceRoot: null, tool: "agents" };
    }

    const workspaceRoot = params.get("workspaceRoot")?.trim() || null;
    const requestedTool = params.get("tool")?.trim() || "agents";
    const tool =
      requestedTool === "server" ||
      requestedTool === "browser" ||
      requestedTool === "code" ||
      requestedTool === "git"
        ? requestedTool
        : "agents";

    return {
      enabled: true,
      workspaceRoot,
      tool,
    };
  } catch {
    return { enabled: false, workspaceRoot: null, tool: "agents" };
  }
}

function toolIcon(tool: ProjectToolKind) {
  switch (tool) {
    case "code":
      return <CodeGlyphIcon className="size-[18px]" />;
    case "agents":
      return <AssistantBubbleIcon className="size-4" />;
    case "server":
      return <DockUfoIcon className="size-[18px]" />;
    case "git":
      return <GitCompanionIcon className="size-4" />;
    case "browser":
      return <BrowserPlanetIcon className="size-4" />;
    case "custom_embed":
      return <WorkspaceBrowserIcon className="size-4" />;
    case "testing":
      return <FlaskConicalIcon aria-hidden="true" className="size-3.5" />;
    case "custom_process":
      return <WorkspaceTerminalIcon className="size-4" />;
    case "extension":
      return <TabsExtensionIcon className="size-3.5" />;
  }
}

function basenameOfPath(input: string): string {
  const parts = input.split(/[/\\]/g).filter(Boolean);
  return parts[parts.length - 1] ?? input;
}

function dirnameOfPath(input: string): string | null {
  const normalized = input.replace(/[/\\]+$/, "");
  const lastSeparator = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (lastSeparator <= 0) {
    return null;
  }
  return normalized.slice(0, lastSeparator);
}

function relativePathFromParent(parent: string, target: string): string | null {
  const normalizedParent = parent.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedTarget = target.replace(/\\/g, "/");
  const prefix = `${normalizedParent}/`;
  if (!normalizedTarget.startsWith(prefix)) {
    return null;
  }
  const relative = normalizedTarget.slice(prefix.length);
  return relative.length > 0 ? relative : null;
}

function createEmptyBrowserSessionState(
  projectId: ProjectId,
  sessionId = "browser",
): DesktopBrowserSessionState {
  return {
    projectId,
    sessionId,
    currentUrl: null,
    pageTitle: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    devToolsOpen: false,
    zoomFactor: 1,
    audioMuted: false,
    pictureInPicture: false,
    colorScheme: "system",
    lastError: null,
    transientError: null,
  };
}

function deriveRemoteSelectionParts(branch: GitBranch): {
  remoteName: string;
  remoteBranch: string;
} | null {
  if (!branch.isRemote) return null;
  if (branch.remoteName && branch.name.startsWith(`${branch.remoteName}/`)) {
    return {
      remoteName: branch.remoteName,
      remoteBranch: branch.name.slice(branch.remoteName.length + 1),
    };
  }
  const separatorIndex = branch.name.indexOf("/");
  if (separatorIndex <= 0) return null;
  return {
    remoteName: branch.name.slice(0, separatorIndex),
    remoteBranch: branch.name.slice(separatorIndex + 1),
  };
}

type GitConflictResolverMode = "manual" | "ai";

type GitAiConflictState =
  | {
      status: "idle";
      userMessageId: string | null;
      sourceMessageId: string | null;
      proposal: string | null;
      error: string | null;
    }
  | {
      status: "sending" | "waiting" | "ready" | "error";
      userMessageId: string;
      sourceMessageId: string | null;
      proposal: string | null;
      error: string | null;
    };

function buildPreviewPatch(relativePath: string, previousContents: string, nextContents: string) {
  if (previousContents === nextContents) {
    return "";
  }

  const previousLines = previousContents.split("\n");
  const nextLines = nextContents.split("\n");
  const maxLines = Math.max(previousLines.length, nextLines.length);
  const patchLines = [`--- a/${relativePath}`, `+++ b/${relativePath}`];
  patchLines.push(`@@ -1,${previousLines.length} +1,${nextLines.length} @@`);

  for (let index = 0; index < maxLines; index += 1) {
    const previousLine = previousLines[index];
    const nextLine = nextLines[index];

    if (previousLine === nextLine) {
      if (previousLine !== undefined) {
        patchLines.push(` ${previousLine}`);
      }
      continue;
    }

    if (previousLine !== undefined) {
      patchLines.push(`-${previousLine}`);
    }
    if (nextLine !== undefined) {
      patchLines.push(`+${nextLine}`);
    }
  }

  return `${patchLines.join("\n")}\n`;
}

function extractFirstCodeFence(text: string): string | null {
  const match = text.match(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/);
  return match?.[1]?.replace(/\n$/, "") ?? null;
}

function buildConflictFixPrompt(input: {
  projectPath: string;
  relativePath: string;
  contents: string;
}) {
  return [
    `Resolve the Git merge conflict in \`${input.relativePath}\` inside the project \`${input.projectPath}\`.`,
    "",
    "Requirements:",
    "- Return the fully resolved file contents only.",
    "- Preserve valid code and remove all conflict markers.",
    "- Do not include explanation.",
    "- Put the final file contents inside one fenced code block.",
    "",
    "Current conflicted file:",
    "```",
    input.contents,
    "```",
  ].join("\n");
}

function classifyGitHistoryRef(ref: string) {
  if (ref === "HEAD" || ref.startsWith("HEAD -> ")) {
    return { label: ref, variant: "secondary" as const };
  }
  if (ref.startsWith("origin/") || ref.includes("/")) {
    return { label: ref, variant: "info" as const };
  }
  if (ref.startsWith("tag: ")) {
    return { label: ref, variant: "success" as const };
  }
  return { label: ref, variant: "outline" as const };
}

function resolveSelectedPatchFile(
  patch: string | null | undefined,
  selectedPath: string | null,
  cacheScope: string,
): FileDiffMetadata | null {
  if (!patch || !selectedPath) return null;
  const renderablePatch = getRenderablePatch(patch, cacheScope);
  if (!renderablePatch || renderablePatch.kind !== "files") {
    return null;
  }
  return (
    renderablePatch.files.find((fileDiff) => resolvePatchFilePath(fileDiff) === selectedPath) ??
    renderablePatch.files[0] ??
    null
  );
}

function resolveGitHunkActionModes(file: GitStatusFile | null): {
  modes: ReadonlyArray<GitApplyHunkMode>;
  unavailableReason: string | null;
} {
  if (!file) {
    return {
      modes: [],
      unavailableReason: "Select a changed file to review its hunks.",
    };
  }
  if (file.conflicted) {
    return {
      modes: [],
      unavailableReason:
        "Resolve conflicts first. Hunk actions are unavailable for conflicted files.",
    };
  }
  if (file.untracked) {
    return {
      modes: [],
      unavailableReason:
        "Stage or discard the full untracked file first. Hunk actions are unavailable here.",
    };
  }
  if (file.staged && file.unstaged) {
    return {
      modes: [],
      unavailableReason:
        "This file has both staged and unstaged changes. Use whole-file actions first, then return to hunk actions.",
    };
  }
  if (file.staged) {
    return { modes: ["unstage"], unavailableReason: null };
  }
  if (file.unstaged) {
    return { modes: ["stage", "discard"], unavailableReason: null };
  }
  return {
    modes: [],
    unavailableReason: "No hunk actions are available for this file yet.",
  };
}

type ServerPresetRuntimeStatus = "idle" | "stopped" | "running";

function moveListItem<T>(items: ReadonlyArray<T>, fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) {
    return next;
  }
  next.splice(toIndex, 0, moved);
  return next;
}

function resolveServerPresetRuntimeStatus(input: {
  processId: string;
  runningProcessIds: ReadonlySet<string>;
  terminalIds: ReadonlySet<string>;
}): ServerPresetRuntimeStatus {
  if (input.runningProcessIds.has(input.processId)) {
    return "running";
  }
  if (input.terminalIds.has(input.processId)) {
    return "stopped";
  }
  return "idle";
}

function resolveProjectDefaultBrowserUrl(
  _project: Project,
  settings: ProjectWorkspaceSettings,
): string {
  const custom = settings.browser.defaultUrl.trim();
  if (custom.length > 0) {
    return custom;
  }
  return "https://www.google.com";
}

/** A page with nothing on it yet: about:blank, or no address at all. */
export function isBlankBrowserUrl(url: string | null | undefined): boolean {
  const value = (url ?? "").trim();
  return value === "" || value === "about:blank";
}

function normalizeBrowserUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed === "about:blank") return trimmed;
  if (/^[a-z]+:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

function resolveBrowserAddressBar(value: string, searchTemplate: string): string | null {
  const input = value.trim();
  if (!input) return null;
  if (input === "about:blank") return input;
  try {
    return resolveOmniboxInput(input, searchTemplate);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Could not open address",
      description: error instanceof Error ? error.message : "Check the address and try again.",
    });
    return null;
  }
}

function isSameWebUrl(urlA: string | null | undefined, urlB: string | null | undefined): boolean {
  if (!urlA || !urlB) return false;
  const normA = normalizeBrowserUrl(urlA);
  const normB = normalizeBrowserUrl(urlB);
  if (normA === normB) return true;
  try {
    const parsedA = new URL(normA);
    const parsedB = new URL(normB);
    return (
      parsedA.protocol === parsedB.protocol &&
      parsedA.hostname.toLowerCase() === parsedB.hostname.toLowerCase() &&
      parsedA.pathname.replace(/\/+$/, "") === parsedB.pathname.replace(/\/+$/, "") &&
      parsedA.search === parsedB.search &&
      parsedA.hash === parsedB.hash &&
      parsedA.port === parsedB.port
    );
  } catch {
    return false;
  }
}

function useDesktopBrowserNavigation({
  bridge,
  ready,
  projectId,
  sessionId,
  currentUrl,
  url,
  lastRequestedUrl,
  adoptSession,
  preserveInitialLiveUrl = false,
  remoteEnvironmentId,
  remoteTarget,
}: {
  bridge: Window["desktopBridge"];
  ready: boolean;
  projectId: ProjectId;
  sessionId: string;
  currentUrl: string | null;
  url: string;
  lastRequestedUrl: { current: string | null };
  adoptSession: (state: DesktopBrowserSessionState) => void;
  preserveInitialLiveUrl?: boolean;
  remoteEnvironmentId?: EnvironmentId | null | undefined;
  remoteTarget?: DesktopPreviewTunnelTarget | null | undefined;
}) {
  useEffect(() => {
    if (!bridge || !ready || !url) return;
    if (isSameWebUrl(currentUrl, url)) {
      lastRequestedUrl.current = url;
      return;
    }
    if (isSameWebUrl(lastRequestedUrl.current, url)) return;

    let disposed = false;
    const target = { projectId, sessionId };
    void bridge
      .getBrowserSessionState(target)
      .then((current) => {
        if (disposed) return;
        const initialLiveUrl = preserveInitialLiveUrl && lastRequestedUrl.current === null;
        lastRequestedUrl.current = url;
        // Re-entry may have already verified the destination in native before its event renders.
        if ((initialLiveUrl && current.currentUrl) || isSameWebUrl(current.currentUrl, url)) {
          adoptSession(current);
          return;
        }
        return bridge.navigateBrowserSession({
          ...target,
          url,
          ...(remoteEnvironmentId !== undefined ? { remoteEnvironmentId } : {}),
          ...(remoteTarget !== undefined ? { remoteTarget } : {}),
        });
      })
      .catch(() => {
        if (!disposed && lastRequestedUrl.current === url) lastRequestedUrl.current = null;
      });
    return () => {
      disposed = true;
    };
  }, [
    adoptSession,
    bridge,
    currentUrl,
    lastRequestedUrl,
    preserveInitialLiveUrl,
    projectId,
    ready,
    remoteEnvironmentId,
    remoteTarget,
    sessionId,
    url,
  ]);
}

function resolveProjectById(
  projects: ReadonlyArray<Project>,
  projectId: ProjectId | null,
  environmentId?: string | null,
): Project | null {
  return projectId
    ? (projects.find(
        (project) =>
          project.id === projectId && (!environmentId || project.environmentId === environmentId),
      ) ?? null)
    : null;
}

function TitlebarNotificationBell({ onOpenSettings }: { onOpenSettings?: () => void }) {
  return (
    <NotificationHistoryPanel variant="titlebar" {...(onOpenSettings ? { onOpenSettings } : {})} />
  );
}

function TabBottomFillets() {
  return (
    <>
      <svg
        className="tab-bottom-fillet pointer-events-none absolute -bottom-px -left-2.5 w-3 h-2.5 z-10"
        viewBox="0 0 12 10"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M 0 10 A 10 10 0 0 0 10 0 L 12 0 L 12 10 Z"
          className="tab-bottom-fillet-fill"
          fill="currentColor"
        />
        <path
          d="M 0 10 A 10 10 0 0 0 10 0"
          className="tab-bottom-fillet-stroke"
          stroke="var(--border)"
          strokeWidth="1"
          fill="none"
        />
      </svg>
      <svg
        className="tab-bottom-fillet pointer-events-none absolute -bottom-px -right-2.5 w-3 h-2.5 z-10"
        viewBox="0 0 12 10"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M 0 0 L 2 0 A 10 10 0 0 0 12 10 L 0 10 Z"
          className="tab-bottom-fillet-fill"
          fill="currentColor"
        />
        <path
          d="M 2 0 A 10 10 0 0 0 12 10"
          className="tab-bottom-fillet-stroke"
          stroke="var(--border)"
          strokeWidth="1"
          fill="none"
        />
      </svg>
    </>
  );
}

export function ProjectTabs(props: {
  environmentId?: string | undefined;
  projects: ReadonlyArray<Project>;
  openProjects: ReadonlyArray<Project>;
  activeProjectId: ProjectId | null;
  pendingTabIds: ReadonlyArray<string>;
  activePendingTabId: string | null;
  threads?: ReadonlyArray<Thread>;
  onActivateProject: (projectId: ProjectId) => void;
  onCloseProject: (projectId: ProjectId) => void;
  onNewTab: () => void;
  onActivatePendingTab: (pendingId: string) => void;
  onClosePendingTab: (pendingId: string) => void;
  showSettings?: boolean;
  onOpenSettings?: () => void;
  hasToolbar?: boolean;
  showWelcome?: boolean;
}) {
  const t = useT();
  const titlebar = useWindowControlsInset(12);
  const macCaptionStyle =
    titlebar.macCaptionCenter === undefined
      ? undefined
      : ({
          minHeight: undefined,
          "--mac-caption-center": `${titlebar.macCaptionCenter}px`,
        } as const);
  const tabLaneRef = useRef<HTMLDivElement>(null);
  const { activeProjectId, activePendingTabId } = props;
  useLayoutEffect(() => {
    const lane = tabLaneRef.current;
    const active = lane?.querySelector('[data-active="true"]');
    if (!lane || !active) return;
    const reveal = () => {
      const viewport = lane.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      const gutter = Number.parseFloat(getComputedStyle(lane).scrollPaddingLeft);
      const left = tab.left - viewport.left - gutter;
      const right = tab.right - viewport.right + gutter;
      if (left < 0 || tab.width + 2 * gutter > viewport.width) lane.scrollLeft += left;
      else if (right > 0) lane.scrollLeft += right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(lane);
    observer.observe(active);
    return () => observer.disconnect();
  }, [activeProjectId, activePendingTabId, props.openProjects, props.pendingTabIds]);

  // Merge real + pending tabs in a stable order: real projects first (as ordered
  // in openProjects), then pending slots appended at the end.
  type TabEntry = { kind: "project"; project: Project } | { kind: "pending"; pendingId: string };

  const tabs: TabEntry[] = [
    ...props.openProjects.map(
      (project): TabEntry => ({
        kind: "project",
        project,
      }),
    ),
    ...(props.pendingTabIds ?? []).map(
      (pendingId): TabEntry => ({
        kind: "pending",
        pendingId,
      }),
    ),
  ];

  return (
    <div
      data-slot="workspace-tabbar"
      data-mac-caption={macCaptionStyle ? "" : undefined}
      data-surface={props.showWelcome ? "welcome" : undefined}
      className={cn(
        "drag-region @container/workspace-tabs flex shrink-0 flex-wrap items-end justify-between gap-x-2 gap-y-1 px-3 pt-2 select-none backdrop-blur-md transition-colors duration-150",
        props.hasToolbar ? "border-b-0" : "border-b border-border/80",
        "bg-background/95 text-foreground",
      )}
      style={{ ...titlebar.style, ...macCaptionStyle }}
    >
      <div
        data-slot="workspace-project-lane"
        className="@container/project-lane flex min-w-0 flex-[1_1_12rem] items-end gap-2"
      >
        <div
          ref={tabLaneRef}
          data-slot="workspace-project-track"
          className="no-drag flex min-w-0 items-end gap-2.5 overflow-x-auto px-2.5 scroll-px-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((entry) => {
            if (entry.kind === "project") {
              const { project } = entry;
              const active = project.id === props.activeProjectId && !props.activePendingTabId;
              const activityIndicator = active
                ? null
                : resolveTabActivityIndicator(
                    threadsForProject(props.threads, project.environmentId, project.id),
                  );
              return (
                <div
                  key={project.id}
                  data-slot="workspace-project-tab"
                  style={interfaceStudyAccent(project.id)}
                  data-active={active ? "true" : undefined}
                  className={cn(
                    "group relative inline-flex items-center gap-2 rounded-t-xl border px-3.5 py-2 text-xs font-semibold transition-colors duration-150 cursor-pointer select-none",
                    active
                      ? cn(
                          "relative -mb-px border-border bg-card text-card-foreground",
                          props.hasToolbar ? "border-b-0 shadow-none" : "border-b-card shadow-sm",
                        )
                      : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                  )}
                  onClick={() => props.onActivateProject(project.id)}
                >
                  {active && <TabBottomFillets />}
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-current={active ? "page" : undefined}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 truncate"
                        >
                          <WorkspaceProjectFavicon
                            project={project}
                            className="size-3.5"
                            frameClassName="flex size-4 shrink-0 items-center justify-center rounded overflow-hidden"
                          />
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-left leading-normal pb-0.5 tracking-tight",
                              active
                                ? "font-semibold text-card-foreground"
                                : "font-medium text-muted-foreground group-hover:text-foreground",
                            )}
                          >
                            {project.name}
                          </span>
                        </button>
                      }
                    />
                    <TooltipPopup side="bottom">
                      <div className="space-y-0.5 max-w-xs">
                        <p className="font-semibold text-xs">{project.name}</p>
                        <p className="font-mono text-[10px] text-muted-foreground break-all">
                          {project.cwd}
                        </p>
                      </div>
                    </TooltipPopup>
                  </Tooltip>
                  {activityIndicator && (
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full transition",
                        activityIndicator.dotClass,
                        activityIndicator.pulse && "animate-pulse",
                      )}
                      title={activityIndicator.label}
                      aria-label={activityIndicator.label}
                    />
                  )}
                  <button
                    type="button"
                    aria-label={`${t("Close")} ${project.name}`}
                    className={cn(
                      "no-drag shrink-0 rounded-md p-1 transition duration-150 cursor-pointer",
                      active
                        ? "text-muted-foreground hover:bg-muted hover:text-foreground"
                        : "text-muted-foreground/60 opacity-60 group-hover:opacity-100 hover:bg-muted/80 hover:text-foreground",
                    )}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onCloseProject(project.id);
                    }}
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              );
            }

            // Pending tab chip
            const { pendingId } = entry;
            const active = props.activePendingTabId === pendingId;
            return (
              <div
                key={pendingId}
                data-slot="workspace-project-tab"
                data-active={active ? "true" : undefined}
                className={cn(
                  "group relative inline-flex items-center gap-2 rounded-t-xl border px-3.5 py-2 text-xs font-semibold transition-colors duration-150 cursor-pointer select-none",
                  active
                    ? cn(
                        "relative -mb-px border-border bg-card text-card-foreground",
                        props.hasToolbar
                          ? "border-b-0 shadow-none"
                          : "border-b-card shadow-sm ring-1 ring-border/50",
                      )
                    : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
                onClick={() => props.onActivatePendingTab(pendingId)}
              >
                {active && <TabBottomFillets />}
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "min-w-0 flex-1 truncate text-left leading-normal pb-0.5 tracking-tight",
                    active
                      ? "font-semibold text-card-foreground"
                      : "font-medium text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  {t("New Tab")}
                </button>
                <button
                  type="button"
                  aria-label={t("Close tab")}
                  className={cn(
                    "no-drag shrink-0 rounded-md p-1 transition duration-150 cursor-pointer",
                    active
                      ? "text-muted-foreground hover:bg-muted hover:text-foreground"
                      : "text-muted-foreground/60 opacity-60 group-hover:opacity-100 hover:bg-muted/80 hover:text-foreground",
                  )}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onClosePendingTab(pendingId);
                  }}
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          className="no-drag mb-1 shrink-0 rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted/80 hover:text-foreground cursor-pointer"
          aria-label={t("New tab")}
          data-tour-new-tab
          onClick={props.onNewTab}
        >
          <PlusIcon className="size-4" />
        </button>
      </div>

      <div className="no-drag mb-1 ms-auto empty:hidden">
        <CustomerProfileSwitcher />
      </div>
      {props.showSettings ? (
        <div
          data-slot="workspace-tab-actions"
          className="no-drag mb-1 ms-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1"
        >
          <div
            id="project-toolbar-extra-controls"
            className="flex min-w-0 max-w-full items-center empty:hidden"
          />
          <TeammateDock environmentId={props.environmentId} />
          <AgentPhysicalInputIndicator />
          <TitlebarNotificationBell
            {...(props.onOpenSettings ? { onOpenSettings: props.onOpenSettings } : {})}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-slot="workspace-settings-trigger"
            aria-label={t("Settings")}
            className="shrink-0 rounded-full text-muted-foreground hover:text-foreground text-xs h-7 px-2.5"
            onClick={props.onOpenSettings}
          >
            <SettingsIcon className="size-3.5" />
            <span className="@max-[32rem]/workspace-tabs:sr-only">{t("Settings")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ProjectToolBar(props: {
  environmentId?: string | undefined;
  activeToolId: string;
  availableTools: ReadonlyArray<{
    id: string;
    kind: ProjectToolKind;
    label: string;
    icon?: React.ReactNode;
    temporary?: boolean;
    closable?: boolean;
    browserActivity?: string | undefined;
  }>;
  onCloseTool?: (id: string) => void;
  onKeepTool?: (id: string) => void;
  attachmentFor?: ((id: string) => File | null) | undefined;
  threads?: ReadonlyArray<Thread>;
  activeProjectId?: ProjectId | null;
  onSelectTool: (toolId: string) => void;
  onOpenSettings: () => void;
}) {
  const t = useT();
  const { toolbarStyle } = useSettings();
  const design = resolveToolbarStyle(toolbarStyle ?? "solid");
  const activeIndex = props.availableTools.findIndex((t) => t.id === props.activeToolId);
  const { trackRef, indicatorRef } = useWorkspaceToolIndicator<HTMLDivElement>(
    props.availableTools,
    props.activeToolId,
    design,
  );

  const focusAdjacentTool = (direction: -1 | 1) => {
    const tabs = trackRef.current?.querySelectorAll<HTMLButtonElement>(".nav-tab");
    if (!tabs?.length) return;
    const focusedIndex = [...tabs].findIndex((tab) => tab === document.activeElement);
    const currentIndex = focusedIndex >= 0 ? focusedIndex : Math.max(activeIndex, 0);
    const nextIndex = (currentIndex + direction + tabs.length) % tabs.length;
    tabs[nextIndex]?.focus();
  };

  return (
    <div
      data-slot="workspace-toolbar-shell"
      className="@container/workspace-tools flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border/70 bg-card px-3 py-2"
    >
      <div className="flex min-w-0 flex-[1_1_8rem]">
        <div
          data-slot="workspace-toolbar"
          style={interfaceStudyAccent(
            props.availableTools.find((tool) => tool.id === props.activeToolId)?.kind ?? "code",
          )}
          ref={trackRef}
          role="tablist"
          aria-label={t("Project tools")}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            focusAdjacentTool(event.key === "ArrowLeft" ? -1 : 1);
          }}
          className={cn(
            "nav-track",
            `design-${design}`,
            "min-w-0 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
        >
          <div ref={indicatorRef} className="active-pill" aria-hidden="true">
            <div key={props.activeToolId} className="toolbar-pill-effect" data-animate="" />
          </div>
          {props.availableTools.map((tool) => {
            const active = tool.id === props.activeToolId;
            const isAgentsTool = tool.kind === "agents";
            const activeProjectThreads =
              isAgentsTool && !active && props.activeProjectId
                ? threadsForProject(props.threads, props.environmentId, props.activeProjectId)
                : [];
            const toolActivityIndicator =
              isAgentsTool && !active ? resolveTabActivityIndicator(activeProjectThreads) : null;
            return (
              <div
                key={tool.id}
                className="inline-flex shrink-0 items-center"
                data-slot="workspace-tool-tab"
              >
                <button
                  type="button"
                  role="tab"
                  data-tool-kind={tool.kind}
                  data-workspace-tool-id={tool.id}
                  draggable={!isAgentsTool && Boolean(props.attachmentFor)}
                  onDragStart={
                    props.attachmentFor && !isAgentsTool
                      ? (event) => writeSurfaceDrag(event, props.attachmentFor?.(tool.id) ?? null)
                      : undefined
                  }
                  data-slot={`workspace-tool-${tool.kind}`}
                  style={interfaceStudyAccent(tool.kind)}
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => props.onSelectTool(tool.id)}
                  className={cn("nav-tab", active && "active")}
                >
                  <span
                    className={cn(
                      "nav-tab-icon inline-flex items-center justify-center shrink-0 transition-colors",
                      active ? "text-foreground font-semibold" : "text-muted-foreground",
                    )}
                  >
                    {isAgentsTool ? (
                      <AssistantBubbleIcon className="size-4" />
                    ) : (
                      (tool.icon ?? toolIcon(tool.kind))
                    )}
                  </span>
                  <span className="max-w-48 truncate" title={t(tool.label)}>
                    {t(tool.label)}
                  </span>
                  {toolActivityIndicator && (
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full ml-1",
                        toolActivityIndicator.dotClass,
                        toolActivityIndicator.pulse && "animate-pulse",
                      )}
                      title={toolActivityIndicator.label}
                      aria-label={toolActivityIndicator.label}
                    />
                  )}
                  {tool.browserActivity && <BrowserToolActivity label={tool.browserActivity} />}
                </button>
                <WorkspaceToolActions
                  tool={tool}
                  onClose={props.onCloseTool}
                  onKeep={props.onKeepTool}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="ms-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
        <div
          id="project-toolbar-extra-controls"
          className="flex min-w-0 max-w-full items-center empty:hidden"
        />
        <TeammateDock environmentId={props.environmentId} />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-slot="workspace-settings-trigger"
          aria-label={t("Settings")}
          className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
          onClick={props.onOpenSettings}
        >
          <SettingsIcon className="size-4" />
          <span className="@max-[36rem]/workspace-tools:sr-only">{t("Settings")}</span>
        </Button>
      </div>
    </div>
  );
}

/** Hides the native editor or browser window being left, ahead of the React switch. */
function hideNativeSurfacesFor(leaving: string | undefined, next: string): void {
  const bridge = window.desktopBridge;
  if (!bridge || leaving === next) return;
  if (leaving === "code" && next !== "code") {
    void bridge.hideCodeSession().catch(() => undefined);
  }
  const isBrowserKind = (kind: string | undefined) => kind === "browser" || kind === "custom_embed";
  if (isBrowserKind(leaving) && !isBrowserKind(next)) {
    void bridge.hideBrowserSession().catch(() => undefined);
  }
}

/** Tools whose surface stays mounted once visited. Native-window tools render fresh. */
const KEPT_ALIVE_TOOL_KINDS: ReadonlySet<string> = new Set(["agents", "git"]);
const MAX_KEPT_TOOL_SURFACES = 6;

function isKeptAliveToolKind(kind: string): boolean {
  return KEPT_ALIVE_TOOL_KINDS.has(kind);
}

function keptToolKey(projectId: string, toolId: string): string {
  return `${projectId}\u0000${toolId}`;
}

function splitKeptToolKey(key: string): [string, string] {
  const index = key.indexOf("\u0000");
  return [key.slice(0, index), key.slice(index + 1)];
}

/** Keep the newly selected tool legible while it settles into place. */
const TOOL_SWITCH_ENTRANCE: ReadonlyArray<ScreenPart> = [
  {
    // Moving the chat would also re-render its backdrop filters.
    selector: '[data-tool-surface][data-active="true"] .agents-tab',
    from: { opacity: 0.75, x: -3 },
    at: 0,
    duration: 0.24,
  },
  {
    selector: '[data-tool-surface][data-active="true"]:not(:has(.agents-tab))',
    from: { opacity: 0.75, y: 3 },
    at: 0,
    duration: 0.24,
  },
];

/** Maps provider instanceId → brand color */
const PROVIDER_COLOR_MAP: Record<string, string> = {
  opencode: "#38bdf8",
  claudeAgent: "#f97316",
  claude: "#f97316",
  codex: "#10b981",
  openai: "#10b981",
  cursor: "#8b5cf6",
  grok: "#ec4899",
};

function ProviderIcon({
  instanceId,
  provider,
  className,
}: {
  instanceId: string;
  provider?: string | undefined;
  className?: string;
}) {
  const config = useServerConfig();
  const driver = config?.providers.find((entry) => entry.instanceId === instanceId)?.driver;
  const IconComp = resolveProviderIcon(instanceId, driver ?? provider);

  // Monotone icon style matching prototype design system
  return <IconComp className={className} />;
}

/** Derive what attention badge (if any) to show on a thread's icon in the sidebar rail. */
function deriveThreadAttention(thread: Thread): {
  tone: "amber" | "red" | "pulse";
  spin: boolean;
} | null {
  const state = thread.latestTurn?.state;
  const sessionStatus = thread.session?.status;

  if (thread.sidebarWork?.needsAttention) {
    return { tone: state === "error" || sessionStatus === "error" ? "red" : "amber", spin: false };
  }
  if (thread.sidebarWork?.running ?? (state === "running" || sessionStatus === "running")) {
    return { tone: "pulse", spin: true };
  }
  if (state === "error" || sessionStatus === "error") {
    return { tone: "red", spin: false };
  }
  if (state === "interrupted") {
    return { tone: "amber", spin: false };
  }
  // Completed threads do NOT show a permanent green dot
  return null;
}

function parseShortcutSegments(label: string): string[] {
  if (label.includes("+")) {
    return label.split("+").filter(Boolean);
  }
  return Array.from(label);
}

function AgentsSidebarDisclosure(props: {
  icon: typeof FolderIcon;
  label: string;
  count?: number | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      aria-expanded={props.open}
      onClick={props.onToggle}
      className="mt-2 flex min-h-8 w-full items-center gap-1.5 rounded-control px-2 text-left text-xs font-medium text-muted-foreground hover:bg-accent/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {props.open ? (
        <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
      ) : (
        <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
      )}
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="flex-1 truncate">{props.label}</span>
      {props.count !== undefined && <span className="tabular-nums">{props.count}</span>}
    </button>
  );
}

const threadWakeTimeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const threadLastWorkedFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

// Base UI mounts popup children on demand. Keep inspector formatting and menu construction
// (especially the locale-dependent snooze presets) out of every closed row's render.
function ThreadPopupContent({ children }: { children: () => ReactNode }) {
  return children();
}

// Event handlers read the latest committed actions. Only display inputs invalidate sibling rows.
interface AgentsRowActions {
  selectRows: (id: ThreadId, range: boolean) => void;
  beginGroup: (ids: ThreadId[], name?: string) => void;
  selectThread: (id: ThreadId) => void;
  toggleParentCollapsed: (id: string) => void;
  startRename: (thread: Thread) => void;
  commitRename: (thread: Thread, title: string, original: string) => Promise<void>;
  cancelRename: () => void;
  setRenamingTitle: (title: string) => void;
  setDraggedPinnedThreadId: (id: ThreadId | null) => void;
  draggedPinnedThreadId: ThreadId | null;
  dropPinnedThread: (id: ThreadId) => Promise<void>;
  setDraggedActiveThread: (payload: AgentThreadDragPayload | null) => void;
  canDropActiveThread: (target: Thread) => boolean;
  dropActiveThread: (
    target: Thread,
    placement: "before" | "after",
    event: React.DragEvent,
  ) => Promise<void>;
  setOpenThreadMenuId: (id: ThreadId | null) => void;
  dispatchLifecycle: (
    thread: Thread,
    action: "pin" | "settle" | "snooze",
    until?: string,
  ) => Promise<void>;
  movePinnedThread: (thread: Thread, direction: "up" | "down") => Promise<void>;
  moveActiveThread: (thread: Thread, direction: "up" | "down") => Promise<void>;
  toggleAutoSettle: (thread: Thread) => Promise<void>;
  copyConversationLink: (value: string, context: void) => void;
  setShareThreadId: (id: ThreadId) => void;
  resetPromotion: () => void;
  setThreadToPromote: (thread: Thread) => void;
  setThreadPendingDelete: (thread: Thread) => void;
  onOpenThreadToSide: ((id: ThreadId) => void) | undefined;
  onArchiveThread: (thread: Thread) => void | Promise<void>;
  onUnarchiveThread: (thread: Thread) => void | Promise<void>;
}

const AgentsThreadRow = memo(function AgentsThreadRow({
  cachedBranch,
  selected,
  groupName,
  thread,
  section,
  first,
  depth,
  lastChild,
  active,
  projectFolderLayout,
  inProjectFolder,
  multiline,
  rowIndent,
  helperLabel,
  waitingHelpers,
  deviceSharingAvailable,
  scratchRoot,
  remoteMachineLabel,
  collapsed,
  snoozePresets,
  renamingInputRef,
  renamingCommittedRef,
  canBlurCommitRef,
  actions,
  project,
  childCount,
  childrenCollapsed,
  snoozedCount,
  familyBar,
  railLit,
  elbowLit,
  folderAgent,
  folderPr,
  folderBranch,
  isRenaming,
  renamingTitle,
  menuOpen,
  threadIsSnoozed,
  activeReorderEnabled,
  canMoveActiveUp,
  canMoveActiveDown,
}: {
  thread: Thread;
  project: Project;
  section: string;
  cachedBranch: string | null | undefined;
  selected: boolean;
  groupName: string | undefined;
  first: boolean;
  depth: number;
  lastChild: boolean;
  active: boolean;
  projectFolderLayout: boolean;
  inProjectFolder: boolean;
  multiline: boolean;
  rowIndent: number;
  helperLabel: string | null;
  waitingHelpers: number;
  deviceSharingAvailable: boolean;
  scratchRoot: string | null | undefined;
  remoteMachineLabel: string | null;
  collapsed: boolean;
  snoozePresets: Parameters<typeof resolveSnoozePresets>[1];
  renamingInputRef: React.RefObject<HTMLInputElement | null>;
  renamingCommittedRef: React.RefObject<boolean>;
  canBlurCommitRef: React.RefObject<boolean>;
  actions: React.RefObject<AgentsRowActions>;
  childCount: number;
  childrenCollapsed: boolean;
  snoozedCount: number;
  familyBar: boolean;
  railLit: boolean;
  elbowLit: boolean;
  folderAgent: string | undefined;
  folderPr: string | null | undefined;
  folderBranch: string | null | undefined;
  isRenaming: boolean;
  renamingTitle: string;
  menuOpen: boolean;
  threadIsSnoozed: boolean;
  activeReorderEnabled: boolean;
  canMoveActiveUp: boolean;
  canMoveActiveDown: boolean;
}) {
  const t = useT();
  const [activeDropPlacement, setActiveDropPlacement] = useState<"before" | "after" | null>(null);
  const prefetch = useThreadIntentPrefetch(
    thread.environmentId ?? project.environmentId,
    thread.id,
    active,
  );
  const isArchived = thread.archivedAt !== null;
  const lifecycleEntry = thread;

  const threadIsSettled = isSettled(thread, thread.updatedAt ?? thread.createdAt);
  const attention = deriveThreadAttention(thread);
  const indefinite = lifecycleEntry.snoozedUntil === INDEFINITE_SNOOZE_UNTIL;
  const wakeLabel =
    lifecycleEntry.snoozedUntil == null || indefinite
      ? null
      : threadWakeTimeFormat.format(new Date(lifecycleEntry.snoozedUntil));
  // Nested threads follow the lead's position but keep their own state and actions.
  const accessibleState = isArchived
    ? "archived"
    : threadIsSnoozed
      ? indefinite
        ? "snoozed indefinitely"
        : `snoozed until ${wakeLabel ?? "later"}`
      : threadIsSettled
        ? "settled"
        : attention?.spin
          ? "working"
          : attention
            ? "needs attention"
            : lifecycleEntry.pinnedAt
              ? "pinned"
              : "active";
  const accessibleRowLabel = [
    thread.title,
    accessibleState,
    project.name,
    remoteMachineLabel,
    folderBranch,
    folderPr,
    folderAgent,
    inProjectFolder && helperLabel,
  ]
    .filter(Boolean)
    .join(", ");
  const threadInspector = (
    <ThreadPopupContent>
      {() => {
        const lastWorkedDate = new Date(thread.updatedAt ?? thread.createdAt);
        const lastWorkedLabel = Number.isNaN(lastWorkedDate.getTime())
          ? "Unknown"
          : threadLastWorkedFormat.format(lastWorkedDate);
        return (
          <div className="space-y-2 text-xs">
            <div className="flex items-start justify-between gap-3 border-b border-border/50 pb-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-foreground shadow-sm">
                  <ProviderIcon
                    instanceId={thread.modelSelection.instanceId}
                    provider={thread.session?.provider}
                    className="size-4"
                  />
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold leading-5 text-foreground">
                    {overmindDisplayTitle(thread.title)}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground/70">
                    {thread.modelSelection.instanceId} · {thread.modelSelection.model}
                  </span>
                </span>
              </div>
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium capitalize text-muted-foreground">
                {accessibleState}
              </span>
            </div>
            <WorkspaceThreadCheckout
              cwd={thread.worktreePath ?? project.cwd}
              environmentId={thread.environmentId ?? project.environmentId}
              worktree={thread.worktreePath !== null}
              taskBranch={thread.branch}
              cachedBranch={thread.worktreePath ? thread.branch : cachedBranch}
            />
            <p className="flex items-center gap-2 text-muted-foreground">
              <FolderSearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{project.name}</span>
            </p>
            <p className="flex items-center gap-2 text-muted-foreground">
              <HistoryIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">Last worked {lastWorkedLabel}</span>
            </p>
            {thread.branch && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">Thread branch: {thread.branch}</span>
              </p>
            )}
            <p className="flex items-center gap-2 text-muted-foreground">
              <MonitorIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{thread.worktreePath ?? project.cwd}</span>
            </p>
            <p className="truncate text-muted-foreground/70">
              {remoteMachineLabel ?? t("Local workspace")} · {thread.runtimeMode}
            </p>
            {threadIsSnoozed && wakeLabel && (
              <div className="flex items-center gap-2 rounded-[calc(var(--radius-surface)-12px)] border border-blue-500/25 bg-blue-500/10 px-3.5 py-2 text-xs text-blue-700 dark:text-blue-300">
                <Clock3Icon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>Wakes automatically at {wakeLabel}</span>
              </div>
            )}
          </div>
        );
      }}
    </ThreadPopupContent>
  );

  return (
    <Fragment key={`${section}:${thread.id}`}>
      {!collapsed && first && section === "pinned" && (
        <div className="flex items-center gap-2 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/55">
          <PinIcon aria-hidden="true" className="size-3" />
          Pinned
        </div>
      )}
      {!collapsed && !projectFolderLayout && first && section === "snoozed" && (
        <div className="mt-2 flex w-full items-center gap-2 border-t border-border/40 px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/55">
          <Clock3Icon aria-hidden="true" className="size-3.5" />
          <span>Snoozed</span>
          <span className="text-muted-foreground/45">{snoozedCount}</span>
        </div>
      )}
      <div
        draggable={true}
        onDragStart={(event) => {
          const envId =
            thread.environmentId ??
            project.environmentId ??
            (getPrimaryEnvironmentId()
              ? EnvironmentId.makeUnsafe(getPrimaryEnvironmentId()!)
              : EnvironmentId.makeUnsafe("primary"));
          const payload: AgentThreadDragPayload = {
            type: "tabs:agent-thread",
            environmentId: envId,
            projectId: thread.projectId,
            threadId: thread.id,
          };
          if (section === "pinned") {
            actions.current.setDraggedPinnedThreadId(thread.id);
            event.dataTransfer.setData(PINNED_THREAD_DRAG_MIME, thread.id);
          } else if (section === "active" && depth === 0 && activeReorderEnabled) {
            actions.current.setDraggedActiveThread(payload);
            event.dataTransfer.setData(ACTIVE_THREAD_DRAG_MIME, thread.id);
          }
          event.dataTransfer.setData(AGENT_THREAD_DRAG_MIME, serializeAgentThreadDrag(payload));
          event.dataTransfer.effectAllowed = "copyMove";
          setActiveAgentDrag(payload);
        }}
        onDragEnd={() => {
          setActiveDropPlacement(null);
          actions.current.setDraggedPinnedThreadId(null);
          actions.current.setDraggedActiveThread(null);
          clearActiveAgentDrag();
        }}
        onDragOver={(event) => {
          if (section === "pinned" && actions.current.draggedPinnedThreadId !== null) {
            event.preventDefault();
            return;
          }
          if (
            section === "active" &&
            depth === 0 &&
            activeReorderEnabled &&
            actions.current.canDropActiveThread(thread)
          ) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const rect = event.currentTarget.getBoundingClientRect();
            const placement =
              event.clientY >= rect.top &&
              event.clientY <= rect.bottom &&
              event.clientY >= rect.top + rect.height / 2
                ? "after"
                : "before";
            setActiveDropPlacement((current) => (current === placement ? current : placement));
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setActiveDropPlacement(null);
          }
        }}
        onDrop={(event) => {
          if (section === "pinned" && actions.current.draggedPinnedThreadId !== null) {
            event.preventDefault();
            void actions.current.dropPinnedThread(thread.id);
            return;
          }
          if (
            section !== "active" ||
            depth !== 0 ||
            !activeReorderEnabled ||
            !actions.current.canDropActiveThread(thread)
          ) {
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          const placement =
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom &&
            event.clientY >= rect.top + rect.height / 2
              ? "after"
              : "before";
          setActiveDropPlacement(null);
          event.preventDefault();
          event.stopPropagation();
          void actions.current.dropActiveThread(thread, placement, event);
        }}
        data-sidebar-folder-row={
          inProjectFolder ? (multiline ? "multiline" : "compact") : undefined
        }
        style={rowIndent > 0 && !collapsed ? { marginLeft: `${rowIndent}px` } : undefined}
        className={cn(
          "group relative flex items-center rounded-lg transition duration-150",
          collapsed ? "justify-center" : "",
          selected ? "bg-accent text-foreground" : "bg-transparent hover:bg-accent/30",
          !collapsed && section === "settled" && "opacity-75",
          activeDropPlacement === "before" &&
            "before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:h-px before:bg-foreground/50",
          activeDropPlacement === "after" &&
            "after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-foreground/50",
        )}
      >
        {/* Single tall left line marks the open thread; the row itself stays unfilled. */}
        {depth > 0 && !collapsed && (
          <ThreadTreeGuide
            last={lastChild}
            railLit={railLit}
            branchLit={elbowLit}
            branchY={inProjectFolder ? (multiline ? 12 : 16) : THREAD_TREE_TITLE_CENTER_PX}
          />
        )}
        {/* An open nested thread keeps the bar on its family's top thread; its own row is marked by the lit guide. */}
        {!collapsed && ((active && depth === 0) || familyBar) && (
          <span
            className={cn(
              "absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full",
              active ? "bg-foreground" : "bg-foreground/55",
            )}
          />
        )}
        {collapsed ? (
          // ── Icon-rail: provider logo chip + tooltip matching prototype ──
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`${thread.title}, ${accessibleState}, ${project.name}`}
                  {...prefetch}
                  onClick={(event) => {
                    if (event.altKey || event.metaKey || event.ctrlKey) {
                      actions.current.onOpenThreadToSide?.(thread.id);
                      return;
                    }
                    actions.current.selectThread(thread.id);
                  }}
                  className={cn(
                    "relative flex size-9 items-center justify-center rounded-lg transition-colors",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground/60 hover:bg-accent/40 hover:text-foreground",
                  )}
                />
              }
            >
              {active && (
                <span className="absolute -left-1 top-1.5 bottom-1.5 w-0.5 rounded-full bg-foreground" />
              )}
              <span
                aria-hidden="true"
                className="flex size-7 items-center justify-center rounded-md border border-border/50 bg-muted/35 text-muted-foreground"
              >
                <ProviderIcon
                  instanceId={thread.modelSelection.instanceId}
                  provider={thread.session?.provider}
                  className="size-4"
                />
              </span>
              {/* ── Status dot badge (only for active attention like running/error/interrupted) ── */}
              {(() => {
                if (!attention) return null;
                return (
                  <span className="absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full bg-background border border-border/40">
                    {attention.spin ? (
                      <Spinner className="size-2.5 text-foreground" />
                    ) : (
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          attention.tone === "red"
                            ? "bg-red-400"
                            : attention.tone === "amber"
                              ? "bg-amber-400"
                              : "bg-primary",
                        )}
                      />
                    )}
                  </span>
                );
              })()}
            </TooltipTrigger>
            <TooltipPopup side="right" align="start" className="w-72 p-3">
              {threadInspector}
            </TooltipPopup>
          </Tooltip>
        ) : (
          // ── Full expanded row matching prototype ──
          <>
            {isRenaming ? (
              <div
                className={cn(
                  "min-w-0 flex-1 text-left",
                  section === "settled" ? "px-1.5 py-1" : "px-1.5 py-1.5",
                )}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="group/rename-capsule relative flex items-center w-full rounded-lg border border-primary/40 bg-zinc-900/90 shadow-sm ring-1 ring-primary/30 transition-all focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/40 pl-2 pr-1 py-0.5 gap-1.5">
                  {section === "pinned" && (
                    <PinIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground/55"
                    />
                  )}
                  {(section === "settled" || section === "snoozed") && (
                    <AssistantBubbleIcon className="size-3.5 shrink-0 text-muted-foreground/50" />
                  )}
                  <input
                    ref={renamingInputRef}
                    type="text"
                    value={renamingTitle}
                    onChange={(event) => actions.current.setRenamingTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        renamingCommittedRef.current = true;
                        void actions.current.commitRename(thread, renamingTitle, thread.title);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        renamingCommittedRef.current = true;
                        actions.current.cancelRename();
                      }
                    }}
                    onBlur={() => {
                      if (canBlurCommitRef.current && !renamingCommittedRef.current) {
                        void actions.current.commitRename(thread, renamingTitle, thread.title);
                      }
                    }}
                    onClick={(event) => event.stopPropagation()}
                    aria-label={t("Rename thread")}
                    className="h-6 w-full min-w-0 flex-1 bg-transparent border-none p-0 text-xs font-semibold text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-0"
                  />
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        renamingCommittedRef.current = true;
                        actions.current.cancelRename();
                      }}
                      aria-label={t("Cancel rename")}
                      title={t("Cancel (Esc)")}
                      className="flex size-5 items-center justify-center rounded-md text-muted-foreground/70 hover:bg-muted/80 hover:text-foreground transition active:scale-95 cursor-pointer"
                    >
                      <XIcon className="size-3 stroke-[2.5]" />
                    </button>
                    <button
                      type="button"
                      disabled={renamingTitle.trim().length === 0}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        renamingCommittedRef.current = true;
                        void actions.current.commitRename(thread, renamingTitle, thread.title);
                      }}
                      aria-label={t("Confirm rename")}
                      title={t("Save (Enter)")}
                      className={cn(
                        "flex size-5 items-center justify-center rounded-md transition active:scale-95 cursor-pointer",
                        renamingTitle.trim().length === 0
                          ? "opacity-30 cursor-not-allowed text-muted-foreground"
                          : "bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs",
                      )}
                    >
                      <CheckIcon className="size-3 stroke-[2.5]" />
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      {...prefetch}
                      aria-pressed={selected}
                      onClick={(event) => {
                        if (!isArchived && event.shiftKey && !event.altKey) {
                          actions.current.selectRows(thread.id, !event.metaKey && !event.ctrlKey);
                          return;
                        }
                        if (event.altKey || event.metaKey || event.ctrlKey) {
                          actions.current.onOpenThreadToSide?.(thread.id);
                          return;
                        }
                        actions.current.selectThread(thread.id);
                      }}
                      onDoubleClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        actions.current.startRename(thread);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "F2") {
                          event.preventDefault();
                          event.stopPropagation();
                          actions.current.startRename(thread);
                        }
                      }}
                      className={cn(
                        "min-w-0 flex-1 text-left",
                        inProjectFolder
                          ? "min-h-8 px-2.5 py-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                          : section === "settled"
                            ? "px-2.5 py-1.5"
                            : "px-2.5 py-2",
                      )}
                      aria-current={active ? "page" : undefined}
                      aria-label={accessibleRowLabel}
                    />
                  }
                >
                  <div className="flex items-center gap-2">
                    {section === "pinned" && (
                      <PinIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground/55"
                      />
                    )}
                    {(section === "settled" || section === "snoozed") && (
                      <AssistantBubbleIcon className="size-3.5 shrink-0 text-muted-foreground/50" />
                    )}
                    {/* Status dot or spinner for active attention */}
                    {(() => {
                      if (!attention) return null;
                      if (attention.spin) {
                        return <Spinner className="size-3 shrink-0 text-foreground" />;
                      }
                      return (
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            attention.tone === "red"
                              ? "bg-red-400"
                              : attention.tone === "amber"
                                ? "bg-amber-400"
                                : "bg-primary",
                          )}
                        />
                      );
                    })()}
                    <div
                      onDoubleClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        actions.current.startRename(thread);
                      }}
                      className={cn(
                        "truncate text-sm font-semibold tracking-tight transition-colors flex-1 pr-2 group-hover:pr-[170px] group-focus-within:pr-[170px]",
                        inProjectFolder ? "text-xs" : "text-sm",
                        active
                          ? "text-foreground font-semibold"
                          : isArchived
                            ? "text-muted-foreground/40"
                            : "text-muted-foreground/60 group-hover:text-foreground",
                      )}
                    >
                      {overmindDisplayTitle(thread.title)}
                    </div>
                    {inProjectFolder && helperLabel && (
                      <span
                        aria-hidden="true"
                        title={helperLabel}
                        className="shrink-0 text-muted-foreground transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                      >
                        <BotIcon className="size-3.5" />
                      </span>
                    )}
                    {childCount > 0 && (
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-muted-foreground/50 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0"
                      >
                        {childrenCollapsed ? (
                          <ChevronRightIcon className="size-3.5" />
                        ) : (
                          <ChevronDownIcon className="size-3.5" />
                        )}
                      </span>
                    )}
                    {section === "settled" && (
                      <span className="shrink-0 text-[11px] font-normal text-muted-foreground/45 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0">
                        <SettledThreadAge timestamp={thread.updatedAt ?? thread.createdAt} />
                      </span>
                    )}
                  </div>
                  {multiline && (
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 pr-2 text-[11px] leading-4 text-muted-foreground group-hover:pr-[170px] group-focus-within:pr-[170px]">
                      {folderBranch && (
                        <>
                          <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
                          <span className="truncate" title={folderBranch}>
                            {folderBranch}
                          </span>
                        </>
                      )}
                      {folderPr && <span className="shrink-0">{folderPr}</span>}
                      <span className="max-w-[45%] shrink-0 truncate" title={folderAgent}>
                        {folderAgent}
                      </span>
                    </div>
                  )}
                  {!inProjectFolder && section !== "settled" && (
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/55 pr-2 group-hover:pr-[170px] group-focus-within:pr-[170px] transition-all">
                      {section === "snoozed" ? (
                        <Clock3Icon className="size-3 shrink-0 text-muted-foreground/60" />
                      ) : thread.branch ? (
                        <GitBranchIcon className="size-3 shrink-0 text-muted-foreground/60 group-hover:text-foreground/75" />
                      ) : (
                        <AssistantBubbleIcon className="size-3 shrink-0 text-muted-foreground/60 group-hover:text-foreground/75" />
                      )}
                      <span className="truncate">
                        {section === "snoozed"
                          ? indefinite
                            ? t("Snoozed indefinitely")
                            : `Wakes at ${wakeLabel ?? "the scheduled time"}`
                          : (thread.branch ??
                            (attention?.spin
                              ? "Working"
                              : thread.error
                                ? "Needs attention"
                                : threadIsSnoozed
                                  ? "Snoozed"
                                  : lifecycleEntry.pinnedAt
                                    ? "Pinned"
                                    : "Active"))}
                      </span>
                      {helperLabel !== null && (
                        <span
                          className={cn("shrink-0", waitingHelpers > 0 && "text-foreground/80")}
                        >
                          · {helperLabel}
                        </span>
                      )}
                    </div>
                  )}
                </TooltipTrigger>
                <TooltipPopup side="right" align="start" className="w-72 p-3">
                  {threadInspector}
                </TooltipPopup>
              </Tooltip>
            )}
            <div
              className={cn(
                "absolute right-1.5 top-1/2 z-10 flex h-7 -translate-y-1/2 items-stretch overflow-hidden rounded-full border border-border/80 bg-card/95 shadow-md shadow-black/15 backdrop-blur-md transition duration-150 dark:border-zinc-700/80 dark:bg-zinc-800/95 dark:shadow-black/50",
                isRenaming
                  ? "hidden"
                  : menuOpen
                    ? "pointer-events-auto opacity-100"
                    : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
              )}
            >
              {childCount > 0 && (
                <button
                  type="button"
                  aria-expanded={!childrenCollapsed}
                  aria-label={
                    childrenCollapsed
                      ? `Show nested under ${thread.title}`
                      : `Hide nested under ${thread.title}`
                  }
                  title={childrenCollapsed ? "Show nested" : "Hide nested"}
                  onClick={() => actions.current.toggleParentCollapsed(thread.id)}
                  className="flex h-full w-7 items-center justify-center text-foreground/80 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
                >
                  {childrenCollapsed ? (
                    <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                  ) : (
                    <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                  )}
                </button>
              )}
              {!isArchived && (
                <>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={lifecycleEntry.pinnedAt ? t("Unpin thread") : t("Pin thread")}
                          aria-pressed={lifecycleEntry.pinnedAt !== null}
                          className={cn(
                            "flex h-full w-7 items-center justify-center text-foreground/80 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors",
                            lifecycleEntry.pinnedAt &&
                              "bg-primary/15 text-foreground hover:bg-primary/25 hover:text-foreground",
                          )}
                          onClick={() => void actions.current.dispatchLifecycle(thread, "pin")}
                        />
                      }
                    >
                      <PinIcon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipPopup side="top">
                      {lifecycleEntry.pinnedAt ? t("Unpin thread") : t("Pin thread")}
                    </TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={threadIsSettled ? t("Reopen thread") : t("Mark thread done")}
                          className="flex h-full items-center gap-1.5 px-2 text-[11px] font-semibold text-foreground/90 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
                          onClick={() => void actions.current.dispatchLifecycle(thread, "settle")}
                        />
                      }
                    >
                      <CircleCheckIcon className="size-3.5 shrink-0" />
                      <span>{threadIsSettled ? t("Reopen") : t("Mark done")}</span>
                    </TooltipTrigger>
                    <TooltipPopup side="top">
                      {threadIsSettled ? t("Reopen") : t("Mark as done")}
                    </TooltipPopup>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label={threadIsSnoozed ? t("Wake thread now") : t("Snooze thread")}
                          className="flex h-full w-7 items-center justify-center text-foreground/80 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
                          disabled={thread.sidebarWork?.pendingRequest?.approval}
                          onClick={() => void actions.current.dispatchLifecycle(thread, "snooze")}
                        />
                      }
                    >
                      <Clock3Icon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipPopup side="top">
                      {threadIsSnoozed ? t("Wake now") : t("Snooze for 1 hour")}
                    </TooltipPopup>
                  </Tooltip>
                  <div className="my-auto h-3.5 w-px bg-border/60 shrink-0" />
                </>
              )}
              <Menu
                open={menuOpen}
                onOpenChange={(open) =>
                  actions.current.setOpenThreadMenuId(open ? thread.id : null)
                }
              >
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Thread actions for {title}", {
                        title: thread.title,
                      })}
                      className="flex h-full w-7 items-center justify-center text-foreground/80 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors data-[popup-open]:bg-accent data-[popup-open]:text-foreground"
                    />
                  }
                >
                  <MoreHorizontalIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup
                  align="end"
                  side="bottom"
                  onPointerLeave={(event) => {
                    if (event.pointerType !== "mouse") return;
                    actions.current.setOpenThreadMenuId(null);
                    const focused = document.activeElement;
                    if (focused instanceof HTMLElement && event.currentTarget.contains(focused)) {
                      focused.blur();
                    }
                  }}
                  className="min-w-48 rounded-xl border border-white/20 bg-popover/75 p-1.5 shadow-[0_18px_50px_-18px_rgba(0,0,0,0.55)] ring-1 ring-black/5 backdrop-blur-2xl supports-[backdrop-filter]:bg-popover/65 dark:border-white/10 dark:ring-white/5"
                >
                  <ThreadPopupContent>
                    {() => (
                      <>
                        {!isArchived && (
                          <>
                            <MenuItem
                              onClick={() => actions.current.onOpenThreadToSide?.(thread.id)}
                            >
                              <Columns2Icon className="size-3.5" />
                              {t("Open to the side")}
                            </MenuItem>
                            <MenuItem
                              onClick={(event) => {
                                event.stopPropagation();
                                actions.current.setOpenThreadMenuId(null);
                                actions.current.startRename(thread);
                              }}
                            >
                              <PencilIcon className="size-3.5" />
                              {t("Rename thread")}
                            </MenuItem>
                            <MenuItem
                              onClick={() => void actions.current.dispatchLifecycle(thread, "pin")}
                            >
                              <PinIcon className="size-3.5" />
                              {lifecycleEntry.pinnedAt ? t("Unpin thread") : t("Pin thread")}
                            </MenuItem>
                            {lifecycleEntry.pinnedAt && (
                              <>
                                <MenuItem
                                  onClick={() =>
                                    void actions.current.movePinnedThread(thread, "up")
                                  }
                                >
                                  <ArrowUpIcon className="size-3.5" />
                                  {t("Move pinned thread up")}
                                </MenuItem>
                                <MenuItem
                                  onClick={() =>
                                    void actions.current.movePinnedThread(thread, "down")
                                  }
                                >
                                  <ArrowDownIcon className="size-3.5" />
                                  {t("Move pinned thread down")}
                                </MenuItem>
                              </>
                            )}
                            {section === "active" &&
                              depth === 0 &&
                              activeReorderEnabled &&
                              (canMoveActiveUp || canMoveActiveDown) && (
                                <>
                                  <MenuItem
                                    disabled={!canMoveActiveUp}
                                    onClick={() =>
                                      void actions.current.moveActiveThread(thread, "up")
                                    }
                                  >
                                    <ArrowUpIcon className="size-3.5" />
                                    {t("Move active thread up")}
                                  </MenuItem>
                                  <MenuItem
                                    disabled={!canMoveActiveDown}
                                    onClick={() =>
                                      void actions.current.moveActiveThread(thread, "down")
                                    }
                                  >
                                    <ArrowDownIcon className="size-3.5" />
                                    {t("Move active thread down")}
                                  </MenuItem>
                                </>
                              )}
                            {threadIsSettled ? (
                              <MenuItem
                                onClick={() =>
                                  void actions.current.dispatchLifecycle(thread, "settle")
                                }
                              >
                                <CircleCheckIcon className="size-3.5" />
                                {t("Reopen")}
                              </MenuItem>
                            ) : (
                              <MenuItem
                                onClick={() =>
                                  void actions.current.dispatchLifecycle(thread, "settle")
                                }
                              >
                                <CircleCheckIcon className="size-3.5" />
                                {t("Mark as done")}
                              </MenuItem>
                            )}
                            {depth === 0 && !projectFolderLayout && (
                              <MenuItem
                                onClick={() => actions.current.beginGroup([thread.id], groupName)}
                              >
                                <FolderIcon className="size-3.5" />
                                {groupName ? t("Move to group…") : t("Add to group…")}
                              </MenuItem>
                            )}
                            <MenuItem onClick={() => void actions.current.toggleAutoSettle(thread)}>
                              <Clock3Icon className="size-3.5" />
                              {thread.autoSettleDisabledAt
                                ? t("Use automatic settlement rules")
                                : t("Never auto-settle this thread")}
                            </MenuItem>
                            {threadIsSnoozed ? (
                              <MenuItem
                                onClick={() =>
                                  void actions.current.dispatchLifecycle(thread, "snooze")
                                }
                              >
                                <Clock3Icon className="size-3.5" />
                                {t("Wake now")}
                              </MenuItem>
                            ) : (
                              <MenuSub>
                                <MenuSubTrigger
                                  disabled={thread.sidebarWork?.pendingRequest?.approval}
                                >
                                  <Clock3Icon className="size-3.5" />
                                  {t("Snooze")}
                                </MenuSubTrigger>
                                <MenuSubPopup>
                                  {resolveSnoozePresets(new Date(), snoozePresets).map((preset) => (
                                    <MenuItem
                                      key={preset.id}
                                      onClick={() => {
                                        const until = selectedSnoozeTime(preset);
                                        if (until)
                                          void actions.current.dispatchLifecycle(
                                            thread,
                                            "snooze",
                                            until,
                                          );
                                        else
                                          toastManager.add({
                                            type: "error",
                                            title: t(
                                              "That snooze time has passed. Choose another time.",
                                            ),
                                          });
                                      }}
                                    >
                                      {preset.label} ({preset.whenLabel})
                                    </MenuItem>
                                  ))}
                                  <MenuItem
                                    onClick={() =>
                                      void actions.current.dispatchLifecycle(
                                        thread,
                                        "snooze",
                                        INDEFINITE_SNOOZE_UNTIL,
                                      )
                                    }
                                  >
                                    {t("Indefinitely")}
                                  </MenuItem>
                                </MenuSubPopup>
                              </MenuSub>
                            )}
                            <MenuSeparator />
                          </>
                        )}
                        {isArchived ? (
                          <>
                            <MenuItem
                              onClick={(event) => {
                                event.stopPropagation();
                                actions.current.setOpenThreadMenuId(null);
                                actions.current.startRename(thread);
                              }}
                            >
                              <PencilIcon className="size-3.5" />
                              {t("Rename thread")}
                            </MenuItem>
                            <MenuItem
                              onClick={() => void actions.current.onUnarchiveThread(thread)}
                            >
                              <ArchiveRestoreIcon className="size-3.5" />
                              {t("Unarchive thread")}
                            </MenuItem>
                          </>
                        ) : (
                          <MenuItem onClick={() => void actions.current.onArchiveThread(thread)}>
                            <ArchiveIcon className="size-3.5" />
                            {t("Archive thread")}
                          </MenuItem>
                        )}
                        {(thread.environmentId ?? project.environmentId) && (
                          <MenuItem
                            onClick={() => {
                              const environmentId = thread.environmentId ?? project.environmentId;
                              if (!environmentId) return;
                              actions.current.copyConversationLink(
                                composerThreadReference(environmentId, thread.id, thread.title),
                                undefined,
                              );
                            }}
                          >
                            <CopyIcon aria-hidden="true" className="size-3.5" />
                            {t("Copy conversation link")}
                          </MenuItem>
                        )}
                        {deviceSharingAvailable && isPrimaryEnvironment(thread.environmentId) && (
                          <MenuItem onClick={() => actions.current.setShareThreadId(thread.id)}>
                            <Share2Icon aria-hidden="true" className="size-3.5" />
                            {t("Share with device…")}
                          </MenuItem>
                        )}
                        {threadCanStartHandoff(thread.handoff) &&
                          !linkOriginIsFenced(thread.linkOrigin) && (
                            <MenuItem
                              onClick={() =>
                                openThreadHandoffDialog({
                                  threadId: thread.id,
                                  ...(thread.environmentId === undefined
                                    ? {}
                                    : { sourceEnvironmentId: thread.environmentId }),
                                })
                              }
                            >
                              <ArrowRightIcon aria-hidden="true" className="size-3.5" />
                              {t("Continue on another machine…")}
                            </MenuItem>
                          )}
                        {scratchRoot &&
                          project.cwd === scratchRoot &&
                          thread.worktreePath &&
                          thread.worktreePath !== scratchRoot && (
                            <MenuItem
                              onClick={() => {
                                actions.current.resetPromotion();
                                actions.current.setThreadToPromote(thread);
                              }}
                            >
                              <FolderIcon aria-hidden="true" className="size-3.5" />
                              {t("Create Project from Thread…")}
                            </MenuItem>
                          )}
                        <MenuItem
                          variant="destructive"
                          onClick={() => actions.current.setThreadPendingDelete(thread)}
                        >
                          <Trash2Icon className="size-3.5" />
                          {t("Delete thread")}
                        </MenuItem>
                      </>
                    )}
                  </ThreadPopupContent>
                </MenuPopup>
              </Menu>
            </div>
          </>
        )}
      </div>
    </Fragment>
  );
});

export function AgentsThreadList(props: {
  active: boolean;
  project: Project;
  threads: ReadonlyArray<Thread>;
  activeThreadId: ThreadId | null;
  onSelectThread: (threadId: ThreadId, find?: ReturnType<typeof threadFindNavigationState>) => void;
  onOpenThreadToSide?: (threadId: ThreadId) => void;
  onCreateThread: () => void;
  onDeleteThread: (thread: Thread, checkoutId?: string) => Promise<void>;
  onArchiveThread: (thread: Thread) => void | Promise<void>;
  onUnarchiveThread: (thread: Thread) => void | Promise<void>;
  children: ReactNode;
}) {
  const keybindings = useKeybindings();
  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    shortcutLabelForCommand(keybindings, "chat.newLocal");
  const [threadPendingDelete, setThreadPendingDelete] = useState<Thread | null>(null);
  const [selectedCheckoutId, setSelectedCheckoutId] = useState<string>();
  const deleteWorktreePathId = useId();
  const deleteEnvironmentId = threadPendingDelete
    ? (threadPendingDelete.environmentId ?? props.project.environmentId)
    : undefined;
  const deleteWorktreePath = threadPendingDelete?.worktreePath;
  const deleteWorktreeThreads = useQuery({
    queryKey: [
      "agents",
      "delete-worktree-threads",
      deleteEnvironmentId,
      threadPendingDelete?.id,
      deleteWorktreePath,
    ],
    queryFn:
      deleteEnvironmentId && deleteWorktreePath
        ? async () => {
            const api = await environmentApi(deleteEnvironmentId);
            return api.orchestration.getWorktreeThreadIds({ worktreePath: deleteWorktreePath });
          }
        : skipToken,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const deleteWorktreeThreadIds = deleteWorktreeThreads.data?.threadIds;
  const eligibleThreadId =
    deleteWorktreeThreads.isSuccess &&
    deleteWorktreeThreadIds?.length === 1 &&
    deleteWorktreeThreadIds[0] === threadPendingDelete?.id
      ? threadPendingDelete?.id
      : undefined;
  const deleteWorktreeEligibility = useQuery({
    queryKey: [
      "agents",
      "delete-worktree-eligibility",
      deleteEnvironmentId,
      eligibleThreadId,
      deleteWorktreePath,
    ],
    queryFn:
      deleteEnvironmentId && eligibleThreadId && deleteWorktreePath
        ? async () => {
            const api = await environmentApi(deleteEnvironmentId);
            return (
              (await api.maintenance?.cleanupThreadWorktree?.({
                threadId: eligibleThreadId,
                worktreePath: deleteWorktreePath,
              })) ?? null
            );
          }
        : skipToken,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const checkoutId =
    !deleteWorktreeThreads.isFetching &&
    !deleteWorktreeEligibility.isFetching &&
    deleteWorktreeEligibility.isSuccess &&
    deleteWorktreeEligibility.data?.status === "ready"
      ? deleteWorktreeEligibility.data.checkoutId
      : undefined;
  const removeCheckout = checkoutId !== undefined && selectedCheckoutId === checkoutId;
  const closeDeleteDialog = () => {
    setThreadPendingDelete(null);
    setSelectedCheckoutId(undefined);
  };
  const [shareThreadId, setShareThreadId] = useState<Thread["id"] | null>(null);
  const [threadToPromote, setThreadToPromote] = useState<Thread | null>(null);
  const t = useT();
  const newThreadTooltip = newThreadShortcutLabel
    ? t("New thread ({shortcut})", { shortcut: newThreadShortcutLabel })
    : t("New thread");
  const { copyToClipboard: copyConversationLink } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: t("Conversation link copied") }),
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: t("Failed to copy conversation link"),
        description: error.message,
      }),
  });
  let deleteWorktreeStatus = t("Could not verify which threads are linked to this worktree.");
  if (deleteWorktreeThreads.isFetching) {
    deleteWorktreeStatus = t("Checking linked threads…");
  } else if (eligibleThreadId) {
    if (checkoutId) {
      deleteWorktreeStatus = t("This is the only thread linked to this worktree.");
    } else if (deleteWorktreeEligibility.isFetching) {
      deleteWorktreeStatus = t("Checking whether the worktree can be removed…");
    } else {
      deleteWorktreeStatus =
        deleteWorktreeEligibility.data?.status === "kept"
          ? deleteWorktreeEligibility.data.detail
          : t("Worktree removal is unavailable on this connection.");
    }
  } else if (threadPendingDelete && deleteWorktreeThreadIds?.includes(threadPendingDelete.id)) {
    deleteWorktreeStatus = t("This worktree is linked to multiple threads.");
  }
  const serverConfig = useServerConfig();
  const projectEnvironmentId = props.project.environmentId ?? getPrimaryEnvironmentId();
  const projectIsLocal = isPrimaryEnvironment(props.project.environmentId);
  const remoteConfig = useQuery({
    ...serverConfigQueryOptions(props.project.environmentId),
    enabled: !projectIsLocal,
  });
  const projectConfig = projectIsLocal ? serverConfig : remoteConfig.data;
  const localPresets = useSettings((settings) => settings.snoozePresets);
  const snoozePresets = projectIsLocal ? localPresets : projectConfig?.settings?.snoozePresets;
  const remoteMachineLabel = projectIsLocal
    ? null
    : projectConfig?.environment.label.trim() || props.project.environmentId || t("Remote machine");
  const scratchRoot =
    projectConfig?.canCreateProjectFromThread === true ? projectConfig.scratchWorkspaceRoot : null;
  const promoteThread = useMutation({
    mutationFn: async (thread: Thread) => {
      const api = await environmentApi(thread.environmentId ?? props.project.environmentId);
      return api.projects.createFromThread({ threadId: thread.id });
    },
    onSuccess: () => {
      setThreadToPromote(null);
      toastManager.add({ type: "success", title: "Project created" });
    },
  });
  const deviceSharingAvailable =
    serverConfig?.environment.capabilities.peerLinks === true && projectIsLocal;
  const threadToShare =
    deviceSharingAvailable && shareThreadId
      ? props.threads.find(
          (thread) => thread.id === shareThreadId && isPrimaryEnvironment(thread.environmentId),
        )
      : undefined;
  const boringSidebarEnabled = useSettings((settings) => settings.boringSidebarEnabled);
  const workingShelfEnabled = useSettings((settings) => settings.sidebarWorkingShelfEnabled);
  const [workingProject, setWorkingProject] = useState<string | null>(null);
  const multilineFolderRows = useSettings((settings) => settings.boringSidebarMultilineRows);
  const [collapsedFolders, setCollapsedFolders] = useLocalStorage(
    "tabs:collapsed-agent-project-folders:v1",
    EMPTY_COLLAPSED_SIDEBAR_IDS,
    CollapsedSidebarIds,
  );
  const projectKey = projectUiStateKey(props.project.environmentId, props.project.id);
  const folderCollapsed = collapsedFolders.includes(projectKey);
  const [groups, setGroups] = useLocalStorage(
    `tabs:thread-groups:v1:${projectKey}`,
    emptyGroups,
    GroupPreferences,
  );
  const [selection, setSelection] = useState<RowSelection | null>(null);
  const [groupEditor, setGroupEditor] = useState<{
    project: string;
    ids: ThreadId[];
    name: string;
  } | null>(null);
  const beginGroup = (ids: ThreadId[], name = "") =>
    setGroupEditor({ project: projectKey, ids, name });
  const [snoozedShelfOpen, setSnoozedShelfOpen] = useState(false);
  const [settledShelfOpen, setSettledShelfOpen] = useState(false);
  const lifecycleNow = useSnoozeWakeClock(props.threads);
  const [showSettledView, setShowSettledView] = useState(false);
  const [showSnoozedView, setShowSnoozedView] = useState(false);
  const [threadSearch, setThreadSearch] = useState("");
  // Keep existing local folds. Remote installations can reuse the same thread ids.
  const [collapsedParentIds, setCollapsedParentIds] = useLocalStorage(
    projectIsLocal
      ? "tabs:collapsed-thread-parents:v1"
      : `tabs:collapsed-thread-parents:v1:${projectKey}`,
    EMPTY_COLLAPSED_SIDEBAR_IDS,
    CollapsedSidebarIds,
  );
  const collapsedParents = useMemo(() => new Set(collapsedParentIds), [collapsedParentIds]);
  const toggleParentCollapsed = (id: string) =>
    setCollapsedParentIds((current) =>
      current.includes(id) ? current.filter((key) => key !== id) : [...current, id],
    );
  const olderHistory = useOlderSettledThreads(props.project.environmentId, props.project.id);
  const [selectedSearchThread, setSelectedSearchThread] = useState<ThreadId | null>(null);
  const searchListId = useId();
  const [openThreadMenuId, setOpenThreadMenuId] = useState<ThreadId | null>(null);
  const [draggedPinnedThreadId, setDraggedPinnedThreadId] = useState<ThreadId | null>(null);
  const draggedActiveThreadRef = useRef<AgentThreadDragPayload | null>(null);
  const setDraggedActiveThread = useCallback((payload: AgentThreadDragPayload | null) => {
    draggedActiveThreadRef.current = payload;
  }, []);
  const [renamingThread, setRenamingThread] = useState<Pick<Thread, "id" | "environmentId"> | null>(
    null,
  );
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingInputRef = useRef<HTMLInputElement | null>(null);
  const renamingCommittedRef = useRef(false);
  const canBlurCommitRef = useRef(false);

  useLayoutEffect(() => {
    const input = renamingInputRef.current;
    if (!renamingThread || !input) {
      canBlurCommitRef.current = false;
      return;
    }
    input.focus({ preventScroll: true });
    input.select();
    canBlurCommitRef.current = true;
  }, [renamingThread]);

  const startRename = useCallback((thread: Thread) => {
    canBlurCommitRef.current = false;
    renamingCommittedRef.current = false;
    setRenamingThread({ id: thread.id, environmentId: thread.environmentId });
    setRenamingTitle(thread.title);
  }, []);

  const cancelRename = useCallback(() => {
    canBlurCommitRef.current = false;
    renamingCommittedRef.current = false;
    setRenamingThread(null);
    renamingInputRef.current = null;
  }, []);

  const commitRename = useCallback(
    async (thread: Thread, newTitle: string, originalTitle: string) => {
      const threadId = thread.id;
      const finishRename = () => {
        setRenamingThread((current) => {
          if (current?.id !== threadId || current.environmentId !== thread.environmentId)
            return current;
          renamingInputRef.current = null;
          canBlurCommitRef.current = false;
          return null;
        });
      };

      const normalized = normalizeThreadRenameTitle(newTitle, originalTitle);
      if (normalized.status === "empty") {
        toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
        finishRename();
        return;
      }
      if (normalized.status === "unchanged") {
        finishRename();
        return;
      }

      // Optimistic update for instantaneous UI responsiveness
      const previousTitle = thread.title;
      appAtomRegistry.update(readModelStateAtom, (state) => ({
        ...state,
        threads: state.threads.map((t) =>
          t.id === threadId && t.environmentId === thread.environmentId
            ? { ...t, title: normalized.title }
            : t,
        ),
      }));

      try {
        const api = await environmentApi(thread.environmentId ?? props.project.environmentId);
        await api.orchestration.dispatchCommand({
          type: "thread.metadata.update",
          commandId: newCommandId(),
          threadId,
          title: normalized.title,
        });
      } catch (error) {
        // Rollback optimistic update on failure
        appAtomRegistry.update(readModelStateAtom, (state) => ({
          ...state,
          threads: state.threads.map((t) =>
            t.id === threadId &&
            t.environmentId === thread.environmentId &&
            t.title === normalized.title
              ? { ...t, title: previousTitle }
              : t,
          ),
        }));
        toastManager.add({
          type: "error",
          title: "Failed to rename thread",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      } finally {
        finishRename();
      }
    },
    [props.project.environmentId],
  );
  const projectGitStatusQuery = useQuery(
    gitStatusQueryOptions(props.project.cwd, props.project.environmentId),
  );
  const toggleAutoSettle = async (thread: Thread) => {
    try {
      const api = await environmentApi(thread.environmentId);
      await api.orchestration.dispatchCommand({
        type: "thread.auto-settle.set",
        commandId: newCommandId(),
        threadId: thread.id,
        enabled: thread.autoSettleDisabledAt != null,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("Could not update automatic settlement"),
        description: String(error),
      });
    }
  };
  const pendingTriages = useAtomValue(pendingThreadTriagesAtom);
  const pendingRows = useMemo(() => {
    if (!Object.keys(pendingTriages).length) return [];
    return props.threads.flatMap((thread) => {
      const entry = pendingTriages[pendingThreadTriageKey(thread)];
      return entry && entry.projectId === thread.projectId ? [{ thread, entry }] : [];
    });
  }, [props.threads, pendingTriages]);
  const dispatchLifecycle = useCallback(
    async (thread: Thread, action: "pin" | "settle" | "snooze", snoozedUntil?: string) => {
      try {
        if (appAtomRegistry.get(pendingThreadTriagesAtom)[pendingThreadTriageKey(thread)]) {
          throw new Error(t("Cancel the pending change or wait for it to sync."));
        }
        const wakeAt = snoozedUntil ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
        if (
          action === "settle" &&
          !isSettled(thread, thread.updatedAt ?? thread.createdAt) &&
          (await queueThreadTriageIfOffline(thread, { type: "settle" }))
        )
          return;
        if (
          action === "snooze" &&
          !isSnoozed(thread) &&
          (await queueThreadTriageIfOffline(thread, { type: "snooze", snoozedUntil: wakeAt }))
        )
          return;
        const api = await environmentApi(thread.environmentId);
        const commandId = newCommandId();
        if (action === "pin") {
          await api.orchestration.dispatchCommand(
            thread.pinnedAt
              ? { type: "thread.unpin", commandId, threadId: thread.id }
              : { type: "thread.pin", commandId, threadId: thread.id },
          );
        } else if (action === "settle") {
          const settled = isSettled(thread, thread.updatedAt ?? thread.createdAt);
          if (
            !settled &&
            (thread.activeRunId ||
              thread.session?.status === "running" ||
              thread.latestTurn?.state === "running")
          ) {
            if (thread.activeRunId) {
              try {
                await api.orchestration.dispatchCommand({
                  type: "run.interrupt",
                  commandId: newCommandId(),
                  threadId: thread.id,
                  runId: thread.activeRunId,
                  holdQueue: true,
                  reason: "Thread settled",
                });
              } catch {
                // best-effort run interrupt
              }
            }
          }
          await api.orchestration.dispatchCommand(
            settled
              ? {
                  type: "thread.unsettle",
                  commandId,
                  threadId: thread.id,
                  reason: "user",
                }
              : { type: "thread.settle", commandId, threadId: thread.id },
          );
        } else {
          await api.orchestration.dispatchCommand(
            isSnoozed(thread)
              ? {
                  type: "thread.unsnooze",
                  commandId,
                  threadId: thread.id,
                  reason: "user",
                }
              : {
                  type: "thread.snooze",
                  commandId,
                  threadId: thread.id,
                  snoozedUntil: wakeAt,
                },
          );
        }
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("Could not update thread"),
          description: String(error),
        });
      }
    },
    [t],
  );
  const movePinnedThread = useCallback(
    async (thread: Thread, direction: "up" | "down") => {
      const ordered = sortPinnedThreads(props.threads.filter((candidate) => candidate.pinnedAt));
      const assignments = planPinnedMove({
        orderedIds: ordered.map((candidate) => candidate.id),
        keysById: new Map(ordered.map((candidate) => [candidate.id, candidate.pinOrderKey])),
        movedId: thread.id,
        direction,
      });
      if (assignments === null) return;
      for (const assignment of assignments) {
        const assignedThread = props.threads.find((candidate) => candidate.id === assignment.id);
        if (!assignedThread) continue;
        const api = await environmentApi(assignedThread.environmentId);
        await api.orchestration.dispatchCommand({
          type: "thread.pin.reorder",
          commandId: newCommandId(),
          threadId: ThreadId.makeUnsafe(assignment.id),
          orderKey: assignment.orderKey,
        });
      }
    },
    [props.threads],
  );
  const dropPinnedThread = useCallback(
    async (targetId: ThreadId) => {
      const movedId = draggedPinnedThreadId;
      setDraggedPinnedThreadId(null);
      if (movedId === null || movedId === targetId) return;
      const ordered = sortPinnedThreads(props.threads.filter((candidate) => candidate.pinnedAt));
      const desired = ordered.map((candidate) => candidate.id);
      const from = desired.indexOf(movedId);
      const to = desired.indexOf(targetId);
      if (from < 0 || to < 0) return;
      desired.splice(from, 1);
      desired.splice(to, 0, movedId);
      const assignments = planPinnedReorder({
        orderedIds: desired,
        keysById: new Map(ordered.map((candidate) => [candidate.id, candidate.pinOrderKey])),
        movedId,
      });
      for (const assignment of assignments) {
        const assignedThread = props.threads.find((candidate) => candidate.id === assignment.id);
        if (!assignedThread) continue;
        const api = await environmentApi(assignedThread.environmentId);
        await api.orchestration.dispatchCommand({
          type: "thread.pin.reorder",
          commandId: newCommandId(),
          threadId: ThreadId.makeUnsafe(assignment.id),
          orderKey: assignment.orderKey,
        });
      }
    },
    [draggedPinnedThreadId, props.threads],
  );
  const [agentsState, setAgentsState] = useProjectAgentsState(projectKey);
  const view = agentsState.threadListView;
  const historySearch = useThreadHistorySearch(
    props.active && props.project.environmentId ? [props.project.environmentId] : [],
    threadSearch,
    { projectId: props.project.id, archived: view === "archived" },
  );
  const setView = useCallback(
    (v: "current" | "archived" | ((prev: "current" | "archived") => "current" | "archived")) => {
      setAgentsState((prev) => ({
        threadListView: typeof v === "function" ? v(prev.threadListView) : v,
      }));
    },
    [setAgentsState],
  );

  const [alwaysMinGit, setAlwaysMinGit] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem("tabs.alwaysMinimizeGitSidebar") === "true";
    } catch {
      return false;
    }
  });

  const {
    workspaceRef,
    sidebarRef,
    hover: overlayMode,
    collapsed,
    drawer,
    show: showOverlay,
    hideSoon: hideOverlaySoon,
    close: closeDrawer,
    toggle: toggleCollapsed,
  } = useAgentsSidebarLayout(props.active, props.children != null);
  const selectThread = (
    threadId: ThreadId,
    find?: ReturnType<typeof threadFindNavigationState>,
  ) => {
    closeDrawer();
    props.onSelectThread(threadId, find);
  };
  const createThread = () => {
    closeDrawer();
    props.onCreateThread();
  };

  const sidebarGroups = useMemo(
    () => groupSidebarThreads(props.threads, lifecycleNow),
    [props.threads, lifecycleNow],
  );
  const { roots } = sidebarGroups;
  const { listed: sidebarThreadPool, helpersByParent: sidebarHelpers } = sidebarGroups[view];
  const normalizedThreadSearch = threadSearch.trim().toLocaleLowerCase();
  const { projectFolderLayout, activeTaskView } = sidebarTaskView({
    view,
    showSettledView,
    showSnoozedView,
    foldersEnabled: boringSidebarEnabled,
    collapsed,
    searching: Boolean(normalizedThreadSearch),
  });
  const showWorkingShelf =
    activeTaskView && workingShelfEnabled && !collapsed && !normalizedThreadSearch;
  const sidebarWorkingThreads = useSidebarWorkingThreads(
    workingShelfEnabled,
    projectKey,
    props.threads,
  );
  const matchesThreadSearch = (thread: Thread): boolean => {
    if (!normalizedThreadSearch) return true;
    return [
      thread.title,
      thread.branch,
      thread.worktreePath,
      thread.modelSelection?.instanceId,
      thread.modelSelection?.model,
      thread.session?.provider,
      thread.runtimeMode,
      props.project.name,
      props.project.cwd,
    ].some((value) => value?.toLocaleLowerCase().includes(normalizedThreadSearch));
  };
  const titleHits = new Map<ThreadId, string>();
  if (normalizedThreadSearch) {
    for (const thread of sidebarThreadPool) {
      if (matchesThreadSearch(thread)) titleHits.set(thread.id, thread.title);
    }
    for (const { match } of historySearch.titles) titleHits.set(match.threadId, match.title);
  }
  const messageHits = new Map(
    historySearch.matches.map(
      ({ environmentId, match }) => [match.threadId, { environmentId, match }] as const,
    ),
  );
  for (const { match } of messageHits.values()) {
    if (!titleHits.has(match.threadId))
      titleHits.set(match.threadId, match.threadTitle ?? t("Conversation"));
  }
  const searchHits = Array.from(titleHits, ([threadId, title]) => ({
    threadId,
    title,
    result: messageHits.get(threadId),
  }));
  const searchIndex = searchHits.findIndex(({ threadId }) => threadId === selectedSearchThread);
  const openSearchHit = (index: number) => {
    const hit = searchHits[index];
    if (!hit) return;
    const find = hit.result
      ? threadFindNavigationState(hit.result.environmentId, hit.result.match, historySearch.query)
      : undefined;
    setThreadSearch("");
    setSelectedSearchThread(null);
    selectThread(hit.threadId, find);
  };
  const threadSections = useMemo(() => {
    if (view === "archived") {
      return [{ name: "archived" as const, threads: roots.archived }];
    }

    const pinned: Thread[] = [];
    const active: Thread[] = [];
    const working: Thread[] = [];
    for (const thread of roots.active) {
      if (thread.pinnedAt) {
        pinned.push(thread);
      } else if (
        showWorkingShelf &&
        (sidebarWorkingThreads.has(thread.id) || sidebarThreadIsWorking(thread))
      ) {
        working.push(thread);
      } else {
        active.push(thread);
      }
    }
    const eventTimes = new Map<Thread, number>();
    const eventTime = (thread: Thread): number => {
      const cached = eventTimes.get(thread);
      if (cached !== undefined) return cached;
      const timestamp = Math.max(
        threadWokeAt(thread, lifecycleNow) ?? 0,
        ...[
          thread.pinnedAt,
          thread.settledAt,
          thread.snoozedAt,
          thread.unsettledAt,
          thread.updatedAt,
          thread.createdAt,
        ]
          .filter((value): value is string => typeof value === "string")
          .map(Date.parse),
      );
      eventTimes.set(thread, timestamp);
      return timestamp;
    };
    const activeAttentionTier = (thread: Thread): number =>
      showWorkingShelf
        ? thread.sidebarWork?.needsAttention
          ? 1
          : 0
        : deriveThreadAttention(thread) !== null
          ? 1
          : 0;
    const activeByKey = sortActiveThreadsByOrderKey(active);
    const activeAttention = activeByKey.filter((thread) => activeAttentionTier(thread) === 1);
    const activeNormal = activeByKey.filter((thread) => activeAttentionTier(thread) === 0);
    pinned.splice(0, pinned.length, ...sortPinnedThreads(pinned));
    active.splice(0, active.length, ...activeAttention, ...activeNormal);
    working.sort(
      (left, right) =>
        Date.parse(right.sidebarWork?.lastSentAt ?? right.createdAt) -
        Date.parse(left.sidebarWork?.lastSentAt ?? left.createdAt),
    );
    const snoozed = roots.snoozed.toSorted((left, right) => {
      const leftWake = Date.parse(left.snoozedUntil ?? "");
      const rightWake = Date.parse(right.snoozedUntil ?? "");
      return leftWake - rightWake;
    });
    const settled = roots.settled.toSorted((left, right) => eventTime(right) - eventTime(left));
    if (projectFolderLayout) {
      return [
        { name: "pinned" as const, threads: pinned },
        { name: "active" as const, threads: active },
        { name: "snoozed" as const, threads: snoozed },
        { name: "settled" as const, threads: settled },
        { name: "working" as const, threads: working },
      ];
    }
    if (showSnoozedView) {
      return [{ name: "snoozed" as const, threads: snoozed }];
    }
    if (showSettledView) {
      return [{ name: "settled" as const, threads: settled }];
    }
    return [
      { name: "pinned" as const, threads: pinned },
      { name: "active" as const, threads: active },
      { name: "working" as const, threads: working },
    ];
  }, [
    lifecycleNow,
    projectFolderLayout,
    roots,
    showSettledView,
    showSnoozedView,
    showWorkingShelf,
    sidebarWorkingThreads,
    view,
  ]);
  const workingCount = threadSections.find(({ name }) => name === "working")?.threads.length ?? 0;
  const showingWorking = workingProject === projectKey && workingCount > 0;
  // A finished batch must not reopen the filter when a later run starts.
  useEffect(() => {
    if (!showingWorking && workingProject !== null) setWorkingProject(null);
  }, [showingWorking, workingProject]);

  const visibleThreads = useMemo(() => {
    const sections = showWorkingShelf
      ? threadSections.filter(({ name }) => (name === "working") === showingWorking)
      : threadSections;
    const seenSections = new Set<string>();
    return buildThreadTree(sections, sidebarThreadPool, collapsedParents).map((entry) => {
      const first = !seenSections.has(entry.section);
      seenSections.add(entry.section);
      return { ...entry, first };
    });
  }, [threadSections, sidebarThreadPool, collapsedParents, showWorkingShelf, showingWorking]);
  const threadPathMark = useMemo(
    () => markActiveThreadPath(visibleThreads, sidebarThreadPool, props.activeThreadId),
    [visibleThreads, sidebarThreadPool, props.activeThreadId],
  );
  const snoozedCount = roots.snoozed.length;
  useEffect(() => {
    if (showSnoozedView && snoozedCount === 0) setShowSnoozedView(false);
  }, [showSnoozedView, snoozedCount]);
  const settledCount = roots.settled.length + olderHistory.unloaded;
  const actionableCount = roots.active.length - workingCount;
  const searchedSettledCount = normalizedThreadSearch
    ? roots.settled.filter(matchesThreadSearch).length
    : 0;
  const searchedActionableCount = normalizedThreadSearch
    ? roots.active.filter(matchesThreadSearch).length
    : 0;
  const searchedArchivedCount = normalizedThreadSearch
    ? roots.archived.filter(matchesThreadSearch).length
    : 0;
  type SidebarItem =
    | { kind: "disclosure"; section: "active" | "snoozed" | "settled" }
    | (typeof visibleThreads)[number];
  const ungroupedItems =
    projectFolderLayout && !showingWorking
      ? threadSections.flatMap<SidebarItem>(({ name }) => {
          const rows = visibleThreads.filter((entry) => entry.section === name);
          if (name === "pinned" || name === "archived") return rows;
          if (name === "working") return [];
          if (name === "snoozed" && snoozedCount === 0) return [];
          if (
            name === "settled" &&
            settledCount === 0 &&
            !olderHistory.hasMore &&
            !olderHistory.countsPending &&
            !olderHistory.loading &&
            !olderHistory.error
          )
            return [];
          const items: SidebarItem[] = [{ kind: "disclosure", section: name }];
          const open = {
            active: !folderCollapsed,
            snoozed: snoozedShelfOpen,
            settled: settledShelfOpen,
          }[name];
          return items.concat(
            open
              ? rows
              : rows.filter(
                  (row) => row.kind === "thread" && row.thread.id === props.activeThreadId,
                ),
          );
        })
      : visibleThreads;

  const showGroups = !collapsed && view === "current";
  const activeReorderSupported =
    projectConfig?.environment?.capabilities?.threadActiveReorder === true;
  const activeReorderEnabled =
    activeReorderSupported &&
    !collapsed &&
    view === "current" &&
    !normalizedThreadSearch &&
    !showingWorking &&
    !showSettledView &&
    !showSnoozedView;
  const activeAttentionTier = useCallback(
    (thread: Thread): number =>
      showWorkingShelf
        ? thread.sidebarWork?.needsAttention
          ? 1
          : 0
        : deriveThreadAttention(thread) !== null
          ? 1
          : 0,
    [showWorkingShelf],
  );
  const activeReorderState = useMemo(() => {
    const activeRows = threadSections.find(({ name }) => name === "active")?.threads ?? [];
    const byId = new Map(activeRows.map((thread) => [thread.id, thread] as const));
    const keysById = new Map(
      activeRows.map((thread) => [thread.id, activeThreadSortKey(thread)] as const),
    );
    const tierRows = new Map<number, Thread[]>();
    const groupFor = (id: ThreadId) => (showGroups ? groupForThread(groups, id) : undefined);
    const buckets = new Map<string, Thread[]>();
    for (const thread of activeRows) {
      const tier = activeAttentionTier(thread);
      const list = tierRows.get(tier);
      if (list) list.push(thread);
      else tierRows.set(tier, [thread]);
      const bucketKey = JSON.stringify([tier, groupFor(thread.id) ?? null]);
      const bucket = buckets.get(bucketKey);
      if (bucket) bucket.push(thread);
      else buckets.set(bucketKey, [thread]);
    }
    const availability = new Map<ThreadId, { canMoveUp: boolean; canMoveDown: boolean }>();
    for (const bucket of buckets.values()) {
      bucket.forEach((thread, index) => {
        availability.set(thread.id, {
          canMoveUp: index > 0,
          canMoveDown: index < bucket.length - 1,
        });
      });
    }
    return { byId, keysById, tierRows, buckets, availability, groupFor };
  }, [activeAttentionTier, groups, showGroups, threadSections]);
  const activeDragEnvironmentId = projectEnvironmentId ?? EnvironmentId.makeUnsafe("primary");
  const canDropActiveThread = useCallback(
    (target: Thread): boolean => {
      if (!activeReorderEnabled) return false;
      const validDrag = validateAgentDragPayload(
        draggedActiveThreadRef.current,
        activeDragEnvironmentId,
        props.project.id,
      );
      if (!validDrag || validDrag.threadId === target.id) return false;
      const moved = activeReorderState.byId.get(validDrag.threadId);
      if (!moved || !activeReorderState.byId.has(target.id)) return false;
      if (activeAttentionTier(moved) !== activeAttentionTier(target)) return false;
      return activeReorderState.groupFor(moved.id) === activeReorderState.groupFor(target.id);
    },
    [
      activeAttentionTier,
      activeDragEnvironmentId,
      activeReorderEnabled,
      activeReorderState,
      props.project.id,
    ],
  );
  const dispatchActiveReorder = useCallback(
    async (movedId: ThreadId, targetId: ThreadId, placement: "before" | "after") => {
      if (!activeReorderEnabled) return;
      const moved = activeReorderState.byId.get(movedId);
      const target = activeReorderState.byId.get(targetId);
      if (!moved || !target || movedId === targetId) return;
      const tier = activeAttentionTier(moved);
      if (tier !== activeAttentionTier(target)) return;
      const groupName = activeReorderState.groupFor(movedId);
      if (groupName !== activeReorderState.groupFor(targetId)) return;
      const bucket =
        activeReorderState.buckets.get(JSON.stringify([tier, groupName ?? null])) ?? [];
      const sameTier = activeReorderState.tierRows.get(tier) ?? [];
      const assignments = planActiveTierReorder({
        sameTierIds: sameTier.map((candidate) => candidate.id),
        keysById: activeReorderState.keysById,
        movedId,
        targetId,
        placement,
        topKey: activeOrderKeyAt(Date.now()),
        groupMemberIds:
          groupName === undefined ? undefined : bucket.map((candidate) => candidate.id),
      });
      if (assignments.length === 0) return;
      try {
        for (const assignment of assignments) {
          const assignedThread = activeReorderState.byId.get(ThreadId.makeUnsafe(assignment.id));
          if (!assignedThread) continue;
          const api = await environmentApi(
            assignedThread.environmentId ?? props.project.environmentId,
          );
          await api.orchestration.dispatchCommand({
            type: "thread.active.reorder",
            commandId: newCommandId(),
            threadId: assignedThread.id,
            orderKey: assignment.orderKey,
          });
        }
      } catch (error) {
        toastManager.add({
          type: "error",
          title: t("Could not reorder active threads"),
          description: String(error),
        });
      }
    },
    [activeAttentionTier, activeReorderEnabled, activeReorderState, props.project.environmentId, t],
  );
  const moveActiveThread = useCallback(
    async (thread: Thread, direction: "up" | "down") => {
      if (!activeReorderEnabled) return;
      const tier = activeAttentionTier(thread);
      const groupName = activeReorderState.groupFor(thread.id);
      const bucket =
        activeReorderState.buckets.get(JSON.stringify([tier, groupName ?? null])) ?? [];
      const from = bucket.findIndex((candidate) => candidate.id === thread.id);
      const to = from + (direction === "up" ? -1 : 1);
      if (from < 0 || to < 0 || to >= bucket.length) return;
      await dispatchActiveReorder(
        thread.id,
        bucket[to]!.id,
        direction === "up" ? "before" : "after",
      );
    },
    [activeAttentionTier, activeReorderEnabled, activeReorderState, dispatchActiveReorder],
  );
  const dropActiveThread = useCallback(
    async (target: Thread, placement: "before" | "after", event: React.DragEvent) => {
      const dragged = draggedActiveThreadRef.current;
      draggedActiveThreadRef.current = null;
      if (!activeReorderEnabled) return;
      const rawPayload = event.dataTransfer.getData(AGENT_THREAD_DRAG_MIME);
      if (rawPayload) {
        const parsed = validateAgentDragPayload(
          parseAgentThreadDrag(rawPayload),
          activeDragEnvironmentId,
          props.project.id,
        );
        if (!parsed || parsed.threadId !== dragged?.threadId) return;
      }
      const validDrag = validateAgentDragPayload(
        dragged,
        activeDragEnvironmentId,
        props.project.id,
      );
      if (!validDrag || validDrag.threadId === target.id) return;
      await dispatchActiveReorder(validDrag.threadId, target.id, placement);
    },
    [activeDragEnvironmentId, activeReorderEnabled, dispatchActiveReorder, props.project.id],
  );
  const sidebarItems = useMemo(
    () =>
      showGroups
        ? organizeRows<SidebarItem>(ungroupedItems, groups, props.activeThreadId)
        : ungroupedItems,
    [showGroups, ungroupedItems, groups, props.activeThreadId],
  );
  const selectionScope = JSON.stringify([
    projectKey,
    view,
    showingWorking,
    showSettledView,
    showSnoozedView,
    collapsed,
    normalizedThreadSearch,
  ]);
  const selectedIds = useMemo(
    () => new Set(selection?.scope === selectionScope ? selection.ids : []),
    [selection, selectionScope],
  );
  const selectedRows = selectedIds.size
    ? sidebarItems.flatMap((item) =>
        item.kind === "thread" && selectedIds.has(item.thread.id) ? [item] : [],
      )
    : [];
  useEffect(() => {
    setSelection(null);
  }, [selectionScope]);
  const chooseRows = (id: ThreadId, range: boolean) => {
    const order = sidebarItems.flatMap((item) => (item.kind === "thread" ? [item.thread.id] : []));
    setSelection((previous) =>
      selectRows(previous, selectionScope, order, id, props.activeThreadId, range),
    );
  };
  const runForSelection = async (action: "pin" | "settle" | "snooze") => {
    const matches = (thread: Thread) =>
      action === "pin"
        ? !!thread.pinnedAt
        : action === "settle"
          ? isSettled(thread, thread.updatedAt ?? thread.createdAt)
          : isSnoozed(thread);
    const remove = selectedRows.every(({ thread }) => matches(thread));
    setSelection(null);
    for (const { thread } of selectedRows) {
      if (matches(thread) === remove) await dispatchLifecycle(thread, action);
    }
  };
  const rowActions = {
    selectRows: chooseRows,
    beginGroup,
    selectThread: (id: ThreadId) => {
      setSelection(null);
      selectThread(id);
    },
    toggleParentCollapsed,
    startRename,
    commitRename,
    cancelRename,
    setRenamingTitle,
    setDraggedPinnedThreadId,
    dropPinnedThread,
    setDraggedActiveThread,
    canDropActiveThread,
    dropActiveThread,
    setOpenThreadMenuId,
    dispatchLifecycle,
    movePinnedThread,
    moveActiveThread,
    toggleAutoSettle,
    copyConversationLink,
    setShareThreadId,
    setThreadToPromote,
    setThreadPendingDelete,
    draggedPinnedThreadId,
    resetPromotion: promoteThread.reset,
    onOpenThreadToSide: props.onOpenThreadToSide,
    onArchiveThread: props.onArchiveThread,
    onUnarchiveThread: props.onUnarchiveThread,
  };
  const actions = useRef(rowActions);
  useLayoutEffect(() => {
    actions.current = rowActions;
  });

  const { active, activeThreadId, onSelectThread } = props;
  const handleSidebarKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || isCommandPaletteOpen()) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[aria-modal="true"]')) return;
    if (event.key === "Escape" && selectedIds.size > 0 && !isEditableTarget(target)) {
      setSelection(null);
      event.preventDefault();
      return;
    }
    const command = resolveShortcutCommand(event, keybindings, {
      context: {
        editableFocus: isEditableTarget(target),
        shellChromeFocus: document.hasFocus(),
        terminalFocus: isTerminalFocused(),
      },
    });
    if (command === "sidebar.toggle" && !isEditableTarget(target)) {
      event.preventDefault();
      event.stopPropagation();
      toggleCollapsed();
      return;
    }
    const direction = threadTraversalDirectionFromCommand(command);
    const jumpIndex = threadJumpIndexFromCommand(command ?? "");
    if (!direction && jumpIndex === null) return;
    const threadIds = normalizedThreadSearch
      ? searchHits.map((hit) => hit.threadId)
      : sidebarItems.flatMap((item) => (item.kind === "thread" ? [item.thread.id] : []));
    const threadId = direction
      ? resolveAdjacentThreadId(threadIds, activeThreadId, direction)
      : jumpIndex === null
        ? null
        : threadIds[jumpIndex];
    if (!threadId || threadId === activeThreadId) return;
    event.preventDefault();
    event.stopPropagation();
    closeDrawer();
    onSelectThread(threadId);
  });
  useEffect(() => {
    if (!active) return;
    window.addEventListener("keydown", handleSidebarKeyDown);
    return () => window.removeEventListener("keydown", handleSidebarKeyDown);
  }, [active]);

  return (
    <div
      ref={workspaceRef}
      data-agents-workspace
      className="relative flex h-full min-h-0 min-w-0 flex-1"
    >
      {overlayMode && !drawer ? (
        // An invisible strip along the left edge: reaching it brings the sidebar over the chat.
        <div
          aria-hidden="true"
          data-slot="agents-sidebar-edge"
          className="absolute inset-y-0 left-0 z-30 w-2"
          onPointerEnter={showOverlay}
        />
      ) : null}
      {/* ── Sidebar ── */}
      <div
        ref={sidebarRef}
        className={cn(
          "agents-tab flex shrink-0 flex-col overflow-hidden",
          overlayMode || drawer
            ? cn(
                "absolute inset-y-0 left-0 z-40 w-72 border-e border-border bg-card shadow-lg transition-transform duration-200 ease-out motion-reduce:transition-none",
                drawer ? "translate-x-0" : "-translate-x-full shadow-none",
              )
            : cn("bg-card/30", collapsed ? "w-[52px]" : "w-72"),
        )}
        data-collapsed={collapsed ? "true" : "false"}
        data-overlay={drawer ? "shown" : overlayMode ? "hidden" : undefined}
        onKeyDown={(event) => {
          if (
            !drawer ||
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            !event.currentTarget.contains(event.target as Node)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          toggleCollapsed();
        }}
        {...(overlayMode
          ? {
              onPointerEnter: showOverlay,
              onPointerLeave: hideOverlaySoon,
              onFocus: showOverlay,
              onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  hideOverlaySoon();
                }
              },
              inert: !drawer,
            }
          : {})}
      >
        {/* ── Header ── */}
        {collapsed ? (
          // Collapsed: Agents icon that crossfades to PanelLeftIcon on hover = expand button
          <>
            <div className="flex h-[48px] shrink-0 items-center justify-center border-b border-border/40">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Expand sidebar")}
                      data-sidebar-toggle
                      aria-expanded={false}
                      onClick={toggleCollapsed}
                      className="group relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
                    />
                  }
                >
                  <AssistantBubbleIcon className="size-5 transition-opacity duration-150 group-hover:opacity-0" />
                  <SidebarSquircleIcon className="absolute size-5 opacity-0 transition-opacity duration-150 group-hover:opacity-100" />
                </TooltipTrigger>
                <TooltipPopup side="right" align="center">
                  <span className="font-medium">{props.project.name}</span>
                  <span className="ml-1.5 text-muted-foreground">{t("Expand sidebar")}</span>
                </TooltipPopup>
              </Tooltip>
            </div>
            <div className="flex shrink-0 items-center justify-center pt-2">
              {/* New thread icon */}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("New thread")}
                      onClick={createThread}
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/20 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
                    />
                  }
                >
                  <NewThreadComposeIcon className="size-5" />
                </TooltipTrigger>
                <TooltipPopup side="right" align="center">
                  {newThreadTooltip}
                </TooltipPopup>
              </Tooltip>
            </div>
          </>
        ) : (
          // Expanded header
          <div className="shrink-0 px-3 pb-2 pt-2">
            <div className="mb-3 flex h-8 min-w-0 items-center gap-2">
              {/* Let Escape close the drawer directly when its toggle receives focus. */}
              <Tooltip disabled={drawer}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Collapse sidebar")}
                      data-sidebar-toggle
                      aria-expanded
                      onClick={toggleCollapsed}
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none"
                    />
                  }
                >
                  <SidebarSquircleIcon className="size-5" />
                </TooltipTrigger>
                <TooltipPopup side="bottom" align="start">
                  {t("Collapse sidebar")}
                </TooltipPopup>
              </Tooltip>
              <div
                data-slot="agents-project-breadcrumb"
                className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-sm"
              >
                {remoteMachineLabel ? (
                  <span
                    className="flex min-w-0 max-w-[48%] items-center gap-1 font-medium text-muted-foreground/80"
                    title={remoteMachineLabel}
                  >
                    <MonitorIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span className="truncate">{remoteMachineLabel}</span>
                  </span>
                ) : (
                  <span className="shrink-0 font-medium text-muted-foreground/80">
                    {t("Agents")}
                  </span>
                )}
                <span
                  className="shrink-0 select-none font-normal text-muted-foreground/40"
                  aria-hidden="true"
                >
                  /
                </span>
                <WorkspaceProjectFavicon project={props.project} className="size-4 shrink-0" />
                <span
                  className="truncate font-semibold tracking-tight text-foreground"
                  title={props.project.name}
                >
                  {props.project.name}
                </span>
              </div>
            </div>

            <button
              type="button"
              data-workspace-action="new-thread"
              onClick={createThread}
              aria-label={t("New thread")}
              title={newThreadTooltip}
              className="new-thread-action group relative flex min-h-10 w-full min-w-0 items-center p-[2.5px] transition-transform active:scale-[0.985]"
            >
              <span className="new-thread-action-face flex min-h-10 w-full min-w-0 items-center justify-start gap-2.5 px-3.5 py-2">
                <NewThreadComposeIcon className="size-[20px] shrink-0 -translate-y-px" />
                <span
                  data-new-thread-label
                  className="min-w-0 truncate text-left text-sm font-normal leading-none"
                >
                  {t("New Thread")}
                </span>
                {newThreadShortcutLabel && (
                  <kbd
                    className="new-thread-shortcut ml-auto inline-flex shrink-0 items-center gap-0.5 py-0.5 font-sans font-medium select-none"
                    aria-label={t("Shortcut: {shortcut}", { shortcut: newThreadShortcutLabel })}
                  >
                    {parseShortcutSegments(newThreadShortcutLabel).map((segment, i) => (
                      <span key={i} className="inline-block leading-none">
                        {segment}
                      </span>
                    ))}
                  </kbd>
                )}
              </span>
            </button>

            {/* Task navigation: Active | Settled | Archive with underline indicator */}
            <div
              className="mt-3 flex items-center justify-between border-b border-border/40 px-2"
              role="tablist"
              aria-label={t("Task view")}
            >
              <div className="flex items-center gap-5">
                <button
                  type="button"
                  role="tab"
                  id="tab-active"
                  aria-selected={activeTaskView && !showingWorking}
                  onClick={() => {
                    setWorkingProject(null);
                    setView("current");
                    setShowSettledView(false);
                    setShowSnoozedView(false);
                  }}
                  className={cn(
                    "group relative flex items-center pb-2 text-xs font-sans transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-md",
                    activeTaskView && !showingWorking
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground/75 hover:text-foreground",
                  )}
                >
                  <span className="relative inline-flex items-center">
                    <span>{t("Active")}</span>
                    {activeTaskView && !showingWorking && (
                      <span className="absolute -bottom-2 -left-2 -right-2 -mb-px h-0.5 rounded-full bg-foreground" />
                    )}
                  </span>
                  <span className="inline-block max-w-0 overflow-hidden opacity-0 transition duration-200 ease-out group-hover:max-w-8 group-hover:ml-1.5 group-hover:opacity-70 text-[11px] font-normal text-muted-foreground align-baseline">
                    {actionableCount}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  id="tab-settled"
                  aria-selected={view === "current" && showSettledView && !showSnoozedView}
                  onClick={() => {
                    setView("current");
                    setShowSettledView(true);
                    setShowSnoozedView(false);
                  }}
                  className={cn(
                    "group relative flex items-center pb-2 text-xs font-sans transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-md",
                    view === "current" && showSettledView && !showSnoozedView
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground/75 hover:text-foreground",
                  )}
                >
                  <span className="relative inline-flex items-center">
                    <span>{t("Wrapped")}</span>
                    {view === "current" && showSettledView && !showSnoozedView && (
                      <span className="absolute -bottom-2 -left-2 -right-2 -mb-px h-0.5 rounded-full bg-foreground" />
                    )}
                  </span>
                  <span className="inline-block max-w-0 overflow-hidden opacity-0 transition-all duration-200 ease-out group-hover:max-w-8 group-hover:ml-1.5 group-hover:opacity-70 text-[11px] font-normal text-muted-foreground align-baseline">
                    {olderHistory.countsPending ? "…" : settledCount}
                  </span>
                </button>
              </div>
              <div className="flex items-center">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        role="tab"
                        id="tab-archive"
                        aria-label={
                          view === "archived"
                            ? t("Back to open threads")
                            : t("Archive ({count})", { count: roots.archived.length })
                        }
                        aria-selected={view === "archived"}
                        onClick={() => {
                          setView((prev) => (prev === "archived" ? "current" : "archived"));
                          setShowSettledView(false);
                          setShowSnoozedView(false);
                        }}
                        className={cn(
                          "group relative flex items-center justify-center pb-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-md",
                          view === "archived"
                            ? "text-foreground font-semibold"
                            : "text-muted-foreground/60 hover:text-foreground",
                        )}
                      />
                    }
                  >
                    <span className="relative inline-flex items-center justify-center">
                      <ArchiveIcon aria-hidden="true" className="size-4" />
                      {view === "archived" && (
                        <span className="absolute -bottom-2 -left-2 -right-2 -mb-px h-0.5 rounded-full bg-foreground" />
                      )}
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup side="bottom" align="end">
                    {view === "archived"
                      ? t("Return to threads")
                      : t("Archive ({count})", { count: roots.archived.length })}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>

            {/* Redesigned Search */}
            <div className="group relative mt-2.5">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/55 transition-colors group-focus-within:text-foreground/75 z-10"
              />
              <input
                type="text"
                autoComplete="off"
                autoCorrect="off"
                spellCheck="false"
                value={threadSearch}
                role="combobox"
                aria-autocomplete="list"
                aria-controls={normalizedThreadSearch ? searchListId : undefined}
                aria-expanded={Boolean(normalizedThreadSearch)}
                aria-activedescendant={
                  searchHits[searchIndex] ? `${searchListId}-${searchIndex}` : undefined
                }
                onChange={(event) => {
                  setSelectedSearchThread(null);
                  setThreadSearch(event.currentTarget.value);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape") {
                    if (!threadSearch && drawer) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setThreadSearch("");
                    setSelectedSearchThread(null);
                    if (!drawer) event.currentTarget.blur();
                  } else if (
                    searchHits.length > 0 &&
                    (event.key === "ArrowDown" || event.key === "ArrowUp")
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    const next =
                      searchIndex < 0
                        ? step > 0
                          ? 0
                          : searchHits.length - 1
                        : (searchIndex + step + searchHits.length) % searchHits.length;
                    setSelectedSearchThread(searchHits[next]!.threadId);
                    document
                      .getElementById(`${searchListId}-${next}`)
                      ?.scrollIntoView({ block: "nearest" });
                  } else if (searchHits.length > 0 && event.key === "Enter") {
                    event.preventDefault();
                    openSearchHit(searchIndex < 0 ? 0 : searchIndex);
                  }
                }}
                aria-label={t("Search tasks")}
                placeholder={t("Search tasks…")}
                className="h-8 w-full rounded-xl border border-border/50 bg-muted/25 pl-8 pr-7 text-xs font-sans text-foreground placeholder:text-muted-foreground/50 shadow-2xs outline-none transition hover:border-border/80 hover:bg-muted/40 focus:border-border/90 focus:bg-background focus:ring-2 focus:ring-foreground/10"
              />
              {threadSearch ? (
                <button
                  type="button"
                  aria-label={t("Clear task search")}
                  onClick={() => {
                    setThreadSearch("");
                    setSelectedSearchThread(null);
                  }}
                  className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <XIcon aria-hidden="true" className="size-3" />
                </button>
              ) : null}
              <span className="sr-only" aria-live="polite">
                {normalizedThreadSearch
                  ? searchHits.length === 1
                    ? t("{count} matching task", { count: searchHits.length })
                    : t("{count} matching tasks", { count: searchHits.length })
                  : ""}
              </span>
            </div>
          </div>
        )}

        {!collapsed && pendingRows.length > 0 && (
          <div
            className="max-h-28 overflow-y-auto px-3 pb-2 text-xs text-muted-foreground"
            aria-live="polite"
          >
            {pendingRows.map(({ thread, entry }) => (
              <div key={entry.commandId} className="flex items-center gap-2 py-1">
                <span className="min-w-0 flex-1 truncate" title={thread.title}>
                  {entry.attempted
                    ? t("Syncing")
                    : entry.action.type === "settle"
                      ? t("Pending settlement")
                      : t("Pending snooze")}{" "}
                  · {thread.title}
                </span>
                {!entry.attempted && (
                  <button
                    type="button"
                    className="hover:text-foreground"
                    aria-label={t("Cancel pending change for {title}", { title: thread.title })}
                    onClick={() =>
                      void cancelQueuedThreadTriage(thread, entry.action.type).catch((error) => {
                        toastManager.add({
                          type: "error",
                          title: t("Could not cancel change"),
                          description: String(error),
                        });
                      })
                    }
                  >
                    {t("Cancel")}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {selectedRows.length > 0 && (
          <div className="flex items-center gap-1 px-3 pb-2 text-xs">
            <span className="mr-auto tabular-nums">{selectedRows.length} selected</span>
            <Menu>
              <MenuTrigger
                className="rounded-md px-2 py-1 hover:bg-accent"
                aria-label={t("Selected thread actions")}
              >
                {t("Actions")} <ChevronDownIcon className="inline size-3" />
              </MenuTrigger>
              <MenuPopup>
                <MenuItem onClick={() => void runForSelection("pin")}>
                  {selectedRows.every(({ thread }) => thread.pinnedAt)
                    ? t("Unpin selected")
                    : t("Pin selected")}
                </MenuItem>
                <MenuItem
                  disabled={selectedRows.some(
                    ({ thread }) => thread.sidebarWork?.pendingRequest?.approval,
                  )}
                  onClick={() => void runForSelection("snooze")}
                >
                  {selectedRows.every(({ thread }) => isSnoozed(thread))
                    ? t("Wake selected")
                    : t("Snooze selected for 1 hour")}
                </MenuItem>
                <MenuItem
                  disabled={selectedRows.some(
                    ({ thread }) =>
                      thread.sidebarWork?.pendingRequest ||
                      thread.sidebarWork?.running ||
                      thread.activeRunId ||
                      thread.session?.status === "running" ||
                      thread.latestTurn?.state === "running",
                  )}
                  onClick={() => void runForSelection("settle")}
                >
                  {selectedRows.every(({ thread }) =>
                    isSettled(thread, thread.updatedAt ?? thread.createdAt),
                  )
                    ? t("Reopen selected")
                    : t("Mark selected as done")}
                </MenuItem>
                {showGroups && selectedRows.every((row) => row.depth === 0) && (
                  <MenuItem onClick={() => beginGroup(selectedRows.map((row) => row.thread.id))}>
                    {t("Add to group…")}
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
            <button
              type="button"
              aria-label={t("Clear selection")}
              onClick={() => setSelection(null)}
              className="rounded-md p-1 hover:bg-accent"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        )}
        <Dialog
          open={groupEditor?.project === projectKey}
          onOpenChange={(open) => {
            if (!open) setGroupEditor(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{t("Thread group")}</DialogTitle>
              <DialogDescription>
                {t("Choose a group or enter a new name for this project on this device.")}
              </DialogDescription>
            </DialogHeader>
            {groupEditor?.project === projectKey && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const name = groupEditor.name.trim();
                  if (!name) return;
                  setGroups((previous) => assignGroup(previous, groupEditor.ids, name));
                  setGroupEditor(null);
                  setSelection(null);
                }}
              >
                <input
                  autoFocus
                  aria-label={t("Group name")}
                  maxLength={70}
                  list={searchListId + "-groups"}
                  className="my-3 h-9 w-full rounded-lg border border-border bg-background px-3 text-sm"
                  value={groupEditor.name}
                  onChange={(event) => setGroupEditor({ ...groupEditor, name: event.target.value })}
                />
                <datalist id={searchListId + "-groups"}>
                  {Array.from(new Set(Object.values(groups.members))).map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <DialogFooter>
                  {groupEditor.ids.some((id) => groupForThread(groups, id)) && (
                    <button
                      type="button"
                      className="mr-auto text-xs"
                      onClick={() => {
                        setGroups((previous) => assignGroup(previous, groupEditor.ids, ""));
                        setGroupEditor(null);
                        setSelection(null);
                      }}
                    >
                      {t("Remove from group")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setGroupEditor(null)}
                    className="px-3 py-2 text-sm"
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="submit"
                    disabled={!groupEditor.name.trim()}
                    className="rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50"
                  >
                    {t("Save")}
                  </button>
                </DialogFooter>
              </form>
            )}
          </DialogPopup>
        </Dialog>
        {/* ── Thread list ── */}
        <ScrollArea hideScrollbars className="min-h-0 flex-1">
          <div className={cn("space-y-0.5", collapsed ? "p-1.5" : "px-2 pb-2")}>
            {normalizedThreadSearch ? (
              <>
                <div id={searchListId} role="listbox" aria-label={t("Matching tasks")}>
                  {searchHits.map(({ threadId, title, result }, index) => (
                    <div
                      key={threadId}
                      id={`${searchListId}-${index}`}
                      role="option"
                      aria-selected={searchIndex === index}
                      onPointerMove={() => setSelectedSearchThread(threadId)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => openSearchHit(index)}
                      className={cn(
                        "min-w-0 cursor-pointer rounded-lg px-2.5 py-2 text-sm hover:bg-accent/40",
                        searchIndex === index && "bg-accent/40",
                      )}
                    >
                      <div className="truncate font-medium">{overmindDisplayTitle(title)}</div>
                      {result && (
                        <div className="line-clamp-2 text-xs text-muted-foreground">
                          {result.match.snippet}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {historySearch.pending ? (
                  <p role="status" className="p-2 text-xs text-muted-foreground">
                    {t("Searching conversations…")}
                  </p>
                ) : historySearch.failed ? (
                  <p role="status" className="p-2 text-xs text-muted-foreground">
                    {t("Conversation history is unavailable.")}
                  </p>
                ) : searchHits.length === 0 ? (
                  <p className="p-2 text-xs text-muted-foreground">{t("No matching tasks.")}</p>
                ) : null}
              </>
            ) : null}
            {!normalizedThreadSearch && showSnoozedView && !collapsed && !projectFolderLayout && (
              <div className="mb-2 flex items-center justify-between border-b border-border/50 px-1 pb-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowSnoozedView(false)}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
                  Back to active
                </button>
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  {snoozedCount}
                </span>
              </div>
            )}
            {normalizedThreadSearch &&
              searchHits.length === 0 &&
              !historySearch.pending &&
              !historySearch.failed &&
              !collapsed &&
              searchedActionableCount + searchedSettledCount + searchedArchivedCount > 0 && (
                <div className="rounded-xl border border-dashed border-border/60 p-4 text-center text-xs text-muted-foreground/75 space-y-2.5">
                  <p>
                    No tasks match “{threadSearch.trim()}” in{" "}
                    <span className="font-medium text-foreground">
                      {view === "archived" ? "Archive" : showSettledView ? "Wrapped" : "Active"}
                    </span>
                    .
                  </p>
                  {(view !== "current" || showSettledView) && searchedActionableCount > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setView("current");
                          setShowSettledView(false);
                          setShowSnoozedView(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
                      >
                        <span>View {searchedActionableCount} matching in Open</span>
                        <ArrowRightIcon className="size-3 text-muted-foreground" />
                      </button>
                    </div>
                  )}
                  {(!showSettledView || view === "archived") && searchedSettledCount > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setView("current");
                          setShowSettledView(true);
                          setShowSnoozedView(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
                      >
                        <span>View {searchedSettledCount} matching in Done</span>
                        <ArrowRightIcon className="size-3 text-muted-foreground" />
                      </button>
                    </div>
                  )}
                  {view !== "archived" && searchedArchivedCount > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setView("archived");
                          setShowSettledView(false);
                          setShowSnoozedView(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"
                      >
                        <span>View {searchedArchivedCount} matching in Archive</span>
                        <ArrowRightIcon className="size-3 text-muted-foreground" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            {(view === "archived"
              ? roots.archived.length === 0
              : showSnoozedView
                ? snoozedCount === 0
                : showSettledView
                  ? settledCount === 0
                  : actionableCount === 0 && !showingWorking) &&
              !normalizedThreadSearch &&
              !collapsed &&
              !projectFolderLayout && (
                <div className="rounded-xl border border-dashed border-border/60 p-4 text-xs text-muted-foreground/60">
                  {view === "archived"
                    ? t("No archived threads.")
                    : showSnoozedView
                      ? t("No snoozed threads.")
                      : showSettledView
                        ? t("Nothing is done yet.")
                        : workingCount > 0
                          ? t("All tasks are working.")
                          : t("Nothing open. Start a new thread above.")}
                </div>
              )}

            {(!normalizedThreadSearch ? sidebarItems : []).map((entry) => {
              if (entry.kind === "group") {
                const closed = groups.closed.includes(entry.name);
                return (
                  <div
                    key={JSON.stringify([entry.section, entry.name])}
                    className="flex items-center"
                  >
                    <div className="min-w-0 flex-1">
                      <AgentsSidebarDisclosure
                        icon={FolderIcon}
                        label={entry.name}
                        count={entry.ids.length}
                        open={!closed}
                        onToggle={() =>
                          setGroups((previous) => ({
                            ...previous,
                            closed: closed
                              ? previous.closed.filter((name) => name !== entry.name)
                              : [...previous.closed, entry.name],
                          }))
                        }
                      />
                    </div>
                    <button
                      type="button"
                      className="mt-2 rounded-md p-1.5 text-muted-foreground hover:bg-accent"
                      aria-label={t("Select group {name}", { name: entry.name })}
                      onClick={() => {
                        setGroups((previous) => ({
                          ...previous,
                          closed: previous.closed.filter((name) => name !== entry.name),
                        }));
                        setSelection({
                          scope: selectionScope,
                          ids: entry.ids,
                          anchor: entry.ids[0] ?? null,
                        });
                      }}
                    >
                      <CheckIcon className="size-3.5" />
                    </button>
                  </div>
                );
              }
              if (entry.kind === "disclosure") {
                const { section } = entry;
                if (section === "active") {
                  return (
                    <Fragment key={section}>
                      <AgentsSidebarDisclosure
                        icon={FolderIcon}
                        label={props.project.name}
                        open={!folderCollapsed}
                        onToggle={() =>
                          setCollapsedFolders((previous) =>
                            previous.includes(projectKey)
                              ? previous.filter((key) => key !== projectKey)
                              : [...previous, projectKey],
                          )
                        }
                      />
                      {!folderCollapsed && actionableCount === 0 && (
                        <p className="px-3 py-2 text-xs text-muted-foreground">
                          {t("Nothing open. Start a new thread above.")}
                        </p>
                      )}
                    </Fragment>
                  );
                }
                const snoozed = section === "snoozed";
                return (
                  <AgentsSidebarDisclosure
                    key={section}
                    icon={snoozed ? Clock3Icon : CircleCheckIcon}
                    label={snoozed ? t("Snoozed") : t("Wrapped")}
                    count={snoozed ? snoozedCount : settledCount}
                    open={snoozed ? snoozedShelfOpen : settledShelfOpen}
                    onToggle={() =>
                      snoozed
                        ? setSnoozedShelfOpen((previous) => !previous)
                        : setSettledShelfOpen((previous) => !previous)
                    }
                  />
                );
              }
              const { thread, section, first, depth } = entry;
              const inProjectFolder = projectFolderLayout && section === "active";
              const multiline = inProjectFolder && multilineFolderRows;
              const rowIndent = (depth + Number(inProjectFolder)) * THREAD_TREE_INDENT_PX;
              if (entry.kind === "summary") {
                return (
                  <button
                    key={`${thread.id}:nested`}
                    type="button"
                    onClick={() => toggleParentCollapsed(thread.id)}
                    aria-label={`Show ${entry.count} nested under ${thread.title}`}
                    style={{
                      marginLeft: `${rowIndent}px`,
                      width: `calc(100% - ${rowIndent}px)`,
                    }}
                    className="relative flex h-7 items-center rounded-lg px-2.5 text-left text-sm text-muted-foreground/70 hover:bg-accent/30 hover:text-foreground"
                  >
                    <ThreadTreeGuide last railLit={false} branchLit={false} branchY={14} />
                    {entry.count} nested
                  </button>
                );
              }
              const lastChild = entry.lastChild;
              const active = props.activeThreadId === thread.id;
              const pathMark = threadPathMark(thread.id);
              const helpers = sidebarHelpers.get(thread.id) ?? [];
              let workingHelpers = 0;
              let waitingHelpers = 0;
              for (const helper of helpers) {
                const helperAttention = deriveThreadAttention(helper);
                if (helperAttention?.spin) workingHelpers++;
                else if (helperAttention) waitingHelpers++;
              }
              const helperLabel =
                waitingHelpers > 0
                  ? `${waitingHelpers} sub-agent${waitingHelpers === 1 ? "" : "s"} need${waitingHelpers === 1 ? "s" : ""} you`
                  : workingHelpers > 0
                    ? `${workingHelpers} sub-agent${workingHelpers === 1 ? "" : "s"} working`
                    : null;
              let folderMetadata: {
                branch: string | null;
                pr: string | null;
                agent: string;
              } | null = null;
              if (multiline) {
                const currentPr = resolveThreadCurrentPullRequestLink(thread.pullRequests ?? []);
                const projectStatus = projectGitStatusQuery.data;
                const prNumber =
                  currentPr?.number ??
                  thread.linkedPullRequest?.number ??
                  (thread.branch && !thread.worktreePath && projectStatus?.branch === thread.branch
                    ? projectStatus.pr?.number
                    : undefined);
                const instanceId = thread.modelSelection.instanceId;
                const provider = isPrimaryEnvironment(props.project.environmentId)
                  ? serverConfig?.providers.find((item) => item.instanceId === instanceId)
                  : undefined;
                folderMetadata = {
                  branch: thread.branch,
                  pr: prNumber === undefined ? null : t("PR #{number}", { number: prNumber }),
                  agent: provider ? resolveProviderInstanceDisplayName(provider) : instanceId,
                };
              }
              const isRenaming =
                renamingThread?.id === thread.id &&
                renamingThread.environmentId === thread.environmentId;
              return (
                <AgentsThreadRow
                  key={JSON.stringify([projectKey, thread.id])}
                  groupName={groupForThread(groups, thread.id)}
                  selected={selectedIds.has(thread.id)}
                  cachedBranch={projectGitStatusQuery.data?.branch}
                  thread={thread}
                  section={section}
                  first={first}
                  depth={depth}
                  lastChild={lastChild}
                  active={active}
                  projectFolderLayout={projectFolderLayout}
                  inProjectFolder={inProjectFolder}
                  multiline={multiline}
                  rowIndent={rowIndent}
                  helperLabel={helperLabel}
                  waitingHelpers={waitingHelpers}
                  deviceSharingAvailable={deviceSharingAvailable}
                  scratchRoot={scratchRoot}
                  remoteMachineLabel={remoteMachineLabel}
                  collapsed={collapsed}
                  snoozePresets={snoozePresets}
                  renamingInputRef={renamingInputRef}
                  renamingCommittedRef={renamingCommittedRef}
                  canBlurCommitRef={canBlurCommitRef}
                  actions={actions}
                  project={props.project}
                  childCount={entry.childCount}
                  childrenCollapsed={entry.collapsed}
                  snoozedCount={section === "snoozed" && first ? snoozedCount : 0}
                  familyBar={pathMark.familyBar}
                  railLit={pathMark.railLit}
                  elbowLit={pathMark.elbowLit}
                  folderAgent={folderMetadata?.agent}
                  folderPr={folderMetadata?.pr}
                  folderBranch={folderMetadata?.branch}
                  isRenaming={isRenaming}
                  renamingTitle={isRenaming ? renamingTitle : ""}
                  menuOpen={openThreadMenuId === thread.id}
                  threadIsSnoozed={isSnoozed(thread, lifecycleNow)}
                  activeReorderEnabled={activeReorderEnabled}
                  canMoveActiveUp={
                    section === "active" &&
                    depth === 0 &&
                    (activeReorderState.availability.get(thread.id)?.canMoveUp ?? false)
                  }
                  canMoveActiveDown={
                    section === "active" &&
                    depth === 0 &&
                    (activeReorderState.availability.get(thread.id)?.canMoveDown ?? false)
                  }
                />
              );
            })}
            {!normalizedThreadSearch &&
              view === "current" &&
              (projectFolderLayout ? settledShelfOpen : showSettledView) &&
              (olderHistory.hasMore || olderHistory.loading || olderHistory.error) && (
                <div className="p-2">
                  {olderHistory.error && (
                    <p role="alert" className="text-xs text-destructive">
                      {olderHistory.error}
                    </p>
                  )}
                  <button
                    type="button"
                    className="min-h-8 w-full rounded-lg border border-border px-2 text-xs"
                    disabled={olderHistory.loading}
                    onClick={olderHistory.error ? olderHistory.retry : olderHistory.loadMore}
                  >
                    {olderHistory.loading
                      ? "Loading older tasks…"
                      : olderHistory.error
                        ? "Retry older tasks"
                        : `Load older tasks (${olderHistory.unloaded} remaining)`}
                  </button>
                </div>
              )}
          </div>
        </ScrollArea>
        {props.active && !collapsed && projectEnvironmentId && (
          <SidebarTriageDropTargets
            environmentId={projectEnvironmentId}
            projectId={props.project.id}
            roots={roots}
            dispatch={(thread, action) => {
              setDraggedPinnedThreadId(null);
              setDraggedActiveThread(null);
              return dispatchLifecycle(thread, action);
            }}
          />
        )}
        {props.active && !collapsed && projectEnvironmentId && (
          <SidebarHostPressure
            environmentId={projectEnvironmentId}
            label={projectConfig?.environment.label || remoteMachineLabel || t("Local machine")}
          />
        )}
        {workingCount > 0 && (
          <div className="shrink-0 border-t border-border/50 px-2 py-1">
            <button
              type="button"
              aria-pressed={showingWorking}
              onClick={() => setWorkingProject(showingWorking ? null : projectKey)}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent/50 aria-pressed:text-foreground"
            >
              <ZapIcon aria-hidden="true" className="size-3.5" />
              {t("Working")}
              <span className="ml-auto tabular-nums">{workingCount}</span>
              {showingWorking ? (
                <ChevronDownIcon aria-hidden="true" className="size-3.5" />
              ) : (
                <ChevronUpIcon aria-hidden="true" className="size-3.5" />
              )}
            </button>
          </div>
        )}
        {!projectFolderLayout && activeTaskView && snoozedCount > 0 && (
          <div className={cn("shrink-0 border-t border-border/50", collapsed ? "p-1.5" : "p-2")}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={`Open ${snoozedCount} snoozed thread${snoozedCount === 1 ? "" : "s"}`}
                    onClick={() => setShowSnoozedView(true)}
                    className={cn(
                      "flex items-center rounded-xl border border-border/50 bg-muted/25 text-muted-foreground transition-all hover:border-border hover:bg-accent/45 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      collapsed
                        ? "size-9 justify-center"
                        : "w-full justify-between px-3 py-2.5 shadow-sm",
                    )}
                  />
                }
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Clock3Icon aria-hidden="true" className="size-4 shrink-0" />
                  {!collapsed && (
                    <>
                      <span className="text-xs font-semibold">Snoozed</span>
                      <span className="rounded-full bg-background/80 px-1.5 py-0.5 text-[10px] font-semibold">
                        {snoozedCount}
                      </span>
                    </>
                  )}
                </span>
                {!collapsed && <ChevronUpIcon aria-hidden="true" className="size-3.5" />}
              </TooltipTrigger>
              <TooltipPopup side={collapsed ? "right" : "top"}>Open snoozed threads</TooltipPopup>
            </Tooltip>
          </div>
        )}
        {collapsed && view === "current" && showSnoozedView && (
          <div className="shrink-0 border-t border-border/50 p-1.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label="Back to active threads"
                    onClick={() => setShowSnoozedView(false)}
                    className="flex size-9 items-center justify-center rounded-xl border border-border/50 bg-muted/25 text-muted-foreground transition-colors hover:bg-accent/45 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                }
              >
                <ArrowLeftIcon aria-hidden="true" className="size-4" />
              </TooltipTrigger>
              <TooltipPopup side="right">Back to active threads</TooltipPopup>
            </Tooltip>
          </div>
        )}
      </div>

      {/* ── Main content ── */}
      <div
        data-wallpaper-shell="chat-area"
        onPointerDownCapture={drawer ? closeDrawer : undefined}
        onFocusCapture={drawer ? closeDrawer : undefined}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
          drawer && !overlayMode && "ml-[52px]",
        )}
      >
        <AgentBackground threadId={props.activeThreadId} projectId={props.project.id}>
          {props.children}
        </AgentBackground>
      </div>

      {threadToShare && (
        <PeerThreadShareDialog
          threadId={threadToShare.id}
          title={threadToShare.title}
          runtimeMode={threadToShare.runtimeMode}
          onClose={() => setShareThreadId(null)}
        />
      )}
      <ThreadHandoffDialog />
      <AlertDialog
        open={threadToPromote !== null}
        onOpenChange={(open) => {
          if (!open && !promoteThread.isPending) setThreadToPromote(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Create project from thread?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {threadToPromote
                ? t(
                    "The folder, branch, and history for “{title}” stay in place. Other conversations using this folder will join the project.",
                    { title: threadToPromote.title },
                  )
                : null}
            </AlertDialogDescription>
            {promoteThread.error && (
              <p role="alert" className="text-sm text-destructive">
                {promoteThread.error.message}
              </p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              render={<Button variant="outline" disabled={promoteThread.isPending} />}
            >
              {t("Cancel")}
            </AlertDialogClose>
            <Button
              disabled={promoteThread.isPending}
              onClick={() => {
                if (threadToPromote) promoteThread.mutate(threadToPromote);
              }}
            >
              {promoteThread.isPending ? t("Creating project…") : t("Create project")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {/* ── Delete confirmation dialog ── */}
      <AlertDialog
        open={threadPendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) closeDeleteDialog();
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete thread?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {threadPendingDelete
                ? t('"{title}" will be removed and its conversation history permanently cleared.', {
                    title: threadPendingDelete.title,
                  })
                : ""}
            </AlertDialogDescription>
            {deleteWorktreePath && (
              <p role="status" className="text-xs leading-relaxed text-muted-foreground">
                {deleteWorktreeStatus}
              </p>
            )}
          </AlertDialogHeader>
          {checkoutId && (
            <label className="flex min-w-0 items-start gap-2 text-sm">
              <Checkbox
                aria-label={t("Also remove the Git worktree")}
                aria-describedby={deleteWorktreePathId}
                checked={removeCheckout}
                onCheckedChange={(checked) =>
                  setSelectedCheckoutId(checked ? checkoutId : undefined)
                }
              />
              <span className="min-w-0">
                {t("Also remove the Git worktree")}
                <span
                  id={deleteWorktreePathId}
                  className="block break-all text-xs text-muted-foreground"
                >
                  {deleteWorktreePath}
                </span>
              </span>
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{t("Cancel")}</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                const target = threadPendingDelete;
                closeDeleteDialog();
                if (target) {
                  void props.onDeleteThread(
                    { ...target, environmentId: deleteEnvironmentId },
                    removeCheckout ? checkoutId : undefined,
                  );
                }
              }}
            >
              {removeCheckout ? t("Delete thread and worktree") : t("Delete thread")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function CodeHostUnavailableView(props: {
  project: Project;
  errorReason: string | null;
  onRetry: () => void;
  onOpenInEditor: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showFilesFallback, setShowFilesFallback] = useState(false);

  const buildCommand = "cd ../tabs-code-oss && npm install && npm run compile";

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(buildCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [buildCommand]);

  const rawReason = props.errorReason ?? getDefaultCodeHostUnavailableMessage();
  const isProjectFolderMissing = props.errorReason?.includes("project folder no longer exists");

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-y-auto bg-background/50">
      <div className="flex min-h-full items-center justify-center p-6 md:p-10">
        <div
          className="relative w-full max-w-2xl overflow-hidden rounded-lg border border-border/70 bg-card/85 p-8 shadow-2xl backdrop-blur-2xl md:p-10"
          style={{ fontFamily: "var(--font-sans)" }}
        >
          {/* Header Icon + Title */}
          <div className="relative mb-6">
            <div className="mb-4 inline-flex size-14 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-primary shadow-sm">
              <CodeIcon className="size-7" />
            </div>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {isProjectFolderMissing
                ? "Project Folder Unavailable"
                : "Code-OSS Runtime Not Available"}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {isProjectFolderMissing
                ? "The configured workspace directory could not be resolved on disk. Verify the directory path or re-run the setup wizard."
                : "The embedded Code-OSS editor runtime has not been compiled for this worktree yet. Build the local runtime or continue working with an external editor."}
            </p>
          </div>

          {/* Copyable Build Command */}
          {!isProjectFolderMissing && (
            <div className="relative mb-6 overflow-hidden rounded-2xl border border-border/60 bg-muted/30 p-3.5 backdrop-blur-sm">
              <div className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <TerminalSquareIcon className="size-3.5 text-muted-foreground/80" />
                  Build Command
                </span>
                <span className="text-[10px] text-muted-foreground/60">One-time setup</span>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border/40 bg-background/80 px-3.5 py-2.5 font-mono text-xs text-foreground">
                <code className="select-all overflow-x-auto whitespace-pre font-mono text-xs">
                  {buildCommand}
                </code>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={handleCopy}
                  className="shrink-0 gap-1.5 rounded-full text-xs font-sans text-muted-foreground hover:text-foreground"
                >
                  {copied ? (
                    <>
                      <CheckIcon className="size-3.5 text-emerald-500" />
                      <span className="text-emerald-500">Copied</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="size-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}

          {/* Unified Action Buttons */}
          <div className="relative flex flex-wrap items-center gap-2.5 pt-1">
            <Button type="button" onClick={props.onOpenInEditor} className="gap-2 rounded-full">
              <ExternalLinkIcon className="size-3.5" />
              Open in External Editor
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={props.onRetry}
              className="gap-2 rounded-full"
            >
              <RefreshCwIcon className="size-3.5" />
              Retry Connection
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => openWelcomeWizard()}
              className="gap-2 rounded-full"
            >
              <CompassIcon className="size-3.5" />
              Open Setup Wizard
            </Button>
          </div>

          {/* Diagnostic Details Disclosure & Workspace Files Fallback */}
          <div className="mt-8 border-t border-border/50 pt-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowDiagnostics((prev) => !prev)}
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground/80 transition-colors hover:text-foreground cursor-pointer"
              >
                {showDiagnostics ? (
                  <ChevronUpIcon className="size-3.5" />
                ) : (
                  <ChevronDownIcon className="size-3.5" />
                )}
                <span>
                  {showDiagnostics ? "Hide diagnostic details" : "Show diagnostic details"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowFilesFallback((prev) => !prev)}
                className="text-xs text-muted-foreground/60 transition-colors hover:text-foreground hover:underline cursor-pointer"
              >
                {showFilesFallback ? "Hide file browser" : "Explore project files"}
              </button>
            </div>

            {showDiagnostics && (
              <div className="mt-3 space-y-2 rounded-xl border border-border/50 bg-muted/20 p-3.5 font-mono text-[11px] text-muted-foreground">
                <div>
                  <span className="font-semibold text-foreground/80">Workspace Root: </span>
                  <span className="break-all">{props.project.cwd}</span>
                </div>
                <div>
                  <span className="font-semibold text-foreground/80">Diagnostic Info: </span>
                  <p className="mt-1 whitespace-pre-wrap break-all rounded bg-background/50 p-2 font-mono text-[10px] text-muted-foreground/90">
                    {rawReason}
                  </p>
                </div>
              </div>
            )}
          </div>

          {showFilesFallback && (
            <div className="mt-6 border-t border-border/50 pt-4">
              <FallbackCodeTool project={props.project} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FallbackCodeTool(props: { project: Project }) {
  const [api, setEnvironmentApi] = useState<Awaited<ReturnType<typeof environmentApi>> | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    void environmentApi(props.project.environmentId).then((next) => {
      if (active) setEnvironmentApi(next);
    });
    return () => {
      active = false;
    };
  }, [props.project.environmentId]);
  const { resolvedTheme } = useTheme();
  const [query, setQuery] = useState("");
  const setCodeFocusedPath = workspaceShellActions.setCodeFocusedPath;
  const codeState = useAtomValue(
    workspaceShellAtom,
    (state) => state.codeStateByProjectId[props.project.id] ?? EMPTY_PROJECT_CODE_TOOL_STATE,
  );
  const trimmedQuery = query.trim();
  const focusedRelativePath = codeState.lastFocusedPath;
  const searchEntriesQuery = useQuery(
    projectSearchEntriesQueryOptions({
      environmentId: props.project.environmentId,
      cwd: props.project.cwd,
      query,
      enabled: trimmedQuery.length > 0,
    }),
  );
  const focusedFileQuery = useQuery(
    projectReadFileQueryOptions({
      environmentId: props.project.environmentId,
      cwd: props.project.cwd,
      relativePath: focusedRelativePath,
      enabled: focusedRelativePath !== null,
    }),
  );

  const focusFilePath = useCallback(
    (relativePath: string | null) => {
      setCodeFocusedPath(props.project.id, relativePath);
    },
    [props.project.id, setCodeFocusedPath],
  );

  const openProjectInEditor = useCallback(async () => {
    if (!api) return;
    await openInPreferredEditor(api, props.project.cwd);
  }, [api, props.project.cwd]);

  const openFileInEditor = useCallback(
    async (relativePath: string) => {
      if (!api) return;
      const targetPath = `${props.project.cwd}/${relativePath}`;
      focusFilePath(relativePath);
      await openInPreferredEditor(api, targetPath);
    },
    [api, focusFilePath, props.project.cwd],
  );

  const previewLines = useMemo(
    () => (focusedFileQuery.data?.contents ?? "").split("\n"),
    [focusedFileQuery.data?.contents],
  );
  const previewMetadata = useMemo(() => {
    const contents = focusedFileQuery.data?.contents ?? "";
    return {
      lineCount: previewLines.length,
      charCount: contents.length,
    };
  }, [focusedFileQuery.data?.contents, previewLines.length]);
  const previewRows = useMemo(
    () =>
      previewLines.map((line, lineIndex) => ({
        id: `${focusedRelativePath ?? "preview"}:${lineIndex + 1}:${line}`,
        number: lineIndex + 1,
        line,
      })),
    [focusedRelativePath, previewLines],
  );
  const previewUnavailable = focusedRelativePath === null;
  const previewErrored = focusedFileQuery.isError;

  return (
    <div className="grid h-full min-h-0 min-w-0 gap-4 p-4 xl:grid-cols-[24rem_minmax(0,1fr)]">
      <Card className="min-h-0 overflow-hidden">
        <CardHeader>
          <CardTitle>Code Workspace</CardTitle>
          <CardDescription>
            The shell is already persisting file handoff and project-root launch state here. A
            future Code-OSS mount can plug into this same surface without changing the workflow.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex min-h-0 flex-col gap-4">
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" size="sm" onClick={() => void openProjectInEditor()}>
              <FolderSearchIcon className="size-3.5" />
              Open Project
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!focusedRelativePath}
              onClick={() => {
                if (!focusedRelativePath) return;
                void openFileInEditor(focusedRelativePath);
              }}
            >
              <ExternalLinkIcon className="size-3.5" />
              Open Focused File
            </Button>
          </div>

          <div className="rounded-2xl border border-border/70 bg-background/70 p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">Workspace Root</div>
                <div className="mt-1 break-all text-muted-foreground">{props.project.cwd}</div>
              </div>
              <Badge variant="outline">Nonce {codeState.navigationNonce}</Badge>
            </div>
            <div className="mt-4 rounded-xl border border-border/60 bg-background/80 p-3">
              <div className="text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">
                Current Handoff
              </div>
              <div className="mt-2 break-all text-sm text-foreground">
                {focusedRelativePath ?? "Waiting for Git or Agents to hand off a file path."}
              </div>
            </div>
          </div>

          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground z-10" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="pl-9"
              placeholder="Search files and folders in this project"
            />
          </div>
          <ScrollArea className="min-h-0 flex-1 rounded-xl border border-border/70">
            <div className="space-y-1 p-2">
              {trimmedQuery.length === 0 ? (
                focusedRelativePath ? (
                  <div className="rounded-xl border border-border/60 bg-background/70 p-2">
                    <div className="px-2 pb-2 text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">
                      Last Focused File
                    </div>
                    <div className="flex items-center gap-2 rounded-lg px-2 py-2">
                      <VscodeEntryIcon
                        pathValue={focusedRelativePath}
                        kind="file"
                        theme={resolvedTheme}
                      />
                      <button
                        type="button"
                        onClick={() => focusFilePath(focusedRelativePath)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-sm font-medium text-foreground">
                          {basenameOfPath(focusedRelativePath)}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {focusedRelativePath}
                        </div>
                      </button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void openFileInEditor(focusedRelativePath)}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-border/80 p-4 text-sm text-muted-foreground">
                    Start typing to search the project tree. When Git or Agents hands a file off to
                    Code, it will appear here too.
                  </div>
                )
              ) : searchEntriesQuery.isLoading ? (
                <div className="px-2 py-3 text-sm text-muted-foreground">Searching...</div>
              ) : searchEntriesQuery.data?.entries.length ? (
                searchEntriesQuery.data.entries.map((entry) => (
                  <div
                    key={entry.path}
                    className={cn(
                      "flex items-center gap-2 rounded-xl border border-transparent px-2 py-2 transition-colors",
                      focusedRelativePath === entry.path && entry.kind === "file"
                        ? "border-primary/40 bg-primary/10"
                        : "hover:border-border/70 hover:bg-accent/50",
                    )}
                  >
                    <VscodeEntryIcon
                      pathValue={entry.path}
                      kind={entry.kind}
                      theme={resolvedTheme}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (entry.kind === "file") {
                          focusFilePath(entry.path);
                        }
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-sm font-medium text-foreground">
                        {basenameOfPath(entry.path)}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{entry.path}</div>
                    </button>
                    <Badge variant="outline" className="shrink-0 capitalize">
                      {entry.kind}
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void openFileInEditor(entry.path)}
                    >
                      <ExternalLinkIcon className="size-3.5" />
                    </Button>
                  </div>
                ))
              ) : (
                <div className="px-2 py-3 text-sm text-muted-foreground">
                  No files matched this query.
                </div>
              )}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>

      <Card className="min-h-0 overflow-hidden">
        <CardHeader className="border-b border-border/70">
          {focusedRelativePath ? (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <CardTitle className="truncate">{basenameOfPath(focusedRelativePath)}</CardTitle>
                <CardDescription className="mt-1 truncate">{focusedRelativePath}</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{previewMetadata.lineCount} lines</Badge>
                <Badge variant="outline">{previewMetadata.charCount} chars</Badge>
              </div>
            </div>
          ) : (
            <>
              <CardTitle>Editor Host Ready</CardTitle>
              <CardDescription>
                Open the project in your preferred editor, or hand a file off here from Git and
                Agents. This is the shell surface Code-OSS will later replace.
              </CardDescription>
            </>
          )}
        </CardHeader>
        <CardContent className="flex min-h-0 flex-col p-0">
          {previewUnavailable ? (
            <div className="flex h-full min-h-0 flex-col items-start justify-center gap-4 px-8 py-10">
              <Badge variant="outline" className="gap-1.5">
                <CodeGlyphIcon className="size-3.5" />
                Code Host
              </Badge>
              <div className="space-y-2">
                <h3 className="text-2xl font-semibold text-foreground">
                  Open a file or hand one off
                </h3>
                <p className="max-w-2xl text-sm text-muted-foreground">
                  Search the project tree on the left, open the whole repo in your preferred editor,
                  or let Git and Agents target this Code workspace with a persisted file path.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => void openProjectInEditor()}>
                  <FolderSearchIcon className="size-3.5" />
                  Open Project
                </Button>
                <Button type="button" variant="outline" onClick={() => setQuery("src")}>
                  <SearchIcon className="size-3.5" />
                  Search Workspace
                </Button>
              </div>
            </div>
          ) : focusedFileQuery.isLoading ? (
            <div className="flex h-full min-h-0 items-center justify-center text-sm text-muted-foreground">
              Loading file preview...
            </div>
          ) : previewErrored ? (
            <div className="flex h-full min-h-0 items-center justify-center px-8 text-sm text-muted-foreground">
              Unable to preview this file here. You can still open it in your preferred editor.
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-border/60 px-4 py-2 text-xs text-muted-foreground">
                <span>Read-only preview</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (!focusedRelativePath) return;
                    void openFileInEditor(focusedRelativePath);
                  }}
                >
                  <PencilIcon className="size-3.5" />
                  Open in Editor
                </Button>
              </div>
              <ScrollArea className="min-h-0 flex-1">
                <div className="font-mono text-xs">
                  {previewRows.map((row) => (
                    <div
                      key={row.id}
                      className="grid grid-cols-[4rem_minmax(0,1fr)] border-b border-border/30 last:border-b-0"
                    >
                      <div className="select-none border-r border-border/40 px-3 py-1.5 text-right text-muted-foreground">
                        {row.number}
                      </div>
                      <pre className="overflow-x-auto px-4 py-1.5 whitespace-pre-wrap break-words text-foreground">
                        {row.line.length > 0 ? row.line : " "}
                      </pre>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** What the editor region shows while the Code workbench is being brought up. */
function CodeWorkbenchSkeleton(props: { error: string | null }) {
  const rows = [72, 55, 88, 40, 64, 30, 78, 52, 66, 36, 58];
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-0 z-30 flex overflow-hidden bg-background"
    >
      <div className="hidden w-56 shrink-0 flex-col gap-2 border-r border-border/60 p-3 sm:flex">
        {[60, 80, 48, 70, 54, 66].map((width, index) => (
          <div
            key={index}
            className="h-2.5 animate-pulse rounded bg-muted"
            style={{ width: `${width}%`, animationDelay: `${index * 90}ms` }}
          />
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 px-3">
          <div className="h-4 w-24 animate-pulse rounded bg-muted" />
          <div className="h-4 w-20 animate-pulse rounded bg-muted/60" />
        </div>
        <div className="relative flex-1 p-5">
          <div className="flex flex-col gap-2.5">
            {rows.map((width, index) => (
              <div
                key={index}
                className="h-2.5 animate-pulse rounded bg-muted/70"
                style={{ width: `${width}%`, animationDelay: `${index * 70}ms` }}
              />
            ))}
          </div>
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="rounded-2xl border border-border/70 bg-background/90 px-5 py-4 text-sm text-muted-foreground shadow-lg backdrop-blur-sm">
              {props.error ?? "Building your editor…"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

let cachedDesktopCodeHostState: DesktopCodeHostState | null = null;

function DesktopCodeTool(props: { project: Project }) {
  const t = useT();
  const aiProvider = useSettings((s) => s.aiProvider ?? "copilot");
  const api = readNativeApi();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const scheduleBoundsRef = useRef<(() => void) | null>(null);
  const [codeHostState, setCodeHostState] = useState<DesktopCodeHostState | null>(
    cachedDesktopCodeHostState,
  );
  const [hostReady, setHostReady] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [menuBackdrop, setMenuBackdrop] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const codeState = useAtomValue(
    workspaceShellAtom,
    (state) => state.codeStateByProjectId[props.project.id] ?? EMPTY_PROJECT_CODE_TOOL_STATE,
  );
  // Native-chrome state pushed from the embedded workbench through the desktop
  // bridge (the integration extension reports view/panel/scm state over the
  // loopback control channel). Clicks forward allowlisted workbench commands.
  const chromeState = useAtomValue(
    workspaceShellAtom,
    (state) => state.codeChromeStateByProjectId?.[props.project.id] ?? DEFAULT_CODE_CHROME_STATE,
  );
  const projectId = props.project.id;
  // Native AI side chat (Antigravity-style): a compact embed of the project's
  // Agents chat docked to the right of the editor, toggled from the header. It
  // replaces VS Code's secondary sidebar / GitHub Copilot panel (which is hidden
  // in the embed). A lightweight quick-chat — its own resizable width, a thread
  // history switcher and a new-thread button; the full Agents tab stays the place
  // for everything else.
  // Side chat open-state + selected thread are persisted per project in the
  // workspace store (not local component state), so switching tools/projects —
  // which unmounts this Code tool — keeps the side chat open on the same running
  // thread instead of resetting and "losing" the in-flight task. The thread is
  // an override so switching/creating from the side chat doesn't navigate the
  // whole app (the full Agents tab is route-driven; this isn't).
  const sideChatOpen = codeState.sideChatOpen;
  const sideChatThreadIdOverride = codeState.sideChatThreadId;
  const setSideChatOpenStore = workspaceShellActions.setSideChatOpen;
  const setSideChatThreadStore = workspaceShellActions.setSideChatThread;
  const setSideChatOpen = useCallback(
    (open: boolean) => setSideChatOpenStore(projectId, open),
    [projectId, setSideChatOpenStore],
  );
  const setSideChatThreadIdOverride = useCallback(
    (threadId: ThreadId | null) => setSideChatThreadStore(projectId, threadId),
    [projectId, setSideChatThreadStore],
  );
  const [sideChatWidth, setSideChatWidth] = useState(() => {
    const saved = Number(window.localStorage?.getItem("tabs.sideChatWidth"));
    return Number.isFinite(saved) && saved >= 300 ? Math.min(saved, 760) : 380;
  });
  const sideChatWidthRef = useRef(sideChatWidth);
  sideChatWidthRef.current = sideChatWidth;
  const [isResizingSideChat, setIsResizingSideChat] = useState(false);
  const rememberedThreadId = useAtomValue(
    workspaceShellAtom,
    (state) => state.session.rememberedThreadIdByProjectId[projectId] ?? null,
  );
  // Select the stable threads array, then derive the sorted project list in a
  // memo. Deriving INSIDE the selector would return a new array on every
  // getSnapshot, which makes useSyncExternalStore re-render infinitely
  // ("Maximum update depth exceeded").
  const allThreads = useAtomValue(threadsAtom);
  const projectThreads = useMemo(
    () => sortProjectThreads(allThreads.filter((thread) => thread.projectId === projectId)),
    [allThreads, projectId],
  );
  const defaultSideChatThread = useMemo(
    () => resolveProjectAgentThread(projectId, allThreads, rememberedThreadId),
    [allThreads, projectId, rememberedThreadId],
  );
  const [showSideChatHistory, setShowSideChatHistory] = useState(false);
  // The thread the side chat renders: the user's explicit pick (which may be a
  // brand-new DRAFT thread not yet in `projectThreads`) else the project default.
  // Render by id directly so a freshly created draft shows immediately (the "+").
  const sideChatThreadId = sideChatThreadIdOverride ?? defaultSideChatThread?.id ?? null;
  const sideChatThreadTitle =
    projectThreads.find((thread) => thread.id === sideChatThreadId)?.title ||
    (sideChatThreadId ? t("New chat") : t("Chat"));

  // Fix 1: Auto-create a thread when side chat opens with no thread
  useEffect(() => {
    if (!sideChatOpen) return;
    if (sideChatThreadId) return; // already has a thread

    const { getDraftThreadByProjectId, setProjectDraftThreadId } = composerDraftActions;

    // Get existing draft thread for this project, or create one
    const existingDraft = getDraftThreadByProjectId(projectId);
    if (existingDraft) {
      setSideChatThreadIdOverride(existingDraft.threadId);
    } else {
      const nextThreadId = newThreadId();
      setProjectDraftThreadId(projectId, nextThreadId, {
        createdAt: new Date().toISOString(),
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
      });
      setSideChatThreadIdOverride(nextThreadId);
    }
  }, [sideChatOpen, sideChatThreadId, projectId, setSideChatThreadIdOverride]);

  // Fix 3: Bounds update when side chat opens/closes/resizes
  useEffect(() => {
    scheduleBoundsRef.current?.();
  }, [sideChatOpen, sideChatWidth]);

  // Drag-to-resize the side chat from its left edge (BrowserView follows via the
  // bounds ResizeObserver). Persist the chosen width across sessions.
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    };
  }, []);

  const startSideChatResize = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sideChatWidthRef.current;
    // Mount the resize overlay → the BrowserView hides → pointer events flow to
    // the window even as the cursor crosses the editor area while widening.
    setIsResizingSideChat(true);

    if (dragCleanupRef.current) {
      dragCleanupRef.current();
    }

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.min(760, Math.max(300, startWidth + (startX - moveEvent.clientX)));
      setSideChatWidth(next);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const onUp = () => {
      cleanup();
      window.localStorage?.setItem("tabs.sideChatWidth", String(sideChatWidthRef.current));
      setIsResizingSideChat(false);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);
  const onNewSideChatThread = useCallback(() => {
    const { setProjectDraftThreadId } = composerDraftActions;
    const nextThreadId = newThreadId();
    setProjectDraftThreadId(projectId, nextThreadId, {
      createdAt: new Date().toISOString(),
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: DEFAULT_INTERACTION_MODE,
    });
    setSideChatThreadIdOverride(nextThreadId);
    setShowSideChatHistory(false);
  }, [projectId, setSideChatThreadIdOverride]);
  const runCodeCommand = useCallback(
    (commandId: string) => {
      const targetItem = CODE_ACTIVITY_ITEMS.find((item) => item.commandId === commandId);
      const targetCustomItem = chromeState.activityBarItems?.find(
        (item) => item.commandId === commandId,
      );
      const matchedViewId = targetItem?.id ?? targetCustomItem?.id ?? null;
      if (matchedViewId) {
        workspaceShellActions.setCodeChromeState(projectId, (curr: CodeChromeState) => ({
          ...curr,
          activeViewId: matchedViewId,
        }));
      }
      void window.desktopBridge?.runCodeCommand(projectId, commandId).catch(() => undefined);
    },
    [projectId, chromeState.activityBarItems],
  );

  const updateCodeRailPresentation = useCallback(
    (presentation: CodeRailPresentation) => {
      if (!hostReady) return;
      void window.desktopBridge
        ?.runCodeCommand(projectId, CODE_CHROME_COMMANDS.railPresentation, presentation)
        .catch(() => undefined);
    },
    [hostReady, projectId],
  );

  const toggleCodeAssistant = useCodeAssistantPanels({
    provider: aiProvider,
    hostReady,
    sideChatOpen,
    setSideChatOpen,
    runCommand: runCodeCommand,
  });
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.getCodeChromeState) {
      return;
    }
    let cancelled = false;
    void bridge
      .getCodeChromeState({ projectId })
      .then((state) => {
        if (!cancelled && state) {
          workspaceShellActions.setCodeChromeState(projectId, state);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const openProjectInEditor = useCallback(async () => {
    if (!api) return;
    await openInPreferredEditor(api, props.project.cwd);
  }, [api, props.project.cwd]);
  const shouldUseFallbackTool =
    codeHostState !== null && (!codeHostState.available || hostError !== null);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) {
      setCodeHostState(DEFAULT_DESKTOP_CODE_HOST_STATE);
      return;
    }
    let cancelled = false;
    void bridge
      .getCodeHostState()
      .then((state) => {
        cachedDesktopCodeHostState = state;
        if (!cancelled) {
          setCodeHostState(state);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCodeHostState(DEFAULT_DESKTOP_CODE_HOST_STATE);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [retryNonce]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge || !codeHostState?.available) {
      setHostReady(false);
      return;
    }

    let cancelled = false;
    let cancelStartupWait: (() => void) | undefined;
    setHostReady(false);
    setHostError(null);
    void bridge
      .ensureCodeSession({
        projectId: props.project.id,
        workspaceRoot: props.project.cwd,
      })
      .then(async () => {
        let hostNode = hostRef.current;
        if (!hostNode) {
          await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
          hostNode = hostRef.current;
        }
        if (cancelled) return;
        if (!hostNode) {
          throw new Error("The Code workbench host is unavailable.");
        }

        const host = hostNode;
        if (isUnderStartupTransform(host)) {
          // StartupShell dispatches resize once the workspace reaches its final position.
          await new Promise<void>((resolve) => {
            const finish = () => {
              window.removeEventListener("resize", onResize);
              cancelStartupWait = undefined;
              resolve();
            };
            const onResize = () => {
              if (!isUnderStartupTransform(host)) finish();
            };
            cancelStartupWait = finish;
            window.addEventListener("resize", onResize);
          });
        }
        if (cancelled) return;

        const cssZoom = parseFloat(document.documentElement.style.zoom) || 1;
        const rect = host.getBoundingClientRect();
        await bridge.setCodeBounds({
          projectId: props.project.id,
          x: rect.x * cssZoom,
          y: rect.y * cssZoom,
          width: rect.width * cssZoom,
          height: rect.height * cssZoom,
          visible: rect.width > 0 && rect.height > 0,
        });
        if (cancelled) return;
        await bridge.activateCodeSession({
          projectId: props.project.id,
        });
      })
      .then(() => {
        if (!cancelled) {
          setHostReady(true);
          // The desktop bridge guarantees only that the host session is ready.
          // Workbench, integration-extension, and optional-extension readiness
          // require distinct native signals and must not be fabricated here.
          markStartupStage("code-host-session-ready");
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setHostReady(false);
          setHostError(
            error instanceof Error
              ? error.message
              : "Failed to start the local Code-OSS runtime for this project.",
          );
        }
      });

    return () => {
      cancelled = true;
      cancelStartupWait?.();
      // Do not hide here. React Strict Mode and Fast Refresh run effect cleanup
      // while the Code tool is still active; hiding aborts the custom-protocol
      // navigation and leaves an empty workbench. WorkspaceShell's active-tool
      // effect is the single owner of hiding when the user truly leaves Code.
    };
  }, [codeHostState?.available, props.project.cwd, props.project.id, retryNonce]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge || !codeHostState?.available || !codeState.lastFocusedPath) {
      return;
    }
    void bridge
      .openCodeFile({
        projectId: props.project.id,
        relativePath: codeState.lastFocusedPath,
        navigationNonce: codeState.navigationNonce,
        ...(typeof codeState.lastFocusedLineNumber === "number" &&
        codeState.lastFocusedLineNumber > 0
          ? { lineNumber: codeState.lastFocusedLineNumber }
          : {}),
      })
      .catch(() => undefined);
  }, [
    codeHostState?.available,
    codeState.lastFocusedPath,
    codeState.lastFocusedLineNumber,
    codeState.navigationNonce,
    props.project.id,
  ]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    const hostNode = hostRef.current;
    if (!bridge || !codeHostState?.available || !hostNode) {
      return;
    }

    let frameId = 0;
    let lastSignature = "";
    const publishBounds = () => {
      frameId = 0;
      if (isUnderStartupTransform(hostNode)) return;
      const cssZoom =
        (typeof document !== "undefined" && parseFloat(document.documentElement.style.zoom)) || 1.0;
      const rect = hostNode.getBoundingClientRect();
      const nextBounds = {
        projectId: props.project.id,
        x: rect.x * cssZoom,
        y: rect.y * cssZoom,
        width: rect.width * cssZoom,
        height: rect.height * cssZoom,
        visible: rect.width > 0 && rect.height > 0,
      };
      const signature = [
        nextBounds.projectId,
        Math.round(nextBounds.x),
        Math.round(nextBounds.y),
        Math.round(nextBounds.width),
        Math.round(nextBounds.height),
        nextBounds.visible ? "1" : "0",
      ].join(":");
      if (signature === lastSignature) {
        return;
      }
      lastSignature = signature;
      void bridge.setCodeBounds(nextBounds).catch(() => undefined);
    };
    const scheduleBounds = () => {
      if (frameId !== 0) {
        return;
      }
      frameId = window.requestAnimationFrame(publishBounds);
    };

    scheduleBoundsRef.current = scheduleBounds;

    const resizeObserver = new ResizeObserver(() => {
      scheduleBounds();
    });
    resizeObserver.observe(hostNode);
    window.addEventListener("resize", scheduleBounds);
    window.addEventListener("tabs-zoom-change", scheduleBounds);
    scheduleBounds();

    return () => {
      scheduleBoundsRef.current = null;
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleBounds);
      window.removeEventListener("tabs-zoom-change", scheduleBounds);
      if (frameId !== 0) {
        window.cancelAnimationFrame(frameId);
      }
      void bridge
        .setCodeBounds({
          projectId: props.project.id,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        })
        .catch(() => undefined);
    };
  }, [codeHostState?.available, props.project.id]);

  useNativeSurfaceOverlaySuspension({
    enabled: Boolean(window.desktopBridge && codeHostState?.available),
    surfaceReady: hostReady,
    ignoreSettingsLayer: Boolean(window.desktopBridge?.setCodeSettingsOpen),
    backdropHost: hostRef,
    captureBackdrop: () =>
      window.desktopBridge!.captureCodeSession({ projectId: props.project.id }),
    onSuspend: () => {
      void window.desktopBridge?.hideCodeSession().catch(() => undefined);
    },
    onResume: () => {
      return window.desktopBridge
        ?.activateCodeSession({
          projectId: props.project.id,
        })
        .catch(() => undefined);
    },
  });

  if (shouldUseFallbackTool) {
    return (
      <CodeHostUnavailableView
        project={props.project}
        errorReason={hostError ?? codeHostState?.reason ?? null}
        onRetry={() => {
          setHostError(null);
          setHostReady(false);
          setRetryNonce((n) => n + 1);
        }}
        onOpenInEditor={() => void openProjectInEditor()}
      />
    );
  }

  const handleCodeMenuOpenChange = async (open: boolean) => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    if (open) {
      const snapshot = await bridge.captureCodeSession({ projectId }).catch(() => null);
      setMenuBackdrop(snapshot);
      await bridge.hideCodeSession().catch(() => undefined);
      return;
    }
    await bridge.activateCodeSession({ projectId }).catch(() => undefined);
    setMenuBackdrop(null);
  };

  return (
    <div
      className="code-workspace flex h-full min-h-0 min-w-0 flex-col bg-background"
      data-modal-open={chromeState.modalOpen === true ? "true" : undefined}
      style={
        {
          "--code-sidechat-width": `${sideChatOpen && aiProvider === "tabs" ? sideChatWidth : 0}px`,
        } as React.CSSProperties
      }
    >
      <CodeHeaderBar
        modalOpen={chromeState.modalOpen === true}
        workspaceName={props.project.name}
        activeFilePath={
          chromeState.activeFilePath !== undefined
            ? chromeState.activeFilePath
            : (chromeState.openTabs?.find((tab) => tab.active)?.filePath ??
              codeState.lastFocusedPath)
        }
        branch={chromeState.branch}
        panelOpen={chromeState.panelOpen}
        panelMaximized={chromeState.panelMaximized}
        sideChatOpen={aiProvider === "tabs" ? sideChatOpen : undefined}
        sideChatLabel={
          aiProvider === "copilot" ? "Toggle GitHub Copilot chat" : "Toggle Tabs AI chat"
        }
        onToggleSideChat={toggleCodeAssistant}
        onRunCommand={runCodeCommand}
        onMenuOpenChange={handleCodeMenuOpenChange}
      />
      <div className="code-workspace-body flex min-h-0 min-w-0 flex-1">
        <CodeActivityRail
          workspaceId={projectId}
          onPresentationChange={updateCodeRailPresentation}
          chromeState={chromeState}
          onApplicationMenuOpenChange={handleCodeMenuOpenChange}
          onRunCommand={runCodeCommand}
        />
        {/* Code-OSS owns the editor workbench inside this host region while Tabs
            owns the stable outer navigation and workspace toolbar. */}
        <div className="relative min-h-0 min-w-0 flex-1">
          <div ref={hostRef} className="absolute inset-0 min-h-0 min-w-0 bg-background" />
          {menuBackdrop ? (
            <img
              src={menuBackdrop}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 size-full select-none"
            />
          ) : null}
          {!hostReady ? <CodeWorkbenchSkeleton error={hostError} /> : null}
        </div>
        {sideChatOpen && aiProvider === "tabs" ? (
          <aside
            inert={chromeState.modalOpen === true}
            style={{ width: sideChatWidth }}
            className="relative flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-border/70 bg-background text-foreground"
          >
            {/* Drag-to-resize handle on the chat's left edge. */}
            <div
              onPointerDown={startSideChatResize}
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Resize chat")}
              className="absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize hover:bg-primary/40"
            />
            {/* Compact header: current thread, a history toggle (opens a full
                in-panel thread list), and new thread. Threads are shared with the
                Agents tab (same store), so anything started here shows there too. */}
            <header className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 pl-3 pr-1.5">
              <AssistantBubbleIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {showSideChatHistory ? t("History") : sideChatThreadTitle}
              </span>
              <button
                type="button"
                aria-label={t("Thread history")}
                aria-pressed={showSideChatHistory}
                onClick={() => setShowSideChatHistory((open) => !open)}
                className={cn(
                  "flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  showSideChatHistory && "bg-accent text-foreground",
                )}
              >
                <HistoryIcon className="size-4" />
              </button>
              <button
                type="button"
                aria-label={t("New chat thread")}
                onClick={() => void onNewSideChatThread()}
                className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <PlusIcon className="size-4" />
              </button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col">
              {showSideChatHistory ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                  {(() => {
                    const sideChatThreads = projectThreads;
                    if (sideChatThreads.length === 0) {
                      return (
                        <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                          {t("No threads yet. Hit + to start one.")}
                        </div>
                      );
                    }
                    return sideChatThreads.map((thread) => (
                      <button
                        key={thread.id}
                        type="button"
                        onClick={() => {
                          setSideChatThreadIdOverride(thread.id);
                          setShowSideChatHistory(false);
                        }}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                          thread.id === sideChatThreadId
                            ? "bg-accent/60 text-foreground"
                            : "text-muted-foreground",
                        )}
                      >
                        <AssistantBubbleIcon className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">
                          {thread.title || t("Untitled")}
                        </span>
                      </button>
                    ));
                  })()}
                </div>
              ) : sideChatThreadId ? (
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center text-muted-foreground">
                      <MercuryChromeLoader size={80} />
                    </div>
                  }
                >
                  <ChatView
                    key={sideChatThreadId}
                    {...(props.project.environmentId
                      ? { environmentId: props.project.environmentId }
                      : {})}
                    threadId={sideChatThreadId}
                    compact
                    onRequestThread={setSideChatThreadIdOverride}
                  />
                </Suspense>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                  <AssistantBubbleIcon className="size-6 text-muted-foreground" />
                  <div className="text-sm font-medium text-foreground">{t("No chat yet")}</div>
                  <div className="text-xs text-muted-foreground">
                    {t("Hit + to start a thread, or open one from history.")}
                  </div>
                </div>
              )}
            </div>
          </aside>
        ) : null}
      </div>
      {isResizingSideChat ? (
        <div data-slot="code-resize-overlay" className="fixed inset-0 z-50 cursor-col-resize" />
      ) : null}
    </div>
  );
}

function CodeTool(props: { project: Project }) {
  if (window.desktopBridge && isPrimaryEnvironment(props.project.environmentId)) {
    return <DesktopCodeTool project={props.project} />;
  }

  return <FallbackCodeTool project={props.project} />;
}

function readInitialGitWorkspaceMode(): GitWorkspaceMode {
  if (typeof window === "undefined") return "basic";
  const value = window.localStorage.getItem(GIT_WORKSPACE_MODE_STORAGE_KEY);
  return value === "advanced" ? "advanced" : "basic";
}

function emitGitWorkspaceTelemetry(
  event:
    | "git_mode_switched"
    | "git_mode_auto_switched"
    | "git_basic_primary_action_executed"
    | "git_advanced_action_executed"
    | "git_action_cancelled_confirm_dialog"
    | "git_advanced_drawer_opened"
    | "git_terminal_dock_toggled",
  detail?: Record<string, unknown>,
) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("tabs:git-telemetry", {
      detail: {
        event,
        ...detail,
      },
    }),
  );
}

function GitTool(props: {
  project: Project;
  activeThreadId: ThreadId | null;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  onOpenAgents: () => void | Promise<void>;
  onCreateAgentsThread: () => void | Promise<void>;
  onRunGitHubLogin: () => void | Promise<void>;
  onOpenFileInCode: (relativePath: string) => void;
  onDispatchRelease: (version: string, branch: string) => void;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const {
    project,
    activeThreadId,
    terminalAvailable,
    terminalOpen,
    onToggleTerminal,
    onOpenAgents,
    onCreateAgentsThread,
    onRunGitHubLogin,
    onOpenFileInCode,
    onDispatchRelease,
  } = props;
  const [api, setGitEnvironmentApi] = useState<Awaited<ReturnType<typeof environmentApi>> | null>(
    null,
  );
  useEffect(() => {
    let active = true;
    void environmentApi(project.environmentId).then((next) => {
      if (active) setGitEnvironmentApi(next);
    });
    return () => {
      active = false;
    };
  }, [project.environmentId]);
  const keybindings = useKeybindings();
  const queryClient = useQueryClient();
  const gitStatusQuery = useQuery(gitStatusQueryOptions(project.cwd, project.environmentId));
  const gitEnvironmentQuery = useQuery(
    gitEnvironmentQueryOptions(project.cwd, project.environmentId),
  );
  const branchesQuery = useQuery(gitBranchesQueryOptions(project.cwd, project.environmentId));
  const gitInitMutation = useMutation(
    gitInitMutationOptions({
      cwd: project.cwd,
      queryClient,
      environmentId: project.environmentId,
    }),
  );
  const historyQuery = useQuery(
    gitHistoryQueryOptions({
      cwd: project.cwd,
      limit: 40,
      environmentId: project.environmentId,
    }),
  );
  const stashQuery = useQuery(gitStashListQueryOptions(project.cwd, project.environmentId));
  const [branchDraft, setBranchDraft] = useState("");
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const [createBranchName, setCreateBranchName] = useState("");
  const [commitToolSha, setCommitToolSha] = useState("");
  const [tagNameDraft, setTagNameDraft] = useState("");
  const [releaseDialogOpen, setReleaseDialogOpen] = useState(false);
  const [releaseVersion, setReleaseVersion] = useState("");
  // The branch the release workflow runs from (release.yml `--ref`). Defaults to
  // the current branch when the dialog opens; editable so you can cut a release
  // from any local branch.
  const [releaseBranch, setReleaseBranch] = useState("");
  const [branchToolsTarget, setBranchToolsTarget] = useState("");
  const [branchToolsSearch, setBranchToolsSearch] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [operationBranch, setOperationBranch] = useState("");
  const [operationBranchSearch, setOperationBranchSearch] = useState("");
  const [upstreamSelection, setUpstreamSelection] = useState("");
  const [upstreamSearch, setUpstreamSearch] = useState("");
  const [stashMessage, setStashMessage] = useState("");
  const [branchManagerOpen, setBranchManagerOpen] = useState(false);
  const [advancedActionsOpen, setAdvancedActionsOpen] = useState(false);
  const [stashPanelOpen, setStashPanelOpen] = useState(false);
  const [gitWorkspaceMode, setGitWorkspaceMode] = useState<GitWorkspaceMode>(() =>
    readInitialGitWorkspaceMode(),
  );
  const [gitTaskInFlight, setGitTaskInFlight] = useState<string | null>(null);
  const [discardAllConfirmOpen, setDiscardAllConfirmOpen] = useState(false);
  const [discardAllConfirmText, setDiscardAllConfirmText] = useState("");
  const [deleteBranchConfirmOpen, setDeleteBranchConfirmOpen] = useState(false);
  const [deleteBranchConfirmText, setDeleteBranchConfirmText] = useState("");
  const [resolverFilePath, setResolverFilePath] = useState<string | null>(null);
  const [resolverMode, setResolverMode] = useState<GitConflictResolverMode>("manual");
  const [resolverDraft, setResolverDraft] = useState("");
  const [resolverDirty, setResolverDirty] = useState(false);
  const [aiConflictState, setAiConflictState] = useState<GitAiConflictState>({
    status: "idle",
    userMessageId: null,
    sourceMessageId: null,
    proposal: null,
    error: null,
  });
  const gitToolState = useAtomValue(
    workspaceShellAtom,
    (state) => state.gitStateByProjectId[project.id] ?? EMPTY_PROJECT_GIT_TOOL_STATE,
  );
  const selectedPath = gitToolState.selectedPath;
  const selectedCommit = gitToolState.selectedCommit;
  const setSelectedPath = workspaceShellActions.setGitSelectedPath;
  const setSelectedCommit = workspaceShellActions.setGitSelectedCommit;
  const activeAgentsThread = useAtomValue(threadsAtom, (state) =>
    activeThreadId ? (state.find((thread) => thread.id === activeThreadId) ?? null) : null,
  );

  const allBranches = useMemo(
    () => branchesQuery.data?.branches ?? [],
    [branchesQuery.data?.branches],
  );
  const activeBranch = branchesQuery.data?.branches.find((branch) => branch.current) ?? null;
  const localBranches = useMemo(
    () => allBranches.filter((branch) => !branch.isRemote),
    [allBranches],
  );
  const remoteBranches = useMemo(
    () => allBranches.filter((branch) => branch.isRemote),
    [allBranches],
  );
  const branchToolOptions = localBranches.map((branch) => branch.name);
  const upstreamOptions = remoteBranches.filter((branch) => deriveRemoteSelectionParts(branch));
  const operationBranchOptions = useMemo(
    () => [
      ...localBranches
        .filter((branch) => !branch.current)
        .map((branch) => ({
          value: branch.name,
          label: branch.name,
          kind: "local" as const,
        })),
      ...remoteBranches
        .filter((branch) => {
          const remote = deriveRemoteSelectionParts(branch);
          return remote !== null && remote.remoteBranch !== "HEAD";
        })
        .map((branch) => ({
          value: branch.name,
          label: branch.name,
          kind: "remote" as const,
        })),
    ],
    [localBranches, remoteBranches],
  );
  const localOperationBranchOptions = operationBranchOptions.filter(
    (branch) => branch.kind === "local",
  );
  const remoteOperationBranchOptions = operationBranchOptions.filter(
    (branch) => branch.kind === "remote",
  );
  const branchToolsSearchQuery = branchToolsSearch.trim().toLowerCase();
  const upstreamSearchQuery = upstreamSearch.trim().toLowerCase();
  const operationBranchSearchQuery = operationBranchSearch.trim().toLowerCase();
  const filteredBranchToolOptions = useMemo(
    () =>
      branchToolOptions.filter((branchName) =>
        branchToolsSearchQuery.length === 0
          ? true
          : branchName.toLowerCase().includes(branchToolsSearchQuery),
      ),
    [branchToolOptions, branchToolsSearchQuery],
  );
  const filteredUpstreamOptions = useMemo(
    () =>
      upstreamOptions.filter((branch) =>
        upstreamSearchQuery.length === 0
          ? true
          : branch.name.toLowerCase().includes(upstreamSearchQuery),
      ),
    [upstreamOptions, upstreamSearchQuery],
  );
  const filteredLocalOperationBranchOptions = useMemo(
    () =>
      localOperationBranchOptions.filter((branch) =>
        operationBranchSearchQuery.length === 0
          ? true
          : branch.label.toLowerCase().includes(operationBranchSearchQuery),
      ),
    [localOperationBranchOptions, operationBranchSearchQuery],
  );
  const filteredRemoteOperationBranchOptions = useMemo(
    () =>
      remoteOperationBranchOptions.filter((branch) =>
        operationBranchSearchQuery.length === 0
          ? true
          : branch.label.toLowerCase().includes(operationBranchSearchQuery),
      ),
    [operationBranchSearchQuery, remoteOperationBranchOptions],
  );
  const changedFiles = gitStatusQuery.data?.workingTree.files ?? [];
  const stagedFiles = gitStatusQuery.data?.staged?.files ?? [];
  const conflictedFiles = useMemo(
    () => gitStatusQuery.data?.conflicted?.files ?? [],
    [gitStatusQuery.data?.conflicted?.files],
  );
  const untrackedFiles = gitStatusQuery.data?.untracked?.files ?? [];
  const unstagedFiles =
    gitStatusQuery.data?.unstaged?.files.filter((file) => !file.conflicted && !file.untracked) ??
    [];
  const branchHeadline = activeBranch?.name ?? gitStatusQuery.data?.branch ?? "Detached HEAD";
  const aheadCount = gitStatusQuery.data?.aheadCount ?? 0;
  const behindCount = gitStatusQuery.data?.behindCount ?? 0;
  const syncStatusLabel = !gitStatusQuery.data?.hasUpstream
    ? "No upstream — push to publish this branch"
    : aheadCount > 0 && behindCount > 0
      ? `${aheadCount} to push · ${behindCount} to pull`
      : aheadCount > 0
        ? `${aheadCount} commit${aheadCount === 1 ? "" : "s"} to push`
        : behindCount > 0
          ? `${behindCount} commit${behindCount === 1 ? "" : "s"} to pull`
          : "Up to date with remote";
  const currentOperation = gitStatusQuery.data?.operation ?? null;
  const historyCommits = historyQuery.data?.commits ?? [];
  const stashEntries = stashQuery.data?.entries ?? [];
  const activeHistoryCommit = selectedCommit
    ? (historyCommits.find((commit) => commit.sha === selectedCommit) ?? null)
    : null;
  const branchToolsBranch =
    localBranches.find((branch) => branch.name === branchToolsTarget) ?? activeBranch ?? null;
  const selectedUpstreamBranch =
    remoteBranches.find((branch) => branch.name === upstreamSelection) ?? null;
  const activeConflictedFile = resolverFilePath
    ? (conflictedFiles.find((file) => file.path === resolverFilePath) ?? null)
    : null;
  const activeConflictedFileIndex = activeConflictedFile
    ? conflictedFiles.findIndex((file) => file.path === activeConflictedFile.path)
    : -1;
  const totalConflictCount = conflictedFiles.length;
  const diffQuery = useQuery(
    gitDiffQueryOptions({
      environmentId: project.environmentId,
      cwd: project.cwd,
      path: selectedPath,
      commit: selectedPath ? null : (activeHistoryCommit?.sha ?? null),
    }),
  );
  const conflictSnapshotQuery = useQuery(
    gitConflictSnapshotQueryOptions({
      environmentId: project.environmentId,
      cwd: project.cwd,
      path: resolverFilePath,
      enabled: resolverFilePath !== null,
    }),
  );
  const conflictFileQuery = useQuery(
    projectReadFileQueryOptions({
      environmentId: project.environmentId,
      cwd: project.cwd,
      relativePath: resolverFilePath,
      enabled: resolverFilePath !== null,
    }),
  );
  const resolverPatch =
    resolverMode === "ai" && resolverFilePath && aiConflictState.proposal
      ? buildPreviewPatch(
          resolverFilePath,
          conflictFileQuery.data?.contents ?? "",
          aiConflictState.proposal,
        )
      : resolverFilePath && resolverDirty
        ? buildPreviewPatch(resolverFilePath, conflictFileQuery.data?.contents ?? "", resolverDraft)
        : null;
  const selectedWorkingTreeFile = selectedPath
    ? (changedFiles.find((file) => file.path === selectedPath) ?? null)
    : null;
  const selectedPatchFile = useMemo(
    () => resolveSelectedPatchFile(diffQuery.data?.patch, selectedPath, `git-shell:${project.id}`),
    [diffQuery.data?.patch, project.id, selectedPath],
  );
  const selectedPatchHunks = selectedPatchFile?.hunks ?? [];
  const hunkActionState = useMemo(
    () => resolveGitHunkActionModes(selectedWorkingTreeFile),
    [selectedWorkingTreeFile],
  );

  useEffect(() => {
    if (operationBranchOptions.length === 0) {
      if (operationBranch.length > 0) {
        setOperationBranch("");
      }
      return;
    }
    if (!operationBranchOptions.some((branch) => branch.value === operationBranch)) {
      setOperationBranch(operationBranchOptions[0]?.value ?? "");
    }
  }, [operationBranch, operationBranchOptions]);

  useEffect(() => {
    if (branchToolOptions.length === 0) {
      if (branchToolsTarget.length > 0) {
        setBranchToolsTarget("");
      }
      return;
    }
    if (!branchToolOptions.includes(branchToolsTarget)) {
      setBranchToolsTarget(activeBranch?.name ?? branchToolOptions[0] ?? "");
    }
  }, [activeBranch?.name, branchToolOptions, branchToolsTarget]);

  useEffect(() => {
    setRenameDraft(branchToolsTarget);
  }, [branchToolsTarget]);

  useEffect(() => {
    if (upstreamOptions.length === 0) {
      if (upstreamSelection.length > 0) {
        setUpstreamSelection("");
      }
      return;
    }
    const targetLocalName = branchToolsTarget.trim();
    const matchingRemote =
      targetLocalName.length > 0
        ? upstreamOptions.find((branch) => {
            const remote = deriveRemoteSelectionParts(branch);
            return remote?.remoteBranch === targetLocalName;
          })
        : null;
    const preferredSelection = matchingRemote?.name ?? upstreamOptions[0]?.name ?? "";
    if (!upstreamOptions.some((branch) => branch.name === upstreamSelection)) {
      setUpstreamSelection(preferredSelection);
    }
  }, [branchToolsTarget, upstreamOptions, upstreamSelection]);

  useEffect(() => {
    if (!resolverFilePath) {
      setResolverDraft("");
      setResolverDirty(false);
      setAiConflictState({
        status: "idle",
        userMessageId: null,
        sourceMessageId: null,
        proposal: null,
        error: null,
      });
      return;
    }
    if (conflictFileQuery.data?.relativePath !== resolverFilePath) {
      return;
    }
    setResolverDraft(conflictFileQuery.data.contents);
    setResolverDirty(false);
  }, [conflictFileQuery.data, resolverFilePath]);

  useEffect(() => {
    if (
      resolverMode !== "ai" ||
      aiConflictState.status !== "waiting" ||
      !activeAgentsThread ||
      !aiConflictState.userMessageId
    ) {
      return;
    }

    const requestIndex = activeAgentsThread.messages.findIndex(
      (message) => message.id === aiConflictState.userMessageId,
    );
    if (requestIndex < 0) {
      return;
    }

    const proposalMessage =
      activeAgentsThread.messages
        .slice(requestIndex + 1)
        .find(
          (message) => message.role === "assistant" && !message.streaming && message.text.trim(),
        ) ?? null;
    if (!proposalMessage) {
      return;
    }

    const proposal = extractFirstCodeFence(proposalMessage.text) ?? proposalMessage.text.trim();
    setAiConflictState({
      status: "ready",
      userMessageId: aiConflictState.userMessageId,
      sourceMessageId: proposalMessage.id,
      proposal,
      error: null,
    });
  }, [activeAgentsThread, aiConflictState, resolverMode]);

  const branchCreateMutation = useMutation({
    mutationFn: async (branchName: string) => {
      if (!api) throw new Error("Git API unavailable.");
      await api.git.createBranch({ cwd: project.cwd, branch: branchName });
      return branchName;
    },
    onSuccess: async (branchName) => {
      setBranchDraft("");
      await queryClient.invalidateQueries({ queryKey: ["git"] });
      toastManager.add({
        type: "success",
        title: `Created branch "${branchName}"`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not create branch",
        description: toGitUserFacingErrorMessage(error),
      });
    },
  });

  const branchRenameMutation = useMutation({
    mutationFn: async (input: { oldBranch: string; newBranch: string }) => {
      if (!api) throw new Error("Git API unavailable.");
      return api.git.renameBranch({
        cwd: project.cwd,
        oldBranch: input.oldBranch,
        newBranch: input.newBranch,
      });
    },
    onSuccess: async (result, input) => {
      setBranchToolsTarget(result.branch);
      setRenameDraft(result.branch);
      await queryClient.invalidateQueries({ queryKey: ["git"] });
      toastManager.add({
        type: "success",
        title: `Renamed ${input.oldBranch} to ${result.branch}`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not rename branch",
        description: toGitUserFacingErrorMessage(error),
      });
    },
  });

  const branchDeleteMutation = useMutation({
    mutationFn: async (input: { branch: string; force?: boolean }) => {
      if (!api) throw new Error("Git API unavailable.");
      await api.git.deleteBranch({
        cwd: project.cwd,
        branch: input.branch,
        force: input.force,
      });
      return input.branch;
    },
    onSuccess: async (branchName) => {
      if (branchToolsTarget === branchName) {
        const fallbackBranch =
          localBranches.find((branch) => branch.current)?.name ??
          localBranches.find((branch) => branch.name !== branchName)?.name ??
          "";
        setBranchToolsTarget(fallbackBranch);
      }
      await queryClient.invalidateQueries({ queryKey: ["git"] });
      toastManager.add({
        type: "success",
        title: `Deleted ${branchName}`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not delete branch",
        description: toGitUserFacingErrorMessage(error),
      });
    },
  });

  const branchUpstreamMutation = useMutation({
    mutationFn: async (input: { branch: string; remoteName: string; remoteBranch: string }) => {
      if (!api) throw new Error("Git API unavailable.");
      await api.git.setBranchUpstream({
        cwd: project.cwd,
        branch: input.branch,
        remoteName: input.remoteName,
        remoteBranch: input.remoteBranch,
      });
      return input;
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["git"] });
      toastManager.add({
        type: "success",
        title: `Tracking ${result.remoteName}/${result.remoteBranch}`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not set upstream",
        description: toGitUserFacingErrorMessage(error),
      });
    },
  });

  const invalidateGit = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["git"] });
  }, [queryClient]);

  const runGitTask = useCallback(
    async (input: {
      id: string;
      title: string;
      task: () => Promise<void>;
      successTitle?: string;
      onSuccess?: () => void;
      invalidateOnError?: boolean;
    }) => {
      setGitTaskInFlight(input.id);
      try {
        await input.task();
        await invalidateGit();
        input.onSuccess?.();
        if (input.successTitle) {
          toastManager.add({
            type: "success",
            title: input.successTitle,
          });
        }
      } catch (error) {
        if (input.invalidateOnError) {
          await invalidateGit();
        }
        toastManager.add({
          type: "error",
          title: input.title,
          description: toGitUserFacingErrorMessage(error),
        });
      } finally {
        setGitTaskInFlight(null);
      }
    },
    [invalidateGit],
  );

  const branchCheckoutMutation = useMutation({
    mutationFn: async (branchName: string) => {
      if (!api) throw new Error("Git API unavailable.");
      await api.git.checkout({ cwd: project.cwd, branch: branchName });
      return branchName;
    },
    onSuccess: async (branchName) => {
      await queryClient.invalidateQueries({ queryKey: ["git"] });
      toastManager.add({
        type: "success",
        title: `Checked out "${branchName}"`,
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Could not switch branch",
        description: toGitUserFacingErrorMessage(error),
      });
    },
  });

  const handleCreateAndCheckoutBranch = useCallback(async () => {
    const branch = createBranchName.trim();
    if (branch.length === 0) return;
    try {
      await branchCreateMutation.mutateAsync(branch);
      await branchCheckoutMutation.mutateAsync(branch);
      setCreateBranchOpen(false);
      setCreateBranchName("");
    } catch {
      // Errors surface via the mutations' own toasts.
    }
  }, [branchCheckoutMutation, branchCreateMutation, createBranchName]);

  const openFileInEditor = useCallback(
    (relativePath: string) => {
      // Hand the file off to the embedded Code tab instead of an external editor.
      onOpenFileInCode(relativePath);
    },
    [onOpenFileInCode],
  );

  const selectWorkingTreeFile = useCallback(
    (filePath: string) => {
      setResolverFilePath(null);
      setResolverDirty(false);
      setAiConflictState({
        status: "idle",
        userMessageId: null,
        sourceMessageId: null,
        proposal: null,
        error: null,
      });
      setSelectedCommit(project.id, null);
      setSelectedPath(project.id, selectedPath === filePath ? null : filePath);
    },
    [project.id, selectedPath, setSelectedCommit, setSelectedPath],
  );

  const openConflictResolver = useCallback(
    (filePath: string, mode: GitConflictResolverMode) => {
      setSelectedCommit(project.id, null);
      setSelectedPath(project.id, filePath);
      setResolverMode(mode);
      setResolverFilePath(filePath);
      setAiConflictState({
        status: "idle",
        userMessageId: null,
        sourceMessageId: null,
        proposal: null,
        error: null,
      });
    },
    [project.id, setSelectedCommit, setSelectedPath],
  );

  const closeConflictResolver = useCallback(() => {
    setResolverFilePath(null);
    setResolverDirty(false);
    setAiConflictState({
      status: "idle",
      userMessageId: null,
      sourceMessageId: null,
      proposal: null,
      error: null,
    });
  }, []);

  const navigateConflictResolver = useCallback(
    (direction: -1 | 1) => {
      if (conflictedFiles.length <= 1 || activeConflictedFileIndex < 0) return;
      const nextIndex =
        (activeConflictedFileIndex + direction + conflictedFiles.length) % conflictedFiles.length;
      const nextFile = conflictedFiles[nextIndex];
      if (!nextFile) return;
      openConflictResolver(nextFile.path, resolverMode);
    },
    [activeConflictedFileIndex, conflictedFiles, openConflictResolver, resolverMode],
  );

  const handleStageFile = useCallback(
    (file: GitStatusFile) => {
      if (!api) return;
      void runGitTask({
        id: `stage:${file.path}`,
        title: "Could not stage file",
        successTitle: `Staged ${basenameOfPath(file.path)}`,
        task: () => api.git.stageFiles({ cwd: project.cwd, paths: [file.path] }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleStageAll = useCallback(
    (files: ReadonlyArray<GitStatusFile>) => {
      if (!api) return;
      const paths = files.map((file) => file.path);
      if (paths.length === 0) return;
      void runGitTask({
        id: "stage-all",
        title: "Could not stage changes",
        successTitle: `Staged ${paths.length} file${paths.length === 1 ? "" : "s"}`,
        task: () => api.git.stageFiles({ cwd: project.cwd, paths }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleUnstageAll = useCallback(
    (files: ReadonlyArray<GitStatusFile>) => {
      if (!api) return;
      const paths = files.map((file) => file.path);
      if (paths.length === 0) return;
      void runGitTask({
        id: "unstage-all",
        title: "Could not unstage changes",
        successTitle: "Unstaged all files",
        task: () => api.git.unstageFiles({ cwd: project.cwd, paths }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleAmendCommit = useCallback(() => {
    if (!api) return;
    void runGitTask({
      id: "amend-commit",
      title: "Could not amend commit",
      successTitle: "Amended the last commit",
      task: () => api.git.amendCommit({ cwd: project.cwd }),
    });
  }, [api, project.cwd, runGitTask]);

  const handleUndoLastCommit = useCallback(() => {
    if (!api) return;
    void runGitTask({
      id: "undo-commit",
      title: "Could not undo commit",
      successTitle: "Undid the last commit — its changes are staged",
      task: () => api.git.undoLastCommit({ cwd: project.cwd }),
    });
  }, [api, project.cwd, runGitTask]);

  const handleRevertCommit = useCallback(
    (sha: string) => {
      if (!api) return;
      const trimmed = sha.trim();
      if (trimmed.length === 0) return;
      void runGitTask({
        id: `revert:${trimmed}`,
        title: "Could not revert commit",
        successTitle: `Reverted ${trimmed.slice(0, 7)}`,
        task: () => api.git.revertCommit({ cwd: project.cwd, sha: trimmed }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleCherryPick = useCallback(
    (sha: string) => {
      if (!api) return;
      const trimmed = sha.trim();
      if (trimmed.length === 0) return;
      void runGitTask({
        id: `cherry-pick:${trimmed}`,
        title: "Could not cherry-pick commit",
        successTitle: `Cherry-picked ${trimmed.slice(0, 7)}`,
        task: () => api.git.cherryPick({ cwd: project.cwd, sha: trimmed }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleCreateTag = useCallback(
    (name: string, sha?: string) => {
      if (!api) return;
      const trimmedName = name.trim();
      if (trimmedName.length === 0) return;
      const trimmedSha = sha?.trim();
      void runGitTask({
        id: `tag:${trimmedName}`,
        title: "Could not create tag",
        successTitle: `Created tag ${trimmedName}`,
        task: () =>
          api.git.createTag({
            cwd: project.cwd,
            name: trimmedName,
            ...(trimmedSha ? { sha: trimmedSha } : {}),
          }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleUnstageFile = useCallback(
    (file: GitStatusFile) => {
      if (!api) return;
      void runGitTask({
        id: `unstage:${file.path}`,
        title: "Could not unstage file",
        successTitle: `Unstaged ${basenameOfPath(file.path)}`,
        task: () => api.git.unstageFiles({ cwd: project.cwd, paths: [file.path] }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleDiscardFile = useCallback(
    async (file: GitStatusFile) => {
      if (!api) return;
      const confirmed = await confirm(`Discard changes for ${file.path}? This cannot be undone.`);
      if (!confirmed) return;
      void runGitTask({
        id: `discard:${file.path}`,
        title: "Could not discard file changes",
        successTitle: `Discarded changes in ${basenameOfPath(file.path)}`,
        onSuccess: () => {
          if (selectedPath === file.path) {
            setSelectedPath(project.id, null);
          }
        },
        task: () =>
          api.git.discardChanges({
            cwd: project.cwd,
            paths: [file.path],
            discardStaged: file.staged ?? false,
            discardUnstaged: file.unstaged ?? false,
            discardUntracked: file.untracked ?? false,
          }),
      });
    },
    [api, project.cwd, project.id, runGitTask, selectedPath, setSelectedPath],
  );

  const handleApplyHunk = useCallback(
    (hunk: Hunk, mode: GitApplyHunkMode) => {
      if (!api || !selectedPath || !selectedPatchFile) return;
      const patch = buildSingleHunkPatch(selectedPatchFile, hunk);
      const verb = mode === "stage" ? "Staged" : mode === "unstage" ? "Unstaged" : "Discarded";
      void runGitTask({
        id: `hunk:${mode}:${selectedPath}:${hunk.hunkSpecs ?? hunk.additionStart}`,
        title:
          mode === "stage"
            ? "Could not stage hunk"
            : mode === "unstage"
              ? "Could not unstage hunk"
              : "Could not discard hunk",
        successTitle: `${verb} hunk in ${basenameOfPath(selectedPath)}`,
        task: () =>
          api.git.applyHunk({
            cwd: project.cwd,
            path: selectedPath,
            patch,
            mode,
          }),
      });
    },
    [api, project.cwd, runGitTask, selectedPatchFile, selectedPath],
  );

  const executeDiscardAll = useCallback(() => {
    if (!api) return;
    emitGitWorkspaceTelemetry("git_advanced_action_executed", {
      action: "discard_all",
    });
    void runGitTask({
      id: "discard:all",
      title: "Could not discard all changes",
      successTitle: "Discarded all local changes",
      onSuccess: () => setSelectedPath(project.id, null),
      task: () =>
        api.git.discardChanges({
          cwd: project.cwd,
          discardStaged: true,
          discardUnstaged: true,
          discardUntracked: true,
        }),
    });
  }, [api, project.cwd, project.id, runGitTask, setSelectedPath]);

  const handleDiscardAll = useCallback(() => {
    setDiscardAllConfirmText("");
    setDiscardAllConfirmOpen(true);
  }, []);

  const handleFetchLatest = useCallback(() => {
    if (!api) return;
    void runGitTask({
      id: "fetch:latest",
      title: "Could not fetch latest changes",
      successTitle: "Fetched latest remote changes",
      task: () => api.git.fetch({ cwd: project.cwd }),
    });
  }, [api, project.cwd, runGitTask]);

  const handlePullLatest = useCallback(() => {
    if (!api) return;
    void runGitTask({
      id: "pull:latest",
      title: "Could not pull latest changes",
      successTitle: "Pulled latest changes",
      invalidateOnError: true,
      task: () => api.git.pull({ cwd: project.cwd }).then(() => undefined),
    });
  }, [api, project.cwd, runGitTask]);

  const handlePushCurrentBranch = useCallback(() => {
    if (!api) return;
    void runGitTask({
      id: "push:current",
      title: "Could not push branch",
      successTitle: `Pushed ${branchHeadline}`,
      invalidateOnError: true,
      task: () => api.git.push({ cwd: project.cwd }).then(() => undefined),
    });
  }, [api, branchHeadline, project.cwd, runGitTask]);

  const handleSaveStash = useCallback(() => {
    if (!api) return;
    emitGitWorkspaceTelemetry("git_advanced_action_executed", {
      action: "stash_save",
    });
    void runGitTask({
      id: "stash:save",
      title: "Could not create stash",
      successTitle: "Saved stash",
      onSuccess: () => setStashMessage(""),
      task: () =>
        api.git.saveStash({
          cwd: project.cwd,
          ...(stashMessage.trim().length > 0 ? { message: stashMessage.trim() } : {}),
          includeUntracked: true,
        }),
    });
  }, [api, project.cwd, runGitTask, stashMessage]);

  const handleRenameBranch = useCallback(() => {
    const oldBranch = branchToolsBranch?.name ?? "";
    const newBranch = renameDraft.trim();
    if (!oldBranch || !newBranch || oldBranch === newBranch) return;
    branchRenameMutation.mutate({ oldBranch, newBranch });
  }, [branchRenameMutation, branchToolsBranch?.name, renameDraft]);

  const executeDeleteBranch = useCallback(() => {
    if (!branchToolsBranch || branchToolsBranch.current) return;
    emitGitWorkspaceTelemetry("git_advanced_action_executed", {
      action: "delete_branch",
      branch: branchToolsBranch.name,
    });
    branchDeleteMutation.mutate({
      branch: branchToolsBranch.name,
      force: true,
    });
  }, [branchDeleteMutation, branchToolsBranch]);

  const handleDeleteBranch = useCallback(() => {
    if (!branchToolsBranch || branchToolsBranch.current) return;
    setDeleteBranchConfirmText("");
    setDeleteBranchConfirmOpen(true);
  }, [branchToolsBranch]);

  const handleSetUpstream = useCallback(() => {
    if (!branchToolsBranch || !selectedUpstreamBranch) return;
    const parts = deriveRemoteSelectionParts(selectedUpstreamBranch);
    if (!parts) return;
    branchUpstreamMutation.mutate({
      branch: branchToolsBranch.name,
      remoteName: parts.remoteName,
      remoteBranch: parts.remoteBranch,
    });
  }, [branchToolsBranch, branchUpstreamMutation, selectedUpstreamBranch]);

  const handleApplyStash = useCallback(
    (stashRef: string, pop: boolean) => {
      if (!api) return;
      void runGitTask({
        id: `${pop ? "stash:pop" : "stash:apply"}:${stashRef}`,
        title: pop ? "Could not pop stash" : "Could not apply stash",
        successTitle: pop ? `Popped ${stashRef}` : `Applied ${stashRef}`,
        task: () => api.git.applyStash({ cwd: project.cwd, stashRef, pop }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleDropStash = useCallback(
    async (stashRef: string) => {
      if (!api) return;
      const confirmed = await confirm(`Drop ${stashRef}? This cannot be undone.`);
      if (!confirmed) return;
      void runGitTask({
        id: `stash:drop:${stashRef}`,
        title: "Could not drop stash",
        successTitle: `Dropped ${stashRef}`,
        task: () => api.git.dropStash({ cwd: project.cwd, stashRef }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleResolveConflictSide = useCallback(
    async (file: GitStatusFile, side: "ours" | "theirs") => {
      if (!api) return;
      const confirmed = await confirm(
        `Use ${side} for ${file.path}? This will replace the conflicted file contents and mark it resolved.`,
      );
      if (!confirmed) return;
      void runGitTask({
        id: `conflict:${side}:${file.path}`,
        title: `Could not use ${side} version`,
        successTitle: `Resolved ${basenameOfPath(file.path)} with ${side}`,
        task: () =>
          api.git.resolveConflict({
            cwd: project.cwd,
            path: file.path,
            side,
          }),
      });
    },
    [api, project.cwd, runGitTask],
  );

  const handleResolveAllWithAi = useCallback(async () => {
    if (!api || conflictedFiles.length === 0) return;
    if (!activeAgentsThread) {
      toastManager.add({
        type: "error",
        title: "No Agents thread",
        description: "Open or create an Agents thread for this project, then try again.",
      });
      void onOpenAgents();
      return;
    }
    const fileList = conflictedFiles.map((file) => `- ${file.path}`).join("\n");
    const prompt = [
      `Resolve ALL of the following merge conflicts in the repository at ${project.cwd}.`,
      "",
      "For each file, edit it directly to a clean, correct, fully-merged state that keeps the",
      "intent of BOTH sides. Remove every conflict marker (`<<<<<<<`, `=======`, `>>>>>>>`).",
      "Do not leave any file half-resolved. When done, briefly list what you changed.",
      "",
      "Conflicted files:",
      fileList,
    ].join("\n");

    const commandId = newCommandId();
    const messageId = MessageId.makeUnsafe(randomUUID());
    const createdAt = new Date().toISOString();
    try {
      await api.orchestration.dispatchCommand({
        type: "message.dispatch",
        commandId,
        threadId: activeAgentsThread.id,
        messageId,
        text: prompt,
        attachments: [],
        modelSelection: activeAgentsThread.modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      toastManager.add({
        type: "success",
        title: `Sent ${conflictedFiles.length} conflict${conflictedFiles.length === 1 ? "" : "s"} to your agent`,
        description:
          "Watch it resolve them in the Agents tab, then return here to review the diff.",
      });
      void onOpenAgents();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not start AI resolution",
        description: error instanceof Error ? error.message : "Failed to message the agent.",
      });
    }
  }, [api, activeAgentsThread, conflictedFiles, onOpenAgents, project.cwd]);

  const handleResolveAllConflicts = useCallback(
    async (side: "ours" | "theirs") => {
      if (!api || conflictedFiles.length === 0) return;
      const sideLabel = side === "ours" ? "your current branch's" : "the incoming";
      const confirmed = await confirm(
        `Resolve all ${conflictedFiles.length} conflicted file${conflictedFiles.length === 1 ? "" : "s"} using ${sideLabel} version? Each file is replaced and marked resolved.`,
      );
      if (!confirmed) return;
      const files = conflictedFiles;
      void runGitTask({
        id: `conflict-all:${side}`,
        title: `Could not resolve all with ${side}`,
        successTitle: `Resolved ${files.length} conflict${files.length === 1 ? "" : "s"} with ${side}`,
        task: async () => {
          for (const file of files) {
            await api.git.resolveConflict({
              cwd: project.cwd,
              path: file.path,
              side,
            });
          }
        },
      });
    },
    [api, conflictedFiles, project.cwd, runGitTask],
  );

  const handleSaveResolverDraft = useCallback(
    async (markResolved: boolean) => {
      if (!api || !resolverFilePath) return;
      const trimmedPath = resolverFilePath;
      void runGitTask({
        id: markResolved ? `resolver:save-stage:${trimmedPath}` : `resolver:save:${trimmedPath}`,
        title: markResolved ? "Could not save and mark resolved" : "Could not save conflict draft",
        successTitle: markResolved
          ? `Saved and marked ${basenameOfPath(trimmedPath)} resolved`
          : `Saved ${basenameOfPath(trimmedPath)}`,
        task: async () => {
          await api.projects.writeFile({
            cwd: project.cwd,
            relativePath: trimmedPath,
            contents: resolverDraft,
          });
          if (markResolved) {
            await api.git.stageFiles({
              cwd: project.cwd,
              paths: [trimmedPath],
            });
          }
        },
        onSuccess: () => {
          void queryClient.invalidateQueries({
            queryKey: ["projects", "read-file", project.cwd, trimmedPath],
          });
          setResolverDirty(false);
          if (markResolved) {
            setResolverFilePath(null);
          }
        },
      });
    },
    [api, project.cwd, queryClient, resolverDraft, resolverFilePath, runGitTask],
  );

  const handleGenerateAiConflictFix = useCallback(async () => {
    if (!api || !resolverFilePath || !activeAgentsThread) {
      toastManager.add({
        type: "error",
        title: "AI conflict fix unavailable",
        description:
          "Open or create an Agents thread for this project before requesting an AI fix.",
      });
      return;
    }
    if (!conflictFileQuery.data) {
      toastManager.add({
        type: "error",
        title: "AI conflict fix unavailable",
        description: "The conflicted file is still loading.",
      });
      return;
    }

    const commandId = newCommandId();
    const messageId = MessageId.makeUnsafe(randomUUID());
    const createdAt = new Date().toISOString();
    const prompt = buildConflictFixPrompt({
      projectPath: project.cwd,
      relativePath: resolverFilePath,
      contents: conflictFileQuery.data.contents,
    });

    setAiConflictState({
      status: "sending",
      userMessageId: messageId,
      sourceMessageId: null,
      proposal: null,
      error: null,
    });

    try {
      await api.orchestration.dispatchCommand({
        type: "message.dispatch",
        commandId,
        threadId: activeAgentsThread.id,
        messageId,
        text: prompt,
        attachments: [],
        modelSelection: activeAgentsThread.modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      setAiConflictState({
        status: "waiting",
        userMessageId: messageId,
        sourceMessageId: null,
        proposal: null,
        error: null,
      });
      toastManager.add({
        type: "success",
        title: "Sent conflict to Agents",
        description: "Waiting for an AI resolution proposal.",
      });
    } catch (error) {
      setAiConflictState({
        status: "error",
        userMessageId: messageId,
        sourceMessageId: null,
        proposal: null,
        error: error instanceof Error ? error.message : String(error),
      });
      toastManager.add({
        type: "error",
        title: "Could not request AI conflict fix",
        description: toGitUserFacingErrorMessage(error),
      });
    }
  }, [activeAgentsThread, api, conflictFileQuery.data, project.cwd, resolverFilePath]);

  const handleAcceptAiConflictFix = useCallback(() => {
    if (!aiConflictState.proposal || !resolverFilePath) return;
    setResolverDraft(aiConflictState.proposal);
    setResolverDirty(true);
    setResolverMode("manual");
    toastManager.add({
      type: "success",
      title: "AI proposal loaded",
      description: "Review the proposed resolution, then save and mark it resolved.",
    });
  }, [aiConflictState.proposal, resolverFilePath]);

  const handleRejectAiConflictFix = useCallback(() => {
    setAiConflictState((current) => ({
      ...current,
      status: "idle",
      sourceMessageId: null,
      proposal: null,
      error: null,
    }));
  }, []);

  const handleStartMerge = useCallback(() => {
    if (!api || operationBranch.trim().length === 0) return;
    emitGitWorkspaceTelemetry("git_advanced_action_executed", {
      action: "start_merge",
      branch: operationBranch,
    });
    void runGitTask({
      id: `merge:${operationBranch}`,
      title: "Could not start merge",
      successTitle: `Merged ${operationBranch}`,
      invalidateOnError: true,
      task: () => api.git.merge({ cwd: project.cwd, branch: operationBranch }),
    });
  }, [api, operationBranch, project.cwd, runGitTask]);

  const handleStartRebase = useCallback(() => {
    if (!api || operationBranch.trim().length === 0) return;
    emitGitWorkspaceTelemetry("git_advanced_action_executed", {
      action: "start_rebase",
      branch: operationBranch,
    });
    void runGitTask({
      id: `rebase:${operationBranch}`,
      title: "Could not start rebase",
      successTitle: `Rebased onto ${operationBranch}`,
      invalidateOnError: true,
      task: () => api.git.rebase({ cwd: project.cwd, branch: operationBranch }),
    });
  }, [api, operationBranch, project.cwd, runGitTask]);

  const handleContinueOperation = useCallback(() => {
    if (!api || !currentOperation) return;
    void runGitTask({
      id: `continue:${currentOperation.kind}`,
      title: `Could not continue ${currentOperation.kind}`,
      successTitle: `Continued ${currentOperation.kind}`,
      invalidateOnError: true,
      task: () =>
        api.git.continueOperation({
          cwd: project.cwd,
          kind: currentOperation.kind,
        }),
    });
  }, [api, currentOperation, project.cwd, runGitTask]);

  const handleAbortOperation = useCallback(async () => {
    if (!api || !currentOperation) return;
    const confirmed = await confirm(
      `Abort the current ${currentOperation.kind}? Any in-progress merge/rebase state will be discarded.`,
    );
    if (!confirmed) return;
    void runGitTask({
      id: `abort:${currentOperation.kind}`,
      title: `Could not abort ${currentOperation.kind}`,
      successTitle: `Aborted ${currentOperation.kind}`,
      invalidateOnError: true,
      task: () =>
        api.git.abortOperation({
          cwd: project.cwd,
          kind: currentOperation.kind,
        }),
    });
  }, [api, currentOperation, project.cwd, runGitTask]);

  const handleSkipRebase = useCallback(() => {
    if (!api || currentOperation?.kind !== "rebase") return;
    void runGitTask({
      id: "rebase:skip",
      title: "Could not skip rebase step",
      successTitle: "Skipped current rebase step",
      invalidateOnError: true,
      task: () => api.git.skipRebase({ cwd: project.cwd }),
    });
  }, [api, currentOperation, project.cwd, runGitTask]);

  const branchToolsBusy =
    gitTaskInFlight !== null ||
    branchRenameMutation.isPending ||
    branchDeleteMutation.isPending ||
    branchUpstreamMutation.isPending;
  const syncActionsDisabled =
    gitTaskInFlight !== null || currentOperation !== null || conflictedFiles.length > 0;
  const hasWorkingTreeChanges = changedFiles.length > 0;
  const hasBlockingConflicts = conflictedFiles.length > 0;
  const hasDetachedHead = gitStatusQuery.data?.branch === null;
  const detachedHeadBlockedBasic =
    hasDetachedHead && stagedFiles.length === 0 && !hasWorkingTreeChanges;
  const blockingSwitchReason: GitWorkspaceSwitchReason | null =
    currentOperation !== null
      ? "active_operation"
      : hasBlockingConflicts
        ? "conflicts"
        : detachedHeadBlockedBasic
          ? "detached_head_blocked"
          : null;
  const branchesSection = getGitWorkspaceLayoutSection("branches");
  const advancedActionsSection = getGitWorkspaceLayoutSection("advanced-actions");
  const historySection = getGitWorkspaceLayoutSection("history");
  const stashesSection = getGitWorkspaceLayoutSection("stashes");
  const isBasicMode = gitWorkspaceMode === "basic";

  useEffect(() => {
    window.localStorage.setItem(GIT_WORKSPACE_MODE_STORAGE_KEY, gitWorkspaceMode);
  }, [gitWorkspaceMode]);

  useEffect(() => {
    if (gitWorkspaceMode !== "basic" || !blockingSwitchReason) return;
    setGitWorkspaceMode("advanced");
    emitGitWorkspaceTelemetry("git_mode_auto_switched", {
      reason: blockingSwitchReason,
    });
  }, [blockingSwitchReason, gitWorkspaceMode]);

  const handleWorkspaceModeChange = useCallback((mode: GitWorkspaceMode) => {
    setGitWorkspaceMode(mode);
    emitGitWorkspaceTelemetry("git_mode_switched", { mode });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }

      const command = resolveShortcutCommand(event, keybindings, {
        context: { terminalFocus: false },
      });

      if (command === "workspace.basicMode") {
        event.preventDefault();
        handleWorkspaceModeChange("basic");
        return;
      }
      if (command === "workspace.advancedMode") {
        event.preventDefault();
        handleWorkspaceModeChange("advanced");
        return;
      }
      if (!isBasicMode) return;

      if (command === "git.nextFile") {
        event.preventDefault();
        if (changedFiles.length === 0) return;
        const selectedIndex = changedFiles.findIndex((file) => file.path === selectedPath);
        const nextIndex = selectedIndex < 0 ? 0 : (selectedIndex + 1) % changedFiles.length;
        const next = changedFiles[nextIndex];
        if (next) {
          selectWorkingTreeFile(next.path);
        }
        return;
      }
      if (command === "git.prevFile") {
        event.preventDefault();
        if (changedFiles.length === 0) return;
        const selectedIndex = changedFiles.findIndex((file) => file.path === selectedPath);
        const nextIndex =
          selectedIndex < 0
            ? Math.max(0, changedFiles.length - 1)
            : (selectedIndex - 1 + changedFiles.length) % changedFiles.length;
        const next = changedFiles[nextIndex];
        if (next) {
          selectWorkingTreeFile(next.path);
        }
        return;
      }
      if (command === "git.stageFile" && selectedWorkingTreeFile?.unstaged) {
        event.preventDefault();
        handleStageFile(selectedWorkingTreeFile);
        return;
      }
      if (command === "git.unstageFile" && selectedWorkingTreeFile?.staged) {
        event.preventDefault();
        handleUnstageFile(selectedWorkingTreeFile);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    keybindings,
    changedFiles,
    handleStageFile,
    handleUnstageFile,
    handleWorkspaceModeChange,
    isBasicMode,
    selectWorkingTreeFile,
    selectedPath,
    selectedWorkingTreeFile,
  ]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
      <GitEnvironmentGate
        environment={gitEnvironmentQuery.data}
        isRepo={branchesQuery.data?.isRepo}
        isLoading={branchesQuery.isLoading}
        initPending={gitInitMutation.isPending}
        onInitRepo={() => gitInitMutation.mutate()}
      >
        <div className="grid h-full min-h-0 min-w-0 w-full grid-cols-1 content-start gap-6 overflow-x-hidden overflow-y-auto px-6 py-8 max-w-[1400px] mx-auto sm:px-10 lg:px-14">
          <div className="flex flex-col min-h-0 min-w-0 gap-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex items-center gap-3">
                <div className="flex size-10 items-center justify-center rounded-2xl bg-primary/10 text-foreground">
                  <GitBranchIcon className="size-5" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold tracking-tight text-foreground">
                    Source Control
                  </h1>
                  <p className="text-sm text-muted-foreground truncate">
                    Commit, branch, and sync — no terminal required.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <GitAccountMenu cwd={project.cwd} onSignIn={onRunGitHubLogin} />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-full gap-1.5"
                  onClick={() => {
                    // Suggest the next patch version (e.g. 1.2.15 → 1.2.16) so a
                    // release is one click; still editable for minor/major bumps.
                    const match = APP_VERSION.match(/^(\d+)\.(\d+)\.(\d+)$/);
                    setReleaseVersion(
                      match ? `${match[1]}.${match[2]}.${Number(match[3]) + 1}` : "",
                    );
                    setReleaseBranch(activeBranch?.name ?? localBranches[0]?.name ?? "main");
                    setReleaseDialogOpen(true);
                  }}
                  title="Trigger the release workflow on GitHub Actions"
                >
                  <RocketIcon className="size-3.5" />
                  Release
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-full gap-1.5"
                  onClick={() => {
                    emitGitWorkspaceTelemetry("git_terminal_dock_toggled", {
                      open: !terminalOpen,
                    });
                    onToggleTerminal();
                  }}
                  disabled={!terminalAvailable}
                >
                  {terminalOpen ? "Hide Terminal" : "Terminal"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={isBasicMode ? "outline" : "default"}
                  className="rounded-full"
                  onClick={() => {
                    const nextMode = isBasicMode ? "advanced" : "basic";
                    if (nextMode === "advanced") {
                      emitGitWorkspaceTelemetry("git_advanced_drawer_opened");
                    }
                    handleWorkspaceModeChange(nextMode);
                  }}
                >
                  {isBasicMode ? "Advanced" : "Close Advanced"}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border/40 bg-background/50 px-5 py-4 shadow-sm backdrop-blur-xl">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <Menu highlightItemOnHover={false}>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        className="flex items-center gap-2 rounded-full border border-border/50 bg-background/70 px-3 py-1.5 transition-colors hover:border-border hover:bg-background"
                      />
                    }
                  >
                    <GitBranchIcon className="size-4 shrink-0 text-foreground" />
                    <span className="max-w-[220px] truncate text-sm font-semibold text-foreground">
                      {branchHeadline}
                    </span>
                    <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </MenuTrigger>
                  <MenuPopup align="start" className="max-h-[60vh] min-w-[280px] overflow-y-auto">
                    <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Switch branch
                    </div>
                    {localBranches.length === 0 ? (
                      <div className="px-3 pb-2 text-sm text-muted-foreground">
                        No local branches.
                      </div>
                    ) : (
                      localBranches.map((branch) => (
                        <MenuItem
                          key={`switch:${branch.name}`}
                          className="flex items-center gap-2"
                          disabled={branch.current || branchCheckoutMutation.isPending}
                          onClick={() => {
                            if (!branch.current) branchCheckoutMutation.mutate(branch.name);
                          }}
                        >
                          <span
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center",
                              branch.current ? "text-foreground" : "text-transparent",
                            )}
                          >
                            <CheckIcon className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                            {branch.name}
                          </span>
                          {branch.isDefault ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              default
                            </span>
                          ) : null}
                        </MenuItem>
                      ))
                    )}
                    <MenuSeparator />
                    <MenuItem
                      className="flex items-center gap-2"
                      onClick={() => {
                        setCreateBranchName("");
                        setCreateBranchOpen(true);
                      }}
                    >
                      <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="text-sm">Create new branch…</span>
                    </MenuItem>
                  </MenuPopup>
                </Menu>
                {gitStatusQuery.data?.pr ? (
                  <Badge size="sm" variant="outline" className="shadow-none">
                    PR #{gitStatusQuery.data.pr.number}
                  </Badge>
                ) : null}
                <span className="min-w-0 truncate text-sm text-muted-foreground">
                  {syncStatusLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="rounded-full gap-1.5"
                  disabled={syncActionsDisabled}
                  onClick={handlePullLatest}
                  title="Download commits from the remote and merge them into your branch"
                >
                  <ArrowDownIcon className="size-3.5" />
                  Pull
                  {behindCount > 0 ? (
                    <span className="rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold text-foreground">
                      {behindCount}
                    </span>
                  ) : null}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="rounded-full gap-1.5"
                  disabled={syncActionsDisabled}
                  onClick={handlePushCurrentBranch}
                  title="Upload your local commits to the remote (e.g. GitHub)"
                >
                  <ArrowUpIcon className="size-3.5" />
                  Push
                  {aheadCount > 0 ? (
                    <span className="rounded-full bg-primary-foreground/20 px-1.5 text-[11px] font-semibold">
                      {aheadCount}
                    </span>
                  ) : null}
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="rounded-full"
                  disabled={syncActionsDisabled}
                  onClick={handleFetchLatest}
                  aria-label="Fetch latest"
                  title="Fetch from remote"
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
              </div>
            </div>

            {currentOperation ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-foreground">
                      {currentOperation.kind === "merge"
                        ? "Merge in progress"
                        : "Rebase in progress"}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {currentOperation.status === "conflicted"
                        ? `Resolve the ${conflictedFiles.length} conflicted file${conflictedFiles.length === 1 ? "" : "s"}, then continue or abort.`
                        : "Git is waiting for the next step. Continue when the working tree is ready."}
                    </div>
                  </div>
                  <Badge
                    size="sm"
                    variant={currentOperation.status === "conflicted" ? "error" : "secondary"}
                    className="shadow-none"
                  >
                    {currentOperation.status === "conflicted" ? "Needs attention" : "In progress"}
                  </Badge>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full"
                    disabled={gitTaskInFlight !== null}
                    onClick={handleContinueOperation}
                  >
                    Continue
                  </Button>
                  {currentOperation.kind === "rebase" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="rounded-full"
                      disabled={gitTaskInFlight !== null}
                      onClick={handleSkipRebase}
                    >
                      Skip
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="rounded-full text-destructive hover:text-destructive"
                    disabled={gitTaskInFlight !== null}
                    onClick={() => void handleAbortOperation()}
                  >
                    Abort
                  </Button>
                </div>
              </div>
            ) : null}

            <GitCommitComposer
              gitCwd={project.cwd}
              activeThreadId={activeThreadId}
              gitStatus={gitStatusQuery.data ?? null}
              branchList={branchesQuery.data ?? null}
              stagedFiles={stagedFiles}
              externalBusy={gitTaskInFlight !== null}
              workspaceMode={gitWorkspaceMode}
            />

            <div className="grid min-w-0 grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(320px,0.82fr)_minmax(0,1fr)]">
              <div className="min-w-0 rounded-2xl border border-border/40 bg-background/50 backdrop-blur-xl shadow-sm p-5">
                <div className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-semibold text-foreground">Changes</h3>
                    {conflictedFiles.length > 0 && (
                      <Badge size="sm" variant="error" className="shadow-none">
                        {conflictedFiles.length} conflicts
                      </Badge>
                    )}
                    {stagedFiles.length > 0 && (
                      <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        {stagedFiles.length} staged
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {stagedFiles.length > 0 ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={gitTaskInFlight !== null}
                        onClick={() => handleUnstageAll(stagedFiles)}
                      >
                        Unstage all
                      </Button>
                    ) : null}
                    {unstagedFiles.length + untrackedFiles.length > 0 ? (
                      <Button
                        type="button"
                        size="xs"
                        disabled={gitTaskInFlight !== null}
                        onClick={() => handleStageAll([...unstagedFiles, ...untrackedFiles])}
                      >
                        Stage all ({unstagedFiles.length + untrackedFiles.length})
                      </Button>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-4">
                  {conflictedFiles.length > 0 ? (
                    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
                      <div className="text-sm font-semibold text-foreground">
                        {conflictedFiles.length} merge conflict
                        {conflictedFiles.length === 1 ? "" : "s"} to resolve
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Git couldn&apos;t automatically combine two versions of these files. Pick a
                        strategy below, or open a file and use <strong>Resolve</strong> (edit it
                        yourself) or <strong>Fix with AI</strong> (let your agent resolve it).
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={gitTaskInFlight !== null}
                          onClick={() => void handleResolveAllWithAi()}
                          title="Send all conflicts to your agent to resolve them by editing the files"
                        >
                          <BotIcon className="size-3.5" />
                          Resolve all with AI
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={gitTaskInFlight !== null}
                          onClick={() => void handleResolveAllConflicts("ours")}
                          title="Keep your current branch's version for every conflicted file"
                        >
                          Use ours for all
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={gitTaskInFlight !== null}
                          onClick={() => void handleResolveAllConflicts("theirs")}
                          title="Keep the incoming version for every conflicted file"
                        >
                          Use theirs for all
                        </Button>
                      </div>
                      <p className="mt-2 text-[11px] text-muted-foreground/70">
                        “Ours” = the branch you&apos;re on. “Theirs” = the branch/commit being
                        merged in.
                      </p>
                    </div>
                  ) : null}
                  <GitChangeSection
                    title="Conflicts"
                    description="Files blocked by merge or rebase conflicts."
                    files={conflictedFiles}
                    selectedPath={selectedPath}
                    emptyLabel="No conflicts."
                    selectLabel="Resolve"
                    actionDisabled={gitTaskInFlight !== null}
                    onSelectFile={selectWorkingTreeFile}
                    onResolveFile={(file) => openConflictResolver(file.path, "manual")}
                    onFixWithAi={(file) => openConflictResolver(file.path, "ai")}
                    onOpenFile={openFileInEditor}
                    onStageFile={handleStageFile}
                    onUseOurs={(file) => void handleResolveConflictSide(file, "ours")}
                    onUseTheirs={(file) => void handleResolveConflictSide(file, "theirs")}
                    onDiscardFile={handleDiscardFile}
                  />
                  <GitChangeSection
                    title="Staged"
                    description="Included in the next commit."
                    files={stagedFiles}
                    selectedPath={selectedPath}
                    emptyLabel="Nothing staged."
                    selectLabel="Review"
                    actionDisabled={gitTaskInFlight !== null}
                    onSelectFile={selectWorkingTreeFile}
                    onUnstageFile={handleUnstageFile}
                    onDiscardFile={handleDiscardFile}
                  />
                  <GitChangeSection
                    title="Unstaged"
                    description="Modified files not yet added to the index."
                    files={unstagedFiles}
                    selectedPath={selectedPath}
                    emptyLabel="No unstaged tracked files."
                    selectLabel="Review"
                    actionDisabled={gitTaskInFlight !== null}
                    onSelectFile={selectWorkingTreeFile}
                    onStageFile={handleStageFile}
                    onDiscardFile={handleDiscardFile}
                  />
                  <GitChangeSection
                    title="Untracked"
                    description="New files not yet added to Git."
                    files={untrackedFiles}
                    selectedPath={selectedPath}
                    emptyLabel="No untracked files."
                    selectLabel="Review"
                    actionDisabled={gitTaskInFlight !== null}
                    onSelectFile={selectWorkingTreeFile}
                    onStageFile={handleStageFile}
                    onDiscardFile={handleDiscardFile}
                  />
                  {!hasWorkingTreeChanges ? (
                    <div className="rounded-xl border border-dashed border-border/40 bg-muted/10 px-4 py-8 text-center text-sm text-muted-foreground">
                      {gitStatusQuery.isLoading ? "Loading changes..." : "Working tree is clean."}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="min-w-0 rounded-2xl border border-border/40 bg-background/50 backdrop-blur-xl shadow-sm p-5 flex flex-col min-h-[500px]">
                <div className="flex min-w-0 flex-row items-start justify-between gap-4 border-b border-border/40 pb-4 mb-4">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-foreground">Diff</h3>
                    <p className="mt-1 break-words text-xs text-muted-foreground">
                      {resolverFilePath
                        ? resolverMode === "manual"
                          ? "Resolve this conflicted file directly inside the Git workspace."
                          : "Review the conflicted file in the shared resolver surface before accepting an AI fix."
                        : selectedPath
                          ? "Live working-tree diff for the selected file."
                          : activeHistoryCommit
                            ? "Unified patch for the selected commit."
                            : "Select a changed file or commit to inspect its patch."}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {resolverFilePath ? (
                      <Badge
                        size="sm"
                        variant={resolverMode === "manual" ? "secondary" : "outline"}
                        className="shadow-none"
                      >
                        {resolverMode === "manual" ? "Manual Resolver" : "AI Conflict Fix"}
                      </Badge>
                    ) : selectedPath ? (
                      <Badge size="sm" variant="secondary" className="shadow-none">
                        Working tree
                      </Badge>
                    ) : activeHistoryCommit ? (
                      <Badge size="sm" variant="outline" className="shadow-none">
                        Commit patch
                      </Badge>
                    ) : null}
                    {!resolverFilePath && diffQuery.data ? (
                      <>
                        <Badge size="sm" variant="success" className="shadow-none">
                          +{diffQuery.data.stats.insertions}
                        </Badge>
                        <Badge size="sm" variant="error" className="shadow-none">
                          -{diffQuery.data.stats.deletions}
                        </Badge>
                        <Badge size="sm" variant="outline" className="shadow-none">
                          {diffQuery.data.stats.filesChanged} file
                          {diffQuery.data.stats.filesChanged === 1 ? "" : "s"}
                        </Badge>
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="flex min-h-0 flex-col gap-4 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {resolverFilePath ? (
                      <>
                        <Badge size="sm" variant="outline">
                          Conflicts{" "}
                          {activeConflictedFileIndex >= 0 ? activeConflictedFileIndex + 1 : 1} /{" "}
                          {Math.max(totalConflictCount, 1)}
                        </Badge>
                        <Badge size="sm" variant="secondary">
                          {resolverFilePath}
                        </Badge>
                        {totalConflictCount > 1 ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => navigateConflictResolver(-1)}
                            >
                              Previous
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => navigateConflictResolver(1)}
                            >
                              Next
                            </Button>
                          </>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!resolverFilePath}
                          onClick={() => {
                            if (resolverFilePath) openFileInEditor(resolverFilePath);
                          }}
                        >
                          Open In Editor
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={closeConflictResolver}
                        >
                          Close Resolver
                        </Button>
                      </>
                    ) : selectedPath ? (
                      <>
                        <Badge size="sm" variant="secondary">
                          {selectedPath}
                        </Badge>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (selectedPath) openFileInEditor(selectedPath);
                          }}
                        >
                          Open In Editor
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelectedPath(project.id, null)}
                        >
                          Clear File
                        </Button>
                      </>
                    ) : activeHistoryCommit ? (
                      <>
                        <Badge size="sm" variant="outline">
                          {activeHistoryCommit.shortSha}
                        </Badge>
                        <span className="text-sm text-muted-foreground">
                          {activeHistoryCommit.subject}
                        </span>
                      </>
                    ) : null}
                  </div>

                  {resolverFilePath ? (
                    <div className="grid min-h-0 flex-1 gap-4 2xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
                      <div className="flex min-h-0 flex-col gap-3 rounded-xl border border-border/70 bg-background/40 p-4">
                        {conflictedFiles.length > 1 ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                                Conflicted Files
                              </div>
                              <div className="flex items-center gap-2">
                                <Badge size="sm" variant="outline">
                                  {activeConflictedFileIndex >= 0
                                    ? activeConflictedFileIndex + 1
                                    : 1}{" "}
                                  / {conflictedFiles.length}
                                </Badge>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="outline"
                                  onClick={() => navigateConflictResolver(-1)}
                                  aria-label="Previous conflicted file"
                                >
                                  <ChevronUpIcon className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="outline"
                                  onClick={() => navigateConflictResolver(1)}
                                  aria-label="Next conflicted file"
                                >
                                  <ChevronDownIcon className="size-3.5" />
                                </Button>
                              </div>
                            </div>
                            <ScrollArea className="max-h-28 rounded-xl border border-border/70 bg-background/60">
                              <div className="flex gap-2 p-2">
                                {conflictedFiles.map((file) => (
                                  <Button
                                    key={`resolver-switch:${file.path}`}
                                    type="button"
                                    size="sm"
                                    variant={
                                      resolverFilePath === file.path ? "secondary" : "outline"
                                    }
                                    className="max-w-60 justify-start truncate"
                                    onClick={() => openConflictResolver(file.path, resolverMode)}
                                  >
                                    {basenameOfPath(file.path)}
                                  </Button>
                                ))}
                              </div>
                            </ScrollArea>
                          </div>
                        ) : null}
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="text-sm font-medium text-foreground">
                              {resolverMode === "manual"
                                ? "Manual conflict resolver"
                                : "AI conflict fix"}
                            </div>
                            {resolverMode === "manual" ? (
                              <Badge size="sm" variant={resolverDirty ? "outline" : "secondary"}>
                                {resolverDirty ? "Editing" : "Ready"}
                              </Badge>
                            ) : aiConflictState.status === "waiting" ? (
                              <Badge size="sm" variant="outline">
                                Waiting for Agents
                              </Badge>
                            ) : aiConflictState.proposal ? (
                              <Badge size="sm" variant="secondary">
                                Proposal Ready
                              </Badge>
                            ) : aiConflictState.status === "error" ? (
                              <Badge size="sm" variant="error">
                                Error
                              </Badge>
                            ) : (
                              <Badge size="sm" variant="outline">
                                Ready to Generate
                              </Badge>
                            )}
                          </div>
                          <p className="text-sm text-muted-foreground">
                            {resolverMode === "manual"
                              ? "Compare the base, ours, and theirs versions, then edit the final resolved file here before marking it resolved."
                              : "Generate an AI proposal into this same resolver, review the patch on the right, then accept or reject it."}
                          </p>
                        </div>
                        {resolverMode === "manual" ? (
                          conflictSnapshotQuery.isLoading ? (
                            <div className="rounded-xl border border-border/70 bg-background/60 px-3 py-4 text-sm text-muted-foreground">
                              Loading base / ours / theirs…
                            </div>
                          ) : (
                            <div className="grid gap-3 2xl:grid-cols-3">
                              <GitConflictTextPane
                                title="Base"
                                description="Shared ancestor"
                                contents={conflictSnapshotQuery.data?.baseContents}
                              />
                              <GitConflictTextPane
                                title="Ours"
                                description="Current branch"
                                contents={conflictSnapshotQuery.data?.oursContents}
                              />
                              <GitConflictTextPane
                                title="Theirs"
                                description="Incoming change"
                                contents={conflictSnapshotQuery.data?.theirsContents}
                              />
                            </div>
                          )
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={gitTaskInFlight !== null}
                            onClick={() => {
                              if (activeConflictedFile) {
                                void handleResolveConflictSide(activeConflictedFile, "ours");
                              }
                            }}
                          >
                            Use Ours
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={gitTaskInFlight !== null}
                            onClick={() => {
                              if (activeConflictedFile) {
                                void handleResolveConflictSide(activeConflictedFile, "theirs");
                              }
                            }}
                          >
                            Use Theirs
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              resolverMode === "ai" ||
                              gitTaskInFlight !== null ||
                              conflictFileQuery.isLoading ||
                              resolverFilePath === null
                            }
                            onClick={() => void handleSaveResolverDraft(false)}
                          >
                            Save Draft
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={
                              resolverMode === "ai" ||
                              gitTaskInFlight !== null ||
                              conflictFileQuery.isLoading ||
                              resolverFilePath === null
                            }
                            onClick={() => void handleSaveResolverDraft(true)}
                          >
                            Save & Mark Resolved
                          </Button>
                          {resolverMode === "ai" ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={
                                  aiConflictState.status === "sending" ||
                                  aiConflictState.status === "waiting" ||
                                  !activeAgentsThread ||
                                  conflictFileQuery.isLoading
                                }
                                onClick={() => void handleGenerateAiConflictFix()}
                              >
                                {aiConflictState.status === "sending" ||
                                aiConflictState.status === "waiting"
                                  ? "Generating..."
                                  : "Generate Fix"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!aiConflictState.proposal}
                                onClick={handleAcceptAiConflictFix}
                              >
                                Accept Fix
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={!aiConflictState.proposal}
                                onClick={handleRejectAiConflictFix}
                              >
                                Reject
                              </Button>
                              {!activeAgentsThread ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void onOpenAgents()}
                                  >
                                    Open Agents
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void onCreateAgentsThread()}
                                  >
                                    Create Thread
                                  </Button>
                                </>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                        {resolverMode === "ai" ? (
                          <div className="rounded-xl border border-dashed border-border/70 bg-background/60 p-3 text-sm text-muted-foreground">
                            {!activeAgentsThread
                              ? "AI conflict fix uses this project's Agents runtime. Open Agents or create a thread, then generate the fix from this same panel."
                              : aiConflictState.status === "waiting"
                                ? "The conflict was sent to the current Agents thread. Waiting for the assistant to return a fully resolved file."
                                : aiConflictState.status === "error"
                                  ? (aiConflictState.error ??
                                    "Could not generate an AI conflict fix.")
                                  : aiConflictState.proposal
                                    ? "AI produced a proposed resolution. Review the patch on the right, then accept or reject it."
                                    : "Use Generate Fix to send this conflicted file to the current Agents thread and review the returned proposal here."}
                          </div>
                        ) : conflictFileQuery.isLoading ? (
                          <div className="rounded-xl border border-border/70 p-4 text-sm text-muted-foreground">
                            Loading conflicted file...
                          </div>
                        ) : (
                          <div className="flex min-h-0 flex-1 flex-col gap-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                                Resolved Output
                              </div>
                              <Badge size="sm" variant={resolverDirty ? "outline" : "secondary"}>
                                {resolverDirty ? "Editing" : "Synced"}
                              </Badge>
                            </div>
                            <Textarea
                              value={resolverDraft}
                              onChange={(event) => {
                                setResolverDraft(event.target.value);
                                setResolverDirty(true);
                              }}
                              className="min-h-[22rem] flex-1 resize-none font-mono text-xs leading-6"
                              placeholder="Conflicted file contents will load here."
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex min-h-0 flex-col rounded-xl border border-border/70 bg-background/40">
                        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
                          <div>
                            <div className="text-sm font-medium text-foreground">Patch Preview</div>
                            <div className="text-xs text-muted-foreground">
                              {resolverPatch
                                ? resolverMode === "ai"
                                  ? "AI resolution preview."
                                  : "Unsaved resolution preview."
                                : "Current working-tree diff for this conflicted file."}
                            </div>
                          </div>
                          {resolverMode === "manual" && resolverDirty ? (
                            <Badge size="sm" variant="outline">
                              Unsaved changes
                            </Badge>
                          ) : null}
                        </div>
                        {resolverPatch ? (
                          <PatchViewer patch={resolverPatch} onOpenFile={openFileInEditor} />
                        ) : diffQuery.isLoading ? (
                          <div className="flex flex-1 items-center justify-center px-4 text-sm text-muted-foreground">
                            Loading diff...
                          </div>
                        ) : diffQuery.data ? (
                          <PatchViewer patch={diffQuery.data.patch} onOpenFile={openFileInEditor} />
                        ) : (
                          <div className="flex flex-1 items-center justify-center px-4 text-sm text-muted-foreground">
                            No patch available yet.
                          </div>
                        )}
                      </div>
                    </div>
                  ) : diffQuery.isLoading ? (
                    <div className="rounded-xl border border-border/70 p-4 text-sm text-muted-foreground">
                      Loading diff...
                    </div>
                  ) : diffQuery.data ? (
                    <div className="flex min-h-0 flex-1 flex-col gap-3">
                      {selectedPath ? (
                        <div className="rounded-xl border border-border/70 bg-background/40 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <div className="text-sm font-medium text-foreground">
                                Hunk Actions
                              </div>
                              <div className="text-xs text-muted-foreground">
                                Apply hunks from the current diff without dropping to the CLI.
                              </div>
                            </div>
                            {hunkActionState.unavailableReason ? (
                              <Badge size="sm" variant="outline">
                                Disabled
                              </Badge>
                            ) : (
                              <Badge size="sm" variant="secondary">
                                {selectedPatchHunks.length} hunk
                                {selectedPatchHunks.length === 1 ? "" : "s"}
                              </Badge>
                            )}
                          </div>
                          {hunkActionState.unavailableReason ? (
                            <div className="mt-3 rounded-lg border border-dashed border-border/70 px-3 py-2 text-sm text-muted-foreground">
                              {hunkActionState.unavailableReason}
                            </div>
                          ) : selectedPatchHunks.length === 0 ? (
                            <div className="mt-3 rounded-lg border border-dashed border-border/70 px-3 py-2 text-sm text-muted-foreground">
                              No hunks were parsed from this diff.
                            </div>
                          ) : (
                            <ScrollArea className="mt-3 h-36 rounded-lg border border-border/70">
                              <div className="space-y-2 p-2">
                                {selectedPatchHunks.map((hunk, index) => (
                                  <div
                                    key={`${selectedPath}:hunk:${hunk.deletionStart}:${hunk.additionStart}:${hunk.deletionLineIndex}:${hunk.additionLineIndex}`}
                                    className="rounded-lg border border-border/70 bg-card/40 px-3 py-2"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div>
                                        <div className="text-sm font-medium text-foreground">
                                          Hunk {index + 1}
                                        </div>
                                        <div className="text-xs text-muted-foreground">
                                          {hunk.hunkSpecs ??
                                            `-${hunk.deletionStart} +${hunk.additionStart}`}
                                        </div>
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {hunkActionState.modes.includes("stage") ? (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="outline"
                                            disabled={gitTaskInFlight !== null}
                                            onClick={() => handleApplyHunk(hunk, "stage")}
                                          >
                                            Stage Hunk
                                          </Button>
                                        ) : null}
                                        {hunkActionState.modes.includes("unstage") ? (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="outline"
                                            disabled={gitTaskInFlight !== null}
                                            onClick={() => handleApplyHunk(hunk, "unstage")}
                                          >
                                            Unstage Hunk
                                          </Button>
                                        ) : null}
                                        {hunkActionState.modes.includes("discard") ? (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            disabled={gitTaskInFlight !== null}
                                            onClick={() => handleApplyHunk(hunk, "discard")}
                                          >
                                            Discard Hunk
                                          </Button>
                                        ) : null}
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </ScrollArea>
                          )}
                        </div>
                      ) : null}
                      <PatchViewer
                        patch={diffQuery.data.patch}
                        onOpenFile={selectedPath ? openFileInEditor : undefined}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-dashed border-border/80 p-4 text-sm text-muted-foreground">
                      {changedFiles.length > 0 ? (
                        <div className="space-y-2">
                          <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                            Quick Open Changed File
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {changedFiles.slice(0, 8).map((file) => (
                              <Button
                                key={`diff-quick-open:${file.path}`}
                                type="button"
                                size="sm"
                                variant="outline"
                                className="max-w-80 justify-start truncate"
                                onClick={() => selectWorkingTreeFile(file.path)}
                              >
                                {file.path}
                              </Button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div>
                        Select a changed file for a live working-tree diff, or choose a commit from
                        the history list to inspect its patch here.
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="min-w-0 rounded-2xl border border-border/40 bg-background/50 p-5 shadow-sm backdrop-blur-xl">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-base font-semibold text-foreground">History</h3>
                <div className="flex items-center gap-2">
                  {historyCommits.length > 0 ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={gitTaskInFlight !== null}
                        onClick={handleAmendCommit}
                        title="Add staged changes to the last commit (keeps its message)"
                      >
                        Amend last
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={gitTaskInFlight !== null}
                        onClick={handleUndoLastCommit}
                        title="Undo the last commit, keeping its changes staged"
                      >
                        Undo last
                      </Button>
                    </>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {historyCommits.length} recent
                  </span>
                </div>
              </div>
              {historyCommits.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/40 bg-muted/10 px-4 py-8 text-center text-sm text-muted-foreground">
                  {historyQuery.isLoading ? "Loading commits…" : "No commits yet."}
                </div>
              ) : (
                <ScrollArea className="max-h-[440px] rounded-xl border border-border/40">
                  <div className="space-y-0.5 p-2">
                    {historyCommits.map((commit, index) => (
                      <button
                        key={commit.sha}
                        type="button"
                        onClick={() => {
                          setSelectedPath(project.id, null);
                          setSelectedCommit(
                            project.id,
                            selectedCommit === commit.sha && !selectedPath ? null : commit.sha,
                          );
                        }}
                        className={cn(
                          "flex w-full gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
                          activeHistoryCommit?.sha === commit.sha &&
                            !selectedPath &&
                            "bg-primary/10",
                        )}
                      >
                        <div className="relative flex w-4 shrink-0 justify-center pt-1">
                          {index < historyCommits.length - 1 ? (
                            <span className="absolute top-4 h-[calc(100%-0.25rem)] w-px bg-border/60" />
                          ) : null}
                          <span
                            className={cn(
                              "relative z-10 mt-0.5 size-2 rounded-full border bg-card",
                              commit.isHead ? "border-primary bg-primary" : "border-primary/40",
                            )}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground">
                            {commit.subject}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-mono">{commit.shortSha}</span>
                            <span>{commit.authorName}</span>
                            <span>{formatGitTimestamp(commit.authoredAt)}</span>
                          </div>
                        </div>
                        {commit.isHead ? (
                          <Badge size="sm" variant="secondary" className="shrink-0 self-start">
                            HEAD
                          </Badge>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </div>
          </div>
        </div>
      </GitEnvironmentGate>

      {!isBasicMode ? (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[1px]"
            onClick={() => handleWorkspaceModeChange("basic")}
          />
          <div className="fixed right-0 top-0 z-40 flex h-full w-full max-w-[40rem] min-h-0 min-w-0 flex-col gap-4 overflow-y-auto overflow-x-hidden border-l border-border/70 bg-background/96 p-5 sm:p-6">
            <Card className="min-w-0">
              <CardHeader className="min-w-0 border-b border-border/60 pb-4">
                <CardTitle>{branchesSection.title}</CardTitle>
                <CardDescription className="break-words">
                  {branchesSection.description}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 pt-6">
                <div className="space-y-2 rounded-xl border border-border/70 bg-background/70 p-3">
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    New Branch
                  </div>
                  <div className="flex min-w-0 gap-2">
                    <Input
                      className="min-w-0 flex-1"
                      value={branchDraft}
                      onChange={(event) => setBranchDraft(event.target.value)}
                      placeholder="new-branch-name"
                      onKeyDown={(event) => {
                        if (event.key !== "Enter") return;
                        const next = branchDraft.trim();
                        if (next.length === 0) return;
                        branchCreateMutation.mutate(next);
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="shrink-0"
                      disabled={branchDraft.trim().length === 0 || branchCreateMutation.isPending}
                      onClick={() => branchCreateMutation.mutate(branchDraft.trim())}
                    >
                      <PlusIcon className="size-3.5" />
                      Create
                    </Button>
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded-xl border border-border/70 bg-background/70 p-3">
                    <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                      Local
                    </div>
                    <div className="mt-1 text-lg font-semibold text-foreground">
                      {localBranches.length}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/70 p-3">
                    <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                      Remote
                    </div>
                    <div className="mt-1 text-lg font-semibold text-foreground">
                      {remoteBranches.length}
                    </div>
                  </div>
                </div>
                <ScrollArea className="max-h-72 rounded-xl border border-border/70">
                  <div className="space-y-1 p-2">
                    {branchesQuery.data?.branches.length ? (
                      branchesQuery.data.branches.map((branch: GitBranch) => (
                        <div
                          key={`${branch.isRemote ? "remote" : "local"}:${branch.name}`}
                          className={cn(
                            "rounded-lg border px-3 py-2 text-sm",
                            branchToolsTarget === branch.name && !branch.isRemote
                              ? "border-primary/40 bg-primary/10"
                              : "border-border/60 bg-background/30",
                          )}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              className="min-w-0 flex-1 text-left"
                              onClick={() => {
                                if (!branch.isRemote) {
                                  setBranchToolsTarget(branch.name);
                                }
                              }}
                            >
                              <div className="truncate font-medium text-foreground">
                                {branch.name}
                              </div>
                              <div className="mt-1 text-xs text-muted-foreground">
                                {branch.isRemote
                                  ? branch.remoteName
                                    ? `Remote · ${branch.remoteName}`
                                    : "Remote"
                                  : branch.isDefault
                                    ? "Default branch"
                                    : "Local branch"}
                              </div>
                            </button>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {branch.current ? (
                                <Badge size="sm" variant="secondary">
                                  Current
                                </Badge>
                              ) : null}
                              {!branch.isRemote ? (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={branch.current || branchCheckoutMutation.isPending}
                                  onClick={() => branchCheckoutMutation.mutate(branch.name)}
                                >
                                  Checkout
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="px-2 py-3 text-sm text-muted-foreground">
                        {branchesQuery.isLoading ? "Loading branches..." : "No branch data yet."}
                      </div>
                    )}
                  </div>
                </ScrollArea>
                <Collapsible open={branchManagerOpen} onOpenChange={setBranchManagerOpen}>
                  <div className="rounded-xl border border-border/70 bg-background/60">
                    <CollapsibleTrigger className="flex w-full min-w-0 items-center justify-between gap-3 px-3 py-3 text-left">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground">Branch management</div>
                        <div className="mt-1 break-words text-xs text-muted-foreground">
                          Rename, connect upstream, or remove a branch when needed.
                        </div>
                      </div>
                      <div className="shrink-0">
                        {branchManagerOpen ? (
                          <ChevronUpIcon className="size-4 text-muted-foreground" />
                        ) : (
                          <ChevronDownIcon className="size-4 text-muted-foreground" />
                        )}
                      </div>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t border-border/70">
                      <div className="space-y-3 p-3">
                        <Select
                          value={branchToolsTarget}
                          onValueChange={(value) => setBranchToolsTarget(value ?? "")}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Choose a local branch" />
                          </SelectTrigger>
                          <SelectPopup>
                            <div className="px-2 py-2">
                              <Input
                                value={branchToolsSearch}
                                onChange={(event) => setBranchToolsSearch(event.target.value)}
                                onKeyDown={(event) => event.stopPropagation()}
                                placeholder="Search local branches"
                              />
                            </div>
                            <SelectSeparator />
                            {filteredBranchToolOptions.length ? (
                              filteredBranchToolOptions.map((branchName) => (
                                <SelectItem key={branchName} value={branchName}>
                                  {branchName}
                                </SelectItem>
                              ))
                            ) : (
                              <div className="px-3 py-2 text-sm text-muted-foreground">
                                No local branches found.
                              </div>
                            )}
                          </SelectPopup>
                        </Select>
                        <div className="flex gap-2">
                          <Input
                            value={renameDraft}
                            onChange={(event) => setRenameDraft(event.target.value)}
                            placeholder="rename-branch"
                            disabled={!branchToolsBranch}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                handleRenameBranch();
                              }
                            }}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              !branchToolsBranch ||
                              renameDraft.trim().length === 0 ||
                              renameDraft.trim() === branchToolsBranch.name ||
                              branchToolsBusy
                            }
                            onClick={handleRenameBranch}
                          >
                            <PencilIcon className="size-3.5" />
                            Rename
                          </Button>
                        </div>
                        <div className="flex gap-2">
                          <Select
                            value={upstreamSelection}
                            onValueChange={(value) => setUpstreamSelection(value ?? "")}
                          >
                            <SelectTrigger className="flex-1">
                              <SelectValue placeholder="Choose a remote branch" />
                            </SelectTrigger>
                            <SelectPopup>
                              <div className="px-2 py-2">
                                <Input
                                  value={upstreamSearch}
                                  onChange={(event) => setUpstreamSearch(event.target.value)}
                                  onKeyDown={(event) => event.stopPropagation()}
                                  placeholder="Search remote branches"
                                />
                              </div>
                              <SelectSeparator />
                              {filteredUpstreamOptions.length ? (
                                filteredUpstreamOptions.map((branch) => (
                                  <SelectItem key={branch.name} value={branch.name}>
                                    <span className="flex min-w-0 items-center justify-between gap-2">
                                      <span className="truncate">{branch.name}</span>
                                      <Badge size="sm" variant="info">
                                        Remote
                                      </Badge>
                                    </span>
                                  </SelectItem>
                                ))
                              ) : (
                                <div className="px-3 py-2 text-sm text-muted-foreground">
                                  No remote branches found.
                                </div>
                              )}
                            </SelectPopup>
                          </Select>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              !branchToolsBranch || !selectedUpstreamBranch || branchToolsBusy
                            }
                            onClick={handleSetUpstream}
                          >
                            Track
                          </Button>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="justify-start text-destructive hover:text-destructive"
                          disabled={
                            !branchToolsBranch || branchToolsBranch.current || branchToolsBusy
                          }
                          onClick={() => void handleDeleteBranch()}
                        >
                          <XIcon className="size-3.5" />
                          Delete Branch
                        </Button>
                        <Badge size="sm" variant="error">
                          Destructive
                        </Badge>
                      </div>
                    </CollapsibleContent>
                  </div>
                </Collapsible>
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="min-w-0 border-b border-border/60 pb-4">
                <CardTitle>{advancedActionsSection.title}</CardTitle>
                <CardDescription className="break-words">
                  {advancedActionsSection.description}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 pt-6">
                <Collapsible open={advancedActionsOpen} onOpenChange={setAdvancedActionsOpen}>
                  <div className="rounded-xl border border-border/70 bg-background/60">
                    <CollapsibleTrigger className="flex w-full min-w-0 items-center justify-between gap-3 px-3 py-3 text-left">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground">Merge / Rebase</div>
                        <div className="mt-1 break-words text-xs text-muted-foreground">
                          Start or resume long-running branch operations.
                        </div>
                      </div>
                      <div className="shrink-0">
                        {advancedActionsOpen ? (
                          <ChevronUpIcon className="size-4 text-muted-foreground" />
                        ) : (
                          <ChevronDownIcon className="size-4 text-muted-foreground" />
                        )}
                      </div>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t border-border/70">
                      <div className="space-y-3 p-3">
                        {currentOperation ? (
                          <div className="rounded-lg border border-border/70 bg-background/50 p-3 text-sm text-muted-foreground">
                            The active {currentOperation.kind} is already surfaced in the main
                            workspace above.
                          </div>
                        ) : (
                          <>
                            <Select
                              value={operationBranch}
                              onValueChange={(value) => setOperationBranch(value ?? "")}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue placeholder="Choose a branch" />
                              </SelectTrigger>
                              <SelectPopup className="max-h-80">
                                <div className="px-2 py-2">
                                  <Input
                                    value={operationBranchSearch}
                                    onChange={(event) =>
                                      setOperationBranchSearch(event.target.value)
                                    }
                                    onKeyDown={(event) => event.stopPropagation()}
                                    placeholder="Search branches"
                                  />
                                </div>
                                <SelectSeparator />
                                {filteredLocalOperationBranchOptions.length ? (
                                  <SelectGroup>
                                    <SelectGroupLabel>Local Branches</SelectGroupLabel>
                                    {filteredLocalOperationBranchOptions.map((branch) => (
                                      <SelectItem key={branch.value} value={branch.value}>
                                        <span className="flex min-w-0 items-center justify-between gap-2">
                                          <span className="truncate">{branch.label}</span>
                                          <Badge size="sm" variant="success">
                                            Local
                                          </Badge>
                                        </span>
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                ) : null}
                                {filteredLocalOperationBranchOptions.length &&
                                filteredRemoteOperationBranchOptions.length ? (
                                  <SelectSeparator />
                                ) : null}
                                {filteredRemoteOperationBranchOptions.length ? (
                                  <SelectGroup>
                                    <SelectGroupLabel>Remote Branches</SelectGroupLabel>
                                    {filteredRemoteOperationBranchOptions.map((branch) => (
                                      <SelectItem key={branch.value} value={branch.value}>
                                        <span className="flex min-w-0 items-center justify-between gap-2">
                                          <span className="truncate">{branch.label}</span>
                                          <Badge size="sm" variant="info">
                                            Remote
                                          </Badge>
                                        </span>
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                ) : null}
                                {filteredLocalOperationBranchOptions.length === 0 &&
                                filteredRemoteOperationBranchOptions.length === 0 ? (
                                  <div className="px-3 py-2 text-sm text-muted-foreground">
                                    No branches found.
                                  </div>
                                ) : null}
                              </SelectPopup>
                            </Select>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                type="button"
                                size="sm"
                                disabled={operationBranch.length === 0 || gitTaskInFlight !== null}
                                onClick={handleStartMerge}
                              >
                                Merge Into Current
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={operationBranch.length === 0 || gitTaskInFlight !== null}
                                onClick={handleStartRebase}
                              >
                                Rebase Onto Selected
                              </Button>
                            </div>
                          </>
                        )}
                      </div>
                    </CollapsibleContent>
                  </div>
                </Collapsible>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={changedFiles.length === 0 || gitTaskInFlight !== null}
                    onClick={() => void handleSaveStash()}
                  >
                    Stash Changes
                    <Badge size="sm" variant="secondary">
                      Risky
                    </Badge>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={changedFiles.length === 0 || gitTaskInFlight !== null}
                    onClick={() => void handleDiscardAll()}
                  >
                    Discard All
                    <Badge size="sm" variant="error">
                      Destructive
                    </Badge>
                  </Button>
                </div>
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="min-w-0 border-b border-border/60 pb-4">
                <CardTitle>Commit tools</CardTitle>
                <CardDescription className="break-words">
                  Revert or cherry-pick a commit by its hash, or tag a point in history.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-6">
                <div className="space-y-2 rounded-xl border border-border/70 bg-background/70 p-3">
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    Revert / Cherry-pick
                  </div>
                  <p className="text-[11px] text-muted-foreground/80">
                    Paste a commit hash (or use the selected commit). <strong>Revert</strong> makes
                    a new commit that undoes it; <strong>cherry-pick</strong> copies it onto this
                    branch.
                  </p>
                  <div className="flex min-w-0 gap-2">
                    <Input
                      className="min-w-0 flex-1 font-mono"
                      value={commitToolSha}
                      onChange={(event) => setCommitToolSha(event.target.value)}
                      placeholder={selectedCommit ? selectedCommit.slice(0, 12) : "commit hash"}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={gitTaskInFlight !== null}
                      onClick={() => handleRevertCommit(commitToolSha || (selectedCommit ?? ""))}
                    >
                      Revert
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={gitTaskInFlight !== null}
                      onClick={() => handleCherryPick(commitToolSha || (selectedCommit ?? ""))}
                    >
                      Cherry-pick
                    </Button>
                  </div>
                </div>
                <div className="space-y-2 rounded-xl border border-border/70 bg-background/70 p-3">
                  <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                    Create tag
                  </div>
                  <p className="text-[11px] text-muted-foreground/80">
                    A tag is a named bookmark for a commit (e.g. a release like <code>v1.0.0</code>
                    ). Tags the selected commit, or HEAD if none is selected.
                  </p>
                  <div className="flex min-w-0 gap-2">
                    <Input
                      className="min-w-0 flex-1"
                      value={tagNameDraft}
                      onChange={(event) => setTagNameDraft(event.target.value)}
                      placeholder="v1.0.0"
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          handleCreateTag(tagNameDraft, selectedCommit ?? undefined);
                          setTagNameDraft("");
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="shrink-0"
                      disabled={tagNameDraft.trim().length === 0 || gitTaskInFlight !== null}
                      onClick={() => {
                        handleCreateTag(tagNameDraft, selectedCommit ?? undefined);
                        setTagNameDraft("");
                      }}
                    >
                      Create tag
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card className="min-h-0 min-w-0">
              <CardHeader className="min-w-0 border-b border-border/60 pb-4">
                <CardTitle>{historySection.title}</CardTitle>
                <CardDescription className="break-words">
                  {historySection.description}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 pt-6">
                <ScrollArea className="max-h-80 rounded-xl border border-border/70">
                  <div className="space-y-1 p-2">
                    {historyCommits.length ? (
                      historyCommits.map((commit, index) => (
                        <button
                          key={commit.sha}
                          type="button"
                          onClick={() => {
                            setSelectedPath(project.id, null);
                            setSelectedCommit(
                              project.id,
                              selectedCommit === commit.sha && !selectedPath ? null : commit.sha,
                            );
                          }}
                          className={cn(
                            "flex w-full gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
                            activeHistoryCommit?.sha === commit.sha &&
                              !selectedPath &&
                              "bg-primary/10",
                          )}
                        >
                          <div className="relative flex w-5 shrink-0 justify-center pt-1">
                            {index < historyCommits.length - 1 ? (
                              <span className="absolute top-5 h-[calc(100%-0.25rem)] w-px bg-linear-to-b from-primary/50 via-border/80 to-border/40" />
                            ) : null}
                            <span
                              className={cn(
                                "relative z-10 mt-0.5 size-2.5 rounded-full border bg-card shadow-sm",
                                commit.isHead ? "border-primary bg-primary" : "border-primary/40",
                              )}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-foreground">
                              {commit.subject}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span>{commit.shortSha}</span>
                              <span>{commit.authorName}</span>
                              <span>{formatGitTimestamp(commit.authoredAt)}</span>
                            </div>
                            {commit.refs.length ? (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {commit.refs.slice(0, 4).map((ref) => {
                                  const refInfo = classifyGitHistoryRef(ref);
                                  return (
                                    <Badge
                                      key={`${commit.sha}:${ref}`}
                                      size="sm"
                                      variant={refInfo.variant}
                                    >
                                      {refInfo.label}
                                    </Badge>
                                  );
                                })}
                                {commit.refs.length > 4 ? (
                                  <Badge size="sm" variant="outline">
                                    +{commit.refs.length - 4} more
                                  </Badge>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          {commit.isHead ? (
                            <Badge size="sm" variant="secondary">
                              HEAD
                            </Badge>
                          ) : null}
                        </button>
                      ))
                    ) : (
                      <div className="px-3 py-4 text-sm text-muted-foreground">
                        {historyQuery.isLoading ? "Loading commit history..." : "No commits yet."}
                      </div>
                    )}
                  </div>
                </ScrollArea>
                <Collapsible open={stashPanelOpen} onOpenChange={setStashPanelOpen}>
                  <div className="rounded-xl border border-border/70 bg-background/60">
                    <CollapsibleTrigger className="flex w-full min-w-0 items-center justify-between gap-3 px-3 py-3 text-left">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground">
                          {stashesSection.title}
                        </div>
                        <div className="mt-1 break-words text-xs text-muted-foreground">
                          {stashesSection.description}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge size="sm" variant="outline">
                          {stashEntries.length}
                        </Badge>
                        {stashPanelOpen ? (
                          <ChevronUpIcon className="size-4 text-muted-foreground" />
                        ) : (
                          <ChevronDownIcon className="size-4 text-muted-foreground" />
                        )}
                      </div>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="border-t border-border/70">
                      <div className="space-y-3 p-3">
                        <div className="space-y-2">
                          <Input
                            value={stashMessage}
                            onChange={(event) => setStashMessage(event.target.value)}
                            placeholder="Optional stash message"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={changedFiles.length === 0 || gitTaskInFlight !== null}
                            onClick={() => void handleSaveStash()}
                          >
                            Save Stash
                          </Button>
                        </div>
                        <Separator />
                        <ScrollArea className="h-56 rounded-lg border border-border/70">
                          <div className="space-y-2 p-2">
                            {stashEntries.length ? (
                              stashEntries.map((entry) => (
                                <div
                                  key={entry.stashRef}
                                  className="rounded-lg border border-border/70 bg-card/40 p-2"
                                >
                                  <div className="text-sm font-medium text-foreground">
                                    {entry.stashRef}
                                  </div>
                                  <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                                    {entry.message}
                                  </div>
                                  <div className="mt-1 text-[11px] text-muted-foreground/80">
                                    {entry.shortSha} · {formatGitTimestamp(entry.createdAt)}
                                  </div>
                                  <div className="mt-2 flex flex-wrap gap-1.5">
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      disabled={gitTaskInFlight !== null}
                                      onClick={() => handleApplyStash(entry.stashRef, false)}
                                    >
                                      Apply
                                    </Button>
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      disabled={gitTaskInFlight !== null}
                                      onClick={() => handleApplyStash(entry.stashRef, true)}
                                    >
                                      Pop
                                    </Button>
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="ghost"
                                      disabled={gitTaskInFlight !== null}
                                      onClick={() => void handleDropStash(entry.stashRef)}
                                    >
                                      Drop
                                    </Button>
                                  </div>
                                </div>
                              ))
                            ) : (
                              <div className="px-2 py-3 text-sm text-muted-foreground">
                                {stashQuery.isLoading ? "Loading stashes..." : "No stashes yet."}
                              </div>
                            )}
                          </div>
                        </ScrollArea>
                      </div>
                    </CollapsibleContent>
                  </div>
                </Collapsible>
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}

      <Dialog open={releaseDialogOpen} onOpenChange={setReleaseDialogOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Trigger a release</DialogTitle>
              <DialogDescription>
                Dispatches the repository release workflow to build and publish installers for this
                version. Needs the GitHub CLI signed in.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Input
                autoFocus
                value={releaseVersion}
                onChange={(event) => setReleaseVersion(event.target.value)}
                placeholder="e.g. 1.2.16"
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    releaseVersion.trim().length > 0 &&
                    releaseBranch.trim().length > 0
                  ) {
                    event.preventDefault();
                    onDispatchRelease(releaseVersion, releaseBranch);
                    setReleaseDialogOpen(false);
                  }
                }}
              />
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Release from branch
                <Select
                  value={releaseBranch}
                  onValueChange={(value) => setReleaseBranch(value ?? "")}
                >
                  <SelectTrigger className="h-8 w-full sm:text-sm">
                    <SelectValue placeholder="Select branch" />
                  </SelectTrigger>
                  <SelectPopup>
                    {localBranches.length === 0 ? (
                      <SelectItem value={releaseBranch}>{releaseBranch || "main"}</SelectItem>
                    ) : (
                      localBranches.map((branch) => (
                        <SelectItem key={branch.name} value={branch.name}>
                          {branch.name}
                        </SelectItem>
                      ))
                    )}
                  </SelectPopup>
                </Select>
              </label>
              <div className="rounded-md bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                {releaseVersion.trim().length > 0 && releaseBranch.trim().length > 0
                  ? `gh workflow run release.yml --ref ${releaseBranch.trim()} --field version=${releaseVersion.trim().replace(/^v/, "")}`
                  : "Type a version and pick a branch to enable the release."}
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReleaseDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={releaseVersion.trim().length === 0 || releaseBranch.trim().length === 0}
                onClick={() => {
                  onDispatchRelease(releaseVersion, releaseBranch);
                  setReleaseDialogOpen(false);
                }}
              >
                <RocketIcon className="size-4" />
                Trigger release
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>

      <Dialog open={createBranchOpen} onOpenChange={setCreateBranchOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Create a new branch</DialogTitle>
              <DialogDescription>
                Branches off the current branch ({branchHeadline}) and switches to it.
              </DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              value={createBranchName}
              onChange={(event) => setCreateBranchName(event.target.value)}
              placeholder="feature/my-change"
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleCreateAndCheckoutBranch();
                }
              }}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateBranchOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={
                  createBranchName.trim().length === 0 ||
                  branchCreateMutation.isPending ||
                  branchCheckoutMutation.isPending
                }
                onClick={() => void handleCreateAndCheckoutBranch()}
              >
                Create & switch
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>

      <Dialog open={discardAllConfirmOpen} onOpenChange={setDiscardAllConfirmOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Discard all local changes?</DialogTitle>
              <DialogDescription>
                This is destructive and cannot be undone. Type <code>DISCARD</code> to confirm.
              </DialogDescription>
            </DialogHeader>
            <Input
              value={discardAllConfirmText}
              onChange={(event) => setDiscardAllConfirmText(event.target.value)}
              placeholder="Type DISCARD"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDiscardAllConfirmOpen(false);
                  emitGitWorkspaceTelemetry("git_action_cancelled_confirm_dialog", {
                    action: "discard_all",
                  });
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={discardAllConfirmText.trim() !== "DISCARD"}
                onClick={() => {
                  setDiscardAllConfirmOpen(false);
                  executeDiscardAll();
                }}
              >
                Discard All
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>

      <Dialog open={deleteBranchConfirmOpen} onOpenChange={setDeleteBranchConfirmOpen}>
        <DialogPopup>
          <DialogPanel>
            <DialogHeader>
              <DialogTitle>Delete branch {branchToolsBranch?.name}?</DialogTitle>
              <DialogDescription>
                This can permanently remove branch history if forced. Type{" "}
                <code>{`DELETE ${branchToolsBranch?.name ?? ""}`}</code> to confirm.
              </DialogDescription>
            </DialogHeader>
            <Input
              value={deleteBranchConfirmText}
              onChange={(event) => setDeleteBranchConfirmText(event.target.value)}
              placeholder={`Type DELETE ${branchToolsBranch?.name ?? ""}`}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDeleteBranchConfirmOpen(false);
                  emitGitWorkspaceTelemetry("git_action_cancelled_confirm_dialog", {
                    action: "delete_branch",
                  });
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={
                  deleteBranchConfirmText.trim() !== `DELETE ${branchToolsBranch?.name ?? ""}`
                }
                onClick={() => {
                  setDeleteBranchConfirmOpen(false);
                  executeDeleteBranch();
                }}
              >
                Delete Branch
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      {confirmDialog}
    </div>
  );
}

function formatGitTimestamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function GitChangeSection(props: {
  title: string;
  description: string;
  files: ReadonlyArray<GitStatusFile>;
  selectedPath: string | null;
  emptyLabel: string;
  selectLabel: string;
  actionDisabled: boolean;
  onSelectFile: (filePath: string) => void;
  onResolveFile?: (file: GitStatusFile) => void;
  onFixWithAi?: (file: GitStatusFile) => void;
  onOpenFile?: (filePath: string) => void | Promise<void>;
  onStageFile?: (file: GitStatusFile) => void;
  onUnstageFile?: (file: GitStatusFile) => void;
  onUseOurs?: (file: GitStatusFile) => void;
  onUseTheirs?: (file: GitStatusFile) => void;
  onDiscardFile: (file: GitStatusFile) => void;
}) {
  const toneDot =
    props.title === "Conflicts"
      ? "bg-destructive"
      : props.title === "Staged"
        ? "bg-emerald-500"
        : props.title === "Untracked"
          ? "bg-sky-500"
          : "bg-amber-500";
  if (props.files.length === 0) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 px-1">
        <span className={cn("size-1.5 rounded-full", toneDot)} />
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {props.title}
        </span>
        <span className="text-[11px] text-muted-foreground/60">{props.files.length}</span>
      </div>
      <div className="space-y-0.5">
        {props.files.map((file) => {
          const lastSlash = file.path.lastIndexOf("/");
          const dir = lastSlash >= 0 ? file.path.slice(0, lastSlash + 1) : "";
          const base = lastSlash >= 0 ? file.path.slice(lastSlash + 1) : file.path;
          const isSelected = props.selectedPath === file.path;
          return (
            <div
              key={`${props.title}:${file.path}`}
              className={cn(
                "group flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 transition-colors",
                isSelected
                  ? "border-primary/40 bg-primary/10"
                  : "border-transparent hover:border-border/50 hover:bg-muted/30",
              )}
            >
              <span className={cn("size-1.5 shrink-0 rounded-full", toneDot)} />
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left text-sm"
                onClick={() => props.onSelectFile(file.path)}
                title={file.path}
              >
                {dir ? <span className="text-muted-foreground/70">{dir}</span> : null}
                <span className="font-medium text-foreground">{base}</span>
              </button>
              <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
                {file.insertions > 0 ? (
                  <span className="text-diff-addition">+{file.insertions}</span>
                ) : null}
                {file.deletions > 0 ? (
                  <span className="text-diff-deletion">-{file.deletions}</span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                {props.onResolveFile ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.actionDisabled}
                    onClick={() => props.onResolveFile?.(file)}
                  >
                    Resolve
                  </Button>
                ) : null}
                {props.onFixWithAi ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.actionDisabled}
                    onClick={() => props.onFixWithAi?.(file)}
                  >
                    Fix with AI
                  </Button>
                ) : null}
                {props.onOpenFile ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={props.actionDisabled}
                    onClick={() => void props.onOpenFile?.(file.path)}
                  >
                    Open
                  </Button>
                ) : null}
                {props.onUseOurs ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.actionDisabled}
                    onClick={() => props.onUseOurs?.(file)}
                  >
                    Ours
                  </Button>
                ) : null}
                {props.onUseTheirs ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.actionDisabled}
                    onClick={() => props.onUseTheirs?.(file)}
                  >
                    Theirs
                  </Button>
                ) : null}
                {props.onStageFile ? (
                  <Button
                    type="button"
                    size="xs"
                    disabled={props.actionDisabled}
                    onClick={() => props.onStageFile?.(file)}
                  >
                    {props.title === "Conflicts" ? "Mark Resolved" : "Stage"}
                  </Button>
                ) : null}
                {props.onUnstageFile ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.actionDisabled}
                    onClick={() => props.onUnstageFile?.(file)}
                  >
                    Unstage
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-muted-foreground hover:text-destructive"
                  disabled={props.actionDisabled}
                  onClick={() => props.onDiscardFile(file)}
                >
                  Discard
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GitConflictTextPane(props: {
  title: string;
  description: string;
  contents: string | null | undefined;
}) {
  return (
    <div className="min-h-0 rounded-xl border border-border/70 bg-background/60">
      <div className="border-b border-border/70 px-3 py-2">
        <div className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
          {props.title}
        </div>
        <div className="mt-1 text-xs text-muted-foreground">{props.description}</div>
      </div>
      <ScrollArea className="h-44">
        <pre className="px-3 py-2 font-mono text-[11px] leading-5 whitespace-pre-wrap text-foreground/90">
          {props.contents?.length ? props.contents : "No contents available for this stage."}
        </pre>
      </ScrollArea>
    </div>
  );
}

function DesktopBrowserChrome(props: {
  companion?: boolean | undefined;
  /** The controls cannot be folded away (a blank page). */
  chromePinned?: boolean | undefined;
  projectId: ProjectId;
  projectCwd: string;
  environmentId?: EnvironmentId | null | undefined;
  remoteTarget?: DesktopPreviewTunnelTarget | null | undefined;
  sessionId?: string | undefined;
  title: string;
  isChromeExpanded: boolean;
  setIsChromeExpanded: (expanded: boolean) => void;
  sessionState: DesktopBrowserSessionState;
  browserState: ProjectBrowserToolState;
  draftUrl: string;
  setDraftUrl: (url: string) => void;
  submitDraftUrl: () => void;
  normalizedUrl: string;
  setBrowserViewport: typeof workspaceShellActions.setBrowserViewport;
  toolbarTarget: HTMLElement | null;
  children: ReactNode;
}) {
  const api = readNativeApi();
  const bridge = window.desktopBridge;
  const root = useRef<HTMLDivElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const pendingAddressFocus = useRef(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findTick, setFindTick] = useState(0);

  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const recordingSessionId = props.sessionId ?? props.sessionState.sessionId;
  const [recordingBrowser, setRecordingBrowser] = useState(() =>
    isNativeBrowserRecordingActive(props.projectId, recordingSessionId),
  );
  const [changingRecording, setChangingRecording] = useState(false);
  const [finishedCapture, setFinishedCapture] = useState<
    DesktopPreviewRecordingArtifact | DesktopPreviewScreenshotArtifact | null
  >(null);
  const [pickingElement, setPickingElement] = useState(false);
  const [clearingBrowserData, setClearingBrowserData] = useState(false);
  const [recordIssueDialogOpen, setRecordIssueDialogOpen] = useState(false);
  const [issueRecording, setIssueRecording] = useState(false);
  const reproductionTasks = useAtomValue(threadsAtom, (threads) =>
    threads.filter(
      (thread) =>
        thread.projectId === props.projectId &&
        thread.environmentId === props.environmentId &&
        !thread.archivedAt,
    ),
  );
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [pendingAnnotation, setPendingAnnotation] = useState<{
    annotation: PreviewAnnotationPayload;
    projectId: ProjectId;
    sessionId: string | undefined;
  } | null>(null);
  const browserHistory = useBrowserHistoryStore((state) => state.entries);
  const recordBrowserHistory = useBrowserHistoryStore((state) => state.record);
  const clearBrowserHistory = useBrowserHistoryStore((state) => state.clear);

  useEffect(() => {
    setRecordingBrowser(isNativeBrowserRecordingActive(props.projectId, recordingSessionId));
  }, [props.projectId, recordingSessionId]);
  useEffect(() => {
    if (props.sessionState.loading || !props.sessionState.currentUrl) return;
    recordBrowserHistory({
      url: props.sessionState.currentUrl,
      title: props.sessionState.pageTitle?.trim() || props.sessionState.currentUrl,
      visitedAt: new Date().toISOString(),
    });
  }, [
    props.sessionState.currentUrl,
    props.sessionState.loading,
    props.sessionState.pageTitle,
    recordBrowserHistory,
  ]);

  const sessionArg = props.sessionId
    ? { projectId: props.projectId, sessionId: props.sessionId }
    : { projectId: props.projectId };
  const focusAddress = () => {
    const input = addressField.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.select();
    } else {
      pendingAddressFocus.current = true;
      props.setIsChromeExpanded(true);
    }
  };
  useLayoutEffect(() => {
    const input = addressField.current;
    if (!input || !pendingAddressFocus.current) return;
    pendingAddressFocus.current = false;
    input.focus({ preventScroll: true });
    input.select();
  }, [props.isChromeExpanded]);

  const reload = (ignoreCache = false) =>
    void bridge?.reloadBrowserSession({ ...sessionArg, ignoreCache });
  const closeFind = () => {
    setFindOpen(false);
    void bridge?.stopFindInBrowser?.(sessionArg);
    focusAddress();
  };
  const onKeyDown = useBrowserShortcuts({
    root,
    projectId: props.projectId,
    sessionId: props.sessionId ?? "browser",
    handle: (shortcut) => {
      if (shortcut === "preview.focusUrl") {
        focusAddress();
        return true;
      }
      if (!bridge || shortcut === "preview.toggle") return false;
      if (shortcut === "preview.refresh") {
        reload();
      } else if (shortcut === "preview.find") {
        if (!bridge.findInBrowser) return false;
        setFindOpen(true);
        setFindTick((tick) => tick + 1);
      } else {
        void bridge.setBrowserZoomFactor({
          ...sessionArg,
          zoomFactor:
            shortcut === "preview.resetZoom"
              ? 1
              : stepBrowserZoom(
                  props.sessionState.zoomFactor,
                  shortcut === "preview.zoomIn" ? 1 : -1,
                ),
        });
      }
      return true;
    },
  });

  const externalUrl = props.sessionState.currentUrl ?? props.normalizedUrl;
  const openExternally =
    props.environmentId &&
    !isLocalPreviewEnvironment(props.environmentId) &&
    (parseLoopbackUrlPort(externalUrl) !== null ||
      parseLoopbackUrlPort(props.normalizedUrl) !== null)
      ? undefined
      : () => void api?.shell.openExternal(externalUrl);

  const clearBrowserData = useCallback(
    async (clear?: "cookies" | "cache") => {
      if (!bridge || clearingBrowserData) return;
      const data = clear ?? "cookies, cache, and site storage";
      const confirmed = await showCustomConfirm(
        clear === "cache"
          ? "Clear the cache for this browser profile?"
          : `Clear ${data} for this browser profile? This will sign you out of sites using the same profile.`,
      );
      if (!confirmed) return;
      setClearingBrowserData(true);
      try {
        await bridge.clearBrowserSessionData({ ...sessionArg, ...(clear ? { clear } : {}) });
        toastManager.add({
          type: "success",
          title: "Browser data cleared",
          description: "The browser data was cleared and the page was reloaded.",
        });
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: "Could not clear browser data",
          description: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        setClearingBrowserData(false);
      }
    },
    [bridge, clearingBrowserData, sessionArg],
  );
  const captureScreenshot = useCallback(async () => {
    if (!bridge || capturingScreenshot) return;
    setCapturingScreenshot(true);
    try {
      const artifact = await bridge.captureBrowserScreenshot(
        props.sessionId
          ? { projectId: props.projectId, sessionId: props.sessionId }
          : { projectId: props.projectId },
      );
      setFinishedCapture(artifact);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Could not capture browser screenshot",
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setCapturingScreenshot(false);
    }
  }, [bridge, capturingScreenshot, props.projectId, props.sessionId]);
  const toggleRecording = useCallback(async () => {
    if (!bridge || changingRecording) return;
    setChangingRecording(true);
    try {
      if (isNativeBrowserRecordingActive(props.projectId, recordingSessionId)) {
        const artifact = await stopNativeBrowserRecording(
          bridge,
          props.projectId,
          recordingSessionId,
        );
        setRecordingBrowser(false);
        setFinishedCapture(artifact);
      } else {
        await startNativeBrowserRecording(bridge, props.projectId, recordingSessionId);
        setRecordingBrowser(true);
        toastManager.add({
          type: "success",
          title: "Browser recording started",
          description: "Use Stop recording when you are finished.",
        });
      }
    } catch (cause) {
      setRecordingBrowser(isNativeBrowserRecordingActive(props.projectId, recordingSessionId));
      toastManager.add({
        type: "error",
        title: recordingBrowser
          ? "Could not stop browser recording"
          : "Could not start browser recording",
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setChangingRecording(false);
    }
  }, [bridge, changingRecording, props.projectId, recordingBrowser, recordingSessionId]);
  const pickElement = useCallback(async () => {
    if (!bridge || pickingElement) return;
    setPickingElement(true);
    try {
      const annotation = await bridge.pickBrowserElement(
        props.sessionId
          ? { projectId: props.projectId, sessionId: props.sessionId }
          : { projectId: props.projectId },
      );
      if (!annotation) return;
      setPendingAnnotation({ annotation, projectId: props.projectId, sessionId: props.sessionId });
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: "Could not pick browser element",
        description: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setPickingElement(false);
    }
  }, [bridge, pickingElement, props.projectId, props.sessionId]);
  const attachAnnotation = useCallback(
    (annotation: PreviewAnnotationPayload, title = "Element attached to chat") => {
      window.dispatchEvent(
        new CustomEvent<PreviewAnnotationPickedDetail>(PREVIEW_ANNOTATION_PICKED_EVENT, {
          detail: { projectId: props.projectId, annotation },
        }),
      );
      toastManager.add({
        type: "success",
        title,
        description: "Review or remove the preview context in the composer before sending.",
      });
      setPendingAnnotation(null);
    },
    [props.projectId],
  );

  const activeRecordingControls = (
    <>
      {recordingBrowser && (
        <Button
          size="xs"
          variant="destructive"
          disabled={changingRecording}
          onClick={() => void toggleRecording()}
        >
          <SquareIcon className="size-3" />
          Stop video recording
        </Button>
      )}
      {issueRecording && (
        <Button size="xs" variant="destructive" onClick={() => setRecordIssueDialogOpen(true)}>
          <SquareIcon className="size-3" />
          Review recording
        </Button>
      )}
    </>
  );

  return (
    <div
      ref={root}
      onKeyDown={onKeyDown}
      className={cn(
        "relative flex h-full min-h-0 flex-col",
        props.isChromeExpanded ? "gap-2 pt-2" : "",
      )}
    >
      {props.isChromeExpanded ? (
        <Card className="relative z-20">
          <CardContent className="space-y-1.5 p-2">
            {props.sessionState.pendingPermission ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 px-2.5 py-1.5 rounded bg-amber-500/10 border border-amber-500/25 text-xs text-foreground"
              >
                <div className="flex items-center gap-2 min-w-0 truncate">
                  <ShieldAlertIcon className="size-4 text-amber-500 shrink-0" />
                  <span className="truncate">
                    <strong className="font-semibold text-foreground">
                      {props.sessionState.pendingPermission.origin}
                    </strong>{" "}
                    wants access to{" "}
                    <span className="font-semibold text-amber-600 dark:text-amber-400">
                      {props.sessionState.pendingPermission.permission}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      void window.desktopBridge?.respondBrowserPermission?.({
                        requestId: props.sessionState.pendingPermission!.requestId,
                        granted: true,
                        remember: true,
                      });
                    }}
                  >
                    Allow
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      void window.desktopBridge?.respondBrowserPermission?.({
                        requestId: props.sessionState.pendingPermission!.requestId,
                        granted: false,
                        remember: true,
                      });
                    }}
                  >
                    Block
                  </Button>
                </div>
              </div>
            ) : null}
            <BrowserToolbar
              title={props.title}
              canGoBack={props.sessionState.canGoBack}
              canGoForward={props.sessionState.canGoForward}
              onBack={() => void bridge?.goBackBrowserSession(sessionArg)}
              onForward={() => void bridge?.goForwardBrowserSession(sessionArg)}
              onReload={reload}
              loading={props.sessionState.loading}
              onStop={
                bridge?.stopBrowserSession
                  ? () => void bridge.stopBrowserSession?.(sessionArg)
                  : undefined
              }
              onExternal={openExternally}
              onCollapse={
                props.companion || props.chromePinned
                  ? undefined
                  : () => props.setIsChromeExpanded(false)
              }
              address={
                <form
                  className="flex h-9 min-w-0 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-1.5 transition-colors focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10"
                  onSubmit={(event) => {
                    event.preventDefault();
                    props.submitDraftUrl();
                  }}
                >
                  <BrowserSecurityBadge
                    compact
                    securityContext={props.sessionState.securityContext}
                    currentUrl={props.sessionState.currentUrl}
                    onOpenExternal={openExternally}
                  />
                  <Input
                    ref={addressField}
                    className="h-8 min-w-0 flex-1 border-0 bg-transparent px-1 font-mono text-xs shadow-none focus-visible:ring-0"
                    value={props.draftUrl}
                    onChange={(event) => props.setDraftUrl(event.target.value)}
                    onFocus={(event) => event.currentTarget.select()}
                    placeholder="Search or enter address"
                    aria-label={`${props.title} search or address`}
                  />
                  <ServerReadinessBadge
                    compact
                    environmentId={props.environmentId}
                    remoteTarget={props.remoteTarget}
                    currentUrl={props.sessionState.currentUrl || props.normalizedUrl}
                    onNavigateToUrl={(url) => {
                      props.setDraftUrl(url);
                      void bridge?.navigateBrowserSession({ ...sessionArg, url });
                    }}
                    onReload={() => void bridge?.reloadBrowserSession(sessionArg)}
                  />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Navigate to address"
                    title="Go to address (Enter)"
                  >
                    <ArrowRightIcon className="size-3.5" />
                  </Button>
                </form>
              }
              captureActions={[
                {
                  label: capturingScreenshot ? "Capturing screenshot…" : "Take screenshot",
                  description: "Save an image of this page",
                  icon: <CameraIcon className="size-4" />,
                  disabled: capturingScreenshot,
                  onClick: () => void captureScreenshot(),
                },
                {
                  label: recordingBrowser ? "Stop video recording" : "Record video",
                  description: "Capture a video of this tab",
                  icon: <RadioIcon className="size-4" />,
                  disabled: changingRecording,
                  active: recordingBrowser,
                  onClick: () => void toggleRecording(),
                },
                {
                  label: issueRecording ? "Review recording" : "Record issue or Quick Action",
                  description: "Capture a bug or teach a reusable browser action",
                  icon: <BugIcon className="size-4" />,
                  active: issueRecording,
                  onClick: () => setRecordIssueDialogOpen(true),
                },
              ]}
              toolActions={[
                {
                  label: props.sessionState.devToolsOpen
                    ? "Close developer tools"
                    : "Developer tools",
                  description: "Inspect the page and console",
                  icon: <BugIcon className="size-4" />,
                  active: props.sessionState.devToolsOpen,
                  onClick: () => void bridge?.toggleBrowserDevTools(sessionArg),
                },
                {
                  label: pickingElement ? "Pick on page…" : "Pick element",
                  description: "Attach an element to your task",
                  icon: <MousePointer2Icon className="size-4" />,
                  disabled: pickingElement,
                  onClick: () => void pickElement(),
                },
                {
                  label: "Compare pages",
                  description: "Compare viewports, routes, or profiles",
                  icon: <Columns2Icon className="size-4" />,
                  onClick: () => setComparisonOpen(true),
                },
              ]}
              viewControls={({ close }) => (
                <BrowserViewPanel
                  viewport={props.browserState}
                  onViewportChange={(change) =>
                    props.setBrowserViewport(props.projectId, change, props.sessionId)
                  }
                  zoomFactor={props.sessionState.zoomFactor}
                  onZoomChange={(zoomFactor) =>
                    void bridge?.setBrowserZoomFactor({ ...sessionArg, zoomFactor })
                  }
                  colorScheme={props.sessionState.colorScheme}
                  onColorSchemeChange={(colorScheme) =>
                    void bridge?.setBrowserColorScheme({ ...sessionArg, colorScheme })
                  }
                  audioMuted={props.sessionState.audioMuted}
                  onAudioMutedChange={(audioMuted) =>
                    void bridge?.setBrowserAudioMuted({ ...sessionArg, audioMuted })
                  }
                  pictureInPicture={props.sessionState.pictureInPicture}
                  onTogglePictureInPicture={() =>
                    void (props.sessionState.pictureInPicture
                      ? bridge?.closeBrowserPictureInPicture(sessionArg)
                      : bridge?.openBrowserPictureInPicture(sessionArg))
                  }
                  profileLabel={props.sessionState.profileId || "Project session"}
                  onRequestClose={close}
                  footer={
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            aria-label="Browser history"
                          >
                            <HistoryIcon className="size-3.5" /> History & data
                          </Button>
                        }
                      />
                      <MenuPopup align="start" className="max-h-80 w-96 overflow-y-auto">
                        {browserHistory.length === 0 ? (
                          <MenuItem disabled>No browser history</MenuItem>
                        ) : (
                          browserHistory.slice(0, 30).map((entry) => (
                            <MenuItem
                              key={entry.url}
                              onClick={() => {
                                props.setDraftUrl(entry.url);
                                void bridge?.navigateBrowserSession({
                                  ...sessionArg,
                                  url: entry.url,
                                });
                              }}
                            >
                              <span className="min-w-0 flex-1 truncate" title={entry.url}>
                                {entry.title}
                              </span>
                            </MenuItem>
                          ))
                        )}
                        {browserHistory.length > 0 ? (
                          <>
                            <MenuSeparator />
                            <MenuItem onClick={clearBrowserHistory}>Clear browser history</MenuItem>
                          </>
                        ) : null}
                        <MenuSeparator />
                        <MenuItem
                          disabled={clearingBrowserData}
                          onClick={() => void clearBrowserData("cookies")}
                        >
                          Clear cookies
                        </MenuItem>
                        <MenuItem
                          disabled={clearingBrowserData}
                          onClick={() => void clearBrowserData("cache")}
                        >
                          Clear cache
                        </MenuItem>
                        <MenuItem
                          disabled={clearingBrowserData}
                          onClick={() => void clearBrowserData()}
                        >
                          {clearingBrowserData ? "Clearing browser data…" : "Clear all site data"}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  }
                />
              )}
              status={
                (props.sessionState.temporaryAgentTab && !props.sessionState.userRetained) ||
                recordingBrowser ||
                issueRecording ||
                pickingElement ||
                props.sessionState.pageErrors ? (
                  <>
                    {props.sessionState.pageErrors ? (
                      <PageErrorsChip
                        errors={props.sessionState.pageErrors}
                        onSend={() =>
                          attachAnnotation(
                            pageErrorAnnotation({
                              errors: props.sessionState.pageErrors!,
                              pageUrl: props.sessionState.currentUrl ?? props.normalizedUrl,
                              pageTitle: props.sessionState.pageTitle ?? null,
                            }),
                            "Error attached to chat",
                          )
                        }
                      />
                    ) : null}
                    {activeRecordingControls}
                    {pickingElement && (
                      <span className="text-xs text-foreground">
                        Select an element on the page…
                      </span>
                    )}
                    {props.sessionState.temporaryAgentTab && !props.sessionState.userRetained ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        className="h-6 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => void bridge?.retainBrowserTab?.(sessionArg)}
                        title="Keep this tab open after agent task finishes"
                      >
                        Keep tab
                      </Button>
                    ) : null}
                  </>
                ) : null
              }
            />
          </CardContent>
        </Card>
      ) : props.toolbarTarget ? (
        createPortal(
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 pe-1">
            {activeRecordingControls}
            <div className="flex shrink-0 items-center rounded-lg border border-border/70 bg-card/60 p-0.5 shadow-2xs backdrop-blur-xs">
              <div className="flex items-center">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="h-6 w-6 rounded-md text-muted-foreground hover:bg-accent/80 hover:text-foreground transition duration-150 active:scale-95 disabled:opacity-30 disabled:pointer-events-none"
                        disabled={!props.sessionState.canGoBack}
                        onClick={() => void bridge?.goBackBrowserSession(sessionArg)}
                        aria-label="Back"
                      >
                        <ArrowLeftIcon className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom" align="center" sideOffset={6}>
                    Back
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="h-6 w-6 rounded-md text-muted-foreground hover:bg-accent/80 hover:text-foreground transition duration-150 active:scale-95 disabled:opacity-30 disabled:pointer-events-none"
                        disabled={!props.sessionState.canGoForward}
                        onClick={() => void bridge?.goForwardBrowserSession(sessionArg)}
                        aria-label="Forward"
                      >
                        <ArrowRightIcon className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom" align="center" sideOffset={6}>
                    Forward
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="h-6 w-6 rounded-md text-muted-foreground hover:bg-accent/80 hover:text-foreground transition duration-150 active:scale-95"
                        onClick={() => void bridge?.reloadBrowserSession(sessionArg)}
                        aria-label={
                          props.sessionState.loading
                            ? `${props.title} is loading`
                            : `Reload ${props.title}`
                        }
                        aria-busy={props.sessionState.loading || undefined}
                      >
                        <RefreshCwIcon
                          className={cn(
                            "size-3.5",
                            props.sessionState.loading && "animate-spin text-primary",
                          )}
                        />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom" align="center" sideOffset={6}>
                    Refresh
                  </TooltipPopup>
                </Tooltip>
              </div>

              <div className="mx-0.5 h-3.5 w-px bg-border/70" />

              <div className="flex items-center">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="h-6 w-6 rounded-md text-muted-foreground hover:bg-accent/80 hover:text-foreground transition duration-150 active:scale-95"
                        onClick={() => props.setIsChromeExpanded(true)}
                        aria-label={`Show ${props.title} controls`}
                      >
                        <PanelTopOpenIcon className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom" align="center" sideOffset={6}>
                    Show browser controls
                  </TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        className="h-6 w-6 rounded-md text-muted-foreground hover:bg-accent/80 hover:text-foreground transition duration-150 active:scale-95"
                        onClick={openExternally}
                        disabled={!openExternally}
                        aria-label={`Open ${props.title} externally`}
                      >
                        <ExternalLinkIcon className="size-3.5" />
                      </Button>
                    }
                  />
                  <TooltipPopup side="bottom" align="center" sideOffset={6}>
                    Open in external browser
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>
            <div className="h-4 w-px bg-border/60" />
          </div>,
          props.toolbarTarget,
        )
      ) : null}
      {isPrimaryEnvironment(props.environmentId ?? undefined) && (
        <BrowserHandoffControls
          key={props.sessionState.assignedTaskId ?? ""}
          state={props.sessionState}
          ownerTitle={
            reproductionTasks.find((thread) => thread.id === props.sessionState.assignedTaskId)
              ?.title
          }
          className="shrink-0 border-b border-border/70 px-3 py-1"
        />
      )}
      {findOpen && bridge?.findInBrowser && (
        <BrowserFindBar
          find={(text, direction) =>
            bridge.findInBrowser!({
              ...sessionArg,
              text,
              forward: direction.forward,
              findNext: direction.next,
            })
          }
          onClose={closeFind}
          focusTick={findTick}
        />
      )}
      <div className="relative z-0 min-h-0 flex-1 overflow-hidden">
        {props.children}
        {pendingAnnotation?.projectId === props.projectId &&
        pendingAnnotation.sessionId === props.sessionId ? (
          <BrowserAnnotationDraft
            key={pendingAnnotation.annotation.id}
            projectId={pendingAnnotation.projectId}
            sessionId={pendingAnnotation.sessionId}
            annotation={pendingAnnotation.annotation}
            onCancel={() => setPendingAnnotation(null)}
            onAttach={attachAnnotation}
          />
        ) : null}
        <RecordIssueDialog
          key={`${props.projectId}:${props.sessionId}`}
          projectCwd={props.projectCwd}
          onRecordingChange={setIssueRecording}
          availableTasks={reproductionTasks.map((thread) => ({
            id: thread.id,
            title: thread.title,
          }))}
          onReproductionCreated={async (reproduction) => {
            const task = reproductionTasks.find((thread) => thread.id === reproduction.taskId);
            if (!api || !task) throw new Error("The selected task is no longer available.");
            await api.orchestration.dispatchCommand({
              type: "message.dispatch",
              commandId: CommandId.makeUnsafe(`reproduction-${reproduction.id}`),
              threadId: task.id,
              messageId: MessageId.makeUnsafe(reproduction.id),
              text: [
                `Investigate this browser issue in ${props.projectCwd}.`,
                `Expected result: ${reproduction.expectedResult}`,
                `Reproduction: ${reproduction.specPath}`,
                `Evidence and reviewed steps: tests/e2e/reproductions/${reproduction.id}.json`,
                `Verification: ${reproduction.verificationStatus}. ${reproduction.verificationMessage ?? ""}`,
                "Run the reviewed assertions to verify any fix. Required inputs are environment variables; do not put secrets in source files.",
              ].join("\n"),
              attachments: [],
              modelSelection: task.modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
          }}
          isOpen={recordIssueDialogOpen}
          onOpenChange={setRecordIssueDialogOpen}
          projectId={props.projectId}
          sessionId={recordingSessionId}
          currentUrl={props.sessionState.currentUrl || props.normalizedUrl}
          viewport={
            props.browserState.customWidth && props.browserState.customHeight
              ? { width: props.browserState.customWidth, height: props.browserState.customHeight }
              : undefined
          }
          profileId={props.sessionState.profileId}
          assignedTaskId={props.sessionState.assignedTaskId}
        />
        {bridge && finishedCapture ? (
          <BrowserCaptureDialog
            key={finishedCapture.id}
            artifact={finishedCapture}
            bridge={bridge}
            onClose={() => setFinishedCapture(null)}
          />
        ) : null}
        <BrowserComparisonView
          isOpen={comparisonOpen}
          onOpenChange={setComparisonOpen}
          projectId={props.projectId}
          sessionId={props.sessionId}
          primaryUrl={props.sessionState.currentUrl || props.normalizedUrl}
          primaryProfileId={props.sessionState.profileId}
        />
      </div>
    </div>
  );
}

function DesktopBrowserTool(props: {
  project: Project;
  projectSettings: ProjectWorkspaceSettings;
  runningProcessIds?: ReadonlyArray<string> | undefined;
  onRunProcess?: ((processId: string) => void) | undefined;
}) {
  const searchTemplate = useSettings(resolveSearchUrlTemplate);
  const startupOverlayMotionRef = useGsapEnter<HTMLDivElement>("backdrop");
  const [api, setBrowserEnvironmentApi] = useState<Awaited<
    ReturnType<typeof environmentApi>
  > | null>(null);
  useEffect(() => {
    let active = true;
    setBrowserEnvironmentApi(null);
    void environmentApi(props.project.environmentId)
      .then((next) => {
        if (active) setBrowserEnvironmentApi(next);
      })
      .catch(() => {
        if (active) setBrowserEnvironmentApi(null);
      });
    return () => {
      active = false;
    };
  }, [props.project.environmentId]);
  const bridge = window.desktopBridge;
  const browserState = useAtomValue(workspaceShellAtom, (state) => {
    const sessionExisting =
      state.browserStateBySessionKey?.[browserSessionStateKey(props.project.id)];
    if (sessionExisting) {
      return sessionExisting;
    }
    const projectExisting = state.browserStateByProjectId[props.project.id];
    if (projectExisting) {
      return projectExisting;
    }
    return {
      currentUrl: resolveProjectDefaultBrowserUrl(props.project, props.projectSettings),
      devicePreset: "project-default",
      customWidth: null,
      customHeight: null,
      landscape: false,
      chromeExpanded: false,
    } as const;
  });
  const setBrowserCurrentUrl = useCallback((projectId: ProjectId, url: string) => {
    workspaceShellActions.setBrowserCurrentUrl(projectId, url, "browser");
  }, []);
  const setBrowserViewport: typeof workspaceShellActions.setBrowserViewport = useCallback(
    (projectId, input, sessionId) => {
      workspaceShellActions.setBrowserViewport(projectId, input, sessionId ?? "browser");
    },
    [],
  );
  const [draftUrl, setDraftUrl] = useState(browserState.currentUrl);
  const [hostState, setHostState] = useState<DesktopBrowserHostState>(
    DEFAULT_DESKTOP_BROWSER_HOST_STATE,
  );
  const [sessionState, setSessionState] = useState<DesktopBrowserSessionState>(
    createEmptyBrowserSessionState(props.project.id),
  );
  const isChromeExpanded = browserState.chromeExpanded ?? false;
  const setIsChromeExpanded = useCallback(
    (expanded: boolean) => {
      workspaceShellActions.setBrowserChromeExpanded(props.project.id, expanded, "browser");
    },
    [props.project.id],
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastRequestedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    setDraftUrl(browserState.currentUrl);
  }, [browserState.currentUrl]);

  const normalizedUrl = normalizeBrowserUrl(
    browserState.currentUrl ||
      resolveProjectDefaultBrowserUrl(props.project, props.projectSettings),
  );
  const remoteEnvironmentId = props.project.environmentId ?? null;
  const isRemoteProject = Boolean(
    remoteEnvironmentId && !isLocalPreviewEnvironment(remoteEnvironmentId),
  );
  const remotePortsState = useDiscoveredPortsState(isRemoteProject ? remoteEnvironmentId : null);
  const urlPort = parseLoopbackUrlPort(normalizedUrl);
  const remoteSupport = isRemoteProject ? classifyPreviewEnvironment(remoteEnvironmentId) : "local";
  const remoteConnected =
    !isRemoteProject ||
    Boolean(remoteEnvironmentId && connectedEnvironmentApi(remoteEnvironmentId));
  const storedRemoteTarget =
    "remoteTarget" in browserState ? (browserState.remoteTarget ?? null) : null;
  const candidateRemoteTarget =
    isRemoteProject &&
    storedRemoteTarget &&
    storedRemoteTarget.environmentId === remoteEnvironmentId &&
    (urlPort === null
      ? storedRemoteTarget.companionPorts?.length
      : remotePreviewDestination(storedRemoteTarget, urlPort) !== null)
      ? storedRemoteTarget
      : null;
  const activeRemoteTarget =
    candidateRemoteTarget &&
    remoteSupport === "remote-tunnel" &&
    remoteConnected &&
    (candidateRemoteTarget.pid === undefined ||
      supportsRemotePreviewCompanions(candidateRemoteTarget.environmentId)) &&
    (isPreviewBindingDiscovered(candidateRemoteTarget, remotePortsState.servers) ||
      isPreviewBindingDiscovered(candidateRemoteTarget))
      ? candidateRemoteTarget
      : null;
  const isRemoteLoopbackUnavailable =
    isRemoteProject && urlPort !== null && activeRemoteTarget === null;
  const initialUrlRef = useRef(normalizedUrl);
  initialUrlRef.current = isRemoteLoopbackUnavailable ? "" : normalizedUrl;
  const unavailableRef = useRef(isRemoteLoopbackUnavailable);
  unavailableRef.current = isRemoteLoopbackUnavailable;

  // Find a preset that matches the current URL.
  const allServerPresets = props.projectSettings.serverPresets ?? [];
  const runningProcessIds = props.runningProcessIds ?? [];
  const matchingIdlePreset = findMatchingIdleServerPreset(
    normalizedUrl,
    allServerPresets,
    runningProcessIds,
  );
  // A "matching running preset" is a preset whose previewUrl matches the current
  // URL AND whose terminal is actively running (i.e. it's in runningProcessIds).
  const matchingRunningPreset = (() => {
    if (!normalizedUrl || normalizedUrl.length === 0 || allServerPresets.length === 0) return null;
    const runningSet = new Set(runningProcessIds);
    const targetNorm = normalizeBrowserUrl(normalizedUrl).toLowerCase();
    for (const preset of allServerPresets) {
      if (!preset.previewUrl || preset.previewUrl.trim().length === 0) continue;
      const presetNorm = normalizeBrowserUrl(preset.previewUrl).toLowerCase();
      if (presetNorm === targetNorm || isMatchingHostPort(targetNorm, presetNorm)) {
        if (runningSet.has(preset.id)) {
          return preset;
        }
      }
    }
    return null;
  })();

  // Transient startup: the preset IS running but Chromium got ERR_CONNECTION_REFUSED
  // because the dev server hasn't finished binding. Show "Starting..." and retry.
  const isTransientStartup = Boolean(matchingRunningPreset) && Boolean(sessionState.transientError);

  // Definitive offline: there's a matching preset but it's NOT running at all,
  // OR the page failed with a non-transient error.
  const isLocalOffline =
    !isTransientStartup &&
    (Boolean(matchingIdlePreset) ||
      (Boolean(sessionState.lastError) && isLocalOrDevServerUrl(normalizedUrl)));

  // ── Auto-retry while in transient startup ──────────────────────────────────
  // When the dev server eventually starts, it emits terminal output. We listen
  // for that and trigger a throttled reload so the browser connects as soon as
  // the port is ready, without the user ever clicking anything.
  const lastRetryAtRef = useRef<number>(0);
  useEffect(() => {
    if (!bridge || !isTransientStartup || !matchingRunningPreset) {
      return;
    }
    if (!api) return;
    const serverThreadId = `server:${props.project.id}`;
    const targetTerminalId = matchingRunningPreset.id;

    const unsubscribe = api.terminal.onEvent((event) => {
      // Only react to output from the matching server preset terminal.
      if (event.threadId !== serverThreadId || event.terminalId !== targetTerminalId) {
        return;
      }
      if (event.type !== "output" && event.type !== "activity") {
        return;
      }
      // Throttle: at most one retry per 2 seconds.
      const now = Date.now();
      if (now - lastRetryAtRef.current < 2000) {
        return;
      }
      lastRetryAtRef.current = now;
      void bridge.reloadBrowserSession({ projectId: props.project.id }).catch(() => undefined);
    });

    return () => {
      unsubscribe();
    };
  }, [api, bridge, isTransientStartup, matchingRunningPreset, props.project.id]);

  useEffect(() => {
    if (!bridge) {
      return;
    }

    let disposed = false;
    const partition = resolveBrowserPartition({
      projectId: props.project.id,
      sessionId: "browser",
      partitionMode: props.projectSettings.browser?.partitionMode,
      partitionProfile: props.projectSettings.browser?.partitionProfile,
      remoteEnvironmentId: isRemoteProject ? props.project.environmentId : undefined,
    });
    void bridge
      .getBrowserHostState()
      .then((nextState) => {
        if (disposed) return;
        setHostState(nextState);
      })
      .catch(() => undefined);
    void bridge
      .getBrowserSessionState({
        projectId: props.project.id,
        sessionId: "browser",
      })
      .then((nextState) => {
        if (disposed || !nextState) return;
        setSessionState(nextState);
      })
      .catch(() => undefined);
    void bridge
      .ensureBrowserSession({
        projectId: props.project.id,
        sessionId: "browser",
        initialUrl: initialUrlRef.current,
        partition,
        remoteEnvironmentId: isRemoteProject ? props.project.environmentId : null,
        remoteTarget: activeRemoteTarget,
        // Show the page while it loads instead of a blank frame until it is done.
        waitForLoad: false,
      })
      .then(() => {
        if (disposed || unavailableRef.current) return;
        return bridge.activateBrowserSession({
          projectId: props.project.id,
          sessionId: "browser",
        });
      })
      .catch(() => undefined);

    const unsubscribe = bridge.onBrowserSessionState((nextState) => {
      if (nextState.projectId !== props.project.id || nextState.sessionId !== "browser") {
        return;
      }
      setSessionState(nextState);
    });

    return () => {
      disposed = true;
      unsubscribe();
      lastRequestedUrlRef.current = null;
      void bridge.hideBrowserSession().catch(() => undefined);
    };
  }, [
    activeRemoteTarget,
    bridge,
    isRemoteProject,
    props.project.environmentId,
    props.project.id,
    props.projectSettings.browser?.partitionMode,
    props.projectSettings.browser?.partitionProfile,
  ]);

  useDesktopBrowserNavigation({
    bridge,
    ready: hostState.available && !isRemoteLoopbackUnavailable,
    projectId: props.project.id,
    sessionId: "browser",
    currentUrl: sessionState.currentUrl,
    url: normalizedUrl,
    lastRequestedUrl: lastRequestedUrlRef,
    adoptSession: setSessionState,
    remoteEnvironmentId: isRemoteProject ? props.project.environmentId : null,
    remoteTarget: activeRemoteTarget,
  });

  const persistNativeUrl = useEffectEvent((url: string | null) => {
    if (!url || (isRemoteProject && url === "about:blank") || isRemoteLoopbackUnavailable) return;
    if (!isSameWebUrl(url, browserState.currentUrl)) setBrowserCurrentUrl(props.project.id, url);
  });
  useEffect(() => {
    persistNativeUrl(sessionState.currentUrl);
  }, [sessionState.currentUrl]);

  const selectedPreset =
    BROWSER_DEVICE_PRESETS.find((preset) => preset.id === browserState.devicePreset) ??
    BROWSER_DEVICE_PRESETS[0]!;
  const baseWidth =
    selectedPreset.id === "custom" ? browserState.customWidth : selectedPreset.width;
  const baseHeight =
    selectedPreset.id === "custom" ? browserState.customHeight : selectedPreset.height;
  const viewportWidth = browserState.landscape ? baseHeight : baseWidth;
  const viewportHeight = browserState.landscape ? baseWidth : baseHeight;

  useEffect(() => {
    if (!bridge || !hostState.available) {
      return;
    }
    const hostNode = hostRef.current;
    if (!hostNode) {
      return;
    }

    let frameId = 0;
    let lastSignature = "";
    const publishBounds = () => {
      frameId = 0;
      const cssZoom =
        (typeof document !== "undefined" && parseFloat(document.documentElement.style.zoom)) || 1.0;
      const rect = hostNode.getBoundingClientRect();
      const nextBounds = {
        projectId: props.project.id,
        x: Math.round(rect.left * cssZoom),
        y: Math.round(rect.top * cssZoom),
        width: Math.round(rect.width * cssZoom),
        height: Math.round(rect.height * cssZoom),
        visible: rect.width > 0 && rect.height > 0,
      };
      const signature = [
        nextBounds.x,
        nextBounds.y,
        nextBounds.width,
        nextBounds.height,
        nextBounds.visible ? 1 : 0,
      ].join(":");
      if (signature === lastSignature) {
        return;
      }
      lastSignature = signature;
      void bridge.setBrowserBounds(nextBounds).catch(() => undefined);
    };
    const scheduleBounds = () => {
      if (frameId !== 0) {
        return;
      }
      frameId = window.requestAnimationFrame(publishBounds);
    };

    const resizeObserver = new ResizeObserver(() => {
      scheduleBounds();
    });
    resizeObserver.observe(hostNode);
    window.addEventListener("resize", scheduleBounds);
    window.addEventListener("tabs-zoom-change", scheduleBounds);
    scheduleBounds();

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleBounds);
      window.removeEventListener("tabs-zoom-change", scheduleBounds);
      if (frameId !== 0) {
        window.cancelAnimationFrame(frameId);
      }
      void bridge
        .setBrowserBounds({
          projectId: props.project.id,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        })
        .catch(() => undefined);
    };
  }, [bridge, hostState.available, props.project.id]);

  useEffect(() => {
    if (!bridge || !hostState.available) return;
    if (isLocalOffline || isTransientStartup || isRemoteLoopbackUnavailable) {
      void bridge.hideBrowserSession().catch(() => undefined);
    } else {
      void bridge
        .activateBrowserSession({
          projectId: props.project.id,
        })
        .catch(() => undefined);
    }
  }, [
    bridge,
    hostState.available,
    isLocalOffline,
    isRemoteLoopbackUnavailable,
    isTransientStartup,
    props.project.id,
  ]);

  // Keep a ref so the overlay-detection closure below always reads the current
  // loading/error state without needing to re-register the MutationObserver.
  const sessionStateRef = useRef(sessionState);
  useEffect(() => {
    sessionStateRef.current = sessionState;
  });

  useNativeSurfaceOverlaySuspension({
    enabled: Boolean(bridge && hostState.available),
    surfaceReady: !sessionState.loading && !sessionState.lastError,
    backdropHost: hostRef,
    captureBackdrop: () => bridge!.captureBrowserSession({ projectId: props.project.id }),
    onSuspend: () => {
      void bridge?.hideBrowserSession().catch(() => undefined);
    },
    onResume: () => {
      return bridge
        ?.activateBrowserSession({
          projectId: props.project.id,
        })
        .catch(() => undefined);
    },
  });

  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const updateTarget = () => {
      setToolbarTarget(document.getElementById("project-toolbar-extra-controls"));
    };
    updateTarget();
    const observer = new MutationObserver(updateTarget);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  const submitDraftUrl = useCallback(() => {
    const destination = resolveBrowserAddressBar(draftUrl, searchTemplate);
    if (destination) setBrowserCurrentUrl(props.project.id, destination);
  }, [draftUrl, props.project.id, searchTemplate, setBrowserCurrentUrl]);

  if (!bridge || !hostState.available) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-4 p-4">
        <Card className="overflow-hidden border-border/70 bg-card/70 backdrop-blur-sm">
          <CardHeader className="border-b border-border/60 pb-4">
            <CardTitle>Embedded browser unavailable</CardTitle>
            <CardDescription>
              {hostState.reason ??
                "This desktop session does not expose the embedded browser host. Open the page in your external browser instead."}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-6">
            {isRemoteProject && urlPort !== null ? null : (
              <Button type="button" onClick={() => void api?.shell.openExternal(normalizedUrl)}>
                <ExternalLinkIcon className="size-3.5" />
                Open In Browser
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <DesktopBrowserChrome
      projectCwd={props.project.cwd}
      projectId={props.project.id}
      environmentId={props.project.environmentId}
      remoteTarget={activeRemoteTarget}
      sessionId="browser"
      title="Browser"
      isChromeExpanded={isChromeExpanded}
      setIsChromeExpanded={setIsChromeExpanded}
      sessionState={sessionState}
      browserState={browserState}
      draftUrl={draftUrl}
      setDraftUrl={setDraftUrl}
      submitDraftUrl={submitDraftUrl}
      normalizedUrl={normalizedUrl}
      setBrowserViewport={setBrowserViewport}
      toolbarTarget={toolbarTarget}
    >
      {isTransientStartup && matchingRunningPreset ? (
        <div
          ref={startupOverlayMotionRef}
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-6 bg-background/80 backdrop-blur-xl"
        >
          <div className="pointer-events-auto max-w-md w-full rounded-2xl border border-border bg-card shadow-2xl p-5 space-y-5">
            <div className="flex items-center justify-between border-b border-border/60 pb-3.5">
              <div className="flex items-center gap-2.5">
                <ServerIcon className="size-4 text-muted-foreground shrink-0" />
                <div>
                  <h2 className="text-xs font-semibold text-foreground tracking-tight">
                    Starting {matchingRunningPreset.label}...
                  </h2>
                  <p className="text-[11px] text-muted-foreground font-mono">{normalizedUrl}</p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-[10px] font-medium text-foreground">
                <Spinner className="size-3" />
                Starting
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              The dev server is starting up. The browser will load automatically once the server is
              ready.
            </p>
            <div className="flex items-center justify-between pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => workspaceShellActions.setActiveTool(props.project.id, "server")}
                className="gap-2 cursor-pointer font-medium"
              >
                <DockUfoIcon className="size-3.5" />
                Open Dock Tab
              </Button>
            </div>
          </div>
        </div>
      ) : isRemoteLoopbackUnavailable ? (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-6 bg-background/85 backdrop-blur-xl">
          <Card className="pointer-events-auto max-w-md w-full border-border bg-card shadow-2xl">
            <CardHeader>
              <CardTitle>
                {!remoteConnected
                  ? "Remote environment disconnected"
                  : remoteSupport !== "remote-tunnel"
                    ? "Remote loopback preview unavailable"
                    : `Port ${urlPort} is no longer active`}
              </CardTitle>
              <CardDescription>
                {!remoteConnected
                  ? "Reconnect the owning environment to reopen this server."
                  : remoteSupport !== "remote-tunnel"
                    ? "Remote loopback previews require a supported SSH or direct desktop connection."
                    : `Port ${urlPort} is unavailable. Open a running server from the conversation’s Servers list.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => workspaceShellActions.setActiveTool(props.project.id, "agents")}
              >
                Back to Agents
              </Button>
            </CardContent>
          </Card>
        </div>
      ) : isLocalOffline ? (
        <UniversalDevServerOfflineNotice
          preset={matchingIdlePreset}
          allPresets={props.projectSettings.serverPresets ?? []}
          url={normalizedUrl}
          onRunProcess={props.onRunProcess}
          onOpenServerTab={() => workspaceShellActions.setActiveTool(props.project.id, "server")}
        />
      ) : null}
      <BrowserViewportResizeFrame
        width={viewportWidth}
        height={viewportHeight}
        onCommit={({ width, height }) =>
          setBrowserViewport(props.project.id, {
            devicePreset: "custom",
            customWidth: width,
            customHeight: height,
            landscape: false,
          })
        }
      >
        <div ref={hostRef} className="absolute inset-0 bg-background" />
        {sessionState.loading ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-12 items-center justify-center border-b border-border/70 bg-background/80 text-sm text-muted-foreground backdrop-blur-sm">
            <Spinner className="mr-2 size-4" />
            Loading page...
          </div>
        ) : null}
        {sessionState.lastError ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
            <Card className="pointer-events-auto max-w-lg">
              <CardHeader>
                <CardTitle>Page load failed</CardTitle>
                <CardDescription>{sessionState.lastError}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() =>
                    void bridge.reloadBrowserSession({
                      projectId: props.project.id,
                    })
                  }
                >
                  <RefreshCwIcon className="size-3.5" />
                  Retry
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void api?.shell.openExternal(sessionState.currentUrl ?? normalizedUrl)
                  }
                >
                  <ExternalLinkIcon className="size-3.5" />
                  Open In Browser
                </Button>
              </CardContent>
            </Card>
          </div>
        ) : null}
      </BrowserViewportResizeFrame>
    </DesktopBrowserChrome>
  );
}

function EmbeddedBrowserTool(props: {
  project: Project;
  projectSettings: ProjectWorkspaceSettings;
  runningProcessIds?: ReadonlyArray<string> | undefined;
  onRunProcess?: ((processId: string) => void) | undefined;
}) {
  const searchTemplate = useSettings(resolveSearchUrlTemplate);
  const api = readNativeApi();
  const browserState = useAtomValue(workspaceShellAtom, (state) => {
    const sessionExisting =
      state.browserStateBySessionKey?.[browserSessionStateKey(props.project.id)];
    if (sessionExisting) {
      return sessionExisting;
    }
    const projectExisting = state.browserStateByProjectId[props.project.id];
    if (projectExisting) {
      return projectExisting;
    }
    return {
      currentUrl: resolveProjectDefaultBrowserUrl(props.project, props.projectSettings),
      devicePreset: "project-default",
      customWidth: null,
      customHeight: null,
      landscape: false,
      chromeExpanded: false,
    } as const;
  });
  const setBrowserCurrentUrl = useCallback((projectId: ProjectId, url: string) => {
    workspaceShellActions.setBrowserCurrentUrl(projectId, url, "browser");
  }, []);
  const setBrowserViewport: typeof workspaceShellActions.setBrowserViewport = useCallback(
    (projectId, input, sessionId) => {
      workspaceShellActions.setBrowserViewport(projectId, input, sessionId ?? "browser");
    },
    [],
  );
  const [draftUrl, setDraftUrl] = useState(browserState.currentUrl);
  const submitDraftUrl = () => {
    const destination = resolveBrowserAddressBar(draftUrl, searchTemplate);
    if (destination) setBrowserCurrentUrl(props.project.id, destination);
  };
  const [embedBlocked, setEmbedBlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    setDraftUrl(browserState.currentUrl);
  }, [browserState.currentUrl]);

  const normalizedUrl = normalizeBrowserUrl(
    browserState.currentUrl ||
      resolveProjectDefaultBrowserUrl(props.project, props.projectSettings),
  );

  const matchingIdlePreset = findMatchingIdleServerPreset(
    normalizedUrl,
    props.projectSettings.serverPresets ?? [],
    props.runningProcessIds ?? [],
  );

  const isLocalOffline =
    Boolean(matchingIdlePreset) || (Boolean(embedBlocked) && isLocalOrDevServerUrl(normalizedUrl));

  useEffect(() => {
    setEmbedBlocked(false);
    setLoading(true);
    const timeoutId = window.setTimeout(() => {
      setEmbedBlocked(true);
      setLoading(false);
    }, EMBED_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [normalizedUrl]);

  const selectedPreset =
    BROWSER_DEVICE_PRESETS.find((preset) => preset.id === browserState.devicePreset) ??
    BROWSER_DEVICE_PRESETS[0]!;
  const baseWidth =
    selectedPreset.id === "custom" ? browserState.customWidth : selectedPreset.width;
  const baseHeight =
    selectedPreset.id === "custom" ? browserState.customHeight : selectedPreset.height;
  const viewportWidth = browserState.landscape ? baseHeight : baseWidth;
  const viewportHeight = browserState.landscape ? baseWidth : baseHeight;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2">
      <Card className="relative z-20">
        <CardContent className="space-y-1.5 p-2">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => iframeRef.current?.contentWindow?.location.reload()}
            >
              <RefreshCwIcon className="size-3.5" />
              Refresh
            </Button>
            <div className="flex min-w-[12rem] flex-1 items-center gap-1.5">
              <Input
                className="h-8"
                value={draftUrl}
                onChange={(event) => setDraftUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  submitDraftUrl();
                }}
                placeholder="Search or enter address"
                aria-label="Search or enter address"
              />
              <Button type="button" size="xs" onClick={submitDraftUrl}>
                Go
              </Button>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void api?.shell.openExternal(normalizedUrl)}
            >
              <ExternalLinkIcon className="size-3.5" />
              External
            </Button>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  setBrowserViewport(
                    props.project.id,
                    {
                      devicePreset: browserState.devicePreset,
                      landscape: !browserState.landscape,
                    },
                    "browser",
                  )
                }
              >
                <RotateCwIcon className="size-3.5" />
                {browserState.landscape ? "Portrait" : "Landscape"}
              </Button>
              <BrowserViewportSelector
                browserState={browserState}
                projectId={props.project.id}
                sessionId="browser"
                setBrowserViewport={setBrowserViewport}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="relative z-0 min-h-0 flex-1 overflow-hidden rounded-2xl border border-border/70 bg-card p-1.5">
        {isLocalOffline ? (
          <UniversalDevServerOfflineNotice
            preset={matchingIdlePreset}
            allPresets={props.projectSettings.serverPresets ?? []}
            url={normalizedUrl}
            onRunProcess={props.onRunProcess}
            onOpenServerTab={() => workspaceShellActions.setActiveTool(props.project.id, "server")}
          />
        ) : embedBlocked ? (
          <div className="flex h-full min-h-[24rem] items-center justify-center">
            <Card className="max-w-lg">
              <CardHeader>
                <CardTitle>Embedded preview blocked</CardTitle>
                <CardDescription>
                  This URL did not finish loading inside the IDE shell. Open it in your browser
                  instead.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button type="button" onClick={() => void api?.shell.openExternal(normalizedUrl)}>
                  <ExternalLinkIcon className="size-3.5" />
                  Open In Browser
                </Button>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="flex h-full min-h-0 items-center justify-center overflow-hidden">
            <div
              className="overflow-hidden rounded-xl border border-border/70 bg-background shadow-lg"
              style={{
                width: viewportWidth ? `min(${viewportWidth}px, 100%)` : "100%",
                height: viewportHeight ? `min(${viewportHeight}px, 100%)` : "100%",
                minHeight: viewportHeight ? undefined : "100%",
              }}
            >
              {loading ? (
                <div className="flex h-12 items-center justify-center border-b border-border/70 bg-muted/30 text-sm text-muted-foreground">
                  <Spinner className="mr-2 size-4" />
                  Loading preview...
                </div>
              ) : null}
              <iframe
                ref={iframeRef}
                title={`${props.project.name} preview`}
                src={normalizedUrl}
                sandbox="allow-downloads allow-forms allow-modals allow-popups allow-scripts"
                className="h-full w-full bg-white"
                onLoad={() => {
                  setLoading(false);
                  setEmbedBlocked(false);
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function isMatchingHostPort(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    return a.protocol === b.protocol && a.host === b.host;
  } catch {
    return false;
  }
}

function isLocalOrDevServerUrl(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.includes("localhost") ||
    lower.includes("127.0.0.1") ||
    lower.includes("0.0.0.0") ||
    /^https?:\/\/[^/]+:[0-9]+/i.test(lower)
  );
}

function findMatchingIdleServerPreset(
  normalizedUrl: string,
  serverPresets: ReadonlyArray<ProjectWorkspaceSettings["serverPresets"][number]>,
  runningProcessIds: ReadonlyArray<string> = [],
) {
  if (
    !normalizedUrl ||
    normalizedUrl.length === 0 ||
    !serverPresets ||
    serverPresets.length === 0
  ) {
    return null;
  }
  const runningSet = new Set(runningProcessIds);
  const targetNorm = normalizeBrowserUrl(normalizedUrl).toLowerCase();

  for (const preset of serverPresets) {
    if (!preset.previewUrl || preset.previewUrl.trim().length === 0) continue;
    const presetNorm = normalizeBrowserUrl(preset.previewUrl).toLowerCase();
    if (presetNorm === targetNorm || isMatchingHostPort(targetNorm, presetNorm)) {
      if (!runningSet.has(preset.id)) {
        return preset;
      }
    }
  }
  return null;
}

function UniversalDevServerOfflineNotice(props: {
  preset: ProjectWorkspaceSettings["serverPresets"][number] | null;
  allPresets: ReadonlyArray<ProjectWorkspaceSettings["serverPresets"][number]>;
  url: string;
  onRunProcess?: ((processId: string) => void) | undefined;
  onOpenServerTab?: (() => void) | undefined;
}) {
  const motionRef = useGsapEnter<HTMLDivElement>("backdrop");
  return (
    <div
      ref={motionRef}
      className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center p-6 bg-background/80 backdrop-blur-xl"
    >
      <div className="pointer-events-auto max-w-md w-full rounded-2xl border border-border bg-card shadow-2xl p-5 space-y-5">
        {/* Header section with clean unboxed icon and subtle monotone pill */}
        <div className="flex items-center justify-between border-b border-border/60 pb-3.5">
          <div className="flex items-center gap-2.5">
            <DockUfoIcon className="size-4 text-muted-foreground shrink-0" />
            <div>
              <h2 className="text-xs font-semibold text-foreground tracking-tight">
                Server Offline
              </h2>
              <p className="text-[11px] text-muted-foreground font-mono">{props.url}</p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-[10px] font-medium text-muted-foreground">
            <span className="size-1.5 rounded-full bg-muted-foreground/60" />
            Not responding
          </span>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          The local development server is not running. Switch to the Dock tab to start server
          presets and view live terminal logs.
        </p>

        {/* Bottom Actions */}
        <div className="flex items-center justify-between border-t border-border/60 pt-3.5">
          {props.onOpenServerTab ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-2 cursor-pointer font-medium"
              onClick={props.onOpenServerTab}
            >
              <DockUfoIcon className="size-4" />
              Open Dock Tab
            </Button>
          ) : (
            <div />
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1.5 text-muted-foreground hover:text-foreground cursor-pointer"
            onClick={() => window.location.reload()}
          >
            <RefreshCwIcon className="size-3.5" />
            Reload Page
          </Button>
        </div>
      </div>
    </div>
  );
}

function BrowserTool(props: {
  project: Project;
  projectSettings: ProjectWorkspaceSettings;
  runningProcessIds?: ReadonlyArray<string> | undefined;
  onRunProcess?: ((processId: string) => void) | undefined;
}) {
  if (window.desktopBridge) {
    return (
      <DesktopBrowserTool
        project={props.project}
        projectSettings={props.projectSettings}
        runningProcessIds={props.runningProcessIds}
        onRunProcess={props.onRunProcess}
      />
    );
  }

  return (
    <EmbeddedBrowserTool
      project={props.project}
      projectSettings={props.projectSettings}
      runningProcessIds={props.runningProcessIds}
      onRunProcess={props.onRunProcess}
    />
  );
}

export function DesktopCustomEmbedTool(props: {
  companion?: boolean | undefined;
  project: Project;
  title: string;
  url: string;
  resumeLastVisitedPage?: boolean | undefined;
  lastVisitedUrl?: string | undefined;
  partitionMode?: BrowserPartitionMode | undefined;
  partitionProfile?: string | undefined;
  sessionId: string;
}) {
  const searchTemplate = useSettings(resolveSearchUrlTemplate);
  const api = readNativeApi();
  const bridge = window.desktopBridge;
  const projectSettings = useProjectWorkspaceSettings(props.project.id);
  const initialUrl =
    props.companion && projectSettings
      ? resolveProjectDefaultBrowserUrl(props.project, projectSettings)
      : props.url;
  const sessionKey = `${projectUiStateKey(props.project.environmentId, props.project.id)}:${props.sessionId}`;
  const browserState = useAtomValue(workspaceShellAtom, (state) => {
    const existing =
      state.browserStateBySessionKey?.[browserSessionStateKey(props.project.id, props.sessionId)];
    if (existing) {
      return existing;
    }
    return {
      currentUrl: normalizeBrowserUrl(initialUrl),
      devicePreset: "project-default",
      customWidth: null,
      customHeight: null,
      landscape: false,
      chromeExpanded: false,
    } as const;
  });
  const setBrowserViewport: typeof workspaceShellActions.setBrowserViewport = useCallback(
    (projectId, input, sessionId) => {
      workspaceShellActions.setBrowserViewport(projectId, input, sessionId ?? props.sessionId);
    },
    [props.sessionId],
  );
  const [hostStarting, setHostStarting] = useState(true);
  const [hostState, setHostState] = useState<DesktopBrowserHostState>(
    DEFAULT_DESKTOP_BROWSER_HOST_STATE,
  );
  const [sessionState, setSessionState] = useState<DesktopBrowserSessionState>(
    createEmptyBrowserSessionState(props.project.id, props.sessionId),
  );
  const [browserScopedState, setBrowserScopedState] = useProjectBrowserState(sessionKey);
  // A blank page has nothing to read and everything to type, so its controls stay open.
  const keepBlankControlsOpen = useSettings(
    (settings) => (settings.quickActions.blankBrowser ?? DEFAULT_BLANK_BROWSER).keepControlsOpen,
  );
  const onBlankPage = isBlankBrowserUrl(sessionState.currentUrl ?? normalizeBrowserUrl(initialUrl));
  const pinnedOpen = keepBlankControlsOpen && onBlankPage;
  const isChromeExpanded = pinnedOpen || (browserState.chromeExpanded ?? true);
  const setIsChromeExpanded = useCallback(
    (expanded: boolean) => {
      workspaceShellActions.setBrowserChromeExpanded(props.project.id, expanded, props.sessionId);
    },
    [props.project.id, props.sessionId],
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastRequestedUrlRef = useRef<string | null>(null);
  const storedUrl = useAtomValue(
    workspaceShellAtom,
    (state) =>
      state.browserUrlBySessionKey[browserSessionStateKey(props.project.id, props.sessionId)],
  );
  const setBrowserSessionUrl = workspaceShellActions.setBrowserSessionUrl;
  // A custom tab optionally reopens at the URL the user last navigated to (persisted),
  // falling back to its configured URL; editing the configured URL takes over.
  const configuredUrl = normalizeBrowserUrl(initialUrl);
  const startupConfiguredUrl = useRef(configuredUrl);
  const normalizedUrl = normalizeBrowserUrl(
    props.resumeLastVisitedPage ? (storedUrl ?? props.lastVisitedUrl ?? initialUrl) : initialUrl,
  );
  // Editable address bar for the custom embed. Navigating here writes the
  // per-session URL (NOT the shared per-project browser state — see the
  // navigate effect below), which recomputes `normalizedUrl` and drives the
  // BrowserView. Lets the user recover a tab whose page broke by editing the
  // URL and reloading, without going back to Settings.
  const draftUrl = browserScopedState.draftUrl;
  const setDraftUrl = useCallback(
    (v: string | ((prev: string) => string)) => {
      setBrowserScopedState((prev) => ({
        draftUrl: typeof v === "function" ? v(prev.draftUrl) : v,
      }));
    },
    [setBrowserScopedState],
  );
  const submitDraftUrl = () => {
    const nextUrl = resolveBrowserAddressBar(draftUrl, searchTemplate);
    if (!nextUrl) return;
    setBrowserSessionUrl(props.project.id, props.sessionId, nextUrl);
    if (bridge && hostState.available && !props.resumeLastVisitedPage) {
      void bridge
        .navigateBrowserSession({
          projectId: props.project.id,
          sessionId: props.sessionId,
          url: nextUrl,
        })
        .catch(() => undefined);
    }
  };
  const prevConfiguredUrlRef = useRef(configuredUrl);
  useEffect(() => {
    if (prevConfiguredUrlRef.current !== configuredUrl) {
      prevConfiguredUrlRef.current = configuredUrl;
      if (!props.resumeLastVisitedPage || !storedUrl) {
        setBrowserSessionUrl(props.project.id, props.sessionId, configuredUrl);
      }
    }
  }, [
    configuredUrl,
    props.project.id,
    props.sessionId,
    props.resumeLastVisitedPage,
    storedUrl,
    setBrowserSessionUrl,
  ]);
  const { isClosing } = useAppClosing();
  const [debouncedCurrentUrl, currentUrlDebouncer] = useDebouncedValue(sessionState.currentUrl, {
    wait: 2000,
  });

  useEffect(() => {
    if (isClosing) {
      currentUrlDebouncer.flush();
    }
  }, [isClosing, currentUrlDebouncer]);

  const persistNativeUrl = useEffectEvent((current: string | null) => {
    if (current && current === sessionState.currentUrl && current !== storedUrl) {
      setBrowserSessionUrl(props.project.id, props.sessionId, current);
      if (props.resumeLastVisitedPage) {
        workspaceShellActions.upsertProjectSettings(props.project.id, (settings) => {
          const embedId = props.sessionId.replace(/^custom-/, "");
          const customEmbeds = settings.customEmbeds ?? [];
          const index = customEmbeds.findIndex((e) => e.id === embedId);
          if (index === -1) return settings;
          const embed = customEmbeds[index];
          if (!embed || embed.lastVisitedUrl === current) return settings;

          const nextEmbeds = [...customEmbeds];
          nextEmbeds[index] = { ...embed, lastVisitedUrl: current };
          return { ...settings, customEmbeds: nextEmbeds };
        });
      }
    }
  });
  useEffect(() => {
    // Persist a native URL observation once it settles. A stored address can also
    // be an explicit destination, including a result that native already verified.
    persistNativeUrl(debouncedCurrentUrl);
  }, [debouncedCurrentUrl]);
  // Keep the address bar reflecting where the embed actually is (e.g. after the
  // user clicks a link inside it or navigates), like a real browser URL bar.
  useEffect(() => {
    setDraftUrl(sessionState.currentUrl ?? normalizedUrl);
  }, [sessionState.currentUrl, normalizedUrl]);

  useEffect(() => {
    if (!bridge) {
      return;
    }

    // URL changes are handled by the navigation effect; recreating the host
    // subscription for each address change can issue duplicate navigations.
    let disposed = false;
    setHostStarting(true);
    const isRemoteProject = !isLocalPreviewEnvironment(props.project.environmentId);
    const partition = resolveBrowserPartition({
      projectId: props.project.id,
      sessionId: props.sessionId,
      partitionMode: props.partitionMode,
      partitionProfile: props.partitionProfile,
      remoteEnvironmentId: isRemoteProject ? props.project.environmentId : undefined,
    });
    void (async () => {
      try {
        const host = await bridge.getBrowserHostState();
        if (disposed) return;
        if (!host.available) {
          setHostState(host);
          return;
        }
        await bridge.ensureBrowserSession({
          projectId: props.project.id,
          sessionId: props.sessionId,
          initialUrl: normalizedUrl,
          partition,
          remoteEnvironmentId: isRemoteProject ? props.project.environmentId : null,
          remoteTarget: null,
          // Show the page while it loads instead of a blank frame until it is done.
          waitForLoad: false,
        });
        if (disposed) return;
        const session = await bridge.getBrowserSessionState({
          projectId: props.project.id,
          sessionId: props.sessionId,
        });
        if (disposed) return;
        if (session) {
          if (session.currentUrl) lastRequestedUrlRef.current = normalizedUrl;
          setSessionState(session);
          if (props.companion && session.currentUrl) {
            setBrowserSessionUrl(props.project.id, props.sessionId, session.currentUrl);
          }
        }
        await bridge.activateBrowserSession({
          projectId: props.project.id,
          sessionId: props.sessionId,
        });
        if (!disposed) setHostState(host);
      } catch (error) {
        if (!disposed)
          setHostState({
            available: false,
            reason: error instanceof Error ? error.message : String(error),
          });
      } finally {
        if (!disposed) setHostStarting(false);
      }
    })();

    const unsubscribe = bridge.onBrowserSessionState((nextState) => {
      if (nextState.projectId !== props.project.id || nextState.sessionId !== props.sessionId) {
        return;
      }
      setSessionState(nextState);
      // Save immediately: switching Agents surfaces can unmount before the
      // custom-embed debounce has elapsed.
      if (props.companion && !nextState.loading && !nextState.lastError && nextState.currentUrl) {
        setBrowserSessionUrl(props.project.id, props.sessionId, nextState.currentUrl);
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
      lastRequestedUrlRef.current = null;
      void bridge.hideBrowserSession().catch(() => undefined);
    };
  }, [
    bridge,
    props.companion,
    props.project.id,
    props.sessionId,
    props.partitionMode,
    props.partitionProfile,
  ]);

  useDesktopBrowserNavigation({
    bridge,
    ready: !hostStarting && hostState.available,
    projectId: props.project.id,
    sessionId: props.sessionId,
    currentUrl: sessionState.currentUrl,
    url: normalizedUrl,
    lastRequestedUrl: lastRequestedUrlRef,
    adoptSession: setSessionState,
    preserveInitialLiveUrl:
      !props.resumeLastVisitedPage && configuredUrl === startupConfiguredUrl.current,
  });

  const selectedPreset =
    BROWSER_DEVICE_PRESETS.find((preset) => preset.id === browserState.devicePreset) ??
    BROWSER_DEVICE_PRESETS[0]!;
  const baseWidth =
    selectedPreset.id === "custom" ? browserState.customWidth : selectedPreset.width;
  const baseHeight =
    selectedPreset.id === "custom" ? browserState.customHeight : selectedPreset.height;
  const viewportWidth = browserState.landscape ? baseHeight : baseWidth;
  const viewportHeight = browserState.landscape ? baseWidth : baseHeight;

  useEffect(() => {
    if (!bridge || !hostState.available) {
      return;
    }
    const hostNode = hostRef.current;
    if (!hostNode) {
      return;
    }

    let frameId = 0;
    let lastSignature = "";
    const publishBounds = () => {
      frameId = 0;
      const cssZoom =
        (typeof document !== "undefined" && parseFloat(document.documentElement.style.zoom)) || 1.0;
      const rect = hostNode.getBoundingClientRect();
      const nextBounds = {
        projectId: props.project.id,
        sessionId: props.sessionId,
        x: Math.round(rect.left * cssZoom),
        y: Math.round(rect.top * cssZoom),
        width: Math.round(rect.width * cssZoom),
        height: Math.round(rect.height * cssZoom),
        visible: rect.width > 0 && rect.height > 0,
      };
      const signature = [
        nextBounds.x,
        nextBounds.y,
        nextBounds.width,
        nextBounds.height,
        nextBounds.visible ? 1 : 0,
      ].join(":");
      if (signature === lastSignature) {
        return;
      }
      lastSignature = signature;
      void bridge.setBrowserBounds(nextBounds).catch(() => undefined);
    };
    const scheduleBounds = () => {
      if (frameId !== 0) {
        return;
      }
      frameId = window.requestAnimationFrame(publishBounds);
    };

    const resizeObserver = new ResizeObserver(() => {
      scheduleBounds();
    });
    resizeObserver.observe(hostNode);
    window.addEventListener("resize", scheduleBounds);
    window.addEventListener("tabs-zoom-change", scheduleBounds);
    scheduleBounds();

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleBounds);
      window.removeEventListener("tabs-zoom-change", scheduleBounds);
      if (frameId !== 0) {
        window.cancelAnimationFrame(frameId);
      }
      void bridge
        .setBrowserBounds({
          projectId: props.project.id,
          sessionId: props.sessionId,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          visible: false,
        })
        .catch(() => undefined);
    };
  }, [bridge, hostState.available, hostStarting, props.project.id]);

  useEffect(() => {
    if (!bridge || !hostState.available) return;
    // Menus and dialogs over the page are handled by the overlay suspension
    // below, which swaps in a snapshot first so the preview never blanks.
    void bridge
      .activateBrowserSession({
        projectId: props.project.id,
        sessionId: props.sessionId,
      })
      .catch(() => undefined);
  }, [bridge, hostState.available, props.project.id, props.sessionId]);

  useNativeSurfaceOverlaySuspension({
    enabled: Boolean(bridge && hostState.available && !hostStarting),
    surfaceReady: !sessionState.loading && !sessionState.lastError,
    backdropHost: hostRef,
    captureBackdrop: () =>
      bridge!.captureBrowserSession({ projectId: props.project.id, sessionId: props.sessionId }),
    onSuspend: () => {
      void bridge?.hideBrowserSession().catch(() => undefined);
    },
    onResume: () => {
      return bridge
        ?.activateBrowserSession({
          projectId: props.project.id,
          sessionId: props.sessionId,
        })
        .catch(() => undefined);
    },
  });

  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const updateTarget = () => {
      setToolbarTarget(document.getElementById("project-toolbar-extra-controls"));
    };
    updateTarget();
    const observer = new MutationObserver(updateTarget);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  if (bridge && hostStarting) return <BrowserStartupState title={props.title} />;

  if (!bridge || !hostState.available) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-4 p-4">
        <Card className="overflow-hidden border-border/70 bg-card/70 backdrop-blur-sm">
          <CardHeader className="border-b border-border/60 pb-4">
            <CardTitle>Embedded browser unavailable</CardTitle>
            <CardDescription>
              {hostState.reason ??
                "This desktop session does not expose the embedded browser host. Open the page in your external browser instead."}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-6">
            <Button type="button" onClick={() => void api?.shell.openExternal(normalizedUrl)}>
              <ExternalLinkIcon className="size-3.5" />
              Open In Browser
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <DesktopBrowserChrome
      companion={props.companion}
      projectCwd={props.project.cwd}
      projectId={props.project.id}
      environmentId={props.project.environmentId}
      sessionId={props.sessionId}
      title={props.title}
      isChromeExpanded={props.companion || isChromeExpanded}
      chromePinned={pinnedOpen}
      setIsChromeExpanded={setIsChromeExpanded}
      sessionState={sessionState}
      browserState={browserState}
      draftUrl={draftUrl}
      setDraftUrl={setDraftUrl}
      submitDraftUrl={submitDraftUrl}
      normalizedUrl={normalizedUrl}
      setBrowserViewport={setBrowserViewport}
      toolbarTarget={props.companion ? null : toolbarTarget}
    >
      <BrowserViewportResizeFrame
        width={viewportWidth}
        height={viewportHeight}
        onCommit={({ width, height }) =>
          setBrowserViewport(
            props.project.id,
            {
              devicePreset: "custom",
              customWidth: width,
              customHeight: height,
              landscape: false,
            },
            props.sessionId,
          )
        }
      >
        <div ref={hostRef} className="absolute inset-0 bg-background" />
        {sessionState.loading ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-12 items-center justify-center border-b border-border/70 bg-background/80 text-sm text-muted-foreground backdrop-blur-sm">
            <Spinner className="mr-2 size-4" />
            Loading page...
          </div>
        ) : null}
        {sessionState.lastError ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6">
            <Card className="pointer-events-auto max-w-lg">
              <CardHeader>
                <CardTitle>Page load failed</CardTitle>
                <CardDescription>{sessionState.lastError}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() =>
                    void bridge.reloadBrowserSession({
                      projectId: props.project.id,
                      sessionId: props.sessionId,
                    })
                  }
                >
                  <RefreshCwIcon className="size-3.5" />
                  Retry
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void api?.shell.openExternal(sessionState.currentUrl ?? normalizedUrl)
                  }
                >
                  <ExternalLinkIcon className="size-3.5" />
                  Open In Browser
                </Button>
              </CardContent>
            </Card>
          </div>
        ) : null}
      </BrowserViewportResizeFrame>
    </DesktopBrowserChrome>
  );
}

function CustomEmbedTool(props: {
  project: Project;
  title: string;
  url: string;
  resumeLastVisitedPage?: boolean | undefined;
  lastVisitedUrl?: string | undefined;
  partitionMode?: BrowserPartitionMode | undefined;
  partitionProfile?: string | undefined;
  sessionId: string;
}) {
  if (window.desktopBridge) {
    return (
      <DesktopCustomEmbedTool
        project={props.project}
        title={props.title}
        url={props.url}
        resumeLastVisitedPage={props.resumeLastVisitedPage}
        lastVisitedUrl={props.lastVisitedUrl}
        partitionMode={props.partitionMode}
        partitionProfile={props.partitionProfile}
        sessionId={props.sessionId}
      />
    );
  }

  const api = readNativeApi();
  const [loading, setLoading] = useState(true);
  const [embedBlocked, setEmbedBlocked] = useState(false);
  const storedUrl = useAtomValue(
    workspaceShellAtom,
    (state) =>
      state.browserUrlBySessionKey[browserSessionStateKey(props.project.id, props.sessionId)],
  );
  const normalizedUrl = normalizeBrowserUrl(
    props.resumeLastVisitedPage ? (storedUrl ?? props.lastVisitedUrl ?? props.url) : props.url,
  );

  useEffect(() => {
    setLoading(true);
    setEmbedBlocked(false);
    const timeoutId = window.setTimeout(() => {
      setLoading(false);
      setEmbedBlocked(true);
    }, EMBED_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timeoutId);
  }, [normalizedUrl]);

  if (normalizedUrl.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-lg">
          <CardHeader>
            <CardTitle>Embed URL missing</CardTitle>
            <CardDescription>
              This custom tool does not have a URL yet. Add one in project settings.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 pt-6">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-foreground">{props.title}</div>
            <div className="truncate text-xs text-muted-foreground">{normalizedUrl}</div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void api?.shell.openExternal(normalizedUrl)}
          >
            <ExternalLinkIcon className="size-3.5" />
            External
          </Button>
        </CardContent>
      </Card>

      <div className="min-h-0 flex-1 overflow-auto rounded-2xl border border-border/70 bg-card p-4">
        {embedBlocked ? (
          <div className="flex h-full min-h-[24rem] items-center justify-center">
            <Card className="max-w-lg">
              <CardHeader>
                <CardTitle>Embedding blocked</CardTitle>
                <CardDescription>
                  This site cannot be shown inside the IDE shell. Open it in your browser instead.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button type="button" onClick={() => void api?.shell.openExternal(normalizedUrl)}>
                  <ExternalLinkIcon className="size-3.5" />
                  Open In Browser
                </Button>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="h-full overflow-hidden rounded-2xl border border-border/70 bg-background">
            {loading ? (
              <div className="flex h-12 items-center justify-center border-b border-border/70 bg-muted/30 text-sm text-muted-foreground">
                <Spinner className="mr-2 size-4" />
                Loading embed...
              </div>
            ) : null}
            <iframe
              title={props.title}
              src={normalizedUrl}
              sandbox="allow-downloads allow-forms allow-modals allow-popups allow-scripts"
              className="h-full min-h-[32rem] w-full bg-white"
              onLoad={() => {
                setLoading(false);
                setEmbedBlocked(false);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function CustomProcessTool(props: {
  project: Project;
  process: ProjectWorkspaceSettings["terminalProcesses"][number];
  threadId: ThreadId;
  terminalState: NonNullable<ReturnType<typeof selectThreadTerminalState>>;
  focusRequestId: number;
  onRunProcess: (processId: string) => void;
  onRestartProcess: (processId: string) => void;
  onStopProcess: (processId: string) => void;
  onActivateTerminal: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  onHeightChange: (height: number) => void;
}) {
  const autoStartedRef = useRef(false);
  const commands = useMemo(
    () =>
      props.process.commands
        .map((command) => command.trim())
        .filter((command) => command.length > 0),
    [props.process.commands],
  );
  const isRunning = Boolean(props.terminalState?.runningTerminalIds.includes(props.process.id));
  const hasTerminal = Boolean(props.terminalState?.terminalIds.includes(props.process.id));

  useEffect(() => {
    autoStartedRef.current = false;
  }, [props.process.id]);

  useEffect(() => {
    if (
      (!props.process.interactiveShell && commands.length === 0) ||
      isRunning ||
      terminalAttachmentTarget(
        props.project.environmentId ?? null,
        props.threadId,
        props.process.id,
      ) ||
      autoStartedRef.current
    ) {
      return;
    }
    autoStartedRef.current = true;
    props.onRunProcess(props.process.id);
  }, [
    commands.length,
    isRunning,
    props.onRunProcess,
    props.process.id,
    props.process.interactiveShell,
    props.project.environmentId,
    props.threadId,
  ]);

  if (commands.length === 0 && !props.process.interactiveShell) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-lg">
          <CardHeader>
            <CardTitle>Terminal commands missing</CardTitle>
            <CardDescription>
              Add one or more commands in project settings before using this terminal tab.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div className="pointer-events-none absolute right-3 top-3 z-20">
        <div className="pointer-events-auto inline-flex items-center overflow-hidden rounded-md border border-border/80 bg-background/80 shadow-sm backdrop-blur-sm">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="rounded-none"
            onClick={() => props.onRestartProcess(props.process.id)}
            aria-label={`Restart ${props.process.label}`}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
          <div className="h-4 w-px bg-border/80" />
          {isRunning ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="rounded-none"
              onClick={() => props.onStopProcess(props.process.id)}
              aria-label={`Stop ${props.process.label}`}
            >
              <PanelTopCloseIcon className="size-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="rounded-none"
              onClick={() => props.onRunProcess(props.process.id)}
              aria-label={`Start ${props.process.label}`}
            >
              <PlayIcon className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      {hasTerminal && props.terminalState ? (
        <ThreadTerminalDrawer
          key={`${props.threadId}:${props.process.id}`}
          variant="embedded"
          showControls={false}
          threadId={props.threadId}
          {...(() => {
            const launch = processTerminalLaunch({
              projectCwd: props.project.cwd,
              process: props.process,
            });
            return { cwd: launch.cwd, runtimeEnv: launch.env };
          })()}
          height={props.terminalState.terminalHeight}
          terminalIds={[props.process.id]}
          activeTerminalId={props.process.id}
          terminalGroups={[
            {
              id: `group-${props.process.id}`,
              terminalIds: [props.process.id],
            },
          ]}
          activeTerminalGroupId={`group-${props.process.id}`}
          focusRequestId={props.focusRequestId}
          onNewTerminal={() => {}}
          onActiveTerminalChange={props.onActivateTerminal}
          onCloseTerminal={props.onCloseTerminal}
          onHeightChange={props.onHeightChange}
          onAddTerminalContext={() => {}}
        />
      ) : (
        <div className="flex h-full items-center justify-center p-6">
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle>Starting {props.process.label}</CardTitle>
              <CardDescription>
                Running{" "}
                {commands.length === 1 ? "the configured command" : "the configured commands"} in
                the embedded terminal.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      )}
    </div>
  );
}

function ServerTool(props: {
  dockApi: React.ComponentProps<typeof DockWorkspace>["api"];
  dockThreadId: string | null;
  renderDockTerminal: DockWorkspaceProps["renderTerminal"];
  onDockPreview: (preset: DockPreset) => void;
  onDockAddToAgent: (text: string) => Promise<void>;
  onAskAgentForPresets?: (() => void) | undefined;
  project: Project;
  projectSettings: ProjectWorkspaceSettings;
  onOpenSettings: () => void;
  onRunProcess: (processId: string) => void;
  onRestartProcess: (processId: string) => void;
  onStopProcess: (processId: string) => void;
  onOpenProcessTerminal: (processId: string) => void;
  onRevealTerminal: () => void;
  onHideTerminal: () => void;
  onNewTerminal: () => void;
  onCloseAllTerminals: () => void;
  onSavePresets: (
    presets: Array<{
      id: string;
      label: string;
      icon?: string;
      commands: string[];
      cwd: string;
      autoStart: boolean;
      previewUrl?: string;
      autoOpenPreview?: boolean;
      previewOpenTarget?: "in-app" | "external";
      previewFocus?: boolean;
      dependsOn?: readonly string[];
    }>,
  ) => void;
  terminalVisible: boolean;
  terminalContent: ReactNode;
  terminalIds: ReadonlyArray<string>;
  runningProcessIds: ReadonlyArray<string>;
  activeTerminalId: string | null;
  hasTerminalWorkspace: boolean;
  onRunCommand: (command: string) => void;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const processes = useMemo(() => {
    return props.projectSettings.serverPresets ?? [];
  }, [props.projectSettings.serverPresets]);
  const existingPresetCommands = useMemo(
    () => new Set(processes.flatMap((preset) => preset.commands.map((command) => command.trim()))),
    [processes],
  );
  const loadScriptSuggestions = useCallback(async () => {
    const api = await environmentApi(props.project.environmentId);
    const root = await api.projects.listEntries({ cwd: props.project.cwd, directoryPath: "" });
    const rootNames = new Set(
      root.entries
        .filter((entry) => entry.kind === "file")
        .map((entry) => entry.path.split(/[\\/]/).at(-1) ?? entry.path),
    );
    const packageJson = rootNames.has("package.json")
      ? await api.projects
          .readFile({ cwd: props.project.cwd, relativePath: "package.json" })
          .then((file) => file.contents)
          .catch(() => null)
      : null;
    return suggestScripts({ rootNames, packageJson, existingCommands: existingPresetCommands });
  }, [existingPresetCommands, props.project.cwd, props.project.environmentId]);
  const terminalIdSet = new Set(props.terminalIds);
  const runningProcessIdSet = new Set(props.runningProcessIds);
  const [serverState, setServerState] = useProjectServerState(
    projectUiStateKey(props.project.environmentId, props.project.id),
  );
  const presetsExpanded = serverState.presetsExpanded;
  const setPresetsExpanded = useCallback(
    (v: boolean | ((prev: boolean) => boolean)) => {
      setServerState((prev) => ({
        presetsExpanded: typeof v === "function" ? v(prev.presetsExpanded) : v,
      }));
    },
    [setServerState],
  );
  const hasRunnableCommands = useCallback(
    (commands: ReadonlyArray<string>) => commands.some((command) => command.trim().length > 0),
    [],
  );
  const normalizePresetDraft = useCallback(
    (preset: {
      id: string;
      label: string;
      icon?: string;
      commands: string[];
      cwd: string;
      autoStart: boolean;
      previewUrl?: string;
      autoOpenPreview?: boolean;
      previewOpenTarget?: "in-app" | "external";
      previewFocus?: boolean;
      dependsOn?: readonly string[];
    }) => {
      const res: {
        id: string;
        label: string;
        icon?: string;
        commands: string[];
        cwd: string;
        autoStart: boolean;
        previewUrl?: string;
        autoOpenPreview?: boolean;
        previewOpenTarget?: "in-app" | "external";
        previewFocus?: boolean;
        dependsOn?: readonly string[];
      } = {
        id: preset.id,
        label: preset.label.trim(),
        commands: preset.commands
          .map((command) => command.trim())
          .filter((command) => command.length > 0),
        cwd: preset.cwd.trim(),
        autoStart: preset.autoStart,
      };

      if (preset.icon !== undefined) {
        res.icon = preset.icon;
      }
      const trimmedUrl = preset.previewUrl?.trim();
      if (trimmedUrl) {
        res.previewUrl = trimmedUrl;
      }
      if (preset.autoOpenPreview !== undefined) {
        res.autoOpenPreview = preset.autoOpenPreview;
      }
      if (preset.previewOpenTarget !== undefined) {
        res.previewOpenTarget = preset.previewOpenTarget;
      }
      if (preset.previewFocus !== undefined) {
        res.previewFocus = preset.previewFocus;
      }
      if (preset.dependsOn !== undefined) {
        res.dependsOn = preset.dependsOn;
      }

      return res;
    },
    [],
  );
  const [isPresetDialogOpen, setIsPresetDialogOpen] = useState(false);
  const [presetDialogMode, setPresetDialogMode] = useState<"add" | "manage">("manage");
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const createBlankPreset = useCallback(
    () => ({
      id: `process-${randomUUID()}`,
      label: "",
      icon: "terminal",
      commands: [""],
      cwd: props.project.cwd,
      autoStart: false,
      previewUrl: "",
      autoOpenPreview: false,
      previewOpenTarget: "in-app" as const,
      previewFocus: false,
      dependsOn: [] as string[],
    }),
    [props.project.cwd],
  );

  const [presetDrafts, setPresetDrafts] = useState<
    Array<{
      id: string;
      label: string;
      icon?: string;
      commands: string[];
      cwd: string;
      autoStart: boolean;
      previewUrl?: string;
      autoOpenPreview?: boolean;
      previewOpenTarget?: "in-app" | "external";
      previewFocus?: boolean;
      dependsOn?: readonly string[];
    }>
  >([]);

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [isEditingRightPane, setIsEditingRightPane] = useState(false);
  const [editingPresetDraft, setEditingPresetDraft] = useState<any>(null);
  const [presetToDeleteId, setPresetToDeleteId] = useState<string | null>(null);

  const hasInitializedDraftsRef = useRef(false);

  useEffect(() => {
    if (!isPresetDialogOpen) {
      setEditingPresetDraft(null);
      hasInitializedDraftsRef.current = false;
      return;
    }
    if (hasInitializedDraftsRef.current) return;
    hasInitializedDraftsRef.current = true;

    const drafts = processes.map((process: any) => ({
      id: process.id,
      label: process.label,
      icon: process.icon,
      commands: process.commands.length > 0 ? [...process.commands] : [""],
      cwd: process.cwd,
      autoStart: process.autoStart,
      previewUrl: process.previewUrl,
      autoOpenPreview: process.autoOpenPreview,
      previewOpenTarget: process.previewOpenTarget,
      previewFocus: process.previewFocus,
      dependsOn: process.dependsOn,
    }));
    setPresetDrafts(drafts);

    if (presetDialogMode === "add") {
      const blank = createBlankPreset();
      setEditingPresetDraft(blank);
      setSelectedPresetId(blank.id);
      setIsEditingRightPane(true);
    } else {
      if (editingPresetId) {
        const match = drafts.find((p) => p.id === editingPresetId);
        if (match) {
          setSelectedPresetId(editingPresetId);
          setEditingPresetDraft({ ...match });
          setIsEditingRightPane(true);
        } else {
          setSelectedPresetId(drafts[0]?.id ?? null);
          setIsEditingRightPane(false);
        }
      } else {
        setSelectedPresetId(drafts[0]?.id ?? null);
        setIsEditingRightPane(false);
      }
    }
  }, [isPresetDialogOpen, presetDialogMode, editingPresetId, processes, createBlankPreset]);

  const updatePresetDraft = useCallback((id: string, updater: (current: any) => any) => {
    setEditingPresetDraft((cur: any) => (cur ? updater(cur) : null));
  }, []);

  const addCommandStepDraft = useCallback((id: string) => {
    setEditingPresetDraft((cur: any) => {
      if (!cur) return null;
      return { ...cur, commands: [...cur.commands, ""] };
    });
  }, []);

  const updateCommandStepDraft = useCallback((id: string, stepIdx: number, val: string) => {
    setEditingPresetDraft((cur: any) => {
      if (!cur) return null;
      const nextCmds = [...cur.commands];
      nextCmds[stepIdx] = val;
      return { ...cur, commands: nextCmds };
    });
  }, []);

  const moveCommandStepDraft = useCallback((id: string, stepIdx: number, direction: -1 | 1) => {
    setEditingPresetDraft((cur: any) => {
      if (!cur) return null;
      const nextCmds = [...cur.commands];
      const targetIdx = stepIdx + direction;
      if (targetIdx < 0 || targetIdx >= nextCmds.length) return cur;
      const temp = nextCmds[stepIdx]!;
      nextCmds[stepIdx] = nextCmds[targetIdx]!;
      nextCmds[targetIdx] = temp;
      return { ...cur, commands: nextCmds };
    });
  }, []);

  const removeCommandStepDraft = useCallback((id: string, stepIdx: number) => {
    setEditingPresetDraft((cur: any) => {
      if (!cur) return null;
      const nextCmds = cur.commands.filter((_: any, idx: number) => idx !== stepIdx);
      return { ...cur, commands: nextCmds.length > 0 ? nextCmds : [""] };
    });
  }, []);

  const selectPreset = useCallback((id: string) => {
    setSelectedPresetId(id);
    setIsEditingRightPane(false);
    setEditingPresetDraft(null);
  }, []);

  const handleAddPresetClick = useCallback(() => {
    const blank = createBlankPreset();
    setSelectedPresetId(blank.id);
    setEditingPresetDraft(blank);
    setIsEditingRightPane(true);
  }, [createBlankPreset]);

  const handleEditClick = useCallback((preset: any) => {
    setEditingPresetDraft({ ...preset });
    setIsEditingRightPane(true);
  }, []);

  const handleCancelClick = useCallback(() => {
    setIsEditingRightPane(false);
    setEditingPresetDraft(null);
    const exists = presetDrafts.some((p) => p.id === selectedPresetId);
    if (!exists) {
      setSelectedPresetId(presetDrafts[0]?.id ?? null);
    }
  }, [presetDrafts, selectedPresetId]);

  const handleSaveClick = useCallback(() => {
    if (!editingPresetDraft) return;
    if (
      editingPresetDraft.label.trim().length === 0 ||
      editingPresetDraft.commands.filter((c: string) => c.trim().length > 0).length === 0
    ) {
      return;
    }

    const nextDrafts = [...presetDrafts];
    const idx = nextDrafts.findIndex((p) => p.id === editingPresetDraft.id);
    const normalized = normalizePresetDraft(editingPresetDraft);
    if (idx >= 0) {
      nextDrafts[idx] = normalized;
    } else {
      nextDrafts.push(normalized);
    }

    setPresetDrafts(nextDrafts);
    props.onSavePresets(nextDrafts);

    setSelectedPresetId(editingPresetDraft.id);
    setIsEditingRightPane(false);
    setEditingPresetDraft(null);

    if (presetDialogMode === "add") {
      setPresetDialogMode("manage");
    }
  }, [editingPresetDraft, presetDrafts, normalizePresetDraft, props, presetDialogMode]);

  const [draggedPresetId, setDraggedPresetId] = useState<string | null>(null);

  const handleDragStart = (e: React.DragEvent, id: string) => {
    setDraggedPresetId(id);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    if (!draggedPresetId || draggedPresetId === targetId) {
      setDraggedPresetId(null);
      return;
    }
    const sourceIndex = presetDrafts.findIndex((p) => p.id === draggedPresetId);
    const targetIndex = presetDrafts.findIndex((p) => p.id === targetId);
    if (sourceIndex >= 0 && targetIndex >= 0) {
      const nextDrafts = [...presetDrafts];
      const [movedItem] = nextDrafts.splice(sourceIndex, 1);
      if (movedItem) {
        nextDrafts.splice(targetIndex, 0, movedItem);
        setPresetDrafts(nextDrafts);
        props.onSavePresets(nextDrafts);
      }
    }
    setDraggedPresetId(null);
  };

  const handleDeleteClick = useCallback((id: string) => {
    setPresetToDeleteId(id);
  }, []);

  const confirmDeletePreset = useCallback(() => {
    if (!presetToDeleteId) return;
    const source = isPresetDialogOpen
      ? presetDrafts
      : processes.map((preset) => ({ ...preset, commands: [...preset.commands] }));
    const nextDrafts = source.filter((p) => p.id !== presetToDeleteId);
    setPresetDrafts(nextDrafts);
    props.onSavePresets(nextDrafts);

    const nextSelected = nextDrafts[0]?.id ?? null;
    setSelectedPresetId(nextSelected);
    setIsEditingRightPane(false);
    setEditingPresetDraft(null);
    setPresetToDeleteId(null);
  }, [presetToDeleteId, presetDrafts, props, isPresetDialogOpen, processes, normalizePresetDraft]);

  const editingPreset = editingPresetId
    ? (processes.find((process: any) => process.id === editingPresetId) ?? null)
    : null;

  const handleRunProcessWithDependencies = useCallback(
    (processId: string) => {
      props.onRunProcess(processId);
    },
    [props],
  );

  const selectedPreset = selectedPresetId
    ? (presetDrafts.find((p) => p.id === selectedPresetId) ?? null)
    : null;
  const selectedPresetStatus = selectedPreset
    ? resolveServerPresetRuntimeStatus({
        processId: selectedPreset.id,
        runningProcessIds: runningProcessIdSet,
        terminalIds: terminalIdSet,
      })
    : "idle";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <DockWorkspace
        project={props.project}
        scope={projectUiStateKey(props.project.environmentId, props.project.id)}
        projectName={props.project.name}
        cwd={props.project.cwd}
        presets={processes}
        terminalIds={props.hasTerminalWorkspace ? props.terminalIds : []}
        runningIds={props.runningProcessIds}
        activeTerminalId={props.activeTerminalId}
        threadId={props.dockThreadId}
        api={props.dockApi}
        renderTerminal={props.renderDockTerminal}
        onRun={props.onRunProcess}
        onRestart={props.onRestartProcess}
        onStop={props.onStopProcess}
        onActivate={props.onOpenProcessTerminal}
        onNewTerminal={() => {
          props.onRevealTerminal();
          props.onNewTerminal();
        }}
        onCloseAll={async () => {
          if (await confirm("Close all Dock terminals? Running commands will stop."))
            props.onCloseAllTerminals();
        }}
        onAdd={() => {
          setPresetDialogMode("add");
          setEditingPresetId(null);
          setIsPresetDialogOpen(true);
        }}
        onDelete={(id) => setPresetToDeleteId(id)}
        onManage={(id) => {
          setPresetDialogMode("manage");
          setEditingPresetId(id ?? null);
          setIsPresetDialogOpen(true);
        }}
        onSave={(preset) =>
          props.onSavePresets(
            processes.map((current) => {
              const next = current.id === preset.id ? preset : current;
              return { ...next, commands: [...next.commands] };
            }),
          )
        }
        onPreview={props.onDockPreview}
        onInspectPreview={(preset) =>
          props.onDockPreview({ ...preset, previewOpenTarget: "in-app" })
        }
        canInspectPreview={Boolean(window.desktopBridge?.pickBrowserElement)}
        onAddToAgent={props.onDockAddToAgent}
        onAskAgentForPresets={props.onAskAgentForPresets}
        onRunCommand={(command) => {
          props.onRevealTerminal();
          props.onRunCommand(command);
        }}
        onCreatePreset={(preset) =>
          props.onSavePresets([
            ...processes.map((current) => ({ ...current, commands: [...current.commands] })),
            { ...preset, commands: [...preset.commands] },
          ])
        }
        loadSuggestions={loadScriptSuggestions}
      />
      <Dialog
        open={isPresetDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setPresetDialogMode("manage");
            setEditingPresetId(null);
          }
          setIsPresetDialogOpen(open);
        }}
      >
        <DialogPopup className="dock-preset-manager max-w-4xl p-0 overflow-hidden flex flex-col h-[40rem] bg-card border border-border text-card-foreground">
          {/* Global Header */}
          <DialogHeader className="p-5 border-b border-border/60 shrink-0 relative flex flex-row items-start justify-between bg-muted/20">
            <div className="text-left">
              <DialogTitle className="text-lg font-bold text-foreground">Dock Presets</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1">
                Save a set of commands to run together.
              </DialogDescription>
            </div>
          </DialogHeader>

          <div className="flex flex-1 min-h-0">
            {/* Left Sidebar */}
            <div className="w-60 bg-muted/30 border-r border-border/60 p-4 flex flex-col gap-4 shrink-0">
              <Button
                type="button"
                variant="outline"
                onClick={handleAddPresetClick}
                className="dock-manager-add w-full flex items-center justify-start gap-1.5 shrink-0"
              >
                <PlusIcon className="size-3.5" />
                New preset
              </Button>

              <ScrollArea className="flex-1 -mx-2 px-2">
                <div className="space-y-1">
                  {presetDrafts.map((preset) => {
                    const isSelected = selectedPresetId === preset.id;
                    const status = resolveServerPresetRuntimeStatus({
                      processId: preset.id,
                      runningProcessIds: runningProcessIdSet,
                      terminalIds: terminalIdSet,
                    });
                    return (
                      <div
                        className="dock-manager-preset-row"
                        data-selected={isSelected || undefined}
                        key={preset.id}
                      >
                        <button
                          draggable
                          onDragStart={(e) => handleDragStart(e, preset.id)}
                          onDragOver={handleDragOver}
                          onDrop={(e) => handleDrop(e, preset.id)}
                          onDragEnd={() => setDraggedPresetId(null)}
                          type="button"
                          onClick={() => selectPreset(preset.id)}
                          className={cn(
                            "w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left text-sm transition-all border border-transparent cursor-pointer",
                            isSelected
                              ? "bg-accent text-accent-foreground font-medium border-border/70"
                              : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                            draggedPresetId === preset.id &&
                              "opacity-40 border-dashed border-border",
                          )}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-muted-foreground shrink-0">
                              {resolvePresetIconElement(preset, "size-4")}
                            </span>
                            <span className="truncate">{preset.label || "Untitled Preset"}</span>
                          </div>
                          {status === "running" && (
                            <span className="size-2 bg-primary rounded-full shrink-0" />
                          )}
                        </button>
                        <div className="dock-manager-row-actions">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Edit ${preset.label || "Untitled preset"}`}
                            title="Edit preset"
                            onClick={() => {
                              setSelectedPresetId(preset.id);
                              handleEditClick(preset);
                            }}
                          >
                            <PencilIcon className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Delete ${preset.label || "Untitled preset"}`}
                            title="Delete preset"
                            onClick={() => handleDeleteClick(preset.id)}
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                  {presetDrafts.length === 0 && (
                    <div className="text-xs text-muted-foreground text-center py-8">
                      No presets configured
                    </div>
                  )}
                </div>
              </ScrollArea>

              {selectedPreset && !isEditingRightPane && (
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full flex items-center justify-start gap-1.5 text-destructive hover:bg-muted shrink-0"
                  onClick={() => handleDeleteClick(selectedPreset.id)}
                >
                  <Trash2Icon className="size-3.5" />
                  Delete {selectedPreset.label || "preset"}
                </Button>
              )}
            </div>

            {/* Right details / Edit pane */}
            <div className="flex-1 flex flex-col min-w-0 bg-card">
              <DialogPanel className="flex-1 overflow-y-auto p-6 min-h-0">
                {isEditingRightPane && editingPresetDraft ? (
                  <div className="space-y-4">
                    <ServerPresetFormFields
                      variant="plain"
                      preset={editingPresetDraft}
                      presetDrafts={presetDrafts as any}
                      projectCwd={props.project.cwd}
                      isEditing={true}
                      updatePresetRow={updatePresetDraft}
                      addCommandStep={addCommandStepDraft}
                      updateCommandStep={updateCommandStepDraft}
                      moveCommandStep={moveCommandStepDraft}
                      removeCommandStep={removeCommandStepDraft}
                    />
                    {/* Validation notice */}
                    {(!editingPresetDraft.label?.trim() ||
                      !editingPresetDraft.commands?.some((c: string) => c.trim().length > 0)) && (
                      <div className="rounded-xl border border-border bg-muted px-3 py-2.5 text-xs text-muted-foreground leading-normal">
                        Each preset needs a label and at least one command step before saving.
                      </div>
                    )}
                  </div>
                ) : selectedPreset ? (
                  <div className="space-y-6">
                    <div>
                      <div className="flex items-center gap-3">
                        <div className="flex size-10 items-center justify-center rounded-xl bg-muted/60 border border-border/60 shrink-0 text-foreground">
                          {resolvePresetIconElement(selectedPreset, "size-5")}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <h2 className="text-2xl font-bold text-foreground truncate">
                              {selectedPreset.label || "Untitled Preset"}
                            </h2>
                            {selectedPresetStatus === "running" ? (
                              <Badge
                                variant="outline"
                                className="text-xs font-medium text-foreground"
                              >
                                Running
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-xs font-medium text-foreground"
                              >
                                Idle
                              </Badge>
                            )}
                            {selectedPreset.autoOpenPreview && (
                              <Badge
                                variant="outline"
                                className="text-[10px] uppercase tracking-wider font-semibold text-primary border-border"
                              >
                                Auto-opens
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs font-mono text-muted-foreground mt-1 truncate">
                            {selectedPreset.cwd || props.project.cwd}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 mt-4">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        Command Steps
                      </div>
                      <div className="rounded-xl border border-border/60 bg-muted/30 px-4 py-3 font-mono text-xs leading-relaxed text-foreground space-y-1 max-h-48 overflow-y-auto">
                        {selectedPreset.commands.map((cmd, idx) => (
                          <div key={idx} className="truncate flex items-start gap-2">
                            <span className="text-muted-foreground/60 w-4 text-right shrink-0">
                              {idx + 1}.
                            </span>
                            <span className="break-all whitespace-pre-wrap">{cmd}</span>
                          </div>
                        ))}
                        {selectedPreset.commands.length === 0 && (
                          <div className="text-muted-foreground/60 py-2">
                            No commands configured
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="space-y-6">
                      {(selectedPreset.autoOpenPreview ||
                        !!selectedPreset.previewUrl ||
                        selectedPreset.previewOpenTarget === "external") && (
                        <div className="space-y-3">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Browser Tool Integration
                          </div>
                          <div className="rounded-xl border border-border/60 bg-muted/30 px-4 py-3 text-xs text-foreground space-y-3">
                            <div className="flex justify-between border-b border-border/40 pb-3">
                              <span className="text-muted-foreground">URL Target</span>
                              {selectedPreset.previewUrl ? (
                                <span className="font-mono">{selectedPreset.previewUrl}</span>
                              ) : (
                                <span className="italic text-muted-foreground/50">
                                  Not configured
                                </span>
                              )}
                            </div>
                            <div className="flex justify-between border-b border-border/40 pb-3">
                              <span className="text-muted-foreground">Target Browser</span>
                              <span>
                                {selectedPreset.previewOpenTarget === "external"
                                  ? "External Browser"
                                  : "Internal Browser"}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">
                                Auto switch to browser tab
                              </span>
                              <span>{selectedPreset.autoOpenPreview ? "Enabled" : "Disabled"}</span>
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="space-y-3">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Configuration
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/30 px-4 py-3 text-xs text-foreground space-y-3">
                          <div
                            className={cn(
                              "flex justify-between",
                              selectedPreset.dependsOn &&
                                selectedPreset.dependsOn.length > 0 &&
                                "border-b border-border/40 pb-3",
                            )}
                          >
                            <span className="text-muted-foreground">Auto-start on launch</span>
                            <span>{selectedPreset.autoStart ? "Enabled" : "Disabled"}</span>
                          </div>
                          {selectedPreset.dependsOn && selectedPreset.dependsOn.length > 0 && (
                            <div className="flex justify-between items-start">
                              <span className="text-muted-foreground">Dependencies</span>
                              <div className="flex flex-col items-end gap-1">
                                {selectedPreset.dependsOn.map((depId) => (
                                  <span key={depId}>
                                    {presetDrafts.find((p) => p.id === depId)?.label ||
                                      "Unknown Preset"}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-muted-foreground gap-2 py-16">
                    <TerminalSquareIcon className="size-8 stroke-1 text-muted-foreground/60" />
                    <span className="text-sm">Select or create a Dock preset to get started</span>
                  </div>
                )}
              </DialogPanel>

              <DialogFooter className="p-4 border-t border-border/60 shrink-0 bg-muted/20 flex items-center justify-between gap-3">
                {isEditingRightPane && editingPresetDraft ? (
                  <>
                    <div className="flex gap-2 w-full justify-end">
                      <Button type="button" variant="outline" size="sm" onClick={handleCancelClick}>
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleSaveClick}
                        disabled={
                          !editingPresetDraft?.label?.trim() ||
                          !editingPresetDraft?.commands?.some((c: string) => c.trim().length > 0)
                        }
                      >
                        Save Changes
                      </Button>
                    </div>
                  </>
                ) : selectedPreset ? (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      disabled={!hasRunnableCommands(selectedPreset.commands)}
                      onClick={() => {
                        if (selectedPresetStatus === "running") {
                          props.onOpenProcessTerminal(selectedPreset.id);
                        } else {
                          handleRunProcessWithDependencies(selectedPreset.id);
                        }
                        setIsPresetDialogOpen(false);
                      }}
                    >
                      <PlayIcon className="size-3.5 mr-1.5" />
                      {selectedPresetStatus === "running" ? "Open" : "Run"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleEditClick(selectedPreset)}
                    >
                      <PencilIcon className="size-3.5 mr-1.5" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!hasRunnableCommands(selectedPreset.commands)}
                      onClick={() => {
                        props.onRestartProcess(selectedPreset.id);
                        setIsPresetDialogOpen(false);
                      }}
                    >
                      <RefreshCwIcon className="size-3.5 mr-1.5" />
                      Restart
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!terminalIdSet.has(selectedPreset.id)}
                      onClick={() => props.onStopProcess(selectedPreset.id)}
                    >
                      <XIcon className="size-3.5 mr-1.5" />
                      Stop
                    </Button>
                  </div>
                ) : (
                  <div className="flex justify-end w-full"></div>
                )}
              </DialogFooter>
            </div>
          </div>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={!!presetToDeleteId}
        onOpenChange={(open) => !open && setPresetToDeleteId(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Preset?</AlertDialogTitle>
            <AlertDialogDescription>
              Delete "
              {presetDrafts.find((preset) => preset.id === presetToDeleteId)?.label ||
                processes.find((preset) => preset.id === presetToDeleteId)?.label ||
                "Untitled preset"}
              "? Its saved commands and settings will be removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" onClick={confirmDeletePreset}>
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      {confirmDialog}
    </div>
  );
}

export function WorkspaceShell(props: {
  agentsContent: ReactNode;
  settingsContent: ReactNode;
  linkedConversationContent?: ReactNode;
}) {
  const installedExtensions = useInstalledExtensions();
  useDesktopIconThemeSync();
  useAutoRefreshModelsOnStartup();
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  // Keep track of where the user is, so Settings' Back returns there in one step.
  useEffect(() => {
    rememberWorkspaceLocation(location.href, location.pathname);
  }, [location.href, location.pathname]);
  const [isSettingsNavigationPending, setIsSettingsNavigationPending] = useState(false);
  const isInterfaceStudy = useSettingsLabsStore(
    (state) => state.editorialSettings && !state.editorialSettingsOnly,
  );
  const surfaceMotion = useSurfaceMotionSettings();
  const openSettings = useCallback(() => {
    if (location.pathname === "/settings") return;
    // A layer over the workspace: nothing is torn down or navigated, so it opens at once.
    openSettingsLayer();
  }, [location.pathname]);

  useEffect(() => {
    if (location.pathname === "/settings") {
      setIsSettingsNavigationPending(false);
    }
  }, [location.pathname]);
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const routeEnvironmentId = useParams({
    strict: false,
    select: (params) => params.environmentId ?? null,
  });
  const projects = useAtomValue(projectsAtom);
  const threads = useAtomValue(threadsAtom);
  const tagVisibleThreads = useAtomValue(tagVisibleThreadsAtom);
  const { handleNewThread } = useHandleNewThread();
  const workspaceState = useWorkspaceShellState();
  const retainedProjectIds = useRetainedWorkspaceProjects();
  const projectScope = useAtomValue(projectScopeAtom);
  const sessionSearchRoots = useMemo(
    () =>
      projectScope.profile.localProjectIds === null
        ? undefined
        : projects
            .filter((project) => projectScope.isLocal(project.environmentId))
            .map((project) => project.cwd),
    [projectScope, projects],
  );
  const {
    syncProjects,
    openProject,
    openProjectSurface,
    closeProject,
    setActiveProject,
    setActiveTool,
    setCodeFocusedPath,
    rememberThread,
    upsertProjectSettings,
    openPendingTab,
    resolvePendingTab,
    closePendingTab,
  } = workspaceShellActions;
  const activePendingTabId = workspaceState.session.activePendingTabId ?? null;
  const pendingTabIds = workspaceState.session.pendingTabIds ?? [];
  const isActivePendingTab = Boolean(activePendingTabId);
  const settings = useSettings();
  // Close a project tab, optionally asking for confirmation first. Gated by the
  // "Confirm before closing a tab" setting (Settings → General).
  const requestCloseProject = useCallback(
    async (projectId: ProjectId): Promise<boolean> => {
      if (settings.confirmTabClose) {
        const confirmed = await (readNativeApi() ?? ensureNativeApi()).dialogs.confirm(
          "Close this tab? Anything unsaved in it may be lost.",
        );
        if (!confirmed) return false;
      }
      closeProject(projectId);
      return true;
    },
    [closeProject, settings.confirmTabClose],
  );
  const threadsHydrated = useAtomValue(threadsHydratedAtom);
  const embeddedMode = useMemo(() => resolveEmbeddedWorkspaceMode(), []);
  const embeddedProjectCreateRequestedRef = useRef<string | null>(null);
  const syncedProjects = useRef<typeof projects | null>(null);

  useEffect(() => {
    // Wait for the server read model to actually arrive before syncing. Until
    // then `projects` is the empty initial state, and syncing against it would
    // filter the persisted `openProjectIds` (and active tab) down to nothing
    // and then persist that empty result — wiping the restored workspace on
    // every launch. `threadsHydrated` flips true only once the snapshot (with
    // its projects) has been applied, so gating on it preserves the saved tabs.
    if (!threadsHydrated) {
      return;
    }
    const remembered = useWorkspaceShellStore.getState().session.rememberedThreadIdByProjectId;
    if (
      syncedProjects.current === projects &&
      reconcileRememberedThreads(remembered, projects, threads) === remembered
    ) {
      return;
    }
    syncProjects(projects, threads);
    syncedProjects.current = projects;
  }, [projects, syncProjects, threads, threadsHydrated]);

  useEffect(() => {
    if (!embeddedMode.enabled || !embeddedMode.workspaceRoot || !threadsHydrated) {
      return;
    }

    const existingProject =
      projects.find((project) => project.cwd === embeddedMode.workspaceRoot) ?? null;
    if (existingProject) {
      embeddedProjectCreateRequestedRef.current = null;
      openProject(existingProject.id);

      const projectSettings = workspaceState.projectSettingsByProjectId[existingProject.id];
      const toolId = projectSettings
        ? (resolveProjectTools(projectSettings).find(
            (tool) => tool.kind === embeddedMode.tool || tool.id === embeddedMode.tool,
          )?.id ?? null)
        : null;

      if (workspaceState.session.activeProjectId !== existingProject.id) {
        setActiveProject(existingProject.id);
      }
      if (toolId) {
        setActiveTool(existingProject.id, toolId);
      }
      if (location.pathname === "/settings") {
        void navigate({ to: "/" });
      }
      return;
    }

    if (embeddedProjectCreateRequestedRef.current === embeddedMode.workspaceRoot) {
      return;
    }

    const api = readNativeApi();
    if (!api) {
      return;
    }

    embeddedProjectCreateRequestedRef.current = embeddedMode.workspaceRoot;
    void api.orchestration
      .dispatchCommand({
        type: "project.create",
        commandId: newCommandId(),
        projectId: newProjectId(),
        title: basenameOfPath(embeddedMode.workspaceRoot),
        workspaceRoot: embeddedMode.workspaceRoot,
        defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
        createdAt: new Date().toISOString(),
      })
      .catch((error) => {
        embeddedProjectCreateRequestedRef.current = null;
        toastManager.add({
          type: "error",
          title: "Could not attach workspace",
          description:
            error instanceof Error ? error.message : "The embedded workspace could not be created.",
        });
      });
  }, [
    embeddedMode.enabled,
    embeddedMode.tool,
    embeddedMode.workspaceRoot,
    location.pathname,
    navigate,
    openProject,
    projects,
    setActiveProject,
    setActiveTool,
    threadsHydrated,
    workspaceState.projectSettingsByProjectId,
    workspaceState.session.activeProjectId,
  ]);

  const activeThread = resolveRouteThread(threads, routeThreadId, routeEnvironmentId);
  const candidateDraft = useDraftThread(
    routeThreadId,
    routeEnvironmentId ? EnvironmentId.makeUnsafe(routeEnvironmentId) : null,
  );
  const routeDraft =
    candidateDraft && projectScope.allows(routeEnvironmentId ?? undefined, candidateDraft.projectId)
      ? candidateDraft
      : null;
  // A pending or excluded deep link has no known owning project. Never remember
  // it under the selected tab of the incoming profile.
  const routeProjectId = activeThread?.projectId ?? routeDraft?.projectId ?? null;
  const previousProfileId = useRef(projectScope.profile.id);
  const leavingThread = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (previousProfileId.current !== projectScope.profile.id) {
      previousProfileId.current = projectScope.profile.id;
      useSessionSearchStore.getState().closePanel();
      if (routeThreadId) {
        leavingThread.current = location.pathname;
        void navigate({ to: "/", replace: true });
      }
    } else if (leavingThread.current !== location.pathname) {
      leavingThread.current = null;
    }
  }, [projectScope.profile.id, location.pathname, navigate, routeThreadId]);

  const routerState = useRouterState({
    select: (s) => ({
      status: s.status,
      location: s.location,
      resolvedLocation: s.resolvedLocation,
    }),
  });

  useEffect(() => {
    if (!routeThreadId || !routeProjectId || activePendingTabId || leavingThread.current) {
      return;
    }
    // If the router is pending navigation, or if requested location does not match resolved location,
    // foreground navigation is in flight (e.g. project switch). Do not let stale route params overwrite store!
    if (routerState.status === "pending") {
      return;
    }
    const requestedPathname = routerState.location.pathname;
    const resolvedPathname = routerState.resolvedLocation?.pathname ?? requestedPathname;
    if (requestedPathname !== resolvedPathname) {
      return;
    }
    // If the requested location pathname does not contain the current routeThreadId,
    // this routeThreadId is stale leftover from an ongoing navigation to "/" or another route.
    if (!isPathTargetingThread(requestedPathname, routeThreadId)) {
      return;
    }
    const inFlight = getInFlightSurfaceActivation();
    if (
      inFlight &&
      Date.now() - inFlight.timestamp < 3000 &&
      !isPathAlignedWithSurfaceActivation(requestedPathname, inFlight)
    ) {
      return;
    }

    if (workspaceState.session.activeProjectId !== routeProjectId) {
      openProjectSurface(routeProjectId, "agents", routeThreadId);
    } else {
      const { session } = useWorkspaceShellStore.getState();
      if (session.rememberedThreadIdByProjectId[routeProjectId] !== routeThreadId) {
        rememberThread(routeProjectId, routeThreadId);
      }
      if (session.activeToolIdByProjectId[routeProjectId] !== "agents") {
        setActiveTool(routeProjectId, "agents");
      }
    }
  }, [
    activePendingTabId,
    openProjectSurface,
    rememberThread,
    routeProjectId,
    routeThreadId,
    routerState.location.pathname,
    routerState.resolvedLocation?.pathname,
    routerState.status,
    setActiveTool,
    workspaceState.session.activeProjectId,
  ]);

  const activeProject = resolveProjectById(
    projects,
    workspaceState.session.activeProjectId,
    routeProjectId === workspaceState.session.activeProjectId ? routeEnvironmentId : null,
  );
  const isT3Project = useEnvironmentKind(activeProject?.environmentId) === "t3";
  const [activeProjectApi, setActiveProjectApi] = useState<Awaited<
    ReturnType<typeof environmentApi>
  > | null>(null);
  useEffect(() => {
    let active = true;
    setActiveProjectApi(null);
    if (activeProject) {
      void environmentApi(activeProject.environmentId)
        .then((api) => {
          if (active) setActiveProjectApi(api);
        })
        .catch(() => {
          if (active) setActiveProjectApi(null);
        });
    }
    return () => {
      active = false;
    };
  }, [activeProject?.environmentId]);
  const openProjects = useMemo(
    () =>
      workspaceState.session.openProjectIds
        .map((projectId) =>
          activeProject?.id === projectId
            ? activeProject
            : (projects.find((project) => project.id === projectId) ?? null),
        )
        .filter((project): project is Project => project !== null),
    [activeProject, projects, workspaceState.session.openProjectIds],
  );
  const activeProjectSettings = useProjectWorkspaceSettings(activeProject?.id ?? null);
  const resolvedTools = useMemo(
    () =>
      activeProjectSettings
        ? resolveProjectTools(activeProjectSettings, installedExtensions, activeProject?.id)
        : [],
    [activeProjectSettings, installedExtensions, activeProject?.id],
  );
  const activeProjectTools = useMemo(
    () => (isT3Project ? resolvedTools.filter((tool) => tool.kind === "agents") : resolvedTools),
    [isT3Project, resolvedTools],
  );
  const activeToolId = activeProject
    ? (activeProjectTools.find(
        (tool) => tool.id === workspaceState.session.activeToolIdByProjectId[activeProject.id],
      )?.id ??
      activeProjectTools[0]?.id ??
      "agents")
    : null;
  const activeTool = activeToolId
    ? (activeProjectTools.find((tool) => tool.id === activeToolId) ?? null)
    : null;
  const activeToolSettings = activeProjectTools;
  useTerminalAttachmentTargets(activeProject ? (activeProject.environmentId ?? null) : undefined);
  const projectBrowser = useProjectBrowserAttachmentTargets(
    activeProject && isPrimaryEnvironment(activeProject.environmentId)
      ? activeProject.id
      : undefined,
    activeProjectTools,
  );
  const attachmentLocation = (() => {
    if (!activeProject || isActivePendingTab) return null;
    const environmentId = activeProject.environmentId ?? null;
    const projectId = activeProject.id;
    if (routeThreadId) {
      if ((routeEnvironmentId ?? null) !== environmentId) return null;
      const remembered = rememberedThreadTarget(routeThreadId, environmentId);
      const owner = activeThread ?? routeDraft ?? remembered;
      return owner?.projectId === projectId
        ? { environmentId, projectId, threadId: routeThreadId }
        : null;
    }
    // Project tools can keep the chat mounted while the router is at the project root.
    const rememberedId = workspaceState.session.rememberedThreadIdByProjectId[projectId];
    const remembered = rememberedId && resolveRouteThread(threads, rememberedId, environmentId);
    return remembered &&
      remembered.projectId === projectId &&
      (remembered.environmentId ?? null) === environmentId
      ? { environmentId, projectId, threadId: remembered.id }
      : null;
  })();
  const currentAttachmentLocation = useRef(attachmentLocation);
  currentAttachmentLocation.current = attachmentLocation;
  const projectToolAttachmentFor = (toolId: string) => {
    if (!attachmentLocation) return null;
    const cache = projectBrowser.cache.current;
    const attachment = projectToolAttachmentTarget(
      attachmentLocation,
      toolId,
      installedExtensions,
      cache?.projectId === attachmentLocation.projectId ? cache.targets : undefined,
    );
    return attachment ? projectToolSurfaceAttachmentFile(attachmentLocation, attachment) : null;
  };
  const availableTools = useMemo(
    () =>
      activeProjectTools.map((tool) => ({
        id: tool.id,
        kind: tool.kind,
        label: tool.label,
        temporary: isTemporaryWorkspaceTool(tool),
        closable: canCloseWorkspaceTool(tool),
        browserActivity: projectBrowser.activity?.get(projectBrowserSessionId(tool) ?? ""),
        icon:
          tool.kind === "extension" ? (
            <InstalledExtensionToolIcon
              extension={installedExtensions.find((extension) => extension.id === tool.extensionId)}
            />
          ) : undefined,
      })),
    [activeProjectTools, installedExtensions, projectBrowser.activity],
  );
  useCodeHostPrewarm(
    isT3Project ? null : activeProject,
    activeProjectTools.some((tool) => tool.kind === "code"),
    retainedProjectIds,
  );

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    void bridge.syncCodeSessions(retainedProjectIds).catch(() => undefined);
  }, [retainedProjectIds]);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    void bridge.syncBrowserSessions(retainedProjectIds).catch(() => undefined);
  }, [retainedProjectIds]);

  // The editor and browser are native windows drawn above the page. Hide them before the next
  // paint, not after it: a passive effect ran only once the incoming tool had rendered and
  // painted, so the frozen editor sat on top of Agents and then vanished (the Code → Agents
  // lag). handleSelectTool also hides them the moment a switch is clicked.
  useLayoutEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge || activeTool?.kind === "code") {
      return;
    }
    void bridge.hideCodeSession().catch(() => undefined);
  }, [activeTool?.kind]);

  useLayoutEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge || activeTool?.kind === "browser" || activeTool?.kind === "custom_embed") {
      return;
    }
    void bridge.hideBrowserSession().catch(() => undefined);
  }, [activeTool?.kind]);

  const verifyProjectExists = useCallback(
    async (projectId: ProjectId): Promise<boolean> => {
      const matches = projects.filter((p) => p.id === projectId);
      const project = matches[0];
      if (!project) return false;
      // The same ID on two machines cannot say which one was meant, so nothing is removed.
      if (matches.length > 1) return true;
      if (environmentKind(project.environmentId) === "t3") return true;
      try {
        const api = await environmentApi(project.environmentId);
        await api.projects.filesystemBrowse({
          partialPath:
            project.cwd.endsWith("/") || project.cwd.endsWith("\\")
              ? project.cwd
              : project.cwd + "/",
        });
        return true;
      } catch (err) {
        const detail = err instanceof Error ? err.message.toLowerCase() : "";
        const pathIsMissing =
          detail.includes("enoent") ||
          detail.includes("no such file") ||
          detail.includes("path does not exist") ||
          detail.includes("directory does not exist");
        if (!pathIsMissing) {
          // An offline remote must not be mistaken for a deleted workspace.
          return true;
        }
        toastManager.add({
          type: "error",
          title: "Project folder not found",
          description: `The folder at "${project.cwd}" does not exist. Removing it from recents.`,
        });
        void environmentApi(project.environmentId)
          .then((api) =>
            api.orchestration.dispatchCommand({
              type: "project.delete",
              commandId: newCommandId(),
              projectId,
            }),
          )
          .catch(() => undefined);
        closeProject(projectId);
        return false;
      }
    },
    [closeProject, projects],
  );

  // Periodically verify existence of recent projects every 30 seconds while welcome screen is open
  useEffect(() => {
    const isShowingWelcome = isActivePendingTab || !activeProject || !activeProjectSettings;
    if (!isShowingWelcome || !threadsHydrated) {
      return;
    }

    const checkRecentProjects = async () => {
      const recentProjectsList = projects
        .toSorted((left, right) =>
          (right.updatedAt ?? right.createdAt ?? "").localeCompare(
            left.updatedAt ?? left.createdAt ?? "",
          ),
        )
        .slice(0, 6);

      for (const project of recentProjectsList) {
        await verifyProjectExists(project.id);
      }
    };

    // Run immediately when welcome screen mounts/becomes active
    void checkRecentProjects();

    const interval = setInterval(() => {
      void checkRecentProjects();
    }, 30000);

    return () => clearInterval(interval);
  }, [
    activeProject,
    activeProjectSettings,
    isActivePendingTab,
    projects,
    threadsHydrated,
    verifyProjectExists,
  ]);

  const focusProject = useCallback(
    async (projectId: ProjectId) => {
      if (!projects.some((project) => project.id === projectId)) return;
      await activateProjectThenVerify(
        {
          projectId,
          projects,
          threads,
          navigate,
          currentPathname: location.pathname,
          stayOnSettings: location.pathname === "/settings",
        },
        verifyProjectExists,
        () => router.state.location.pathname,
      );
    },
    [location.pathname, navigate, projects, router, threads, verifyProjectExists],
  );

  const keybindings = useKeybindings();

  const routeTerminalState = useThreadTerminalState(routeThreadId ?? null);
  const terminalOpen = routeTerminalState?.terminalOpen ?? false;
  useEffect(() => {
    void window.desktopBridge
      ?.setBrowserShortcuts?.(keybindings, terminalOpen)
      .catch(() => undefined);
  }, [keybindings, terminalOpen]);

  const handleCreateProject = useCallback(
    async (initializeGit = false) => {
      const api = readNativeApi();
      if (!api) return;
      const cwd = await api.dialogs.pickFolder(
        settings.addProjectBaseDirectory
          ? { initialPath: settings.addProjectBaseDirectory }
          : undefined,
      );
      if (!cwd) return;
      if (initializeGit) await api.git.init({ cwd });
      const existing = projects.find((project) => project.cwd === cwd);
      if (existing) {
        if (activePendingTabId) {
          // Resolve the pending tab into the existing project at the same slot.
          resolvePendingTab(activePendingTabId, existing.id);
          setActiveTool(existing.id, "agents");
          await navigate({ to: "/" });
        } else {
          await focusProject(existing.id);
        }
        return;
      }

      const projectId = newProjectId();
      const createdAt = new Date().toISOString();
      await api.orchestration.dispatchCommand({
        type: "project.create",
        commandId: newCommandId(),
        projectId,
        title: basenameOfPath(cwd),
        workspaceRoot: cwd,
        defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
        createdAt,
      });
      if (activePendingTabId) {
        // Convert the pending slot into a real project tab.
        resolvePendingTab(activePendingTabId, projectId);
        setActiveTool(projectId, "agents");
        await navigate({ to: "/" });
      } else {
        openProject(projectId);
        setActiveProject(projectId);
        setActiveTool(projectId, "agents");
        await navigate({ to: "/" });
      }
    },
    [
      activePendingTabId,
      focusProject,
      navigate,
      openProject,
      projects,
      resolvePendingTab,
      settings.addProjectBaseDirectory,
      setActiveProject,
      setActiveTool,
    ],
  );

  const awaitingTourProject = useGuidedTourStore(
    (state) => state.isStarted && !state.isDismissed && state.currentStepIndex === 0,
  );
  useEffect(() => {
    if (!threadsHydrated || embeddedMode.enabled) return;
    const tour = useGuidedTourStore.getState();
    if (!activeProject?.id && projects.length === 0 && !tour.isStarted && !tour.isDismissed) {
      tour.resetTour();
    } else if (awaitingTourProject && !isActivePendingTab && activeProject?.id) {
      tour.advanceIfAtStep("add_project");
      tour.setCollapsed(false);
    }
  }, [
    activeProject?.id,
    awaitingTourProject,
    embeddedMode.enabled,
    isActivePendingTab,
    projects.length,
    threadsHydrated,
  ]);

  // Browser-like tab keyboard shortcuts, driven by application-menu accelerators
  // (cmd/ctrl + T / W / 1..9 / shift+[ ] / ctrl+Tab). Using menu accelerators —
  // not a window keydown listener — means they fire even when focus is inside an
  // embedded Code-OSS or Browser BrowserView, so they work everywhere in Tabs.
  const tabShortcutStateRef = useRef({
    openProjectIds: workspaceState.session.openProjectIds,
    pendingTabIds: workspaceState.session.pendingTabIds,
    activeProjectId: workspaceState.session.activeProjectId,
    activePendingTabId: workspaceState.session.activePendingTabId,
  });
  tabShortcutStateRef.current = {
    openProjectIds: workspaceState.session.openProjectIds,
    pendingTabIds: workspaceState.session.pendingTabIds,
    activeProjectId: workspaceState.session.activeProjectId,
    activePendingTabId: workspaceState.session.activePendingTabId,
  };
  const ensureProjectForWorkspaceRootRef = useRef<(workspaceRoot: string) => Promise<ProjectId>>(
    async () => {
      throw new Error("Project opening is not ready yet.");
    },
  );
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    return bridge.onMenuAction((action) => {
      if (action.startsWith("code-open-folder:")) {
        const encodedPath = action.slice("code-open-folder:".length);
        void ensureProjectForWorkspaceRootRef
          .current(decodeURIComponent(encodedPath))
          .catch((error) => {
            toastManager.add({
              type: "error",
              title: "Could not open folder",
              description: error instanceof Error ? error.message : "The folder path is invalid.",
            });
          });
        return;
      }
      const { openProjectIds, pendingTabIds, activeProjectId, activePendingTabId } =
        tabShortcutStateRef.current;

      const tabsList = [
        ...openProjectIds.map((id) => ({ kind: "project" as const, id })),
        ...pendingTabIds.map((id) => ({ kind: "pending" as const, id })),
      ];

      const activate = (index: number) => {
        const targetTab = tabsList[index];
        if (targetTab) {
          if (targetTab.kind === "project") {
            void focusProject(targetTab.id);
          } else {
            openPendingTab(targetTab.id);
            void navigate({ to: "/" });
          }
        }
      };

      const getCurrentIndex = () => {
        if (activePendingTabId) {
          return tabsList.findIndex((t) => t.kind === "pending" && t.id === activePendingTabId);
        }
        if (activeProjectId) {
          return tabsList.findIndex((t) => t.kind === "project" && t.id === activeProjectId);
        }
        return -1;
      };

      const currentIndex = getCurrentIndex();
      const base = currentIndex < 0 ? 0 : currentIndex;

      if (action.startsWith("conversation-dock:")) {
        void navigate({ to: action.slice("conversation-dock:".length) });
        return;
      }
      switch (action) {
        case "tab-new":
          void (() => {
            const pendingId = randomUUID();
            openPendingTab(pendingId);
            void navigate({ to: "/" });
          })();
          return;
        case "tab-close":
          if (activePendingTabId) {
            closePendingTab(activePendingTabId);
            const currentSession = useWorkspaceShellStore.getState().session;
            if (currentSession.activePendingTabId) {
              void navigate({ to: "/" });
            } else if (currentSession.activeProjectId) {
              void focusProject(currentSession.activeProjectId);
            }
          } else if (activeProjectId) {
            const closingId = activeProjectId;
            void requestCloseProject(closingId).then((closed) => {
              if (!closed) return;
              const currentSession = useWorkspaceShellStore.getState().session;
              const fallbackProjectId =
                currentSession.openProjectIds[currentSession.openProjectIds.length - 1] ?? null;
              if (fallbackProjectId) {
                void focusProject(fallbackProjectId);
              } else {
                const fallbackPendingId =
                  currentSession.activePendingTabId ??
                  currentSession.pendingTabIds[currentSession.pendingTabIds.length - 1] ??
                  null;
                if (fallbackPendingId) {
                  openPendingTab(fallbackPendingId);
                } else {
                  const pendingId = randomUUID();
                  openPendingTab(pendingId);
                }
                void navigate({ to: "/" });
              }
            });
          }
          return;
        case "tab-next":
          if (tabsList.length > 0) activate((base + 1) % tabsList.length);
          return;
        case "tab-prev":
          if (tabsList.length > 0) activate((base - 1 + tabsList.length) % tabsList.length);
          return;
        default: {
          const tabGoMatch = /^tab-go-([1-9])$/.exec(action);
          if (tabGoMatch && tabsList.length > 0) {
            const requested = Number(tabGoMatch[1]);
            activate(
              requested === 9 ? tabsList.length - 1 : Math.min(requested - 1, tabsList.length - 1),
            );
          }
        }
      }
    });
  }, [openPendingTab, closePendingTab, requestCloseProject, focusProject, navigate]);

  const ensureProjectForWorkspaceRoot = useCallback(
    async (workspaceRoot: string, environmentId: string | null = null): Promise<ProjectId> => {
      const existing = projects.find(
        (project) =>
          project.cwd === workspaceRoot &&
          (environmentId === null
            ? isPrimaryEnvironment(project.environmentId)
            : project.environmentId === environmentId),
      );
      if (existing) {
        openProject(existing.id);
        return existing.id;
      }

      const projectId = newProjectId();
      const api = environmentId === null ? ensureNativeApi() : await environmentApi(environmentId);
      await api.orchestration.dispatchCommand({
        type: "project.create",
        commandId: newCommandId(),
        projectId,
        title: basenameOfPath(workspaceRoot),
        workspaceRoot,
        defaultModelSelection: makeAppModelSelection("codex", DEFAULT_MODEL),
        createdAt: new Date().toISOString(),
      });
      openProject(projectId);
      return projectId;
    },
    [openProject, projects],
  );
  ensureProjectForWorkspaceRootRef.current = ensureProjectForWorkspaceRoot;

  const openProjectSourcePalette = useOpenAddProjectCommandPalette();
  const openPaletteMode = useContext(CommandPaletteModeContext);
  const openIssueIntake = useContext(IssueIntakeContext);
  const handleClonedRepository = useCallback(
    async (clonedPath: string, environmentId: string | null) => {
      const projectId = await ensureProjectForWorkspaceRoot(clonedPath, environmentId);
      if (activePendingTabId) {
        resolvePendingTab(activePendingTabId, projectId);
      }
      setActiveProject(projectId);
      setActiveTool(projectId, "agents");
      await navigate({ to: "/" });
    },
    [
      activePendingTabId,
      ensureProjectForWorkspaceRoot,
      navigate,
      resolvePendingTab,
      setActiveProject,
      setActiveTool,
    ],
  );

  const openProjectSources = () =>
    openProjectSourcePalette({
      environmentId: activeProject?.environmentId ?? null,
      openClonedProject: handleClonedRepository,
      openLocalProject: async (initializeGit) => {
        try {
          await handleCreateProject(initializeGit);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: initializeGit ? "Could not create project" : "Could not open folder",
            description: error instanceof Error ? error.message : undefined,
          });
        }
      },
    });

  const handleOpenProjectFile = useCallback(async () => {
    const api = readNativeApi();
    if (!api) return;
    const filePath = await api.dialogs.pickFile();
    if (!filePath) return;

    const workspaceRoot = dirnameOfPath(filePath);
    if (!workspaceRoot) {
      toastManager.add({
        type: "error",
        title: "Could not open file",
        description: "The selected file does not have a usable parent folder.",
      });
      return;
    }

    const relativePath = relativePathFromParent(workspaceRoot, filePath);
    if (!relativePath) {
      toastManager.add({
        type: "error",
        title: "Could not open file",
        description: "Tabs could not resolve the selected file inside its project folder.",
      });
      return;
    }

    const projectId = await ensureProjectForWorkspaceRoot(workspaceRoot);
    setActiveProject(projectId);
    setActiveTool(projectId, "code");
    setCodeFocusedPath(projectId, relativePath);
    await navigate({ to: "/" });
  }, [
    ensureProjectForWorkspaceRoot,
    navigate,
    setActiveProject,
    setActiveTool,
    setCodeFocusedPath,
  ]);

  const openAgentsForProject = useCallback(
    async (projectId: ProjectId) => {
      const rememberedThreadId =
        workspaceState.session.rememberedThreadIdByProjectId[projectId] ?? null;
      const targetProject = projects.find((project) => project.id === projectId);
      setActiveProject(projectId);
      setActiveTool(projectId, "agents");
      if (
        missingRememberedProjectThread(
          projectId,
          targetProject?.environmentId,
          threads,
          rememberedThreadId,
        )
      ) {
        await navigate({ to: "/" });
        return;
      }
      const targetThreadId = resolveProjectAgentThreadId(
        projectId,
        threads,
        rememberedThreadId,
        targetProject?.environmentId,
      );
      if (targetThreadId && targetProject?.environmentId) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: targetProject.environmentId,
            threadId: targetThreadId,
          },
        });
        return;
      }
      await navigate({ to: "/" });
    },
    [
      navigate,
      projects,
      setActiveProject,
      setActiveTool,
      threads,
      workspaceState.session.rememberedThreadIdByProjectId,
    ],
  );

  const createAgentsThreadForProject = useCallback(
    async (projectId: ProjectId) => {
      setActiveProject(projectId);
      setActiveTool(projectId, "agents");
      await handleNewThread(
        projectId,
        settings.defaultThreadEnvMode ? { envMode: settings.defaultThreadEnvMode } : {},
      );
    },
    [handleNewThread, setActiveProject, setActiveTool, settings.defaultThreadEnvMode],
  );

  const threadDeleteQueryClient = useQueryClient();
  const handleDeleteThread = useCallback(
    async (thread: Thread, checkoutId?: string) => {
      let api: Awaited<ReturnType<typeof environmentApi>>;
      try {
        api = await environmentApi(thread.environmentId);
        await api.orchestration.dispatchCommand({
          type: "thread.delete",
          commandId: newCommandId(),
          threadId: thread.id,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not confirm thread deletion",
          description: error instanceof Error ? error.message : undefined,
        });
        return;
      }
      if (routeThreadId === thread.id && routeEnvironmentId === thread.environmentId) {
        void navigate({ to: "/" });
      }
      if (checkoutId === undefined || !thread.worktreePath) return;

      try {
        const result = await api.maintenance?.cleanupThreadWorktree?.({
          threadId: thread.id,
          worktreePath: thread.worktreePath,
          checkoutId,
        });
        if (result?.status === "removed") {
          void invalidateGitQueries(threadDeleteQueryClient);
          toastManager.add({ type: "success", title: "Thread deleted and worktree removed" });
        } else {
          toastManager.add({
            type: "warning",
            title: "Thread deleted. Worktree kept.",
            description:
              result?.status === "kept"
                ? result.detail
                : "Worktree removal is unavailable on this connection.",
          });
        }
      } catch (error) {
        toastManager.add({
          type: "warning",
          title: "Thread deleted. Could not confirm worktree removal.",
          description: error instanceof Error ? error.message : undefined,
        });
      }
    },
    [navigate, routeEnvironmentId, routeThreadId, threadDeleteQueryClient],
  );

  const handleArchiveThread = useCallback(
    async (thread: Thread) => {
      const api = await environmentApi(thread.environmentId);
      await api.orchestration.dispatchCommand({
        type: "thread.archive",
        commandId: newCommandId(),
        threadId: thread.id,
      });
      if (routeThreadId === thread.id && routeEnvironmentId === thread.environmentId) {
        void navigate({ to: "/" });
      }
    },
    [navigate, routeEnvironmentId, routeThreadId],
  );

  const handleUnarchiveThread = useCallback(async (thread: Thread) => {
    const api = await environmentApi(thread.environmentId);
    await api.orchestration.dispatchCommand({
      type: "thread.unarchive",
      commandId: newCommandId(),
      threadId: thread.id,
    });
  }, []);

  const handleSelectTool = useCallback(
    async (toolId: string) => {
      if (!activeProject || !activeToolSettings) {
        return;
      }
      const nextTool =
        activeToolSettings.find((tool) => tool.id === toolId) ?? activeToolSettings[0] ?? null;
      if (!nextTool) {
        return;
      }
      closeSettingsLayer();
      // Leaving the editor or browser: ask the main process to hide its native window right
      // now, so it disappears while the next tool is still rendering instead of after it.
      hideNativeSurfacesFor(activeTool?.kind, nextTool.kind);
      // The switch happens at once; the new tool then eases in (TOOL_SWITCH_ENTRANCE).
      setActiveTool(activeProject.id, nextTool.id);
      if (location.pathname === "/settings") {
        return;
      }
      if (nextTool.kind === "agents") {
        const rememberedThreadId =
          workspaceState.session.rememberedThreadIdByProjectId[activeProject.id] ?? null;
        if (
          missingRememberedProjectThread(
            activeProject.id,
            activeProject.environmentId,
            threads,
            rememberedThreadId,
          )
        ) {
          await navigateUrgently(() => navigate({ to: "/" }));
          return;
        }
        const nextThreadId = resolveProjectAgentThreadId(
          activeProject.id,
          threads,
          rememberedThreadId,
          activeProject.environmentId,
        );
        if (nextThreadId && activeProject.environmentId) {
          const environmentId = activeProject.environmentId;
          // Committed at once, so the thread never lags behind the tool switch.
          await navigateUrgently(() =>
            navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: nextThreadId },
            }),
          );
          return;
        }
      }
      // Other tools leave the route alone: it used to go to "/", which redirected straight back
      // to the open thread and rebuilt the (now kept-alive) agents surface for nothing.
    },
    [
      activeProject,
      activeTool?.kind,
      activeToolSettings,
      location.pathname,
      navigate,
      setActiveTool,
      threads,
      workspaceState.session.rememberedThreadIdByProjectId,
    ],
  );

  const { appearanceMode, setAppearanceMode } = useTheme();
  const diffRouteOpen = parseDiffRouteSearch(location.search).diff === "1";
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const panel = useRightPanelStore.getState();
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          rightPanelOpen:
            activeTool?.kind === "agents" &&
            routeThreadId !== null &&
            !isActivePendingTab &&
            !useSettingsLayerStore.getState().open &&
            (panel.isOpen || diffRouteOpen),
          previewOpen: panel.isOpen && !panel.choosingSurface && panel.activeTab === "browser",
          shellChromeFocus: document.hasFocus(),
        },
      });
      // Any other real key hands undo back to whatever field you are typing in.
      if (command !== "thread.undo" && keyEndsThreadUndo(event.key)) clearThreadUndo();
      if (!command) {
        if (event.metaKey || event.ctrlKey) {
          if (event.key === "=" || event.key === "+") {
            event.preventDefault();
            event.stopPropagation();
            zoomIn();
            return;
          }
          if (event.key === "-") {
            event.preventDefault();
            event.stopPropagation();
            zoomOut();
            return;
          }
          if (event.key === "0") {
            event.preventDefault();
            event.stopPropagation();
            resetZoom();
            return;
          }
        }
        return;
      }

      if (command === "zoom.in") {
        event.preventDefault();
        event.stopPropagation();
        zoomIn();
        return;
      }
      if (command === "zoom.out") {
        event.preventDefault();
        event.stopPropagation();
        zoomOut();
        return;
      }
      if (command === "zoom.reset") {
        event.preventDefault();
        event.stopPropagation();
        resetZoom();
        return;
      }

      if (command === "view.reopenClosed") {
        event.preventDefault();
        event.stopPropagation();
        const openIds = useWorkspaceShellStore.getState().session.openProjectIds;
        const projectId = takeClosedProject(
          (candidate) =>
            !openIds.includes(candidate as never) &&
            projects.some((project) => project.id === candidate),
        );
        if (projectId) workspaceShellActions.openProject(projectId as never);
        return;
      }
      if (command === "preview.toggle") {
        if (activeTool?.kind !== "agents") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (panel.isOpen && !panel.choosingSurface && panel.activeTab === "browser") {
          panel.closePanel();
        } else {
          panel.openPanel("browser");
        }
        return;
      }
      if (command === "preview.find") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) requestPreviewFind();
        return;
      }
      if (command === "thread.undo") {
        // Only claims the key while an action is waiting to be undone; otherwise the field keeps its own undo.
        const entry = takeThreadUndo();
        if (entry) {
          event.preventDefault();
          event.stopPropagation();
          void entry.undo().then(
            () => toastManager.add({ type: "success", title: `Undid: ${entry.label}` }),
            (error: unknown) =>
              toastManager.add({
                type: "error",
                title: "Could not undo",
                description: error instanceof Error ? error.message : "The action failed.",
              }),
          );
        }
        return;
      }
      const agentRequest = agentControlRequestForCommand(command);
      if (agentRequest) {
        event.preventDefault();
        event.stopPropagation();
        dispatchAgentControl(agentRequest);
        return;
      }
      if (command === "workspace.focusNext" || command === "workspace.focusPrevious") {
        event.preventDefault();
        event.stopPropagation();
        focusWorkspaceArea(command === "workspace.focusNext" ? 1 : -1);
        return;
      }
      if (command === "themeEditor.toggle") {
        event.preventDefault();
        event.stopPropagation();
        useThemeStudioStore.getState().request();
        goToSettings(navigate, "themes");
        return;
      }
      if (isUsageCommand(command)) {
        event.preventDefault();
        event.stopPropagation();
        applyUsageCommand(command);
        goToSettings(navigate, "usage");
        return;
      }
      if (command === "navigation.back" || command === "navigation.forward") {
        event.preventDefault();
        event.stopPropagation();
        if (command === "navigation.back") window.history.back();
        else window.history.forward();
        return;
      }
      if (command === "appearance.cycle") {
        event.preventDefault();
        event.stopPropagation();
        setAppearanceMode(nextAppearanceMode(appearanceMode));
        return;
      }

      if (
        command === "rightPanel.toggle" ||
        command === "rightPanel.close" ||
        command === "rightPanel.new" ||
        command === "rightPanel.toggleMaximized"
      ) {
        event.preventDefault();
        event.stopPropagation();
        runRightPanelCommand(command);
        return;
      }

      if (command === "tab.new") {
        event.preventDefault();
        event.stopPropagation();
        const pendingId = randomUUID();
        openPendingTab(pendingId);
        void navigate({ to: "/" });
        return;
      }

      if (command === "chat.newWithoutProject") {
        event.preventDefault();
        event.stopPropagation();
        void (async () => {
          try {
            const api = readNativeApi();
            if (!api) return;
            // A thread with no folder of its own lives in the shared scratch project.
            const { projectId } = await api.projects.ensureScratch();
            await handleNewThread(projectId, {
              environmentId: (getPrimaryEnvironmentId() ?? undefined) as EnvironmentId | undefined,
              envMode: "local",
            });
          } catch (error) {
            toastManager.add({
              type: "error",
              title: "Could not start a thread without a project",
              description: error instanceof Error ? error.message : "The request failed.",
            });
          }
        })();
        return;
      }

      if (command === "chat.new" || command === "chat.newLocal") {
        event.preventDefault();
        event.stopPropagation();
        if (workspaceState.session.activeProjectId) {
          void handleNewThread(workspaceState.session.activeProjectId, {
            environmentId: activeProject?.environmentId,
            envMode:
              command === "chat.newLocal" ? "local" : (settings.defaultThreadEnvMode ?? "local"),
          });
        }
        return;
      }
      if (command.startsWith("tool.jumpTo")) {
        const index = parseInt(command.slice(-1), 10) - 1;
        if (workspaceState.session.activeProjectId && availableTools.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          const targetTool =
            availableTools[
              index === 8 ? availableTools.length - 1 : Math.min(index, availableTools.length - 1)
            ];
          if (targetTool) {
            handleSelectTool(targetTool.id);
          }
        }
        return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    keybindings,
    terminalOpen,
    openPendingTab,
    navigate,
    handleNewThread,
    activeTool?.kind,
    activeProject?.environmentId,
    workspaceState.session.activeProjectId,
    settings.defaultThreadEnvMode,
    availableTools,
    handleSelectTool,
    appearanceMode,
    setAppearanceMode,
    projects,
    diffRouteOpen,
    routeThreadId,
    isActivePendingTab,
  ]);

  // Remembers the last control focused in each workspace area, for F6 to return to.
  useEffect(() => installWorkspaceFocusTracking(), []);

  // Tool-switching shortcuts (cmd/ctrl+alt+1..9 → the Nth visible tool of the
  // active project), via menu accelerators so they work everywhere — including
  // inside the embedded editor/browser views.
  const toolShortcutRef = useRef({
    availableTools,
    switchTool: handleSelectTool,
  });
  toolShortcutRef.current = { availableTools, switchTool: handleSelectTool };
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    return bridge.onMenuAction((action) => {
      const kindMatch = /^tool-kind-(code|agents|server|git|browser|testing)$/.exec(action);
      if (kindMatch) {
        const { availableTools: tools, switchTool } = toolShortcutRef.current;
        const target = tools.find((tool) => tool.kind === kindMatch[1]);
        if (target) void switchTool(target.id);
        return;
      }
      const match = /^tool-go-([1-9])$/.exec(action);
      if (!match) return;
      const { availableTools: tools, switchTool } = toolShortcutRef.current;
      const target = tools[Number(match[1]) - 1];
      if (target) void switchTool(target.id);
    });
  }, []);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.onCodeChromeState) return;
    return bridge.onCodeChromeState((update) => {
      if (update?.projectId && update?.state) {
        workspaceShellActions.setCodeChromeState(update.projectId as ProjectId, update.state);
      }
    });
  }, []);

  const rememberedThreadId = activeProject
    ? (workspaceState.session.rememberedThreadIdByProjectId[activeProject.id] ?? null)
    : null;
  const rememberedThread =
    rememberedThreadId && activeProject
      ? (threads.find(
          (thread) => thread.id === rememberedThreadId && thread.projectId === activeProject.id,
        ) ?? null)
      : null;
  const gitActionThreadId = rememberedThread?.id ?? routeThreadId ?? null;
  const gitTerminalThreadId = activeProject ? ThreadId.makeUnsafe(`git:${activeProject.id}`) : null;
  const serverThreadId = activeProject ? ThreadId.makeUnsafe(`server:${activeProject.id}`) : null;
  const gitTerminalState = useThreadTerminalState(gitTerminalThreadId);
  const serverTerminalState = useThreadTerminalState(serverThreadId);
  // Custom "terminal tab" embeds (gemini/codex/etc.) must run in their OWN
  // terminal thread — never the shared `server:<project>` thread — so their
  // terminals don't leak into the Server tab's terminal list. Only the active
  // custom_process tab needs a live thread at a time.
  const activeCustomProcessId =
    activeTool?.kind === "custom_process" ? (activeTool.terminalProcessId ?? null) : null;
  const customProcessThreadId =
    activeProject && activeCustomProcessId
      ? ThreadId.makeUnsafe(`server:${activeProject.id}:custom:${activeCustomProcessId}`)
      : null;
  const customProcessTerminalState = useThreadTerminalState(customProcessThreadId);
  const storeSetTerminalOpen = terminalActions.setOpen;
  const storeSetTerminalHeight = terminalActions.setHeight;
  const storeSplitTerminal = terminalActions.split;
  const storeNewTerminal = terminalActions.new;
  const storeSetActiveTerminal = terminalActions.setActive;
  const storeCloseTerminal = terminalActions.close;
  const storeClearTerminalState = terminalActions.clear;
  const [shellTerminalFocusRequestId, setShellTerminalFocusRequestId] = useState(0);

  const setGitTerminalOpen = useCallback(
    (open: boolean) => {
      if (!gitTerminalThreadId) return;
      storeSetTerminalOpen(gitTerminalThreadId, open);
    },
    [gitTerminalThreadId, storeSetTerminalOpen],
  );
  const toggleGitTerminalVisibility = useCallback(() => {
    if (!gitTerminalThreadId || !gitTerminalState) return;
    setGitTerminalOpen(!gitTerminalState.terminalOpen);
    if (!gitTerminalState.terminalOpen) {
      setShellTerminalFocusRequestId((value) => value + 1);
    }
  }, [gitTerminalState, gitTerminalThreadId, setGitTerminalOpen]);
  const setGitTerminalHeight = useCallback(
    (height: number) => {
      if (!gitTerminalThreadId) return;
      storeSetTerminalHeight(gitTerminalThreadId, height);
    },
    [gitTerminalThreadId, storeSetTerminalHeight],
  );
  const splitGitTerminal = useCallback(
    (direction: TerminalSplitDirection) => {
      if (!gitTerminalThreadId) return;
      storeSplitTerminal(gitTerminalThreadId, `terminal-${randomUUID()}`, direction);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [gitTerminalThreadId, storeSplitTerminal],
  );
  const createNewGitTerminal = useCallback(() => {
    if (!gitTerminalThreadId) return;
    storeNewTerminal(gitTerminalThreadId, `terminal-${randomUUID()}`);
    if (
      gitTerminalState?.terminalIds.includes(DEFAULT_THREAD_TERMINAL_ID) &&
      !gitTerminalState.runningTerminalIds.includes(DEFAULT_THREAD_TERMINAL_ID)
    ) {
      storeCloseTerminal(gitTerminalThreadId, DEFAULT_THREAD_TERMINAL_ID);
    }
    setShellTerminalFocusRequestId((value) => value + 1);
  }, [gitTerminalThreadId, storeNewTerminal, gitTerminalState, storeCloseTerminal]);
  const activateGitTerminal = useCallback(
    (terminalId: string) => {
      if (!gitTerminalThreadId) return;
      storeSetActiveTerminal(gitTerminalThreadId, terminalId);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [gitTerminalThreadId, storeSetActiveTerminal],
  );
  const closeGitTerminal = useCallback(
    (terminalId: string) => {
      const api = activeProjectApi;
      if (!gitTerminalThreadId || !api || !gitTerminalState) return;
      const isFinalTerminal = gitTerminalState.terminalIds.length <= 1;
      const fallbackExitWrite = () =>
        api.terminal
          .write({ threadId: gitTerminalThreadId, terminalId, data: "exit\n" })
          .catch(() => undefined);
      if ("close" in api.terminal && typeof api.terminal.close === "function") {
        void (async () => {
          if (isFinalTerminal) {
            await api.terminal
              .clear({ threadId: gitTerminalThreadId, terminalId })
              .catch(() => undefined);
          }
          await api.terminal.close({
            threadId: gitTerminalThreadId,
            terminalId,
            deleteHistory: true,
          });
        })().catch(() => fallbackExitWrite());
      } else {
        void fallbackExitWrite();
      }
      storeCloseTerminal(gitTerminalThreadId, terminalId);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [activeProjectApi, gitTerminalState, gitTerminalThreadId, storeCloseTerminal],
  );
  const runCommandInGitTerminal = useCallback(
    async (command: string, errorTitle: string) => {
      const api = activeProjectApi;
      if (!gitTerminalThreadId || !api || !activeProject) return;
      setGitTerminalOpen(true);
      setShellTerminalFocusRequestId((value) => value + 1);
      const terminalId =
        gitTerminalState?.activeTerminalId ??
        gitTerminalState?.terminalIds[0] ??
        DEFAULT_THREAD_TERMINAL_ID;
      if (gitTerminalState?.terminalIds.includes(terminalId)) {
        storeSetActiveTerminal(gitTerminalThreadId, terminalId);
      } else {
        storeNewTerminal(gitTerminalThreadId, terminalId);
      }
      try {
        await api.terminal.open({
          threadId: gitTerminalThreadId,
          terminalId,
          cwd: activeProject.cwd,
        });
        await api.terminal.write({
          threadId: gitTerminalThreadId,
          terminalId,
          data: `${command}\r`,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: errorTitle,
          description: error instanceof Error ? error.message : "Failed to launch the terminal.",
        });
      }
    },
    [
      activeProject,
      activeProjectApi,
      gitTerminalState,
      gitTerminalThreadId,
      setGitTerminalOpen,
      storeNewTerminal,
      storeSetActiveTerminal,
    ],
  );
  const runGitHubLoginInGitTerminal = useCallback(
    () => runCommandInGitTerminal("gh auth login", "Could not start GitHub sign-in"),
    [runCommandInGitTerminal],
  );
  const dispatchReleaseInGitTerminal = useCallback(
    async (version: string, branch: string) => {
      const trimmed = version.trim().replace(/^v/, "");
      const branchRef = branch.trim();
      if (trimmed.length === 0 || branchRef.length === 0 || !activeProjectApi || !activeProject) {
        return;
      }
      try {
        await activeProjectApi.git.triggerReleaseWorkflow({
          cwd: activeProject.cwd,
          ref: branchRef,
          version: trimmed,
        });
        toastManager.add({
          type: "success",
          title: `Release ${trimmed} dispatched`,
        });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not trigger release",
          description: error instanceof Error ? error.message : "Release dispatch failed.",
        });
      }
    },
    [activeProject, activeProjectApi],
  );
  const setServerTerminalOpen = useCallback(
    (open: boolean) => {
      if (!serverThreadId) return;
      storeSetTerminalOpen(serverThreadId, open);
    },
    [serverThreadId, storeSetTerminalOpen],
  );
  const revealServerTerminal = useCallback(() => {
    if (!serverThreadId) return;
    setServerTerminalOpen(true);
    setShellTerminalFocusRequestId((value) => value + 1);
  }, [serverThreadId, setServerTerminalOpen]);
  const hideServerTerminal = useCallback(() => {
    if (!serverThreadId) return;
    setServerTerminalOpen(false);
  }, [serverThreadId, setServerTerminalOpen]);
  const setServerTerminalHeight = useCallback(
    (height: number) => {
      if (!serverThreadId) return;
      storeSetTerminalHeight(serverThreadId, height);
    },
    [serverThreadId, storeSetTerminalHeight],
  );
  const splitServerTerminal = useCallback(
    (direction: TerminalSplitDirection) => {
      if (!serverThreadId) return;
      storeSplitTerminal(serverThreadId, `terminal-${randomUUID()}`, direction);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [serverThreadId, storeSplitTerminal],
  );
  const createNewServerTerminal = useCallback(() => {
    if (!serverThreadId) return;
    storeNewTerminal(serverThreadId, `terminal-${randomUUID()}`);
    if (
      serverTerminalState?.terminalIds.includes(DEFAULT_THREAD_TERMINAL_ID) &&
      !serverTerminalState.runningTerminalIds.includes(DEFAULT_THREAD_TERMINAL_ID)
    ) {
      storeCloseTerminal(serverThreadId, DEFAULT_THREAD_TERMINAL_ID);
    }
    setShellTerminalFocusRequestId((value) => value + 1);
  }, [serverThreadId, storeNewTerminal, serverTerminalState, storeCloseTerminal]);
  const runCommandInNewServerTerminal = useCallback(
    async (command: string) => {
      if (!serverThreadId || !activeProject) return;
      const terminalId = `terminal-${randomUUID()}`;
      storeNewTerminal(serverThreadId, terminalId);
      if (
        serverTerminalState?.terminalIds.includes(DEFAULT_THREAD_TERMINAL_ID) &&
        !serverTerminalState.runningTerminalIds.includes(DEFAULT_THREAD_TERMINAL_ID)
      ) {
        storeCloseTerminal(serverThreadId, DEFAULT_THREAD_TERMINAL_ID);
      }
      setShellTerminalFocusRequestId((value) => value + 1);
      try {
        const api = activeProjectApi ?? (await environmentApi(activeProject.environmentId));
        // Same launch context as the Dock's terminal view, so its open does not restart us.
        const { cwd, env } = processTerminalLaunch({
          projectCwd: activeProject.cwd,
          process: { cwd: "" },
        });
        await api.terminal.open({ threadId: serverThreadId, terminalId, cwd, env });
        await api.terminal.write({ threadId: serverThreadId, terminalId, data: `${command}\r` });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not run the command",
          description: error instanceof Error ? error.message : "Terminal startup failed.",
        });
      }
    },
    [
      activeProject,
      activeProjectApi,
      serverTerminalState,
      serverThreadId,
      storeCloseTerminal,
      storeNewTerminal,
    ],
  );
  const activateServerTerminal = useCallback(
    (terminalId: string) => {
      if (!serverThreadId) return;
      storeSetActiveTerminal(serverThreadId, terminalId);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [serverThreadId, storeSetActiveTerminal],
  );
  const focusServerProcessTerminal = useCallback(
    (terminalId: string) => {
      if (!serverThreadId || !serverTerminalState?.terminalIds.includes(terminalId)) return;
      revealServerTerminal();
      activateServerTerminal(terminalId);
    },
    [
      activateServerTerminal,
      revealServerTerminal,
      serverTerminalState?.terminalIds,
      serverThreadId,
    ],
  );
  // ── Thread-parameterized terminal/process cores ──────────────────────
  // Shared by the Server tab (server thread) and each custom terminal tab
  // (its own isolated thread) so the two never cross-contaminate.
  const executedCommandsRef = useRef<Map<string, number>>(new Map());
  const previewTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const openProcessTerminal = useCallback(
    async (input: {
      threadId: ThreadId;
      terminalState: ReturnType<typeof selectThreadTerminalState> | null;
      process: ProjectWorkspaceSettings["terminalProcesses"][number];
      reveal: boolean;
    }) => {
      if (!activeProject) return;
      const commands = input.process.commands
        .map((command) => command.trim())
        .filter((command) => command.length > 0);
      if (commands.length === 0 && !input.process.interactiveShell) return;
      // The project's API connects asynchronously; resolve it instead of
      // silently doing nothing when Run is clicked before it is ready.
      let api = activeProjectApi;
      if (!api) {
        try {
          api = await environmentApi(activeProject.environmentId);
        } catch (error) {
          toastManager.add({
            type: "error",
            title: `Could not run "${input.process.label}"`,
            description: error instanceof Error ? error.message : "Not connected to the project.",
          });
          return;
        }
      }
      const terminalId = input.process.id || DEFAULT_THREAD_TERMINAL_ID;
      // Must match what the terminal views open with (see processTerminalLaunch).
      const { cwd, env } = processTerminalLaunch({
        projectCwd: activeProject.cwd,
        process: input.process,
      });
      if (input.reveal) {
        storeSetTerminalOpen(input.threadId, true);
      }
      // Create/activate the named process terminal FIRST, so the thread already
      // has this real terminal before we evict the placeholder below.
      if (input.terminalState?.terminalIds.includes(terminalId)) {
        storeSetActiveTerminal(input.threadId, terminalId);
      } else {
        storeNewTerminal(input.threadId, terminalId);
      }
      // Every terminal thread is seeded with a default placeholder ("Terminal
      // 1"). When opening a named process terminal, evict that unused placeholder
      // so it doesn't linger as a phantom extra terminal in the sidebar. This
      // MUST run after creating the process terminal above: closeTerminal
      // re-seeds the default whenever the thread would otherwise become empty, so
      // evicting the lone placeholder first would just recreate it. Only evict
      // when the placeholder is genuinely unused (no live session) and isn't the
      // terminal we're opening.
      if (
        terminalId !== DEFAULT_THREAD_TERMINAL_ID &&
        input.terminalState?.terminalIds.includes(DEFAULT_THREAD_TERMINAL_ID) &&
        !input.terminalState.runningTerminalIds.includes(DEFAULT_THREAD_TERMINAL_ID)
      ) {
        storeCloseTerminal(input.threadId, DEFAULT_THREAD_TERMINAL_ID);
      }
      setShellTerminalFocusRequestId((value) => value + 1);
      try {
        await api.terminal.open({
          threadId: input.threadId,
          terminalId,
          cwd,
          env,
        });
        const runKey = `${input.threadId}:${terminalId}`;
        const isAlreadyRunningLocally = executedCommandsRef.current.has(runKey);
        const isAlreadyRunningRemotely =
          input.terminalState?.runningTerminalIds.includes(terminalId);

        if (!isAlreadyRunningLocally && !isAlreadyRunningRemotely) {
          executedCommandsRef.current.set(runKey, Date.now());
          for (const command of commands) {
            await api.terminal.write({
              threadId: input.threadId,
              terminalId,
              data: `${command}\r`,
            });
          }
        }
      } catch (error) {
        toastManager.add({
          type: "error",
          title: `Could not run "${input.process.label}"`,
          description: error instanceof Error ? error.message : "Terminal startup failed.",
        });
      }
    },
    [
      activeProject,
      activeProjectApi,
      storeCloseTerminal,
      storeNewTerminal,
      storeSetActiveTerminal,
      storeSetTerminalOpen,
    ],
  );
  const closeThreadTerminal = useCallback(
    async (input: {
      threadId: ThreadId;
      terminalState: ReturnType<typeof selectThreadTerminalState> | null;
      terminalId: string;
      clearIfFinal: boolean;
    }) => {
      executedCommandsRef.current.delete(`${input.threadId}:${input.terminalId}`);
      const api = activeProjectApi;
      const isFinalTerminal = (input.terminalState?.terminalIds.length ?? 0) <= 1;
      const fallbackExitWrite = () =>
        api?.terminal
          .write({
            threadId: input.threadId,
            terminalId: input.terminalId,
            data: "exit\n",
          })
          .catch(() => undefined) ?? Promise.resolve();
      if (api && "close" in api.terminal && typeof api.terminal.close === "function") {
        try {
          if (input.clearIfFinal && isFinalTerminal) {
            await api.terminal
              .clear({ threadId: input.threadId, terminalId: input.terminalId })
              .catch(() => undefined);
          }
          await api.terminal.close({
            threadId: input.threadId,
            terminalId: input.terminalId,
            deleteHistory: true,
          });
        } catch {
          await fallbackExitWrite().catch(() => undefined);
        }
      } else {
        await fallbackExitWrite().catch(() => undefined);
      }
      storeCloseTerminal(input.threadId, input.terminalId);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [activeProjectApi, storeCloseTerminal],
  );
  const closeServerTerminal = useCallback(
    (terminalId: string) => {
      const api = activeProjectApi;
      if (!serverThreadId || !api || !serverTerminalState) return;
      executedCommandsRef.current.delete(`${serverThreadId}:${terminalId}`);
      const isFinalTerminal = serverTerminalState.terminalIds.length <= 1;
      const fallbackExitWrite = () =>
        api.terminal
          .write({ threadId: serverThreadId, terminalId, data: "exit\n" })
          .catch(() => undefined);
      if ("close" in api.terminal && typeof api.terminal.close === "function") {
        void (async () => {
          if (isFinalTerminal) {
            await api.terminal
              .clear({ threadId: serverThreadId, terminalId })
              .catch(() => undefined);
          }
          await api.terminal.close({
            threadId: serverThreadId,
            terminalId,
            deleteHistory: true,
          });
        })().catch(() => fallbackExitWrite());
      } else {
        void fallbackExitWrite();
      }
      storeCloseTerminal(serverThreadId, terminalId);
      setShellTerminalFocusRequestId((value) => value + 1);
    },
    [activeProjectApi, serverTerminalState, serverThreadId, storeCloseTerminal],
  );
  const stopServerProcess = useCallback(
    async (processId: string) => {
      const api = activeProjectApi;
      if (!serverThreadId || !serverTerminalState?.terminalIds.includes(processId)) {
        return;
      }
      const fallbackExitWrite = () =>
        api?.terminal.write({
          threadId: serverThreadId,
          terminalId: processId,
          data: "exit\n",
        }) ?? Promise.resolve();

      try {
        if (api && "close" in api.terminal && typeof api.terminal.close === "function") {
          await api.terminal.close({
            threadId: serverThreadId,
            terminalId: processId,
            deleteHistory: true,
          });
        } else {
          await fallbackExitWrite();
        }
      } catch {
        await fallbackExitWrite().catch(() => undefined);
      } finally {
        executedCommandsRef.current.delete(`${serverThreadId}:${processId}`);
        if (previewTimeoutsRef.current.has(processId)) {
          clearTimeout(previewTimeoutsRef.current.get(processId)!);
          previewTimeoutsRef.current.delete(processId);
        }
        storeCloseTerminal(serverThreadId, processId);
        setShellTerminalFocusRequestId((value) => value + 1);
      }
    },
    [activeProjectApi, serverTerminalState?.terminalIds, serverThreadId, storeCloseTerminal],
  );
  const runServerProcess = useCallback(
    async (processId: string) => {
      if (!activeProjectSettings || !serverThreadId) return;
      const process = (activeProjectSettings.serverPresets ?? []).find(
        (entry: any) => entry.id === processId,
      );
      if (!process) return;

      const liveState = getThreadTerminalState(serverThreadId);
      if (liveState?.runningTerminalIds.includes(processId)) {
        revealServerTerminal();
        activateServerTerminal(processId);
        return;
      }

      executedCommandsRef.current.delete(`${serverThreadId}:${processId}`);
      revealServerTerminal();
      await openProcessTerminal({
        threadId: serverThreadId,
        // Read the LIVE terminal state (not the rendered `serverTerminalState`
        // snapshot) so running several presets in quick succession each see the
        // terminals the previous run just created — otherwise the placeholder
        // eviction and dedupe work off stale data.
        terminalState: getThreadTerminalState(serverThreadId),
        process,
        reveal: true,
      });

      // Delay opening the browser slightly to give the server (e.g. Vite) time to start up
      // and bind to the port, preventing "Connection Refused" errors.
      if (previewTimeoutsRef.current.has(processId)) {
        clearTimeout(previewTimeoutsRef.current.get(processId)!);
      }
      const timeoutId = setTimeout(() => {
        previewTimeoutsRef.current.delete(processId);
        if (process.previewOpenTarget === "external" && process.previewUrl) {
          const api = activeProjectApi;
          if (api?.shell?.openExternal) {
            api.shell.openExternal(process.previewUrl).catch(console.error);
          } else {
            window.open(process.previewUrl, "_blank", "noopener,noreferrer");
          }
        } else {
          if (process.previewUrl && activeProject?.id) {
            workspaceShellActions.setBrowserCurrentUrl(activeProject.id, process.previewUrl);
            window.desktopBridge?.reloadBrowserSession({
              projectId: activeProject.id,
            });
          }
          if (process.autoOpenPreview && activeProject?.id) {
            workspaceShellActions.setActiveTool(activeProject.id, "browser");
          }
        }
      }, 3000);
      previewTimeoutsRef.current.set(processId, timeoutId);
    },
    [
      activeProjectSettings,
      activateServerTerminal,
      getThreadTerminalState,
      openProcessTerminal,
      revealServerTerminal,
      serverThreadId,
      activeProject?.id,
      activeProjectApi,
    ],
  );
  const dependencyTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const runServerProcessWithDependencies = useCallback(
    async (processId: string) => {
      if (!activeProjectSettings || !serverThreadId) return;
      const presets = activeProjectSettings.serverPresets ?? [];
      const process = presets.find((entry: any) => entry.id === processId);
      if (!process) return;

      const liveTerminalState = getThreadTerminalState(serverThreadId);
      const runningIds = new Set(liveTerminalState?.runningTerminalIds ?? []);
      const currentTerminalIds = new Set(liveTerminalState?.terminalIds ?? []);

      if (process.dependsOn && process.dependsOn.length > 0) {
        for (const depId of process.dependsOn) {
          const depStatus = resolveServerPresetRuntimeStatus({
            processId: depId,
            runningProcessIds: runningIds,
            terminalIds: currentTerminalIds,
          });
          if (depStatus === "idle") {
            await runServerProcess(depId);
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
      }

      await runServerProcess(processId);
    },
    [activeProjectSettings, serverThreadId, getThreadTerminalState, runServerProcess],
  );
  const restartServerProcess = useCallback(
    async (processId: string) => {
      await stopServerProcess(processId);
      await runServerProcessWithDependencies(processId);
    },
    [runServerProcessWithDependencies, stopServerProcess],
  );
  // ── Custom terminal-tab handlers (isolated per-process thread) ────────
  const runCustomProcess = useCallback(
    async (
      process:
        | ProjectWorkspaceSettings["terminalProcesses"][number]
        | ProjectWorkspaceSettings["serverPresets"][number],
      threadId: ThreadId,
    ) => {
      executedCommandsRef.current.delete(`${threadId}:${process.id}`);
      await openProcessTerminal({
        threadId,
        terminalState: getThreadTerminalState(threadId),
        process,
        reveal: true,
      });
    },
    [openProcessTerminal],
  );
  const stopCustomProcess = useCallback(
    async (terminalId: string, threadId: ThreadId) => {
      await closeThreadTerminal({
        threadId,
        terminalState: getThreadTerminalState(threadId),
        terminalId,
        clearIfFinal: false,
      });
    },
    [closeThreadTerminal],
  );
  const closeAllServerTerminals = useCallback(async () => {
    const api = activeProjectApi;
    if (!serverThreadId || !serverTerminalState) {
      return;
    }
    const terminalIds = [...new Set(serverTerminalState.terminalIds)];
    terminalIds.forEach((id) => {
      executedCommandsRef.current.delete(`${serverThreadId}:${id}`);
      if (previewTimeoutsRef.current.has(id)) {
        clearTimeout(previewTimeoutsRef.current.get(id)!);
        previewTimeoutsRef.current.delete(id);
      }
    });
    await Promise.all(
      terminalIds.map(async (terminalId) => {
        const fallbackExitWrite = () =>
          api?.terminal.write({
            threadId: serverThreadId,
            terminalId,
            data: "exit\n",
          }) ?? Promise.resolve();

        try {
          if (api && "close" in api.terminal && typeof api.terminal.close === "function") {
            await api.terminal.close({
              threadId: serverThreadId,
              terminalId,
              deleteHistory: true,
            });
          } else {
            await fallbackExitWrite();
          }
        } catch {
          await fallbackExitWrite().catch(() => undefined);
        }
      }),
    );
    storeClearTerminalState(serverThreadId);
    serverAutoStartedProcessIdsRef.current.clear();
    setShellTerminalFocusRequestId((value) => value + 1);
  }, [activeProjectApi, serverTerminalState, serverThreadId, storeClearTerminalState]);

  const serverAutoStartedProcessIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    serverAutoStartedProcessIdsRef.current.clear();
  }, [activeProject?.id]);
  useEffect(() => {
    if (!activeProjectSettings) return;
    // Processes backing custom terminal tabs auto-start in their own tab — the
    // Server tab must not also launch them in the shared server thread.
    for (const process of activeProjectSettings.serverPresets ?? []) {
      if (
        !process.autoStart ||
        process.commands.every((command: string) => command.trim().length === 0)
      ) {
        continue;
      }
      if (serverAutoStartedProcessIdsRef.current.has(process.id)) continue;
      serverAutoStartedProcessIdsRef.current.add(process.id);
      void runServerProcess(process.id);
    }
  }, [activeProjectSettings, runServerProcess]);

  const gitTool = activeProject ? (
    <GitToolV2
      cwd={activeProject.cwd}
      environmentId={activeProject.environmentId}
      activeThreadId={gitActionThreadId}
      terminalAvailable
      terminalOpen={Boolean(gitTerminalState?.terminalOpen)}
      onToggleTerminal={toggleGitTerminalVisibility}
      onRunInTerminal={(cmd) => void runCommandInGitTerminal(cmd, "Command failed")}
      onOpenAgents={() => openAgentsForProject(activeProject.id)}
      onRunGitHubLogin={() => void runGitHubLoginInGitTerminal()}
    />
  ) : null;
  const browserTool =
    activeProject && activeProjectSettings ? (
      <BrowserTool
        project={activeProject}
        projectSettings={activeProjectSettings}
        runningProcessIds={serverTerminalState?.runningTerminalIds ?? []}
        onRunProcess={(processId) => void runServerProcessWithDependencies(processId)}
      />
    ) : null;
  const serverTool =
    activeProject && activeProjectSettings ? (
      <ServerTool
        dockApi={activeProjectApi}
        dockThreadId={serverThreadId}
        renderDockTerminal={(terminalId, focusRequestId) =>
          serverThreadId && serverTerminalState ? (
            <ThreadTerminalDrawer
              key={`${serverThreadId}:${terminalId}`}
              variant="embedded"
              showControls={false}
              threadId={serverThreadId}
              environmentId={activeProject.environmentId}
              {...(() => {
                const preset = activeProjectSettings.serverPresets.find(
                  (entry) => entry.id === terminalId,
                );
                const launch = processTerminalLaunch({
                  projectCwd: activeProject.cwd,
                  process: preset ?? { cwd: "" },
                });
                return { cwd: launch.cwd, runtimeEnv: launch.env };
              })()}
              height={serverTerminalState.terminalHeight}
              terminalIds={[terminalId]}
              activeTerminalId={terminalId}
              terminalGroups={[{ id: `dock-${terminalId}`, terminalIds: [terminalId] }]}
              activeTerminalGroupId={`dock-${terminalId}`}
              autoFocus={focusRequestId !== undefined}
              focusRequestId={focusRequestId ?? 0}
              terminalLabels={{
                [terminalId]:
                  activeProjectSettings.serverPresets.find((preset) => preset.id === terminalId)
                    ?.label ?? "Terminal",
              }}
              onNewTerminal={createNewServerTerminal}
              onActiveTerminalChange={activateServerTerminal}
              onCloseTerminal={closeServerTerminal}
              onHeightChange={setServerTerminalHeight}
              onAddTerminalContext={(selection) =>
                publishDockTerminalSelection({
                  terminalId,
                  text: selection.text,
                  lineStart: selection.lineStart,
                  lineEnd: selection.lineEnd,
                })
              }
              selectionAction={DOCK_TERMINAL_SELECTION_ACTION}
            />
          ) : null
        }
        onDockPreview={(preset) => {
          if (!preset.previewUrl) return;
          if (preset.previewOpenTarget === "external") {
            void activeProjectApi?.shell.openExternal(preset.previewUrl);
            return;
          }
          workspaceShellActions.setBrowserCurrentUrl(activeProject.id, preset.previewUrl);
          setActiveTool(activeProject.id, "browser");
        }}
        onAskAgentForPresets={
          activeProject.environmentId
            ? () => {
                void handleNewThread(activeProject.id, {
                  environmentId: activeProject.environmentId,
                  envMode: "local",
                  initialPrompt: "@dock add presets",
                }).catch(() => {
                  toastManager.add({ type: "error", title: "Could not open a preset draft" });
                });
              }
            : undefined
        }
        onDockAddToAgent={async (text) => {
          const draftActions = activeProject.environmentId
            ? createScopedComposerDraftActions(activeProject.environmentId)
            : composerDraftActions;
          const resolveDockThread = () =>
            draftActions.getDraftThreadByProjectId(activeProject.id)?.threadId ??
            resolveProjectAgentThreadId(
              activeProject.id,
              threads,
              workspaceState.session.rememberedThreadIdByProjectId[activeProject.id] ?? null,
              activeProject.environmentId,
            );
          let threadId = resolveDockThread();
          if (!threadId) {
            await createAgentsThreadForProject(activeProject.id);
            threadId = resolveDockThread();
          }
          if (!threadId)
            throw new Error("Create a project conversation before adding Dock context.");
          const key = activeProject.environmentId
            ? scopedComposerThreadId(activeProject.environmentId, threadId)
            : threadId;
          const current = useComposerDraftStore.getState().draftsByThreadId[key]?.prompt ?? "";
          composerDraftActions.setPrompt(key, [current, text].filter(Boolean).join("\n\n"));
          setActiveProject(activeProject.id);
          setActiveTool(activeProject.id, "agents");
          if (activeProject.environmentId) {
            await navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: activeProject.environmentId, threadId },
            });
          } else {
            await openAgentsForProject(activeProject.id);
          }
          toastManager.add({
            type: "success",
            title: "Dock context added to your draft",
            description: "Review it before sending.",
          });
        }}
        project={activeProject}
        projectSettings={activeProjectSettings}
        onOpenSettings={openSettings}
        onRunProcess={(processId) => void runServerProcessWithDependencies(processId)}
        onRestartProcess={(processId) => void restartServerProcess(processId)}
        onStopProcess={(processId) => void stopServerProcess(processId)}
        onOpenProcessTerminal={focusServerProcessTerminal}
        onRevealTerminal={revealServerTerminal}
        onHideTerminal={hideServerTerminal}
        onNewTerminal={createNewServerTerminal}
        onRunCommand={(command) => void runCommandInNewServerTerminal(command)}
        onCloseAllTerminals={() => void closeAllServerTerminals()}
        onSavePresets={(presets) =>
          upsertProjectSettings(activeProject.id, (current) => {
            return {
              ...current,
              serverPresets: presets.map((preset) => {
                const res: any = {
                  id: preset.id,
                  label: preset.label,
                  commands: preset.commands,
                  cwd: preset.cwd,
                  env:
                    activeProjectSettings.serverPresets.find(
                      (existing) => existing.id === preset.id,
                    )?.env ?? {},
                  autoStart: preset.autoStart,
                };
                if (preset.icon !== undefined) res.icon = preset.icon;
                if (preset.previewUrl !== undefined) res.previewUrl = preset.previewUrl;
                if (preset.autoOpenPreview !== undefined)
                  res.autoOpenPreview = preset.autoOpenPreview;
                if (preset.previewOpenTarget !== undefined)
                  res.previewOpenTarget = preset.previewOpenTarget;
                if (preset.previewFocus !== undefined) res.previewFocus = preset.previewFocus;
                if (preset.dependsOn !== undefined) res.dependsOn = preset.dependsOn;
                return res;
              }),
            };
          })
        }
        terminalVisible={Boolean(serverTerminalState?.terminalOpen)}
        terminalIds={serverTerminalState?.terminalIds ?? []}
        runningProcessIds={serverTerminalState?.runningTerminalIds ?? []}
        activeTerminalId={serverTerminalState?.activeTerminalId ?? null}
        hasTerminalWorkspace={Boolean(
          serverTerminalState &&
          (serverTerminalState.terminalOpen ||
            serverTerminalState.runningTerminalIds.length > 0 ||
            serverTerminalState.terminalIds.some(
              (terminalId) => terminalId !== DEFAULT_THREAD_TERMINAL_ID,
            )),
        )}
        terminalContent={
          serverThreadId && serverTerminalState ? (
            <ThreadTerminalDrawer
              key={serverThreadId}
              variant="embedded"
              threadId={serverThreadId}
              cwd={activeProject.cwd}
              runtimeEnv={projectScriptRuntimeEnv({
                project: { cwd: activeProject.cwd },
                worktreePath: null,
              })}
              launchProfiles={Object.fromEntries(
                activeProjectSettings.serverPresets.map((preset) => [
                  preset.id,
                  processTerminalLaunch({ projectCwd: activeProject.cwd, process: preset }),
                ]),
              )}
              height={serverTerminalState.terminalHeight}
              terminalIds={serverTerminalState.terminalIds}
              activeTerminalId={serverTerminalState.activeTerminalId}
              terminalGroups={serverTerminalState.terminalGroups}
              activeTerminalGroupId={serverTerminalState.activeTerminalGroupId}
              focusRequestId={shellTerminalFocusRequestId}
              terminalLabels={{
                ...serverTerminalState.terminalLabels,
                ...Object.fromEntries(
                  [
                    ...(activeProjectSettings.terminalProcesses ?? []),
                    ...(activeProjectSettings.serverPresets ?? []),
                  ].map((p) => [p.id, p.label]),
                ),
              }}
              onSplitTerminal={splitServerTerminal}
              onNewTerminal={createNewServerTerminal}
              onActiveTerminalChange={activateServerTerminal}
              onCloseTerminal={closeServerTerminal}
              onHeightChange={setServerTerminalHeight}
              onAddTerminalContext={() => {}}
            />
          ) : null
        }
      />
    ) : null;
  const codeTool = activeProject ? <CodeTool project={activeProject} /> : null;
  const customEmbedTool =
    activeProject && activeProjectSettings && activeTool?.kind === "custom_embed"
      ? (() => {
          const embed = activeTool.customEmbedId
            ? ((activeProjectSettings.customEmbeds ?? []).find(
                (entry) => entry.id === activeTool.customEmbedId,
              ) ?? null)
            : null;
          return embed ? (
            // Key by embed id so switching between custom browser tabs mounts a
            // fresh instance per session. Without it React reuses one instance
            // and only swaps props; the bounds/session effects (which don't list
            // sessionId as a dep) then never re-run for the newly selected tab,
            // leaving its BrowserView unpositioned (blank). The underlying
            // BrowserView is kept alive in the main process, so this does not
            // reload page content.
            <CustomEmbedTool
              key={embed.id}
              project={activeProject}
              title={embed.label}
              url={embed.url}
              resumeLastVisitedPage={embed.resumeLastVisitedPage}
              partitionMode={embed.partitionMode}
              partitionProfile={embed.partitionProfile}
              sessionId={`custom-${embed.id}`}
            />
          ) : null;
        })()
      : null;
  const customProcessTool =
    activeProject &&
    activeProjectSettings &&
    activeTool?.kind === "custom_process" &&
    customProcessThreadId
      ? (() => {
          const process = activeTool.terminalProcessId
            ? ((activeProjectSettings.terminalProcesses ?? []).find(
                (entry) => entry.id === activeTool.terminalProcessId,
              ) ?? null)
            : null;
          const threadId = customProcessThreadId;
          return process ? (
            <CustomProcessTool
              key={process.id}
              project={activeProject}
              process={process}
              threadId={threadId}
              terminalState={customProcessTerminalState ?? selectThreadTerminalState({}, threadId)}
              focusRequestId={shellTerminalFocusRequestId}
              onRunProcess={() => void runCustomProcess(process, threadId)}
              onRestartProcess={() => {
                void (async () => {
                  await stopCustomProcess(process.id, threadId);
                  await runCustomProcess(process, threadId);
                })();
              }}
              onStopProcess={() => void stopCustomProcess(process.id, threadId)}
              onActivateTerminal={(terminalId) => {
                storeSetActiveTerminal(threadId, terminalId);
                setShellTerminalFocusRequestId((value) => value + 1);
              }}
              onCloseTerminal={(terminalId) => void stopCustomProcess(terminalId, threadId)}
              onHeightChange={(height) => storeSetTerminalHeight(threadId, height)}
            />
          ) : null;
        })()
      : null;

  // The content area renders the landing/welcome screen specifically when the
  // active tab is a pending (unassigned) tab. A pending-active tab takes
  // priority over any activeProject — they cannot both be non-null simultaneously
  // (openPendingTab clears activeProjectId), but the explicit check here makes
  // intent clear and guards against any unexpected state.

  const isSettingsRoute = location.pathname === "/settings";
  // Settings opened from the workspace is a layer over it (lib/settingsLayerStore.ts). The chrome
  // treats both the same; the workspace content underneath only cares about the route, so
  // opening the layer never changes (and so never rebuilds) the workspace tree.
  const settingsLayerOpen = useSettingsLayerStore((state) => state.open);
  const settingsLayerMounted = useSettingsLayerStore((state) => state.mounted);
  // This workspace hosts the Settings layer; entry points elsewhere open it instead of routing.
  useLayoutEffect(() => {
    const syncCodeVisibility = (open: boolean) => {
      void window.desktopBridge?.setCodeSettingsOpen?.(open).catch(() => undefined);
    };
    const unsubscribe = useSettingsLayerStore.subscribe((state, previous) => {
      // Dispatch as soon as the action runs, ahead of rendering Settings.
      if (state.open !== previous.open) syncCodeVisibility(state.open);
    });
    useSettingsLayerStore.setState({ hosted: true });
    syncCodeVisibility(useSettingsLayerStore.getState().open);
    return () => {
      useSettingsLayerStore.setState({ hosted: false, open: false });
      unsubscribe();
    };
  }, []);
  const isSettingsShown = isSettingsRoute || settingsLayerOpen;
  const activeToolKind = activeTool?.kind;
  // Agents and Git surfaces visited in this project, most recent last (see renderedContent).
  const [rememberedToolKeys, setRememberedToolKeys] = useState<readonly string[]>([]);
  const activeKeptToolKey =
    activeProject && activeTool && isKeptAliveToolKind(activeTool.kind)
      ? keptToolKey(activeProject.id, activeTool.id)
      : null;
  // Include the tool being shown in this same render, so it mounts once, in its kept slot.
  const keptToolKeys =
    activeKeptToolKey && !rememberedToolKeys.includes(activeKeptToolKey)
      ? [...rememberedToolKeys, activeKeptToolKey]
      : rememberedToolKeys;
  useEffect(() => {
    if (!activeKeptToolKey) return;
    setRememberedToolKeys((keys) =>
      keys.includes(activeKeptToolKey)
        ? keys
        : [...keys, activeKeptToolKey].slice(-MAX_KEPT_TOOL_SURFACES),
    );
  }, [activeKeptToolKey]);
  const shellRootRef = useRef<HTMLDivElement>(null);
  // A tool switch lands at once, then the new tool eases in (TOOL_SWITCH_ENTRANCE). Editor and
  // browser views are native windows placed by their on-screen box, so they are left still.
  const previousToolIdRef = useRef(activeToolId);
  useLayoutEffect(() => {
    const changed = previousToolIdRef.current !== activeToolId;
    previousToolIdRef.current = activeToolId;
    const root = shellRootRef.current;
    if (!changed || !root || !surfaceMotion.active || isSettingsShown) return;
    if (activeToolKind === "code" || activeToolKind === "browser") return;
    if (activeToolKind === "custom_embed") return;
    return playScreenEnter(root, TOOL_SWITCH_ENTRANCE, surfaceMotion);
  }, [activeToolId, activeToolKind, isSettingsShown, surfaceMotion]);

  // Warm the route chunks at idle. The layer's React tree mounts on the first open.
  useEffect(() => {
    if (!threadsHydrated) return;
    const warm = () => {
      void import("./settings/SettingsScreen").catch(() => undefined);
      void import("~/components/settings/GeneralSettings").catch(() => undefined);
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(id);
  }, [threadsHydrated]);
  const isSettingsSurfaceActive = isSettingsShown || isSettingsNavigationPending;
  const isWelcomeSurface =
    !isSettingsSurfaceActive && (isActivePendingTab || !activeProject || !activeProjectSettings);
  const shouldHideShellChrome = embeddedMode.enabled;

  // Links clicked anywhere in the app open as Scratch Browser tabs of the
  // active project (see browserLinkTarget.ts). The host declines — and the link
  // falls back to the system browser — whenever no tab strip is showing.
  const inAppLinkHostState = useRef({
    projectId: activeProject?.id ?? null,
    available: !isSettingsSurfaceActive && !shouldHideShellChrome && !isActivePendingTab,
  });
  inAppLinkHostState.current = {
    projectId: activeProject?.id ?? null,
    available: !isSettingsSurfaceActive && !shouldHideShellChrome && !isActivePendingTab,
  };
  useEffect(() => {
    if (isConversationPopout) return;
    return registerInAppLinkHost((url) => {
      const { projectId, available } = inAppLinkHostState.current;
      if (!projectId || !available) return false;
      const current =
        useWorkspaceShellStore.getState().projectSettingsByProjectId[projectId] ??
        createDefaultProjectWorkspaceSettings();
      const existing = findScratchBrowserForUrl(current, url);
      const toolId = existing ?? `${SCRATCH_BROWSER_ID_PREFIX}${randomUUID()}`;
      if (!existing) {
        upsertProjectSettings(projectId, (settings) =>
          addScratchBrowserTool(settings, {
            id: toolId,
            label: scratchBrowserLabelForUrl(url),
            url,
          }),
        );
      }
      setActiveTool(projectId, toolId);
      return true;
    });
  }, [setActiveTool, upsertProjectSettings]);
  const isEmbeddedWorkspacePending =
    embeddedMode.enabled &&
    Boolean(embeddedMode.workspaceRoot) &&
    (!activeProject || activeProject.cwd !== embeddedMode.workspaceRoot || !activeProjectSettings);

  const agentsProjectId = activeProject?.id;
  const agentsEnvironmentId = activeProject?.environmentId;
  const agentsThreads = useMemo(
    () =>
      sortProjectThreads(
        tagVisibleThreads.filter(
          (thread) =>
            thread.projectId === agentsProjectId && thread.environmentId === agentsEnvironmentId,
        ),
      ),
    [agentsEnvironmentId, agentsProjectId, tagVisibleThreads],
  );
  const agentsTool = activeProject ? (
    <AgentsThreadList
      active={activeTool?.kind === "agents" && !isSettingsShown}
      project={activeProject}
      threads={agentsThreads}
      activeThreadId={routeEnvironmentId === activeProject.environmentId ? routeThreadId : null}
      onSelectThread={(threadId, find) => {
        if (!activeProject.environmentId) return;
        const pKey = projectUiStateKey(activeProject.environmentId, activeProject.id);
        if (agentsLayoutActions.getLayout(pKey).paneThreadIds.length > 1) {
          agentsLayoutActions.openInActivePane(pKey, threadId);
        }
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: activeProject.environmentId, threadId },
          ...(find ? { state: find } : {}),
        });
      }}
      onOpenThreadToSide={(threadId) => {
        if (!activeProject.environmentId) return;
        const pKey = projectUiStateKey(activeProject.environmentId, activeProject.id);
        agentsLayoutActions.openToSide(pKey, threadId);
        void navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: activeProject.environmentId, threadId },
        });
      }}
      onCreateThread={async () => {
        if (!activeProject.environmentId) return;
        const tid = await handleNewThread(activeProject.id, {
          environmentId: activeProject.environmentId,
          ...(settings.defaultThreadEnvMode ? { envMode: settings.defaultThreadEnvMode } : {}),
        });
        if (tid) {
          const pKey = projectUiStateKey(activeProject.environmentId, activeProject.id);
          agentsLayoutActions.openInActivePane(pKey, tid);
        }
      }}
      onDeleteThread={handleDeleteThread}
      onArchiveThread={handleArchiveThread}
      onUnarchiveThread={handleUnarchiveThread}
    >
      {props.agentsContent}
    </AgentsThreadList>
  ) : null;
  let content: ReactNode;
  if (isSettingsNavigationPending) {
    content = (
      <PageLoadingState
        label="Opening Settings"
        detail="Restoring your last settings section…"
        revealDelayMs={220}
      />
    );
  } else if (props.linkedConversationContent) {
    content = props.linkedConversationContent;
  } else if (!threadsHydrated) {
    content = (
      <PageLoadingState
        label="Loading your projects"
        detail="Restoring open workspaces and their last active tools…"
      />
    );
  } else if (isEmbeddedWorkspacePending) {
    content = (
      <PageLoadingState
        label="Attaching workspace"
        detail={`Connecting the embedded Tabs panel to ${embeddedMode.workspaceRoot}.`}
      />
    );
  } else if (isSettingsRoute) {
    content = <div className="flex h-full min-h-0 flex-col">{props.settingsContent}</div>;
  } else if (isActivePendingTab) {
    // The focused tab is a pending/unassigned "New Tab" — show the landing
    // screen inside that tab's content area so the user can pick a project.
    // We reuse the existing Welcome JSX exactly; only the activation condition
    // has changed (was: !activeProject globally; now: active tab is pending).
    const recentProjects = projects
      .toSorted((left, right) =>
        (right.updatedAt ?? right.createdAt ?? "").localeCompare(
          left.updatedAt ?? left.createdAt ?? "",
        ),
      )
      .slice(0, 6);
    const handleRecentProject = async (project: Project) => {
      const exists = await verifyProjectExists(project.id);
      if (!exists) return;

      if (activePendingTabId) {
        resolvePendingTab(activePendingTabId, project.id);
        void focusProject(project.id);
      } else {
        void focusProject(project.id);
      }
    };
    content = (
      <WorkspaceWelcomeScreen
        recentProjects={recentProjects}
        onCreateProject={() => void handleCreateProject()}
        onOpenFile={() => void handleOpenProjectFile()}
        onCloneGit={openProjectSources}
        onOpenSettings={openSettings}
        onSelectProject={(project) => void handleRecentProject(project)}
      />
    );
  } else if (!activeProject || !activeProjectSettings) {
    // No pending tab is active, but still no real project resolved — this is the
    // old global fallback (e.g. on first launch before any project is added).
    const recentProjects = projects
      .toSorted((left, right) =>
        (right.updatedAt ?? right.createdAt ?? "").localeCompare(
          left.updatedAt ?? left.createdAt ?? "",
        ),
      )
      .slice(0, 6);
    content = (
      <WorkspaceWelcomeScreen
        recentProjects={recentProjects}
        onCreateProject={() => void handleCreateProject()}
        onOpenFile={() => void handleOpenProjectFile()}
        onCloneGit={openProjectSources}
        onOpenSettings={openSettings}
        onSelectProject={(project) => void focusProject(project.id)}
      />
    );
  } else if (isT3Project || activeTool?.kind === "agents") {
    content = agentsTool;
  } else if (activeTool?.kind === "code") {
    content = codeTool;
  } else if (activeTool?.kind === "server") {
    content = serverTool;
  } else if (activeTool?.kind === "git") {
    content = gitTool;
  } else if (activeTool?.kind === "testing") {
    content = (
      <TestingTool
        projectId={activeProject.id}
        {...(activeProject.environmentId ? { environmentId: activeProject.environmentId } : {})}
        projectPath={activeProject.cwd}
        defaultModelSelection={activeProject.defaultModelSelection}
      />
    );
  } else if (activeTool?.kind === "custom_embed") {
    content = customEmbedTool;
  } else if (activeTool?.kind === "custom_process") {
    content = customProcessTool;
  } else if (activeTool?.kind === "extension") {
    const extension = installedExtensions.find((item) => item.id === activeTool.extensionId);
    content =
      activeProject && extension && activeTool.extensionToolId ? (
        <ExtensionToolSurface
          key={`${activeProject.id}:${extension.id}:${activeTool.extensionToolId}`}
          label={activeTool.label}
          source={extension.source}
          {...(extension.registryOrigin ? { registryOrigin: extension.registryOrigin } : {})}
          input={{
            projectId: activeProject.id,
            extensionId: extension.id,
            toolId: activeTool.extensionToolId,
            profileId: extensionProfileForProject(extension.assignment, activeProject.id),
          }}
        />
      ) : null;
  } else {
    content = browserTool;
  }

  const shouldAnimateReactSurface =
    threadsHydrated &&
    !isEmbeddedWorkspacePending &&
    Boolean(activeProject && activeTool) &&
    activeTool?.kind !== "code" &&
    activeTool?.kind !== "browser" &&
    activeTool?.kind !== "custom_embed" &&
    !isSettingsRoute &&
    !isSettingsNavigationPending;
  const activeSurface = shouldAnimateReactSurface ? (
    <div
      key={`${activeProject?.id ?? "none"}:${activeTool?.id ?? "none"}`}
      data-tool-surface=""
      data-active
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      {content}
    </div>
  ) : (
    content
  );
  // Agents and Git stay mounted (hidden) once visited, so switching back to them is instant
  // rather than a rebuild. The editor and browser are native windows and render fresh.
  const keepAliveReady =
    threadsHydrated &&
    !isEmbeddedWorkspacePending &&
    !isActivePendingTab &&
    Boolean(activeProject && activeProjectSettings) &&
    !isSettingsRoute &&
    !isSettingsNavigationPending;
  const keptSurfaces = keepAliveReady
    ? keptToolKeys.flatMap((key) => {
        const [projectId, toolId] = splitKeptToolKey(key);
        if (projectId !== activeProject?.id) return [];
        const tool = availableTools.find((candidate) => candidate.id === toolId);
        if (!tool || !isKeptAliveToolKind(tool.kind)) return [];
        return [{ key, tool }];
      })
    : [];
  const activeIsKept =
    keepAliveReady && Boolean(activeTool && isKeptAliveToolKind(activeTool.kind));
  const renderedContent = keepAliveReady ? (
    <>
      {keptSurfaces.map(({ key, tool }) => {
        const active = tool.id === activeTool?.id;
        return (
          <Activity key={key} mode={active ? "visible" : "hidden"}>
            <div
              data-tool-surface=""
              data-active={active}
              className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
            >
              {tool.kind === "agents" ? agentsTool : gitTool}
            </div>
          </Activity>
        );
      })}
      {activeIsKept ? null : activeSurface}
    </>
  ) : (
    activeSurface
  );

  const { confirm: confirmToolClose, confirmDialog: toolCloseDialog } = useConfirm();
  const [clipboardOpen, setClipboardOpen] = useState(false);
  const [attachmentPicker, setAttachmentPicker] = useState<{
    kind: "browser" | "device";
    location: SurfaceLocation;
  } | null>(null);
  useEffect(() => {
    const current = currentAttachmentLocation.current;
    setAttachmentPicker((picker) =>
      picker &&
      current &&
      picker.location.projectId === current.projectId &&
      picker.location.threadId === current.threadId &&
      picker.location.environmentId === current.environmentId
        ? picker
        : null,
    );
  }, [
    attachmentLocation?.projectId,
    attachmentLocation?.threadId,
    attachmentLocation?.environmentId,
  ]);
  const [browserActionToRun, setBrowserActionToRun] = useState<{
    projectId: ProjectId;
    actionId: string;
  } | null>(null);
  const [browserHandoffChoice, setBrowserHandoffChoice] = useState<{
    projectId: ProjectId;
    scope: string | undefined;
    action: "browser-my-turn" | "browser-stop";
    options: Awaited<ReturnType<typeof browserHandoffOptions>>;
  } | null>(null);
  const selectedBrowserAction =
    browserActionToRun?.projectId === activeProject?.id
      ? activeProjectSettings?.browserQuickActions?.find(
          (action) => action.id === browserActionToRun?.actionId,
        )
      : undefined;
  const [issueProject, setIssueProject] = useState<{
    project: Project & { environmentId: EnvironmentId };
    initialIssue: IssueRef | null;
  } | null>(null);
  const issueQueryClient = useQueryClient();
  const issueLinkProjects = useRef(projects);
  issueLinkProjects.current = projects;
  useEffect(() => {
    let request = 0;
    let mounted = true;
    const trackerKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
      ["issues", environmentId, projectId, "trackers"] as const;
    const unregister = registerIssueLinkHost(async (target, origin) => {
      const current = ++request;
      const result = await resolveIssueLink(
        target,
        origin,
        issueLinkProjects.current,
        async (project, candidate) => {
          if (!mounted || current !== request) return null;
          try {
            const api = await environmentApi(project.environmentId);
            const trackers = await issueQueryClient.fetchQuery({
              queryKey: trackerKey(project.environmentId, project.id),
              queryFn: () => api.issues.trackers({ projectId: project.id }),
              staleTime: 30_000,
              retry: false,
            });
            if (!trackers.some((tracker) => matchesIssueTracker(tracker, candidate))) return null;
            return await api.issues.resolveUrl({ projectId: project.id, url: candidate.url });
          } catch {
            // The original hyperlink remains usable if its tracker cannot be resolved here.
            return null;
          }
        },
        (project) =>
          issueQueryClient.getQueryData<readonly IssueScopeRef[]>(
            trackerKey(project.environmentId, project.id),
          ) ?? [],
      );
      if (!mounted || current !== request) return true;
      if (!result) return false;
      setIssueProject({ project: result.project, initialIssue: result.issue });
      return true;
    });
    return () => {
      mounted = false;
      unregister();
    };
  }, [issueQueryClient]);
  const [toolToKeep, setToolToKeep] = useState<WorkspaceToolActionTarget | null>(null);
  const requestKeepTool = (id: string) =>
    setToolToKeep(availableTools.find((tool) => tool.id === id) ?? null);
  const requestCloseTool = async (id: string) => {
    if (!activeProject || !activeProjectSettings) return;
    const tool = activeProjectSettings.tools.find((entry) => entry.id === id);
    if (!tool || !canCloseWorkspaceTool(tool)) return;
    const message =
      tool.kind === "custom_process"
        ? `Close ${tool.label}? Running commands in this tab will stop.${isTemporaryWorkspaceTool(tool) ? " This temporary tool will be discarded." : " You can reopen it from Workspace settings."}`
        : `Close ${tool.label}?${isTemporaryWorkspaceTool(tool) ? " This temporary browser session will be discarded. Keep it with the pin button if you want to save it." : " You can reopen it from Workspace settings."}`;
    if (!(await confirmToolClose(message))) return;
    try {
      await releaseWorkspaceTool(activeProject, tool);
      upsertProjectSettings(activeProject.id, (current) => closeWorkspaceTool(current, id));
      if (activeTool?.id === id)
        setActiveTool(
          activeProject.id,
          availableTools.find((entry) => entry.id !== id)?.id ?? "agents",
        );
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not close tool",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const quickActionDisabled = (id: QuickActionId): string | undefined => {
    if ((id === "issue-intake" || id === "issues") && !activeProject?.environmentId)
      return "Open a project first";
    if (id === "issue-intake" && !openIssueIntake) return "Issue intake is unavailable here";
    if (
      (id === "command-palette" || id === "find-files" || id === "search-project") &&
      !openPaletteMode
    )
      return "Command Palette is unavailable here";
    if (
      (id === "attach-surface" ||
        id === "attach-open-browser" ||
        id === "attach-desktop-window" ||
        id === "attach-running-device" ||
        id === "review-browser-selection" ||
        id === "device-my-turn" ||
        id === "device-stop" ||
        id === "native-window-my-turn" ||
        id === "native-window-stop" ||
        id === "agent-my-turn" ||
        id === "agent-stop-all" ||
        id === "add-to-conversation" ||
        id === "agent-control") &&
      !attachmentLocation
    )
      return "Open a conversation in this project";
    if (
      (id === "browser-my-turn" ||
        id === "browser-stop" ||
        id === "attach-open-browser" ||
        id === "attach-desktop-window" ||
        id === "review-browser-selection" ||
        id === "native-window-my-turn" ||
        id === "native-window-stop") &&
      (!activeProject ||
        !window.desktopBridge ||
        !isPrimaryEnvironment(activeProject.environmentId))
    )
      return "Open a project in Tabs on this desktop";
    if (id === "attach-desktop-window" && !settings.computerUseEnabled)
      return "Enable Computer use in Settings → Labs";
    if (
      [
        "new-agent",
        "isolated-agent",
        "scratch-browser",
        "scratch-terminal",
        "search",
        "code",
        "git",
        "find-files",
        "search-project",
        "extension-tool",
      ].includes(id) &&
      !activeProject
    )
      return "Open a project first";
    if (
      id === "popout" &&
      (!routeThreadId ||
        !routeEnvironmentId ||
        !threads.some(
          (thread) => thread.id === routeThreadId && thread.environmentId === routeEnvironmentId,
        ) ||
        !window.desktopBridge?.openPopoutWindow)
    )
      return "Open an existing conversation in the desktop app";
    return undefined;
  };
  /** Quick Actions and the Command Palette both open extension tools here. */
  const openExtensionTool = async (toolbarToolId: string) => {
    if (!activeProject) throw new Error("Open a project first.");
    const tool = activeToolSettings?.find(
      (candidate) => candidate.kind === "extension" && candidate.id === toolbarToolId,
    );
    if (!tool)
      throw new Error(
        "This extension is not turned on for this project. Enable it in Settings → Extensions.",
      );
    setActiveTool(activeProject.id, tool.id);
    await navigate({ to: "/" });
  };
  useOpenExtensionToolRequests(openExtensionTool);
  const { projectSettingsByProjectId } = workspaceState;
  const relayProjects = useMemo(
    () =>
      projects.filter(
        (project) =>
          !resolveRelayDestination(
            installedExtensions,
            project,
            projectSettingsByProjectId[project.id],
          ).problem,
      ),
    [projects, installedExtensions, projectSettingsByProjectId],
  );
  const relayDestinationProblem = (project: Pick<Project, "id" | "environmentId"> | null) =>
    resolveRelayDestination(
      installedExtensions,
      project,
      project ? projectSettingsByProjectId[project.id] : undefined,
    ).problem ??
    (!project && relayProjects.length === 0
      ? "Enable Relay for a project to see personal notes."
      : undefined);
  const sendQuickRelay = async (
    query: string,
    project: Pick<Project, "id" | "environmentId" | "title" | "name"> | null = activeProject,
  ) => {
    if (
      project &&
      !projects.some(
        ({ id, environmentId }) => id === project.id && environmentId === project.environmentId,
      )
    ) {
      throw new Error("That Relay destination project is no longer available.");
    }
    const extensions = (await window.desktopBridge?.listExtensions()) ?? [];
    const { projectSettingsByProjectId: currentSettings } = useWorkspaceShellStore.getState();
    const destination = resolveRelayDestination(
      extensions,
      project,
      project ? currentSettings[project.id] : undefined,
    );
    if (destination.problem) throw new Error(destination.problem);
    if (
      !project &&
      !projects.some(
        (candidate) =>
          !resolveRelayDestination(extensions, candidate, currentSettings[candidate.id]).problem,
      )
    ) {
      throw new Error("Enable Relay for a project to see personal notes.");
    }
    const { toolId: targetToolId } = destination;
    const openRelay =
      project && targetToolId
        ? () => {
            void activateProjectSurface({
              projectId: project.id,
              targetToolId,
              projects,
              threads,
              navigate,
            }).catch((cause) =>
              toastManager.add({
                type: "error",
                title: "Could not open Relay",
                description: cause instanceof Error ? cause.message : String(cause),
              }),
            );
          }
        : undefined;
    const message = isRelayMessage(query) ? query : `@relay ${query}`;
    const api = await environmentApi(project?.environmentId ?? null);
    await submitRelayMessage(
      message,
      { api: api.relayNotebook, projectId: project?.id ?? null },
      async (body) => {
        if (!project) throw new Error("Choose a project to run this with an agent.");
        const environmentId = project.environmentId ?? getPrimaryEnvironmentId();
        await delegateRelayAgent(api.relayNotebook, project.id, body, (threadId) => {
          if (!environmentId) return;
          void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
        });
      },
      { openRelay, destinationLabel: project ? project.title?.trim() || project.name : "Personal" },
    );
  };
  const runSelectedBrowserHandoff = async (
    option: Awaited<ReturnType<typeof browserHandoffOptions>>[number],
    action: "browser-my-turn" | "browser-stop",
    scope?: string,
  ) => {
    const bridge = window.desktopBridge;
    if (
      !bridge ||
      useWorkspaceShellStore.getState().session.activeProjectId !== option.state.projectId
    )
      throw new Error("Switch back to the project with this browser tab.");
    await runBrowserHandoff(bridge, option.state, action);
    if (
      action === "browser-stop" ||
      useWorkspaceShellStore.getState().session.activeProjectId !== option.state.projectId
    )
      return;
    if (option.toolId) await handleSelectTool(option.toolId);
    if (option.surfaceId && scope) {
      const surfaces = useCompanionSurfaceStore.getState();
      surfaces.activate(scope, option.surfaceId);
      useRightPanelStore.getState().openPanel("browser");
      if (activeTool?.kind !== "agents") await handleSelectTool("agents");
    }
  };
  const collectBrowserCandidates = (
    tabs: ReadonlyArray<{ id: string; kind: string; title?: string | undefined }> | undefined,
  ) => {
    const candidates: BrowserHandoffCandidate[] = resolvedTools.flatMap((entry) => {
      const sessionId = projectBrowserSessionId(entry);
      return sessionId ? [{ sessionId, toolId: entry.id, label: entry.label }] : [];
    });
    for (const entry of tabs ?? []) {
      if (entry.kind !== "browser") continue;
      candidates.push({
        sessionId: `agents-surface-${entry.id}`,
        surfaceId: entry.id,
        label: entry.title ?? "Companion browser",
      });
    }
    return candidates;
  };
  const openWorkspaceThread = async (thread: Thread | undefined, owner: string | null) => {
    if (!thread) throw new Error("That conversation is no longer available.");
    await focusProject(thread.projectId);
    setActiveTool(thread.projectId, "agents");
    const environmentId = thread.environmentId ?? (owner || getPrimaryEnvironmentId());
    if (environmentId) {
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: thread.id },
      });
    }
  };

  const runQuickAction = async (
    id: QuickActionId,
    query: string,
    source?: HTMLElement | null,
    origin?: "desktop-shortcut",
  ) => {
    const reason = quickActionDisabled(id);
    if (reason) throw new Error(reason);
    const focusedToolId = source?.closest<HTMLElement>("[data-workspace-tool-id]")?.dataset
      .workspaceToolId;
    const scope = attachmentLocation ? surfaceScope(attachmentLocation) : undefined;
    const focusedCompanion =
      source?.closest<HTMLElement>("[data-companion-scope]")?.dataset.companionScope;
    const focusedSurfaceId =
      scope && focusedCompanion === scope
        ? source?.closest<HTMLElement>("[data-companion-surface-id]")?.dataset.companionSurfaceId
        : undefined;
    const workspace = scope ? useCompanionSurfaceStore.getState().workspaces[scope] : undefined;
    const panel = useRightPanelStore.getState();
    const selectedCompanion =
      focusedSurfaceId || (panel.isOpen && !panel.choosingSurface)
        ? workspace?.tabs.find((tab) => tab.id === (focusedSurfaceId ?? workspace.activeId))
        : undefined;
    const tool = resolvedTools.find((entry) => entry.id === (focusedToolId ?? activeToolId));
    const companionSelected =
      !focusedToolId && ((focusedCompanion === scope && !!scope) || tool?.kind === "agents");
    if (id === "review-browser-selection") {
      if (!attachmentLocation || !companionSelected || selectedCompanion?.kind !== "browser")
        throw new Error("Select text in the conversation browser first.");
      const event = new CustomEvent<BrowserSelectionReviewTarget>(BROWSER_SELECTION_REVIEW_EVENT, {
        cancelable: true,
        detail: {
          location: attachmentLocation,
          sessionId: `agents-surface-${selectedCompanion.id}`,
        },
      });
      if (window.dispatchEvent(event))
        throw new Error("Open the selected conversation browser first.");
      return;
    }
    const stillInConversation = () => {
      const current = currentAttachmentLocation.current;
      return (
        !!attachmentLocation &&
        !!current &&
        current.threadId === attachmentLocation.threadId &&
        current.environmentId === attachmentLocation.environmentId &&
        current.projectId === attachmentLocation.projectId &&
        useWorkspaceShellStore.getState().session.activeProjectId === attachmentLocation.projectId
      );
    };
    if (id === "attach-desktop-window") {
      if (!attachmentLocation || !stillInConversation())
        throw new Error("Open a conversation in this project.");
      if (activeTool?.kind !== "agents") await handleSelectTool("agents");
      if (!stillInConversation() || !requestNativeWindowAttach(attachmentLocation))
        throw new Error("Open the original conversation and choose Desktop window there.");
      return;
    }
    if (id === "attach-running-device" || id === "attach-open-browser") {
      if (!attachmentLocation || !stillInConversation())
        throw new Error("Open a conversation in this project.");
      setAttachmentPicker({
        kind: id === "attach-open-browser" ? "browser" : "device",
        location: attachmentLocation,
      });
      return;
    }
    if (id === "agent-my-turn" || id === "agent-stop-all") {
      if (!attachmentLocation || !stillInConversation())
        throw new Error("Open a conversation in this project.");
      const stopping = id === "agent-stop-all";
      const handled: string[] = [];
      const tabs = workspace?.tabs ?? [];
      const { device, server, terminal } = await environmentApi(attachmentLocation.environmentId);
      for (const surface of tabs) {
        if (
          !device ||
          surface.kind !== "device" ||
          !surface.deviceId ||
          !surface.platform ||
          surface.deviceComparisonResult
        )
          continue;
        const target = { hostId: surface.hostId ?? "local", deviceId: surface.deviceId };
        try {
          await runDeviceHandoff(
            device,
            attachmentLocation.threadId,
            target,
            stopping ? "device-stop" : "device-my-turn",
            stillInConversation,
          );
          handled.push("device");
          if (!stopping && scope) {
            useCompanionSurfaceStore.getState().activate(scope, surface.id);
            useRightPanelStore.getState().openPanel("device");
          }
        } catch {
          // No agent control on this device.
        }
        if (!stopping && handled.length > 0) break;
      }
      if (stopping || handled.length === 0) {
        try {
          const state = await runNativeWindowHandoff(
            server.nativeComputer,
            attachmentLocation.threadId,
            stopping ? "revoke" : "take",
            undefined,
            stillInConversation,
          );
          window.dispatchEvent(
            new CustomEvent<NativeWindowUpdate>(NATIVE_WINDOW_UPDATED_EVENT, {
              detail: { location: attachmentLocation, state },
            }),
          );
          handled.push("desktop window");
        } catch {
          // No attached desktop window.
        }
      }
      const bridge = window.desktopBridge;
      if (bridge && activeProject && (stopping || handled.length === 0)) {
        const options = await browserHandoffOptions(
          bridge,
          activeProject.id,
          collectBrowserCandidates(tabs),
          undefined,
          stopping ? "browser-stop" : "browser-my-turn",
        ).catch(() => []);
        // Several browser tabs hand over control: ask which one rather than guessing.
        if (!stopping && options.length > 1) {
          setBrowserHandoffChoice({
            projectId: activeProject.id,
            scope,
            action: "browser-my-turn",
            options,
          });
          return;
        }
        for (const option of stopping ? options : options.slice(0, 1)) {
          try {
            await runSelectedBrowserHandoff(
              option,
              stopping ? "browser-stop" : "browser-my-turn",
              scope,
            );
            handled.push("browser tab");
          } catch {
            // Already stopped.
          }
        }
      }
      if (stopping && terminal.declinePendingAgentInput) {
        try {
          const { declined } = await terminal.declinePendingAgentInput({
            threadId: attachmentLocation.threadId,
          });
          if (declined.length > 0) handled.push("terminal input");
        } catch {
          // The thread may have no terminal requests.
        }
      }
      // The desktop can already have ended physical access in a different
      // thread. Its confirmation arrives separately from the active chat.
      if (!handled.length && origin === "desktop-shortcut") return;
      toastManager.add({
        type: handled.length > 0 ? "success" : "info",
        title:
          handled.length > 0
            ? stopping
              ? `${AGENT_HANDOFF_LABELS.stopAgent}: ${[...new Set(handled)].join(", ")}`
              : `${AGENT_HANDOFF_LABELS.takeOver}: you have the ${handled[0]}`
            : "The agent is not controlling anything in this conversation",
      });
      return;
    }
    if (id === "device-my-turn" || id === "device-stop") {
      const surface =
        selectedCompanion ?? workspace?.tabs.find((tab) => tab.id === workspace.activeId);
      if (
        !attachmentLocation ||
        !scope ||
        !surface ||
        surface.kind !== "device" ||
        !surface.deviceId ||
        !surface.platform ||
        surface.deviceComparisonResult
      )
        throw new Error("Select a live device in this conversation first.");
      const target = { hostId: surface.hostId ?? "local", deviceId: surface.deviceId };
      const stillSelected = () => {
        if (!stillInConversation()) return false;
        const current = useCompanionSurfaceStore.getState().workspaces[scope];
        const tab = current?.tabs.find((candidate) => candidate.id === surface.id);
        return (
          current?.activeId === workspace?.activeId &&
          tab?.kind === "device" &&
          !tab.deviceComparisonResult &&
          tab.platform === surface.platform &&
          tab.deviceId === target.deviceId &&
          (tab.hostId ?? "local") === target.hostId
        );
      };
      const { device } = await environmentApi(attachmentLocation.environmentId);
      if (!device) throw new Error("Device control is unavailable in this environment.");
      await runDeviceHandoff(device, attachmentLocation.threadId, target, id, stillSelected);
      if (id === "device-my-turn" && stillSelected()) {
        useCompanionSurfaceStore.getState().activate(scope, surface.id);
        useRightPanelStore.getState().openPanel("device");
        if (activeTool?.kind !== "agents") await handleSelectTool("agents");
      }
      return;
    }
    if (id === "native-window-my-turn" || id === "native-window-stop") {
      if (!attachmentLocation)
        throw new Error("Open a conversation with an attached desktop window.");
      const selector = source?.closest<HTMLElement>("[data-native-window-selector]")?.dataset
        .nativeWindowSelector;
      const { server } = await environmentApi(attachmentLocation.environmentId);
      const state = await runNativeWindowHandoff(
        server.nativeComputer,
        attachmentLocation.threadId,
        id === "native-window-my-turn" ? "take" : "revoke",
        selector,
        stillInConversation,
      );
      window.dispatchEvent(
        new CustomEvent<NativeWindowUpdate>(NATIVE_WINDOW_UPDATED_EVENT, {
          detail: { location: attachmentLocation, state },
        }),
      );
      return;
    }
    if (id === "browser-my-turn" || id === "browser-stop") {
      const bridge = window.desktopBridge;
      if (!activeProject || !bridge) throw new Error("Open a project in Tabs on this desktop.");
      const candidates = collectBrowserCandidates(workspace?.tabs);
      const selectedSessionId =
        companionSelected && selectedCompanion?.kind === "browser"
          ? `agents-surface-${selectedCompanion.id}`
          : tool && !companionSelected
            ? (projectBrowserSessionId(tool) ?? undefined)
            : undefined;
      const options = await browserHandoffOptions(
        bridge,
        activeProject.id,
        candidates,
        selectedSessionId,
        id,
      );
      if (options.length === 0)
        throw new Error(
          selectedSessionId
            ? "This browser tab has no active handoff for this action."
            : "There are no browser tabs with this action available in the project.",
        );
      if (options.length === 1) await runSelectedBrowserHandoff(options[0]!, id, scope);
      else
        setBrowserHandoffChoice({
          projectId: activeProject.id,
          scope,
          action: id,
          options,
        });
      return;
    }
    if (id === "browser-quick-action") {
      if (
        !activeProject ||
        !activeProjectSettings?.browserQuickActions?.some((action) => action.id === query)
      )
        throw new Error("This browser action is no longer available in the active project.");
      setBrowserActionToRun({ projectId: activeProject.id, actionId: query });
    } else if (id === "attach-surface") {
      if (!attachmentLocation) throw new Error("Open a conversation in this project.");
      let file: File | null = null;
      const windowSelector = source?.closest<HTMLElement>("[data-native-window-selector]")?.dataset
        .nativeWindowSelector;
      const focusedTerminal = source?.closest<HTMLElement>("[data-terminal-thread-id]");
      if (windowSelector) {
        file = await selectedNativeWindowAttachmentFile(attachmentLocation, windowSelector);
      } else if (focusedTerminal) {
        if (
          focusedTerminal.dataset.terminalThreadId !== attachmentLocation.threadId ||
          focusedTerminal.dataset.terminalEnvironmentId !== (attachmentLocation.environmentId ?? "")
        )
          throw new Error("Select a terminal in this conversation.");
        const terminalId =
          source?.closest<HTMLElement>("[data-terminal-id]")?.dataset.terminalId ??
          focusedSurfaceId;
        file = selectedTerminalSurfaceAttachmentFile(attachmentLocation, terminalId);
      } else if (tool && !companionSelected && tool.kind !== "agents") {
        const sessionId = projectBrowserSessionId(tool);
        const bridge = window.desktopBridge;
        if (
          sessionId &&
          bridge &&
          isPrimaryEnvironment(attachmentLocation.environmentId ?? undefined)
        ) {
          const state = await bridge.getBrowserSessionState({
            projectId: attachmentLocation.projectId,
            sessionId,
          });
          const target = projectBrowserAttachmentTarget(state);
          const attachment = projectToolAttachmentTarget(
            attachmentLocation,
            tool.id,
            installedExtensions,
            new Map([[sessionId, target]]),
          );
          if (attachment) file = projectToolSurfaceAttachmentFile(attachmentLocation, attachment);
        } else file = projectToolAttachmentFor(tool.id);
      } else {
        const tab = selectedCompanion;
        const terminal = getThreadTerminalState(attachmentLocation.threadId);
        if (tab?.kind === "terminal" || (!panel.isOpen && terminal.terminalOpen)) {
          file = selectedTerminalSurfaceAttachmentFile(attachmentLocation);
        } else if (tab) file = surfaceAttachmentFile(attachmentLocation, tab);
      }
      if (!file) {
        throw new Error("Select an available project tool, terminal, browser tab, or device.");
      }
      const attachment = await prepareDroppedSurfaceAttachment(attachmentLocation, file);
      if (!attachment) return;
      addSurfaceFileToDraft(attachmentLocation, attachment);
      toastManager.add({ type: "success", title: "Target attached to composer" });
    } else if (id === "new-tab") {
      openPendingTab(randomUUID());
      await navigate({ to: "/" });
    } else if (id === "usage" || id === "customize" || id === "worktrees") {
      goToSettings(
        navigate,
        id === "usage" ? "usage" : id === "customize" ? "quick-actions" : "maintenance",
      );
    } else if (id === "open-settings" || id === "keybindings") {
      goToSettings(navigate, id === "keybindings" ? "keybindings" : "general");
    } else if (id === "command-palette" || id === "find-files" || id === "search-project") {
      openPaletteMode?.(
        id === "find-files" ? "files" : id === "search-project" ? "content" : "command",
      );
    } else if (id === "issue-intake" && activeIssuesProject) {
      openIssueIntake?.(activeIssuesProject);
    } else if (id === "popout") {
      await window.desktopBridge!.openPopoutWindow!({
        url: `/${encodeURIComponent(routeEnvironmentId!)}/${encodeURIComponent(routeThreadId!)}?conversationPopout=true`,
        title: "Tabs · Agent conversation",
        width: 840,
        height: 760,
      });
    } else if (activeProject && (id === "new-agent" || id === "isolated-agent")) {
      setActiveTool(activeProject.id, "agents");
      await handleNewThread(activeProject.id, {
        environmentId: activeProject.environmentId,
        envMode: id === "isolated-agent" ? "worktree" : "local",
      });
    } else if (id === "relay") {
      await sendQuickRelay(query);
    } else if (id === "clipboard") {
      setClipboardOpen(true);
    } else if (id === "issues" && activeIssuesProject) {
      setIssueProject({
        project: activeIssuesProject,
        initialIssue: activeIssueLinks[0]?.ref ?? null,
      });
    } else if (id === "session-search") {
      openSessionSearch(query.trim());
    } else if (
      id === "ask-teammate" &&
      environmentKind(routeEnvironmentId ?? activeProject?.environmentId) === "tabs"
    ) {
      useTeammatesUiStore.getState().requestHome();
    } else if (activeProject && id === "scratch-terminal") {
      const id = `scratch-terminal-${randomUUID()}`;
      // A custom action can carry a command; the tab runs it as it opens.
      const command = query.trim();
      const label = command ? command.slice(0, 28) : "Terminal";
      upsertProjectSettings(activeProject.id, (current) => ({
        ...current,
        terminalProcesses: [
          ...current.terminalProcesses,
          {
            id,
            label,
            commands: command ? [command] : [],
            cwd: activeProject.cwd,
            env: {},
            autoStart: false,
            interactiveShell: !command,
          },
        ],
        tools: [
          ...current.tools,
          {
            id,
            kind: "custom_process",
            label,
            visible: true,
            temporary: true,
            terminalProcessId: id,
          },
        ],
      }));
      setActiveTool(activeProject.id, id);
      await navigate({ to: "/" });
    } else if (activeProject && (id === "scratch-browser" || id === "search")) {
      const embedId = `${SCRATCH_BROWSER_ID_PREFIX}${randomUUID()}`;
      const url =
        id === "search" || query.trim()
          ? searchTarget(query)
          : blankBrowserStartUrl(settings.quickActions.blankBrowser);
      upsertProjectSettings(activeProject.id, (current) =>
        addScratchBrowserTool(current, {
          id: embedId,
          label: id === "search" ? "Web search" : "Scratch browser",
          url,
        }),
      );
      setActiveTool(activeProject.id, embedId);
      await navigate({ to: "/" });
    } else if (id === "terminal-quick-command") {
      // Types into the active terminal; with none open, it runs in a new one.
      await runTerminalQuickCommandById(settings.terminalQuickCommands ?? [], query, (shellLine) =>
        runQuickAction("scratch-terminal", shellLine),
      );
    } else if (id === "extension-tool") {
      await openExtensionTool(query);
    } else if (id === "open-thread") {
      // From a glance (Waiting for you, While you were away): go to that
      // conversation in its own project tab.
      const separator = query.lastIndexOf(":");
      const threadId = query.slice(separator + 1);
      const thread = threads.find((candidate) => candidate.id === threadId);
      await openWorkspaceThread(thread, query.slice(0, separator));
    } else if (activeProject && (id === "code" || id === "git")) {
      const tool = activeToolSettings?.find((t) => t.kind === id);
      if (!tool)
        throw new Error(`${id === "code" ? "Code" : "Git"} is not configured for this workspace.`);
      setActiveTool(activeProject.id, tool.id);
      await navigate({ to: "/" });
    }
  };

  useEffect(() => {
    const run = (request: AgentControlRequest, origin?: "desktop-shortcut") =>
      void runQuickAction(
        request === "stopAll" ? "agent-stop-all" : "agent-my-turn",
        "",
        undefined,
        origin,
      ).catch((error) =>
        toastManager.add({
          type: "error",
          title: "Could not change agent control",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    const onEvent = (event: Event) => run((event as CustomEvent<AgentControlRequest>).detail);
    const onOpenThread = (event: Event) => {
      const target = (event as CustomEvent<SurfaceLocation>).detail;
      void openWorkspaceThread(physicalInputOwner(threads, target), target.environmentId).catch(
        () =>
          toastManager.add({ type: "error", title: "That conversation is no longer available" }),
      );
    };
    window.addEventListener(AGENT_CONTROL_EVENT, onEvent);
    window.addEventListener(OPEN_THREAD_EVENT, onOpenThread);
    const removeBridge = window.desktopBridge?.onMenuAction((action) => {
      if (action === "agent-stop-all" && attachmentLocation) run("stopAll", "desktop-shortcut");
      if (action === DESKTOP_PHYSICAL_INPUT_STOPPED)
        toastManager.add({ type: "success", title: "Desktop physical input access ended" });
    });
    return () => {
      window.removeEventListener(AGENT_CONTROL_EVENT, onEvent);
      window.removeEventListener(OPEN_THREAD_EVENT, onOpenThread);
      removeBridge?.();
    };
  });
  const handoffChoice =
    browserHandoffChoice?.projectId === activeProject?.id &&
    browserHandoffChoice?.scope ===
      (attachmentLocation ? surfaceScope(attachmentLocation) : undefined)
      ? browserHandoffChoice
      : null;
  const isAttachmentPickerCurrent = () => {
    const current = currentAttachmentLocation.current;
    return (
      !!current &&
      !!attachmentPicker &&
      current.projectId === attachmentPicker.location.projectId &&
      current.environmentId === attachmentPicker.location.environmentId &&
      current.threadId === attachmentPicker.location.threadId &&
      useWorkspaceShellStore.getState().session.activeProjectId === current.projectId
    );
  };
  const AttachmentPicker =
    attachmentPicker?.kind === "browser" ? AttachOpenBrowserDialog : AttachRunningDeviceDialog;
  const issueProjectEnvironment = activeProject?.environmentId;
  const activeIssuesProject =
    activeProject && issueProjectEnvironment
      ? { ...activeProject, environmentId: issueProjectEnvironment }
      : null;
  const currentIssueThread =
    activeTool?.kind === "agents" && activeIssuesProject
      ? threads.find(
          (thread) =>
            thread.id === routeThreadId &&
            thread.environmentId === activeIssuesProject.environmentId &&
            thread.projectId === activeIssuesProject.id,
        )
      : undefined;
  const activeIssueLinks = currentIssueThread ? threadIssueLinksOf(currentIssueThread) : [];
  const openIssueThread = async (
    project: Project & { environmentId: EnvironmentId },
    threadId: ThreadId,
  ) => {
    setActiveProject(project.id);
    setActiveTool(project.id, "agents");
    workspaceShellActions.rememberThread(project.id, threadId);
    agentsLayoutActions.openInActivePane(
      projectUiStateKey(project.environmentId, project.id),
      threadId,
    );
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: project.environmentId, threadId },
    });
    setIssueProject(null);
  };

  const startIssueThread = async (
    project: Project & { environmentId: EnvironmentId },
    issue: IssueDetail,
  ) => {
    const api = await environmentApi(project.environmentId);
    const threadId = newThreadId();
    const ref = issueRef(issue);
    const multi = environmentConfig(project.environmentId)?.environment.capabilities
      .threadIssueLinks;
    await api.orchestration.dispatchCommand({
      type: "thread.create",
      commandId: newCommandId(),
      threadId,
      projectId: project.id,
      title: `${issue.displayKey} ${issue.title}`,
      modelSelection:
        project.defaultModelSelection ?? makeAppModelSelection("codex", DEFAULT_MODEL),
      runtimeMode: settings.defaultRuntimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      linkedIssue: ref,
      ...(multi
        ? { initialIssueLink: { ref, displayKey: issue.displayKey, title: issue.title } }
        : {}),
    });
    createScopedComposerDraftActions(project.environmentId).setPrompt(
      threadId,
      issueAgentPrompt(issue),
    );
    await openIssueThread(project, threadId);
  };

  return (
    <QuickActionsHost
      environmentId={routeEnvironmentId ?? activeProject?.environmentId}
      execute={runQuickAction}
      disabled={quickActionDisabled}
      projectPicker={{
        projects,
        relayProjects,
        activeProject,
        relayDestinationProblem,
        open: async (project) => {
          await activateProjectSurface({ projectId: project.id, projects, threads, navigate });
        },
        sendToRelay: sendQuickRelay,
      }}
    >
      <div
        ref={shellRootRef}
        className="flex h-dvh min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
      >
        {toolCloseDialog}
        {attachmentPicker && isAttachmentPickerCurrent() && (
          <AttachmentPicker
            location={attachmentPicker.location}
            threads={
              new Map(
                threads
                  .filter(
                    (thread) =>
                      thread.projectId === attachmentPicker.location.projectId &&
                      (thread.environmentId ?? null) === attachmentPicker.location.environmentId &&
                      !thread.archivedAt,
                  )
                  .map((thread) => [thread.id, thread.title]),
              )
            }
            isCurrent={isAttachmentPickerCurrent}
            onClose={() => setAttachmentPicker(null)}
          />
        )}
        {handoffChoice && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setBrowserHandoffChoice(null);
            }}
          >
            <DialogPopup>
              <DialogHeader>
                <DialogTitle>
                  {handoffChoice.action === "browser-my-turn"
                    ? `${AGENT_HANDOFF_LABELS.takeOver} — choose a browser tab`
                    : `${AGENT_HANDOFF_LABELS.stopAgent} — choose a browser tab`}
                </DialogTitle>
                <DialogDescription>Choose the exact tab and profile.</DialogDescription>
              </DialogHeader>
              <DialogPanel className="grid gap-2">
                {handoffChoice.options.map((option) => {
                  const profileId = option.state.profileId ?? "default";
                  const profile =
                    settings.browserProfiles.find((entry) => entry.id === profileId)?.label ??
                    profileId;
                  const origin = projectBrowserAttachmentTarget(option.state)?.origin;
                  return (
                    <Button
                      key={option.sessionId}
                      type="button"
                      variant="outline"
                      className="h-auto min-w-0 flex-col items-start gap-0.5 whitespace-normal py-2 text-left"
                      onClick={() => {
                        setBrowserHandoffChoice(null);
                        void runSelectedBrowserHandoff(
                          option,
                          handoffChoice.action,
                          handoffChoice.scope,
                        ).catch((error: unknown) => {
                          toastManager.add({
                            type: "error",
                            title: "Could not change browser control",
                            description: error instanceof Error ? error.message : String(error),
                          });
                        });
                      }}
                    >
                      <span>{option.label}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {[profile, origin, option.sessionId].filter(Boolean).join(" · ")}
                      </span>
                    </Button>
                  );
                })}
              </DialogPanel>
            </DialogPopup>
          </Dialog>
        )}
        <TemporaryClipboard open={clipboardOpen} onOpenChange={setClipboardOpen} />
        {activeProject && selectedBrowserAction && (
          <RunBrowserQuickActionDialog
            key={selectedBrowserAction.id}
            projectId={activeProject.id}
            initialAction={selectedBrowserAction}
            threads={threads.filter(
              (thread) =>
                thread.projectId === activeProject.id &&
                thread.environmentId === activeProject.environmentId &&
                !thread.archivedAt,
            )}
            currentThreadId={routeThreadId ?? null}
            onClose={() => setBrowserActionToRun(null)}
          />
        )}
        {issueProject && (
          <IssuesDialog
            key={JSON.stringify([
              issueProject.project.environmentId,
              issueProject.project.id,
              issueProject.initialIssue ? threadIssueIdentity(issueProject.initialIssue) : null,
            ])}
            projectId={issueProject.project.id}
            environmentId={issueProject.project.environmentId}
            projectName={issueProject.project.name}
            initialIssue={issueProject.initialIssue}
            threads={threads.filter(
              (thread) =>
                thread.projectId === issueProject.project.id &&
                thread.environmentId === issueProject.project.environmentId,
            )}
            onClose={() => setIssueProject(null)}
            onOpenThread={(threadId, projectId) => {
              const environmentId = issueProject.project.environmentId;
              const target = projects.find(
                (project) => project.id === projectId && project.environmentId === environmentId,
              );
              return openIssueThread(
                target ? { ...target, environmentId } : issueProject.project,
                threadId,
              );
            }}
            onStartAgent={(issue) => startIssueThread(issueProject.project, issue)}
            multipleThreadLinks={
              environmentConfig(issueProject.project.environmentId)?.environment.capabilities
                .threadIssueLinks === true
            }
            onLinkThread={async (threadId, issue) => {
              const environmentId = issueProject.project.environmentId;
              const api = await environmentApi(environmentId);
              const commandId = newCommandId();
              await api.orchestration.dispatchCommand(
                environmentConfig(environmentId)?.environment.capabilities.threadIssueLinks
                  ? { type: "thread.issue.link", commandId, threadId, issue }
                  : {
                      type: "thread.metadata.update",
                      commandId,
                      threadId,
                      linkedIssue: issue.ref,
                      expectedLinkedIssue: null,
                    },
              );
            }}
            onUnlinkThread={async (threadId, issue) => {
              const environmentId = issueProject.project.environmentId;
              const api = await environmentApi(environmentId);
              const commandId = newCommandId();
              await api.orchestration.dispatchCommand(
                environmentConfig(environmentId)?.environment.capabilities.threadIssueLinks
                  ? { type: "thread.issue.unlink", commandId, threadId, issue }
                  : {
                      type: "thread.metadata.update",
                      commandId,
                      threadId,
                      linkedIssue: null,
                      expectedLinkedIssue: issue,
                    },
              );
            }}
          />
        )}
        <LinkedThreadsHost />
        <SessionSearchPanel
          key={projectScope.profile.id}
          projectRoots={sessionSearchRoots}
          runInTerminal={
            activeProject ? (command) => runQuickAction("scratch-terminal", command) : undefined
          }
        />
        <AgentCliActivityHost />
        <KeepWorkspaceToolDialog
          tool={toolToKeep}
          onClose={() => setToolToKeep(null)}
          onKeep={(id, label) => {
            if (activeProject)
              upsertProjectSettings(activeProject.id, (current) =>
                keepWorkspaceTool(current, id, label),
              );
            setToolToKeep(null);
          }}
        />
        {!threadsHydrated || shouldHideShellChrome ? null : isInterfaceStudy ? (
          !isSettingsSurfaceActive ? (
            <InterfaceStudyTopBar
              projects={projects}
              openProjects={openProjects}
              activeProject={activeProject}
              pendingTabIds={pendingTabIds}
              activePendingTabId={activePendingTabId}
              activeToolId={activeTool?.id ?? ""}
              availableTools={availableTools}
              attachmentFor={attachmentLocation ? projectToolAttachmentFor : undefined}
              threads={threads}
              onActivateProject={(projectId) => void focusProject(projectId)}
              onCloseProject={(projectId) => {
                const wasActive = workspaceState.session.activeProjectId === projectId;
                void requestCloseProject(projectId).then((closed) => {
                  if (!closed || !wasActive) return;
                  const currentSession = useWorkspaceShellStore.getState().session;
                  const remainingProjectIds = currentSession.openProjectIds;
                  const fallbackProjectId =
                    remainingProjectIds[remainingProjectIds.length - 1] ?? null;
                  if (fallbackProjectId) {
                    void focusProject(fallbackProjectId);
                  } else {
                    const fallbackPendingId =
                      currentSession.activePendingTabId ??
                      currentSession.pendingTabIds[currentSession.pendingTabIds.length - 1] ??
                      null;
                    if (fallbackPendingId) {
                      openPendingTab(fallbackPendingId);
                    } else {
                      const pendingId = randomUUID();
                      openPendingTab(pendingId);
                    }
                    void navigate({ to: "/" });
                  }
                });
              }}
              onNewTab={() => {
                const pendingId = randomUUID();
                openPendingTab(pendingId);
                void navigate({ to: "/" });
              }}
              onActivatePendingTab={(pendingId) => {
                openPendingTab(pendingId);
                void navigate({ to: "/" });
              }}
              onClosePendingTab={(pendingId) => {
                closePendingTab(pendingId);
                const currentSession = useWorkspaceShellStore.getState().session;
                if (currentSession.activePendingTabId) {
                  void navigate({ to: "/" });
                } else if (currentSession.activeProjectId) {
                  void focusProject(currentSession.activeProjectId);
                }
              }}
              onSelectTool={(toolId) => void handleSelectTool(toolId)}
              onCloseTool={(id) => void requestCloseTool(id)}
              onKeepTool={requestKeepTool}
              onOpenSettings={openSettings}
            />
          ) : null
        ) : (
          <>
            <ProjectTabs
              environmentId={activeProject?.environmentId}
              projects={projects}
              openProjects={openProjects}
              activeProjectId={activeProject?.id ?? null}
              pendingTabIds={pendingTabIds}
              activePendingTabId={activePendingTabId}
              threads={threads}
              onActivateProject={(projectId) => void focusProject(projectId)}
              onCloseProject={(projectId) => {
                const wasActive = workspaceState.session.activeProjectId === projectId;
                void requestCloseProject(projectId).then((closed) => {
                  if (!closed || !wasActive) return;
                  const currentSession = useWorkspaceShellStore.getState().session;
                  const remainingProjectIds = currentSession.openProjectIds;
                  const fallbackProjectId =
                    remainingProjectIds[remainingProjectIds.length - 1] ?? null;
                  if (fallbackProjectId) {
                    void focusProject(fallbackProjectId);
                  } else {
                    const fallbackPendingId =
                      currentSession.activePendingTabId ??
                      currentSession.pendingTabIds[currentSession.pendingTabIds.length - 1] ??
                      null;
                    if (fallbackPendingId) {
                      openPendingTab(fallbackPendingId);
                    } else {
                      const pendingId = randomUUID();
                      openPendingTab(pendingId);
                    }
                    void navigate({ to: "/" });
                  }
                });
              }}
              onNewTab={() => {
                const pendingId = randomUUID();
                openPendingTab(pendingId);
                void navigate({ to: "/" });
              }}
              onActivatePendingTab={(pendingId) => {
                openPendingTab(pendingId);
                void navigate({ to: "/" });
              }}
              onClosePendingTab={(pendingId) => {
                closePendingTab(pendingId);
                const currentSession = useWorkspaceShellStore.getState().session;
                if (currentSession.activePendingTabId) {
                  void navigate({ to: "/" });
                } else if (currentSession.activeProjectId) {
                  void focusProject(currentSession.activeProjectId);
                }
              }}
              showSettings={
                !isSettingsSurfaceActive && Boolean(activeProject) && availableTools.length <= 1
              }
              onOpenSettings={openSettings}
              showWelcome={isWelcomeSurface}
              hasToolbar={
                !isSettingsSurfaceActive && Boolean(activeProject) && availableTools.length >= 2
              }
            />
            {!shouldHideShellChrome &&
            !isSettingsSurfaceActive &&
            activeProject &&
            availableTools.length >= 2 ? (
              <ProjectToolBar
                environmentId={activeProject?.environmentId}
                activeToolId={activeTool?.id ?? ""}
                availableTools={availableTools}
                attachmentFor={attachmentLocation ? projectToolAttachmentFor : undefined}
                threads={threads}
                activeProjectId={activeProject?.id ?? null}
                onSelectTool={(toolId) => void handleSelectTool(toolId)}
                onCloseTool={(id) => void requestCloseTool(id)}
                onKeepTool={requestKeepTool}
                onOpenSettings={openSettings}
              />
            ) : null}
          </>
        )}

        {!shouldHideShellChrome && !isSettingsNavigationPending && threadsHydrated && (
          <WorkspaceTourHost
            tools={availableTools}
            activeToolId={activeTool?.id}
            hasProject={Boolean(activeProject) && !isActivePendingTab}
            settingsSection={
              isSettingsRoute
                ? (new URLSearchParams(location.searchStr).get("section") ?? "")
                : null
            }
            settingsTool={readTourProjectTool(location.searchStr)}
            onChooseProject={openProjectSources}
            onOpenSettings={(section, tourTool) => {
              void navigate({
                to: "/settings",
                search: { section, ...(tourTool ? { tourTool } : {}) },
              });
            }}
            onReturnToProject={() => void navigate({ to: "/" })}
            onSelectTool={(toolId) => {
              closeSettingsLayer();
              if (isSettingsRoute) void navigate({ to: "/" });
              void handleSelectTool(toolId);
            }}
            canLeaveSettings={() => {
              if (
                !isSettingsRoute ||
                !Object.values(appAtomRegistry.get(settingsDraftRegistryAtom)).some(
                  (draft) => draft.isDirty,
                )
              )
                return true;
              toastManager.add({
                type: "warning",
                title: "Save or cancel your changes before continuing the tour",
              });
              return false;
            }}
          />
        )}

        <div
          className={cn(
            "workspace-content-host relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            isInterfaceStudy &&
              !isSettingsSurfaceActive &&
              "study-workspace-card rounded-xl bg-card relative z-1",
          )}
        >
          <ToolErrorBoundary
            resetKey={`${activeProject?.environmentId ?? "none"}:${activeProject?.id ?? "none"}:${activeTool?.id ?? "none"}`}
          >
            {/* While Settings covers it, the workspace stays fully alive — effects, subscriptions
                and sizes untouched — and only stops painting. Leaving Settings is then just
                uncovering it: no effects re-attach, so there is no burst of work (and no jitter)
                on Back. Hiding it with <Activity> detached every effect and re-ran them all on
                the way back. */}
            <div
              className="flex min-h-0 min-w-0 flex-1 flex-col"
              style={settingsLayerOpen ? { visibility: "hidden" } : undefined}
              inert={settingsLayerOpen}
              aria-hidden={settingsLayerOpen || undefined}
            >
              {renderedContent}
            </div>
          </ToolErrorBoundary>
          {settingsLayerMounted && !isSettingsRoute ? (
            <div
              data-slot="settings-layer"
              data-open={settingsLayerOpen ? "" : undefined}
              className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background"
              style={settingsLayerOpen ? undefined : { display: "none" }}
            >
              <Activity mode={settingsLayerOpen ? "visible" : "hidden"}>
                <Suspense
                  fallback={<SettingsLoadingState label="Opening Settings" className="flex-1" />}
                >
                  <LazySettingsScreen layer />
                </Suspense>
              </Activity>
            </div>
          ) : null}
        </div>

        {!shouldHideShellChrome &&
        activeTool?.kind === "git" &&
        activeProject &&
        gitTerminalThreadId &&
        gitTerminalState?.terminalOpen ? (
          <ThreadTerminalDrawer
            key={gitTerminalThreadId}
            threadId={gitTerminalThreadId}
            cwd={activeProject.cwd}
            runtimeEnv={projectScriptRuntimeEnv({
              project: { cwd: activeProject.cwd },
              worktreePath: null,
            })}
            height={gitTerminalState.terminalHeight}
            terminalIds={gitTerminalState.terminalIds}
            activeTerminalId={gitTerminalState.activeTerminalId}
            terminalGroups={gitTerminalState.terminalGroups}
            activeTerminalGroupId={gitTerminalState.activeTerminalGroupId}
            focusRequestId={shellTerminalFocusRequestId}
            terminalLabels={gitTerminalState.terminalLabels}
            onSplitTerminal={splitGitTerminal}
            onNewTerminal={createNewGitTerminal}
            onActiveTerminalChange={activateGitTerminal}
            onCloseTerminal={closeGitTerminal}
            onHeightChange={setGitTerminalHeight}
            onAddTerminalContext={() => {}}
          />
        ) : null}
      </div>
    </QuickActionsHost>
  );
}
