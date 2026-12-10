import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import gsap from "gsap";
import type { ReactNode } from "react";
import type { ProjectWorkspaceSettings } from "@tabs/contracts/settings";
import { DockAgentCommands, type DockCommandProject } from "../chat/AgentCommands";
import type { ScriptSuggestion } from "./scriptSuggestions";
import type { DockTelemetryApi } from "./useDockResources";
import { useDockModel } from "./useDockModel";
import { formatDockLinesForAgent } from "./dockProblems";
import { DockCommandLauncher, DockFrame } from "./DockShared";
import {
  DockPresetSidebar,
  DockPresetSuggestions,
  sidebarItemsFromModel,
} from "./DockPresetSidebar";
import { useDockTerminalSelection } from "./dockTerminalSelection";
import { useDockPaneLayouts } from "./dockLayoutStore";
import {
  applyPreset,
  closePane,
  computeLayout,
  createPane,
  dropTerminal,
  evenSplit,
  findPane,
  paneHolding,
  panesOf,
  pruneTerminals,
  resizeDivider,
  setPaneTerminal,
  showTerminal,
  splitPane,
  visibleTerminals,
  type DividerRect,
  type DropZone,
  type LayoutNode,
  type Rect,
  type PaneRect,
  type SplitEdge,
} from "./dockLayout";
import { useConfirm } from "../../hooks/useConfirm";
import { ClipsArrangeMenu } from "./ClipsArrange";
import { ClipsPane, type ItemView } from "./ClipsPane";
import { ClipsTabs } from "./ClipsTabs";
import { ClipsTray } from "./ClipsTray";
import { MAX_CLIPS, readStore, rowsFromLines, writeStore, type Clip, type Row } from "./clipsData";
import { useClipsMotion } from "./clipsMotion";
import "./dock-clips.css";

export type DockPreset = NonNullable<ProjectWorkspaceSettings["serverPresets"]>[number];
export interface DockWorkspaceProps {
  project?: DockCommandProject | undefined;
  scope: string;
  projectName: string;
  cwd: string;
  presets: readonly DockPreset[];
  terminalIds: readonly string[];
  runningIds: readonly string[];
  activeTerminalId: string | null;
  threadId: string | null;
  api: DockTelemetryApi | null;
  renderTerminal: (id: string, focusRequestId?: number) => ReactNode;
  onRun: (id: string) => void;
  onRestart: (id: string) => void;
  onStop: (id: string) => void;
  onActivate: (id: string) => void;
  onNewTerminal: () => void;
  onCloseAll: () => void;
  onAdd: () => void;
  onManage: (id?: string) => void;
  onDelete?: (id: string) => void;
  onSave: (preset: DockPreset) => void;
  onPreview: (preset: DockPreset) => void;
  onInspectPreview: (preset: DockPreset) => void;
  canInspectPreview: boolean;
  onAddToAgent: (text: string) => Promise<void>;
  onAskAgentForPresets?: (() => void) | undefined;
  /** Run a command once in a fresh Dock terminal. */
  onRunCommand: (command: string) => void;
  /** Append a new preset. */
  onCreatePreset: (preset: DockPreset) => void;
  /** The project's own scripts, for the empty Dock. */
  loadSuggestions?: (() => Promise<ScriptSuggestion[]>) | undefined;
}

/** Dock: tabs and free-form split panes with a presets sidebar, a line reader and a clip tray. */
export function DockWorkspace(props: DockWorkspaceProps) {
  return <ClipsDesign key={props.scope} {...props} />;
}

const FALLBACK_PANE_ID = "main";

/** What to draw: the stored tree with vanished terminals pruned and the first pane filled. */
function resolveLayout(
  stored: { tree: LayoutNode; focus: string | null } | undefined,
  ids: readonly string[],
  selectedId: string | null,
) {
  let tree = stored?.tree ?? createPane(null, () => FALLBACK_PANE_ID);
  tree = pruneTerminals(tree, ids, () => `${FALLBACK_PANE_ID}-${ids.length}`);
  if (ids.length) {
    if (visibleTerminals(tree).length === 0) {
      const first = panesOf(tree)[0]!;
      tree = setPaneTerminal(
        tree,
        first.id,
        selectedId && ids.includes(selectedId) ? selectedId : ids[0]!,
      );
    }
  }
  const focus =
    (findPane(tree, stored?.focus) ? stored?.focus : null) ??
    paneHolding(tree, selectedId)?.id ??
    panesOf(tree)[0]!.id;
  return { tree, focus: focus! };
}

/** Edge targets keep a usable size, even when the pane is very wide or narrow. */
function dropZoneAt(width: number, height: number, x: number, y: number, previous?: DropZone) {
  const edgeSize = (size: number) => Math.min(size * 0.32, Math.max(24, size * 0.24), 88);
  const horizontal = edgeSize(width);
  const vertical = edgeSize(height);
  const band = (edge: SplitEdge, size: number) => size + (previous === edge ? 8 : 0);
  const near: [SplitEdge, number][] = [
    ["left", x / band("left", horizontal)],
    ["right", (width - x) / band("right", horizontal)],
    ["top", y / band("top", vertical)],
    ["bottom", (height - y) / band("bottom", vertical)],
  ];
  const [zone, distance] = near.reduce((best, entry) => (entry[1] < best[1] ? entry : best));
  return distance < 1 ? zone : "center";
}

const ZONE_LABEL: Record<DropZone, string> = {
  left: "Split to the left",
  right: "Split to the right",
  top: "Split above",
  bottom: "Split below",
  center: "Show here",
};

interface DragPreview {
  paneId: string;
  zone: DropZone;
  swap: boolean;
  rect: Rect;
}

function dropPreviewRect({ rect, zone }: DragPreview): Rect {
  switch (zone) {
    case "left":
      return { ...rect, w: rect.w / 2 };
    case "right":
      return { ...rect, x: rect.x + rect.w / 2, w: rect.w / 2 };
    case "top":
      return { ...rect, h: rect.h / 2 };
    case "bottom":
      return { ...rect, y: rect.y + rect.h / 2, h: rect.h / 2 };
    case "center":
      return rect;
  }
}

function ClipsDesign(props: DockWorkspaceProps) {
  const { confirm, confirmDialog } = useConfirm();
  const model = useDockModel(props, confirm);
  const motion = useClipsMotion();
  const scope = props.scope;

  /* ----------------------------------------------------------- clips */
  const [clips, setClips] = useState<Clip[]>(() => readStore().scopes[scope]?.clips ?? []);
  const [note, setNote] = useState(() => readStore().scopes[scope]?.note ?? "");
  // Kept in step synchronously, so two clips added in one tick still see each other.
  const clipsRef = useRef(clips);
  useEffect(() => {
    clipsRef.current = clips;
    writeStore((store) => {
      store.scopes[scope] = { clips, note };
    });
  }, [clips, note, scope]);
  const [hintSeen, setHintSeen] = useState(() => readStore().seen);
  const markHintSeen = useCallback(() => {
    setHintSeen((seen) => {
      if (!seen) writeStore((store) => void (store.seen = true));
      return true;
    });
  }, []);
  const [trayOpen, setTrayOpen] = useState(
    () => (readStore().scopes[scope]?.clips.length ?? 0) > 0,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // A narrow Dock keeps the tray folded away until you add something to it.
    if ((bodyRef.current?.offsetWidth ?? 9999) < 1000 && clips.length === 0) setTrayOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* the presets sidebar: open or an icon rail, remembered per project; a narrow Dock starts as a rail */
  const sidebarId = useId();
  const [narrow, setNarrow] = useState(false);
  const [wideOpen, setWideOpen] = useState(false);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setNarrow(el.offsetWidth < 1100);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const sidebarCollapsed = !(model.view.services ?? true) || (narrow && !wideOpen);
  const setSidebarCollapsed = (collapsed: boolean) => {
    if (narrow) setWideOpen(!collapsed);
    model.updateView({ services: !collapsed });
  };
  const [trayNotice, setTrayNotice] = useState<string | null>(null);

  const addClip = useCallback(
    (clipItemId: string, picked: readonly Row[]) => {
      if (!picked.length) return;
      const start = picked[0]!.n;
      const end = picked[picked.length - 1]!.n;
      const found = model.get(clipItemId);
      const current = clipsRef.current;
      setTrayOpen(true);
      if (
        current.some(
          (clip) => clip.itemId === clipItemId && clip.start === start && clip.end === end,
        )
      ) {
        setTrayNotice("That clip is already in the tray.");
        return;
      }
      if (current.length >= MAX_CLIPS) {
        setTrayNotice(`The tray holds ${MAX_CLIPS} clips. Remove one to add another.`);
        return;
      }
      setTrayNotice(null);
      const next = [
        ...current,
        {
          id: crypto.randomUUID(),
          itemId: clipItemId,
          label: found?.label ?? "Terminal",
          command: found?.command ?? "",
          start,
          end,
          lines: picked.map((row) => row.text),
        },
      ];
      clipsRef.current = next;
      setClips(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model.get],
  );

  // A selection made in a live terminal becomes a clip.
  useDockTerminalSelection((selection) => {
    addClip(selection.terminalId, rowsFromLines(selection.text.split("\n"), selection.lineStart));
  });

  const clipText = (clip: Clip) => {
    if (model.get(clip.itemId)) return model.formatLines(clip.itemId, clip.lines);
    return formatDockLinesForAgent(
      { label: clip.label, command: clip.command || undefined },
      clip.lines,
    );
  };
  const allText = () => [note.trim(), ...clips.map(clipText)].filter(Boolean).join("\n\n");
  const sendAll = async () => {
    if (!clips.length) return;
    await model.sendText(allText(), {
      what: clips.length === 1 ? "Clip" : `${clips.length} clips`,
    });
    setTrayNotice("Added to the chat draft. Clips stay here until you clear the tray.");
  };
  const copyAll = () => {
    if (!clips.length) return;
    void model.sendText(allText(), {
      copy: true,
      what: clips.length === 1 ? "Clip" : `${clips.length} clips`,
    });
  };
  const clearTray = () => {
    setClips([]);
    setNote("");
    setTrayNotice(null);
  };

  const clipEls = useRef(new Map<string, HTMLElement>());
  const prevTops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    clipEls.current.forEach((el, id) => {
      const top = el.getBoundingClientRect().top;
      next.set(id, top);
      const before = prevTops.current.get(id);
      if (before !== undefined && Math.abs(before - top) > 1 && motion.active) {
        gsap.fromTo(
          el,
          { y: before - top },
          {
            y: 0,
            duration: motion.seconds(0.18),
            ease: motion.profile.ease,
            clearProps: "transform",
            overwrite: true,
          },
        );
      }
    });
    prevTops.current = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips]);
  const registerClip = useCallback((id: string, el: HTMLElement | null) => {
    if (el) clipEls.current.set(id, el);
    else clipEls.current.delete(id);
  }, []);
  const removeClip = (id: string) =>
    motion.exit(clipEls.current.get(id) ?? null, () =>
      setClips((list) => list.filter((clip) => clip.id !== id)),
    );
  const moveClip = (id: string, delta: number) =>
    setClips((list) => {
      const index = list.findIndex((clip) => clip.id === id);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });

  /* --------------------------------------------------------- layout */
  const ids = model.tabItems.map((item) => item.id);
  const idsKey = ids.join("|");
  const stored = useDockPaneLayouts((state) => state.layouts[scope]);
  const resolved = useMemo(
    () => resolveLayout(stored, ids, model.selectedId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stored, idsKey, model.selectedId],
  );
  const [draft, setDraft] = useState<LayoutNode | null>(null);
  const tree = draft ?? resolved.tree;
  const focusId = resolved.focus;
  const geometry = useMemo(() => computeLayout(tree), [tree]);
  const split = geometry.panes.length > 1;
  const visibleIds = useMemo(() => visibleTerminals(tree), [tree]);
  const [terminalFocus, setTerminalFocus] = useState<{ id: string; request: number } | null>(null);

  const commit = useCallback(
    (next: LayoutNode, focus: string) => {
      useDockPaneLayouts.getState().set(scope, { tree: next, focus });
      const terminalId = findPane(next, focus)?.terminalId;
      setTerminalFocus((previous) => (previous?.id === terminalId ? previous : null));
    },
    [scope],
  );
  /** Focus a pane, and make its terminal the selected one. */
  const focusPane = useCallback(
    (paneId: string) => {
      const pane = findPane(resolved.tree, paneId);
      if (!pane || paneId === focusId) return;
      commit(resolved.tree, paneId);
      if (pane.terminalId) model.select(pane.terminalId);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved.tree, focusId, commit, model.select],
  );
  const focusSequence = useRef(0);
  const requestTerminalFocus = useCallback((id: string) => {
    setTerminalFocus({ id, request: ++focusSequence.current });
  }, []);
  const choose = (id: string, focusTerminal = true) => {
    const shown = showTerminal(resolved.tree, focusId, id);
    commit(shown.tree, shown.paneId);
    setMaxId(null);
    model.select(id);
    if (focusTerminal && model.get(id)?.hasTerminal) requestTerminalFocus(id);
  };
  // The host (or Run) selects something that is not on screen: show it in the focused pane.
  const lastSelected = useRef(model.selectedId);
  useEffect(() => {
    const selected = model.selectedId;
    if (selected === lastSelected.current) return;
    lastSelected.current = selected;
    if (!selected || !ids.includes(selected)) return;
    if (findPane(resolved.tree, focusId)?.terminalId === selected) return;
    const shown = showTerminal(resolved.tree, focusId, selected);
    commit(shown.tree, shown.paneId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.selectedId]);
  // Output you can see is output you have seen.
  const seenKey = visibleIds.map((id) => `${id}:${model.get(id)?.activityAt ?? 0}`).join("|");
  useEffect(() => {
    visibleIds.forEach((id) => model.markSeen(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seenKey]);

  const [maxId, setMaxId] = useState<string | null>(null);
  useEffect(() => {
    if (maxId && !findPane(tree, maxId)) setMaxId(null);
  }, [tree, maxId]);
  const toggleMaximise = useCallback((paneId: string) => {
    setMaxId((current) => (current === paneId ? null : paneId));
  }, []);

  const [views, setViews] = useState<Record<string, ItemView>>({});
  const setView = useCallback(
    (id: string, next: ItemView) =>
      setViews((previous) => (previous[id] === next ? previous : { ...previous, [id]: next })),
    [],
  );
  const previousTerminalIds = useRef(props.terminalIds);
  useEffect(() => {
    const id = props.activeTerminalId;
    const previous = previousTerminalIds.current;
    previousTerminalIds.current = props.terminalIds;
    if (!id || previous.includes(id) || !props.terminalIds.includes(id)) return;
    setView(id, "live");
    requestTerminalFocus(id);
  }, [props.activeTerminalId, props.terminalIds, requestTerminalFocus, setView]);

  const splitFocused = useCallback(
    (paneId: string, edge: SplitEdge) => {
      const next = splitPane(resolved.tree, paneId, edge, null);
      const known = new Set(panesOf(resolved.tree).map((pane) => pane.id));
      const fresh = panesOf(next).find((pane) => !known.has(pane.id));
      commit(next, fresh?.id ?? paneId);
    },
    [resolved.tree, commit],
  );
  const openSide = (id: string, edge: SplitEdge) => {
    const focused = findPane(resolved.tree, focusId);
    if (focused?.terminalId === id) {
      splitFocused(focusId, edge);
      return;
    }
    const next = dropTerminal(resolved.tree, focusId, edge, id);
    commit(next.tree, next.paneId);
    model.select(id);
  };
  const paneEls = useRef(new Map<string, HTMLElement>());
  const registerPane = useCallback((paneId: string, el: HTMLElement | null) => {
    if (el) paneEls.current.set(paneId, el);
    else paneEls.current.delete(paneId);
  }, []);
  const closeFocused = useCallback(
    (paneId: string) => {
      const before = panesOf(resolved.tree);
      const index = before.findIndex((pane) => pane.id === paneId);
      const next = closePane(resolved.tree, paneId);
      const after = panesOf(next);
      const neighbour =
        after.find((pane) => pane.id === focusId) ??
        after[Math.min(Math.max(0, index - 1), after.length - 1)]!;
      motion.exit(
        paneEls.current.get(paneId) ?? null,
        () => {
          commit(next, neighbour.id);
          if (neighbour.terminalId) model.select(neighbour.terminalId);
        },
        { y: 4 },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved.tree, focusId, commit, motion.exit, model.select],
  );
  const pick = useCallback(
    (paneId: string, id: string) => {
      commit(setPaneTerminal(resolved.tree, paneId, id), paneId);
      model.select(id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved.tree, commit, model.select],
  );
  const arrange = (presetId: string) => {
    const hidden = ids.filter((id) => !visibleIds.includes(id));
    const next = applyPreset(presetId, [...visibleIds, ...hidden]);
    const selected = model.selectedId;
    const focus = paneHolding(next, selected)?.id ?? panesOf(next)[0]!.id;
    commit(next, focus);
    setMaxId(null);
    const shown = findPane(next, focus)?.terminalId;
    if (shown) model.select(shown);
  };
  const evenOut = () => commit(evenSplit(resolved.tree), focusId);

  /* ----------------------------------------------------- dragging */
  const gridRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const justDragged = useRef(false);
  const endDrag = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState<{ label: string; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const treeRef = useRef<{ tree: LayoutNode; panes: PaneRect[] }>({ tree, panes: geometry.panes });
  treeRef.current = { tree, panes: geometry.panes };
  useEffect(() => () => endDrag.current?.(), []);
  const placeTerminal = useCallback(
    (id: string, paneId: string, zone: DropZone) => {
      const current = treeRef.current.tree;
      const next = dropTerminal(current, paneId, zone, id);
      if (next.tree === current) return;
      commit(next.tree, next.paneId);
      model.select(id);
    },
    [commit, model.select],
  );

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: string) => {
      if (event.button !== 0 || maxId || draft || endDrag.current) return;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let started = false;
      let current: DragPreview | null = null;
      const cleanup = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("blur", finish);
        window.removeEventListener("keydown", key, true);
        endDrag.current = null;
      };
      const locate = (x: number, y: number): DragPreview | null => {
        const grid = gridRef.current;
        if (!grid) return null;
        const box = grid.getBoundingClientRect();
        if (!box.width || !box.height) return null;
        const fx = (x - box.left) / box.width;
        const fy = (y - box.top) / box.height;
        const { panes } = treeRef.current;
        // Use the layout cells, including the divider gutters and each pane's padding.
        const hit = panes.find(
          ({ rect }) =>
            fx >= rect.x && fx <= rect.x + rect.w && fy >= rect.y && fy <= rect.y + rect.h,
        );
        if (!hit || hit.pane.terminalId === id) return null;
        const { pane, rect } = hit;
        const shown = panes.some((entry) => entry.pane.terminalId === id);
        const zone =
          !pane.terminalId || (panes.length === 2 && shown)
            ? "center"
            : dropZoneAt(
                rect.w * box.width,
                rect.h * box.height,
                (fx - rect.x) * box.width,
                (fy - rect.y) * box.height,
                current?.paneId === pane.id ? current.zone : undefined,
              );
        return {
          paneId: pane.id,
          zone,
          swap: zone === "center" && shown && !!pane.terminalId,
          rect,
        };
      };
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        if (!started) {
          if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6) return;
          started = true;
          const label = model.get(id)?.label ?? "Terminal";
          setDragging({ label, x: moveEvent.clientX, y: moveEvent.clientY });
        }
        const ghost = ghostRef.current;
        if (ghost)
          ghost.style.transform = `translate(${moveEvent.clientX + 12}px, ${moveEvent.clientY + 14}px)`;
        const next = locate(moveEvent.clientX, moveEvent.clientY);
        if (
          next?.paneId !== current?.paneId ||
          next?.zone !== current?.zone ||
          next?.swap !== current?.swap ||
          next?.rect !== current?.rect
        ) {
          current = next;
          setPreview(next);
        }
      };
      const finish = () => {
        cleanup();
        setDragging(null);
        setPreview(null);
      };
      const up = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        const drop = started ? locate(upEvent.clientX, upEvent.clientY) : null;
        const wasDragging = started;
        finish();
        if (!wasDragging) return;
        justDragged.current = true;
        setTimeout(() => {
          justDragged.current = false;
        }, 0);
        if (drop) placeTerminal(id, drop.paneId, drop.zone);
      };
      const cancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId === pointerId) finish();
      };
      const key = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        finish();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("blur", finish);
      window.addEventListener("keydown", key, true);
      endDrag.current = cleanup;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [maxId, draft, model.get, placeTerminal],
  );
  const onHeaderDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, id: string) => beginDrag(event, id),
    [beginDrag],
  );

  /* ---------------------------------------------------- dividers */
  const [resizing, setResizing] = useState(false);
  const startDivider = (event: ReactPointerEvent<HTMLElement>, divider: DividerRect) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const grid = gridRef.current;
    if (!grid) return;
    const box = grid.getBoundingClientRect();
    const size =
      divider.dir === "row" ? box.width * divider.splitRect.w : box.height * divider.splitRect.h;
    const origin = divider.dir === "row" ? event.clientX : event.clientY;
    const base = resolved.tree;
    let latest: LayoutNode = base;
    const target = event.currentTarget;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      /* synthetic pointers cannot be captured; window events still arrive through the element */
    }
    setResizing(true);
    const move = (moveEvent: PointerEvent) => {
      const point = divider.dir === "row" ? moveEvent.clientX : moveEvent.clientY;
      latest = resizeDivider(base, divider.splitId, divider.index, (point - origin) / size);
      setDraft(latest);
    };
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      setResizing(false);
      setDraft(null);
      if (latest !== base) commit(latest, focusId);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  const onDividerKey = (event: ReactKeyboardEvent<HTMLElement>, divider: DividerRect) => {
    const forward = divider.dir === "row" ? "ArrowRight" : "ArrowDown";
    const back = divider.dir === "row" ? "ArrowLeft" : "ArrowUp";
    if (event.key === "Enter") {
      event.preventDefault();
      commit(evenSplit(resolved.tree, divider.splitId), focusId);
      return;
    }
    if (event.key !== forward && event.key !== back) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.1 : 0.02;
    commit(
      resizeDivider(
        resolved.tree,
        divider.splitId,
        divider.index,
        event.key === forward ? step : -step,
      ),
      focusId,
    );
  };

  /* --------------------------------------------------- run field */
  const [runOpen, setRunOpen] = useState(false);

  const onRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !maxId) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'input, textarea, select, [contenteditable="true"], .dock-terminal-slot, [data-fixture-terminal], [role="dialog"], [role="alertdialog"], [role="menu"]',
      )
    )
      return;
    event.preventDefault();
    setMaxId(null);
  };

  const clipCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const clip of clips) counts.set(clip.itemId, (counts.get(clip.itemId) ?? 0) + 1);
    return counts;
  }, [clips]);
  const sourceCount = new Set(clips.map((clip) => clip.label)).size;
  const freeItems = model.items.filter((item) => !visibleIds.includes(item.id));
  const sidebarItems = sidebarItemsFromModel(model);
  const focusedTerminalId = findPane(resolved.tree, focusId)?.terminalId ?? null;
  const previewRect = preview ? dropPreviewRect(preview) : null;

  return (
    <>
      <DockFrame model={model}>
        <div
          className="dock-clips-body"
          ref={bodyRef}
          data-tray={trayOpen ? "open" : "closed"}
          data-dragging={dragging ? "true" : undefined}
          onKeyDown={onRootKeyDown}
        >
          <DockPresetSidebar
            id={sidebarId}
            items={sidebarItems}
            selectedId={focusedTerminalId}
            collapsed={sidebarCollapsed}
            onCollapsedChange={setSidebarCollapsed}
            onSelect={choose}
            onRun={model.run}
            onStop={(id) => void model.stop(id)}
            onRestart={model.restart}
            onOpenUrl={(id) => {
              const preset = model.get(id)?.preset;
              const url = model.urlsFor(id)[0];
              if (preset && url) props.onPreview({ ...preset, previewUrl: url });
            }}
            onEdit={model.managePresets}
            onDelete={model.deletePreset}
            onAdd={model.addPreset}
            onAskAgentForPresets={props.onAskAgentForPresets}
            onNewTerminal={model.newTerminal}
            onRunCommand={() => setRunOpen(true)}
            suggestions={
              <DockPresetSuggestions
                loadSuggestions={props.loadSuggestions}
                onSave={(suggestion, run) =>
                  model.saveCommands([{ label: suggestion.name, command: suggestion.command, run }])
                }
              />
            }
            onItemPointerDown={beginDrag}
            justDragged={justDragged}
          />
          <main className="dock-canvas dock-clips-canvas">
            <ClipsTabs
              model={model}
              tree={tree}
              focusedPaneId={focusId}
              onChoose={choose}
              onOpenSide={openSide}
              onSwap={(id, destinationId) => placeTerminal(id, destinationId, "center")}
              onDragStart={beginDrag}
              justDragged={justDragged}
              agentCommands={props.project && <DockAgentCommands project={props.project} />}
              arrange={
                <ClipsArrangeMenu
                  tree={tree}
                  terminalCount={ids.length}
                  onApply={arrange}
                  onEven={evenOut}
                />
              }
              tray={{
                open: trayOpen,
                count: clips.length,
                onToggle: () => setTrayOpen((open) => !open),
              }}
            />
            <DockCommandLauncher model={model} open={runOpen} onOpenChange={setRunOpen} />
            <div
              className="dock-clips-grid"
              ref={gridRef}
              data-split={split || undefined}
              data-resizing={resizing || undefined}
            >
              {geometry.panes.map(({ pane, rect }) => {
                const item = pane.terminalId ? (model.get(pane.terminalId) ?? null) : null;
                const maximised = maxId === pane.id;
                return (
                  <ClipsPane
                    key={pane.terminalId ?? `empty-${pane.id}`}
                    model={model}
                    paneId={pane.id}
                    item={item}
                    rect={maximised ? { x: 0, y: 0, w: 1, h: 1 } : rect}
                    focused={pane.id === focusId}
                    split={split}
                    maximised={maximised}
                    covered={Boolean(maxId) && !maximised}
                    view={pane.terminalId ? views[pane.terminalId] : undefined}
                    focusRequestId={
                      pane.id === focusId && (!maxId || maximised) && terminalFocus?.id === item?.id
                        ? terminalFocus?.request
                        : undefined
                    }
                    clipCount={pane.terminalId ? (clipCounts.get(pane.terminalId) ?? 0) : 0}
                    hintSeen={hintSeen}
                    freeItems={freeItems}
                    motion={motion}
                    onView={setView}
                    onTerminalFocus={requestTerminalFocus}
                    onFocus={focusPane}
                    onClip={addClip}
                    onHintSeen={markHintSeen}
                    onSplit={splitFocused}
                    onClose={closeFocused}
                    onMaximise={toggleMaximise}
                    onPick={pick}
                    onHeaderDrag={onHeaderDrag}
                    registerEl={registerPane}
                  />
                );
              })}
              {!maxId &&
                geometry.dividers.map((divider) => {
                  const start = divider.dir === "row" ? divider.splitRect.x : divider.splitRect.y;
                  const span = divider.dir === "row" ? divider.splitRect.w : divider.splitRect.h;
                  const share = Math.round(((divider.at - start) / span) * 100);
                  return (
                    <div
                      key={`${divider.splitId}-${divider.index}`}
                      className="dock-clips-divider"
                      role="separator"
                      tabIndex={0}
                      aria-label="Resize panes"
                      aria-orientation={divider.dir === "row" ? "vertical" : "horizontal"}
                      aria-valuemin={10}
                      aria-valuemax={90}
                      aria-valuenow={share}
                      data-dir={divider.dir}
                      style={
                        divider.dir === "row"
                          ? {
                              left: `${divider.at * 100}%`,
                              top: `${divider.from * 100}%`,
                              height: `${divider.length * 100}%`,
                            }
                          : {
                              top: `${divider.at * 100}%`,
                              left: `${divider.from * 100}%`,
                              width: `${divider.length * 100}%`,
                            }
                      }
                      onPointerDown={(event) => startDivider(event, divider)}
                      onDoubleClick={() =>
                        commit(evenSplit(resolved.tree, divider.splitId), focusId)
                      }
                      onKeyDown={(event) => onDividerKey(event, divider)}
                    />
                  );
                })}
              {preview && previewRect && (
                <div
                  className="dock-clips-drop"
                  aria-hidden="true"
                  data-zone={preview.zone}
                  style={{
                    left: `${previewRect.x * 100}%`,
                    top: `${previewRect.y * 100}%`,
                    width: `${previewRect.w * 100}%`,
                    height: `${previewRect.h * 100}%`,
                  }}
                >
                  <span>{preview.swap ? "Swap terminals" : ZONE_LABEL[preview.zone]}</span>
                </div>
              )}
            </div>
          </main>

          {trayOpen && (
            <aside className="dock-clips-panel dock-clips-tray" aria-label="Clip tray">
              <ClipsTray
                clips={clips}
                note={note}
                notice={trayNotice}
                busy={model.busy}
                sourceCount={sourceCount}
                onNote={setNote}
                onMove={moveClip}
                onRemove={removeClip}
                onSend={() => void sendAll()}
                onCopy={copyAll}
                onClear={clearTray}
                onCollapse={() => setTrayOpen(false)}
                registerClip={registerClip}
              />
            </aside>
          )}
        </div>
      </DockFrame>
      {dragging &&
        createPortal(
          <div
            className="dock-clips-ghost"
            ref={ghostRef}
            aria-hidden="true"
            style={{ transform: `translate(${dragging.x + 12}px, ${dragging.y + 14}px)` }}
          >
            {dragging.label}
          </div>,
          document.body,
        )}
      {confirmDialog}
    </>
  );
}
