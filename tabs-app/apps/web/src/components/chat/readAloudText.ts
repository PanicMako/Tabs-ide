import { remarkGithubAlerts } from "@tabs/shared/markdownGithubAlerts";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

export const READ_ALOUD_SPEEDS = [0.75, 1, 1.25, 1.5] as const;
export type ReadAloudSpeed = (typeof READ_ALOUD_SPEEDS)[number];

/**
 * Scales playback speed above 1x for Apple WebKit (`0.5 + (rate - 1) * 0.5`),
 * which maps `rate` straight onto `AVSpeechUtterance.rate` (~3x steeper than linear above 0.5).
 */
export function appleSystemSpeechRate(speed: number): number {
  return speed > 1 ? 1 + (Math.min(speed, 4) - 1) / 3 : speed;
}

/** Whether `userAgent` is Apple WebKit (Safari, WKWebView, or iOS browsers), excluding Blink/GTK. */
export function isAppleWebKit(userAgent: string): boolean {
  return (
    /AppleWebKit\//i.test(userAgent) &&
    !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/i.test(userAgent) &&
    /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(userAgent)
  );
}

interface MarkdownPosition {
  readonly start: { readonly offset?: number | undefined };
  readonly end: { readonly offset?: number | undefined };
}

interface MarkdownNode {
  type: string;
  value?: string | undefined;
  url?: string | undefined;
  lang?: string | null | undefined;
  identifier?: string | undefined;
  align?: ReadonlyArray<string | null> | null | undefined;
  position?: MarkdownPosition | undefined;
  children?: MarkdownNode[] | undefined;
}

interface Run {
  text: string;
  sources: number[];
}

export interface ReadAloudBlock {
  readonly spokenStart: number;
  readonly spokenEnd: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export interface ReadAloudSpeech {
  readonly text: string;
  /** UTF-16 markdown offset for each UTF-16 unit of `text`, or `-1` for added punctuation. */
  readonly sources: ReadonlyArray<number>;
  readonly blocks: ReadonlyArray<ReadAloudBlock>;
}

export interface ReadAloudTextOptions {
  readonly skipCodeBlocks?: boolean | undefined;
}

export interface ReadAloudSelectionTarget {
  readonly text: string;
  readonly prefix?: string | undefined;
  readonly suffix?: string | undefined;
  readonly spokenOffset?: number | undefined;
}

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

const MAX_CACHED_CHARS = 100_000;
let lastParsed: { markdown: string; tree: MarkdownNode } | null = null;

function parsedReply(markdown: string): MarkdownNode {
  if (lastParsed?.markdown === markdown) return lastParsed.tree;
  const tree = parser.parse(markdown) as unknown as MarkdownNode;
  parser.runSync(tree as Parameters<typeof parser.runSync>[0], { value: markdown });
  remarkGithubAlerts()(tree as Parameters<ReturnType<typeof remarkGithubAlerts>>[0]);
  if (markdown.length <= MAX_CACHED_CHARS) {
    lastParsed = { markdown, tree };
  }
  return tree;
}

const CLOSING_GUILLEMET = /(?:[ \u00a0\u202f]*»["'”’)\]]*)?/u.source;
const CLOSING_MARKS = /["'”’“)\]）」』]*/u.source + CLOSING_GUILLEMET;
const SENTENCE_END = new RegExp(`[.!?؟۔।॥…:;。！？：；]${CLOSING_MARKS}$`, "u");
const SPACED_END = `[.!?۔।॥]${CLOSING_MARKS}`;
const CJK_END = /[。！？]["'”’）」』]?[”’）」』]*/u.source;
const ARABIC_QUESTION = /؟["'”’)\]]?[”’)\]]*/u.source + CLOSING_GUILLEMET;
const CHUNK_END = new RegExp(
  String.raw`(?:${SPACED_END}|${ARABIC_QUESTION})(?=\s)|${CJK_END}`,
  "gu",
);
const RESTART_END = new RegExp(
  String.raw`${SPACED_END}\s+|(?:${ARABIC_QUESTION}|${CJK_END})\s*|\n`,
  "gu",
);
const SPACE = /\s/;
const WORD = /[^\s。！？؟]*[。！？؟]+["'”’)\]）」』]?[”’)\]）」』]*|[^\s。！？؟]+/gu;
const PAUSE = /[,.;:!?…]/;
const HTML_BREAK = /^<\/?br[\s/>]/i;
const ADDED = -1;

const KEY_NAMES: Readonly<Record<string, string>> = {
  "⌘": "Command",
  "⌥": "Option",
  "⇧": "Shift",
  "⌃": "Control",
  "⎋": "Escape",
  "⏎": "Return",
  "↵": "Return",
  "↩": "Return",
  "⌤": "Enter",
  "⌫": "Delete",
  "⌦": "Forward Delete",
  "⇥": "Tab",
  "⇪": "Caps Lock",
  "⇞": "Page Up",
  "⇟": "Page Down",
  "↑": "Up",
  "↓": "Down",
  "←": "Left",
  "→": "Right",
};
// Arrows are only spoken as keys after a modifier so prose like "a → b" stays natural.
const KEYS = /[⌘⌥⇧⌃]+[↑↓←→]?|[⎋⏎↵⌤⌫⌦⇥⇪⇞⇟]|↩(?!\uFE0F)/gu;
const WEB_URL =
  /^https?:\/\/(?:[^@/?#]*@)?(\[[0-9a-f.]*:[0-9a-f:.]*\]|[^/?#:[\]]+)(?::\d*)?(\/[^?#]*)?([?#].*)?$/i;
const SHORT_URL = 32;

const added = (text: string): Run => ({ text, sources: Array.from(text, () => ADDED) });
const padded = (run: Run): Run => concat([added(" "), run, added(" ")]);

function concat(runs: ReadonlyArray<Run>): Run {
  return {
    text: runs.map((run) => run.text).join(""),
    sources: runs.flatMap((run) => run.sources),
  };
}

function trimRun(run: Run): Run {
  let start = 0;
  let end = run.text.length;
  while (start < end && SPACE.test(run.text.charAt(start))) start++;
  while (end > start && SPACE.test(run.text.charAt(end - 1))) end--;
  return { text: run.text.slice(start, end), sources: run.sources.slice(start, end) };
}

function spreadOver(value: string, start: number, end: number): Run {
  const span = Math.max(end - start, 1);
  return {
    text: value,
    sources: Array.from(
      { length: value.length },
      (_, index) => start + Math.floor((index * span) / Math.max(value.length, 1)),
    ),
  };
}

function spread(value: string, node: MarkdownNode): Run {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined ? added(value) : spreadOver(value, start, end);
}

function located(markdown: string, value: string, node: MarkdownNode): Run {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return added(value);
  const at = markdown.slice(start, end) === value ? start : markdown.indexOf(value, start);
  if (at !== -1 && at + value.length <= end) {
    return { text: value, sources: Array.from({ length: value.length }, (_, index) => at + index) };
  }
  return spreadOver(value, start, end);
}

function sayKeys(keys: string): string {
  return Array.from(keys, (key) => KEY_NAMES[key] ?? key).join(" ");
}

function replaceKeysInRun(run: Run): Run {
  const parts: Run[] = [];
  let from = 0;
  for (const match of run.text.matchAll(KEYS)) {
    const index = match.index;
    const raw = match[0];
    const said = sayKeys(raw);
    const sources = run.sources.slice(index, index + raw.length);
    parts.push(
      { text: run.text.slice(from, index), sources: run.sources.slice(from, index) },
      padded({
        text: said,
        sources: Array.from(
          said,
          (_, offset) => sources[Math.floor((offset * sources.length) / said.length)] ?? ADDED,
        ),
      }),
    );
    from = index + raw.length;
  }
  if (parts.length === 0) return run;
  parts.push({ text: run.text.slice(from), sources: run.sources.slice(from) });
  return concat(parts);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sourceControlPlace(host: string, path: ReadonlyArray<string>): string | undefined {
  const site = host === "github.com" ? "GitHub" : host === "gitlab.com" ? "GitLab" : undefined;
  if (!site || path.length === 0) return undefined;
  const dash = site === "GitLab" ? path.indexOf("-") : -1;
  const project = dash > 0 ? path.slice(0, dash) : site === "GitLab" ? path : path.slice(0, 2);
  const [kind, id, ...rest] = dash > 0 ? path.slice(dash + 1) : path.slice(project.length);
  const repo = project.at(-1);
  if (!repo) return undefined;
  if (kind === "pull" && id) return `${repo} pull request ${id}`;
  if (kind === "merge_requests" && id) return `${repo} merge request ${id}`;
  if (kind === "issues" && id) return `${repo} issue ${id}`;
  if (kind === "commit" && id) return `${repo} commit ${id.slice(0, 7)}`;
  const file = rest.at(-1);
  if (kind === "blob" && file) {
    return `${safeDecode(file).replace(/\p{Cc}+/gu, " ")} in ${repo}`;
  }
  return `${repo} on ${site}`;
}

function spokenUrl(href: string): string {
  const match = WEB_URL.exec(href);
  if (!match?.[1]) return href;
  const host = match[1].toLowerCase().replace(/^www\./, "");
  const path = (match[2] ?? "").split("/").filter(Boolean);
  const place = sourceControlPlace(host, path);
  if (place) return place;
  const [segment] = path;
  if (match[3] || !segment || path.length > 1 || `${host}/${segment}`.length > SHORT_URL) {
    return host;
  }
  return `${host}/${safeDecode(segment).replace(/\p{Cc}+/gu, " ")}`;
}

function nodeText(node: MarkdownNode): string {
  if (node.children) return node.children.map(nodeText).join("");
  return node.value ?? "";
}

function collectLinkDefinitions(tree: MarkdownNode): Map<string, string> {
  const definitions = new Map<string, string>();
  const visit = (node: MarkdownNode) => {
    if (node.type === "definition" && node.identifier && node.url) {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
      return;
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  return definitions;
}

function collectVisibleFootnotes(tree: MarkdownNode): Set<MarkdownNode> {
  const notes = new Map<string, { node: MarkdownNode; refs: Set<string> }>();
  const visit = (node: MarkdownNode, refs: Set<string>) => {
    if (node.type === "footnoteReference" && node.identifier) {
      refs.add(node.identifier);
    } else if (node.type === "footnoteDefinition" && node.identifier) {
      const nested = new Set<string>();
      if (!notes.has(node.identifier)) notes.set(node.identifier, { node, refs: nested });
      node.children?.forEach((child) => visit(child, nested));
    } else if (node.type === "table") {
      const columnLimit = node.align?.length || undefined;
      for (const row of node.children ?? []) {
        const cells = columnLimit
          ? (row.children ?? []).slice(0, columnLimit)
          : (row.children ?? []);
        for (const cell of cells) visit(cell, refs);
      }
    } else {
      node.children?.forEach((child) => visit(child, refs));
    }
  };
  const refs = new Set<string>();
  visit(tree, refs);
  const visible = new Set<MarkdownNode>();
  // Set iteration visits newly added nested references once, even across cycles.
  for (const id of refs) {
    const note = notes.get(id);
    if (!note) continue;
    visible.add(note.node);
    for (const nested of note.refs) refs.add(nested);
  }
  return visible;
}

/**
 * Extracts clean, locally speakable plain text from assistant markdown.
 * Never fetches URLs or sends content outside the browser.
 */
export function readAloudSpeech(
  markdown: string,
  options: ReadAloudTextOptions = {},
): ReadAloudSpeech {
  const skipCodeBlocks = options.skipCodeBlocks ?? true;
  let text = "";
  const sources: number[] = [];
  const blocks: ReadAloudBlock[] = [];

  const push = (run: Run) => {
    text += run.text;
    for (const source of run.sources) sources.push(source);
  };

  const speak = (run: Run, node: MarkdownNode) => {
    let spokenStart: number | null = null;
    let lineStart = 0;
    while (lineStart <= run.text.length) {
      const newline = run.text.indexOf("\n", lineStart);
      const lineEnd = newline === -1 ? run.text.length : newline;
      const line: Run = { text: "", sources: [] };
      for (let index = lineStart; index < lineEnd; index++) {
        const character = run.text.charAt(index);
        const isSpace = SPACE.test(character);
        if (isSpace && line.text.endsWith(" ")) {
          const source = run.sources[index] ?? ADDED;
          if (source !== ADDED) line.sources[line.sources.length - 1] = source;
          continue;
        }
        const next = index + 1 < lineEnd ? run.text.charAt(index + 1) : " ";
        const ownSpace = line.sources.at(-1) !== ADDED || PAUSE.test(line.text.at(-2) ?? "");
        if (PAUSE.test(character) && SPACE.test(next) && line.text.endsWith(" ") && !ownSpace) {
          line.text = line.text.slice(0, -1);
          line.sources.pop();
        }
        line.text += isSpace ? " " : character;
        line.sources.push(run.sources[index] ?? ADDED);
      }
      const sentence = trimRun(line);
      if (sentence.text) {
        if (text) push(added("\n"));
        spokenStart ??= text.length;
        push(sentence);
        if (!SENTENCE_END.test(sentence.text)) push(added("."));
      }
      lineStart = lineEnd + 1;
    }
    const sourceStart = node.position?.start.offset;
    const sourceEnd = node.position?.end.offset;
    if (spokenStart !== null && sourceStart !== undefined && sourceEnd !== undefined) {
      blocks.push({ spokenStart, spokenEnd: text.length, sourceStart, sourceEnd });
    }
  };

  const tree = parsedReply(markdown);
  const footnotes = markdown.includes("[^") ? collectVisibleFootnotes(tree) : undefined;
  const definitions = markdown.includes("]:") ? collectLinkDefinitions(tree) : undefined;

  const inline = (node: MarkdownNode): Run => {
    if (node.type === "break" || (node.type === "html" && HTML_BREAK.test(node.value ?? ""))) {
      return added("\n");
    }
    if (node.type === "html" || node.type === "image" || node.type === "imageReference") {
      return added("");
    }
    const url =
      node.type === "link"
        ? node.url
        : node.type === "linkReference" && node.identifier
          ? definitions?.get(node.identifier)
          : undefined;
    if (url !== undefined) {
      const label = nodeText(node);
      const isBare =
        WEB_URL.test(url) && [label, `http://${label}`, `https://${label}`].includes(url);
      if (isBare) {
        return padded(spread(spokenUrl(url), node));
      }
    }
    if (node.children) {
      return concat(node.children.map(inline));
    }
    if (node.type === "text" || node.type === "inlineCode") {
      return replaceKeysInRun(located(markdown, node.value ?? "", node));
    }
    return node.value !== undefined ? located(markdown, node.value, node) : added("");
  };

  const block = (node: MarkdownNode, visible = true) => {
    if (node.type === "footnoteDefinition") {
      const shown = footnotes?.has(node) ?? false;
      node.children?.forEach((child) => block(child, shown));
    } else if (!visible) {
      node.children?.forEach((child) => block(child, false));
    } else if (node.type === "paragraph" || node.type === "heading") {
      speak(inline(node), node);
    } else if (node.type === "table") {
      const columnLimit = node.align?.length || undefined;
      for (const row of node.children ?? []) {
        const cells = columnLimit
          ? (row.children ?? []).slice(0, columnLimit)
          : (row.children ?? []);
        const runs = cells.map((cell) => trimRun(inline(cell))).filter((cell) => cell.text);
        speak(concat(runs.flatMap((cell, index) => (index ? [added(", "), cell] : [cell]))), row);
      }
    } else if (node.type === "code") {
      if (!skipCodeBlocks && node.lang !== "mermaid") {
        speak(located(markdown, node.value ?? "", node), node);
      }
    } else if (node.type !== "html" && node.type !== "definition" && node.children) {
      for (const child of node.children) block(child);
    }
  };

  block(tree);
  return { text, sources, blocks };
}

export function readAloudText(markdown: string, options?: ReadAloudTextOptions): string {
  return readAloudSpeech(markdown, options).text;
}

/** Normalizes user-selected display text into clean locally speakable text. */
export function prepareSelectionSpeechText(text: string): string {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const collapsed = line.replace(/\s+/g, " ").trim();
      if (!collapsed) return "";
      const withKeys = collapsed
        .replace(KEYS, (match) => ` ${sayKeys(match)} `)
        .replace(/\s+/g, " ")
        .trim();
      return withKeys;
    })
    .filter(Boolean)
    .join("\n");
  return normalized.trim();
}

/** Splits text at sentence ends below `limit`; `start` is each piece's UTF-16 offset in `text`. */
export function splitReadAloudSpans(
  text: string,
  limit = 3500,
): Array<{ readonly start: number; readonly text: string }> {
  const spans: Array<{ readonly start: number; readonly text: string }> = [];
  let rest = text.trim();
  let offset = text.length - text.trimStart().length;
  while (rest.length > limit) {
    const part = rest.slice(0, limit);
    let at = 0;
    for (const match of rest.slice(0, limit + 1).matchAll(CHUNK_END)) {
      const end = match.index + match[0].length;
      if (end <= limit) at = end;
    }
    if (!at) at = part.lastIndexOf(" ");
    if (at <= 0) at = limit;
    if (/[\uD800-\uDBFF]/.test(rest[at - 1] ?? "")) at--;
    spans.push({ start: offset, text: rest.slice(0, at).trim() });
    const next = rest.slice(at);
    rest = next.trim();
    offset += at + next.length - next.trimStart().length;
  }
  if (rest) spans.push({ start: offset, text: rest });
  return spans;
}

const MAX_LEAD_IN = 400;

/** Start of the sentence holding `at`, unless that sentence runs too long before it. */
export function readAloudSentenceStart(text: string, at: number): number {
  const prefix = text.slice(0, at);
  RESTART_END.lastIndex = 0;
  let start = 0;
  while (RESTART_END.test(prefix)) start = RESTART_END.lastIndex;
  return at - start > MAX_LEAD_IN ? at : start;
}

/** Where each sentence of `text` ends, after the space that follows it; the last is `text.length`. */
export function readAloudSentenceEnds(text: string): number[] {
  const ends: number[] = [];
  for (const match of text.matchAll(RESTART_END)) {
    const end = match.index + match[0].length;
    if (end < text.length && text.slice(ends.at(-1) ?? 0, end).trim()) ends.push(end);
  }
  return [...ends, text.length];
}

/** The word of `text` that holds `index`, such as a speech boundary. */
export function spokenWordAt(text: string, index: number): { start: number; end: number } {
  let at = Math.max(0, Math.min(index, text.length));
  while (at < text.length && SPACE.test(text.charAt(at))) at++;
  let start = at;
  let end = at;
  while (start > 0 && !SPACE.test(text.charAt(start - 1))) start--;
  while (end < text.length && !SPACE.test(text.charAt(end))) end++;
  for (const word of text.slice(start, end).matchAll(WORD)) {
    if (start + word.index + word[0].length > at) {
      return { start: start + word.index, end: start + word.index + word[0].length };
    }
  }
  return { start, end };
}

function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function mapNormalizedOffsetToRaw(text: string, normalizedOffset: number): number {
  const leading = text.length - text.trimStart().length;
  let offset = 0;
  const trimmed = text.slice(leading);
  for (const match of trimmed.matchAll(/\s+|\S+/g)) {
    const isWhitespace = /\s/.test(match[0][0] ?? "");
    const length = isWhitespace ? 1 : match[0].length;
    if (normalizedOffset <= offset + length) {
      return (
        leading +
        match.index +
        (isWhitespace && normalizedOffset > offset ? match[0].length : normalizedOffset - offset)
      );
    }
    offset += length;
  }
  return text.length;
}

function findBestNormalizedMatch(
  haystack: string,
  needle: string,
  prefix: string,
  suffix: string,
): number | null {
  if (!needle) return null;
  let firstMatch: number | null = null;
  let bestScore = -1;
  let bestIndex: number | null = null;
  for (
    let start = haystack.indexOf(needle);
    start !== -1;
    start = haystack.indexOf(needle, start + 1)
  ) {
    firstMatch ??= start;
    const before = haystack.slice(Math.max(0, start - prefix.length), start);
    const after = haystack.slice(start + needle.length, start + needle.length + suffix.length);
    let score = 0;
    if (prefix && before === prefix) score += 2;
    else if (prefix && before.endsWith(prefix.slice(-Math.min(12, prefix.length)))) score += 1;
    if (suffix && after === suffix) score += 2;
    else if (suffix && after.startsWith(suffix.slice(0, Math.min(12, suffix.length)))) score += 1;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = start;
    }
  }
  return bestScore > 0 ? bestIndex : firstMatch;
}

/**
 * Resolves a DOM text selection to the starting UTF-16 word offset in prepared `speechText`.
 * Uses `prefix`/`suffix` context to disambiguate repeated quotes, and falls back to the
 * opening words when the selection spans formatting or skipped blocks.
 */
export function findReadAloudSelectionStart(
  speechText: string,
  selection: ReadAloudSelectionTarget,
): number | null {
  if (!speechText.trim()) return null;
  if (selection.spokenOffset !== undefined && Number.isFinite(selection.spokenOffset)) {
    const clamped = Math.max(0, Math.min(speechText.length, Math.floor(selection.spokenOffset)));
    return spokenWordAt(speechText, clamped).start;
  }
  const normalizedSpeech = normalizeForMatch(speechText);
  const normalizedQuery = normalizeForMatch(selection.text);
  if (!normalizedQuery) return null;
  const prefix = selection.prefix ? normalizeForMatch(selection.prefix) : "";
  const suffix = selection.suffix ? normalizeForMatch(selection.suffix) : "";

  let matchIndex = findBestNormalizedMatch(normalizedSpeech, normalizedQuery, prefix, suffix);
  if (matchIndex === null) {
    // Selection may cross a skipped code block or added sentence punctuation; try longest opening words first.
    const words = normalizedQuery.split(" ").filter(Boolean);
    for (let count = Math.min(words.length - 1, 8); count >= 1; count--) {
      const head = words.slice(0, count).join(" ");
      matchIndex = findBestNormalizedMatch(normalizedSpeech, head, prefix, "");
      if (matchIndex !== null) break;
    }
  }
  if (matchIndex === null) return null;
  const rawOffset = mapNormalizedOffsetToRaw(speechText, matchIndex);
  return spokenWordAt(speechText, rawOffset).start;
}
