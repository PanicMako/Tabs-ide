/**
 * Free-form pane layout for Dock: a split tree, plus the pure operations that edit it.
 *
 * A layout is either one pane or a split of panes (or further splits) in a row (side by side)
 * or a column (stacked). Every pane shows one terminal or nothing, and a terminal is shown in at
 * most one pane. Nothing here touches React or the DOM, so every operation is easy to test.
 */

export type SplitDirection = "row" | "column";
export type SplitEdge = "left" | "right" | "top" | "bottom";
export type DropZone = SplitEdge | "center";

export interface PaneNode {
  kind: "pane";
  id: string;
  terminalId: string | null;
}
export interface SplitNode {
  kind: "split";
  id: string;
  dir: SplitDirection;
  /** One share per child, summing to 1. */
  ratios: number[];
  children: LayoutNode[];
}
export type LayoutNode = PaneNode | SplitNode;

export type IdFactory = () => string;

/** No pane may be squeezed below this share of its split. */
export const MIN_PANE_RATIO = 0.1;

let sequence = 0;
export const defaultIdFactory: IdFactory = () =>
  `n${(++sequence).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ------------------------------------------------------------- building */

export function createPane(
  terminalId: string | null = null,
  makeId: IdFactory = defaultIdFactory,
): PaneNode {
  return { kind: "pane", id: makeId(), terminalId };
}

function createSplit(
  dir: SplitDirection,
  children: LayoutNode[],
  makeId: IdFactory,
  ratios?: number[],
): SplitNode {
  return {
    kind: "split",
    id: makeId(),
    dir,
    ratios: ratios ?? children.map(() => 1 / children.length),
    children,
  };
}

/* -------------------------------------------------------------- reading */

/** Every pane, in reading order (left to right, top to bottom). */
export function panesOf(node: LayoutNode): PaneNode[] {
  return node.kind === "pane" ? [node] : node.children.flatMap(panesOf);
}

export function findPane(node: LayoutNode, paneId: string | null | undefined): PaneNode | null {
  if (!paneId) return null;
  return panesOf(node).find((pane) => pane.id === paneId) ?? null;
}

export function paneHolding(node: LayoutNode, terminalId: string | null | undefined) {
  if (!terminalId) return null;
  return panesOf(node).find((pane) => pane.terminalId === terminalId) ?? null;
}

/** Terminals currently shown, in reading order. */
export function visibleTerminals(node: LayoutNode): string[] {
  return panesOf(node).flatMap((pane) => (pane.terminalId ? [pane.terminalId] : []));
}

export function paneCount(node: LayoutNode) {
  return panesOf(node).length;
}

/* ----------------------------------------------------------- normalising */

function fixRatios(ratios: readonly number[], count: number): number[] {
  const valid =
    ratios.length === count && ratios.every((value) => Number.isFinite(value) && value > 0);
  if (!valid) return Array.from({ length: count }, () => 1 / count);
  const total = ratios.reduce((sum, value) => sum + value, 0);
  return ratios.map((value) => value / total);
}

/**
 * Makes any tree well formed: single-child splits collapse, nested splits in the same direction
 * merge, shares sum to 1, ids are unique, and a terminal appears once (later copies go empty).
 */
export function normalise(root: LayoutNode, makeId: IdFactory = defaultIdFactory): LayoutNode {
  const ids = new Set<string>();
  const terminals = new Set<string>();
  const uniqueId = (id: string) => {
    const next = id && !ids.has(id) ? id : makeId();
    ids.add(next);
    return next;
  };
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === "pane") {
      const terminalId =
        node.terminalId && !terminals.has(node.terminalId) ? node.terminalId : null;
      if (terminalId) terminals.add(terminalId);
      return { kind: "pane", id: uniqueId(node.id), terminalId };
    }
    const children: LayoutNode[] = [];
    const ratios: number[] = [];
    const shares = fixRatios(node.ratios, node.children.length);
    node.children.forEach((child, index) => {
      const share = shares[index]!;
      const next = walk(child);
      if (next.kind === "split" && next.dir === node.dir) {
        next.children.forEach((grandchild, at) => {
          children.push(grandchild);
          ratios.push(next.ratios[at]! * share);
        });
      } else {
        children.push(next);
        ratios.push(share);
      }
    });
    if (children.length === 0) return createPane(null, makeId);
    if (children.length === 1) return children[0]!;
    return {
      kind: "split",
      id: uniqueId(node.id),
      dir: node.dir,
      ratios: fixRatios(ratios, children.length),
      children,
    };
  };
  return walk(root);
}

/* ------------------------------------------------------------- removing */

function removeNode(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === "pane") return node.id === id ? null : node;
  const kept: { child: LayoutNode; ratio: number }[] = [];
  let changed = false;
  node.children.forEach((child, index) => {
    const next = removeNode(child, id);
    if (next !== child) changed = true;
    if (next) kept.push({ child: next, ratio: node.ratios[index]! });
  });
  if (!changed) return node;
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0]!.child;
  const total = kept.reduce((sum, entry) => sum + entry.ratio, 0);
  return {
    ...node,
    children: kept.map((entry) => entry.child),
    ratios: kept.map((entry) => entry.ratio / total),
  };
}

/** Removes a pane; its neighbours share the space. The last pane just empties. */
export function closePane(
  root: LayoutNode,
  paneId: string,
  makeId: IdFactory = defaultIdFactory,
): LayoutNode {
  if (!findPane(root, paneId)) return root;
  const next = removeNode(root, paneId);
  if (!next) return createPane(null, makeId);
  return normalise(next, makeId);
}

/** Drops panes whose terminal is gone (empty panes stay). Never leaves the tree without a pane. */
export function pruneTerminals(
  root: LayoutNode,
  available: Iterable<string>,
  makeId: IdFactory = defaultIdFactory,
): LayoutNode {
  const live = new Set(available);
  let next = root;
  for (const pane of panesOf(root)) {
    if (pane.terminalId && !live.has(pane.terminalId)) next = closePane(next, pane.id, makeId);
  }
  return next;
}

/* ------------------------------------------------------------- editing */

function mapPane(node: LayoutNode, paneId: string, fn: (pane: PaneNode) => PaneNode): LayoutNode {
  if (node.kind === "pane") return node.id === paneId ? fn(node) : node;
  return { ...node, children: node.children.map((child) => mapPane(child, paneId, fn)) };
}

/**
 * Shows a terminal in a pane (or empties it with null). A terminal already shown elsewhere
 * swaps places with this pane, so it is never in two places.
 */
export function setPaneTerminal(
  root: LayoutNode,
  paneId: string,
  terminalId: string | null,
): LayoutNode {
  const target = findPane(root, paneId);
  if (!target || target.terminalId === terminalId) return root;
  const other = paneHolding(root, terminalId);
  const previous = target.terminalId;
  let next = mapPane(root, paneId, (pane) => ({ ...pane, terminalId }));
  if (other) next = mapPane(next, other.id, (pane) => ({ ...pane, terminalId: previous }));
  return next;
}

export function swapPanes(root: LayoutNode, a: string, b: string): LayoutNode {
  const first = findPane(root, a);
  const second = findPane(root, b);
  if (!first || !second || a === b) return root;
  return mapPane(
    mapPane(root, a, (pane) => ({ ...pane, terminalId: second.terminalId })),
    b,
    (pane) => ({ ...pane, terminalId: first.terminalId }),
  );
}

const EDGE_DIRECTION: Record<SplitEdge, SplitDirection> = {
  left: "row",
  right: "row",
  top: "column",
  bottom: "column",
};

function splitIn(
  node: LayoutNode,
  paneId: string,
  edge: SplitEdge,
  fresh: PaneNode,
  makeId: IdFactory,
): LayoutNode {
  const dir = EDGE_DIRECTION[edge];
  const before = edge === "left" || edge === "top";
  if (node.kind === "pane") {
    if (node.id !== paneId) return node;
    return createSplit(dir, before ? [fresh, node] : [node, fresh], makeId, [0.5, 0.5]);
  }
  const index = node.children.findIndex((child) => child.kind === "pane" && child.id === paneId);
  if (index >= 0 && node.dir === dir) {
    const children = [...node.children];
    const ratios = [...node.ratios];
    const half = ratios[index]! / 2;
    ratios[index] = half;
    children.splice(before ? index : index + 1, 0, fresh);
    ratios.splice(before ? index : index + 1, 0, half);
    return { ...node, children, ratios };
  }
  return {
    ...node,
    children: node.children.map((child) => splitIn(child, paneId, edge, fresh, makeId)),
  };
}

/**
 * Splits a pane at one of its edges and puts a terminal (or nothing) in the new pane. A terminal
 * that is already shown moves out of its old pane, which closes.
 */
export function splitPane(
  root: LayoutNode,
  paneId: string,
  edge: SplitEdge,
  terminalId: string | null,
  makeId: IdFactory = defaultIdFactory,
): LayoutNode {
  if (!findPane(root, paneId)) return root;
  let base = root;
  const source = paneHolding(root, terminalId);
  if (source) {
    if (source.id === paneId) return root;
    base = removeNode(root, source.id) ?? root;
  }
  const fresh = createPane(terminalId, makeId);
  return normalise(splitIn(base, paneId, edge, fresh, makeId), makeId);
}

/** What dropping a terminal on a pane does: the centre swaps it in, an edge splits there. */
export function dropTerminal(
  root: LayoutNode,
  paneId: string,
  zone: DropZone,
  terminalId: string,
  makeId: IdFactory = defaultIdFactory,
): { tree: LayoutNode; paneId: string } {
  const tree =
    zone === "center"
      ? setPaneTerminal(root, paneId, terminalId)
      : splitPane(root, paneId, zone, terminalId, makeId);
  return { tree, paneId: paneHolding(tree, terminalId)?.id ?? paneId };
}

/** Brings a terminal into view: focuses its pane if shown, else shows it in the focused pane. */
export function showTerminal(
  root: LayoutNode,
  focusedPaneId: string | null,
  terminalId: string,
): { tree: LayoutNode; paneId: string } {
  const held = paneHolding(root, terminalId);
  if (held) return { tree: root, paneId: held.id };
  const target = findPane(root, focusedPaneId) ?? panesOf(root)[0]!;
  return { tree: setPaneTerminal(root, target.id, terminalId), paneId: target.id };
}

/* ------------------------------------------------------------- resizing */

function mapSplit(
  node: LayoutNode,
  splitId: string | null,
  fn: (split: SplitNode) => SplitNode,
): LayoutNode {
  if (node.kind === "pane") return node;
  const mapped = { ...node, children: node.children.map((child) => mapSplit(child, splitId, fn)) };
  return splitId === null || node.id === splitId ? fn(mapped) : mapped;
}

/**
 * Moves the divider after child `index` of a split by `delta` (a share of the split's size,
 * positive towards the end). Neither neighbour goes below `min`.
 */
export function resizeDivider(
  root: LayoutNode,
  splitId: string,
  index: number,
  delta: number,
  min = MIN_PANE_RATIO,
): LayoutNode {
  return mapSplit(root, splitId, (split) => {
    const a = split.ratios[index];
    const b = split.ratios[index + 1];
    if (a === undefined || b === undefined) return split;
    const lowest = Math.min(0, min - a);
    const highest = Math.max(0, b - min);
    const applied = Math.min(highest, Math.max(lowest, delta));
    const ratios = [...split.ratios];
    ratios[index] = a + applied;
    ratios[index + 1] = b - applied;
    return { ...split, ratios };
  });
}

/** Gives every pane in a split the same share. Without an id, evens out the whole tree. */
export function evenSplit(root: LayoutNode, splitId: string | null = null): LayoutNode {
  return mapSplit(root, splitId, (split) => ({
    ...split,
    ratios: split.children.map(() => 1 / split.children.length),
  }));
}

/* ------------------------------------------------------------- geometry */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PaneRect {
  pane: PaneNode;
  rect: Rect;
}
export interface DividerRect {
  splitId: string;
  /** The divider sits after child `index`. */
  index: number;
  dir: SplitDirection;
  /** Position of the line along the split's axis, as a share of the whole layout. */
  at: number;
  /** Where the line starts and how long it is, across the axis. */
  from: number;
  length: number;
  /** The split it belongs to, to turn pixel drags into shares. */
  splitRect: Rect;
}

/** Every pane and divider as fractions (0 to 1) of the layout area. */
export function computeLayout(root: LayoutNode): { panes: PaneRect[]; dividers: DividerRect[] } {
  const panes: PaneRect[] = [];
  const dividers: DividerRect[] = [];
  const walk = (node: LayoutNode, rect: Rect) => {
    if (node.kind === "pane") {
      panes.push({ pane: node, rect });
      return;
    }
    let cursor = node.dir === "row" ? rect.x : rect.y;
    node.children.forEach((child, index) => {
      const share = node.ratios[index]!;
      const size = (node.dir === "row" ? rect.w : rect.h) * share;
      walk(
        child,
        node.dir === "row"
          ? { x: cursor, y: rect.y, w: size, h: rect.h }
          : { x: rect.x, y: cursor, w: rect.w, h: size },
      );
      cursor += size;
      if (index < node.children.length - 1)
        dividers.push({
          splitId: node.id,
          index,
          dir: node.dir,
          at: cursor,
          from: node.dir === "row" ? rect.y : rect.x,
          length: node.dir === "row" ? rect.h : rect.w,
          splitRect: rect,
        });
    });
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 });
  return { panes, dividers };
}

/* -------------------------------------------------------------- presets */

type Spec = "p" | { dir: SplitDirection; ratios?: number[]; children: Spec[] };

const row = (children: Spec[], ratios?: number[]): Spec =>
  ratios ? { dir: "row", ratios, children } : { dir: "row", children };
const column = (children: Spec[], ratios?: number[]): Spec =>
  ratios ? { dir: "column", ratios, children } : { dir: "column", children };

export type DockPresetGroup = "Single & halves" | "Thirds" | "One big + two" | "Quarters";

export interface LayoutPreset {
  id: string;
  label: string;
  group: DockPresetGroup;
  /** How many terminals fill it. */
  panes: number;
  spec: Spec;
}

export const LAYOUT_PRESETS: readonly LayoutPreset[] = [
  { id: "single", label: "Single", group: "Single & halves", panes: 1, spec: "p" },
  {
    id: "halves-side",
    label: "Left and right",
    group: "Single & halves",
    panes: 2,
    spec: row(["p", "p"]),
  },
  {
    id: "halves-stack",
    label: "Top and bottom",
    group: "Single & halves",
    panes: 2,
    spec: column(["p", "p"]),
  },
  {
    id: "thirds-columns",
    label: "Three columns",
    group: "Thirds",
    panes: 3,
    spec: row(["p", "p", "p"]),
  },
  {
    id: "thirds-rows",
    label: "Three rows",
    group: "Thirds",
    panes: 3,
    spec: column(["p", "p", "p"]),
  },
  {
    id: "big-left",
    label: "Big on the left",
    group: "One big + two",
    panes: 3,
    spec: row(["p", column(["p", "p"])], [0.6, 0.4]),
  },
  {
    id: "big-right",
    label: "Big on the right",
    group: "One big + two",
    panes: 3,
    spec: row([column(["p", "p"]), "p"], [0.4, 0.6]),
  },
  {
    id: "big-top",
    label: "Big on top",
    group: "One big + two",
    panes: 3,
    spec: column(["p", row(["p", "p"])], [0.6, 0.4]),
  },
  {
    id: "big-bottom",
    label: "Big on the bottom",
    group: "One big + two",
    panes: 3,
    spec: column([row(["p", "p"]), "p"], [0.4, 0.6]),
  },
  {
    id: "quarters",
    label: "Four quarters",
    group: "Quarters",
    panes: 4,
    spec: column([row(["p", "p"]), row(["p", "p"])]),
  },
];

export const LAYOUT_PRESET_GROUPS: readonly DockPresetGroup[] = [
  "Single & halves",
  "Thirds",
  "One big + two",
  "Quarters",
];

function build(spec: Spec, makeId: IdFactory): LayoutNode {
  if (spec === "p") return createPane(null, makeId);
  return createSplit(
    spec.dir,
    spec.children.map((child) => build(child, makeId)),
    makeId,
    spec.ratios,
  );
}

function fill(root: LayoutNode, terminalIds: readonly string[]): LayoutNode {
  let next = 0;
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.kind === "pane") return { ...node, terminalId: terminalIds[next++] ?? null };
    return { ...node, children: node.children.map(walk) };
  };
  return walk(root);
}

export function findPreset(presetId: string) {
  return LAYOUT_PRESETS.find((preset) => preset.id === presetId);
}

/** A preset's empty tree, for drawing its glyph. */
export function presetTree(presetId: string, makeId: IdFactory = defaultIdFactory): LayoutNode {
  const preset = findPreset(presetId);
  return build(preset?.spec ?? "p", makeId);
}

/**
 * The preset's arrangement with terminals poured in, in reading order. Extra panes stay empty and
 * extra terminals stay hidden; callers disable presets that need more terminals than exist.
 */
export function applyPreset(
  presetId: string,
  terminalIds: readonly string[],
  makeId: IdFactory = defaultIdFactory,
): LayoutNode {
  return fill(presetTree(presetId, makeId), terminalIds);
}

/** Whether a preset can fill every pane from this many terminals. */
export function presetNeeds(presetId: string, terminalCount: number) {
  const needed = findPreset(presetId)?.panes ?? 1;
  return { enabled: terminalCount >= needed, needed };
}

function shapeKey(node: LayoutNode): string {
  return node.kind === "pane" ? "p" : `${node.dir[0]}(${node.children.map(shapeKey).join(",")})`;
}
const PRESET_BY_SHAPE = new Map(
  LAYOUT_PRESETS.map((preset) => [shapeKey(build(preset.spec, () => "x")), preset.id]),
);

/** The preset whose arrangement this tree has, whatever the sizes, or null for a custom one. */
export function matchPreset(root: LayoutNode): string | null {
  return PRESET_BY_SHAPE.get(shapeKey(root)) ?? null;
}

/* ----------------------------------------------------------- persistence */

/** Reads a stored tree defensively. Returns null when it is not a usable layout. */
export function parseLayout(value: unknown, makeId: IdFactory = defaultIdFactory) {
  const read = (input: unknown, depth: number): LayoutNode | null => {
    if (!input || typeof input !== "object" || depth > 6) return null;
    const record = input as Record<string, unknown>;
    if (record.kind === "pane") {
      return {
        kind: "pane",
        id: typeof record.id === "string" ? record.id : makeId(),
        terminalId: typeof record.terminalId === "string" ? record.terminalId : null,
      };
    }
    if (record.kind === "split" && Array.isArray(record.children)) {
      const children = record.children.flatMap((child) => {
        const parsed = read(child, depth + 1);
        return parsed ? [parsed] : [];
      });
      if (children.length === 0) return null;
      return {
        kind: "split",
        id: typeof record.id === "string" ? record.id : makeId(),
        dir: record.dir === "column" ? "column" : "row",
        ratios: Array.isArray(record.ratios)
          ? record.ratios.map((entry) => (typeof entry === "number" ? entry : Number.NaN))
          : [],
        children,
      };
    }
    return null;
  };
  const parsed = read(value, 0);
  return parsed ? normalise(parsed, makeId) : null;
}
