import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
} from "@tabs/client-runtime/voice-input";
import type { SpeechTranscriptionOptions } from "@tabs/contracts";

import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "./appleSpeech";
import { createBrowserPcmCapture } from "./browserPcmCapture";

function createRequestId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function waitForAppleSpeech<T>(
  request: Promise<T>,
  signal: AbortSignal,
  onAbort?: () => void,
): Promise<T> {
  if (signal.aborted) {
    onAbort?.();
    throwIfVoiceTranscriptionAborted(signal);
  }
  return await new Promise<T>((resolve, reject) => {
    const handleAbort = () => {
      onAbort?.();
      reject(
        new VoiceTranscriptionError({
          code: "cancelled",
          message: "Voice transcription was cancelled.",
        }),
      );
    };
    signal.addEventListener("abort", handleAbort, { once: true });
    void request.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", handleAbort);
        reject(error);
      },
    );
  });
}

/** Records via browser PCM capture and transcribes locally in the macOS desktop host via Apple Speech. */
export function createAppleSpeechVoiceInputPlatform(input: {
  readonly getTranscriptionOptions: () => SpeechTranscriptionOptions;
  readonly getMicrophoneId: () => string | Promise<string>;
  readonly onLevel: (level: number) => void;
  readonly onDurationLimit: () => void;
  readonly onError: (message: string) => void;
}) {
  return createBrowserPcmCapture(input, async ({ signal }) => {
    const appleSpeech = window.desktopBridge?.appleSpeech;
    if (!appleSpeech) {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: "Apple Speech is only available in the macOS desktop app.",
      });
    }

    throwIfVoiceTranscriptionAborted(signal);

    const status = await waitForAppleSpeech(appleSpeech.getStatus(), signal);
    throwIfVoiceTranscriptionAborted(signal);
    if (!status.available) {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: "Apple Speech is not available on this Mac.",
      });
    }
    if (status.microphonePermission === "denied" || status.microphonePermission === "restricted") {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: "Microphone access is denied. Allow Tabs in System Settings → Privacy & Security.",
      });
    }

    const { speechLanguage } = input.getTranscriptionOptions();
    // Packaged Electron builds pin navigator.language to en-US, so "auto" reads OS preferences.
    const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
    const availableLocales = status.locales.length > 0 ? status.locales : readAppleSpeechLocales();
    const targetLocale =
      resolveAppleSpeechLocale(availableLocales, speechLanguage, system) ?? navigator.language;

    const prepareRequestId = createRequestId("prepare");
    const prepared = await waitForAppleSpeech(
      appleSpeech.prepare(targetLocale, { requestId: prepareRequestId }),
      signal,
      () => {
        void appleSpeech.cancel(prepareRequestId).catch(() => undefined);
      },
    );
    throwIfVoiceTranscriptionAborted(signal);

    if (!prepared.ok) {
      if (prepared.code === "cancelled") {
        throw new VoiceTranscriptionError({
          code: "cancelled",
          message: "Voice transcription was cancelled.",
        });
      }
      if (prepared.code === "unsupported-locale") {
        throw new VoiceTranscriptionError({
          code: "unsupported-locale",
          message: "Apple Speech does not support this language.",
        });
      }
      if (prepared.code === "unavailable" || prepared.code === "permission-denied") {
        throw new VoiceTranscriptionError({
          code: "unavailable",
          message: "Apple Speech is not available on this Mac.",
        });
      }
      throw new VoiceTranscriptionError({
        code: "preparation-failed",
        message: "Apple Speech could not prepare on-device dictation.",
      });
    }

    const locale = prepared.value;
    return {
      locale,
      transcribe: async (uri, { signal: transcriptionSignal }) => {
        const response = await fetch(uri, { signal: transcriptionSignal });
        const pcm = new Uint8Array(await response.arrayBuffer());
        throwIfVoiceTranscriptionAborted(transcriptionSignal);

        const transcribeRequestId = createRequestId("transcribe");
        const result = await waitForAppleSpeech(
          appleSpeech.transcribe({ locale, pcm, requestId: transcribeRequestId }),
          transcriptionSignal,
          () => {
            void appleSpeech.cancel(transcribeRequestId).catch(() => undefined);
          },
        );
        throwIfVoiceTranscriptionAborted(transcriptionSignal);

        if (!result.ok) {
          if (result.code === "cancelled") {
            throw new VoiceTranscriptionError({
              code: "cancelled",
              message: "Voice transcription was cancelled.",
            });
          }
          if (result.code === "unsupported-locale") {
            throw new VoiceTranscriptionError({
              code: "unsupported-locale",
              message: "Apple Speech does not support this language.",
            });
          }
          if (result.code === "permission-denied") {
            throw new VoiceTranscriptionError({
              code: "unavailable",
              message:
                "Microphone access is denied. Allow Tabs in System Settings → Privacy & Security.",
            });
          }
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            message: "Apple Speech could not transcribe this recording.",
          });
        }
        return result.value;
      },
    };
  });
}
