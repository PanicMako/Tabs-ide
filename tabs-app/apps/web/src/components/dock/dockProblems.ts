/**
 * Finds the problems in captured Dock output: error blocks with their stack, warnings, and the
 * files they point at. Plain text in, plain data out, so every Dock design can show, copy and
 * hand problems to an agent the same way.
 */

export type DockProblemSeverity = "error" | "warning";

export interface DockFileRef {
  path: string;
  line: number;
  column: number | null;
}

export interface DockProblem {
  /** Stable across repeats: the normalized first line. */
  id: string;
  severity: DockProblemSeverity;
  /** The first line, trimmed, for lists. */
  title: string;
  /** The whole block: the error line and its stack or context. */
  lines: string[];
  files: DockFileRef[];
  /** How many times the same problem appeared in the scanned output. */
  count: number;
  /** Line index (0-based, in the full text) of its latest occurrence. */
  lineIndex: number;
}

const ERROR_LINE =
  /(\berror\b|\b[A-Z]\w*(Error|Exception)\b|\bERR!|\bfailed\b|\bfailure\b|\bexception\b|\bpanic(ked)?\b|\bfatal\b|\btraceback\b|\buncaught\b|\bunhandled\b|\bENOENT\b|\bEADDRINUSE\b|\bECONNREFUSED\b|\bENOTFOUND\b|^\s*(FAIL|✗|×|✖)\s)/i;
const WARNING_LINE = /(\bwarn(ing)?\b|\bdeprecated\b|^\s*⚠)/i;
/** Lines that mention errors only to say there are none. */
const ALL_CLEAR =
  /\b0 (errors?|failed|failures?|problems?)\b|\bno (errors?|problems?|failures?)\b|\berrors?:\s*0\b|\bfailed:\s*0\b|\bwithout errors\b/i;
/** Lines that belong to the block above: stack frames, indented detail, code frames. */
const CONTINUATION =
  /^(\s+\S|\s*at\s|\s*❯\s|\s*File "|\s*-->\s|\s*\|\s|\s*\d+\s*\|\s|\s*\^|\s*~+\s*$|\s*Caused by|\s*During handling)/;

const MAX_BLOCK_LINES = 24;
const SCAN_LINES = 4000;
const MAX_PROBLEMS = 60;

const FILE_PATTERNS: RegExp[] = [
  // Python: File "app/main.py", line 12
  /File "([^"]+)", line (\d+)/g,
  // path:line:col, path(line,col), with or without leading ./ or /
  /((?:[A-Za-z]:|\/)?(?:[\w@.~-]+[\\/])*[\w@.-]+\.[A-Za-z][\w]{0,5})[:(](\d+)(?:[:,](\d+))?\)?/g,
];

/** Strips control sequences that survived capture. */
function clean(line: string) {
  return line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\s+$/, "");
}

function normalize(line: string) {
  return line
    .trim()
    .toLowerCase()
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\b/g, "#")
    .replace(/0x[0-9a-f]+/g, "#")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

export function findDockFileRefs(lines: readonly string[]): DockFileRef[] {
  const seen = new Set<string>();
  const refs: DockFileRef[] = [];
  for (const line of lines) {
    for (const pattern of FILE_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const path = match[1]!;
        // Versions, hosts and URLs look like files; skip the obvious ones.
        if (/^\d+(\.\d+)+$/.test(path) || /^(https?|localhost)/i.test(path)) continue;
        if (/node_modules|node:internal|<anonymous>/.test(path)) continue;
        const ref = { path, line: Number(match[2]), column: match[3] ? Number(match[3]) : null };
        const key = `${ref.path}:${ref.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        refs.push(ref);
      }
    }
  }
  return refs.slice(0, 12);
}

export function classifyDockLine(line: string): DockProblemSeverity | null {
  if (!line.trim() || ALL_CLEAR.test(line)) return null;
  if (ERROR_LINE.test(line)) return "error";
  if (WARNING_LINE.test(line)) return "warning";
  return null;
}

/**
 * Problems in `text`, newest last. Only the last few thousand lines are scanned, so a long
 * session stays cheap.
 */
export function extractDockProblems(text: string | undefined): DockProblem[] {
  if (!text) return [];
  const all = text.split("\n");
  const offset = Math.max(0, all.length - SCAN_LINES);
  const lines = all.slice(offset).map(clean);
  const byId = new Map<string, DockProblem>();
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const severity = classifyDockLine(line);
    // A continuation line is part of the block above, not a new problem.
    if (
      !severity ||
      (index > 0 && CONTINUATION.test(line) && classifyDockLine(lines[index - 1]!))
    ) {
      index++;
      continue;
    }
    const block = [line];
    let next = index + 1;
    while (next < lines.length && block.length < MAX_BLOCK_LINES) {
      const candidate = lines[next]!;
      if (CONTINUATION.test(candidate)) {
        block.push(candidate);
        next++;
        continue;
      }
      // One blank line inside a block is fine if the block keeps going.
      if (!candidate.trim() && next + 1 < lines.length && CONTINUATION.test(lines[next + 1]!)) {
        block.push(candidate);
        next++;
        continue;
      }
      break;
    }
    const id = `${severity}:${normalize(line)}`;
    const existing = byId.get(id);
    if (existing) {
      existing.count++;
      existing.lineIndex = offset + index;
      existing.lines = block;
      existing.files = findDockFileRefs(block);
      byId.delete(id);
      byId.set(id, existing);
    } else {
      byId.set(id, {
        id,
        severity,
        title: line.trim(),
        lines: block,
        files: findDockFileRefs(block),
        count: 1,
        lineIndex: offset + index,
      });
    }
    index = next;
  }
  return [...byId.values()].slice(-MAX_PROBLEMS);
}

export interface DockAgentSource {
  label: string;
  command?: string | undefined;
  cwd?: string | undefined;
  status?: string | undefined;
  exitCode?: number | null | undefined;
}

function heading(source: DockAgentSource) {
  const parts = [`From Dock · ${source.label}`];
  if (source.command) parts.push(`\`${source.command}\``);
  if (source.exitCode != null && source.exitCode !== 0)
    parts.push(`exited with ${source.exitCode}`);
  else if (source.status) parts.push(source.status);
  return parts.join(" · ");
}

function fence(lines: readonly string[]) {
  const body = lines.join("\n").replace(/\n+$/, "");
  const ticks = body.includes("```") ? "````" : "```";
  return `${ticks}text\n${body}\n${ticks}`;
}

/** One or more problems, ready to paste into an agent chat. */
export function formatDockProblemsForAgent(
  source: DockAgentSource,
  problems: readonly DockProblem[],
) {
  const sections = problems.map((problem) => {
    const repeat = problem.count > 1 ? ` (seen ${problem.count}×)` : "";
    const files = problem.files.length
      ? `\nFiles: ${problem.files.map((file) => `${file.path}:${file.line}`).join(", ")}`
      : "";
    return `${problem.severity === "error" ? "Error" : "Warning"}${repeat}:\n${fence(problem.lines)}${files}`;
  });
  return [heading(source), source.cwd ? `Working directory: ${source.cwd}` : "", ...sections]
    .filter(Boolean)
    .join("\n\n");
}

/** Selected lines of output, ready to paste into an agent chat. */
export function formatDockLinesForAgent(
  source: DockAgentSource,
  lines: readonly string[],
  note?: string,
) {
  return [
    note?.trim() ?? "",
    heading(source),
    source.cwd ? `Working directory: ${source.cwd}` : "",
    fence(lines.map(clean)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Lines in `current` that never appeared in `baseline`: what is new since the last good run. */
export function diffDockOutput(baseline: string, current: string, limit = 400) {
  const known = new Set(baseline.split("\n").map(normalize));
  return current
    .split("\n")
    .map(clean)
    .filter((line) => line.trim() && !known.has(normalize(line)))
    .slice(-limit);
}
