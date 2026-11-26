import "../index.css";
import { MessageId, ThreadId, TurnItemId } from "@tabs/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ChatFindBar, type ChatFindHistory } from "./ChatFindBar";

function Harness({ onClose, history }: { onClose: () => void; history?: ChatFindHistory }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div style={{ position: "relative", height: 200 }}>
      <ChatFindBar root={root} focusTick={0} onClose={onClose} history={history} />
      <div ref={root}>
        <p>Rename the sidebar.</p>
        <div data-message-id="mounted-message">
          <p>The Sidebar is wide. sidebar!</p>
          <p>
            Solar <strong>logger</strong> and solar logger!
          </p>
        </div>
        <p>İ [A] [a]</p>
      </div>
    </div>
  );
}

it("counts matches, steps through them, and closes with Escape", async () => {
  const onClose = vi.fn();
  const view = await render(<Harness onClose={onClose} />);
  try {
    await userEvent.type(page.getByLabelText("Find in conversation", { exact: true }), "sidebar");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 3");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("status")).toHaveTextContent("2 of 3");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 3");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

it("says when nothing matches", async () => {
  const view = await render(<Harness onClose={() => undefined} />);
  try {
    await userEvent.type(page.getByLabelText("Find in conversation", { exact: true }), "zzz");
    await expect.element(page.getByRole("status")).toHaveTextContent("No matches");
  } finally {
    await view.unmount();
  }
});

it("keeps punctuation literal and highlights the original Unicode text offsets", async () => {
  const view = await render(<Harness onClose={() => undefined} />);
  try {
    await page.getByLabelText("Find in conversation", { exact: true }).fill("[a]");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 2");
    const activeMatch = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(activeMatch).toBe("[A]");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("status")).toHaveTextContent("2 of 2");
    await expect.poll(activeMatch).toBe("[a]");
  } finally {
    await view.unmount();
  }
});

it("cancels a superseded history request and ignores its late result", async () => {
  type SearchResult = Awaited<ReturnType<ChatFindHistory["search"]>>;
  let resolveFirst!: (value: SearchResult) => void;
  const first = new Promise<SearchResult>((resolve) => {
    resolveFirst = resolve;
  });
  const search = vi.fn<ChatFindHistory["search"]>((query) =>
    query === "first" ? first : Promise.resolve({ matches: [], truncated: false }),
  );
  const context = vi.fn<ChatFindHistory["context"]>();
  const view = await render(<Harness onClose={() => undefined} history={{ search, context }} />);
  try {
    const input = page.getByRole("searchbox", { name: "Find in conversation" });
    await input.fill("first");
    await expect.poll(() => search.mock.calls.length).toBe(1);
    await input.fill("second");
    await expect.poll(() => search.mock.calls.length).toBe(2);
    expect(search.mock.calls[0]?.[1].aborted).toBe(true);
    resolveFirst({
      matches: [
        {
          sourceThreadId: ThreadId.make("thread"),
          sourceItemId: TurnItemId.make("older-item"),
          messageId: MessageId.make("older-message"),
          role: "assistant",
          snippet: "First result",
        },
      ],
      truncated: false,
    });
    await expect.element(page.getByRole("status")).toHaveTextContent("No matches");
    expect(context).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("navigates each rendered occurrence of a mounted message", async () => {
  const context = vi.fn<ChatFindHistory["context"]>();
  const search = vi.fn<ChatFindHistory["search"]>(async () => ({
    matches: [
      {
        sourceThreadId: ThreadId.make("thread"),
        sourceItemId: TurnItemId.make("mounted-item"),
        messageId: MessageId.make("mounted-message"),
        role: "assistant",
        occurrenceCount: 2,
        snippet: "Solar logger and solar logger!",
      },
    ],
    truncated: true,
  }));
  const view = await render(<Harness onClose={() => undefined} history={{ search, context }} />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("solar logger");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 2+");
    const active = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(active).toBe("Solar logger");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("status")).toHaveTextContent("2 of 2+");
    await expect.poll(active).toBe("solar logger");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 2+");
    await expect.poll(active).toBe("Solar logger");
    expect(context).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
