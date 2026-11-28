import "~/index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
  type NativeApi,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  applyLanguageSetting,
  getLatestLocaleReadyPromise,
  resetI18nForTesting,
} from "~/i18n/runtime";
import { appAtomRegistry } from "~/state/atomRegistry";
import { clientSettingsAtom } from "~/state/settings";
import { ThreadBackgroundWork } from "./ThreadBackgroundWork";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn<NativeApi["orchestration"]["dispatchCommand"]>(),
  subscribe: vi.fn<NonNullable<NativeApi["orchestration"]["subscribeCommandOutput"]>>(),
  unsubscribe: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("~/connection/environmentApiRegistry", () => ({
  environmentApi: async (environmentId: string) => {
    fixture.connect(environmentId);
    return {
      orchestration: {
        dispatchCommand: fixture.dispatch,
        subscribeCommandOutput: fixture.subscribe,
      },
      server: {
        getConfig: async () => ({
          environment: { capabilities: { commandOutputStreaming: true } },
        }),
      },
    };
  },
}));

const owner = EnvironmentId.make("remote");
const thread = ThreadId.make("main");
const child = ThreadId.make("child");
const commandId = TurnItemId.make("command-item");
const tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask> = [
  { taskId: "native-command", description: "Run server", kind: "command" },
  { taskId: "agent-task", description: "Review changes", kind: "subagent", childThreadId: child },
];
const now = DateTime.makeUnsafe("2026-10-01T12:00:00Z");
const commandItem = {
  id: commandId,
  threadId: thread,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: {
    driver: ProviderDriverKind.make("codex"),
    nativeId: "native-command",
    strength: "strong",
  },
  parentItemId: null,
  ordinal: 1,
  type: "command_execution",
  status: "running",
  title: "Bash",
  startedAt: now,
  updatedAt: now,
  completedAt: null,
  input: "bun run dev",
} as const satisfies OrchestrationV2TurnItem;
const turnItems = [
  commandItem,
  {
    ...commandItem,
    id: TurnItemId.make("unrelated-item"),
    threadId: ThreadId.make("unrelated"),
    input: "unrelated command",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  fixture.dispatch.mockResolvedValue({ sequence: 1 });
  fixture.subscribe.mockReturnValue(fixture.unsubscribe);
});

function view(options?: {
  tasks?: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  stopDisabled?: boolean;
  turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  onOpenThread?: (threadId: ThreadId) => void;
}) {
  return (
    <ThreadBackgroundWork
      environmentId={owner}
      threadId={thread}
      tasks={options?.tasks ?? tasks}
      turnItems={options?.turnItems ?? turnItems}
      stopDisabled={options?.stopDisabled ?? false}
      onOpenThread={options?.onOpenThread ?? (() => {})}
    />
  );
}

it("subscribes only to the owning command while Details is open and restores focus", async () => {
  await render(view());
  const trigger = page.getByRole("button", { name: "Details" });
  await expect.element(page.getByText("Waiting · 2 tasks")).toBeVisible();
  expect(fixture.subscribe).not.toHaveBeenCalled();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Background work" });
  await expect.element(dialog.getByText("bun run dev")).toBeVisible();
  await expect.element(dialog.getByText("unrelated command")).not.toBeInTheDocument();
  await expect.poll(() => fixture.subscribe.mock.calls.length).toBe(1);
  expect(fixture.connect).toHaveBeenCalledWith(owner);
  const [input, onFrame] = fixture.subscribe.mock.calls[0]!;
  expect(input).toEqual({ threadId: thread, itemId: commandId });
  onFrame({ text: "ready on localhost", running: true, truncated: false });
  await expect.element(dialog.getByText("ready on localhost")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  expect(fixture.unsubscribe).toHaveBeenCalledOnce();
});

it("opens the associated subagent and keeps command actions at the thread level", async () => {
  const onOpenThread = vi.fn();
  await render(view({ onOpenThread }));
  await page.getByRole("button", { name: "Details" }).click();
  const dialog = page.getByRole("dialog", { name: "Background work" });
  await expect
    .element(dialog.getByRole("button", { name: "Stop background work" }))
    .not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Open subagent" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(child);
});

it("sends one Stop for the owning thread and waits for its work to settle", async () => {
  const screen = await render(view({ stopDisabled: true }));
  const stop = page.getByRole("button", { name: "Stop background work" });
  await expect.element(stop).toBeDisabled();
  await screen.rerender(view());
  await stop.click();
  const stopping = page.getByRole("button", { name: "Stopping background work" });
  await expect.element(stopping).toBeDisabled();
  await expect.poll(() => fixture.dispatch.mock.calls.length).toBe(1);
  expect(fixture.connect).toHaveBeenCalledWith(owner);
  expect(fixture.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: "thread.stop",
    commandId: expect.any(String),
    threadId: thread,
  });
  await screen.rerender(view({ tasks: [] }));
  await expect.element(stopping).not.toBeInTheDocument();
});

it("keeps Details available and allows retry after Stop is rejected", async () => {
  fixture.dispatch.mockRejectedValueOnce(new Error("Permission denied"));
  await render(view());
  const stop = page.getByRole("button", { name: "Stop background work" });
  await stop.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent(/Permission denied/);
  await expect.element(stop).toBeEnabled();
  await expect.element(page.getByRole("button", { name: "Details" })).toBeEnabled();
  await stop.click();
  await expect
    .element(page.getByRole("button", { name: "Stopping background work" }))
    .toBeDisabled();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(fixture.dispatch).toHaveBeenCalledTimes(2);
});

it("keeps old running commands accessible through shell details", async () => {
  const source = ThreadId.make("command-owner");
  await render(
    view({
      turnItems: [],
      tasks: [
        {
          taskId: "older-shell",
          kind: "command",
          itemId: commandId,
          sourceThreadId: source,
          command: "bun run old-task",
        },
      ],
    }),
  );
  await page.getByRole("button", { name: "Details" }).click();
  const dialog = page.getByRole("dialog", { name: "Background work" });
  await expect.element(dialog.getByText("bun run old-task")).toBeVisible();
  await expect
    .poll(() => fixture.subscribe.mock.calls[0]?.[0])
    .toEqual({
      threadId: source,
      itemId: commandId,
    });
});

it("updates mounted background controls and keeps environment error details intact", async () => {
  const settings = appAtomRegistry.get(clientSettingsAtom);
  fixture.dispatch.mockRejectedValueOnce(new Error("Permission denied"));
  const screen = await render(view());
  try {
    await page.getByRole("button", { name: "Stop background work" }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(/Permission denied/);

    appAtomRegistry.set(clientSettingsAtom, { ...settings, language: "ja" });
    applyLanguageSetting();
    await getLatestLocaleReadyPromise();
    await expect.element(page.getByRole("status")).toHaveTextContent("待機中 · 2 件のタスク");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("バックグラウンドの作業を停止できませんでした。Permission denied");
    await page.getByRole("button", { name: "詳細" }).click();
    const dialog = page.getByRole("dialog", { name: "バックグラウンドの作業" });
    await expect.element(dialog.getByRole("button", { name: "閉じる" })).toBeVisible();
    await expect.element(dialog.getByText("bun run dev")).toBeVisible();
  } finally {
    await screen.unmount();
    appAtomRegistry.set(clientSettingsAtom, settings);
    resetI18nForTesting();
  }
});
