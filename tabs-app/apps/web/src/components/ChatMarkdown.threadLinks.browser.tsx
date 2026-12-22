import "../index.css";
import { EnvironmentId, ProjectId, THREAD_TITLE_LOOKUP_LIMIT, ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { composerThreadReference } from "@tabs/shared/threadReference";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  switchCustomerProfile,
  updateCustomerProfile,
} from "../connection/customerProfiles";
import { AppAtomRegistryProvider, appAtomRegistry } from "../state/atomRegistry";
import { readModelStateAtom } from "../state/readModel";
import type { Project, Thread } from "../types";
import ChatMarkdown from "./ChatMarkdown";

const {
  getThreadTitles,
  getThreadLinkMetadata,
  supportsMetadata,
  listPeerLinkNames,
  openLinkedThread,
} = vi.hoisted(() => ({
  supportsMetadata: new Set<string>(),
  getThreadLinkMetadata: vi.fn(),
  getThreadTitles: vi.fn(),
  listPeerLinkNames: vi.fn(),
  openLinkedThread: vi.fn(),
}));
vi.mock("../connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connection/environmentApiRegistry")>()),
  environmentApi: async (environmentId: string) => ({
    orchestration: {
      getThreadTitles: (input: { threadIds: string[] }) => getThreadTitles(environmentId, input),
      getThreadLinkMetadata: (input: { threadIds: string[] }) =>
        getThreadLinkMetadata(environmentId, input),
    },
  }),
  environmentConfig: (environmentId: string) =>
    ["source", "owner", "other"].includes(environmentId)
      ? {
          environment: {
            capabilities: { threadLinkMetadata: supportsMetadata.has(environmentId) },
          },
        }
      : null,
}));
vi.mock("../connection/peerLinks", () => ({ listPeerLinkNames, openLinkedThread }));

const source = EnvironmentId.make("source");
const owner = EnvironmentId.make("owner");
const other = EnvironmentId.make("other");

const previous = appAtomRegistry.get(readModelStateAtom);
afterEach(() => {
  appAtomRegistry.set(readModelStateAtom, previous);
  vi.resetAllMocks();
  supportsMetadata.clear();
});

function setShells(shells: Array<[EnvironmentId, string, string]>) {
  appAtomRegistry.set(readModelStateAtom, {
    ...previous,
    threads: shells.map(([environmentId, id, title]) => ({
      environmentId,
      id: ThreadId.make(id),
      title,
    })) as Thread[],
  });
}

function renderMarkdown(text: string) {
  const root = createRootRoute({ component: Outlet });
  const markdown = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <ChatMarkdown text={text} cwd="/repo" environmentId={source} assistantFileChips />
    ),
  });
  const thread = createRoute({
    getParentRoute: () => root,
    path: "/$environmentId/$threadId",
    component: function OpenedThread() {
      const { environmentId, threadId } = thread.useParams();
      return (
        <div>
          Opened {environmentId}/{threadId}
        </div>
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([markdown, thread]),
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

it("routes autolinks and scoped copies to their owners and copies the authored Markdown", async () => {
  setShells([
    [source, "same", "Source title"],
    [owner, "same", "Owning shell title"],
  ]);
  getThreadTitles.mockResolvedValue({ archived: "Archived title" });
  listPeerLinkNames.mockResolvedValue([]);
  const auto = "<t3-thread://v1/archived>";
  const copied = composerThreadReference(owner, ThreadId.make("same"), "Saved title");
  const view = await renderMarkdown(
    [
      `Review ${auto} next.`,
      copied,
      "[Unavailable **authored** label](t3-thread://v2/not-connected/same)",
      "[File](./notes.md) [Issue](https://github.com/org/repo/issues/1) [PR](https://github.com/org/repo/pull/2)",
      "`<t3-thread://v1/inline>`",
      "~~~text\n[t3](t3-thread://v2/source/fenced)\n~~~",
    ].join("\n\n"),
  );
  try {
    const archived = page.getByRole("link", { name: "Archived title" });
    await expect.element(archived).toHaveAttribute("href", "/source/archived");
    await expect
      .element(page.getByRole("link", { name: "Owning shell title" }))
      .toHaveAttribute("href", "/owner/same");
    await expect.element(page.getByText("Unavailable authored label")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Issue" }))
      .toHaveAttribute("href", "https://github.com/org/repo/issues/1");
    await expect
      .element(page.getByRole("link", { name: "PR" }))
      .toHaveAttribute("href", "https://github.com/org/repo/pull/2");
    await expect.element(page.getByRole("link", { name: "File" })).toBeVisible();
    expect(view.container.querySelector("code")?.textContent).toBe("<t3-thread://v1/inline>");
    await expect
      .poll(() => view.container.querySelector("pre")?.textContent)
      .toContain("[t3](t3-thread://v2/source/fenced)");
    expect(getThreadTitles).toHaveBeenCalledExactlyOnceWith(source, { threadIds: ["archived"] });

    const element = archived.element() as HTMLElement;
    const paragraph = element.closest("p")!;
    const range = document.createRange();
    const selection = document.getSelection()!;
    range.selectNodeContents(paragraph);
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    paragraph.dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
    );
    expect(clipboardData.getData("text/plain")).toBe(`Review ${auto} next.`);
    selection.removeAllRanges();

    element.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Opened source/archived")).toBeVisible();
  } finally {
    await view.unmount();
  }
});

it("opens an explicitly linked environment via the source and refuses ambiguous legacy links", async () => {
  setShells([
    [owner, "ambiguous", "First match"],
    [other, "ambiguous", "Second match"],
    [owner, "only", "Unique match"],
  ]);
  getThreadTitles.mockResolvedValue({});
  listPeerLinkNames.mockResolvedValue([{ environmentId: "peer", label: "Peer" }]);
  const view = await renderMarkdown(
    [
      "[Read from Peer](t3-thread://v2/peer/one)",
      "[Two matches](t3-thread://v1/ambiguous)",
      "[One match](t3-thread://v1/only)",
      "[Scoped missing](t3-thread://v2/source/only)",
    ].join("\n\n"),
  );
  try {
    const peer = page.getByRole("button", { name: "Read from Peer" });
    await expect.element(peer).toBeVisible();
    await peer.click();
    expect(openLinkedThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: "peer",
      threadId: "one",
      viaEnvironmentId: source,
    });
    await expect
      .element(page.getByRole("link", { name: "Unique match" }))
      .toHaveAttribute("href", "/owner/only");
    await expect
      .element(page.getByText("Two matches"))
      .toHaveAttribute("title", "Conversation unavailable");
    await expect
      .element(page.getByText("Scoped missing"))
      .toHaveAttribute("title", "Conversation unavailable");
    expect(getThreadTitles).toHaveBeenCalledExactlyOnceWith(source, {
      threadIds: ["ambiguous", "only"],
    });
  } finally {
    await view.unmount();
  }
});

it("withdraws cached links when a customer excludes their owner or source", async () => {
  setShells([[owner, "direct", "Private title"]]);
  listPeerLinkNames.mockResolvedValue([{ environmentId: "peer", label: "Peer" }]);
  const profile = createCustomerProfile({
    name: "Client",
    machineIds: [source],
    localProjectIds: [],
  });
  const view = await renderMarkdown(
    "[Linked conversation](t3-thread://v2/peer/one)\n\n[Direct conversation](t3-thread://v2/owner/direct)",
  );
  try {
    const linked = page.getByRole("button", { name: "Linked conversation" });
    const direct = page.getByRole("link", { name: "Private title" });
    await expect.element(linked).toBeVisible();
    await expect.element(direct).toBeVisible();
    switchCustomerProfile(profile.id);
    await expect.element(linked).not.toBeInTheDocument();
    await expect.element(direct).not.toBeInTheDocument();
    updateCustomerProfile(profile.id, {
      name: "Client",
      machineIds: [owner, "peer"],
      localProjectIds: [],
    });
    await expect
      .element(page.getByText("Direct conversation"))
      .toHaveAttribute("title", "Conversation unavailable");
    await expect
      .element(page.getByText("Linked conversation"))
      .toHaveAttribute("title", "Conversation unavailable");
    expect(listPeerLinkNames).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
    deleteCustomerProfile(profile.id);
  }
});

it("bounds title reads per Markdown message and retains the label on older servers", async () => {
  getThreadTitles.mockRejectedValue(new Error("Unsupported method"));
  const view = await renderMarkdown(
    Array.from(
      { length: THREAD_TITLE_LOOKUP_LIMIT + 1 },
      (_, index) => `[Saved ${index}](t3-thread://v1/id-${index})`,
    ).join("\n\n"),
  );
  try {
    await expect.poll(() => getThreadTitles.mock.calls.length).toBe(1);
    expect(getThreadTitles.mock.calls[0]?.[1].threadIds).toHaveLength(THREAD_TITLE_LOOKUP_LIMIT);
    await expect
      .element(page.getByRole("link", { name: "Saved 32", exact: true }))
      .toHaveAttribute("href", "/source/id-32");
  } finally {
    await view.unmount();
  }
});

it("shows an archived conversation’s project on keyboard focus using its owning environment", async () => {
  const projectId = ProjectId.make("same-project");
  supportsMetadata.add(owner);
  appAtomRegistry.set(readModelStateAtom, {
    ...previous,
    projects: [
      { id: projectId, environmentId: source, name: "Wrong project", cwd: "/source" },
      { id: projectId, environmentId: owner, name: "Owning project", cwd: "/owner" },
    ] as Project[],
  });
  getThreadLinkMetadata.mockResolvedValue({ target: { title: "Archived target", projectId } });
  const view = await renderMarkdown("<t3-thread://v2/owner/target>");
  try {
    const link = page.getByRole("link", { name: "Archived target" });
    await expect.element(link).toHaveAttribute("href", "/owner/target");
    await userEvent.keyboard("{Tab}");
    await expect.element(link).toHaveFocus();
    await expect.element(link).toHaveAccessibleDescription("Project Owning project");
    await expect.element(page.getByRole("tooltip")).toHaveTextContent("Project Owning project");
    expect(getThreadLinkMetadata).toHaveBeenCalledExactlyOnceWith(owner, { threadIds: ["target"] });
    expect(getThreadTitles).not.toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});
