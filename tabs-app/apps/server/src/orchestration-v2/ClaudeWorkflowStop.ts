import {
  OrchestrationV2StopWorkflowError,
  type OrchestrationV2StopWorkflowInput,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

export const makeClaudeWorkflowStop = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  return (input: OrchestrationV2StopWorkflowInput) =>
    Effect.gen(function* () {
      const fail = (reason: OrchestrationV2StopWorkflowError["reason"], cause?: unknown) =>
        new OrchestrationV2StopWorkflowError({
          ...input,
          reason,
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
        task.status !== "running" ||
        task.workflow === undefined
      ) {
        return yield* fail("not-running");
      }
      if (task.origin !== "provider_native" || task.driver !== "claudeAgent") {
        return yield* fail("unsupported");
      }
      const providerThreadId =
        task.providerThreadId ??
        records.runs.find((run) => run.id === task.runId)?.providerThreadId;
      const providerThread = records.providerThreads.find(
        (candidate) =>
          candidate.id === providerThreadId &&
          candidate.appThreadId === input.threadId &&
          candidate.providerInstanceId === task.providerInstanceId &&
          candidate.driver === "claudeAgent",
      );
      const taskId = task.nativeTaskRef?.nativeId;
      if (
        providerThread?.providerSessionId == null ||
        task.nativeTaskRef?.driver !== "claudeAgent" ||
        !taskId
      ) {
        return yield* fail("unavailable");
      }
      const runtime = yield* sessions
        .get(providerThread.providerSessionId)
        .pipe(Effect.mapError((cause) => fail("unavailable", cause)));
      if (
        Option.isNone(runtime) ||
        runtime.value.instanceId !== task.providerInstanceId ||
        runtime.value.driver !== "claudeAgent" ||
        runtime.value.providerSessionId !== providerThread.providerSessionId
      ) {
        return yield* fail("unavailable");
      }
      if (runtime.value.stopTask === undefined) return yield* fail("unsupported");
      yield* runtime.value.stopTask({ providerThread, taskId }).pipe(
        Effect.timeout("15 seconds"),
        Effect.mapError((cause) => fail("stop-failed", cause)),
      );
    });
});
