import "../../index.css";
import { EnvironmentId } from "@tabs/contracts";
import type { HtmlPreviewWidth } from "@tabs/contracts/settings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { deriveTimelineEntries } from "../../session-logic";
import { MessagesTimeline } from "./MessagesTimeline";

const api = vi.hoisted(() => ({ createUrl: vi.fn(), environment: vi.fn() }));
vi.mock("../../connection/environmentApiRegistry", async (original) => ({
  ...(await original<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi: async (id: string) => {
    api.environment(id);
    return { assets: { createUrl: api.createUrl } };
  },
}));

const environmentId = EnvironmentId.makeUnsafe("remote-environment");
const reference = { attachmentId: "chart-html", title: "Sales / Costs", height: 420 };
const inlineUrl = `data:text/html,${encodeURIComponent(`<!doctype html><script>
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 260 } }, "*");
</script><p>Chart</p>`)}`;
const expandedUrl = "data:text/html,Expanded%20chart";

it("widens the artifact independently and refreshes an expired grant when expanded", async () => {
  api.createUrl
    .mockResolvedValueOnce({ relativeUrl: inlineUrl, expiresAt: Date.now() + 3600_000 })
    .mockResolvedValueOnce({ relativeUrl: expandedUrl, expiresAt: Date.now() + 3600_000 });
  const client = new QueryClient();
  const createdAt = "2026-11-27T10:00:00.000Z";
  const timelineEntries = deriveTimelineEntries(
    [],
    [],
    [
      ...Array.from({ length: 7 }, (_, index) => ({
        id: `tool-${index}`,
        tone: "tool" as const,
        label: "Read file",
        createdAt,
      })),
      { id: "render", tone: "tool", label: "Rendered HTML", createdAt, htmlRender: reference },
    ],
  );
  const timeline = (htmlPreviewWidth: HtmlPreviewWidth) => (
    <QueryClientProvider client={client}>
      <div
        style={
          { width: "960px", maxWidth: "100%", "--chat-column-width": "320px" } as CSSProperties
        }
      >
        <MessagesTimeline
          environmentId={environmentId}
          htmlPreviewWidth={htmlPreviewWidth}
          hasMessages
          isWorking={false}
          activeTurnInProgress={false}
          activeTurnStartedAt={null}
          scrollContainer={null}
          timelineEntries={timelineEntries}
          completionDividerBeforeEntryId={null}
          completionSummary={null}
          turnDiffSummaryByAssistantMessageId={new Map()}
          nowIso={createdAt}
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
        />
      </div>
    </QueryClientProvider>
  );
  const view = await render(timeline("chat"));
  try {
    const inlineFrame = () => view.container.querySelector<HTMLIFrameElement>("iframe");
    await expect.poll(() => inlineFrame()?.style.height).toBe("260px");
    const workLog = view.container.querySelector("[data-work-log]")!;
    await expect.element(page.getByRole("button", { name: "Show 1 earlier step" })).toBeVisible();
    expect(workLog.contains(inlineFrame() ?? null)).toBe(false);
    expect(inlineFrame()?.clientWidth).toBeLessThanOrEqual(320);
    await view.rerender(timeline("full"));
    await expect.poll(() => inlineFrame()?.clientWidth ?? 0).toBeGreaterThan(320);
    expect(workLog.clientWidth).toBeLessThanOrEqual(320);
    expect(api.environment).toHaveBeenCalledWith(environmentId);
    expect(api.createUrl).toHaveBeenCalledWith({
      resource: {
        _tag: "attachment",
        attachmentId: reference.attachmentId,
        fileName: "Sales Costs.html",
        mimeType: "text/html",
        disposition: "inline",
      },
    });
    expect(inlineFrame()?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(inlineFrame()?.src).toContain("#t3-theme=");
    const initialSrc = inlineFrame()?.src;
    client.setQueryData(["html-render", environmentId, reference.attachmentId, reference.title], {
      relativeUrl: inlineUrl,
      expiresAt: Date.now() - 1000,
    });

    const expand = page.getByRole("button", { name: "Expand Sales / Costs" });
    (expand.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("dialog", { name: reference.title });
    await expect.element(dialog).toBeVisible();
    await expect
      .poll(() => dialog.element().querySelector("iframe")?.src.split("#")[0])
      .toBe(expandedUrl);
    expect(inlineFrame()?.src).toBe(initialSrc);
    expect(api.createUrl).toHaveBeenCalledTimes(2);

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(expand).toHaveFocus();
  } finally {
    await view.unmount();
    client.clear();
  }
});
