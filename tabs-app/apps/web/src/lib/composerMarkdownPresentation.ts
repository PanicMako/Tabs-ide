import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { collectComposerPromptInlineTokens } from "../composer-editor-mentions";
import type { MarkdownFormat } from "./composerMarkdownFormat";

type Range = { start: number; end: number };
type MarkdownNode = {
  type: string;
  position?:
    | { start: { offset?: number | undefined }; end: { offset?: number | undefined } }
    | undefined;
  children?: readonly MarkdownNode[];
  depth?: number | undefined;
  checked?: boolean | null | undefined;
};
type TextMark = { range: Range; content: Range; style: string; fenceInfo?: Range };
type BlockMarkerKind = "bullet" | "task-open" | "task-check" | "quote" | "rule" | "number";
type BlockMarker = { range: Range; marker: Range; kind: BlockMarkerKind };
type Mark = TextMark | BlockMarker;
export type ComposerMarkdownStyleRun = Range & { style: string };
export const MANAGED_MARKDOWN_STYLE = "--tabs-composer-markdown:1;";
const languageAliases = new Map<string, string>([
  ["assembly", "asm"],
  ["cs", "csharp"],
  ["c++", "cpp"],
  ["js", "javascript"],
  ["md", "markdown"],
  ["plaintext", ""],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["s", "asm"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["sv", "systemverilog"],
  ["system-verilog", "systemverilog"],
  ["text", ""],
  ["ts", "typescript"],
  ["txt", ""],
  ["yml", "yaml"],
]);

export function normalizeComposerCodeLanguage(language: string): string {
  const normalized = language.toLowerCase();
  return languageAliases.get(normalized) ?? normalized;
}

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();
const codeStyle =
  "font-family:var(--font-mono);background-color:var(--muted);color:var(--foreground);";
const hiddenMarkerStyle = "font-size:0;letter-spacing:0;color:transparent;";
const blockMarkerPrefix = "--tabs-composer-md-";
const listMarker = /^(([-+*]|\d+[.)])[ \t]+)(?:\[[ xX]\](?:[ \t]+|$))?/;
const inlineStyles: Readonly<Record<string, string>> = {
  strong: "font-weight:700;",
  emphasis: "font-style:italic;",
  delete: "text-decoration:line-through;",
};

function sourceRange(node: MarkdownNode): Range | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start === undefined || end === undefined || start >= end ? null : { start, end };
}

export function composerMarkdownMarks(source: string): readonly Mark[] {
  if (!/[*_`~#=>]|(?:^|\n)[ \t]*(?:-{3,}|[-+][ \t]|\d+[.)][ \t])/.test(source)) return [];
  // Keep the editor's atomic chips opaque to Markdown without changing source offsets.
  const chunks: string[] = [];
  let offset = 0;
  for (const token of collectComposerPromptInlineTokens(source)) {
    if (token.type === "skill" || token.start < offset) continue;
    chunks.push(source.slice(offset, token.start), token.source.replace(/[^\r\n]/g, "x"));
    offset = token.end;
  }
  const text = offset === 0 ? source : [...chunks, source.slice(offset)].join("");
  let root: MarkdownNode;
  try {
    root = markdown.parse(text);
  } catch {
    return [];
  }

  const marks: Mark[] = [];
  const seenQuoteMarkers = new Set<number>();
  const pending = [...(root.children ?? [])].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    const range = sourceRange(node);
    if (range) {
      const first = node.children?.[0];
      const last = node.children?.at(-1);
      const childStart = first ? sourceRange(first)?.start : undefined;
      const childEnd = last ? sourceRange(last)?.end : undefined;
      const style =
        node.type === "heading"
          ? `font-size:${node.depth === 1 ? "1.4em" : node.depth === 2 ? "1.22em" : "1.1em"};font-weight:650;`
          : Object.hasOwn(inlineStyles, node.type)
            ? inlineStyles[node.type]
            : undefined;
      if (style && childStart !== undefined && childEnd !== undefined) {
        marks.push({ range, content: { start: childStart, end: childEnd }, style });
      } else if (node.type === "inlineCode") {
        const delimiter = /^`+/.exec(text.slice(range.start, range.end))?.[0].length ?? 0;
        if (delimiter > 0 && range.start + delimiter < range.end - delimiter) {
          marks.push({
            range,
            content: { start: range.start + delimiter, end: range.end - delimiter },
            style: codeStyle,
          });
        }
      } else if (node.type === "listItem") {
        const endOfLine = text.indexOf("\n", range.start);
        const end = endOfLine === -1 ? range.end : Math.min(range.end, endOfLine);
        const marker = listMarker.exec(text.slice(range.start, end));
        if (marker?.[1]) {
          const isTask = typeof node.checked === "boolean";
          const kind = isTask
            ? node.checked
              ? "task-check"
              : "task-open"
            : /^\d/.test(marker[2] ?? "")
              ? "number"
              : "bullet";
          marks.push({
            range: { start: range.start, end },
            marker: {
              start: range.start,
              end: range.start + (isTask ? marker[0].length : marker[1].length),
            },
            kind,
          });
        }
      } else if (node.type === "blockquote") {
        for (let start = range.start; start < range.end; ) {
          const nextLine = text.indexOf("\n", start);
          const end = nextLine === -1 ? range.end : Math.min(range.end, nextLine);
          const prefix = /^[ \t]*(?:>[ \t]*)+/.exec(text.slice(start, end))?.[0];
          if (prefix) {
            for (const match of prefix.matchAll(/>[ \t]?/g)) {
              const markerStart = start + match.index;
              if (seenQuoteMarkers.has(markerStart)) continue;
              seenQuoteMarkers.add(markerStart);
              marks.push({
                range: { start, end },
                marker: { start: markerStart, end: markerStart + match[0].length },
                kind: "quote",
              });
            }
          }
          start = end + 1;
        }
      } else if (node.type === "thematicBreak") {
        marks.push({ range, marker: range, kind: "rule" });
      } else if (node.type === "code") {
        const opening = /^([ \t]*(?:`{3,}|~{3,}))[^\r\n]*(\r?\n|$)/.exec(
          text.slice(range.start, range.end),
        );
        if (opening?.[1] !== undefined && opening[2] !== undefined) {
          const bodyStart = range.start + opening[0].length;
          const fenceInfo = {
            start: range.start + opening[1].length,
            end: bodyStart - opening[2].length,
          };
          const lastLine = text.lastIndexOf("\n", range.end - 1) + 1;
          const bodyEnd = /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(text.slice(lastLine, range.end))
            ? lastLine
            : range.end;
          if (bodyStart <= bodyEnd) {
            marks.push({
              range,
              content: { start: bodyStart, end: bodyEnd },
              style: codeStyle,
              fenceInfo,
            });
          }
        }
      }
    }
    const children = node.children ?? [];
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child) pending.push(child);
    }
  }
  return marks;
}

/** Finds the position just outside an inline format whose closing marker is at the caret. */
export function composerMarkdownFormatEnd(
  source: string,
  caret: number,
  format: MarkdownFormat,
): number | undefined {
  const style =
    format === "bold"
      ? inlineStyles.strong
      : format === "italic"
        ? inlineStyles.emphasis
        : codeStyle;
  return composerMarkdownMarks(source).find(
    (mark) =>
      "content" in mark &&
      mark.style === style &&
      mark.fenceInfo === undefined &&
      mark.content.end === caret &&
      mark.range.end > caret,
  )?.range.end;
}

export function composerMarkdownStyleRuns(
  marks: readonly Mark[],
  selection: Range | null,
  syntax: readonly ComposerMarkdownStyleRun[] = [],
): ComposerMarkdownStyleRun[] {
  const spans: ComposerMarkdownStyleRun[] = [];
  for (const mark of marks) {
    const { range } = mark;
    const intersects = selection && selection.start <= range.end && selection.end >= range.start;
    if ("marker" in mark) {
      if (intersects) continue;
      const { marker, kind } = mark;
      if (kind === "number") {
        spans.push({ ...marker, style: "font-variant-numeric:tabular-nums;font-weight:600;" });
      } else {
        const glyphEnd = marker.start + 1;
        spans.push({
          start: marker.start,
          end: glyphEnd,
          style: `${blockMarkerPrefix}${kind}:1;${hiddenMarkerStyle}`,
        });
        if (glyphEnd < marker.end) {
          spans.push({ start: glyphEnd, end: marker.end, style: hiddenMarkerStyle });
        }
      }
      continue;
    }
    const { content, style, fenceInfo } = mark;
    if (intersects && !fenceInfo) continue;
    if (range.start < content.start && !(intersects && selection!.start < content.start)) {
      spans.push({ start: range.start, end: content.start, style: hiddenMarkerStyle });
    }
    if (content.start < content.end) spans.push({ ...content, style });
    if (content.end < range.end && !(intersects && selection!.end >= content.end)) {
      spans.push({ start: content.end, end: range.end, style: hiddenMarkerStyle });
    }
  }
  const edges = [...spans, ...syntax]
    .flatMap((span) => [
      { offset: span.start, span, opening: true },
      { offset: span.end, span, opening: false },
    ])
    .sort((left, right) => left.offset - right.offset);
  const active = new Set<ComposerMarkdownStyleRun>();
  const runs: ComposerMarkdownStyleRun[] = [];
  let from = 0;
  for (const { offset, span, opening } of edges) {
    if (offset > from && active.size > 0) {
      const styles = [...active].map((entry) => entry.style);
      const blockMarker = styles.find((style) => style.startsWith(blockMarkerPrefix));
      const style =
        MANAGED_MARKDOWN_STYLE +
        (blockMarker ??
          (styles.includes(hiddenMarkerStyle)
            ? hiddenMarkerStyle
            : [...new Set(styles.filter((style) => !style.startsWith("color:")))].join("") +
              (styles.findLast((style) => style.startsWith("color:")) ?? "")));
      const previous = runs.at(-1);
      if (previous?.end === from && previous.style === style) previous.end = offset;
      else runs.push({ start: from, end: offset, style });
    }
    if (opening) active.add(span);
    else active.delete(span);
    from = offset;
  }
  return runs;
}

export function composerMarkdownCodeBlocks(source: string, marks: readonly Mark[]) {
  return marks.flatMap((mark) => {
    if (!("fenceInfo" in mark) || !mark.fenceInfo || mark.content.end <= mark.content.start)
      return [];
    const info = source.slice(mark.fenceInfo.start, mark.fenceInfo.end);
    const language = normalizeComposerCodeLanguage(info.trim().split(/\s+/, 1)[0] ?? "");
    return language ? [{ language, ...mark.content }] : [];
  });
}

export function composerMarkdownControls(source: string) {
  if (!/(?:`{3,}|~{3,}|\[[ xX]\])/.test(source)) return null;
  const controls = composerMarkdownMarks(source).map((mark) => {
    if ("fenceInfo" in mark && mark.fenceInfo) {
      return { range: mark.range, kind: "language" as const, ...mark.fenceInfo };
    }
    if ("kind" in mark && (mark.kind === "task-open" || mark.kind === "task-check")) {
      const marker = source.slice(mark.marker.start, mark.marker.end);
      const checkbox = /\[[ xX]\]/.exec(marker);
      if (checkbox) {
        return {
          range: mark.range,
          kind: "checkbox" as const,
          offset: mark.marker.start + checkbox.index + 1,
          checked: mark.kind === "task-check",
        };
      }
    }
    return null;
  });
  return (cursor: number) =>
    controls.find(
      (control) => control && cursor >= control.range.start && cursor <= control.range.end,
    ) ?? null;
}
