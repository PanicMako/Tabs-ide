import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronDownIcon, ClipboardListIcon, XIcon } from "lucide-react";
import type { DockModel } from "./useDockModel";
import { DockStatusDot } from "./DockShared";
import { panesOf, type LayoutNode, type SplitEdge } from "./dockLayout";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { LayoutGlyph } from "./ClipsArrange";

export interface ClipsTabsProps {
  model: DockModel;
  tree: LayoutNode;
  focusedPaneId: string;
  onChoose: (id: string, focusTerminal?: boolean) => void;
  onOpenSide: (id: string, edge: SplitEdge) => void;
  onSwap: (id: string, destinationId: string) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  /** Set right after a drag, so the click that follows it is ignored. */
  justDragged: MutableRefObject<boolean>;
  agentCommands?: ReactNode;
  arrange: ReactNode;
  tray: { open: boolean; count: number; onToggle: () => void };
}

/** One tab per terminal or preset, with layout and clip controls at the end. */
export function ClipsTabs(props: ClipsTabsProps) {
  const { model, tree } = props;
  const panes = useMemo(() => panesOf(tree), [tree]);
  const focusedPane = panes.find((pane) => pane.id === props.focusedPaneId) ?? panes[0];
  const split = panes.length > 1;
  const paneByTerminal = useMemo(
    () => new Map(panes.flatMap((pane) => (pane.terminalId ? [[pane.terminalId, pane.id]] : []))),
    [panes],
  );
  const items = model.tabItems;

  /* the strip scrolls; an "All terminals" menu appears whenever the tabs do not all fit */
  const stripRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const measure = () => setOverflow(el.scrollWidth > el.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [items.length]);
  const focusedId = focusedPane?.terminalId ?? null;
  useEffect(() => {
    stripRef.current
      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [focusedId]);

  /* right-click a tab: open it beside the focused pane */
  const [context, setContext] = useState<{ id: string; x: number; y: number } | null>(null);
  const anchor = useMemo(
    () =>
      context
        ? { getBoundingClientRect: () => new DOMRect(context.x, context.y, 0, 0) }
        : undefined,
    [context],
  );
  const contextItem = context ? model.get(context.id) : undefined;
  const swapDestination =
    context && panes.length === 2 && paneByTerminal.has(context.id)
      ? panes.find((pane) => pane.terminalId && pane.terminalId !== context.id)
      : undefined;

  return (
    <div className="dock-document-bar dock-clips-bar-tabs">
      <div
        className="dock-document-tabs"
        ref={stripRef}
        role="tablist"
        aria-label="Dock terminals"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          if (!(event.target instanceof HTMLElement) || event.target.role !== "tab") return;
          const tabs = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
          );
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          event.preventDefault();
          tabs[next]?.click();
          tabs[next]?.focus();
        }}
      >
        {items.map((entry, index) => {
          const paneId = paneByTerminal.get(entry.id);
          const active = entry.id === focusedId;
          const errors = model
            .problemsFor(entry.id)
            .filter((problem) => problem.severity === "error").length;
          return (
            <div
              className="dock-document-tab"
              key={entry.id}
              data-selected={active ? "true" : undefined}
              data-visible={(split && paneId && !active) || undefined}
              data-bridge={!split || undefined}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setContext({ id: entry.id, x: event.clientX, y: event.clientY });
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active || (!focusedId && index === 0) ? 0 : -1}
                data-terminal-tab={entry.id}
                onKeyDown={(event) => {
                  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
                    return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setContext({ id: entry.id, x: rect.left, y: rect.bottom });
                }}
                onPointerDown={(event) => props.onDragStart(event, entry.id)}
                onClick={(event) => {
                  if (props.justDragged.current) {
                    props.justDragged.current = false;
                    return;
                  }
                  props.onChoose(entry.id, event.detail > 0);
                }}
              >
                <DockStatusDot status={entry.status} />
                <span title={entry.label}>{entry.label}</span>
                {entry.unread && <i className="dock-clips-unread" aria-label="New output" />}
                {split && paneId && (
                  <LayoutGlyph tree={tree} highlight={paneId} className="dock-clips-tab-glyph" />
                )}
              </button>
              {errors > 0 && (
                <span
                  className="dock-tab-count"
                  title={`${errors} error${errors === 1 ? "" : "s"}`}
                  aria-label={`${errors} error${errors === 1 ? "" : "s"}`}
                >
                  {errors}
                </span>
              )}
              <button
                type="button"
                className="dock-tab-close"
                aria-label={`Close ${entry.label} terminal`}
                title={`Close ${entry.label}`}
                onClick={async (event) => {
                  const button = event.currentTarget;
                  if (!(await model.closeTab(entry.id))) return;
                  requestAnimationFrame(() => {
                    if (button.isConnected || document.activeElement !== document.body) return;
                    stripRef.current
                      ?.querySelector<HTMLButtonElement>('[role="tab"][tabindex="0"]')
                      ?.focus();
                  });
                }}
              >
                <XIcon aria-hidden="true" className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {overflow && (
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="sm" />}
            aria-label={`All terminals (${items.length})`}
            title="Every terminal, including the ones scrolled out of view"
          >
            <ChevronDownIcon className="size-4" />
            <span>{items.length}</span>
          </MenuTrigger>
          <MenuPopup align="end" className="dock-tab-menu">
            {items.map((entry) => {
              const errors = model
                .problemsFor(entry.id)
                .filter((problem) => problem.severity === "error").length;
              return (
                <MenuItem key={entry.id} onClick={() => props.onChoose(entry.id)}>
                  <DockStatusDot status={entry.status} />
                  <span className="dock-tab-menu-name">{entry.label}</span>
                  {errors > 0 && <span className="dock-tab-count">{errors}</span>}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
      )}

      {props.agentCommands}
      {props.arrange}
      <Button
        variant="ghost"
        size="sm"
        className="dock-clips-tray-toggle"
        aria-pressed={props.tray.open}
        aria-label={`Clip tray, ${props.tray.count} clip${props.tray.count === 1 ? "" : "s"}`}
        title={props.tray.open ? "Hide the clip tray" : "Show the clip tray"}
        onClick={props.tray.onToggle}
      >
        <ClipboardListIcon className="size-4" />
        {props.tray.count > 0 && <span className="dock-clips-count">{props.tray.count}</span>}
      </Button>

      <Menu open={context !== null} onOpenChange={(open) => !open && setContext(null)}>
        <MenuPopup anchor={anchor} align="start" side="bottom" sideOffset={2}>
          {contextItem && (
            <>
              {swapDestination && (
                <MenuItem onClick={() => props.onSwap(contextItem.id, swapDestination.id)}>
                  Swap terminals
                </MenuItem>
              )}
              <MenuItem
                onClick={() => {
                  props.onChoose(contextItem.id);
                  setContext(null);
                }}
              >
                Show here
              </MenuItem>
              <MenuItem onClick={() => props.onOpenSide(contextItem.id, "right")}>
                Open to the right
              </MenuItem>
              <MenuItem onClick={() => props.onOpenSide(contextItem.id, "bottom")}>
                Open below
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
    </div>
  );
}
