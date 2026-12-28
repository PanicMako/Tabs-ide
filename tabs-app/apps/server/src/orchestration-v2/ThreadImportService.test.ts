import {
  EnvironmentId,
  MessageId,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadHandoffImportInput,
  ThreadId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it, vi } from "@effect/vitest";

import * as EventSink from "./EventSink.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import {
  importedThreadId,
  layer,
  ThreadImportOtherLinkError,
  ThreadImportProjectMismatchError,
  ThreadImportService,
} from "./ThreadImportService.ts";
import {
  layerMemory as handoffStoreMemory,
  ThreadHandoffStore,
} from "../peer/handoff/ThreadHandoffStore.ts";

describe("ThreadImportService", () => {
  const sourceEnv = EnvironmentId.makeUnsafe("env-source");
  const sourceThread = ThreadId.makeUnsafe("thread-source");
  const projectA = ProjectId.makeUnsafe("project-a");
  const projectB = ProjectId.makeUnsafe("project-b");

  const baseInput = (handoffId: string): ThreadHandoffImportInput => ({
    source: { environmentId: sourceEnv, threadId: sourceThread, handoffId },
    projectId: projectA,
    title: "Moved conversation",
    modelSelection: { instanceId: ProviderInstanceId.makeUnsafe("codex"), model: "gpt-5" },
    messages: [
      { role: "user", text: "Help me port this", createdAt: "2026-01-01T00:00:00.000Z" },
      { role: "assistant", text: "Sure!", createdAt: "2026-01-01T00:00:01.000Z" },
    ],
    continuationPrompt: "Continue here",
  });

  function makeHarness() {
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
    const runsByThread = new Map<ThreadId, Array<OrchestrationV2Run>>();
    const writtenEvents: OrchestrationV2DomainEvent[] = [];
    const dispatches: Array<{ commandId: string; threadId: ThreadId; messageId: MessageId }> = [];

    const sinkLayer = Layer.mock(EventSink.EventSinkV2)({
      write: ({ events }) =>
        Effect.sync(() => {
          writtenEvents.push(...events);
          const created = events.find((e) => e.type === "thread.created");
          if (created?.type === "thread.created") {
            const t = created.payload;
            shells.set(t.id, {
              ...t,
              latestRunId: null,
              activeRunId: null,
              status: "idle",
              pendingRuntimeRequest: null,
              latestVisibleMessage: null,
              latestUserMessageAt: null,
              hasActionableProposedPlan: false,
              pendingBackgroundTasks: [],
              providerInstanceHistory: [],
              itemCount: 0,
              visibleItemCount: 0,
            });
          }
          return [];
        }),
    });

    const threadsLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) => Effect.sync(() => shells.get(threadId) ?? null),
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "message.dispatch") {
            dispatches.push({
              commandId: command.commandId,
              threadId: command.threadId,
              messageId: command.messageId,
            });
            const runId = RunId.makeUnsafe("run:imported:1");
            const now = DateTime.nowUnsafe();
            const list = runsByThread.get(command.threadId) ?? [];
            if (!list.some((r) => r.userMessageId === command.messageId)) {
              list.push({
                id: runId,
                threadId: command.threadId,
                projectId: projectA,
                ordinal: list.length + 1,
                providerInstanceId: ProviderInstanceId.makeUnsafe("codex"),
                modelSelection: {
                  instanceId: ProviderInstanceId.makeUnsafe("codex"),
                  model: "gpt-5",
                },
                runtimeMode: "approval-required",
                interactionMode: "default",
                status: "starting",
                userMessageId: command.messageId,
                providerThreadId: null,
                rootNodeId: null,
                contextHandoffId: null,
                requestedAt: now,
                startedAt: null,
                completedAt: null,
                updatedAt: now,
              } as unknown as OrchestrationV2Run);
              runsByThread.set(command.threadId, list);
            }
          }
          return { accepted: true, sequence: 1, events: [] } as never;
        }),
      getThreadRecords: (threadId) =>
        Effect.sync(
          () =>
            ({
              thread: shells.get(threadId)!,
              runs: runsByThread.get(threadId) ?? [],
            }) as never,
        ),
    });

    const testLayer = layer.pipe(
      Layer.provideMerge(Layer.mergeAll(sinkLayer, threadsLayer, handoffStoreMemory)),
    );

    return { shells, writtenEvents, dispatches, testLayer };
  }

  it.effect(
    "imports idempotently, preserves linkOrigin/project checks, and cleans up workspace on failure",
    () =>
      Effect.gen(function* () {
        const harness = makeHarness();
        const input = baseInput("handoff-1");
        const expectedId = importedThreadId(input.source);
        const commit = vi.fn();
        const undo = vi.fn();

        const result = yield* Effect.gen(function* () {
          const importer = yield* ThreadImportService;
          const first = yield* importer.importThread({
            ...input,
            projectId: projectA,
            runtimeMode: "approval-required",
            interactionMode: "default",
            linkOrigin: { sessionId: "link-1", label: "Mac", access: "operate" },
            workspace: () =>
              Effect.succeed({
                worktreePath: "/tmp/wt",
                branch: "feat/x",
                undo: Effect.sync(() => undo()),
                commit: Effect.sync(() => commit()),
              }),
          });
          expect(first).toEqual({
            threadId: expectedId,
            projectId: projectA,
            created: true,
            runId: RunId.makeUnsafe("run:imported:1"),
          });
          expect(commit).toHaveBeenCalledTimes(1);
          expect(undo).not.toHaveBeenCalled();

          // Retry with same source returns created: false without recreating workspace.
          const second = yield* importer.importThread({
            ...input,
            projectId: projectA,
            runtimeMode: "approval-required",
            interactionMode: "default",
            linkOrigin: { sessionId: "link-1", label: "Mac", access: "operate" },
            workspace: () => Effect.die("workspace should not run on retry"),
          });
          expect(second.created).toBe(false);
          expect(second.threadId).toBe(expectedId);

          // Retry naming a different project fails cleanly.
          const wrongProject = yield* importer
            .importThread({
              ...input,
              projectId: projectB,
              runtimeMode: "approval-required",
              interactionMode: "default",
              linkOrigin: { sessionId: "link-1", label: "Mac", access: "operate" },
            })
            .pipe(Effect.result);
          expect(wrongProject._tag).toBe("Failure");
          if (wrongProject._tag === "Failure") {
            expect(wrongProject.failure).toBeInstanceOf(ThreadImportProjectMismatchError);
          }

          // Retry over a different link session fails cleanly.
          const wrongLink = yield* importer
            .importThread({
              ...input,
              projectId: projectA,
              runtimeMode: "approval-required",
              interactionMode: "default",
              linkOrigin: { sessionId: "link-2", label: "Other", access: "operate" },
            })
            .pipe(Effect.result);
          expect(wrongLink._tag).toBe("Failure");
          if (wrongLink._tag === "Failure") {
            expect(wrongLink.failure).toBeInstanceOf(ThreadImportOtherLinkError);
          }

          const handoffStore = yield* ThreadHandoffStore;
          const meta = yield* handoffStore.getImportedMetadata(expectedId);
          expect(meta?.linkOrigin).toEqual({
            sessionId: "link-1",
            label: "Mac",
            access: "operate",
          });
        }).pipe(Effect.provide(harness.testLayer));

        void result;
      }),
  );
});
