import "../../index.css";
import { EnvironmentId } from "@tabs/contracts";
import type { HtmlPreviewWidth } from "@tabs/contracts/settings";
import { injectHtmlRenderBootstrap } from "@tabs/shared/htmlRender";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { deriveTimelineEntries } from "../../session-logic";
import { HtmlRenderPreview } from "./HtmlRenderPreview";
import { MessagesTimeline } from "./MessagesTimeline";

const api = vi.hoisted(() => ({ createUrl: vi.fn(), environment: vi.fn(), openLink: vi.fn() }));
vi.mock("../../browserLinkTarget", async (original) => ({
  ...(await original<typeof import("../../browserLinkTarget")>()),
  openLinkFromEvent: api.openLink,
}));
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
    const orderedSteps = workLog.querySelector("ol")!;
    const rail = orderedSteps.querySelector(":scope > span")!.getBoundingClientRect();
    const tile = orderedSteps.querySelector("li > span")!.getBoundingClientRect();
    expect(Math.abs(rail.left + rail.width / 2 - (tile.left + tile.width / 2))).toBeLessThan(1);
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

    const expandedFrame = dialog.element().querySelector("iframe")!;
    const expandedLayoutWidth = expandedFrame.clientWidth;
    await dialog.getByRole("button", { name: "Zoom in" }).click();
    await expect
      .element(dialog.getByRole("button", { name: "Reset zoom, currently 125%" }))
      .toBeVisible();
    expect(Number(expandedFrame.style.zoom)).toBe(1.25);
    expect(expandedFrame.clientWidth).toBeLessThan(expandedLayoutWidth);
    expect(expandedFrame.getBoundingClientRect().width).toBeCloseTo(
      expandedFrame.parentElement!.getBoundingClientRect().width,
      0,
    );
    expect(dialog.element().querySelector("iframe")).toBe(expandedFrame);
    expect(api.createUrl).toHaveBeenCalledTimes(2);
    await dialog.getByRole("button", { name: "Reset zoom, currently 125%" }).click();
    expect(Number(expandedFrame.style.zoom)).toBe(1);

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(expand).toHaveFocus();
  } finally {
    await view.unmount();
    client.clear();
  }
});

it("routes activated artifact links through the conversation's normal link handler", async () => {
  const url = "https://example.com/reader-link";
  const html = injectHtmlRenderBootstrap(`
    <a href="${url}" style="position:fixed;inset:0;display:grid;place-items:center">Reader link</a>
    <script>
      parent.postMessage({jsonrpc:"2.0",method:"ui/open-link",id:"on-load",params:{url:"https://example.com/automatic"}},"*");
    </script>`);
  api.createUrl.mockResolvedValueOnce({
    relativeUrl: `data:text/html,${encodeURIComponent(html)}`,
    expiresAt: Date.now() + 3600_000,
  });
  const client = new QueryClient();
  const view = await render(
    <QueryClientProvider client={client}>
      <HtmlRenderPreview environmentId={environmentId} reference={reference} />
    </QueryClientProvider>,
  );
  try {
    const locator = page.getByTitle(reference.title);
    await expect.element(locator).toBeVisible();
    expect(api.openLink).not.toHaveBeenCalled();
    await locator.click();
    await expect.poll(() => api.openLink.mock.calls.length).toBe(1);
    expect(api.openLink).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({ target: locator.element() }),
    );
    const isMac = navigator.platform.toLowerCase().includes("mac");
    await locator.click({ modifiers: [isMac ? "Meta" : "Control"] });
    await expect.poll(() => api.openLink.mock.calls.length).toBe(2);
    expect(api.openLink).toHaveBeenLastCalledWith(
      url,
      expect.objectContaining({ [isMac ? "metaKey" : "ctrlKey"]: true }),
    );
  } finally {
    await view.unmount();
    client.clear();
  }
});
