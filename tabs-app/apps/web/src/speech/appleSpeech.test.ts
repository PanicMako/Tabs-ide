import { VoiceTranscriptionError } from "@tabs/client-runtime/voice-input";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readAppleSpeechLocales,
  readAppleSpeechStatus,
  refreshAppleSpeechStatus,
  requestAppleSpeechMicrophonePermission,
  resetAppleSpeechStoreForTests,
  resolveAppleSpeechLocale,
  supportsAppleSpeechLocale,
} from "./appleSpeech";
import { createAppleSpeechVoiceInputPlatform } from "./appleSpeechVoiceInput";

const mocks = vi.hoisted(() => ({
  capturedPrepare: null as
    | ((options: { signal: AbortSignal }) => Promise<{
        locale: string;
        transcribe: (uri: string, options: { signal: AbortSignal }) => Promise<string>;
      }>)
    | null,
}));

vi.mock("./browserPcmCapture", () => ({
  createBrowserPcmCapture: (
    _input: unknown,
    prepare: (options: { signal: AbortSignal }) => Promise<{
      locale: string;
      transcribe: (uri: string, options: { signal: AbortSignal }) => Promise<string>;
    }>,
  ) => {
    mocks.capturedPrepare = prepare;
    return {
      recorder: {},
      cancelRecording: vi.fn(),
      deleteRecording: vi.fn(),
      transcriber: { prepare },
    };
  },
}));

describe("web appleSpeech adapter", () => {
  afterEach(() => {
    resetAppleSpeechStoreForTests();
    vi.unstubAllGlobals();
    mocks.capturedPrepare = null;
  });

  it("matches and resolves Apple Speech locales", () => {
    expect(supportsAppleSpeechLocale(["en-US", "fr-FR"], "en-GB")).toBe(true);
    expect(supportsAppleSpeechLocale(["en-US", "fr-FR"], "de")).toBe(false);
    expect(resolveAppleSpeechLocale(["en-US", "fr-FR"], "fr", ["en-US"])).toBe("fr");
    expect(resolveAppleSpeechLocale(["en-US", "fr-FR"], "auto", ["de-DE", "fr-FR"])).toBe("fr-FR");
    expect(resolveAppleSpeechLocale(["en-US", "fr-FR"], "de", ["ja-JP"])).toBe("ja-JP");
  });

  it("reports non-desktop status gracefully and refreshes desktop capabilities", async () => {
    vi.stubGlobal("window", {});
    await refreshAppleSpeechStatus();
    expect(readAppleSpeechStatus()).toMatchObject({
      supported: false,
      available: false,
      reason: "unsupported-platform",
    });
    expect(readAppleSpeechLocales()).toEqual([]);
    expect(await requestAppleSpeechMicrophonePermission()).toBe(false);

    const requestMicrophonePermission = vi.fn(async () => true);
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce({
        supported: true,
        available: true,
        reason: "ready",
        platform: "darwin",
        macosSupported: true,
        helperPresent: true,
        microphonePermission: "not-determined",
        locales: ["en-US", "fr-FR"],
      })
      .mockResolvedValueOnce({
        supported: true,
        available: true,
        reason: "ready",
        platform: "darwin",
        macosSupported: true,
        helperPresent: true,
        microphonePermission: "granted",
        locales: ["en-US", "fr-FR"],
      });
    vi.stubGlobal("window", {
      desktopBridge: {
        appleSpeech: {
          getStatus,
          requestMicrophonePermission,
          supportedLocales: vi.fn(async () => ["en-US", "fr-FR"]),
          prepare: vi.fn(),
          transcribe: vi.fn(),
          cancel: vi.fn(),
        },
      },
    });

    await refreshAppleSpeechStatus();
    expect(readAppleSpeechLocales()).toEqual(["en-US", "fr-FR"]);
    expect(readAppleSpeechStatus().microphonePermission).toBe("not-determined");

    expect(await requestAppleSpeechMicrophonePermission()).toBe(true);
    expect(readAppleSpeechStatus().microphonePermission).toBe("granted");
  });

  it("prepares, transcribes, and forwards cancellation to desktopBridge.appleSpeech.cancel", async () => {
    const cancel = vi.fn(async () => true);
    const prepare = vi.fn(async () => ({ ok: true as const, value: "en-US" }));
    const transcribe = vi.fn(
      (_input: { locale: string; pcm: Uint8Array; requestId?: string }) =>
        new Promise<{ ok: true; value: string }>(() => {
          // Never resolves so abort wins.
        }),
    );

    vi.stubGlobal("window", {
      desktopBridge: {
        getPreferredSystemLanguages: () => ["en-US"],
        appleSpeech: {
          getStatus: vi.fn(async () => ({
            supported: true,
            available: true,
            reason: "ready",
            platform: "darwin",
            macosSupported: true,
            helperPresent: true,
            microphonePermission: "granted",
            locales: ["en-US"],
          })),
          requestMicrophonePermission: vi.fn(async () => true),
          supportedLocales: vi.fn(async () => ["en-US"]),
          prepare,
          transcribe,
          cancel,
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        arrayBuffer: async () => new Float32Array([0, 0.5, -0.5]).buffer,
      })),
    );

    const platform = createAppleSpeechVoiceInputPlatform({
      getTranscriptionOptions: () => ({
        speechLanguage: "auto",
        speechTranslateToEnglish: false,
        speechCustomWords: [],
        speechRemoveFillerWords: false,
        speechSilenceFiltering: false,
      }),
      getMicrophoneId: () => "",
      onLevel: () => undefined,
      onDurationLimit: () => undefined,
      onError: () => undefined,
    });

    const controller = new AbortController();
    const prepared = await platform.transcriber.prepare({ signal: controller.signal });
    expect(prepared.locale).toBe("en-US");
    expect(prepare).toHaveBeenCalledWith("en-US", {
      requestId: expect.stringMatching(/^prepare-/),
    });

    const txController = new AbortController();
    const pending = prepared.transcribe("blob:mock", { signal: txController.signal });
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    const requestId = transcribe.mock.calls[0]?.[0]?.requestId;
    expect(requestId).toBeDefined();

    txController.abort();
    await expect(pending).rejects.toThrow(VoiceTranscriptionError);
    expect(cancel).toHaveBeenCalledWith(requestId!);
  });
});
