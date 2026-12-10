import { useEffect, useRef, useState } from "react";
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
import { getSurfacePreset, MOTION_TIME_SCALE, playSurfaceExit } from "../../lib/motion";
import { useSurfaceMotionSettings } from "../../panelAnimations";
import { useGsapEnter } from "../../hooks/useGsapSurface";
import { useWindowControlsInset } from "../../hooks/useWindowControlsInset";
import { ComposerDictationWaveform } from "./ComposerDictationWaveform";

const neverFocused = () => false;
function useElapsed(active: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) {
      setSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - startedAt) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [active]);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const noStart = () => Promise.resolve();

export function ComposerDictationIndicator() {
  const t = useT();
  const { style: caption } = useWindowControlsInset(0);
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
  const elapsed = useElapsed(visible && state.phase === "recording");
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

  const { active, seconds, profile, reducedMotion } = useSurfaceMotionSettings();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const enterRef = useGsapEnter<HTMLDivElement>("popover", nodeRef);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (visible) {
      setMounted(true);
      return;
    }
    const node = nodeRef.current;
    if (!node) {
      setMounted(false);
      return;
    }
    // Keep the indicator on screen through its exit tween, then let it go.
    const spec = getSurfacePreset("popover");
    const exit = active ? playSurfaceExit(node, spec, { seconds, profile }) : null;
    const ms = exit ? (seconds(spec.exitDuration ?? 0.15) * 1000) / MOTION_TIME_SCALE : 0;
    const timer = window.setTimeout(() => setMounted(false), ms);
    return () => window.clearTimeout(timer);
  }, [visible, active, seconds, profile]);

  if (!visible && !mounted) return null;
  return (
    <div
      ref={enterRef}
      className="fixed inset-x-0 z-50 mx-auto flex w-fit max-w-[90vw] flex-wrap items-center justify-center gap-1 rounded-surface border border-border/60 bg-popover/95 p-1 font-[family-name:var(--font-ui-meta)] text-xs text-popover-foreground backdrop-blur-md"
      style={{ top: (caption.minHeight ?? 0) + 12 }}
      aria-label={t("Dictation in another conversation")}
      role="group"
    >
      {open && (
        <Button type="button" variant="ghost" size="sm" onClick={open} className="min-w-0 max-w-48">
          <span className="truncate">{label}</span>
        </Button>
      )}
      <span className="flex items-center gap-1.5 px-2">
        <ComposerDictationWaveform
          recording={state.phase === "recording"}
          reducedMotion={reducedMotion}
        />
        <span role="status">{composerDictationStatus(state.phase, t)}</span>
        {state.phase === "recording" ? (
          <span className="tabular-nums text-muted-foreground">{elapsed}</span>
        ) : null}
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
          onClick={() => ownerKey && skipComposerDictationCleanup(ownerKey)}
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
