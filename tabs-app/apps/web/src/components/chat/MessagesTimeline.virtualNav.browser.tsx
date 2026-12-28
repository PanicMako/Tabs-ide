import "../../index.css";
import { EnvironmentId, MessageId, PlanId, ThreadId, TurnItemId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as DateTime from "effect/DateTime";
import { useRef, useState, type CSSProperties } from "react";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { deriveTimelineEntries } from "../../session-logic";
import type { ChatMessage, ProposedPlan } from "../../types";
import { ChatFindBar, type ChatFindHistory } from "../ChatFindBar";
import type { AssistantCitationRequest } from "./AssistantCitationSource";
import { MessagesTimeline } from "./MessagesTimeline";

function buildVirtualConversation(turns: number): {
  messages: ChatMessage[];
  plans: ProposedPlan[];
} {
  const messages: ChatMessage[] = [];
  const plans: ProposedPlan[] = [];
  for (let i = 0; i < turns; i += 1) {
    const minU = String(Math.floor((i * 2) / 60)).padStart(2, "0");
    const secU = String((i * 2) % 60).padStart(2, "0");
    const minA = String(Math.floor((i * 2 + 1) / 60)).padStart(2, "0");
    const secA = String((i * 2 + 1) % 60).padStart(2, "0");
    messages.push({
      id: MessageId.make(`v-user-${i}`),
      role: "user",
      text: i === 2 ? "Find early alpha prompt" : `Prompt turn ${i}`,
      createdAt: `2026-03-17T19:${minU}:${secU}.000Z`,
      streaming: false,
    });
    messages.push({
      id: MessageId.make(`v-assistant-${i}`),
      role: "assistant",
      text:
        i === 3
          ? "First solar logger match here. Second solar logger target inside early turn."
          : i === 42
            ? "Closing remark with solar logger near the end."
            : `Filler response paragraph ${i}. `.repeat(6),
      createdAt: `2026-03-17T19:${minA}:${secA}.000Z`,
      completedAt: `2026-03-17T19:${minA}:${secA}.000Z`,
      streaming: false,
    });
  }
  plans.push({
    id: PlanId.make("v-plan-4"),
    turnId: null,
    createdAt: "2026-03-17T19:00:09.000Z",
    updatedAt: "2026-03-17T19:00:09.000Z",
    implementedAt: null,
    implementationThreadId: null,
    planMarkdown: [
      "# Early migration plan",
      ...Array.from({ length: 80 }, (_, idx) => `Step ${idx + 1} details`),
      "Verify the **deep plan target** at the bottom.",
    ].join("\n\n"),
  });
  return { messages, plans };
}

function VirtualNavHarness({
  turns = 45,
  findOpen = false,
  history,
  citationRequest = null,
  startAtBottom = true,
  onManualNavigation,
}: {
  turns?: number;
  findOpen?: boolean;
  history?: ChatFindHistory;
  citationRequest?: AssistantCitationRequest | null;
  startAtBottom?: boolean;
  onManualNavigation?: () => void;
}) {
  const [client] = useState(() => new QueryClient());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [{ messages, plans }] = useState(() => buildVirtualConversation(turns));
  const timelineEntries = deriveTimelineEntries(messages, plans, []);
  const initializedBottomRef = useRef(false);

  return (
    <QueryClientProvider client={client}>
      <div
        className="relative flex h-[420px] w-[960px] flex-col overflow-hidden"
        style={{ "--chat-column-width": "520px" } as CSSProperties}
      >
        {findOpen ? (
          <ChatFindBar root={scrollRef} focusTick={0} onClose={() => undefined} history={history} />
        ) : null}
        <div
          ref={(el) => {
            scrollRef.current = el;
            setScrollElement(el);
            if (el && startAtBottom && !initializedBottomRef.current) {
              initializedBottomRef.current = true;
              requestAnimationFrame(() => {
                el.scrollTop = el.scrollHeight;
              });
            }
          }}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-4"
          data-chat-messages="true"
        >
          <MessagesTimeline
            hasMessages
            isWorking={false}
            activeTurnInProgress={false}
            activeTurnStartedAt={null}
            scrollContainer={scrollElement}
            findActive={findOpen}
            timelineEntries={timelineEntries}
            completionDividerBeforeEntryId={null}
            completionSummary={null}
            turnDiffSummaryByAssistantMessageId={new Map()}
            expandedWorkGroups={{}}
            onToggleWorkGroup={() => {}}
            onOpenTurnDiff={() => {}}
            revertTurnCountByUserMessageId={new Map()}
            onRevertUserMessage={() => {}}
            isRevertingCheckpoint={false}
            onImageExpand={() => {}}
            markdownCwd={undefined}
            resolvedTheme="light"
            timestampFormat="locale"
            workspaceRoot={undefined}
            latestTaskDescription={null}
            environmentId={EnvironmentId.make("virtual-env")}
            threadId={ThreadId.make("virtual-thread")}
            citationRequest={citationRequest}
            onManualNavigation={onManualNavigation}
          />
        </div>
      </div>
    </QueryClientProvider>
  );
}

const currentHighlight = () => [...(CSS.highlights.get("chat-find-current") ?? [])][0]?.toString();

describe("Virtualized MessagesTimeline Find and Citation Navigation", () => {
  it("finds and reveals offscreen matches and folded plans without disabling virtualization", async () => {
    const view = await render(<VirtualNavHarness findOpen />);
    try {
      await expect.element(page.getByRole("list")).toBeInTheDocument();
      // Wait until scrolled to bottom so early turn 3 is offscreen/unmounted.
      await expect
        .poll(() => view.container.querySelector("[data-message-id='v-assistant-42']"))
        .not.toBeNull();
      expect(view.container.querySelector("[data-message-id='v-assistant-3']")).toBeNull();

      const input = page.getByRole("searchbox", { name: "Find in conversation" });
      await input.fill("solar logger");

      // Should count all 3 matches across offscreen and visible rows (2 in v-assistant-3, 1 in v-assistant-42).
      await expect.element(page.getByRole("status")).toHaveTextContent("1 of 3");
      // Virtualizer list stays active!
      expect(view.container.querySelector("[role='list']")).not.toBeNull();

      // First match is offscreen v-assistant-3: virtualizer mounts and scrolls to it.
      await expect
        .poll(() => view.container.querySelector("[data-message-id='v-assistant-3']"))
        .not.toBeNull();
      await expect.poll(currentHighlight).toBe("solar logger");

      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("status")).toHaveTextContent("2 of 3");

      // Step to match 3 at the bottom.
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("status")).toHaveTextContent("3 of 3");
      await expect
        .poll(() => view.container.querySelector("[data-message-id='v-assistant-42']"))
        .not.toBeNull();

      // Search inside an offscreen collapsed ProposedPlanCard and auto-expand it.
      await input.fill("deep plan target");
      await expect.element(page.getByRole("status")).toHaveTextContent("1 of 1");
      await expect.poll(currentHighlight).toBe("deep plan target");
      await expect.element(page.getByRole("button", { name: "Collapse plan" })).toBeVisible();
    } finally {
      await view.unmount();
    }
  });

  it("jumps to loaded virtualized rows without calling history.context while preserving unloaded server history", async () => {
    const sourceThreadId = ThreadId.make("virtual-thread");
    const unloadedMessageId = MessageId.make("unloaded-old-msg");
    const unloadedItemId = TurnItemId.make("unloaded-old-item");
    const search = vi.fn<ChatFindHistory["search"]>(async () => ({
      matches: [
        {
          sourceThreadId,
          sourceItemId: TurnItemId.make("loaded-item-3"),
          messageId: MessageId.make("v-assistant-3"),
          role: "assistant",
          occurrenceCount: 2,
          snippet: "First solar logger match here. Second solar logger target inside early turn.",
        },
        {
          sourceThreadId,
          sourceItemId: unloadedItemId,
          messageId: unloadedMessageId,
          role: "assistant",
          occurrenceCount: 1,
          snippet: "Unloaded earlier solar logger result",
        },
      ],
      truncated: false,
    }));
    const context = vi.fn<ChatFindHistory["context"]>(async () => ({
      items: [
        {
          position: 0,
          sourceThreadId,
          sourceItemId: unloadedItemId,
          visibility: "local",
          item: {
            id: unloadedItemId,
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
            updatedAt: DateTime.makeUnsafe("2026-03-17T19:00:00.000Z"),
            type: "assistant_message",
            messageId: unloadedMessageId,
            text: "Unloaded earlier **solar logger** result",
            streaming: false,
          },
        },
      ],
    }));

    const view = await render(<VirtualNavHarness findOpen history={{ search, context }} />);
    try {
      await expect
        .poll(() => view.container.querySelector("[data-message-id='v-assistant-42']"))
        .not.toBeNull();
      expect(view.container.querySelector("[data-message-id='v-assistant-3']")).toBeNull();

      await page.getByRole("searchbox", { name: "Find in conversation" }).fill("solar logger");
      await expect.element(page.getByRole("status")).toHaveTextContent("1 of 3");

      // Match 1 & 2 live in loaded virtualized row v-assistant-3 -> must NOT call history.context!
      await expect
        .poll(() => view.container.querySelector("[data-message-id='v-assistant-3']"))
        .not.toBeNull();
      expect(context).not.toHaveBeenCalled();
      expect(
        view.container.querySelector("[aria-label='Earlier conversation messages']"),
      ).toBeNull();

      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("status")).toHaveTextContent("2 of 3");
      expect(context).not.toHaveBeenCalled();

      // Match 3 is in unloaded server history -> fetches history.context and opens EarlierMessages.
      await userEvent.keyboard("{Enter}");
      await expect.element(page.getByRole("status")).toHaveTextContent("3 of 3");
      await expect
        .element(page.getByRole("region", { name: "Earlier conversation messages" }))
        .toHaveTextContent("Unloaded earlier solar logger result");
      expect(context).toHaveBeenCalledTimes(1);

      // Stepping back to a loaded virtualized row closes EarlierMessages.
      await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
      await expect.element(page.getByRole("status")).toHaveTextContent("2 of 3");
      await expect
        .element(page.getByRole("region", { name: "Earlier conversation messages" }))
        .not.toBeInTheDocument();
    } finally {
      await view.unmount();
    }
  });

  it("scrolls to and highlights an offscreen cited assistant message while keeping virtualization active", async () => {
    const onManualNavigation = vi.fn();
    const citationRequest: AssistantCitationRequest = {
      key: "cite-virtual-1",
      citation: {
        version: 1,
        environmentId: EnvironmentId.make("virtual-env"),
        threadId: ThreadId.make("virtual-thread"),
        messageId: MessageId.make("v-assistant-3"),
        text: "Second solar logger target",
        start: 30,
        end: 56,
        prefix: "match here. ",
        suffix: " inside early turn.",
      },
    };
    const view = await render(
      <VirtualNavHarness
        citationRequest={citationRequest}
        onManualNavigation={onManualNavigation}
      />,
    );
    try {
      await expect.element(page.getByRole("list")).toBeInTheDocument();
      expect(onManualNavigation).toHaveBeenCalled();
      await expect
        .poll(() => view.container.querySelector("[data-citation-highlighted='true']"))
        .not.toBeNull();
      const citedEl = view.container.querySelector("[data-citation-highlighted='true']");
      expect(citedEl?.textContent).toContain("Second solar logger target");
      const highlighted = [...(CSS.highlights.get("tabs-assistant-citation") ?? [])].map((range) =>
        range.toString(),
      );
      expect(highlighted).toContain("Second solar logger target");
      // Virtualizer remains active during citation navigation.
      expect(view.container.querySelector("[role='list']")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
