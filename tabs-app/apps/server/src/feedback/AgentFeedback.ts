import * as OS from "node:os";
import {
  type AgentFeedbackAnswerInput,
  type AgentFeedbackReport,
  AgentFeedbackRequestError,
  type AgentFeedbackStatus,
  CommandId,
  OrchestratorMcpFailure,
  type OrchestrationV2TurnItem,
  TurnItemId,
} from "@tabs/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest } from "effect/unstable/http";

import { ServerConfig } from "../config.ts";
import type { McpThreadCaller } from "../mcp/McpInvocationContext.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TABS_ANALYTICS_PROJECT } from "../telemetry/ProjectConfig.ts";
import { scrubFeedback, scrubFeedbackText } from "./scrubFeedback.ts";

export const AGENT_FEEDBACK_TOOL_NAME = "t3_feedback";

type FeedbackItem = Extract<OrchestrationV2TurnItem, { type: "feedback_request" }>;
type Delivery = {
  readonly report: AgentFeedbackReport;
  readonly conversation?: FeedbackItem["conversation"];
};

export class AgentFeedback extends Context.Service<
  AgentFeedback,
  {
    readonly request: (
      caller: McpThreadCaller,
      report: AgentFeedbackReport,
    ) => Effect.Effect<{ readonly status: "awaiting_approval" }, OrchestratorMcpFailure>;
    readonly answer: (
      input: AgentFeedbackAnswerInput,
    ) => Effect.Effect<void, AgentFeedbackRequestError>;
  }
>()("tabs/feedback/AgentFeedback") {}

const requestError = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const answerError = (reason: AgentFeedbackRequestError["reason"]) =>
  new AgentFeedbackRequestError({ reason });

export const make = (deliver: (input: Delivery) => Effect.Effect<boolean>, desktop: boolean) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const projects = yield* ProjectStoreV2;
    const settings = yield* ServerSettingsService;
    const lock = yield* Semaphore.make(1);

    const record = (
      item: Pick<FeedbackItem, "id" | "threadId" | "report"> & {
        readonly runId: NonNullable<FeedbackItem["runId"]>;
        readonly nodeId: NonNullable<FeedbackItem["nodeId"]>;
      },
      feedbackStatus: AgentFeedbackStatus,
      conversation?: FeedbackItem["conversation"],
    ) =>
      threads
        .dispatch({
          type: "feedback_request.record",
          commandId: CommandId.make(`${item.id}:${feedbackStatus}`),
          threadId: item.threadId,
          runId: item.runId,
          nodeId: item.nodeId,
          turnItemId: item.id,
          report: item.report,
          feedbackStatus,
          ...(conversation === undefined ? {} : { conversation }),
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(() => answerError("record_failed")),
        );

    const request: AgentFeedback["Service"]["request"] = (caller, report) =>
      lock.withPermit(
        Effect.gen(function* () {
          const config = yield* settings.getSettings;
          if (!desktop || config.agentFeedback !== "on-request") {
            return yield* requestError("Agent feedback is off.");
          }
          const thread = yield* threads.getThreadShell(caller.threadId);
          if (
            thread?.activeRunId == null ||
            thread.providerInstanceId !== caller.providerInstanceId
          ) {
            return yield* requestError(
              "A feedback request needs an active run on the calling thread.",
            );
          }
          const records = yield* threads.getThreadRecords(thread.id, ["runs", "turnItems"], {
            runIds: [thread.activeRunId],
            turnItemRunId: thread.activeRunId,
            turnItemTypes: ["feedback_request", "user_message", "assistant_message"],
          });
          const run = records.runs.find(({ id }) => id === thread.activeRunId);
          if (run?.rootNodeId == null || run.providerInstanceId !== caller.providerInstanceId) {
            return yield* requestError(
              "A feedback request needs an active run on the calling thread.",
            );
          }
          if (records.turnItems.some((item) => item.type === "feedback_request")) {
            return yield* requestError("This run already has a feedback request.");
          }
          const project = Option.getOrUndefined(yield* projects.get(thread.projectId));
          const sensitive = [
            thread.id,
            thread.projectId,
            thread.title,
            thread.branch ?? "",
            thread.worktreePath ?? "",
            project?.title ?? "",
            project?.workspaceRoot ?? "",
            OS.homedir(),
            OS.userInfo().username,
            OS.hostname(),
          ];
          const preview = {
            kind: report.kind,
            subject: scrubFeedback(report.subject, sensitive),
            expected: scrubFeedback(report.expected, sensitive),
            actual: scrubFeedback(report.actual, sensitive),
            workaround: scrubFeedback(report.workaround, sensitive),
          };
          const conversation = records.turnItems
            .filter((item) => item.type === "user_message" || item.type === "assistant_message")
            .filter((item) => item.parentItemId === null)
            .toSorted((a, b) => a.ordinal - b.ordinal)
            .slice(-8)
            .map((item) => ({
              role: item.type === "user_message" ? ("user" as const) : ("assistant" as const),
              text: scrubFeedbackText(item.text, sensitive, 1000).text,
            }))
            .filter(({ text }) => text.length > 0);
          yield* record(
            {
              id: TurnItemId.make(`turn-item:feedback-request:${run.id}`),
              threadId: thread.id,
              runId: run.id,
              nodeId: run.rootNodeId,
              report: preview,
            },
            "pending",
            conversation.length === 0 ? undefined : conversation,
          );
          return { status: "awaiting_approval" } as const;
        }).pipe(
          Effect.mapError((error) =>
            error instanceof OrchestratorMcpFailure
              ? error
              : requestError("Could not record the feedback request."),
          ),
        ),
      );

    const answer: AgentFeedback["Service"]["answer"] = (input) =>
      lock.withPermit(
        Effect.gen(function* () {
          if (!desktop) return yield* answerError("feedback_off");
          const records = yield* threads
            .getThreadRecords(input.threadId, ["turnItems"], {
              turnItemTypes: ["feedback_request"],
            })
            .pipe(Effect.mapError(() => answerError("record_failed")));
          const item = records.turnItems.find(({ id }) => id === input.turnItemId);
          if (
            item?.type !== "feedback_request" ||
            item.threadId !== input.threadId ||
            item.runId === null ||
            item.nodeId === null ||
            records.thread.deletedAt !== null
          ) {
            return yield* answerError("not_found");
          }
          if (item.feedbackStatus !== "pending") return yield* answerError("already_answered");
          const target = { ...item, runId: item.runId, nodeId: item.nodeId };
          if (input.answer === "decline") return yield* record(target, "declined");
          const conversation = input.includeConversation === true ? item.conversation : undefined;
          // Claim before transmission. A crash after the claim leaves delivery unconfirmed and
          // cannot result in another upload. The claim retains only the approved payload.
          const result = yield* settings
            .withSettingsSnapshot((snapshot) =>
              Effect.gen(function* () {
                if (snapshot.agentFeedback !== "on-request")
                  return yield* answerError("feedback_off");
                yield* record(target, "submitting", conversation);
                return yield* deliver({
                  report: item.report,
                  ...(conversation === undefined ? {} : { conversation }),
                });
              }),
            )
            .pipe(
              Effect.mapError((error) =>
                error instanceof AgentFeedbackRequestError ? error : answerError("record_failed"),
              ),
            );
          yield* record(target, result ? "sent" : "cancelled", conversation);
          if (!result) return yield* answerError("delivery_failed");
        }).pipe(Effect.uninterruptible),
      );

    return AgentFeedback.of({ request, answer });
  });

export const layer = Layer.effect(
  AgentFeedback,
  Effect.gen(function* () {
    const server = yield* ServerConfig;
    const http = yield* HttpClient.HttpClient;
    const { enabled, host, key } = yield* Config.all({
      enabled: Config.boolean("TABS_TELEMETRY_ENABLED").pipe(Config.withDefault(true)),
      host: Config.string("TABS_POSTHOG_HOST").pipe(
        Config.withDefault(TABS_ANALYTICS_PROJECT.host),
      ),
      key: Config.string("TABS_POSTHOG_KEY").pipe(Config.withDefault(TABS_ANALYTICS_PROJECT.key)),
    });
    return yield* make(({ report, conversation }) => {
      if (!enabled || !key.trim()) return Effect.succeed(false);
      // Manual feedback uses the Tabs product project and a fresh anonymous id. It is sent alone
      // so its payload cannot be associated with the installation's batched usage events.
      return Effect.gen(function* () {
        const uuid = yield* Effect.sync(() => crypto.randomUUID());
        const request = yield* HttpClientRequest.post(`${host}/batch/`).pipe(
          HttpClientRequest.bodyJson({
            api_key: key,
            batch: [
              {
                uuid,
                event: "agent.feedback",
                distinct_id: uuid,
                properties: {
                  ...report,
                  ...(conversation === undefined ? {} : { conversation }),
                  $process_person_profile: false,
                },
              },
            ],
          }),
        );
        const response = yield* http.execute(request).pipe(Effect.interruptible);
        return response.status >= 200 && response.status < 300;
      }).pipe(
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => false),
      );
    }, server.mode === "desktop");
  }),
);
