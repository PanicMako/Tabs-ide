import { classifyDockLine, type DockProblemSeverity } from "./dockProblems";

/** Captured-output model and clip storage for the Clips design. No React. */

export const MAX_LINES = 1000;
export const MAX_CLIPS = 20;
export const STORAGE_KEY = "tabs:dock-clips:v1";
const BLOCK_LIMIT = 24;

const OSC = new RegExp("\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)", "g");
const CSI = new RegExp("\\u001b\\[[0-?]*[ -/]*[@-~]", "g");
const ESC_OTHER = new RegExp("\\u001b[()][A-Za-z0-9]|\\u001b[@-Z\\\\-_]", "g");
const CONTROL = new RegExp("[\\u0000-\\u0008\\u000b-\\u001f\\u007f]", "g");
const CONTINUATION =
  /^(\s+\S|\s*at\s|\s*❯\s|\s*File "|\s*-->\s|\s*\|\s|\s*\d+\s*\|\s|\s*\^|\s*~+\s*$|\s*Caused by|\s*During handling)/;

/** One line of captured output with colour codes, cursor moves and progress redraws removed. */
export function cleanLine(raw: string) {
  const stripped = raw.replace(OSC, "").replace(CSI, "").replace(ESC_OTHER, "");
  const last = stripped.split("\r").filter((part) => part.length > 0);
  return (last.length ? last[last.length - 1]! : "").replace(CONTROL, "").replace(/\s+$/, "");
}

export interface Row {
  n: number;
  text: string;
  sev: DockProblemSeverity | null;
  /** Severity of the block this line belongs to (error with its stack). */
  block: DockProblemSeverity | null;
  /** Set on the first line of a block: the number of its last line. */
  blockEnd?: number;
}

export function buildRows(text: string): Row[] {
  const all = text.split("\n").map(cleanLine);
  while (all.length && !all[all.length - 1]) all.pop();
  const offset = Math.max(0, all.length - MAX_LINES);
  const lines = all.slice(offset);
  const rows: Row[] = lines.map((line, index) => ({
    n: offset + index + 1,
    text: line,
    sev: classifyDockLine(line),
    block: null,
  }));
  let index = 0;
  while (index < rows.length) {
    const row = rows[index]!;
    if (!row.sev) {
      index++;
      continue;
    }
    let next = index + 1;
    while (next < rows.length && next - index < BLOCK_LIMIT) {
      const candidate = rows[next]!.text;
      if (CONTINUATION.test(candidate)) next++;
      else if (
        !candidate.trim() &&
        next + 1 < rows.length &&
        CONTINUATION.test(rows[next + 1]!.text)
      )
        next++;
      else break;
    }
    for (let at = index; at < next; at++) rows[at]!.block = row.sev;
    row.blockEnd = rows[next - 1]!.n;
    index = next;
  }
  return rows;
}

/** Rows for lines that came from somewhere else (a live terminal selection). */
export function rowsFromLines(lines: readonly string[], lineStart: number): Row[] {
  return lines.map((line, index) => {
    const text = cleanLine(line);
    return { n: lineStart + index, text, sev: classifyDockLine(text), block: null };
  });
}

export function rangeLabel(start: number, end: number) {
  return start === end ? `line ${start}` : `lines ${start}–${end}`;
}

/**
 * How fast to scroll while a drag selection sits near (or beyond) the top or bottom edge of a
 * list: 0 in the middle, up to `max` pixels a frame at and past the edge.
 */
export function edgeScrollSpeed(
  pointerY: number,
  top: number,
  bottom: number,
  zone = 36,
  max = 22,
) {
  if (pointerY < top + zone) return -Math.ceil(max * Math.min(1, (top + zone - pointerY) / zone));
  if (pointerY > bottom - zone)
    return Math.ceil(max * Math.min(1, (pointerY - (bottom - zone)) / zone));
  return 0;
}

/* -------------------------------------------------------------- storage */

export interface Clip {
  id: string;
  itemId: string;
  label: string;
  command: string;
  start: number;
  end: number;
  lines: string[];
}
export interface Stored {
  seen: boolean;
  scopes: Record<string, { clips: Clip[]; note: string }>;
}

export function readStore(): Stored {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Stored | null;
    if (parsed && typeof parsed === "object" && parsed.scopes) return parsed;
  } catch {
    /* unreadable storage starts empty */
  }
  return { seen: false, scopes: {} };
}
export function writeStore(update: (store: Stored) => void) {
  try {
    const store = readStore();
    update(store);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* storage may be unavailable */
  }
}
