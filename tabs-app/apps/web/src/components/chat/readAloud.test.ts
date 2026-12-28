import { describe, expect, it, vi } from "vitest";
import {
  createLocalReadAloudController,
  readAloudButtonAction,
  selectLocalVoice,
  type LocalSpeechEngine,
  type LocalSpeechPieceEvents,
  type LocalSpeechVoice,
} from "./readAloud";

interface SpokenCall {
  readonly text: string;
  readonly rate: number;
  readonly language: string;
  readonly voice: LocalSpeechVoice | null;
  readonly events: LocalSpeechPieceEvents;
}

function createFakeEngine(
  options: {
    readonly supported?: boolean;
    readonly voices?: ReadonlyArray<LocalSpeechVoice>;
  } = {},
) {
  const calls: SpokenCall[] = [];
  const pause = vi.fn();
  const resume = vi.fn();
  const cancel = vi.fn();
  const engine: LocalSpeechEngine = {
    isSupported: () => options.supported ?? true,
    getVoices: () => options.voices ?? [LOCAL_VOICE],
    speak: (text, speakOptions, events) => {
      calls.push({ text, ...speakOptions, events });
    },
    pause,
    resume,
    cancel,
  };
  return { engine, calls, pause, resume, cancel };
}

const LOCAL_VOICE: LocalSpeechVoice = {
  voiceURI: "local-en",
  name: "Local English",
  lang: "en-US",
  localService: true,
  default: true,
};

const REMOTE_VOICE: LocalSpeechVoice = {
  voiceURI: "remote-en",
  name: "Cloud English",
  lang: "en-US",
  localService: false,
  default: true,
};

describe("selectLocalVoice", () => {
  it("selects only local voices and refuses remote-only catalogs", () => {
    expect(selectLocalVoice([REMOTE_VOICE, LOCAL_VOICE]).voice).toEqual(LOCAL_VOICE);
    expect(selectLocalVoice([]).error).toMatch(/local speech voice/i);
    expect(selectLocalVoice([REMOTE_VOICE]).error).toMatch(/local speech voice/i);
    expect(selectLocalVoice([REMOTE_VOICE], "remote-en").error).toMatch(/local speech voice/i);
    expect(selectLocalVoice([LOCAL_VOICE, REMOTE_VOICE], "remote-en").error).toMatch(
      /local speech voice/i,
    );
  });

  it("matches requested language among local voices only", () => {
    const frLocal: LocalSpeechVoice = {
      voiceURI: "local-fr",
      name: "Local French",
      lang: "fr-FR",
      localService: true,
    };
    const frRemote: LocalSpeechVoice = {
      voiceURI: "remote-fr",
      name: "Remote French",
      lang: "fr-FR",
      localService: false,
    };
    expect(selectLocalVoice([LOCAL_VOICE, frRemote], undefined, "fr-FR").voice).toEqual(
      LOCAL_VOICE,
    );
    expect(selectLocalVoice([LOCAL_VOICE, frLocal], undefined, "fr-FR").voice).toEqual(frLocal);
  });
});

describe("createLocalReadAloudController", () => {
  it("reports unsupported local synthesis gracefully", () => {
    const fake = createFakeEngine({ supported: false });
    const controller = createLocalReadAloudController({ engine: fake.engine });
    expect(controller.isSupported()).toBe(false);
    controller.start("m1", "Hello world.");
    expect(controller.getSnapshot()).toMatchObject({
      id: "m1",
      status: "error",
      mode: "response",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses to send text to remote-only voices", () => {
    const fake = createFakeEngine({ voices: [REMOTE_VOICE] });
    const controller = createLocalReadAloudController({ engine: fake.engine });
    controller.start("m1", "Sensitive local code.");
    expect(controller.getSnapshot().status).toBe("error");
    expect(controller.getSnapshot().error).toMatch(/not sent externally/i);
    expect(fake.calls).toHaveLength(0);
  });

  it("drives play, pause, resume, stop lifecycle and button action helper", () => {
    const fake = createFakeEngine({ voices: [LOCAL_VOICE] });
    const controller = createLocalReadAloudController({ engine: fake.engine });

    controller.start("m1", "Hello world.", { scopeKey: "thread-1" });
    expect(controller.getSnapshot()).toMatchObject({
      id: "m1",
      status: "playing",
      mode: "response",
      scopeKey: "thread-1",
    });
    expect(readAloudButtonAction(controller.getSnapshot(), "m1")).toBe("pause");
    expect(readAloudButtonAction(controller.getSnapshot(), "m2")).toBe("read");

    controller.pause();
    expect(fake.pause).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().status).toBe("paused");
    expect(readAloudButtonAction(controller.getSnapshot(), "m1")).toBe("resume");

    controller.resume();
    expect(fake.resume).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().status).toBe("playing");

    controller.stop();
    expect(fake.cancel).toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({
      id: null,
      status: "idle",
      scopeKey: null,
    });
  });

  it("queues sentence-by-sentence for non-word-reporting voices and switches after word boundaries", () => {
    const fake = createFakeEngine({ voices: [LOCAL_VOICE] });
    const controller = createLocalReadAloudController({ engine: fake.engine });
    const words: Array<{ start: number; end: number } | null> = [];
    const unsubscribe = controller.subscribeWord(() => words.push(controller.getWord()));

    controller.start("m1", "First sentence. Second sentence. Third sentence.");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.text).toBe("First sentence. ");

    // Sentence completes without word boundary -> queues remaining sentences.
    fake.calls[0]?.events.onDone();
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[1]?.text).toBe("Second sentence. ");
    expect(fake.calls[2]?.text).toBe("Third sentence.");

    fake.calls[1]?.events.onDone();
    fake.calls[2]?.events.onDone();
    expect(controller.getSnapshot().status).toBe("idle");

    // Once a word boundary fires, later reads queue the whole chunk at once.
    controller.start("m2", "Alpha beta. Gamma delta.");
    fake.calls[3]?.events.onWord(6);
    expect(words.at(-1)).toEqual({ start: 6, end: 11 });
    fake.calls[4]?.events.onDone();

    controller.start("m3", "One two. Three four.");
    expect(fake.calls.at(-1)?.text).toBe("One two. Three four.");

    unsubscribe();
  });

  it("restarts from current offset when changing speed, preserving pause state", () => {
    const fake = createFakeEngine({
      voices: [LOCAL_VOICE],
      // Non-WebKit UA so rate stays linear.
    });
    const controller = createLocalReadAloudController({
      engine: fake.engine,
      userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
    });

    controller.start("m1", "First sentence. Second sentence.");
    fake.calls[0]?.events.onDone();
    expect(controller.getSnapshot().status).toBe("playing");

    controller.pause();
    controller.setSpeed(1.5);
    expect(controller.getSnapshot()).toMatchObject({
      id: "m1",
      status: "paused",
      speed: 1.5,
    });
    const callsWhilePaused = fake.calls.length;

    // Resuming after a paused speed change starts speaking from the saved offset at 1.5x.
    controller.resume();
    expect(fake.calls.length).toBe(callsWhilePaused + 1);
    expect(fake.calls.at(-1)?.text).toBe("Second sentence.");
    expect(fake.calls.at(-1)?.rate).toBe(1.5);
  });

  it("reads selected text directly or reads from selection inside the response", () => {
    const fake = createFakeEngine({ voices: [LOCAL_VOICE] });
    const controller = createLocalReadAloudController({ engine: fake.engine });

    controller.readSelection("m1", "Press ⌘K to open.");
    expect(controller.getSnapshot()).toMatchObject({
      id: "m1",
      mode: "selection",
      status: "playing",
    });
    expect(fake.calls[0]?.text).toBe("Press Command K to open.");

    controller.readFromSelection("m2", "Intro paragraph.\n\nTarget sentence. Ending sentence.", {
      text: "Target sentence",
    });
    expect(controller.getSnapshot()).toMatchObject({
      id: "m2",
      mode: "from-selection",
      status: "playing",
    });
    expect(fake.calls[1]?.text).toBe("Target sentence. ");
  });

  it("stops only the matching scope and ignores stale callbacks after replacement", () => {
    const fake = createFakeEngine({ voices: [LOCAL_VOICE] });
    const controller = createLocalReadAloudController({ engine: fake.engine });

    controller.start("m1", "First reply.", { scopeKey: "thread-a" });
    controller.stopScope("thread-b");
    expect(controller.getSnapshot().status).toBe("playing");

    controller.stopScope("thread-a");
    expect(controller.getSnapshot().status).toBe("idle");

    controller.start("m2", "Second reply.");
    const staleCall = fake.calls[1]!;
    controller.start("m3", "Third reply.");
    staleCall.events.onError(new Error("stale failure"));
    expect(controller.getSnapshot()).toMatchObject({ id: "m3", status: "playing" });
  });
});
