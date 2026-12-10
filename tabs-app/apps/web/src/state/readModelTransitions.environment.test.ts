import {
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2TurnItem,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

import type { Project, Thread } from "../types";
import {
  applyThreadProjection,
  markThreadVisited,
  reorderProjects,
  setError,
  setThreadBranch,
  syncV2ShellSnapshot,
  toggleProject,
  type AppState,
} from "./readModelTransitions";

const threadId = ThreadId.make("thread-1");
const localEnvironment = EnvironmentId.make("environment-local");
const remoteEnvironment = EnvironmentId.make("environment-remote");

function makeThread(environmentId: EnvironmentId, overrides: Partial<Thread> = {}): Thread {
  return {
    id: threadId,
    environmentId,
    error: null,
    branch: "main",
    worktreePath: null,
    lastVisitedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  } as Thread;
}

function makeState(): AppState {
  return {
    projects: [],
    threads: [makeThread(localEnvironment), makeThread(remoteEnvironment)],
    threadsHydrated: true,
  };
}

function makeProject(environmentId: EnvironmentId, id: string, expanded = false): Project {
  return {
    id: ProjectId.make(id),
    environmentId,
    cwd: `/${environmentId}/${id}`,
    expanded,
  } as Project;
}

describe("environment-scoped read model mutations", () => {
  it("uses T3 app run ordinals and omits baseline and unfinished checkpoints", () => {
    const timestamp = DateTime.makeUnsafe("2026-01-01T01:00:00Z");
    const checkpoint = { capturedAt: timestamp, files: [], status: "ready" };
    const projection = {
      thread: {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: "Worker thread",
        modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
        createdAt: timestamp,
      },
      updatedAt: timestamp,
      runs: [
        { id: "completed", status: "completed" },
        { id: "running", status: "running" },
      ],
      messages: [
        {
          id: "worker-answer",
          role: "assistant",
          runId: "completed",
          text: "Finished",
          createdAt: timestamp,
          updatedAt: timestamp,
          streaming: false,
        },
      ],
      plans: [],
      checkpoints: [
        { ...checkpoint, id: "baseline", appRunOrdinal: null, runId: null, ordinalWithinScope: 0 },
        {
          ...checkpoint,
          id: "finished",
          appRunOrdinal: 4,
          runId: "completed",
          ordinalWithinScope: 1,
        },
        {
          ...checkpoint,
          id: "unfinished",
          appRunOrdinal: 5,
          runId: "running",
          ordinalWithinScope: 2,
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    const stock = applyThreadProjection(makeState(), projection, remoteEnvironment, "t3");
    expect(stock.threads[1]!.turnDiffSummaries).toMatchObject([
      { turnId: "finished", checkpointTurnCount: 4, assistantMessageId: "worker-answer" },
    ]);
    const tabs = applyThreadProjection(makeState(), projection, remoteEnvironment);
    expect(tabs.threads[1]!.turnDiffSummaries.map((entry) => entry.checkpointTurnCount)).toEqual([
      0, 1, 2,
    ]);
  });

  it("classifies a live supersession and respects a bounded page's server decision", () => {
    const before = DateTime.makeUnsafe("2026-01-01T01:00:00Z");
    const cut = DateTime.makeUnsafe("2026-01-01T01:00:01Z");
    const runId = RunId.make("run");
    const messageId = MessageId.make("assistant");
    const assistant = {
      id: TurnItemId.make("assistant-item"),
      messageId,
      threadId,
      type: "assistant_message",
      runId,
      nodeId: NodeId.make("message-node"),
      ordinal: 1,
      startedAt: before,
      completedAt: before,
      updatedAt: before,
      status: "completed",
      text: "First answer",
      streaming: false,
      title: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
    } satisfies OrchestrationV2TurnItem;
    const row = { visibility: "local", item: assistant };
    const projection = {
      thread: {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: "Steered",
        modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
        createdAt: before,
      },
      updatedAt: cut,
      messages: [
        {
          id: "assistant",
          role: "assistant",
          runId: "run",
          text: "First answer",
          createdAt: before,
          updatedAt: before,
          streaming: false,
        },
      ],
      attempts: [
        {
          id: "attempt",
          runId: "run",
          rootNodeId: "old-root",
          status: "superseded",
          completedAt: cut,
        },
      ],
      nodes: [{ id: "message-node", rootNodeId: "old-root" }],
      turnItems: [assistant],
      visibleTurnItems: [row],
      runs: [],
      plans: [],
      providerThreads: [],
      checkpoints: [],
    } as unknown as OrchestrationV2ThreadProjection;
    const read = (input: OrchestrationV2ThreadProjection) =>
      applyThreadProjection(makeState(), input, remoteEnvironment).threads[1]!.messages[0];
    expect(read(projection)?.supersededReply).toBe(true);
    expect(
      read({
        ...projection,
        visibleTurnItems: [{ ...projection.visibleTurnItems[0]!, supersededReply: false }],
      })?.supersededReply,
    ).toBe(false);
    expect(
      read({
        ...projection,
        turnItems: [
          ...projection.turnItems,
          {
            ...assistant,
            id: TurnItemId.make("tool"),
            ordinal: 2,
            type: "command_execution",
            input: "verify",
          },
        ],
      })?.supersededReply,
    ).toBe(false);
  });

  it("keeps the owning shell's background work when applying a bounded projection", () => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const pendingBackgroundTasks = [{ taskId: "remote-task", kind: "command" }];
    const conversationReference =
      "[Remote conversation](</5b351a7a-b1e4-4b6a-adf2-123456789012/ab9d0d12-d1b3-474b-92d1-123456789012#conversation>)";
    const snapshot = {
      projects: [],
      threads: [
        {
          id: threadId,
          projectId: ProjectId.make("project-1"),
          title: `${conversationReference.slice(0, 50)}...`,
          providerInstanceId: "codex",
          modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
          lineage: {},
          createdAt: timestamp,
          updatedAt: timestamp,
          pendingBackgroundTasks,
        },
      ],
    } as unknown as OrchestrationV2ShellSnapshot;
    const state = syncV2ShellSnapshot(makeState(), snapshot, remoteEnvironment);
    expect(state.threads[0]?.pendingBackgroundTasks).toBeUndefined();
    expect(state.threads[1]?.pendingBackgroundTasks).toEqual(pendingBackgroundTasks);
    expect(state.threads[1]?.title).toBe("Remote conversation");
    const projection = {
      thread: {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: conversationReference,
        activeProviderThreadId: "current",
        modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: timestamp,
      },
      updatedAt: timestamp,
      messages: [],
      runs: [],
      providerThreads: [
        { id: "old", goal: { status: "paused", objective: "Previous goal" } },
        { id: "current", goal: { status: "active", objective: "Current goal" } },
      ],
      plans: [],
      checkpoints: [],
    } as unknown as OrchestrationV2ThreadProjection;
    const next = applyThreadProjection(state, projection, remoteEnvironment);
    expect(next.threads[0]).toBe(state.threads[0]);
    expect(next.threads[1]).toMatchObject({
      environmentId: remoteEnvironment,
      title: "Remote conversation",
      goal: { status: "active", objective: "Current goal" },
      pendingBackgroundTasks,
    });
  });
  it("keeps delivered steering intent and excludes undelivered messages", () => {
    const state = makeState();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const message = (id: string, text: string) => ({
      id,
      threadId,
      role: "user",
      text,
      attachments: [],
      streaming: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const projection = {
      thread: {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: "Scheduled",
        modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
        runtimeMode: "full-access",
        interactionMode: "default",
        createdAt: timestamp,
      },
      updatedAt: timestamp,
      messages: [
        message("sent", "Already sent"),
        message("later", "Send this tomorrow"),
        message("deleted", "Removed from the queue"),
      ],
      visibleTurnItems: [
        {
          visibility: "local",
          item: {
            type: "user_message",
            messageId: "sent",
            inputIntent: "promoted_queued_to_steer",
          },
        },
      ],
      runs: [
        {
          id: "run-1",
          ordinal: 1,
          status: "completed",
          userMessageId: "sent",
          requestedAt: timestamp,
        },
        {
          id: "run-2",
          ordinal: 2,
          status: "queued",
          userMessageId: "later",
          requestedAt: timestamp,
          scheduledFor: "2026-01-02T09:00:00.000Z",
        },
        {
          id: "run-3",
          ordinal: 3,
          status: "cancelled",
          userMessageId: "deleted",
          requestedAt: timestamp,
          startedAt: null,
        },
      ],
      plans: [],
      checkpoints: [],
    } as unknown as OrchestrationV2ThreadProjection;
    const thread = applyThreadProjection(state, projection, remoteEnvironment).threads[1]!;
    expect(thread.messages).toMatchObject([
      { id: "sent", inputIntent: "promoted_queued_to_steer" },
    ]);
    expect(thread.queuedRuns).toMatchObject([
      {
        userMessageId: "later",
        text: "Send this tomorrow",
        scheduledFor: "2026-01-02T09:00:00.000Z",
      },
    ]);
  });

  it("updates errors only in the requested environment", () => {
    const next = setError(makeState(), threadId, "remote failure", remoteEnvironment);
    expect(next.threads.map((thread) => thread.error)).toEqual([null, "remote failure"]);
  });

  it("updates branch state only in the requested environment", () => {
    const next = setThreadBranch(
      makeState(),
      threadId,
      "feature/remote",
      "/remote/worktree",
      remoteEnvironment,
    );
    expect(next.threads.map((thread) => thread.branch)).toEqual(["main", "feature/remote"]);
  });

  it("marks only the requested environment copy as visited", () => {
    const next = markThreadVisited(
      makeState(),
      threadId,
      "2026-02-01T00:00:00.000Z",
      remoteEnvironment,
    );
    expect(next.threads.map((thread) => thread.lastVisitedAt)).toEqual([
      "2026-01-01T00:00:00.000Z",
      "2026-02-01T00:00:00.000Z",
    ]);
  });

  it("toggles only the requested environment copy of a project", () => {
    const state = makeState();
    state.projects = [
      makeProject(localEnvironment, "project-1"),
      makeProject(remoteEnvironment, "project-1"),
    ];
    const next = toggleProject(state, ProjectId.make("project-1"), remoteEnvironment);
    expect(next.projects.map((project) => project.expanded)).toEqual([false, true]);
  });

  it("reorders exact scoped projects even when their local ids collide", () => {
    const state = makeState();
    state.projects = [
      makeProject(localEnvironment, "project-1"),
      makeProject(remoteEnvironment, "project-1"),
      makeProject(remoteEnvironment, "project-2"),
    ];
    const next = reorderProjects(
      state,
      ProjectId.make("project-1"),
      ProjectId.make("project-2"),
      remoteEnvironment,
      remoteEnvironment,
    );
    expect(next.projects.map((project) => project.cwd)).toEqual([
      "/environment-local/project-1",
      "/environment-remote/project-2",
      "/environment-remote/project-1",
    ]);
  });
});
