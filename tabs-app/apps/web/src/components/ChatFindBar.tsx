import type {
  EnvironmentId,
  ServerProviderSkill,
  OrchestrationV2GetThreadFindContextResult,
  OrchestrationV2SearchThreadResult,
} from "@tabs/contracts";
import "./chat/conversation-cards.css";
import type { CodexArtifactTemplate } from "@tabs/client-runtime/codex-artifact-templates";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { deriveDisplayedUserMessageState } from "@tabs/shared/userPromptText";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@tabs/shared/proposedPlanText";
import {
  clearFindHighlights,
  findTextRanges,
  nextMatchIndex,
  paintFindHighlights,
} from "~/lib/chatFind";
import type { ThreadFindTarget } from "~/lib/threadFindNavigation";
import ChatMarkdown from "./ChatMarkdown";
import { UserMessageBody } from "./chat/MessagesTimeline";
import {
  getVirtualTimelineFind,
  subscribeVirtualTimelineFindRegistry,
} from "./chat/timelineVirtualFind";

type HistoryMatch = OrchestrationV2SearchThreadResult["matches"][number];
type HistoryContext = OrchestrationV2GetThreadFindContextResult;
const NO_RANGES: readonly Range[] = [];

export interface ChatFindHistory {
  search: (
    query: string,
    signal: AbortSignal,
    onProgress?: (result: OrchestrationV2SearchThreadResult) => void,
  ) => Promise<OrchestrationV2SearchThreadResult>;
  context: (match: HistoryMatch, signal: AbortSignal) => Promise<HistoryContext>;
}

type HistorySearchState =
  | { query: string; status: "error" }
  | {
      query: string;
      status: "ready";
      result: OrchestrationV2SearchThreadResult;
      index: number;
      counting: boolean;
    };

function watchFindText(element: HTMLElement, repaint: () => void) {
  let frame: number | undefined;
  const observer = new MutationObserver((mutations) => {
    if (frame !== undefined) return;
    const scope = "[data-chat-find-text]";
    if (
      element.hasAttribute("data-chat-messages") &&
      !mutations.some((mutation) => {
        const target =
          mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        if (target?.closest(scope)) return true;
        return [...mutation.addedNodes, ...mutation.removedNodes].some(
          (node) => node instanceof Element && (node.matches(scope) || node.querySelector(scope)),
        );
      })
    ) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = undefined;
      repaint();
    });
  });
  observer.observe(element, { childList: true, characterData: true, subtree: true });
  return () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}

function mountedFindItem(root: HTMLElement | null, match: HistoryMatch) {
  const attribute = match.role === "plan" ? "data-plan-id" : "data-message-id";
  const id = match.role === "plan" ? match.planId : match.messageId;
  return root?.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(id)}"]`);
}

function findHistoryMatch(state: Extract<HistorySearchState, { status: "ready" }>) {
  let index = state.index;
  for (const match of state.result.matches) {
    const count = match.occurrenceCount ?? 1;
    if (index < count) return { match, occurrence: index };
    index -= count;
  }
  return undefined;
}

function rebaseHistoryIndex(
  previous: HistorySearchState | null,
  query: string,
  result: OrchestrationV2SearchThreadResult,
  target?: ThreadFindTarget,
) {
  const selected =
    previous?.status === "ready" && previous.query === query
      ? findHistoryMatch(previous)
      : undefined;
  let index = 0;
  for (const match of result.matches) {
    const count = match.occurrenceCount ?? 1;
    if (
      selected
        ? match.sourceThreadId === selected.match.sourceThreadId &&
          match.sourceItemId === selected.match.sourceItemId
        : match.role !== "plan" && match.messageId === target?.messageId
    ) {
      return index + Math.min(selected?.occurrence ?? 0, count - 1);
    }
    index += count;
  }
  return 0;
}

function EarlierMessages({
  match,
  occurrence,
  value,
  query,
  cwd,
  environmentId,
  skills,
  onUseArtifactTemplate,
  workspaceRoot,
}: {
  match: HistoryMatch;
  occurrence: number;
  value: HistoryContext | null | undefined;
  query: string;
  cwd: string | undefined;
  environmentId: EnvironmentId | undefined;
  skills: readonly ServerProviderSkill[] | undefined;
  onUseArtifactTemplate: ((template: CodexArtifactTemplate) => void) | undefined;
  workspaceRoot: string | undefined;
}) {
  const selection = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = selection.current;
    if (!element) return;
    let reveal = true;
    const paint = () => {
      const current = findTextRanges(element, query, 1, occurrence)[0];
      paintFindHighlights(findTextRanges(element, query), current, reveal);
      if (reveal && !current) element.scrollIntoView({ block: "nearest" });
      if (current) reveal = false;
    };
    paint();
    return watchFindText(element, paint);
  }, [value, match, occurrence, query]);

  return (
    <section
      aria-label={
        match.role === "plan" ? "Earlier conversation results" : "Earlier conversation messages"
      }
      data-shape="surface"
      tabIndex={0}
      className="max-h-[min(55vh,28rem)] w-md max-w-full overflow-auto rounded-surface border border-border bg-popover text-popover-foreground shadow-md"
    >
      {value === undefined ? (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          Loading earlier conversation…
        </p>
      ) : value === null || value.items.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {value === null
            ? "Could not load this part of the conversation."
            : "This result is no longer available."}
        </p>
      ) : (
        value.items.map((row) => {
          const { item } = row;
          if (
            item.type !== "user_message" &&
            item.type !== "assistant_message" &&
            item.type !== "proposed_plan"
          )
            return null;
          const selected =
            row.sourceItemId === match.sourceItemId && row.sourceThreadId === match.sourceThreadId;
          return (
            <article
              key={JSON.stringify([row.sourceThreadId, row.sourceItemId])}
              ref={selected ? selection : undefined}
              aria-current={selected ? "true" : undefined}
              className="border-b border-border px-3 py-2 last:border-b-0"
            >
              {item.type !== "proposed_plan" && (
                <p data-chat-find-ignore className="mb-1 text-xs font-medium text-muted-foreground">
                  {item.type === "user_message" ? "You" : "Assistant"}
                </p>
              )}
              {item.type === "user_message" ? (
                <EarlierUserMessage
                  text={item.text}
                  cwd={cwd}
                  environmentId={environmentId}
                  skills={skills}
                  workspaceRoot={workspaceRoot}
                />
              ) : item.type === "proposed_plan" ? (
                <>
                  <h3 data-chat-find-text className="mb-1 text-xs font-medium">
                    {proposedPlanTitle(item.markdown) ?? "Proposed plan"}
                  </h3>
                  <div data-chat-find-text>
                    <ChatMarkdown
                      text={stripDisplayedPlanMarkdown(item.markdown)}
                      cwd={cwd}
                      environmentId={environmentId}
                    />
                  </div>
                </>
              ) : (
                <div data-chat-find-text>
                  <ChatMarkdown
                    text={item.text || (item.streaming ? "" : "(empty response)")}
                    assistantFileChips
                    cwd={cwd}
                    environmentId={environmentId}
                    skills={skills}
                    onUseArtifactTemplate={onUseArtifactTemplate}
                    isStreaming={item.streaming}
                  />
                </div>
              )}
            </article>
          );
        })
      )}
    </section>
  );
}

function EarlierUserMessage({
  text,
  cwd,
  environmentId,
  skills,
  workspaceRoot,
}: {
  text: string;
  cwd: string | undefined;
  environmentId: EnvironmentId | undefined;
  skills: readonly ServerProviderSkill[] | undefined;
  workspaceRoot: string | undefined;
}) {
  const message = deriveDisplayedUserMessageState(text);
  return (
    <UserMessageBody
      text={message.visibleText}
      terminalContexts={message.contexts}
      environmentId={environmentId}
      skills={skills}
      workspaceRoot={workspaceRoot}
      markdownCwd={cwd}
    />
  );
}

/** Find in the conversation: highlights every match, Enter for the next one, Escape to close. */
export function ChatFindBar({
  root,
  focusTick,
  onClose,
  history,
  historyRevision,
  cwd,
  environmentId,
  skills,
  onUseArtifactTemplate,
  workspaceRoot,
  initialTarget,
}: {
  root: RefObject<HTMLElement | null>;
  /** Changes each time the shortcut is pressed again, to put the cursor back in the box. */
  focusTick: number;
  onClose: () => void;
  history?: ChatFindHistory | undefined;
  historyRevision?: string | undefined;
  cwd?: string | undefined;
  environmentId?: EnvironmentId | undefined;
  skills?: readonly ServerProviderSkill[] | undefined;
  onUseArtifactTemplate?: ((template: CodexArtifactTemplate) => void) | undefined;
  workspaceRoot?: string | undefined;
  initialTarget?: (ThreadFindTarget & { threadId: HistoryMatch["sourceThreadId"] }) | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialTarget?.query ?? "");
  const targetRef = useRef(initialTarget);
  const [localResults, setLocalResults] = useState<{ query: string; ranges: Range[] }>();
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const lastHistoryRevision = useRef(historyRevision);
  const [historyState, setHistoryState] = useState<HistorySearchState | null>(null);
  const [mountedMatch, setMountedMatch] = useState<HistoryMatch>();
  const [historicalContext, setHistoricalContext] = useState<{
    match: HistoryMatch;
    value?: HistoryContext | null;
  } | null>(null);
  const [, setRegistryTick] = useState(0);
  const [timelineRevision, setTimelineRevision] = useState(0);
  const [, setVirtualMountTick] = useState(0);
  const virtualFind = getVirtualTimelineFind(root.current);

  useEffect(() => {
    const element = root.current;
    return subscribeVirtualTimelineFindRegistry(element, () => setRegistryTick((tick) => tick + 1));
  }, [root]);

  useEffect(() => {
    if (!virtualFind) return;
    return virtualFind.subscribe(() => setTimelineRevision((revision) => revision + 1));
  }, [virtualFind]);

  useEffect(
    () => () => {
      getVirtualTimelineFind(root.current)?.revealRow(null);
    },
    [root],
  );

  const submittedQuery = query.trim();
  useEffect(() => {
    if (!submittedQuery) {
      virtualFind?.revealRow(null);
    }
  }, [submittedQuery, virtualFind]);

  const ranges = localResults?.query === submittedQuery ? localResults.ranges : NO_RANGES;
  const currentHistory = historyState?.query === submittedQuery ? historyState : null;
  const historyResult = currentHistory?.status === "ready" ? currentHistory : null;
  const selection = historyResult ? findHistoryMatch(historyResult) : undefined;
  const activeMatch = selection?.match;
  const occurrence = selection?.occurrence ?? 0;
  const historyCount =
    historyResult?.result.matches.reduce(
      (total, match) => total + (match.occurrenceCount ?? 1),
      0,
    ) ?? 0;
  const useVirtualLocal = !history && Boolean(virtualFind?.isVirtualized);
  const virtualLocalHits =
    useVirtualLocal && virtualFind && submittedQuery
      ? virtualFind.searchLocalRows(submittedQuery, root.current)
      : [];
  const localCount = useVirtualLocal ? virtualLocalHits.length : ranges.length;
  const localIndex = localCount > 0 ? Math.min(index, localCount - 1) : 0;
  const activeVirtualHit = useVirtualLocal ? virtualLocalHits[localIndex] : undefined;
  const virtualHistoryLocation =
    activeMatch && virtualFind
      ? virtualFind.locateHistoryMatch(
          activeMatch.role === "plan"
            ? { role: "plan", planId: activeMatch.planId }
            : { role: activeMatch.role, messageId: activeMatch.messageId },
        )
      : undefined;
  const virtualHistoryRowId = virtualHistoryLocation?.found
    ? virtualHistoryLocation.rowId
    : undefined;
  const virtualHistoryRowIndex = virtualHistoryLocation?.found
    ? virtualHistoryLocation.rowIndex
    : undefined;
  const inLoadedVirtualTimeline = Boolean(virtualHistoryLocation?.found);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  useEffect(() => () => clearFindHighlights(), []);

  useEffect(() => {
    const element = root.current;
    if (!element || !submittedQuery) {
      setLocalResults(undefined);
      return;
    }
    const update = () =>
      setLocalResults({ query: submittedQuery, ranges: findTextRanges(element, submittedQuery) });
    update();
    return watchFindText(element, update);
  }, [root, submittedQuery]);

  useEffect(() => {
    if (!history || !submittedQuery || lastHistoryRevision.current === historyRevision) return;
    const timer = setTimeout(() => {
      lastHistoryRevision.current = historyRevision;
      setRefresh((revision) => revision + 1);
    }, 500);
    return () => clearTimeout(timer);
  }, [history, historyRevision, submittedQuery]);

  useEffect(() => {
    if (!history || !submittedQuery) return;
    const controller = new AbortController();
    const update = (result: OrchestrationV2SearchThreadResult, counting: boolean) => {
      if (controller.signal.aborted) return;
      setHistoryState((previous) => {
        const target = targetRef.current;
        if (
          counting &&
          (target?.messageId || (previous?.query === submittedQuery && previous.status === "ready"))
        )
          return previous;
        const foundTarget = result.matches.some(
          (match) => match.role !== "plan" && match.messageId === target?.messageId,
        );
        const selectionResult =
          !foundTarget && target?.messageId && target.sourceItemId
            ? {
                ...result,
                matches: [
                  {
                    sourceThreadId: target.threadId,
                    sourceItemId: target.sourceItemId,
                    messageId: target.messageId,
                    role: target.role,
                    snippet: target.snippet,
                  },
                  ...result.matches,
                ],
              }
            : result;
        return {
          query: submittedQuery,
          status: "ready",
          result: selectionResult,
          counting,
          index: rebaseHistoryIndex(previous, submittedQuery, selectionResult, target),
        };
      });
    };
    const timer = setTimeout(() => {
      void history
        .search(submittedQuery, controller.signal, (result) => update(result, true))
        .then(
          (result) => update(result, false),
          () => {
            if (!controller.signal.aborted)
              setHistoryState({ query: submittedQuery, status: "error" });
          },
        );
    }, 160);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [history, refresh, submittedQuery]);

  const isActiveMatchMounted = activeMatch !== undefined && mountedMatch === activeMatch;
  useEffect(() => {
    if (!history || !activeMatch) return;
    if (mountedFindItem(root.current, activeMatch) || inLoadedVirtualTimeline) {
      setHistoricalContext(null);
      return;
    }
    setHistoricalContext({ match: activeMatch });
    const controller = new AbortController();
    void history.context(activeMatch, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setHistoricalContext({ match: activeMatch, value });
      },
      () => {
        if (!controller.signal.aborted) setHistoricalContext({ match: activeMatch, value: null });
      },
    );
    return () => controller.abort();
  }, [activeMatch, history, inLoadedVirtualTimeline, isActiveMatchMounted, root]);

  const selectionToReveal = useRef<{
    query: string;
    match?: HistoryMatch;
    rowId?: string;
    occurrence: number;
  }>(undefined);
  useEffect(() => {
    const previous = selectionToReveal.current;
    if (activeMatch) {
      const mounted = mountedFindItem(root.current, activeMatch);
      setMountedMatch(mounted ? activeMatch : undefined);
      const reveal =
        previous?.query !== submittedQuery ||
        previous?.match !== activeMatch ||
        previous?.occurrence !== occurrence;
      if (!mounted) {
        if (previous) clearFindHighlights();
        selectionToReveal.current = undefined;
        if (
          virtualHistoryRowId !== undefined &&
          virtualHistoryRowIndex !== undefined &&
          virtualFind
        ) {
          virtualFind.revealRow(virtualHistoryRowId, virtualHistoryRowIndex, () =>
            setVirtualMountTick((tick) => tick + 1),
          );
        } else {
          virtualFind?.revealRow(null);
        }
        return;
      }
      if (
        virtualHistoryRowId !== undefined &&
        virtualHistoryRowIndex !== undefined &&
        virtualFind
      ) {
        virtualFind.revealRow(virtualHistoryRowId, virtualHistoryRowIndex, undefined, {
          scroll: false,
        });
      }
      const current = findTextRanges(mounted, submittedQuery, 1, occurrence)[0];
      if (current) {
        selectionToReveal.current = {
          query: submittedQuery,
          match: activeMatch,
          occurrence,
        };
      }
      paintFindHighlights(ranges, current, reveal);
      if (reveal && !current) mounted.scrollIntoView({ block: "center" });
      if (reveal && current && virtualFind) {
        const frame = requestAnimationFrame(() => {
          const viewport = root.current?.getBoundingClientRect();
          if (!viewport || !current.startContainer.isConnected) return;
          const rect = current.getBoundingClientRect();
          if (rect.top < viewport.top || rect.bottom > viewport.bottom) {
            paintFindHighlights(ranges, current, true);
          }
        });
        return () => cancelAnimationFrame(frame);
      }
      return;
    }

    setMountedMatch(undefined);

    if (activeVirtualHit) {
      const mounted =
        root.current?.querySelector<HTMLElement>(
          `[${activeVirtualHit.attribute}="${CSS.escape(activeVirtualHit.targetId)}"]`,
        ) ?? undefined;
      const reveal =
        previous?.query !== submittedQuery ||
        previous?.rowId !== activeVirtualHit.rowId ||
        previous?.occurrence !== activeVirtualHit.occurrence;
      if (!mounted) {
        if (previous) clearFindHighlights();
        selectionToReveal.current = undefined;
        virtualFind?.revealRow(activeVirtualHit.rowId, activeVirtualHit.rowIndex, () =>
          setVirtualMountTick((tick) => tick + 1),
        );
        return;
      }
      virtualFind?.revealRow(activeVirtualHit.rowId, activeVirtualHit.rowIndex, undefined, {
        scroll: false,
      });
      const rowMatches = findTextRanges(mounted, submittedQuery);
      const current =
        rowMatches[Math.min(activeVirtualHit.occurrence, Math.max(0, rowMatches.length - 1))];
      if (current) {
        selectionToReveal.current = {
          query: submittedQuery,
          rowId: activeVirtualHit.rowId,
          occurrence: activeVirtualHit.occurrence,
        };
      }
      paintFindHighlights(ranges, current, reveal);
      if (reveal && !current) mounted.scrollIntoView({ block: "center" });
      if (reveal && current && virtualFind) {
        const frame = requestAnimationFrame(() => {
          const viewport = root.current?.getBoundingClientRect();
          if (!viewport || !current.startContainer.isConnected) return;
          const rect = current.getBoundingClientRect();
          if (rect.top < viewport.top || rect.bottom > viewport.bottom) {
            paintFindHighlights(ranges, current, true);
          }
        });
        return () => cancelAnimationFrame(frame);
      }
      return;
    }

    const reveal = previous?.query !== submittedQuery || previous?.occurrence !== localIndex;
    const current = ranges[localIndex];
    if (current) {
      selectionToReveal.current = {
        query: submittedQuery,
        occurrence: localIndex,
      };
    }
    paintFindHighlights(ranges, current, reveal);
  }, [
    activeMatch,
    activeVirtualHit,
    localIndex,
    occurrence,
    ranges,
    root,
    submittedQuery,
    timelineRevision,
    virtualFind,
    virtualHistoryLocation?.found,
    virtualHistoryRowId,
    virtualHistoryRowIndex,
  ]);

  const step = (direction: 1 | -1) => {
    if (historyResult?.counting) return;
    if (historyResult && activeMatch) {
      setHistoryState({
        ...historyResult,
        index: nextMatchIndex(historyCount, historyResult.index, direction),
      });
    } else if (localCount > 0) {
      setIndex(nextMatchIndex(localCount, localIndex, direction));
    }
  };

  const status = !submittedQuery
    ? ""
    : historyResult?.counting
      ? "Counting matches…"
      : historyResult && activeMatch
        ? `${historyResult.index + 1} of ${historyCount}${historyResult.result.truncated ? "+" : ""}`
        : localCount > 0
          ? `${localIndex + 1} of ${localCount}`
          : history && currentHistory === null
            ? "Searching…"
            : currentHistory?.status === "error"
              ? "History unavailable"
              : "No matches";
  const canStep = !historyResult?.counting && (activeMatch !== undefined || localCount > 0);

  return (
    <div className="absolute top-2 right-3 z-10 flex max-w-[calc(100%_-_1.5rem)] flex-col items-end gap-2">
      <div
        role="search"
        aria-label="Conversation search"
        className="flex items-center gap-1 rounded-surface border border-border bg-popover px-2.5 py-1 text-popover-foreground shadow-md"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <input
          ref={input}
          type="search"
          aria-label="Find in conversation"
          placeholder="Find in conversation"
          maxLength={history ? 200 : undefined}
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            if (value.trim() !== submittedQuery) {
              targetRef.current = undefined;
              setIndex(0);
              setHistoryState(null);
              setHistoricalContext(null);
            }
            setQuery(value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
            }
          }}
          className="h-7 w-48 min-w-0 bg-transparent px-1 text-xs outline-none placeholder:text-muted-foreground"
        />
        <span
          role="status"
          aria-live="polite"
          className="conv-meta min-w-16 text-right text-[11px] text-muted-foreground"
        >
          {status}
        </span>
        <button
          type="button"
          aria-label="Previous match"
          disabled={!canStep}
          onClick={() => step(-1)}
          className="inline-flex size-6 items-center justify-center rounded-small text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <ChevronUpIcon aria-hidden="true" className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label="Next match"
          disabled={!canStep}
          onClick={() => step(1)}
          className="inline-flex size-6 items-center justify-center rounded-small text-muted-foreground hover:text-foreground disabled:opacity-40"
        >
          <ChevronDownIcon aria-hidden="true" className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label="Close find"
          onClick={onClose}
          className="inline-flex size-6 items-center justify-center rounded-small text-muted-foreground hover:text-foreground"
        >
          <XIcon aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      {historicalContext &&
        historicalContext.match === activeMatch &&
        mountedMatch !== activeMatch && (
          <EarlierMessages
            match={historicalContext.match}
            occurrence={occurrence}
            value={historicalContext.value}
            query={submittedQuery}
            cwd={cwd}
            environmentId={environmentId}
            skills={skills}
            onUseArtifactTemplate={onUseArtifactTemplate}
            workspaceRoot={workspaceRoot}
          />
        )}
    </div>
  );
}
