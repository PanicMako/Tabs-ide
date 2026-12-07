import type {
  MessageId,
  NativeApi,
  OrchestrationV2ThreadLaunchInput,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ThreadId,
} from "@tabs/contracts";

function t3WorkerWorkspace(
  status: { isRepo: boolean; refName: string | null },
  threadId: ThreadId,
): OrchestrationV2ThreadLaunchWorkspaceStrategy {
  if (!status.isRepo) return { type: "root" };
  return {
    type: "worktree",
    baseRef: status.refName ?? "HEAD",
    branch: `t3/${threadId}`,
  };
}

export const T3_ACTIVE_RUN_MESSAGE =
  "Wait for this T3 run to finish before sending another message.";

export async function sendT3WorkerMessage(
  api: Pick<NativeApi, "orchestration" | "vcs">,
  input: Omit<
    OrchestrationV2ThreadLaunchInput,
    "threadId" | "initialMessage" | "workspaceStrategy"
  > & {
    threadId: ThreadId;
    initialMessage: NonNullable<OrchestrationV2ThreadLaunchInput["initialMessage"]> & {
      messageId: MessageId;
    };
  },
  projectCwd: string,
  existingThread: { worktreePath: string | null } | null,
) {
  if (existingThread === null) {
    const status = await api.vcs.refreshStatus({ cwd: projectCwd });
    const launched = await api.orchestration.launchThread({
      ...input,
      workspaceStrategy: t3WorkerWorkspace(status, input.threadId),
    });
    return launched.projection;
  }

  if (!existingThread.worktreePath && (await api.vcs.refreshStatus({ cwd: projectCwd })).isRepo) {
    throw new Error("Start a new T3 conversation to work on an isolated branch for this project.");
  }

  const { messageId, text, attachments } = input.initialMessage;
  await api.orchestration.dispatchCommand({
    type: "message.dispatch",
    commandId: input.commandId,
    createdBy: "user",
    creationSource: "web",
    threadId: input.threadId,
    messageId,
    text,
    modelSelection: input.modelSelection,
    attachments,
    dispatchMode: { type: "start_immediately" },
  });
  return null;
}
