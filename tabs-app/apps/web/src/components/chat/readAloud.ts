import { toastManager } from "../ui/toast";
import {
  appleSystemSpeechRate,
  findReadAloudSelectionStart,
  isAppleWebKit,
  prepareSelectionSpeechText,
  readAloudSentenceEnds,
  readAloudSpeech,
  splitReadAloudSpans,
  spokenWordAt,
  type ReadAloudSelectionTarget,
  type ReadAloudSpeed,
} from "./readAloudText";

export type ReadAloudStatus = "idle" | "playing" | "paused" | "error";
export type ReadAloudMode = "response" | "selection" | "from-selection";

export interface ReadAloudState {
  readonly id: string | null;
  readonly status: ReadAloudStatus;
  readonly mode: ReadAloudMode;
  readonly speed: ReadAloudSpeed;
  readonly scopeKey: string | null;
  readonly error?: string | undefined;
}

export interface SpokenWord {
  readonly start: number;
  readonly end: number;
}

export interface ReadAloudStartOptions {
  readonly speed?: ReadAloudSpeed | undefined;
  readonly skipCodeBlocks?: boolean | undefined;
  readonly voiceURI?: string | undefined;
  readonly language?: string | undefined;
  readonly scopeKey?: string | null | undefined;
}

export interface LocalSpeechVoice {
  readonly voiceURI: string;
  readonly name: string;
  readonly lang: string;
  readonly localService: boolean;
  readonly default?: boolean | undefined;
}

export interface LocalSpeechPieceEvents {
  readonly onWord: (charIndex: number) => void;
  readonly onDone: () => void;
  readonly onError: (error: Error) => void;
}

export interface LocalSpeechEngine {
  readonly isSupported: () => boolean;
  readonly getVoices: () => ReadonlyArray<LocalSpeechVoice>;
  readonly speak: (
    text: string,
    options: {
      readonly rate: number;
      readonly language: string;
      readonly voice: LocalSpeechVoice | null;
    },
    events: LocalSpeechPieceEvents,
  ) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly cancel: () => void;
}

export interface LocalReadAloudControllerOptions {
  readonly engine?: LocalSpeechEngine | undefined;
  readonly userAgent?: string | undefined;
  readonly maxUtteranceChars?: number | undefined;
}

const DEFAULT_MAX_UTTERANCE_CHARS = 3500;
const NO_LOCAL_VOICE_MESSAGE =
  "No local speech voice is available on this device. Message text was not sent externally.";
const UNSUPPORTED_MESSAGE = "Local speech synthesis is not available in this browser.";
const PLAYBACK_ERROR_MESSAGE = "The local voice could not read this response.";

function browserLocalSpeechEngine(): LocalSpeechEngine {
  // Chrome drops callbacks for utterances that nothing strongly references.
  const activeUtterances = new Set<SpeechSynthesisUtterance>();
  const supported = () =>
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis === "object" &&
    typeof SpeechSynthesisUtterance !== "undefined";

  return {
    isSupported: supported,
    getVoices: () => {
      if (!supported()) return [];
      return window.speechSynthesis.getVoices().map((voice) => ({
        voiceURI: voice.voiceURI,
        name: voice.name,
        lang: voice.lang,
        localService: voice.localService,
        default: voice.default,
      }));
    },
    speak: (text, options, events) => {
      if (!supported()) {
        events.onError(new Error(UNSUPPORTED_MESSAGE));
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = options.rate;
      if (options.language && options.language !== "auto") {
        utterance.lang = options.language;
      }
      if (options.voice) {
        const nativeVoice =
          window.speechSynthesis
            .getVoices()
            .find((entry) => entry.voiceURI === options.voice?.voiceURI && entry.localService) ??
          null;
        if (!nativeVoice) {
          events.onError(new Error(NO_LOCAL_VOICE_MESSAGE));
          return;
        }
        utterance.voice = nativeVoice;
      }
      utterance.onend = () => {
        activeUtterances.delete(utterance);
        events.onDone();
      };
      utterance.onerror = (event) => {
        activeUtterances.delete(utterance);
        if (event.error === "canceled" || event.error === "interrupted") return;
        events.onError(new Error(PLAYBACK_ERROR_MESSAGE));
      };
      utterance.onboundary = (event) => {
        if (event.name === "word") events.onWord(event.charIndex);
      };
      activeUtterances.add(utterance);
      window.speechSynthesis.speak(utterance);
    },
    pause: () => {
      if (supported()) window.speechSynthesis.pause();
    },
    resume: () => {
      if (supported()) window.speechSynthesis.resume();
    },
    cancel: () => {
      activeUtterances.clear();
      if (supported()) window.speechSynthesis.cancel();
    },
  };
}

/**
 * Selects only local (`localService === true`) voices so message text is never sent externally.
 * If the browser exposes no verified local voice, returns `{ error }` instead of falling back
 * to a cloud/network voice.
 */
export function selectLocalVoice(
  voices: ReadonlyArray<LocalSpeechVoice>,
  requestedVoiceURI?: string,
  language = "auto",
): { readonly voice: LocalSpeechVoice | null; readonly error?: string | undefined } {
  const localVoices = voices.filter((voice) => voice.localService === true);
  if (requestedVoiceURI) {
    const match = localVoices.find((voice) => voice.voiceURI === requestedVoiceURI);
    if (!match) {
      return { voice: null, error: NO_LOCAL_VOICE_MESSAGE };
    }
    return { voice: match };
  }
  if (localVoices.length === 0) {
    return { voice: null, error: NO_LOCAL_VOICE_MESSAGE };
  }

  if (language && language !== "auto") {
    const exactLang = language.toLowerCase();
    const baseLang = exactLang.split("-")[0] ?? exactLang;
    const langMatch =
      localVoices.find((voice) => voice.lang.toLowerCase() === exactLang) ??
      localVoices.find((voice) => voice.lang.toLowerCase().startsWith(`${baseLang}-`));
    if (langMatch) return { voice: langMatch };
  }
  return { voice: localVoices.find((voice) => voice.default) ?? localVoices[0] ?? null };
}

/** What message `id`'s primary read-aloud button does right now. */
export function readAloudButtonAction(
  state: ReadAloudState,
  id: string,
): "read" | "pause" | "resume" {
  if (state.id !== id) return "read";
  if (state.status === "playing") return "pause";
  if (state.status === "paused") return "resume";
  return "read";
}

interface ActiveReading {
  readonly id: string;
  readonly text: string;
  readonly mode: ReadAloudMode;
  readonly scopeKey: string | null;
  readonly language: string;
  readonly voiceURI: string | undefined;
  readonly voice: LocalSpeechVoice | null;
  readonly voiceKey: string;
  readonly chunks: ReadonlyArray<{ readonly start: number; readonly text: string }>;
  chunkIndex: number;
  offset: number;
  engineStarted: boolean;
}

export function createLocalReadAloudController(options: LocalReadAloudControllerOptions = {}) {
  const engine = options.engine ?? browserLocalSpeechEngine();
  const userAgent =
    options.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const maxUtteranceChars = options.maxUtteranceChars ?? DEFAULT_MAX_UTTERANCE_CHARS;

  // Voices that have emitted word boundaries speak in larger chunks; others queue by sentence.
  const wordReportingVoices = new Set<string>();

  let state: ReadAloudState = {
    id: null,
    status: "idle",
    mode: "response",
    speed: 1,
    scopeKey: null,
  };
  let word: SpokenWord | null = null;
  let active: ActiveReading | null = null;
  let generation = 0;
  let disposing = false;
  let paused = false;

  const stateListeners = new Set<() => void>();
  const wordListeners = new Set<() => void>();

  const publishState = (next: ReadAloudState) => {
    state = next;
    for (const listener of stateListeners) listener();
  };

  const publishWord = (next: SpokenWord | null) => {
    if (
      word === next ||
      (word !== null && next !== null && word.start === next.start && word.end === next.end)
    ) {
      return;
    }
    word = next;
    for (const listener of wordListeners) listener();
  };

  const cancelEngine = () => {
    disposing = true;
    try {
      engine.cancel();
    } finally {
      disposing = false;
    }
  };

  const release = (resetState = true) => {
    generation++;
    active = null;
    paused = false;
    publishWord(null);
    cancelEngine();
    if (resetState) {
      publishState({
        id: null,
        status: "idle",
        mode: "response",
        speed: state.speed,
        scopeKey: null,
      });
    }
  };

  const effectiveRate = (speed: ReadAloudSpeed) =>
    isAppleWebKit(userAgent) ? appleSystemSpeechRate(speed) : speed;

  const speakFromOffset = (reading: ActiveReading, startPaused: boolean) => {
    const currentGen = ++generation;
    const rate = effectiveRate(state.speed);
    const fullText = reading.text;
    const startOffset = Math.max(0, Math.min(reading.offset, fullText.length));
    if (!fullText.slice(startOffset).trim()) {
      release(true);
      return;
    }

    const chunks = splitReadAloudSpans(fullText.slice(startOffset), maxUtteranceChars).map(
      (chunk) => ({
        start: startOffset + chunk.start,
        text: chunk.text,
      }),
    );
    if (chunks.length === 0) {
      release(true);
      return;
    }

    const nextActive: ActiveReading = {
      ...reading,
      chunks,
      chunkIndex: 0,
      offset: startOffset,
      engineStarted: !startPaused,
    };
    active = nextActive;
    paused = startPaused;

    const speakChunk = (chunkIndex: number) => {
      if (currentGen !== generation || active !== nextActive) return;
      const chunk = nextActive.chunks[chunkIndex];
      if (!chunk) {
        release(true);
        return;
      }
      nextActive.chunkIndex = chunkIndex;

      let queuedTo = 0;
      const chunkText = chunk.text;
      const ends = wordReportingVoices.has(nextActive.voiceKey)
        ? [chunkText.length]
        : readAloudSentenceEnds(chunkText).filter((end) => end > 0);

      const queuePiece = (end: number) => {
        if (currentGen !== generation || active !== nextActive) return;
        const pieceStart = queuedTo;
        queuedTo = end;
        const piece = chunkText.slice(pieceStart, end);
        engine.speak(
          piece,
          {
            rate,
            language: nextActive.language,
            voice: nextActive.voice,
          },
          {
            onWord: (charIndex) => {
              if (currentGen !== generation || active !== nextActive) return;
              wordReportingVoices.add(nextActive.voiceKey);
              const absoluteOffset = chunk.start + pieceStart + charIndex;
              nextActive.offset = absoluteOffset;
              publishWord(spokenWordAt(fullText, absoluteOffset));
              if (queuedTo < chunkText.length) {
                queuePiece(chunkText.length);
              }
            },
            onDone: () => {
              if (currentGen !== generation || active !== nextActive) return;
              nextActive.offset = chunk.start + end;
              if (end < chunkText.length) {
                if (queuedTo === end) {
                  for (const nextEnd of ends.slice(1)) {
                    if (nextEnd > queuedTo) queuePiece(nextEnd);
                  }
                }
                return;
              }
              if (chunkIndex + 1 < nextActive.chunks.length) {
                speakChunk(chunkIndex + 1);
              } else {
                release(true);
              }
            },
            onError: (error) => {
              if (currentGen !== generation || active !== nextActive) return;
              release(false);
              publishState({
                id: nextActive.id,
                status: "error",
                mode: nextActive.mode,
                speed: state.speed,
                scopeKey: nextActive.scopeKey,
                error: error.message || PLAYBACK_ERROR_MESSAGE,
              });
            },
          },
        );
      };

      queuePiece(ends[0] ?? chunkText.length);
    };

    publishState({
      id: nextActive.id,
      status: startPaused ? "paused" : "playing",
      mode: nextActive.mode,
      speed: state.speed,
      scopeKey: nextActive.scopeKey,
    });

    if (!startPaused) {
      speakChunk(0);
    }
  };

  const beginSpeech = (
    id: string,
    speakableText: string,
    mode: ReadAloudMode,
    startOffset: number,
    options: ReadAloudStartOptions = {},
  ) => {
    const nextSpeed = options.speed ?? state.speed;
    if (nextSpeed !== state.speed) {
      state = { ...state, speed: nextSpeed };
    }
    const scopeKey = options.scopeKey ?? null;
    if (!engine.isSupported()) {
      release(false);
      publishState({
        id,
        status: "error",
        mode,
        speed: nextSpeed,
        scopeKey,
        error: UNSUPPORTED_MESSAGE,
      });
      return;
    }

    const trimmed = speakableText.slice(startOffset).trim();
    if (!trimmed) {
      release(true);
      return;
    }

    const language = options.language ?? "auto";
    const resolvedVoice = selectLocalVoice(engine.getVoices(), options.voiceURI, language);
    if (resolvedVoice.error) {
      release(false);
      publishState({
        id,
        status: "error",
        mode,
        speed: nextSpeed,
        scopeKey,
        error: resolvedVoice.error,
      });
      return;
    }

    release(false);
    const voice = resolvedVoice.voice;
    speakFromOffset(
      {
        id,
        text: speakableText,
        mode,
        scopeKey,
        language,
        voiceURI: options.voiceURI,
        voice,
        voiceKey: JSON.stringify([voice?.voiceURI ?? "", language]),
        chunks: [],
        chunkIndex: 0,
        offset: startOffset,
        engineStarted: false,
      },
      false,
    );
  };

  const controller = {
    isSupported: () => engine.isSupported(),
    getAvailableLocalVoices: (): ReadonlyArray<LocalSpeechVoice> =>
      engine.isSupported() ? engine.getVoices().filter((voice) => voice.localService === true) : [],
    getSnapshot: (): ReadAloudState => state,
    subscribe: (listener: () => void) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    getWord: (): SpokenWord | null => word,
    subscribeWord: (listener: () => void) => {
      wordListeners.add(listener);
      return () => {
        wordListeners.delete(listener);
      };
    },
    start(id: string, markdown: string, startOptions: ReadAloudStartOptions = {}) {
      const speech = readAloudSpeech(markdown, {
        skipCodeBlocks: startOptions.skipCodeBlocks ?? true,
      });
      beginSpeech(id, speech.text, "response", 0, startOptions);
    },
    readSelection(id: string, selectedText: string, startOptions: ReadAloudStartOptions = {}) {
      const text = prepareSelectionSpeechText(selectedText);
      beginSpeech(id, text, "selection", 0, startOptions);
    },
    readFromSelection(
      id: string,
      markdown: string,
      selection: ReadAloudSelectionTarget,
      startOptions: ReadAloudStartOptions = {},
    ) {
      const speech = readAloudSpeech(markdown, {
        skipCodeBlocks: startOptions.skipCodeBlocks ?? true,
      });
      const offset = findReadAloudSelectionStart(speech.text, selection);
      if (offset !== null) {
        beginSpeech(id, speech.text, "from-selection", offset, startOptions);
        return;
      }
      // Fall back to reading the selected text directly if markdown alignment cannot locate it.
      const selected = prepareSelectionSpeechText(selection.text);
      beginSpeech(id, selected, "selection", 0, startOptions);
    },
    pause() {
      if (disposing || !active || state.status !== "playing") return;
      paused = true;
      engine.pause();
      publishState({ ...state, status: "paused" });
    },
    resume() {
      if (!active || state.status !== "paused") return;
      paused = false;
      if (!active.engineStarted) {
        // Speed change while paused canceled the prior utterance; restart cleanly at current offset.
        speakFromOffset(active, false);
        return;
      }
      engine.resume();
      publishState({ ...state, status: "playing" });
    },
    stop() {
      release(true);
    },
    stopScope(scopeKey: string) {
      if (state.scopeKey === scopeKey) {
        release(true);
      }
    },
    toggle(id: string, markdown: string, startOptions: ReadAloudStartOptions = {}) {
      const action = readAloudButtonAction(state, id);
      if (action === "pause") {
        controller.pause();
      } else if (action === "resume") {
        controller.resume();
      } else {
        controller.start(id, markdown, startOptions);
      }
    },
    setSpeed(speed: ReadAloudSpeed) {
      if (speed === state.speed) return;
      const current = active;
      const keepPaused = state.status === "paused";
      state = { ...state, speed };
      if (!current) {
        publishState({ ...state });
        return;
      }
      const restartOffset = spokenWordAt(current.text, current.offset).start;
      cancelEngine();
      speakFromOffset({ ...current, offset: restartOffset }, keepPaused);
    },
    isReading(id: string): boolean {
      return state.id === id && (state.status === "playing" || state.status === "paused");
    },
    dispose() {
      release(true);
      stateListeners.clear();
      wordListeners.clear();
    },
  };

  return controller;
}

export type LocalReadAloudController = ReturnType<typeof createLocalReadAloudController>;

export const readAloudController = createLocalReadAloudController();

// Cancel local speech if the page is hidden/closed during playback.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    const status = readAloudController.getSnapshot().status;
    if (status === "playing" || status === "paused") {
      readAloudController.stop();
    }
  });
}

/** Shows an error toast when reading message `id` failed. */
export function toastReadAloudError(
  id: string,
  title: string,
  controller: LocalReadAloudController = readAloudController,
) {
  const result = controller.getSnapshot();
  if (result.id === id && result.status === "error" && result.error) {
    toastManager.add({ type: "error", title, description: result.error });
  }
}
