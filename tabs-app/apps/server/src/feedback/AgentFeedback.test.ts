import { assert, it } from "@effect/vitest";
import {
  type AgentFeedbackReport,
  DEFAULT_SERVER_SETTINGS,
  OrchestrationV2TurnItemJson,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService, layerTest } from "../serverSettings.ts";
import { AgentFeedback, make } from "./AgentFeedback.ts";

const threadId = ThreadId.make("thread-approval");
const turnItemId = TurnItemId.make("turn-item:feedback-request:run-1");
const caller = {
  threadId,
  providerInstanceId: ProviderInstanceId.make("codex"),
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
const conversation = [{ role: "user", text: "Hello [redacted]" }];

const withService = (
  test: (fixture: {
    service: AgentFeedback["Service"];
    deliveries: Array<unknown>;
    restart: Effect.Effect<AgentFeedback["Service"]>;
    isPending: () => boolean;
    optOut: Effect.Effect<unknown, unknown>;
  }) => Effect.Effect<void, unknown>,
  options: {
    failure?: boolean;
    inherited?: boolean;
    desktop?: boolean;
    mode?: "off" | "on-request";
  } = {},
) =>
  Effect.gen(function* () {
    const thread = {
      ...caller,
      id: threadId,
      projectId: ProjectId.make("project-1"),
      title: "Private project",
      branch: null,
      worktreePath: null,
      deletedAt: null,
      activeRunId: "run-1" as string | null,
    };
    let item: Record<string, unknown> | undefined;
    const deliveries: Array<unknown> = [];
    const deps = Layer.mergeAll(
      layerTest({ agentFeedback: options.mode ?? "on-request" }),
      Layer.mock(ProjectStoreV2)({ get: () => Effect.succeed(Option.none()) }),
      Layer.mock(ThreadManagementService)({
        getThreadShell: () => Effect.succeed(thread as never),
        getThreadRecords: () =>
          Effect.succeed({
            thread,
            runs: [
              {
                id: "run-1",
                rootNodeId: "node-root",
                providerInstanceId: caller.providerInstanceId,
              },
            ],
            turnItems: [
              {
                type: "user_message",
                ordinal: 1,
                parentItemId: null,
                text: "Hello sk-test_secret12345",
              },
              ...(item === undefined ? [] : [item]),
            ],
          } as never),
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
            });
            return {} as never;
          }),
      }),
    );
    return yield* Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      const layers = yield* Effect.context<
        ServerSettingsService | ProjectStoreV2 | ThreadManagementService
      >();
      const build = make(
        (delivery) =>
          Effect.sync(() => {
            deliveries.push(delivery);
            return options.failure !== true;
          }),
        options.desktop ?? true,
      ).pipe(Effect.provideContext(layers));
      return yield* test({
        service: yield* build,
        deliveries,
        restart: Effect.sync(() => {
          thread.activeRunId = null;
        }).pipe(Effect.andThen(build)),
        isPending: () => item?.feedbackStatus === "pending",
        optOut: settings.updateSettings({ agentFeedback: "off" }),
      });
    }).pipe(Effect.provide(deps));
  });

it("defaults older settings to Off", () => {
  assert.equal(DEFAULT_SERVER_SETTINGS.agentFeedback, "off");
});

it.effect("leaves the report pending for later and omits the conversation by default", () =>
  withService(({ service, restart, deliveries, isPending }) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* service.request(caller, report), { status: "awaiting_approval" });
      assert.isTrue(isPending());
      assert.deepEqual(deliveries, []);
      const restarted = yield* restart;
      yield* restarted.answer({ ...fields, answer: "send" });
      assert.deepEqual(deliveries, [{ report }]);
      assert.isFalse(isPending());
    }),
  ),
);

it.effect("uses only the scrubbed preview on explicit attachment consent and claims once", () =>
  withService(({ service, deliveries }) =>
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
      assert.deepEqual(deliveries, [
        {
          report: { ...privateReport, actual: "Blank for [redacted]" },
          conversation,
        },
      ]);
    }),
  ),
);

it.effect("allows decline after opt-out without accepting an upload", () =>
  withService(({ service, deliveries, optOut, isPending }) =>
    Effect.gen(function* () {
      yield* service.request(caller, report);
      yield* optOut;
      const refused = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
      assert.equal(refused.reason, "feedback_off");
      assert.isTrue(isPending());
      yield* service.answer({ ...fields, answer: "decline", includeConversation: true });
      assert.deepEqual(deliveries, []);
      assert.isFalse(isPending());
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

it.effect("records a failed delivery without replaying it", () =>
  withService(
    ({ service, deliveries }) =>
      Effect.gen(function* () {
        yield* service.request(caller, report);
        const first = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
        const second = yield* Effect.flip(service.answer({ ...fields, answer: "send" }));
        assert.equal(first.reason, "delivery_failed");
        assert.equal(second.reason, "already_answered");
        assert.equal(deliveries.length, 1);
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
