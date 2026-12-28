import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createLocalReadAloudController, type LocalSpeechEngine } from "./readAloud";
import { ReadAloudBar, ReadAloudButton } from "./ReadAloudControls";

function makeEngine(supported = true): LocalSpeechEngine {
  return {
    isSupported: () => supported,
    getVoices: () => [
      {
        voiceURI: "local-en",
        name: "Local English",
        lang: "en-US",
        localService: true,
        default: true,
      },
    ],
    speak: () => {},
    pause: () => {},
    resume: () => {},
    cancel: () => {},
  };
}

describe("ReadAloudControls accessibility & state rendering", () => {
  it("renders an accessible play button when idle", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(true) });
    const markup = renderToStaticMarkup(
      <ReadAloudButton id="m1" text="Hello world." controller={controller} />,
    );

    expect(markup).toContain('type="button"');
    expect(markup).toContain('aria-label="Read aloud"');
    expect(markup).toContain('aria-pressed="false"');
    expect(markup).toContain("pointer-coarse:after:min-h-11");
    expect(markup).toContain("focus-visible:ring-2");
    expect(markup).toContain("motion-reduce:transition-none");
  });

  it("renders nothing when local speech synthesis is unsupported", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(false) });
    const markup = renderToStaticMarkup(
      <ReadAloudButton id="m1" text="Hello world." controller={controller} />,
    );

    expect(markup).toBe("");
  });

  it("disables reading while streaming by default", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(true) });
    const markup = renderToStaticMarkup(
      <ReadAloudButton id="m1" text="Streaming..." streaming controller={controller} />,
    );

    expect(markup).toContain("disabled");
  });

  it("renders pause and stop group controls while playing this response", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(true) });
    controller.start("m1", "Hello world.");

    const markup = renderToStaticMarkup(
      <ReadAloudButton id="m1" text="Hello world." controller={controller} />,
    );

    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Read aloud controls"');
    expect(markup).toContain('aria-label="Pause reading"');
    expect(markup).toContain('aria-label="Stop reading"');
    expect(markup).toContain('aria-pressed="true"');

    // Another response remains idle/playable.
    const otherMarkup = renderToStaticMarkup(
      <ReadAloudButton id="m2" text="Other reply." controller={controller} />,
    );
    expect(otherMarkup).toContain('aria-label="Read aloud"');
  });

  it("renders resume and stop controls while paused", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(true) });
    controller.start("m1", "Hello world.");
    controller.pause();

    const markup = renderToStaticMarkup(
      <ReadAloudButton id="m1" text="Hello world." controller={controller} />,
    );

    expect(markup).toContain('aria-label="Resume reading"');
    expect(markup).toContain('aria-label="Stop reading"');
    expect(markup).toContain('aria-pressed="false"');
  });

  it("renders ReadAloudBar only when active with polite status and speed selector", () => {
    const controller = createLocalReadAloudController({ engine: makeEngine(true) });
    expect(renderToStaticMarkup(<ReadAloudBar controller={controller} />)).toBe("");

    controller.start("m1", "Hello world.");
    const playingMarkup = renderToStaticMarkup(<ReadAloudBar controller={controller} />);
    expect(playingMarkup).toContain('role="toolbar"');
    expect(playingMarkup).toContain('aria-label="Read aloud"');
    expect(playingMarkup).toContain('aria-live="polite"');
    expect(playingMarkup).toContain("Reading aloud");
    expect(playingMarkup).toContain('aria-label="Pause reading"');
    expect(playingMarkup).toContain('aria-label="Read-aloud speed"');
    expect(playingMarkup).toContain('aria-label="Stop reading"');

    controller.readSelection("m1", "Selected snippet");
    const selectionMarkup = renderToStaticMarkup(<ReadAloudBar controller={controller} />);
    expect(selectionMarkup).toContain("Reading selection");
  });
});
