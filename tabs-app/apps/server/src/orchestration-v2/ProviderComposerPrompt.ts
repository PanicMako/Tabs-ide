import type { OrchestrationV2ConversationMessage, ProviderDriverKind } from "@tabs/contracts";
import {
  projectComposerContextForProvider,
  replaceComposerContextReferences,
} from "@tabs/shared/composerContextReferences";
import {
  stripGeneratedComputerGuidance,
  workspaceAgentAction,
} from "@tabs/shared/workspaceAgentAction";
import type { ProviderAdapterV2TurnMessage } from "./ProviderAdapter.ts";

type DesktopIntent = NonNullable<ProviderAdapterV2TurnMessage["computerUseIntent"]>;

export interface DesktopTask {
  readonly text: string;
  readonly attachments: ReadonlyArray<{ readonly name: string; readonly mimeType?: string }>;
  readonly computerUseIntent?: DesktopIntent;
}

function desktopRequest(text: string): boolean {
  if (!/\b(?:desktop|computer|mac|macOS|pc|windows app)\b/i.test(text)) return false;
  // Only recognize an imperative or direct request at a clause boundary.
  // “How do I use my Mac?” and “Don't use my Mac” both contain “use my Mac”.
  const clauses = text.split(/[.!?;]\s+|\n+|,\s+(?:and\s+)?then\s+/i);
  return clauses.some((clause) => {
    const command = clause
      .trimStart()
      .slice(0, 256)
      .replace(/^(?:[-*]\s+|(?:hey|hi|first|next|then|if possible|please),?\s+)/i, "")
      .replace(
        /^(?:(?:can|could|will|would) you|i (?:need|want) you to|i(?:['’]d| would) like you to)\s+/i,
        "",
      )
      .replace(/^(?:please,?\s+)?(?:go ahead and\s+)?/i, "");
    return (
      /^(?:use|control|operate|interact with) (?:the |my |this |your )?(?:(?:codex |tabs |native )?(?:computer[ -]use|desktop (?:control|automation))|computer|desktop|mac|pc)\b/i.test(
        command,
      ) ||
      /^(?:open|launch|click|type|press|drag|scroll|select|inspect|take a screenshot of)\b.{0,120}\b(?:desktop (?:app|window)|(?:my|the|this) (?:mac|desktop|computer|PC)|macOS|windows app)\b/i.test(
        command,
      )
    );
  });
}

// After Stop, an action or a reference to a prior window cannot identify a
// new target. Require a launch/switch request with a named destination.
function namesNewTarget(body: string): boolean {
  const target =
    /^(?:please\s+)?(?:new (?:desktop )?task[\s:,-]+)?(?:open|launch|switch to)\s+(.+)/is.exec(
      body,
    )?.[1];
  if (!target || !/[\p{L}\p{N}]/u.test(target)) return false;
  if (
    /\b(?:again|previous|last|same|that|this|it|those|take over|where you left off|revoked|denied|stopped|released|attached)\b/i.test(
      target,
    )
  )
    return false;
  return !/^(?:(?:the|my|a|an|new|other|old|current|desktop)\s+)*(?:app|application|window|file|document|tab|one)\b/i.test(
    target,
  );
}

function desktopTextIntent(prompt: string): DesktopIntent {
  const action = workspaceAgentAction(prompt);
  if (action && action !== "computer") return "other-action";
  // A label can look like a command, an app name, or a stale window reference.
  const text = replaceComposerContextReferences(prompt, () => " ");
  if (
    /\.tabs\.json\b|\bwindow:[\w-]+|\bnative-window\b|\bcomputer_\w+|\b(?:attached|denied|revoked|previous|expired|same) (?:desktop |Tabs )?window\b/i.test(
      text,
    )
  )
    return "tabs";
  // A pasted selector above can narrow the route even inside a code sample.
  // Never start a desktop task from a code sample or legacy context block.
  const block = text.search(
    /^[ \t]*(?:`{3}|~{3}|<(?:terminal_context|element_context|preview_annotation|review_comment)\b)/m,
  );
  const request = block < 0 ? text : text.slice(0, block);
  if (!action && !desktopRequest(request)) return "none";
  const body = action ? request.replace(/^.*?[@/]computer(?=\s|$)/is, "").trim() : request.trim();
  if (/^(?:please )?(?:continue|resume|finish|retry|again|pick up|keep going|go on)\b/i.test(body))
    return "continue";
  return action && namesNewTarget(body) ? "new-target" : "request";
}

export function computerUseIntent(message: DesktopTask) {
  const intent =
    message.computerUseIntent ?? desktopTextIntent(stripGeneratedComputerGuidance(message.text));
  // Browser and device actions also carry .tabs.json references.
  if (intent === "other-action") return "none";
  // A real attachment narrows desktop routing, including after a provider restart.
  if (
    message.attachments.some(
      ({ name, mimeType }) =>
        /\.tabs\.json$/i.test(name) ||
        mimeType?.toLowerCase() === "application/vnd.tabs.surface+json",
    )
  )
    return "tabs";
  return intent;
}

/** Classify the current request once, before any quoted context can affect routing.
 * Codex gets live controller instructions. Other providers keep the composer guidance. */
export function projectProviderComposerPrompt(
  driver: ProviderDriverKind,
  message: Pick<OrchestrationV2ConversationMessage, "text" | "context">,
): Pick<ProviderAdapterV2TurnMessage, "text" | "computerUseIntent"> {
  const codex = driver === "codex";
  const text = codex ? stripGeneratedComputerGuidance(message.text) : message.text;
  return {
    ...(codex ? { computerUseIntent: desktopTextIntent(text) } : {}),
    text: projectComposerContextForProvider({ text, records: message.context?.records ?? [] }),
  };
}
