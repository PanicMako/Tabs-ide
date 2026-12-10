import type { AssistantCitation } from "@tabs/contracts";
import { collectAssistantCitations } from "@tabs/shared/assistantCitations";
import {
  INLINE_TERMINAL_CONTEXT_PLACEHOLDER,
  type TerminalContextDraft,
} from "./lib/terminalContext";
import {
  collectComposerInlineTokens,
  type ComposerInlineToken,
} from "@tabs/shared/composerInlineTokens";
import { markdownCodeContains, markdownCodeRanges } from "@tabs/shared/markdownCodeRanges";
import { collectComposerModelMentions } from "./components/chat/composerModelMentions";
import { composerThreadReferences } from "./lib/composerThreadReference";
import { inlineReviewComments } from "./reviewCommentContext";

export type ComposerPromptSegment =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "mention";
      path: string;
      source: string;
    }
  | {
      type: "thread" | "review-comment";
      title: string;
      source: string;
    }
  | {
      type: "model";
      instanceId: string;
      model: string;
      source: string;
    }
  | {
      type: "skill";
      name: string;
      source: string;
    }
  | {
      type: "citation";
      citation: AssistantCitation;
      source: string;
    }
  | {
      type: "terminal-context";
      context: TerminalContextDraft | null;
    };

function rangeIncludesIndex(start: number, end: number, index: number): boolean {
  return start <= index && index < end;
}

function pushTextSegment(segments: ComposerPromptSegment[], text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.type === "text") {
    last.text += text;
    return;
  }
  segments.push({ type: "text", text });
}

function forEachPromptSegmentSlice(
  prompt: string,
  visitor: (
    slice:
      | {
          type: "text";
          text: string;
          promptOffset: number;
        }
      | {
          type: "terminal-context";
          promptOffset: number;
        },
  ) => boolean | void,
): boolean {
  let textCursor = 0;

  for (let index = 0; index < prompt.length; index += 1) {
    if (prompt[index] !== INLINE_TERMINAL_CONTEXT_PLACEHOLDER) {
      continue;
    }

    if (
      index > textCursor &&
      visitor({
        type: "text",
        text: prompt.slice(textCursor, index),
        promptOffset: textCursor,
      }) === true
    ) {
      return true;
    }
    if (visitor({ type: "terminal-context", promptOffset: index }) === true) {
      return true;
    }
    textCursor = index + 1;
  }

  if (
    textCursor < prompt.length &&
    visitor({
      type: "text",
      text: prompt.slice(textCursor),
      promptOffset: textCursor,
    }) === true
  ) {
    return true;
  }

  return false;
}

function forEachPromptTextSlice(
  prompt: string,
  visitor: (text: string, promptOffset: number) => boolean | void,
): boolean {
  return forEachPromptSegmentSlice(prompt, (slice) => {
    if (slice.type !== "text") {
      return false;
    }
    return visitor(slice.text, slice.promptOffset);
  });
}

function forEachMentionMatch(
  prompt: string,
  visitor: (
    match: Extract<ComposerInlineToken, { type: "mention" }>,
    promptOffset: number,
  ) => boolean | void,
): boolean {
  const code = markdownCodeRanges(prompt);
  return forEachPromptTextSlice(prompt, (text, promptOffset) => {
    for (const match of collectComposerPromptInlineTokens(text, (offset) =>
      markdownCodeContains(code, promptOffset + offset),
    )) {
      if (match.type !== "mention") {
        continue;
      }
      if (visitor(match, promptOffset) === true) {
        return true;
      }
    }
    return false;
  });
}

export function collectComposerPromptInlineTokens(
  text: string,
  isLiteral?: (offset: number) => boolean,
) {
  const code = isLiteral ? [] : markdownCodeRanges(text);
  const literal = isLiteral ?? ((offset: number) => markdownCodeContains(code, offset));
  const tokens = collectComposerInlineTokens(text).filter((token) => !literal(token.start));
  const citations = collectAssistantCitations(text).filter((match) => !literal(match.start));
  const contexts = [
    ...Array.from(composerThreadReferences(text), (reference) => ({
      ...reference,
      type: "thread" as const,
    })),
    ...Array.from(inlineReviewComments(text), (reference) => ({
      ...reference,
      type: "review-comment" as const,
    })),
  ].filter(
    (reference) =>
      !literal(reference.start) &&
      !citations.some(
        (citation) => reference.start < citation.end && reference.end > citation.start,
      ),
  );
  const models = collectComposerModelMentions(text)
    .filter(
      (mention) =>
        /\s/.test(text[mention.end] ?? "") &&
        !literal(mention.start) &&
        !tokens.some((token) => mention.start < token.end && mention.end > token.start) &&
        !contexts.some((context) => mention.start < context.end && mention.end > context.start) &&
        !citations.some((citation) => mention.start < citation.end && mention.end > citation.start),
    )
    .map((mention) => ({ ...mention, type: "model" as const }));
  if (citations.length === 0 && contexts.length === 0 && models.length === 0) return tokens;

  // A mention or skill can appear in the label of a citation or conversation.
  const references = [
    ...contexts,
    ...models,
    ...citations.map((match) => ({ ...match, type: "citation" as const })),
  ];
  return [
    ...tokens.filter(
      (token) =>
        !references.some((reference) => token.start < reference.end && token.end > reference.start),
    ),
    ...references,
  ].sort((left, right) => left.start - right.start);
}

function splitPromptTextIntoComposerSegments(
  text: string,
  preserveSkillText = false,
  isLiteral?: (offset: number) => boolean,
): ComposerPromptSegment[] {
  const segments: ComposerPromptSegment[] = [];
  if (!text) {
    return segments;
  }

  const tokenMatches = collectComposerPromptInlineTokens(text, isLiteral);
  let cursor = 0;
  for (const match of tokenMatches) {
    if (match.start < cursor) {
      continue;
    }

    if (match.start > cursor) {
      pushTextSegment(segments, text.slice(cursor, match.start));
    }

    if (match.type === "citation") {
      segments.push({ type: "citation", citation: match.citation, source: match.source });
    } else if (match.type === "thread" || match.type === "review-comment") {
      segments.push({ type: match.type, title: match.title, source: match.source });
    } else if (match.type === "model") {
      segments.push({
        type: "model",
        instanceId: match.instanceId,
        model: match.model,
        source: match.source,
      });
    } else if (match.type === "mention") {
      segments.push({
        type: "mention",
        path: match.value,
        source: match.source,
      });
    } else if (preserveSkillText) {
      pushTextSegment(segments, match.source);
    } else {
      segments.push({ type: "skill", name: match.value, source: match.source });
    }

    cursor = match.end;
  }

  if (cursor < text.length) {
    pushTextSegment(segments, text.slice(cursor));
  }

  return segments;
}

export function selectionTouchesMentionBoundary(
  prompt: string,
  start: number,
  end: number,
): boolean {
  if (!prompt || start >= end) {
    return false;
  }

  return forEachMentionMatch(prompt, (match, promptOffset) => {
    const mentionStart = promptOffset + match.start;
    const mentionEnd = promptOffset + match.end;
    const beforeMentionIndex = mentionStart - 1;
    const afterMentionIndex = mentionEnd;

    if (
      beforeMentionIndex >= 0 &&
      /\s/.test(prompt[beforeMentionIndex] ?? "") &&
      rangeIncludesIndex(start, end, beforeMentionIndex)
    ) {
      return true;
    }

    if (
      afterMentionIndex < prompt.length &&
      /\s/.test(prompt[afterMentionIndex] ?? "") &&
      rangeIncludesIndex(start, end, afterMentionIndex)
    ) {
      return true;
    }
    return false;
  });
}

export function splitPastedPromptIntoComposerSegments(text: string): ComposerPromptSegment[] {
  if (!text) return [];
  const segments = splitPromptTextIntoComposerSegments(`${text} `, true);
  const last = segments.at(-1);
  if (last?.type === "text") {
    last.text = last.text.slice(0, -1);
    if (last.text.length === 0) segments.pop();
  }
  return segments;
}

export function splitPromptIntoComposerSegments(
  prompt: string,
  terminalContexts: ReadonlyArray<TerminalContextDraft> = [],
): ComposerPromptSegment[] {
  if (!prompt) {
    return [];
  }

  const segments: ComposerPromptSegment[] = [];
  const code = markdownCodeRanges(prompt);
  let terminalContextIndex = 0;
  forEachPromptSegmentSlice(prompt, (slice) => {
    if (slice.type === "text") {
      segments.push(
        ...splitPromptTextIntoComposerSegments(slice.text, false, (offset) =>
          markdownCodeContains(code, slice.promptOffset + offset),
        ),
      );
      return false;
    }

    segments.push({
      type: "terminal-context",
      context: terminalContexts[terminalContextIndex] ?? null,
    });
    terminalContextIndex += 1;
    return false;
  });

  return segments;
}
