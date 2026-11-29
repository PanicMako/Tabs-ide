import remarkParse from "remark-parse";
import { unified } from "unified";

export interface MarkdownCodeRange {
  readonly start: number;
  readonly end: number;
  readonly block: boolean;
}

type MarkdownNode = {
  readonly type: string;
  readonly position?:
    | {
        readonly start: { offset?: number | undefined };
        readonly end: { offset?: number | undefined };
      }
    | undefined;
  readonly children?: readonly MarkdownNode[] | undefined;
};

const parser = unified().use(remarkParse).freeze();
let previousSource: string | undefined;
let previousRanges: readonly MarkdownCodeRange[] = [];

export function markdownCodeRanges(source: string): readonly MarkdownCodeRange[] {
  if (!/[`~>]|(?:^|[\r\n])(?: {4}|\t)/.test(source)) return [];
  if (source === previousSource) return previousRanges;
  const ranges: MarkdownCodeRange[] = [];
  try {
    const root: MarkdownNode = parser.parse(source);
    const nodes = [...(root.children ?? [])].reverse();
    while (nodes.length > 0) {
      const node = nodes.pop()!;
      if (node.type === "code" || node.type === "inlineCode") {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start !== undefined && end !== undefined && end > start) {
          ranges.push({ start, end, block: node.type === "code" });
        }
        continue;
      }
      const children = node.children ?? [];
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        if (child) nodes.push(child);
      }
    }
  } catch {
    // A parser failure must leave the source editable and sendable.
  }
  previousSource = source.length < 100_000 ? source : undefined;
  previousRanges = ranges;
  return ranges;
}

export function markdownCodeContains(
  ranges: readonly MarkdownCodeRange[],
  offset: number,
): boolean {
  return ranges.some(({ start, end }) => start <= offset && offset < end);
}

export function isMarkdownCodeCaret(source: string, offset: number): boolean {
  return markdownCodeRanges(source).some(
    ({ start, end, block }) => start <= offset && (offset < end || (block && offset === end)),
  );
}
