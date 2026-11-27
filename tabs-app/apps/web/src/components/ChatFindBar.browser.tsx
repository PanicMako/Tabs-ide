import "../index.css";
import { MessageId, PlanId, ThreadId, TurnItemId, type NativeApi } from "@tabs/contracts";
import { useRef } from "react";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ChatFindBar, type ChatFindHistory } from "./ChatFindBar";
import ChatMarkdown from "./ChatMarkdown";
import { ProposedPlanCard } from "./chat/ProposedPlanCard";
import { environmentApi } from "../connection/environmentApiRegistry";

vi.mock("../connection/environmentApiRegistry", { spy: true });

function SkillsHarness() {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div className="relative pt-12">
      <ChatFindBar root={root} focusTick={0} onClose={() => undefined} />
      <div ref={root} data-chat-find-text>
        <ChatMarkdown
          cwd={undefined}
          skills={[{ name: "code-review", path: "/skills/review/SKILL.md", enabled: true }]}
          text="Try $code-review with [$code-review](https://example.com) and $x^2$."
        />
      </div>
    </div>
  );
}

it("highlights the rendered skill label and opens its instructions popover from the keyboard", async () => {
  const view = await render(<SkillsHarness />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("Code Review");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 1");
    await expect
      .poll(() => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString())
      .toBe("Code Review");
    const skill = page.getByRole("button", { name: "Skill Code Review" });
    (skill.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "View instructions" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(skill).toHaveFocus();
  } finally {
    await view.unmount();
  }
});

function activeFileFindMatch() {
  return [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
}

function AssistantFilesHarness({ text, streaming }: { text: string; streaming: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div className="relative pt-12">
      <ChatFindBar root={root} focusTick={0} onClose={() => undefined} />
      <div ref={root} data-chat-find-text>
        <ChatMarkdown text={text} cwd="/repo" assistantFileChips isStreaming={streaming} />
      </div>
    </div>
  );
}

it("finds rendered assistant file chips as the message streams", async () => {
  const text = "Open `app/a/page.tsx:4` and ![hidden alt](app/b/page.tsx).";
  const view = await render(<AssistantFilesHarness text={text} streaming />);
  try {
    const input = page.getByRole("searchbox", { name: "Find in conversation" });
    await input.fill("page.tsx · app/a");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 1");
    await expect.poll(activeFileFindMatch).toBe("page.tsx · app/a");
    await view.rerender(
      <AssistantFilesHarness text={text + " Again: `app/a/page.tsx:8`."} streaming />,
    );
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 2");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("status")).toHaveTextContent("2 of 2");
    await view.rerender(
      <AssistantFilesHarness text={text + " Again: `app/a/page.tsx:8`."} streaming={false} />,
    );
    await input.fill("page.tsx · app/b");
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 1");
    await expect.poll(activeFileFindMatch).toBe("page.tsx · app/b");
    await input.fill("hidden alt");
    await expect.element(page.getByRole("status")).toHaveTextContent("No matches");
  } finally {
    await view.unmount();
  }
});

it("opens assistant file chips on the owning environment by keyboard", async () => {
  const openInEditor = vi.fn().mockResolvedValue(undefined);
  const getMetadata = vi.fn().mockResolvedValue({ entries: [] });
  vi.mocked(environmentApi).mockResolvedValue({
    shell: { openInEditor },
    filesystem: { getMetadata },
    server: { getConfig: async () => ({ availableEditors: ["vscode"] }) },
  } as unknown as NativeApi);
  const view = await render(
    <ChatMarkdown
      text={"`src/main.ts:4:2` ![ignored alt](file:///workspace/repo/src/notes.md#L5)"}
      cwd="/workspace/repo"
      environmentId="remote-assistant"
      assistantFileChips
    />,
  );
  try {
    await expect
      .poll(() => getMetadata.mock.calls.flatMap(([input]) => input.paths))
      .toEqual(["/workspace/repo/src/main.ts", "/workspace/repo/src/notes.md"]);
    const chip = page.getByRole("link", { name: "notes.md" });
    (chip.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => openInEditor.mock.calls)
      .toEqual([["/workspace/repo/src/notes.md:5", "vscode"]]);
    expect(vi.mocked(environmentApi).mock.calls).toEqual([
      ["remote-assistant"],
      ["remote-assistant"],
    ]);
  } finally {
    await view.unmount();
    vi.mocked(environmentApi).mockReset();
  }
});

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

it("finds a plan title and opens the clipped plan when selecting a match below the fold", async () => {
  const planId = PlanId.make("mounted-plan");
  const planMarkdown = [
    "# Cedar migration",
    ...Array.from({ length: 40 }, (_, index) => `Step ${index + 1}`),
    "Verify the **cedar migration**.",
  ].join("\n\n");
  const search = vi.fn<ChatFindHistory["search"]>(async () => ({
    matches: [
      {
        sourceThreadId: ThreadId.make("thread"),
        sourceItemId: TurnItemId.make("mounted-plan-item"),
        planId,
        role: "plan",
        occurrenceCount: 2,
        snippet: "Cedar migration",
      },
    ],
    truncated: false,
  }));
  const context = vi.fn<ChatFindHistory["context"]>();
  function ProposedPlanHarness() {
    const root = useRef<HTMLDivElement>(null);
    return (
      <>
        <ChatFindBar
          root={root}
          focusTick={0}
          onClose={() => undefined}
          history={{ search, context }}
        />
        <div ref={root} data-chat-messages>
          <div data-plan-id={planId} data-timeline-row-kind="proposed-plan">
            <ProposedPlanCard
              planMarkdown={planMarkdown}
              cwd={undefined}
              workspaceRoot={undefined}
              environmentId={undefined}
              findActive
            />
          </div>
        </div>
      </>
    );
  }

  const view = await render(<ProposedPlanHarness />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("cedar migration");
    await expect.poll(() => search.mock.calls.length).toBe(1);
    const active = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(active).toBe("Cedar migration");
    await expect.element(page.getByRole("button", { name: "Expand plan" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.poll(active).toBe("cedar migration");
    await expect.element(page.getByRole("button", { name: "Collapse plan" })).toBeVisible();
    expect(context).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("renders the selected match within a historical plan", async () => {
  const sourceThreadId = ThreadId.make("thread");
  const sourceItemId = TurnItemId.make("old-plan-item");
  const planId = PlanId.make("old-plan");
  const search = vi.fn<ChatFindHistory["search"]>(async () => ({
    matches: [
      {
        sourceThreadId,
        sourceItemId,
        planId,
        role: "plan",
        occurrenceCount: 2,
        snippet: "Cedar migration",
      },
    ],
    truncated: false,
  }));
  const context = vi.fn<ChatFindHistory["context"]>(async () => ({
    items: [
      {
        position: 0,
        sourceThreadId,
        sourceItemId,
        visibility: "local",
        item: {
          id: sourceItemId,
          threadId: sourceThreadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
          type: "proposed_plan",
          planId,
          markdown: "# Cedar migration\n\n## Summary\n\nVerify the **cedar migration**.",
          streaming: false,
        },
      },
    ],
  }));
  const view = await render(<Harness onClose={() => undefined} history={{ search, context }} />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("cedar migration");
    const earlier = page.getByRole("region", { name: "Earlier conversation results" });
    await expect.element(earlier.getByRole("heading", { name: "Cedar migration" })).toBeVisible();
    const active = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(active).toBe("Cedar migration");
    await userEvent.keyboard("{Enter}");
    await expect.poll(active).toBe("cedar migration");
    expect(context).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it("highlights a file chip in historical assistant context", async () => {
  const sourceThreadId = ThreadId.make("thread");
  const sourceItemId = TurnItemId.make("old-assistant-item");
  const messageId = MessageId.make("old-assistant-message");
  const search = vi.fn<ChatFindHistory["search"]>(async () => ({
    matches: [
      {
        sourceThreadId,
        sourceItemId,
        messageId,
        role: "assistant",
        occurrenceCount: 1,
        snippet: "Open page.tsx · app/a and page.tsx · app/b.",
      },
    ],
    truncated: false,
  }));
  const context = vi.fn<ChatFindHistory["context"]>(async () => ({
    items: [
      {
        position: 0,
        sourceThreadId,
        sourceItemId,
        visibility: "local",
        item: {
          id: sourceItemId,
          threadId: sourceThreadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-11-27T00:00:00.000Z"),
          type: "assistant_message",
          messageId,
          text: "Open `app/a/page.tsx` and ![source](app/b/page.tsx).",
          streaming: false,
        },
      },
    ],
  }));
  function HistoryHarness() {
    const root = useRef<HTMLDivElement>(null);
    return (
      <>
        <ChatFindBar
          root={root}
          focusTick={0}
          onClose={() => undefined}
          history={{ search, context }}
          cwd="/repo"
        />
        <div ref={root} />
      </>
    );
  }
  const view = await render(<HistoryHarness />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("page.tsx · app/b");
    const earlier = page.getByRole("region", { name: "Earlier conversation messages" });
    await expect.element(earlier.getByRole("link", { name: "page.tsx · app/b" })).toBeVisible();
    await expect.poll(activeFileFindMatch).toBe("page.tsx · app/b");
    expect(context).toHaveBeenCalledTimes(1);
  } finally {
    await view.unmount();
  }
});

it("reveals the provisional match before an exact full-transcript count arrives", async () => {
  const match = {
    sourceThreadId: ThreadId.make("thread"),
    sourceItemId: TurnItemId.make("mounted-item"),
    messageId: MessageId.make("mounted-message"),
    role: "assistant" as const,
    occurrenceCount: 2,
    snippet: "Solar logger and solar logger!",
  };
  type SearchResult = Awaited<ReturnType<ChatFindHistory["search"]>>;
  let finish!: (result: SearchResult) => void;
  const search = vi.fn<ChatFindHistory["search"]>((_, _signal, progress) => {
    progress?.({ matches: [match], truncated: true });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const context = vi.fn<ChatFindHistory["context"]>();
  const view = await render(<Harness onClose={() => undefined} history={{ search, context }} />);
  try {
    await page.getByRole("searchbox", { name: "Find in conversation" }).fill("solar logger");
    await expect.element(page.getByRole("status")).toHaveTextContent("Counting matches…");
    await expect.element(page.getByRole("button", { name: "Next match" })).toBeDisabled();
    const active = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();
    await expect.poll(active).toBe("Solar logger");
    finish({
      matches: [
        match,
        {
          ...match,
          sourceItemId: TurnItemId.make("older-item"),
          messageId: MessageId.make("older-message"),
          occurrenceCount: 50,
        },
      ],
      truncated: false,
    });
    await expect.element(page.getByRole("status")).toHaveTextContent("1 of 52");
    await userEvent.keyboard("{Enter}");
    await expect.poll(active).toBe("solar logger");
    await expect.element(page.getByRole("status")).toHaveTextContent("2 of 52");
  } finally {
    await view.unmount();
  }
});
