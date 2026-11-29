import { CommandId, MessageId, ProjectId, ThreadId, type NativeApi } from "@tabs/contracts";
import { describe, expect, it, vi } from "vitest";
import { makeAppModelSelection } from "../modelSelection";
import { sendT3WorkerMessage } from "./t3WorkerThread";

const input = {
  commandId: CommandId.make("command"),
  threadId: ThreadId.make("thread"),
  projectId: ProjectId.make("remote-project"),
  title: "Add a test",
  modelSelection: makeAppModelSelection("codex", "gpt-5.5"),
  runtimeMode: "full-access",
  interactionMode: "default",
  initialMessage: { messageId: MessageId.make("message"), text: "Add a test", attachments: [] },
} as const;

function fixture(isRepo = true, refName: string | null = "main") {
  const projection = { thread: { id: input.threadId } };
  const refreshStatus = vi.fn(async () => ({ isRepo, refName }));
  const launchThread = vi.fn(async () => ({ projection }));
  const dispatchCommand = vi.fn(async () => ({ sequence: 1 }));
  const api = { orchestration: { launchThread, dispatchCommand }, vcs: { refreshStatus } };
  return {
    api: api as unknown as NativeApi,
    refreshStatus,
    launchThread,
    dispatchCommand,
    projection,
  };
}

describe("stock T3 sends", () => {
  it.each([
    [true, "main", { type: "worktree", baseRef: "main", branch: "t3/thread" }],
    [true, null, { type: "worktree", baseRef: "HEAD", branch: "t3/thread" }],
    [false, null, { type: "root" }],
  ] as const)(
    "launches the prompt in the remote workspace (repo %s, ref %s)",
    async (isRepo, refName, workspaceStrategy) => {
      const { api, refreshStatus, launchThread, dispatchCommand, projection } = fixture(
        isRepo,
        refName,
      );
      await expect(sendT3WorkerMessage(api, input, "/remote/repo", null)).resolves.toBe(projection);
      expect(refreshStatus).toHaveBeenCalledExactlyOnceWith({ cwd: "/remote/repo" });
      expect(launchThread).toHaveBeenCalledExactlyOnceWith({ ...input, workspaceStrategy });
      expect(dispatchCommand).not.toHaveBeenCalled();
    },
  );

  it("does not send from a remote Git project's main checkout", async () => {
    const { api, dispatchCommand, launchThread } = fixture();
    await expect(
      sendT3WorkerMessage(api, input, "/remote/repo", { worktreePath: null }),
    ).rejects.toThrow("isolated branch");
    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(launchThread).not.toHaveBeenCalled();
  });

  it("sends an immediate follow-up to the existing remote worktree", async () => {
    const { api, dispatchCommand, refreshStatus } = fixture();
    await sendT3WorkerMessage(api, input, "/remote/repo", { worktreePath: "/remote/worktree" });
    expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "message.dispatch",
        threadId: input.threadId,
        messageId: input.initialMessage.messageId,
        text: input.initialMessage.text,
        dispatchMode: { type: "start_immediately" },
      }),
    );
    expect(refreshStatus).not.toHaveBeenCalled();
  });
});
