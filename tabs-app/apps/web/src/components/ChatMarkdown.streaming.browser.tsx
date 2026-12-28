import "../index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

const renderedMarkdownCalls = vi.hoisted(() => [] as string[]);

vi.mock("react-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  const RealReactMarkdown = actual.default;
  return {
    ...actual,
    default: function SpyReactMarkdown(props: Parameters<typeof RealReactMarkdown>[0]) {
      renderedMarkdownCalls.push(props.children ?? "");
      return <RealReactMarkdown {...props} />;
    },
  };
});

import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import ChatMarkdown from "./ChatMarkdown";

async function renderMarkdown(content: ReactNode) {
  const queryClient = new QueryClient();
  const wrap = (node: ReactNode) => (
    <AppAtomRegistryProvider>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </AppAtomRegistryProvider>
  );
  const view = await render(wrap(content));
  return {
    ...view,
    rerender: (next: ReactNode) => view.rerender(wrap(next)),
  };
}

describe("ChatMarkdown streaming completed-block reuse", () => {
  beforeEach(() => {
    renderedMarkdownCalls.length = 0;
  });

  afterEach(() => {
    renderedMarkdownCalls.length = 0;
  });

  it("reuses completed blocks without re-rendering them as the tail grows", async () => {
    const view = await renderMarkdown(
      <ChatMarkdown text={"# Heading\n\nFirst paragraph.\n\nTail"} cwd={undefined} isStreaming />,
    );
    try {
      expect(renderedMarkdownCalls).toEqual(["# Heading\n\n", "First paragraph.\n\n", "Tail"]);
      expect(view.container.querySelector("h1")?.textContent).toBe("Heading");

      renderedMarkdownCalls.length = 0;
      await view.rerender(
        <ChatMarkdown
          text={"# Heading\n\nFirst paragraph.\n\nTail grows"}
          cwd={undefined}
          isStreaming
        />,
      );
      expect(renderedMarkdownCalls).toEqual(["Tail grows"]);

      renderedMarkdownCalls.length = 0;
      await view.rerender(
        <ChatMarkdown
          text={"# Heading\n\nFirst paragraph.\n\nTail grows\n\nNext"}
          cwd={undefined}
          isStreaming
        />,
      );
      expect(renderedMarkdownCalls).toEqual(["Tail grows\n\n", "Next"]);

      renderedMarkdownCalls.length = 0;
      await view.rerender(
        <ChatMarkdown
          text={"# Heading\n\nFirst paragraph.\n\nTail grows\n\nNext words"}
          cwd={undefined}
          isStreaming
        />,
      );
      expect(renderedMarkdownCalls).toEqual(["Next words"]);
      expect(view.container.textContent).toContain("Heading");
      expect(view.container.textContent).toContain("First paragraph.");
      expect(view.container.textContent).toContain("Tail grows");
      expect(view.container.textContent).toContain("Next words");
    } finally {
      await view.unmount();
    }
  });

  it("keeps reusing completed blocks when the same file path repeats across blocks", async () => {
    const view = await renderMarkdown(
      <ChatMarkdown
        text={"Check `app/a/page.tsx`.\n\nNow check `app/a/page.tsx` again"}
        cwd="/repo"
        assistantFileChips
        isStreaming
      />,
    );
    try {
      expect(renderedMarkdownCalls).toEqual([
        "Check `app/a/page.tsx`.\n\n",
        "Now check `app/a/page.tsx` again",
      ]);

      renderedMarkdownCalls.length = 0;
      await view.rerender(
        <ChatMarkdown
          text={"Check `app/a/page.tsx`.\n\nNow check `app/a/page.tsx` again please"}
          cwd="/repo"
          assistantFileChips
          isStreaming
        />,
      );
      expect(renderedMarkdownCalls).toEqual(["Now check `app/a/page.tsx` again please"]);
    } finally {
      await view.unmount();
    }
  });

  it("falls back to full-document rendering when cross-block file chips share a basename", async () => {
    const view = await renderMarkdown(
      <ChatMarkdown
        text={"Check `app/a/page.tsx`.\n\nStill typing"}
        cwd="/repo"
        assistantFileChips
        isStreaming
      />,
    );
    try {
      expect(renderedMarkdownCalls).toEqual(["Check `app/a/page.tsx`.\n\n", "Still typing"]);

      renderedMarkdownCalls.length = 0;
      const fullText = "Check `app/a/page.tsx`.\n\nCompare with `app/b/page.tsx`.";
      await view.rerender(
        <ChatMarkdown text={fullText} cwd="/repo" assistantFileChips isStreaming />,
      );
      expect(renderedMarkdownCalls).toEqual([fullText]);
      expect(view.container.textContent).toContain("page.tsx · app/a");
      expect(view.container.textContent).toContain("page.tsx · app/b");
    } finally {
      await view.unmount();
    }
  });

  it("falls back to full-document rendering when a reference definition arrives", async () => {
    const view = await renderMarkdown(
      <ChatMarkdown text={"See [guide].\n\nMiddle.\n\nTail"} cwd={undefined} isStreaming />,
    );
    try {
      expect(renderedMarkdownCalls).toEqual(["See [guide].\n\n", "Middle.\n\n", "Tail"]);

      renderedMarkdownCalls.length = 0;
      const fullText = "See [guide].\n\nMiddle.\n\n[guide]: https://example.com";
      await view.rerender(<ChatMarkdown text={fullText} cwd={undefined} isStreaming />);
      expect(renderedMarkdownCalls).toEqual([fullText]);
      expect(view.container.querySelector('a[href="https://example.com"]')?.textContent).toBe(
        "guide",
      );
    } finally {
      await view.unmount();
    }
  });

  it("falls back to full-document rendering when conversation links are present", async () => {
    const text = "Intro.\n\nOpen <t3-thread://v1/abc>.";
    const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
    try {
      expect(renderedMarkdownCalls).toEqual([text]);
    } finally {
      await view.unmount();
    }
  });

  it("renders non-streaming messages in a single full-document pass", async () => {
    const text = "# One\n\nTwo\n\nThree";
    const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} />);
    try {
      expect(renderedMarkdownCalls).toEqual([text]);
    } finally {
      await view.unmount();
    }
  });

  it("preserves DOM identity of completed blocks and code wrap state when streaming finishes", async () => {
    const text = "# Heading\n\n```ts\nconst value = 1;\n```\n\nFinal paragraph.";
    const view = await renderMarkdown(<ChatMarkdown text={text} cwd={undefined} isStreaming />);
    try {
      const headingBefore = view.container.querySelector("h1");
      const wrapButton = view.container.querySelector(
        'button[aria-label="Wrap lines"]',
      ) as HTMLButtonElement | null;
      expect(wrapButton).not.toBeNull();
      wrapButton!.click();
      await expect
        .poll(() =>
          view.container.querySelector(".chat-markdown-codeblock")?.getAttribute("data-wrap"),
        )
        .toBe("true");

      await view.rerender(<ChatMarkdown text={text} cwd={undefined} isStreaming={false} />);

      expect(view.container.querySelector("h1")).toBe(headingBefore);
      expect(
        view.container.querySelector(".chat-markdown-codeblock")?.getAttribute("data-wrap"),
      ).toBe("true");
    } finally {
      await view.unmount();
    }
  });

  it("preserves skill-aware inline math across completed blocks", async () => {
    const previous = appAtomRegistry.get(clientSettingsAtom);
    appAtomRegistry.set(clientSettingsAtom, { ...previous, mathRenderingEnabled: true });
    try {
      const view = await renderMarkdown(
        <ChatMarkdown
          text={"Try $code-review with $x^2$.\n\nMore text"}
          cwd={undefined}
          isStreaming
          skills={[{ name: "code-review", path: "/skills/review/SKILL.md", enabled: true }]}
        />,
      );
      try {
        expect(view.container.querySelectorAll('[data-inline-skill="code-review"]')).toHaveLength(
          1,
        );
        expect(view.container.querySelectorAll(".katex")).toHaveLength(1);
      } finally {
        await view.unmount();
      }
    } finally {
      appAtomRegistry.set(clientSettingsAtom, previous);
    }
  });
});
