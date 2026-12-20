import {
  ChatAttachmentId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadLaunchInput,
  type PersistChatAttachmentsInput,
} from "@tabs/contracts";
import { expect, it, vi } from "vitest";
import { launchModelBatch, toggleModelTarget } from "./multipleModelSend.ts";

const a = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt",
  options: [{ id: "effort", value: "high" }],
};
const b = { instanceId: ProviderInstanceId.make("work"), model: "gpt" };
const image = {
  type: "image" as const,
  mimeType: "image/png",
  name: "chart.png",
  sizeBytes: 1,
  dataUrl: "data:image/png;base64,AA==",
};
function fixture() {
  let serial = 0;
  const batch: Parameters<typeof launchModelBatch>[1] = {
    scope: "laptop/draft",
    projectId: ProjectId.make("p"),
    runtimeMode: "full-access",
    interactionMode: "default",
    baseRef: "feature",
    repositoryPaths: ["ui"],
    attachments: [image],
    attachmentKeys: ["photo"],
    targets: [
      { selection: a, text: "one", title: "Personal · Compare" },
      { selection: b, text: "two", title: "Work · Compare" },
    ],
    retries: [],
    newIds: () => ({
      threadId: ThreadId.make("thread-" + ++serial),
      commandId: CommandId.make("cmd-" + serial),
      messageId: MessageId.make("m-" + serial),
    }),
  };
  const persistChatAttachments = vi.fn(async ({ threadId }: PersistChatAttachmentsInput) => ({
    attachments: [{ ...image, id: ChatAttachmentId.make("photo-" + threadId) }],
  }));
  const launchThread = vi.fn(async (input: OrchestrationV2ThreadLaunchInput) => ({
    threadId: input.threadId!,
  }));
  return {
    batch,
    persistChatAttachments,
    launchThread,
    api: { assets: { persistChatAttachments }, orchestration: { launchThread } },
  };
}

it("keeps identical models on different accounts and toggles by instance and slug", () => {
  expect(toggleModelTarget([], a, b)).toEqual([a, b]);
  expect(toggleModelTarget([a, b], a, { ...a, options: [] })).toEqual([b]);
  expect(toggleModelTarget([a, b], a, { ...b, model: "mini" })).toHaveLength(3);
  expect(toggleModelTarget([], a, a)).toEqual([]);
});

it("isolates repository setup, messages and uploads, preserving target-specific text and traits", async () => {
  const { batch, api, launchThread, persistChatAttachments } = fixture();
  const receipt = await launchModelBatch(api, {
    ...batch,
    targets: [...batch.targets, ...batch.targets],
  });
  expect(receipt).toEqual({ launched: ["thread-1", "thread-2"], failed: [] });
  expect(persistChatAttachments).toHaveBeenCalledTimes(2);
  expect(launchThread.mock.calls.map(([input]) => input)).toMatchObject(
    batch.targets.map(({ selection, text }, i) => ({
      threadId: "thread-" + (i + 1),
      commandId: "cmd-" + (i + 1),
      modelSelection: selection,
      workspaceStrategy: { type: "worktree", baseRef: "feature", repositoryPaths: ["ui"] },
      initialMessage: {
        messageId: "m-" + (i + 1),
        text,
        attachments: [{ id: "photo-thread-" + (i + 1) }],
      },
    })),
  );
});

it("an unacknowledged launch can be retried without recreating a sibling or allocating new IDs", async () => {
  const { batch, api, launchThread } = fixture();
  launchThread.mockRejectedValueOnce(new Error("lost response"));
  const first = await launchModelBatch(api, batch);
  expect(first.launched).toEqual(["thread-2"]);
  const retry = {
    ...batch,
    targets: batch.targets.slice(0, 1),
    retries: first.failed.map((f) => f.retry),
  };
  expect((await launchModelBatch(api, retry)).launched).toEqual(["thread-1"]);
  expect(launchThread.mock.calls[2]).toEqual(launchThread.mock.calls[0]);
  for (const delta of [
    { scope: "desktop/draft" },
    { baseRef: "other" },
    { attachmentKeys: ["different"] },
    { targets: [{ selection: a, text: "new", title: "New" }] },
  ]) {
    const result = await launchModelBatch(api, { ...retry, ...delta });
    expect(result.launched[0]).not.toEqual("thread-1");
  }
});

it("never downgrades to root or sends with a missing attachment", async () => {
  const { batch, api, launchThread, persistChatAttachments } = fixture();
  await expect(launchModelBatch(api, { ...batch, baseRef: " " })).rejects.toThrow("worktree base");
  await expect(launchModelBatch(api, { ...batch, attachmentKeys: [] })).rejects.toThrow("Reattach");
  persistChatAttachments
    .mockResolvedValueOnce({ attachments: [] })
    .mockRejectedValueOnce(new Error("offline"));
  const result = await launchModelBatch(api, batch);
  expect(result.failed.map((f) => f.retry.selection)).toEqual([a, b]);
  expect(launchThread).not.toHaveBeenCalled();
});
