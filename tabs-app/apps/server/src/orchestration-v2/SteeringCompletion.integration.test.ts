import { assert, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  ComposerContextId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2DomainEvent,
} from "@tabs/contracts";
import { appendWorkspaceAgentGuidance } from "@tabs/shared/workspaceAgentAction";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ComputerUse } from "../computerUse/ComputerUseService.ts";
import { makeComputerFixture, fixtureWindow } from "../mcp/McpComputerToolkit.testkit.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { resolveCodexComputerUse } from "./Adapters/CodexComputerUse.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  ProviderAdapterSteerRunError,
  type ProviderAdapterV2Event,
  type ProviderAdapterV2InterruptInput,
  type ProviderAdapterV2Shape,
  type ProviderAdapterV2TurnInput,
} from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "./testkit/ReplayFixtureWorkspace.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

it.effect.each(
  [false, true]
    .flatMap((mailbox) =>
      (
        [
          "before delivery",
          "during delivery",
          "before dispatch",
          "after delivery",
          "without native steering",
          "with interrupting native steering",
          "settled only",
        ] as const
      ).map((timing) => ({
        mailbox,
        timing,
        label: mailbox ? "mailbox notification" : "steering",
      })),
    )
    .filter(
      ({ mailbox, timing }) =>
        mailbox ||
        (timing !== "without native steering" &&
          timing !== "with interrupting native steering" &&
          timing !== "settled only"),
    ),
)("delivers $label when completion wins $timing", ({ mailbox, timing }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`steering-completion-${timing.replaceAll(" ", "-")}`);
      const events = yield* Queue.unbounded<ProviderAdapterV2Event>();
      const started: ProviderAdapterV2TurnInput[] = [];
      const steerEntered = yield* Deferred.make<void>();
      const rejectSteer = yield* Deferred.make<void>();
      let steerCalls = 0;
      const capabilities = {
        ...CodexProviderCapabilitiesV2,
        turns: {
          ...CodexProviderCapabilitiesV2.turns,
          supportsActiveSteering: timing !== "without native steering",
          activeSteeringInterruptsTools: timing === "with interrupting native steering",
        },
      };
      const adapter: ProviderAdapterV2Shape = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(capabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: input.providerSessionId,
              providerSession: {
                id: input.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: modelSelection.model,
                capabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                }),
              steerTurn: (turn) =>
                Effect.gen(function* () {
                  steerCalls += 1;
                  if (timing === "after delivery") return;
                  yield* Deferred.succeed(steerEntered, undefined);
                  yield* Deferred.await(rejectSteer);
                  return yield* new ProviderAdapterSteerRunError({
                    driver,
                    providerThreadId: turn.providerThread.id,
                    providerTurnId: turn.providerTurnId,
                    cause: "turn already completed",
                  });
                }),
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:steering-completion");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:steering-completion"),
          title: "Steering race",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("first"),
          threadId,
          messageId: MessageId.make("message:first"),
          text: "first",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* worker.drain();
        yield* Fiber.join(running);
        const first = started[0]!;
        const messageId = MessageId.make("message:steering");
        const taskId = NodeId.make("task:mailbox");
        if (mailbox) {
          const sink = yield* EventSink.EventSinkV2;
          const current = yield* orchestrator.getThreadProjection(threadId);
          const parentRun = current.runs.find((run) => run.id === first.runId)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("mailbox:cohort"),
                type: "run.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  ...parentRun,
                  delegatedCompletion: {
                    disposition: "open",
                    nextGeneration: 2,
                    delivery: { generation: 1, messageId, taskIds: [taskId] },
                  },
                },
              },
              {
                id: EventId.make("mailbox:task"),
                type: "subagent.updated",
                threadId,
                runId: first.runId,
                nodeId: taskId,
                occurredAt: now,
                payload: {
                  id: taskId,
                  threadId,
                  runId: first.runId,
                  parentNodeId: first.rootNodeId,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver,
                  providerInstanceId: instanceId,
                  providerThreadId: null,
                  childThreadId: null,
                  nativeTaskRef: null,
                  prompt: "Do background work",
                  title: "Background test",
                  model: null,
                  completionWake: timing === "settled only" ? "settled_only" : "always",
                  completionDelivery: { state: "claimed", observedByRunId: null },
                  status: "completed",
                  result: "done",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
        const dispatchSteer = orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "fix the popover",
          attachments: [
            {
              type: "image",
              id: "steering-screenshot",
              name: "image.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
          dispatchMode: mailbox
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId: first.runId },
          createdBy: mailbox ? "agent" : "user",
          creationSource: mailbox ? "server" : "web",
          ...(mailbox
            ? {
                delegatedCompletion: {
                  parentRunId: first.runId,
                  generation: 1,
                  taskIds: [taskId],
                },
              }
            : {}),
        });
        if (timing !== "before dispatch") yield* dispatchSteer;
        if (timing === "after delivery") yield* worker.drain();
        const delivery =
          timing === "during delivery" ? yield* worker.runOnce.pipe(Effect.forkScoped) : null;
        if (delivery !== null) yield* Deferred.await(steerEntered);
        const completed = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "waiting",
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(completed);
        if (delivery !== null) {
          yield* Deferred.succeed(rejectSteer, undefined);
          yield* Fiber.join(delivery);
        }
        if (timing === "before dispatch") yield* dispatchSteer;
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        if (timing === "after delivery") {
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          if (mailbox) {
            const delivered = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(delivered.subagents[0]?.completionDelivery?.state, "delivered");
            assert.equal(delivered.subagents[0]?.completionDelivery?.observedByRunId, null);
            assert.equal(delivered.runs[0]?.delegatedCompletion?.delivery, null);
            assert.equal(
              delivered.turnItems.filter((item) => item.type === "notification").length,
              1,
            );
            yield* orchestrator.dispatch({
              type: "notification.delivery.accept",
              commandId: CommandId.make("duplicate-acceptance"),
              threadId,
              messageId,
            });
            yield* worker.drain();
            assert.equal(steerCalls, 1);
            yield* orchestrator.dispatch({
              type: "delegated_task.completion-delivery.acknowledge",
              commandId: CommandId.make("read-result"),
              parentThreadId: threadId,
              taskId,
              observedByRunId: first.runId,
            });
            const acknowledged = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(acknowledged.subagents[0]?.completionDelivery?.state, "acknowledged");
          }
          return;
        }
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, messageId);
        if (mailbox) assert.include(started[1]?.message.text ?? "", String(taskId));
        else assert.equal(started[1]?.message.text, "fix the popover");
        assert.deepEqual(started[1]?.message.attachments, [
          {
            type: "image",
            id: "steering-screenshot",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ]);
        assert.equal(steerCalls, timing === "during delivery" ? 1 : 0);
        const final = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(final.messages.filter((message) => message.id === messageId).length, 1);
        assert.equal(
          final.messages.find((message) => message.id === messageId)?.runId,
          started[1]?.runId,
        );
        assert.equal(
          final.turnItems.filter((item) =>
            mailbox
              ? item.type === "notification"
              : item.type === "user_message" && item.messageId === messageId,
          ).length,
          1,
        );
        yield* worker.drain();
        assert.equal(started.length, 2);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: `steering-completion-${timing}` },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

// Claude and Pi steer live but cannot interrupt-and-restart, so a changed
// selection waits for the next turn as the thread's saved selection.
const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
const composerSelection = {
  ...runSelection,
  options: [...runSelection.options, { id: "fastMode", value: false }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  providerDriver = driver,
  beforeSessionOpen: Effect.Effect<void> = Effect.void,
  firstMessage?: Pick<ProviderAdapterV2TurnInput["message"], "text" | "attachments"> & {
    readonly context: OrchestrationMessageContext;
  },
) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapterV2Event>();
  const started: ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const interrupted: ProviderAdapterV2InterruptInput[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: false,
    },
  };
  const adapter: ProviderAdapterV2Shape = {
    instanceId,
    driver: providerDriver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        yield* beforeSessionOpen;
        const now = yield* DateTime.now;
        const startTurn = (turn: ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver: providerDriver,
              providerTurn: {
                id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                providerThreadId: turn.providerThread.id,
                nodeId: turn.rootNodeId,
                runAttemptId: turn.attemptId,
                nativeTurnRef: {
                  driver: providerDriver,
                  nativeId: `native:${turn.attemptId}`,
                  strength: "strong",
                },
                ordinal: turn.providerTurnOrdinal,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            });
          });
        return {
          instanceId,
          driver: providerDriver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver: providerDriver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver: providerDriver,
                nativeId: "native-thread",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
            }),
          interruptTurn: (input) =>
            Effect.sync(() => {
              interrupted.push(input);
            }),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerSingle(adapter),
    { runEffectWorker: false },
  );
  // Creates the thread and starts its first turn on `runSelection`.
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      ...(firstMessage ?? { text: "first", attachments: [] }),
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    return threadId;
  });
  return { events, started, steered, interrupted, layer, startFirstTurn, cwd };
});

it.effect(
  "routes a Codex desktop request before projecting file context on starts and steers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = {
          type: "file" as const,
          id: ChatAttachmentId.make("invoice"),
          name: "Invoice.pdf",
          mimeType: "application/pdf",
          sizeBytes: 48,
        };
        const request = {
          text: appendWorkspaceAgentGuidance(
            "@computer Open Calculator [Invoice.pdf](t3-context://v1/file/invoice)",
          ),
          attachments: [file],
          context: {
            version: 1 as const,
            records: [
              {
                version: 1 as const,
                contextId: ComposerContextId.make("invoice"),
                kind: "file" as const,
                label: file.name,
                name: file.name,
                attachmentId: file.id,
                mimeType: file.mimeType,
                sizeBytes: file.sizeBytes,
              },
            ],
          },
        };
        const { layer, startFirstTurn, started, steered } = yield* nextTurnSelectionHarness(
          "codex-desktop-context",
          driver,
          Effect.void,
          request,
        );
        yield* Effect.gen(function* () {
          const threadId = yield* startFirstTurn;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("desktop-steer"),
            threadId,
            messageId: MessageId.make("message:desktop-steer"),
            ...request,
            modelSelection: runSelection,
            dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          const message = started[0]!.message;
          assert.equal(message.attachments[0]?.name, file.name);
          assert.lengthOf(steered, 1);
          for (const text of [message.text, steered[0]!]) {
            assert.include(text, "<t3_context");
            assert.include(text, file.name);
            assert.notInclude(text, "<tabs_workspace_action_guidance>");
          }
          const resolve = (preface: string, current: typeof message) =>
            resolveCodexComputerUse({
              nativeThreadId: "native-thread",
              readRoute: () => "codex",
              message: { ...current, text: preface + current.text },
              list: () => Effect.succeed({ data: [] }),
            });
          // The plugin is absent. A request for it must surface the missing
          // controller even when the history contains a previous Tabs selector.
          assert.equal(yield* resolve("", message), "codex-unverified");
          assert.equal(
            yield* resolve("Previous window:abc\n\nUser message:\n", message),
            "codex-unverified",
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each([
  "pending",
  "stopped",
  "replaced during startup",
  "observed during startup",
] as const)("rechecks a desktop handoff before sending the provider turn (%s)", (timing) =>
  Effect.scoped(
    Effect.gen(function* () {
      const threadId = ThreadId.make("desktop-handoff");
      const { app, computer } = yield* makeComputerFixture(threadId, instanceId);
      const taken = yield* computer.control({ op: "take", threadId, selector: app });
      const returned = yield* computer.control({
        op: "resume",
        threadId,
        selector: app,
        takeoverId: taken.grant!.takeoverId!,
        meaning: "Selected the correct report.",
      });
      const receipt = MessageId.make(returned.continuationId!);
      let opened = false;
      const beforeSessionOpen = Effect.gen(function* () {
        opened = true;
        if (timing === "replaced during startup") {
          yield* computer.control({
            op: "attachReadOnly",
            threadId,
            reviewedWindow: fixtureWindow,
          });
        } else if (timing === "observed during startup") {
          yield* computer.execute(
            { op: "snapshot", app: { kind: "attachment", selector: app }, maxNodes: 40 },
            threadId,
          );
        }
      }).pipe(Effect.orDie);
      const { layer, started, cwd } = yield* nextTurnSelectionHarness(
        "desktop-handoff",
        driver,
        beforeSessionOpen,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("desktop-handoff"),
          title: "Desktop handoff",
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const dispatch = (id: MessageId) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(id),
            threadId,
            messageId: id,
            text: id === receipt ? "I returned control." : "Review this code.",
            ...(id === receipt ? { nativeWindowContinuation: true as const } : {}),
            attachments: [],
            modelSelection,
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
        yield* dispatch(receipt);
        const next = MessageId.make("next-request");
        const before = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(before.runs[0]?.status, "starting");
        assert.isTrue(
          before.messages.find((message) => message.id === receipt)?.nativeWindowContinuation,
        );
        if (timing === "stopped") {
          yield* computer.control({ op: "revoke", threadId, selector: app });
        } else {
          yield* dispatch(next);
        }
        yield* worker.drain();
        const after = yield* orchestrator.getThreadProjection(threadId);
        const handoff = after.runs.find((run) => run.userMessageId === receipt)!;
        if (timing === "pending") {
          assert.equal(handoff.status, "running");
          assert.deepEqual(
            started.map((turn) => turn.message.messageId),
            [receipt],
          );
          return;
        }
        assert.equal(opened, timing !== "stopped");
        assert.isFalse(started.some((turn) => turn.message.messageId === receipt));
        assert.equal(handoff.status, "cancelled");
        assert.equal(
          after.attempts.find((attempt) => attempt.id === handoff.activeAttemptId)?.status,
          "cancelled",
        );
        assert.equal(
          after.nodes.find((node) => node.id === handoff.rootNodeId)?.status,
          "cancelled",
        );
        assert.isFalse(
          after.providerTurns.some((turn) => turn.runAttemptId === handoff.activeAttemptId),
        );
        assert.isFalse(after.turnItems.some((item) => item.type === "error"));
        if (timing === "stopped") yield* dispatch(next);
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        assert.deepEqual(
          started.map((turn) => turn.message.messageId),
          [next],
        );
        assert.equal(started[0]?.message.text, "Review this code.");
      }).pipe(Effect.provide(layer.pipe(Layer.provide(Layer.succeed(ComputerUse, computer)))));
    }),
  ),
);

it.effect.each([
  { key: "set", text: "/goal ship it", goalStatus: null, stops: true },
  { key: "resume", text: "/goal resume", goalStatus: "paused", stops: true },
  { key: "pause", text: "/goal pause", goalStatus: "active", stops: true },
  { key: "clear", text: "/goal clear", goalStatus: "active", stops: true },
  { key: "inactive-pause", text: "/goal pause", goalStatus: "paused", stops: false },
  { key: "inactive-clear", text: "/goal clear", goalStatus: null, stops: false },
  { key: "show", text: "/goal", goalStatus: "active", stops: false },
  { key: "explicit-queue", text: "/goal ship it", goalStatus: null, stops: false },
  { key: "fresh", text: "/goal ship it", goalStatus: null, stops: false },
  { key: "maintenance", text: "/goal ship it", goalStatus: null, stops: false },
  { key: "stale-target", text: "/goal ship it", goalStatus: null, stops: false },
  { key: "promote", text: "/goal ship it", goalStatus: null, stops: true },
] as const)(
  "routes active Codex goal command $key as its own turn",
  ({ key, text, goalStatus, stops }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { events, started, steered, interrupted, layer, startFirstTurn } =
          yield* nextTurnSelectionHarness(`active-codex-goal-${key}`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const firstRun = projection.runs.find((run) => run.id === started[0]?.runId)!;
          const firstTurn = projection.providerTurns.find(
            (turn) => turn.runAttemptId === firstRun.activeAttemptId,
          )!;
          const providerThread = projection.providerThreads.find(
            (thread) => thread.id === firstTurn.providerThreadId,
          )!;

          if (key === "maintenance") {
            const sink = yield* EventSink.EventSinkV2;
            const message = projection.messages.find((row) => row.id === firstRun.userMessageId)!;
            yield* sink.write({
              events: [
                {
                  id: EventId.make("active-maintenance-message"),
                  type: "message.updated",
                  threadId,
                  runId: firstRun.id,
                  occurredAt: yield* DateTime.now,
                  payload: { ...message, text: "/compact" },
                },
              ],
            });
          }

          if (goalStatus !== null) {
            const updated = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) =>
                  event.type === "provider-thread.updated" &&
                  event.payload.id === providerThread.id &&
                  event.payload.goal?.status === goalStatus,
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped({ startImmediately: true }),
            );
            yield* Queue.offer(events, {
              type: "provider_thread.updated",
              driver,
              providerThread: {
                ...providerThread,
                goal: { objective: "ship it", status: goalStatus },
                updatedAt: yield* DateTime.now,
              },
            });
            yield* Fiber.join(updated);
          }

          const sendQueued = (name: string, prompt: string) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(name),
              threadId,
              messageId: MessageId.make(`message:${name}`),
              text: prompt,
              attachments: [],
              modelSelection: runSelection,
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
          yield* sendQueued("older-a", "older-a");
          yield* sendQueued("older-b", "older-b");
          const explicitlyQueued = key === "explicit-queue" || key === "promote";
          if (explicitlyQueued) {
            yield* sendQueued("goal", text);
          } else {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              threadId,
              commandId: CommandId.make("goal"),
              messageId: MessageId.make("message:goal"),
              text,
              attachments: [],
              modelSelection: runSelection,
              dispatchMode:
                key === "stale-target"
                  ? { type: "steer_active", targetRunId: RunId.make("run:stale") }
                  : { type: "queue_after_active" },
              ...(key === "fresh"
                ? { freshContext: true }
                : key === "stale-target"
                  ? {}
                  : { deliveryIntent: "auto" }),
              createdBy: "user",
              creationSource: "web",
            });
          }
          if (key === "promote") {
            const queued = yield* orchestrator.getThreadProjection(threadId);
            const goalRun = queued.runs.find(
              (run) => run.userMessageId === MessageId.make("message:goal"),
            )!;
            assert.lengthOf(interrupted, 0);
            yield* orchestrator.dispatch({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make("promote-goal"),
              threadId,
              queuedRunId: goalRun.id,
              targetRunId: firstRun.id,
            });
          }
          yield* worker.drain();
          const current = yield* orchestrator.getThreadProjection(threadId);
          const workOrder = current.runs
            .filter((run) => run.status === "queued")
            .toSorted(
              (left, right) =>
                (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal),
            )
            .map((run) => run.userMessageId);
          assert.deepEqual(
            workOrder,
            (stops ? ["goal", "older-a", "older-b"] : ["older-a", "older-b", "goal"]).map((name) =>
              MessageId.make(`message:${name}`),
            ),
          );
          assert.deepEqual(steered, []);
          assert.deepEqual(
            interrupted.map((input) => input.providerTurnId),
            stops ? [firstTurn.id] : [],
          );
          assert.deepEqual(
            current.turnItems
              .filter((item) => item.type === "run_interrupt_request")
              .map((item) => item.runId),
            stops ? [firstRun.id] : [],
          );
          assert.isTrue(current.runs.every((run) => run.queueHeld !== true));
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect(
  "keeps Claude goals in separate turns and refuses unsupported controls before committing",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, startFirstTurn, steered, interrupted } = yield* nextTurnSelectionHarness(
          "active-claude-goal",
          ProviderDriverKind.make("claudeAgent"),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const send = (name: string, text: string, auto = true) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(name),
              messageId: MessageId.make(`message:${name}`),
              threadId,
              text,
              attachments: [],
              modelSelection: runSelection,
              dispatchMode: { type: "queue_after_active" },
              ...(auto ? { deliveryIntent: "auto" } : {}),
              createdBy: "user",
              creationSource: "web",
            });
          const queued = yield* Effect.flip(send("resume", "/goal resume"));
          assert.include(queued.message, "Claude goals cannot be paused or resumed");

          yield* send("ordinary", "ordinary follow-up", false);
          const active = yield* orchestrator.getThreadProjection(threadId);
          const ordinary = active.runs.find(
            (run) => run.userMessageId === MessageId.make("message:ordinary"),
          );
          assert.isDefined(ordinary);
          const edit = yield* Effect.flip(
            orchestrator.dispatch({
              type: "queued-run.edit",
              commandId: CommandId.make("edit-goal"),
              runId: ordinary!.id,
              text: "/goal pause",
              threadId,
            }),
          );
          assert.include(edit.message, "Claude goals cannot be paused or resumed");

          yield* send("goal", "/goal ship it");
          yield* worker.drain();
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            after.runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
            [MessageId.make("message:ordinary"), MessageId.make("message:goal")],
          );
          assert.equal(
            after.runs.find((run) => run.userMessageId === MessageId.make("message:goal"))
              ?.queuePosition,
            1,
          );
          assert.deepEqual(steered, []);
          assert.lengthOf(interrupted, 1);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("steers a changed turn-scoped selection into a provider that cannot restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-selection-change",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const steer = (id: string, selection: ModelSelection) =>
          orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(id),
              threadId,
              messageId: MessageId.make(`message:${id}`),
              text: id,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.andThen(worker.drain()));

        yield* steer("steer-changed", composerSelection);
        const changed = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed"]);
        assert.equal(started.length, 1);
        assert.lengthOf(changed.attempts, 1);
        assert.equal(changed.runs[0]?.status, "running");
        assert.deepEqual(changed.runs[0]?.modelSelection, runSelection);
        assert.deepEqual(changed.thread.modelSelection, composerSelection);

        // Choosing the running run's selection again replaces the saved choice.
        yield* steer("steer-reverted", runSelection);
        const reverted = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted"]);
        assert.lengthOf(reverted.attempts, 1);
        assert.deepEqual(reverted.thread.modelSelection, runSelection);

        // The saved choice moves to another instance while the run keeps going.
        // Steering with the run's selection brings the thread's instance back too.
        const otherSelection = {
          instanceId: ProviderInstanceId.make("codex-work"),
          model: "other",
        };
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("switched-away"),
              type: "thread.provider-switched",
              threadId,
              providerInstanceId: otherSelection.instanceId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...reverted.thread,
                providerInstanceId: otherSelection.instanceId,
                modelSelection: otherSelection,
              },
            },
          ],
        });
        yield* steer("steer-back", runSelection);
        const back = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted", "steer-back"]);
        assert.equal(back.thread.providerInstanceId, instanceId);
        assert.deepEqual(back.thread.modelSelection, runSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("starts a steer that missed the turn on the saved next-turn selection", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-selection-follow-up",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "late steer",
          attachments: [],
          modelSelection: composerSelection,
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        // The turn ends before the worker delivers the steer, so the steer
        // becomes a follow-up turn.
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "waiting",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:steer"));
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
        assert.deepEqual(projection.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);
