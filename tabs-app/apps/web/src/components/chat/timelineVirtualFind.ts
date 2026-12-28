import { chatFindOffsets, normalizeChatFindText } from "@tabs/shared/chatFindText";
import { expandInlineSkills, type InlineSkill } from "@tabs/shared/inlineSkills";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@tabs/shared/proposedPlanText";
import {
  formatInlineTerminalContextHeader,
  textContainsInlineTerminalContextLabels,
} from "@tabs/shared/terminalLabels";
import { composerThreadReferences } from "@tabs/shared/threadReference";
import { deriveDisplayedUserMessageState, userPromptParagraphs } from "@tabs/shared/userPromptText";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { ServerProviderSkill } from "@tabs/contracts";
import { formatWorkspaceRelativePath } from "~/filePathDisplay";
import { findTextRanges } from "~/lib/chatFind";
import { parseReviewCommentMessageSegments } from "~/reviewCommentContext";

export type VirtualTimelineHistoryMatchInput =
  | {
      readonly role: "plan";
      readonly planId: string;
    }
  | {
      readonly role: "user" | "assistant";
      readonly messageId: string;
    };

export type VirtualTimelineFindMatchLocation =
  | {
      readonly found: true;
      readonly rowId: string;
      readonly rowIndex: number;
    }
  | {
      readonly found: false;
    };

export interface VirtualTimelineLocalHit {
  readonly rowId: string;
  readonly rowIndex: number;
  readonly attribute: "data-message-id" | "data-plan-id" | "data-timeline-row-id";
  readonly targetId: string;
  readonly occurrence: number;
}

export interface VirtualTimelineFindHandle {
  readonly isVirtualized: boolean;
  readonly locateHistoryMatch: (
    match: VirtualTimelineHistoryMatchInput,
  ) => VirtualTimelineFindMatchLocation;
  readonly searchLocalRows: (
    query: string,
    root: HTMLElement | null,
  ) => readonly VirtualTimelineLocalHit[];
  readonly revealRow: (
    rowId: string | null,
    rowIndex?: number,
    onMounted?: () => void,
    options?: { readonly scroll?: boolean },
  ) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface VirtualTimelineSearchableRow {
  readonly id: string;
  readonly kind: string;
  readonly message?: {
    readonly id: string;
    readonly role: "user" | "assistant" | "system";
    readonly text: string;
    readonly streaming?: boolean;
  };
  readonly proposedPlan?: {
    readonly id: string;
    readonly planMarkdown: string;
  };
}

const markdownParser = unified().use(remarkParse).use(remarkGfm).freeze();

type MdastNode =
  | ReturnType<typeof markdownParser.parse>
  | ReturnType<typeof markdownParser.parse>["children"][number];

const BLOCK_MDAST_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "code",
  "listItem",
  "tableRow",
  "tableCell",
  "thematicBreak",
  "html",
]);

function extractMarkdownSegments(
  source: string,
  skills: readonly InlineSkill[] = [],
  applySkills = false,
): string[] {
  const tree = markdownParser.parse(source);
  const segments: string[] = [];
  let text = "";
  const flush = () => {
    if (text.trim()) segments.push(text);
    text = "";
  };
  const visit = (node: MdastNode, inCode = false, allowSkills = false): void => {
    if (node.type === "text") {
      const value = allowSkills && !inCode ? expandInlineSkills(node.value, skills) : node.value;
      text += inCode ? value : normalizeChatFindText(value);
      return;
    }
    if (node.type === "inlineCode") {
      text += normalizeChatFindText(node.value);
      return;
    }
    if (node.type === "code") {
      flush();
      if (node.value) segments.push(node.value);
      return;
    }
    if (node.type === "break") {
      flush();
      return;
    }
    if (node.type === "image") {
      // Decorative/alt text on markdown images is ignored or handled via file chips when rendered.
      return;
    }
    const isBlock = BLOCK_MDAST_TYPES.has(node.type);
    if (isBlock) flush();
    if ("children" in node && Array.isArray(node.children)) {
      const nextSkills =
        node.type === "link" ? false : allowSkills || (applySkills && node.type === "paragraph");
      for (const child of node.children as MdastNode[]) {
        visit(child, inCode, nextSkills);
      }
    }
    if (isBlock) flush();
  };
  visit(tree, false, applySkills);
  flush();
  return segments;
}

function toInlineSkills(
  skills: readonly ServerProviderSkill[] | undefined,
): readonly InlineSkill[] {
  return (skills ?? []).map((skill) =>
    skill.displayName ? { name: skill.name, displayName: skill.displayName } : { name: skill.name },
  );
}

function extractUserSearchSegments(
  rawText: string,
  options: {
    readonly skills: readonly InlineSkill[];
    readonly workspaceRoot?: string | undefined;
  },
): string[] {
  const expandPrompt = (value: string) =>
    expandInlineSkills(value, options.skills, { skipMarkdownCode: true });
  const renderPromptParagraphs = (value: string) =>
    userPromptParagraphs(value).map((paragraph) => {
      let from = 0;
      let rendered = "";
      for (const reference of composerThreadReferences(paragraph)) {
        rendered += expandPrompt(paragraph.slice(from, reference.start)) + reference.title;
        from = reference.end;
      }
      return normalizeChatFindText(rendered + expandPrompt(paragraph.slice(from)));
    });

  const { visibleText, contexts } = deriveDisplayedUserMessageState(rawText);
  const review = parseReviewCommentMessageSegments(visibleText);
  if (review.some((segment) => segment.kind === "review-comment")) {
    const out: string[] = [];
    for (const segment of review) {
      if (segment.kind === "text") {
        out.push(...renderPromptParagraphs(segment.text.trim()));
        continue;
      }
      const comment = segment.comment;
      out.push(
        normalizeChatFindText(formatWorkspaceRelativePath(comment.filePath, options.workspaceRoot)),
        normalizeChatFindText(`${comment.sectionTitle} · ${comment.rangeLabel}`),
        normalizeChatFindText(comment.text),
      );
      if (comment.fenceLanguage && comment.fenceLanguage !== "diff") {
        out.push(comment.diff);
      }
    }
    return out;
  }
  if (contexts.length === 0) return renderPromptParagraphs(visibleText);
  if (!textContainsInlineTerminalContextLabels(visibleText, contexts)) {
    return [
      normalizeChatFindText(
        [...contexts.map(({ header }) => header), expandPrompt(visibleText)].join(" "),
      ),
    ];
  }
  let offset = 0;
  let rendered = "";
  for (const { header } of contexts) {
    const label = formatInlineTerminalContextHeader(header);
    const start = visibleText.indexOf(label, offset);
    if (start === -1) break;
    rendered += expandPrompt(visibleText.slice(offset, start)) + header;
    offset = start + label.length;
  }
  return [normalizeChatFindText(rendered + expandPrompt(visibleText.slice(offset)))];
}

function countRowOccurrencesUnmounted(
  row: VirtualTimelineSearchableRow,
  query: string,
  options: {
    readonly skills: readonly InlineSkill[];
    readonly workspaceRoot?: string | undefined;
  },
): number {
  let segments: string[];
  if (row.kind === "proposed-plan" && row.proposedPlan) {
    const markdown = row.proposedPlan.planMarkdown;
    segments = [
      normalizeChatFindText(proposedPlanTitle(markdown) ?? "Proposed plan"),
      ...extractMarkdownSegments(stripDisplayedPlanMarkdown(markdown)),
    ];
  } else if (row.kind === "message" && row.message?.role === "user") {
    segments = extractUserSearchSegments(row.message.text, options);
  } else if (row.kind === "message" && row.message?.role === "assistant") {
    const text = row.message.text || (row.message.streaming ? "" : "(empty response)");
    segments = extractMarkdownSegments(text, options.skills, true);
  } else {
    return 0;
  }

  let count = 0;
  for (const segment of segments) {
    for (const offset of chatFindOffsets(segment, query)) {
      if (offset >= 0) count += 1;
    }
  }
  return count;
}

export function searchVirtualTimelineRows(input: {
  readonly rows: readonly VirtualTimelineSearchableRow[];
  readonly query: string;
  readonly root: HTMLElement | null;
  readonly skills?: readonly ServerProviderSkill[] | undefined;
  readonly workspaceRoot?: string | undefined;
}): VirtualTimelineLocalHit[] {
  const needle = input.query.trim();
  if (!needle) return [];
  const options = {
    skills: toInlineSkills(input.skills),
    workspaceRoot: input.workspaceRoot,
  };
  const hits: VirtualTimelineLocalHit[] = [];

  for (let rowIndex = 0; rowIndex < input.rows.length; rowIndex += 1) {
    const row = input.rows[rowIndex];
    if (!row) continue;

    let attribute: VirtualTimelineLocalHit["attribute"] | null = null;
    let targetId: string | null = null;
    if (row.kind === "proposed-plan" && row.proposedPlan) {
      attribute = "data-plan-id";
      targetId = row.proposedPlan.id;
    } else if (
      row.kind === "message" &&
      row.message &&
      (row.message.role === "user" || row.message.role === "assistant")
    ) {
      attribute = "data-message-id";
      targetId = row.message.id;
    }
    if (!attribute || !targetId) continue;

    const mountedEl = input.root?.querySelector<HTMLElement>(
      `[data-timeline-row-id="${CSS.escape(row.id)}"]`,
    );
    const count = mountedEl
      ? findTextRanges(mountedEl, needle).length
      : countRowOccurrencesUnmounted(row, needle, options);

    for (let occurrence = 0; occurrence < count; occurrence += 1) {
      hits.push({
        rowId: row.id,
        rowIndex,
        attribute,
        targetId,
        occurrence,
      });
    }
  }

  return hits;
}

export function locateVirtualTimelineHistoryMatch(
  rows: readonly VirtualTimelineSearchableRow[],
  match: VirtualTimelineHistoryMatchInput,
): VirtualTimelineFindMatchLocation {
  if (match.role === "plan") {
    const rowIndex = rows.findIndex(
      (row) => row.kind === "proposed-plan" && row.proposedPlan?.id === match.planId,
    );
    if (rowIndex >= 0) {
      return { found: true, rowId: rows[rowIndex]!.id, rowIndex };
    }
    return { found: false };
  }

  const rowIndex = rows.findIndex(
    (row) => row.kind === "message" && row.message?.id === match.messageId,
  );
  if (rowIndex >= 0) {
    return { found: true, rowId: rows[rowIndex]!.id, rowIndex };
  }
  return { found: false };
}

const handlesByRoot = new WeakMap<HTMLElement, VirtualTimelineFindHandle>();
const registryListenersByRoot = new WeakMap<HTMLElement, Set<() => void>>();

function notifyRegistryListeners(root: HTMLElement) {
  const listeners = registryListenersByRoot.get(root);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function registerVirtualTimelineFind(
  root: HTMLElement,
  handle: VirtualTimelineFindHandle,
): () => void {
  handlesByRoot.set(root, handle);
  notifyRegistryListeners(root);
  return () => {
    if (handlesByRoot.get(root) === handle) {
      handlesByRoot.delete(root);
      notifyRegistryListeners(root);
    }
  };
}

export function getVirtualTimelineFind(root: HTMLElement | null): VirtualTimelineFindHandle | null {
  return root ? (handlesByRoot.get(root) ?? null) : null;
}

export function subscribeVirtualTimelineFindRegistry(
  root: HTMLElement | null,
  listener: () => void,
): () => void {
  if (!root) return () => {};
  let listeners = registryListenersByRoot.get(root);
  if (!listeners) {
    listeners = new Set();
    registryListenersByRoot.set(root, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners?.size === 0) registryListenersByRoot.delete(root);
  };
}
