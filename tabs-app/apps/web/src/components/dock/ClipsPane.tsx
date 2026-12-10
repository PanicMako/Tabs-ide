import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowDownIcon,
  ClipboardListIcon,
  Columns2Icon,
  CopyIcon,
  Maximize2Icon,
  Minimize2Icon,
  PlayIcon,
  Rows2Icon,
  ScissorsIcon,
  SendIcon,
  SquareIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { formatDockAgo, formatDockDuration, type DockItem, type DockModel } from "./useDockModel";
import { shortDockUrl } from "./dockUrls";
import {
  DOCK_STATUS_LABEL,
  DockItemMenu,
  DockStatusDot,
  DockTerminalSlot,
  isDockLive,
} from "./DockShared";
import type { Rect, SplitEdge } from "./dockLayout";
import { Button } from "../ui/button";
import { SegmentedControl } from "../ui/segmented-control";
import { buildRows, cleanLine, edgeScrollSpeed, rangeLabel, type Row } from "./clipsData";
import type { ClipsMotion } from "./clipsMotion";

export type ItemView = "read" | "live";

export function statusLine(item: DockItem, errors: number, now: number) {
  const bits: string[] = [];
  if (item.status === "running" && item.startedAt)
    bits.push(`Up ${formatDockDuration(now - item.startedAt)}`);
  else if (item.status === "error")
    bits.push(item.exitCode ? `Failed, exit ${item.exitCode}` : "Failed");
  else bits.push(DOCK_STATUS_LABEL[item.status]);
  if (errors > 0) bits.push(`${errors} error${errors === 1 ? "" : "s"}`);
  return bits.slice(0, 2);
}

/* ---------------------------------------------------------------- rows */

const ReaderRow = memo(function ReaderRow({
  row,
  selected,
  onDown,
  onKey,
  onClipBlock,
}: {
  row: Row;
  selected: boolean;
  onDown: (n: number, extend: boolean, point?: { x: number; y: number }) => void;
  onKey: (n: number) => void;
  onClipBlock: (row: Row) => void;
}) {
  const sevName = row.sev === "error" ? ", error" : row.sev === "warning" ? ", warning" : "";
  return (
    <div
      className="dock-clips-row"
      role="row"
      data-line={row.n}
      data-sev={row.sev ?? undefined}
      data-selected={selected || undefined}
    >
      <button
        type="button"
        className="dock-clips-num"
        aria-label={`Select line ${row.n}${sevName}`}
        aria-pressed={selected}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.pointerType === "touch") return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          onDown(row.n, event.shiftKey, { x: event.clientX, y: event.clientY });
        }}
        onClick={(event) => {
          // Pointer clicks were handled on press; this is keyboard and assistive tech.
          if (event.detail === 0) onKey(row.n);
          else if ((event.nativeEvent as PointerEvent).pointerType === "touch")
            onDown(row.n, event.shiftKey);
        }}
      >
        <span className="dock-clips-mark" aria-hidden="true" />
        <span className="dock-clips-n">{row.n}</span>
      </button>
      <span className="dock-clips-text">{row.text || " "}</span>
      {row.blockEnd !== undefined && row.block === "error" && (
        <button
          type="button"
          className="dock-clips-clip-block"
          aria-label={`Clip this error, ${rangeLabel(row.n, row.blockEnd)}`}
          title="Add this error and its stack to the clip tray"
          onClick={() => onClipBlock(row)}
        >
          <ScissorsIcon aria-hidden="true" className="size-3" />
          Clip this error
        </button>
      )}
    </div>
  );
});

/* ---------------------------------------------------------------- pane */

export interface ClipsPaneProps {
  model: DockModel;
  paneId: string;
  item: DockItem | null;
  rect: Rect;
  focused: boolean;
  /** More than one pane is open. */
  split: boolean;
  maximised: boolean;
  /** Another pane is maximised, so this one stays mounted but out of sight. */
  covered: boolean;
  /** Chosen view, or undefined to pick one from whether the command printed anything. */
  view: ItemView | undefined;
  focusRequestId: number | undefined;
  clipCount: number;
  hintSeen: boolean;
  /** Terminals not shown in any pane, for the empty-pane picker. */
  freeItems: DockItem[];
  motion: ClipsMotion;
  onView: (id: string, view: ItemView) => void;
  onTerminalFocus: (id: string) => void;
  onFocus: (paneId: string) => void;
  onClip: (itemId: string, rows: readonly Row[]) => void;
  onHintSeen: () => void;
  onSplit: (paneId: string, edge: SplitEdge) => void;
  onClose: (paneId: string) => void;
  onMaximise: (paneId: string) => void;
  onPick: (paneId: string, itemId: string) => void;
  onHeaderDrag: (event: ReactPointerEvent<HTMLElement>, itemId: string, paneId: string) => void;
  registerEl: (paneId: string, el: HTMLElement | null) => void;
}

export const ClipsPane = memo(function ClipsPane(props: ClipsPaneProps) {
  const { model, item, paneId, motion, focused, split, registerEl } = props;
  const itemId = item?.id ?? null;
  const rootRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    registerEl(paneId, rootRef.current);
    return () => registerEl(paneId, null);
  }, [paneId, registerEl]);
  useLayoutEffect(() => {
    motion.enter(rootRef.current, { y: 4 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const text = item?.output?.text ?? "";
  const hasOutput = useMemo(() => text.split("\n").some((line) => cleanLine(line).trim()), [text]);
  const rows = useMemo(() => buildRows(text), [text]);
  const interactive = item?.hasTerminal && (!item.preset || item.status === "done");
  const view: ItemView = props.view ?? (hasOutput && !interactive ? "read" : "live");

  const [query, setQuery] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [sel, setSel] = useState<{ anchor: number; focus: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle && !errorsOnly) return rows;
    return rows.filter(
      (row) =>
        (!needle || row.text.toLowerCase().includes(needle)) &&
        (!errorsOnly || row.sev === "error" || row.block === "error"),
    );
  }, [rows, query, errorsOnly]);
  const errorBlocks = useMemo(
    () => rows.filter((row) => row.blockEnd !== undefined && row.block === "error"),
    [rows],
  );
  const range = useMemo(() => {
    if (!sel) return null;
    const lo = Math.min(sel.anchor, sel.focus);
    const hi = Math.max(sel.anchor, sel.focus);
    const picked = visible.filter((row) => row.n >= lo && row.n <= hi);
    return picked.length ? { lo, hi, rows: picked } : null;
  }, [sel, visible]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    follow.current = true;
  }, [view]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [visible, view]);

  const scrollToLine = (n: number) => {
    scrollerRef.current
      ?.querySelector<HTMLElement>(`[data-line="${n}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  /* selection: press a line number, shift-click, drag (with auto-scroll), keyboard */
  const onDown = useCallback(
    (n: number, extend: boolean, point?: { x: number; y: number }) => {
      props.onHintSeen();
      props.onFocus(paneId);
      pointerRef.current = point ?? null;
      setDragging(!extend);
      setSel((previous) =>
        extend && previous ? { ...previous, focus: n } : { anchor: n, focus: n },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paneId, props.onHintSeen, props.onFocus],
  );
  const onKey = useCallback(
    (n: number) => {
      props.onHintSeen();
      setSel((previous) =>
        previous && previous.anchor === n && previous.focus === n ? null : { anchor: n, focus: n },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.onHintSeen],
  );
  useEffect(() => {
    if (!dragging) return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };
    const stop = () => setDragging(false);
    const tick = () => {
      const scroller = scrollerRef.current;
      const point = pointerRef.current;
      if (scroller && point) {
        const box = scroller.getBoundingClientRect();
        const speed = edgeScrollSpeed(point.y, box.top, box.bottom);
        if (speed) {
          scroller.scrollTop += speed;
          follow.current = false;
        }
        const y = Math.min(box.bottom - 2, Math.max(box.top + 2, point.y));
        const hit = document
          .elementFromPoint(box.left + Math.min(80, box.width / 2), y)
          ?.closest<HTMLElement>("[data-line]");
        if (hit && scroller.contains(hit)) {
          const n = Number(hit.dataset.line);
          setSel((previous) =>
            previous && previous.focus !== n ? { ...previous, focus: n } : previous,
          );
        }
      }
      frame = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [dragging]);

  const moveFocus = (delta: number, extend: boolean) => {
    if (!visible.length) return;
    setSel((previous) => {
      const from = previous ? previous.focus : visible[visible.length - 1]!.n;
      const at = Math.max(
        0,
        visible.findIndex((row) => row.n >= from),
      );
      const target =
        visible[Math.min(visible.length - 1, Math.max(0, at + (previous ? delta : 0)))]!.n;
      scrollToLine(target);
      return extend && previous
        ? { ...previous, focus: target }
        : { anchor: target, focus: target };
    });
    follow.current = false;
    props.onHintSeen();
  };
  const clearSelection = () => {
    setSel(null);
    setDragging(false);
  };

  /* actions on the selection */
  const clipSelection = () => {
    if (!range || !itemId) return;
    props.onClip(itemId, range.rows);
    clearSelection();
  };
  const copySelection = () => {
    if (!range || !itemId) return;
    void model.sendLines(
      itemId,
      range.rows.map((row) => row.text),
      { copy: true },
    );
    clearSelection();
  };
  const chatSelection = () => {
    if (!range || !itemId) return;
    void model.sendLines(
      itemId,
      range.rows.map((row) => row.text),
    );
    clearSelection();
  };
  const clipBlock = useCallback(
    (row: Row) => {
      if (!itemId || row.blockEnd === undefined) return;
      props.onClip(
        itemId,
        rows.filter((candidate) => candidate.n >= row.n && candidate.n <= row.blockEnd!),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemId, rows, props.onClip],
  );
  const [errorCursor, setErrorCursor] = useState(0);
  const nextError = () => {
    if (!errorBlocks.length) return;
    const block = errorBlocks[errorCursor % errorBlocks.length]!;
    setErrorCursor((value) => value + 1);
    setQuery("");
    setErrorsOnly(false);
    setSel({ anchor: block.n, focus: block.blockEnd ?? block.n });
    follow.current = false;
    props.onHintSeen();
    requestAnimationFrame(() => scrollToLine(block.n));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'input, textarea, select, [contenteditable="true"], .dock-terminal-slot, [data-fixture-terminal], [role="dialog"], [role="alertdialog"], [role="menu"], [role="separator"]',
      )
    )
      return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && sel) {
      event.preventDefault();
      event.stopPropagation();
      clearSelection();
      return;
    }
    if (view !== "read") return;
    if (event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      if (!sel && !target.closest(".dock-clips-reader")) return;
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1, true);
      return;
    }
    if (!range) return;
    if (
      !event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      target.closest(".dock-clips-reader")
    ) {
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1, false);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "c" && !event.shiftKey) {
      event.preventDefault();
      clipSelection();
    } else if (key === "y" && !event.shiftKey) {
      event.preventDefault();
      copySelection();
    }
  };

  /* the action bar is pinned under the reader, so it never covers the lines you picked */
  const barOpen = Boolean(range) && !dragging && view === "read";
  const barRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<{ count: number } | null>(null);
  const wasShown = useRef(false);
  useLayoutEffect(() => {
    if (barOpen && range) setShown({ count: range.rows.length });
    else if (!barOpen && shown && barRef.current)
      motion.exit(
        barRef.current,
        () => {
          wasShown.current = false;
          setShown(null);
        },
        { y: 4 },
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barOpen, range?.rows.length]);
  useLayoutEffect(() => {
    if (shown && barOpen && !wasShown.current && barRef.current) {
      wasShown.current = true;
      motion.enter(barRef.current, { y: 4 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, barOpen]);

  const hintRef = useRef<HTMLDivElement>(null);
  const [hintGone, setHintGone] = useState(false);
  useEffect(() => {
    if (props.hintSeen && !hintGone)
      motion.exit(hintRef.current, () => setHintGone(true), { y: -4 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.hintSeen]);
  const showHint = view === "read" && hasOutput && !hintGone && (focused || !split);

  const style = {
    left: `${props.rect.x * 100}%`,
    top: `${props.rect.y * 100}%`,
    width: `${props.rect.w * 100}%`,
    height: `${props.rect.h * 100}%`,
  };

  const live = item ? isDockLive(item) : false;
  const errors = item
    ? model.problemsFor(item.id).filter((problem) => problem.severity === "error").length
    : 0;
  const bits = item ? statusLine(item, errors, model.now) : [];
  const ago = item?.endedAt && !live ? formatDockAgo(item.endedAt, model.now) : null;
  const urls = item && (live || item.status === "done") ? model.urlsFor(item.id) : [];
  const url = urls[0];
  const isPreview = Boolean(url && item?.preset?.previewUrl?.replace(/\/$/, "") === url);

  return (
    <section
      ref={rootRef}
      className="dock-clips-pane"
      role="group"
      aria-label={item ? `${item.label} pane` : "Empty pane"}
      data-pane-id={paneId}
      data-terminal-id={itemId ?? undefined}
      data-focused={(focused && split) || undefined}
      data-split={split || undefined}
      data-maximised={props.maximised || undefined}
      data-covered={props.covered || undefined}
      style={style}
      onKeyDown={onKeyDown}
      onPointerDownCapture={() => {
        if (!focused) props.onFocus(paneId);
      }}
      onFocusCapture={(event) => {
        const target = event.target;
        if (!event.currentTarget.contains(target)) return;
        if (!focused) props.onFocus(paneId);
        if (item && view === "live" && target.closest(".dock-terminal-slot")) {
          props.onView(item.id, "live");
        }
      }}
    >
      <div className="dock-clips-card">
        {item ? (
          <>
            <header
              className="dock-clips-pane-head"
              onPointerDown={(event) => {
                if (
                  (event.target as HTMLElement).closest(
                    "button, input, [role='radio'], [role='radiogroup']",
                  )
                )
                  return;
                props.onHeaderDrag(event, item.id, paneId);
              }}
              onDoubleClick={(event) => {
                if ((event.target as HTMLElement).closest("button, input, [role='radio']")) return;
                if (split) props.onMaximise(paneId);
              }}
            >
              <div className="dock-clips-pane-id">
                {split && <DockStatusDot status={item.status} />}
                {split && <h2 title={item.label}>{item.label}</h2>}
                <p>
                  {bits.length > 0 && (
                    <span data-err={errors > 0 || item.status === "error" || undefined}>
                      {bits.join(" · ")}
                    </span>
                  )}
                  {ago ? ` · ${ago}` : ""}
                  {item.command && (
                    <>
                      {" · "}
                      <code title={item.command}>{item.command}</code>
                    </>
                  )}
                </p>
              </div>
              <div className="dock-clips-pane-actions">
                <span className="dock-clips-pane-tools">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    data-split-tool
                    aria-label={`Split ${item.label} to the right`}
                    title="Open another pane to the right"
                    onClick={() => props.onSplit(paneId, "right")}
                  >
                    <Columns2Icon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    data-split-tool
                    aria-label={`Split ${item.label} below`}
                    title="Open another pane below"
                    onClick={() => props.onSplit(paneId, "bottom")}
                  >
                    <Rows2Icon />
                  </Button>
                  {split && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={
                        props.maximised ? `Restore ${item.label}` : `Maximise ${item.label}`
                      }
                      title={
                        props.maximised ? "Restore (Esc)" : "Maximise (double-click the header)"
                      }
                      onClick={() => props.onMaximise(paneId)}
                    >
                      {props.maximised ? <Minimize2Icon /> : <Maximize2Icon />}
                    </Button>
                  )}
                  {split && (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Close pane of ${item.label}`}
                      title="Close this pane. The terminal keeps running."
                      onClick={() => props.onClose(paneId)}
                    >
                      <XIcon />
                    </Button>
                  )}
                </span>
                {props.clipCount > 0 && (
                  <span
                    className="dock-clips-item-clips"
                    title={`${props.clipCount} clip${props.clipCount === 1 ? "" : "s"} in the tray`}
                    aria-label={`${props.clipCount} clip${props.clipCount === 1 ? "" : "s"} in the tray`}
                  >
                    <ClipboardListIcon aria-hidden="true" className="size-3" />
                    {props.clipCount}
                  </span>
                )}
                {url && (
                  <button
                    type="button"
                    className="dock-clips-item-url"
                    title={isPreview ? `Open ${url}` : `Copy ${url}`}
                    aria-label={
                      isPreview
                        ? `Open ${item.label} at ${shortDockUrl(url)}`
                        : `Copy address ${shortDockUrl(url)}`
                    }
                    onClick={() =>
                      isPreview
                        ? model.preview(item.id)
                        : void model.sendText(url, { copy: true, what: "Address" })
                    }
                  >
                    {shortDockUrl(url)}
                  </button>
                )}
                <SegmentedControl<ItemView>
                  size="sm"
                  aria-label={`${item.label} view`}
                  value={view}
                  onValueChange={(next) => {
                    props.onView(item.id, next);
                    if (next === "live" && item.hasTerminal) props.onTerminalFocus(item.id);
                  }}
                  options={[
                    { value: "read", label: "Read", ariaLabel: `Read ${item.label}` },
                    { value: "live", label: "Live", ariaLabel: `Live ${item.label}` },
                  ]}
                />
                {(item.preset || item.hasTerminal) && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`${live ? (item.preset ? "Stop" : "Close") : "Run"} ${item.label}`}
                    title={live ? (item.preset ? "Stop" : "Close terminal") : "Run"}
                    disabled={!live && !item.command}
                    onClick={() => model.toggle(item.id)}
                  >
                    {live ? <SquareIcon className="size-3" /> : <PlayIcon className="size-3" />}
                  </Button>
                )}
                <DockItemMenu model={model} item={item} />
              </div>
            </header>
            {view === "read" ? (
              <div className="dock-clips-stage dock-clips-read">
                {hasOutput ? (
                  <>
                    <div className="dock-clips-toolbar">
                      <label className="dock-clips-filter">
                        <input
                          aria-label={`Filter output of ${item.label}`}
                          placeholder="Filter output…"
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          spellCheck={false}
                        />
                      </label>
                      <button
                        type="button"
                        className="dock-clips-chip"
                        aria-pressed={errorsOnly}
                        onClick={() => setErrorsOnly(!errorsOnly)}
                      >
                        Errors only
                      </button>
                      <span className="dock-clips-spacer" />
                      {errorBlocks.length > 0 && (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={nextError}
                          aria-label={`Select next error in ${item.label}, ${errorBlocks.length} found`}
                          title="Select the next error and its stack"
                        >
                          <ArrowDownIcon className="size-3" />
                          <span className="dock-clips-next-label">Next error</span>
                          <span className="dock-clips-count" data-err>
                            {errorBlocks.length}
                          </span>
                        </Button>
                      )}
                    </div>
                    {showHint && (
                      <div className="dock-clips-hint" ref={hintRef}>
                        <span>Click a line number to select it. Shift-click to select more.</span>
                      </div>
                    )}
                    <div className="dock-clips-reader">
                      <div
                        className="dock-clips-scroll"
                        ref={scrollerRef}
                        role="log"
                        aria-label={`Captured output of ${item.label}`}
                        onScroll={(event) => {
                          const el = event.currentTarget;
                          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                        }}
                      >
                        {visible.length ? (
                          visible.map((row) => (
                            <ReaderRow
                              key={row.n}
                              row={row}
                              selected={Boolean(range && row.n >= range.lo && row.n <= range.hi)}
                              onDown={onDown}
                              onKey={onKey}
                              onClipBlock={clipBlock}
                            />
                          ))
                        ) : (
                          <p className="dock-clips-none">No matching output.</p>
                        )}
                      </div>
                    </div>
                    {shown && (
                      <div
                        className="dock-clips-bar"
                        ref={barRef}
                        role="toolbar"
                        aria-label={`Selected lines in ${item.label}`}
                      >
                        <span className="dock-clips-bar-count">
                          {shown.count === 1 ? "1 line selected" : `${shown.count} lines selected`}
                        </span>
                        <span className="dock-clips-spacer" />
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={clipSelection}
                          title="Add to clip tray (C)"
                          aria-label="Add to clip tray"
                        >
                          <ClipboardListIcon className="size-3.5" />
                          <span className="dock-clips-bar-label" data-secondary>
                            Add to clip tray
                          </span>
                          <kbd>C</kbd>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={copySelection}
                          title="Copy (Y)"
                          aria-label="Copy"
                        >
                          <CopyIcon className="size-3.5" />
                          <span className="dock-clips-bar-label" data-secondary>
                            Copy
                          </span>
                          <kbd>Y</kbd>
                        </Button>
                        <Button
                          size="xs"
                          onClick={chatSelection}
                          title="Put these lines in the chat draft"
                          aria-label="Add to chat"
                        >
                          <SendIcon className="size-3.5" />
                          <span className="dock-clips-bar-label">Add to chat</span>
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label="Clear selection"
                          title="Clear selection (Esc)"
                          onClick={clearSelection}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="dock-clips-empty-read">
                    <TerminalIcon className="size-5" aria-hidden="true" />
                    <h3>No output yet</h3>
                    <p>
                      {live
                        ? "Waiting for it to print something."
                        : "Run it, and what it prints shows up here to read and clip."}
                    </p>
                    {item.preset && !live && (
                      <Button size="sm" onClick={() => model.run(item.id)} disabled={!item.command}>
                        Run it now
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="dock-clips-stage">
                <DockTerminalSlot
                  model={model}
                  item={item}
                  terminal={
                    item.hasTerminal ? model.renderTerminal(item.id, props.focusRequestId) : null
                  }
                />
              </div>
            )}
          </>
        ) : (
          <div className="dock-clips-pane-empty">
            <h3>Empty pane</h3>
            <p>
              {props.freeItems.length
                ? "Pick a terminal to show here, or drag a tab onto it."
                : "Every terminal is already on screen."}
            </p>
            {props.freeItems.length > 0 && (
              <ul>
                {props.freeItems.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      aria-label={`Show ${entry.label} here`}
                      onClick={() => props.onPick(paneId, entry.id)}
                    >
                      <DockStatusDot status={entry.status} />
                      <span title={entry.label}>{entry.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Button size="sm" variant="ghost" onClick={() => props.onClose(paneId)}>
              Close pane
            </Button>
          </div>
        )}
      </div>
    </section>
  );
});
