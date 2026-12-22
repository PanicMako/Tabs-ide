// @vitest-environment happy-dom
import { EnvironmentId, ThreadId } from "@tabs/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

import {
  LinkedCompanionThread,
  LinkedConversationPage,
  LinkedThreadsHost,
} from "./LinkedThreadsHost";
import { PeerThreadAccessError } from "~/connection/peerLinks";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  switchCustomerProfile,
} from "~/connection/customerProfiles";
import { registerLinkedCompanionHost } from "~/lib/openLinkedThreadInCompanion";

const f = vi.hoisted(() => ({
  retry: vi.fn(),
  dispose: vi.fn(),
  navigate: vi.fn(),
  back: vi.fn(),
  canGoBack: vi.fn(),
  read: vi.fn(),
  list: vi.fn(async () => ({ projects: [], threads: [], canOperate: true })),
  open: vi.fn(),
  unlink: (_id: string) => {},
  publish: (_state: unknown) => {},
  target: { environmentId: "peer", threadId: "thread" } as {
    environmentId: string;
    threadId: string;
    viaEnvironmentId?: string;
  },
}));
vi.mock("./linkedThreadReader", () => ({
  loadingLinkedThread: { phase: "loading", snapshot: null },
  readLinkedThread: (target: unknown, publish: (state: unknown) => void) => {
    f.read(target);
    f.publish = publish;
    return { retry: f.retry, dispose: f.dispose };
  },
}));
vi.mock("~/connection/peerLinks", () => ({
  PeerThreadAccessError: class extends Error {},
  actOnPeerThread: vi.fn(),
  connectLinkedPeer: vi.fn(),
  getPeerThreadHistory: vi.fn(),
  getPeerThreadItem: vi.fn(),
  listPeerLinkNames: async () => [],
  listPeerThreads: f.list,
  openLinkedThread: f.open,
  readLinkedThreadTarget: () => f.target,
  subscribeToLinkedThreadOpens: () => () => {},
  subscribeToPeerEnvironmentUnlinks: (listener: (id: string) => void) => {
    f.unlink = listener;
    return () => {
      f.unlink = () => {};
    };
  },
}));
vi.mock("~/connection/environmentApiRegistry", () => ({
  connectedEnvironmentIds: () => [],
  getPrimaryEnvironmentId: () => "primary-machine",
  isPrimaryEnvironment: (id?: string) => id === undefined || id === "primary-machine",
}));
vi.mock("~/state/threadVisibility", () => ({ threadTagVisibilityAtom: {} }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ allowsLinkedRow: () => true }) }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => f.navigate,
  useRouter: () => ({ history: { canGoBack: f.canGoBack, back: f.back } }),
  Link: ({
    params,
    children,
    onClick,
  }: {
    params: { viaEnvironmentId: string; linkedEnvironmentId: string; linkedThreadId: string };
    children: ReactNode;
    onClick?: React.MouseEventHandler<HTMLAnchorElement>;
  }) => (
    <a
      href={`/linked/${params.viaEnvironmentId}/${params.linkedEnvironmentId}/${params.linkedThreadId}`}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("~/lib/utils", () => ({
  cn: () => "",
  newCommandId: () => "command",
  randomUUID: () => crypto.randomUUID(),
}));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock("../ui/button", () => ({ Button: "button" }));
vi.mock("../ui/textarea", () => ({ Textarea: "textarea" }));
vi.mock("../ui/input", () => ({ Input: "input" }));
vi.mock("../ui/disclosure", () => ({ Details: "details", Summary: "summary" }));
vi.mock("../ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  DialogDescription: "p",
  DialogHeader: "header",
  DialogPanel: "div",
  DialogTitle: "h2",
}));
vi.mock("../ui/select", () => ({
  Select: "div",
  SelectItem: "div",
  SelectPopup: "div",
  SelectTrigger: "button",
}));

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

it.each([
  { surface: "side panel", machineIds: ["peer"] },
  { surface: "workspace", machineIds: ["source"] },
])(
  "unmounts the $surface reader as soon as either route machine becomes unavailable",
  async ({ surface, machineIds }) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    f.dispose.mockClear();
    const profile = createCustomerProfile({ name: "Client", machineIds, localProjectIds: [] });
    const target = {
      viaEnvironmentId: EnvironmentId.make("source"),
      environmentId: EnvironmentId.make("peer"),
      threadId: ThreadId.make("thread"),
    };
    const host = document.createElement("div");
    const root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            {surface === "side panel" ? (
              <LinkedCompanionThread target={target} />
            ) : (
              <LinkedConversationPage target={target} />
            )}
          </QueryClientProvider>,
        ),
      );
      await act(async () =>
        f.publish({
          phase: "live",
          snapshot: {
            canOperate: false,
            projection: {
              thread: { title: "Verified title" },
              runtimeRequests: [],
              runs: [],
              visibleTurnItems: [
                { item: { id: "item", type: "user_message", text: "Private transcript" } },
              ],
            },
          },
        }),
      );
      expect(host.textContent).toContain("Private transcript");
      await act(async () => switchCustomerProfile(profile.id));
      expect(host.textContent).not.toContain("Private transcript");
      expect(host.textContent).toContain("unavailable in the current profile");
      expect(host.querySelector("a")).toBeNull();
      expect(f.dispose).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      client.clear();
      deleteCustomerProfile(profile.id);
      vi.unstubAllGlobals();
    }
  },
);

it("groups only visible linked threads by project ID and keeps legacy rows usable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.target = { environmentId: "peer", threadId: "one" };
  f.list.mockImplementationOnce(() => new Promise(() => {}));
  f.open.mockClear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const row = { projectTitle: "Same title", status: "idle" };
  client.setQueryData(["peer-threads", undefined, "peer"], {
    projects: [],
    canOperate: false,
    threads: [
      { ...row, threadId: "one", projectId: "a", title: "First" },
      { ...row, threadId: "two", projectId: "b", title: "Second" },
      { ...row, threadId: "three", projectId: "a", title: "Third" },
      { ...row, threadId: "old", title: "Old version" },
      { ...row, threadId: "hidden", projectId: "c", title: "Private", isTagHidden: true },
      { ...row, threadId: "side", projectId: "c", title: "Side chat", isSideChat: true },
    ],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <LinkedThreadsHost />
        </QueryClientProvider>,
      ),
    );
    const groups = host.querySelectorAll("aside details");
    expect(groups).toHaveLength(2);
    expect(groups[0]?.textContent).toContain("Same title (1)");
    expect(groups[1]?.textContent).toContain("Same title (2)");
    expect(groups[0]?.textContent).toContain("First");
    expect(groups[0]?.textContent).toContain("Third");
    expect(groups[1]?.textContent).toContain("Second");
    expect(host.textContent).not.toMatch(/Private|Side chat/);
    const old = [...host.querySelectorAll<HTMLButtonElement>("aside button")].find((button) =>
      button.textContent?.includes("Old version"),
    );
    expect(old?.textContent).toContain("Same title");
    await act(async () => old?.click());
    expect(f.open).toHaveBeenCalledWith({ environmentId: "peer", threadId: "old" });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("holds transcript text read-only with keyboard-native Retry, then removes it on denial or switch", async () => {
  f.dispose.mockClear();
  f.target = { environmentId: "peer", threadId: "thread" };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["peer-threads", undefined, "peer"], {
    projects: [],
    threads: [],
    canOperate: true,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <LinkedThreadsHost />
      </QueryClientProvider>,
    );
  const snapshot = {
    canOperate: true,
    projection: {
      thread: { title: "Linked title" },
      runtimeRequests: [],
      runs: [],
      visibleTurnItems: [{ item: { id: "item", type: "user_message", text: "Already verified" } }],
    },
  };
  try {
    await act(async () => render());
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "/linked/primary-machine/peer/thread",
    );
    await act(async () => f.publish({ phase: "live", snapshot }));
    expect(host.querySelector("textarea")).not.toBeNull();
    await act(async () =>
      f.publish({ phase: "recovering", snapshot, error: new Error("Connection lost") }),
    );
    expect(host.textContent).toContain("Already verified");
    expect(host.textContent).toContain("Read only");
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Showing the last verified transcript",
    );
    const retry = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Retry linked thread",
    );
    expect(retry).toBeInstanceOf(HTMLButtonElement);
    retry?.focus();
    expect(document.activeElement).toBe(retry);
    await act(async () => retry?.click());
    expect(f.retry).toHaveBeenCalledOnce();

    await act(async () =>
      f.publish({
        phase: "denied",
        snapshot: null,
        error: new PeerThreadAccessError("Access ended"),
      }),
    );
    expect(host.textContent).not.toContain("Already verified");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Access ended");

    await act(async () => f.publish({ phase: "live", snapshot }));
    f.target = { environmentId: "peer", threadId: "next-thread" };
    await act(async () => render());
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("Already verified");
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("reopens a routed linked conversation through its saved source and clears content on denial", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.read.mockClear();
  f.navigate.mockClear();
  f.back.mockClear();
  const target = {
    viaEnvironmentId: EnvironmentId.make("source"),
    environmentId: EnvironmentId.make("peer"),
    threadId: ThreadId.make("thread"),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["peer-threads", "source", "peer"], {
    projects: [],
    canOperate: false,
    threads: [
      { threadId: "thread", title: "Selected", projectTitle: "Project", status: "idle" },
      { threadId: "other", title: "Other", projectTitle: "Project", status: "idle" },
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    f.list.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <LinkedConversationPage target={target} />
        </QueryClientProvider>,
      ),
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(f.read).toHaveBeenCalledWith(target);
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Linked conversation"]'));

    const select = Array.from(host.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Other"),
    );
    expect(select).toBeInstanceOf(HTMLButtonElement);
    await act(async () => select?.click());
    expect(f.navigate).toHaveBeenCalledWith({
      to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
      params: {
        viaEnvironmentId: "source",
        linkedEnvironmentId: "peer",
        linkedThreadId: "other",
      },
    });

    const verified = {
      phase: "live",
      snapshot: {
        canOperate: false,
        projection: {
          thread: { title: "Verified title" },
          runtimeRequests: [],
          runs: [],
          visibleTurnItems: [
            { item: { id: "item", type: "user_message", text: "Verified transcript" } },
          ],
        },
      },
    };
    await act(async () => f.publish(verified));
    expect(host.textContent).toContain("Verified transcript");
    await act(async () => f.unlink("peer"));
    expect(host.textContent).toContain("Verified transcript");
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () =>
      f.publish({
        phase: "denied",
        snapshot: null,
        error: new PeerThreadAccessError("Access ended"),
      }),
    );
    expect(host.textContent).not.toContain("Verified transcript");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Access ended");

    const back = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Back",
    );
    f.canGoBack.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await act(async () => back?.click());
    expect(f.back).toHaveBeenCalledOnce();
    await act(async () => back?.click());
    expect(f.navigate).toHaveBeenLastCalledWith({ to: "/" });

    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <LinkedConversationPage
            key="primary"
            target={{ ...target, viaEnvironmentId: EnvironmentId.make("primary-machine") }}
          />
        </QueryClientProvider>,
      ),
    );
    await act(async () => f.publish(verified));
    expect(host.textContent).toContain("Verified transcript");
    await act(async () => f.unlink("unrelated-peer"));
    expect(host.textContent).toContain("Verified transcript");
    f.dispose.mockClear();
    await act(async () => f.unlink("peer"));
    expect(host.textContent).not.toContain("Verified transcript");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "This linked environment was unlinked.",
    );
    expect(f.dispose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("opens a side panel with the saved source and clears the shared viewer on denial or unlink", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  f.target = { environmentId: "peer", threadId: "thread" };
  f.read.mockClear();
  f.open.mockClear();
  const open = vi.fn();
  const unregister = registerLinkedCompanionHost(open);
  const target = {
    viaEnvironmentId: EnvironmentId.make("primary-machine"),
    environmentId: EnvironmentId.make("peer"),
    threadId: ThreadId.make("thread"),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (child: ReactNode) =>
    root.render(<QueryClientProvider client={client}>{child}</QueryClientProvider>);
  const verified = {
    phase: "live",
    snapshot: {
      canOperate: false,
      projection: {
        thread: { title: "Verified title" },
        runtimeRequests: [],
        runs: [],
        visibleTurnItems: [{ item: { id: "item", type: "user_message", text: "Peer transcript" } }],
      },
    },
  };
  try {
    await act(async () => render(<LinkedThreadsHost />));
    const sidePanel = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Open in side panel",
    );
    expect(sidePanel).toBeInstanceOf(HTMLButtonElement);
    await act(async () => sidePanel?.click());
    expect(open).toHaveBeenCalledWith(target);
    expect(f.open).toHaveBeenCalledWith(null);

    await act(async () => render(<LinkedCompanionThread target={target} />));
    expect(f.read).toHaveBeenLastCalledWith(target);
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "/linked/primary-machine/peer/thread",
    );
    await act(async () => f.publish(verified));
    expect(host.textContent).toContain("Peer transcript");
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () =>
      f.publish({
        phase: "denied",
        snapshot: null,
        error: new PeerThreadAccessError("Access ended"),
      }),
    );
    expect(host.textContent).not.toContain("Peer transcript");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Access ended");

    await act(async () => f.publish(verified));
    f.dispose.mockClear();
    await act(async () => f.unlink("peer"));
    expect(host.textContent).not.toContain("Peer transcript");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "This linked environment was unlinked.",
    );
    expect(f.dispose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    unregister();
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
