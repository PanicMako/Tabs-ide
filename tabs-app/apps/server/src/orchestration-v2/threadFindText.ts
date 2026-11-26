import type { OrchestrationV2ThreadFindMatch } from "@tabs/contracts";
import {
  CHAT_FIND_BLOCK_TAGS,
  chatFindOffsets,
  normalizeChatFindText,
} from "@tabs/shared/chatFindText";
import { remarkGithubAlerts } from "@tabs/shared/markdownGithubAlerts";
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

function markdownSegments(source: string): string[] {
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

export function matchThreadFindText(
  text: string,
  query: string,
  message: Omit<OrchestrationV2ThreadFindMatch, "snippet" | "occurrenceCount">,
  streaming: boolean,
): OrchestrationV2ThreadFindMatch | null {
  const segments =
    message.role === "user"
      ? userPromptParagraphs(deriveDisplayedUserMessageState(text).visibleText).map(
          normalizeChatFindText,
        )
      : markdownSegments(text || (streaming ? "" : "(empty response)"));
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
  return occurrenceCount === 0 ? null : { ...message, snippet, occurrenceCount };
}
