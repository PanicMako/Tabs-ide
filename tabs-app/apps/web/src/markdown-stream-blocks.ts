import { fileBasename, splitFilePathPosition } from "@tabs/shared/filePathDisplay";
import { filePreviewKind } from "@tabs/shared/filePreview";
import { resolveMarkdownFileLinkTarget } from "@tabs/shared/markdownFileLinks";
import { isNetworkPath } from "@tabs/shared/path";

// GitHub keeps Ruby's \p{Word} (UTS #18 \w), spaces and hyphens.
export function githubHeadingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control} -]/gu, "")
    .replace(/ /g, "-");
}

// Footnotes, container directives and display math can tie blocks together.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?::::|\$\$|\\\[)|\[\^/m;
// So can a raw HTML block, which is only code when a fence holds it.
const HTML_BLOCK_PATTERN = /^ {0,3}<[A-Za-z!?/]/m;
// Link definitions apply document-wide, even inside quotes or list items and with multiline labels.
const REFERENCE_DEFINITION_PATTERN =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m;
// A backtick fence's info string cannot contain a backtick, so "```a``` is inline" is a code span.
// A fence inside a list can also open on the marker line or past column three.
const FENCE_PATTERN = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?![^`\n]*`)|~{3,})/;
// Raw HTML that closes or scopes a paragraph can stay open past the next blank line.
const UNCLOSED_HTML_PATTERN =
  /<(?:address|applet|article|aside|blockquote|button|caption|center|d[dlt]|details|dialog|dir|div|fieldset|fig(?:caption|ure)|footer|form|h[1-6]|header|hgroup|hr|li|listing|main|marquee|menu|nav|object|ol|p|plaintext|pre|search|section|summary|t[dh]|table|template|ul|xmp)(?![\w:-])/i;
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// After a blank line these still continue the previous block: a list item or indented content.
const LIST_ITEM_PATTERN = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const continuesBlock = (line: string) => /^[ \t]/.test(line) || LIST_ITEM_PATTERN.test(line);
// Claude insight fences render as one callout, so they stay in one block until the closing rule.
const INSIGHT_OPEN_PATTERN = /^( {0,3})(`?)★ Insight[ \t]+─{3,}\2[ \t]*$/u;
const INSIGHT_CLOSE_PATTERN = /^( {0,3})(`?)─{3,}\2[ \t]*$/u;
const isSpaceOrTab = (line: string, index: number) => line[index] === " " || line[index] === "\t";
const isDigit = (line: string, index: number) => line[index]! >= "0" && line[index]! <= "9";

// The text of an ATX heading, also inside a list item or blockquote. Scanned by hand: as one
// pattern, the padding and the closing hashes claim the same spaces and a long line backtracks.
function atxHeadingText(line: string): string | undefined {
  if (/[\r\u2028\u2029]/.test(line)) return undefined;
  let start = 0;
  for (;;) {
    let index = start;
    while (isSpaceOrTab(line, index)) index += 1;
    let markerEnd = index;
    if (line[index] === ">") markerEnd = index + 1;
    else if ("-*+".includes(line[index] ?? "_")) markerEnd = index + 1;
    else {
      while (markerEnd - index < 10 && isDigit(line, markerEnd)) markerEnd += 1;
      const digits = markerEnd - index;
      const delimited = line[markerEnd] === "." || line[markerEnd] === ")";
      markerEnd = digits >= 1 && digits <= 9 && delimited ? markerEnd + 1 : index;
    }
    if (markerEnd === index || (line[index] !== ">" && !isSpaceOrTab(line, markerEnd))) {
      start = index;
      break;
    }
    start = markerEnd;
  }
  let hashesEnd = start;
  while (line[hashesEnd] === "#") hashesEnd += 1;
  const level = hashesEnd - start;
  if (level < 1 || level > 6 || !isSpaceOrTab(line, hashesEnd)) return undefined;
  let textStart = hashesEnd;
  while (isSpaceOrTab(line, textStart)) textStart += 1;
  let textEnd = line.length;
  while (textEnd > textStart && isSpaceOrTab(line, textEnd - 1)) textEnd -= 1;
  let closingStart = textEnd;
  while (closingStart > textStart && line[closingStart - 1] === "#") closingStart -= 1;
  if (closingStart < textEnd && closingStart > textStart && isSpaceOrTab(line, closingStart - 1)) {
    textEnd = closingStart - 1;
    while (textEnd > textStart && isSpaceOrTab(line, textEnd - 1)) textEnd -= 1;
  }
  return textStart < textEnd ? line.slice(textStart, textEnd) : undefined;
}

// Setext headings may span a paragraph and containers, so leave their parsing to the renderer.
const SETEXT_UNDERLINE_PATTERN =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*(?:=+|-+)[ \t]*$/;
// Inline HTML with an id attribute can renumber heading slugs across blocks.
const HTML_ID_PATTERN =
  /<[a-z][a-z0-9-]*[\t\n\f\r /](?:"[^"]*"|'[^']*'|[^<>"'])*(?<=[\t\n\f\r "'/])id[\t\n\f\r ]*=/i;
const HTML_ID_ATTR = /(?:^|[\t\f\r "'/>])id[\t\n\f\r ]*=/i;
const HTML_ID_LINE_END = /(?:^|[\t\f\r "'/>])id[\t\f\r ]*$/i;
const HTML_EQUALS_LINE_START = /^(?:[ \t]*>)*[\t\f\r ]*=/;
const QUOTE_MARKERS_PATTERN = /^(?:[ \t]*>)+/gm;

// The finished blocks of a streamed reply, so the next chunk only rescans from the last block start.
interface StreamBlockCheckpoint {
  readonly prefix: string;
  readonly finishedBlocks: ReadonlyArray<string>;
  readonly headingKeys: ReadonlySet<string>;
  readonly hadFormattedHeading: boolean;
  readonly mayHaveHtml: boolean;
  readonly mayHaveHtmlId: boolean;
}

const MAX_CACHED_STREAMS = 8;
const MAX_CACHED_PREFIX_CHARS = 512_000;
const EMPTY_FINISHED_BLOCKS: ReadonlyArray<string> = [];
const EMPTY_HEADING_KEYS: ReadonlySet<string> = new Set();
const streamCheckpoints: Array<StreamBlockCheckpoint> = [];
let cachedPrefixChars = 0;

export interface MarkdownStreamBlocks {
  /** Completed prefix blocks; keeps its array identity across ticks until another block closes. */
  readonly finished: ReadonlyArray<string>;
  /** Character offset where `tail` begins in the full text. */
  readonly finishedLength: number;
  /** The active tail block still receiving streamed text. */
  readonly tail: string;
}

function saveStreamCheckpoint(replacedIndex: number, next: StreamBlockCheckpoint) {
  if (replacedIndex !== -1) {
    cachedPrefixChars -= streamCheckpoints.splice(replacedIndex, 1)[0]!.prefix.length;
  }
  if (next.prefix.length > MAX_CACHED_PREFIX_CHARS) return;
  while (
    streamCheckpoints.length >= MAX_CACHED_STREAMS ||
    cachedPrefixChars + next.prefix.length > MAX_CACHED_PREFIX_CHARS
  ) {
    cachedPrefixChars -= streamCheckpoints.shift()!.prefix.length;
  }
  streamCheckpoints.push(next);
  cachedPrefixChars += next.prefix.length;
}

// An odd run of backslashes escapes one backtick of an opening run; a closing run is never escaped.
function stripCodeSpans(line: string): string {
  const runEndByLength = new Map<number, number>();
  const spanEndByOpen = new Map<number, number>();
  for (const { 0: ticks, index } of Array.from(line.matchAll(/`+/g)).reverse()) {
    let slashes = 0;
    while (line[index - slashes - 1] === "\\") slashes++;
    const open = index + (slashes % 2);
    const spanEnd = runEndByLength.get(index + ticks.length - open);
    if (spanEnd !== undefined) spanEndByOpen.set(open, spanEnd);
    runEndByLength.set(ticks.length, index + ticks.length);
  }
  let kept = "";
  let from = 0;
  for (const [open, spanEnd] of Array.from(spanEndByOpen).reverse()) {
    if (open < from) continue;
    kept += line.slice(from, open);
    from = spanEnd;
  }
  return kept + line.slice(from);
}

interface ScanResult {
  readonly blocks: MarkdownStreamBlocks;
  readonly checkpoint: StreamBlockCheckpoint | null;
}

function scanMarkdownBlocks(text: string, base: StreamBlockCheckpoint | null): ScanResult | null {
  const startOffset = base?.prefix.length ?? 0;
  const source = startOffset === 0 ? text : text.slice(startOffset);
  // remark-parse strips a leading BOM before recognizing the first heading.
  if (
    (startOffset === 0 && source.startsWith("\ufeff")) ||
    source.includes("\r") ||
    DOCUMENT_WIDE_SYNTAX.test(source) ||
    REFERENCE_DEFINITION_PATTERN.test(source)
  ) {
    return null;
  }

  let finishedBlocks: Array<string> | null = null;
  let blockStart = 0;
  let lineStart = 0;
  const hasFences = source.includes("```") || source.includes("~~~");
  let fence: string | null = null;
  let fenceIndent = 0;
  let list: "item" | "fence" | null = null;
  let afterBlankLine = false;
  let insightIndent: string | null = null;
  let headingKeys: Set<string> | null = null;
  let hadFormattedHeading = base?.hadFormattedHeading ?? false;
  let checkpointStart = 0;
  let checkpointHadFormattedHeading = hadFormattedHeading;
  // Whether a "<" sits outside code fences, where it may be raw HTML.
  let mayHaveHtml = base?.mayHaveHtml ?? false;
  let checkpointMayHaveHtml = mayHaveHtml;
  let mayHaveHtmlId = base?.mayHaveHtmlId ?? false;
  let checkpointMayHaveHtmlId = mayHaveHtmlId;
  const keysSinceCheckpoint: Array<string> = [];

  const getClonedHeadingKeys = (): Set<string> | null => headingKeys;
  const hasHtmlId = (value: string) =>
    HTML_ID_PATTERN.test(stripCodeSpans(value).replace(QUOTE_MARKERS_PATTERN, ""));

  const needsWholeHeading = (headingText: string | undefined) => {
    if (headingText === undefined) return false;
    // Simple code and bold identifiers keep the same slug because it drops backticks and stars.
    const remainingSyntax = headingText.replace(/`[\w.-]+`|\*\*[a-zA-Z0-9.-]+\*\*/g, "x");
    if (remainingSyntax !== headingText) hadFormattedHeading = true;
    if (/[`*_~[\]<&\\!$]|:(?!\s|$)/.test(remainingSyntax)) return true;
    const key = githubHeadingSlug(headingText);
    if (!key) return false;
    if (headingKeys !== null ? headingKeys.has(key) : base?.headingKeys.has(key) === true) {
      return true;
    }
    if (headingKeys === null) {
      headingKeys = base ? new Set(base.headingKeys) : new Set();
    }
    headingKeys.add(key);
    keysSinceCheckpoint.push(key);
    return false;
  };
  const headingNeedsWholeDocument = (line: string, mayUnderline = true) =>
    (mayUnderline && SETEXT_UNDERLINE_PATTERN.test(line)) ||
    needsWholeHeading(atxHeadingText(line));
  // Only a line right after paragraph text can underline it; elsewhere "---" is a thematic break.
  let afterContentLine = false;
  // A code span can wrap lines, so raw HTML a line's spans seem to hide is rechecked per paragraph.
  let paragraphStart = 0;
  let paragraphHasHtml = false;
  let paragraphHasTag = false;
  let paragraphHasId = false;
  let paragraphEndsWithId = false;
  let inCode = false;
  let previousLine = "";
  for (const line of source.split("\n")) {
    const match: RegExpExecArray | null =
      hasFences && (!fence || line.includes(fence)) ? FENCE_PATTERN.exec(line) : null;
    const opener: string | undefined = match && /^ {0,3}$/.test(match[1]!) ? match[2] : undefined;
    // An insight's fences are left to the renderer, which quotes them.
    const isFencedCode = fence !== null && insightIndent === null;
    const mayUnderline = afterContentLine;
    afterContentLine = false;
    if (fence !== null) {
      const closer =
        match &&
        match[2]!.startsWith(fence) &&
        BLANK_LINE_PATTERN.test(match[1]!) &&
        BLANK_LINE_PATTERN.test(line.slice(match[0].length));
      // The scan doesn't track list depth. An indented fence can be a closer
      // for a missed opener, or end at a deeper closer or an outdent.
      if (
        (fenceIndent > 0 && /^ *[^ \t]/.test(line.slice(0, fenceIndent))) ||
        (fenceIndent >= 2 && (list === "fence" || (list === "item" && closer && !opener)))
      ) {
        const rest = source.slice(lineStart);
        if (HTML_BLOCK_PATTERN.test(rest) || UNCLOSED_HTML_PATTERN.test(rest)) return null;
        mayHaveHtml ||= rest.includes("<");
        mayHaveHtmlId ||= HTML_ID_PATTERN.test(rest.replace(QUOTE_MARKERS_PATTERN, ""));
        for (const restLine of rest.split("\n")) {
          if (headingNeedsWholeDocument(restLine)) return null;
        }
        break;
      }
      if (opener && closer) fence = null;
    } else if (insightIndent !== null && INSIGHT_CLOSE_PATTERN.exec(line)?.[1] === insightIndent) {
      insightIndent = null;
      afterBlankLine = false;
    } else if (BLANK_LINE_PATTERN.test(line)) {
      afterBlankLine = true;
    } else {
      if (
        afterBlankLine &&
        insightIndent === null &&
        lineStart > blockStart &&
        !continuesBlock(line) &&
        // A block starting with a BOM would treat it as the document's leading one.
        !line.startsWith("\ufeff")
      ) {
        if (finishedBlocks === null) {
          finishedBlocks = base ? [...base.finishedBlocks] : [];
        }
        finishedBlocks.push(source.slice(blockStart, lineStart));
        blockStart = lineStart;
        checkpointStart = lineStart;
        keysSinceCheckpoint.length = 0;
        checkpointHadFormattedHeading = hadFormattedHeading;
        checkpointMayHaveHtml = mayHaveHtml;
        checkpointMayHaveHtmlId = mayHaveHtmlId;
      }
      // A trailing dash below a dash item starts its sibling. Keep the whole document for
      // possible raw HTML, whose ids can change the slugs of earlier headings.
      const opensEmptyItem =
        lineStart + line.length === source.length &&
        !mayHaveHtml &&
        /^-[ \t]*$/.test(line) &&
        /^-(?:[ \t]|$)/.test(previousLine);
      if (headingNeedsWholeDocument(line, mayUnderline && !opensEmptyItem)) return null;
      if (UNCLOSED_HTML_PATTERN.test(line)) {
        if (UNCLOSED_HTML_PATTERN.test(stripCodeSpans(line))) return null;
        paragraphHasHtml = true;
      }
      if (hasFences || list || LIST_ITEM_PATTERN.test(line)) {
        // An outdent ends a nested fence, but wrapped prose can still belong
        // to the same item until a blank line separates it from the list.
        if (list && /^ ?[^ \t]/.test(line)) list = afterBlankLine ? null : "item";
        if (!list && LIST_ITEM_PATTERN.test(line)) list = "item";
        if (list && match && !opener) list = "fence";
      }
      afterContentLine = opener === undefined;
      afterBlankLine = false;
      const insightOpener = INSIGHT_OPEN_PATTERN.exec(line)?.[1];
      if (insightIndent === null) insightIndent = insightOpener ?? null;
      // The renderer skips an opener that isn't a quote's first line and may open this one instead.
      else if (insightOpener !== undefined && insightOpener !== insightIndent) return null;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    const startsCode = afterContentLine && !list && insightIndent === null;
    inCode = startsCode && (inCode || !mayUnderline) && /^(?: {4}| {0,3}\t)/.test(line);
    if (!isFencedCode && line.includes("<")) {
      if (HTML_BLOCK_PATTERN.test(line)) return null;
      mayHaveHtml = true;
      paragraphHasTag ||= !inCode && /<[a-z]/i.test(line);
    }
    if (!inCode && paragraphHasTag) {
      paragraphHasId ||=
        HTML_ID_ATTR.test(line) || (paragraphEndsWithId && HTML_EQUALS_LINE_START.test(line));
      paragraphEndsWithId = HTML_ID_LINE_END.test(line);
    }
    if (!afterContentLine || inCode) {
      if (
        paragraphHasHtml &&
        UNCLOSED_HTML_PATTERN.test(stripCodeSpans(source.slice(paragraphStart, lineStart)))
      )
        return null;
      mayHaveHtmlId ||= paragraphHasId && hasHtmlId(source.slice(paragraphStart, lineStart));
      paragraphHasHtml = paragraphHasTag = paragraphHasId = paragraphEndsWithId = false;
      paragraphStart = lineStart + line.length + 1;
    }
    lineStart += line.length + 1;
    previousLine = line;
  }
  mayHaveHtmlId ||= paragraphHasId && hasHtmlId(source.slice(paragraphStart));
  // Raw HTML can supply its own ids, which renumber the slugs the formatted headings were given.
  if (hadFormattedHeading && mayHaveHtml) return null;
  if (mayHaveHtmlId && (getClonedHeadingKeys()?.size ?? base?.headingKeys.size)) return null;
  const tail = blockStart === 0 ? source : source.slice(blockStart);

  if (checkpointStart > 0 && finishedBlocks !== null) {
    const clonedHeadingKeys = getClonedHeadingKeys();
    if (clonedHeadingKeys !== null) {
      for (const key of keysSinceCheckpoint) {
        clonedHeadingKeys.delete(key);
      }
    }
    const newBlockStart = startOffset + checkpointStart;
    const checkpoint: StreamBlockCheckpoint = {
      prefix: text.slice(0, newBlockStart),
      finishedBlocks,
      headingKeys: clonedHeadingKeys ?? base?.headingKeys ?? EMPTY_HEADING_KEYS,
      hadFormattedHeading: checkpointHadFormattedHeading,
      mayHaveHtml: checkpointMayHaveHtml,
      mayHaveHtmlId: checkpointMayHaveHtmlId,
    };
    return {
      blocks: { finished: finishedBlocks, finishedLength: newBlockStart, tail },
      checkpoint,
    };
  }
  return {
    blocks: {
      finished: base?.finishedBlocks ?? EMPTY_FINISHED_BLOCKS,
      finishedLength: startOffset,
      tail,
    },
    checkpoint: base,
  };
}

// The cut is only valid while the line after it still starts a new block, which streaming can undo.
function findMatchingCheckpoint(text: string): number {
  let bestIndex = -1;
  let bestLength = 0;
  for (let index = streamCheckpoints.length - 1; index >= 0; index--) {
    const { prefix } = streamCheckpoints[index]!;
    if (
      prefix.length > bestLength &&
      text.length > prefix.length &&
      text.charCodeAt(0) === prefix.charCodeAt(0) &&
      text.charCodeAt(prefix.length - 1) === prefix.charCodeAt(prefix.length - 1) &&
      // Slice + strict equality uses V8's SIMD memcmp and avoids startsWith's scalar scan.
      text.slice(0, prefix.length) === prefix
    ) {
      const firstNewline = text.indexOf("\n", prefix.length);
      const firstLine = text.slice(prefix.length, firstNewline === -1 ? undefined : firstNewline);
      if (
        !BLANK_LINE_PATTERN.test(firstLine) &&
        !continuesBlock(firstLine) &&
        !firstLine.startsWith("\ufeff")
      ) {
        bestIndex = index;
        bestLength = prefix.length;
      }
    }
  }
  return bestIndex;
}

/**
 * Cuts Markdown at blank lines that close every open block, preserving a stable `finished` prefix
 * array across streaming chunks until the next block closes.
 */
export function splitMarkdownStreamBlocks(text: string): MarkdownStreamBlocks | null {
  const matchIndex = findMatchingCheckpoint(text);
  const matched = matchIndex === -1 ? null : streamCheckpoints[matchIndex]!;
  const result = scanMarkdownBlocks(text, matched);
  if (result === null) return null;
  if (result.checkpoint !== null && result.checkpoint !== matched) {
    saveStreamCheckpoint(matchIndex, result.checkpoint);
  }
  return result.blocks;
}

/**
 * Cuts Markdown at blank lines that close every open block, so each piece renders exactly as it
 * would inside the whole text. Returns null when the text uses syntax that spans blocks.
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  const split = splitMarkdownStreamBlocks(text);
  return split === null ? null : [...split.finished, split.tail];
}

// --- Cross-block file chip basename collision detection ---
// collectMarkdownFileChips computes shortest unique parent suffixes across the whole message.
// Intra-block collisions are already handled by each block's own rehypeFileChips pass; we only
// need to fall back to whole-document rendering when two DIFFERENT blocks contain file chips with
// different normalized paths sharing the same basename.

const MARKDOWN_MEDIA_EXTENSION_PATTERN = /\.(?:apng|bmp|heic|heif|tiff?|webm-audio|weba)$/i;
const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:[\\/]/;
const RELATIVE_PATH_PREFIX_PATTERN = /^(~\/|\.{1,2}\/)/;
const POSITION_SUFFIX_PATTERN = /:\d+(?::\d+)?$/;
const INLINE_CODE_FILE_EXTENSION_PATTERN = /\.[\p{L}\p{N}_-]+$/u;
const INLINE_CODE_EXTENSIONLESS_NAMES = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "Brewfile",
  "Caddyfile",
  "Vagrantfile",
  "Jenkinsfile",
  "Podfile",
  "Fastfile",
  "BUILD",
  "WORKSPACE",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "NOTICE",
  "AUTHORS",
  "CONTRIBUTORS",
  "CHANGELOG",
  "README",
  "CODEOWNERS",
]);
const INLINE_CODE_HOST_PATTERN =
  /^(?:localhost|\d+(?:\.\d+)+|[^/:]+\.(?:com|net|org|io|dev|app|ai|co|edu|gov|info|biz|xyz|me|tv|gg|chat|cloud|site|online|tech|store|link))(?=[:/]|$)/i;
const INLINE_CODE_COUNTRY_HOST_PATTERN =
  /^[^/:]+\.(?:uk|de|fr|nl|se|no|fi|dk|ch|at|be|es|it|pt|eu|us|ca|au|nz|jp|kr|cn|br|ru|mx|ie|cz|tr|sg|hk|cc)\//i;
const SPACED_ABSOLUTE_PATH_ROOT_PATTERN = /^(?:\/|~\/|[A-Za-z]:\/)/;
const SPACED_PATH_SEGMENT_PATTERN =
  /^[\p{L}\p{M}\p{N}._$+@()[\]-]+(?: (?!-+\p{L})[\p{L}\p{M}\p{N}._$+@()[\]-]+)*$/u;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function filePathSuffixKey(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/(?:\.\/)+/g, "/");
}

function isSpacedInlineCodePath(path: string): boolean {
  const root = SPACED_ABSOLUTE_PATH_ROOT_PATTERN.exec(path)?.[0];
  if (!root) return false;
  const segments = path.slice(root.length).split("/");
  const basename = segments.pop() ?? "";
  if (!INLINE_CODE_FILE_EXTENSION_PATTERN.test(basename)) return false;
  if (!SPACED_PATH_SEGMENT_PATTERN.test(basename)) return false;
  if (
    segments.some(
      (segment) => /^(?:s?bin)$/.test(segment) || !SPACED_PATH_SEGMENT_PATTERN.test(segment),
    )
  ) {
    return false;
  }
  return (
    root !== "/" || /^\/(?:Users|home)\//.test(path) || segments.some((part) => part.includes(" "))
  );
}

function inlineCodeFilePath(value: string): string | undefined {
  const candidate = value.trim().replaceAll("\\", "/");
  const path = candidate.replace(POSITION_SUFFIX_PATTERN, "");
  if (
    /[`?#<>"|*]/u.test(candidate) ||
    (/\s/u.test(candidate) && !isSpacedInlineCodePath(path)) ||
    /(?:^|\/)(?:\.{3,}|…)(?:\/|$)/u.test(path) ||
    path.endsWith("/") ||
    (!path.includes("/") && path === candidate)
  ) {
    return undefined;
  }
  const explicitPath =
    path.startsWith("/") ||
    WINDOWS_DRIVE_PATH_PATTERN.test(path) ||
    RELATIVE_PATH_PREFIX_PATTERN.test(path);
  if (!explicitPath) {
    const basename = fileBasename(path);
    if (
      (!path.startsWith(".") && INLINE_CODE_HOST_PATTERN.test(candidate)) ||
      (path === candidate && INLINE_CODE_COUNTRY_HOST_PATTERN.test(path)) ||
      /\d\.\d[^.]*$/.test(basename)
    ) {
      return undefined;
    }
    if (
      !INLINE_CODE_FILE_EXTENSION_PATTERN.test(basename) &&
      !INLINE_CODE_EXTENSIONLESS_NAMES.has(basename)
    ) {
      return undefined;
    }
  }
  return candidate;
}

function resolveAssistantTarget(href: string, cwd: string | undefined): string | null {
  if (isNetworkPath(href) || isNetworkPath(safeDecode(href))) return null;
  if (/^file:/i.test(href)) {
    const url = URL.canParse(href) ? new URL(href) : undefined;
    if (!url || url.host || isNetworkPath(safeDecode(url.pathname))) return null;
  }
  const target = resolveMarkdownFileLinkTarget(href, cwd);
  return target && !isNetworkPath(target) ? target : null;
}

function stripMarkdownFences(source: string): string {
  if (!source.includes("```") && !source.includes("~~~")) return source;
  const lines = source.split("\n");
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const match = FENCE_PATTERN.exec(line);
    if (fence !== null) {
      if (
        match &&
        match[2]!.startsWith(fence) &&
        BLANK_LINE_PATTERN.test(match[1]!) &&
        BLANK_LINE_PATTERN.test(line.slice(match[0].length))
      ) {
        fence = null;
      }
      continue;
    }
    if (match && /^ {0,3}$/.test(match[1]!)) {
      fence = match[2]!;
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function readLinkDestination(source: string, openParenIndex: number): string | null {
  let index = openParenIndex + 1;
  while (index < source.length && (source[index] === " " || source[index] === "\t")) index += 1;
  if (index >= source.length) return null;
  if (source[index] === "<") {
    const closeAngle = source.indexOf(">", index + 1);
    if (closeAngle === -1) return null;
    return source.slice(index + 1, closeAngle).trim();
  }
  let depth = 0;
  const start = index;
  while (index < source.length) {
    const ch = source[index]!;
    if (ch === "\\" && index + 1 < source.length) {
      index += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      index += 1;
      continue;
    }
    if (ch === ")") {
      if (depth === 0) break;
      depth -= 1;
      index += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n") break;
    index += 1;
  }
  const dest = source.slice(start, index).trim();
  return dest.length > 0 ? dest : null;
}

function collectBlockFileChipPaths(
  block: string,
  cwd: string | undefined,
  assistantFileChips: boolean,
  renderImage: boolean,
): ReadonlyMap<string, ReadonlySet<string>> | null {
  const mayHaveLink = block.includes("](");
  const mayHaveCode = assistantFileChips && block.includes("`");
  if (!mayHaveLink && !mayHaveCode) return null;

  const text = stripMarkdownFences(block);
  const pathsByBasename = new Map<string, Set<string>>();
  const addTarget = (target: string | null) => {
    if (!target) return;
    const normalized = filePathSuffixKey(splitFilePathPosition(target).path);
    const basename = fileBasename(normalized);
    if (!basename) return;
    let set = pathsByBasename.get(basename);
    if (!set) {
      set = new Set();
      pathsByBasename.set(basename, set);
    }
    set.add(normalized);
  };

  // Track inline ranges consumed by link labels/destinations so inline code inside links is ignored.
  const consumedLinkRanges: Array<readonly [number, number]> = [];
  if (mayHaveLink) {
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const marker = text.indexOf("](", searchFrom);
      if (marker === -1) break;
      const dest = readLinkDestination(text, marker + 1);
      if (dest !== null) {
        // Find matching opening '[' (best-effort) to skip inline code inside link labels.
        let openBracket = -1;
        let bracketDepth = 0;
        for (let i = marker - 1; i >= 0; i -= 1) {
          if (text[i] === "]" && text[i - 1] !== "\\") bracketDepth += 1;
          else if (text[i] === "[" && text[i - 1] !== "\\") {
            if (bracketDepth === 0) {
              openBracket = i;
              break;
            }
            bracketDepth -= 1;
          }
        }
        const isImage =
          openBracket > 0 && text[openBracket - 1] === "!" && text[openBracket - 2] !== "\\";
        if (openBracket !== -1) {
          consumedLinkRanges.push([openBracket, marker + 2 + dest.length]);
        }
        if (isImage) {
          if (assistantFileChips && renderImage) {
            const target = resolveAssistantTarget(dest, cwd);
            if (target) {
              const path = splitFilePathPosition(target).path;
              const kind = filePreviewKind({ name: path });
              if (
                kind !== "image" &&
                kind !== "video" &&
                kind !== "audio" &&
                !MARKDOWN_MEDIA_EXTENSION_PATTERN.test(path)
              ) {
                addTarget(target);
              }
            }
          }
        } else if (assistantFileChips) {
          addTarget(resolveAssistantTarget(dest, cwd));
        } else if (!dest.split(/[/?#]/, 1)[0]?.includes(":")) {
          addTarget(resolveMarkdownFileLinkTarget(dest, cwd));
        }
      }
      searchFrom = marker + 2;
    }
  }

  if (mayHaveCode) {
    let index = 0;
    while (index < text.length) {
      const open = text.indexOf("`", index);
      if (open === -1) break;
      let slashes = 0;
      while (text[open - slashes - 1] === "\\") slashes += 1;
      let openEnd = open;
      while (text[openEnd] === "`") openEnd += 1;
      const runStart = open + (slashes % 2);
      const tickCount = openEnd - runStart;
      if (tickCount === 0) {
        index = openEnd;
        continue;
      }
      let search = openEnd;
      let closeStart = -1;
      while (search < text.length) {
        const nextTick = text.indexOf("`", search);
        if (nextTick === -1) break;
        let nextEnd = nextTick;
        while (text[nextEnd] === "`") nextEnd += 1;
        if (nextEnd - nextTick === tickCount) {
          closeStart = nextTick;
          break;
        }
        search = nextEnd;
      }
      if (closeStart === -1) {
        index = openEnd;
        continue;
      }
      if (!consumedLinkRanges.some(([from, to]) => runStart >= from && runStart < to)) {
        const raw = text.slice(openEnd, closeStart);
        const candidate = inlineCodeFilePath(raw);
        if (candidate) addTarget(resolveAssistantTarget(candidate, cwd));
      }
      index = closeStart + tickCount;
    }
  }

  return pathsByBasename.size === 0 ? null : pathsByBasename;
}

interface PrefixFileChipPaths {
  readonly hasCollision: boolean;
  readonly pathsByBasename: ReadonlyMap<string, ReadonlySet<string>>;
}

const EMPTY_PREFIX_FILE_CHIP_PATHS: PrefixFileChipPaths = {
  hasCollision: false,
  pathsByBasename: new Map(),
};
const MAX_CACHED_FILE_CHIP_CHARS = 1_000_000;
const cachedBlockFileChipPathsByConfig = new Map<
  string,
  Map<string, ReadonlyMap<string, ReadonlySet<string>> | null>
>();
let cachedFileChipChars = 0;
const prefixFileChipPathsByBlocks = new WeakMap<
  ReadonlyArray<string>,
  Map<string, PrefixFileChipPaths>
>();

function getPrefixFileChipPaths(
  finishedBlocks: ReadonlyArray<string>,
  configKey: string,
  cwd: string | undefined,
  assistantFileChips: boolean,
  renderImage: boolean,
): PrefixFileChipPaths {
  if (finishedBlocks.length === 0) return EMPTY_PREFIX_FILE_CHIP_PATHS;
  let byConfig = prefixFileChipPathsByBlocks.get(finishedBlocks);
  const cached = byConfig?.get(configKey);
  if (cached !== undefined) return cached;

  let configCache = cachedBlockFileChipPathsByConfig.get(configKey);
  const merged = new Map<string, Set<string>>();
  let hasCollision = false;

  for (let index = 0; index < finishedBlocks.length; index += 1) {
    const block = finishedBlocks[index]!;
    let blockPaths = configCache?.get(block);
    if (blockPaths === undefined) {
      blockPaths = collectBlockFileChipPaths(block, cwd, assistantFileChips, renderImage);
      if (cachedFileChipChars + block.length > MAX_CACHED_FILE_CHIP_CHARS) {
        cachedBlockFileChipPathsByConfig.clear();
        configCache = undefined;
        cachedFileChipChars = 0;
      }
      if (!configCache) {
        configCache = new Map();
        cachedBlockFileChipPathsByConfig.set(configKey, configCache);
      }
      configCache.set(block, blockPaths);
      cachedFileChipChars += block.length;
    }
    if (!blockPaths) continue;
    for (const [basename, paths] of blockPaths) {
      let existing = merged.get(basename);
      if (!existing) {
        existing = new Set(paths);
        merged.set(basename, existing);
        continue;
      }
      for (const path of paths) {
        if (!existing.has(path)) {
          hasCollision = true;
          existing.add(path);
        }
      }
    }
  }

  const entry: PrefixFileChipPaths = { hasCollision, pathsByBasename: merged };
  if (!byConfig) {
    byConfig = new Map();
    prefixFileChipPathsByBlocks.set(finishedBlocks, byConfig);
  }
  byConfig.set(configKey, entry);
  return entry;
}

/**
 * Returns true when two different blocks contain file chips with distinct normalized paths that
 * share a basename, requiring a whole-document pass so parent-directory suffixes stay accurate.
 */
export function hasCrossBlockFileChipCollision(
  blocks: MarkdownStreamBlocks,
  cwd: string | undefined,
  assistantFileChips: boolean,
  renderImage: boolean,
): boolean {
  const configKey = `${cwd ?? ""}\u0000${assistantFileChips ? 1 : 0}\u0000${renderImage ? 1 : 0}`;
  const prefix = getPrefixFileChipPaths(
    blocks.finished,
    configKey,
    cwd,
    assistantFileChips,
    renderImage,
  );
  if (prefix.hasCollision) return true;
  if (prefix.pathsByBasename.size === 0) return false;
  const tailPaths = collectBlockFileChipPaths(blocks.tail, cwd, assistantFileChips, renderImage);
  if (!tailPaths) return false;
  for (const [basename, paths] of tailPaths) {
    const existing = prefix.pathsByBasename.get(basename);
    if (!existing) continue;
    for (const path of paths) {
      if (!existing.has(path)) return true;
    }
  }
  return false;
}
