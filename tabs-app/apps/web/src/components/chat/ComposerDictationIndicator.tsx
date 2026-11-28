import { useEffect } from "react";
import { useT } from "~/i18n/I18nProvider";
import { appAtomRegistry } from "../../state/atomRegistry";
import { clientSettingsAtom, useKeybindings } from "../../state/settings";
import {
  IDLE_DICTATION,
  cancelComposerDictation,
  cancelDictationForChangedDestination,
  composerDictationStatus,
  dictationDestinationKey,
  skipComposerDictationCleanup,
  stopComposerDictation,
  useComposerDictationSession,
} from "../../speech/composerDictationSession";
import { useVoiceDestinationRevision } from "../../speech/remoteVoiceDestination";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { Button } from "../ui/button";

const neverFocused = () => false;
const noStart = () => Promise.resolve();

export function ComposerDictationIndicator() {
  const t = useT();
  const destinationRevision = useVoiceDestinationRevision();
  useEffect(
    () =>
      appAtomRegistry.subscribe(clientSettingsAtom, (settings) =>
        cancelDictationForChangedDestination(dictationDestinationKey(settings)),
      ),
    [],
  );
  useEffect(() => {
    cancelDictationForChangedDestination(
      dictationDestinationKey(appAtomRegistry.get(clientSettingsAtom)),
    );
  }, [destinationRevision]);
  useEffect(() => () => cancelComposerDictation(), []);

  const keybindings = useKeybindings();
  const ownerKey = useComposerDictationSession((snapshot) => snapshot.ownerKey);
  const presented = useComposerDictationSession((snapshot) => snapshot.presented);
  const label = useComposerDictationSession((snapshot) => snapshot.label);
  const open = useComposerDictationSession((snapshot) => snapshot.open);
  const state = useComposerDictationSession((snapshot) => snapshot.state);
  const visible =
    ownerKey !== null && !presented && state.phase !== "idle" && state.phase !== "error";
  const stop = () => (ownerKey ? stopComposerDictation(ownerKey) : Promise.resolve());
  const cancel = () => {
    if (ownerKey) cancelComposerDictation(ownerKey);
  };
  useDictationShortcut({
    keybindings,
    speech: {
      available: false,
      state: visible ? state : IDLE_DICTATION,
      start: noStart,
      stop,
      cancel,
    },
    disabled: true,
    terminalOpen: false,
    modelPickerOpen: false,
    ownsFocus: neverFocused,
  });

  if (!visible) return null;
  return (
    <div
      className="fixed inset-x-0 top-3 z-50 mx-auto flex w-fit max-w-[90vw] items-center gap-1 rounded-lg border border-border bg-popover p-1 text-xs text-popover-foreground shadow-sm"
      aria-label={t("Dictation in another conversation")}
      role="group"
    >
      {open && (
        <Button type="button" variant="ghost" size="sm" onClick={open} className="min-w-0">
          <span className="truncate">{label}</span>
        </Button>
      )}
      <span role="status" className="px-1">
        {composerDictationStatus(state.phase, t)}
      </span>
      {state.phase === "recording" && (
        <Button type="button" variant="ghost" size="sm" onClick={() => void stop()}>
          {t("Finish dictation")}
        </Button>
      )}
      {state.phase === "post-processing" && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => skipComposerDictationCleanup(ownerKey)}
        >
          {t("Use original transcript")}
        </Button>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={cancel}>
        {t("Cancel dictation")}
      </Button>
    </div>
  );
}
