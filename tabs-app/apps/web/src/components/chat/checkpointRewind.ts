import type {
  CommandId,
  EnvironmentApi,
  MessageId,
  OrchestrationV2Checkpoint,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@tabs/contracts";
import { create } from "zustand";
import type { ChatAttachment } from "../../types";

export const useCheckpointRewindPending = create<ReadonlySet<string>>(() => new Set());

export function beginCheckpointRewind(key: string) {
  const pending = useCheckpointRewindPending.getState();
  if (pending.has(key)) return false;
  useCheckpointRewindPending.setState(new Set(pending).add(key), true);
  return true;
}

export function finishCheckpointRewind(key: string) {
  const pending = new Set(useCheckpointRewindPending.getState());
  pending.delete(key);
  useCheckpointRewindPending.setState(pending, true);
}

interface RewindTarget {
  readonly checkpoint: OrchestrationV2Checkpoint;
  readonly run: OrchestrationV2Run;
}

function isSettled(run: OrchestrationV2Run): boolean {
  return (
    run.status === "completed" ||
    run.status === "interrupted" ||
    run.status === "failed" ||
    run.status === "cancelled"
  );
}

export function checkpointRewindTargets(
  projection: OrchestrationV2ThreadProjection | null,
): Map<MessageId, RewindTarget> {
  const targets = new Map<MessageId, RewindTarget>();
  if (!projection) return targets;

  const { thread, runs, providerThreads, providerSessions, providerTurns, checkpointScopes } =
    projection;
  const provider = providerThreads.find((record) => record.id === thread.activeProviderThreadId);
  if (
    !provider?.providerSessionId ||
    provider.providerInstanceId !== thread.modelSelection.instanceId
  )
    return targets;
  const capabilities = providerSessions.find((session) => session.id === provider.providerSessionId)
    ?.capabilities.threads;
  if (capabilities?.canRollbackThread === false) return targets;

  const rootScopeIds = new Set(
    checkpointScopes
      .filter((scope) => scope.kind === "root_run" && scope.advancesAppRunCount)
      .map((scope) => scope.id),
  );
  const checkpoints = new Map<number, OrchestrationV2Checkpoint>();
  for (const checkpoint of projection.checkpoints) {
    if (checkpoint.status === "stale" || !rootScopeIds.has(checkpoint.scopeId)) continue;
    if (checkpoint.appRunOrdinal === null && checkpoint.ordinalWithinScope !== 0) continue;
    checkpoints.set(checkpoint.appRunOrdinal ?? 0, checkpoint);
  }
  const providerAttempts = new Set(
    providerTurns
      .filter((turn) => turn.providerThreadId === provider.id)
      .map((turn) => turn.runAttemptId),
  );
  const providerTurnIds = new Set(
    providerTurns.filter((turn) => turn.providerThreadId === provider.id).map((turn) => turn.id),
  );
  const attemptProviderTurnIds = new Map(
    projection.attempts.map((attempt) => [attempt.id, attempt.providerTurnId]),
  );
  let previous: OrchestrationV2Run | undefined;
  for (const run of runs
    .filter(isSettled)
    .toSorted((left, right) => left.ordinal - right.ordinal)) {
    if (run.startedAt === null && run.providerThreadId === null) continue;
    const previousTurn = previous?.activeAttemptId
      ? attemptProviderTurnIds.get(previous.activeAttemptId)
      : undefined;
    const previousBelongsToProvider =
      previous === undefined ||
      (previous.activeAttemptId !== null && providerAttempts.has(previous.activeAttemptId)) ||
      (previousTurn != null && providerTurnIds.has(previousTurn));
    const checkpoint = checkpoints.get(previous?.ordinal ?? 0);
    if (checkpoint && previousBelongsToProvider && run.providerThreadId === provider.id) {
      targets.set(run.userMessageId, { checkpoint, run });
    }
    previous = run;
  }
  return targets;
}

export function canRestoreCheckpointFiles(
  checkpoint: OrchestrationV2Checkpoint,
  projection: OrchestrationV2ThreadProjection,
) {
  if (checkpoint.status !== "ready" || !projection.thread.worktreePath) return false;
  if (checkpoint.repositories?.length) return true;
  return projection.checkpointScopes.some(
    (scope) => scope.id === checkpoint.scopeId && scope.cwd === projection.thread.worktreePath,
  );
}

export async function loadRewindAttachments(
  assets: EnvironmentApi["assets"],
  attachments: readonly ChatAttachment[],
) {
  return Promise.all(
    attachments.map(async (attachment) => {
      const { relativeUrl } = await assets.createUrl({
        resource: {
          _tag: "attachment",
          attachmentId: attachment.id,
          fileName: attachment.name,
          mimeType: attachment.mimeType,
          disposition: "inline",
        },
      });
      const response = await fetch(relativeUrl);
      if (!response.ok) throw new Error(`Could not restore attachment "${attachment.name}".`);
      const file = new File([await response.blob()], attachment.name, {
        type: attachment.mimeType,
      });
      return { ...attachment, file };
    }),
  );
}

export function waitForCheckpointRewind(input: {
  readonly api: Pick<EnvironmentApi["orchestration"], "dispatchCommand" | "subscribeThread">;
  readonly threadId: ThreadId;
  readonly target: RewindTarget;
  readonly requestId: CommandId;
  readonly restoreFiles: boolean;
}): Promise<void> {
  const { api, threadId, target, requestId, restoreFiles } = input;
  return new Promise((resolve, reject) => {
    let accepted = false;
    let lastKnownRequest: CommandId | undefined;
    let pending: boolean | undefined;
    let failure: string | undefined;
    let rolledBack = false;
    let completed = false;
    let settled = false;
    let unsubscribe = () => {};
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      if (error) reject(error);
      else resolve();
    };
    const inspect = () => {
      if (failure !== undefined) {
        finish(new Error(failure));
        return;
      }
      completed ||=
        lastKnownRequest === requestId &&
        (pending === false || (pending === undefined && rolledBack));
      if (accepted && completed) finish();
    };
    const timeout = setTimeout(
      () =>
        finish(
          new Error(
            "Timed out waiting for the thread to rewind. Check the thread before retrying.",
          ),
        ),
      120_000,
    );
    const observeThread = (thread: OrchestrationV2ThreadProjection["thread"]) => {
      if (!completed && lastKnownRequest === requestId && thread.rollbackRequestId !== requestId) {
        failure = "Another rewind replaced this request.";
      }
      if (thread.rollbackFailure?.requestId === requestId) failure = thread.rollbackFailure.message;
      lastKnownRequest = thread.rollbackRequestId;
      pending = thread.rollbackPending;
    };
    try {
      unsubscribe = api.subscribeThread({ threadId, acceptBoundedSnapshot: true }, (item) => {
        if (item.kind === "snapshot") {
          observeThread(item.projection.thread);
          rolledBack = item.projection.runs.some(
            (run) => run.id === target.run.id && run.status === "rolled_back",
          );
        } else if (item.kind === "event") {
          const event = item.event;
          if (event.type === "thread.metadata-updated") observeThread(event.payload);
          if (event.type === "run.updated" && event.payload.id === target.run.id) {
            rolledBack = event.payload.status === "rolled_back";
          }
        }
        inspect();
      });
      if (settled) unsubscribe();
      void api
        .dispatchCommand({
          type: "checkpoint.rollback",
          commandId: requestId,
          threadId,
          scopeId: target.checkpoint.scopeId,
          checkpointId: target.checkpoint.id,
          restoreFiles,
        })
        .then(
          () => {
            accepted = true;
            inspect();
          },
          (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
        );
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
