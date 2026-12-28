import "../../index.css";
import { EnvironmentId, MessageId, ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { deriveTimelineEntries } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { TooltipProvider } from "../ui/tooltip";
import { MessagesTimeline, type TimelineTurnNavigation } from "./MessagesTimeline";
import { TimelineMinimap, type TimelineMinimapHandle } from "./TimelineMinimap";

function buildMessages(countTurns: number): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let i = 0; i < countTurns; i += 1) {
    const userSec = String(i * 2).padStart(2, "0");
    const assistantSec = String(i * 2 + 1).padStart(2, "0");
    const min = String(Math.floor((i * 2) / 60)).padStart(2, "0");
    const secU = String((i * 2) % 60).padStart(2, "0");
    const secA = String((i * 2 + 1) % 60).padStart(2, "0");
    messages.push({
      id: MessageId.make(`user-${i}`),
      role: "user",
      text: `Prompt ${i + 1}`,
      createdAt: `2026-03-17T19:${min}:${secU}.000Z`,
      streaming: false,
    });
    messages.push({
      id: MessageId.make(`assistant-${i}`),
      role: "assistant",
      text: `Answer ${i + 1} (${userSec}-${assistantSec}) `.repeat(10),
      createdAt: `2026-03-17T19:${min}:${secA}.000Z`,
      completedAt: `2026-03-17T19:${min}:${secA}.000Z`,
      streaming: false,
    });
  }
  return messages;
}

function TimelineWithMinimapHarness({
  turns,
  onManualNavigation,
  turnNavigationRef,
}: {
  turns: number;
  onManualNavigation?: () => void;
  turnNavigationRef?: React.Ref<TimelineTurnNavigation>;
}) {
  const [client] = useState(() => new QueryClient());
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const messages = buildMessages(turns);
  const timelineEntries = deriveTimelineEntries(messages, [], []);

  return (
    <QueryClientProvider client={client}>
      <div
        className="relative flex h-[420px] w-[960px] flex-col overflow-hidden"
        style={{ "--chat-column-width": "520px" } as CSSProperties}
      >
        <div
          ref={setScrollContainer}
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-4"
          data-chat-messages="true"
        >
          <MessagesTimeline
            hasMessages
            isWorking={false}
            activeTurnInProgress={false}
            activeTurnStartedAt={null}
            scrollContainer={scrollContainer}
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
            environmentId={EnvironmentId.make("minimap-env")}
            threadId={ThreadId.make("minimap-thread")}
            onManualNavigation={onManualNavigation}
            turnNavigationRef={turnNavigationRef}
          />
        </div>
      </div>
    </QueryClientProvider>
  );
}

describe("TimelineMinimap", () => {
  it("keeps the selected minimap turn on assistive activation and keyboard navigation", async () => {
    const onSelect = vi.fn();
    const items = Array.from({ length: 4 }, (_, index) => ({
      id: `turn-${index}`,
      rowIndex: index,
      userText: `Prompt ${index + 1}`,
      assistantText: `Reply ${index + 1}`,
    }));
    const ref = createRef<TimelineMinimapHandle>();
    const view = await render(
      <TooltipProvider>
        <div style={{ position: "relative", height: "240px", width: "240px" }}>
          <TimelineMinimap
            ref={ref}
            hasPersistentGutter
            hitStrip={{ left: 0, width: 24 }}
            items={items}
            stripMap={new Map()}
            scrollNode={document.body}
            onSelect={onSelect}
          />
        </div>
      </TooltipProvider>,
    );
    try {
      const button = document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Jump to message"]',
      )!;
      ref.current?.setCurrentIndex(2);
      await expect
        .poll(
          () =>
            document.querySelector<HTMLButtonElement>('button[aria-label="Next turn"]')?.disabled,
        )
        .toBe(false);
      button.focus();
      button.click();
      expect(onSelect).toHaveBeenLastCalledWith(items[2]);
      expect(document.activeElement).toBe(button);

      // Escape dismisses preview while keeping focus on the rail button.
      for (const key of ["{Enter}", " "]) {
        onSelect.mockClear();
        await userEvent.keyboard("{Escape}");
        await userEvent.keyboard(key);
        expect(onSelect).toHaveBeenLastCalledWith(items[2]);
      }

      // Arrow keys move the preview target.
      onSelect.mockClear();
      await userEvent.keyboard("{ArrowUp}{Enter}");
      expect(onSelect).toHaveBeenLastCalledWith(items[1]);
      await userEvent.keyboard("{Home}{Enter}");
      expect(onSelect).toHaveBeenLastCalledWith(items[0]);
      await userEvent.keyboard("{End}{Enter}");
      expect(onSelect).toHaveBeenLastCalledWith(items[3]);
    } finally {
      await view.unmount();
    }
  });

  it("restores interactivity after mouse release in a pop-out window", async () => {
    const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
    if (!popoutWindow) return;
    const items = Array.from({ length: 4 }, (_, index) => ({
      id: `turn-${index}`,
      rowIndex: index,
      userText: `Prompt ${index + 1}`,
      assistantText: `Reply ${index + 1}`,
    }));
    const view = await render(
      createPortal(
        <TooltipProvider>
          <div style={{ position: "relative", height: "240px", width: "200px" }}>
            <TimelineMinimap
              ref={createRef()}
              hasPersistentGutter
              hitStrip={{ left: 0, width: 24 }}
              items={items}
              stripMap={new Map()}
              scrollNode={popoutWindow.document.body}
              onSelect={vi.fn()}
            />
          </div>
        </TooltipProvider>,
        popoutWindow.document.body,
      ),
    );
    try {
      const rail = popoutWindow.document.querySelector<HTMLDivElement>(
        '[data-testid="timeline-minimap"] > div > div',
      );
      expect(rail).not.toBeNull();
      const PopoutMouseEvent = (popoutWindow as unknown as typeof window).MouseEvent;

      await expect.poll(() => rail!.className).toContain("pointer-events-auto");

      rail!.dispatchEvent(new PopoutMouseEvent("mousemove", { bubbles: true, buttons: 1 }));
      await expect.poll(() => rail!.className).toContain("pointer-events-none");

      popoutWindow.dispatchEvent(new PopoutMouseEvent("mouseup", { bubbles: true, buttons: 0 }));
      await expect.poll(() => rail!.className).toContain("pointer-events-auto");
    } finally {
      await view.unmount();
      popoutWindow.close();
    }
  });

  it("jumps to selected turns and tracks in-view strips in a virtualized MessagesTimeline", async () => {
    const onManualNavigation = vi.fn();
    const turnNavRef = createRef<TimelineTurnNavigation>();
    // 45 turns = 90 rows (>= MIN_VIRTUAL_TIMELINE_SIZE = 72)
    const view = await render(
      <TimelineWithMinimapHarness
        turns={45}
        onManualNavigation={onManualNavigation}
        turnNavigationRef={turnNavRef}
      />,
    );
    try {
      await expect.element(page.getByTestId("timeline-minimap")).toBeInTheDocument();
      const scroller = view.container.querySelector<HTMLElement>("[data-chat-messages='true']")!;

      // Wait for initial virtualizer & minimap layout.
      await expect
        .poll(
          () => view.container.querySelectorAll("[data-minimap-strip][data-in-view='true']").length,
        )
        .toBeGreaterThan(0);

      // Scroll to the bottom, then step via the Previous turn button / imperative handle.
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll"));

      await expect
        .poll(() => view.container.querySelector("[data-message-id='user-44']"))
        .not.toBeNull();

      const jumpButton = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Jump to message"]',
      )!;
      jumpButton.focus();
      await userEvent.keyboard("{Home}{Enter}");

      expect(onManualNavigation).toHaveBeenCalled();
      await expect
        .poll(() => view.container.querySelector("[data-message-id='user-0']"))
        .not.toBeNull();
      await expect
        .poll(() => {
          const el = view.container.querySelector("[data-message-id='user-0']");
          if (!el) return Number.POSITIVE_INFINITY;
          return Math.abs(
            el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24,
          );
        })
        .toBeLessThanOrEqual(8);

      expect(turnNavRef.current?.step("next")).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("hides the minimap when fewer than two user turns exist", async () => {
    const view = await render(<TimelineWithMinimapHarness turns={1} />);
    try {
      await expect.element(page.getByText("Prompt 1")).toBeVisible();
      expect(view.container.querySelector('[data-testid="timeline-minimap"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
