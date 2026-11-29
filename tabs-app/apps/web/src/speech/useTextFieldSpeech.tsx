import { useId, useLayoutEffect, useRef } from "react";
import { voiceInputBlocksSubmission } from "@tabs/client-runtime/voice-input";
import { ComposerDictationButton } from "../components/chat/ComposerDictationButton";
import { toastManager } from "../components/ui/toast";
import { useClientSettings, useKeybindings } from "../state/settings";
import {
  finishComposerDictationForSend,
  useComposerDictationSession,
} from "./composerDictationSession";

/** A recording belongs to the textarea that started it and ends when that field is replaced. */
export function useTextFieldSpeech<
  Field extends HTMLTextAreaElement | HTMLInputElement = HTMLTextAreaElement,
>(input: {
  readonly scope: string;
  readonly label: string;
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly disabled?: boolean;
  readonly maxLength?: number;
}) {
  const id = useId();
  const ownerKey = JSON.stringify([input.scope, id]);
  const fieldRef = useRef<Field>(null);
  const formatForField = (text: string) =>
    fieldRef.current?.localName === "input" ? text.replace(/[\r\n]/g, " ") : text;
  const keybindings = useKeybindings();
  const enabled = useClientSettings().voiceInputEnabled;
  const recordingState = useComposerDictationSession((snapshot) =>
    snapshot.ownerKey === ownerKey ? snapshot.state : null,
  );
  const readOnly = recordingState !== null && voiceInputBlocksSubmission(recordingState);
  const preparing = recordingState?.phase === "preparing";
  const owner = useRef({ ownerKey, disabled: input.disabled });
  useLayoutEffect(() => {
    owner.current = { ownerKey, disabled: input.disabled };
  }, [input.disabled, ownerKey]);

  return {
    fieldRef,
    readOnly,
    preparing,
    finish: async () => {
      if (input.disabled) return null;
      const finishing = finishComposerDictationForSend(ownerKey);
      if (!finishing) return input.text;
      const field = fieldRef.current;
      const text = await finishing;
      if (
        text === null ||
        !field?.isConnected ||
        field !== fieldRef.current ||
        owner.current.ownerKey !== ownerKey ||
        owner.current.disabled ||
        (input.maxLength !== undefined && text.length > input.maxLength)
      ) {
        return null;
      }
      return formatForField(text);
    },
    controls: enabled ? (
      <div
        role="group"
        aria-label={`Voice input for ${input.label}`}
        className="flex items-center gap-1 empty:hidden"
      >
        <ComposerDictationButton
          ownerKey={ownerKey}
          label={input.label}
          keybindings={keybindings}
          terminalOpen={false}
          targetRef={fieldRef}
          disabled={input.disabled ?? false}
          readDraft={() => {
            const field = fieldRef.current;
            const text = field?.value ?? input.text;
            const start = field?.selectionStart ?? text.length;
            return { text, selection: { start, end: field?.selectionEnd ?? start } };
          }}
          commitDraft={(text, selection) => {
            if (input.maxLength !== undefined && text.length > input.maxLength) {
              toastManager.add({
                type: "warning",
                title: "Dictated text is too long",
                description: `This field accepts at most ${input.maxLength.toLocaleString()} characters.`,
              });
              return;
            }
            input.onTextChange(formatForField(text));
            const field = fieldRef.current;
            window.requestAnimationFrame(() => {
              if (
                !field?.isConnected ||
                field !== fieldRef.current ||
                owner.current.ownerKey !== ownerKey
              )
                return;
              field.focus({ preventScroll: true });
              field.setSelectionRange(selection.start, selection.end);
            });
          }}
        />
      </div>
    ) : null,
  };
}
