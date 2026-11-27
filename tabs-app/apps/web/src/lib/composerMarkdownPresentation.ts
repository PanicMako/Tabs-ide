import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { collectComposerPromptInlineTokens } from "../composer-editor-mentions";

type Range = { start: number; end: number };
type MarkdownNode = {
  type: string;
  position?: { start: { offset?: number | undefined }; end: { offset?: number | undefined } };
  children?: readonly MarkdownNode[];
  depth?: number | undefined;
};
type Mark = { range: Range; content: Range; style: string; codeBlock?: true };
export type ComposerMarkdownStyleRun = Range & { style: string };
export const MANAGED_MARKDOWN_STYLE = "--tabs-composer-markdown:1;";

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();
const codeStyle =
  "font-family:var(--font-mono);background-color:var(--muted);color:var(--foreground);";
const hiddenMarkerStyle = "font-size:0;letter-spacing:0;color:transparent;";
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
  if (!/[*_`~#=]/.test(source)) return [];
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
      } else if (node.type === "code") {
        const opening = /^[ \t]*(?:`{3,}|~{3,})[^\n]*\n/.exec(text.slice(range.start, range.end));
        if (opening) {
          const bodyStart = range.start + opening[0].length;
          const lastLine = text.lastIndexOf("\n", range.end - 1) + 1;
          const bodyEnd = /^[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(text.slice(lastLine, range.end))
            ? lastLine
            : range.end;
          if (bodyStart <= bodyEnd) {
            marks.push({
              range,
              content: { start: bodyStart, end: bodyEnd },
              style: codeStyle,
              codeBlock: true,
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

export function composerMarkdownStyleRuns(
  marks: readonly Mark[],
  selection: Range | null,
): ComposerMarkdownStyleRun[] {
  const spans: ComposerMarkdownStyleRun[] = [];
  for (const { range, content, style, codeBlock } of marks) {
    const intersects = selection && selection.start <= range.end && selection.end >= range.start;
    if (intersects && !codeBlock) continue;
    if (range.start < content.start && !(intersects && selection!.start < content.start)) {
      spans.push({ start: range.start, end: content.start, style: hiddenMarkerStyle });
    }
    if (content.start < content.end) spans.push({ ...content, style });
    if (content.end < range.end && !(intersects && selection!.end >= content.end)) {
      spans.push({ start: content.end, end: range.end, style: hiddenMarkerStyle });
    }
  }
  const edges = spans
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
      const style =
        MANAGED_MARKDOWN_STYLE +
        (styles.includes(hiddenMarkerStyle) ? hiddenMarkerStyle : [...new Set(styles)].join(""));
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
