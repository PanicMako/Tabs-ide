import type { IssueListState, IssueRef } from "@tabs/contracts";
import gsap from "gsap";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { animateStaggerChildren } from "../../../lib/gsapAnimations";
import { MOTION_EASE } from "../../../lib/motion";
import { useSurfaceMotionSettings } from "../../../panelAnimations";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Kbd } from "../../ui/kbd";
import { Skeleton } from "../../ui/skeleton";
import { IssueCandidatePicker } from "../IssueCandidatePicker";
import { Failure, TrackerSelect } from "../IssueControls";
import { IssueListEmpty, IssueNoTracker, IssueNothingSelected } from "../IssueEmptyStates";
import { IssueOpenByUrlRow } from "../IssueOpenByUrlRow";
import { IssueRowMeta } from "../IssueRowMeta";
import { IssueSidePanel } from "../IssueSidePanel";
import { IssueStateGlyph } from "../IssueStateGlyph";
import { IssuesOverflowMenu } from "../IssuesOverflowMenu";
import { SavedIssueViews } from "../SavedIssueViews";
import { issueCountLabel } from "../issueFormat";
import { sameIssue, trackerName } from "../issueLogic";
import type { IssuesLayoutId } from "../issuesLayoutPreference";
import { ALL_LINEAR_TEAMS, type IssueWorkspaceModel } from "../useIssueWorkspace";
import "./folio.css";

const STATUS_TABS: readonly { value: IssueListState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];
const SEARCH_DEBOUNCE_MS = 250;
const rowId = (issue: Pick<IssueRef, "tracker" | "host" | "scope" | "key">) =>
  `${issue.tracker}:${issue.host}:${issue.scope}:${issue.key}`;

function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

/** Status as text tabs. A 1px underline slides between them. */
function StatusTabs({
  model,
  countLabel,
}: {
  model: IssueWorkspaceModel;
  countLabel: string | null;
}) {
  const { state } = model;
  const buttons = useRef<Partial<Record<IssueListState, HTMLButtonElement | null>>>({});
  const line = useRef<HTMLSpanElement>(null);
  const previous = useRef<IssueListState | null>(null);
  const { active, seconds } = useSurfaceMotionSettings();

  useLayoutEffect(() => {
    const button = buttons.current[state];
    const node = line.current;
    if (!button || !node) return;
    const target = { x: button.offsetLeft, width: button.offsetWidth };
    if (previous.current === null || previous.current === state || !active) {
      gsap.killTweensOf(node);
      gsap.set(node, target);
    } else {
      gsap.to(node, {
        ...target,
        duration: seconds(0.4),
        ease: MOTION_EASE.settle,
        overwrite: true,
      });
    }
    previous.current = state;
  }, [state, countLabel, active, seconds]);

  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = STATUS_TABS[(index + step + STATUS_TABS.length) % STATUS_TABS.length]!;
    model.setState(next.value);
    buttons.current[next.value]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Filter by status" className="folio-tabs">
      {STATUS_TABS.map((tab, index) => (
        <button
          key={tab.value}
          ref={(node) => {
            buttons.current[tab.value] = node;
            if (tab.value === state) model.refs.backFocus.current = node;
          }}
          type="button"
          role="radio"
          aria-checked={state === tab.value}
          tabIndex={state === tab.value ? 0 : -1}
          disabled={!model.scope}
          onClick={() => model.setState(tab.value)}
          onKeyDown={(event) => move(event, index)}
        >
          {tab.label}
          {state === tab.value && countLabel && (
            <span className="folio-tab-count">{countLabel}</span>
          )}
        </button>
      ))}
      <span ref={line} aria-hidden="true" className="folio-tabs-line" />
    </div>
  );
}

export function FolioIssuesLayout({
  model,
  layout,
  onLayoutChange,
}: {
  model: IssueWorkspaceModel;
  layout: IssuesLayoutId;
  onLayoutChange: (layout: IssuesLayoutId) => void;
}) {
  const { props, api, scope, trackers, list, entries, selected, section, labels, assignee, state } =
    model;
  const wide = useMediaQuery("(min-width: 768px)");
  const { active } = useSurfaceMotionSettings();
  const root = useRef<HTMLDivElement>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const listElement = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const savedScroll = useRef(0);
  const [cursorId, setCursorId] = useState<string | null>(null);

  const loading = trackers.isPending || (scope !== undefined && list.isPending);
  const detailActive = Boolean(selected || section);
  const count =
    loading || !scope ? null : issueCountLabel(entries.length, Boolean(list.hasNextPage));
  const word = state === "open" ? "open" : state === "closed" ? "closed" : "issues";
  const heading = !scope && !loading ? "No tracker" : count === null ? "…" : `${count} ${word}`;
  const cursorIndex = Math.max(
    0,
    entries.findIndex((issue) => rowId(issue) === (cursorId ?? (selected ? rowId(selected) : ""))),
  );

  // Live search: type to filter after a short pause; Enter submits right away.
  const latestSubmit = useRef(model.submitSearch);
  latestSubmit.current = model.submitSearch;
  useEffect(() => {
    const timer = window.setTimeout(() => latestSubmit.current(), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [model.search]);

  // Rows ease in on first load and on every filter change, not on paging or refresh.
  const listKey = JSON.stringify([
    scope?.host,
    scope?.scope,
    state,
    model.query,
    labels,
    assignee,
    model.listSort,
  ]);
  const listReady = !loading && scope !== undefined;
  useLayoutEffect(() => {
    const node = listElement.current;
    if (!listReady || !active || !node) return;
    const items = node.querySelectorAll("[data-folio-row]");
    if (items.length === 0) return;
    const tween = animateStaggerChildren(items, { duration: 0.4, stagger: 0.045, y: 4 });
    return () => {
      tween.kill();
      gsap.set(items, { clearProps: "opacity,transform" });
    };
  }, [listKey, listReady, active]);

  // Come back to the same place in the list after detail, create or settings on narrow screens.
  const listHidden = !wide && detailActive;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node && !listHidden) node.scrollTop = savedScroll.current;
  }, [listHidden]);

  // Shortcuts that work from anywhere in the dialog when no field has focus.
  const latest = useRef(model);
  latest.current = model;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "/" && event.key.toLowerCase() !== "n") return;
      const popup = root.current?.closest('[data-slot="dialog-popup"]');
      const target = event.target;
      if (!popup || !(target instanceof Node) || !popup.contains(target) || isTextField(target))
        return;
      if (target instanceof Element && target.closest('[role="menu"],[role="listbox"]')) return;
      const current = latest.current;
      if (event.key === "/") {
        event.preventDefault();
        searchInput.current?.focus();
      } else if (current.scope && !current.create.isPending) {
        event.preventDefault();
        current.startCreate();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setCursorId(id);
    rows.current.get(id)?.focus();
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    const step = key === "ArrowDown" || key === "j" ? 1 : key === "ArrowUp" || key === "k" ? -1 : 0;
    if (step) {
      event.preventDefault();
      const next = cursorIndex + step;
      if (next >= entries.length && list.hasNextPage && !list.isFetching) model.loadMore();
      const target = entries[Math.min(entries.length - 1, Math.max(0, next))];
      focusRow(target && rowId(target));
    } else if (key === "Home" || key === "End") {
      event.preventDefault();
      const target = key === "Home" ? entries[0] : entries.at(-1);
      focusRow(target && rowId(target));
    } else if (key === "o") {
      event.preventDefault();
      const target = entries[cursorIndex];
      const button = target && rows.current.get(rowId(target));
      if (target && button) model.selectIssue(target, button);
    }
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !(event.target instanceof Node)) return;
    if (!event.currentTarget.contains(event.target)) return;
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const target = event.target;
    if (target === searchInput.current) {
      if (model.search) model.changeSearch("");
      searchInput.current?.blur();
      stop();
      return;
    }
    if (isTextField(target) && detailPane.current?.contains(target)) {
      (target as HTMLElement).blur();
      stop();
      return;
    }
    if (section) {
      if (section === "create") model.closeCreation();
      else model.closeTrackerSettings();
      stop();
    } else if (model.showLink) {
      model.toggleLink();
      stop();
    } else if (selected && detailPane.current?.contains(target)) {
      if (wide) {
        const row = model.refs.lastOpenedRow.current;
        (row?.isConnected ? row : model.refs.backFocus.current)?.focus();
      } else model.backFromDetail();
      stop();
    }
  };

  const filterItems: ReactNode[] = [];
  if (scope && !allLinearTeamsActive(model)) {
    filterItems.push(
      <IssueCandidatePicker
        key={`labels:${scope.tracker}:${scope.host}:${scope.scope}`}
        api={api.issues}
        environmentId={props.environmentId}
        scope={scope}
        kind="labels"
        label="Labels"
        value={labels}
        mode="filter"
        onChange={model.setLabels}
      />,
      <IssueCandidatePicker
        key={`assignee:${scope.tracker}:${scope.host}:${scope.scope}`}
        api={api.issues}
        environmentId={props.environmentId}
        scope={scope}
        kind="assignees"
        label="Assignee"
        value={assignee ? [assignee] : []}
        mode="filter"
        single
        onChange={(values) => model.setAssignee(values[0])}
      />,
    );
  }
  if (scope?.tracker !== "tanstack-source") {
    filterItems.push(
      <TrackerSelect
        key="sort"
        label="Sort issues"
        value={model.sort}
        options={[
          { value: "updated", label: "Recently updated" },
          { value: "created", label: "Newest" },
        ]}
        onChange={model.setSort}
      />,
    );
  }
  filterItems.push(
    <SavedIssueViews
      key="views"
      storageKey={`tabs.issues.savedViews:${JSON.stringify([props.environmentId, props.projectId])}`}
      filters={
        scope
          ? {
              tracker: scope.tracker,
              host: scope.host,
              scope: model.allLinearTeams ? "" : scope.scope,
              ...(model.allLinearTeams ? { allLinearTeams: true as const } : {}),
              state,
              query: model.query,
              labels,
              ...(assignee ? { assignee } : {}),
              sort: model.listSort,
            }
          : null
      }
      scopes={trackers.data ?? []}
      canBrowseAllLinearTeams={model.canBrowseAllLinearTeams}
      onApply={model.applyView}
    />,
  );

  const idleCount = count ?? null;
  const detailContent = detailActive ? (
    <IssueSidePanel model={model} presentation="editorial" />
  ) : (
    <IssueNothingSelected
      count={idleCount}
      variant={!scope && !loading ? "no-tracker" : count === "0" ? "empty" : "idle"}
    />
  );

  return (
    <div
      ref={root}
      className="folio"
      data-layout="folio"
      data-detail-active={detailActive ? "true" : "false"}
      onKeyDown={onRootKeyDown}
    >
      <header className="folio-header">
        <div className="folio-title">
          <span className="folio-eyebrow">Issues · {props.projectName}</span>
          <h2 className="folio-count" aria-live="polite">
            {heading}
          </h2>
        </div>
        <div className="folio-actions">
          {scope && (
            <div className="folio-identity">
              {model.trackerOptions.length > 1 ? (
                <TrackerSelect
                  label="Tracker"
                  value={scope.tracker}
                  options={model.trackerOptions.map((item) => ({
                    value: item,
                    label: trackerName(item),
                  }))}
                  onChange={model.changeTracker}
                />
              ) : (
                <span>{trackerName(scope.tracker)}</span>
              )}
              {model.trackerScopes.length > 1 ? (
                <TrackerSelect
                  label="Team"
                  value={model.allLinearTeams ? ALL_LINEAR_TEAMS : scope.scope}
                  options={
                    model.canBrowseAllTeams
                      ? [{ value: ALL_LINEAR_TEAMS, label: "All teams" }, ...model.teamOptions]
                      : model.teamOptions
                  }
                  onChange={model.changeTeam}
                />
              ) : (
                <span className="folio-slug">{scope.scope}</span>
              )}
            </div>
          )}
          <Button
            ref={model.refs.newIssueButton}
            type="button"
            size="sm"
            disabled={!scope || model.create.isPending}
            onClick={model.startCreate}
          >
            <PlusIcon aria-hidden="true" /> New issue
          </Button>
          <IssuesOverflowMenu model={model} layout={layout} onLayoutChange={onLayoutChange} />
        </div>
      </header>
      <IssueOpenByUrlRow model={model} />
      <div className="folio-body">
        <section aria-label="Issue list" className="folio-list-pane">
          <div className="folio-rail">
            <StatusTabs model={model} countLabel={count} />
            <form
              role="search"
              className="folio-search"
              onSubmit={(event) => {
                event.preventDefault();
                model.submitSearch();
              }}
            >
              <SearchIcon aria-hidden="true" className="folio-search-icon" />
              <Input
                ref={searchInput}
                unstyled
                aria-label="Search issues"
                placeholder="Search issues"
                type="search"
                maxLength={200}
                disabled={!scope}
                value={model.search}
                onChange={(event) => model.changeSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && entries.length > 0) {
                    event.preventDefault();
                    focusRow(rowId(entries[cursorIndex] ?? entries[0]!));
                  }
                }}
              />
              <Kbd aria-hidden="true">/</Kbd>
              <button type="submit" className="sr-only" disabled={!scope}>
                Search
              </button>
            </form>
            <div className="folio-filters">
              {filterItems.map((item, index) => (
                <Fragment key={(item as { key?: string }).key ?? index}>
                  {index > 0 && (
                    <span aria-hidden="true" className="folio-dot">
                      ·
                    </span>
                  )}
                  {item}
                </Fragment>
              ))}
            </div>
            {(labels.length > 0 || assignee) && (
              <div className="folio-active-filters">
                {labels.length > 0 && (
                  <button
                    type="button"
                    aria-label={`Clear labels filter: ${labels.join(", ")}`}
                    onClick={() => model.setLabels([])}
                  >
                    Labels: {labels.join(", ")} <XIcon aria-hidden="true" />
                  </button>
                )}
                {assignee && (
                  <button
                    type="button"
                    aria-label={`Clear assignee filter: ${assignee}`}
                    onClick={() => model.setAssignee(undefined)}
                  >
                    Assignee: {assignee} <XIcon aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            <Failure error={trackers.error} onRetry={() => void trackers.refetch()} />
            <Failure error={list.error} onRetry={() => void list.refetch()} />
          </div>
          <div
            ref={scroller}
            className="folio-scroll"
            onScroll={(event) => {
              if (event.currentTarget.offsetParent)
                savedScroll.current = event.currentTarget.scrollTop;
            }}
          >
            {loading ? (
              <div role="status" aria-label="Loading issues" className="folio-skeletons">
                {Array.from({ length: 6 }, (_, index) => (
                  <div key={index} className="folio-skeleton-row">
                    <Skeleton className="folio-skeleton-glyph" />
                    <div>
                      <Skeleton className="folio-skeleton-title" />
                      <Skeleton className="folio-skeleton-meta" />
                    </div>
                  </div>
                ))}
                <span className="sr-only">Loading issues…</span>
              </div>
            ) : !scope && !trackers.error ? (
              <IssueNoTracker model={model} />
            ) : !list.error && entries.length === 0 ? (
              <IssueListEmpty model={model} />
            ) : null}
            {list.data?.pages
              .flatMap((page) => page.errors)
              .map((error) => (
                <p key={error.message} role="alert" className="folio-alert">
                  {error.message}
                </p>
              ))}
            {entries.length > 0 && (
              <ul ref={listElement} className="folio-list" onKeyDown={onListKeyDown}>
                {entries.map((issue, index) => {
                  const id = rowId(issue);
                  const current = sameIssue(selected, issue);
                  return (
                    <li key={id} data-folio-row>
                      <button
                        ref={(node) => {
                          if (node) rows.current.set(id, node);
                          else rows.current.delete(id);
                        }}
                        type="button"
                        className="folio-row"
                        aria-current={current ? "true" : undefined}
                        tabIndex={index === cursorIndex ? 0 : -1}
                        onFocus={() => setCursorId(id)}
                        onClick={(event) => model.selectIssue(issue, event.currentTarget)}
                      >
                        <IssueStateGlyph state={issue.state} />
                        <span className="folio-row-body">
                          <span className="folio-row-title">{issue.title}</span>
                          <IssueRowMeta issue={issue} />
                        </span>
                        <span className="sr-only">{issue.state.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {list.hasNextPage && (
              <div className="folio-more">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="issue-text-button"
                  disabled={list.isFetching}
                  onClick={model.loadMore}
                >
                  More issues
                </Button>
              </div>
            )}
          </div>
        </section>
        <div ref={detailPane} className="folio-detail-pane">
          {detailContent}
        </div>
      </div>
    </div>
  );
}

function allLinearTeamsActive(model: IssueWorkspaceModel) {
  return model.allLinearTeams;
}
