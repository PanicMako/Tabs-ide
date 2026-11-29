import {
  CHAT_FIND_BLOCK_TAGS,
  chatFindOffsets,
  normalizeChatFindText,
} from "@tabs/shared/chatFindText";

const MATCH_HIGHLIGHT = "chat-find";
const CURRENT_HIGHLIGHT = "chat-find-current";
export const CHAT_FIND_LIMIT = 500;

const IGNORE =
  "script, style, svg, .katex, [hidden]:not([data-chat-find-fold]), [aria-hidden='true'], [data-chat-find-ignore], [role='toolbar']";
const TEXT_SCOPE = "[data-chat-find-text]";

/** Every case-insensitive occurrence in reading order, including phrases split by inline markup. */
export function findTextRanges(
  root: Node,
  query: string,
  limit: number = CHAT_FIND_LIMIT,
  skip = 0,
): Range[] {
  const needle = query.trim();
  if (needle.length === 0 || limit < 1) return [];
  const ranges: Range[] = [];
  const doc = root.ownerDocument ?? document;
  let text = "";
  let nodes: { node: Node; start: number; end: number; wholeElement?: true }[] = [];
  const flush = () => {
    let startIndex = 0;
    let endIndex = 0;
    for (const offset of chatFindOffsets(text, needle)) {
      if (ranges.length >= limit) break;
      if (skip > 0) {
        skip -= 1;
        continue;
      }
      const endOffset = offset + needle.length;
      while (nodes[startIndex] && nodes[startIndex]!.end <= offset) startIndex += 1;
      endIndex = Math.max(endIndex, startIndex);
      while (nodes[endIndex] && nodes[endIndex]!.end < endOffset) endIndex += 1;
      const start = nodes[startIndex];
      const end = nodes[endIndex];
      if (!start || !end) continue;
      const range = doc.createRange();
      range.setStart(start.node, start.wholeElement ? 0 : offset - start.start);
      range.setEnd(end.node, end.wholeElement ? end.node.childNodes.length : endOffset - end.start);
      ranges.push(range);
    }
    text = "";
    nodes = [];
  };

  const visit = (node: Node, inPre = false): void => {
    if (ranges.length >= limit) return;
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : null;
    // Inline icons and controls contribute no text, but can be inside an otherwise searchable phrase.
    if (element?.matches(IGNORE)) return;
    const savedLabel = element?.getAttribute("data-chat-find-saved-label");
    if (savedLabel) {
      // Thread history indexes the saved mention label. A renamed link highlights as a unit.
      const start = text.length;
      text += normalizeChatFindText(savedLabel);
      nodes.push({ node, start, end: text.length, wholeElement: true });
      return;
    }
    const tag = element?.localName ?? "";
    const block = CHAT_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    if (node.nodeType === Node.TEXT_NODE && node.nodeValue) {
      const start = text.length;
      text += inPre ? node.nodeValue : normalizeChatFindText(node.nodeValue);
      nodes.push({ node, start, end: text.length });
    }
    for (const child of node.childNodes) visit(child, inPre || tag === "pre");
    if (block) flush();
  };

  const container = root as ParentNode;
  const scopes = container.querySelectorAll?.(TEXT_SCOPE);
  if (scopes?.length || container.querySelector?.("[data-timeline-row-kind]")) {
    for (const scope of scopes ?? []) {
      if (scope.parentElement?.closest(TEXT_SCOPE)) continue;
      visit(scope);
      flush();
    }
  } else {
    visit(root);
    flush();
  }
  return ranges;
}

/** The match after (or before) the current one, wrapping around; -1 when there are none. */
export function nextMatchIndex(count: number, current: number, direction: 1 | -1): number {
  if (count === 0) return -1;
  if (current < 0) return direction === 1 ? 0 : count - 1;
  return (current + direction + count) % count;
}

function openFoldContainingRange(range: Range): boolean {
  const fold = range.startContainer.parentElement?.closest<HTMLElement>("[data-chat-find-fold]");
  if (!fold) return false;
  if (!fold.hasAttribute("hidden")) {
    const visible = fold.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    if (match.bottom <= visible.bottom) return false;
  }
  fold.dispatchEvent(new Event("beforematch"));
  return true;
}

function revealFindRange(range: Range): void {
  let element = range.startContainer.parentElement;
  element?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
  for (; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    const vertical = /^(auto|scroll)$/.test(style.overflowY);
    const horizontal = /^(auto|scroll)$/.test(style.overflowX);
    if (!vertical && !horizontal) continue;
    const viewport = element.getBoundingClientRect();
    const match = range.getBoundingClientRect();
    if (
      vertical &&
      (match.top < viewport.top || match.bottom > viewport.top + element.clientHeight)
    ) {
      element.scrollTop += match.top - viewport.top - element.clientHeight / 2;
    }
    if (
      horizontal &&
      (match.left < viewport.left || match.right > viewport.left + element.clientWidth)
    ) {
      element.scrollLeft += match.left - viewport.left - element.clientWidth / 2;
    }
  }
}

export function paintFindHighlights(
  ranges: ReadonlyArray<Range>,
  current: Range | undefined,
  reveal = true,
): void {
  const highlights = globalThis.CSS?.highlights;
  if (highlights && typeof Highlight !== "undefined") {
    const visibleRanges = ranges.filter(
      (range) => !range.startContainer.parentElement?.closest("[hidden]"),
    );
    highlights.set(MATCH_HIGHLIGHT, new Highlight(...visibleRanges));
    highlights.set(CURRENT_HIGHLIGHT, current ? new Highlight(current) : new Highlight());
  }
  if (reveal && current) {
    if (openFoldContainingRange(current)) {
      requestAnimationFrame(() => {
        if (current.startContainer.isConnected) revealFindRange(current);
      });
    } else {
      revealFindRange(current);
    }
  }
}

export function clearFindHighlights(): void {
  const highlights = globalThis.CSS?.highlights;
  highlights?.delete(MATCH_HIGHLIGHT);
  highlights?.delete(CURRENT_HIGHLIGHT);
}
