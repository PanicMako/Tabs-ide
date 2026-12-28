import { NativeWindowUnavailableError, requestNativeWindowAttach } from "~/lib/nativeWindowHandoff";
import { openSurfaceAttachment, SURFACE_ATTACHMENT_TYPE } from "~/lib/threadSurfaceAttachment";
import { toastManager } from "../ui/toast";
import type { AgentFeedbackCard as AgentFeedbackCardData } from "@tabs/contracts";
import "./conversation-cards.css";
import { AgentFeedbackCard } from "./AgentFeedbackCard";
import { UserMessageImages } from "./UserMessageImages";
import { AssistantMessageBorder } from "./AssistantMessageBorder";
import { resolveProviderIcon } from "../providerIcons";
import { ModelSwitchDivider, timelineProviderDetails } from "./ModelSwitchDivider";
import { TerminalAgentInputButton } from "./TerminalAgentInputButton";
import { DeviceComparisonDraftLink } from "../device/DeviceComparisonDraftLink";
import { UserMessageLayout, UserPromptText } from "./UserMessageLayout";
import {
  BrowserWorkflowStage,
  ProjectId,
  type EnvironmentId,
  type MessageId,
  type ServerProvider,
  type ServerProviderSkill,
  type TurnId,
  type AssistantCitation,
  type BrowserQuickActionRequestRef,
  type BrowserQuickActionFileResultRef,
  type BrowserWorkflowResultRef,
  type DeviceAccessRequestRef,
  type DeviceComparisonResultRef,
  type DeviceComparisonViewRef,
  type DockPresetProposalResult,
  type FigmaCanvasResultRef,
  type TerminalAgentInputRef,
  type ThreadId,
} from "@tabs/contracts";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { deriveTimelineEntries, formatElapsed } from "../../session-logic";
import { isScrollContainerNearBottom } from "../../chat-scroll";
import {
  checkpointFileRelativePath,
  groupCheckpointFiles,
} from "../../lib/checkpointRepositoryGroups";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { CHAT_TIMELINE_ANCHOR_OFFSET } from "./timelineScrollAnchoring";
import { TaskProgressCard } from "./TaskProgressCard";
import { WorkLogGroup } from "./WorkLogGroup";
import { HtmlRenderPreview } from "./HtmlRenderPreview";
import type { HtmlRenderReference } from "@tabs/shared/htmlRender";
import type { CodexArtifactTemplate } from "@tabs/client-runtime/codex-artifact-templates";
import { type ChatMessage, type TurnDiffSummary } from "../../types";
import { summarizeTurnDiffStats } from "../../lib/turnDiffTree";
import ChatMarkdown from "../ChatMarkdown";
import { FileDiff } from "@pierre/diffs/react";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { getRenderablePatch, resolveDiffThemeName, resolveFileDiffPath } from "~/lib/diffRendering";
import {
  buildReviewCommentRenderablePatch,
  formatReviewCommentFence,
  parseReviewCommentMessageSegments,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { formatWorkspaceRelativePath } from "~/filePathDisplay";
import {
  BotIcon,
  CheckIcon,
  CircleAlertIcon,
  EyeIcon,
  FileTextIcon,
  GitForkIcon,
  GlobeIcon,
  HammerIcon,
  LinkIcon,
  NetworkIcon,
  type LucideIcon,
  SquarePenIcon,
  TerminalIcon,
  Undo2Icon,
  WrenchIcon,
  ZapIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type ExpandedImagePreview } from "./ExpandedImagePreview";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { ChangedFilesTree } from "./ChangedFilesTree";
import { DiffStatLabel, hasNonZeroStat } from "./DiffStatLabel";
import { MessageCopyButton } from "./MessageCopyButton";
import { copyPromptLink, sentPromptLink } from "../promptLinks/copyPromptLink";
import { useT } from "~/i18n/I18nProvider";
import { UserReadReceipt, seenUserMessageIds } from "./UserReadReceipt";
import {
  browserWorkflowResultSupersedes,
  browserWorkflowStatusLine,
  computeMessageDurationStart,
  normalizeCompactToolLabel,
} from "./MessagesTimeline.logic";
import { TerminalContextInlineChip } from "./TerminalContextInlineChip";
import { renderInlineSkillText } from "./SkillInlineText";
import { useTimelineRowEntrance } from "./useTimelineRowEntrance";
import {
  deriveDisplayedUserMessageState,
  type ParsedTerminalContextEntry,
} from "~/lib/terminalContext";
import { cn } from "~/lib/utils";
import { type HtmlPreviewWidth, type TimestampFormat } from "@tabs/contracts/settings";
import { formatChatTimestampTooltip, formatTimestamp } from "../../timestampFormat";
import {
  buildInlineTerminalContextText,
  formatInlineTerminalContextLabel,
  textContainsInlineTerminalContextLabels,
} from "./userMessageTerminalContexts";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { parseScopedThreadKey } from "@tabs/client-runtime/environment";
import {
  AssistantCitationSource,
  createDomCitationListHandle,
  type AssistantCitationListHandle,
  type AssistantCitationRequest,
} from "./AssistantCitationSource";
import { useAssistantCitationTarget } from "./useAssistantCitationTarget";
import { BrowserWorkflowPendingRelease } from "./BrowserWorkflowPendingRelease";
import { readAloudController, toastReadAloudError } from "./readAloud";
import { ReadAloudButton, useReadAloudCleanup } from "./ReadAloudControls";
import {
  AssistantSelectionToolbar,
  type AssistantSelectionReadAloud,
} from "./AssistantSelectionToolbar";
import {
  DockPresetProposalCard,
  type DockPresetProjectScope,
} from "../dock/DockPresetProposalCard";
import { useStreamingAssistantText, type StreamingAssistantText } from "./streamingAssistantText";
import { MIN_VIRTUAL_TIMELINE_SIZE, useVirtualTimelineWindow } from "./useVirtualTimelineWindow";
import { TimelineMinimap, type TimelineMinimapHandle } from "./TimelineMinimap";
import {
  deriveTimelineMinimapItems,
  type MinimapTimelineRow,
  type TimelineMinimapItem,
} from "./timelineMinimapItems";
import {
  isTimelineMinimapTurnVisible,
  observeResize,
  resolveTimelineMinimapCurrentIndex,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHitStrip,
  TIMELINE_MINIMAP_MIN_ITEMS,
  TIMELINE_MINIMAP_TARGET_OFFSET,
} from "./timelineMinimapLogic";
import {
  locateVirtualTimelineHistoryMatch,
  registerVirtualTimelineFind,
  searchVirtualTimelineRows,
  type VirtualTimelineFindHandle,
} from "./timelineVirtualFind";

function browserWorkflowResultKey(result: BrowserWorkflowResultRef): string {
  return JSON.stringify([
    result.workflowId,
    result.stage,
    result.pendingAction,
    result.pendingAttemptId,
    result.submitRequiresUser,
    result.evidence,
    result.resolution?.kind,
    result.resolution?.attemptId,
    result.partnerCenter?.storeStatus,
    result.partnerCenter?.observedAt,
  ]);
}

/** Stable button label; the current state goes in the secondary line. */
function browserWorkflowButtonLabel(result: BrowserWorkflowResultRef): string {
  if (result.pendingAction === "upload") return "Check upload status";
  if (result.pendingAction === "submit" || result.submitRequiresUser)
    return "Check submission status";
  if (result.stage === "ready_to_upload" || result.stage === "uploaded") return "Open draft";
  return "Open submission";
}

interface MessagesTimelineProps {
  hasMessages: boolean;
  showEmptyPrompt?: boolean;
  isWorking: boolean;
  activeTurnInProgress: boolean;
  activeTurnStartedAt: string | null;
  scrollContainer: HTMLDivElement | null;
  timelineEntries: Readonly<ReturnType<typeof deriveTimelineEntries>>;
  findActive?: boolean;
  completionDividerBeforeEntryId: string | null;
  completionSummary: string | null;
  turnDiffSummaryByAssistantMessageId: Map<MessageId, TurnDiffSummary>;
  nowIso?: string;
  expandedWorkGroups: Record<string, boolean>;
  onToggleWorkGroup: (groupId: string) => void;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onOpenDeviceComparison?: ((result: DeviceComparisonViewRef) => void) | undefined;
  onOpenDeviceComparisonRequest?: ((request: DeviceAccessRequestRef) => void) | undefined;
  onOpenBrowserQuickActionRequest?: ((request: BrowserQuickActionRequestRef) => void) | undefined;
  onOpenBrowserQuickActionFile?: ((result: BrowserQuickActionFileResultRef) => void) | undefined;
  observedBrowserWorkflowResults?: ReadonlyMap<string, BrowserWorkflowResultRef> | undefined;
  onOpenBrowserWorkflow?: ((result: BrowserWorkflowResultRef) => void) | undefined;
  onOpenFigmaCanvasResult?: ((result: FigmaCanvasResultRef) => void) | undefined;
  terminalInputEnvironmentId?: EnvironmentId | undefined;
  onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  revertTurnCountByUserMessageId: Map<MessageId, number>;
  onRevertUserMessage: (messageId: MessageId) => void;
  onForkFromResponse?:
    | ((source: NonNullable<ChatMessage["forkSource"]>, messageId: MessageId) => Promise<void>)
    | undefined;
  forkingResponseId?: MessageId | undefined;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  markdownCwd: string | undefined;
  skills?: readonly ServerProviderSkill[] | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  environmentId?: EnvironmentId | undefined;
  htmlPreviewWidth?: HtmlPreviewWidth;
  latestTaskDescription: string | null;
  providers?: readonly ServerProvider[];
  /** Legacy fallback for messages without a producing run. */
  providerInstanceId?: string;
  providerDriverKind?: string | undefined;
  citationRequest?: AssistantCitationRequest | null;
  onCiteAssistantText?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  threadId?: ThreadId;
  projectId?: string | undefined;
  dockPresetProject?: DockPresetProjectScope | undefined;
  routeThreadKey?: string | undefined;
  streamingAssistantText?: StreamingAssistantText | undefined;
  onTimelineResize?: (() => void) | undefined;
  onManualNavigation?: (() => void) | undefined;
  turnNavigationRef?: Ref<TimelineTurnNavigation> | undefined;
}

export interface TimelineTurnNavigation {
  /** Jumps like the minimap arrows; false when there is no turn that way. */
  step(direction: "previous" | "next"): boolean;
}

export const MessagesTimeline = memo(function MessagesTimeline({
  hasMessages,
  showEmptyPrompt = true,
  isWorking,
  activeTurnInProgress: _activeTurnInProgress,
  activeTurnStartedAt,
  scrollContainer,
  timelineEntries,
  findActive = false,
  completionDividerBeforeEntryId,
  completionSummary,
  turnDiffSummaryByAssistantMessageId,
  nowIso,
  expandedWorkGroups,
  onToggleWorkGroup,
  onOpenTurnDiff,
  onOpenDeviceComparison,
  onOpenDeviceComparisonRequest,
  onOpenBrowserQuickActionRequest,
  onOpenBrowserQuickActionFile,
  observedBrowserWorkflowResults,
  onOpenBrowserWorkflow,
  onOpenFigmaCanvasResult,
  terminalInputEnvironmentId,
  onUseArtifactTemplate,
  revertTurnCountByUserMessageId,
  onRevertUserMessage,
  onForkFromResponse,
  forkingResponseId,
  isRevertingCheckpoint,
  onImageExpand,
  markdownCwd,
  skills,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  environmentId,
  htmlPreviewWidth = "chat",
  latestTaskDescription,
  providers = [],
  providerInstanceId,
  providerDriverKind,
  citationRequest,
  onCiteAssistantText,
  threadId,
  projectId,
  dockPresetProject,
  routeThreadKey,
  streamingAssistantText,
  onTimelineResize,
  onManualNavigation,
  turnNavigationRef,
}: MessagesTimelineProps) {
  const t = useT();
  const citationThreadRef = useMemo(() => {
    if (routeThreadKey) return parseScopedThreadKey(routeThreadKey);
    if (environmentId && threadId) return { environmentId, threadId };
    return null;
  }, [routeThreadKey, environmentId, threadId]);

  const rows = useMemo<TimelineRow[]>(() => {
    const nextRows: TimelineRow[] = [];
    const seenDeviceResults = new Set<string>();
    const seenEvidenceDrafts = new Set<string>();
    const seenDeviceRequests = new Set<string>();
    const seenBrowserResults = new Set<string>();
    const seenQuickActionFiles = new Set<string>();
    const seenFigmaResults = new Set<string>();
    const seenTerminalRequests = new Set<string>();
    const verifiedBrowserStages = new Map<string, number>();
    const latestPendingUploadIndex = new Map<string, number>();
    const latestPendingSubmitIndex = new Map<string, number>();
    const browserStages = BrowserWorkflowStage.literals;
    for (const [index, entry] of timelineEntries.entries()) {
      if (entry.kind !== "work" || !entry.entry.browserWorkflowResult) continue;
      const { workflowId, stage, pendingAction } = entry.entry.browserWorkflowResult;
      const rank = browserStages.indexOf(stage);
      if (rank > (verifiedBrowserStages.get(workflowId) ?? -1))
        verifiedBrowserStages.set(workflowId, rank);
      if (stage === "ready_to_upload" && pendingAction === "upload")
        latestPendingUploadIndex.set(workflowId, index);
      if (stage === "uploaded" && pendingAction === "submit")
        latestPendingSubmitIndex.set(workflowId, index);
    }
    const durationStartByMessageId = computeMessageDurationStart(
      timelineEntries.flatMap((entry) => (entry.kind === "message" ? [entry.message] : [])),
    );

    for (let index = 0; index < timelineEntries.length; index += 1) {
      const timelineEntry = timelineEntries[index];
      if (!timelineEntry) {
        continue;
      }

      if (timelineEntry.kind === "work") {
        if (
          dockPresetProject &&
          timelineEntry.entry.dockPresetProposal?.projectId === dockPresetProject.id
        ) {
          nextRows.push({
            kind: "dock-preset-proposal",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            proposal: timelineEntry.entry.dockPresetProposal,
          });
          continue;
        }
        if (timelineEntry.entry.agentFeedback) {
          nextRows.push({
            kind: "agent-feedback",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            feedback: timelineEntry.entry.agentFeedback,
          });
          continue;
        }
        if (environmentId && timelineEntry.entry.htmlRender) {
          nextRows.push({
            kind: "html-render",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            reference: timelineEntry.entry.htmlRender,
          });
          continue;
        }
        const groupedEntries = [timelineEntry.entry];
        let cursor = index + 1;
        while (cursor < timelineEntries.length) {
          const nextEntry = timelineEntries[cursor];
          if (
            !nextEntry ||
            nextEntry.kind !== "work" ||
            nextEntry.entry.agentFeedback ||
            (dockPresetProject &&
              nextEntry.entry.dockPresetProposal?.projectId === dockPresetProject.id) ||
            (environmentId && nextEntry.entry.htmlRender)
          )
            break;
          groupedEntries.push(nextEntry.entry);
          cursor += 1;
        }
        const deviceResults = groupedEntries.flatMap((entry) => {
          const views: (DeviceComparisonViewRef | undefined)[] = [
            entry.deviceDifference,
            entry.deviceCompletion,
          ];
          return views.flatMap((result) => {
            if (!result) return [];
            const key = `${result.runId}:${result.step ?? "completed"}`;
            if (seenDeviceResults.has(key)) return [];
            seenDeviceResults.add(key);
            return [result];
          });
        });
        const unverifiedScreenshots = groupedEntries.filter(
          (entry) => entry.unverifiedScreenshotDraft && !entry.verifiedEvidenceDraft,
        ).length;
        const evidenceDrafts = groupedEntries.flatMap(({ verifiedEvidenceDraft: result }) => {
          // Only an image receipt counts as verified; absent means the original image kind.
          if (!result || ((result as { receiptKind?: string }).receiptKind ?? "image") !== "image")
            return [];
          const key = `${result.runId}:${result.step}`;
          if (seenEvidenceDrafts.has(key)) return [];
          seenEvidenceDrafts.add(key);
          return [result];
        });
        const deviceRequests = groupedEntries.flatMap(({ deviceComparisonRequest }) => {
          if (!deviceComparisonRequest) return [];
          const id =
            "runId" in deviceComparisonRequest
              ? deviceComparisonRequest.runId
              : deviceComparisonRequest.approvalId;
          if (seenDeviceRequests.has(id)) return [];
          seenDeviceRequests.add(id);
          return [deviceComparisonRequest];
        });
        const browserResults = groupedEntries.flatMap(({ browserWorkflowResult }, offset) => {
          if (!browserWorkflowResult) return [];
          const { workflowId, stage, pendingAction, submitRequiresUser, partnerCenter } =
            browserWorkflowResult;
          const rank = browserStages.indexOf(stage);
          const pending = pendingAction || submitRequiresUser;
          // A later tool receipt already supersedes this pending check.
          if (pending && (verifiedBrowserStages.get(workflowId) ?? -1) > rank) return [];
          const latestPendingIndex =
            pendingAction === "upload"
              ? latestPendingUploadIndex.get(workflowId)
              : latestPendingSubmitIndex.get(workflowId);
          if (pendingAction && (latestPendingIndex ?? -1) > index + offset) return [];
          if (
            submitRequiresUser &&
            stage === "uploaded" &&
            (latestPendingSubmitIndex.get(workflowId) ?? -1) > index + offset
          )
            return [];
          if (
            !pending &&
            !partnerCenter &&
            stage === "ready_to_upload" &&
            (latestPendingUploadIndex.get(workflowId) ?? -1) > index + offset
          )
            return [];
          const observed = observedBrowserWorkflowResults?.get(workflowId);
          const result =
            observed &&
            (pending ||
              observed.resolution ||
              (observed.stage === stage && observed.pendingAction)) &&
            browserWorkflowResultSupersedes(observed, browserWorkflowResult)
              ? observed
              : browserWorkflowResult;
          const key = browserWorkflowResultKey(result);
          if (seenBrowserResults.has(key)) return [];
          seenBrowserResults.add(key);
          return [result];
        });
        const quickActionRequests = new Map<string, BrowserQuickActionRequestRef>();
        for (const { browserQuickActionRequest } of groupedEntries) {
          if (browserQuickActionRequest)
            quickActionRequests.set(
              browserQuickActionRequest.pause?.pauseId ?? browserQuickActionRequest.actionId,
              browserQuickActionRequest,
            );
        }
        const quickActionFiles = groupedEntries.flatMap(
          ({ browserQuickActionFileResult: result }) => {
            if (!result || seenQuickActionFiles.has(result.resultId)) return [];
            seenQuickActionFiles.add(result.resultId);
            return [result];
          },
        );
        const figmaResults = groupedEntries.flatMap(({ figmaCanvasResult }) => {
          if (!figmaCanvasResult || seenFigmaResults.has(figmaCanvasResult.operationId)) return [];
          seenFigmaResults.add(figmaCanvasResult.operationId);
          return [figmaCanvasResult];
        });
        const terminalRequests = groupedEntries.flatMap(({ terminalAgentInput }) => {
          if (!terminalAgentInput || seenTerminalRequests.has(terminalAgentInput.requestId))
            return [];
          seenTerminalRequests.add(terminalAgentInput.requestId);
          return [terminalAgentInput];
        });
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          groupedEntries,
          deviceResults,
          evidenceDrafts,
          unverifiedScreenshots,
          deviceRequests,
          browserResults,
          quickActionRequests: [...quickActionRequests.values()],
          quickActionFiles,
          figmaResults,
          terminalRequests,
        });
        index = cursor - 1;
        continue;
      }

      if (timelineEntry.kind === "proposed-plan") {
        nextRows.push({
          kind: "proposed-plan",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          proposedPlan: timelineEntry.proposedPlan,
        });
        continue;
      }

      if (timelineEntry.kind === "tasks") {
        nextRows.push({
          kind: "tasks",
          id: timelineEntry.id,
          createdAt: timelineEntry.createdAt,
          tasks: timelineEntry.tasks,
        });
        continue;
      }

      nextRows.push({
        kind: "message",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        message: timelineEntry.message,
        durationStart:
          durationStartByMessageId.get(timelineEntry.message.id) ?? timelineEntry.message.createdAt,
        showCompletionDivider:
          timelineEntry.message.role === "assistant" &&
          completionDividerBeforeEntryId === timelineEntry.id,
      });
    }

    // Plan/task updates happen before the final assistant response, but their
    // card belongs to the completed turn. Move each card to the end of its
    // user-message segment so every provider renders tasks after the response
    // and immediately before the next user message.
    const positionedRows = placeTaskRowsAtTurnEnds(nextRows);

    if (isWorking) {
      positionedRows.push({
        kind: "working",
        id: "working-indicator-row",
        createdAt: activeTurnStartedAt,
      });
    }

    return positionedRows;
  }, [
    timelineEntries,
    completionDividerBeforeEntryId,
    isWorking,
    activeTurnStartedAt,
    observedBrowserWorkflowResults,
    environmentId,
    dockPresetProject,
  ]);

  const seenPromptIds = useMemo(() => seenUserMessageIds(rows), [rows]);
  const timelineRootRef = useRef<HTMLDivElement>(null);
  const manualNavigationSuppressResizeRef = useRef(false);
  const manualNavigationTimerRef = useRef<number | null>(null);
  const citationPositioningRef = useRef(false);
  const handleManualNavigation = useCallback(() => {
    onManualNavigation?.();
    manualNavigationSuppressResizeRef.current = true;
    if (manualNavigationTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(manualNavigationTimerRef.current);
    }
    if (typeof window !== "undefined") {
      manualNavigationTimerRef.current = window.setTimeout(() => {
        manualNavigationTimerRef.current = null;
        manualNavigationSuppressResizeRef.current = false;
      }, 250);
    }
  }, [onManualNavigation]);
  useEffect(
    () => () => {
      if (manualNavigationTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(manualNavigationTimerRef.current);
      }
    },
    [],
  );
  useEffect(() => {
    const root = timelineRootRef.current;
    if (!root || !onTimelineResize || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (manualNavigationSuppressResizeRef.current || citationPositioningRef.current) return;
      onTimelineResize();
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [hasMessages, isWorking, onTimelineResize]);

  const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const [pinnedFindRowId, setPinnedFindRowId] = useState<string | null>(null);
  useEffect(() => {
    if (!findActive) setPinnedFindRowId(null);
  }, [findActive]);
  const pinnedCitationRowId = useMemo(() => {
    if (!citationRequest) return null;
    const row = rows.find(
      (candidate) =>
        candidate.kind === "message" && candidate.message.id === citationRequest.citation.messageId,
    );
    return row?.id ?? null;
  }, [citationRequest, rows]);
  const pinnedRowIds = useMemo(() => {
    const ids: string[] = [];
    if (pinnedFindRowId) ids.push(pinnedFindRowId);
    if (pinnedCitationRowId && !ids.includes(pinnedCitationRowId)) ids.push(pinnedCitationRowId);
    return ids;
  }, [pinnedCitationRowId, pinnedFindRowId]);

  // Keep virtualization active during Find and Citation navigation.
  const virtual = Boolean(scrollContainer) && rows.length >= MIN_VIRTUAL_TIMELINE_SIZE;
  const estimateSize = useCallback(
    (index: number) => {
      const row = rows[index];
      if (row?.kind !== "message") return 116;
      return Math.max(78, Math.min(780, 58 + Math.ceil(row.message.text.length / 85) * 23));
    },
    [rows],
  );

  const minimapItems = useMemo(
    () =>
      deriveTimelineMinimapItems(
        rows.map(
          (row): MinimapTimelineRow =>
            row.kind === "message"
              ? row
              : { kind: "message", id: row.id, message: { role: "system" } },
        ),
      ),
    [rows],
  );
  const minimapRowIndices = useMemo(
    () => minimapItems.map((item) => item.rowIndex),
    [minimapItems],
  );
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const visibleMinimapStrips = useRef(new Set<HTMLSpanElement>());
  const minimapRef = useRef<TimelineMinimapHandle>(null);
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  const [minimapHitStrip, setMinimapHitStrip] = useState({ left: 0, width: 0 });
  const minimapRefreshFrameRef = useRef<number | null>(null);
  const refreshMinimapRef = useRef<() => void>(() => {});
  const scheduleMinimapRefresh = useCallback(() => {
    if (typeof requestAnimationFrame === "undefined") return;
    if (minimapRefreshFrameRef.current !== null) return;
    minimapRefreshFrameRef.current = requestAnimationFrame(() => {
      minimapRefreshFrameRef.current = null;
      refreshMinimapRef.current();
    });
  }, []);

  const virtualWindow = useVirtualTimelineWindow({
    enabled: virtual,
    restore: !findActive && !citationRequest,
    root: timelineRootRef,
    viewport: scrollContainer,
    rowIds,
    pinnedRowIds,
    threadKey: routeThreadKey,
    estimateSize,
    onVirtualLayout: scheduleMinimapRefresh,
  });
  const list = virtualWindow.list;
  useTimelineRowEntrance(timelineRootRef, rowIds);

  const domCitationListHandle = useMemo<AssistantCitationListHandle | null>(
    () => (scrollContainer && !virtual ? createDomCitationListHandle(scrollContainer) : null),
    [scrollContainer, virtual],
  );
  const citationListHandleRef = useRef<AssistantCitationListHandle | null>(null);
  citationListHandleRef.current = virtual
    ? virtualWindow.citationListHandleRef.current
    : domCitationListHandle;

  const {
    target: citationTarget,
    positioning: citationPositioning,
    onListLoad: onCitationListLoad,
  } = useAssistantCitationTarget({
    request: citationRequest ?? null,
    entries: timelineEntries as any,
    rows: rows as any,
    listRef: citationListHandleRef,
    viewport: scrollContainer,
    historyLoading: false,
    onExpandTurn: () => {},
    onManualNavigation: handleManualNavigation,
  });
  citationPositioningRef.current = citationPositioning;

  const preScrolledCitationKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!virtual || !citationTarget || !pinnedCitationRowId) return;
    if (preScrolledCitationKeyRef.current === citationTarget.key) return;
    const mounted = timelineRootRef.current?.querySelector<HTMLElement>(
      `[data-timeline-row-id="${CSS.escape(pinnedCitationRowId)}"]`,
    );
    if (mounted) {
      preScrolledCitationKeyRef.current = citationTarget.key;
      return;
    }
    const index = rowIds.indexOf(pinnedCitationRowId);
    if (index >= 0) {
      preScrolledCitationKeyRef.current = citationTarget.key;
      virtualWindow.scrollToRowIndex(index, { align: "center", animated: false });
    }
  }, [citationTarget, pinnedCitationRowId, rowIds, virtual, virtualWindow]);

  useLayoutEffect(() => {
    if (scrollContainer) {
      onCitationListLoad();
    }
  }, [onCitationListLoad, scrollContainer, virtual]);

  useImperativeHandle(
    turnNavigationRef,
    () => ({
      step: (direction) => minimapRef.current?.step(direction) ?? false,
    }),
    [],
  );

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const speechScope = routeThreadKey ?? JSON.stringify([environmentId, threadId]);
  useReadAloudCleanup(speechScope);
  const speechActions = useMemo<AssistantSelectionReadAloud | undefined>(() => {
    if (!readAloudController.isSupported()) return;
    // Resolve text on selection only. Streaming updates should not rebuild a second message index.
    const textFor = (id: MessageId) => {
      const row = rowsRef.current.find((row) => row.kind === "message" && row.message.id === id);
      return row?.kind === "message" && row.message.role === "assistant" && !row.message.streaming
        ? row.message.text
        : "";
    };
    return {
      canRead: (id) => Boolean(textFor(id).trim()),
      readSelection(id, selection) {
        readAloudController.readSelection(id, selection.text, { scopeKey: speechScope });
        toastReadAloudError(id, t("Could not read aloud"));
      },
      readFromSelection(id, selection) {
        const text = textFor(id);
        if (!text) return;
        readAloudController.readFromSelection(id, text, selection, { scopeKey: speechScope });
        toastReadAloudError(id, t("Could not read aloud"));
      },
    };
  }, [speechScope, t]);
  const rowIdsRef = useRef(rowIds);
  rowIdsRef.current = rowIds;
  const virtualRef = useRef(virtual);
  virtualRef.current = virtual;
  const skillsRef = useRef(skills);
  skillsRef.current = skills;
  const workspaceRootRef = useRef(workspaceRoot);
  workspaceRootRef.current = workspaceRoot;
  const scrollToRowIndexRef = useRef(virtualWindow.scrollToRowIndex);
  scrollToRowIndexRef.current = virtualWindow.scrollToRowIndex;

  const refreshMinimap = useCallback(() => {
    if (!scrollContainer || minimapItems.length < TIMELINE_MINIMAP_MIN_ITEMS) {
      return;
    }
    const clientHeight = scrollContainer.clientHeight;
    if (clientHeight <= 0) return;

    const currentInset = TIMELINE_MINIMAP_TARGET_OFFSET + 1;
    let visibleStart: number | null = null;
    let visibleEnd: number | null = null;
    let currentStart: number | null = null;
    let currentEnd: number | null = null;

    if (virtual) {
      const cache = list.measurementsCache;
      const top = scrollContainer.scrollTop;
      const bottom = top + clientHeight;
      const currentTop = top + currentInset;
      for (let index = 0; index < cache.length; index += 1) {
        const item = cache[index];
        if (!item) continue;
        if (item.start >= bottom) break;
        if (item.end > top) {
          visibleStart ??= item.index;
          visibleEnd = item.index;
        }
        if (item.end > currentTop) {
          currentStart ??= item.index;
          currentEnd = item.index;
        }
      }
    } else if (timelineRootRef.current) {
      const viewportRect = scrollContainer.getBoundingClientRect();
      const currentTopEdge = viewportRect.top + currentInset;
      const rowElements =
        timelineRootRef.current.querySelectorAll<HTMLElement>("[data-timeline-row-id]");
      const indexById = new Map(rowIds.map((id, index) => [id, index]));
      for (const element of rowElements) {
        const id = element.dataset.timelineRowId;
        const index = id === undefined ? undefined : indexById.get(id);
        if (index === undefined) continue;
        const rect = element.getBoundingClientRect();
        if (rect.top >= viewportRect.bottom) continue;
        if (rect.bottom > viewportRect.top) {
          visibleStart ??= index;
          visibleEnd = index;
        }
        if (rect.bottom > currentTopEdge) {
          currentStart ??= index;
          currentEnd = index;
        }
      }
    }

    const stripsInView = new Set<HTMLSpanElement>();
    for (const [index, item] of minimapItems.entries()) {
      const inView = isTimelineMinimapTurnVisible(
        item.rowIndex,
        minimapItems[index + 1]?.rowIndex,
        visibleStart,
        visibleEnd,
      );
      if (!inView) continue;
      const strip = minimapStripMap.get(item.id);
      if (strip) stripsInView.add(strip);
    }
    for (const strip of visibleMinimapStrips.current) {
      if (!stripsInView.has(strip)) strip.dataset.inView = "false";
    }
    for (const strip of stripsInView) {
      if (strip.dataset.inView !== "true") strip.dataset.inView = "true";
    }
    visibleMinimapStrips.current = stripsInView;

    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      visibleStart: currentStart,
      visibleEnd: currentEnd,
      rowIndices: minimapRowIndices,
    });
    minimapRef.current?.setCurrentIndex(nextCurrentIndex);
    minimapRef.current?.setAtEnd(
      scrollContainer.scrollHeight - scrollContainer.scrollTop - clientHeight <= 1,
    );
  }, [list, minimapItems, minimapRowIndices, minimapStripMap, rowIds, scrollContainer, virtual]);
  refreshMinimapRef.current = refreshMinimap;

  const measureTimelineGutter = useCallback((viewportElement: HTMLElement) => {
    const lane =
      viewportElement.querySelector<HTMLElement>("[data-timeline-column='true']") ??
      viewportElement.querySelector<HTMLElement>("[data-timeline-root]");
    const sideGutter = lane
      ? lane.getBoundingClientRect().left - viewportElement.getBoundingClientRect().left
      : 0;
    const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(sideGutter);
    setMinimapHasPersistentGutter((current) =>
      current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
    );
    const nextHitStrip = resolveTimelineMinimapHitStrip(sideGutter);
    setMinimapHitStrip((current) =>
      current.left === nextHitStrip.left && current.width === nextHitStrip.width
        ? current
        : nextHitStrip,
    );
  }, []);

  useEffect(() => {
    if (!scrollContainer) return;
    const handleScroll = () => scheduleMinimapRefresh();
    scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
    const targets: Element[] = [scrollContainer];
    if (timelineRootRef.current) targets.push(timelineRootRef.current);
    const stopResize = observeResize(targets, () => {
      measureTimelineGutter(scrollContainer);
      scheduleMinimapRefresh();
    });
    measureTimelineGutter(scrollContainer);
    scheduleMinimapRefresh();
    return () => {
      scrollContainer.removeEventListener("scroll", handleScroll);
      stopResize();
      if (minimapRefreshFrameRef.current !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(minimapRefreshFrameRef.current);
        minimapRefreshFrameRef.current = null;
      }
    };
  }, [measureTimelineGutter, scheduleMinimapRefresh, scrollContainer]);

  useLayoutEffect(() => {
    if (!scrollContainer) return;
    measureTimelineGutter(scrollContainer);
    scheduleMinimapRefresh();
  }, [measureTimelineGutter, rows, scheduleMinimapRefresh, scrollContainer]);

  const [paintContainer, setPaintContainer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const parent = scrollContainer?.parentElement ?? null;
    if (!parent || typeof getComputedStyle !== "function") {
      setPaintContainer(null);
      return;
    }
    setPaintContainer(getComputedStyle(parent).position !== "static" ? parent : null);
  }, [scrollContainer]);

  const handleSelectMinimapItem = useCallback(
    (item: TimelineMinimapItem) => {
      if (!scrollContainer) return;
      handleManualNavigation();
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (virtual) {
        virtualWindow.scrollToRowIndex(item.rowIndex, {
          align: "start",
          offsetPx: TIMELINE_MINIMAP_TARGET_OFFSET,
          animated: !prefersReducedMotion,
        });
        return;
      }
      const targetRow = timelineRootRef.current?.querySelector<HTMLElement>(
        `[data-timeline-row-id="${CSS.escape(item.id)}"]`,
      );
      if (!targetRow) return;
      const rowRect = targetRow.getBoundingClientRect();
      const viewportRect = scrollContainer.getBoundingClientRect();
      const targetTop = Math.max(
        0,
        Math.min(
          Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight),
          scrollContainer.scrollTop +
            rowRect.top -
            viewportRect.top -
            TIMELINE_MINIMAP_TARGET_OFFSET,
        ),
      );
      scrollContainer.scrollTo({
        top: targetTop,
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
    },
    [handleManualNavigation, scrollContainer, virtual, virtualWindow],
  );

  const findSubscribersRef = useRef(new Set<() => void>());
  const nonVirtualMountFrameRef = useRef<number | null>(null);
  useEffect(() => {
    if (!scrollContainer) return;
    const handle: VirtualTimelineFindHandle = {
      get isVirtualized() {
        return virtualRef.current;
      },
      locateHistoryMatch: (match) => locateVirtualTimelineHistoryMatch(rowsRef.current, match),
      searchLocalRows: (query, root) =>
        searchVirtualTimelineRows({
          rows: rowsRef.current,
          query,
          root,
          skills: skillsRef.current,
          workspaceRoot: workspaceRootRef.current,
        }),
      revealRow: (rowId, rowIndex, onMounted, options) => {
        if (
          nonVirtualMountFrameRef.current !== null &&
          typeof cancelAnimationFrame !== "undefined"
        ) {
          cancelAnimationFrame(nonVirtualMountFrameRef.current);
          nonVirtualMountFrameRef.current = null;
        }
        if (rowId === null) {
          setPinnedFindRowId(null);
          return;
        }
        setPinnedFindRowId(rowId);
        if (options?.scroll === false) {
          return;
        }
        handleManualNavigation();
        const index = rowIndex ?? rowIdsRef.current.indexOf(rowId);
        if (virtualRef.current && index >= 0) {
          scrollToRowIndexRef.current(index, {
            align: "center",
            animated: false,
            ...(onMounted ? { onMounted } : {}),
          });
          return;
        }
        if (onMounted && typeof requestAnimationFrame !== "undefined") {
          const check = () => {
            nonVirtualMountFrameRef.current = null;
            const mounted = timelineRootRef.current?.querySelector<HTMLElement>(
              `[data-timeline-row-id="${CSS.escape(rowId)}"]`,
            );
            if (mounted) onMounted();
          };
          nonVirtualMountFrameRef.current = requestAnimationFrame(check);
        }
      },
      subscribe: (listener) => {
        const subscribers = findSubscribersRef.current;
        subscribers.add(listener);
        return () => {
          subscribers.delete(listener);
        };
      },
    };
    const findSubscribers = findSubscribersRef.current;
    const unregister = registerVirtualTimelineFind(scrollContainer, handle);
    return () => {
      unregister();
      findSubscribers.clear();
      if (nonVirtualMountFrameRef.current !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(nonVirtualMountFrameRef.current);
        nonVirtualMountFrameRef.current = null;
      }
    };
  }, [handleManualNavigation, scrollContainer]);

  useLayoutEffect(() => {
    for (const listener of findSubscribersRef.current) {
      listener();
    }
  }, [rows, virtual]);
  const [allDirectoriesExpandedByTurnId, setAllDirectoriesExpandedByTurnId] = useState<
    Record<string, boolean>
  >({});
  const onToggleAllDirectories = useCallback((turnId: TurnId) => {
    setAllDirectoriesExpandedByTurnId((current) => ({
      ...current,
      [turnId]: !(current[turnId] ?? true),
    }));
  }, []);

  // Scroll anchoring: maintain reading position when user is scrolled up and active turn streams
  const scrollAnchorRef = useRef<{
    element: HTMLElement | null;
    offsetFromTop: number;
    scrollTop: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!scrollContainer || virtual || citationPositioning) return;
    const isNearBottom = isScrollContainerNearBottom(scrollContainer);
    if (isNearBottom) {
      scrollAnchorRef.current = null;
      return;
    }

    // A scroll since the previous render establishes a new reading position.
    // Reusing the old offset would undo manual navigation on the next stream update.
    if (scrollAnchorRef.current?.scrollTop !== scrollContainer.scrollTop) {
      scrollAnchorRef.current = null;
    }
    if (scrollAnchorRef.current?.element?.isConnected) {
      const currentRect = scrollAnchorRef.current.element.getBoundingClientRect();
      const containerRect = scrollContainer.getBoundingClientRect();
      const currentOffset = currentRect.top - containerRect.top;
      const drift = currentOffset - scrollAnchorRef.current.offsetFromTop;
      if (Math.abs(drift) > 0.5) {
        scrollContainer.scrollTop += drift;
      }
      scrollAnchorRef.current.scrollTop = scrollContainer.scrollTop;
    } else {
      const containerRect = scrollContainer.getBoundingClientRect();
      const rowElements = scrollContainer.querySelectorAll<HTMLElement>("[data-timeline-row-kind]");
      for (const row of rowElements) {
        const rowRect = row.getBoundingClientRect();
        if (rowRect.bottom > containerRect.top + CHAT_TIMELINE_ANCHOR_OFFSET) {
          scrollAnchorRef.current = {
            element: row,
            offsetFromTop: rowRect.top - containerRect.top,
            scrollTop: scrollContainer.scrollTop,
          };
          break;
        }
      }
    }
  }, [scrollContainer, timelineEntries, isWorking, virtual, citationPositioning]);

  const renderRowContent = (row: TimelineRow) => (
    <div
      className="pb-4"
      data-timeline-row-kind={row.kind}
      data-message-id={row.kind === "message" ? row.message.id : undefined}
      data-plan-id={row.kind === "proposed-plan" ? row.proposedPlan.id : undefined}
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.kind === "work" &&
        (() => {
          // Task lifecycle entries render in the tasks card; the work log shows tool steps.
          const taskActivityKinds = new Set(["task.started", "task.progress", "task.completed"]);
          const steps = row.groupedEntries.filter(
            (entry) =>
              !entry.taskId &&
              !taskActivityKinds.has(
                (entry as unknown as { activityKind?: string }).activityKind ?? "",
              ),
          );
          return (
            <>
              {steps.length > 0 && (
                <WorkLogGroup
                  entries={steps}
                  environmentId={environmentId}
                  conversationThreadId={threadId}
                  expanded={expandedWorkGroups[row.id] ?? false}
                  onToggle={() => onToggleWorkGroup(row.id)}
                  active={isWorking && rows.at(-1)?.id === row.id}
                />
              )}
              {onOpenDeviceComparisonRequest &&
                row.deviceRequests.map((request) => (
                  <Button
                    key={"runId" in request ? request.runId : request.approvalId}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() => onOpenDeviceComparisonRequest(request)}
                  >
                    Review device access
                  </Button>
                ))}
              {onOpenBrowserQuickActionRequest &&
                row.quickActionRequests.map((request) => (
                  <Button
                    key={request.pause?.pauseId ?? request.actionId}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() => onOpenBrowserQuickActionRequest(request)}
                  >
                    {request.pause ? "Repair Quick Action" : "Review Quick Action"}
                  </Button>
                ))}
              {onOpenBrowserQuickActionFile &&
                row.quickActionFiles.map((result) => (
                  <Button
                    key={result.resultId}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2 max-w-full"
                    onClick={() => onOpenBrowserQuickActionFile(result)}
                  >
                    <span className="truncate">Open verified file</span>
                    <span className="truncate text-xs font-normal text-muted-foreground">
                      {result.filename}
                    </span>
                  </Button>
                ))}
              {terminalInputEnvironmentId &&
                threadId &&
                row.terminalRequests.map((request) => (
                  <TerminalAgentInputButton
                    key={request.requestId}
                    environmentId={terminalInputEnvironmentId}
                    threadId={threadId}
                    request={request}
                  />
                ))}
              {onOpenDeviceComparison &&
                row.deviceResults.map((result) => (
                  <Button
                    key={`${result.runId}:${result.step ?? "completed"}`}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() => onOpenDeviceComparison(result)}
                  >
                    {result.step === undefined
                      ? "Open comparison result"
                      : `Open first difference · Step ${result.step}`}
                  </Button>
                ))}
              {row.unverifiedScreenshots > 0 && (
                <p role="status" className="mt-2 text-xs text-muted-foreground">
                  The page shows the screenshot fingerprint, but Tabs couldn&apos;t confirm the
                  image.
                </p>
              )}
              {onOpenDeviceComparison &&
                environmentId &&
                projectId &&
                threadId &&
                row.evidenceDrafts.map((result) => (
                  <DeviceComparisonDraftLink
                    key={`${environmentId}:${projectId}:${threadId}:${result.runId}:${result.step}`}
                    environmentId={environmentId}
                    projectId={ProjectId.make(projectId)}
                    threadId={threadId}
                    reference={result}
                    workLog
                  />
                ))}
              {row.browserResults
                .filter((result) => onOpenBrowserWorkflow || result.partnerCenter)
                .map((result) => (
                  <span
                    key={browserWorkflowResultKey(result)}
                    className="mt-2 inline-flex flex-wrap items-center gap-2"
                  >
                    {onOpenBrowserWorkflow && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => onOpenBrowserWorkflow(result)}
                      >
                        {browserWorkflowButtonLabel(result)}
                      </Button>
                    )}
                    {result.pendingAction && environmentId && threadId ? (
                      <BrowserWorkflowPendingRelease
                        key={`${environmentId}:${threadId}`}
                        environmentId={environmentId}
                        threadId={threadId}
                        result={result}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {browserWorkflowStatusLine(result)}
                      </span>
                    )}
                    {result.partnerCenter && (
                      <span className="text-xs text-muted-foreground">
                        Microsoft Store · {result.partnerCenter.storeStatus} · Observed{" "}
                        <time dateTime={result.partnerCenter.observedAt}>
                          {formatChatTimestampTooltip(
                            result.partnerCenter.observedAt,
                            timestampFormat,
                          )}
                        </time>
                      </span>
                    )}
                  </span>
                ))}
              {onOpenFigmaCanvasResult &&
                row.figmaResults.map((result) => (
                  <Button
                    key={result.operationId}
                    type="button"
                    size="xs"
                    variant="outline"
                    className="mt-2"
                    onClick={() => onOpenFigmaCanvasResult(result)}
                  >
                    Open editable frame
                  </Button>
                ))}
            </>
          );
        })()}

      {row.kind === "tasks" && <TaskProgressCard tasks={row.tasks} />}

      {row.kind === "agent-feedback" && (
        <AgentFeedbackCard
          key={row.id}
          feedback={row.feedback}
          environmentId={environmentId}
          threadId={threadId}
        />
      )}

      {row.kind === "html-render" && environmentId && (
        <HtmlRenderPreview
          key={`${environmentId}:${row.reference.attachmentId}`}
          environmentId={environmentId}
          reference={row.reference}
        />
      )}
      {row.kind === "dock-preset-proposal" && dockPresetProject && (
        <DockPresetProposalCard project={dockPresetProject} presets={row.proposal.presets} />
      )}

      {row.kind === "message" && row.message.role === "user" && (
        <ModelSwitchDivider message={row.message} providers={providers} />
      )}
      {row.kind === "message" &&
        row.message.role === "user" &&
        (() => {
          const userImages = (row.message.attachments ?? []).filter(
            (
              attachment,
            ): attachment is Extract<
              NonNullable<TimelineMessage["attachments"]>[number],
              { type: "image" }
            > => attachment.type === "image",
          );
          const userFiles = (row.message.attachments ?? []).filter(
            (attachment) => attachment.type === "file",
          );
          const displayedUserMessage = deriveDisplayedUserMessageState(row.message.text);
          const terminalContexts = displayedUserMessage.contexts;
          const promptLink = sentPromptLink(displayedUserMessage.copyText);
          const canRevertAgentWork = revertTurnCountByUserMessageId.has(row.message.id);
          return (
            <UserMessageLayout
              scrollContainer={scrollContainer}
              receipt={<UserReadReceipt seen={seenPromptIds.has(row.message.id)} />}
              actions={
                <>
                  <div className="flex items-center gap-1.5">
                    {displayedUserMessage.copyText && (
                      <MessageCopyButton
                        text={displayedUserMessage.copyText}
                        variant="ghost"
                        size="icon-xs"
                      />
                    )}
                    {promptLink && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("Copy prompt link")}
                        title={t("Copy prompt link")}
                        className="text-muted-foreground/50 hover:text-foreground motion-reduce:transition-none"
                        onClick={() => void copyPromptLink(promptLink, t)}
                      >
                        <LinkIcon className="size-3" aria-hidden="true" />
                      </Button>
                    )}
                    {canRevertAgentWork && (
                      <button
                        type="button"
                        disabled={isRevertingCheckpoint || isWorking}
                        onClick={() => onRevertUserMessage(row.message.id)}
                        title="Revert to this message"
                        aria-label="Revert to this message"
                        className={cn(
                          "relative flex size-6 items-center justify-center rounded-md transition-colors",
                          "text-muted-foreground/40 hover:bg-muted/60 hover:text-foreground/70",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                          "pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11",
                          "motion-reduce:transition-none",
                          (isRevertingCheckpoint || isWorking) && "cursor-not-allowed opacity-40",
                        )}
                      >
                        <Undo2Icon className="size-3" />
                      </button>
                    )}
                  </div>
                  <p className="conv-meta text-right text-[10px] text-muted-foreground/30 transition-colors duration-150 hover:text-foreground/60 cursor-default">
                    {formatTimestamp(row.message.createdAt, timestampFormat)}
                  </p>
                </>
              }
              attachments={
                <>
                  {/* Image attachments above text */}
                  {userImages.length > 0 && (
                    <UserMessageImages
                      images={userImages}
                      environmentId={environmentId}
                      onExpand={onImageExpand}
                    />
                  )}
                  {userFiles.length > 0 && (
                    <div className="mb-2 ml-auto flex max-w-[420px] flex-wrap justify-end gap-2">
                      {userFiles.map((file) => (
                        <div
                          key={file.id}
                          className="flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-border/80 bg-background/70 px-2.5 py-2 text-xs"
                        >
                          <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                          {file.mimeType === SURFACE_ATTACHMENT_TYPE && threadId && projectId ? (
                            <button
                              type="button"
                              className="truncate hover:underline"
                              title={file.name}
                              onClick={(event) => {
                                const button = event.currentTarget;
                                const isVisible = () =>
                                  button.isConnected && button.getClientRects().length > 0;
                                void openSurfaceAttachment(
                                  { environmentId: environmentId ?? null, threadId, projectId },
                                  file,
                                  isVisible,
                                ).catch((error: Error) => {
                                  if (!isVisible()) return;
                                  const where = {
                                    environmentId: environmentId ?? null,
                                    threadId,
                                    projectId,
                                  };
                                  if (error instanceof NativeWindowUnavailableError)
                                    toastManager.add({
                                      type: "warning",
                                      title: error.message,
                                      actionProps: {
                                        children: "Attach a window",
                                        onClick: () => {
                                          if (!requestNativeWindowAttach(where)) {
                                            toastManager.add({
                                              type: "warning",
                                              title: "Couldn’t open the window picker",
                                              description:
                                                "Open Desktop window in the original conversation. If it’s missing, check Computer use in Settings → Labs.",
                                            });
                                          }
                                        },
                                      },
                                    });
                                  else toastManager.add({ type: "error", title: error.message });
                                });
                              }}
                            >
                              {file.name.replace(/\.tabs\.json$/, "")}
                            </button>
                          ) : (
                            <span className="truncate" title={file.name}>
                              {file.name}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              }
            >
              {displayedUserMessage.overmind && (
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <NetworkIcon aria-hidden="true" className="size-3" />
                  Overmind goal
                </p>
              )}
              {(displayedUserMessage.visibleText.trim().length > 0 ||
                terminalContexts.length > 0) && (
                <UserMessageBody
                  text={displayedUserMessage.visibleText}
                  terminalContexts={terminalContexts}
                  skills={skills}
                  environmentId={environmentId}
                  workspaceRoot={workspaceRoot}
                  resolvedTheme={resolvedTheme}
                  markdownCwd={markdownCwd}
                />
              )}
            </UserMessageLayout>
          );
        })()}

      {row.kind === "message" &&
        row.message.role === "assistant" &&
        (() => {
          const messageText = row.message.text || (row.message.streaming ? "" : "(empty response)");
          const liveText = row.message.streaming ? streamingAssistantText : undefined;
          const forkSource = row.message.streaming ? undefined : row.message.forkSource;
          const instanceId = row.message.modelSelection?.instanceId ?? providerInstanceId;
          const provider = providers.find((entry) => entry.instanceId === instanceId);
          const details = timelineProviderDetails(provider, row.message.modelSelection, instanceId);
          const ProviderIconComp = resolveProviderIcon(
            instanceId,
            provider?.driver ??
              (instanceId === providerInstanceId ? providerDriverKind : undefined),
          );
          return (
            <>
              {row.showCompletionDivider && (
                <div className="my-3 flex items-center gap-3">
                  <span className="h-px flex-1 bg-border" />
                  <span className="conv-meta text-[11px] text-muted-foreground">
                    {completionSummary ? `Response • ${completionSummary}` : "Response"}
                  </span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {/* Prototype-style: left-border accent with single-pass hover sweep + scroll-driven light bar + tiny provider header + softer body text + hover-reveal copy */}
              <AssistantMessageBorder scrollContainer={scrollContainer}>
                {/* Tiny provider header: icon + label (brightens on hover) */}
                <div
                  data-assistant-provider="true"
                  data-provider-instance-id={instanceId}
                  title={details.title}
                  className="mb-1.5 flex min-w-0 items-center gap-1.5 text-muted-foreground transition-colors duration-200 group-hover:text-foreground"
                >
                  <ProviderIconComp className="size-3" />
                  <span className="truncate font-mono text-[10px]">{details.account}</span>
                </div>
                {/* Body text */}
                <div
                  data-chat-find-text
                  className="text-base font-sans leading-relaxed text-foreground/85"
                >
                  <AssistantCitationSource
                    messageId={row.message.id}
                    {...(citationThreadRef ? { threadRef: citationThreadRef } : {})}
                    itemKey={row.id}
                    request={citationTarget}
                    listRef={citationListHandleRef}
                  >
                    <StreamingAssistantMarkdown
                      source={liveText}
                      messageId={row.message.id}
                      fallback={messageText}
                      assistantFileChips
                      dockPresetProject={dockPresetProject}
                      skills={skills}
                      onUseArtifactTemplate={onUseArtifactTemplate}
                      cwd={markdownCwd}
                      environmentId={environmentId}
                      isStreaming={Boolean(row.message.streaming)}
                    />
                  </AssistantCitationSource>
                </div>
                {/* Message actions appear on hover, focus, and touch. */}
                <div
                  data-assistant-footer="true"
                  className="-ml-1.5 mt-1 flex items-center gap-1.5 opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none"
                >
                  <StreamingAssistantCopyButton
                    source={liveText}
                    messageId={row.message.id}
                    fallback={messageText}
                  />
                  {row.message.text && (
                    <ReadAloudButton
                      id={row.message.id}
                      text={row.message.text}
                      scopeKey={speechScope}
                      streaming={Boolean(row.message.streaming)}
                    />
                  )}
                  {forkSource && onForkFromResponse && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("Fork from this response")}
                            aria-busy={forkingResponseId === row.message.id}
                            disabled={forkingResponseId !== undefined}
                            onClick={() => void onForkFromResponse(forkSource, row.message.id)}
                          />
                        }
                      >
                        <GitForkIcon
                          aria-hidden="true"
                          className={cn(
                            "size-3",
                            forkingResponseId === row.message.id && "motion-safe:animate-pulse",
                          )}
                        />
                      </TooltipTrigger>
                      <TooltipPopup side="top">{t("Fork from this response")}</TooltipPopup>
                    </Tooltip>
                  )}
                  <p className="conv-meta text-[10px] text-muted-foreground/30 transition-colors duration-150 hover:text-foreground/60 cursor-default">
                    {row.message.streaming ? (
                      <LiveElapsedText startIso={row.durationStart} nowIso={nowIso}>
                        {(startTime, currentTime) =>
                          formatMessageMeta(
                            row.message.createdAt,
                            formatElapsed(startTime, currentTime),
                            timestampFormat,
                          )
                        }
                      </LiveElapsedText>
                    ) : (
                      formatMessageMeta(
                        row.message.createdAt,
                        formatElapsed(row.durationStart, row.message.completedAt),
                        timestampFormat,
                      )
                    )}
                  </p>
                </div>
              </AssistantMessageBorder>
            </>
          );
        })()}

      {row.kind === "proposed-plan" && (
        <div className="min-w-0 px-1 py-0.5">
          <ProposedPlanCard
            planMarkdown={row.proposedPlan.planMarkdown}
            findActive={findActive}
            cwd={markdownCwd}
            workspaceRoot={workspaceRoot}
            environmentId={environmentId}
          />
        </div>
      )}

      {row.kind === "working" && (
        <div className="py-0.5 pl-1.5">
          <div className="flex items-center gap-2 pt-1 text-[11px] text-muted-foreground/50">
            <span className="inline-flex items-center gap-[3px]">
              <span className="h-1 w-1 rounded-full bg-muted-foreground/40 animate-pulse" />
              <span className="h-1 w-1 rounded-full bg-muted-foreground/40 animate-pulse [animation-delay:200ms]" />
              <span className="h-1 w-1 rounded-full bg-muted-foreground/40 animate-pulse [animation-delay:400ms]" />
            </span>
            <span>
              {row.createdAt ? (
                <LiveElapsedText startIso={row.createdAt} nowIso={nowIso}>
                  {(startTime, currentTime) =>
                    `${latestTaskDescription || "Working"} for ${formatWorkingTimer(startTime, currentTime) ?? "0s"}`
                  }
                </LiveElapsedText>
              ) : (
                latestTaskDescription || "Working..."
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );

  // Helper: render the changed-files card for a given assistant message.
  // Extracted so it can be deferred to after any following work row.
  const renderChangedFilesForMessage = (messageId: MessageId) => {
    const turnSummary = turnDiffSummaryByAssistantMessageId.get(messageId);
    if (!turnSummary) return null;
    const checkpointFiles = turnSummary.files;
    if (checkpointFiles.length === 0) return null;
    const summaryStat = summarizeTurnDiffStats(checkpointFiles);
    const changedFileCountLabel = String(checkpointFiles.length);
    const allDirectoriesExpanded = allDirectoriesExpandedByTurnId[turnSummary.turnId] ?? true;
    return (
      <div className="pb-4">
        <div className="rounded-lg border border-border/80 bg-card/45 p-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <p className="conv-meta text-[11.5px] text-muted-foreground">
              <span>Changed files ({changedFileCountLabel})</span>
              {hasNonZeroStat(summaryStat) && (
                <>
                  <span className="mx-1">•</span>
                  <DiffStatLabel
                    additions={summaryStat.additions}
                    deletions={summaryStat.deletions}
                  />
                </>
              )}
            </p>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onToggleAllDirectories(turnSummary.turnId)}
              >
                {allDirectoriesExpanded ? "Collapse all" : "Expand all"}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onOpenTurnDiff(turnSummary.turnId, checkpointFiles[0]?.path)}
              >
                View diff
              </Button>
            </div>
          </div>
          {groupCheckpointFiles(checkpointFiles, turnSummary.repositories, (file) => file.path).map(
            ({ repository, files }) => (
              <div key={repository?.checkoutPath ?? "ungrouped"}>
                {repository && (
                  <p className="mt-2 truncate px-2 text-xs font-medium text-foreground">
                    {repository.name}
                  </p>
                )}
                <ChangedFilesTree
                  turnId={turnSummary.turnId}
                  files={
                    repository?.pathPrefix
                      ? files.map((file) => ({
                          ...file,
                          path: checkpointFileRelativePath(file.path, repository),
                        }))
                      : files
                  }
                  allDirectoriesExpanded={allDirectoriesExpanded}
                  resolvedTheme={resolvedTheme}
                  onOpenTurnDiff={(turnId, file) =>
                    onOpenTurnDiff(
                      turnId,
                      repository?.pathPrefix && file ? `${repository.pathPrefix}/${file}` : file,
                    )
                  }
                />
              </div>
            ),
          )}
        </div>
      </div>
    );
  };

  // Map each row index to any assistant message IDs whose Changed Files card should be rendered AFTER that row.
  // This guarantees that Changed Files ALWAYS renders at the very end of a turn (after all text and tool call boxes).
  const changedFilesMapByIndex = useMemo(() => {
    const map = new Map<number, MessageId[]>();
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row && row.kind === "message" && row.message.role === "assistant") {
        const messageId = row.message.id;
        if (turnDiffSummaryByAssistantMessageId.has(messageId)) {
          let turnEndIndex = i;
          for (let j = i + 1; j < rows.length; j += 1) {
            const candidate = rows[j];
            if (candidate && candidate.kind === "message" && candidate.message.role === "user") {
              break;
            }
            turnEndIndex = j;
          }
          const existing = map.get(turnEndIndex) ?? [];
          existing.push(messageId);
          map.set(turnEndIndex, existing);
        }
      }
    }
    return map;
  }, [rows, turnDiffSummaryByAssistantMessageId]);

  if (!hasMessages && !isWorking) {
    if (!showEmptyPrompt) return null;
    return (
      <div className="flex items-center justify-center py-4">
        <p className="text-sm text-muted-foreground/30">
          Send a message to start the conversation.
        </p>
      </div>
    );
  }

  const renderRow = (row: TimelineRow, index: number) => (
    <RenderErrorBoundary
      key={`timeline-row-boundary:${row.id}`}
      fallback={
        <div className="my-2 rounded-md border border-border/70 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          Failed to render message.
        </div>
      }
      resetKeys={[
        row.id,
        row.kind === "message" ? row.message.text : undefined,
        row.kind === "work" ? row.groupedEntries.length : undefined,
      ]}
    >
      <div key={`timeline-row-group:${row.id}`} data-timeline-row-id={row.id}>
        <div
          key={`timeline-row:${row.id}`}
          data-timeline-column={
            row.kind !== "html-render" || htmlPreviewWidth === "chat" ? "true" : undefined
          }
          className={cn(
            "mx-auto w-full min-w-0",
            row.kind !== "html-render" || htmlPreviewWidth === "chat"
              ? "max-w-(--chat-column-width)"
              : htmlPreviewWidth === "wide" && "max-w-6xl",
          )}
        >
          {renderRowContent(row)}
        </div>
        {changedFilesMapByIndex.get(index)?.map((msgId) => (
          <div
            key={`changed-files-for:${msgId}`}
            className="mx-auto w-full max-w-(--chat-column-width)"
          >
            {renderChangedFilesForMessage(msgId)}
          </div>
        ))}
      </div>
    </RenderErrorBoundary>
  );
  const minimapElement = scrollContainer ? (
    <TimelineMinimap
      ref={minimapRef}
      scrollNode={scrollContainer}
      items={minimapItems}
      hasPersistentGutter={minimapHasPersistentGutter}
      hitStrip={minimapHitStrip}
      stripMap={minimapStripMap}
      onSelect={handleSelectMinimapItem}
    />
  ) : null;

  return (
    <div
      ref={timelineRootRef}
      data-timeline-root="true"
      data-assistant-citation-viewport="true"
      className="mx-auto w-full min-w-0 overflow-x-hidden"
    >
      {(onCiteAssistantText || speechActions) && citationThreadRef ? (
        <AssistantSelectionToolbar
          viewport={scrollContainer}
          threadRef={citationThreadRef}
          {...(onCiteAssistantText ? { onCite: onCiteAssistantText } : {})}
          readAloud={speechActions}
        />
      ) : null}
      {virtual ? (
        <div
          className="relative [overflow-anchor:none]"
          role="list"
          style={{ height: list.getTotalSize() }}
        >
          {list.getVirtualItems().map((item) => (
            <div
              key={item.key}
              ref={list.measureElement}
              data-index={item.index}
              role="listitem"
              aria-posinset={item.index + 1}
              aria-setsize={rows.length}
              className="absolute left-0 top-0 w-full"
              style={{ translate: `0 ${item.start - list.options.scrollMargin}px` }}
            >
              {renderRow(rows[item.index]!, item.index)}
            </div>
          ))}
        </div>
      ) : (
        rows.map(renderRow)
      )}
      {minimapElement
        ? paintContainer
          ? createPortal(minimapElement, paintContainer)
          : minimapElement
        : null}
    </div>
  );
});

type TimelineEntry = ReturnType<typeof deriveTimelineEntries>[number];

interface AssistantTextProps {
  source: StreamingAssistantText | undefined;
  messageId: MessageId;
  fallback: string;
}

function StreamingAssistantMarkdown({
  source,
  messageId,
  fallback,
  ...markdown
}: AssistantTextProps & Omit<ComponentProps<typeof ChatMarkdown>, "text">) {
  const text = useStreamingAssistantText(source, messageId, fallback);
  return <ChatMarkdown {...markdown} text={text} />;
}

function StreamingAssistantCopyButton({ source, messageId, fallback }: AssistantTextProps) {
  const text = useStreamingAssistantText(source, messageId, fallback);
  return <MessageCopyButton text={text} variant="ghost" size="icon-xs" />;
}
type TimelineMessage = Extract<TimelineEntry, { kind: "message" }>["message"];
type TimelineProposedPlan = Extract<TimelineEntry, { kind: "proposed-plan" }>["proposedPlan"];
type TimelineWorkEntry = Extract<TimelineEntry, { kind: "work" }>["entry"];
type TimelineTasks = Extract<TimelineEntry, { kind: "tasks" }>["tasks"];
type TimelineRow =
  | {
      kind: "work";
      id: string;
      createdAt: string;
      groupedEntries: TimelineWorkEntry[];
      deviceResults: DeviceComparisonViewRef[];
      evidenceDrafts: DeviceComparisonResultRef[];
      unverifiedScreenshots: number;
      deviceRequests: DeviceAccessRequestRef[];
      browserResults: BrowserWorkflowResultRef[];
      quickActionRequests: BrowserQuickActionRequestRef[];
      quickActionFiles: BrowserQuickActionFileResultRef[];
      figmaResults: FigmaCanvasResultRef[];
      terminalRequests: TerminalAgentInputRef[];
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: TimelineMessage;
      durationStart: string;
      showCompletionDivider: boolean;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: TimelineProposedPlan;
    }
  | { kind: "tasks"; id: string; createdAt: string; tasks: TimelineTasks }
  | { kind: "agent-feedback"; id: string; createdAt: string; feedback: AgentFeedbackCardData }
  | { kind: "html-render"; id: string; createdAt: string; reference: HtmlRenderReference }
  | {
      kind: "dock-preset-proposal";
      id: string;
      createdAt: string;
      proposal: DockPresetProposalResult["dockPresetProposal"];
    }
  | { kind: "working"; id: string; createdAt: string | null };

export function placeTaskRowsAtTurnEnds(rows: ReadonlyArray<TimelineRow>): TimelineRow[] {
  const taskRows = rows.filter((row) => row.kind === "tasks");
  const positionedRows: TimelineRow[] = rows.filter((row) => row.kind !== "tasks");
  for (const taskRow of taskRows) {
    const nextUserMessageIndex = positionedRows.findIndex(
      (row) =>
        row.kind === "message" && row.message.role === "user" && row.createdAt > taskRow.createdAt,
    );
    positionedRows.splice(
      nextUserMessageIndex === -1 ? positionedRows.length : nextUserMessageIndex,
      0,
      taskRow,
    );
  }
  return positionedRows;
}

function LiveElapsedText({
  startIso,
  nowIso,
  children,
}: {
  startIso: string;
  nowIso: string | undefined;
  children: (startIso: string, nowIso: string) => string;
}) {
  const [currentTime, setCurrentTime] = useState(() => nowIso ?? new Date().toISOString());

  useEffect(() => {
    if (nowIso !== undefined) return;
    const timer = window.setInterval(() => setCurrentTime(new Date().toISOString()), 1000);
    return () => window.clearInterval(timer);
  }, [nowIso]);

  return children(startIso, nowIso ?? currentTime);
}

function formatWorkingTimer(startIso: string, endIso: string): string | null {
  const startedAtMs = Date.parse(startIso);
  const endedAtMs = Date.parse(endIso);
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
    return null;
  }

  const elapsedSeconds = Math.max(0, Math.floor((endedAtMs - startedAtMs) / 1000));
  if (elapsedSeconds < 60) {
    return `${elapsedSeconds}s`;
  }

  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }

  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function formatMessageMeta(
  createdAt: string,
  duration: string | null,
  timestampFormat: TimestampFormat,
): string {
  if (!duration) return formatTimestamp(createdAt, timestampFormat);
  return `${formatTimestamp(createdAt, timestampFormat)} • ${duration}`;
}

const UserMessageTerminalContextInlineLabel = memo(
  function UserMessageTerminalContextInlineLabel(props: { context: ParsedTerminalContextEntry }) {
    const tooltipText =
      props.context.body.length > 0
        ? `${props.context.header}\n${props.context.body}`
        : props.context.header;

    return <TerminalContextInlineChip label={props.context.header} tooltipText={tooltipText} />;
  },
);

function UserMessageReviewCommentCard(props: {
  comment: ReviewCommentContext;
  workspaceRoot?: string | undefined;
  resolvedTheme?: "light" | "dark" | undefined;
  markdownCwd?: string | undefined;
}) {
  const { comment, workspaceRoot, resolvedTheme, markdownCwd } = props;
  const fenceLanguage = comment.fenceLanguage ?? "diff";
  const renderablePatch = getRenderablePatch(
    buildReviewCommentRenderablePatch(comment),
    `review-comment:${comment.id}`,
  );

  return (
    <div className="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3 text-left">
      <div className="space-y-1">
        <div className="text-foreground text-xs font-medium">
          {formatWorkspaceRelativePath(comment.filePath, workspaceRoot)}
        </div>
        <div className="text-muted-foreground text-[11px]">
          {comment.sectionTitle} · {comment.rangeLabel}
        </div>
      </div>
      {comment.text.length > 0 && (
        <div className="whitespace-pre-wrap wrap-break-word text-sm text-foreground">
          {comment.text}
        </div>
      )}
      {fenceLanguage !== "diff" && comment.diff.trim().length > 0 && (
        <ChatMarkdown
          text={formatReviewCommentFence(fenceLanguage, comment.diff)}
          cwd={markdownCwd}
        />
      )}
      {renderablePatch?.kind === "files" && (
        <DiffWorkerPoolProvider>
          {renderablePatch.files.map((fileDiff) => (
            <FileDiff
              key={resolveFileDiffPath(fileDiff)}
              fileDiff={fileDiff}
              options={{
                collapsed: false,
                diffStyle: "unified",
                theme: resolveDiffThemeName(resolvedTheme === "light" ? "light" : "dark"),
              }}
            />
          ))}
        </DiffWorkerPoolProvider>
      )}
      {renderablePatch?.kind === "raw" && (
        <pre
          data-chat-find-ignore
          className="overflow-x-auto rounded-control bg-muted/40 px-3 py-2 text-xs"
        >
          {renderablePatch.text}
        </pre>
      )}
    </div>
  );
}

export const UserMessageBody = memo(function UserMessageBody(props: {
  text: string;
  terminalContexts: ParsedTerminalContextEntry[];
  skills?: readonly ServerProviderSkill[] | undefined;
  environmentId?: string | undefined;
  workspaceRoot?: string | undefined;
  resolvedTheme?: "light" | "dark" | undefined;
  markdownCwd?: string | undefined;
}) {
  const { skills, environmentId } = props;
  const rendering = { skills, environmentId };
  const reviewCommentSegments = parseReviewCommentMessageSegments(props.text);
  if (reviewCommentSegments.some((segment) => segment.kind === "review-comment")) {
    return (
      <div data-chat-find-text className="space-y-3 text-left">
        {reviewCommentSegments.map((segment) =>
          segment.kind === "text" ? (
            segment.text.trim().length > 0 ? (
              <UserPromptText
                key={segment.id}
                text={segment.text.trim()}
                skills={skills}
                environmentId={environmentId}
              />
            ) : null
          ) : (
            <UserMessageReviewCommentCard
              key={segment.comment.id}
              comment={segment.comment}
              workspaceRoot={props.workspaceRoot}
              resolvedTheme={props.resolvedTheme}
              markdownCwd={props.markdownCwd}
            />
          ),
        )}
      </div>
    );
  }

  if (props.terminalContexts.length > 0) {
    const hasEmbeddedInlineLabels = textContainsInlineTerminalContextLabels(
      props.text,
      props.terminalContexts,
    );
    const inlinePrefix = buildInlineTerminalContextText(props.terminalContexts);
    const inlineNodes: ReactNode[] = [];

    if (hasEmbeddedInlineLabels) {
      let cursor = 0;

      for (const context of props.terminalContexts) {
        const label = formatInlineTerminalContextLabel(context.header);
        const matchIndex = props.text.indexOf(label, cursor);
        if (matchIndex === -1) {
          inlineNodes.length = 0;
          break;
        }
        if (matchIndex > cursor) {
          inlineNodes.push(
            <span key={`user-terminal-context-inline-before:${context.header}:${cursor}`}>
              {renderInlineSkillText(props.text.slice(cursor, matchIndex), rendering, true)}
            </span>,
          );
        }
        inlineNodes.push(
          <UserMessageTerminalContextInlineLabel
            key={`user-terminal-context-inline:${context.header}`}
            context={context}
          />,
        );
        cursor = matchIndex + label.length;
      }

      if (inlineNodes.length > 0) {
        if (cursor < props.text.length) {
          inlineNodes.push(
            <span key={`user-message-terminal-context-inline-rest:${cursor}`}>
              {renderInlineSkillText(props.text.slice(cursor), rendering, true)}
            </span>,
          );
        }

        return (
          <div
            data-chat-find-text
            className="wrap-break-word whitespace-pre-wrap font-sans text-base leading-relaxed text-foreground"
          >
            {inlineNodes}
          </div>
        );
      }
    }

    for (const context of props.terminalContexts) {
      inlineNodes.push(
        <UserMessageTerminalContextInlineLabel
          key={`user-terminal-context-inline:${context.header}`}
          context={context}
        />,
      );
      inlineNodes.push(<span key={`user-terminal-context-inline-space:${context.header}`}> </span>);
    }

    if (props.text.length > 0) {
      inlineNodes.push(
        <span key="user-message-terminal-context-inline-text">
          {renderInlineSkillText(props.text, rendering, true)}
        </span>,
      );
    } else if (inlinePrefix.length === 0) {
      return null;
    }

    return (
      <div
        data-chat-find-text
        className="wrap-break-word whitespace-pre-wrap font-sans text-base leading-relaxed text-foreground"
      >
        {inlineNodes}
      </div>
    );
  }

  if (props.text.length === 0) {
    return null;
  }

  return <UserPromptText text={props.text} skills={skills} environmentId={environmentId} />;
});

function workToneIcon(tone: TimelineWorkEntry["tone"]): {
  icon: LucideIcon;
  className: string;
} {
  if (tone === "error") {
    return {
      icon: CircleAlertIcon,
      className: "text-foreground/92",
    };
  }
  if (tone === "thinking") {
    return {
      icon: BotIcon,
      className: "text-foreground/92",
    };
  }
  if (tone === "info") {
    return {
      icon: CheckIcon,
      className: "text-foreground/92",
    };
  }
  return {
    icon: ZapIcon,
    className: "text-foreground/92",
  };
}

function workToneClass(tone: "thinking" | "tool" | "info" | "error"): string {
  if (tone === "error") return "text-rose-300/50 dark:text-rose-300/50";
  if (tone === "tool") return "text-muted-foreground/70";
  if (tone === "thinking") return "text-muted-foreground/50";
  return "text-muted-foreground/40";
}

function workEntryPreview(
  workEntry: Pick<TimelineWorkEntry, "detail" | "command" | "changedFiles">,
) {
  if (workEntry.command) return workEntry.command;
  if (workEntry.detail) return workEntry.detail;
  if ((workEntry.changedFiles?.length ?? 0) === 0) return null;
  const [firstPath] = workEntry.changedFiles ?? [];
  if (!firstPath) return null;
  return workEntry.changedFiles!.length === 1
    ? firstPath
    : `${firstPath} +${workEntry.changedFiles!.length - 1} more`;
}

function workEntryIcon(workEntry: TimelineWorkEntry): LucideIcon {
  if (workEntry.requestKind === "command") return TerminalIcon;
  if (workEntry.requestKind === "file-read") return EyeIcon;
  if (workEntry.requestKind === "file-change") return SquarePenIcon;

  if (workEntry.itemType === "command_execution" || workEntry.command) {
    return TerminalIcon;
  }
  if (workEntry.itemType === "file_change" || (workEntry.changedFiles?.length ?? 0) > 0) {
    return SquarePenIcon;
  }
  if (workEntry.itemType === "web_search") return GlobeIcon;
  if (workEntry.itemType === "image_view") return EyeIcon;

  switch (workEntry.itemType) {
    case "mcp_tool_call":
      return WrenchIcon;
    case "dynamic_tool_call":
    case "collab_agent_tool_call":
      return HammerIcon;
  }

  return workToneIcon(workEntry.tone).icon;
}

function capitalizePhrase(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return value;
  }
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function toolWorkEntryHeading(workEntry: TimelineWorkEntry): string {
  if (!workEntry.toolTitle) {
    return capitalizePhrase(normalizeCompactToolLabel(workEntry.label));
  }
  return capitalizePhrase(normalizeCompactToolLabel(workEntry.toolTitle));
}

const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: {
  workEntry: TimelineWorkEntry;
}) {
  const { workEntry } = props;
  const iconConfig = workToneIcon(workEntry.tone);
  const EntryIcon = workEntryIcon(workEntry);
  const heading = toolWorkEntryHeading(workEntry);
  const preview = workEntryPreview(workEntry);
  const displayText = preview ? `${heading} - ${preview}` : heading;
  const hasChangedFiles = (workEntry.changedFiles?.length ?? 0) > 0;
  const previewIsChangedFiles = hasChangedFiles && !workEntry.command && !workEntry.detail;

  return (
    <div className="rounded-lg px-1 py-1">
      <div className="flex items-center gap-2 transition-[opacity,translate] duration-200">
        <span
          className={cn("flex size-5 shrink-0 items-center justify-center", iconConfig.className)}
        >
          <EntryIcon className="size-3" />
        </span>
        <div className="min-w-0 flex-1 overflow-hidden">
          <p
            className={cn(
              "truncate text-[11px] leading-5",
              workToneClass(workEntry.tone),
              preview ? "text-muted-foreground/70" : "",
            )}
            title={displayText}
          >
            <span className={cn("text-foreground/80", workToneClass(workEntry.tone))}>
              {heading}
            </span>
            {preview && <span className="text-muted-foreground/55"> - {preview}</span>}
          </p>
        </div>
      </div>
      {hasChangedFiles && !previewIsChangedFiles && (
        <div className="mt-1 flex flex-wrap gap-1 pl-6">
          {workEntry.changedFiles?.slice(0, 4).map((filePath) => (
            <span
              key={`${workEntry.id}:${filePath}`}
              className="rounded-md border border-border/55 bg-background/75 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground/75"
              title={filePath}
            >
              {filePath}
            </span>
          ))}
          {(workEntry.changedFiles?.length ?? 0) > 4 && (
            <span className="px-1 text-[10px] text-muted-foreground/55">
              +{(workEntry.changedFiles?.length ?? 0) - 4}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
