import type { IBuffer, IBufferLine, IBufferRange } from "@xterm/xterm";
import {
  resolveMarkdownFileLinkTarget,
  resolvePathLinkTarget,
} from "@tabs/shared/markdownFileLinks";
import { isMacPlatform } from "./lib/utils";

export type TerminalLinkKind = "url" | "path";

export interface TerminalLinkMatch {
  kind: TerminalLinkKind;
  text: string;
  start: number;
  end: number;
}

const URL_PATTERN = /https?:\/\/[^\s"'\x60<>]+/gi;
const FILE_URL_PATTERN = /file:\/\/[^\s"'\x60<>()]+/gi;
// Unicode filenames and route groups such as (home) and [[...slug]].
const WORD = String.raw`\p{L}\p{M}\p{N}_\u200C\u200D`;
const PATH_START = String.raw`[${WORD}.~@$+\-]`;
const TOKEN_START = String.raw`(?<![${WORD}.~@$+\-/\\])`;
const ROUTE_PART = String.raw`(?:\[{1,2}[${WORD}.\-]+\]{1,2}(?=[${WORD}./\\\-])|\([${WORD}.\-]+\)(?=[/\\]))`;
const PATH_CHAR = String.raw`(?:[${WORD}.~@$+\-#=%]|${ROUTE_PART})`;
const POSITION_AFTER_PATH = /^(?:\((\d+)(?:[,:] ?(\d+))?\)|["'\x60]?[,:]?(?: on)? line (\d+)\b)/u;
const FILE_PATH_PATTERN = new RegExp(
  String.raw`${TOKEN_START}${ROUTE_PART}?(?:(?:[A-Za-z]:|${PATH_START}+)?(?:[/\\]{1,2}${PATH_CHAR}+)+|${PATH_START}*\.\p{L}[${WORD}]*(?=:\d|\(\d+[,:)]|["\x27\x60]?[,:]?(?: on)? line \d))(?::\d+){0,2}`,
  "gu",
);
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?]+$/;
const MAX_WRAPPED_LINK_ROWS = 16;

function trimClosingDelimiters(value: string): string {
  let output = value.replace(TRAILING_PUNCTUATION_PATTERN, "");
  if (output.length === 0) return output;

  const trimUnbalanced = (open: string, close: string) => {
    while (output.endsWith(close)) {
      const opens = output.split(open).length - 1;
      const closes = output.split(close).length - 1;
      if (opens >= closes) return;
      output = output.slice(0, -1);
    }
  };

  trimUnbalanced("(", ")");
  trimUnbalanced("[", "]");
  trimUnbalanced("{", "}");
  return output;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  pattern: RegExp,
  existing: TerminalLinkMatch[],
): TerminalLinkMatch[] {
  const matches: TerminalLinkMatch[] = [];
  pattern.lastIndex = 0;

  for (const rawMatch of line.matchAll(pattern)) {
    const raw = rawMatch[0];
    const start = rawMatch.index ?? -1;
    if (start < 0 || raw.length === 0) continue;

    const trimmed = kind === "path" && /[/\\]\.{1,2}$/.test(raw) ? raw : trimClosingDelimiters(raw);
    if (trimmed.length === 0) continue;
    if (kind === "path" && /^https?:\/\//i.test(trimmed)) continue;

    const end = start + trimmed.length;
    const position =
      pattern === FILE_PATH_PATTERN && !/:\d+$/.test(trimmed)
        ? POSITION_AFTER_PATH.exec(line.slice(end))
        : null;
    const row = position?.[1] ?? position?.[3];
    const column = position?.[2];
    const candidate: TerminalLinkMatch = {
      kind,
      text: row ? `${trimmed}:${row}${column ? `:${column}` : ""}` : trimmed,
      start,
      end,
    };

    const collides = existing.some((other) => overlaps(candidate, other));
    if (collides) continue;

    matches.push(candidate);
  }

  return matches;
}

export function extractTerminalLinks(line: string): TerminalLinkMatch[] {
  const urlMatches = collectMatches(line, "url", URL_PATTERN, []);
  const fileUrls = collectMatches(line, "path", FILE_URL_PATTERN, urlMatches);
  const pathMatches = collectMatches(line, "path", FILE_PATH_PATTERN, [...urlMatches, ...fileUrls]);
  return [...urlMatches, ...fileUrls, ...pathMatches].toSorted((a, b) => a.start - b.start);
}

export function resolveTerminalPathLinkTarget(text: string, cwd: string): string | null {
  if (!/^file:\/\//i.test(text)) return resolvePathLinkTarget(text, cwd);
  const url = URL.parse(text);
  // A file URI can name a different host. Only local-form URIs use this terminal's editor.
  if (!url || url.hostname !== "" || url.username || url.password) return null;
  const position = url.hash ? null : /:(\d+)(?::(\d+))?$/.exec(url.pathname);
  if (position) {
    url.pathname = url.pathname.slice(0, -position[0].length);
    url.hash = `L${position[1]}${position[2] ? `C${position[2]}` : ""}`;
  }
  return resolveMarkdownFileLinkTarget(url.href, cwd);
}

function cellAtTextOffset(
  line: IBufferLine,
  offset: number,
  cols: number,
  buffer: Pick<IBuffer, "getNullCell">,
  end: boolean,
): number {
  const cell = buffer.getNullCell();
  for (let column = 0; column < cols; ) {
    const value = line.getCell(column, cell);
    const width = value?.getWidth() || 1;
    offset -= value?.getChars().length || 1;
    if (offset < 0) return column + (end ? width : 1);
    column += width;
  }
  return cols;
}

/** Returns complete links intersecting one physical row, in xterm cell coordinates. */
export function collectTerminalBufferLinks(
  buffer: Pick<IBuffer, "getLine" | "getNullCell">,
  bufferLineNumber: number,
  cols: number,
): ReadonlyArray<TerminalLinkMatch & { range: IBufferRange }> {
  let first = bufferLineNumber;
  let line = buffer.getLine(first - 1);
  while (line?.isWrapped && bufferLineNumber - first < MAX_WRAPPED_LINK_ROWS) {
    first--;
    line = buffer.getLine(first - 1);
  }
  if (!line || line.isWrapped) return [];

  const rows: Array<{ line: IBufferLine; y: number; start: number; text: string }> = [];
  let text = "";
  for (let y = first; ; y++) {
    const next = buffer.getLine(y);
    const rowText = line.translateToString(!next?.isWrapped, 0, cols);
    rows.push({ line, y, start: text.length, text: rowText });
    text += rowText;
    if (!next?.isWrapped) break;
    // Avoid activating a link from a partial or unbounded logical line.
    if (rows.length === MAX_WRAPPED_LINK_ROWS) return [];
    line = next;
  }
  const anchor = rows[bufferLineNumber - first];
  if (!anchor) return [];

  const coordinate = (offset: number, end: boolean) => {
    const row = rows.find((row) => row.start <= offset && offset < row.start + row.text.length)!;
    const inRow = offset - row.start;
    const x = /[^\x00-\x7F]/.test(row.text)
      ? cellAtTextOffset(row.line, inRow, cols, buffer, end)
      : inRow + 1;
    return { x, y: row.y };
  };
  return extractTerminalLinks(text)
    .filter((match) => match.start < anchor.start + anchor.text.length && anchor.start < match.end)
    .map((match) => ({
      ...match,
      range: { start: coordinate(match.start, false), end: coordinate(match.end - 1, true) },
    }));
}

export function isTerminalLinkActivation(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
): boolean {
  if (platform.length === 0) return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export { resolvePathLinkTarget };
