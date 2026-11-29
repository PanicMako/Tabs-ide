import { FileDiff, type FileDiffMetadata, Virtualizer } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  EnvironmentId,
  ThreadId,
  type CheckpointDiffRepository,
  type TurnId,
} from "@tabs/contracts";
import { isTestFilePath } from "@tabs/shared/testFiles";
import { useHideTestFilesStore } from "~/stores/hideTestFilesStore";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  Rows3Icon,
  TextWrapIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { openInPreferredEditor } from "../editorPreferences";
import { checkpointDiffQueryOptions } from "~/lib/providerReactQuery";
import { cn } from "~/lib/utils";
import { readNativeApi } from "../nativeApi";
import { environmentApi } from "../connection/environmentApiRegistry";
import { useEnvironmentKind } from "../connection/environmentKind";
import {
  checkpointFileRelativePath,
  groupCheckpointFiles,
} from "../lib/checkpointRepositoryGroups";
import { resolvePathLinkTarget } from "../terminal-links";
import { parseDiffRouteSearch, stripDiffSearchParams } from "../diffRouteSearch";
import { useTheme } from "../hooks/useTheme";
import {
  getRenderablePatch,
  resolveFileDiffPath,
  type RenderablePatch,
} from "../lib/diffRendering";
import { useComposerReviewComments } from "../hooks/useComposerReviewComments";
import { ConversationFileDiff } from "./diffs/ConversationFileDiff";
import { resolveDiffThemeName } from "../lib/diffRendering";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { readModelStateAtom } from "../state/readModel";
import { useVcs } from "../state/vcs";
import { useSettings } from "../hooks/useSettings";
import { formatShortTimestamp } from "../timestampFormat";
import { DiffPanelLoadingState, DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { DIFF_PANEL_UNSAFE_CSS } from "../lib/diffSurfaceCss";
import { ToggleGroup, Toggle } from "./ui/toggle-group";
import { HideTestFilesToggle } from "./HideTestFilesToggle";

type DiffRenderMode = "stacked" | "split";
type DiffThemeType = "light" | "dark";

function buildFileDiffRenderKey(fileDiff: FileDiffMetadata): string {
  return fileDiff.cacheKey ?? `${fileDiff.prevName ?? "none"}:${fileDiff.name}`;
}

function stockRepositoryPatch(value: unknown) {
  if (
    typeof value !== "object" ||
    value === null ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !("relativePath" in value) ||
    typeof value.relativePath !== "string" ||
    !("repositoryPath" in value) ||
    typeof value.repositoryPath !== "string" ||
    !("diff" in value) ||
    typeof value.diff !== "string"
  )
    return [];
  return [
    {
      repository: {
        name: value.name,
        pathPrefix: value.relativePath,
        checkoutPath: value.repositoryPath,
      },
      diff: value.diff,
    },
  ];
}

interface DiffPanelProps {
  mode?: DiffPanelMode;
}

export { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";

export default function DiffPanel({ mode = "inline" }: DiffPanelProps) {
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const settings = useSettings();
  const [diffRenderMode, setDiffRenderMode] = useState<DiffRenderMode>("stacked");
  const [diffWordWrap, setDiffWordWrap] = useState(settings.diffWordWrap);
  const patchViewportRef = useRef<HTMLDivElement>(null);
  const turnStripRef = useRef<HTMLDivElement>(null);
  const previousDiffOpenRef = useRef(false);
  const [canScrollTurnStripLeft, setCanScrollTurnStripLeft] = useState(false);
  const [canScrollTurnStripRight, setCanScrollTurnStripRight] = useState(false);
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const routeEnvironmentId = useParams({
    strict: false,
    select: (params) =>
      params.environmentId ? EnvironmentId.makeUnsafe(params.environmentId) : null,
  });
  const isT3 = useEnvironmentKind(routeEnvironmentId) === "t3";
  const diffSearch = useSearch({ strict: false, select: (search) => parseDiffRouteSearch(search) });
  const diffOpen = diffSearch.diff === "1";
  const activeThreadId = routeThreadId;
  const {
    comments: reviewComments,
    addComment,
    removeComment,
  } = useComposerReviewComments(activeThreadId, routeEnvironmentId);
  const activeThread = useAtomValue(readModelStateAtom, (state) =>
    activeThreadId
      ? state.threads.find(
          (thread) => thread.id === activeThreadId && thread.environmentId === routeEnvironmentId,
        )
      : undefined,
  );
  const activeProjectId = activeThread?.projectId ?? null;
  const activeProject = useAtomValue(readModelStateAtom, (state) =>
    activeProjectId
      ? state.projects.find(
          (project) =>
            project.id === activeProjectId && project.environmentId === activeThread?.environmentId,
        )
      : undefined,
  );
  const activeCwd = activeThread?.worktreePath ?? activeProject?.cwd;
  const { branches: gitBranches } = useVcs(
    isT3 ? null : (activeCwd ?? null),
    activeThread?.environmentId,
  );
  const { turnDiffSummaries, inferredCheckpointTurnCountByTurnId } =
    useTurnDiffSummaries(activeThread);
  const orderedTurnDiffSummaries = useMemo(
    () =>
      [...turnDiffSummaries].toSorted((left, right) => {
        const leftTurnCount =
          left.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[left.turnId] ?? 0;
        const rightTurnCount =
          right.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[right.turnId] ?? 0;
        if (leftTurnCount !== rightTurnCount) {
          return rightTurnCount - leftTurnCount;
        }
        return right.completedAt.localeCompare(left.completedAt);
      }),
    [inferredCheckpointTurnCountByTurnId, turnDiffSummaries],
  );

  const selectedTurnId = diffSearch.diffTurnId ?? null;
  const selectedFilePath = selectedTurnId !== null ? (diffSearch.diffFilePath ?? null) : null;
  const selectedTurn =
    selectedTurnId === null
      ? undefined
      : (orderedTurnDiffSummaries.find((summary) => summary.turnId === selectedTurnId) ??
        orderedTurnDiffSummaries[0]);
  const reviewSectionId = selectedTurn ? `turn:${selectedTurn.turnId}` : "conversation-diff";
  const reviewSectionTitle = selectedTurn ? "Turn changes" : "Conversation changes";
  const selectedCheckpointTurnCount =
    selectedTurn &&
    (selectedTurn.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[selectedTurn.turnId]);
  const selectedCheckpointRange = useMemo(
    () =>
      typeof selectedCheckpointTurnCount === "number"
        ? {
            fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
            toTurnCount: selectedCheckpointTurnCount,
          }
        : null,
    [selectedCheckpointTurnCount],
  );
  const conversationCheckpointTurnCount = useMemo(() => {
    const turnCounts = orderedTurnDiffSummaries
      .map(
        (summary) =>
          summary.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[summary.turnId],
      )
      .filter((value): value is number => typeof value === "number");
    if (turnCounts.length === 0) {
      return undefined;
    }
    const latest = Math.max(...turnCounts);
    return latest > 0 ? latest : undefined;
  }, [inferredCheckpointTurnCountByTurnId, orderedTurnDiffSummaries]);
  const conversationCheckpointRange = useMemo(
    () =>
      !selectedTurn && typeof conversationCheckpointTurnCount === "number"
        ? {
            fromTurnCount: 0,
            toTurnCount: conversationCheckpointTurnCount,
          }
        : null,
    [conversationCheckpointTurnCount, selectedTurn],
  );
  const activeCheckpointRange = selectedTurn
    ? selectedCheckpointRange
    : conversationCheckpointRange;
  const canReviewCheckpoints = isT3
    ? Boolean(activeThread?.worktreePath || orderedTurnDiffSummaries.length > 0)
    : (gitBranches?.isRepo ?? true) ||
      orderedTurnDiffSummaries.some((summary) => Boolean(summary.repositories?.length));
  const closeDiffPanel = useCallback(() => {
    if (!activeThreadId || !routeEnvironmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: routeEnvironmentId, threadId: activeThreadId },
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: undefined };
      },
    });
  }, [activeThreadId, navigate, routeEnvironmentId]);
  const conversationCacheScope = useMemo(() => {
    if (selectedTurn || orderedTurnDiffSummaries.length === 0) {
      return null;
    }
    return `conversation:${orderedTurnDiffSummaries.map((summary) => summary.turnId).join(",")}`;
  }, [orderedTurnDiffSummaries, selectedTurn]);
  const activeCheckpointDiffQuery = useQuery(
    checkpointDiffQueryOptions({
      threadId: activeThreadId,
      environmentId: routeEnvironmentId,
      fromTurnCount: activeCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: activeCheckpointRange?.toTurnCount ?? null,
      cacheScope: selectedTurn ? `turn:${selectedTurn.turnId}` : conversationCacheScope,
      enabled: canReviewCheckpoints,
    }),
  );
  const selectedTurnCheckpointDiff = selectedTurn
    ? activeCheckpointDiffQuery.data?.diff
    : undefined;
  const conversationCheckpointDiff = selectedTurn
    ? undefined
    : activeCheckpointDiffQuery.data?.diff;
  const isLoadingCheckpointDiff = activeCheckpointDiffQuery.isLoading;
  const checkpointDiffError =
    activeCheckpointDiffQuery.error instanceof Error
      ? activeCheckpointDiffQuery.error.message
      : activeCheckpointDiffQuery.error
        ? "Failed to load checkpoint diff."
        : null;

  const selectedPatch = selectedTurn ? selectedTurnCheckpointDiff : conversationCheckpointDiff;
  const hasResolvedPatch = typeof selectedPatch === "string";
  const responseRepositories = activeCheckpointDiffQuery.data?.repositories;
  const stockRepositories = useMemo(
    () =>
      isT3 && Array.isArray(responseRepositories)
        ? responseRepositories.flatMap(stockRepositoryPatch)
        : [],
    [isT3, responseRepositories],
  );
  const hasNoNetChanges =
    hasResolvedPatch &&
    selectedPatch.trim().length === 0 &&
    !stockRepositories.some(({ diff }) => diff.trim().length > 0);
  const renderablePatch = useMemo((): RenderablePatch | null => {
    const scope = `diff-panel:${resolvedTheme}`;
    const primary = getRenderablePatch(selectedPatch, scope);
    if (stockRepositories.length === 0) return primary;
    const files = primary?.kind === "files" ? [...primary.files] : [];
    let rawReason = primary?.kind === "raw" ? primary.reason : undefined;
    for (const { repository, diff } of stockRepositories) {
      const patch = getRenderablePatch(diff, `${scope}:${repository.checkoutPath}`);
      if (patch?.kind === "raw") rawReason ??= patch.reason;
      if (patch?.kind !== "files") continue;
      const prefix = repository.pathPrefix ? `${repository.pathPrefix}/` : "";
      for (const file of patch.files) {
        files.push({
          ...file,
          name: `${prefix}${file.name}`,
          ...(file.prevName === undefined ? {} : { prevName: `${prefix}${file.prevName}` }),
        });
      }
    }
    if (rawReason) {
      return {
        kind: "raw",
        reason: rawReason,
        text: [selectedPatch, ...stockRepositories.map(({ diff }) => diff)].join("\n"),
      };
    }
    return files.length > 0 ? { kind: "files", files } : null;
  }, [resolvedTheme, selectedPatch, stockRepositories]);
  const hideTestFiles = useHideTestFilesStore((state) => state.hidden);
  const allRenderableFiles = useMemo(() => {
    if (!renderablePatch || renderablePatch.kind !== "files") {
      return [];
    }
    return renderablePatch.files.toSorted((left, right) =>
      resolveFileDiffPath(left).localeCompare(resolveFileDiffPath(right), undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );
  }, [renderablePatch]);
  const testFileCount = useMemo(
    () => allRenderableFiles.filter((file) => isTestFilePath(resolveFileDiffPath(file))).length,
    [allRenderableFiles],
  );
  const renderableFiles = useMemo(
    () =>
      hideTestFiles
        ? allRenderableFiles.filter((file) => {
            const path = resolveFileDiffPath(file);
            return path === selectedFilePath || !isTestFilePath(path);
          })
        : allRenderableFiles,
    [allRenderableFiles, hideTestFiles, selectedFilePath],
  );
  const hiddenTestFileCount = allRenderableFiles.length - renderableFiles.length;
  const repositoryGroups = useMemo(
    () =>
      groupCheckpointFiles(
        renderableFiles,
        isT3 ? stockRepositories.map(({ repository }) => repository) : responseRepositories,
        resolveFileDiffPath,
      ),
    [isT3, renderableFiles, responseRepositories, stockRepositories],
  );

  useEffect(() => {
    if (diffOpen && !previousDiffOpenRef.current) {
      setDiffWordWrap(settings.diffWordWrap);
    }
    previousDiffOpenRef.current = diffOpen;
  }, [diffOpen, settings.diffWordWrap]);

  useEffect(() => {
    if (!selectedFilePath || !patchViewportRef.current) {
      return;
    }
    const target = Array.from(
      patchViewportRef.current.querySelectorAll<HTMLElement>("[data-diff-file-path]"),
    ).find((element) => element.dataset.diffFilePath === selectedFilePath);
    target?.scrollIntoView({ block: "nearest" });
  }, [selectedFilePath, renderableFiles]);

  const openDiffFileInEditor = useCallback(
    (filePath: string, repository: CheckpointDiffRepository | null) => {
      const cwd = repository?.checkoutPath ?? activeCwd;
      const relative = checkpointFileRelativePath(filePath, repository);
      const targetPath = cwd ? resolvePathLinkTarget(relative, cwd) : filePath;
      const api = routeEnvironmentId
        ? environmentApi(routeEnvironmentId)
        : Promise.resolve(readNativeApi());
      void api
        .then((value) => (value ? openInPreferredEditor(value, targetPath) : null))
        .catch((error) => {
          console.warn("Failed to open diff file in editor.", error);
        });
    },
    [activeCwd, routeEnvironmentId],
  );

  const selectTurn = (turnId: TurnId) => {
    if (!activeThread?.environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: activeThread.environmentId, threadId: activeThread.id },
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: "1", diffTurnId: turnId };
      },
    });
  };
  const selectWholeConversation = () => {
    if (!activeThread?.environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: activeThread.environmentId, threadId: activeThread.id },
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: "1" };
      },
    });
  };
  const updateTurnStripScrollState = useCallback(() => {
    const element = turnStripRef.current;
    if (!element) {
      setCanScrollTurnStripLeft(false);
      setCanScrollTurnStripRight(false);
      return;
    }

    const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth);
    setCanScrollTurnStripLeft(element.scrollLeft > 4);
    setCanScrollTurnStripRight(element.scrollLeft < maxScrollLeft - 4);
  }, []);
  const scrollTurnStripBy = useCallback((offset: number) => {
    const element = turnStripRef.current;
    if (!element) return;
    element.scrollBy({ left: offset, behavior: "smooth" });
  }, []);
  const onTurnStripWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const element = turnStripRef.current;
    if (!element) return;
    if (element.scrollWidth <= element.clientWidth + 1) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

    event.preventDefault();
    element.scrollBy({ left: event.deltaY, behavior: "auto" });
  }, []);

  useEffect(() => {
    const element = turnStripRef.current;
    if (!element) return;

    const frameId = window.requestAnimationFrame(() => updateTurnStripScrollState());
    const onScroll = () => updateTurnStripScrollState();

    element.addEventListener("scroll", onScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => updateTurnStripScrollState());
    resizeObserver.observe(element);

    return () => {
      window.cancelAnimationFrame(frameId);
      element.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
    };
  }, [updateTurnStripScrollState]);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => updateTurnStripScrollState());
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [orderedTurnDiffSummaries, selectedTurnId, updateTurnStripScrollState]);

  useEffect(() => {
    const element = turnStripRef.current;
    if (!element) return;

    const selectedChip = element.querySelector<HTMLElement>("[data-turn-chip-selected='true']");
    selectedChip?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [selectedTurn?.turnId, selectedTurnId]);

  const headerRow = (
    <>
      <div className="relative min-w-0 flex-1 [-webkit-app-region:no-drag]">
        {canScrollTurnStripLeft && (
          <div className="pointer-events-none absolute inset-y-0 left-8 z-10 w-7 bg-linear-to-r from-card to-transparent" />
        )}
        {canScrollTurnStripRight && (
          <div className="pointer-events-none absolute inset-y-0 right-8 z-10 w-7 bg-linear-to-l from-card to-transparent" />
        )}
        <button
          type="button"
          className={cn(
            "absolute left-0 top-1/2 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-small border bg-background/90 text-muted-foreground transition-colors",
            canScrollTurnStripLeft
              ? "border-border/70 hover:border-border hover:text-foreground"
              : "cursor-not-allowed border-border/40 text-muted-foreground/40",
          )}
          onClick={() => scrollTurnStripBy(-180)}
          disabled={!canScrollTurnStripLeft}
          aria-label="Scroll turn list left"
        >
          <ChevronLeftIcon className="size-3.5" />
        </button>
        <button
          type="button"
          className={cn(
            "absolute right-0 top-1/2 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-small border bg-background/90 text-muted-foreground transition-colors",
            canScrollTurnStripRight
              ? "border-border/70 hover:border-border hover:text-foreground"
              : "cursor-not-allowed border-border/40 text-muted-foreground/40",
          )}
          onClick={() => scrollTurnStripBy(180)}
          disabled={!canScrollTurnStripRight}
          aria-label="Scroll turn list right"
        >
          <ChevronRightIcon className="size-3.5" />
        </button>
        <div
          ref={turnStripRef}
          className="turn-chip-strip flex gap-1 overflow-x-auto px-8 py-0.5"
          onWheel={onTurnStripWheel}
        >
          <button
            type="button"
            className="shrink-0 rounded-control"
            onClick={selectWholeConversation}
            data-turn-chip-selected={selectedTurnId === null}
          >
            <div
              className={cn(
                "rounded-control border px-2 py-1 text-left transition-colors",
                selectedTurnId === null
                  ? "border-border bg-accent text-accent-foreground"
                  : "border-border/70 bg-background/70 text-muted-foreground/80 hover:border-border hover:text-foreground/80",
              )}
            >
              <div className="text-[10px] leading-tight font-medium">All turns</div>
            </div>
          </button>
          {orderedTurnDiffSummaries.map((summary) => (
            <button
              key={summary.turnId}
              type="button"
              className="shrink-0 rounded-control"
              onClick={() => selectTurn(summary.turnId)}
              title={summary.turnId}
              data-turn-chip-selected={summary.turnId === selectedTurn?.turnId}
            >
              <div
                className={cn(
                  "rounded-control border px-2 py-1 text-left transition-colors",
                  summary.turnId === selectedTurn?.turnId
                    ? "border-border bg-accent text-accent-foreground"
                    : "border-border/70 bg-background/70 text-muted-foreground/80 hover:border-border hover:text-foreground/80",
                )}
              >
                <div className="flex items-center gap-1">
                  <span className="text-[10px] leading-tight font-medium">
                    Turn{" "}
                    {summary.checkpointTurnCount ??
                      inferredCheckpointTurnCountByTurnId[summary.turnId] ??
                      "?"}
                  </span>
                  <span className="text-[9px] leading-tight opacity-70">
                    {formatShortTimestamp(summary.completedAt, settings.timestampFormat)}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        <ToggleGroup
          className="shrink-0"
          variant="outline"
          size="xs"
          value={[diffRenderMode]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "stacked" || next === "split") {
              setDiffRenderMode(next);
            }
          }}
        >
          <Toggle aria-label="Stacked diff view" value="stacked">
            <Rows3Icon className="size-3" />
          </Toggle>
          <Toggle aria-label="Split diff view" value="split">
            <Columns2Icon className="size-3" />
          </Toggle>
        </ToggleGroup>
        <HideTestFilesToggle testFileCount={testFileCount} hiddenFileCount={hiddenTestFileCount} />
        <Toggle
          aria-label={diffWordWrap ? "Disable diff line wrapping" : "Enable diff line wrapping"}
          title={diffWordWrap ? "Disable line wrapping" : "Enable line wrapping"}
          variant="outline"
          size="xs"
          pressed={diffWordWrap}
          onPressedChange={(pressed) => {
            setDiffWordWrap(Boolean(pressed));
          }}
        >
          <TextWrapIcon className="size-3" />
        </Toggle>
        <button
          type="button"
          className="inline-flex size-6 items-center justify-center rounded-small border border-border/70 bg-background/90 text-muted-foreground transition-colors hover:border-border hover:text-foreground"
          onClick={closeDiffPanel}
          aria-label="Close diff panel"
          title="Close diff panel"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
    </>
  );

  return (
    <DiffPanelShell mode={mode} header={headerRow}>
      {!activeThread ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          Select a thread to inspect turn diffs.
        </div>
      ) : !canReviewCheckpoints ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          Turn diffs are unavailable because this project is not a git repository.
        </div>
      ) : orderedTurnDiffSummaries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          No completed turns yet.
        </div>
      ) : (
        <>
          <div
            ref={patchViewportRef}
            className="diff-panel-viewport min-h-0 min-w-0 flex-1 overflow-hidden"
          >
            {checkpointDiffError && !renderablePatch && (
              <div className="px-3">
                <p className="mb-2 text-[11px] text-destructive-foreground">
                  {checkpointDiffError}
                </p>
              </div>
            )}
            {!renderablePatch ? (
              isLoadingCheckpointDiff ? (
                <DiffPanelLoadingState label="Loading checkpoint diff..." />
              ) : (
                <div className="flex h-full items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                  <p>
                    {hasNoNetChanges
                      ? "No net changes in this selection."
                      : "No patch available for this selection."}
                  </p>
                </div>
              )
            ) : renderablePatch.kind === "files" ? (
              <Virtualizer
                className="diff-render-surface h-full min-h-0 overflow-auto px-2 pb-2"
                config={{
                  overscrollSize: 600,
                  intersectionObserverMargin: 1200,
                }}
              >
                {repositoryGroups.map(({ repository, files }) => (
                  <Fragment key={repository?.checkoutPath ?? "ungrouped"}>
                    {repository && (
                      <h3 className="flex items-center gap-2 px-2 py-2 text-xs font-medium text-foreground">
                        <span className="truncate">{repository.name}</span>
                        {repository.pathPrefix && (
                          <span className="truncate font-mono text-[11px] font-normal text-muted-foreground">
                            {repository.pathPrefix}
                          </span>
                        )}
                      </h3>
                    )}
                    {files.map((fileDiff) => {
                      const filePath = resolveFileDiffPath(fileDiff);
                      const fileKey = buildFileDiffRenderKey(fileDiff);
                      const themedFileKey = `${routeEnvironmentId}:${activeThreadId}:${reviewSectionId}:${fileKey}:${resolvedTheme}`;
                      const options = {
                        diffStyle: diffRenderMode === "split" ? "split" : "unified",
                        lineDiffType: "none",
                        overflow: diffWordWrap ? "wrap" : "scroll",
                        theme: resolveDiffThemeName(resolvedTheme),
                        themeType: resolvedTheme as DiffThemeType,
                        unsafeCSS: DIFF_PANEL_UNSAFE_CSS,
                      } as const;
                      return (
                        <div
                          key={themedFileKey}
                          data-diff-file-path={filePath}
                          className="diff-render-file mb-2 rounded-control first:mt-2 last:mb-0"
                          onClickCapture={
                            isT3
                              ? undefined
                              : (event) => {
                                  const nativeEvent = event.nativeEvent as MouseEvent;
                                  const composedPath = nativeEvent.composedPath?.() ?? [];
                                  if (
                                    composedPath.some(
                                      (node) =>
                                        node instanceof Element &&
                                        node.hasAttribute("data-diff-comment-action"),
                                    )
                                  )
                                    return;
                                  const clickedHeader = composedPath.some((node) => {
                                    if (!(node instanceof Element)) return false;
                                    return node.hasAttribute("data-title");
                                  });
                                  if (!clickedHeader) return;
                                  openDiffFileInEditor(filePath, repository);
                                }
                          }
                        >
                          {isT3 ? (
                            <FileDiff fileDiff={fileDiff} options={options} />
                          ) : (
                            <ConversationFileDiff
                              fileDiff={fileDiff}
                              filePath={filePath}
                              sectionId={reviewSectionId}
                              sectionTitle={reviewSectionTitle}
                              comments={reviewComments}
                              onAddComment={addComment}
                              onRemoveComment={removeComment}
                              options={options}
                            />
                          )}
                        </div>
                      );
                    })}
                  </Fragment>
                ))}
              </Virtualizer>
            ) : (
              <div className="h-full overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-[11px] text-muted-foreground/75">{renderablePatch.reason}</p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-surface border border-border/70 bg-background/70 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground/90",
                      diffWordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch.text}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </DiffPanelShell>
  );
}
