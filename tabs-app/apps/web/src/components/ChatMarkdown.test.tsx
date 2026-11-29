import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import ChatMarkdown from "./ChatMarkdown";

function withMathRendering(run: () => void) {
  const previous = appAtomRegistry.get(clientSettingsAtom);
  appAtomRegistry.set(clientSettingsAtom, { ...previous, mathRenderingEnabled: true });
  try {
    run();
  } finally {
    appAtomRegistry.set(clientSettingsAtom, previous);
  }
}

describe("ChatMarkdown Features", () => {
  it("renders fenced math without interpreting dollar prices as formulas", () =>
    withMathRendering(() => {
      const markup = renderToStaticMarkup(
        <AppAtomRegistryProvider>
          <ChatMarkdown text={"Costs $5 or $10.\n\n```math\nx^2 + 1\n```"} cwd={undefined} />
        </AppAtomRegistryProvider>,
      );
      expect(markup).toContain("Costs $5 or $10.");
      expect(markup).toContain('class="katex"');
    }));

  it("renders discovered skill labels in Markdown paragraphs and list items", () => {
    const text = [
      "Try **$code-review** with $unknown for $20.",
      "",
      "- $code-review",
      "",
      "  A loose list paragraph with $code-review",
      "",
      "[$code-review](https://example.com)",
      "",
      "Use `$code-review` literally.",
      "",
      "# $code-review",
    ].join("\n");
    const html = renderToStaticMarkup(
      <ChatMarkdown
        text={text}
        cwd={undefined}
        skills={[
          {
            name: "code-review",
            displayName: "Review Code",
            path: "/skills/review/SKILL.md",
            enabled: true,
          },
        ]}
      />,
    );

    expect(html.match(/data-inline-skill="code-review"/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Skill Review Code"');
    expect(html).toContain("with $unknown for $20.");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain(">$code-review</a>");
    expect(html).toContain("<code>$code-review</code>");
    expect(html).toContain("<h1>$code-review</h1>");
  });

  it("preserves skill labels next to Markdown links and renders explicit formulas", () =>
    withMathRendering(() => {
      const markup = renderToStaticMarkup(
        <AppAtomRegistryProvider>
          <ChatMarkdown
            text={"Try $code-review with [$code-review](https://example.com) and $x^2$."}
            cwd={undefined}
            skills={[{ name: "code-review", path: "/skills/review/SKILL.md", enabled: true }]}
          />
        </AppAtomRegistryProvider>,
      );
      expect(markup.match(/data-inline-skill="code-review"/g)).toHaveLength(1);
      expect(markup).toContain(">$code-review</a>");
      expect(markup.match(/class="katex"/g)).toHaveLength(1);
    }));

  it("renders assistant file chips with shared suffixes and keeps their exact Markdown source", () => {
    const code = "`` app/a/page.tsx:4:2 ``";
    const image = '![document](app/b/page.tsx#L5 "Open file")';
    const text = [
      `Compare ${code} with ${image} and [page.tsx][third].`,
      "",
      "[third]: ./app/c/page.tsx",
      "",
      "![preview](app/d/page.png) ![bitmap](app/d/preview.bmp) ![remote](//example.com/page.tsx)",
      "",
      "[`app/d/page.tsx`](https://example.com) `npm run build` `example.com/a.ts`",
      "",
      "```text",
      "[](/repo/app/e/page.tsx) and `app/f/page.tsx`",
      "```",
    ].join("\n");
    const html = renderToStaticMarkup(<ChatMarkdown text={text} cwd="/repo" assistantFileChips />);

    expect(html.match(/data-markdown-copy=/g)).toHaveLength(3);
    expect(html).toContain("page.tsx · app/a");
    expect(html).toContain("page.tsx · app/b");
    expect(html).toContain("page.tsx · app/c");
    expect(html).toContain(`data-markdown-copy="${code}"`);
    expect(html).toContain(`data-markdown-copy="${image.replaceAll('"', "&quot;")}"`);
    expect(html).toContain('src="app/d/page.png"');
    expect(html).toContain('src="app/d/preview.bmp"');
    expect(html).toContain('src="//example.com/page.tsx"');
    expect(html).toContain("<code>app/d/page.tsx</code>");
    expect(html).toContain("<code>npm run build</code>");
    expect(html).toContain("<code>example.com/a.ts</code>");
    expect(html).toContain(
      '<code class="language-text">[](/repo/app/e/page.tsx) and `app/f/page.tsx`',
    );
  });

  it("keeps media and paths without an environment cwd in their existing renderers", () => {
    const text = "`src/main.ts` ![file](src/doc.md) ![preview](file:///tmp/preview.png)";
    const html = renderToStaticMarkup(
      <ChatMarkdown text={text} cwd={undefined} assistantFileChips />,
    );
    expect(html).toContain("<code>src/main.ts</code>");
    expect(html).toContain('src="src/doc.md"');
    expect(html).toContain('alt="preview"');
    expect(html).not.toContain("data-markdown-copy");

    const disabledImages = renderToStaticMarkup(
      <ChatMarkdown
        text="![label](src/doc.md)"
        cwd="/repo"
        assistantFileChips
        renderImage={false}
      />,
    );
    expect(disabledImages).toContain("<span>label</span>");
    expect(disabledImages).not.toContain("href=");
  });

  describe("GitHub Alert Callouts", () => {
    it("renders [!NOTE] as a styled note callout", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown
          text={"> [!NOTE]\n> Here is important background information."}
          cwd={undefined}
        />,
      );
      expect(html).toContain('role="note"');
      expect(html).toContain("border-blue-500/70");
      expect(html).toContain("Note");
      expect(html).toContain("Here is important background information.");
    });

    it("renders [!TIP] as a styled tip callout", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown text={"> [!TIP]\n> Use this shortcut to speed up."} cwd={undefined} />,
      );
      expect(html).toContain('role="note"');
      expect(html).toContain("border-emerald-500/70");
      expect(html).toContain("Tip");
    });

    it("renders [!IMPORTANT] as a styled important callout", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown text={"> [!IMPORTANT]\n> Crucial information here."} cwd={undefined} />,
      );
      expect(html).toContain('role="note"');
      expect(html).toContain("border-purple-500/70");
      expect(html).toContain("Important");
    });

    it("renders [!WARNING] as a styled warning callout", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown text={"> [!WARNING]\n> Proceed with caution."} cwd={undefined} />,
      );
      expect(html).toContain('role="note"');
      expect(html).toContain("border-amber-500/70");
      expect(html).toContain("Warning");
    });

    it("renders [!CAUTION] as a styled caution callout", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown text={"> [!CAUTION]\n> Danger ahead."} cwd={undefined} />,
      );
      expect(html).toContain('role="note"');
      expect(html).toContain("border-red-500/70");
      expect(html).toContain("Caution");
    });

    it("renders normal blockquote without alert callout formatting", () => {
      const html = renderToStaticMarkup(
        <ChatMarkdown text={"> Just a regular quote from someone."} cwd={undefined} />,
      );
      expect(html).toContain("<blockquote>");
      expect(html).not.toContain('role="note"');
      expect(html).toContain("Just a regular quote from someone.");
    });
  });

  describe("Code Block Toggles & Header", () => {
    it("renders header toolbar with language, wrap toggle, maximize toggle, and copy button", () => {
      const codeMarkdown = "```typescript\nconst message = 'hello world';\n```";
      const html = renderToStaticMarkup(<ChatMarkdown text={codeMarkdown} cwd={undefined} />);

      expect(html).toContain('class="chat-markdown-codeblock"');
      expect(html).toContain('data-language="typescript"');
      expect(html).toContain('class="chat-markdown-codeblock-header select-none"');
      expect(html).toContain("typescript");
      expect(html).toContain('aria-label="Wrap lines"');
      expect(html).toContain('aria-label="Maximize code block"');
      expect(html).toContain('aria-label="Copy code"');
    });
  });

  it("renders Codex artifact template cards and disambiguates duplicate file-link basenames", () => {
    const html = renderToStaticMarkup(
      <ChatMarkdown
        text={[
          '::artifact-template{artifact_kind="document" display_name="Project Brief" skill_directory="/skills/doc" skill_name="artifact-template-doc"}',
          "",
          "Compare [](/repo/app/a/page.tsx) and [](/repo/app/b/page.tsx).",
        ].join("\n")}
        cwd="/repo"
      />,
    );
    expect(html).toContain("Project Brief");
    expect(html).toContain("Document template");
    expect(html).not.toContain("Use template");
    expect(html).toContain("page.tsx · app/a");
    expect(html).toContain("page.tsx · app/b");
  });
});
