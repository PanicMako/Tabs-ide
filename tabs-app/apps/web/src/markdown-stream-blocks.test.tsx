import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { remarkCodexDirectives } from "@tabs/client-runtime/codex-markdown-directives";

import { remarkGithubAlerts } from "./markdown-github-alerts";
import { mayContainChatMath, rehypeChatMath, remarkChatMath } from "./markdown-math";
import {
  hasCrossBlockFileChipCollision,
  splitMarkdownBlocks,
  splitMarkdownStreamBlocks,
} from "./markdown-stream-blocks";

function renderMarkdown(source: string, math = false): string {
  const hasMath = math && mayContainChatMath(source);
  // Whitespace between top-level blocks collapses in the rendered message.
  return renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[
        remarkGfm,
        remarkGithubAlerts,
        remarkCodexDirectives,
        ...(hasMath ? [remarkChatMath] : []),
      ]}
      rehypePlugins={hasMath ? [rehypeChatMath] : []}
    >
      {source}
    </ReactMarkdown>,
  )
    .replace(/>\s+</g, "><")
    .trim();
}

describe("markdown stream blocks", () => {
  it.each([
    "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
    "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
    "1. first\n\n2. second\n\nText\n\n3) restarted",
    "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
    "> quote\n\n> another quote\n\n> [!NOTE]\n> alert",
    "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
    "para\n\n    indented code\n\nnext",
    "Setext\n===\n\nnext\n---\n\n- [ ] task\n- [x] done",
    "\\[\nx\n\ny\n\\]",
    "Costs $5-$10. Use $x^2$ and \\(y_1\\).\n\n~~~math\nc^2\n~~~\n\nDone.",
    '::artifact-template{artifact_kind="document" display_name="Brief" skill_directory="/skills/doc" skill_name="artifact-template-doc"}\n\nAfter template.',
    "## Step 1: Install\n\nNext paragraph.",
    "## Edit `file`\n\nIntro\n\n```html\n<div>\n\n</div>\n```\n\nDone.",
  ])("renders each block identically to the full text at every prefix: %j", (text) => {
    for (let end = 0; end <= text.length; end += 1) {
      const source = text.slice(0, end);
      const blocks = splitMarkdownBlocks(source) ?? [source];
      expect(blocks.join("")).toBe(source);
      expect(blocks.map((block) => renderMarkdown(block, false)).join("")).toBe(
        renderMarkdown(source, false),
      );
      expect(blocks.map((block) => renderMarkdown(block, true)).join("")).toBe(
        renderMarkdown(source, true),
      );
    }
  });

  it("keeps the finished array identity stable across streaming ticks", () => {
    const first = splitMarkdownStreamBlocks("# One\n\n## Two\n\nPara");
    const second = splitMarkdownStreamBlocks("# One\n\n## Two\n\nParagraph continues");
    expect(first).toEqual({
      finished: ["# One\n\n", "## Two\n\n"],
      finishedLength: "# One\n\n## Two\n\n".length,
      tail: "Para",
    });
    expect(second?.finished).toBe(first?.finished);
    expect(second?.finishedLength).toBe(first?.finishedLength);
    expect(second?.tail).toBe("Paragraph continues");

    const third = splitMarkdownStreamBlocks("# One\n\n## Two\n\nParagraph continues\n\nNext");
    expect(third?.finished).toEqual(["# One\n\n", "## Two\n\n", "Paragraph continues\n\n"]);
    expect(third?.tail).toBe("Next");
  });

  it.each([
    "[ref]\n\n[ref]: /later",
    "note[^1]\n\n[^1]: footnote",
    ":::note\nbody\n:::",
    "$$\na\n\nb\n$$",
    "\\[\na\n\nb\n\\]",
    "<details>\n\nbody\n\n</details>",
    "## Dup\n\n## Dup\n\ntext",
    "\ufeff# BOM heading\n\ntext",
    "line one\r\n\r\nline two",
    "line one\r\rline two",
  ])("returns null for document-wide syntax: %j", (text) => {
    expect(splitMarkdownStreamBlocks(text)).toBeNull();
  });

  it("keeps unclosed fences in the tail block until closed and followed by a blank line", () => {
    expect(splitMarkdownStreamBlocks("Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;")).toEqual({
      finished: ["Intro\n\n"],
      finishedLength: "Intro\n\n".length,
      tail: "```ts\nconst a = 1;\n\nconst b = 2;",
    });
    expect(
      splitMarkdownStreamBlocks("Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter"),
    ).toEqual({
      finished: ["Intro\n\n", "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n"],
      finishedLength: "Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n".length,
      tail: "After",
    });
  });

  describe("hasCrossBlockFileChipCollision", () => {
    it("allows distinct basenames and repeated identical paths across blocks", () => {
      const distinct = splitMarkdownStreamBlocks(
        "Read `src/a/one.ts`.\n\nThen read `src/b/two.ts`.",
      )!;
      expect(hasCrossBlockFileChipCollision(distinct, "/repo", true, true)).toBe(false);

      const repeated = splitMarkdownStreamBlocks(
        "Read `src/a/one.ts`.\n\nThen update `src/a/one.ts` again.",
      )!;
      expect(hasCrossBlockFileChipCollision(repeated, "/repo", true, true)).toBe(false);

      const fenced = splitMarkdownStreamBlocks(
        "Read `src/a/page.tsx`.\n\n```ts\n// `src/b/page.tsx`\n```\n\nDone.",
      )!;
      expect(hasCrossBlockFileChipCollision(fenced, "/repo", true, true)).toBe(false);

      const images = splitMarkdownStreamBlocks(
        "![first](app/a/shot.png)\n\n![second](app/b/shot.png)",
      )!;
      expect(hasCrossBlockFileChipCollision(images, "/repo", true, true)).toBe(false);

      const externalUrls = splitMarkdownStreamBlocks(
        "[a](https://example.com/a/page.tsx)\n\n[b](https://example.com/b/page.tsx)",
      )!;
      expect(hasCrossBlockFileChipCollision(externalUrls, "/repo", true, true)).toBe(false);
    });

    it("detects distinct paths sharing a basename across blocks", () => {
      const markdownLinks = splitMarkdownStreamBlocks(
        "See [](/repo/app/a/page.tsx).\n\nCompare with [](/repo/app/b/page.tsx).",
      )!;
      expect(hasCrossBlockFileChipCollision(markdownLinks, undefined, false, true)).toBe(true);

      const inlineCode = splitMarkdownStreamBlocks(
        "Open `app/a/page.tsx`.\n\nOpen `app/b/page.tsx`.",
      )!;
      expect(hasCrossBlockFileChipCollision(inlineCode, "/repo", true, true)).toBe(true);
      expect(hasCrossBlockFileChipCollision(inlineCode, "/repo", false, true)).toBe(false);

      const docImages = splitMarkdownStreamBlocks(
        "![one](app/a/notes.md)\n\n![two](app/b/notes.md)",
      )!;
      expect(hasCrossBlockFileChipCollision(docImages, "/repo", true, true)).toBe(true);
      expect(hasCrossBlockFileChipCollision(docImages, "/repo", true, false)).toBe(false);
    });

    it("allows intra-block collisions since the block disambiguates itself", () => {
      const sameBlock = splitMarkdownStreamBlocks(
        "Compare `app/a/page.tsx` and `app/b/page.tsx`.\n\nAll done.",
      )!;
      expect(hasCrossBlockFileChipCollision(sameBlock, "/repo", true, true)).toBe(false);
    });

    it("handles malformed unclosed backticks quickly", () => {
      const text = "See `app/a/page.tsx`.\n\n" + "`".repeat(400) + "a".repeat(2000);
      const blocks = splitMarkdownStreamBlocks(text)!;
      expect(hasCrossBlockFileChipCollision(blocks, "/repo", true, true)).toBe(false);
    });
  });
});
