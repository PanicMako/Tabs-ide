import { OrchestratorMcpFailure } from "@tabs/contracts";
import { describeSubagentModelsForLead } from "@tabs/shared/subagents";
import { OrchestratorToolkit } from "./tools.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadHandoff from "../../../peer/handoff/ThreadHandoff.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { readMcpProviderSession } from "../../McpProviderSession.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { loadSubagentModels, resolveOvermindDeps } from "../../OvermindHandlerDeps.ts";
import { advanceOvermind } from "../../OvermindMcp.ts";
import * as ThreadMetadataMcpService from "../../ThreadMetadataMcpService.ts";
import { readMutationCaller } from "../../threadAccess.ts";

const handlers = {
  orchestrator_capabilities: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const capabilities = yield* service.capabilities(scope, input);
      const subagentModels = yield* loadSubagentModels;
      return { ...capabilities, subagentModels: describeSubagentModelsForLead(subagentModels) };
    }),
  delegate_task: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const subagentModels = yield* loadSubagentModels;
      return yield* service.delegateTask(scope, input, { subagentModels });
    }),
  overmind_advance: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const deps = yield* resolveOvermindDeps(scope);
      return yield* advanceOvermind(service, scope, input, Date.now(), deps);
    }),
  task_status: ({ taskId }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.taskStatus(scope, taskId);
    }),
  task_cancel: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.cancelTask(scope, input);
    }),
  t3_background_wait: ({ taskIds, waiting }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        "t3_background_wait",
      );
      const credential = readMcpProviderSession(thread.threadId);
      if (
        !scope.capabilities.has("background-wait") ||
        credential?.providerSessionId !== thread.providerSessionId ||
        credential.providerInstanceId !== thread.providerInstanceId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "This provider session cannot wait on background work.",
        });
      }
      return yield* ThreadManagementService.awaitBackgroundTasks({
        threadId: thread.threadId,
        providerInstanceId: thread.providerInstanceId,
        mcpCredentialId: thread.providerSessionId,
        taskIds,
        awaited: waiting ?? true,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorMcpFailure({
              code:
                cause.reason === "unsupported" || cause.reason === "unmatched"
                  ? "invalid_request"
                  : "orchestration_error",
              message: cause.message,
            }),
        ),
      );
    }),
  schedule_task: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      if (input.scheduledTaskId !== undefined) {
        return yield* service.updateScheduledTask(scope, {
          scheduledTaskId: input.scheduledTaskId,
          prompt: input.prompt,
          title: input.title,
          schedule: input.schedule,
          enabled: input.enabled,
          bindToCurrentThread: input.bindToCurrentThread,
        });
      }
      if (input.prompt === undefined || input.schedule === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A new scheduled task needs `prompt` and `schedule`.",
        });
      }
      return yield* service.scheduleTask(scope, {
        prompt: input.prompt,
        schedule: input.schedule,
        title: input.title,
        enabled: input.enabled,
        bindToCurrentThread: input.bindToCurrentThread,
        projectId: input.projectId,
      });
    }),
  list_scheduled_tasks: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.listScheduledTasks(scope, input);
    }),
  delete_scheduled_task: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.deleteScheduledTask(scope, input);
    }),
  request_secret: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.requestSecret(scope, input);
    }),
  create_threads: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.createThreads(scope, input);
    }),
  t3_thread_list: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.listThreads(scope, input);
    }),
  t3_thread_read: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.readThread(scope, input);
    }),
  t3_thread_update: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* ThreadMetadataMcpService.ThreadMetadataMcpService;
      return yield* service.update(scope, input);
    }),
  t3_thread_send: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.sendToThread(scope, input);
    }),
  t3_thread_wait: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.waitForThread(scope, input);
    }),
  t3_thread_interrupt: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.interruptThread(scope, input);
    }),
  t3_thread_handoff: (input) =>
    Effect.gen(function* () {
      const { scope } = yield* readMutationCaller();
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_thread_handoff");
      const handoffOpt = yield* Effect.serviceOption(ThreadHandoff.ThreadHandoff);
      if (Option.isNone(handoffOpt)) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Cross-machine thread handoff is unavailable on this server.",
        });
      }
      return yield* handoffOpt.value
        .propose({
          threadId: thread.threadId,
          runId: null,
          nodeId: null,
          input,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code:
                  error.reason === "not_found"
                    ? "thread_not_found"
                    : error.reason === "refused" || error.reason === "project_required"
                      ? "invalid_request"
                      : "orchestration_error",
                message: error.message,
              }),
          ),
        );
    }),
} satisfies Parameters<typeof OrchestratorToolkit.toLayer>[0];

export const layer = OrchestratorToolkit.toLayer(handlers);
