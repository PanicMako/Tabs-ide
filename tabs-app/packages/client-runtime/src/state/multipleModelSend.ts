import type {
  CommandId,
  MessageId,
  ModelSelection,
  OrchestrationV2ThreadLaunchInput,
  PersistChatAttachmentsInput,
  PersistChatAttachmentsResult,
  ThreadId,
  UploadChatAttachment,
} from "@tabs/contracts";

export function sameModelTarget(a: ModelSelection, b: ModelSelection): boolean {
  return a.instanceId === b.instanceId && a.model === b.model;
}

/** An empty result or a single remaining choice returns the composer to single-model mode. */
export function toggleModelTarget(
  current: readonly ModelSelection[],
  active: ModelSelection,
  target: ModelSelection,
): readonly ModelSelection[] {
  const choices = current.length ? current : [active];
  if (!choices.some((selection) => sameModelTarget(selection, target))) return [...choices, target];
  return choices.filter((selection) => !sameModelTarget(selection, target));
}

interface LaunchIds {
  readonly commandId: CommandId;
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
}

export interface ModelRetry {
  readonly key: string;
  readonly ids: LaunchIds;
  readonly selection: ModelSelection;
}

interface ModelBatch {
  readonly scope: string;
  readonly projectId: OrchestrationV2ThreadLaunchInput["projectId"];
  readonly runtimeMode: OrchestrationV2ThreadLaunchInput["runtimeMode"];
  readonly interactionMode: OrchestrationV2ThreadLaunchInput["interactionMode"];
  readonly baseRef: string;
  readonly repositoryPaths: readonly string[];
  readonly attachments: readonly UploadChatAttachment[];
  readonly attachmentKeys: readonly string[];
  readonly targets: readonly { selection: ModelSelection; text: string; title: string }[];
  readonly retries: readonly ModelRetry[];
  readonly newIds: () => LaunchIds;
}

type ModelLaunchClient = {
  readonly assets: {
    persistChatAttachments(
      input: PersistChatAttachmentsInput,
    ): Promise<PersistChatAttachmentsResult>;
  };
  readonly orchestration: {
    launchThread(input: OrchestrationV2ThreadLaunchInput): Promise<{ readonly threadId: ThreadId }>;
  };
};

/**
 * Each target owns its worktree, attachment claims and command receipt. A lost response can
 * be retried with the same IDs. Never carry them to a different draft, payload or machine.
 */
export async function launchModelBatch(api: ModelLaunchClient, batch: ModelBatch) {
  const baseRef = batch.baseRef.trim();
  if (!baseRef) throw new Error("Choose a worktree base before sending.");
  if (batch.attachmentKeys.length !== batch.attachments.length)
    throw new Error("Reattach missing files before sending.");
  const targets = batch.targets.filter(
    ({ selection }, i, all) =>
      all.findIndex((entry) => sameModelTarget(entry.selection, selection)) === i,
  );
  if (!targets.length) throw new Error("Select a model before sending.");
  const workspaceStrategy = {
    type: "worktree" as const,
    baseRef,
    repositoryPaths: batch.repositoryPaths,
  };
  const { projectId, runtimeMode, interactionMode } = batch;
  const prepared = targets.map(({ selection, text, title }) => {
    const key = JSON.stringify([
      batch.scope,
      projectId,
      workspaceStrategy,
      runtimeMode,
      interactionMode,
      selection,
      text,
      batch.attachmentKeys,
    ]);
    const ids = batch.retries.find((retry) => retry.key === key)?.ids ?? batch.newIds();
    return { title, text, retry: { key, ids, selection } };
  });
  const results = await Promise.allSettled(
    prepared.map(async ({ text, retry, title }) => {
      const { threadId, messageId, commandId } = retry.ids;
      const attachments =
        batch.attachments.length === 0
          ? []
          : (
              await api.assets.persistChatAttachments({
                threadId,
                messageId,
                attachments: batch.attachments,
              })
            ).attachments;
      if (attachments.length !== batch.attachments.length)
        throw new Error("Attachment upload did not finish.");
      const started = await api.orchestration.launchThread({
        commandId,
        threadId,
        projectId,
        title,
        runtimeMode,
        interactionMode,
        workspaceStrategy,
        modelSelection: retry.selection,
        initialMessage: { messageId, text, attachments },
      });
      return started.threadId;
    }),
  );
  return {
    launched: results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
    failed: results.flatMap((result, index) =>
      result.status === "rejected"
        ? [{ retry: prepared[index]!.retry, error: result.reason as unknown }]
        : [],
    ),
  };
}
