import type { PreparedConnection } from "@tabs/client-runtime/connection";
import {
  postProcessEnvironmentTranscript,
  VoiceInputController,
  voiceInputBlocksSubmission,
  type VoiceDraftSnapshot,
  type VoiceInputState,
} from "@tabs/client-runtime/voice-input";
import type {
  ClientSettings,
  SpeechCustomWords,
  SpeechStreamText,
  SpeechTranscriptionOptions,
} from "@tabs/contracts";
import { resolveSpeechVocabulary } from "@tabs/shared/speech";
import { useLayoutEffect } from "react";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { m, msg, type MessageResolver } from "../i18n/messages";
import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import { createBrowserVoiceInputPlatform, runSpeech } from "./browserVoiceInput";
import { readRemoteVoiceDestination, readVoiceDestinationRevision } from "./remoteVoiceDestination";

export const IDLE_DICTATION: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export function composerDictationStatus(phase: VoiceInputState["phase"], t: MessageResolver) {
  switch (phase) {
    case "preparing":
      return t("Preparing dictation");
    case "recording":
      return t("Recording");
    case "transcribing":
      return t("Transcribing");
    case "post-processing":
      return t("Cleaning transcript");
    default:
      return null;
  }
}

export type DictationSelection = { readonly start: number; readonly end: number };
export type DictationCommitOptions = { readonly sendRequested: boolean };
export type DictationDraft = {
  readonly text: string;
  readonly selection: DictationSelection;
};

export type ComposerDictationTarget = {
  readonly ownerKey: string;
  readonly label: string;
  readonly readDraft: () => DictationDraft | null;
  readonly commitDraft: (
    text: string,
    selection: DictationSelection,
    options: DictationCommitOptions,
  ) => boolean;
  readonly persistentDraft?:
    | {
        readonly readText: () => string | null;
        readonly commitText: (text: string) => void;
        readonly open: () => void;
      }
    | undefined;
};

type ActiveDictation = {
  readonly target: ComposerDictationTarget;
  readonly controller: VoiceInputController;
  readonly prepared: PreparedConnection;
  readonly destination: string;
  pending: ((text: string | null) => void) | null;
  committedText: string | null;
};

export const useComposerDictationSession = create<{
  ownerKey: string | null;
  label: string | null;
  open: (() => void) | null;
  presented: boolean;
  state: VoiceInputState;
  level: number;
  preview: SpeechStreamText | null;
}>(() => ({
  ownerKey: null,
  label: null,
  open: null,
  presented: false,
  state: IDLE_DICTATION,
  level: 0,
  preview: null,
}));

let active: ActiveDictation | null = null;
const presentedTargets = new Map<ComposerDictationTarget, number>();

function presentedTarget(ownerKey: string): ComposerDictationTarget | null {
  return [...presentedTargets.keys()].findLast((target) => target.ownerKey === ownerKey) ?? null;
}

export function usePresentComposerDictationTarget(
  target: ComposerDictationTarget,
  presented: boolean,
) {
  useLayoutEffect(() => {
    if (!presented) return;
    presentedTargets.set(target, (presentedTargets.get(target) ?? 0) + 1);
    if (active?.target.ownerKey === target.ownerKey) {
      useComposerDictationSession.setState({ presented: true });
    }
    return () => {
      const remaining = (presentedTargets.get(target) ?? 1) - 1;
      if (remaining === 0) presentedTargets.delete(target);
      else presentedTargets.set(target, remaining);
      if (active?.target.ownerKey !== target.ownerKey || presentedTarget(target.ownerKey)) return;
      if (!active.target.persistentDraft) cancelComposerDictation(target.ownerKey);
      else useComposerDictationSession.setState({ presented: false });
    };
  }, [presented, target]);
}

export function stopComposerDictation(ownerKey: string): Promise<void> {
  return active?.target.ownerKey === ownerKey ? active.controller.stop() : Promise.resolve();
}

export function skipComposerDictationCleanup(ownerKey: string) {
  if (active?.target.ownerKey === ownerKey) active.controller.skipPostProcessing();
}

export function cancelComposerDictation(ownerKey?: string) {
  const recording = active;
  if (!recording || (ownerKey !== undefined && recording.target.ownerKey !== ownerKey)) return;
  active = null;
  recording.pending?.(null);
  recording.controller.dispose();
  useComposerDictationSession.setState({
    ownerKey: null,
    label: null,
    open: null,
    presented: false,
    state: IDLE_DICTATION,
    level: 0,
    preview: null,
  });
}

export function dictationDestinationKey(settings: ClientSettings): string {
  return JSON.stringify([
    settings.voiceInputEnabled,
    readVoiceDestinationRevision(),
    readRemoteVoiceDestination() !== null
      ? null
      : settings.voiceAppleSpeechEnabled
        ? "apple-speech"
        : [settings.voiceTranscriptionProvider, settings.voiceCloudModel],
  ]);
}

export function cancelDictationForChangedDestination(destination: string) {
  if (active && active.destination !== destination) cancelComposerDictation();
}

/** Undefined leaves normal Send alone. A null result never submits the typed draft. */
export function finishComposerDictationForSend(
  ownerKey: string,
): Promise<string | null> | undefined {
  const recording = active;
  if (
    !recording ||
    recording.target.ownerKey !== ownerKey ||
    !voiceInputBlocksSubmission(recording.controller.currentState)
  )
    return;
  if (recording.pending || recording.controller.currentState.phase === "preparing") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    recording.pending = resolve;
    void recording.controller.stop();
  });
}

export function startComposerDictation(input: {
  readonly target: ComposerDictationTarget;
  readonly prepared: PreparedConnection;
  readonly settings: ClientSettings;
  readonly projectWords: SpeechCustomWords;
  readonly projectName: string | null;
}) {
  const { target, prepared, settings, projectWords, projectName } = input;
  if (active && voiceInputBlocksSubmission(active.controller.currentState))
    return Promise.resolve();
  const destination = dictationDestinationKey(settings);
  if (
    active?.target.ownerKey === target.ownerKey &&
    active.prepared === prepared &&
    active.destination === destination &&
    active.controller.currentState.phase === "error"
  )
    return active.controller.start();
  cancelComposerDictation();

  const vocabulary = resolveSpeechVocabulary({
    personal: settings.speechCustomWords,
    project: projectWords,
    hints: [projectName ?? ""],
  });
  const cleanupAllowed = () =>
    settings.speechCleanupEnabled && appAtomRegistry.get(clientSettingsAtom).speechCleanupEnabled;
  const correctionCue = settings.speechCorrectionWord.trim();
  const correctionOptions = () =>
    cleanupAllowed() && correctionCue ? { speechCorrectionWord: correctionCue } : {};
  let revision = 0;
  let lastText: string | undefined;
  let recording: ActiveDictation;
  const current = () => active === recording;
  const liveTarget = () =>
    presentedTargets.has(target) ? target : presentedTarget(target.ownerKey);
  const readDraft = (): VoiceDraftSnapshot | null => {
    const live = liveTarget();
    const storedText = live ? null : target.persistentDraft?.readText();
    const draft = live
      ? live.readDraft()
      : storedText === null || storedText === undefined
        ? null
        : { text: storedText, selection: { start: storedText.length, end: storedText.length } };
    if (!draft) return null;
    if (lastText !== draft.text) {
      lastText = draft.text;
      revision += 1;
    }
    return { ownerKey: target.ownerKey, ...draft, revision };
  };
  const platform = createBrowserVoiceInputPlatform({
    prepared,
    getStreamingEnabled: () => settings.speechStreaming,
    getCloudProvider: () =>
      settings.voiceTranscriptionProvider === "local"
        ? null
        : { provider: settings.voiceTranscriptionProvider, model: settings.voiceCloudModel },
    getTranscriptionOptions: (): SpeechTranscriptionOptions => ({
      speechLanguage: settings.speechLanguage,
      speechTranslateToEnglish: settings.speechTranslateToEnglish,
      speechCustomWords: vocabulary,
      speechRemoveFillerWords: settings.speechRemoveFillerWords,
      speechSilenceFiltering: settings.speechSilenceFiltering,
      ...correctionOptions(),
    }),
    getMicrophoneId: chooseRecordingMicrophone,
    onLevel: (level) => {
      if (current()) useComposerDictationSession.setState({ level });
    },
    onDurationLimit: () => void stopComposerDictation(target.ownerKey),
    onText: (preview) => {
      if (current()) useComposerDictationSession.setState({ preview });
    },
    onError: (message) => {
      if (current()) void recording.controller.interruptRecording(message);
    },
    onDestinationInvalidated: () => {
      if (current()) cancelComposerDictation(target.ownerKey);
    },
  });
  const controller = new VoiceInputController({
    retryFailedRecording: true,
    postProcess: (transcript, { signal, draft }) => {
      if (!cleanupAllowed() || !current()) return null;
      const limit = 1_024;
      const start = Math.max(0, Math.min(draft.selection.start, draft.text.length));
      const end = Math.max(start, Math.min(draft.selection.end, draft.text.length));
      const before = draft.text.slice(Math.max(0, start - limit), start);
      const selected = draft.text.slice(start, Math.min(end, start + limit));
      return runSpeech(
        postProcessEnvironmentTranscript(
          prepared,
          transcript,
          {
            text: before + selected + draft.text.slice(end, end + limit),
            selection: { start: before.length, end: before.length + selected.length },
          },
          {
            speechCustomWords: vocabulary,
            speechPostProcessingPrompt: settings.speechPostProcessingPrompt,
            ...correctionOptions(),
          },
          current,
        ),
        { signal },
      ).then((result) => result.text);
    },
    onPostProcessingError: () =>
      toastManager.add({
        type: "warning",
        title: m(msg("Transcript clean-up failed")),
        description: m(msg("The original transcript was added.")),
      }),
    recorder: platform.recorder,
    getTranscriber: () => platform.transcriber,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => undefined,
    releaseRecording: async () => platform.cancelRecording(),
    deleteRecording: platform.deleteRecording,
    readDraft,
    commitDraft: (text, selection) => {
      if (!current()) return;
      const live = liveTarget();
      if (live) {
        if (!live.commitDraft(text, selection, { sendRequested: recording.pending !== null }))
          return;
      } else if (target.persistentDraft) {
        target.persistentDraft.commitText(text);
      } else {
        return;
      }
      recording.committedText = text;
    },
    onStateChange: (state) => {
      if (!current()) return;
      useComposerDictationSession.setState({
        state,
        ...(state.phase === "recording" || state.phase === "transcribing" ? {} : { preview: null }),
      });
      if (state.phase === "error") {
        toastManager.add({
          type: "error",
          title: m(msg("Voice input")),
          description: state.error ?? "",
        });
      }
      if (state.phase !== "idle" && state.phase !== "error") return;
      const resolve = recording.pending;
      recording.pending = null;
      resolve?.(state.phase === "idle" ? recording.committedText : null);
      recording.committedText = null;
    },
  });
  recording = { target, prepared, destination, controller, pending: null, committedText: null };
  active = recording;
  useComposerDictationSession.setState({
    ownerKey: target.ownerKey,
    label: target.label,
    open: target.persistentDraft?.open ?? null,
    presented: presentedTarget(target.ownerKey) !== null,
    level: 0,
    preview: null,
  });
  return controller.start();
}
