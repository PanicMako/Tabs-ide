import type {
  MessageId,
  NativeApi,
  OrchestrationV2ThreadLaunchInput,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ThreadId,
} from "@tabs/contracts";

async function t3WorkerWorkspace(
  vcs: NativeApi["vcs"],
  cwd: string,
  threadId: ThreadId,
): Promise<OrchestrationV2ThreadLaunchWorkspaceStrategy | "unborn"> {
  const status = await vcs.refreshStatus({ cwd });
  if (!status.isRepo) return { type: "root" };
  if (status.refName !== null) {
    // Stock T3 reports the name of an unborn HEAD in status but omits it from the ref list.
    const { isRepo, refs } = await vcs.listRefs({
      cwd,
      query: status.refName,
      refKind: "local",
      refresh: true,
      limit: 1,
    });
    if (!isRepo) throw new Error("The T3 project's Git checkout changed. Try again.");
    if (!refs.some((ref) => ref.name === status.refName)) return "unborn";
  }
  return {
    type: "worktree",
    baseRef: status.refName ?? "HEAD",
    branch: `t3/${threadId}`,
  };
}

export const T3_ACTIVE_RUN_MESSAGE =
  "Wait for this T3 run to finish before sending another message.";
export const T3_UNBORN_CHECKOUT_CONFIRMATION =
  "This branch has no commits, so T3 cannot create an isolated worktree. Run in the existing checkout? The agent will have access to its uncommitted files.";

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
  confirmUnbornCheckout: () => Promise<boolean>,
) {
  let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy = { type: "root" };
  if (!existingThread?.worktreePath) {
    const workspace = await t3WorkerWorkspace(api.vcs, projectCwd, input.threadId);
    if (workspace === "unborn") {
      if (!(await confirmUnbornCheckout())) return undefined;
    } else {
      workspaceStrategy = workspace;
    }
  }
  if (existingThread === null) {
    const launched = await api.orchestration.launchThread({
      ...input,
      workspaceStrategy,
    });
    return launched.projection;
  }

  if (!existingThread.worktreePath && workspaceStrategy.type === "worktree") {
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
