import type { OrchestrationV2ThreadFindMatch } from "@tabs/contracts";
import {
  CHAT_FIND_BLOCK_TAGS,
  chatFindOffsets,
  normalizeChatFindText,
} from "@tabs/shared/chatFindText";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@tabs/shared/proposedPlanText";
import { remarkGithubAlerts } from "@tabs/shared/markdownGithubAlerts";
import { splitFilePathPosition } from "@tabs/shared/filePathDisplay";
import {
  buildFileLinkParentSuffixByPath,
  extractMarkdownLinkHrefs,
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

export interface ThreadFindInlineSkill {
  readonly name: string;
  readonly displayName?: string | null | undefined;
}

const SKILL_TOKEN_REGEX =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/gu;

function formatInlineSkillDisplayName(skill: ThreadFindInlineSkill): string {
  return skill.displayName?.trim() || skill.name;
}

function expandInlineSkills(value: string, skills: readonly ThreadFindInlineSkill[]): string {
  if (skills.length === 0) return value;
  const byName = new Map<string, ThreadFindInlineSkill | undefined>();
  let cursor = 0;
  let rendered = "";
  for (const match of value.matchAll(SKILL_TOKEN_REGEX)) {
    const name = match[2] ?? "";
    if (!byName.has(name)) {
      byName.set(
        name,
        skills.find((candidate) => candidate.name === name),
      );
    }
    const skill = byName.get(name);
    if (!skill) continue;
    const start = match.index + (match[1]?.length ?? 0);
    const end = match.index + match[0].length;
    rendered += value.slice(cursor, start) + formatInlineSkillDisplayName(skill);
    cursor = end;
  }
  return cursor === 0 ? value : rendered + value.slice(cursor);
}

const ARTIFACT_TEMPLATE_LABEL_BY_KIND: Record<string, string> = {
  document: "Document template",
  presentation: "Presentation template",
  spreadsheet: "Spreadsheet template",
  site: "Site template",
  "google-docs": "Google Doc template",
  "google-slides": "Google Slides template",
  "google-sheets": "Google Sheet template",
  image: "Image template",
  email: "Email template",
  slack: "Slack template",
};

const ARTIFACT_TEMPLATE_GALLERY_KINDS = new Set(["imagegen", "product-design"]);
const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH_REGEX = /^(?:\\\\[^\\]+\\[^\\]+|\/\/[^/]+\/[^/]+)/;

function isAbsoluteSkillDirectory(value: string): boolean {
  return (
    (value.startsWith("/") && !value.startsWith("//")) ||
    WINDOWS_DRIVE_PATH_REGEX.test(value) ||
    WINDOWS_UNC_PATH_REGEX.test(value)
  );
}

function parseCodexArtifactTemplateDirective(
  rawText: string,
): { readonly displayName: string; readonly presentationLabel: string } | null {
  const match = /^::artifact-template(?:\{([^}]*)\})?[ \t]*$/.exec(rawText.trim());
  if (!match) return null;
  const attrs: Record<string, string> = {};
  const attrSource = match[1] ?? "";
  const attrPattern = /([A-Za-z0-9_-]+)=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s}]+))/g;
  for (const attr of attrSource.matchAll(attrPattern)) {
    const key = attr[1];
    if (!key) continue;
    const rawValue = attr[2] ?? attr[3] ?? attr[4] ?? "";
    attrs[key] = rawValue.replace(/\\(.)/g, "$1");
  }
  const artifactKind = attrs.artifact_kind;
  const presentationLabel = artifactKind ? ARTIFACT_TEMPLATE_LABEL_BY_KIND[artifactKind] : undefined;
  const displayName = attrs.display_name?.trim();
  const galleryKind = attrs.gallery_kind;
  const skillDirectory = attrs.skill_directory;
  const skillName = attrs.skill_name;
  if (
    !presentationLabel ||
    !displayName ||
    !skillDirectory ||
    !isAbsoluteSkillDirectory(skillDirectory) ||
    !skillName ||
    !skillName.startsWith("artifact-template-") ||
    (galleryKind !== undefined && !ARTIFACT_TEMPLATE_GALLERY_KINDS.has(galleryKind))
  ) {
    return null;
  }
  return { displayName, presentationLabel };
}

function markdownSegments(
  source: string,
  cwd: string | undefined,
  skills: readonly ThreadFindInlineSkill[] = [],
): string[] {
  const paths = extractMarkdownLinkHrefs(source).flatMap((href) => {
    const hasProtocol = href.split(/[/?#]/, 1)[0]?.includes(":");
    const target = hasProtocol ? null : resolveMarkdownFileLinkTarget(href, cwd);
    return target ? [splitFilePathPosition(target).path] : [];
  });
  const parentSuffixes = buildFileLinkParentSuffixByPath(paths);

  const segments: string[] = [];
  let text = "";
  const flush = () => {
    if (text.trim()) segments.push(text);
    text = "";
  };
  const visit = (node: MarkdownNode, inPre = false, inlineSkills = false): void => {
    if (node.type === "text" || node.type === "raw") {
      const value = inlineSkills ? expandInlineSkills(node.value, skills) : node.value;
      text += inPre ? value : normalizeChatFindText(value);
      return;
    }
    if (node.type !== "element" && node.type !== "root") return;
    if (node.type === "element" && node.tagName === "p" && !inPre) {
      const hasDirectiveCandidate = node.children.some(
        (child) => child.type === "text" && child.value.includes("::artifact-template"),
      );
      if (hasDirectiveCandidate) {
        flush();
        for (const child of node.children) {
          if (child.type !== "text") {
            visit(child, inPre, true);
            continue;
          }
          const lines = child.value.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i]!;
            const template = parseCodexArtifactTemplateDirective(line);
            if (template) {
              flush();
              segments.push(template.displayName, template.presentationLabel);
            } else {
              const value = expandInlineSkills(line, skills);
              text += normalizeChatFindText(value);
              if (i < lines.length - 1) text += " ";
            }
          }
        }
        flush();
        return;
      }
    }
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
          markdownFileLinkLabel(
            target,
            child?.type === "text" ? child.value : undefined,
            parentSuffixes,
          ),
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
    const renderSkills =
      tag === "code" || tag === "a" ? false : inlineSkills || tag === "p" || tag === "li";
    for (const child of node.children) visit(child, inPre || tag === "pre", renderSkills);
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
  readonly skills?: readonly ThreadFindInlineSkill[];
}

function searchablePromptParagraphs(
  text: string,
  skills: readonly ThreadFindInlineSkill[] = [],
): readonly string[] {
  return userPromptParagraphs(text).map((paragraph) => {
    let from = 0;
    let rendered = "";
    for (const reference of composerThreadReferences(paragraph)) {
      rendered +=
        expandInlineSkills(paragraph.slice(from, reference.start), skills) + reference.title;
      from = reference.end;
    }
    return normalizeChatFindText(rendered + expandInlineSkills(paragraph.slice(from), skills));
  });
}

function searchableUserSegments(text: string, options: FindRenderOptions): readonly string[] {
  const skills = options.skills ?? [];
  const { visibleText, contexts } = deriveDisplayedUserMessageState(text);
  const review = parseReviewCommentMessageSegments(visibleText);
  if (review.some((segment) => segment.kind === "review-comment")) {
    return review.flatMap((segment) => {
      if (segment.kind === "text") return searchablePromptParagraphs(segment.text.trim(), skills);
      const comment = segment.comment;
      return [
        normalizeChatFindText(formatWorkspaceRelativePath(comment.filePath, options.workspaceRoot)),
        normalizeChatFindText(`${comment.sectionTitle} · ${comment.rangeLabel}`),
        normalizeChatFindText(comment.text),
        ...(comment.fenceLanguage && comment.fenceLanguage !== "diff" ? [comment.diff] : []),
      ];
    });
  }
  if (contexts.length === 0) return searchablePromptParagraphs(visibleText, skills);
  if (!textContainsInlineTerminalContextLabels(visibleText, contexts)) {
    return [
      normalizeChatFindText([
        ...contexts.map(({ header }) => header),
        expandInlineSkills(visibleText, skills),
      ].join(" ")),
    ];
  }
  let offset = 0;
  let rendered = "";
  for (const { header } of contexts) {
    const label = formatInlineTerminalContextHeader(header);
    const start = visibleText.indexOf(label, offset);
    rendered += expandInlineSkills(visibleText.slice(offset, start), skills) + header;
    offset = start + label.length;
  }
  return [normalizeChatFindText(rendered + expandInlineSkills(visibleText.slice(offset), skills))];
}

function searchableSegments(
  text: string,
  role: FindMatchTarget["role"],
  streaming: boolean,
  options: FindRenderOptions,
): readonly string[] {
  switch (role) {
    case "plan":
      // Plans render `$skill` tokens literally, so they are indexed without skill expansion.
      return [
        normalizeChatFindText(proposedPlanTitle(text) ?? "Proposed plan"),
        ...markdownSegments(stripDisplayedPlanMarkdown(text), options.cwd),
      ];
    case "user":
      return searchableUserSegments(text, options);
    case "assistant":
      return markdownSegments(
        text || (streaming ? "" : "(empty response)"),
        options.cwd,
        options.skills,
      );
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
