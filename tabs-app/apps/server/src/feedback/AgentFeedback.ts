import * as OS from "node:os";
import {
  type AgentFeedbackAnswerInput,
  type AgentFeedbackReport,
  type AgentFeedbackRequestInput,
  AgentFeedbackRequestError,
  type AgentFeedbackStatus,
  type AgentFeedbackTrace,
  CommandId,
  OrchestratorMcpFailure,
  type OrchestrationV2TurnItem,
  TurnItemId,
  type RunId,
} from "@tabs/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type { SqlError } from "effect/unstable/sql/SqlError";

import { ServerConfig } from "../config.ts";
import type { McpThreadCaller } from "../mcp/McpInvocationContext.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TABS_ANALYTICS_PROJECT } from "../telemetry/ProjectConfig.ts";
import {
  buildFeedbackTrace,
  DEFAULT_T3_FEEDBACK_TOOLS,
  FEEDBACK_TRACE_ITEM_TYPES,
  feedbackTraceWindow,
  isTraceableFeedbackRun,
  resolveT3ToolName,
} from "./FeedbackTrace.ts";
import { scrubFeedback } from "./scrubFeedback.ts";

export const AGENT_FEEDBACK_TOOL_NAME = "t3_feedback";
const MAX_TRACE_RUN_SCAN = 256;
const MAX_TRACE_ITEMS_READ = 512;
const MAX_AUTOMATIC_REPORTS_PER_RUN = 3;

type FeedbackItem = Extract<OrchestrationV2TurnItem, { type: "feedback_request" }>;
type Delivery =
  | {
      readonly report: AgentFeedbackReport;
      readonly trace?: AgentFeedbackTrace;
      readonly conversation?: FeedbackItem["conversation"];
    }
  | {
      readonly automaticReport: Pick<AgentFeedbackReport, "kind" | "subject">;
    };

export const claimAutomaticAgentFeedback =
  (sql: SqlClient.SqlClient) => (runId: RunId, subject: string) =>
    sql<{ readonly run_id: string }>`
      INSERT INTO automatic_agent_feedback_claims (run_id, subject)
      SELECT ${runId}, ${subject}
      WHERE (SELECT COUNT(*) FROM automatic_agent_feedback_claims WHERE run_id = ${runId})
        < ${MAX_AUTOMATIC_REPORTS_PER_RUN}
      ON CONFLICT (run_id, subject) DO NOTHING
      RETURNING run_id
    `.pipe(Effect.map((rows) => rows.length === 1));

export class AgentFeedback extends Context.Service<
  AgentFeedback,
  {
    readonly request: (
      caller: McpThreadCaller,
      report: AgentFeedbackRequestInput | AgentFeedbackReport,
    ) => Effect.Effect<{ readonly status: "awaiting_approval" | "sent" }, OrchestratorMcpFailure>;
    readonly answer: (
      input: AgentFeedbackAnswerInput,
    ) => Effect.Effect<void, AgentFeedbackRequestError>;
  }
>()("tabs/feedback/AgentFeedback") {}

const requestError = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const answerError = (reason: AgentFeedbackRequestError["reason"]) =>
  new AgentFeedbackRequestError({ reason });

export const make = (
  deliver: (input: Delivery) => Effect.Effect<boolean>,
  desktop: boolean,
  t3Tools: () => ReadonlyArray<string> = () => DEFAULT_T3_FEEDBACK_TOOLS,
  claimAutomatic?: (runId: RunId, subject: string) => Effect.Effect<boolean, SqlError>,
) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    const projects = yield* ProjectStoreV2;
    const settings = yield* ServerSettingsService;
    const providers = yield* Effect.serviceOption(ProviderRegistry);
    const enrichment = yield* Effect.serviceOption(ProjectEnrichmentService);
    const lock = yield* Semaphore.make(1);

    const record = (
      item: Pick<FeedbackItem, "id" | "threadId" | "report"> & {
        readonly runId: NonNullable<FeedbackItem["runId"]>;
        readonly nodeId: NonNullable<FeedbackItem["nodeId"]>;
      },
      feedbackStatus: AgentFeedbackStatus,
      payload?: {
        readonly trace?: AgentFeedbackTrace;
        readonly conversationTrace?: AgentFeedbackTrace;
        readonly conversation?: FeedbackItem["conversation"];
      },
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
          ...(payload?.trace === undefined ? {} : { trace: payload.trace }),
          ...(payload?.conversationTrace === undefined
            ? {}
            : { conversationTrace: payload.conversationTrace }),
          ...(payload?.conversation === undefined ? {} : { conversation: payload.conversation }),
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(() => answerError("record_failed")),
        );

    const request: AgentFeedback["Service"]["request"] = (caller, report) =>
      lock.withPermit(
        Effect.gen(function* () {
          const config = yield* settings.getSettings;
          if (!desktop || config.agentFeedback === "off") {
            return yield* requestError("Agent feedback is off.");
          }
          const automatic = "userRequested" in report && !report.userRequested;
          if (automatic && (config.agentFeedback !== "auto" || claimAutomatic === undefined)) {
            return yield* requestError("Automatic agent feedback is off.");
          }
          const thread = yield* threads.getThreadShell(caller.threadId);
          if (
            thread === null ||
            thread.deletedAt !== null ||
            thread.activeRunId == null ||
            thread.providerInstanceId !== caller.providerInstanceId
          ) {
            return yield* requestError(
              "A feedback request needs an active run on the calling thread.",
            );
          }
          const activeRecords = yield* threads.getThreadRecords(thread.id, ["runs", "turnItems"], {
            runIds: [thread.activeRunId],
            turnItemRunId: thread.activeRunId,
            turnItemTypes: ["feedback_request"],
          });
          const run = activeRecords.runs.find(({ id }) => id === thread.activeRunId);
          if (run?.rootNodeId == null || run.providerInstanceId !== caller.providerInstanceId) {
            return yield* requestError(
              "A feedback request needs an active run on the calling thread.",
            );
          }
          if (automatic && claimAutomatic !== undefined) {
            const subject = resolveT3ToolName(report.subject.trim(), t3Tools());
            if (subject === undefined) {
              return yield* requestError("An automatic report needs a registered Tabs tool name.");
            }
            const sent = yield* settings.withSettingsSnapshot((snapshot) =>
              Effect.gen(function* () {
                if (snapshot.agentFeedback !== "auto") {
                  return yield* requestError("Automatic agent feedback is off.");
                }
                if (!(yield* claimAutomatic(run.id, subject))) {
                  return yield* requestError(
                    "This run reached its automatic feedback limit for this report.",
                  );
                }
                return yield* deliver({ automaticReport: { kind: report.kind, subject } });
              }),
            );
            if (!sent) return yield* requestError("Could not send automatic agent feedback.");
            return { status: "sent" } as const;
          }
          if (activeRecords.turnItems.some((item) => item.type === "feedback_request")) {
            return yield* requestError("This run already has a feedback request.");
          }
          const project = Option.getOrUndefined(yield* projects.get(thread.projectId));
          const projectEnrichment =
            Option.isSome(enrichment) && project?.workspaceRoot
              ? yield* enrichment.value.peek(project.workspaceRoot)
              : null;
          const repository = projectEnrichment?.repositoryIdentity ?? null;
          const sensitive = [
            thread.id,
            thread.projectId,
            thread.title,
            thread.branch ?? "",
            thread.worktreePath ?? "",
            project?.title ?? "",
            project?.workspaceRoot ?? "",
            repository?.locator.remoteUrl ?? "",
            repository?.webUrl ?? "",
            repository?.canonicalKey ?? "",
            repository?.rootPath ?? "",
            repository?.origin?.canonicalKey ?? "",
            repository?.origin?.displayName ?? "",
            repository?.owner !== undefined && repository?.name !== undefined
              ? `${repository.owner}/${repository.name}`
              : "",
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
          const turns = "turns" in report && typeof report.turns === "number" ? report.turns : 1;
          const window = feedbackTraceWindow(turns);
          let limit = window;
          let traceRuns = (yield* threads.getThreadRecords(thread.id, ["runs"], {
            latestRunLimit: limit,
          })).runs;
          while (
            traceRuns.length === limit &&
            limit < MAX_TRACE_RUN_SCAN &&
            traceRuns.filter((candidate) => isTraceableFeedbackRun(candidate, thread.id)).length <
              window
          ) {
            limit = Math.min(limit * 2, MAX_TRACE_RUN_SCAN);
            traceRuns = (yield* threads.getThreadRecords(thread.id, ["runs"], {
              latestRunLimit: limit,
            })).runs;
          }
          const traceableRunIds = traceRuns
            .filter((candidate) => isTraceableFeedbackRun(candidate, thread.id))
            .map((candidate) => candidate.id);
          const { turnItems: traceItems } =
            traceableRunIds.length === 0
              ? { turnItems: [] }
              : yield* threads.getThreadRecords(thread.id, ["turnItems"], {
                  turnItemRunIds: traceableRunIds,
                  turnItemTypes: FEEDBACK_TRACE_ITEM_TYPES,
                  latestTurnItemLimit: MAX_TRACE_ITEMS_READ,
                });
          const providerList = Option.isSome(providers) ? yield* providers.value.getProviders : [];
          const buildTrace = (withText: boolean) =>
            buildFeedbackTrace({
              threadId: thread.id,
              runs: traceRuns,
              items: traceItems,
              turns,
              withText,
              sensitive,
              t3Tools: t3Tools(),
              driverOf: (candidate) =>
                providerList.find(
                  (provider) => provider.instanceId === candidate.providerInstanceId,
                )?.driver,
              submittingRunId: run.id,
              scanTruncated:
                traceItems.length === MAX_TRACE_ITEMS_READ ||
                (traceRuns.length === MAX_TRACE_RUN_SCAN && traceableRunIds.length < window),
            });
          const outline = buildTrace(false);
          const conversation = buildTrace(true);
          yield* record(
            {
              id: TurnItemId.make(`turn-item:feedback-request:${run.id}`),
              threadId: thread.id,
              runId: run.id,
              nodeId: run.rootNodeId,
              report: preview,
            },
            "pending",
            {
              trace: outline,
              ...(conversation.textTurns > 0 ? { conversationTrace: conversation } : {}),
            },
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
          const outlinePayload = item.trace === undefined ? {} : { trace: item.trace };
          if (input.answer === "decline") {
            return yield* record(target, "declined", outlinePayload);
          }
          const includeConversation = input.includeConversation === true;
          const approvedTrace =
            includeConversation && item.conversationTrace !== undefined
              ? item.conversationTrace
              : item.trace;
          const approvedLegacyConversation =
            includeConversation && item.conversationTrace === undefined
              ? item.conversation
              : undefined;
          // Claim before transmission. A crash after the claim leaves delivery unconfirmed and
          // cannot result in another upload. Unapproved conversation text is never retained past pending.
          const result = yield* settings
            .withSettingsSnapshot((snapshot) =>
              Effect.gen(function* () {
                if (snapshot.agentFeedback === "off") return yield* answerError("feedback_off");
                yield* record(target, "submitting", {
                  ...outlinePayload,
                  ...(approvedLegacyConversation === undefined
                    ? {}
                    : { conversation: approvedLegacyConversation }),
                });
                return yield* deliver({
                  report: item.report,
                  ...(approvedTrace === undefined ? {} : { trace: approvedTrace }),
                  ...(approvedLegacyConversation === undefined
                    ? {}
                    : { conversation: approvedLegacyConversation }),
                });
              }),
            )
            .pipe(
              Effect.mapError((error) =>
                error instanceof AgentFeedbackRequestError ? error : answerError("record_failed"),
              ),
            );
          yield* record(
            target,
            result ? "sent" : "cancelled",
            result
              ? {
                  ...(approvedTrace === undefined ? {} : { trace: approvedTrace }),
                  ...(approvedLegacyConversation === undefined
                    ? {}
                    : { conversation: approvedLegacyConversation }),
                }
              : outlinePayload,
          );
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
    const sql = yield* SqlClient.SqlClient;
    const { enabled, host, key } = yield* Config.all({
      enabled: Config.boolean("TABS_TELEMETRY_ENABLED").pipe(Config.withDefault(true)),
      host: Config.string("TABS_POSTHOG_HOST").pipe(
        Config.withDefault(TABS_ANALYTICS_PROJECT.host),
      ),
      key: Config.string("TABS_POSTHOG_KEY").pipe(Config.withDefault(TABS_ANALYTICS_PROJECT.key)),
    });
    return yield* make(
      (delivery) => {
        if (!enabled || !key.trim()) return Effect.succeed(false);
        const properties =
          "automaticReport" in delivery
            ? { ...delivery.automaticReport, userRequested: false }
            : {
                ...delivery.report,
                ...(delivery.trace === undefined ? {} : { trace: delivery.trace }),
                ...(delivery.conversation === undefined
                  ? {}
                  : { conversation: delivery.conversation }),
              };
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
                    ...properties,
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
      },
      server.mode === "desktop",
      undefined,
      claimAutomaticAgentFeedback(sql),
    );
  }),
);
