import "~/index.css";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type NativeApi,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { appAtomRegistry, AppAtomRegistryProvider } from "~/state/atomRegistry";
import { readModelStateAtom } from "~/state/readModel";
import { useWorkspaceAppearanceStore } from "~/stores/workspaceAppearanceStore";
import type { Thread } from "~/types";
import { AgentCommandsPanel, DockAgentCommands } from "./AgentCommands";

const fixture = vi.hoisted(() => ({
  connect: vi.fn(),
  subscribeThread: vi.fn<NativeApi["orchestration"]["subscribeThread"]>(),
  subscribeOutput: vi.fn<NonNullable<NativeApi["orchestration"]["subscribeCommandOutput"]>>(),
  closeThread: vi.fn(),
  closeOutput: vi.fn(),
}));

vi.mock("~/connection/environmentApiRegistry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/connection/environmentApiRegistry")>()),
  environmentApi: async (environmentId: string) => {
    fixture.connect(environmentId);
    return {
      orchestration: {
        subscribeThread: fixture.subscribeThread,
        subscribeCommandOutput: fixture.subscribeOutput,
      },
      server: {
        getConfig: async () => ({
          environment: { capabilities: { commandOutputStreaming: true } },
        }),
      },
    };
  },
}));

const project = { id: ProjectId.make("project"), environmentId: EnvironmentId.make("worker") };
const primaryThreadId = ThreadId.make("primary-thread");
const otherThreadId = ThreadId.make("other-thread");
const startedAt = DateTime.makeUnsafe("2026-10-01T12:00:00Z");

function command(threadId: ThreadId, ordinal: number, input: string): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(`item-${ordinal}`),
    threadId,
    type: "command_execution",
    input,
    ordinal,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    status: "running",
    title: null,
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
  };
}

function thread(id: ThreadId, title: string, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    title,
    projectId: project.id,
    environmentId: project.environmentId,
    createdAt: "2026-10-01T12:00:00.000Z",
    archivedAt: null,
    ...extra,
  } as Thread;
}

const originalState = appAtomRegistry.get(readModelStateAtom);
beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceAppearanceStore.getState().setAgentCommandLocation("both");
  fixture.subscribeThread.mockReturnValue(fixture.closeThread);
  fixture.subscribeOutput.mockReturnValue(fixture.closeOutput);
});

afterEach(() => {
  appAtomRegistry.set(readModelStateAtom, originalState);
  useWorkspaceAppearanceStore.getState().setAgentCommandLocation("both");
});

function publishSnapshot(threadId: ThreadId, turnItems: readonly OrchestrationV2TurnItem[]) {
  const subscription = fixture.subscribeThread.mock.calls.find(
    ([input]) => input.threadId === threadId,
  );
  subscription?.[1]({
    kind: "snapshot",
    snapshotSequence: 14,
    projection: { thread: { id: threadId }, turnItems },
  } as OrchestrationV2ThreadStreamItem);
}

it("shows only the Commands for this conversation and subscribes to the selected output", async () => {
  const screen = await render(
    <AppAtomRegistryProvider>
      <AgentCommandsPanel threadId={primaryThreadId} environmentId={project.environmentId} />
    </AppAtomRegistryProvider>,
  );
  await expect.poll(() => fixture.subscribeThread).toHaveBeenCalledOnce();
  const build = command(primaryThreadId, 1, "bun run build");
  const test = command(primaryThreadId, 2, "bun run test");
  publishSnapshot(primaryThreadId, [build, test, command(otherThreadId, 3, "other command")]);
  const region = page.getByRole("region", { name: "Agent commands" });
  await expect.element(region.getByRole("button", { name: /bun run test/ })).toBeVisible();
  await expect.element(region.getByText("other command")).not.toBeInTheDocument();
  await expect.poll(() => fixture.subscribeOutput).toHaveBeenCalledOnce();
  const [input, onFrame] = fixture.subscribeOutput.mock.calls[0]!;
  expect(input).toEqual({ threadId: primaryThreadId, itemId: test.id });
  onFrame({ text: "Tests starting", running: true, truncated: false });
  await expect.element(region.getByText("Tests starting")).toBeVisible();
  await region.getByRole("button", { name: /bun run build/ }).click();
  await expect.poll(() => fixture.subscribeOutput.mock.calls.length).toBe(2);
  expect(fixture.subscribeOutput.mock.calls[1]?.[0]).toEqual({
    threadId: primaryThreadId,
    itemId: build.id,
  });
  expect(fixture.closeOutput).toHaveBeenCalledOnce();
  await screen.unmount();
  expect(fixture.closeThread).toHaveBeenCalledOnce();
  expect(fixture.closeOutput).toHaveBeenCalledTimes(2);
});

it("lists conversations from the same project and environment and releases streams on close", async () => {
  appAtomRegistry.set(readModelStateAtom, {
    projects: [],
    threadsHydrated: true,
    threads: [
      thread(primaryThreadId, "Server"),
      thread(otherThreadId, "Frontend"),
      thread(primaryThreadId, "Different machine", { environmentId: EnvironmentId.make("other") }),
      thread(ThreadId.make("other-project-thread"), "Different project", {
        projectId: ProjectId.make("other"),
      }),
    ],
  });
  await render(
    <AppAtomRegistryProvider>
      <DockAgentCommands project={project} />
    </AppAtomRegistryProvider>,
  );
  const trigger = page.getByRole("button", { name: "Agent commands" });
  expect(fixture.subscribeThread).not.toHaveBeenCalled();
  await trigger.click();
  const picker = page.getByRole("combobox", { name: "Conversation" });
  await picker.click();
  await expect
    .element(page.getByRole("option", { name: "Different machine" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: "Different project" }))
    .not.toBeInTheDocument();
  await page.getByRole("option", { name: "Frontend" }).click();
  await expect
    .poll(() => fixture.subscribeThread.mock.calls.at(-1)?.[0].threadId)
    .toBe(otherThreadId);
  publishSnapshot(otherThreadId, [command(otherThreadId, 3, "bun run frontend")]);
  const dialog = page.getByRole("dialog", { name: "Agent commands" });
  await expect.element(dialog.getByRole("button", { name: /bun run frontend/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
  expect(fixture.closeThread).toHaveBeenCalledTimes(2);
  expect(fixture.connect).toHaveBeenCalledWith(project.environmentId);
});

it("shows a background command once and opens output from the thread that owns it", async () => {
  const itemId = TurnItemId.make("background-command");
  appAtomRegistry.set(readModelStateAtom, {
    projects: [],
    threadsHydrated: true,
    threads: [
      thread(primaryThreadId, "Server", {
        pendingBackgroundTasks: [
          {
            kind: "command",
            taskId: "background-1",
            itemId,
            sourceThreadId: otherThreadId,
            command: "bun run dev",
          },
          { kind: "command", taskId: "background-2", command: "prepare assets" },
        ],
      }),
    ],
  });
  await render(
    <AppAtomRegistryProvider>
      <AgentCommandsPanel threadId={primaryThreadId} environmentId={project.environmentId} />
    </AppAtomRegistryProvider>,
  );
  const region = page.getByRole("region", { name: "Agent commands" });
  await expect.element(region.getByRole("button", { name: /bun run dev/ })).toBeVisible();
  await expect.poll(() => fixture.subscribeOutput).toHaveBeenCalledOnce();
  expect(fixture.subscribeOutput.mock.calls[0]?.[0]).toEqual({ threadId: otherThreadId, itemId });
  await region.getByRole("button", { name: /prepare assets/ }).click();
  await expect
    .element(region.getByText("The provider has not made output available for this command."))
    .toBeVisible();
  expect(fixture.subscribeOutput).toHaveBeenCalledOnce();
});
