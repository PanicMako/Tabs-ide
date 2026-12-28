import { assert, it as effectIt } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { describe, expect, it } from "vitest";

import {
  OPEN_REMOTE_DELEGATED_TASK,
  REMOTE_DELEGATED_TASK_CONDITION,
  remoteTaskScopeMatches,
} from "./remoteDelegatedTask.ts";

describe("remote delegated task index predicates", () => {
  it("selects app-owned remote tasks without local child threads", () => {
    expect(REMOTE_DELEGATED_TASK_CONDITION).toContain("origin = 'app_owned'");
    expect(REMOTE_DELEGATED_TASK_CONDITION).toContain("child_thread_id IS NULL");
    expect(REMOTE_DELEGATED_TASK_CONDITION).toContain("$.remoteChild");
  });

  it("keeps active tasks and outstanding remote stops recoverable", () => {
    expect(OPEN_REMOTE_DELEGATED_TASK).toContain("$.result");
    expect(OPEN_REMOTE_DELEGATED_TASK).toContain("'cancelled', 'interrupted'");
    expect(OPEN_REMOTE_DELEGATED_TASK).toContain("$.remoteChild.stoppedThere");
  });

  it("rejects lifecycle reports from a different parent or destination environment", () => {
    const reserved = {
      taskThreadId: "thread:parent",
      parentThreadId: "thread:parent",
      reservedEnvironmentId: "environment:one",
      reportedEnvironmentId: "environment:one",
      reservedChildThreadId: "thread:child",
      reportedChildThreadId: "thread:child",
    };
    expect(remoteTaskScopeMatches(reserved)).toBe(true);
    expect(remoteTaskScopeMatches({ ...reserved, parentThreadId: "thread:other" })).toBe(false);
    expect(
      remoteTaskScopeMatches({ ...reserved, reportedEnvironmentId: "environment:other" }),
    ).toBe(false);
    expect(
      remoteTaskScopeMatches({ ...reserved, reportedChildThreadId: "thread:other-child" }),
    ).toBe(false);
  });

  it("keeps local child tasks outside remote recovery", () => {
    expect(REMOTE_DELEGATED_TASK_CONDITION).toContain("child_thread_id IS NULL");
    expect(REMOTE_DELEGATED_TASK_CONDITION).toContain(
      "json_type(payload_json, '$.remoteChild') = 'object'",
    );
  });

  effectIt.effect(
    "replays a remote reservation and verified child binding without a local child",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:remote-replay");
        const runId = RunId.make("run:remote-replay");
        const taskId = NodeId.make("node:remote-replay");
        const envId = EnvironmentId.make("environment:remote-replay");
        const driver = ProviderDriverKind.make("codex");
        const instanceId = ProviderInstanceId.make("codex");
        yield* store.apply({
          id: EventId.make("event:remote-replay:thread"),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project:remote-replay"),
            title: "Remote parent",
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });
        const reservation = {
          id: taskId,
          threadId,
          runId,
          parentNodeId: NodeId.make("node:parent"),
          origin: "app_owned" as const,
          createdBy: "agent" as const,
          driver,
          providerInstanceId: instanceId,
          providerThreadId: null,
          childThreadId: null,
          remoteChild: { environmentId: envId, label: "Remote" },
          nativeTaskRef: null,
          prompt: "implement",
          title: null,
          model: "gpt-5.4",
          status: "pending" as const,
          result: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
        };
        yield* store.apply({
          id: EventId.make("event:remote-replay:reserved"),
          type: "subagent.updated",
          threadId,
          runId,
          nodeId: taskId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: reservation,
        });
        yield* store.apply({
          id: EventId.make("event:remote-replay:bound"),
          type: "subagent.updated",
          threadId,
          runId,
          nodeId: taskId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            ...reservation,
            remoteChild: {
              environmentId: envId,
              threadId: ThreadId.make("thread:remote-child"),
              label: "Remote",
            },
            status: "running",
          },
        });
        const records = yield* store.getThreadRecords(threadId, ["subagents"]);
        assert.strictEqual(records.subagents.length, 1);
        assert.strictEqual(records.subagents[0]?.remoteChild?.environmentId, envId);
        assert.strictEqual(records.subagents[0]?.childThreadId, null);
        assert.strictEqual(records.subagents[0]?.status, "running");
      }).pipe(
        Effect.provide(Layer.mergeAll(ProjectionStore.layerMemory, SqlitePersistence.layerMemory)),
      ),
  );
});
