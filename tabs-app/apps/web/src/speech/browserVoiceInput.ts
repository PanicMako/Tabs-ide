import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@tabs/shared/speech";
import {
  getCloudSpeechKeys,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
  throwIfVoiceTranscriptionAborted,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
  VoiceTranscriptionError,
  type VoiceTranscriptionOptions,
} from "@tabs/client-runtime/voice-input";
import type { PreparedConnection } from "@tabs/client-runtime/connection";
import type {
  CloudSpeechModelId,
  CloudSpeechProvider,
  EnvironmentSpeechStatus,
  SpeechStreamText,
  SpeechTranscriptionOptions,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { prepareAppleSpeechVoiceInput } from "./appleSpeechVoiceInput";
import { createBrowserPcmCapture } from "./browserPcmCapture";
import {
  bindVoiceRecordingDestination,
  prepareRemoteVoiceConnection,
} from "./remoteVoiceDestination";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

export function runSpeech<A, E>(
  effect: Effect.Effect<A, E>,
  options?: Effect.RunOptions,
): Promise<A> {
  return Effect.runPromise(effect, options);
}

export function createBrowserVoiceInputPlatform(input: {
  readonly prepared: PreparedConnection;
  /** Set to send audio to a cloud provider instead of this environment's model. */
  readonly getCloudProvider?: () => {
    readonly provider: CloudSpeechProvider;
    readonly model: CloudSpeechModelId | null;
  } | null;
  readonly getAppleSpeechEnabled?: () => boolean;
  readonly getStreamingEnabled: () => boolean;
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onDurationLimit: () => void;
  readonly onText: (text: SpeechStreamText) => void;
  readonly onError: (message: string) => void;
  readonly onDestinationInvalidated?: () => void;
}) {
  return createBrowserPcmCapture(input, async ({ signal }) => {
    const binding = bindVoiceRecordingDestination();
    const { destination, connection } = binding;
    const options = binding.watch(signal, () => {
      if (input.onDestinationInvalidated) input.onDestinationInvalidated();
      else input.onError("The transcription destination changed or disconnected.");
    });
    const recordingOptions = input.getTranscriptionOptions();
    const appleSpeechEnabled =
      input.getAppleSpeechEnabled ??
      (() => appAtomRegistry.get(clientSettingsAtom).voiceAppleSpeechEnabled);

    if (destination === null && appleSpeechEnabled()) {
      return prepareAppleSpeechVoiceInput({
        binding,
        signal: options.signal,
        speechLanguage: recordingOptions.speechLanguage,
        enabled: appleSpeechEnabled,
      });
    }

    const prepared =
      destination && connection
        ? await prepareRemoteVoiceConnection(destination.environmentId, connection, options.signal)
        : input.prepared;
    const remoteModel = destination?.model;
    const streamingEnabled = input.getStreamingEnabled();
    const cloud = remoteModel
      ? remoteModel.provider === "local"
        ? null
        : {
            provider: remoteModel.provider,
            model: remoteModel.provider === "openrouter" ? remoteModel.model : null,
          }
      : (input.getCloudProvider?.() ?? null);
    const localModelId = remoteModel?.provider === "local" ? remoteModel.model : undefined;
    let modelMatchesGrant = true;
    const canSend = () => binding.isCurrent() && modelMatchesGrant;
    const checkPinnedModel = (status: EnvironmentSpeechStatus) => {
      if (localModelId === undefined) return;
      if (status.supported && status.modelId === localModelId && status.state !== "missing-model")
        return;
      modelMatchesGrant = false;
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: "Review the model on the transcription environment in Voice settings.",
      });
    };
    const transcribe = async (uri: string, { signal }: VoiceTranscriptionOptions) => {
      const upload = binding.watch(signal);
      try {
        throwIfVoiceTranscriptionAborted(upload.signal);
        if (localModelId)
          checkPinnedModel(await runSpeech(getEnvironmentSpeechStatus(prepared), upload));
        const response = await fetch(uri, { signal: upload.signal });
        const pcm = new Uint8Array(await response.arrayBuffer());
        const result = await runSpeech(
          cloud
            ? transcribeCloudPcm(
                prepared,
                cloud.provider,
                pcm,
                recordingOptions,
                canSend,
                cloud.model ?? undefined,
                remoteModel?.model,
              )
            : transcribeEnvironmentPcm(prepared, pcm, recordingOptions, canSend, localModelId),
          { signal: upload.signal },
        );
        throwIfVoiceTranscriptionAborted(upload.signal);
        if (!canSend())
          throw new DOMException("The transcription destination changed.", "AbortError");
        return result.text;
      } catch (cause) {
        throwIfVoiceTranscriptionAborted(upload.signal);
        if (isVoiceTranscriptionError(cause)) throw cause;
        throw new VoiceTranscriptionError({
          code: "transcription-failed",
          message: "Voice transcription failed. Check Settings → Labs → Voice input.",
          cause,
        });
      } finally {
        upload.release();
      }
    };
    const batch = { transcribe, canRetry: canSend };
    if (cloud) {
      if (cloud.provider === "openrouter" && !cloud.model)
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: "Choose an OpenRouter model in Settings → Labs → Voice input.",
        });
      const keys = await runSpeech(getCloudSpeechKeys(prepared), options);
      throwIfVoiceTranscriptionAborted(options.signal);
      if (!keys[cloud.provider])
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: "Add your API key in Settings → Labs → Voice input.",
        });
      return {
        locale: effectiveSpeechLanguage(cloudSpeechLanguages, recordingOptions.speechLanguage),
        ...batch,
      };
    }
    const status = await runSpeech(getEnvironmentSpeechStatus(prepared), options);
    throwIfVoiceTranscriptionAborted(options.signal);
    if (!status.supported)
      throw new VoiceTranscriptionError({ code: "unavailable", message: status.reason });
    checkPinnedModel(status);
    const language = status.languages
      ? effectiveSpeechLanguage(
          {
            languages: status.languages,
            supportsLanguageDetection: status.supportsLanguageDetection ?? false,
          },
          recordingOptions.speechLanguage,
        )
      : "auto";
    const nativeStreaming = status.supportsStreaming && streamingEnabled;
    const batchLocale =
      status.supportsTranslation && recordingOptions.speechTranslateToEnglish ? "en" : language;
    // Remote requests pin the model on the batch endpoint.
    if (
      destination ||
      (status.supportsStreaming ? !nativeStreaming : !status.supportsBufferedStreaming)
    ) {
      return { locale: batchLocale, ...batch };
    }
    const url = await runSpeech(getEnvironmentSpeechStreamUrl(prepared), options);
    return {
      locale: nativeStreaming ? language : batchLocale,
      ...batch,
      streaming: openSpeechStream({
        url,
        canSend,
        options: recordingOptions,
        signal: options.signal,
        onText: input.onText,
        onError: (error) => input.onError(error.message),
      }),
    };
  });
}
