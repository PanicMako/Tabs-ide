import { isTestChangedFile } from "@tabs/shared/changedFileKind";
import { useHideTestFilesStore } from "~/stores/hideTestFilesStore";
import { HideTestFilesToggle } from "../HideTestFilesToggle";
import { ReviewWorkflowPanel } from "./ReviewWorkflowPanel";
import { ReviewEvidencePanel } from "./ReviewEvidencePanel";
import { isPrimaryEnvironment } from "../../connection/environmentApiRegistry";
import { OrbitGroup } from "../ui/orbit-group";
import { openLink } from "../../browserLinkTarget";
import { cn } from "../../lib/utils";
import {
  ArrowLeft,
  ArrowUpDown,
  Copy as CopyIcon,
  ExternalLink as ExternalLinkIcon,
  BookOpen,
  Bot,
  CheckCircle2,
  Clock3,
  ChevronRight,
  Filter,
  GitCommit,
  FileDiff,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
} from "lucide-react";
import { AssistantBubbleIcon } from "../AssistantBubbleIcon";
import { formatRelativeTime } from "~/timestampFormat";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactElement } from "react";
import type {
  EnvironmentId,
  GitPullRequestAction,
  GitResolvedPullRequest,
  GitPullRequestReviewThread,
  GitPullRequestStackMembership,
  GitPullRequestStackHead,
  GitPullRequestStack,
  ProjectId,
  PullRequestInvolvement,
  PullRequestListFilters,
  PullRequestRef,
} from "@tabs/contracts";
import { PullRequestReviewThreadCard } from "./PullRequestReviewThreadCard";
import { PullRequestChecksView } from "./PullRequestChecksSummary";
import {
  PullRequestReviewersSection,
  PullRequestLabelsSection,
  PullRequestActivityView,
} from "./PullRequestMetadataControls";
import { PullRequestEditDialog } from "./PullRequestEditDialog";
import { PullRequestThreadIntegration } from "./PullRequestThreadIntegration";
import { PullRequestStackView } from "./PullRequestStackView";
import { environmentApi, environmentConfig } from "../../connection/environmentApiRegistry";
import { newCommandId } from "../../lib/utils";

import {
  gitAllPullRequestsQueryOptions,
  gitEnvironmentQueryOptions,
  gitResolvePullRequestQueryOptions,
  PULL_REQUEST_FIRST_PAGE,
} from "../../lib/gitReactQuery";
import { toGitUserFacingErrorMessage } from "../../lib/gitErrorMessages";
import { GitCheckingState } from "./GitCheckingState";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SegmentedControl } from "../ui/segmented-control";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "../ui/popover";
import { useStaggerIn } from "../agents/companion/designs/motion";
import type { ReactNode } from "react";
import { Switch } from "~/components/ui/switch";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Card, Select } from "./gitPrimitives";
import { useProjectGitState } from "../../state/scopedStateStore";
import { useGitApi, useGitScopeKey } from "./gitApiContext";
import ChatMarkdown from "../ChatMarkdown";
import { parseUnifiedDiff } from "./unifiedDiff";
import { useAtomValue } from "@effect/atom-react";
import { serverConfigAtom } from "../../state/settings";
import { useNavigate } from "@tanstack/react-router";
import { projectsAtom } from "../../state/threads";
import { tagVisibleThreadsAtom, threadTagVisibilityAtom } from "../../state/threadVisibility";
import { usePullRequestSuggestions } from "./usePullRequestSuggestions";
import { useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { PullRequestComposerTextarea } from "./PullRequestComposerTextarea";
import { HostPullRequestsPanel, isHostPullRequestProvider } from "./HostPullRequestsPanel";
import { PullRequestFilterBar } from "./PullRequestFilterBar";
import {
  parsePullRequestFilterSearch,
  PullRequestFilterSearch,
  pullRequestFilterScope,
  type PullRequestFilterScope,
} from "./PullRequestFilterSearch";
import { PullRequestReactionBar } from "./PullRequestReactionBar";
import { PullRequestLinkPreview } from "./PullRequestLinkPreview";
import {
  PullRequestChangeBreakdownStat,
  PullRequestChangeBreakdownTooltip,
  PullRequestDiffStat,
} from "./PullRequestChangeBreakdown";
import { resolvePullRequestLineCounts, type ChangeBreakdown } from "./changeBreakdownCounts";
import { PullRequestGuideTab } from "./PullRequestGuideTab";
import { useReviewGuide } from "./useReviewGuide";
import { pullRequestLinkTarget, pullRequestRefFromUrl } from "./pullRequestLinkTarget";
import { groupPullRequestRows } from "./pullRequestListGroups";
import { usePullRequestFilesViewed } from "./usePullRequestFilesViewed";
import { useLinkedThreadRefresh } from "../../hooks/useLinkedThreadRefresh";
import { countViewed } from "./pullRequestFilesViewed.logic";
import { Checkbox } from "../ui/checkbox";
import { findThreadsForPullRequest } from "@tabs/shared/threadPullRequests";
import { Details, Summary } from "../ui/disclosure";

interface PullRequestRow {
  n: number;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  branch: string;
  url: string;
  provider?:
    | "github"
    | "gitlab"
    | "azure-devops"
    | "bitbucket"
    | "forgejo"
    | "gitcafe"
    | "tanstack-source"
    | "cursor-origin"
    | "unknown";
  isDraft: boolean;
  author: string | null;
  labels: ReadonlyArray<{ name: string; color?: string | undefined }>;
  reviewDecision?: "approved" | "changes_requested" | "review_required";
  mergeability?: "mergeable" | "conflicting" | "unknown";
  checksState?: "passing" | "failing" | "pending";
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  reference?: PullRequestRef;
  autoMergeEnabled?: boolean;
  autoMergeMethod?: "merge" | "squash" | "rebase";
  stackMembership?: GitPullRequestStackMembership;
  stack?: GitPullRequestStack;
  /** Only the service's listing knows whether the reader's review was asked for. */
  viewerReviewRequested?: boolean;
}

function pullRequestRow(pr: GitResolvedPullRequest, branchName: string): PullRequestRow {
  return {
    n: pr.number,
    title: pr.title,
    state: pr.state ?? "open",
    branch: `${pr.headBranch ?? branchName} → ${pr.baseBranch ?? "main"}`,
    url: pr.url,
    ...(pr.provider ? { provider: pr.provider } : {}),
    isDraft: pr.isDraft ?? false,
    author: pr.author?.login ?? null,
    labels: pr.labels ?? [],
    ...(pr.reviewDecision ? { reviewDecision: pr.reviewDecision } : {}),
    ...(pr.mergeability ? { mergeability: pr.mergeability } : {}),
    ...(pr.checksState ? { checksState: pr.checksState } : {}),
    ...(pr.additions !== undefined ? { additions: pr.additions } : {}),
    ...(pr.deletions !== undefined ? { deletions: pr.deletions } : {}),
    ...(pr.changedFiles !== undefined ? { changedFiles: pr.changedFiles } : {}),
    ...(pr.autoMergeEnabled !== undefined ? { autoMergeEnabled: pr.autoMergeEnabled } : {}),
    ...(pr.autoMergeMethod ? { autoMergeMethod: pr.autoMergeMethod } : {}),
    ...(pr.stackMembership ? { stackMembership: pr.stackMembership } : {}),
    ...(pr.stack ? { stack: pr.stack } : {}),
  };
}

function formatPrErrorMessage(rawError: unknown): { message: string; details?: string } {
  if (!rawError) {
    return { message: "The pull-request provider returned an unknown error." };
  }
  let raw = "";
  if (rawError instanceof Error) {
    raw = rawError.message;
  } else if (typeof rawError === "object" && rawError !== null && "message" in rawError) {
    raw = String((rawError as { message: unknown }).message);
  } else {
    raw = String(rawError);
  }

  // Attempt to parse structured error JSON
  const jsonStart = raw.indexOf("{");
  const jsonEnd = raw.lastIndexOf("}");
  let detailStr = "";
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
      detailStr = String(parsed.detail || parsed.message || "");
    } catch {
      // not valid JSON
    }
  }

  const candidate = detailStr || raw;
  if (/no git remotes found/i.test(candidate)) {
    return {
      message: "No Git remotes configured for this repository.",
      ...(candidate !== "No Git remotes configured for this repository."
        ? { details: candidate }
        : {}),
    };
  }

  const failedMatch = candidate.match(/failed \([^)]+\),\s*(.+)$/i);
  if (failedMatch && failedMatch[1]) {
    return {
      message: failedMatch[1].trim(),
      details: candidate,
    };
  }

  const cleanMessage = candidate
    .replace(/^Server request failed:\s*/i, "")
    .replace(/^GitHub CLI command failed:\s*/i, "")
    .trim();

  return {
    message: cleanMessage || "The pull-request provider returned an unknown error.",
    ...(raw !== cleanMessage ? { details: raw } : {}),
  };
}

const REACTION_OPTIONS = [
  ["THUMBS_UP", "👍"],
  ["THUMBS_DOWN", "👎"],
  ["LAUGH", "😄"],
  ["HOORAY", "🎉"],
  ["CONFUSED", "😕"],
  ["HEART", "❤️"],
  ["ROCKET", "🚀"],
  ["EYES", "👀"],
] as const;

function formatProviderName(provider: PullRequestRow["provider"]): string {
  switch (provider) {
    case "github":
      return "GitHub";
    case "gitlab":
      return "GitLab";
    case "azure-devops":
      return "Azure DevOps";
    case "bitbucket":
      return "Bitbucket";
    case "forgejo":
      return "Forgejo";
    case "tanstack-source":
      return "TanStack Source";
    case "gitcafe":
      return "GitCafe";
    case "cursor-origin":
      return "Cursor Origin";
    default:
      return "provider";
  }
}

function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role='tab']"));
  const currentIndex = tabs.indexOf(document.activeElement as HTMLElement);
  if (currentIndex < 0 || tabs.length === 0) return;
  event.preventDefault();
  const nextIndex =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  tabs[nextIndex]?.focus();
  tabs[nextIndex]?.click();
}

function SecondaryActions({
  inPopover,
  number,
  children,
}: {
  inPopover: boolean;
  number: number;
  children: ReactNode;
}) {
  if (!inPopover) return <>{children}</>;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={`More actions for pull request ${number}`}
          />
        }
      >
        <MoreHorizontal size={16} />
      </PopoverTrigger>
      <PopoverPopup align="end" viewportClassName="p-2">
        <PopoverTitle className="sr-only">Pull request {number} actions</PopoverTitle>
        <div className="flex flex-col items-stretch gap-1 [&>button]:justify-start">{children}</div>
      </PopoverPopup>
    </Popover>
  );
}

function GitPRsPanel({
  cwd,
  environmentId,
  projectId,
  filterScope,
  branchName,
  onOpenCreatePR,
  compact = false,
}: {
  cwd: string;
  environmentId?: string | undefined;
  projectId?: ProjectId | undefined;
  filterScope: PullRequestFilterScope | null;
  branchName: string;
  onOpenCreatePR: () => void;
  compact?: boolean;
}) {
  const api = useGitApi();
  // The redesigned side panel lists pull requests as quiet single rows with a compact header.
  const redesigned = compact;
  const DetailTabs = compact ? OrbitGroup : "div";
  const threads = useAtomValue(tagVisibleThreadsAtom);
  const visibility = useAtomValue(threadTagVisibilityAtom);
  const primaryConfig = useAtomValue(serverConfigAtom);
  const selectedEnvironmentConfig =
    environmentId && environmentId !== primaryConfig?.environment.environmentId
      ? environmentConfig(environmentId)
      : primaryConfig;
  const reviewGuidesEnabled = selectedEnvironmentConfig?.settings.reviewGuidesEnabled === true;
  const navigate = useNavigate();
  const [gitState, setGitState] = useProjectGitState(useGitScopeKey());
  const viewMode = gitState.prViewMode;
  const setViewMode = useCallback(
    (mode: "branch" | "all") => {
      setGitState({ prViewMode: mode });
    },
    [setGitState],
  );

  const filterState = gitState.prFilter;
  const setFilterState = useCallback(
    (f: "all" | "open" | "merged" | "closed") => {
      setGitState({ prFilter: f });
    },
    [setGitState],
  );

  const [mergePr, setMergePr] = useState<PullRequestRow | null>(null);
  const [editPr, setEditPr] = useState<{
    number: number;
    title: string;
    body: string;
  } | null>(null);
  const [mergeIntent, setMergeIntent] = useState<"merge" | "auto_merge">("merge");
  const [mergeMethod, setMergeMethod] = useState<"squash" | "merge" | "rebase">("squash");
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [expandedPrNumber, setExpandedPrNumber] = useState<number | null>(null);
  const [openedPr, setOpenedPr] = useState<PullRequestRow | null>(null);
  const panelRoot = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const listPosition = useRef<{ number: number; scrollTop: number } | null>(null);
  // A row's detail is read once the pointer or focus has rested on it for a moment, so opening
  // it paints from what was already fetched. Passing over rows asks the host nothing.
  const queryClient = useQueryClient();
  const intentTimer = useRef<number | undefined>(undefined);
  const prefetchOnIntent = useCallback(
    (number: number | null) => {
      window.clearTimeout(intentTimer.current);
      if (number === null || !cwd) return;
      intentTimer.current = window.setTimeout(() => {
        void queryClient.prefetchQuery(
          gitResolvePullRequestQueryOptions({
            cwd,
            reference: String(number),
            environmentId,
          }),
        );
      }, 150);
    },
    [cwd, environmentId, queryClient],
  );
  useEffect(() => () => window.clearTimeout(intentTimer.current), []);
  const [detailTab, setDetailTab] = useState<
    "summary" | "code" | "guide" | "evidence" | "checks" | "commits" | "activity"
  >("summary");
  useEffect(() => {
    if (!reviewGuidesEnabled && detailTab === "guide") setDetailTab("summary");
  }, [detailTab, reviewGuidesEnabled]);
  const hideTestFiles = useHideTestFilesStore((state) => state.hidden);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [actionBody, setActionBody] = useState("");
  const [reviewedRevision, setReviewedRevision] = useState<{ scope: string; head: string }>();
  const [reviewerInput, setReviewerInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [inlineLine, setInlineLine] = useState("");
  const [inlineSide, setInlineSide] = useState<"left" | "right">("right");
  const [inlineBody, setInlineBody] = useState("");
  const [replyThreadId, setReplyThreadId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const inlineSpeech = useTextFieldSpeech({
    scope: JSON.stringify([
      environmentId,
      projectId,
      cwd,
      expandedPrNumber,
      selectedFilePath,
      inlineLine,
      inlineSide,
    ]),
    label: "inline review comment",
    text: inlineBody,
    onTextChange: setInlineBody,
    disabled: pendingAction !== null,
    maxLength: 100_000,
  });
  const [listLimit, setListLimit] = useState(PULL_REQUEST_FIRST_PAGE);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const submitSearch = (value: string) => {
    setListLimit(PULL_REQUEST_FIRST_PAGE);
    setSearchQuery(value.trim());
  };
  const parsedSearch = parsePullRequestFilterSearch(searchQuery);
  const exactSearchNumber = viewMode === "all" ? parsedSearch.reference : undefined;
  const searchText = parsedSearch.filters && !projectId ? searchQuery : (parsedSearch.text ?? "");
  const [fileSearchQuery, setFileSearchQuery] = useState("");
  const [fileSortMode, setFileSortMode] = useState<"path" | "additions" | "deletions" | "status">(
    "path",
  );

  // Query 1: Branch PR query
  const branchPrQuery = useQuery(
    gitResolvePullRequestQueryOptions({
      cwd: cwd || null,
      reference: branchName || null,
      environmentId,
    }),
  );

  // Query 2: Repository PRs query (supports state filter for past merged/closed PRs)
  const allPrsQuery = useQuery(
    gitAllPullRequestsQueryOptions(cwd || null, filterState, environmentId, listLimit, searchText),
  );
  const exactSearchQuery = useQuery(
    gitResolvePullRequestQueryOptions({
      cwd: cwd || null,
      reference: exactSearchNumber === undefined ? null : String(exactSearchNumber),
      environmentId,
    }),
  );
  const detailQuery = useQuery(
    gitResolvePullRequestQueryOptions({
      cwd: cwd || null,
      reference: expandedPrNumber === null ? null : String(expandedPrNumber),
      environmentId,
    }),
  );

  const reviewScope = JSON.stringify([environmentId, projectId, cwd, expandedPrNumber]);
  const displayedReview = detailQuery.data?.pullRequest;
  const githubReview =
    detailQuery.data?.capabilities?.provider === "github" || displayedReview?.provider === "github";
  const displayedReviewHead =
    githubReview && displayedReview?.number === expandedPrNumber
      ? displayedReview.headSha
      : undefined;
  const pinnedReviewHead =
    reviewedRevision?.scope === reviewScope ? reviewedRevision.head : undefined;
  const reviewHeadChanged =
    githubReview && pinnedReviewHead !== undefined && pinnedReviewHead !== displayedReviewHead;
  const reviewHeadUnavailable = githubReview && displayedReviewHead === undefined;
  const rememberReviewHead = useCallback(() => {
    if (displayedReviewHead !== undefined) {
      setReviewedRevision((current) =>
        current?.scope === reviewScope
          ? current
          : { scope: reviewScope, head: displayedReviewHead },
      );
    }
  }, [displayedReviewHead, reviewScope]);
  useEffect(() => {
    if (detailTab === "code") rememberReviewHead();
  }, [detailTab, rememberReviewHead]);
  const updateReviewBody = (text: string) => {
    rememberReviewHead();
    setActionBody(text);
  };
  const reviewSpeech = useTextFieldSpeech({
    scope: reviewScope,
    label: "pull request review feedback",
    text: actionBody,
    onTextChange: updateReviewBody,
    disabled: pendingAction !== null,
    maxLength: 100_000,
  });

  // Host reads are scoped to the owning project, including when the panel shows a worktree.
  const panelProjectId = projectId ?? null;

  // T3's list filters: who the pull request involves, and a few facets of its review state. The
  // host reads these as a search, so they are answered by the pull request service's own list
  // (which the plain listing below cannot narrow) and only while one is switched on; the plain
  // listing stays the default because it is the quicker read.
  const [involvement, setInvolvement] = useState<PullRequestInvolvement>("all");
  const [facetFilters, setFacetFilters] = useState<PullRequestListFilters>({});
  const filtersActive = involvement !== "all" || Object.keys(facetFilters).length > 0;
  const activeFilters = { ...facetFilters, ...parsedSearch.filters };
  const serviceListActive =
    viewMode === "all" &&
    exactSearchNumber === undefined &&
    (filtersActive || parsedSearch.filters !== undefined) &&
    panelProjectId !== null;
  const serviceListQuery = useQuery({
    queryKey: [
      "git",
      "service-pull-requests",
      environmentId ?? "local",
      panelProjectId,
      filterState,
      involvement,
      activeFilters,
      listLimit,
      searchText,
    ],
    enabled: serviceListActive && api !== null,
    queryFn: () =>
      api!.pullRequests.list({
        state: filterState,
        involvement,
        ...(Object.keys(activeFilters).length > 0 ? { filters: activeFilters } : {}),
        projectId: panelProjectId!,
        limit: Math.min(listLimit, 100),
        ...(searchText ? { query: searchText } : {}),
      }),
    placeholderData: (previous) => previous,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const openPullRequestUrl = detailQuery.data?.pullRequest?.url ?? null;
  const linkedThreadReference = useMemo(() => {
    if (expandedPrNumber === null || openPullRequestUrl === null) return null;
    const listed = serviceListQuery.data?.entries.find((entry) => entry.url === openPullRequestUrl);
    return listed
      ? {
          projectId: listed.projectId,
          host: listed.host,
          repository: listed.repository,
          number: listed.number,
        }
      : pullRequestRefFromUrl(panelProjectId, openPullRequestUrl, expandedPrNumber);
  }, [expandedPrNumber, openPullRequestUrl, panelProjectId, serviceListQuery.data]);
  const linkedThreadsEnabled =
    api !== null && linkedThreadReference !== null && detailTab === "summary";
  const linkedThreads = useQuery({
    queryKey: [
      "environment",
      environmentId ?? "primary",
      "git",
      "pull-request-linked-threads",
      linkedThreadReference,
    ],
    queryFn: () => api!.pullRequests.linkedThreads(linkedThreadReference!),
    enabled: linkedThreadsEnabled,
    retry: false,
  });
  useLinkedThreadRefresh(api, linkedThreadsEnabled, linkedThreads.refetch);
  const loadedState = detailQuery.isPlaceholderData
    ? undefined
    : detailQuery.data?.pullRequest?.state;
  const loadedDraft = detailQuery.data?.pullRequest?.isDraft;
  useEffect(() => {
    if (!api || !linkedThreadReference || !loadedState) return;
    // The hosted sync worker rechecks the state against the forge before updating any threads.
    void api.pullRequests
      .reportState?.({
        reference: linkedThreadReference,
        state: loadedState,
        ...(loadedDraft === undefined ? {} : { isDraft: loadedDraft }),
      })
      .catch(() => undefined);
  }, [api, linkedThreadReference, loadedState, loadedDraft]);
  const suggestionTarget = (() => {
    try {
      if (openPullRequestUrl === null) return { host: undefined, repository: "" };
      const parsed = new URL(openPullRequestUrl);
      return {
        host: parsed.hostname,
        repository: parsed.pathname.replace(/^\//, "").split(/\/pulls?\//)[0] ?? "",
      };
    } catch {
      return { host: undefined, repository: "" };
    }
  })();
  const suggestions = usePullRequestSuggestions(
    {
      api,
      projectId: panelProjectId,
      repository: suggestionTarget.repository,
      host: suggestionTarget.host,
    },
    expandedPrNumber,
  );
  // Where a reaction on the open pull request is saved. Null leaves reactions read-only.
  const reactionRef: PullRequestRef | null =
    panelProjectId !== null && expandedPrNumber !== null && suggestionTarget.repository
      ? {
          projectId: panelProjectId,
          repository: suggestionTarget.repository,
          number: expandedPrNumber,
          ...(suggestionTarget.host ? { host: suggestionTarget.host } : {}),
        }
      : null;
  // Links to this repository's own pull requests show a card on hover.
  const decorateLink = useCallback(
    (href: string, link: ReactElement) => {
      const target = pullRequestLinkTarget(href, {
        projectId: panelProjectId,
        repository: suggestionTarget.repository,
        ...(suggestionTarget.host ? { host: suggestionTarget.host } : {}),
      });
      return target === null ? null : (
        <PullRequestLinkPreview link={link} reference={target} environmentId={environmentId} />
      );
    },
    [panelProjectId, suggestionTarget.repository, suggestionTarget.host, environmentId],
  );
  // The review guide is read only while its tab is open.
  const reviewGuide = useReviewGuide({
    api,
    reference: reactionRef,
    enabled: reviewGuidesEnabled && detailTab === "guide",
  });
  // "Viewed" ticks live with the host, per pull request, so they follow the reader across
  // devices; only the open pull request's Code tab asks for them.
  const filesViewed = usePullRequestFilesViewed({
    api,
    reference:
      panelProjectId !== null && expandedPrNumber !== null && suggestionTarget.repository
        ? {
            projectId: panelProjectId,
            repository: suggestionTarget.repository,
            number: expandedPrNumber,
            ...(suggestionTarget.host ? { host: suggestionTarget.host } : {}),
          }
        : null,
    enabled: detailTab === "code" && detailQuery.data?.pullRequest?.provider !== "gitlab",
  });
  const handleFixInThread = useCallback(
    (thread: GitPullRequestReviewThread) => {
      const firstComment = thread.comments[0]?.body ?? "";
      const prompt = `Please fix the issue identified in this pull request review comment on ${thread.path} line ${thread.line}:\n\n> ${firstComment}`;
      void navigator.clipboard?.writeText(prompt);
      const pr = detailQuery.data?.pullRequest;
      if (pr) {
        const linked = findThreadsForPullRequest(threads, {
          number: pr.number,
          url: pr.url,
        });
        const target = linked[0];
        if (target) {
          if (target.environmentId) {
            void navigate({
              to: "/$environmentId/$threadId",
              params: {
                environmentId: target.environmentId,
                threadId: target.id,
              },
            });
            return;
          } else {
            void navigate({
              to: "/$threadId",
              params: { threadId: target.id },
            });
            return;
          }
        }
      }
      void navigate({ to: "/" });
    },
    [detailQuery.data?.pullRequest, threads, navigate],
  );

  const activeQuery =
    viewMode === "branch"
      ? branchPrQuery
      : exactSearchNumber !== undefined
        ? exactSearchQuery
        : serviceListActive
          ? serviceListQuery
          : allPrsQuery;
  // Only the plain queries know what a host supports; the filtered list is an answer, not a host.
  const capabilities = (viewMode === "branch" ? branchPrQuery : allPrsQuery).data?.capabilities;

  const supportsAction = useCallback(
    (action: GitPullRequestAction) =>
      capabilities ? capabilities.actions.includes(action) : action !== "request_changes",
    [capabilities],
  );
  const branchHasNoPullRequest =
    (viewMode === "branch" || exactSearchNumber !== undefined) &&
    activeQuery.error instanceof Error &&
    /pull request not found|no pull requests? found|no pull request associated/i.test(
      activeQuery.error.message,
    );
  const loading = activeQuery.isLoading;

  const prs = useMemo<PullRequestRow[]>(() => {
    if (viewMode === "branch" || exactSearchNumber !== undefined) {
      const pr = (viewMode === "branch" ? branchPrQuery : exactSearchQuery).data?.pullRequest;
      if (!pr) return [];
      return [pullRequestRow(pr, branchName)];
    } else {
      const serviceRows: PullRequestRow[] | null = serviceListActive
        ? (serviceListQuery.data?.entries ?? []).map((entry) => ({
            n: entry.number,
            title: entry.title,
            state: entry.state,
            branch: `${entry.headBranch} → ${entry.baseBranch}`,
            url: entry.url,
            provider: entry.provider,
            reference: {
              projectId: entry.projectId,
              repository: entry.repository,
              host: entry.host,
              number: entry.number,
            },
            isDraft: entry.isDraft,
            author: entry.author?.login ?? null,
            labels: entry.labels.map((label) => ({
              name: label.name,
              ...(label.color ? { color: label.color } : {}),
            })),
            ...(entry.reviewDecision
              ? {
                  reviewDecision: entry.reviewDecision.replaceAll("-", "_") as
                    | "approved"
                    | "changes_requested"
                    | "review_required",
                }
              : {}),
            mergeability: entry.mergeability,
            viewerReviewRequested: entry.viewerReviewRequested,
            ...(entry.checksState ? { checksState: entry.checksState } : {}),
            ...(entry.additions > 0 ? { additions: entry.additions } : {}),
            ...(entry.deletions > 0 ? { deletions: entry.deletions } : {}),
          }))
        : null;
      if (serviceRows !== null) return serviceRows;
      const list = allPrsQuery.data?.pullRequests || [];
      const mapped = list.map((pr) => pullRequestRow(pr, branchName));
      if (!searchText) return mapped;
      const q = searchText.toLowerCase();
      return mapped.filter((pr) => {
        if (
          pr.title.toLowerCase().includes(q) ||
          pr.branch.toLowerCase().includes(q) ||
          String(pr.n).includes(q) ||
          `#${pr.n}`.includes(q)
        ) {
          return true;
        }
        const prThreads = findThreadsForPullRequest(threads, { number: pr.n, url: pr.url });
        return prThreads.some(
          (t) => t.title.toLowerCase().includes(q) || t.id.toLowerCase().includes(q),
        );
      });
    }
  }, [
    viewMode,
    branchPrQuery.data,
    exactSearchNumber,
    exactSearchQuery.data,
    allPrsQuery.data,
    serviceListActive,
    serviceListQuery.data,
    branchName,
    searchText,
    threads,
  ]);

  // Grouped by involvement only in the repository-wide list: "This branch" is one row.
  const viewerLogin =
    useQuery(gitEnvironmentQueryOptions(cwd || null, environmentId)).data?.gitHub.activeLogin ??
    null;
  const resolvedPr = detailQuery.data?.pullRequest;
  const visiblePr = prs.find((pr) => pr.n === expandedPrNumber);
  const detailPage = expandedPrNumber !== null && (!compact || visiblePr !== undefined);
  const focusedPr = compact
    ? visiblePr
    : resolvedPr && resolvedPr.number === expandedPrNumber
      ? pullRequestRow(resolvedPr, branchName)
      : (visiblePr ?? openedPr ?? undefined);

  const openPullRequest = (number: number) => {
    const row = prs.find((pr) => pr.n === number);
    if (!compact && expandedPrNumber === null) {
      listPosition.current = {
        number,
        scrollTop: panelRoot.current?.closest(".git-content-scroll")?.scrollTop ?? 0,
      };
    }
    setOpenedPr(row ?? null);
    setExpandedPrNumber(number);
    setDetailTab("summary");
    setSelectedFilePath(null);
  };

  useLayoutEffect(() => {
    const panel = panelRoot.current;
    if (compact || !panel) return;
    const scroll = panel.closest(".git-content-scroll");
    if (expandedPrNumber !== null) {
      if (scroll) scroll.scrollTop = 0;
      backButton.current?.focus({ preventScroll: true });
    } else if (listPosition.current) {
      const { scrollTop, number } = listPosition.current;
      listPosition.current = null;
      if (scroll) scroll.scrollTop = scrollTop;
      const target = panel.querySelector<HTMLButtonElement>(`[data-open-pull-request="${number}"]`);
      (target ?? panel).focus({ preventScroll: true });
    }
  }, [compact, expandedPrNumber]);
  const prList = useRef<HTMLDivElement>(null);
  useStaggerIn(
    prList,
    ".pr-row, .pr-page",
    `${viewMode}:${filterState}:${prs.length}:${prs[0]?.n ?? 0}:${detailPage ? expandedPrNumber : "list"}`,
    { y: 8, stagger: 0.025 },
  );
  const groupedPrs = useMemo(
    () =>
      viewMode === "all" && involvement === "all"
        ? groupPullRequestRows(prs, viewerLogin)
        : groupPullRequestRows(prs, null),
    [prs, viewMode, involvement, viewerLogin],
  );

  const mutatePullRequest = async (
    reference: number,
    action: GitPullRequestAction,
    body?: string,
    value?: string,
    inline?: {
      path?: string;
      line?: number;
      side?: "left" | "right";
      threadId?: string;
      subjectId?: string;
      reaction?: (typeof REACTION_OPTIONS)[number][0];
      expectedHeadSha?: string | undefined;
    },
    title?: string,
    stackParams?: {
      stackNumber?: number | undefined;
      expectedStackHeads?: ReadonlyArray<GitPullRequestStackHead> | undefined;
      mergeMethod?: "merge" | "squash" | "rebase" | undefined;
    },
  ) => {
    if (!api) return false;
    const expectedHeadSha = inline?.expectedHeadSha;
    setPendingAction(action);
    try {
      await api.git.mutatePullRequest({
        cwd,
        reference: String(reference),
        action,
        ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
        ...(action === "merge" || action === "enable_auto_merge"
          ? { mergeMethod, ...(action === "merge" ? { deleteBranch } : {}) }
          : {}),
        ...(action === "stack_merge"
          ? {
              stackNumber: stackParams?.stackNumber,
              expectedStackHeads: stackParams?.expectedStackHeads,
              mergeMethod: stackParams?.mergeMethod ?? mergeMethod,
            }
          : {}),
        ...(action === "stack_rebase"
          ? {
              stackNumber: stackParams?.stackNumber,
              expectedStackHeads: stackParams?.expectedStackHeads,
            }
          : {}),
        ...(body !== undefined ? { body } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(value !== undefined ? { value } : {}),
        ...(inline?.path ? { path: inline.path } : {}),
        ...(inline?.line ? { line: inline.line } : {}),
        ...(inline?.side ? { side: inline.side } : {}),
        ...(inline?.threadId ? { threadId: inline.threadId } : {}),
        ...(inline?.subjectId ? { subjectId: inline.subjectId } : {}),
        ...(inline?.reaction ? { reaction: inline.reaction } : {}),
      });
      await Promise.all([branchPrQuery.refetch(), allPrsQuery.refetch(), detailQuery.refetch()]);
      toastManager.add({
        type: "success",
        title:
          action === "request_changes"
            ? "Changes requested"
            : `Pull request ${action.replaceAll("_", " ")} succeeded`,
      });
      return true;
    } catch (error) {
      if (expectedHeadSha !== undefined) void detailQuery.refetch();
      toastManager.add({
        type: "error",
        title: `Pull request ${action.replaceAll("_", " ")} failed`,
        description: toGitUserFacingErrorMessage(error),
      });
      return false;
    } finally {
      setPendingAction(null);
    }
  };

  const submitReviewFeedback = async (
    number: number,
    action: "comment" | "approve" | "request_changes",
  ) => {
    const verdict = action !== "comment";
    if (verdict && (reviewHeadChanged || reviewHeadUnavailable)) return;
    const expectedHeadSha = verdict ? (pinnedReviewHead ?? displayedReviewHead) : undefined;
    const text = (await reviewSpeech.finish())?.trim();
    if (text === undefined || (!text && action !== "approve")) return;
    if (await mutatePullRequest(number, action, text, undefined, { expectedHeadSha })) {
      setActionBody("");
      if (verdict) setReviewedRevision(undefined);
    }
  };

  const submitInlineReviewComment = async (number: number, path: string) => {
    if (reviewHeadChanged || reviewHeadUnavailable) return;
    const expectedHeadSha = pinnedReviewHead ?? displayedReviewHead;
    const line = Number(inlineLine);
    if (!Number.isSafeInteger(line) || line <= 0) return;
    const body = (await inlineSpeech.finish())?.trim();
    if (!body) return;
    if (
      await mutatePullRequest(number, "inline_comment", body, undefined, {
        path,
        line,
        side: inlineSide,
        expectedHeadSha,
      })
    ) {
      setInlineBody("");
      setInlineLine("");
    }
  };

  const handleConfirmMerge = async () => {
    if (!mergePr) return;
    const action = mergeIntent === "auto_merge" ? "enable_auto_merge" : "merge";
    if (await mutatePullRequest(mergePr.n, action)) setMergePr(null);
  };

  const groups = detailPage ? groupPullRequestRows(focusedPr ? [focusedPr] : [], null) : groupedPrs;
  const returnToList = (
    <Button
      ref={backButton}
      type="button"
      size="sm"
      variant="ghost"
      onClick={() => setExpandedPrNumber(null)}
    >
      <ArrowLeft aria-hidden="true" />
      Back to pull requests
    </Button>
  );

  const activeFilterCount = Object.keys(facetFilters).length + Number(involvement !== "all");
  const filters =
    viewMode === "all" && panelProjectId !== null ? (
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              className={compact ? "pr-filter-button" : "git-pr-filter-button"}
              data-active={filtersActive}
              aria-label={
                filtersActive
                  ? `Filter pull requests, ${activeFilterCount} active`
                  : "Filter pull requests"
              }
            />
          }
        >
          <Filter size={13} aria-hidden="true" />
          Filters
          {filtersActive ? (
            <span className="pr-filter-count" aria-hidden="true">
              {activeFilterCount}
            </span>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup align="end" className={compact ? "pr-filter-popup" : "git-pr-filter-popup"}>
          <PopoverTitle className={compact ? "sr-only" : "mb-3"}>Filter pull requests</PopoverTitle>
          <PullRequestFilterBar
            involvement={involvement}
            onInvolvement={(next) => {
              setListLimit(PULL_REQUEST_FIRST_PAGE);
              setInvolvement(next);
            }}
            neutral={!compact}
            filters={facetFilters}
            onFilters={(next) => {
              setListLimit(PULL_REQUEST_FIRST_PAGE);
              setFacetFilters(next);
            }}
          />
        </PopoverPopup>
      </Popover>
    ) : null;

  return (
    <div
      ref={panelRoot}
      tabIndex={-1}
      className={compact ? "companion-pr-list" : "min-w-0 space-y-3 outline-none"}
    >
      {/* Top Controls Toolbar: Segmented View Selector, State Filters & Create PR Button */}
      {detailPage ? null : redesigned ? (
        <div className="pr-head">
          <div className="pr-head-row">
            <div className="cd-seg" role="group" aria-label="Pull request scope">
              <button
                type="button"
                aria-pressed={viewMode === "branch"}
                title={`Pull request for ${branchName}`}
                onClick={() => setViewMode("branch")}
              >
                This branch
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "all"}
                onClick={() => setViewMode("all")}
              >
                Repository
              </button>
            </div>
            {viewMode === "all" ? (
              <div className="cd-seg" role="group" aria-label="Pull request state">
                {(["all", "open", "merged", "closed"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={filterState === value}
                    onClick={() => setFilterState(value)}
                  >
                    {value === "all" ? "All" : value[0]!.toUpperCase() + value.slice(1)}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="pr-head-end">
              {filters}
              {capabilities?.create !== false ? (
                <button type="button" className="sl-primary pr-new" onClick={onOpenCreatePR}>
                  <Plus size={13} aria-hidden="true" />
                  New PR
                </button>
              ) : null}
            </div>
          </div>
          {viewMode === "all" && (capabilities?.search || filterScope) ? (
            <div className="pr-head-row">
              <form
                role="search"
                aria-label="Search pull requests"
                className="sl-search pr-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitSearch(searchInput);
                }}
              >
                <Search size={14} aria-hidden="true" />
                <PullRequestFilterSearch
                  api={api}
                  environmentId={environmentId}
                  scope={filterScope}
                  value={searchInput}
                  onValueChange={setSearchInput}
                  onSelect={submitSearch}
                  placeholder="Search title, author:, label:, or #number"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    className="pr-search-clear"
                    onClick={() => {
                      setSearchInput("");
                      setSearchQuery("");
                    }}
                  >
                    Clear
                  </button>
                ) : null}
              </form>
            </div>
          ) : null}
        </div>
      ) : (
        <header className="git-pr-index">
          <div className="git-pr-index-heading">
            <h2>Pull requests</h2>
            {capabilities?.create !== false ? (
              <Button size="sm" onClick={onOpenCreatePR}>
                <Plus aria-hidden="true" />
                Create pull request
              </Button>
            ) : null}
          </div>
          <div className="git-pr-toolbar">
            <SegmentedControl
              size="sm"
              className="git-pr-segments"
              aria-label="Pull request scope"
              value={viewMode}
              onValueChange={setViewMode}
              options={[
                { value: "branch", label: "This branch" },
                { value: "all", label: "All repository PRs" },
              ]}
            />
            {viewMode === "all" ? (
              <SegmentedControl
                size="sm"
                className="git-pr-segments"
                aria-label="Pull request state"
                value={filterState}
                onValueChange={setFilterState}
                options={(["all", "open", "merged", "closed"] as const).map((value) => ({
                  value,
                  label: value === "all" ? "All" : value[0]!.toUpperCase() + value.slice(1),
                }))}
              />
            ) : null}
            {viewMode === "all" && (capabilities?.search || filterScope) ? (
              <form
                role="search"
                aria-label="Search pull requests"
                className="git-pr-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitSearch(searchInput);
                }}
              >
                <Search size={15} aria-hidden="true" />
                <PullRequestFilterSearch
                  api={api}
                  environmentId={environmentId}
                  scope={filterScope}
                  value={searchInput}
                  onValueChange={setSearchInput}
                  onSelect={submitSearch}
                  placeholder="Search title, author:, label:, or #number"
                />
                {searchQuery ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setSearchInput("");
                      submitSearch("");
                    }}
                  >
                    Clear
                  </Button>
                ) : null}
                <Button type="submit" size="xs" variant="ghost">
                  Search
                </Button>
              </form>
            ) : null}
            {filters}
          </div>
        </header>
      )}

      {detailPage && !focusedPr ? (
        <section aria-label={`Pull request #${expandedPrNumber}`} className="space-y-4">
          {returnToList}
          {detailQuery.isError ? (
            <div role="alert" className="space-y-2">
              <p className="text-sm text-destructive">
                {formatPrErrorMessage(detailQuery.error).message}
              </p>
              <Button size="sm" variant="outline" onClick={() => void detailQuery.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <GitCheckingState message={`Loading pull request #${expandedPrNumber}…`} size={24} />
          )}
        </section>
      ) : !detailPage && activeQuery.isError && !branchHasNoPullRequest ? (
        <div role="alert">
          <Card className="border-destructive/40 bg-destructive/5 p-6 text-center">
            <GitPullRequest className="mx-auto mb-2 text-destructive" size={28} />
            <p className="text-sm font-medium text-foreground">Unable to load pull requests</p>
            {(() => {
              const formatted = formatPrErrorMessage(activeQuery.error);
              return (
                <div className="mx-auto mt-2 max-w-xl text-center">
                  <p className="text-xs text-muted-foreground break-words [overflow-wrap:anywhere] leading-relaxed">
                    {formatted.message}
                  </p>
                  {formatted.details && formatted.details !== formatted.message ? (
                    <Details className="mt-2 text-left">
                      <Summary className="cursor-pointer text-[11px] text-muted-foreground/75 hover:text-foreground">
                        Technical details
                      </Summary>
                      <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[10px] text-muted-foreground whitespace-pre-wrap break-all">
                        {formatted.details}
                      </pre>
                    </Details>
                  ) : null}
                </div>
              );
            })()}
            <Button
              className="mt-4"
              size="sm"
              variant="outline"
              onClick={() => activeQuery.refetch()}
            >
              Retry
            </Button>
          </Card>
        </div>
      ) : !detailPage && loading ? (
        <GitCheckingState
          message={
            viewMode === "branch"
              ? `Loading pull request for ${branchName}…`
              : `Loading repository pull requests (${filterState})…`
          }
          size={36}
        />
      ) : !detailPage && prs.length === 0 ? (
        <Card className="p-8 text-center bg-card/40 border-dashed">
          <GitPullRequest className="mx-auto mb-2 text-muted-foreground/70" size={28} />
          <p className="text-sm font-medium text-foreground mb-1">
            {viewMode === "branch"
              ? `No pull requests for ${branchName}`
              : exactSearchNumber !== undefined
                ? `Pull request #${exactSearchNumber} was not found`
                : `No ${filterState === "all" ? "" : filterState + " "}pull requests in this repository`}
          </p>
          <p className="text-xs text-muted-foreground/70 mb-4 max-w-sm mx-auto">
            {viewMode === "branch"
              ? "Push your branch and open a pull request to request feedback and merge changes."
              : `There are currently no matching ${filterState === "all" ? "" : filterState + " "}pull requests in this repository.`}
          </p>
          <Button size="sm" onClick={onOpenCreatePR}>
            Create pull request
          </Button>
        </Card>
      ) : (
        <div ref={prList} className={compact || detailPage ? "space-y-2.5" : "git-pr-results"}>
          {groups.map((group) => (
            <Fragment key={group.key}>
              {group.label && !detailPage ? (
                <div className="flex items-center gap-2 px-1 pt-1 text-[11px] font-medium text-muted-foreground">
                  <h3>{group.label}</h3>
                  <span className="tabular-nums text-muted-foreground/70">{group.rows.length}</span>
                  <span className="h-px min-w-2 flex-1 bg-border/60" aria-hidden="true" />
                </div>
              ) : null}
              {group.rows.map((pr) => {
                const resolved = expandedPrNumber === pr.n ? detailQuery.data?.pullRequest : null;
                const breakdownReference =
                  pr.reference ??
                  pullRequestRefFromUrl(panelProjectId, resolved?.url || pr.url, pr.n);
                const changedFiles = resolved?.changedFiles ?? pr.changedFiles;
                const { additions, deletions, breakdown } = resolvePullRequestLineCounts(
                  resolved?.files,
                  changedFiles,
                  {
                    additions: resolved?.additions ?? pr.additions,
                    deletions: resolved?.deletions ?? pr.deletions,
                  },
                );
                const actions = (
                  <div className={compact ? "companion-pr-actions" : "git-pr-actions"}>
                    {(() => {
                      const linkedThreads = findThreadsForPullRequest(threads, {
                        number: pr.n,
                        url: pr.url,
                      }).filter((t) => !environmentId || t.environmentId === environmentId);
                      if ((!compact && !detailPage) || linkedThreads.length === 0) return null;
                      return (
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1.5 text-xs text-foreground border-primary/30 bg-primary/5 hover:bg-primary/10 h-7 px-2 shrink-0"
                          title={
                            linkedThreads.length === 1
                              ? `Open linked agent thread: ${linkedThreads[0]!.title}`
                              : `${linkedThreads.length} linked agent threads`
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            const target = linkedThreads[0]!;
                            if (target.environmentId) {
                              void navigate({
                                to: "/$environmentId/$threadId",
                                params: {
                                  environmentId: target.environmentId,
                                  threadId: target.id,
                                },
                              });
                            } else {
                              void navigate({
                                to: "/$threadId",
                                params: { threadId: target.id },
                              });
                            }
                          }}
                        >
                          <Bot className="size-3.5 shrink-0" />
                          <span className="truncate max-w-32">
                            {linkedThreads.length === 1
                              ? linkedThreads[0]!.title
                              : `${linkedThreads.length} threads`}
                          </span>
                        </Button>
                      );
                    })()}
                    {!redesigned && !detailPage && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-open-pull-request={pr.n}
                        aria-describedby={`git-pr-title-${pr.n}`}
                        onClick={() => openPullRequest(pr.n)}
                      >
                        <ChevronRight aria-hidden="true" />
                        Details
                      </Button>
                    )}
                    {(compact || detailPage) &&
                      pr.state === "open" &&
                      !pr.isDraft &&
                      supportsAction("merge") && (
                        <Button
                          size="sm"
                          disabled={
                            pr.mergeability === "conflicting" || pr.checksState === "failing"
                          }
                          title={
                            pr.mergeability === "conflicting"
                              ? "Resolve merge conflicts before merging"
                              : pr.checksState === "failing"
                                ? "Fix failing checks before merging"
                                : undefined
                          }
                          onClick={() => {
                            setMergeIntent("merge");
                            const methods = capabilities?.mergeMethods ?? [
                              "squash",
                              "merge",
                              "rebase",
                            ];
                            if (!methods.includes(mergeMethod)) {
                              setMergeMethod(methods[0] ?? "squash");
                            }
                            setMergePr(pr);
                          }}
                        >
                          <GitMerge /> Merge…
                        </Button>
                      )}
                    <SecondaryActions inPopover={compact || !detailPage} number={pr.n}>
                      {pr.state === "open" && supportsAction("enable_auto_merge") ? (
                        pr.autoMergeEnabled && supportsAction("disable_auto_merge") ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pendingAction !== null}
                            onClick={() => void mutatePullRequest(pr.n, "disable_auto_merge")}
                          >
                            Disable auto-merge
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={pendingAction !== null}
                            onClick={() => {
                              setMergeIntent("auto_merge");
                              const methods = capabilities?.mergeMethods ?? ["squash", "merge"];
                              if (!methods.includes(mergeMethod))
                                setMergeMethod(methods[0] ?? "merge");
                              setMergePr(pr);
                            }}
                          >
                            Enable auto-merge…
                          </Button>
                        )
                      ) : null}
                      {pr.state === "open" && supportsAction("close") ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pendingAction !== null}
                          onClick={() => void mutatePullRequest(pr.n, "close")}
                        >
                          Close
                        </Button>
                      ) : pr.state === "closed" && supportsAction("reopen") ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={pendingAction !== null}
                          onClick={() => void mutatePullRequest(pr.n, "reopen")}
                        >
                          Reopen
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          void openLink(pr.url, { force: "system" }).catch((error) => {
                            toastManager.add({
                              type: "error",
                              title: "Unable to open pull request",
                              description: toGitUserFacingErrorMessage(error),
                            });
                          });
                        }}
                      >
                        {!compact && detailPage ? <ExternalLinkIcon aria-hidden="true" /> : null}
                        Open
                        {pr.provider ? ` on ${formatProviderName(pr.provider)}` : " pull request"}
                      </Button>
                    </SecondaryActions>
                  </div>
                );
                const details =
                  expandedPrNumber === pr.n ? (
                    <div className={compact ? "mt-3 border-t border-border/60 pt-3" : undefined}>
                      {detailQuery.isLoading ? (
                        <GitCheckingState message={`Loading pull request #${pr.n}…`} size={24} />
                      ) : detailQuery.isError ? (
                        <div
                          role="alert"
                          className="rounded-lg border border-destructive/40 p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs text-destructive break-words [overflow-wrap:anywhere]">
                              {formatPrErrorMessage(detailQuery.error).message}
                            </p>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0"
                            onClick={() => detailQuery.refetch()}
                          >
                            Retry
                          </Button>
                        </div>
                      ) : detailQuery.data?.pullRequest ? (
                        <div className="space-y-3">
                          <DetailTabs
                            role="tablist"
                            aria-label={`Pull request #${pr.n} details`}
                            onKeyDown={handleTabListKeyDown}
                            className={
                              compact
                                ? "tabs-segmented inline-flex flex-wrap w-fit"
                                : "git-pr-detail-tabs"
                            }
                          >
                            {(
                              [
                                ["summary", "Summary", GitPullRequest],
                                ["code", "Code", FileDiff],
                                ["guide", "Guide", BookOpen],
                                ["evidence", "Evidence", FileDiff],
                                ["checks", "Checks", CheckCircle2],
                                ["commits", "Commits", GitCommit],
                                ["activity", "Activity", AssistantBubbleIcon],
                              ] as const
                            )
                              .filter(
                                ([id]) =>
                                  (id !== "code" ||
                                    detailQuery.data?.capabilities?.diff !== false) &&
                                  // A guide is written from a project's host-backed diff.
                                  ((id !== "guide" && id !== "evidence") || reactionRef !== null) &&
                                  (id !== "guide" || reviewGuidesEnabled),
                              )
                              .map(([id, label, Icon]) => (
                                <button
                                  key={id}
                                  id={`pr-${pr.n}-${id}-tab`}
                                  type="button"
                                  role="tab"
                                  aria-controls={`pr-${pr.n}-detail-panel`}
                                  aria-selected={detailTab === id}
                                  tabIndex={detailTab === id ? 0 : -1}
                                  className={cn(
                                    compact &&
                                      "h-7 px-3 text-xs font-medium rounded-full transition-colors whitespace-nowrap cursor-pointer flex items-center justify-center gap-1.5",
                                    compact &&
                                      (detailTab === id
                                        ? "text-foreground font-semibold"
                                        : "text-muted-foreground hover:text-foreground hover:bg-muted/40"),
                                  )}
                                  onClick={() => setDetailTab(id)}
                                >
                                  <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                                  <span className="orbit-label">{label}</span>
                                </button>
                              ))}
                          </DetailTabs>
                          {reviewHeadChanged ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <p role="status" className="text-xs text-muted-foreground">
                                The pull request changed. Review the new diff before submitting a
                                verdict or line comment.
                              </p>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={reviewHeadUnavailable || pendingAction !== null}
                                onClick={() => {
                                  if (!displayedReviewHead) return;
                                  setReviewedRevision({
                                    scope: reviewScope,
                                    head: displayedReviewHead,
                                  });
                                  setInlineLine("");
                                  setInlineBody("");
                                  setDetailTab("code");
                                }}
                              >
                                Review latest changes
                              </Button>
                            </div>
                          ) : reviewHeadUnavailable ? (
                            <p role="status" className="text-xs text-muted-foreground">
                              GitHub did not return the pull request revision. Reload to review.
                            </p>
                          ) : null}
                          <div
                            id={`pr-${pr.n}-detail-panel`}
                            role="tabpanel"
                            aria-labelledby={`pr-${pr.n}-${detailTab}-tab`}
                            tabIndex={0}
                            className={cn(
                              "min-w-0 text-xs",
                              compact ? "rounded-lg bg-muted/20 p-3" : "git-pr-tab-content",
                            )}
                          >
                            {detailTab === "summary" ? (
                              <div className={compact ? "space-y-3" : "git-pr-summary"}>
                                {detailQuery.data.pullRequest.stack && (
                                  <PullRequestStackView
                                    stack={detailQuery.data.pullRequest.stack}
                                    currentNumber={detailQuery.data.pullRequest.number}
                                    cwd={cwd}
                                    canMerge={supportsAction("stack_merge")}
                                    canRebase={supportsAction("stack_rebase")}
                                    mergeMethod={mergeMethod}
                                    onSelectPullRequest={openPullRequest}
                                    onMutatePullRequest={async (prNumber, action, params) => {
                                      return await mutatePullRequest(
                                        prNumber,
                                        action,
                                        undefined,
                                        undefined,
                                        undefined,
                                        undefined,
                                        {
                                          stackNumber: params.stackNumber,
                                          expectedStackHeads: params.expectedStackHeads,
                                          mergeMethod: params.mergeMethod,
                                        },
                                      );
                                    }}
                                  />
                                )}
                                <div className={compact ? "space-y-3" : "git-pr-description"}>
                                  <div
                                    className={cn(
                                      "flex flex-wrap items-center gap-2",
                                      !compact && "git-pr-description-heading",
                                    )}
                                  >
                                    {!compact ? (
                                      <h3 className="git-pr-section-heading">Description</h3>
                                    ) : null}
                                    {detailQuery.data.pullRequest.state === "open" &&
                                    supportsAction(
                                      detailQuery.data.pullRequest.isDraft ? "ready" : "draft",
                                    ) ? (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={pendingAction !== null}
                                        onClick={() =>
                                          void mutatePullRequest(
                                            pr.n,
                                            detailQuery.data.pullRequest.isDraft
                                              ? "ready"
                                              : "draft",
                                          )
                                        }
                                      >
                                        {detailQuery.data.pullRequest.isDraft
                                          ? "Mark ready for review"
                                          : "Convert to draft"}
                                      </Button>
                                    ) : null}
                                    {supportsAction("edit_pull_request") ? (
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={pendingAction !== null}
                                        onClick={() =>
                                          setEditPr({
                                            number: pr.n,
                                            title: detailQuery.data.pullRequest.title,
                                            body: detailQuery.data.pullRequest.body ?? "",
                                          })
                                        }
                                      >
                                        <Pencil /> Edit title and description
                                      </Button>
                                    ) : null}
                                  </div>
                                  {detailQuery.data.pullRequest.body ? (
                                    <div
                                      className={
                                        compact ? undefined : "git-pr-description-markdown"
                                      }
                                    >
                                      <ChatMarkdown
                                        text={detailQuery.data.pullRequest.body}
                                        cwd={cwd}
                                        decorateLink={decorateLink}
                                      />
                                    </div>
                                  ) : (
                                    <p
                                      className={compact ? "text-muted-foreground" : "git-pr-empty"}
                                    >
                                      No description provided.
                                    </p>
                                  )}
                                  {detailQuery.data.pullRequest.reactions !== undefined ? (
                                    <PullRequestReactionBar
                                      reactions={detailQuery.data.pullRequest.reactions}
                                      canReact
                                      reference={reactionRef}
                                      onSaved={() => void detailQuery.refetch()}
                                    />
                                  ) : null}
                                </div>
                                <div className={compact ? "space-y-3" : "git-pr-summary-meta"}>
                                  <PullRequestReviewersSection
                                    reviewers={detailQuery.data.pullRequest.reviewers ?? []}
                                    reviews={detailQuery.data.pullRequest.reviews ?? []}
                                    supportsAction={supportsAction}
                                    onAddReviewer={(login) =>
                                      mutatePullRequest(pr.n, "add_reviewer", undefined, login)
                                    }
                                    onRemoveReviewer={(idOrLogin) =>
                                      mutatePullRequest(
                                        pr.n,
                                        "remove_reviewer",
                                        undefined,
                                        idOrLogin,
                                      )
                                    }
                                    isPending={pendingAction !== null}
                                    isOpen={detailQuery.data.pullRequest.state === "open"}
                                    suggestions={suggestions.reviewers}
                                    onRequestSuggestions={suggestions.requestReviewers}
                                  />
                                  <PullRequestLabelsSection
                                    labels={detailQuery.data.pullRequest.labels ?? []}
                                    supportsAction={supportsAction}
                                    onAddLabel={(name) =>
                                      mutatePullRequest(pr.n, "add_label", undefined, name)
                                    }
                                    onRemoveLabel={(name) =>
                                      mutatePullRequest(pr.n, "remove_label", undefined, name)
                                    }
                                    isPending={pendingAction !== null}
                                    isOpen={detailQuery.data.pullRequest.state === "open"}
                                    suggestions={suggestions.labels}
                                    onRequestSuggestions={suggestions.requestLabels}
                                  />
                                  <PullRequestThreadIntegration
                                    quiet={!compact}
                                    pr={{
                                      number: pr.n,
                                      title: detailQuery.data.pullRequest.title,
                                      url: detailQuery.data.pullRequest.url || pr.url,
                                      provider: pr.provider,
                                    }}
                                    reviewThreads={detailQuery.data.pullRequest.reviewThreads ?? []}
                                    threads={threads}
                                    linked={linkedThreads.data?.threads.filter((thread) =>
                                      visibility.allowsLinkedRow(thread.id, environmentId),
                                    )}
                                    environmentId={environmentId}
                                    onOpenThread={(target) => {
                                      if (target.environmentId) {
                                        void navigate({
                                          to: "/$environmentId/$threadId",
                                          params: {
                                            environmentId: target.environmentId,
                                            threadId: target.id,
                                          },
                                        });
                                      } else {
                                        void navigate({
                                          to: "/$threadId",
                                          params: { threadId: target.id },
                                        });
                                      }
                                    }}
                                    onLinkThread={async (targetThreadId, targetEnvId) => {
                                      const envId = (targetEnvId ?? environmentId) as EnvironmentId;
                                      const api = await environmentApi(envId);
                                      let parsedHost = "github.com";
                                      let repository = "";
                                      try {
                                        const parsed = new URL(
                                          detailQuery.data.pullRequest.url || pr.url,
                                        );
                                        parsedHost = parsed.hostname;
                                        repository =
                                          parsed.pathname.replace(/^\//, "").split("/pull/")[0] ??
                                          "";
                                      } catch {}
                                      await api.orchestration.dispatchCommand({
                                        type: "thread.pull-request.link",
                                        commandId: newCommandId(),
                                        threadId: targetThreadId,
                                        host: parsedHost,
                                        repository,
                                        number: pr.n,
                                        url: detailQuery.data.pullRequest.url || pr.url,
                                        source: "manual",
                                      });
                                      toastManager.add({
                                        type: "success",
                                        title: `Linked thread to PR #${pr.n}`,
                                      });
                                    }}
                                    onUnlinkThread={async (targetThreadId, targetEnvId) => {
                                      const envId = (targetEnvId ?? environmentId) as EnvironmentId;
                                      const api = await environmentApi(envId);
                                      let parsedHost = "github.com";
                                      let repository = "";
                                      try {
                                        const parsed = new URL(
                                          detailQuery.data.pullRequest.url || pr.url,
                                        );
                                        parsedHost = parsed.hostname;
                                        repository =
                                          parsed.pathname.replace(/^\//, "").split("/pull/")[0] ??
                                          "";
                                      } catch {}
                                      await api.orchestration.dispatchCommand({
                                        type: "thread.pull-request.unlink",
                                        commandId: newCommandId(),
                                        threadId: targetThreadId,
                                        host: parsedHost,
                                        repository,
                                        number: pr.n,
                                      });
                                      toastManager.add({
                                        type: "success",
                                        title: `Unlinked thread from PR #${pr.n}`,
                                      });
                                    }}
                                    onCreateFixThread={(prompt) => {
                                      void navigator.clipboard?.writeText(prompt);
                                      toastManager.add({
                                        type: "success",
                                        title: "Review remarks copied to clipboard",
                                        description:
                                          "Prompt copied to clipboard. Ready to create a new thread or paste into an existing thread.",
                                      });
                                      void navigate({ to: "/" });
                                    }}
                                  />
                                </div>
                              </div>
                            ) : detailTab === "code" ? (
                              (() => {
                                const allFiles = detailQuery.data.pullRequest.files ?? [];
                                const reviewThreads =
                                  detailQuery.data.pullRequest.reviewThreads ?? [];
                                const viewedCount = filesViewed.enabled
                                  ? countViewed(
                                      allFiles.map((file) => file.path),
                                      filesViewed.states,
                                    )
                                  : 0;

                                const testFiles = new Set(
                                  allFiles
                                    .filter((file) => isTestChangedFile(file.path))
                                    .map((file) => file.path),
                                );
                                const shownFiles = hideTestFiles
                                  ? allFiles.filter(
                                      (file) =>
                                        file.path === selectedFilePath || !testFiles.has(file.path),
                                    )
                                  : allFiles;
                                const hideTestFilesToggle = (
                                  <HideTestFilesToggle
                                    testFileCount={testFiles.size}
                                    hiddenFileCount={allFiles.length - shownFiles.length}
                                  />
                                );

                                // Filter and sort changed files
                                const filteredAndSortedFiles = (() => {
                                  let result = shownFiles;
                                  if (fileSearchQuery.trim()) {
                                    const q = fileSearchQuery.toLowerCase();
                                    result = result.filter((f) => f.path.toLowerCase().includes(q));
                                  }
                                  return [...result].sort((a, b) => {
                                    if (fileSortMode === "additions")
                                      return (b.additions ?? 0) - (a.additions ?? 0);
                                    if (fileSortMode === "deletions")
                                      return (b.deletions ?? 0) - (a.deletions ?? 0);
                                    if (fileSortMode === "status")
                                      return a.status.localeCompare(b.status);
                                    return a.path.localeCompare(b.path);
                                  });
                                })();

                                const selectedFile =
                                  filteredAndSortedFiles.find(
                                    (file) => file.path === selectedFilePath,
                                  ) ??
                                  shownFiles.find((file) => file.path === selectedFilePath) ??
                                  filteredAndSortedFiles[0] ??
                                  shownFiles[0];

                                const selectedThreads = reviewThreads.filter(
                                  (thread) => thread.path === selectedFile?.path,
                                );

                                const patchLines = selectedFile?.patch
                                  ? parseUnifiedDiff(selectedFile.patch)
                                  : [];

                                if (!selectedFile) {
                                  return (
                                    <div className="git-pr-empty">
                                      {hideTestFilesToggle}
                                      <FileDiff aria-hidden="true" className="size-5" />
                                      <p className="text-muted-foreground">
                                        {allFiles.length > 0
                                          ? "All changed files are hidden."
                                          : "This provider did not report any changed files."}
                                      </p>
                                    </div>
                                  );
                                }

                                // Keep track of which thread IDs were rendered against specific diff lines
                                const renderedThreadIds = new Set<string>();

                                return (
                                  <div
                                    className={
                                      compact
                                        ? "grid min-h-72 gap-3 md:grid-cols-[minmax(13rem,0.32fr)_minmax(0,1fr)]"
                                        : "git-pr-code-layout"
                                    }
                                  >
                                    {/* Changed Files Sidebar with Search & Sort */}
                                    <section
                                      className={cn(
                                        "flex max-h-[32rem] min-w-0 flex-col overflow-hidden border border-border/70 bg-background",
                                        compact ? "rounded-md" : "git-pr-code-surface",
                                      )}
                                      aria-label="Changed files"
                                    >
                                      {!compact ? (
                                        <h3 className="git-pr-section-heading px-3 pt-3">
                                          Changed files{" "}
                                          <span className="ml-1 font-normal text-muted-foreground tabular-nums">
                                            {allFiles.length}
                                          </span>
                                        </h3>
                                      ) : null}
                                      {/* Filter & Sort Bar */}
                                      <div
                                        className={cn(
                                          "border-b border-border/60 p-2 space-y-1.5",
                                          compact && "bg-muted/20",
                                        )}
                                      >
                                        <div className="relative">
                                          <Search className="pointer-events-none absolute left-2 top-2 size-3 text-muted-foreground z-10" />
                                          <input
                                            type="text"
                                            value={fileSearchQuery}
                                            onChange={(e) => setFileSearchQuery(e.target.value)}
                                            placeholder="Filter files…"
                                            aria-label="Filter changed files"
                                            className="h-7 w-full rounded border border-border/70 bg-background pl-7 pr-2 text-[11px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                          />
                                        </div>
                                        <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                                          <div className="flex items-center gap-1">
                                            <ArrowUpDown aria-hidden="true" className="size-3" />
                                            <span>Sort:</span>
                                          </div>
                                          {hideTestFilesToggle}
                                          <Select
                                            aria-label="Sort changed files"
                                            value={fileSortMode}
                                            onChange={(e) =>
                                              setFileSortMode(e.target.value as typeof fileSortMode)
                                            }
                                            className="h-6 rounded border-border/60 bg-background px-2 text-[10px]"
                                          >
                                            <option value="path">Path (A-Z)</option>
                                            <option value="additions">Most additions</option>
                                            <option value="deletions">Most deletions</option>
                                            <option value="status">Status</option>
                                          </Select>
                                        </div>
                                      </div>

                                      {filesViewed.enabled ? (
                                        <div className="git-pr-file-progress">
                                          <span className="tabular-nums">
                                            {viewedCount} of {allFiles.length} viewed
                                            {filesViewed.truncated ? " (partial history)" : ""}
                                          </span>
                                          {!compact ? (
                                            <progress
                                              aria-label="Viewed files"
                                              value={viewedCount}
                                              max={allFiles.length}
                                            />
                                          ) : null}
                                        </div>
                                      ) : null}

                                      {/* Files List */}
                                      <div className="flex-1 overflow-auto">
                                        {filteredAndSortedFiles.length === 0 ? (
                                          <p className="p-3 text-center text-[11px] text-muted-foreground">
                                            No files match &quot;{fileSearchQuery}&quot;
                                          </p>
                                        ) : (
                                          filteredAndSortedFiles.map((file) => {
                                            const fileThreads = reviewThreads.filter(
                                              (t) => t.path === file.path,
                                            );
                                            const unresolvedThreads = fileThreads.filter(
                                              (t) => !t.resolved,
                                            );
                                            const isSelected = selectedFile.path === file.path;

                                            const viewed = filesViewed.isViewed(file.path);
                                            const separator = file.path.lastIndexOf("/");
                                            const directory = file.path.slice(0, separator + 1);
                                            const filename = file.path.slice(separator + 1);
                                            return (
                                              <div
                                                key={file.path}
                                                className={cn(
                                                  "flex items-stretch border-b border-border/40 last:border-b-0",
                                                  !compact && "git-pr-file-row",
                                                )}
                                                data-selected={isSelected}
                                              >
                                                {filesViewed.enabled ? (
                                                  <label
                                                    className="flex shrink-0 cursor-pointer items-start px-2 py-2.5"
                                                    title={
                                                      filesViewed.isStale(file.path)
                                                        ? "Changed since you viewed it"
                                                        : viewed
                                                          ? "Viewed"
                                                          : "Mark as viewed"
                                                    }
                                                  >
                                                    <Checkbox
                                                      checked={viewed}
                                                      aria-label={`Mark ${file.path} as viewed`}
                                                      onCheckedChange={(next) =>
                                                        filesViewed.setViewed(
                                                          file.path,
                                                          next === true,
                                                        )
                                                      }
                                                    />
                                                  </label>
                                                ) : null}
                                                <button
                                                  type="button"
                                                  aria-current={isSelected ? "true" : undefined}
                                                  aria-label={`${file.path}, ${file.status}, ${file.additions} additions and ${file.deletions} deletions`}
                                                  title={file.path}
                                                  className={`flex min-w-0 flex-1 items-start justify-between gap-2 px-2.5 py-2 text-left transition-colors ${viewed ? "opacity-60" : ""} ${
                                                    isSelected
                                                      ? "bg-accent text-accent-foreground font-medium"
                                                      : "hover:bg-muted/40 text-foreground"
                                                  }`}
                                                  onClick={() => {
                                                    setSelectedFilePath(file.path);
                                                    setInlineLine("");
                                                  }}
                                                >
                                                  <div className="min-w-0 flex-1">
                                                    {compact ? (
                                                      <p className="break-all font-mono text-[11px] leading-tight">
                                                        {file.path}
                                                      </p>
                                                    ) : (
                                                      <>
                                                        <span className="block truncate font-medium">
                                                          {filename}
                                                        </span>
                                                        {directory ? (
                                                          <span className="block truncate font-mono text-[11px] text-muted-foreground">
                                                            {directory}
                                                          </span>
                                                        ) : null}
                                                      </>
                                                    )}
                                                    <div className="mt-1 flex items-center gap-1.5 text-[10px]">
                                                      <Badge
                                                        variant="outline"
                                                        className={
                                                          compact
                                                            ? "px-1 py-0 text-[9px] font-normal"
                                                            : "git-pr-file-status"
                                                        }
                                                      >
                                                        {file.status}
                                                      </Badge>
                                                      {fileThreads.length > 0 ? (
                                                        <span
                                                          className="flex items-center gap-0.5 text-[10px] text-muted-foreground"
                                                          title={`${fileThreads.length} discussion${fileThreads.length === 1 ? "" : "s"} (${unresolvedThreads.length} unresolved)`}
                                                        >
                                                          <AssistantBubbleIcon
                                                            aria-hidden="true"
                                                            className="size-2.5"
                                                          />
                                                          {fileThreads.length}
                                                        </span>
                                                      ) : null}
                                                    </div>
                                                  </div>
                                                  <span className="shrink-0 text-[10px]">
                                                    <span className="text-diff-addition font-medium">
                                                      +{file.additions}
                                                    </span>{" "}
                                                    <span className="text-diff-deletion font-medium">
                                                      −{file.deletions}
                                                    </span>
                                                  </span>
                                                </button>
                                              </div>
                                            );
                                          })
                                        )}
                                      </div>
                                    </section>

                                    {/* Diff and In-place Annotations View */}
                                    <div
                                      className={cn(
                                        "min-w-0 overflow-hidden border border-border/70 bg-background",
                                        compact ? "rounded-md" : "git-pr-code-surface",
                                      )}
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-3 py-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="break-all font-mono text-[11px] font-semibold">
                                            {selectedFile.path}
                                          </span>
                                          <Badge variant="outline">{selectedFile.status}</Badge>
                                        </div>
                                        <span className="text-[11px] text-muted-foreground">
                                          <span className="text-diff-addition font-medium">
                                            +{selectedFile.additions}
                                          </span>{" "}
                                          <span className="text-diff-deletion font-medium">
                                            −{selectedFile.deletions}
                                          </span>
                                        </span>
                                      </div>

                                      {selectedFile.patch === null ? (
                                        <p className="p-4 text-muted-foreground">
                                          No textual patch is available. The file may be binary or
                                          the provider may have omitted a very large patch.
                                        </p>
                                      ) : (
                                        <div
                                          tabIndex={0}
                                          aria-label={`Patch for ${selectedFile.path}`}
                                          className={cn(
                                            "max-h-[32rem] overflow-auto font-mono leading-5",
                                            compact ? "text-[11px]" : "git-pr-patch text-xs",
                                          )}
                                        >
                                          {patchLines.map((line) => {
                                            const isInlineCommentOpen =
                                              inlineLine &&
                                              ((inlineSide === "right" &&
                                                line.newLine &&
                                                String(line.newLine) === inlineLine) ||
                                                (inlineSide === "left" &&
                                                  line.oldLine &&
                                                  String(line.oldLine) === inlineLine));

                                            // Find threads that attach directly to this line
                                            const lineThreads = selectedThreads.filter((t) => {
                                              if (
                                                t.side === "right" &&
                                                line.newLine &&
                                                t.line === line.newLine
                                              ) {
                                                renderedThreadIds.add(t.id);
                                                return true;
                                              }
                                              if (
                                                t.side === "left" &&
                                                line.oldLine &&
                                                t.line === line.oldLine
                                              ) {
                                                renderedThreadIds.add(t.id);
                                                return true;
                                              }
                                              return false;
                                            });

                                            return (
                                              <div
                                                key={line.key}
                                                className="border-b border-border/20 last:border-b-0"
                                              >
                                                {/* Code line row */}
                                                <div
                                                  className={`grid grid-cols-[2.5rem_2.5rem_minmax(max-content,1fr)] whitespace-pre ${
                                                    line.kind === "addition"
                                                      ? "bg-diff-addition-line"
                                                      : line.kind === "deletion"
                                                        ? "bg-diff-deletion-line"
                                                        : line.kind === "header"
                                                          ? "bg-muted text-muted-foreground font-medium"
                                                          : ""
                                                  }`}
                                                >
                                                  {(["left", "right"] as const).map((side) => {
                                                    const lineNumber =
                                                      side === "left" ? line.oldLine : line.newLine;
                                                    return lineNumber &&
                                                      supportsAction("inline_comment") ? (
                                                      <button
                                                        key={side}
                                                        type="button"
                                                        className="border-r border-border/40 px-1 text-right text-muted-foreground hover:bg-primary/20 hover:text-foreground focus-visible:z-10 cursor-pointer"
                                                        aria-label={`Comment on ${side === "left" ? "original" : "new"} line ${lineNumber}`}
                                                        title={`Click to comment on line ${lineNumber}`}
                                                        disabled={
                                                          reviewHeadChanged || reviewHeadUnavailable
                                                        }
                                                        onClick={() => {
                                                          rememberReviewHead();
                                                          if (
                                                            inlineLine === String(lineNumber) &&
                                                            inlineSide === side
                                                          ) {
                                                            setInlineLine("");
                                                            setInlineBody("");
                                                          } else {
                                                            setInlineSide(side);
                                                            setInlineLine(String(lineNumber));
                                                          }
                                                        }}
                                                      >
                                                        {lineNumber}
                                                      </button>
                                                    ) : (
                                                      <span
                                                        key={side}
                                                        aria-hidden="true"
                                                        className="border-r border-border/40 px-1 text-right text-muted-foreground select-none"
                                                      >
                                                        {lineNumber ?? ""}
                                                      </span>
                                                    );
                                                  })}
                                                  <span className="px-2">{line.text || " "}</span>
                                                </div>

                                                {/* In-place Comment Composer below clicked line */}
                                                {isInlineCommentOpen ? (
                                                  <div className="border-y border-primary/30 bg-primary/5 p-2.5">
                                                    <form
                                                      className="space-y-2"
                                                      onSubmit={(e) => {
                                                        e.preventDefault();
                                                        void submitInlineReviewComment(
                                                          pr.n,
                                                          selectedFile.path,
                                                        );
                                                      }}
                                                    >
                                                      <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-foreground">
                                                        <span>
                                                          Add review comment on line {inlineLine} (
                                                          {inlineSide === "right"
                                                            ? "new"
                                                            : "original"}
                                                          )
                                                        </span>
                                                        <Button
                                                          type="button"
                                                          size="sm"
                                                          variant="ghost"
                                                          className="h-5 px-1.5 text-[10px]"
                                                          onClick={() => {
                                                            setInlineLine("");
                                                            setInlineBody("");
                                                          }}
                                                        >
                                                          Cancel
                                                        </Button>
                                                      </div>
                                                      <textarea
                                                        ref={inlineSpeech.fieldRef}
                                                        autoFocus
                                                        value={inlineBody}
                                                        readOnly={inlineSpeech.readOnly}
                                                        disabled={pendingAction !== null}
                                                        maxLength={100_000}
                                                        onChange={(e) =>
                                                          setInlineBody(e.target.value)
                                                        }
                                                        onKeyDown={(e) => {
                                                          if (e.key === "Escape") {
                                                            e.preventDefault();
                                                            setInlineLine("");
                                                            setInlineBody("");
                                                          } else if (
                                                            (e.metaKey || e.ctrlKey) &&
                                                            e.key === "Enter"
                                                          ) {
                                                            e.preventDefault();
                                                            e.currentTarget.form?.requestSubmit();
                                                          }
                                                        }}
                                                        placeholder="Write your review comment… (⌘+Enter to submit, Esc to cancel)"
                                                        className="min-h-16 w-full rounded-md border border-border bg-background p-2 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                                      />
                                                      <div className="flex items-center justify-between gap-2">
                                                        <span className="text-[10px] text-muted-foreground">
                                                          ⌘+Enter to submit
                                                        </span>
                                                        {inlineSpeech.controls}
                                                        <Button
                                                          type="submit"
                                                          size="sm"
                                                          className="h-7 text-xs"
                                                          disabled={
                                                            pendingAction !== null ||
                                                            inlineSpeech.preparing ||
                                                            reviewHeadChanged ||
                                                            reviewHeadUnavailable ||
                                                            (!inlineBody.trim() &&
                                                              !inlineSpeech.readOnly)
                                                          }
                                                        >
                                                          Comment
                                                        </Button>
                                                      </div>
                                                    </form>
                                                  </div>
                                                ) : null}

                                                {/* In-place Review Threads on this exact line */}
                                                {lineThreads.map((thread) => (
                                                  <div
                                                    key={thread.id}
                                                    className="bg-background/80 px-3 py-1"
                                                  >
                                                    <PullRequestReviewThreadCard
                                                      thread={thread}
                                                      prNumber={pr.n}
                                                      cwd={cwd}
                                                      supportsAction={supportsAction}
                                                      onMutate={(action, body, value, inline) =>
                                                        mutatePullRequest(
                                                          pr.n,
                                                          action,
                                                          body,
                                                          value,
                                                          inline,
                                                        )
                                                      }
                                                      onFixInThread={handleFixInThread}
                                                      isPending={pendingAction !== null}
                                                    />
                                                  </div>
                                                ))}
                                              </div>
                                            );
                                          })}
                                        </div>
                                      )}

                                      {selectedFile.patchTruncated ? (
                                        <p
                                          role="status"
                                          className="border-t border-border/60 px-3 py-2 text-amber-700 dark:text-amber-400 text-xs"
                                        >
                                          This patch was truncated to keep the review responsive.
                                          Open the pull request on the provider for the complete
                                          diff.
                                        </p>
                                      ) : null}

                                      {/* Outdated / File-level Discussions (threads not mapped to a visible line in this patch) */}
                                      {(() => {
                                        const unmappedThreads = selectedThreads.filter(
                                          (t) => !renderedThreadIds.has(t.id),
                                        );
                                        if (unmappedThreads.length === 0) return null;

                                        return (
                                          <section
                                            aria-label={`Unmapped or outdated discussions for ${selectedFile.path}`}
                                            className="space-y-2 border-t border-border/60 bg-muted/10 p-3"
                                          >
                                            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                                              <AssistantBubbleIcon className="size-3.5" />
                                              <span>
                                                Outdated or File Discussions (
                                                {unmappedThreads.length})
                                              </span>
                                            </div>
                                            {unmappedThreads.map((thread) => (
                                              <PullRequestReviewThreadCard
                                                key={thread.id}
                                                thread={thread}
                                                prNumber={pr.n}
                                                cwd={cwd}
                                                supportsAction={supportsAction}
                                                onMutate={(action, body, value, inline) =>
                                                  mutatePullRequest(
                                                    pr.n,
                                                    action,
                                                    body,
                                                    value,
                                                    inline,
                                                  )
                                                }
                                                onFixInThread={handleFixInThread}
                                                isPending={pendingAction !== null}
                                              />
                                            ))}
                                          </section>
                                        );
                                      })()}
                                    </div>
                                  </div>
                                );
                              })()
                            ) : detailTab === "guide" ? (
                              <PullRequestGuideTab
                                guide={reviewGuide.data?.guide ?? null}
                                run={reviewGuide.data?.run ?? null}
                                currentHeadSha={
                                  reviewGuide.data?.currentHeadSha ??
                                  detailQuery.data.pullRequest.headSha ??
                                  null
                                }
                                evidenceHeadSha={detailQuery.data.pullRequest.headSha ?? null}
                                checks={detailQuery.data.pullRequest.checks ?? []}
                                onOpenChecks={() => setDetailTab("checks")}
                                onOpenChanges={() => setDetailTab("code")}
                                isLoading={reviewGuide.isLoading}
                                writing={reviewGuide.writing}
                                error={reviewGuide.error}
                                onWrite={reviewGuide.write}
                                patchOf={(path) =>
                                  detailQuery.data?.pullRequest.files?.find(
                                    (file) => file.path === path,
                                  )?.patch
                                }
                                onOpenFile={(path) => {
                                  setSelectedFilePath(path);
                                  setDetailTab("code");
                                }}
                              />
                            ) : detailTab === "evidence" ? (
                              api && reactionRef ? (
                                <div
                                  className={compact ? "space-y-4" : "git-pr-evidence-layout"}
                                  key={JSON.stringify([environmentId, reactionRef])}
                                >
                                  <ReviewEvidencePanel
                                    environmentId={environmentId}
                                    api={api}
                                    reference={reactionRef}
                                    {...(typeof window !== "undefined" &&
                                    window.desktopBridge?.captureBrowserSession &&
                                    isPrimaryEnvironment(environmentId)
                                      ? {
                                          captureBrowser: () =>
                                            window.desktopBridge!.captureBrowserSession({
                                              projectId: reactionRef.projectId,
                                            }),
                                        }
                                      : {})}
                                  />
                                  <ReviewWorkflowPanel
                                    api={api}
                                    reference={reactionRef}
                                    environmentId={environmentId}
                                  />
                                </div>
                              ) : null
                            ) : detailTab === "checks" ? (
                              <PullRequestChecksView
                                checks={detailQuery.data.pullRequest.checks ?? []}
                              />
                            ) : detailTab === "commits" ? (
                              <div className={compact ? undefined : "git-pr-commit-panel"}>
                                {!compact ? (
                                  <h3 className="git-pr-section-heading">Commits</h3>
                                ) : null}
                                {(detailQuery.data.pullRequest.commits ?? []).length > 0 ? (
                                  <ul
                                    aria-label="Commits"
                                    className={compact ? "space-y-2" : "git-pr-commits"}
                                  >
                                    {detailQuery.data.pullRequest.commits?.map((commit) => (
                                      <li key={commit.sha} className="git-pr-commit-row">
                                        <GitCommit
                                          aria-hidden="true"
                                          className="git-pr-commit-icon size-4"
                                        />
                                        <div className="min-w-0">
                                          <p className="font-medium">{commit.subject}</p>
                                          {commit.authors.length || commit.authoredAt ? (
                                            <p className="git-pr-commit-meta">
                                              {commit.authors
                                                .map((author) => author.login)
                                                .join(", ")}
                                              {commit.authoredAt ? (
                                                <time dateTime={commit.authoredAt}>
                                                  <Clock3 aria-hidden="true" className="size-3" />
                                                  {new Date(commit.authoredAt).toLocaleDateString()}
                                                </time>
                                              ) : null}
                                            </p>
                                          ) : null}
                                        </div>
                                        <code
                                          title={commit.sha}
                                          className="select-all text-muted-foreground tabular-nums"
                                        >
                                          {commit.sha.slice(0, 7)}
                                        </code>
                                      </li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="git-pr-empty">No commits reported.</p>
                                )}
                              </div>
                            ) : (
                              <div className={compact ? "space-y-4" : "git-pr-activity"}>
                                {!compact ? (
                                  <h3 className="git-pr-section-heading">Activity</h3>
                                ) : null}
                                <PullRequestActivityView
                                  reviews={detailQuery.data.pullRequest.reviews ?? []}
                                  comments={detailQuery.data.pullRequest.comments ?? []}
                                  cwd={cwd}
                                  reactionRef={reactionRef}
                                  onReactionSaved={() => void detailQuery.refetch()}
                                  decorateLink={decorateLink}
                                  onEditComment={
                                    api && panelProjectId && suggestionTarget.repository
                                      ? async (comment, body) => {
                                          try {
                                            await api.pullRequests.updateComment({
                                              projectId: panelProjectId,
                                              repository: suggestionTarget.repository,
                                              ...(suggestionTarget.host
                                                ? { host: suggestionTarget.host }
                                                : {}),
                                              number: pr.n,
                                              commentId: comment.id,
                                              kind: "issue-comment",
                                              body,
                                            });
                                            await detailQuery.refetch();
                                            return true;
                                          } catch (error) {
                                            toastManager.add({
                                              type: "error",
                                              title: "Could not edit the comment",
                                              description:
                                                error instanceof Error
                                                  ? error.message
                                                  : String(error),
                                            });
                                            return false;
                                          }
                                        }
                                      : undefined
                                  }
                                />
                                {detailQuery.data.pullRequest.state === "open" ? (
                                  <div className="git-pr-feedback space-y-3">
                                    <label
                                      className="block text-sm font-semibold"
                                      htmlFor={`pr-action-${pr.n}`}
                                    >
                                      Add review feedback
                                    </label>
                                    {displayedReviewHead !== undefined && !reviewHeadChanged ? (
                                      <p className="text-xs text-muted-foreground">
                                        Reviewing revision{" "}
                                        <code>{displayedReviewHead.slice(0, 12)}</code>
                                      </p>
                                    ) : null}
                                    <PullRequestComposerTextarea
                                      id={`pr-action-${pr.n}`}
                                      textareaRef={reviewSpeech.fieldRef}
                                      value={actionBody}
                                      onValueChange={updateReviewBody}
                                      readOnly={reviewSpeech.readOnly}
                                      maxLength={100_000}
                                      disabled={pendingAction !== null}
                                      className="min-h-24 w-full border border-border bg-background p-3 text-sm"
                                      placeholder="Write a comment or review…"
                                      support={{
                                        mentions: capabilities?.mentions === true,
                                        referenceSigils: capabilities?.referenceSigils ?? [],
                                      }}
                                      searchMentions={
                                        api && panelProjectId && suggestionTarget.repository
                                          ? (query) =>
                                              api.pullRequests
                                                .authorCandidates({
                                                  projectId: panelProjectId,
                                                  repository: suggestionTarget.repository,
                                                  ...(suggestionTarget.host
                                                    ? { host: suggestionTarget.host }
                                                    : {}),
                                                  query,
                                                })
                                                .then((list) => list.candidates)
                                          : undefined
                                      }
                                      searchReferences={
                                        api && panelProjectId && suggestionTarget.repository
                                          ? (query, sigil) =>
                                              api.pullRequests
                                                .referenceCandidates({
                                                  projectId: panelProjectId,
                                                  repository: suggestionTarget.repository,
                                                  ...(suggestionTarget.host
                                                    ? { host: suggestionTarget.host }
                                                    : {}),
                                                  query,
                                                  sigil,
                                                })
                                                .then((list) => list.candidates)
                                          : undefined
                                      }
                                    />
                                    <div className="flex flex-wrap items-center gap-2">
                                      {reviewSpeech.controls}
                                      {supportsAction("comment") ? (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          disabled={
                                            pendingAction !== null ||
                                            reviewSpeech.preparing ||
                                            (!actionBody.trim() && !reviewSpeech.readOnly)
                                          }
                                          onClick={() => void submitReviewFeedback(pr.n, "comment")}
                                        >
                                          Comment
                                        </Button>
                                      ) : null}
                                      {supportsAction("approve") ? (
                                        <Button
                                          size="sm"
                                          disabled={
                                            pendingAction !== null ||
                                            reviewSpeech.preparing ||
                                            reviewHeadChanged ||
                                            reviewHeadUnavailable
                                          }
                                          onClick={() => void submitReviewFeedback(pr.n, "approve")}
                                        >
                                          Approve
                                        </Button>
                                      ) : null}
                                      {supportsAction("request_changes") ? (
                                        <Button
                                          size="sm"
                                          variant="destructive"
                                          disabled={
                                            pendingAction !== null ||
                                            reviewSpeech.preparing ||
                                            reviewHeadChanged ||
                                            reviewHeadUnavailable ||
                                            (!actionBody.trim() && !reviewSpeech.readOnly)
                                          }
                                          onClick={() =>
                                            void submitReviewFeedback(pr.n, "request_changes")
                                          }
                                        >
                                          Request changes
                                        </Button>
                                      ) : null}
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null;
                if (detailPage) {
                  const pageState = pr.isDraft
                    ? "Draft"
                    : pr.state[0]!.toUpperCase() + pr.state.slice(1);
                  return (
                    <section
                      key={pr.n}
                      aria-label={`Pull request #${pr.n}`}
                      className={cn("pr-page", !compact && "git-pr-workspace-page min-w-0")}
                    >
                      <div className="pr-page-bar">
                        {compact ? (
                          <button
                            type="button"
                            className="pr-page-back"
                            onClick={() => setExpandedPrNumber(null)}
                          >
                            <ArrowLeft size={14} aria-hidden="true" />
                            Pull requests
                          </button>
                        ) : (
                          returnToList
                        )}
                        {actions}
                      </div>
                      <PullRequestPageHead
                        number={pr.n}
                        title={pr.title}
                        workspace={!compact}
                        state={pr.isDraft ? "draft" : pr.state}
                        stateLabel={pageState}
                        url={pr.url}
                        author={pr.author}
                        base={detailQuery.data?.pullRequest?.baseBranch}
                        head={detailQuery.data?.pullRequest?.headBranch}
                        branchFallback={pr.branch}
                        updatedAt={detailQuery.data?.pullRequest?.updatedAt}
                        additions={additions}
                        deletions={deletions}
                        changedFiles={changedFiles}
                        breakdown={breakdown}
                        api={api}
                        environmentId={environmentId}
                        breakdownReference={breakdownReference}
                        checksState={pr.checksState}
                        reviewDecision={pr.reviewDecision}
                        conflicting={pr.mergeability === "conflicting"}
                      />
                      {details}
                    </section>
                  );
                }
                if (redesigned) {
                  const expanded = expandedPrNumber === pr.n;
                  const stateLabel = pr.isDraft
                    ? "Draft"
                    : pr.state[0]!.toUpperCase() + pr.state.slice(1);
                  return (
                    <div
                      key={pr.n}
                      className="pr-row"
                      data-open={expanded}
                      onPointerEnter={() => prefetchOnIntent(pr.n)}
                      onPointerLeave={() => prefetchOnIntent(null)}
                      onFocusCapture={() => prefetchOnIntent(pr.n)}
                    >
                      <div className="pr-row-main">
                        <PullRequestChangeBreakdownTooltip
                          api={api}
                          environmentId={environmentId}
                          reference={additions || deletions ? breakdownReference : null}
                          totals={
                            additions === undefined || deletions === undefined
                              ? undefined
                              : { additions, deletions }
                          }
                          breakdown={breakdown}
                        >
                          <button
                            type="button"
                            className="pr-row-hit"
                            aria-expanded={expanded}
                            aria-label={`#${pr.n} ${pr.title}, ${stateLabel}`}
                            onClick={() => {
                              setExpandedPrNumber((current) => (current === pr.n ? null : pr.n));
                              setDetailTab("summary");
                              setSelectedFilePath(null);
                            }}
                          >
                            <span
                              className="pr-state"
                              data-state={pr.isDraft ? "draft" : pr.state}
                              title={stateLabel}
                            />
                            <span className="pr-row-text">
                              <span className="pr-row-title">{pr.title}</span>
                              <span className="pr-row-meta">
                                <span className="pr-num">#{pr.n}</span>
                                <span className="pr-branch">{pr.branch}</span>
                                {pr.author ? <span>@{pr.author}</span> : null}
                                {pr.checksState ? (
                                  <span className="pr-checks" data-checks={pr.checksState}>
                                    {pr.checksState === "passing"
                                      ? "Checks pass"
                                      : pr.checksState === "failing"
                                        ? "Checks fail"
                                        : "Checks running"}
                                  </span>
                                ) : null}
                                {pr.reviewDecision ? (
                                  <span>{pr.reviewDecision.replaceAll("_", " ")}</span>
                                ) : null}
                                {pr.mergeability === "conflicting" ? (
                                  <span className="pr-conflict">Conflicts</span>
                                ) : null}
                                {pr.stackMembership ? (
                                  <span title={`Stack #${pr.stackMembership.number}`}>
                                    Stack {pr.stackMembership.position}/{pr.stackMembership.size}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            <PullRequestDiffStat
                              className="pr-row-stat text-[11px]"
                              additions={additions}
                              deletions={deletions}
                            />
                            <ChevronRight aria-hidden="true" className="pr-row-chevron" />
                          </button>
                        </PullRequestChangeBreakdownTooltip>
                        {actions}
                      </div>
                      {details ? <div className="pr-row-details">{details}</div> : null}
                    </div>
                  );
                }
                const state = pr.isDraft ? "draft" : pr.state;
                const StateIcon =
                  state === "merged"
                    ? GitMerge
                    : state === "closed"
                      ? GitPullRequestClosed
                      : state === "draft"
                        ? GitPullRequestDraft
                        : GitPullRequest;
                return (
                  <article
                    key={pr.n}
                    className="git-pr-list-row"
                    onPointerEnter={() => prefetchOnIntent(pr.n)}
                    onPointerLeave={() => prefetchOnIntent(null)}
                    onFocusCapture={() => prefetchOnIntent(pr.n)}
                  >
                    <StateIcon
                      className="git-pr-state-icon"
                      data-state={state}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <h3 id={`git-pr-title-${pr.n}`} className="git-pr-row-title">
                        {pr.title}
                      </h3>
                      <div className="git-pr-row-meta">
                        <span className="tabular-nums">#{pr.n}</span>
                        <span className="capitalize">{state}</span>
                        {pr.author ? <span>@{pr.author}</span> : null}
                        <span className="git-pr-row-branch" title={pr.branch}>
                          {pr.branch}
                        </span>
                      </div>
                      <div className="git-pr-row-meta git-pr-row-signals">
                        {pr.checksState ? (
                          <span data-checks={pr.checksState}>Checks {pr.checksState}</span>
                        ) : null}
                        {pr.reviewDecision ? (
                          <span>{pr.reviewDecision.replaceAll("_", " ")}</span>
                        ) : null}
                        {pr.stackMembership ? (
                          <span title={`Stack #${pr.stackMembership.number}`}>
                            Stack {pr.stackMembership.position}/{pr.stackMembership.size}
                          </span>
                        ) : null}
                        {pr.mergeability === "conflicting" ? (
                          <span className="text-destructive">Conflicts</span>
                        ) : null}
                        {pr.labels.slice(0, 3).map((label) => (
                          <span key={label.name}>{label.name}</span>
                        ))}
                      </div>
                    </div>
                    <div className="git-pr-row-meta git-pr-row-stats tabular-nums">
                      {pr.changedFiles !== undefined ? (
                        <span>
                          {pr.changedFiles} {pr.changedFiles === 1 ? "file" : "files"}
                        </span>
                      ) : null}
                      <PullRequestChangeBreakdownStat
                        api={api}
                        environmentId={environmentId}
                        reference={breakdownReference}
                        additions={additions}
                        deletions={deletions}
                        breakdown={breakdown}
                        eager={expandedPrNumber === pr.n}
                      />
                    </div>
                    {actions}
                  </article>
                );
              })}
            </Fragment>
          ))}
          {viewMode === "all" &&
          exactSearchNumber === undefined &&
          !detailPage &&
          (serviceListActive
            ? serviceListQuery.data?.truncated === true && listLimit < 100
            : allPrsQuery.data?.hasMore) ? (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={activeQuery.isFetching || listLimit >= (serviceListActive ? 100 : 200)}
                onClick={() =>
                  setListLimit((current) => Math.min(serviceListActive ? 100 : 200, current + 50))
                }
              >
                {activeQuery.isFetching ? "Loading more…" : "Load 50 more pull requests"}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {mergePr && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setMergePr(null);
          }}
        >
          <DialogPopup className="git-tool-v2 max-w-md">
            <DialogHeader>
              <DialogTitle>
                {mergeIntent === "auto_merge" ? "Enable auto-merge" : "Merge Pull Request"} #
                {mergePr.n}
              </DialogTitle>
            </DialogHeader>
            <DialogPanel className="space-y-4">
              <p className="text-xs text-foreground/90">
                {mergeIntent === "auto_merge" ? (
                  <>
                    Merge <strong>{mergePr.title}</strong> automatically after its policies and
                    checks pass.
                  </>
                ) : (
                  <>
                    Are you sure you want to merge <strong>{mergePr.title}</strong> into base
                    branch?
                  </>
                )}
              </p>

              <div>
                <label className="block text-[11px] font-medium text-muted-foreground mb-1">
                  Merge Strategy
                </label>
                <Select
                  value={mergeMethod}
                  onChange={(e) => setMergeMethod(e.target.value as "squash" | "merge" | "rebase")}
                >
                  {(capabilities?.mergeMethods ?? ["squash", "merge", "rebase"]).map((method) => (
                    <option key={method} value={method}>
                      {method === "squash"
                        ? "Squash and merge (recommended)"
                        : method === "merge"
                          ? "Create a merge commit"
                          : "Rebase and merge"}
                    </option>
                  ))}
                </Select>
              </div>

              {mergeIntent === "merge" ? (
                <div className="flex items-center justify-between px-3.5 py-2.5 rounded-lg border border-border/60 bg-muted/20 mt-2">
                  <span className="text-xs text-foreground/90 font-medium">
                    Delete head branch after merging
                  </span>
                  <Switch checked={deleteBranch} onCheckedChange={(c) => setDeleteBranch(!!c)} />
                </div>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setMergePr(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={pendingAction !== null}
                onClick={() => void handleConfirmMerge()}
              >
                <CheckCircle2 />
                {mergeIntent === "auto_merge" ? "Enable auto-merge" : "Confirm Merge"}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}

      {editPr ? (
        <PullRequestEditDialog
          open={Boolean(editPr)}
          onOpenChange={(open) => {
            if (!open) setEditPr(null);
          }}
          prNumber={editPr.number}
          initialTitle={editPr.title}
          initialBody={editPr.body}
          cwd={cwd}
          isPending={pendingAction !== null}
          onSave={async (title, body) => {
            const current = editPr;
            const ok = await mutatePullRequest(
              current.number,
              "edit_pull_request",
              body,
              undefined,
              undefined,
              title.trim(),
            );
            if (ok) setEditPr(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Pull requests for a checkout. A repository on a host the git layer cannot read (Forgejo,
 * GitCafe, Cursor Origin) is listed through the server's pull-request service instead.
 */
export function PRsPanel(props: {
  cwd: string;
  separateRepository?: boolean;
  projectId?: ProjectId | undefined;
  environmentId?: string | undefined;
  branchName: string;
  onOpenCreatePR: () => void;
  compact?: boolean;
}) {
  const api = useGitApi();
  const projects = useAtomValue(projectsAtom);
  const project = projects.find(
    (candidate) =>
      (props.projectId === undefined
        ? candidate.cwd === props.cwd
        : candidate.id === props.projectId) &&
      (props.environmentId === undefined || candidate.environmentId === props.environmentId),
  );
  const identity = props.separateRepository ? null : project?.repositoryIdentity;
  const provider = identity?.provider;
  const filterScope = props.separateRepository
    ? null
    : pullRequestFilterScope(project?.id ?? props.projectId, identity);
  if (project && isHostPullRequestProvider(provider)) {
    return (
      <HostPullRequestsPanel
        api={api}
        projectId={project.id}
        provider={provider!}
        branchName={props.branchName}
        environmentId={props.environmentId}
        filterScope={filterScope}
      />
    );
  }
  return (
    <GitPRsPanel {...props} projectId={project?.id ?? props.projectId} filterScope={filterScope} />
  );
}

/**
 * The top of an open pull request: what state it is in, where it merges, who opened it, how big
 * it is and whether checks pass, plus the one command that checks it out locally. Every fact is
 * a sentence a newcomer can read without knowing the host's vocabulary.
 */
function PullRequestPageHead(props: {
  number: number;
  title: string;
  workspace: boolean;
  state: "open" | "draft" | "merged" | "closed";
  stateLabel: string;
  url: string;
  author: string | null;
  base?: string | undefined;
  head?: string | undefined;
  branchFallback: string;
  updatedAt?: string | undefined;
  additions?: number | undefined;
  deletions?: number | undefined;
  changedFiles?: number | undefined;
  api: ReturnType<typeof useGitApi>;
  environmentId?: string | undefined;
  breakdownReference: PullRequestRef | null;
  breakdown?: ChangeBreakdown | undefined;
  checksState?: "passing" | "failing" | "pending" | undefined;
  reviewDecision?: "approved" | "changes_requested" | "review_required" | undefined;
  conflicting: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const command = `gh pr checkout ${props.number}`;
  const updated = props.updatedAt ? formatRelativeTime(props.updatedAt) : null;
  const checks =
    props.checksState === "passing"
      ? { label: "All checks passed", tone: "good" }
      : props.checksState === "failing"
        ? { label: "Some checks failed", tone: "bad" }
        : props.checksState === "pending"
          ? { label: "Checks are running", tone: "wait" }
          : null;
  const review =
    props.reviewDecision === "approved"
      ? "Approved"
      : props.reviewDecision === "changes_requested"
        ? "Changes requested"
        : props.reviewDecision === "review_required"
          ? "Waiting for review"
          : null;
  return (
    <header className="pr-page-head">
      <p className="pr-page-kicker">
        {!props.workspace ? <span className="pr-state" data-state={props.state} /> : null}
        <span className="pr-page-status" data-state={props.state}>
          {props.stateLabel}
        </span>
        {props.workspace ? (
          <span className="tabular-nums">#{props.number}</span>
        ) : (
          <button
            type="button"
            className="pr-page-link"
            title="Open this pull request in your browser"
            onClick={() => {
              void openLink(props.url, { force: "system" }).catch(() => undefined);
            }}
          >
            #{props.number}
            <ExternalLinkIcon aria-hidden="true" size={11} />
          </button>
        )}
        {props.author ? <span>by @{props.author}</span> : null}
        {updated ? (
          <span>
            · updated {updated.value}
            {updated.suffix ? ` ${updated.suffix}` : ""}
          </span>
        ) : null}
      </p>
      <h2 className="pr-page-title">{props.title}</h2>
      <div className="pr-page-flow" title="Changes from the right branch merge into the left one">
        {props.base && props.head ? (
          <>
            <span className="pr-page-ref">{props.base}</span>
            <ArrowLeft aria-hidden="true" size={12} />
            <span className="pr-page-ref">{props.head}</span>
          </>
        ) : (
          <span className="pr-page-ref">{props.branchFallback}</span>
        )}
      </div>
      <div className="pr-page-facts">
        {props.changedFiles !== undefined ||
        props.additions !== undefined ||
        props.deletions !== undefined ? (
          <span className="pr-page-fact">
            {props.workspace ? <FileDiff aria-hidden="true" size={14} /> : null}
            {props.changedFiles === undefined ? null : (
              <span>
                {props.changedFiles} {props.changedFiles === 1 ? "file" : "files"}
              </span>
            )}
            <PullRequestChangeBreakdownStat
              api={props.api}
              environmentId={props.environmentId}
              reference={props.breakdownReference}
              additions={props.additions}
              deletions={props.deletions}
              breakdown={props.breakdown}
              eager
            />
          </span>
        ) : null}
        {checks ? (
          <span className="pr-page-fact" data-tone={checks.tone}>
            <CheckCircle2 aria-hidden="true" size={12} />
            {checks.label}
          </span>
        ) : null}
        {review ? <span className="pr-page-fact">{review}</span> : null}
        {props.conflicting ? (
          <span className="pr-page-fact" data-tone="bad">
            Has merge conflicts
          </span>
        ) : null}
        {!props.workspace ? (
          <button
            type="button"
            className="pr-page-copy"
            title="Copy the command that checks this pull request out in a terminal"
            onClick={() => {
              void navigator.clipboard
                .writeText(command)
                .then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1600);
                })
                .catch(() => undefined);
            }}
          >
            <code>{command}</code>
            {copied ? (
              <span className="pr-page-copied">Copied</span>
            ) : (
              <CopyIcon aria-hidden="true" size={12} />
            )}
          </button>
        ) : null}
      </div>
    </header>
  );
}
