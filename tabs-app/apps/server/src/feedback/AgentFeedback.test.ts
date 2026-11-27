import { assert, expect, it } from "@effect/vitest";
import {
  AgentFeedbackCard,
  type AgentFeedbackReport,
  type AgentFeedbackRequestInput,
  DEFAULT_SERVER_SETTINGS,
  OrchestrationV2TurnItemJson,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService, layerTest } from "../serverSettings.ts";
import { AgentFeedback, claimAutomaticAgentFeedback, make } from "./AgentFeedback.ts";
import { buildFeedbackTrace } from "./FeedbackTrace.ts";

const threadId = ThreadId.make("thread-approval");
const otherThreadId = ThreadId.make("thread-other");
const instanceId = ProviderInstanceId.make("codex");
const turnItemId = TurnItemId.make("turn-item:feedback-request:run-1");
const caller = {
  threadId,
  providerInstanceId: instanceId,
  providerSessionId: "session-1",
};
const report: AgentFeedbackReport = {
  kind: "bug",
  subject: "Tabs work log",
  expected: "A command row",
  actual: "A blank row",
  workaround: "",
};
const fields = { threadId, turnItemId };

const at = (ms: number) => DateTime.makeUnsafe(ms);
const makeRun = (
  ordinal: number,
  options: {
    readonly started?: boolean;
    readonly status?: string;
    readonly threadId?: ThreadId;
    readonly id?: string;
  } = {},
) => ({
  id: RunId.make(options.id ?? (ordinal === 1 ? "run-1" : `run-${ordinal}`)),
  threadId: options.threadId ?? threadId,
  ordinal,
  providerInstanceId: instanceId,
  rootNodeId: "node-root",
  status: options.status ?? "completed",
  startedAt: options.started === false ? null : at(ordinal * 60_000),
});

let nextOrdinal = 0;
const makeItem = (runId: string, fields: Record<string, unknown>) => ({
  threadId,
  runId: RunId.make(runId),
  parentItemId: null,
  ordinal: nextOrdinal++,
  status: "completed",
  startedAt: null,
  completedAt: null,
  ...fields,
});

const withService = (
  test: (fixture: {
    service: AgentFeedback["Service"];
    deliveries: Array<unknown>;
    records: Array<Record<string, unknown>>;
    restart: Effect.Effect<AgentFeedback["Service"]>;
    isPending: () => boolean;
    currentItem: () => Record<string, unknown> | undefined;
    optOut: Effect.Effect<unknown, unknown>;
    setRuns: (runs: ReadonlyArray<Record<string, unknown>>, activeRunId?: string | null) => void;
    setTurnItems: (items: ReadonlyArray<Record<string, unknown>>) => void;
    setLegacyCard: (legacy: Record<string, unknown>) => void;
  }) => Effect.Effect<void, unknown>,
  options: {
    failure?: boolean;
    inherited?: boolean;
    desktop?: boolean;
    mode?: "off" | "on-request" | "auto";
    driver?: "claudeAgent" | "codex" | "opencode2";
  } = {},
) =>
  Effect.gen(function* () {
    const thread = {
      ...caller,
      id: threadId,
      projectId: ProjectId.make("project-1"),
      title: "Private project",
      branch: "acme/secret-branch",
      worktreePath: "/srv/checkouts/acme-7",
      deletedAt: null,
      activeRunId: "run-1" as string | null,
    };
    let runs: Array<Record<string, unknown>> = [makeRun(1, { id: "run-1", status: "running" })];
    let turnItems: Array<Record<string, unknown>> = [
      makeItem("run-1", {
        type: "user_message",
        createdBy: "user",
        text: "Hello sk-test_secret12345",
      }),
    ];
    let item: Record<string, unknown> | undefined;
    const automaticClaims = new Set<string>();
    const records: Array<Record<string, unknown>> = [];
    const deliveries: Array<unknown> = [];
    const deps = Layer.mergeAll(
      layerTest({ agentFeedback: options.mode ?? "on-request" }),
      Layer.mock(ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({
            projectId: ProjectId.make("project-1"),
            title: "Acme App",
            workspaceRoot: "/srv/acme-app",
          } as never),
      }),
      Layer.mock(ProjectEnrichmentService)({
        peek: () =>
          Effect.succeed({
            repositoryIdentity: {
              canonicalKey: "github.com/acme/payments",
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: "git@github.com:acme/payments.git",
              },
              owner: "acme",
              name: "payments",
            },
            faviconPath: null,
            repositoryIdentityResolved: true,
          }),
      }),
      Layer.mock(ProviderRegistry)({
        getProviders: Effect.succeed([
          {
            instanceId,
            driver: options.driver ?? "codex",
          } as unknown as ServerProvider,
        ]),
      }),
      Layer.mock(ThreadManagementService)({
        getThreadShell: () => Effect.succeed(thread as never),
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.sync(() => {
            const filteredRuns =
              filter?.runIds !== undefined
                ? runs.filter((candidate) => filter.runIds!.includes(candidate.id as never))
                : filter?.latestRunLimit !== undefined
                  ? runs.slice(-filter.latestRunLimit)
                  : runs;
            const filteredItems =
              filter?.turnItemTypes?.includes("feedback_request") === true
                ? item === undefined
                  ? []
                  : [item]
                : turnItems.filter(
                    (candidate) =>
                      (filter?.turnItemRunIds === undefined ||
                        filter.turnItemRunIds.includes(candidate.runId as never)) &&
                      (filter?.turnItemTypes === undefined ||
                        filter.turnItemTypes.includes(candidate.type as never)),
                  );
            return {
              thread,
              runs: filteredRuns,
              turnItems: filteredItems,
            } as never;
          }),
        dispatch: (command) =>
          Effect.sync(() => {
            if (command.type !== "feedback_request.record") throw new Error("Unexpected command");
            const time = "2026-11-27T20:00:00.000Z";
            const { commandId: _commandId, turnItemId: id, ...payload } = command;
            item = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson)({
              ...payload,
              id,
              type: "feedback_request",
              threadId: options.inherited ? "original-thread" : command.threadId,
              status:
                command.feedbackStatus === "declined" || command.feedbackStatus === "cancelled"
                  ? "cancelled"
                  : "completed",
              ordinal: 2,
              title: "Feedback for Tabs",
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              startedAt: time,
              completedAt: null,
              updatedAt: time,
            });
            records.push(item);
            return {} as never;
          }),
      }),
    );
    return yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const layers = yield* Effect.context<
        | ServerSettingsService
        | ProjectStoreV2
        | ProjectEnrichmentService
        | ProviderRegistry
        | ThreadManagementService
      >();
      const build = make(
        (delivery) =>
          Effect.sync(() => {
            deliveries.push(delivery);
            return options.failure !== true;
          }),
        options.desktop ?? true,
        undefined,
        (runId, subject) =>
          Effect.sync(() => {
            const key = JSON.stringify([runId, subject]);
            if (automaticClaims.has(key)) return false;
            automaticClaims.add(key);
            return true;
          }),
      ).pipe(Effect.provideContext(layers));
      return yield* test({
        service: yield* build,
        deliveries,
        records,
        restart: Effect.sync(() => {
          thread.activeRunId = null;
        }).pipe(Effect.andThen(build)),
        isPending: () => item?.feedbackStatus === "pending",
        currentItem: () => item,
        optOut: settings.updateSettings({ agentFeedback: "off" }),
        setRuns: (nextRuns, activeRunId = nextRuns.at(-1)?.id as string | null) => {
          runs = [...nextRuns];
          thread.activeRunId = activeRunId;
        },
        setTurnItems: (nextItems) => {
          turnItems = [...nextItems];
        },
        setLegacyCard: (legacy) => {
          item = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson)(legacy);
        },
      });
    }).pipe(Effect.provide(deps));
  });

it("defaults older settings to Off", () => {
  assert.equal(DEFAULT_SERVER_SETTINGS.agentFeedback, "off");
});

it.effect("leaves the report pending for later and sends only the outline by default", () =>
  withService(({ service, restart, deliveries, isPending, currentItem }) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* service.request(caller, report), { status: "awaiting_approval" });
      assert.isTrue(isPending());
      assert.deepEqual(deliveries, []);
      const pending = currentItem();
      expect(pending?.trace).toEqual({
        turns: 1,
        textTurns: 0,
        truncated: false,
        entries: [{ turn: 1, type: "user", length: 25 }],
      });
      expect(pending?.conversationTrace).toEqual({
        turns: 1,
        textTurns: 1,
        truncated: false,
        entries: [{ turn: 1, type: "user", length: 25, text: "Hello [redacted]" }],
      });

      const restarted = yield* restart;
      yield* restarted.answer({ ...fields, answer: "send" });
      assert.deepEqual(deliveries, [
        {
          report,
          trace: {
            turns: 1,
            textTurns: 0,
            truncated: false,
            entries: [{ turn: 1, type: "user", length: 25 }],
          },
        },
      ]);
      assert.isFalse(isPending());
      expect(currentItem()?.conversationTrace).toBeUndefined();
    }),
  ),
);

it.effect("uses only the scrubbed conversation trace on explicit consent and claims once", () =>
  withService(({ service, deliveries, currentItem }) =>
    Effect.gen(function* () {
      const privateReport = { ...report, actual: "Blank for alex@example.com" };
      yield* service.request(caller, privateReport);
      yield* Effect.all(
        Array.from({ length: 2 }, () =>
          Effect.exit(
            service.answer({
              ...fields,
              answer: "send",
              includeConversation: true,
            }),
          ),
        ),
        { concurrency: "unbounded" },
      );
      const expectedTrace = {
        turns: 1,
        textTurns: 1,
        truncated: false,
        entries: [{ turn: 1, type: "user", length: 25, text: "Hello [redacted]" }],
      };
      assert.deepEqual(deliveries, [
        {
          report: { ...privateReport, actual: "Blank for [redacted]" },
          trace: expectedTrace,
        },
      ]);
      expect(currentItem()?.trace).toEqual(expectedTrace);
      expect(currentItem()?.conversationTrace).toBeUndefined();
    }),
  ),
);

it.effect(
  "allows decline after opt-out without accepting an upload and drops conversationTrace",
  () =>
    withService(({ service, deliveries, optOut, isPending, currentItem }) =>
      Effect.gen(function* () {
        yield* service.request(caller, report);
        yield* optOut;
        const refused = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
        assert.equal(refused.reason, "feedback_off");
        assert.isTrue(isPending());
        yield* service.answer({ ...fields, answer: "decline", includeConversation: true });
        assert.deepEqual(deliveries, []);
        assert.isFalse(isPending());
        expect(currentItem()?.conversationTrace).toBeUndefined();
        expect(currentItem()?.trace).toEqual({
          turns: 1,
          textTurns: 0,
          truncated: false,
          entries: [{ turn: 1, type: "user", length: 25 }],
        });
      }),
    ),
);

it.effect("refuses to send a request which belongs to another thread", () =>
  withService(
    ({ service, deliveries }) =>
      Effect.gen(function* () {
        yield* service.request(caller, report);
        const refused = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
        assert.equal(refused.reason, "not_found");
        assert.deepEqual(deliveries, []);
      }),
    { inherited: true },
  ),
);

it.effect("records a failed delivery without replaying it and drops unapproved trace text", () =>
  withService(
    ({ service, deliveries, currentItem }) =>
      Effect.gen(function* () {
        yield* service.request(caller, report);
        const first = yield* Effect.flip(
          service.answer({ ...fields, answer: "send", includeConversation: true }),
        );
        const second = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
        assert.equal(first.reason, "delivery_failed");
        assert.equal(second.reason, "already_answered");
        assert.equal(deliveries.length, 1);
        expect(currentItem()?.feedbackStatus).toBe("cancelled");
        expect(currentItem()?.conversationTrace).toBeUndefined();
        expect(currentItem()?.trace).toEqual({
          turns: 1,
          textTurns: 0,
          truncated: false,
          entries: [{ turn: 1, type: "user", length: 25 }],
        });
      }),
    { failure: true },
  ),
);

for (const options of [{ mode: "off" as const }, { desktop: false }]) {
  it.effect(`refuses to create cards when ${JSON.stringify(options)}`, () =>
    withService(
      ({ service, deliveries, isPending }) =>
        Effect.gen(function* () {
          const refused = yield* Effect.flip(service.request(caller, report));
          assert.equal(refused.code, "invalid_request");
          assert.isFalse(isPending());
          assert.deepEqual(deliveries, []);
        }),
      options,
    ),
  );
}

it.effect(
  "builds a bounded multi-turn trace with exclusions for deleted, hidden, tool output, and other participants",
  () =>
    withService(({ service, setRuns, setTurnItems, currentItem }) =>
      Effect.gen(function* () {
        const multiRuns = [
          makeRun(1),
          makeRun(2),
          makeRun(3),
          makeRun(4, { status: "rolled_back" }),
          makeRun(5),
          makeRun(6),
          makeRun(7, { id: "run-7", status: "running" }),
          makeRun(8, { started: false, status: "queued" }),
          makeRun(9, { threadId: otherThreadId, id: "run-other" }),
        ];
        setRuns(multiRuns, "run-7");
        setTurnItems([
          makeItem("run-1", { type: "user_message", createdBy: "user", text: "Turn 1 user" }),
          makeItem("run-2", {
            type: "user_message",
            createdBy: "user",
            text: "Turn 2 user\n\n<terminal_context>\n- shell:\n  SECRET_TERMINAL_OUTPUT\n</terminal_context>",
          }),
          makeItem("run-3", {
            type: "user_message",
            createdBy: "system",
            text: "System hidden prompt",
          }),
          makeItem("run-3", {
            type: "user_message",
            createdBy: "agent",
            text: "Agent wake prompt",
          }),
          makeItem("run-3", {
            type: "user_message",
            createdBy: "user",
            senderThreadId: otherThreadId,
            text: "Message from another thread",
          }),
          makeItem("run-3", { type: "user_message", createdBy: "user", text: "/compact" }),
          makeItem("run-4", {
            type: "user_message",
            createdBy: "user",
            text: "Rolled back prompt",
          }),
          makeItem("run-5", {
            type: "user_message",
            createdBy: "user",
            text: "Turn 5 in Private project on acme/secret-branch",
          }),
          makeItem("run-5", {
            type: "assistant_message",
            text: "Look at /srv/acme-app/src/a.ts with alex@example.com",
          }),
          makeItem("run-6", {
            type: "user_message",
            createdBy: "user",
            text: "Deleted item",
            deletedAt: "2026-11-27T20:00:00.000Z",
          }),
          makeItem("run-6", {
            type: "user_message",
            createdBy: "user",
            text: "Turn 6 user",
          }),
          makeItem("run-6", {
            type: "command_execution",
            input: "cat .env",
            output: "SECRET_COMMAND_OUTPUT",
            exitCode: 1,
          }),
          makeItem("run-6", {
            type: "dynamic_tool",
            toolName: "read_file",
            parentItemId: "subagent-parent",
            input: { file: "/secret" },
            output: "nested output",
          }),
          makeItem("run-6", {
            type: "dynamic_tool",
            toolName: "read_file",
            input: { file: "/secret" },
            output: "file contents",
          }),
          makeItem("run-6", {
            type: "dynamic_tool",
            toolName: "mcp__t3-code__t3_thread_read",
            status: "failed",
            startedAt: at(0),
            completedAt: at(1_500),
          }),
          makeItem("run-6", {
            type: "dynamic_tool",
            toolName: "InternalIntegrationName",
          }),
          makeItem("run-7", {
            type: "user_message",
            createdBy: "user",
            text: "Turn 7 git@github.com:acme/payments.git",
          }),
          makeItem("run-7", {
            type: "dynamic_tool",
            toolName: "mcp__t3-code__t3_feedback",
            status: "running",
          }),
          makeItem("run-other", {
            threadId: otherThreadId,
            type: "user_message",
            createdBy: "user",
            text: "Other thread message",
          }),
        ]);

        const input: AgentFeedbackRequestInput = { ...report, turns: 2, userRequested: true };
        yield* service.request(caller, input);

        const card = currentItem()!;
        const outline = card.trace as NonNullable<AgentFeedbackCard["trace"]>;
        const conversation = card.conversationTrace as NonNullable<
          AgentFeedbackCard["conversationTrace"]
        >;

        // Started non-rolled-back runs in owning thread are [1, 2, 3, 5, 6, 7] -> last 5 are turns [2, 3, 5, 6, 7]
        expect(outline.turns).toBe(5);
        expect(outline.textTurns).toBe(0);
        expect(outline.truncated).toBe(false);
        const serialized = JSON.stringify(conversation);
        expect(serialized).not.toMatch(
          /SECRET_TERMINAL_OUTPUT|System hidden|Agent wake|another thread|\/compact|Rolled back|Deleted item|cat \.env|SECRET_COMMAND_OUTPUT|nested output|file contents|Private project|acme\/secret-branch|acme-app|alex@example\.com|payments\.git|linear|Other thread/u,
        );
        expect(outline.entries).toEqual([
          { turn: 1, type: "user", length: 11 },
          { turn: 3, type: "user", length: 47 },
          { turn: 3, type: "assistant", length: 52 },
          { turn: 4, type: "user", length: 11 },
          { turn: 4, type: "tool", tool: "shell", outcome: "error" },
          { turn: 4, type: "tool", tool: "read_file", outcome: "ok" },
          { turn: 4, type: "tool", tool: "t3_thread_read", outcome: "error", durationMs: 1_500 },
          { turn: 4, type: "tool", tool: "mcp", outcome: "ok" },
          { turn: 5, type: "user", length: 39 },
        ]);
        expect(conversation.textTurns).toBe(2);
        expect(conversation.entries.filter((e) => e.text !== undefined)).toEqual([
          { turn: 4, type: "user", length: 11, text: "Turn 6 user" },
          { turn: 5, type: "user", length: 39, text: "Turn 7 [redacted]" },
        ]);
      }),
    ),
);

it("enforces entry, message character, and 16 KB byte caps in buildFeedbackTrace", () => {
  const manyRuns = Array.from({ length: 81 }, (_, index) =>
    makeRun(index + 1, { id: `run-${index + 1}` }),
  ) as unknown as Parameters<typeof buildFeedbackTrace>[0]["runs"];
  const items = [
    ...manyRuns.map((r, index) =>
      makeItem(r.id, {
        type: "user_message",
        createdBy: "user",
        text: index === 80 ? "x".repeat(1_500) : `Message ${index + 1}`,
      }),
    ),
    ...Array.from({ length: 20 }, () =>
      makeItem(manyRuns[79]!.id, { type: "command_execution", exitCode: 0 }),
    ),
  ] as unknown as Parameters<typeof buildFeedbackTrace>[0]["items"];

  const trace = buildFeedbackTrace({
    threadId,
    runs: manyRuns,
    items,
    turns: 100,
    withText: true,
    sensitive: [],
    t3Tools: ["t3_feedback"],
    driverOf: () => "codex",
    submittingRunId: manyRuns.at(-1)!.id,
  });

  expect(trace.turns).toBe(80);
  expect(trace.truncated).toBe(true);
  expect(trace.entries.length).toBeLessThanOrEqual(80);
  expect(Buffer.byteLength(JSON.stringify(trace))).toBeLessThanOrEqual(16_000);
  expect(trace.entries.at(-1)?.text).toBe("x".repeat(1_000));
});

it.effect("preserves stored legacy feedback cards without trace and supports answering them", () =>
  withService(({ service, setLegacyCard, deliveries, currentItem }) =>
    Effect.gen(function* () {
      const time = "2026-11-27T20:00:00.000Z";
      setLegacyCard({
        id: turnItemId,
        threadId,
        runId: "run-1",
        nodeId: "node-root",
        type: "feedback_request",
        status: "completed",
        ordinal: 2,
        title: "Feedback for Tabs",
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        startedAt: time,
        completedAt: null,
        updatedAt: time,
        report,
        conversation: [{ role: "user", text: "Legacy scrubbed message" }],
        feedbackStatus: "pending",
      });

      const decodedCard = Schema.decodeUnknownSync(AgentFeedbackCard)({
        threadId,
        turnItemId,
        report,
        conversation: [{ role: "user", text: "Legacy scrubbed message" }],
        feedbackStatus: "sent",
      });
      expect(decodedCard.trace).toBeUndefined();

      yield* service.answer({
        ...fields,
        answer: "send",
        includeConversation: true,
      });
      assert.deepEqual(deliveries, [
        {
          report,
          conversation: [{ role: "user", text: "Legacy scrubbed message" }],
        },
      ]);
      expect(currentItem()?.feedbackStatus).toBe("sent");
    }),
  ),
);

const automaticReport: AgentFeedbackRequestInput = {
  ...report,
  subject: "mcp__t3-code__t3_thread_read",
  userRequested: false,
  turns: 4,
};

it.effect("sends only the approved automatic category fields, once per run and tool", () =>
  withService(
    ({ service, restart, records, deliveries, optOut, setRuns }) =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          service.request(caller, {
            ...automaticReport,
            subject: "InternalProjectName",
          }),
        );
        expect(refused.message).toContain("registered Tabs tool name");
        expect(yield* service.request(caller, automaticReport)).toEqual({ status: "sent" });
        expect(deliveries).toEqual([
          { automaticReport: { kind: "bug", subject: "t3_thread_read" } },
        ]);
        expect(records).toEqual([]);
        const reopened = yield* restart;
        setRuns([makeRun(1, { id: "run-1", status: "running" })]);
        const duplicate = yield* Effect.flip(reopened.request(caller, automaticReport));
        expect(duplicate.message).toContain("automatic feedback limit");
        yield* optOut;
        expect(yield* Effect.flip(reopened.request(caller, automaticReport))).toBeDefined();
        expect(deliveries).toHaveLength(1);
      }),
    { mode: "auto" },
  ),
);

it.effect(
  "preserves approval for requested feedback and refuses unsolicited reports in When I ask",
  () =>
    withService(({ service, deliveries, isPending }) =>
      Effect.gen(function* () {
        const rejected = yield* Effect.flip(service.request(caller, automaticReport));
        expect(rejected.message).toContain("Automatic agent feedback is off");
        expect(yield* service.request(caller, report)).toEqual({ status: "awaiting_approval" });
        expect(isPending()).toBe(true);
        expect(deliveries).toEqual([]);
      }),
    ),
);

it.effect("claims automatic report delivery durably and caps distinct subjects in SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runId = RunId.make("run:automatic-feedback");
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${threadId}, 1, 'codex', 'running', 'now', '{}')
    `;
    const claim = claimAutomaticAgentFeedback(sql);
    expect(yield* claim(runId, "t3_thread_read")).toBe(true);
    expect(yield* claimAutomaticAgentFeedback(sql)(runId, "t3_thread_read")).toBe(false);
    expect(yield* claim(runId, "workspace")).toBe(true);
    expect(yield* claim(runId, "t3_workflow")).toBe(true);
    expect(yield* claim(runId, "t3_thread_organize")).toBe(false);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
