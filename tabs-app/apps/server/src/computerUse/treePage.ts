import { type ControlMatch, matchControls, normalize } from "./controlMatch.ts";
import {
  hasIncompleteTree,
  joinComputerTreeText,
  parseComputerTreeText,
  type ComputerTreeElement,
} from "./treeText.ts";

// Leave room for observation, delivery, handoff and image metadata on text-limited clients.
// Count escaped UTF-8 bytes, not UTF-16 code units.
export const MAX_TREE_BYTES = 14_000;
export const DEFAULT_QUERY_MAX_ELEMENTS = 60;
export const treeBytes = (text: string) => Buffer.byteLength(JSON.stringify(text));

export interface PageOptions {
  readonly query?: string | undefined;
  readonly control?: ControlMatch | undefined;
  readonly startElementIndex?: number | undefined;
  readonly matches?: ReadonlySet<number> | undefined;
  readonly maxMatches?: number | undefined;
}

export interface TreePage {
  readonly text: string;
  readonly shown?: readonly number[];
  readonly matchingIndexes?: readonly number[];
  readonly matchCount?: number;
  readonly nextElementIndex?: number;
}

// All three runtimes clip labels/values before rendering, so a single control fits. Bound even
// unexpected oversized data without publishing a partial line as an actionable reference.
function boundedHeader(lines: string[]) {
  return lines
    .map((line) => (treeBytes(line) <= 1_024 ? line : line.slice(0, 140) + "…"))
    .slice(0, 3);
}

export function treePage(treeText: string, options: PageOptions = {}): TreePage {
  const query = options.query ? normalize(options.query) : "";
  const filtered = !!query || !!options.control || options.matches !== undefined;
  const start = options.startElementIndex ?? 1;
  if (!filtered && start === 1 && treeBytes(treeText) <= MAX_TREE_BYTES) return { text: treeText };

  const parsed = parseComputerTreeText(treeText);
  const header = boundedHeader(parsed.header);
  const controls = options.control && matchControls(parsed.elements, options.control);
  const kept = new Set<number>();
  const matchingIndexes: number[] = [];
  const ancestors: ComputerTreeElement[] = [];
  const cap = filtered ? Math.max(1, options.maxMatches ?? DEFAULT_QUERY_MAX_ELEMENTS) : Infinity;
  let matchCount = 0;
  let nextElementIndex: number | undefined;
  let available = MAX_TREE_BYTES - treeBytes(header.join("\n")) - 768;
  let omitted = 0;

  for (const element of parsed.elements) {
    while (ancestors.length && ancestors.at(-1)!.depth >= element.depth) ancestors.pop();
    const match =
      (!query || normalize(element.lines.join("\n")).includes(query)) &&
      (!controls || controls.indexes.has(element.index)) &&
      (!options.matches || options.matches.has(element.index));
    if (match) matchCount++;
    if (match && element.index >= start) {
      if (nextElementIndex !== undefined) {
        omitted++;
        continue;
      }
      const parents = ancestors.filter(({ index }) => !kept.has(index));
      const size = (node: ComputerTreeElement) => treeBytes(node.lines.join("\n")) + 2;
      const cost = parents.reduce((sum, parent) => sum + size(parent), size(element));
      if (matchingIndexes.length >= cap || (cost > available && matchingIndexes.length > 0)) {
        nextElementIndex = element.index;
        omitted++;
        continue;
      }
      // Prefer the match to distant ancestors when an unusually deep path fills a page.
      if (size(element) > available) {
        return {
          text: "An element exceeded the safe display limit. Narrow the query or request an image.",
          shown: [],
        };
      }
      available -= size(element);
      kept.add(element.index);
      matchingIndexes.push(element.index);
      for (const parent of parents.reverse()) {
        const bytes = size(parent);
        if (bytes > available) break;
        available -= bytes;
        kept.add(parent.index);
      }
    }
    ancestors.push(element);
  }

  const visible = parsed.elements.filter(({ index }) => kept.has(index));
  const footer = [""];
  if (filtered)
    footer.push(String(matchCount) + " matching element(s). Ancestors are shown for context.");
  else if (start > 1) footer.push("Earlier controls omitted.");
  if (controls?.incomplete) {
    footer.push(
      "Some labels or values were clipped. Only confirmed matches are counted. Use query with a visible prefix to locate candidates, then inspect the control or its image.",
    );
  } else if (!matchingIndexes.length) {
    footer.push("No matching elements in this part of the observation.");
  }
  if (nextElementIndex !== undefined) {
    footer.push(
      String(omitted) +
        (options.matches
          ? " more not shown. Inspect the window from the next match with computer_snapshot, the same observationId and startElementIndex="
          : " more not shown. Call computer_snapshot with the same observationId, filters and startElementIndex=") +
        nextElementIndex +
        ".",
    );
  }
  if (hasIncompleteTree(parsed.footer)) {
    footer.push(
      "The snapshot is incomplete. Take a fresh snapshot for unreadable controls or raise maxNodes for a larger tree.",
    );
  }
  return {
    text: joinComputerTreeText(
      header,
      visible.flatMap((element) => element.lines),
      footer,
    ),
    shown: visible.map(({ index }) => index),
    ...(filtered ? { matchingIndexes, matchCount } : {}),
    ...(nextElementIndex === undefined ? {} : { nextElementIndex }),
  };
}
