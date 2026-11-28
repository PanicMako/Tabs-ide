import {
  throwIfVoiceTranscriptionAborted,
  VoiceTranscriptionError,
  type PreparedVoiceTranscription,
} from "@tabs/client-runtime/voice-input";
import type { SpeechTranscriptionOptions } from "@tabs/contracts";

import {
  readAppleSpeechLocales,
  resolveAppleSpeechLocale,
  supportsAppleSpeechLocale,
} from "./appleSpeech";
import type { bindVoiceRecordingDestination } from "./remoteVoiceDestination";

function createAppleSpeechRequestId(prefix: string): string {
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

export async function prepareAppleSpeechVoiceInput({
  binding,
  signal,
  speechLanguage,
  enabled,
}: {
  readonly binding: Pick<ReturnType<typeof bindVoiceRecordingDestination>, "watch" | "isCurrent">;
  readonly signal: AbortSignal;
  readonly speechLanguage: SpeechTranscriptionOptions["speechLanguage"];
  readonly enabled: () => boolean;
}): Promise<Omit<PreparedVoiceTranscription, "streaming">> {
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
      message:
        status.reason === "unsupported-platform" || status.reason === "unsupported-os-version"
          ? "Apple Speech requires the Tabs desktop app on macOS 26 or later."
          : "Apple Speech is not available on this Mac.",
    });
  }
  if (status.microphonePermission === "denied" || status.microphonePermission === "restricted") {
    throw new VoiceTranscriptionError({
      code: "unavailable",
      message: "Microphone access is denied. Allow Tabs in System Settings → Privacy & Security.",
    });
  }
  const availableLocales = status.locales.length > 0 ? status.locales : readAppleSpeechLocales();
  if (
    speechLanguage !== "auto" &&
    availableLocales.length > 0 &&
    !supportsAppleSpeechLocale(availableLocales, speechLanguage)
  ) {
    throw new VoiceTranscriptionError({
      code: "unsupported-locale",
      message: "Apple Speech does not support this language.",
    });
  }
  const system = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
  const targetLocale =
    resolveAppleSpeechLocale(availableLocales, speechLanguage, system) ?? navigator.language;
  const prepareRequestId = createAppleSpeechRequestId("prepare");
  const preparedAppleSpeech = await waitForAppleSpeech(
    appleSpeech.prepare(targetLocale, { requestId: prepareRequestId }),
    signal,
    () => {
      void appleSpeech.cancel(prepareRequestId).catch(() => undefined);
    },
  );
  throwIfVoiceTranscriptionAborted(signal);
  if (!preparedAppleSpeech.ok) {
    if (preparedAppleSpeech.code === "cancelled") {
      throw new VoiceTranscriptionError({
        code: "cancelled",
        message: "Voice transcription was cancelled.",
      });
    }
    if (preparedAppleSpeech.code === "unsupported-locale") {
      throw new VoiceTranscriptionError({
        code: "unsupported-locale",
        message: "Apple Speech does not support this language.",
      });
    }
    if (
      preparedAppleSpeech.code === "unavailable" ||
      preparedAppleSpeech.code === "permission-denied"
    ) {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message:
          preparedAppleSpeech.code === "permission-denied"
            ? "Microphone access is denied. Allow Tabs in System Settings → Privacy & Security."
            : "Apple Speech is not available on this Mac.",
      });
    }
    throw new VoiceTranscriptionError({
      code: "preparation-failed",
      message: "Apple Speech could not prepare on-device dictation.",
    });
  }

  const locale = preparedAppleSpeech.value;
  return {
    locale,
    canRetry: () => binding.isCurrent() && enabled(),
    transcribe: async (uri, { signal: transcriptionSignal }) => {
      const upload = binding.watch(transcriptionSignal);
      try {
        throwIfVoiceTranscriptionAborted(upload.signal);
        const response = await fetch(uri, { signal: upload.signal });
        const pcm = new Uint8Array(await response.arrayBuffer());
        throwIfVoiceTranscriptionAborted(upload.signal);
        const transcribeRequestId = createAppleSpeechRequestId("transcribe");
        const result = await waitForAppleSpeech(
          appleSpeech.transcribe({ locale, pcm, requestId: transcribeRequestId }),
          upload.signal,
          () => {
            void appleSpeech.cancel(transcribeRequestId).catch(() => undefined);
          },
        );
        throwIfVoiceTranscriptionAborted(upload.signal);
        if (!binding.isCurrent() || !enabled()) {
          throw new DOMException("The transcription destination changed.", "AbortError");
        }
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
          if (result.code === "unavailable") {
            throw new VoiceTranscriptionError({
              code: "unavailable",
              message: "Apple Speech is not available on this Mac.",
            });
          }
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            message: "Apple Speech could not transcribe this recording.",
          });
        }
        return result.value;
      } finally {
        upload.release();
      }
    },
  };
}
