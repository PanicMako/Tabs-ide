import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getTerminalLabel } from "@tabs/shared/terminalLabels";
import { DEFAULT_THREAD_TERMINAL_ID } from "../../types";
import type { DockPreset, DockWorkspaceProps } from "./DockWorkspace";
import type { ScriptSuggestion } from "./scriptSuggestions";
import { useDockOutput, type DockOutput } from "./useDockOutput";
import { useDockResources } from "./useDockResources";
import { useDockPresetBatch } from "./dockPresetBatch";
import type { DockResourceSample } from "./dockResources";
import { DEFAULT_DOCK_VIEW, useDockState } from "./dockState";
import { useDockActivity, type DockActivityEvent } from "./dockActivity";
import { toastManager } from "../ui/toast";
import { findDockUrls } from "./dockUrls";
import {
  extractDockProblems,
  formatDockLinesForAgent,
  formatDockProblemsForAgent,
  type DockProblem,
} from "./dockProblems";

/**
 * - ready: a saved preset that is not running
 * - running: a preset whose process is alive
 * - shell: an interactive terminal with a live shell
 * - done: the last run exited cleanly
 * - error: the last run failed or the stream broke
 * - stopped: a terminal whose process has gone
 */
export type DockItemStatus = "ready" | "running" | "shell" | "done" | "error" | "stopped";

export interface DockItem {
  id: string;
  kind: "preset" | "terminal";
  label: string;
  preset: DockPreset | undefined;
  status: DockItemStatus;
  /** A terminal exists for it, so `renderTerminal(id)` shows something. */
  hasTerminal: boolean;
  /** The commands, joined as they run. Empty for a plain terminal. */
  command: string;
  cwd: string;
  output: DockOutput | undefined;
  sample: DockResourceSample | undefined;
  history: readonly DockResourceSample[];
  /** New output arrived since you last looked at it. */
  unread: boolean;
  /** Last time its output grew, or 0. */
  activityAt: number;
  /** When the current or last run started, if Dock saw it. */
  startedAt: number | null;
  /** When the last run ended, if Dock saw it. */
  endedAt: number | null;
  exitCode: number | null;
}

const RUN_OUTPUT_LINES = 400;
const RUN_OUTPUT_CHARS = 24_000;

export const DOCK_ERROR_LINE = /error|failed|exception|ENOTFOUND/i;

export function isDockErrorLine(line: string) {
  return DOCK_ERROR_LINE.test(line);
}

function isLive(item: DockItem) {
  return item.status === "running" || item.status === "shell";
}

export function filterDockLines(text: string, query: string, errorsOnly: boolean, limit = 1000) {
  const needle = query.toLowerCase();
  return text
    .split("\n")
    .filter(
      (line) =>
        (!needle || line.toLowerCase().includes(needle)) && (!errorsOnly || isDockErrorLine(line)),
    )
    .slice(-limit);
}

/** The last `count` non-blank lines, for previews and peeks. */
export function tailDockLines(text: string | undefined, count: number) {
  if (!text) return [];
  const lines = text.split("\n");
  const result: string[] = [];
  for (let index = lines.length - 1; index >= 0 && result.length < count; index--) {
    const line = lines[index]!.trimEnd();
    if (line.trim()) result.unshift(line);
  }
  return result;
}

/** "npm run dev" → "dev"; "cargo test" → "cargo test". */
export function dockLabelFor(command: string): string {
  const words = command.trim().split(/\s+/);
  if (words.length >= 3 && words[1] === "run") return words.slice(2).join(" ");
  return words.slice(0, 2).join(" ");
}

const GENERATED_TERMINAL_ID = /^terminal-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function dockTerminalDisplayLabel(
  id: string,
  hostLabel: string | undefined,
  number: number | undefined,
) {
  const label = hostLabel?.trim();
  const rawDefaultLabel =
    label === id && (id === DEFAULT_THREAD_TERMINAL_ID || GENERATED_TERMINAL_ID.test(id));
  if (label && !rawDefaultLabel) return label;

  const legacyLabel = getTerminalLabel(id);
  if (legacyLabel !== id) return legacyLabel;
  return number !== undefined ? `Terminal ${number}` : "Terminal";
}

/** Retain the displayed number of each open terminal as others are opened, closed or reordered. */
export function reconcileDockTerminalNumbers(
  ids: readonly string[],
  previous: Readonly<Record<string, number>> | undefined,
  reservedLabels: readonly string[],
) {
  if (ids.length === 0) return undefined;

  const used = new Set<number>();
  for (const label of reservedLabels) {
    const number = /^Terminal (\d+)$/i.exec(label.trim())?.[1];
    if (number !== undefined) used.add(Number(number));
  }

  const numbers = new Map<string, number>();
  for (const id of ids) {
    const existing = previous && Object.hasOwn(previous, id) ? previous[id] : undefined;
    if (
      typeof existing === "number" &&
      Number.isSafeInteger(existing) &&
      existing > 0 &&
      !used.has(existing)
    ) {
      numbers.set(id, existing);
      used.add(existing);
    }
  }

  let next = 1;
  for (const id of ids) {
    if (numbers.has(id)) continue;
    while (used.has(next)) next++;
    numbers.set(id, next);
    used.add(next);
  }

  if (
    previous &&
    Object.keys(previous).length === numbers.size &&
    [...numbers].every(([id, number]) => previous[id] === number)
  ) {
    return previous;
  }
  return Object.fromEntries(numbers);
}

export function formatDockAgo(at: number, now: number) {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function formatDockDuration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  // Seconds only matter for short runs; "58m 00s" is noise.
  if (minutes < 10) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

interface StatusSnapshot {
  status: DockItemStatus;
  label: string;
  exitCode: number | null;
}

/** Turns two status snapshots into activity events. Pure, so it is easy to test. */
export function diffDockStatuses(
  previous: Readonly<Record<string, StatusSnapshot>>,
  next: Readonly<Record<string, StatusSnapshot>>,
  at: number,
): Omit<DockActivityEvent, "id">[] {
  const events: Omit<DockActivityEvent, "id">[] = [];
  const live = (status: DockItemStatus | undefined) => status === "running" || status === "shell";
  for (const [itemId, current] of Object.entries(next)) {
    const before = previous[itemId];
    const base = { itemId, label: current.label, at };
    if (!before) {
      if (current.status === "shell") events.push({ ...base, kind: "opened" });
      if (current.status === "running") events.push({ ...base, kind: "started" });
      continue;
    }
    if (before.status === current.status) continue;
    if (current.status === "running" && before.status !== "running")
      events.push({ ...base, kind: "started" });
    else if (live(before.status) && current.status === "done")
      events.push({ ...base, kind: "finished", exitCode: current.exitCode });
    else if (current.status === "error")
      events.push({ ...base, kind: "failed", exitCode: current.exitCode });
    else if (live(before.status) && (current.status === "ready" || current.status === "stopped"))
      events.push({ ...base, kind: "stopped" });
  }
  for (const [itemId, before] of Object.entries(previous)) {
    if (!next[itemId] && live(before.status))
      events.push({ itemId, label: before.label, at, kind: "stopped" });
  }
  return events;
}

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Everything a Dock design needs: the items, their live output and resources, what happened
 * while you were away, and every action Dock supports. Designs only decide how it looks.
 */
export function useDockModel(
  props: DockWorkspaceProps,
  confirm: (message: string) => Promise<boolean>,
) {
  const { scope, presets, terminalIds, runningIds } = props;
  const view = useDockState((state) => state.views[scope] ?? DEFAULT_DOCK_VIEW);
  const updateView = useCallback(
    (patch: Partial<typeof view>) => useDockState.getState().update(scope, patch),
    [scope],
  );
  const now = useNow(5000);
  // Terminals the user just closed stay hidden until the host catches up.
  const [closed, setClosed] = useState<string[]>([]);
  useEffect(() => setClosed([]), [scope]);
  useEffect(() => {
    setClosed((ids) => ids.filter((id) => terminalIds.includes(id)));
  }, [terminalIds]);

  const output = useDockOutput(props.api, props.threadId, terminalIds);
  const roots = Object.fromEntries(terminalIds.map((id) => [id, output[id]?.pid ?? null]));
  const resources = useDockResources(props.api, props.threadId, roots);

  // Activity: when output grows, and when each item was last looked at.
  const lengths = useRef<Record<string, number>>({});
  const [activityAt, setActivityAt] = useState<Record<string, number>>({});
  const [seenAt, setSeenAt] = useState<Record<string, number>>({});
  useEffect(() => {
    const grown: Record<string, number> = {};
    for (const [id, entry] of Object.entries(output)) {
      const length = entry?.text.length ?? 0;
      const before = lengths.current[id];
      // The first snapshot is history, not new activity.
      if (before !== undefined && length > before) grown[id] = entry!.updated || Date.now();
      lengths.current[id] = length;
    }
    if (Object.keys(grown).length) setActivityAt((previous) => ({ ...previous, ...grown }));
  }, [output]);

  const terminalSet = new Set(terminalIds);
  const runningSet = new Set(runningIds);
  const statusOf = (id: string): DockItemStatus => {
    if (closed.includes(id)) return "ready";
    const entry = output[id];
    if (entry?.error || (entry?.exitCode != null && entry.exitCode !== 0)) return "error";
    if (runningSet.has(id)) return "running";
    if (!terminalSet.has(id)) return "ready";
    const isPreset = presets.some((preset) => preset.id === id);
    // A preset's terminal outlives its command: an idle shell there means the run ended.
    if (entry?.exitCode === 0 || (isPreset && entry?.pid)) return "done";
    if (entry?.pid) return "shell";
    return "stopped";
  };
  const terminalNumbers = useMemo(() => {
    const presetLabels = new Map(presets.map((preset) => [preset.id, preset.label]));
    const reservedLabels = [...presetLabels.values()];
    const numberedIds: string[] = [];
    for (const id of terminalIds) {
      if (presetLabels.has(id)) continue;
      const legacyLabel = getTerminalLabel(id);
      if (legacyLabel === id) numberedIds.push(id);
      else reservedLabels.push(legacyLabel);
    }
    return reconcileDockTerminalNumbers(numberedIds, view.terminalNumbers, reservedLabels);
  }, [presets, terminalIds, view.terminalNumbers]);
  useEffect(() => {
    if (terminalNumbers !== view.terminalNumbers) updateView({ terminalNumbers });
  }, [terminalNumbers, updateView, view.terminalNumbers]);

  const labelOf = (id: string) =>
    presets.find((preset) => preset.id === id)?.label ??
    dockTerminalDisplayLabel(id, output[id]?.label, terminalNumbers?.[id]);

  // What happened, persisted per project so it survives switching away.
  const events = useDockActivity((state) => state.events[scope]);
  const record = useDockActivity((state) => state.record);
  const snapshots = useRef<Record<string, StatusSnapshot> | null>(null);
  const ids = [
    ...presets.map((preset) => preset.id),
    ...terminalIds.filter(
      (id) => !closed.includes(id) && !presets.some((preset) => preset.id === id),
    ),
  ];
  const statusKey = ids.map((id) => `${id}:${statusOf(id)}:${labelOf(id)}`).join("|");
  useEffect(() => {
    const next: Record<string, StatusSnapshot> = {};
    for (const id of ids)
      next[id] = {
        status: statusOf(id),
        label: labelOf(id),
        exitCode: output[id]?.exitCode ?? null,
      };
    // The first render is a baseline, not news.
    if (snapshots.current) {
      const fresh = diffDockStatuses(snapshots.current, next, Date.now()).map((event) => {
        if (event.kind === "started" || event.kind === "opened") return event;
        // Keep what the run printed, so it can be read and compared after the terminal is gone.
        const started = lastEvent(event.itemId, ["started", "opened"]);
        const preset = presets.find((candidate) => candidate.id === event.itemId);
        return {
          ...event,
          command: preset?.commands.filter((c) => c.trim()).join(" && ") ?? "",
          output: (output[event.itemId]?.text ?? "")
            .split("\n")
            .slice(-RUN_OUTPUT_LINES)
            .join("\n")
            .slice(-RUN_OUTPUT_CHARS),
          durationMs: started ? event.at - started.at : null,
        };
      });
      if (fresh.length) record(scope, fresh);
    }
    snapshots.current = next;
    // statusKey captures every input that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey, scope]);
  useEffect(() => {
    snapshots.current = null;
  }, [scope]);

  // "Since you left": read the last visit once, then stamp it when you leave.
  const [previousVisit] = useState(() => useDockActivity.getState().lastVisit[scope] ?? null);
  useEffect(() => {
    const leave = () => useDockActivity.getState().leave(scope, Date.now());
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      leave();
    };
  }, [scope]);

  const lastEvent = (id: string, kinds: DockActivityEvent["kind"][]) => {
    const list = events ?? [];
    for (let index = list.length - 1; index >= 0; index--) {
      const event = list[index]!;
      if (event.itemId === id && kinds.includes(event.kind)) return event;
    }
    return undefined;
  };

  const items: DockItem[] = ids.map((id) => {
    const preset = presets.find((candidate) => candidate.id === id);
    const status = statusOf(id);
    const started = lastEvent(id, ["started", "opened"]);
    const ended = lastEvent(id, ["finished", "failed", "stopped"]);
    const activity = activityAt[id] ?? 0;
    return {
      id,
      kind: preset ? "preset" : "terminal",
      label: labelOf(id),
      preset,
      status,
      hasTerminal: terminalSet.has(id) && !closed.includes(id),
      command: preset ? preset.commands.filter((c) => c.trim()).join(" && ") : "",
      cwd: preset?.cwd || props.cwd,
      output: output[id],
      sample: resources.samples[id],
      history: resources.history[id] ?? [],
      unread: activity > (seenAt[id] ?? 0) && view.selected !== id,
      activityAt: activity,
      startedAt: started?.at ?? null,
      endedAt: ended && (!started || ended.at >= started.at) ? ended.at : null,
      exitCode: output[id]?.exitCode ?? null,
    };
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  const tabItems = items.filter((item) => !view.dismissedPresetTabs?.includes(item.id));
  const isOpenTab = (id: string) => byId.has(id) && !view.dismissedPresetTabs?.includes(id);

  // Problems per item, recomputed only when that item's output changes.
  const problemCache = useRef(new Map<string, { text: string; problems: DockProblem[] }>());
  const problemsFor = (id: string): DockProblem[] => {
    const text = output[id]?.text ?? "";
    const cached = problemCache.current.get(id);
    if (cached && cached.text === text) return cached.problems;
    const problems = extractDockProblems(text);
    problemCache.current.set(id, { text, problems });
    return problems;
  };
  const sourceFor = (id: string) => {
    const item = byId.get(id);
    return {
      label: item?.label ?? props.projectName,
      command: item?.command || undefined,
      cwd: item?.cwd || props.cwd,
      status: item?.status,
      exitCode: item?.exitCode,
    };
  };
  /** Finished, failed and stopped runs for an item, newest first, with their saved output. */
  const runsFor = (id: string) =>
    (events ?? [])
      .filter(
        (event) =>
          event.itemId === id &&
          (event.kind === "finished" || event.kind === "failed" || event.kind === "stopped"),
      )
      .reverse();
  const lastGoodRun = (id: string) =>
    runsFor(id).find((event) => event.kind === "finished" && event.output);
  const deliver = (text: string, copy: boolean, what: string) =>
    perform(async () => {
      if (copy) {
        await navigator.clipboard.writeText(text);
        toastManager.add({ type: "success", title: `${what} copied` });
      } else {
        await props.onAddToAgent(text);
        toastManager.add({
          type: "success",
          title: `${what} added to the chat`,
          description: "It's in the agent's draft. Nothing was sent.",
        });
      }
    });

  const selectedId =
    view.selected && isOpenTab(view.selected)
      ? view.selected
      : props.activeTerminalId && isOpenTab(props.activeTerminalId)
        ? props.activeTerminalId
        : (tabItems[0]?.id ?? null);
  const selected = selectedId ? byId.get(selectedId) : undefined;

  const markSeen = useCallback((id: string) => {
    setSeenAt((previous) => ({ ...previous, [id]: Date.now() }));
  }, []);
  useEffect(() => {
    if (selectedId) markSeen(selectedId);
  }, [selectedId, selected?.activityAt, markSeen]);

  const revealTabs = (ids: readonly string[], selected: string | null) => {
    const dismissed = useDockState.getState().views[scope]?.dismissedPresetTabs;
    updateView({
      selected,
      dismissedPresetTabs: dismissed?.filter((id) => !ids.includes(id)),
    });
  };

  // Follow the host when it activates a terminal (a run started from elsewhere).
  useEffect(() => {
    const id = props.activeTerminalId;
    if (id && terminalIds.includes(id) && !closed.includes(id)) revealTabs([id], id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.activeTerminalId, scope]);

  // Presets saved with "run" start once they are part of the saved settings.
  const saveBatch = useDockPresetBatch({
    presets,
    createPreset: props.onCreatePreset,
    runPresets: (ids) => {
      setClosed((list) => list.filter((closedId) => !ids.includes(closedId)));
      revealTabs(ids, ids.at(-1) ?? null);
      for (const id of ids) props.onRun(id);
    },
  });

  const [suggestions, setSuggestions] = useState<ScriptSuggestion[] | null>(
    props.loadSuggestions ? null : [],
  );
  useEffect(() => {
    if (!props.loadSuggestions) return;
    let active = true;
    props
      .loadSuggestions()
      .then((next) => active && setSuggestions(next))
      .catch(() => active && setSuggestions([]));
    return () => {
      active = false;
    };
  }, [props.loadSuggestions]);

  const contextFor = (id: string | null) => {
    const item = id ? byId.get(id) : undefined;
    return [
      `Dock · ${item?.label ?? props.projectName}`,
      `Working directory: ${item?.cwd || props.cwd}`,
      item?.preset ? `Commands:\n${item.preset.commands.join("\n")}` : "",
      `Status: ${item?.status ?? "ready"}`,
      "Recent output (last 120 lines):",
      (item?.output?.text ?? "").split("\n").slice(-120).join("\n") || "(no output captured)",
    ]
      .filter(Boolean)
      .join("\n");
  };

  const [busy, setBusy] = useState(false);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Dock action failed",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const select = (id: string) => {
    revealTabs([id], id);
    markSeen(id);
    if (byId.get(id)?.hasTerminal) props.onActivate(id);
  };

  const run = (id: string) => {
    setClosed((list) => list.filter((closedId) => closedId !== id));
    revealTabs([id], id);
    props.onRun(id);
  };

  const stop = async (id: string, { ask = true } = {}) => {
    const label = labelOf(id);
    if (
      ask &&
      !(await confirm(`Stop "${label}"? Any commands running in this terminal will stop.`))
    )
      return false;
    setClosed((list) => [...list, id]);
    if (view.selected === id) {
      const next =
        tabItems.find((item) => item.id !== id && item.hasTerminal) ??
        tabItems.find((item) => item.id !== id);
      updateView({ selected: next?.id ?? null });
    }
    props.onStop(id);
    return true;
  };

  const closeTab = async (id: string) => {
    const item = byId.get(id);
    if (!item) return false;
    if (item.hasTerminal && !(await stop(id, { ask: isLive(item) || runningSet.has(id) })))
      return false;
    if (!item.preset) return true;

    const dismissed = useDockState.getState().views[scope]?.dismissedPresetTabs ?? [];
    if (!dismissed.includes(id)) updateView({ dismissedPresetTabs: [...dismissed, id] });
    return true;
  };

  const saveCommands = (inputs: readonly { label: string; command: string; run: boolean }[]) =>
    saveBatch(
      inputs.map((input) => ({
        ...input,
        label: input.label.trim() || dockLabelFor(input.command),
      })),
    );
  const saveCommand = (input: { label: string; command: string; run: boolean }) =>
    saveCommands([input])[0]!;

  const runningCount = items.filter(
    (item) => item.status === "running" || item.status === "shell",
  ).length;
  const sinceLastVisit =
    previousVisit === null ? [] : (events ?? []).filter((event) => event.at > previousVisit);
  const totals = (() => {
    const samples = items
      .map((item) => item.sample)
      .filter((sample): sample is DockResourceSample => Boolean(sample));
    if (!samples.length) return null;
    return {
      cpu: samples.reduce((sum, sample) => sum + (sample.cpuPercent ?? 0), 0),
      memory: samples.reduce((sum, sample) => sum + sample.memoryBytes, 0),
    };
  })();

  return {
    scope,
    projectName: props.projectName,
    cwd: props.cwd,
    now,
    isEmpty: presets.length === 0 && terminalIds.length === 0,
    items,
    tabItems,
    presets: items.filter((item) => item.kind === "preset"),
    terminals: items.filter((item) => item.kind === "terminal"),
    running: items.filter((item) => item.status === "running" || item.status === "shell"),
    /** Failed, or still running but printing errors. */
    attention: items.filter(
      (item) =>
        item.status === "error" ||
        (isLive(item) && problemsFor(item.id).some((problem) => problem.severity === "error")),
    ),
    runningCount,
    totals,
    resourceState: resources.state,
    get: (id: string | null | undefined) => (id ? byId.get(id) : undefined),
    selectedId,
    selected,
    /** Persisted per project so each design reopens where you left it. */
    view,
    updateView,
    events: events ?? [],
    previousVisit,
    sinceLastVisit,
    clearActivity: () => useDockActivity.getState().clear(scope),
    suggestions,
    loadSuggestions: props.loadSuggestions,
    busy,
    canInspectPreview: props.canInspectPreview,
    /** The live xterm for a terminal id. Render each id in one place at a time. */
    renderTerminal: props.renderTerminal,
    contextFor,
    select,
    markSeen,
    run,
    stop,
    closeTab,
    restart: (id: string) => {
      setClosed((list) => list.filter((closedId) => closedId !== id));
      revealTabs([id], id);
      props.onRestart(id);
    },
    /** Start it if it is idle, stop it if it is live. */
    toggle: (id: string) => {
      const item = byId.get(id);
      if (!item) return;
      if (item.status === "running" || item.status === "shell") void stop(id);
      else if (item.preset) run(id);
      else select(id);
    },
    newTerminal: props.onNewTerminal,
    closeAll: props.onCloseAll,
    runCommand: props.onRunCommand,
    saveCommand,
    saveCommands,
    addPreset: props.onAdd,
    managePresets: props.onManage,
    deletePreset: props.onDelete,
    savePreset: props.onSave,
    preview: (id: string) => {
      const preset = byId.get(id)?.preset;
      if (preset?.previewUrl) props.onPreview(preset);
    },
    inspectPreview: (id: string) => {
      const preset = byId.get(id)?.preset;
      if (preset) props.onInspectPreview(preset);
    },
    copyContext: (id: string | null) =>
      perform(async () => {
        await navigator.clipboard.writeText(contextFor(id));
        toastManager.add({
          type: "success",
          title: "Dock context copied",
          description: "Includes the command, working directory and recent output.",
        });
      }),
    addToDraft: (id: string | null) => perform(() => props.onAddToAgent(contextFor(id))),
    /** Addresses the item serves: its preset preview URL first, then any it printed. */
    urlsFor: (id: string) => {
      const item = byId.get(id);
      const urls = findDockUrls(item?.output?.text);
      const preview = item?.preset?.previewUrl?.replace(/\/$/, "");
      return preview ? [preview, ...urls.filter((url) => url !== preview)] : urls;
    },
    /** Starts every saved preset that is not running, dependencies first. */
    runAll: () => {
      const idle = items.filter((item) => item.preset && !isLive(item) && item.command);
      const order: DockItem[] = [];
      const visit = (item: DockItem, depth = 0) => {
        if (order.includes(item) || depth > 10) return;
        for (const dependency of item.preset?.dependsOn ?? []) {
          const target = idle.find((candidate) => candidate.id === dependency);
          if (target) visit(target, depth + 1);
        }
        order.push(item);
      };
      idle.forEach((item) => visit(item));
      if (order.length > 0)
        revealTabs(
          order.map((item) => item.id),
          selectedId,
        );
      for (const item of order) props.onRun(item.id);
      return order.length;
    },
    /** Stops everything that is running, after one confirmation. */
    stopAll: async () => {
      const live = items.filter(isLive);
      if (!live.length) return false;
      if (!(await confirm(`Stop ${live.length} running command${live.length === 1 ? "" : "s"}?`)))
        return false;
      setClosed((list) => [...list, ...live.map((item) => item.id)]);
      for (const item of live) props.onStop(item.id);
      return true;
    },
    /** Problems found in an item's output, newest last. */
    problemsFor,
    /** Every problem across Dock, with the item it came from. */
    allProblems: () =>
      items.flatMap((item) => problemsFor(item.id).map((problem) => ({ item, problem }))),
    runsFor,
    lastGoodRun,
    formatProblems: (id: string, problems: readonly DockProblem[]) =>
      formatDockProblemsForAgent(sourceFor(id), problems),
    formatLines: (id: string, lines: readonly string[], note?: string) =>
      formatDockLinesForAgent(sourceFor(id), lines, note),
    /** Puts problems in the agent's draft (never sends), or copies them. */
    sendProblems: (id: string, problems: readonly DockProblem[], { copy = false } = {}) =>
      deliver(
        formatDockProblemsForAgent(sourceFor(id), problems),
        copy,
        problems.length === 1 ? "Error" : `${problems.length} problems`,
      ),
    /** Puts selected output lines (and an optional note) in the agent's draft, or copies them. */
    sendLines: (
      id: string,
      lines: readonly string[],
      { copy = false, note }: { copy?: boolean; note?: string } = {},
    ) =>
      deliver(
        formatDockLinesForAgent(sourceFor(id), lines, note),
        copy,
        lines.length === 1 ? "Line" : `${lines.length} lines`,
      ),
    /** Any prepared text (several clips at once). */
    sendText: (
      text: string,
      { copy = false, what = "Output" }: { copy?: boolean; what?: string } = {},
    ) => deliver(text, copy, what),
  };
}

export type DockModel = ReturnType<typeof useDockModel>;
