import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ChatMarkdown from "./ChatMarkdown";

describe("ChatMarkdown Features", () => {
  it("renders fenced math without interpreting dollar prices as formulas", () => {
    const markup = renderToStaticMarkup(
      <ChatMarkdown text={"Costs $5 or $10.\n\n```math\nx^2 + 1\n```"} cwd={undefined} />,
    );
    expect(markup).toContain("Costs $5 or $10.");
    expect(markup).toContain('class="katex"');
  });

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

  it("preserves skill labels next to Markdown links and renders explicit formulas", () => {
    const markup = renderToStaticMarkup(
      <ChatMarkdown
        text={"Try $code-review with [$code-review](https://example.com) and $x^2$."}
        cwd={undefined}
        skills={[{ name: "code-review", path: "/skills/review/SKILL.md", enabled: true }]}
      />,
    );
    expect(markup.match(/data-inline-skill="code-review"/g)).toHaveLength(1);
    expect(markup).toContain(">$code-review</a>");
    expect(markup.match(/class="katex"/g)).toHaveLength(1);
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
