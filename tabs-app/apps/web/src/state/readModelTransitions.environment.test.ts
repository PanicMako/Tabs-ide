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
import { describe, expect, it, vi } from "vitest";

import {
  createCustomerProfile,
  deleteCustomerProfile,
  switchCustomerProfile,
} from "../connection/customerProfiles";
import { bindLegacySocketOrigin } from "../connection/legacySocket";
import { createMemoryStorage } from "../lib/storage";
import type { Project, Thread } from "../types";
import { appAtomRegistry } from "./atomRegistry";
import {
  readModelStateAtom,
  removeEnvironmentReadModelFromAtoms,
  reorderProjectsInAtoms,
  setProjectExpandedInAtoms,
  toggleProjectInAtoms,
} from "./readModel";
import {
  applyShellStreamItem,
  applyThreadProjection,
  markThreadVisited,
  persistAppState,
  readPersistedAppState,
  removeEnvironmentReadModel,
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

function projectSnapshot(
  environmentId: EnvironmentId,
  ids: string[],
): OrchestrationV2ShellSnapshot {
  const at = "2026-11-11T00:00:00.000Z";
  return {
    schemaVersion: 1,
    snapshotSequence: 5,
    projects: ids.map((id) => ({
      id: ProjectId.make(id),
      title: id,
      workspaceRoot: `/${environmentId}/${id}`,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    })),
    threads: [],
    archivedThreads: [],
  };
}

describe("environment-scoped read model mutations", () => {
  it("keeps attachment previews on the verified machine behind a legacy link", () => {
    const location = new URL("https://app.example/");
    location.searchParams.set("tabsWsUrl", "wss://link.example/ws?wsTicket=untrusted");
    location.searchParams.set("tabsEnvironmentId", remoteEnvironment);
    vi.stubGlobal("window", { location, localStorage: createMemoryStorage() });
    const profile = createCustomerProfile({
      name: "Customer",
      machineIds: [remoteEnvironment],
      localProjectIds: [],
    });
    const at = "2026-01-01T00:00:00.000Z";
    const projection = {
      thread: {
        id: threadId,
        projectId: ProjectId.make("project-1"),
        title: "Image",
        modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
        createdAt: at,
      },
      updatedAt: at,
      messages: [
        {
          id: "one",
          role: "user",
          text: "Image",
          attachments: [{ type: "image", id: "file/one" }],
          streaming: false,
          createdAt: at,
          updatedAt: at,
        },
      ],
      runs: [],
      plans: [],
      checkpoints: [],
    } as unknown as OrchestrationV2ThreadProjection;
    function attachment(owner: EnvironmentId) {
      const next = applyThreadProjection(makeState(), projection, owner);
      return next.threads.find((thread) => thread.environmentId === owner)!.messages[0]!
        .attachments![0]!;
    }
    try {
      expect(attachment(remoteEnvironment)).toHaveProperty(
        "previewUrl",
        "https://link.example/attachments/file%2Fone",
      );
      switchCustomerProfile(profile.id);
      expect(attachment(remoteEnvironment)).not.toHaveProperty("previewUrl");
      const release = bindLegacySocketOrigin(
        remoteEnvironment,
        "wss://saved.example/ws?wsTicket=secret",
      );
      try {
        expect(attachment(remoteEnvironment)).toHaveProperty(
          "previewUrl",
          "https://saved.example/attachments/file%2Fone",
        );
        expect(attachment(localEnvironment)).not.toHaveProperty("previewUrl");
      } finally {
        release();
      }
      expect(attachment(remoteEnvironment)).not.toHaveProperty("previewUrl");
    } finally {
      switchCustomerProfile("personal");
      deleteCustomerProfile(profile.id);
      vi.unstubAllGlobals();
    }
  });

  it("restores the same interleaved order whichever machine connects first", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    try {
      const saved = [
        makeProject(remoteEnvironment, "one"),
        makeProject(localEnvironment, "one"),
        makeProject(remoteEnvironment, "two"),
        makeProject(localEnvironment, "two"),
      ];
      persistAppState({ ...makeState(), projects: saved });
      for (const order of [
        [localEnvironment, remoteEnvironment],
        [remoteEnvironment, localEnvironment],
      ]) {
        let state = readPersistedAppState();
        for (const owner of order) {
          state = syncV2ShellSnapshot(state, projectSnapshot(owner, ["two", "one"]), owner);
        }
        expect(state.projects.map((row) => row.cwd)).toEqual(saved.map((row) => row.cwd));
      }
    } finally {
      storage.setItem("tabs:renderer-state:v9", "{}");
      readPersistedAppState();
      vi.unstubAllGlobals();
    }
  });

  it("shifts offline positions when another machine deletes a preceding project", () => {
    const state = {
      ...makeState(),
      projects: [
        makeProject(localEnvironment, "one"),
        makeProject(remoteEnvironment, "one"),
        makeProject(localEnvironment, "two"),
      ],
    };
    const offline = removeEnvironmentReadModel(state, remoteEnvironment);
    const removed = applyShellStreamItem(
      offline,
      {
        kind: "project.removed",
        projectId: ProjectId.make("one"),
        sequence: 6,
      },
      localEnvironment,
    );
    const restored = syncV2ShellSnapshot(
      removed,
      projectSnapshot(remoteEnvironment, ["one"]),
      remoteEnvironment,
    );
    expect(restored.projects.map((row) => row.environmentId)).toEqual([
      remoteEnvironment,
      localEnvironment,
    ]);
  });

  it("retains only layout when quitting offline and forgets it when removing the machine", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    try {
      const local = makeProject(localEnvironment, "same", true);
      const first = makeProject(remoteEnvironment, "other", false);
      const last = makeProject(remoteEnvironment, "same", false);
      const offline = removeEnvironmentReadModel(
        { ...makeState(), projects: [first, local, last] },
        remoteEnvironment,
      );
      persistAppState(offline);
      const raw = storage.getItem("tabs:renderer-state:v9")!;
      expect(raw).not.toContain(first.cwd);
      expect(raw).not.toContain(local.cwd);
      expect(raw).not.toContain(threadId);
      const localSnapshot = projectSnapshot(localEnvironment, ["same"]);
      const remoteSnapshot = projectSnapshot(remoteEnvironment, ["same", "other"]);
      const reboot = () =>
        syncV2ShellSnapshot(readPersistedAppState(), localSnapshot, localEnvironment);
      const stillOffline = reboot();
      expect(stillOffline.projects.map((project) => project.cwd)).toEqual([local.cwd]);
      persistAppState(stillOffline);
      const restored = syncV2ShellSnapshot(reboot(), remoteSnapshot, remoteEnvironment);
      expect(restored.projects.map((project) => [project.cwd, project.expanded])).toEqual([
        [first.cwd, false],
        [local.cwd, true],
        [last.cwd, false],
      ]);
      persistAppState(removeEnvironmentReadModel(stillOffline, remoteEnvironment, "forget"));
      expect(storage.getItem("tabs:renderer-state:v9")).not.toContain(remoteEnvironment);
      const readded = syncV2ShellSnapshot(reboot(), remoteSnapshot, remoteEnvironment);
      expect(readded.projects.map((project) => project.cwd)).toEqual([
        local.cwd,
        last.cwd,
        first.cwd,
      ]);
      expect(readded.projects.every((project) => project.expanded)).toBe(true);
    } finally {
      storage.setItem("tabs:renderer-state:v9", "{}");
      readPersistedAppState();
      vi.unstubAllGlobals();
    }
  });

  it("reads the previous path-based order and folds before moving to project IDs", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    try {
      const first = makeProject(remoteEnvironment, "two");
      const second = makeProject(remoteEnvironment, "one");
      const keys = [first, second].map(({ environmentId, cwd }) =>
        JSON.stringify([environmentId, cwd]),
      );
      storage.setItem(
        "tabs:renderer-state:v9",
        JSON.stringify({
          projectOrderKeys: keys,
          expandedProjectKeys: keys.slice(1),
        }),
      );
      for (let boot = 0; boot < 2; boot++) {
        const state = syncV2ShellSnapshot(
          readPersistedAppState(),
          projectSnapshot(remoteEnvironment, ["one", "two"]),
          remoteEnvironment,
        );
        expect(state.projects.map(({ id, expanded }) => [id, expanded])).toEqual([
          ["two", false],
          ["one", true],
        ]);
        persistAppState(state);
        expect(storage.getItem("tabs:renderer-state:v9")).not.toContain(first.cwd);
      }
    } finally {
      storage.setItem("tabs:renderer-state:v9", "{}");
      readPersistedAppState();
      vi.unstubAllGlobals();
    }
  });

  it("saves scoped layout edits immediately, including a fully collapsed list", () => {
    const storage = createMemoryStorage();
    const initial = appAtomRegistry.get(readModelStateAtom);
    vi.stubGlobal("window", { localStorage: storage });
    try {
      appAtomRegistry.set(readModelStateAtom, {
        ...makeState(),
        projects: [
          makeProject(remoteEnvironment, "one", true),
          makeProject(remoteEnvironment, "two", true),
        ],
      });
      reorderProjectsInAtoms(
        ProjectId.make("two"),
        ProjectId.make("one"),
        remoteEnvironment,
        remoteEnvironment,
      );
      toggleProjectInAtoms(ProjectId.make("two"), remoteEnvironment);
      setProjectExpandedInAtoms(ProjectId.make("one"), false, remoteEnvironment);
      const boot = readPersistedAppState();
      const saved = syncV2ShellSnapshot(
        boot,
        projectSnapshot(remoteEnvironment, ["one", "two", "new"]),
        remoteEnvironment,
      );
      expect(saved.projects.map(({ id, expanded }) => [id, expanded])).toEqual([
        ["two", false],
        ["one", false],
        ["new", true],
      ]);
      removeEnvironmentReadModelFromAtoms(remoteEnvironment);
      expect(storage.getItem("tabs:renderer-state:v9")).not.toContain(`/${remoteEnvironment}/`);
      removeEnvironmentReadModelFromAtoms(remoteEnvironment, "forget");
      expect(storage.getItem("tabs:renderer-state:v9")).not.toContain(remoteEnvironment);
    } finally {
      storage.setItem("tabs:renderer-state:v9", "{}");
      readPersistedAppState();
      vi.unstubAllGlobals();
      appAtomRegistry.set(readModelStateAtom, initial);
    }
  });

  it("keeps positions across two overlapping outages, including identical project IDs", () => {
    const third = EnvironmentId.make("third");
    const first = makeProject(remoteEnvironment, "same", false);
    const second = makeProject(third, "same", true);
    const local = makeProject(localEnvironment, "same", false);
    const state = { ...makeState(), projects: [first, second, local] };
    const offline = removeEnvironmentReadModel(
      removeEnvironmentReadModel(state, remoteEnvironment),
      third,
    );
    const partial = syncV2ShellSnapshot(offline, projectSnapshot(third, ["same"]), third);
    expect(partial.projects.map(({ environmentId }) => environmentId)).toEqual([
      third,
      localEnvironment,
    ]);
    const live = syncV2ShellSnapshot(
      partial,
      projectSnapshot(remoteEnvironment, ["same"]),
      remoteEnvironment,
    );
    expect(live.projects.map(({ environmentId, expanded }) => [environmentId, expanded])).toEqual([
      [remoteEnvironment, false],
      [third, true],
      [localEnvironment, false],
    ]);
    expect(live.offlineProjectPositions).toBeUndefined();
  });

  it("restores project positions and expansion on reconnect without retaining remote work", () => {
    const local = makeProject(localEnvironment, "matching-id", true);
    const first = makeProject(remoteEnvironment, "second", true);
    const last = makeProject(remoteEnvironment, "matching-id", false);
    const state = { ...makeState(), projects: [first, local, last] };
    const offline = removeEnvironmentReadModel(state, remoteEnvironment);
    expect(offline.projects).toEqual([local]);
    expect(offline.threads).toEqual([state.threads[0]]);
    expect(JSON.stringify(offline)).not.toContain(first.cwd);

    const snapshot = projectSnapshot(remoteEnvironment, ["matching-id", "second"]);
    const live = syncV2ShellSnapshot(offline, snapshot, remoteEnvironment);
    expect(
      live.projects.map(({ id, environmentId, expanded }) => [id, environmentId, expanded]),
    ).toEqual([
      ["second", remoteEnvironment, true],
      ["matching-id", localEnvironment, true],
      ["matching-id", remoteEnvironment, false],
    ]);
    expect(live.threads).toEqual([state.threads[0]]);
    const refreshed = syncV2ShellSnapshot(live, snapshot, remoteEnvironment);
    expect(refreshed.projects).toEqual(live.projects);
  });

  it("discards missing projects and restores a fully collapsed machine only once", () => {
    const local = makeProject(localEnvironment, "matching-id", true);
    const state = {
      ...makeState(),
      projects: [
        local,
        makeProject(remoteEnvironment, "removed"),
        makeProject(remoteEnvironment, "matching-id"),
      ],
    };
    const offline = removeEnvironmentReadModel(state, remoteEnvironment);
    const snapshot = projectSnapshot(remoteEnvironment, ["matching-id", "new"]);
    const live = syncV2ShellSnapshot(offline, snapshot, remoteEnvironment);
    expect(live.projects.map(({ id, expanded }) => [id, expanded])).toEqual([
      ["matching-id", true],
      ["matching-id", false],
      ["new", true],
    ]);
    const reopened = toggleProject(live, ProjectId.make("matching-id"), remoteEnvironment);
    const refreshed = syncV2ShellSnapshot(reopened, snapshot, remoteEnvironment);
    expect(refreshed.projects.every((project) => project.expanded)).toBe(true);
  });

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

  it("maps snooze wake requests and auto-settle exemptions only to their owning environment", () => {
    const at = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const snapshot = {
      projects: [],
      threads: [
        {
          id: threadId,
          projectId: ProjectId.make("project-1"),
          title: "Waiting",
          providerInstanceId: "codex",
          modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
          lineage: {},
          createdAt: at,
          updatedAt: at,
          pendingRuntimeRequest: { kind: "user_input", createdAt: at },
          autoSettleDisabledAt: at,
        },
      ],
    } as unknown as OrchestrationV2ShellSnapshot;
    const state = syncV2ShellSnapshot(makeState(), snapshot, remoteEnvironment);
    expect(state.threads[0]?.autoSettleDisabledAt).toBeUndefined();
    expect(state.threads[1]).toMatchObject({
      autoSettleDisabledAt: DateTime.formatIso(at),
      sidebarWork: {
        needsAttention: true,
        pendingRequest: { approval: false, createdAt: DateTime.formatIso(at) },
      },
    });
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

  it("preserves activeOrderKey per environment when syncing projections", () => {
    const at = "2026-12-20T00:00:00.000Z";
    const projection = (activeOrderKey: string | null) =>
      ({
        thread: {
          id: threadId,
          projectId: ProjectId.make("project-1"),
          title: "Ordered",
          modelSelection: { instanceId: "codex", model: "gpt-5", options: [] },
          createdAt: at,
          activeOrderKey,
        },
        updatedAt: at,
        messages: [],
        runs: [],
        plans: [],
        checkpoints: [],
      }) as unknown as OrchestrationV2ThreadProjection;
    let state = applyThreadProjection(makeState(), projection("f"), localEnvironment);
    state = applyThreadProjection(state, projection("t"), remoteEnvironment);
    expect(state.threads.map((thread) => [thread.environmentId, thread.activeOrderKey])).toEqual([
      [localEnvironment, "f"],
      [remoteEnvironment, "t"],
    ]);
  });
});
