import type { ThreadUsageLimit } from "@tabs/client-runtime/state/usage-limit-recovery";
import type { TimelineModelInfo } from "@tabs/client-runtime/state/thread-model-history";
import type {
  EnvironmentId,
  IssueLink,
  IssueRef,
  ModelSelection,
  OrchestrationLatestTurn,
  OrchestrationV2AssistantMessagePhase,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderGoal,
  OrchestrationV2UserMessageInputIntent,
  OrchestrationProposedPlanId,
  OrchestrationSessionStatus,
  OrchestrationThreadActivity,
  ProjectScript as ContractProjectScript,
  ThreadId,
  ThreadHandoffState,
  ThreadLinkOrigin,
  ProjectId,
  RunId,
  ScopedThreadRef,
  TurnId,
  MessageId,
  ProviderKind,
  CheckpointRef,
  CheckpointDiffRepository,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
  ThreadTitleRegeneration,
  ProjectIconOverride,
  RepositoryIdentity,
  ThreadEnvMode,
} from "@tabs/contracts";

export interface QueuedRunItem {
  id: RunId;
  ordinal: number;
  userMessageId: MessageId;
  text: string;
  attachments?: ChatAttachment[];
  scheduledFor?: string | null;
  queuePosition?: number | null;
  queueHeld?: boolean;
  createdAt: string;
}

export type SessionPhase = "disconnected" | "connecting" | "ready" | "running";
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "full-access";

export const DEFAULT_INTERACTION_MODE: ProviderInteractionMode = "default";
export const DEFAULT_THREAD_TERMINAL_HEIGHT = 280;
export const DEFAULT_THREAD_TERMINAL_ID = "default";
export const MAX_TERMINALS_PER_GROUP = 4;
export type ProjectScript = ContractProjectScript;

export type TerminalSplitDirection = "horizontal" | "vertical";

export interface ThreadTerminalGroup {
  id: string;
  terminalIds: string[];
  splitDirection?: TerminalSplitDirection;
}

export interface ChatImageAttachment {
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string;
}

export interface ChatFileAttachment {
  type: "file";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export type ChatAttachment = ChatImageAttachment | ChatFileAttachment;

export interface ChatMessage extends TimelineModelInfo {
  id: MessageId;
  role: "user" | "assistant" | "system";
  runId?: RunId;
  text: string;
  attachments?: ChatAttachment[];
  createdAt: string;
  completedAt?: string | undefined;
  streaming: boolean;
  freshContext?: boolean;
  inputIntent?: OrchestrationV2UserMessageInputIntent;
  assistantPhase?: OrchestrationV2AssistantMessagePhase;
  supersededReply?: boolean;
  forkSource?: { readonly threadId: ThreadId; readonly runId: RunId };
}

export interface ProposedPlan {
  id: OrchestrationProposedPlanId;
  historyOnly?: boolean;
  turnId: TurnId | null;
  planMarkdown: string;
  implementedAt: string | null;
  implementationThreadId: ThreadId | null;
  createdAt: string;
  updatedAt: string;
}

export interface TurnDiffFileChange {
  path: string;
  kind?: string | undefined;
  additions?: number | undefined;
  deletions?: number | undefined;
}

export interface TurnDiffSummary {
  turnId: TurnId;
  completedAt: string;
  status?: string | undefined;
  files: TurnDiffFileChange[];
  repositories?: ReadonlyArray<CheckpointDiffRepository> | undefined;
  checkpointRef?: CheckpointRef | undefined;
  assistantMessageId?: MessageId | undefined;
  checkpointTurnCount?: number | undefined;
}

export interface Project {
  repositoryIdentity?: RepositoryIdentity | null | undefined;
  id: ProjectId;
  environmentId?: EnvironmentId | undefined;
  name: string;
  title?: string;
  cwd: string;
  defaultModelSelection: ModelSelection | null;
  defaultThreadEnvMode?: ThreadEnvMode | null | undefined;
  faviconPath?: string | null | undefined;
  projectIcon?: ProjectIconOverride | null | undefined;
  expanded: boolean;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  scripts: ProjectScript[];
}

export interface Thread {
  goal?: OrchestrationV2ProviderGoal | null;
  /** Durable shell tags, used only for list visibility. */
  tags?: readonly string[];
  isSubagent?: boolean;
  /** A side chat: a hidden fork that lives in its parent's right panel, never in thread lists. */
  isSideChat?: boolean;
  /** Teammate home / look-around chat: hidden from thread lists. */
  isTeammate?: boolean;
  /** The thread that delegated this one, when it is a sub-thread. */
  parentThreadId?: ThreadId | null;
  delegatedFrom?: ScopedThreadRef | null | undefined;
  id: ThreadId;
  environmentId?: EnvironmentId | undefined;
  codexThreadId: string | null;
  projectId: ProjectId;
  title: string;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  session: ThreadSession | null;
  messages: ChatMessage[];
  /** Content known from the shell before the thread detail has loaded. */
  visibleItemCount?: number | undefined;
  /** Work and lifecycle state from the last synchronized shell row. */
  triageRevision?: string | undefined;
  proposedPlans: ProposedPlan[];
  error: string | null;
  usageLimit?: ThreadUsageLimit | null;
  createdAt: string;
  updatedAt?: string | undefined;
  latestTurn: OrchestrationLatestTurn | null;
  /** Background work from the owning environment's thread shell. */
  pendingBackgroundTasks?: ReadonlyArray<OrchestrationV2PendingBackgroundTask> | undefined;
  /** Current work from the thread shell, available before loading its conversation. */
  autoSettleDisabledAt?: string | null;
  sidebarWork?: {
    readonly pendingRequest?: { readonly approval: boolean; readonly createdAt: string } | null;
    readonly failed?: boolean;
    readonly running: boolean;
    readonly needsAttention: boolean;
    readonly lastSentAt: string | null;
    readonly lastCompletedAt: string | null;
  };
  lastVisitedAt?: string | undefined;
  archivedAt: string | null;
  settledOverride?: "settled" | "active" | null;
  settledAt?: string | null;
  unsettledAt?: string | null;
  snoozedUntil?: string | null;
  snoozedAt?: string | null;
  pinnedAt?: string | null;
  pinOrderKey?: string | null;
  activeOrderKey?: string | null;
  linkedPullRequest?: ThreadLinkedPullRequest | null;
  linkedIssue?: IssueRef | null;
  issueLinks?: readonly IssueLink[];
  pullRequests?: ThreadPullRequestLink[];
  titleRegeneration?: ThreadTitleRegeneration | null;
  handoff?: ThreadHandoffState;
  linkOrigin?: ThreadLinkOrigin;
  branch: string | null;
  worktreePath: string | null;
  turnDiffSummaries: TurnDiffSummary[];
  activities: OrchestrationThreadActivity[];
  queuedRuns?: QueuedRunItem[];
  activeRunId?: RunId | null;
  activeRunUserMessageId?: MessageId | null;
}

export interface ThreadSession {
  provider: ProviderKind;
  status: SessionPhase | "error" | "closed";
  activeTurnId?: TurnId | undefined;
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  orchestrationStatus: OrchestrationSessionStatus;
}
