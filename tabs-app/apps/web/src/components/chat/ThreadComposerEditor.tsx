import type { EnvironmentId, ThreadId } from "@tabs/contracts";
import { type ComponentProps, type RefObject, useLayoutEffect } from "react";
import { clampCollapsedComposerCursor } from "../../composer-logic";
import { useComposerDraftSelection } from "../../state/composerDrafts";
import { ComposerPromptEditor } from "../ComposerPromptEditor";

export function ThreadComposerEditor({
  threadId,
  environmentId,
  overrideValue,
  promptRef,
  cursorRef,
  ...props
}: Omit<ComponentProps<typeof ComposerPromptEditor>, "value" | "cursor"> & {
  threadId: ThreadId;
  environmentId: EnvironmentId | undefined;
  overrideValue?: string | undefined;
  promptRef: RefObject<string>;
  cursorRef: RefObject<number>;
}) {
  const prompt = useComposerDraftSelection(threadId, environmentId, (draft) => draft.prompt);
  const value = overrideValue ?? prompt;
  const cursor = clampCollapsedComposerCursor(value, cursorRef.current);
  useLayoutEffect(() => {
    if (overrideValue === undefined) promptRef.current = value;
  }, [overrideValue, promptRef, value]);
  return <ComposerPromptEditor {...props} value={value} cursor={cursor} />;
}
