import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import gsap from "gsap";
import {
  ExternalLinkIcon,
  FlaskConicalIcon,
  HammerIcon,
  InfoIcon,
  MoreHorizontalIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  SparklesIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { resolvePresetIconElement } from "../ServerPresetFormFields";
import { useSurfaceMotionSettings } from "../../panelAnimations";
import { useT } from "~/i18n/I18nProvider";
import type { DockPreset } from "./DockWorkspace";
import { shortDockUrl } from "./dockUrls";
import { errorsOf, formatSince, plural } from "./dockFormat";
import type { DockItem, DockModel } from "./useDockModel";
import type { ScriptSuggestion } from "./scriptSuggestions";
import "./dock-workspace.css";
import "./dock-sidebar.css";

/** The drag payload a preset row carries onto a pane. */
export const DOCK_PRESET_DRAG = "application/x-tabs-dock-preset";

export type DockSidebarState = "error" | "running" | "shell" | "stopped" | "ready" | "done";

/** One row, already worked out by the Dock that shows it. */
export interface DockSidebarItem {
  id: string;
  label: string;
  /** Absent for a plain terminal. */
  preset: DockPreset | undefined;
  state: DockSidebarState;
  /** One plain sentence: "Failed · 3 errors", "Running · 32m". */
  line: string;
  /** Running now, so the run button stops it. */
  live: boolean;
  /** Where it is serving. */
  url: string | null;
  errors: number;
  /** A terminal exists for it. */
  hasTerminal: boolean;
}

export interface DockPresetSidebarProps {
  /** For aria-controls on whatever toggles the sidebar. */
  id: string;
  items: readonly DockSidebarItem[];
  selectedId: string | null;
  collapsed: boolean;
  /** Show the collapse toggle inside the sidebar (a Dock with no header button needs it). */
  onCollapsedChange?: (collapsed: boolean) => void;
  onSelect: (id: string) => void;
  onRun: (id: string) => void;
  onStop: (id: string) => void;
  onRestart?: (id: string) => void;
  onOpenUrl: (id: string) => void;
  /** Edit one preset, or open the preset manager. */
  onEdit: (id?: string) => void;
  onDelete?: ((id: string) => void) | undefined;
  onAdd: () => void;
  onAskAgentForPresets?: (() => void) | undefined;
  onNewTerminal: () => void;
  /** Start a one-off command in this project. */
  onRunCommand?: () => void;
  /** Shown instead of the list when there are no presets. */
  suggestions?: ReactNode;
  /** HTML5 drag of a preset onto a pane. */
  onItemDragStart?: (id: string) => void;
  onItemDragEnd?: () => void;
  draggableWhen?: (item: DockSidebarItem) => boolean;
  /** Pointer drag of a row or rail icon onto a pane edge. */
  onItemPointerDown?: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  /** Set right after a pointer drag, so the click that follows it is ignored. */
  justDragged?: MutableRefObject<boolean>;
}

const GROUPS = [
  { key: "attention", title: "Needs attention" },
  { key: "running", title: "Running" },
  { key: "ready", title: "Ready" },
] as const;

function bucketOf(item: DockSidebarItem): (typeof GROUPS)[number]["key"] {
  return item.live ? "running" : item.state === "error" ? "attention" : "ready";
}

/** Rail glyph: the preset's own icon, else what the command does, else its first letter. */
function RailGlyph({ item }: { item: DockSidebarItem }) {
  if (!item.preset) return <TerminalIcon className="size-4" aria-hidden="true" />;
  if (item.preset.icon) return resolvePresetIconElement(item.preset, "size-4");
  const command = item.preset.commands.join(" ").toLowerCase();
  if (/\b(test|vitest|jest|spec|e2e|playwright)\b/.test(command))
    return <FlaskConicalIcon className="size-4" aria-hidden="true" />;
  if (/\b(build|compile|tsc|bundle|package)\b/.test(command))
    return <HammerIcon className="size-4" aria-hidden="true" />;
  if (/\b(dev|serve|start|vite|next|server|watch|preview)\b/.test(command))
    return <ServerIcon className="size-4" aria-hidden="true" />;
  const letter = item.label.trim().charAt(0).toUpperCase();
  return letter ? (
    <span className="dock-rail-letter" aria-hidden="true">
      {letter}
    </span>
  ) : (
    <TerminalIcon className="size-4" aria-hidden="true" />
  );
}

/**
 * The saved presets and open terminals, grouped by what needs you. Expanded it is the Dock
 * column; collapsed it is a slim rail with one icon per item.
 */
export function DockPresetSidebar(props: DockPresetSidebarProps) {
  const t = useT();
  const { items, collapsed } = props;
  const presets = useMemo(() => items.filter((item) => item.preset), [items]);
  const terminals = useMemo(() => items.filter((item) => !item.preset), [items]);
  const asideRef = useRef<HTMLElement>(null);
  const lastWidth = useRef<number | null>(null);
  const { active, seconds, profile } = useSurfaceMotionSettings();

  // Width and content ease between the column and the rail. Transform-free: the grid follows it.
  useLayoutEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const to = el.getBoundingClientRect().width;
    const from = lastWidth.current;
    lastWidth.current = to;
    if (from === null || !active || Math.abs(from - to) < 2) return;
    gsap.fromTo(
      el,
      { width: from },
      {
        width: to,
        duration: seconds(0.2),
        ease: profile.ease,
        clearProps: "width",
        overwrite: true,
      },
    );
    gsap.fromTo(
      Array.from(el.children),
      { opacity: 0 },
      { opacity: 1, duration: seconds(0.16), ease: profile.ease, clearProps: "opacity" },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapsed]);

  const select = (id: string) => {
    if (props.justDragged?.current) {
      props.justDragged.current = false;
      return;
    }
    props.onSelect(id);
  };

  return (
    <aside
      ref={asideRef}
      id={props.id}
      className="dock-services"
      data-collapsed={collapsed || undefined}
      aria-label="Dock presets"
    >
      {collapsed ? (
        <PresetRail {...props} select={select} />
      ) : (
        <>
          <div className="dock-section-heading">
            <div className="dock-preset-heading">
              <span>Presets</span>
              <Popover>
                <PopoverTrigger
                  render={<Button type="button" variant="ghost" size="icon-xs" />}
                  aria-label="About presets"
                  title="About presets"
                >
                  <InfoIcon aria-hidden="true" className="size-3.5" />
                </PopoverTrigger>
                <PopoverPopup align="start" className="w-60 flex-col gap-1.5 px-4 py-3">
                  <PopoverTitle className="text-sm font-medium">Presets</PopoverTitle>
                  <PopoverDescription className="text-xs leading-relaxed text-muted-foreground">
                    Save commands you run often. Start or stop each preset from its row.
                  </PopoverDescription>
                </PopoverPopup>
              </Popover>
            </div>
            {props.onCollapsedChange && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Collapse presets"
                aria-expanded
                aria-controls={props.id}
                title="Collapse to icons"
                onClick={() => props.onCollapsedChange?.(true)}
              >
                <PanelLeftCloseIcon aria-hidden="true" className="size-3.5" />
              </Button>
            )}
          </div>
          <div className="dock-create-actions" role="group" aria-label="Create in Dock">
            <Button variant="ghost" size="sm" onClick={props.onAdd}>
              <PlusIcon aria-hidden="true" className="size-3.5" />
              <span>New preset</span>
            </Button>
            {props.onAskAgentForPresets && (
              <Button variant="ghost" size="sm" onClick={props.onAskAgentForPresets}>
                <SparklesIcon aria-hidden="true" className="size-3.5" />
                <span>{t("Ask agent for presets")}</span>
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={props.onNewTerminal}>
              <TerminalIcon aria-hidden="true" className="size-3.5" />
              <span>New terminal</span>
            </Button>
            {props.onRunCommand && (
              <Button variant="ghost" size="sm" onClick={props.onRunCommand}>
                <PlayIcon aria-hidden="true" className="size-3.5" />
                <span>Run a command…</span>
              </Button>
            )}
          </div>
          <div className="dock-service-list">
            {presets.length === 0 && props.suggestions}
            {GROUPS.map(({ key, title }) => {
              const group = presets.filter((item) => bucketOf(item) === key);
              if (!group.length) return null;
              return (
                <section
                  className="dock-service-group"
                  data-group={key}
                  key={key}
                  aria-label={`${title} presets`}
                >
                  <div className="dock-group-heading">
                    <span>{title}</span>
                    <span>{group.length}</span>
                  </div>
                  {group.map((item) => (
                    <PresetRow key={item.id} item={item} props={props} select={select} />
                  ))}
                </section>
              );
            })}
            {terminals.length > 0 && (
              <section className="dock-service-group" aria-label="Open terminals">
                <div className="dock-group-heading">Terminals</div>
                {terminals.map((item) => (
                  <div
                    className="dock-service"
                    key={item.id}
                    data-selected={props.selectedId === item.id || undefined}
                  >
                    <button
                      type="button"
                      className="dock-service-select"
                      aria-pressed={props.selectedId === item.id}
                      title={item.label}
                      onPointerDown={(event) => props.onItemPointerDown?.(event, item.id)}
                      onClick={() => select(item.id)}
                    >
                      <TerminalIcon aria-hidden="true" className="dock-service-icon size-4" />
                      <span className="dock-service-label">
                        <b>{item.label}</b>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="dock-service-run"
                      aria-label={`Close ${item.label}`}
                      title={`Close ${item.label}`}
                      onClick={() => props.onStop(item.id)}
                    >
                      <XIcon aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </section>
            )}
          </div>
          <footer>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => props.onEdit(presets.find((p) => p.id === props.selectedId)?.id)}
              aria-label="Edit presets"
              title="Edit presets"
            >
              <PencilIcon className="size-3.5" />
              <span>Edit presets</span>
            </Button>
          </footer>
        </>
      )}
    </aside>
  );
}

function PresetRow({
  item,
  props,
  select,
}: {
  item: DockSidebarItem;
  props: DockPresetSidebarProps;
  select: (id: string) => void;
}) {
  const preset = item.preset!;
  return (
    <div
      className="dock-service"
      data-selected={props.selectedId === item.id || undefined}
      draggable={!props.onItemPointerDown && (props.draggableWhen?.(item) ?? item.hasTerminal)}
      onDragStart={(event) => {
        props.onItemDragStart?.(item.id);
        event.dataTransfer.setData(DOCK_PRESET_DRAG, item.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => props.onItemDragEnd?.()}
    >
      <button
        type="button"
        className="dock-service-select"
        aria-pressed={props.selectedId === item.id}
        title={item.label}
        aria-label={`Select ${item.label} preset`}
        onPointerDown={(event) => props.onItemPointerDown?.(event, item.id)}
        onClick={() => select(item.id)}
      >
        <span className="dock-service-icon">{resolvePresetIconElement(preset, "size-4")}</span>
        <span className="dock-service-label">
          <b>{item.label}</b>
          <small data-state={item.state}>
            <i className={`dock-status ${item.state}`} />
            <span>{item.line}</span>
          </small>
        </span>
      </button>
      <div className="dock-preset-actions">
        <button
          type="button"
          aria-label={`Edit ${item.label} preset`}
          title={`Edit ${item.label}`}
          onClick={() => props.onEdit(item.id)}
        >
          <PencilIcon aria-hidden="true" />
        </button>
        {props.onDelete && (
          <button
            type="button"
            aria-label={`Delete ${item.label} preset`}
            title={`Delete ${item.label}`}
            onClick={() => props.onDelete?.(item.id)}
          >
            <Trash2Icon aria-hidden="true" />
          </button>
        )}
        <button
          className="dock-service-run"
          type="button"
          aria-label={`${item.live ? "Stop" : "Run"} ${item.label}`}
          title={`${item.live ? "Stop" : "Run"} ${item.label}`}
          disabled={!item.live && !preset.commands.some((c) => c.trim())}
          onClick={() => (item.live ? props.onStop(item.id) : props.onRun(item.id))}
        >
          {item.live ? <SquareIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
        </button>
      </div>
      {item.url && (
        <button
          type="button"
          className="dock-service-url"
          title={`Open ${item.url}`}
          aria-label={`Open ${item.label} at ${shortDockUrl(item.url)}`}
          onClick={() => props.onOpenUrl(item.id)}
        >
          <ExternalLinkIcon className="size-3" aria-hidden="true" />
          <span>{shortDockUrl(item.url)}</span>
        </button>
      )}
    </div>
  );
}

/** The collapsed sidebar: one icon per item, the same menu on right-click or the dots. */
function PresetRail({
  select,
  ...props
}: DockPresetSidebarProps & { select: (id: string) => void }) {
  const t = useT();
  const railRef = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => {
    const presets = props.items.filter((item) => item.preset);
    return [
      ...GROUPS.flatMap(({ key }) => presets.filter((item) => bucketOf(item) === key)),
      ...props.items.filter((item) => !item.preset),
    ];
  }, [props.items]);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const anchor = useMemo(
    () => (menu ? { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) } : undefined),
    [menu],
  );
  const menuItem = menu ? ordered.find((item) => item.id === menu.id) : undefined;
  const [focusId, setFocusId] = useState<string | null>(null);
  const tabStop =
    ordered.find((item) => item.id === focusId)?.id ??
    ordered.find((item) => item.id === props.selectedId)?.id ??
    ordered[0]?.id;

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      !(event.target instanceof HTMLElement) ||
      !event.target.hasAttribute("data-rail-item") ||
      !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
    )
      return;
    const buttons = Array.from(
      railRef.current?.querySelectorAll<HTMLButtonElement>("[data-rail-item]") ?? [],
    );
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (Math.max(index, 0) + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length;
    event.preventDefault();
    buttons[next]?.focus();
    setFocusId(buttons[next]?.dataset.railItem ?? null);
  };

  return (
    <div
      className="dock-rail"
      ref={railRef}
      role="toolbar"
      aria-orientation="vertical"
      aria-label="Dock presets"
      onKeyDown={onKeyDown}
    >
      <div className="dock-rail-top">
        {props.onCollapsedChange && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Expand presets"
                  aria-expanded={false}
                  aria-controls={props.id}
                  onClick={() => props.onCollapsedChange?.(false)}
                />
              }
            >
              <PanelLeftOpenIcon className="size-4" />
            </TooltipTrigger>
            <TooltipPopup side="right">Expand presets</TooltipPopup>
          </Tooltip>
        )}
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-sm" />}
            aria-label="Create in Dock"
            title="Create in Dock"
          >
            <PlusIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="start" side="right">
            <MenuItem onClick={props.onAdd}>
              <PlusIcon aria-hidden="true" /> New preset
            </MenuItem>
            {props.onAskAgentForPresets && (
              <MenuItem onClick={props.onAskAgentForPresets}>
                <SparklesIcon aria-hidden="true" /> {t("Ask agent for presets")}
              </MenuItem>
            )}
            <MenuItem onClick={props.onNewTerminal}>
              <TerminalIcon aria-hidden="true" /> New terminal
            </MenuItem>
            {props.onRunCommand && (
              <MenuItem onClick={props.onRunCommand}>
                <TerminalIcon /> Run a command…
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </div>
      <div className="dock-rail-list">
        {ordered.map((item) => {
          const selected = props.selectedId === item.id;
          return (
            <div
              className="dock-rail-cell"
              key={item.id}
              data-selected={selected || undefined}
              data-group={bucketOf(item)}
              draggable={
                !props.onItemPointerDown && (props.draggableWhen?.(item) ?? item.hasTerminal)
              }
              onDragStart={(event) => {
                props.onItemDragStart?.(item.id);
                event.dataTransfer.setData(DOCK_PRESET_DRAG, item.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => props.onItemDragEnd?.()}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ id: item.id, x: event.clientX, y: event.clientY });
              }}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="dock-rail-item"
                      data-rail-item={item.id}
                      aria-pressed={selected}
                      aria-label={`${item.label}, ${item.line}`}
                      tabIndex={item.id === tabStop ? 0 : -1}
                      onFocus={() => setFocusId(item.id)}
                      onPointerDown={(event) => props.onItemPointerDown?.(event, item.id)}
                      onClick={() => select(item.id)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "ContextMenu" ||
                          (event.shiftKey && event.key === "F10")
                        ) {
                          event.preventDefault();
                          const rect = event.currentTarget.getBoundingClientRect();
                          setMenu({ id: item.id, x: rect.right, y: rect.top });
                        }
                      }}
                    />
                  }
                >
                  <RailGlyph item={item} />
                  {item.errors > 0 ? (
                    <span className="dock-rail-count" aria-hidden="true">
                      {item.errors > 9 ? "9+" : item.errors}
                    </span>
                  ) : (
                    <i className={`dock-status dock-rail-dot ${item.state}`} aria-hidden="true" />
                  )}
                </TooltipTrigger>
                <TooltipPopup side="right">
                  <span className="dock-rail-tip">
                    <b>{item.label}</b>
                    <small data-state={item.state}>{item.line}</small>
                  </span>
                </TooltipPopup>
              </Tooltip>
              <button
                type="button"
                className="dock-rail-more"
                tabIndex={-1}
                aria-label={`More actions for ${item.label}`}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setMenu({ id: item.id, x: rect.right, y: rect.bottom });
                }}
              >
                <MoreHorizontalIcon className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
      <Menu open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
        <MenuPopup anchor={anchor} align="start" side="right" sideOffset={4}>
          {menuItem && (
            <>
              <MenuItem
                onClick={() => {
                  select(menuItem.id);
                  setMenu(null);
                }}
              >
                Show
              </MenuItem>
              {menuItem.preset && (
                <MenuItem
                  disabled={!menuItem.live && !menuItem.preset.commands.some((c) => c.trim())}
                  onClick={() =>
                    menuItem.live ? props.onStop(menuItem.id) : props.onRun(menuItem.id)
                  }
                >
                  {menuItem.live ? <SquareIcon /> : <PlayIcon />} {menuItem.live ? "Stop" : "Run"}
                </MenuItem>
              )}
              {menuItem.preset && props.onRestart && (
                <MenuItem disabled={!menuItem.live} onClick={() => props.onRestart?.(menuItem.id)}>
                  <RefreshCwIcon /> Restart
                </MenuItem>
              )}
              {menuItem.url && (
                <MenuItem onClick={() => props.onOpenUrl(menuItem.id)}>
                  <ExternalLinkIcon /> Open {shortDockUrl(menuItem.url)}
                </MenuItem>
              )}
              {menuItem.preset && (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => props.onEdit(menuItem.id)}>
                    <PencilIcon /> Edit preset…
                  </MenuItem>
                  {props.onDelete && (
                    <MenuItem variant="destructive" onClick={() => props.onDelete?.(menuItem.id)}>
                      <Trash2Icon /> Delete preset
                    </MenuItem>
                  )}
                </>
              )}
              {!menuItem.preset && menuItem.hasTerminal && (
                <>
                  <MenuSeparator />
                  <MenuItem variant="destructive" onClick={() => props.onStop(menuItem.id)}>
                    <XIcon /> Close terminal
                  </MenuItem>
                </>
              )}
            </>
          )}
        </MenuPopup>
      </Menu>
    </div>
  );
}

/** Empty presets column: the project's own scripts, one click from being presets. */
export function DockPresetSuggestions({
  loadSuggestions,
  onSave,
}: {
  loadSuggestions?: (() => Promise<ScriptSuggestion[]>) | undefined;
  onSave: (suggestion: ScriptSuggestion, run: boolean) => void;
}) {
  const [suggestions, setSuggestions] = useState<ScriptSuggestion[]>([]);
  useEffect(() => {
    if (!loadSuggestions) return;
    let active = true;
    loadSuggestions()
      .then((next) => active && setSuggestions(next))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [loadSuggestions]);
  if (suggestions.length === 0) return null;
  return (
    <div className="dock-preset-suggestions">
      <div className="dock-preset-suggestions-label">From this project</div>
      <ul>
        {suggestions.map((suggestion) => (
          <li key={suggestion.name}>
            <button
              type="button"
              className="dock-preset-suggestion"
              title={`${suggestion.command} · ${suggestion.detail}`}
              aria-label={`Save ${suggestion.name} as a preset`}
              onClick={() => onSave(suggestion, false)}
            >
              <span>{suggestion.name}</span>
              <PlusIcon aria-hidden="true" className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Sidebar rows for a Dock built on `useDockModel`. */
export function sidebarItemsFromModel(model: DockModel): DockSidebarItem[] {
  const line = (item: DockItem, errors: number) => {
    if (item.status === "error")
      return errors > 0
        ? `Failed · ${plural(errors, "error")}`
        : `Failed · exit code ${item.exitCode ?? 1}`;
    if (item.status === "running")
      return item.startedAt ? `Running · ${formatSince(model.now - item.startedAt)}` : "Running";
    if (item.status === "shell") return "Shell open";
    if (item.status === "stopped") return "Stopped";
    if (item.status === "done") return "Finished";
    return item.hasTerminal ? "Finished" : "Ready";
  };
  return [
    ...model.items.filter((item) => item.preset),
    ...model.items.filter((item) => !item.preset),
  ].map((item) => {
    const live = item.status === "running" || item.status === "shell";
    const errors = errorsOf(model.problemsFor(item.id)).length;
    return {
      id: item.id,
      label: item.label,
      preset: item.preset,
      state: item.status,
      line: line(item, errors),
      live,
      url: item.preset && live ? (model.urlsFor(item.id)[0] ?? null) : null,
      errors,
      hasTerminal: item.hasTerminal,
    };
  });
}
