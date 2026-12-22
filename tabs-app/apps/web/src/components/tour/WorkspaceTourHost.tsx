import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { CommandPaletteOpenContext } from "../../commandPaletteContext";
import { useWindowControlsInset } from "../../hooks/useWindowControlsInset";
import { useSettingsLayerStore } from "../../lib/settingsLayerStore";
import { useGuidedTourStore, type TourProjectTool } from "../../stores/guidedTourStore";
import type { WorkspaceTourTool } from "../workspaceTourTools";
import ChecklistTour from "./ChecklistTour";
import type { TourApi, TourTask } from "./tourApi";
import { TOUR_TASKS, type TourTaskId } from "./tourCatalog";
import "./tour.css";

type SettingsStop = "themes" | "workspace" | "quick-actions" | "providers";

export interface WorkspaceTourHostProps {
  readonly tools: ReadonlyArray<WorkspaceTourTool>;
  readonly activeToolId?: string | undefined;
  readonly hasProject: boolean;
  readonly settingsSection: string | null;
  readonly settingsTool: TourProjectTool | null;
  readonly onSelectTool: (id: string) => void;
  readonly onChooseProject: () => void;
  readonly onOpenSettings: (section: SettingsStop, tool?: TourProjectTool) => void;
  readonly onReturnToProject: () => void;
  readonly canLeaveSettings: () => boolean;
}

/** Done tasks in completion order, then the rest in catalog order. */
export function orderTourTasks<T extends { readonly id: string; readonly done: boolean }>(
  tasks: ReadonlyArray<T>,
  completedTasks: ReadonlyArray<string>,
): T[] {
  const doneRank = (task: T) => completedTasks.indexOf(task.id);
  return [
    ...tasks.filter((task) => task.done).toSorted((a, b) => doneRank(a) - doneRank(b)),
    ...tasks.filter((task) => !task.done),
  ];
}

export const tourToolSelector = (id: string) =>
  `button[data-workspace-tool-id=${JSON.stringify(id)}]`;

function TourLayer({ api }: { readonly api: TourApi }) {
  const caption = useWindowControlsInset(0);
  const layer = useRef<HTMLDivElement>(null);
  // When zoom or a growing prompt leaves too little room for even a couple
  // of rows, temporarily show the pill. Keep the user's saved choice intact.
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const node = layer.current;
    if (!node || api.activeKind !== "agents") {
      setCompact(false);
      setExpanded(false);
      return;
    }
    const update = () => {
      const short = node.clientHeight < 224;
      setCompact(short);
      if (!short) setExpanded(false);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [api.activeKind]);
  const compactApi: TourApi = {
    ...api,
    minimized: api.minimized || !expanded,
    setMinimized: (value) => {
      setExpanded(!value);
      api.setMinimized(value);
    },
  };
  return (
    <div
      ref={layer}
      data-slot="workspace-tour"
      className="tour-root"
      data-tool={api.activeKind}
      style={{ "--tour-caption": `${caption.style.minHeight ?? 0}px` } as CSSProperties}
    >
      <ChecklistTour api={compact ? compactApi : api} />
    </div>
  );
}

/**
 * The Workspace Tour: a getting-started checklist that ticks itself off as the person
 * actually opens a project and tries each tool. This host owns progress tracking and the
 * actions that open tools; ChecklistTour owns how it looks.
 */
export function WorkspaceTourHost({
  tools,
  activeToolId,
  hasProject,
  settingsSection: routeSection,
  onSelectTool,
  onChooseProject,
  onOpenSettings,
  canLeaveSettings,
}: WorkspaceTourHostProps) {
  const isStarted = useGuidedTourStore((state) => state.isStarted);
  const isDismissed = useGuidedTourStore((state) => state.isDismissed);
  const minimized = useGuidedTourStore((state) => state.isCollapsed);
  const completedTasks = useGuidedTourStore((state) => state.completedTasks);
  const commandPaletteOpen = useContext(CommandPaletteOpenContext);
  const layerSection = useSettingsLayerStore((state) =>
    state.open ? (state.section ?? "") : null,
  );
  const settingsSection = routeSection ?? layerSection;
  const isSettings = settingsSection !== null;
  const activeTool: WorkspaceTourTool | undefined = tools.find((tool) => tool.id === activeToolId);
  const activeKind = hasProject && !isSettings ? (activeTool?.kind ?? null) : null;

  const markDone = useCallback((id: TourTaskId) => {
    useGuidedTourStore.getState().markTasks([id]);
  }, []);

  // Progress comes from what the person really does, whichever design is showing.
  useEffect(() => {
    const done: TourTaskId[] = [];
    if (hasProject) done.push("project");
    const task = TOUR_TASKS.find((entry) => entry.toolKind && entry.toolKind === activeKind);
    if (task) done.push(task.id);
    if (settingsSection === "themes") done.push("look");
    if (done.length > 0) useGuidedTourStore.getState().markTasks(done);
  }, [activeKind, hasProject, settingsSection]);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-tour-new-tab]")) {
        useGuidedTourStore.getState().markTasks(["tabs"]);
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const tasks = useMemo<TourTask[]>(
    () =>
      TOUR_TASKS.flatMap((task) => {
        const tool = task.toolKind ? tools.find((entry) => entry.kind === task.toolKind) : null;
        if (task.toolKind && !tool) return [];
        let selector: string | null = null;
        if (task.id === "project") selector = hasProject ? null : "[data-tour-project-actions]";
        else if (task.id === "look")
          selector = isSettings
            ? 'button[data-settings-nav-item="themes"]'
            : '[data-slot="workspace-settings-trigger"]';
        else if (task.id === "tabs") selector = hasProject ? "[data-tour-new-tab]" : null;
        else if (tool && hasProject && !isSettings) selector = tourToolSelector(tool.id);
        return [
          {
            ...task,
            selector,
            done: completedTasks.includes(task.id),
            available: !task.needsProject || hasProject,
          },
        ];
      }),
    [completedTasks, hasProject, isSettings, tools],
  );
  // Finished steps first, in the order they were done, so the list matches what really
  // happened (e.g. a project may open in Code or in Agents). The rest keep the default order.
  const orderedTasks = useMemo(
    () => orderTourTasks(tasks, completedTasks),
    [completedTasks, tasks],
  );

  const run = useCallback(
    (id: TourTaskId) => {
      const task = TOUR_TASKS.find((entry) => entry.id === id);
      if (!task) return;
      if (id === "project") {
        onChooseProject();
        return;
      }
      if (!canLeaveSettings()) return;
      if (id === "look") {
        onOpenSettings("themes");
        return;
      }
      if (id === "tabs") {
        document.querySelector<HTMLButtonElement>("[data-tour-new-tab]")?.click();
        return;
      }
      const tool = tools.find((entry) => entry.kind === task.toolKind);
      if (tool) onSelectTool(tool.id);
    },
    [canLeaveSettings, onChooseProject, onOpenSettings, onSelectTool, tools],
  );

  const api = useMemo<TourApi>(
    () => ({
      tasks: orderedTasks,
      hasProject,
      activeKind,
      isSettings,
      run,
      markDone,
      finish: () => useGuidedTourStore.getState().dismissTour(),
      minimized,
      setMinimized: (value) => useGuidedTourStore.getState().setCollapsed(value),
    }),
    [activeKind, hasProject, isSettings, markDone, minimized, orderedTasks, run],
  );

  // Keep tracking completed tasks while leaving Settings controls unobstructed.
  if (!isStarted || isDismissed || commandPaletteOpen || isSettings) return null;
  const content = <TourLayer api={api} />;
  return typeof document === "undefined" ? content : createPortal(content, document.body);
}
