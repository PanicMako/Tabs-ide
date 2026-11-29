import { CommandId, IDLE_COMPACTION_TEXT, MessageId, type ThreadId } from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { allowsWarmIdleCompaction, idleCompactionWindow } from "./IdleCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Beta. When a run finishes on a Claude instance set to compact before the
 * prompt cache expires, waits until shortly before the cache runs out and sends
 * `/compact` as a visible turn, so the next message does not pay to re-read a
 * long thread. The waits live in memory: a server restart drops any that were
 * still pending, and that thread simply is not compacted.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;

  const compactWhenDue = Effect.fn("IdleCompactionService.compactWhenDue")(
    function* (threadId: ThreadId) {
      // Re-read the latest executed run after each wait, including when a late
      // completion event displaced a timer for a newer run.
      while (true) {
        const candidate = yield* projections.getIdleCompactionCandidate(threadId);
        if (candidate === null) return;
        if (
          !allowsWarmIdleCompaction(
            yield* settings.getSettings,
            candidate.thread.providerInstanceId,
          )
        ) {
          return;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const window = idleCompactionWindow(candidate, nowMs);
        if (window === null) return;
        if (nowMs < window.startMs) {
          yield* Effect.sleep(Duration.millis(window.startMs - nowMs));
          continue;
        }

        const { runId } = window;
        yield* orchestrator.dispatchIdleCompaction(
          {
            type: "message.dispatch",
            // One compaction per completed run, even across duplicate events.
            commandId: CommandId.make(`server:idle-compact:${threadId}:${runId}`),
            messageId: MessageId.make(`idle-compact:${threadId}:${runId}`),
            threadId,
            text: IDLE_COMPACTION_TEXT,
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            dispatchMode: { type: "start_immediately" },
          },
          Effect.gen(function* () {
            const current = yield* projections.getIdleCompactionCandidate(threadId);
            if (
              current === null ||
              current.run.id !== runId ||
              current.run.activeAttemptId !== candidate.run.activeAttemptId ||
              current.providerThread.id !== candidate.providerThread.id ||
              current.providerThread.nativeThreadRef?.nativeId !==
                candidate.providerThread.nativeThreadRef?.nativeId ||
              current.providerThread.nativeConversationHeadRef?.nativeId !==
                candidate.providerThread.nativeConversationHeadRef?.nativeId ||
              !allowsWarmIdleCompaction(
                yield* settings.getSettings,
                current.thread.providerInstanceId,
              )
            )
              return false;
            const now = DateTime.toEpochMillis(yield* DateTime.now);
            const currentWindow = idleCompactionWindow(current, now);
            return currentWindow !== null && now >= currentWindow.startMs;
          }),
        );
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("idle compaction skipped", { threadId, cause })),
      ),
  );

  const start = Effect.fn("IdleCompactionService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(timers, event.threadId, compactWhenDue(event.threadId))
          : Effect.void,
      ),
    );
  });

  return { start };
});
