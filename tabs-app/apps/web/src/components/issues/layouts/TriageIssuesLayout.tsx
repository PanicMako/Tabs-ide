import type { IssueListEntry, IssueListState, IssueRef } from "@tabs/contracts";
import { sameThreadIssue, threadIssueLinksOf } from "@tabs/shared/threadIssueLinks";
import { useMutation } from "@tanstack/react-query";
import gsap from "gsap";
import {
  ExternalLinkIcon,
  LinkIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import {
  clearSurfaceMotion,
  getSurfacePreset,
  MOTION_EASE,
  playSurfaceEnter,
  playSurfaceExit,
  type PresetSpec,
} from "../../../lib/motion";
import { animateStaggerChildren } from "../../../lib/gsapAnimations";
import { useSurfaceMotionSettings } from "../../../panelAnimations";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Kbd } from "../../ui/kbd";
import { Skeleton } from "../../ui/skeleton";
import { toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { IssueCandidatePicker } from "../IssueCandidatePicker";
import { Failure, TrackerSelect } from "../IssueControls";
import { IssueDetailView } from "../IssueDetailView";
import { IssueListEmpty, IssueNoTracker } from "../IssueEmptyStates";
import { IssueOpenByUrlRow } from "../IssueOpenByUrlRow";
import { IssueSidePanel } from "../IssueSidePanel";
import { IssueStateGlyph } from "../IssueStateGlyph";
import { IssuesOverflowMenu } from "../IssuesOverflowMenu";
import { SavedIssueViews } from "../SavedIssueViews";
import { assigneeInitials, formatRelativeShort, issueCountLabel } from "../issueFormat";
import { groupIssuesByRecency } from "../issueGroups";
import { issueLinkLabel, issueRef, safeIssueUrl, sameIssue, trackerName } from "../issueLogic";
import type { IssuesLayoutId } from "../issuesLayoutPreference";
import {
  parseTriageQuery,
  serializeTriageQuery,
  triageFilterTokens,
  type TriageFilters,
} from "../triageQuery";
import { ALL_LINEAR_TEAMS, type IssueWorkspaceModel } from "../useIssueWorkspace";
import "../issues.css";
import "./triage.css";

const BAR_DEBOUNCE_MS = 250;
const PLACEHOLDER = "Search issues, or filter: is:closed label:bug assignee:me sort:new";
const STATUS_OPTIONS: readonly { value: IssueListState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];
// Real durations land near 180ms in and 130ms out once the app's global clock is applied.
const SHEET_SPEC: PresetSpec = {
  ...getSurfacePreset("sheet-right"),
  enterDuration: 0.4,
  exitDuration: 0.28,
};
const BACKDROP_SPEC: PresetSpec = {
  ...getSurfacePreset("backdrop"),
  enterDuration: 0.36,
  exitDuration: 0.28,
};

const rowId = (issue: Pick<IssueRef, "tracker" | "host" | "scope" | "key">) =>
  `${issue.tracker}:${issue.host}:${issue.scope}:${issue.key}`;

function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

/** Mounts while `open`, then stays mounted until its exit finishes. */
function useExitPresence(open: boolean) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return [mounted, () => setMounted(false)] as const;
}

/** A right-hand sheet over the list: neutral blurred backdrop, hairline left edge. */
function TriageSheet({
  open,
  label,
  onDismiss,
  onGone,
  children,
}: {
  open: boolean;
  label: string;
  onDismiss: () => void;
  onGone: () => void;
  children: ReactNode;
}) {
  const { active, seconds, profile } = useSurfaceMotionSettings();
  const sheet = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);

  useLayoutEffect(() => {
    const sheetNode = sheet.current;
    const backdropNode = backdrop.current;
    if (!sheetNode || !backdropNode) return;
    const motion = { seconds, profile };
    if (open) {
      if (active) {
        playSurfaceEnter(sheetNode, SHEET_SPEC, motion, leaving.current);
        playSurfaceEnter(backdropNode, BACKDROP_SPEC, motion, leaving.current);
      } else {
        clearSurfaceMotion(sheetNode);
        clearSurfaceMotion(backdropNode);
      }
      leaving.current = false;
      return;
    }
    if (!active) {
      onGone();
      return;
    }
    leaving.current = true;
    playSurfaceExit(backdropNode, BACKDROP_SPEC, motion);
    const exit = playSurfaceExit(sheetNode, SHEET_SPEC, motion);
    if (!exit) {
      onGone();
      return;
    }
    exit.tween.eventCallback("onComplete", () => {
      leaving.current = false;
      onGone();
    });
    // The effect re-runs on `open` only; a tween that is cut short by re-opening is resumed above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Focus lands on the sheet when nothing inside it took it, so Escape still reaches this layout.
  useEffect(() => {
    const node = sheet.current;
    if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
  }, []);

  return (
    <div className="triage-sheet-layer" data-open={open ? "true" : "false"}>
      <div
        ref={backdrop}
        className="triage-sheet-backdrop"
        aria-hidden="true"
        onClick={onDismiss}
      />
      <div
        ref={sheet}
        className="triage-sheet"
        tabIndex={-1}
        aria-hidden={open ? undefined : "true"}
      >
        <div className="triage-sheet-head">
          <span className="triage-sheet-label">{label}</span>
          <span className="triage-sheet-esc" aria-hidden="true">
            <Kbd>Esc</Kbd>
          </span>
        </div>
        <div className="triage-sheet-body">{children}</div>
      </div>
    </div>
  );
}

/** Grows a row open and shuts it again. Late-arriving content eases the height instead of jumping. */
function RowExpansion({ open, children }: { open: boolean; children: ReactNode }) {
  const { active, seconds } = useSurfaceMotionSettings();
  const [mounted, unmount] = useExitPresence(open);
  const node = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  // A row that is already open when it first appears (an opened link) shows without animating.
  const first = useRef(open);
  const openedAt = useRef(0);
  const playing = useRef(false);

  useLayoutEffect(() => {
    const element = node.current;
    if (!mounted || !element) return;
    const initial = first.current;
    first.current = false;
    gsap.killTweensOf(element);
    if (open) {
      openedAt.current = performance.now();
      if (!active || initial) {
        playing.current = false;
        gsap.set(element, { clearProps: "height,opacity,overflow" });
        return;
      }
      playing.current = true;
      gsap.fromTo(
        element,
        { height: 0, opacity: 0, overflow: "hidden" },
        {
          height: "auto",
          opacity: 1,
          duration: seconds(0.5),
          ease: MOTION_EASE.enter,
          clearProps: "height,opacity,overflow",
          onComplete: () => {
            playing.current = false;
          },
        },
      );
    } else if (!active) {
      unmount();
    } else {
      playing.current = true;
      gsap.to(element, {
        height: 0,
        opacity: 0,
        overflow: "hidden",
        duration: seconds(0.32),
        ease: MOTION_EASE.exit,
        onComplete: unmount,
      });
    }
    return () => {
      gsap.killTweensOf(element);
    };
    // `unmount` only sets state, so it does not need to retrigger the animation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mounted, active, seconds]);

  // The detail loads after the row opens. Ease that growth for a moment instead of letting it jump.
  useEffect(() => {
    const element = node.current;
    const content = inner.current;
    if (
      !mounted ||
      !open ||
      !active ||
      !element ||
      !content ||
      typeof ResizeObserver === "undefined"
    )
      return;
    let last = content.offsetHeight;
    const observer = new ResizeObserver(() => {
      const next = content.offsetHeight;
      const settling = performance.now() - openedAt.current < 2500;
      if (!playing.current && settling && Math.abs(next - last) > 6) {
        gsap.fromTo(
          element,
          { height: last, overflow: "hidden" },
          {
            height: next,
            duration: seconds(0.42),
            ease: MOTION_EASE.settle,
            clearProps: "height,overflow",
            overwrite: true,
          },
        );
      }
      last = next;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [mounted, open, active, seconds]);

  if (!mounted) return null;
  return (
    <div ref={node} className="triage-expansion" data-slot="triage-expansion">
      <div ref={inner} className="triage-expansion-inner">
        {children}
      </div>
    </div>
  );
}

function RowAction({
  label,
  disabled,
  tabIndex,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  tabIndex: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            disabled={disabled}
            tabIndex={tabIndex}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function TriageIssuesLayout({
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
  const { active } = useSurfaceMotionSettings();
  const root = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const listElement = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const [cursorId, setCursorId] = useState<string | null>(null);

  const loading = trackers.isPending || (scope !== undefined && list.isPending);
  const count =
    loading || !scope ? null : issueCountLabel(entries.length, Boolean(list.hasNextPage));
  const word = state === "open" ? "open" : state === "closed" ? "closed" : "issues";

  // Relative times and the Today / This week split are measured against one moment, refreshed
  // whenever the list loads and once a minute.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [list.dataUpdatedAt, tick]);
  const groupByCreated = model.listSort === "created";
  const groups = useMemo(
    () =>
      groupIssuesByRecency(
        entries,
        (issue) => (groupByCreated ? issue.createdAt : issue.updatedAt),
        now,
      ),
    [entries, groupByCreated, now],
  );
  const ordered = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  // An issue opened by link or just created may not be in the current list.
  const openedElsewhere = selected !== null && !entries.some((issue) => sameIssue(selected, issue));
  const pinned = useRef<IssueRef | null>(null);
  if (openedElsewhere) pinned.current = selected;
  const cursorIndex = Math.max(
    0,
    ordered.findIndex((issue) => rowId(issue) === (cursorId ?? (selected ? rowId(selected) : ""))),
  );

  // The command bar ---------------------------------------------------------------------------
  const current: TriageFilters = {
    status: state,
    labels,
    assignee,
    sort: model.sort,
    query: model.query,
  };
  const canonical = serializeTriageQuery(current);
  const [text, setText] = useState(canonical);
  const applied = useRef(canonical);
  // Filters changed anywhere else (a menu, a saved view, a team switch) are written into the bar.
  useEffect(() => {
    if (canonical !== applied.current) {
      applied.current = canonical;
      setText(canonical);
    }
  }, [canonical]);

  const latest = useRef(model);
  latest.current = model;
  const apply = (next: TriageFilters) => {
    const target = latest.current;
    const scoped = target.scope;
    const written = serializeTriageQuery(next);
    if (!scoped || written === applied.current) return;
    applied.current = written;
    target.applyView({
      tracker: scoped.tracker,
      host: scoped.host,
      scope: target.allLinearTeams ? "" : scoped.scope,
      ...(target.allLinearTeams ? { allLinearTeams: true as const } : {}),
      state: next.status,
      query: next.query,
      labels: next.labels,
      ...(next.assignee ? { assignee: next.assignee } : {}),
      sort: next.sort,
    });
  };
  const applyText = (value: string) => {
    const parsed = parseTriageQuery(value);
    apply({
      status: parsed.status,
      labels: parsed.labels,
      assignee: parsed.assignee,
      sort: parsed.sort,
      query: parsed.query,
    });
  };
  const latestApplyText = useRef(applyText);
  latestApplyText.current = applyText;
  // Tokens parse as you type, after a short pause. Enter applies at once.
  useEffect(() => {
    const timer = window.setTimeout(() => latestApplyText.current(text), BAR_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);

  const removeFilter = (without: TriageFilters) => {
    setText(serializeTriageQuery(without));
    apply(without);
  };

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
    const items = node.querySelectorAll("[data-triage-row]");
    if (items.length === 0) return;
    const tween = animateStaggerChildren(items, { duration: 0.4, stagger: 0.03, y: 4 });
    return () => {
      tween.kill();
      gsap.set(items, { clearProps: "opacity,transform" });
    };
  }, [listKey, listReady, active]);

  // An expanded row scrolls to just under the group header so the detail starts in view.
  const selectedId = selected ? rowId(selected) : null;
  useLayoutEffect(() => {
    const container = scroller.current;
    if (!selectedId || !container) return;
    const row = rows.current.get(selectedId)?.closest("li");
    if (!row) return;
    const head = container.querySelector<HTMLElement>(".triage-group-head");
    const gap = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const delta = gap - (head?.offsetHeight ?? 0);
    if (Math.abs(delta) > 2) container.scrollTop += delta;
  }, [selectedId, ordered.length]);

  // Sheets: create, tracker settings and Linear settings.
  const sheetOpen = section !== null;
  const [sheetMounted, unmountSheet] = useExitPresence(sheetOpen);
  const frozen = useRef(model);
  if (section) frozen.current = model;
  const sheetModel = frozen.current;
  const sheetLabel =
    sheetModel.section === "create"
      ? "New issue"
      : sheetModel.section === "linear"
        ? "Linear"
        : "Issue tracker";
  const sheetWas = useRef<typeof section>(null);
  useEffect(() => {
    // The main view is inert while a sheet is open, so focus comes back after it is live again.
    if (section === null && sheetWas.current !== null) {
      const target =
        sheetWas.current === "create"
          ? model.refs.newIssueButton.current
          : model.refs.trackerSettingsButton.current;
      target?.focus();
    }
    sheetWas.current = section;
  }, [section, model.refs]);
  const dismissSheet = () => {
    if (section === "create") model.closeCreation();
    else if (section) model.closeTrackerSettings();
  };

  // Shortcuts that work from anywhere in the dialog when no field has focus.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "/" && event.key.toLowerCase() !== "n") return;
      const popup = root.current?.closest('[data-slot="dialog-popup"]');
      const target = event.target;
      if (!popup || !(target instanceof Node) || !popup.contains(target) || isTextField(target))
        return;
      if (target instanceof Element && target.closest('[role="menu"],[role="listbox"]')) return;
      const model = latest.current;
      if (model.section) return;
      if (event.key === "/") {
        event.preventDefault();
        searchInput.current?.focus();
      } else if (model.scope && !model.create.isPending) {
        event.preventDefault();
        model.startCreate();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Row actions -------------------------------------------------------------------------------
  const rowAction = useMutation({
    mutationFn: (operation: () => Promise<unknown>) => operation(),
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "That did not work",
        description: error instanceof Error ? error.message : "The issue request failed.",
      }),
  });
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: "Issue link copied" }),
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "Could not copy the link",
        description: error.message,
      }),
  });
  const linkedThread = (issue: IssueListEntry) =>
    props.threads.find(
      (thread) =>
        !thread.archivedAt &&
        threadIssueLinksOf(thread).some((link) => sameThreadIssue(link.ref, issue)),
    );

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setCursorId(id);
    rows.current.get(id)?.focus();
  };

  const toggleRow = (issue: IssueListEntry, button: HTMLButtonElement) => {
    if (sameIssue(selected, issue)) {
      model.backFromDetail();
      button.focus();
    } else {
      model.selectIssue(issue, button);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Only the row header and its actions drive the list. Detail content keeps its own keys.
    if (!(event.target instanceof Element) || !event.target.closest("[data-triage-header]")) return;
    const key = event.key;
    const step = key === "ArrowDown" || key === "j" ? 1 : key === "ArrowUp" || key === "k" ? -1 : 0;
    if (step) {
      event.preventDefault();
      const next = cursorIndex + step;
      if (next < 0) {
        searchInput.current?.focus();
        return;
      }
      if (next >= ordered.length && list.hasNextPage && !list.isFetching) model.loadMore();
      const target = ordered[Math.min(ordered.length - 1, next)];
      focusRow(target && rowId(target));
    } else if (key === "Home" || key === "End") {
      event.preventDefault();
      const target = key === "Home" ? ordered[0] : ordered.at(-1);
      focusRow(target && rowId(target));
    }
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !(event.target instanceof Node)) return;
    // Menus and selects render outside this tree and handle their own Escape.
    if (!event.currentTarget.contains(event.target)) return;
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const target = event.target;
    if (section) {
      dismissSheet();
      stop();
      return;
    }
    if (target === searchInput.current) {
      searchInput.current?.blur();
      focusRow(ordered[cursorIndex] && rowId(ordered[cursorIndex]!));
      stop();
      return;
    }
    if (model.showLink && target instanceof Element && target.closest(".issue-url-row")) {
      model.toggleLink();
      stop();
      return;
    }
    if (!selected) return;
    const row = rows.current.get(rowId(selected));
    if (isTextField(target) && row?.closest("li")?.contains(target)) {
      // Leave the field first so a draft survives; the next Escape collapses the row.
      row.focus();
      stop();
      return;
    }
    model.backFromDetail();
    row?.focus();
    stop();
  };

  // Filter menus ------------------------------------------------------------------------------
  const menus: ReactNode[] = [];
  if (scope) {
    menus.push(
      <TrackerSelect
        key="status"
        label="Filter by status"
        value={state}
        options={STATUS_OPTIONS}
        onChange={model.setState}
      />,
    );
    if (!model.allLinearTeams) {
      menus.push(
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
  }
  if (scope && scope.tracker !== "tanstack-source") {
    menus.push(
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
  menus.push(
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
  const tokens = triageFilterTokens(current);

  const renderRow = (issue: IssueListEntry) => {
    const id = rowId(issue);
    const expanded = sameIssue(selected, issue);
    const url = safeIssueUrl(issue);
    const thread = linkedThread(issue);
    const isCursor = ordered[cursorIndex] ? rowId(ordered[cursorIndex]!) === id : false;
    const tabIndex = isCursor ? 0 : -1;
    const shownLabels = issue.labels.slice(0, 2);
    const extra = issue.labels.length - shownLabels.length;
    const assigneeName = issue.assignees[0];
    const stamp = groupByCreated ? issue.createdAt : issue.updatedAt;
    const relative = formatRelativeShort(stamp, now);
    return (
      <li key={id} data-triage-row data-open={expanded ? "true" : "false"}>
        <div className="triage-row" data-triage-header>
          <button
            ref={(node) => {
              if (node) rows.current.set(id, node);
              else rows.current.delete(id);
            }}
            type="button"
            className="triage-row-main"
            aria-expanded={expanded}
            tabIndex={tabIndex}
            onFocus={() => setCursorId(id)}
            onClick={(event) => toggleRow(issue, event.currentTarget)}
          >
            <IssueStateGlyph state={issue.state} />
            <span className="triage-row-key">{issue.displayKey}</span>
            <span className="triage-row-title">{issue.title}</span>
            <span className="triage-row-meta">
              {shownLabels.map((label) => (
                <span key={label} className="triage-row-label">
                  {label}
                </span>
              ))}
              {extra > 0 && <span className="triage-row-label">+{extra}</span>}
              {assigneeName && (
                <span className="triage-row-avatar" title={issue.assignees.join(", ")}>
                  <span aria-hidden="true">{assigneeInitials(assigneeName)}</span>
                  <span className="sr-only">Assigned to {issue.assignees.join(", ")}</span>
                </span>
              )}
            </span>
            <time dateTime={stamp} className="triage-row-time">
              {relative}
            </time>
            <span className="sr-only">{issue.state.name}</span>
          </button>
          <div
            role="group"
            aria-label={`Actions for ${issue.displayKey}`}
            className="triage-row-actions"
          >
            {!expanded &&
              (thread ? (
                <RowAction
                  label="Open conversation"
                  tabIndex={tabIndex}
                  disabled={rowAction.isPending}
                  onClick={() =>
                    rowAction.mutate(() => props.onOpenThread(thread.id, thread.projectId))
                  }
                >
                  <MessageSquareIcon aria-hidden="true" />
                </RowAction>
              ) : (
                <RowAction
                  label="Start conversation"
                  tabIndex={tabIndex}
                  disabled={rowAction.isPending}
                  onClick={() =>
                    rowAction.mutate(async () =>
                      props.onStartAgent(await api.issues.detail(issueRef(issue))),
                    )
                  }
                >
                  <MessageSquarePlusIcon aria-hidden="true" />
                </RowAction>
              ))}
            {url && (
              <RowAction
                label="Copy link"
                tabIndex={tabIndex}
                onClick={() => copyToClipboard(url, undefined)}
              >
                <LinkIcon aria-hidden="true" />
              </RowAction>
            )}
            {url && !expanded && (
              <RowAction
                label="Open in browser"
                tabIndex={tabIndex}
                disabled={rowAction.isPending}
                onClick={() => rowAction.mutate(() => api.shell.openExternal(url))}
              >
                <ExternalLinkIcon aria-hidden="true" />
              </RowAction>
            )}
          </div>
        </div>
        <RowExpansion open={expanded}>
          <IssueDetailView
            selected={issueRef(issue)}
            queryKey={model.queryKey}
            api={api}
            props={props}
            onBack={model.backFromDetail}
            presentation="editorial"
          />
        </RowExpansion>
      </li>
    );
  };

  return (
    <div
      ref={root}
      className="triage"
      tabIndex={-1}
      data-layout="triage"
      data-sheet={sheetOpen ? "true" : "false"}
      onKeyDown={onRootKeyDown}
    >
      <div className="triage-main" inert={sheetOpen}>
        <header className="triage-top">
          <form
            role="search"
            className="triage-bar"
            onSubmit={(event) => {
              event.preventDefault();
              applyText(text);
            }}
          >
            <SearchIcon aria-hidden="true" className="triage-bar-icon" />
            <Input
              ref={searchInput}
              unstyled
              aria-label="Search issues"
              placeholder={PLACEHOLDER}
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={400}
              disabled={!scope}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" && ordered.length > 0) {
                  event.preventDefault();
                  focusRow(rowId(ordered[cursorIndex] ?? ordered[0]!));
                }
              }}
            />
            <button type="submit" className="sr-only" disabled={!scope}>
              Search
            </button>
          </form>
          <div className="triage-top-actions">
            <span className="triage-count" aria-live="polite">
              {!scope && !loading ? "No tracker" : count === null ? "…" : `${count} ${word}`}
            </span>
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
        <div className="triage-filters">
          <div className="triage-tokens" aria-label="Active filters" role="group">
            {tokens.map((token, index) => (
              <Fragment key={token.id}>
                {index > 0 && (
                  <span aria-hidden="true" className="triage-dot">
                    ·
                  </span>
                )}
                <span className="triage-token">
                  <span>{token.text}</span>
                  <button
                    type="button"
                    aria-label={`Remove filter ${token.text}`}
                    onClick={() => removeFilter(token.without)}
                  >
                    <XIcon aria-hidden="true" />
                  </button>
                </span>
              </Fragment>
            ))}
          </div>
          <div className="triage-menus">
            {scope && (
              <span className="triage-identity">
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
                  <span className="triage-slug">{scope.scope}</span>
                )}
              </span>
            )}
            {menus.map((item, index) => (
              <Fragment key={(item as { key?: string }).key ?? index}>
                {index > 0 && (
                  <span aria-hidden="true" className="triage-dot">
                    ·
                  </span>
                )}
                {item}
              </Fragment>
            ))}
          </div>
        </div>
        <Failure error={trackers.error} onRetry={() => void trackers.refetch()} />
        <Failure error={list.error} onRetry={() => void list.refetch()} />
        <section aria-label="Issue list" ref={scroller} className="triage-scroll">
          {loading ? (
            <div role="status" aria-label="Loading issues" className="triage-skeletons">
              {Array.from({ length: 8 }, (_, index) => (
                <div key={index} className="triage-skeleton-row">
                  <Skeleton className="triage-skeleton-glyph" />
                  <Skeleton className="triage-skeleton-key" />
                  <Skeleton
                    className="triage-skeleton-title"
                    style={{ width: `${68 - (index % 4) * 11}%` }}
                  />
                  <Skeleton className="triage-skeleton-time" />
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
              <p key={error.message} role="alert" className="triage-alert">
                {error.message}
              </p>
            ))}
          <RowExpansion open={openedElsewhere && !loading}>
            {pinned.current && (
              <div className="triage-pinned" aria-label="Opened issue" role="group">
                <p className="triage-pinned-label">Opened · {issueLinkLabel(pinned.current)}</p>
                <IssueDetailView
                  selected={pinned.current}
                  queryKey={model.queryKey}
                  api={api}
                  props={props}
                  onBack={model.backFromDetail}
                  presentation="editorial"
                />
              </div>
            )}
          </RowExpansion>
          {entries.length > 0 && (
            <div ref={listElement} className="triage-list" onKeyDown={onListKeyDown}>
              {groups.map((group) => (
                <section
                  key={group.id}
                  className="triage-group"
                  aria-labelledby={`triage-group-${group.id}`}
                >
                  <h3 id={`triage-group-${group.id}`} className="triage-group-head">
                    {group.label}
                    <span className="triage-group-count">{group.items.length}</span>
                  </h3>
                  <ul>{group.items.map(renderRow)}</ul>
                </section>
              ))}
            </div>
          )}
          {list.hasNextPage && (
            <div className="triage-more">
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
        </section>
        <footer className="triage-legend" aria-label="Keyboard shortcuts">
          <span>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> Move
          </span>
          <span>
            <Kbd>↵</Kbd> Expand
          </span>
          <span>
            <Kbd>Esc</Kbd> Collapse
          </span>
          <span>
            <Kbd>N</Kbd> New
          </span>
          <span>
            <Kbd>/</Kbd> Search
          </span>
          <span>
            <Kbd>⋯</Kbd> More
          </span>
        </footer>
      </div>
      {sheetMounted && (
        <TriageSheet
          open={sheetOpen}
          label={sheetLabel}
          onDismiss={dismissSheet}
          onGone={unmountSheet}
        >
          <IssueSidePanel model={sheetModel} presentation="editorial" />
        </TriageSheet>
      )}
    </div>
  );
}
