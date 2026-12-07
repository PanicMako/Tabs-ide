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

function fixture(isRepo = true, refName: string | null = "main", hasCommit = true) {
  const projection = { thread: { id: input.threadId } };
  const refreshStatus = vi.fn(async () => ({ isRepo, refName }));
  const listRefs = vi.fn(async () => ({
    isRepo,
    refs: hasCommit && refName !== null ? [{ name: refName, current: true }] : [],
  }));
  const launchThread = vi.fn(async () => ({ projection }));
  const dispatchCommand = vi.fn(async () => ({ sequence: 1 }));
  const api = {
    orchestration: { launchThread, dispatchCommand },
    vcs: { refreshStatus, listRefs },
  };
  return {
    api: api as unknown as NativeApi,
    refreshStatus,
    listRefs,
    confirm: vi.fn(async () => true),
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
      const { api, refreshStatus, listRefs, launchThread, dispatchCommand, projection, confirm } =
        fixture(isRepo, refName);
      await expect(sendT3WorkerMessage(api, input, "/remote/repo", null, confirm)).resolves.toBe(
        projection,
      );
      expect(refreshStatus).toHaveBeenCalledExactlyOnceWith({ cwd: "/remote/repo" });
      expect(listRefs).toHaveBeenCalledTimes(isRepo && refName !== null ? 1 : 0);
      expect(launchThread).toHaveBeenCalledExactlyOnceWith({ ...input, workspaceStrategy });
      expect(dispatchCommand).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("does not send from a remote Git project's main checkout", async () => {
    const { api, dispatchCommand, launchThread, confirm } = fixture();
    await expect(
      sendT3WorkerMessage(api, input, "/remote/repo", { worktreePath: null }, confirm),
    ).rejects.toThrow("isolated branch");
    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(launchThread).not.toHaveBeenCalled();
  });

  it("opens an unborn Git checkout only with explicit confirmation", async () => {
    const { api, confirm, launchThread, dispatchCommand, listRefs, projection } = fixture(
      true,
      "master",
      false,
    );
    confirm.mockResolvedValueOnce(false);
    await expect(
      sendT3WorkerMessage(api, input, "/remote/repo", null, confirm),
    ).resolves.toBeUndefined();
    expect(launchThread).not.toHaveBeenCalled();
    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(listRefs).toHaveBeenCalledWith({
      cwd: "/remote/repo",
      query: "master",
      refKind: "local",
      refresh: true,
      limit: 1,
    });

    await expect(sendT3WorkerMessage(api, input, "/remote/repo", null, confirm)).resolves.toBe(
      projection,
    );
    expect(launchThread).toHaveBeenCalledExactlyOnceWith({
      ...input,
      workspaceStrategy: { type: "root" },
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("allows a confirmed follow-up in the unborn checkout", async () => {
    const { api, confirm, launchThread, dispatchCommand } = fixture(true, "master", false);
    const existingThread = { worktreePath: null };
    confirm.mockResolvedValueOnce(false);
    await expect(
      sendT3WorkerMessage(api, input, "/remote/repo", existingThread, confirm),
    ).resolves.toBeUndefined();
    expect(dispatchCommand).not.toHaveBeenCalled();

    await expect(
      sendT3WorkerMessage(api, input, "/remote/repo", existingThread, confirm),
    ).resolves.toBeNull();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(dispatchCommand).toHaveBeenCalledOnce();
    expect(launchThread).not.toHaveBeenCalled();
  });

  it("sends an immediate follow-up to the existing remote worktree", async () => {
    const { api, dispatchCommand, refreshStatus, confirm } = fixture();
    await sendT3WorkerMessage(
      api,
      input,
      "/remote/repo",
      { worktreePath: "/remote/worktree" },
      confirm,
    );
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
