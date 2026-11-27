import type { OrchestrationV2ThreadFindMatch } from "@tabs/contracts";
import {
  CHAT_FIND_BLOCK_TAGS,
  chatFindOffsets,
  normalizeChatFindText,
} from "@tabs/shared/chatFindText";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@tabs/shared/proposedPlanText";
import { remarkGithubAlerts } from "@tabs/shared/markdownGithubAlerts";
import {
  markdownFileLinkLabel,
  resolveMarkdownFileLinkTarget,
} from "@tabs/shared/markdownFileLinks";
import { formatWorkspaceRelativePath } from "@tabs/shared/filePathDisplay";
import { parseReviewCommentMessageSegments } from "@tabs/shared/reviewCommentText";
import { composerThreadReferences } from "@tabs/shared/threadReference";
import {
  formatInlineTerminalContextHeader,
  textContainsInlineTerminalContextLabels,
} from "@tabs/shared/terminalLabels";
import { deriveDisplayedUserMessageState, userPromptParagraphs } from "@tabs/shared/userPromptText";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkGithubAlerts)
  .use(remarkRehype, { allowDangerousHtml: true })
  .freeze();

type MarkdownTree = ReturnType<typeof markdown.runSync>;
type MarkdownNode = MarkdownTree | MarkdownTree["children"][number];

function markdownSegments(source: string, cwd: string | undefined): string[] {
  const segments: string[] = [];
  let text = "";
  const flush = () => {
    if (text.trim()) segments.push(text);
    text = "";
  };
  const visit = (node: MarkdownNode, inPre = false): void => {
    if (node.type === "text" || node.type === "raw") {
      text += inPre ? node.value : normalizeChatFindText(node.value);
      return;
    }
    if (node.type !== "element" && node.type !== "root") return;
    if (
      node.type === "element" &&
      node.tagName === "a" &&
      typeof node.properties.href === "string"
    ) {
      const href = node.properties.href;
      // React Markdown strips URL protocols before passing links to the file chip.
      const hasProtocol = href.split(/[/?#]/, 1)[0]?.includes(":");
      const target = hasProtocol ? null : resolveMarkdownFileLinkTarget(href, cwd);
      if (target) {
        const child = node.children.length === 1 ? node.children[0] : undefined;
        text += normalizeChatFindText(
          markdownFileLinkLabel(target, child?.type === "text" ? child.value : undefined),
        );
        return;
      }
    }
    const tag = node.type === "element" ? node.tagName : "";
    const block = CHAT_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    if (node.type === "element" && tag === "blockquote") {
      const alert = node.properties.dataAlert;
      if (typeof alert === "string") {
        segments.push(alert);
      }
    }
    for (const child of node.children) visit(child, inPre || tag === "pre");
    if (block) flush();
  };
  visit(markdown.runSync(markdown.parse(source)));
  flush();
  return segments;
}

const SNIPPET_PADDING = 72;

type FindMatchTarget =
  | Omit<Extract<OrchestrationV2ThreadFindMatch, { role: "plan" }>, "snippet" | "occurrenceCount">
  | Omit<Exclude<OrchestrationV2ThreadFindMatch, { role: "plan" }>, "snippet" | "occurrenceCount">;

interface FindRenderOptions {
  readonly cwd?: string;
  readonly workspaceRoot?: string;
}

function searchablePromptParagraphs(text: string): readonly string[] {
  return userPromptParagraphs(text).map((paragraph) => {
    let from = 0;
    let rendered = "";
    for (const reference of composerThreadReferences(paragraph)) {
      rendered += paragraph.slice(from, reference.start) + reference.title;
      from = reference.end;
    }
    return normalizeChatFindText(rendered + paragraph.slice(from));
  });
}

function searchableUserSegments(text: string, options: FindRenderOptions): readonly string[] {
  const { visibleText, contexts } = deriveDisplayedUserMessageState(text);
  const review = parseReviewCommentMessageSegments(visibleText);
  if (review.some((segment) => segment.kind === "review-comment")) {
    return review.flatMap((segment) => {
      if (segment.kind === "text") return searchablePromptParagraphs(segment.text.trim());
      const comment = segment.comment;
      return [
        normalizeChatFindText(formatWorkspaceRelativePath(comment.filePath, options.workspaceRoot)),
        normalizeChatFindText(`${comment.sectionTitle} · ${comment.rangeLabel}`),
        normalizeChatFindText(comment.text),
        ...(comment.fenceLanguage && comment.fenceLanguage !== "diff" ? [comment.diff] : []),
      ];
    });
  }
  if (contexts.length === 0) return searchablePromptParagraphs(visibleText);
  if (!textContainsInlineTerminalContextLabels(visibleText, contexts)) {
    return [
      normalizeChatFindText([...contexts.map(({ header }) => header), visibleText].join(" ")),
    ];
  }
  let offset = 0;
  let rendered = "";
  for (const { header } of contexts) {
    const label = formatInlineTerminalContextHeader(header);
    const start = visibleText.indexOf(label, offset);
    rendered += visibleText.slice(offset, start) + header;
    offset = start + label.length;
  }
  return [normalizeChatFindText(rendered + visibleText.slice(offset))];
}

function searchableSegments(
  text: string,
  role: FindMatchTarget["role"],
  streaming: boolean,
  options: FindRenderOptions,
): readonly string[] {
  switch (role) {
    case "plan":
      return [
        normalizeChatFindText(proposedPlanTitle(text) ?? "Proposed plan"),
        ...markdownSegments(stripDisplayedPlanMarkdown(text), options.cwd),
      ];
    case "user":
      return searchableUserSegments(text, options);
    case "assistant":
      return markdownSegments(text || (streaming ? "" : "(empty response)"), options.cwd);
  }
}

export function matchThreadFindText(
  text: string,
  query: string,
  target: FindMatchTarget,
  streaming: boolean,
  options: FindRenderOptions = {},
): OrchestrationV2ThreadFindMatch | null {
  const segments = searchableSegments(text, target.role, streaming, options);
  let occurrenceCount = 0;
  let snippet = "";
  for (const segment of segments) {
    for (const offset of chatFindOffsets(segment, query)) {
      if (occurrenceCount === 0) {
        const start = Math.max(0, offset - SNIPPET_PADDING);
        const end = Math.min(segment.length, offset + query.length + SNIPPET_PADDING);
        // A UTF-16 slice can split a supplementary code point at either edge.
        const excerpt = segment
          .slice(start, end)
          .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "")
          .replace(/\s+/gu, " ")
          .trim();
        snippet = `${start > 0 ? "…" : ""}${excerpt}${end < segment.length ? "…" : ""}`;
      }
      occurrenceCount += 1;
    }
  }
  return occurrenceCount === 0 ? null : { ...target, snippet, occurrenceCount };
}
