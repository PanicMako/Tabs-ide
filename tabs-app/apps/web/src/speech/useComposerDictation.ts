import {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  selectEnvironmentSpeechModel,
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@tabs/client-runtime/voice-input";
import type { PreparedConnection } from "@tabs/client-runtime/connection";
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@tabs/contracts";
import { chooseSetupSpeechModel } from "@tabs/shared/speech";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { toastManager } from "../components/ui/toast";
import { m, msg } from "../i18n/messages";
import { useClientSettings, useServerSettings } from "../state/settings";
import {
  readAppleSpeechStatus,
  refreshAppleSpeechStatus,
  requestAppleSpeechMicrophonePermission,
  supportsAppleSpeechLocale,
  useAppleSpeechStatus,
} from "./appleSpeech";
import { runSpeech } from "./browserVoiceInput";
import {
  IDLE_DICTATION,
  cancelComposerDictation,
  skipComposerDictationCleanup,
  startComposerDictation,
  stopComposerDictation,
  useComposerDictationSession,
  usePresentComposerDictationTarget,
  type ComposerDictationTarget,
} from "./composerDictationSession";
import { preferredSpeechLanguages } from "./preferredSpeechLanguages";
import { primaryVoiceConnection } from "./primaryVoiceConnection";
import {
  readRemoteVoiceDestination,
  readVoiceDestinationRevision,
  useRemoteVoiceDestination,
} from "./remoteVoiceDestination";

const PREPARING: VoiceInputState = { phase: "preparing", error: null, errorAction: null };

export type DictationSetup = {
  readonly open: boolean;
  readonly model: EnvironmentSpeechModel | null;
  readonly downloading: boolean;
  readonly error: string | null;
};

const CLOSED_SETUP: DictationSetup = { open: false, model: null, downloading: false, error: null };

type DraftInput = {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
};

export type ComposerDictationInput = {
  readonly ownerKey: string;
  readonly label: string;
  readonly presented?: boolean;
  readonly persistentDraft?: ComposerDictationTarget["persistentDraft"];
  readonly projectName?: string | null;
  readonly disabled?: boolean;
  readonly readDraft: () => DraftInput;
  readonly commitDraft: (
    text: string,
    selection: { readonly start: number; readonly end: number },
  ) => void;
};

function microphoneSupported() {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof AudioWorkletNode !== "undefined"
  );
}

/** Captures dictation on this device for the active draft and approved transcription destination. */
export function useComposerDictation(input: ComposerDictationInput) {
  const clientSettings = useClientSettings();
  const projectWords = useServerSettings().speechProjectCustomWords;
  const remoteDestination = useRemoteVoiceDestination();
  const appleSpeechStatus = useAppleSpeechStatus();
  const [prepared, setPrepared] = useState<PreparedConnection | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [setup, setSetup] = useState<DictationSetup>(CLOSED_SETUP);
  const [statusValue, setStatusValue] = useState<EnvironmentSpeechStatus | null>(null);
  const activeOwner = useComposerDictationSession((value) => value.ownerKey);
  const sharedState = useComposerDictationSession((value) => value.state);
  const ownsRecording = activeOwner === input.ownerKey;
  const state = preparing ? PREPARING : ownsRecording ? sharedState : IDLE_DICTATION;
  const level = useComposerDictationSession((value) => (ownsRecording ? value.level : 0));
  const preview = useComposerDictationSession((value) => (ownsRecording ? value.preview : null));
  const busyElsewhere = !ownsRecording && voiceInputBlocksSubmission(sharedState);
  const latest = useRef({ input, clientSettings, projectWords });
  const startRequest = useRef(0);
  useLayoutEffect(() => {
    latest.current = { input, clientSettings, projectWords };
  });
  const target = useMemo<ComposerDictationTarget>(
    () => ({
      ownerKey: input.ownerKey,
      label: input.label,
      persistentDraft: input.persistentDraft,
      readDraft: () => {
        const current = latest.current.input;
        return current.ownerKey === input.ownerKey && !current.disabled
          ? current.readDraft()
          : null;
      },
      commitDraft: (text, selection) => {
        const current = latest.current.input;
        if (current.ownerKey !== input.ownerKey || current.disabled) return false;
        current.commitDraft(text, selection);
        return true;
      },
    }),
    [input.ownerKey, input.label, input.persistentDraft],
  );
  usePresentComposerDictationTarget(target, input.presented !== false);
  useEffect(() => {
    if (input.disabled && input.presented !== false) cancelComposerDictation(input.ownerKey);
    return () => {
      startRequest.current += 1;
    };
  }, [input.ownerKey, input.disabled, input.presented]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the window's environment connection once for speech requests
  useEffect(() => {
    if (!microphoneSupported()) return;
    let disposed = false;
    void primaryVoiceConnection()
      .then((connection) => {
        if (!disposed) setPrepared(connection);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads whether this environment supports dictation so the mic is offered only where it works
  useEffect(() => {
    if (!prepared) return;
    let disposed = false;
    void runSpeech(getEnvironmentSpeechStatus(prepared))
      .then((value) => {
        if (!disposed) setStatusValue(value);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [prepared]);

  const startRecording = useCallback(
    (connection: PreparedConnection) => {
      const current = latest.current;
      if (current.input.ownerKey !== target.ownerKey || current.input.disabled) {
        return Promise.resolve();
      }
      return startComposerDictation({
        target,
        prepared: connection,
        settings: current.clientSettings,
        projectWords: current.projectWords,
        projectName: current.input.projectName ?? null,
      });
    },
    [target],
  );

  const openSetup = useCallback(
    async (connection: PreparedConnection, selectedModelId: string, request: number) => {
      setSetup({ ...CLOSED_SETUP, open: true });
      const catalog = await runSpeech(getEnvironmentSpeechModels(connection)).catch(() => null);
      if (request !== startRequest.current) return;
      const choice = chooseSetupSpeechModel(catalog?.models ?? [], {
        selectedModelId,
        intent: latest.current.clientSettings.speechLanguage,
        preferred: preferredSpeechLanguages(),
      });
      setSetup({
        open: true,
        model: choice?.model ?? null,
        downloading: false,
        error: choice
          ? null
          : catalog
            ? msg("No speech model matches your language. Pick one in Settings → Voice.")
            : msg("Could not load speech models. Try again."),
      });
    },
    [],
  );

  const previousAppleSpeech = useRef(clientSettings.voiceAppleSpeechEnabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- invalidates in-flight model and permission probes when the local transcriber changes
  useEffect(() => {
    if (previousAppleSpeech.current === clientSettings.voiceAppleSpeechEnabled) return;
    previousAppleSpeech.current = clientSettings.voiceAppleSpeechEnabled;
    if (readRemoteVoiceDestination() !== null) return;
    startRequest.current += 1;
    setPreparing(false);
  }, [clientSettings.voiceAppleSpeechEnabled]);

  const start = useCallback(async () => {
    if (!prepared || latest.current.input.disabled || busyElsewhere) return;
    const request = ++startRequest.current;
    const destinationRevision = readVoiceDestinationRevision();
    if (readRemoteVoiceDestination() !== null) {
      await startRecording(prepared);
      return;
    }
    if (latest.current.clientSettings.voiceAppleSpeechEnabled) {
      setPreparing(true);
      await refreshAppleSpeechStatus().catch(() => undefined);
      if (request !== startRequest.current) return;
      let appleStatus = readAppleSpeechStatus();
      if (appleStatus.available && appleStatus.microphonePermission === "not-determined") {
        await requestAppleSpeechMicrophonePermission().catch(() => false);
        if (request !== startRequest.current) return;
        appleStatus = readAppleSpeechStatus();
      }
      setPreparing(false);
      if (
        destinationRevision !== readVoiceDestinationRevision() ||
        !latest.current.clientSettings.voiceAppleSpeechEnabled ||
        readRemoteVoiceDestination() !== null
      ) {
        return;
      }
      if (!appleStatus.available) {
        toastManager.add({
          type: "error",
          title: m(msg("Apple Speech is not available")),
          description:
            appleStatus.reason === "unsupported-platform" ||
            appleStatus.reason === "unsupported-os-version"
              ? m(msg("Apple Speech requires the Tabs desktop app on macOS 26 or later."))
              : m(msg("Apple Speech is not available on this Mac.")),
        });
        return;
      }
      if (
        appleStatus.microphonePermission === "denied" ||
        appleStatus.microphonePermission === "restricted"
      ) {
        toastManager.add({
          type: "error",
          title: m(msg("Microphone access denied")),
          description: m(
            msg("Allow Tabs to access your microphone in System Settings → Privacy & Security."),
          ),
        });
        return;
      }
      const speechLanguage = latest.current.clientSettings.speechLanguage;
      if (
        speechLanguage !== "auto" &&
        appleStatus.locales.length > 0 &&
        !supportsAppleSpeechLocale(appleStatus.locales, speechLanguage)
      ) {
        toastManager.add({
          type: "error",
          title: m(msg("Unsupported Apple Speech language")),
          description: m(msg('Apple Speech does not support "{language}" on this Mac.'), {
            language: speechLanguage,
          }),
        });
        return;
      }
      await startRecording(prepared);
      return;
    }
    if (latest.current.clientSettings.voiceTranscriptionProvider !== "local") {
      await startRecording(prepared);
      return;
    }
    setPreparing(true);
    let status: EnvironmentSpeechStatus;
    try {
      status = await runSpeech(getEnvironmentSpeechStatus(prepared));
    } catch (error) {
      if (request !== startRequest.current) return;
      setPreparing(false);
      if (destinationRevision !== readVoiceDestinationRevision()) return;
      toastManager.add({
        type: "error",
        title: m(msg("Could not start voice input")),
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (request !== startRequest.current) return;
    setPreparing(false);
    if (destinationRevision !== readVoiceDestinationRevision()) return;
    setStatusValue(status);
    if (!status.supported) {
      toastManager.add({
        type: "error",
        title: m(msg("Voice input is not available")),
        description: status.reason,
      });
      return;
    }
    if (status.state === "missing-model") {
      await openSetup(prepared, status.modelId, request);
      return;
    }
    await startRecording(prepared);
  }, [busyElsewhere, openSetup, prepared, startRecording]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls download progress while the setup prompt owns an active model download
  useEffect(() => {
    const modelId = setup.model?.id;
    if (!setup.open || !setup.downloading || !prepared || !modelId) return;
    let disposed = false;
    const timer = window.setInterval(() => {
      void runSpeech(getEnvironmentSpeechModels(prepared))
        .then((result) => {
          const model = result.models.find((candidate) => candidate.id === modelId);
          if (!disposed && model) setSetup((current) => ({ ...current, model }));
        })
        .catch(() => undefined);
    }, 1_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [prepared, setup.downloading, setup.open, setup.model?.id]);

  const downloadModel = useCallback(async () => {
    const modelId = setup.model?.id;
    if (!prepared || !modelId || setup.downloading) return;
    const request = ++startRequest.current;
    setSetup((current) => ({ ...current, downloading: true, error: null }));
    try {
      const { models } = await runSpeech(downloadEnvironmentSpeechModel(prepared, modelId));
      if (request !== startRequest.current) return;
      // A download cancelled elsewhere still resolves, so select the model only once it landed.
      const installed = models.some(({ id, state: s }) => id === modelId && s === "installed");
      if (!installed) throw new Error("The model is not ready.");
      await runSpeech(selectEnvironmentSpeechModel(prepared, modelId));
      if (request !== startRequest.current) return;
      setSetup(CLOSED_SETUP);
      await startRecording(prepared);
    } catch {
      if (request !== startRequest.current) return;
      setSetup((current) => ({
        ...current,
        downloading: false,
        error: msg("Could not download the speech model. Check your connection and try again."),
      }));
    }
  }, [prepared, setup.downloading, setup.model?.id, startRecording]);

  const closeSetup = useCallback(() => {
    startRequest.current += 1;
    const modelId = setup.model?.id;
    if (prepared && modelId && setup.downloading) {
      void runSpeech(cancelEnvironmentSpeechModelDownload(prepared, modelId)).catch(
        () => undefined,
      );
    }
    setSetup(CLOSED_SETUP);
  }, [prepared, setup.downloading, setup.model?.id]);

  useEffect(() => {
    if ((remoteDestination !== null || clientSettings.voiceAppleSpeechEnabled) && setup.open) {
      closeSetup();
    }
  }, [remoteDestination, clientSettings.voiceAppleSpeechEnabled, setup.open, closeSetup]);

  return {
    available:
      prepared !== null &&
      !busyElsewhere &&
      microphoneSupported() &&
      (remoteDestination !== null ||
        (clientSettings.voiceAppleSpeechEnabled
          ? appleSpeechStatus.available
          : clientSettings.voiceTranscriptionProvider !== "local" ||
            statusValue?.supported === true)),
    state,
    level,
    preview: state.phase === "recording" || state.phase === "transcribing" ? preview : null,
    setup: { ...setup, download: downloadModel, close: closeSetup },
    start,
    stop: useCallback(() => stopComposerDictation(input.ownerKey), [input.ownerKey]),
    skipCleanup: useCallback(() => skipComposerDictationCleanup(input.ownerKey), [input.ownerKey]),
    cancel: useCallback(() => {
      startRequest.current += 1;
      setPreparing(false);
      setSetup(CLOSED_SETUP);
      cancelComposerDictation(input.ownerKey);
    }, [input.ownerKey]),
  };
}
