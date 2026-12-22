import "../../index.css";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { PeerThreadAccessError } from "~/connection/peerLinks";
import { SharedPhoneThreads } from "./SharedPhoneThreads";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  subscribe: vi.fn(),
  submit: vi.fn(),
  directory: vi.fn(),
  primary: vi.fn(),
}));
vi.mock("~/connection/peerLinks", async (original) => ({
  ...(await original<typeof import("~/connection/peerLinks")>()),
  listSharedPhoneThreads: api.list,
  getPeerThreadSnapshot: api.read,
  streamPeerThread: api.subscribe,
  actOnSharedPhoneThread: api.submit,
  listPeerLinkNames: api.directory,
}));
vi.mock("~/speech/primaryVoiceConnection", () => ({ primaryVoiceConnection: api.primary }));

const row = {
  threadId: "t",
  title: "Release notes",
  status: "waiting",
  projectId: "a",
  projectTitle: "Editor",
};
const manifest = { threads: [row], projects: [], canOperate: false };
const transcript = (runtimeMode: string) => ({
  canOperate: true,
  snapshotSequence: 1,
  projection: {
    thread: { id: "t", title: row.title, deletedAt: null, runtimeMode },
    runs: [{ status: "waiting" }],
    runtimeRequests: [
      { id: "request", status: "pending", responseCapability: { type: "resumable" } },
    ],
    visibleTurnItems: [
      {
        item: {
          id: "m",
          type: "assistant_message",
          text: "Review **these changes** ![external](https://example.invalid/track.png)",
        },
      },
      { item: { id: "r", type: "approval_request", requestId: "request", prompt: "Run tests?" } },
    ],
  },
});

const locationBefore = window.location.href;
const initialSize = { width: window.innerWidth, height: window.innerHeight };

beforeEach(async () => {
  await page.viewport(375, 700);
  vi.resetAllMocks();
  api.list.mockResolvedValue(manifest);
  api.submit.mockResolvedValue({ threadId: "t" });
  api.read.mockResolvedValue(transcript("approval-required"));
  api.subscribe.mockImplementation(
    (_target, signal: AbortSignal, publish: (data: unknown) => void) => {
      publish({
        type: "thread",
        canOperate: true,
        item: { kind: "snapshot", ...transcript("approval-required") },
      });
      return new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
});

afterEach(async () => {
  expect(api.primary).not.toHaveBeenCalled();
  expect(api.directory).not.toHaveBeenCalled();
  window.history.replaceState(null, "", locationBefore);
  await page.viewport(initialSize.width, initialSize.height);
});

it("starts empty, groups explicit shares, and supports phone commands with no workspace or peer directory", async () => {
  api.list.mockResolvedValueOnce({ ...manifest, threads: [] });
  const screen = await render(<SharedPhoneThreads />);
  try {
    await expect.element(page.getByText("No shared threads yet")).toBeVisible();
    await page.getByRole("button", { name: "Refresh shared threads" }).click();
    await expect
      .element(page.getByRole("button", { name: /Editor/ }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByRole("button", { name: "New" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Release notes/ }).click();
    await expect.element(page.getByText("these changes", { exact: true })).toBeVisible();
    expect(document.querySelector('img[src*="example.invalid"]')).toBeNull();
    expect(api.read.mock.calls[0]?.[0]).toEqual({ threadId: "t", sharedPhone: true });
    expect(api.subscribe.mock.calls[0]?.[0]).toEqual({ threadId: "t", sharedPhone: true });
    await page.getByRole("button", { name: "Approve once" }).click();
    await expect
      .poll(() => api.submit.mock.lastCall?.[0])
      .toMatchObject({ type: "approve", decision: "accept", requestId: "request", threadId: "t" });
    const input = page.getByRole("textbox", { name: "Message" });
    await input.fill("Please finish this.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => api.submit.mock.lastCall?.[0])
      .toMatchObject({
        type: "send",
        text: "Please finish this.",
        threadId: "t",
        commandId: expect.any(String),
      });
    await expect.element(input).toHaveValue("");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect
      .poll(() => api.submit.mock.lastCall?.[0])
      .toMatchObject({ type: "stop", threadId: "t" });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    await page.getByRole("button", { name: "Back to shared threads" }).click();
    await expect.element(page.getByRole("button", { name: /Release notes/ })).toBeVisible();
    expect(api.subscribe.mock.calls[0]?.[1].aborted).toBe(true);
  } finally {
    await screen.unmount();
  }
});

it("keeps identical project names distinct through filtering and opening a thread", async () => {
  api.list.mockResolvedValue({
    ...manifest,
    threads: [
      { ...row, projectId: "b", threadId: "other", title: "Other project" },
      ...Array.from({ length: 4 }, (_, i) => ({
        ...row,
        threadId: "more-" + i,
        title: "Other " + i,
      })),
      row,
      { ...row, projectId: "hidden", threadId: "hidden", isTagHidden: true },
    ],
  });
  const screen = await render(<SharedPhoneThreads />);
  try {
    await expect.element(page.getByRole("button", { name: /Editor \(2\)/ })).toBeVisible();
    await page.getByRole("textbox", { name: "Filter shared threads" }).fill("Release");
    await expect.element(page.getByRole("button", { name: /Editor \(1\)/ })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Editor \(2\)/ }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: /Release notes/ }).click();
    await expect.element(page.getByRole("heading", { name: "Editor (1)" })).toBeVisible();
    await page.getByRole("button", { name: "Back to shared threads" }).click();
    await expect
      .element(page.getByRole("textbox", { name: "Filter shared threads" }))
      .toHaveValue("Release");
  } finally {
    await screen.unmount();
  }
});

it("shows the provider's app and warning and offers only its supported single-request choices", async () => {
  const data = transcript("approval-required");
  const approval = {
    id: "approval",
    type: "approval_request",
    requestId: "request",
    requestKind: "mcp-elicitation",
    appName: "Issue tracker",
    prompt: "Read a private issue?",
    options: [
      { decision: "acceptAlways", label: "Always allow" },
      { decision: "acceptForSession", label: "Allow this session" },
      { decision: "accept", label: "Read once", warning: "This issue contains private notes." },
      { decision: "cancel", label: "Cancel request" },
    ],
  };
  const snapshot = {
    ...data,
    projection: { ...data.projection, visibleTurnItems: [{ item: approval }] },
  };
  api.read.mockResolvedValue(snapshot);
  api.subscribe.mockImplementation(
    (_target, signal: AbortSignal, publish: (data: unknown) => void) => {
      publish({ type: "thread", canOperate: true, item: { kind: "snapshot", ...snapshot } });
      return new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
  const screen = await render(<SharedPhoneThreads />);
  try {
    await page.getByRole("button", { name: /Release notes/ }).click();
    await expect.element(page.getByText(/Issue tracker/)).toBeVisible();
    await expect.element(page.getByText("This issue contains private notes.")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Read once" })).toBeVisible();
    for (const name of ["Decline", "Always allow", "Allow this session"]) {
      await expect.element(page.getByRole("button", { name })).not.toBeInTheDocument();
    }
    await page.getByRole("button", { name: "Cancel request" }).click();
    await expect
      .poll(() => api.submit.mock.lastCall?.[0])
      .toMatchObject({
        type: "approve",
        decision: "cancel",
        requestId: "request",
        threadId: "t",
      });
  } finally {
    await screen.unmount();
  }
});

it("allows only Stop outside supervised mode and removes the transcript when access is revoked", async () => {
  api.read.mockResolvedValue(transcript("full-access"));
  api.subscribe.mockImplementation(
    (_target, signal: AbortSignal, publish: (data: unknown) => void) => {
      publish({
        type: "thread",
        canOperate: true,
        item: { kind: "snapshot", ...transcript("full-access") },
      });
      return new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    },
  );
  const screen = await render(<SharedPhoneThreads />);
  try {
    await page.getByRole("button", { name: /Release notes/ }).click();
    await expect.element(page.getByText(/switch this thread to Supervised/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Approve once" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
    api.list.mockRejectedValue(new PeerThreadAccessError("expired"));
    await page.getByRole("button", { name: "Refresh shared threads" }).click();
    await expect.element(page.getByRole("link", { name: "Enter a new code" })).toBeVisible();
    await expect.element(page.getByText("these changes", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("Release notes")).not.toBeInTheDocument();
  } finally {
    await screen.unmount();
  }
});
