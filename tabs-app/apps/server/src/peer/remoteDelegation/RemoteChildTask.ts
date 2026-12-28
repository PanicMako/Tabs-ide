import { createHash } from "node:crypto";
import {
  CommandId,
  MessageId,
  PeerRemoteChildCreateInput,
  PeerRemoteChildCreateResult,
  PeerRemoteChildStatusInput,
  PeerRemoteChildStatusResult,
  PeerRemoteChildAnswerInput,
  PeerRemoteChildAnswerResult,
  ThreadId,
  isProviderAvailable,
  type AuthSessionId,
  type ModelSelection,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderAdapterRegistry from "../../provider/Services/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { PeerThreadOwnership } from "../PeerThreadOwnership.ts";

export class RemoteChildTaskError extends Schema.TaggedError<RemoteChildTaskError>()(
  "RemoteChildTaskError",
  { reason: Schema.Literals(["not_found", "refused", "failed"]), message: Schema.String },
) {}

export class RemoteChildTaskService extends Context.Service<
  RemoteChildTaskService,
  {
    readonly create: (
      sessionId: AuthSessionId,
      input: PeerRemoteChildCreateInput,
    ) => Effect.Effect<PeerRemoteChildCreateResult, RemoteChildTaskError>;
    readonly status: (
      sessionId: AuthSessionId,
      input: PeerRemoteChildStatusInput,
    ) => Effect.Effect<PeerRemoteChildStatusResult, RemoteChildTaskError>;
    readonly answer: (
      sessionId: AuthSessionId,
      input: PeerRemoteChildAnswerInput,
    ) => Effect.Effect<PeerRemoteChildAnswerResult, RemoteChildTaskError>;
  }
>()("tabs/peer/remoteDelegation/RemoteChildTaskService") {}

const deterministicId = (prefix: string, sessionId: AuthSessionId, requestId: string) => {
  const digest = createHash("sha256")
    .update(sessionId)
    .update("\0")
    .update(requestId)
    .digest("hex");
  return `${prefix}:${digest}`;
};

const makeService = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const ownership = yield* PeerThreadOwnership;

  const create: RemoteChildTaskService["Service"]["create"] = (sessionId, input) =>
    Effect.gen(function* () {
      const project = yield* projects.getById(input.projectId).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not read destination project.",
            }),
        ),
      );
      if (Option.isNone(project)) {
        return yield* new RemoteChildTaskError({
          reason: "not_found",
          message: "The destination project was not found.",
        });
      }

      const provider = (yield* providers.getProviders).find(
        (candidate) =>
          candidate.instanceId === input.providerInstanceId &&
          candidate.enabled &&
          candidate.installed &&
          isProviderAvailable(candidate) &&
          candidate.status !== "error" &&
          candidate.status !== "disabled" &&
          candidate.auth.status !== "unauthenticated" &&
          (candidate.models.length === 0 ||
            candidate.models.some((model) => model.slug === input.model)),
      );
      if (
        provider === undefined ||
        !(yield* adapters.listInstances()).includes(input.providerInstanceId)
      ) {
        return yield* new RemoteChildTaskError({
          reason: "refused",
          message: "The requested provider or model is not available for orchestration.",
        });
      }

      const threadId = ThreadId.makeUnsafe(
        deterministicId("peer-child", sessionId, input.requestId),
      );
      const createCommandId = CommandId.makeUnsafe(
        deterministicId("peer-child-create", sessionId, input.requestId),
      );
      const dispatchCommandId = CommandId.makeUnsafe(
        deterministicId("peer-child-dispatch", sessionId, input.requestId),
      );
      const modelSelection: ModelSelection = {
        instanceId: input.providerInstanceId,
        model: input.model,
      };

      yield* ownership.grant(sessionId, threadId).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not reserve linked peer ownership.",
            }),
        ),
      );
      yield* threads
        .dispatch({
          type: "thread.create",
          createdBy: "agent",
          creationSource: "server",
          commandId: createCommandId,
          threadId,
          projectId: input.projectId,
          title: input.title,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        })
        .pipe(
          Effect.mapError(
            () =>
              new RemoteChildTaskError({
                reason: "failed",
                message: "Could not create remote child thread.",
              }),
          ),
        );
      yield* threads
        .dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "server",
          commandId: dispatchCommandId,
          threadId,
          messageId: MessageId.makeUnsafe(
            deterministicId("peer-child-message", sessionId, input.requestId),
          ),
          text: input.prompt,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        })
        .pipe(
          Effect.mapError(
            () =>
              new RemoteChildTaskError({
                reason: "failed",
                message: "Could not start remote child task.",
              }),
          ),
        );

      return { threadId, createCommandId, dispatchCommandId };
    });

  const status: RemoteChildTaskService["Service"]["status"] = (sessionId, input) =>
    Effect.gen(function* () {
      const expectedThreadId = ThreadId.makeUnsafe(
        deterministicId("peer-child", sessionId, input.requestId),
      );
      const allowed = yield* ownership.allows(sessionId, expectedThreadId).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not verify remote child ownership.",
            }),
        ),
      );
      if (input.threadId !== expectedThreadId || !allowed) {
        return yield* new RemoteChildTaskError({
          reason: "not_found",
          message: "Remote child was not found.",
        });
      }
      const shell = yield* threads.getThreadShell(expectedThreadId).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not read remote child status.",
            }),
        ),
      );
      if (shell === null)
        return yield* new RemoteChildTaskError({
          reason: "not_found",
          message: "Remote child was not found.",
        });
      const records = yield* threads
        .getThreadRecords(expectedThreadId, ["runs", "messages", "runtimeRequests"])
        .pipe(
          Effect.mapError(
            () =>
              new RemoteChildTaskError({
                reason: "failed",
                message: "Could not read remote child status.",
              }),
          ),
        );
      const latestRun = records.runs.at(-1);
      const pendingRequestIds = records.runtimeRequests
        .filter((request) => request.status === "pending")
        .map((request) => request.id);
      const status =
        latestRun?.status === "completed" ||
        latestRun?.status === "failed" ||
        latestRun?.status === "cancelled" ||
        latestRun?.status === "interrupted"
          ? latestRun.status
          : pendingRequestIds.length > 0 || latestRun?.status === "waiting"
            ? "waiting"
            : "running";
      const result =
        latestRun === undefined
          ? undefined
          : records.messages.findLast(
              (message) => message.role === "assistant" && message.runId === latestRun.id,
            )?.text;
      return { status, ...(result === undefined ? {} : { result }), pendingRequestIds };
    });

  const answer: RemoteChildTaskService["Service"]["answer"] = (sessionId, input) =>
    Effect.gen(function* () {
      const expectedThreadId = ThreadId.makeUnsafe(
        deterministicId("peer-child", sessionId, input.taskId),
      );
      const allowed = yield* ownership.allows(sessionId, expectedThreadId).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not verify remote child ownership.",
            }),
        ),
      );
      if (input.requestId !== input.taskId || input.threadId !== expectedThreadId || !allowed) {
        return yield* new RemoteChildTaskError({
          reason: "not_found",
          message: "Remote child request was not found.",
        });
      }
      const records = yield* threads.getThreadRecords(expectedThreadId, ["runtimeRequests"]).pipe(
        Effect.mapError(
          () =>
            new RemoteChildTaskError({
              reason: "failed",
              message: "Could not read remote child request.",
            }),
        ),
      );
      const request = records.runtimeRequests.find(
        (candidate) => candidate.id === input.runtimeRequestId,
      );
      if (request === undefined || request.kind !== "user_input") {
        return yield* new RemoteChildTaskError({
          reason: "not_found",
          message: "Pending user question was not found.",
        });
      }
      if (
        request.status === "resolved" &&
        request.answers !== undefined &&
        JSON.stringify(request.answers) === JSON.stringify(input.answers)
      ) {
        return { replayed: true };
      }
      if (request.status !== "pending" || request.responseCapability.type === "not_resumable") {
        return yield* new RemoteChildTaskError({
          reason: "refused",
          message: "The remote user question is stale or cannot accept an answer.",
        });
      }
      const commandId = CommandId.makeUnsafe(
        deterministicId(
          "peer-child-answer",
          sessionId,
          `${input.taskId}\0${input.runtimeRequestId}`,
        ),
      );
      yield* threads
        .dispatch({
          type: "runtime-request.respond",
          threadId: expectedThreadId,
          commandId,
          requestId: input.runtimeRequestId,
          answers: input.answers,
        })
        .pipe(
          Effect.mapError(
            () =>
              new RemoteChildTaskError({
                reason: "refused",
                message: "The remote user question is no longer pending.",
              }),
          ),
        );
      return { replayed: false };
    });

  return RemoteChildTaskService.of({ create, status, answer });
});

export const layer = Layer.effect(RemoteChildTaskService, makeService);
