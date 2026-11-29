import "../index.css";
import type { ReactNode } from "react";
import { beforeEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { clearFindHighlights, findTextRanges, paintFindHighlights } from "../lib/chatFind";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import ChatMarkdown from "./ChatMarkdown";

function renderMarkdown(content: ReactNode) {
  return render(<AppAtomRegistryProvider>{content}</AppAtomRegistryProvider>);
}

beforeEach(() => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  appAtomRegistry.set(clientSettingsAtom, { ...settings, mathRenderingEnabled: true });
  return () => appAtomRegistry.set(clientSettingsAtom, settings);
});

it("draws $$ formulas, inline and as a block", async () => {
  const view = await renderMarkdown(
    <ChatMarkdown text={"Energy is $$E = mc^2$$ here.\n\n$$\n\\frac{a}{b}\n$$"} cwd={undefined} />,
  );
  try {
    await expect
      .poll(() => view.container.querySelectorAll(".katex").length)
      .toBeGreaterThanOrEqual(2);
    expect(view.container.querySelector(".katex-display")).not.toBeNull();
  } finally {
    await view.unmount();
  }
});

it("leaves single dollar signs, such as prices and shell variables, as plain text", async () => {
  const view = await renderMarkdown(
    <ChatMarkdown text={"It costs $5 and $10, and $HOME is set."} cwd={undefined} />,
  );
  try {
    expect(view.container.querySelector(".katex")).toBeNull();
    expect(view.container.textContent).toContain("It costs $5 and $10, and $HOME is set.");
  } finally {
    await view.unmount();
  }
});

it("renders single-dollar and TeX delimiters without consuming prices or code", async () => {
  const text = [
    "It costs $5-$10. Use $x^2$ and \\(y_1\\), then read \`$literal$\`.",
    "",
    "\\[",
    "\\frac{a}{b}",
    "\\]",
    "",
    "~~~math",
    "c^2",
    "~~~",
  ].join("\n");
  const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} />);
  try {
    expect(view.container.querySelectorAll(".katex")).toHaveLength(4);
    expect(view.container.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(view.container.querySelectorAll(".katex-mathml math")).toHaveLength(4);
    expect(view.container.textContent).toContain("It costs $5-$10.");
    expect(view.container.querySelector("code")?.textContent).toBe("$literal$");
  } finally {
    await view.unmount();
  }
});

it.each(["|x|", "\\|x\\|"])(
  "typesets %s inside table cells without displacing their neighbor",
  async (formula) => {
    const text = `| Formula | Meaning |\n| --- | --- |\n| $${formula}$ | magnitude |`;
    const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} />);
    try {
      const cells = view.container.querySelectorAll("td");
      expect(cells).toHaveLength(2);
      expect(cells[0]?.querySelector("annotation")?.textContent).toBe(formula);
      expect(cells[1]?.textContent).toBe("magnitude");
    } finally {
      await view.unmount();
    }
  },
);

it("shows a broken formula as text instead of failing the message", async () => {
  const view = await renderMarkdown(
    <ChatMarkdown text={"Oops $$\\notacommand{x$$ done"} cwd={undefined} />,
  );
  try {
    expect(view.container.textContent).toContain("done");
  } finally {
    await view.unmount();
  }
});

it("typesets finished formulas while leaving incomplete math fences as source", async () => {
  const text = "$x^2$\n\n> ~~~math\n> y^2\n> ~~~\n\n````math\nz^2\n```";
  const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
  try {
    expect(view.container.querySelectorAll(".katex")).toHaveLength(2);
    expect(view.container.querySelector('[data-language="math"]')?.textContent).toContain("z^2");
  } finally {
    await view.unmount();
  }
});

it("leaves formulas in Markdown when math rendering is disabled", async () => {
  const previous = appAtomRegistry.get(clientSettingsAtom);
  appAtomRegistry.set(clientSettingsAtom, { ...previous, mathRenderingEnabled: false });
  const view = await renderMarkdown(
    <ChatMarkdown text={"The formula is $x^2$."} cwd={undefined} />,
  );
  try {
    expect(view.container.querySelector(".katex")).toBeNull();
    expect(view.container.textContent).toBe("The formula is $x^2$.");
  } finally {
    await view.unmount();
    appAtomRegistry.set(clientSettingsAtom, previous);
  }
});

it.each([true, false])(
  "finds only visible math source with typesetting set to %s",
  async (enabled) => {
    const previous = appAtomRegistry.get(clientSettingsAtom);
    appAtomRegistry.set(clientSettingsAtom, { ...previous, mathRenderingEnabled: enabled });
    const text = ["Inline $\\alpha^2$ formula.", "", "~~~math", "\\alpha^2", "~~~"].join("\n");
    const view = await renderMarkdown(
      <div data-chat-find-text>
        <ChatMarkdown text={text} cwd={undefined} />
      </div>,
    );
    try {
      expect(view.container.querySelectorAll(".katex")).toHaveLength(enabled ? 2 : 0);
      if (enabled) expect(view.container.textContent).toContain("\u03b1");
      expect(findTextRanges(view.container, "\u03b1")).toHaveLength(0);
      expect(findTextRanges(view.container, "formula")[0]?.toString()).toBe("formula");

      const sourceRanges = findTextRanges(view.container, "\\alpha^2");
      expect(sourceRanges.map((range) => range.toString())).toEqual(
        enabled ? [] : ["\\alpha^2", "\\alpha^2"],
      );
      paintFindHighlights(sourceRanges, sourceRanges[1], false);
      expect(CSS.highlights.get("chat-find")?.size).toBe(enabled ? 0 : 2);
      expect(CSS.highlights.get("chat-find-current")?.size).toBe(enabled ? 0 : 1);
    } finally {
      clearFindHighlights();
      await view.unmount();
      appAtomRegistry.set(clientSettingsAtom, previous);
    }
  },
);

it("draws a finished mermaid block as a diagram, and keeps a streaming one as code", async () => {
  const text = "```mermaid\ngraph TD\n  A[Plan] --> B[Ship]\n```";
  const finished = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} />);
  try {
    await expect
      .poll(() => finished.container.querySelector('[aria-label="Mermaid diagram"] svg'))
      .not.toBeNull();
    expect(finished.container.textContent).toContain("Plan");
  } finally {
    await finished.unmount();
  }
  const streaming = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
  try {
    expect(streaming.container.querySelector('[aria-label="Mermaid diagram"]')).toBeNull();
  } finally {
    await streaming.unmount();
  }
});

it("falls back to the source when a mermaid block cannot be drawn", async () => {
  const view = await renderMarkdown(
    <ChatMarkdown text={"```mermaid\nthis is not a diagram\n```"} cwd={undefined} />,
  );
  try {
    await expect.poll(() => view.container.textContent ?? "").toContain("this is not a diagram");
    expect(view.container.querySelector('[aria-label="Mermaid diagram"]')).toBeNull();
  } finally {
    await view.unmount();
  }
});
