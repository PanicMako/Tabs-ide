import { randomUUID } from "node:crypto";
import {
  CommandId,
  isOrchestrationV2WorkActive,
  OrchestrationV2StopSubagentError,
  type OrchestrationV2StopSubagentInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { EffectOutboxV2 } from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { sameSubagentStart } from "./SubagentStopIdentity.ts";

const stopMessages = {
  "not-running": "The subagent is no longer running.",
  unsupported: "This subagent cannot be stopped individually.",
  unavailable: "The owning subagent session is unavailable.",
  pending: "Stop was requested and is still pending.",
  "stop-failed": "Could not stop the subagent. Check its current status and try again.",
} satisfies Record<OrchestrationV2StopSubagentError["reason"], string>;

export const makeSubagentStop = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const outbox = yield* EffectOutboxV2;

  return Effect.fn("SubagentStop.stop")(function* (input: OrchestrationV2StopSubagentInput) {
    const fail = (reason: OrchestrationV2StopSubagentError["reason"], cause?: unknown) =>
      new OrchestrationV2StopSubagentError({
        threadId: input.threadId,
        subagentId: input.subagentId,
        reason,
        message: stopMessages[reason],
        ...(cause === undefined ? {} : { cause }),
      });
    const records = yield* orchestrator
      .getThreadRecords(input.threadId, ["subagents", "runs", "providerThreads"])
      .pipe(Effect.mapError((cause) => fail("unavailable", cause)));
    if (records.thread.deletedAt !== null) return yield* fail("unavailable");
    const task = records.subagents.find((candidate) => candidate.id === input.subagentId);
    if (
      task === undefined ||
      task.threadId !== input.threadId ||
      task.runId !== input.runId ||
      !sameSubagentStart(task.startedAt, input.startedAt) ||
      !isOrchestrationV2WorkActive(task.status)
    ) {
      return yield* fail("not-running");
    }

    if (task.origin === "app_owned") {
      if (task.childThreadId === null || task.childThreadId === input.threadId) {
        return yield* fail("unavailable");
      }
      const commandId = CommandId.make(`command:subagent-stop:${randomUUID()}`);
      yield* orchestrator
        .dispatch({
          type: "subagent.stop",
          commandId,
          threadId: task.childThreadId,
          parentThreadId: input.threadId,
          subagentId: task.id,
          runId: input.runId,
          startedAt: input.startedAt,
        })
        .pipe(Effect.mapError((cause) => fail("stop-failed", cause)));
      // Dispatch is durable. The UI can still surface a provider failure from
      // the selected child's effect, even if the request itself was accepted.
      const result = yield* outbox.listByCommandId(commandId).pipe(
        Effect.map((effects) =>
          effects.filter((effect) => effect.request.type === "provider-turn.interrupt"),
        ),
        Effect.repeat({
          schedule: Schedule.spaced("250 millis"),
          while: (effects) =>
            effects.some((effect) => effect.status === "pending" || effect.status === "running"),
        }),
        Effect.timeoutOption("15 seconds"),
        Effect.mapError((cause) => fail("stop-failed", cause)),
      );
      if (Option.isNone(result)) return yield* fail("pending");
      const rejected = result.value.find(
        (effect) => effect.status === "failed" || effect.status === "cancelled",
      );
      if (rejected !== undefined) return yield* fail("stop-failed", rejected.lastError);
      return;
    }
    if (task.driver !== "claudeAgent" && task.driver !== "opencode" && task.driver !== "codex") {
      return yield* fail("unsupported");
    }
    const ref = task.nativeTaskRef;
    const run = records.runs.find(
      (candidate) => candidate.id === task.runId && candidate.threadId === input.threadId,
    );
    // A native child's projected provider thread can represent its read-only
    // transcript. Control belongs to the provider thread of the launch run.
    const owner = records.providerThreads.find(
      (candidate) =>
        candidate.id === run?.providerThreadId &&
        candidate.appThreadId === input.threadId &&
        candidate.providerInstanceId === task.providerInstanceId &&
        candidate.driver === task.driver,
    );
    if (
      owner?.providerSessionId == null ||
      owner.nativeThreadRef?.driver !== task.driver ||
      owner.nativeThreadRef.strength !== "strong" ||
      !owner.nativeThreadRef.nativeId ||
      !ref?.nativeId ||
      ref.strength !== "strong" ||
      ref.driver !== task.driver ||
      task.startedAt === null
    ) {
      return yield* fail("unavailable");
    }
    const runtime = yield* sessions
      .get(owner.providerSessionId)
      .pipe(Effect.mapError((cause) => fail("unavailable", cause)));
    if (
      Option.isNone(runtime) ||
      runtime.value.instanceId !== task.providerInstanceId ||
      runtime.value.driver !== task.driver ||
      runtime.value.providerSessionId !== owner.providerSessionId
    ) {
      return yield* fail("unavailable");
    }
    if (runtime.value.stopSubagent === undefined) return yield* fail("unsupported");
    yield* runtime.value.stopSubagent({ providerThread: owner, task, taskId: ref.nativeId }).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError((cause) => fail("stop-failed", cause)),
    );
  });
});
