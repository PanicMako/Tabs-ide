import "../../index.css";
import "../settings/wallpaper-labs.css";
import { useState } from "react";
import { EnvironmentId, THREAD_TITLE_LOOKUP_LIMIT, ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { AssistantMessageBorder } from "./AssistantMessageBorder";
import { UserMessageLayout, UserPromptText } from "./UserMessageLayout";

import { composerThreadReference } from "../../lib/composerThreadReference";
import { findTextRanges } from "../../lib/chatFind";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../state/atomRegistry";
import { readModelStateAtom } from "../../state/readModel";
import type { Thread } from "../../types";

const { getThreadTitles, environmentApi } = vi.hoisted(() => {
  const getThreadTitles = vi.fn();
  return {
    getThreadTitles,
    environmentApi: vi.fn(async () => ({ orchestration: { getThreadTitles } })),
  };
});
vi.mock("../../connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connection/environmentApiRegistry")>()),
  environmentApi,
  environmentConfig: (environmentId: string) => (environmentId === "local" ? {} : null),
}));

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const mention = (environmentId: EnvironmentId, threadId: string, title: string) =>
  composerThreadReference(environmentId, ThreadId.make(threadId), title);

async function renderLinkedPrompt(text: string) {
  const root = createRootRoute({ component: Outlet });
  const prompt = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <UserPromptText text={text} environmentId={local} />,
  });
  const target = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: function OpenedConversation() {
      const { environmentId, threadId } = target.useParams();
      return (
        <div>
          Opened {environmentId}/{threadId}
        </div>
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([prompt, target]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <AppAtomRegistryProvider>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppAtomRegistryProvider>,
  );
}

it("renders current conversation titles and opens the scoped thread with Enter", async () => {
  const previous = appAtomRegistry.get(readModelStateAtom);
  appAtomRegistry.set(readModelStateAtom, {
    ...previous,
    threads: [
      { id: ThreadId.make("same"), environmentId: remote, title: "Other environment" },
      { id: ThreadId.make("same"), environmentId: local, title: "Live shell title" },
    ] as Thread[],
  });
  environmentApi.mockClear();
  getThreadTitles.mockReset().mockResolvedValue({ archived: "Current archived title" });
  const view = await renderLinkedPrompt(
    [
      mention(local, "same", "Saved shell title"),
      `Review ${mention(local, "archived", "Saved archived title")} next.`,
      mention(local, "missing", "Saved missing title"),
      "[Saved malformed title](</local/%20#conversation>)",
      mention(remote, "same", "Saved remote title"),
      mention(local, "archived", "Duplicate archived link"),
    ].join("\n\n"),
  );
  try {
    await expect.element(page.getByRole("link", { name: "Live shell title" })).toBeVisible();
    const archived = page.getByRole("link", { name: "Current archived title" }).first();
    await expect.element(archived).toHaveAttribute("href", "/local/archived");
    await expect.element(page.getByRole("link", { name: "Saved missing title" })).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Saved remote title" })).toBeVisible();
    expect(environmentApi).toHaveBeenCalledExactlyOnceWith(local);
    expect(getThreadTitles).toHaveBeenCalledExactlyOnceWith({ threadIds: ["archived", "missing"] });
    const prompt = archived.element().closest("[data-chat-find-text]")!;
    expect(findTextRanges(prompt, "Saved archived")[0]?.toString()).toBe("Current archived title");
    expect(findTextRanges(prompt, "Review Saved archived title next")[0]?.toString()).toBe(
      "Review Current archived title next",
    );
    ((await archived.element()) as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Opened local/archived")).toBeVisible();
  } finally {
    await view.unmount();
    appAtomRegistry.set(readModelStateAtom, previous);
  }
});

it("bounds conversation title lookups and keeps saved labels on a lookup failure", async () => {
  environmentApi.mockClear();
  getThreadTitles.mockReset().mockRejectedValue(new Error("Unsupported method"));
  const view = await renderLinkedPrompt(
    Array.from({ length: THREAD_TITLE_LOOKUP_LIMIT + 1 }, (_, index) =>
      mention(local, `target-${index}`, `Saved label ${index}`),
    ).join("\n\n"),
  );
  try {
    await expect.poll(() => getThreadTitles.mock.calls.length).toBe(1);
    expect(getThreadTitles.mock.calls[0]?.[0].threadIds).toHaveLength(THREAD_TITLE_LOOKUP_LIMIT);
    await expect
      .element(page.getByRole("link", { name: "Saved label 32", exact: true }))
      .toHaveAttribute("href", "/local/target-32");
  } finally {
    await view.unmount();
  }
});

const source =
  "\r\n\r\nHi!\n\n\nPlease improve the readability of a long prompt while preserving the quiet line at the right. All lines should read naturally from left to right.\n\n    const keepIndentation = true;\n        keepThisLineIndented();\n\n";
function Message({ text }: { text: string }) {
  return (
    <UserMessageLayout
      actions={
        <>
          <button type="button">Copy message</button>
          <time>03:59:47 AM</time>
        </>
      }
    >
      <UserPromptText text={text} />
    </UserMessageLayout>
  );
}

it("keeps short text close to its right rail without borrowing the timestamp width", async () => {
  const view = await render(<Message text="Hi" />);
  try {
    const frame = view.container.querySelector<HTMLElement>(".user-message-frame")!;
    const meta = view.container.querySelector<HTMLElement>(".user-message-actions")!;
    expect(frame.getBoundingClientRect().width).toBeLessThan(meta.getBoundingClientRect().width);
    expect(frame.getBoundingClientRect().width).toBeLessThan(80);
    expect(
      Math.abs(meta.getBoundingClientRect().right - frame.getBoundingClientRect().right),
    ).toBeLessThan(1);
    const rail = view.container.querySelector<HTMLElement>(".user-message-content")!;
    expect(getComputedStyle(rail).borderRightWidth).toBe("2px");
  } finally {
    await view.unmount();
  }
});

it("uses compact paragraphs, preserves intentional indentation, and wraps long prompts on desktop and phone", async () => {
  const view = await render(
    <div style={{ padding: 16 }}>
      <Message text={source} />
      <Message text={"workspace/" + "long-path-segment".repeat(60)} />
    </div>,
  );
  try {
    const paragraphs = view.container
      .querySelectorAll(".user-prompt-prose")[0]!
      .querySelectorAll("p");
    expect(paragraphs.length).toBe(3);
    expect(paragraphs[0]!.textContent).toBe("Hi!");
    expect(paragraphs[2]!.textContent).toBe(
      "    const keepIndentation = true;\n        keepThisLineIndented();",
    );
    expect(getComputedStyle(paragraphs[1]!).marginTop).toBe("12px");
    expect(getComputedStyle(paragraphs[1]!).textAlign).toBe("start");
    for (const width of [1280, 390]) {
      await page.viewport(width, 1000);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      const frame = view.container.querySelector<HTMLElement>(".user-message-frame")!;
      expect(frame.getBoundingClientRect().width).toBeLessThanOrEqual(700);
      await page.screenshot({
        element: view.container,
        path: `__screenshots__/user-messages/${width}.png`,
      });
    }
  } finally {
    await view.unmount();
  }
});

it("keeps short text close to its line below a wider attachment", async () => {
  const view = await render(
    <UserMessageLayout
      actions={<time>4:48 AM</time>}
      attachments={<div style={{ width: 280, height: 120 }}>Attachment</div>}
    >
      <UserPromptText text="Analyse this image" />
    </UserMessageLayout>,
  );
  try {
    const frame = view.container.querySelector<HTMLElement>(".user-message-frame")!;
    const content = view.container.querySelector<HTMLElement>(".user-message-content")!;
    expect(content.getBoundingClientRect().width).toBeLessThan(frame.getBoundingClientRect().width);
    const range = document.createRange();
    range.selectNodeContents(content.querySelector("p")!);
    expect(
      content.getBoundingClientRect().right - range.getBoundingClientRect().right,
    ).toBeLessThan(22);
  } finally {
    await view.unmount();
  }
});

function ScrollablePrompt() {
  const [scroll, setScroll] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroll} data-scroll style={{ height: 300, overflow: "auto" }}>
      <div style={{ height: 250 }} />
      <UserMessageLayout actions={<time>Now</time>} scrollContainer={scroll}>
        <div style={{ height: 400 }}>A long prompt.</div>
      </UserMessageLayout>
      <div style={{ height: 400 }} />
    </div>
  );
}
it("keeps the rail lit at the viewport edge and fades it only after the prompt leaves", async () => {
  const view = await render(<ScrollablePrompt />);
  try {
    const scroll = view.container.querySelector<HTMLElement>("[data-scroll]")!;
    const content = view.container.querySelector<HTMLElement>(".user-message-content")!;
    const beam = view.container.querySelector<HTMLElement>(".user-message-rail-beam")!;
    await expect.poll(() => content.dataset.railActive).toBe("true");
    await expect.poll(() => getComputedStyle(beam).opacity).toBe("1");
    expect(beam.getBoundingClientRect().height).toBeGreaterThan(0);
    expect(beam.getBoundingClientRect().height).toBeLessThan(30);
    scroll.scrollTop = 500;
    await expect
      .poll(() => Math.abs(beam.getBoundingClientRect().top - scroll.getBoundingClientRect().top))
      .toBeLessThan(1);
    expect(content.dataset.railActive).toBe("true");
    scroll.scrollTop = 750;
    await expect.poll(() => getComputedStyle(beam).opacity).toBe("0");
    expect(content.dataset.railActive).toBe("false");
  } finally {
    await view.unmount();
  }
});

it("uses the glass edges for both messages while wallpaper is on", async () => {
  const chat = (wallpaper?: "light" | "dark") => (
    <div data-agent-wallpaper={wallpaper ? "active" : undefined} data-theme={wallpaper}>
      <UserMessageLayout actions={null}>Your message</UserMessageLayout>
      <AssistantMessageBorder scrollContainer={null}>Agent response</AssistantMessageBorder>
    </div>
  );
  const view = await render(chat());
  const checkEdges = (wallpaper: boolean) => {
    const userMessage = view.container.querySelector<HTMLElement>(".user-message-content")!;
    const rails = view.container.querySelectorAll<HTMLElement>(
      ".user-message-rail-beam, [data-assistant-rail-decoration]",
    );
    expect(rails).toHaveLength(4);
    expect(getComputedStyle(userMessage).borderRightWidth).toBe(wallpaper ? "0px" : "2px");
    for (const rail of rails) {
      expect(getComputedStyle(rail).display).toBe(wallpaper ? "none" : "block");
    }
  };
  try {
    checkEdges(false);
    for (const theme of ["light", "dark"] as const) {
      await view.rerender(chat(theme));
      checkEdges(true);
      await expect.element(page.getByText("Your message")).toBeVisible();
      await expect.element(page.getByText("Agent response")).toBeVisible();
    }
    await view.rerender(chat());
    checkEdges(false);
  } finally {
    await view.unmount();
  }
});
