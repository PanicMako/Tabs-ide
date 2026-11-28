// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { LinkedThreadsHost } from "./LinkedThreadsHost";
import { PeerThreadAccessError } from "~/connection/peerLinks";

const f = vi.hoisted(() => ({
  retry: vi.fn(),
  dispose: vi.fn(),
  publish: (_state: unknown) => {},
  target: { environmentId: "peer", threadId: "thread" },
}));
vi.mock("./linkedThreadReader", () => ({
  loadingLinkedThread: { phase: "loading", snapshot: null },
  readLinkedThread: (_target: unknown, publish: (state: unknown) => void) => {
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
  listPeerThreads: async () => ({ projects: [], threads: [], canOperate: true }),
  openLinkedThread: vi.fn(),
  readLinkedThreadTarget: () => f.target,
  subscribeToLinkedThreadOpens: () => () => {},
}));
vi.mock("~/connection/environmentApiRegistry", () => ({ connectedEnvironmentIds: () => [] }));
vi.mock("~/state/threadVisibility", () => ({ threadTagVisibilityAtom: {} }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ allowsLinkedRow: () => true }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn(), useRouter: () => ({}) }));
vi.mock("~/lib/utils", () => ({ cn: () => "", newCommandId: () => "command" }));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock("../ui/button", () => ({ Button: "button" }));
vi.mock("../ui/textarea", () => ({ Textarea: "textarea" }));
vi.mock("../ui/input", () => ({ Input: "input" }));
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

it("holds transcript text read-only with keyboard-native Retry, then removes it on denial or switch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
