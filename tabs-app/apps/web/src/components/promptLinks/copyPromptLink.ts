import { repositoryGroupingKeyOf, type ModelSelection, type ServerProvider } from "@tabs/contracts";
import {
  buildNewThreadLink,
  parsePromptLinkRepository,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  sanitizeLinkedPrompt,
  type PromptLinkRepository,
} from "@tabs/shared/promptLinks";
import { writeClipboardTextWithNativeFallback } from "~/hooks/useCopyToClipboard";
import type { MessageResolver } from "~/i18n/messages";
import { INLINE_TERMINAL_CONTEXT_PLACEHOLDER } from "~/lib/terminalContext";
import type { Project, Thread } from "~/types";
import { recallableComposerPrompt } from "../chat/composerPromptHistory";
import { toastManager } from "../ui/toast";
import { enqueuePromptLink } from "./promptLinkInbox";

const IMAGE_ONLY_BOOTSTRAP_PROMPT =
  "[User attached one or more images without additional text. Respond using the conversation context and the attached image(s).]";

function shareablePrompt(raw: string): string | null {
  const prompt = raw.replaceAll(INLINE_TERMINAL_CONTEXT_PLACEHOLDER, "").trim();
  if (
    prompt.length === 0 ||
    prompt.length > PROMPT_LINK_MAX_PROMPT_LENGTH ||
    !sanitizeLinkedPrompt(prompt).text
  ) {
    return null;
  }
  return prompt;
}

export function sentPromptLink(text: string): string | null {
  const prompt = shareablePrompt(recallableComposerPrompt(text));
  return prompt && prompt !== IMAGE_ONLY_BOOTSTRAP_PROMPT ? buildNewThreadLink({ prompt }) : null;
}

function promptLinkRepository(
  project: Pick<Project, "repositoryIdentity"> | undefined,
): PromptLinkRepository | null {
  const identity = project?.repositoryIdentity;
  if (!identity) return null;
  const key = repositoryGroupingKeyOf(identity);
  return key.startsWith("github.com/")
    ? parsePromptLinkRepository(key.slice("github.com/".length))
    : null;
}

export function draftPromptLinks(input: {
  readonly draft: {
    readonly prompt: string;
    readonly activeProvider: string | null;
    readonly modelSelectionByProvider: Readonly<Record<string, ModelSelection | undefined>>;
  };
  readonly project: Pick<Project, "repositoryIdentity" | "defaultModelSelection"> | undefined;
  readonly thread:
    | Pick<Thread, "session" | "latestTurn" | "modelSelection" | "messages" | "visibleItemCount">
    | undefined;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>;
  readonly defaultModelSelection: ModelSelection | null;
}): { readonly plain: string; readonly contextual: string | null } | null {
  const { draft, project, thread, providers } = input;
  const prompt = shareablePrompt(draft.prompt);
  if (prompt === null) return null;
  const plain = buildNewThreadLink({ prompt });

  const repository = promptLinkRepository(project);
  if (!repository) return { plain, contextual: null };

  const threadStarted =
    thread &&
    (thread.session !== null ||
      thread.latestTurn !== null ||
      thread.messages.length > 0 ||
      (thread.visibleItemCount ?? 0) > 0);
  const defaultSelection =
    thread?.modelSelection ?? project?.defaultModelSelection ?? input.defaultModelSelection;
  const instanceId = threadStarted
    ? thread.modelSelection.instanceId
    : (draft.activeProvider ?? defaultSelection?.instanceId);
  const draftSelection = Object.values(draft.modelSelectionByProvider).find(
    (candidate) => candidate?.instanceId === instanceId,
  );
  const selection =
    draftSelection ?? (defaultSelection?.instanceId === instanceId ? defaultSelection : null);
  const provider = providers.find((entry) => entry.instanceId === selection?.instanceId)?.driver;
  const contextual =
    provider && selection
      ? buildNewThreadLink({ prompt, repository, provider, model: selection.model })
      : null;
  return { plain, contextual };
}

export async function copyPromptLink(link: string, t: MessageResolver): Promise<void> {
  try {
    await writeClipboardTextWithNativeFallback(link);
    toastManager.add({ type: "success", title: t("Prompt link copied") });
  } catch {
    toastManager.add({ type: "error", title: t("Could not copy the prompt link") });
  }
}

export async function openCopiedPromptLink(
  readClipboardText: (type: "clipboard") => Promise<string>,
  t: MessageResolver,
): Promise<void> {
  let text: string;
  try {
    text = (await readClipboardText("clipboard")).trim();
  } catch {
    toastManager.add({ type: "error", title: t("Could not read the clipboard") });
    return;
  }
  if (!enqueuePromptLink(text)) {
    toastManager.add({ type: "error", title: t("No Tabs prompt link found on the clipboard") });
  }
}
