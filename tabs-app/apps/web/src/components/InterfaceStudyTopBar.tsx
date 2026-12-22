import { CustomerProfileSwitcher } from "./CustomerProfileSwitcher";
import { WorkspaceToolActions } from "./WorkspaceToolActions";
import { TeammateDock } from "./teammates/TeammateDock";
import { TabsBrandMark } from "./TabsBrandMark";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  PlusIcon,
  SettingsIcon,
  XIcon,
  FlaskConicalIcon,
  SearchIcon,
} from "lucide-react";
import {
  GitCompanionIcon,
  WorkspaceBrowserIcon,
  WorkspaceTerminalIcon,
} from "./WorkspaceToolMarks";
import { CodeGlyphIcon } from "./CodeGlyphIcon";
import { DockUfoIcon } from "./DockUfoIcon";
import { BrowserPlanetIcon } from "./BrowserPlanetIcon";
import { AssistantBubbleIcon } from "./AssistantBubbleIcon";
import { TabsExtensionIcon } from "./Icons";
import type { Project, Thread } from "../types";
import type { ProjectId } from "@tabs/contracts";
import type { ProjectToolKind } from "@tabs/contracts/settings";
import { gitStatusQueryOptions } from "../lib/gitReactQuery";
import { threadsForProject } from "../lib/projectThreadIndex";
import { isThreadWorking } from "./Sidebar.logic";
import { cn, isMacPlatform } from "../lib/utils";
import { useWindowControlsInset } from "../hooks/useWindowControlsInset";
import { WorkspaceProjectFavicon } from "./ProjectFavicon";
import {
  projectIconIsVisible,
  useWorkspaceAppearanceStore,
} from "../stores/workspaceAppearanceStore";
import { writeSurfaceDrag } from "~/lib/threadSurfaceAttachment";
import { BrowserToolActivity } from "./browser/BrowserHandoffControls";
import { useT } from "../i18n/I18nProvider";
import { CommandPaletteFileSearchContext } from "../commandPaletteContext";

const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);

function resolveToolIcon(kind: ProjectToolKind) {
  switch (kind) {
    case "code":
      return <CodeGlyphIcon className="size-[18px]" />;
    case "agents":
      return <AssistantBubbleIcon className="size-4" />;
    case "server":
      return <DockUfoIcon className="size-[18px]" />;
    case "git":
      return <GitCompanionIcon className="size-4" />;
    case "browser":
      return <BrowserPlanetIcon className="size-4" />;
    case "custom_embed":
      return <WorkspaceBrowserIcon className="size-4" />;
    case "testing":
      return <FlaskConicalIcon className="size-4" />;
    case "custom_process":
      return <WorkspaceTerminalIcon className="size-4" />;
    case "extension":
      return <TabsExtensionIcon className="size-4" />;
  }
}

function StudyToolBottomFillets() {
  return (
    <>
      <svg className="study-tab-fillet -left-2.5" viewBox="0 0 12 10" aria-hidden="true">
        <path d="M 0 10 A 10 10 0 0 0 10 0 L 12 0 L 12 10 Z" fill="currentColor" />
      </svg>
      <svg className="study-tab-fillet -right-2.5" viewBox="0 0 12 10" aria-hidden="true">
        <path d="M 0 0 L 2 0 A 10 10 0 0 0 12 10 L 0 10 Z" fill="currentColor" />
      </svg>
    </>
  );
}

export interface InterfaceStudyTopBarProps {
  projects: ReadonlyArray<Project>;
  openProjects: ReadonlyArray<Project>;
  activeProject: Project | null;
  pendingTabIds: ReadonlyArray<string>;
  activePendingTabId: string | null;
  activeToolId: string;
  availableTools: ReadonlyArray<{
    id: string;
    kind: ProjectToolKind;
    label: string;
    icon?: React.ReactNode;
    temporary?: boolean;
    closable?: boolean;
    browserActivity?: string | undefined;
  }>;
  onCloseTool?: (id: string) => void;
  onKeepTool?: (id: string) => void;
  attachmentFor?: ((id: string) => File | null) | undefined;
  threads?: ReadonlyArray<Thread>;
  onActivateProject: (projectId: ProjectId) => void;
  onCloseProject: (projectId: ProjectId) => void;
  onNewTab: () => void;
  onActivatePendingTab: (pendingId: string) => void;
  onClosePendingTab: (pendingId: string) => void;
  onSelectTool: (toolId: string) => void;
  onOpenSettings: () => void;
  issuesControl?: React.ReactNode;
}

export const InterfaceStudyTopBar = memo(function InterfaceStudyTopBar(
  props: InterfaceStudyTopBarProps,
) {
  const t = useT();
  const [isDeckOpen, setIsDeckOpen] = useState(false);
  const deckRef = useRef<HTMLDivElement>(null);
  const projBtnRef = useRef<HTMLButtonElement>(null);
  const openFileSearch = useContext(CommandPaletteFileSearchContext);
  const navRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const titlebar = useWindowControlsInset(16, 52);

  // Git status of the active project
  const gitStatusQuery = useQuery({
    ...gitStatusQueryOptions(props.activeProject?.cwd ?? null, props.activeProject?.environmentId),
    enabled: Boolean(props.activeProject?.cwd),
  });

  const branch = gitStatusQuery.data?.branch ?? "main";
  const changeCount =
    (gitStatusQuery.data?.workingTree?.files?.length ?? 0) +
    (gitStatusQuery.data?.untracked?.files?.length ?? 0) +
    (gitStatusQuery.data?.staged?.files?.length ?? 0);

  const activeSubtext = props.activePendingTabId
    ? t("Draft workspace")
    : `${branch} · ${
        changeCount > 0
          ? changeCount === 1
            ? t("{count} change", { count: changeCount })
            : t("{count} changes", { count: changeCount })
          : t("clean")
      }`;

  // Running threads in active project
  const activeProjectThreads = useMemo(() => {
    if (!props.activeProject) return [];
    return threadsForProject(
      props.threads,
      props.activeProject.environmentId,
      props.activeProject.id,
    );
  }, [props.threads, props.activeProject]);

  const hasActiveAgents = activeProjectThreads.some(isThreadWorking);

  const showProjectTabIcons = useWorkspaceAppearanceStore((s) => s.showProjectTabIcons);
  const projectTabIconOverrides = useWorkspaceAppearanceStore((s) => s.projectTabIconOverrides);

  const openProjectAvatars = useMemo(() => {
    const appearance = { showProjectTabIcons, projectTabIconOverrides };
    return props.openProjects
      .filter((project) => projectIconIsVisible(appearance, project.id))
      .slice(0, 3);
  }, [projectTabIconOverrides, props.openProjects, showProjectTabIcons]);

  const activeToolIndex = useMemo(() => {
    const idx = props.availableTools.findIndex((t) => t.id === props.activeToolId);
    return idx >= 0 ? idx : 0;
  }, [props.availableTools, props.activeToolId]);

  // Close project deck on outside click or Escape
  useEffect(() => {
    if (!isDeckOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        deckRef.current &&
        !deckRef.current.contains(e.target as Node) &&
        projBtnRef.current &&
        !projBtnRef.current.contains(e.target as Node)
      ) {
        setIsDeckOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsDeckOpen(false);
        projBtnRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDeckOpen]);

  // Keyboard navigation for tools (ArrowLeft / ArrowRight, Alt+1..5)
  const handleNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const delta = e.key === "ArrowLeft" ? -1 : 1;
      const nextIndex =
        (activeToolIndex + delta + props.availableTools.length) % props.availableTools.length;
      const nextTool = props.availableTools[nextIndex];
      if (nextTool) {
        props.onSelectTool(nextTool.id);
        tabRefs.current[nextIndex]?.focus();
      }
    }
  };

  useLayoutEffect(() => {
    const nav = navRef.current;
    const tab = tabRefs.current[activeToolIndex]?.parentElement;
    if (!nav || !tab) return;

    const revealSelectedTab = () => {
      const tabBounds = tab.getBoundingClientRect();
      const viewport = nav.getBoundingClientRect();
      const gutter = Number.parseFloat(getComputedStyle(nav).scrollPaddingLeft);
      const left = tabBounds.left - viewport.left - gutter;
      const right = tabBounds.right - viewport.right + gutter;
      if (left < 0 || tabBounds.width + 2 * gutter > viewport.width) nav.scrollLeft += left;
      else if (right > 0) nav.scrollLeft += right;
    };

    revealSelectedTab();
    const observer = new ResizeObserver(revealSelectedTab);
    observer.observe(nav);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [activeToolIndex, props.availableTools]);

  // Convert vertical mouse wheel into horizontal scroll for tool navigation.
  const handleNavWheel = useCallback((e: React.WheelEvent<HTMLElement>) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    navRef.current?.scrollBy({ left: e.deltaY, behavior: "auto" });
  }, []);

  const activeProjectTitle = props.activePendingTabId
    ? t("New Tab")
    : (props.activeProject?.name ?? t("No Project"));

  // Build list of all open project items for the deck
  const deckItems = useMemo(() => {
    const items: Array<{
      id: string;
      kind: "project" | "pending";
      name: string;
      project?: Project;
      subtext: string;
      isWorking: boolean;
      projectId?: ProjectId;
      pendingId?: string;
    }> = [];

    for (const project of props.openProjects) {
      const pThreads = threadsForProject(props.threads, project.environmentId, project.id);
      const isWorking = pThreads.some(isThreadWorking);
      const isCurrent = project.id === props.activeProject?.id && !props.activePendingTabId;
      items.push({
        id: project.id,
        kind: "project",
        name: project.name,
        project,
        subtext: isCurrent ? activeSubtext : project.cwd,
        isWorking,
        projectId: project.id,
      });
    }

    for (const pendingId of props.pendingTabIds) {
      items.push({
        id: pendingId,
        kind: "pending",
        name: t("New Tab"),
        subtext: t("Draft workspace"),
        isWorking: false,
        pendingId,
      });
    }

    return items;
  }, [
    props.openProjects,
    props.pendingTabIds,
    props.threads,
    props.activeProject,
    props.activePendingTabId,
    activeSubtext,
    t,
  ]);

  return (
    <header
      data-slot="workspace-study-topbar"
      className="study-topbar-header drag-region select-none"
      style={titlebar.style}
    >
      {/* ── Left: Brand & Project Switcher ── */}
      <div className="study-titlebar-project flex min-w-0 items-center gap-3 self-center">
        {/* Brand logo */}
        <div className="study-titlebar-brand no-drag flex shrink-0 items-baseline gap-1.5 select-none font-display text-[16px] font-extrabold tracking-tight text-foreground/90">
          <TabsBrandMark className="size-6 self-center" />
          <span>Tabs</span>
          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/80 px-1.5 py-0.5 rounded bg-foreground/5 border border-foreground/10">
            IDE
          </span>
        </div>

        {/* Overlapping project avatars (only when project icons are enabled) */}
        {openProjectAvatars.length > 0 && (
          <div className="study-titlebar-avatars no-drag flex items-center -space-x-1.5 select-none pl-0.5">
            {openProjectAvatars.map((proj) => {
              const isCurrent = proj.id === props.activeProject?.id && !props.activePendingTabId;
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => props.onActivateProject(proj.id)}
                  title={t("Switch to {name}", { name: proj.name })}
                  className={cn(
                    "relative flex size-6 shrink-0 items-center justify-center rounded-full ring-2 ring-background overflow-hidden transition-transform duration-150 hover:scale-110 hover:z-20",
                    isCurrent && "z-10 ring-foreground/20",
                  )}
                >
                  <WorkspaceProjectFavicon project={proj} className="size-3.5" />
                </button>
              );
            })}
          </div>
        )}

        {/* Project Switcher button */}
        <div className="relative no-drag min-w-0">
          <button
            ref={projBtnRef}
            type="button"
            data-tour-new-tab
            aria-expanded={isDeckOpen}
            aria-haspopup="menu"
            aria-label={t("Current project: {title}. Click to switch project.", {
              title: activeProjectTitle,
            })}
            onClick={() => setIsDeckOpen((prev) => !prev)}
            className="study-project-button group max-w-full"
          >
            {/* Title & branch/change status */}
            <div className="flex flex-col text-left leading-tight min-w-0">
              <span className="font-sans font-semibold text-[12px] tracking-normal text-foreground truncate max-w-[140px] sm:max-w-[180px]">
                {activeProjectTitle}
              </span>
              <span className="text-[10px] font-normal text-muted-foreground truncate max-w-[140px] sm:max-w-[180px]">
                {activeSubtext}
              </span>
            </div>

            <ChevronDownIcon
              className={cn(
                "size-3.5 text-muted-foreground/80 shrink-0 transition-transform duration-200 ml-1",
                isDeckOpen && "rotate-180",
              )}
            />
          </button>

          {/* Project Deck dropdown */}
          {isDeckOpen && (
            <div
              ref={deckRef}
              data-slot="study-project-deck"
              role="menu"
              aria-label={t("Open projects")}
              className="study-project-deck"
            >
              <div className="px-3 py-1 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                {t("Open projects")}
              </div>

              <div className="max-h-72 overflow-y-auto space-y-0.5 py-1 [scrollbar-width:thin]">
                {deckItems.map((item) => {
                  const isSelected =
                    item.kind === "pending"
                      ? item.pendingId === props.activePendingTabId
                      : item.projectId === props.activeProject?.id && !props.activePendingTabId;

                  return (
                    <div
                      key={item.id}
                      role="menuitem"
                      tabIndex={0}
                      onClick={() => {
                        if (item.kind === "pending" && item.pendingId) {
                          props.onActivatePendingTab(item.pendingId);
                        } else if (item.projectId) {
                          props.onActivateProject(item.projectId);
                        }
                        setIsDeckOpen(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          if (item.kind === "pending" && item.pendingId) {
                            props.onActivatePendingTab(item.pendingId);
                          } else if (item.projectId) {
                            props.onActivateProject(item.projectId);
                          }
                          setIsDeckOpen(false);
                        }
                      }}
                      className={cn(
                        "study-project-item group flex items-center gap-3 rounded-lg px-3 py-2.5 cursor-pointer transition-colors select-none",
                        isSelected
                          ? "bg-foreground/5 text-foreground font-semibold"
                          : "hover:bg-foreground/5 text-foreground/80 hover:text-foreground",
                      )}
                    >
                      {item.project ? (
                        <WorkspaceProjectFavicon
                          project={item.project}
                          className="size-4.5"
                          frameClassName="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/5 border border-foreground/10 text-foreground/80 overflow-hidden select-none"
                        />
                      ) : showProjectTabIcons ? (
                        <span
                          aria-hidden="true"
                          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/5 border border-foreground/10 text-foreground/80 overflow-hidden select-none"
                        >
                          <PlusIcon className="size-4 text-muted-foreground" />
                        </span>
                      ) : null}

                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-semibold leading-tight truncate">
                          {item.name}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground mt-0.5">
                          {item.isWorking && (
                            <span className="study-agent-activity size-1.5 animate-pulse rounded-full bg-emerald-500" />
                          )}
                          <span className="truncate">{item.subtext}</span>
                        </div>
                      </div>

                      {deckItems.length > 1 && (
                        <button
                          type="button"
                          aria-label={t("Close {name}", { name: item.name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (item.kind === "pending" && item.pendingId) {
                              props.onClosePendingTab(item.pendingId);
                            } else if (item.projectId) {
                              props.onCloseProject(item.projectId);
                            }
                          }}
                          className="size-6 rounded-full flex items-center justify-center text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-foreground/10 hover:text-foreground transition"
                        >
                          <XIcon className="size-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="pt-1.5 mt-1 border-t border-border/50">
                <button
                  type="button"
                  onClick={() => {
                    props.onNewTab();
                    setIsDeckOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-foreground hover:bg-foreground/5 transition-colors"
                >
                  <PlusIcon className="size-3.5" />
                  <span>{t("New project")}</span>
                  <kbd className="ml-auto text-[10px] font-mono text-muted-foreground bg-foreground/5 px-1.5 py-0.5 rounded">
                    {isMac ? "⌘N" : "Alt+N"}
                  </kbd>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Center: workspace tools */}
      {props.availableTools.length > 1 ? (
        <div className="study-tools-nav min-w-0 flex-1">
          <nav
            ref={navRef}
            role="tablist"
            aria-label={t("Project tools")}
            onKeyDown={handleNavKeyDown}
            onWheel={handleNavWheel}
            data-slot="study-tool-track"
            className="study-tool-track no-drag"
          >
            {props.availableTools.map((tool, index) => {
              const active = tool.id === props.activeToolId;
              const isAgents = tool.kind === "agents";
              const isGit = tool.kind === "git";

              return (
                <div
                  key={tool.id}
                  className="study-tool-tab-frame"
                  data-slot="workspace-tool-tab"
                  data-active={active || undefined}
                >
                  <button
                    ref={(el) => {
                      tabRefs.current[index] = el;
                    }}
                    type="button"
                    role="tab"
                    data-tool-kind={tool.kind}
                    data-workspace-tool-id={tool.id}
                    draggable={!isAgents && Boolean(props.attachmentFor)}
                    onDragStart={
                      props.attachmentFor && !isAgents
                        ? (event) => writeSurfaceDrag(event, props.attachmentFor?.(tool.id) ?? null)
                        : undefined
                    }
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    onClick={() => props.onSelectTool(tool.id)}
                    className={cn("study-tool-tab", active && "active")}
                  >
                    <span className="study-tool-tab-icon inline-flex shrink-0 items-center">
                      {isAgents ? (
                        <AssistantBubbleIcon className="size-4" />
                      ) : (
                        (tool.icon ?? resolveToolIcon(tool.kind))
                      )}
                    </span>
                    <span className="max-w-48 truncate" title={t(tool.label)}>
                      {t(tool.label)}
                    </span>
                    {tool.browserActivity && <BrowserToolActivity label={tool.browserActivity} />}

                    {/* Agent live ping pulse */}
                    {isAgents && hasActiveAgents && (
                      <span
                        className="study-agent-activity ml-0.5 size-1.5 animate-pulse rounded-full bg-emerald-500"
                        title={t("Agents working")}
                        aria-label={t("Agents working")}
                      />
                    )}

                    {isGit && changeCount > 0 && (
                      <span
                        data-slot="study-git-change-count"
                        className="ml-0.5 rounded-full bg-current/10 px-1.5 text-[10px] leading-4 font-medium tabular-nums"
                      >
                        {changeCount}
                      </span>
                    )}
                  </button>
                  <WorkspaceToolActions
                    tool={tool}
                    onClose={props.onCloseTool}
                    onKeep={props.onKeepTool}
                  />
                  {active && <StudyToolBottomFillets />}
                </div>
              );
            })}
          </nav>
        </div>
      ) : (
        <div className="study-titlebar-spacer flex-1" aria-hidden="true" />
      )}

      {/* ── Right: Quick Actions & Settings ── */}
      <div className="study-titlebar-actions no-drag ms-auto flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5 self-center">
        {/* Portal target for browser back/forward/refresh */}
        <div
          id="project-toolbar-extra-controls"
          className="flex min-w-0 max-w-full items-center empty:hidden"
        />
        {props.issuesControl}
        <CustomerProfileSwitcher />

        {/* Quick Search */}
        <button
          type="button"
          aria-label={t("Search files")}
          title={t("Search files")}
          onClick={openFileSearch}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <SearchIcon className="size-4" />
        </button>

        <TeammateDock environmentId={props.activeProject?.environmentId} />
        {/* Settings gear */}
        <button
          type="button"
          aria-label={t("Settings")}
          data-slot="workspace-settings-trigger"
          title={t("Settings (⌘,)")}
          onClick={props.onOpenSettings}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          <SettingsIcon className="size-4" />
        </button>
      </div>
    </header>
  );
});
