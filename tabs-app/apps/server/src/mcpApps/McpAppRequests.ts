import {
  McpAppRequestError,
  type McpAppCallToolInput,
  type McpAppInitialStateInput,
  type McpAppReadResourceInput,
  type McpAppToolInfoInput,
  type McpAppUpdateModelContextInput,
  type OrchestrationV2AppThread,
  type ThreadId,
} from "@tabs/contracts";
import {
  boundedMcpAppJson,
  mcpAppFromToolOutput,
  mcpAppToolCallableByApp,
  normalizeMcpAppToolResult,
} from "@tabs/shared/mcpApp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { runtimeModeLimitReason } from "../policy/runtimeModeLimit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8 = new TextEncoder();

const requestFailure = (threadId: ThreadId, detail: string) =>
  new McpAppRequestError({ threadId, detail });

export const makeMcpAppRequests = Effect.gen(function* () {
  const { summary: managedPolicy } = yield* ManagedPolicy;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const modelContext = yield* McpAppModelContext.McpAppModelContext;
  const resolveStoredApp = Effect.fn("McpAppRequests.resolveStoredApp")(function* (
    input: McpAppInitialStateInput,
  ) {
    const records = yield* orchestrator
      .getThreadRecords(input.threadId, ["providerThreads"])
      .pipe(
        Effect.mapError(() =>
          requestFailure(input.threadId, "Could not load the app's conversation."),
        ),
      );
    if (records.thread.deletedAt !== null)
      return yield* requestFailure(input.threadId, "This conversation has been deleted.");
    const item = yield* orchestrator
      .getTurnItem(input)
      .pipe(
        Effect.mapError(() =>
          requestFailure(input.threadId, "Could not read the producing tool call."),
        ),
      );
    const app = item?.type === "dynamic_tool" ? mcpAppFromToolOutput(item.output) : undefined;
    if (item?.type !== "dynamic_tool" || item.status !== "completed" || app === undefined)
      return yield* requestFailure(input.threadId, "This tool call has no MCP App.");
    return { item, app, records };
  });

  const resolveLiveApp = Effect.fn("McpAppRequests.resolveLiveApp")(function* (
    input: McpAppInitialStateInput,
  ) {
    const { item, app, records } = yield* resolveStoredApp(input);
    const reason = runtimeModeLimitReason(managedPolicy, records.thread.runtimeMode);
    if (reason !== undefined) return yield* requestFailure(input.threadId, reason);
    const providerThread = records.providerThreads.find(
      (candidate) =>
        candidate.id === item.providerThreadId && candidate.appThreadId === input.threadId,
    );
    const stopped = requestFailure(
      input.threadId,
      "The app's provider session has ended. Send a message in the thread and try again.",
    );
    if (
      records.thread.archivedAt !== null ||
      providerThread?.providerSessionId == null ||
      providerThread.contextStartRunId !== records.thread.contextStartRunId
    )
      return yield* stopped;
    const runtime = Option.getOrUndefined(
      yield* sessions.get(providerThread.providerSessionId).pipe(Effect.mapError(() => stopped)),
    );
    if (runtime?.instanceId !== providerThread.providerInstanceId || runtime.mcpApps === undefined)
      return yield* stopped;
    return {
      location: { providerThread, app, nativeCallId: item.nativeItemRef?.nativeId ?? undefined },
      mcpApps: runtime.mcpApps,
    };
  });

  const resolveTool = Effect.fn("McpAppRequests.resolveTool")(function* (
    input: McpAppToolInfoInput,
  ) {
    const { location, mcpApps } = yield* resolveLiveApp(input);
    const tools = yield* mcpApps.listTools(location).pipe(
      Effect.timeout("15 seconds"),
      Effect.mapError(() => requestFailure(input.threadId, "Could not load the app's MCP tools.")),
    );
    const tool = tools.find((candidate) => candidate.name === input.name);
    const callable = tool !== undefined && mcpAppToolCallableByApp(tool._meta);
    const readOnly =
      tool !== undefined &&
      Predicate.isObject(tool.annotations) &&
      tool.annotations.readOnlyHint === true;
    return {
      location,
      mcpApps,
      callable,
      readOnly,
      title:
        tool?.title ??
        (tool && Predicate.isObject(tool.annotations) && typeof tool.annotations.title === "string"
          ? tool.annotations.title
          : undefined),
    };
  });

  const descendsFrom = Effect.fn("McpAppRequests.descendsFrom")(function* (
    threadId: ThreadId,
    ancestorId: ThreadId,
  ) {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null = threadId;
    while (current !== null && !seen.has(current)) {
      const records: { readonly thread: OrchestrationV2AppThread } = yield* orchestrator
        .getThreadRecords(current, [])
        .pipe(
          Effect.mapError(() => requestFailure(threadId, "Could not load the app's conversation.")),
        );
      if (records.thread.deletedAt !== null) return false;
      if (current === ancestorId) return true;
      seen.add(current);
      const { lineage } = records.thread;
      current = lineage.relationshipToParent === "fork" ? lineage.parentThreadId : null;
    }
    return false;
  });

  return {
    initialState: (input: McpAppInitialStateInput) =>
      resolveStoredApp(input).pipe(
        Effect.map(({ item }) => ({
          arguments:
            Predicate.isObject(item.input) &&
            !Array.isArray(item.input) &&
            boundedMcpAppJson(item.input)
              ? (item.input as Record<string, Schema.Json>)
              : {},
          result: normalizeMcpAppToolResult(
            Predicate.isObject(item.output) ? item.output.result : undefined,
          ),
        })),
      ),
    toolInfo: (input: McpAppToolInfoInput) =>
      resolveTool(input).pipe(
        Effect.map(({ callable, readOnly, title }) => ({
          callable,
          readOnly,
          ...(title ? { title: title.slice(0, 256) } : {}),
        })),
      ),
    callTool: (input: McpAppCallToolInput) =>
      Effect.gen(function* () {
        if (!boundedMcpAppJson(input.arguments))
          return yield* requestFailure(input.threadId, "MCP App arguments are too large.");
        const { location, mcpApps, callable, readOnly } = yield* resolveTool(input);
        if (!callable)
          return yield* requestFailure(input.threadId, "This app cannot call that tool.");
        if (!readOnly && input.confirmed !== true)
          return yield* requestFailure(input.threadId, "User confirmation is required.");
        return yield* mcpApps
          .callTool({ ...location, name: input.name, arguments: input.arguments })
          .pipe(
            Effect.timeout("30 seconds"),
            Effect.mapError(() =>
              requestFailure(input.threadId, "The app's MCP tool call failed."),
            ),
          );
      }),
    readResource: (input: McpAppReadResourceInput) =>
      Effect.gen(function* () {
        const { location, mcpApps } = yield* resolveLiveApp(input);
        return yield* mcpApps.readResource({ ...location, uri: input.uri }).pipe(
          Effect.timeout("15 seconds"),
          Effect.mapError(() =>
            requestFailure(input.threadId, "The app's MCP resource could not be read."),
          ),
        );
      }),
    updateModelContext: (input: McpAppUpdateModelContextInput) =>
      Effect.gen(function* () {
        const { app } = yield* resolveStoredApp(input);
        // Context belongs only to the app's thread or its non-deleted fork descendants.
        if (!(yield* descendsFrom(input.conversationThreadId, input.threadId))) {
          return yield* requestFailure(input.threadId, "This tool call has no MCP App.");
        }
        const texts: Array<string> = [];
        for (const block of input.content ?? []) {
          if (
            !Predicate.isObject(block) ||
            block.type !== "text" ||
            typeof block.text !== "string"
          ) {
            return yield* requestFailure(
              input.threadId,
              "Only text and structured content are supported.",
            );
          }
          texts.push(block.text);
        }
        if (input.structuredContent !== undefined) {
          if (!boundedMcpAppJson(input.structuredContent)) {
            return yield* requestFailure(input.threadId, "Model context is too large.");
          }
          texts.push(encodeJson(input.structuredContent));
        }
        const text = texts.join("\n");
        if (utf8.encode(text).byteLength > McpAppModelContext.MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
          return yield* requestFailure(input.threadId, "Model context is too large.");
        }
        yield* modelContext
          .set({
            threadId: input.conversationThreadId,
            itemId: input.itemId,
            server: app.server,
            tool: app.tool,
            text,
          })
          .pipe(
            Effect.mapError(() =>
              requestFailure(input.threadId, "Could not save the app's model context."),
            ),
          );
      }),
  };
});
