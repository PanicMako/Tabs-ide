import { AuthSessionId, ProjectId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderAdapterRegistry from "../../provider/Services/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { PeerThreadOwnership } from "../PeerThreadOwnership.ts";
import * as RemoteChildTask from "./RemoteChildTask.ts";

const projectId = ProjectId.make("project:destination");
const providerInstanceId = ProviderInstanceId.make("codex");
const sessionId = AuthSessionId.make("session:peer");
const input = {
  requestId: "retry-key-1",
  projectId,
  providerInstanceId,
  model: "model-a",
  title: "Remote child task",
  prompt: "Inspect the requested implementation and report findings.",
};

const fixture = (providerAvailable = true) => {
  const commands: Array<unknown> = [];
  const grants: Array<string> = [];
  let remoteStatus: "running" | "waiting" | "completed" = "waiting";
  let requestStatus: "pending" | "resolved" | "expired" = "pending";
  let requestKind: "user_input" | "approval" = "user_input";
  let requestAnswers: Record<string, unknown> | undefined;
  let statusReads = 0;
  const projectService = {
    getById: () => Effect.succeed(Option.some({ id: projectId, workspaceRoot: "/destination" })),
  } as unknown as ProjectService.ProjectService["Service"];
  const providerRegistry = {
    getProviders: Effect.succeed([
      {
        instanceId: providerInstanceId,
        enabled: true,
        installed: true,
        availability: providerAvailable ? "available" : "unavailable",
        status: providerAvailable ? "ready" : "error",
        auth: { status: "authenticated" },
        models: [{ slug: "model-a" }],
      },
    ]),
  } as unknown as ProviderRegistry.ProviderRegistry["Service"];
  const adapters = {
    listInstances: () => Effect.succeed(providerAvailable ? [providerInstanceId] : []),
  } as unknown as ProviderAdapterRegistry.ProviderAdapterRegistry["Service"];
  const threadManagement = {
    dispatch: (command: unknown) =>
      Effect.sync(() => {
        commands.push(command);
        if ((command as { type?: string }).type === "runtime-request.respond") {
          requestStatus = "resolved";
          requestAnswers = (command as { answers: Record<string, unknown> }).answers;
        }
        return {} as never;
      }),
    getThreadShell: () => Effect.succeed({} as never),
    getThreadRecords: () =>
      Effect.sync(() => {
        statusReads += 1;
        return {
          runs: [{ id: "run:remote", status: remoteStatus }],
          messages: [{ role: "assistant", runId: "run:remote", text: "Remote result" }],
          runtimeRequests:
            remoteStatus === "waiting"
              ? [
                  {
                    id: "request:remote",
                    kind: requestKind,
                    status: requestStatus,
                    responseCapability: { type: "message" },
                    answers: requestAnswers,
                  },
                ]
              : [],
        } as never;
      }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"];
  const ownership = {
    grant: (_sessionId: string, threadId: string) =>
      Effect.sync(() => {
        grants.push(threadId);
      }),
    allows: () => Effect.succeed(true),
  } as unknown as PeerThreadOwnership["Service"];

  const dependencies = Layer.mergeAll(
    Layer.succeed(ProjectService.ProjectService, projectService),
    Layer.succeed(ProviderRegistry.ProviderRegistry, providerRegistry),
    Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistry, adapters),
    Layer.succeed(ThreadManagementService.ThreadManagementService, threadManagement),
    Layer.succeed(PeerThreadOwnership, ownership),
  );
  return {
    commands,
    grants,
    dependencies,
    setStatus: (status: "running" | "waiting" | "completed") => {
      remoteStatus = status;
    },
    setRequestStatus: (status: "pending" | "resolved" | "expired") => {
      requestStatus = status;
    },
    setRequestKind: (kind: "user_input" | "approval") => {
      requestKind = kind;
    },
    get statusReads() {
      return statusReads;
    },
  };
};

describe("RemoteChildTask", () => {
  it.live("creates and starts one deterministic, peer-owned child with a capped runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = fixture();
        const result = yield* Effect.gen(function* () {
          const service = yield* RemoteChildTask.RemoteChildTaskService;
          const first = yield* service.create(sessionId, input);
          const retry = yield* service.create(sessionId, input);
          expect(retry).toEqual(first);
          expect(f.grants).toEqual([first.threadId, first.threadId]);
          expect(f.commands).toHaveLength(4);
          expect(f.commands[0]).toMatchObject({
            type: "thread.create",
            threadId: first.threadId,
            projectId,
            runtimeMode: "approval-required",
            interactionMode: "default",
          });
          expect(f.commands[1]).toMatchObject({
            type: "message.dispatch",
            threadId: first.threadId,
            text: input.prompt,
          });
          expect(f.commands[0]).toMatchObject({ commandId: first.createCommandId });
          expect(f.commands[1]).toMatchObject({ commandId: first.dispatchCommandId });
          return first;
        }).pipe(Effect.provide(RemoteChildTask.layer.pipe(Layer.provideMerge(f.dependencies))));
        expect(result.threadId).toContain("peer-child:");
      }),
    ),
  );

  it.live("refuses a provider unavailable to orchestration before granting ownership", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = fixture(false);
        const exit = yield* Effect.gen(function* () {
          const service = yield* RemoteChildTask.RemoteChildTaskService;
          return yield* Effect.exit(service.create(sessionId, input));
        }).pipe(Effect.provide(RemoteChildTask.layer.pipe(Layer.provideMerge(f.dependencies))));
        expect(exit._tag).toBe("Failure");
        expect(f.grants).toHaveLength(0);
        expect(f.commands).toHaveLength(0);
      }),
    ),
  );

  it.live("reads question state and completion only for the deterministic bound child", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = fixture();
        const result = yield* Effect.gen(function* () {
          const service = yield* RemoteChildTask.RemoteChildTaskService;
          const child = yield* service.create(sessionId, input);
          const question = yield* service.status(sessionId, {
            requestId: input.requestId,
            threadId: child.threadId,
          });
          expect(question.status).toBe("waiting");
          expect(question.pendingRequestIds).toEqual(["request:remote"]);
          const repeatedQuestion = yield* service.status(sessionId, {
            requestId: input.requestId,
            threadId: child.threadId,
          });
          expect(repeatedQuestion).toEqual(question);
          f.setStatus("completed");
          const completed = yield* service.status(sessionId, {
            requestId: input.requestId,
            threadId: child.threadId,
          });
          expect(completed.status).toBe("completed");
          expect(completed.result).toBe("Remote result");
          const readsBeforeWrongBinding = f.statusReads;
          const wrong = yield* Effect.exit(
            service.status(sessionId, {
              requestId: input.requestId,
              threadId: ThreadId.make("thread:another-binding"),
            }),
          );
          expect(wrong._tag).toBe("Failure");
          expect(f.statusReads).toBe(readsBeforeWrongBinding);
        }).pipe(Effect.provide(RemoteChildTask.layer.pipe(Layer.provideMerge(f.dependencies))));
        expect(result).toBeUndefined();
      }),
    ),
  );

  it.live("answers only the exact pending user question and safely replays the same answer", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const f = fixture();
        const result = yield* Effect.gen(function* () {
          const service = yield* RemoteChildTask.RemoteChildTaskService;
          const child = yield* service.create(sessionId, input);
          const binding = {
            parentThreadId: ThreadId.make("thread:parent"),
            taskId: input.requestId,
            environmentId: "environment:destination",
            threadId: child.threadId,
            requestId: input.requestId,
            runtimeRequestId: "request:remote" as never,
            answers: { answer: "approved detail" },
          };
          const first = yield* service.answer(sessionId, binding);
          expect(first).toEqual({ replayed: false });
          const replay = yield* service.answer(sessionId, binding);
          expect(replay).toEqual({ replayed: true });
          expect(
            f.commands.filter(
              (command) => (command as { type?: string }).type === "runtime-request.respond",
            ),
          ).toHaveLength(1);

          const otherChild = yield* Effect.exit(
            service.answer(sessionId, { ...binding, threadId: ThreadId.make("thread:other") }),
          );
          const otherTask = yield* Effect.exit(
            service.answer(sessionId, { ...binding, taskId: "task:other" }),
          );
          const otherAnswer = yield* Effect.exit(
            service.answer(sessionId, { ...binding, answers: { answer: "different" } }),
          );
          expect(otherChild._tag).toBe("Failure");
          expect(otherTask._tag).toBe("Failure");
          expect(otherAnswer._tag).toBe("Failure");
          f.setRequestKind("approval");
          const approvalAsAnswer = yield* Effect.exit(
            service.answer(sessionId, { ...binding, answers: { answer: "new" } }),
          );
          expect(approvalAsAnswer._tag).toBe("Failure");
          f.setRequestStatus("expired");
          f.setRequestKind("user_input");
          const stale = yield* Effect.exit(service.answer(sessionId, binding));
          expect(stale._tag).toBe("Failure");
        }).pipe(Effect.provide(RemoteChildTask.layer.pipe(Layer.provideMerge(f.dependencies))));
        expect(result).toBeUndefined();
      }),
    ),
  );
});
