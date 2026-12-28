import { describe, expect, it } from "vitest";
import {
  appleSystemSpeechRate,
  findReadAloudSelectionStart,
  isAppleWebKit,
  prepareSelectionSpeechText,
  readAloudSentenceEnds,
  readAloudSentenceStart,
  readAloudSpeech,
  readAloudText,
  splitReadAloudSpans,
  spokenWordAt,
} from "./readAloudText";

describe("readAloudText", () => {
  it("extracts readable prose without link URLs, images, HTML comments, or fenced code by default", () => {
    const markdown = [
      "# Summary",
      "",
      "Use **readAloud** and `message.id`. [Details](https://example.com/private).",
      "",
      "```ts",
      "const secret = 123;",
      "```",
      "",
      "![diagram](https://example.com/diagram.png)",
      "<!-- hidden comment -->",
      "",
      "> [!NOTE]",
      "> Check the logs.",
      "",
      "Done.",
    ].join("\n");

    expect(readAloudText(markdown)).toBe(
      "Summary.\nUse readAloud and message.id. Details.\nCheck the logs.\nDone.",
    );
    expect(readAloudText(markdown, { skipCodeBlocks: false })).toContain("const secret = 123;");
  });

  it("never reads mermaid diagram source even when code blocks are enabled", () => {
    const markdown = "Flow:\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nDone.";
    expect(readAloudText(markdown, { skipCodeBlocks: false })).toBe("Flow:\nDone.");
  });

  it("reads only referenced footnotes once and handles cycles", () => {
    const markdown = [
      "Ship on Friday[^date].",
      "[^old]: Old plan[^unused].",
      "[^unused]: Monday.",
      "[^date]: Confirmed[^time].",
      "[^date]: Superseded.",
      "[^time]: Noon[^date].",
    ].join("\n\n");

    expect(readAloudText(markdown)).toBe("Ship on Friday.\nConfirmed.\nNoon.");
  });

  it("speaks macOS key symbols while leaving prose arrows untouched", () => {
    expect(readAloudText("Press ⌘K or `⌥⇧↓`, then ⎋. A → B.")).toBe(
      "Press Command K or Option Shift Down, then Escape. A → B.",
    );
    expect(prepareSelectionSpeechText("Press ⌘K\n\n  then   ⎋  ")).toBe(
      "Press Command K\nthen Escape",
    );
  });

  it("shortens bare URLs cleanly without sending any request", () => {
    const markdown = [
      "https://github.com/acme/repo/pull/42",
      "https://github.com/acme/repo/commit/1234567890abcdef",
      "https://example.com/api/v2/users?token=secret",
      "[custom label](https://example.com/ignored/path)",
    ].join(", ");

    expect(readAloudText(markdown)).toBe(
      "repo pull request 42, repo commit 1234567, example.com, custom label.",
    );
  });

  it("tracks markdown source offsets and blocks for spoken sentences", () => {
    const markdown = "First paragraph.\n\nSecond paragraph.";
    const speech = readAloudSpeech(markdown);
    expect(speech.blocks).toHaveLength(2);
    expect(speech.sources[speech.text.indexOf("Second")]).toBe(markdown.indexOf("Second"));
  });

  it("splits long text at sentence boundaries without splitting surrogate pairs", () => {
    const text = "First sentence. Second sentence. Third sentence.";
    const spans = splitReadAloudSpans(text, 20);
    expect(spans).toEqual([
      { start: 0, text: "First sentence." },
      { start: 16, text: "Second sentence." },
      { start: 33, text: "Third sentence." },
    ]);

    const emojiText = "A".repeat(9) + "😀" + "B".repeat(5);
    const emojiSpans = splitReadAloudSpans(emojiText, 10);
    expect(emojiSpans[0]?.text).toBe("A".repeat(9));
    expect(emojiSpans[1]?.text.startsWith("😀")).toBe(true);
  });

  it("computes sentence boundaries, sentence start with lead-in cap, and word bounds", () => {
    const text = "One two. Three four. Five six.";
    expect(readAloudSentenceEnds(text)).toEqual([9, 21, text.length]);
    expect(readAloudSentenceStart(text, text.indexOf("four"))).toBe(text.indexOf("Three"));
    expect(readAloudSentenceStart("a".repeat(500) + " word", 502)).toBe(502);
    expect(spokenWordAt(text, text.indexOf("our"))).toEqual({
      start: text.indexOf("four"),
      end: text.indexOf("four") + 5,
    });
  });

  it("resolves selections to the right start offset using context and opening-word fallback", () => {
    const speech = "Alpha beta gamma. Repeat here first. Alpha beta gamma. Repeat here second.";
    const secondAlpha = speech.lastIndexOf("Alpha");
    expect(
      findReadAloudSelectionStart(speech, {
        text: "Alpha beta gamma",
        suffix: ". Repeat here second.",
      }),
    ).toBe(secondAlpha);

    // Fallback when selection contains text that crossed formatting/code removed from speechText.
    expect(
      findReadAloudSelectionStart(speech, {
        text: "Repeat here second dropped code snippet",
      }),
    ).toBe(speech.indexOf("Repeat here second"));

    expect(findReadAloudSelectionStart(speech, { text: "nonexistent phrase" })).toBeNull();
  });

  it("adjusts playback rate only for Apple WebKit", () => {
    expect(isAppleWebKit("Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15")).toBe(
      true,
    );
    expect(
      isAppleWebKit("Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/130.0.0.0"),
    ).toBe(false);
    expect(appleSystemSpeechRate(0.75)).toBe(0.75);
    expect(appleSystemSpeechRate(1)).toBe(1);
    expect(appleSystemSpeechRate(1.5)).toBeCloseTo(1 + 0.5 / 3);
  });
});
