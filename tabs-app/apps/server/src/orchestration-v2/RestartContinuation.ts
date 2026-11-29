import { runRanAfter } from "@tabs/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@tabs/shared/projectSettings";
import {
  CommandId,
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  MessageId,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ProjectionRuntimeRecoveryState } from "./ProjectionStore.ts";

import * as ServerSettings from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./Orchestrator.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import {
  awaitingProviderThreadId,
  awaitsRestartCancelledWork,
  cancelledBeforeStart,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  isRestartContinuationSource,
  isRestartNoteSource,
  restartCancelledBackgroundWorkNote,
  restartContinuationNote,
  restartContinuationThreadBlocked,
} from "./RestartBackgroundNote.ts";

export const CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

// A turn that keeps crashing the server would otherwise restart it forever.
const MAX_CONTINUATION_CHAIN = 3;
const CONTINUATION_LOOP_WINDOW_MS = 5 * 60 * 1_000;

function exceededRestartLimit(
  source: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  processLossCount: number | undefined,
): boolean {
  if (processLossCount !== undefined) return processLossCount > MAX_CONTINUATION_CHAIN;

  // Requests saved by older servers lack a cause. Preserve their short retry limit.
  let chainLength = 0;
  const sourceTime = source.completedAt ?? source.requestedAt;
  const loopWindowStart =
    sourceTime === undefined
      ? Number.NEGATIVE_INFINITY
      : DateTime.toEpochMillis(sourceTime) - CONTINUATION_LOOP_WINDOW_MS;
  for (
    let run: OrchestrationV2Run | undefined = source;
    run?.restartContinuationOfRunId !== undefined && chainLength < MAX_CONTINUATION_CHAIN;
    run = runs.find((candidate) => candidate.id === run?.restartContinuationOfRunId)
  ) {
    if (
      run.requestedAt !== undefined &&
      DateTime.toEpochMillis(run.requestedAt) < loopWindowStart
    ) {
      break;
    }
    chainLength += 1;
  }
  return chainLength >= MAX_CONTINUATION_CHAIN;
}

function restartContinuationBlocked(
  projection: Pick<ProjectionRuntimeRecoveryState, "thread" | "runtimeRequests" | "providerTurns">,
  source: OrchestrationV2Run,
  secretRequests: ProjectionRuntimeRecoveryState["turnItems"],
  now: DateTime.Utc,
  settled: boolean,
): boolean {
  if (restartContinuationThreadBlocked(projection.thread, now)) return true;
  const turn = latestProviderTurnForAttempt(projection.providerTurns, source.activeAttemptId);
  if (
    (!settled && turn?.status === "completed") ||
    turn?.status === "failed" ||
    turn?.status === "interrupted"
  ) {
    return true;
  }
  if (
    projection.runtimeRequests.some(
      (request) =>
        request.kind !== "dynamic_tool_call" &&
        request.kind !== "auth_refresh" &&
        request.responseCapability.type !== "message" &&
        (request.status === "pending" ||
          ((request.status === "expired" || request.status === "cancelled") &&
            request.responseCapability.type === "not_resumable" &&
            turn !== undefined &&
            request.providerTurnId === turn.id)),
    )
  ) {
    return true;
  }
  return secretRequests.some(
    (item) =>
      item.type === "secret_request" &&
      item.runId === source.id &&
      (item.secretStatus === "pending" ||
        (item.secretStatus === "cancelled" &&
          item.completedAt != null &&
          source.completedAt != null &&
          DateTime.Equivalence(item.completedAt, source.completedAt))),
  );
}

/**
 * Resume an unfinished root or report lost background work the provider was awaiting.
 * Dev servers, ordinary monitors and app-owned delegates need no automatic wake.
 */
export function restartContinuationRun(
  projection: Pick<
    ProjectionRuntimeRecoveryState,
    | "thread"
    | "runs"
    | "providerThreads"
    | "providerSessions"
    | "providerTurns"
    | "runtimeRequests"
    | "turnItems"
  >,
  now: DateTime.Utc,
): OrchestrationV2Run | undefined {
  // Queued runs never started; recovery holds them behind the cut run.
  const run = projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, candidate) =>
      candidate.status !== "queued" &&
      !cancelledBeforeStart(candidate) &&
      (!latest || runRanAfter(candidate, latest))
        ? candidate
        : latest,
    undefined,
  );
  if (!run) return;
  const preparedContinuation =
    run.status === "starting" && run.restartContinuationOfRunId !== undefined;
  const settled = run.status === "completed" || run.status === "waiting";
  if (run.status !== "running" && !preparedContinuation && !settled) return;
  if (restartContinuationBlocked(projection, run, projection.turnItems, now, settled)) return;
  const liveTurnRequired = !preparedContinuation && !settled;
  if (projection.thread.providerInstanceId !== run.providerInstanceId) return;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === run.providerThreadId,
  );
  if (
    !providerThread ||
    providerThread.appThreadId !== projection.thread.id ||
    providerThread.ownerNodeId !== null ||
    providerThread.providerInstanceId !== run.providerInstanceId ||
    providerThread.nativeThreadRef?.nativeId == null ||
    providerThread.nativeThreadRef.strength !== "strong" ||
    providerThread.nativeThreadRef.driver !== providerThread.driver ||
    (liveTurnRequired && providerThread.status !== "active") ||
    providerThread.status === "closed" ||
    providerThread.status === "archived"
  )
    return;
  const session = projection.providerSessions.find(
    (candidate) => candidate.id === providerThread.providerSessionId,
  );
  // Most adapters keep a live session "ready" through its turns, so only a
  // stopped or failed session rules out a live turn.
  if (
    session === undefined ||
    session.providerInstanceId !== run.providerInstanceId ||
    session.driver !== providerThread.driver ||
    (!preparedContinuation && (session.status === "stopped" || session.status === "error"))
  )
    return;
  if (settled) {
    const awaitedItem = projection.turnItems.some((item) => {
      if (
        !isOrchestrationV2WorkActive(item.status) ||
        (item.type === "subagent" && item.origin === "app_owned" && item.childThreadId !== null) ||
        awaitingProviderThreadId(item, projection.runs) !== providerThread.id
      ) {
        return false;
      }
      const work = cancelledTurnItemWork(item);
      return work !== undefined && awaitsRestartCancelledWork(work);
    });
    const awaitedRosterTask = providerThread.pendingBackgroundTasks?.some((task) =>
      awaitsRestartCancelledWork(cancelledRosterTaskWork(task)),
    );
    return awaitedItem || awaitedRosterTask ? run : undefined;
  }
  if (
    liveTurnRequired &&
    !projection.providerTurns.some(
      (turn) =>
        turn.providerThreadId === providerThread.id &&
        turn.runAttemptId === run.activeAttemptId &&
        turn.status === "running",
    )
  )
    return;
  return run;
}

export const continueRestartedRun = Effect.fn("RestartContinuation.continueRestartedRun")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly sourceRunId: RunId;
    readonly processLossCount?: number | undefined;
  }) {
    const settings = yield* ServerSettings.ServerSettingsService;
    const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!enabled) return;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const messageId = MessageId.make(`message:restart-continuation:${input.sourceRunId}`);
    const projection = yield* threads.getThreadRecords(
      input.threadId,
      ["messages", "runs", "providerTurns", "attempts", "runtimeRequests"],
      { messageIds: [messageId] },
    );
    if (
      !resolveProjectSettings(enabled, projection.thread.projectId).settings
        .continueThreadsAfterServerUpdate
    )
      return;
    if (projection.messages.some((message) => message.id === messageId)) return;
    const source = projection.runs.find((run) => run.id === input.sourceRunId);
    if (!source || !isRestartContinuationSource(source, projection.providerTurns)) return;
    // New work takes precedence after reconciliation. Queued runs and
    // messages cancelled before execution do not supersede the cut turn.
    if (
      projection.runs.some(
        (run) =>
          run.id !== source.id &&
          run.status !== "queued" &&
          !cancelledBeforeStart(run) &&
          runRanAfter(run, source),
      )
    )
      return;
    if (projection.thread.providerInstanceId !== source.providerInstanceId) return;
    if (exceededRestartLimit(source, projection.runs, input.processLossCount)) {
      yield* Effect.logWarning("Not continuing a run restarted too many times in a row", {
        threadId: input.threadId,
        sourceRunId: input.sourceRunId,
      });
      return;
    }
    const sourceRecords = yield* threads.getThreadRecords(
      input.threadId,
      ["messages", "turnItems"],
      {
        messageIds: [source.userMessageId],
        turnItemRunIds: [source.id],
        turnItemTypes: ["run_interrupt_request", "secret_request"],
      },
    );
    if (
      restartContinuationBlocked(
        projection,
        source,
        sourceRecords.turnItems,
        yield* DateTime.now,
        isRestartNoteSource(source, projection.providerTurns),
      )
    ) {
      return;
    }
    // The user asked this run to stop before the restart cut it.
    if (
      sourceRecords.turnItems.some(
        (item) => item.runId === source.id && item.type === "run_interrupt_request",
      )
    )
      return;
    const sourceMessage = sourceRecords.messages.find(
      (message) => message.id === source.userMessageId,
    );
    if (sourceMessage !== undefined && isNativeMaintenanceCommand(sourceMessage)) return;
    const note = restartContinuationNote(
      source,
      projection.runs,
      projection.providerTurns,
      projection.attempts,
    );
    const noteText =
      note.work.length === 0 ? undefined : restartCancelledBackgroundWorkNote(note.work);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:restart-continuation:${input.sourceRunId}`),
      threadId: input.threadId,
      messageId,
      text:
        noteText === undefined
          ? CONTINUE_PROMPT
          : note.settled
            ? noteText
            : `${noteText}\n\n${CONTINUE_PROMPT}`,
      attachments: [],
      modelSelection: source.modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
      restartContinuationOfRunId: input.sourceRunId,
    });
  },
  // A delegated child this declined to continue still owes its parent a
  // result. Once a continuation run exists this is a no-op; that run settles it.
  (effect, input) =>
    effect.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* threads.recoverDelegatedTask(input.threadId, input.sourceRunId);
        }),
      ),
    ),
);
