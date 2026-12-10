import { splitClaudeUltrathinkPrefix } from "./model.ts";
import { parseOvermindStartMessage } from "./overmind.ts";
import { stripWorkspaceAgentGuidance } from "./workspaceAgentAction.ts";

export interface ExtractedTerminalContexts {
  promptText: string;
  contextCount: number;
  previewTitle: string | null;
  contexts: ParsedTerminalContextEntry[];
}

export interface DisplayedUserMessageState {
  visibleText: string;
  copyText: string;
  /** The message starts an Overmind plan; `visibleText` is just its goal. */
  overmind: boolean;
  contextCount: number;
  previewTitle: string | null;
  contexts: ParsedTerminalContextEntry[];
}

export interface ParsedTerminalContextEntry {
  header: string;
  body: string;
}

const TRAILING_TERMINAL_CONTEXT_BLOCK_PATTERN =
  /\n*<terminal_context>\n([\s\S]*?)\n<\/terminal_context>\s*$/;

export function extractTrailingTerminalContexts(prompt: string): ExtractedTerminalContexts {
  const match = TRAILING_TERMINAL_CONTEXT_BLOCK_PATTERN.exec(prompt);
  if (!match) {
    return {
      promptText: prompt,
      contextCount: 0,
      previewTitle: null,
      contexts: [],
    };
  }
  const promptText = prompt.slice(0, match.index).replace(/\n+$/, "");
  const parsedContexts = parseTerminalContextEntries(match[1] ?? "");
  return {
    promptText,
    contextCount: parsedContexts.length,
    previewTitle:
      parsedContexts.length > 0
        ? parsedContexts
            .map(({ header, body }) => (body.length > 0 ? `${header}\n${body}` : header))
            .join("\n\n")
        : null,
    contexts: parsedContexts,
  };
}

export function deriveDisplayedUserMessageState(prompt: string): DisplayedUserMessageState {
  prompt = stripWorkspaceAgentGuidance(prompt);
  const extractedContexts = extractTrailingTerminalContexts(prompt);
  // The lead's Overmind instructions stay behind the scenes; people see their goal.
  const overmindGoal = parseOvermindStartMessage(extractedContexts.promptText);
  // A copy sent at ultrathink keeps its Ultrathink line, so pasting it resends the same way.
  const ultrathinkLine =
    splitClaudeUltrathinkPrefix(extractedContexts.promptText).prefix !== "" ? "Ultrathink:\n" : "";
  return {
    visibleText: overmindGoal ?? extractedContexts.promptText,
    copyText: overmindGoal === null ? prompt : `${ultrathinkLine}/overmind ${overmindGoal}`,
    overmind: overmindGoal !== null,
    contextCount: extractedContexts.contextCount,
    previewTitle: extractedContexts.previewTitle,
    contexts: extractedContexts.contexts,
  };
}

/** A text preview for a user prompt without generated workspace guidance. */
export function visibleUserPromptText(prompt: string): string {
  const text = stripWorkspaceAgentGuidance(prompt);
  return parseOvermindStartMessage(text) ?? text;
}

function parseTerminalContextEntries(block: string): ParsedTerminalContextEntry[] {
  const entries: ParsedTerminalContextEntry[] = [];
  let current: { header: string; bodyLines: string[] } | null = null;

  const commitCurrent = () => {
    if (!current) {
      return;
    }
    entries.push({
      header: current.header,
      body: current.bodyLines.join("\n").trimEnd(),
    });
    current = null;
  };

  for (const rawLine of block.split("\n")) {
    const headerMatch = /^- (.+):$/.exec(rawLine);
    if (headerMatch) {
      commitCurrent();
      current = {
        header: headerMatch[1]!,
        bodyLines: [],
      };
      continue;
    }
    if (!current) {
      continue;
    }
    if (rawLine.startsWith("  ")) {
      current.bodyLines.push(rawLine.slice(2));
      continue;
    }
    if (rawLine.length === 0) {
      current.bodyLines.push("");
    }
  }

  commitCurrent();
  return entries;
}

/** The paragraphs rendered by the plain-text user prompt. */
export function userPromptParagraphs(text: string): string[] {
  return text
    .replace(/^(?:[\t ]*\r?\n)+|(?:\r?\n[\t ]*)+$/g, "")
    .split(/\r?\n[\t ]*\r?\n(?:[\t ]*\r?\n)*/);
}
