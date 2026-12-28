import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpProtocol from "effect/unstable/ai/McpProtocol";
import { ExtensionAiBrokerClient } from "./ExtensionAiBrokerClient.ts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { AiError, McpSchema, McpServer, Tool } from "effect/unstable/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  OrchestratorMcpFailure,
  PreviewAutomationError,
  type PreviewAutomationOperation,
  type PreviewAutomationSnapshot,
  type PreviewTabId,
} from "@tabs/contracts";

import packageJson from "../../package.json" with { type: "json" };
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ExtensionGateway from "./ExtensionMcpGateway.ts";
import * as ExtensionThreads from "../orchestration-v2/ThreadManagementService.ts";
import * as ExtensionProjects from "../orchestration-v2/ProjectStore.ts";
import * as PeerRemoteChildTransport from "../peer/remoteDelegation/PeerRemoteChildTransport.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as PreviewBrowser from "../htmlRender/PreviewBrowser.ts";
import { AGENT_FEEDBACK_TOOL_NAME } from "../feedback/AgentFeedback.ts";
import {
  DOCK_PRESET_PROPOSAL_TOOL,
  DockPresetsToolkit,
  dockPresetsHandlers,
} from "./toolkits/dockPresets.ts";
import { FeedbackToolkit, feedbackHandlers } from "./toolkits/feedback.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import * as PreviewControlsHandlers from "./toolkits/previewControls/handlers.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import * as EnvironmentHandlers from "./toolkits/environment/handlers.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { RelayToolkit } from "./toolkits/relay/tools.ts";
import * as RelayHandlers from "./toolkits/relay/handlers.ts";
import { ComputerToolkit } from "./toolkits/computer/tools.ts";
import { isComputerTool } from "./toolkits/computer/visibility.ts";
import { TEAMMATE_TOOL_NAMES } from "./toolkits/teammate/tools.ts";
import { hideTools } from "./toolVisibility.ts";
import * as TeammateService from "../teammates/TeammateService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { runtimeModeLimitReason } from "../policy/runtimeModeLimit.ts";
import * as ComputerHandlers from "./toolkits/computer/handlers.ts";
import * as ThemeHandlers from "./toolkits/theme/handlers.ts";
import * as TerminalInputHandlers from "./toolkits/terminal/handlers.ts";
import { TerminalInputToolkit } from "./toolkits/terminal/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import * as AttachmentHandlers from "./toolkits/attachment/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { TeammateToolkit } from "./toolkits/teammate/tools.ts";
import * as TeammateHandlers from "./toolkits/teammate/handlers.ts";
import * as ThreadTools from "./toolkits/thread/tools.ts";
import * as ThreadHandlers from "./toolkits/thread/handlers.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as ComputerUse from "../computerUse/ComputerUseService.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as OrchestratorHandlers from "./toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { UpdateScheduledTaskTool } from "./toolkits/orchestrator/tools.ts";
import * as PreviewTools from "./toolkits/preview/tools.ts";
import * as PreviewHandlers from "./toolkits/preview/handlers.ts";
import { PreviewWorkflowToolkit } from "./toolkits/browserWorkflow/tools.ts";
import * as PreviewWorkflowHandlers from "./toolkits/browserWorkflow/handlers.ts";
import * as FigmaCanvas from "./toolkits/figmaCanvas/tools.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
} from "./toolkits/preview/tools.ts";
import * as WorktreeHandlers from "./toolkits/worktree/handlers.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import * as WorkflowHandlers from "./toolkits/workflow/handlers.ts";
import { WORKFLOW_TOOL_NAME, WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import * as PullRequestsHandlers from "./toolkits/pullRequests/handlers.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import * as DeviceHandlers from "./toolkits/device/handlers.ts";
import * as DeviceComparison from "./toolkits/device/comparison.ts";
import {
  DeviceScreenshotTool,
  DeviceScreenshotToolkit,
  DeviceStandardToolkit,
} from "./toolkits/device/tools.ts";
import * as HtmlHandlers from "./toolkits/html/handlers.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";

const unauthorized = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mcp_credential",
    message: "A valid bearer credential is required.",
  },
  {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": "Bearer",
    },
  },
);

const forbidden = HttpServerResponse.empty({
  status: 403,
  headers: { "cache-control": "no-store" },
});

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

export const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

export const makeMcpAuthMiddleware = Effect.gen(function* () {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const { summary: managedPolicy } = yield* ManagedPolicy;
  const services = yield* Effect.context<never>();
  return Effect.fn("McpHttpServer.authenticateRequest")(function* (
    httpEffect: AuthenticatedHttpEffect,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const authorization = request.headers.authorization;
    const token =
      authorization?.startsWith("Bearer ") === true ? authorization.slice(7).trim() : "";
    let invocation: McpInvocationContext.McpInvocationScope | undefined =
      yield* registry.resolve(token);
    let workflowClient = false;
    let canReadWorkflowHooks = false;
    if (!invocation && token.length > 0 && request.method === "POST") {
      const auth = Context.getOrUndefined(services, EnvironmentAuth.EnvironmentAuth);
      const environment = Context.getOrUndefined(services, ServerEnvironment.ServerEnvironment);
      if (auth && environment) {
        if (request.headers.origin !== undefined) return forbidden;
        const session = yield* auth
          .authenticateHttpRequest(request)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (
          session?.method === "bearer-access-token" &&
          session.scopes.includes(AuthOrchestrationReadScope)
        ) {
          const canOperateWorkflows = session.scopes.includes(AuthOrchestrationOperateScope);
          canReadWorkflowHooks = session.scopes.includes(AuthTerminalOperateScope);
          invocation = {
            environmentId: yield* environment.getEnvironmentId,
            thread: undefined,
            client: {
              sessionId: session.sessionId,
              label: session.subject,
              runtimeModeCeiling: canOperateWorkflows ? "full-access" : "approval-required",
            },
            capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
            requestNamespace: session.sessionId,
            issuedAt: yield* Clock.currentTimeMillis,
          };
          workflowClient = true;
        }
      }
    }
    if (!invocation) return unauthorized;
    const config = Context.getOrUndefined(services, ServerConfig.ServerConfig);
    const threads = Context.getOrUndefined(services, ExtensionThreads.ThreadManagementService);
    if (invocation.thread && managedPolicy?.limits?.maxRuntimeMode !== undefined) {
      if (threads === undefined) return forbidden;
      const caller = yield* threads
        .getThreadShell(invocation.thread.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        caller === null ||
        caller.deletedAt !== null ||
        runtimeModeLimitReason(managedPolicy, caller.runtimeMode) !== undefined
      )
        return forbidden;
    }
    const projects = Context.getOrUndefined(services, ExtensionProjects.ProjectStoreV2);
    const configuration = config?.desktopExtensionBroker;
    // Best effort: without the settings service the computer_* tools stay listed and calls are refused.
    const settings = Context.getOrUndefined(services, ServerSettings.ServerSettingsService);
    const teammates = Context.getOrUndefined(services, TeammateService.TeammateService);
    const gateway =
      configuration && threads && projects && invocation.thread
        ? {
            broker: new ExtensionAiBrokerClient(configuration),
            resolveProjectId: () =>
              Effect.runPromise(
                Effect.gen(function* () {
                  const shell = yield* threads.getThreadShell(invocation.thread!.threadId);
                  if (!shell || shell.deletedAt !== null) return undefined;
                  const project = yield* projects.get(shell.projectId);
                  return Option.isSome(project) ? project.value.projectId : undefined;
                }),
              ),
          }
        : undefined;
    const payload =
      (gateway || settings || teammates || workflowClient) && request.method === "POST"
        ? yield* request.json.pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    const rpc = payload as
      | { id?: unknown; method?: string; params?: { name?: string; arguments?: unknown } }
      | undefined;
    const workflowSettings =
      workflowClient && settings
        ? yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    if (workflowClient) {
      // Environment credentials carry workflow authority only. Refuse other MCP methods and
      // tool names before dispatch, including malformed requests and batches.
      const lifecycle =
        rpc?.method === "initialize" ||
        rpc?.method === "notifications/initialized" ||
        rpc?.method === "ping" ||
        rpc?.method === "tools/list";
      const workflowCall =
        rpc?.method === "tools/call" &&
        rpc.params?.name === WORKFLOW_TOOL_NAME &&
        workflowSettings?.workflowsEnabled === true;
      if (!lifecycle && !workflowCall) return forbidden;
      const args = rpc?.params?.arguments;
      if (
        workflowCall &&
        typeof args === "object" &&
        args !== null &&
        "action" in args &&
        args.action === "hooks" &&
        !canReadWorkflowHooks
      ) {
        return forbidden;
      }
    }
    if (gateway && rpc?.method === "tools/call" && rpc.params?.name?.startsWith("tabs_ext_")) {
      const result = yield* Effect.tryPromise(() =>
        ExtensionGateway.invokeExtensionMcpTool(gateway, rpc.params!.name!, rpc.params?.arguments),
      ).pipe(
        Effect.catch((error) =>
          Effect.succeed({ isError: true, content: [{ type: "text", text: String(error.cause) }] }),
        ),
      );
      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: rpc.id, result },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const response = yield* httpEffect.pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.map(normalizeMcpHttpResponse),
    );
    if (rpc?.method !== "tools/list" || response.status !== 200) return response;
    // Tool visibility, decided per request from live settings and the calling thread. Hidden
    // tools are only unadvertised; each still refuses an unauthorized call.
    const current = workflowClient
      ? workflowSettings
      : settings
        ? yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
    const hideComputer = current !== undefined && !current.computerUseEnabled;
    const inTeammateChat =
      current?.teammatesEnabled === true &&
      teammates !== undefined &&
      invocation.thread !== undefined &&
      (yield* teammates.isTeammateThread(invocation.thread.threadId));
    const hideTeammate = !inTeammateChat;
    const isHidden = (name: string) => {
      if (name === AGENT_FEEDBACK_TOOL_NAME) {
        return (
          config?.mode !== "desktop" ||
          invocation.thread === undefined ||
          (current?.agentFeedback !== "on-request" && current?.agentFeedback !== "auto")
        );
      }
      if (name === WORKFLOW_TOOL_NAME) return !workflowClient || current?.workflowsEnabled !== true;
      if (workflowClient) return true;
      if (name === DOCK_PRESET_PROPOSAL_TOOL) return invocation.thread === undefined;
      return (
        (hideComputer && isComputerTool(name)) || (hideTeammate && TEAMMATE_TOOL_NAMES.has(name))
      );
    };
    const tools = gateway
      ? yield* Effect.tryPromise(() => ExtensionGateway.extensionMcpTools(gateway)).pipe(
          Effect.orElseSucceed(() => []),
        )
      : [];
    const body = yield* Effect.tryPromise(() =>
      HttpServerResponse.toWeb(response, { context: services }).text(),
    ).pipe(Effect.orDie);
    const contentType = response.headers["content-type"] ?? "";
    const withExtensions =
      gateway && tools.length > 0
        ? ExtensionGateway.appendExtensionTools(body, contentType, tools)
        : body;
    const updated = hideTools(withExtensions, contentType, isHidden);
    return HttpServerResponse.text(updated, {
      status: response.status,
      headers: {
        ...response.headers,
        "content-length": String(new TextEncoder().encode(updated).byteLength),
        "content-type": response.headers["content-type"] ?? "application/json",
        "cache-control": "no-store",
      },
    });
  }) satisfies McpAuthMiddleware;
});

const layerMcpAuthMiddleware = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

/**
 * Claude Code moves an MCP result above its output limit to a file and hands
 * the agent a notice instead, so a snapshot that carries the full
 * accessibility tree and page text loses its locators too. Claude Code also
 * shows the model `structuredContent` in place of the text blocks when a
 * result has both, so both carry the same bounded snapshot. Keep it near
 * 20 KB and tell the agent what was cut. The short `omitted` notes may go a
 * little over; the provider limit is far above this.
 */
export const MAX_SNAPSHOT_TEXT_BYTES = 20_000;
const MAX_SNAPSHOT_VISIBLE_TEXT_CHARS = 8_000;
const MAX_SNAPSHOT_ELEMENT_NAME_CHARS = 200;
const MAX_SNAPSHOT_LOG_ENTRIES = 40;
const MAX_SNAPSHOT_LOG_TEXT_CHARS = 500;
const MAX_SNAPSHOT_IDENTIFIER_CHARS = 2_048;

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");
const cutText = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/** Shortens every string field of a log entry; other fields pass through. */
const cutEntryStrings = <A>(entry: A): A =>
  typeof entry === "object" && entry !== null
    ? (Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value === "string" ? cutText(value, MAX_SNAPSHOT_LOG_TEXT_CHARS) : value,
        ]),
      ) as A)
    : entry;

const hasLongString = (entry: unknown, max: number) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.values(entry).some((value) => typeof value === "string" && value.length > max);

type SnapshotMetadata = {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
  readonly interactiveElements: ReadonlyArray<{
    readonly name: string;
    readonly [key: string]: unknown;
  }>;
  readonly consoleEntries: ReadonlyArray<unknown>;
  readonly networkEntries: ReadonlyArray<unknown>;
  readonly actionTimeline: ReadonlyArray<unknown>;
  readonly textMatches?: PreviewAutomationSnapshot["textMatches"];
  readonly [key: string]: unknown;
};

/**
 * Drops the accessibility tree, shortens page text, element names, identifiers,
 * and log strings, keeps only the newest log entries, and finally sheds
 * interactive elements until the JSON fits. Returns the bounded value, its
 * text, and notes on what is missing so the agent can reach for
 * preview_evaluate.
 */
const boundSnapshotMetadata = (metadata: SnapshotMetadata) => {
  const omitted: Array<string> = [];
  const { accessibilityTree, ...withoutTree } = metadata;
  if (accessibilityTree !== undefined) {
    omitted.push("accessibilityTree (use interactiveElements locators or preview_evaluate)");
  }
  const tail = <A>(entries: ReadonlyArray<A>, label: string) => {
    if (entries.length > MAX_SNAPSHOT_LOG_ENTRIES) {
      omitted.push(`${entries.length - MAX_SNAPSHOT_LOG_ENTRIES} older ${label}`);
    }
    const kept = entries.slice(-MAX_SNAPSHOT_LOG_ENTRIES);
    if (kept.some((entry) => hasLongString(entry, MAX_SNAPSHOT_LOG_TEXT_CHARS))) {
      omitted.push(`${label} text after ${MAX_SNAPSHOT_LOG_TEXT_CHARS} characters`);
    }
    return kept.map(cutEntryStrings);
  };
  const identifierOmissionIndex = omitted.length;
  if (
    metadata.interactiveElements.some(
      (element) => element.name.length > MAX_SNAPSHOT_ELEMENT_NAME_CHARS,
    )
  ) {
    omitted.push(`element names longer than ${MAX_SNAPSHOT_ELEMENT_NAME_CHARS} characters`);
  }
  const bounded = {
    ...withoutTree,
    interactiveElements: metadata.interactiveElements.map((element) => ({
      ...element,
      name: cutText(element.name, MAX_SNAPSHOT_ELEMENT_NAME_CHARS),
    })),
    consoleEntries: tail(metadata.consoleEntries, "console entries"),
    networkEntries: tail(metadata.networkEntries, "network entries"),
    actionTimeline: tail(metadata.actionTimeline, "action timeline entries"),
  };

  // Per-field caps do not sum below the ceiling: three log arrays of 40 capped
  // entries alone can pass 60 KB, and the caps count characters, not bytes.
  // Halve one thing per round until the JSON fits: logs first, then page
  // text, then the locators. If escaped identifiers still push the JSON over
  // the byte budget, shorten them further to preserve exact text matches.
  const shedOrder = [
    "actionTimeline",
    "networkEntries",
    "consoleEntries",
    "interactiveElements",
  ] as const;
  const lists: Record<(typeof shedOrder)[number], ReadonlyArray<unknown>> = {
    interactiveElements: bounded.interactiveElements,
    consoleEntries: bounded.consoleEntries,
    networkEntries: bounded.networkEntries,
    actionTimeline: bounded.actionTimeline,
  };
  const dropped: Record<(typeof shedOrder)[number], number> = {
    interactiveElements: 0,
    consoleEntries: 0,
    networkEntries: 0,
    actionTimeline: 0,
  };
  let identifierChars = MAX_SNAPSHOT_IDENTIFIER_CHARS;
  let visibleTextChars = Math.min(metadata.visibleText.length, MAX_SNAPSHOT_VISIBLE_TEXT_CHARS);
  const value = () => ({
    ...bounded,
    url: cutText(metadata.url, identifierChars),
    title: cutText(metadata.title, identifierChars),
    visibleText: cutText(metadata.visibleText, visibleTextChars),
    ...lists,
  });
  let text = encodeJsonText(value());
  while (utf8Length(text) > MAX_SNAPSHOT_TEXT_BYTES) {
    // Elements carry the locators, so they go last; logs shed newest-last.
    const key =
      shedOrder.find(
        (candidate) => candidate !== "interactiveElements" && lists[candidate].length > 0,
      ) ??
      (visibleTextChars > 0
        ? "visibleText"
        : lists.interactiveElements.length > 0
          ? "interactiveElements"
          : undefined);
    if (key === undefined) {
      if (identifierChars === 0) break;
      identifierChars = Math.floor(identifierChars / 2);
    } else if (key === "visibleText") {
      visibleTextChars = Math.floor(visibleTextChars / 2);
    } else {
      const keep = Math.floor(lists[key].length / 2);
      dropped[key] += lists[key].length - keep;
      // slice(-0) keeps everything, so spell out the empty case.
      lists[key] =
        keep === 0
          ? []
          : key === "interactiveElements"
            ? lists[key].slice(0, keep)
            : lists[key].slice(-keep);
    }
    text = encodeJsonText(value());
  }
  if (metadata.url.length > identifierChars || metadata.title.length > identifierChars) {
    omitted.splice(identifierOmissionIndex, 0, `url or title after ${identifierChars} characters`);
  }
  if (visibleTextChars < metadata.visibleText.length) {
    omitted.push(
      `visibleText after ${visibleTextChars} characters (use preview_evaluate for more)`,
    );
  }
  for (const key of shedOrder) {
    if (dropped[key] > 0) {
      omitted.push(`${dropped[key]} of ${bounded[key].length} ${key}`);
    }
  }
  return { value: value(), text, omitted };
};

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  { screenshotPath: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const MAX_SCREENSHOT_SITE_SLUG_LENGTH = 40;

/** Hostname reduced to a filename-safe slug, matching the desktop's own screenshot names. */
const screenshotSiteSlug = (rawUrl: string): string => {
  try {
    const slug = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SCREENSHOT_SITE_SLUG_LENGTH)
      .replace(/-+$/g, "");
    return slug || "site";
  } catch {
    return "site";
  }
};

/** Writes the snapshot PNG under the browser artifacts directory and returns its path. */
const saveScreenshot = Effect.fn("McpHttpServer.saveScreenshot")(function* (
  pageUrl: string,
  data: Uint8Array,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const crypto = yield* Crypto.Crypto;
  // Two saves in the same millisecond must not overwrite each other.
  const unique = (yield* crypto.randomUUIDv4.pipe(Effect.orDie)).slice(0, 8);
  const fileName = `browser-screenshot-${screenshotSiteSlug(pageUrl)}-${millis.toString(36)}-${unique}.png`;
  const screenshotPath = path.join(config.browserArtifactsDir, fileName);
  yield* fileSystem.makeDirectory(config.browserArtifactsDir, { recursive: true }).pipe(
    Effect.andThen(fileSystem.writeFile(screenshotPath, data)),
    Effect.mapError((cause) => new PreviewScreenshotSaveError({ screenshotPath, cause })),
  );
  return screenshotPath;
});

const isPreviewAutomationError = Schema.is(PreviewAutomationError);

const previewSnapshotFailure = <E>(cause: Cause.Cause<E>) => {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  // Preview errors build their message on the server, never from page output,
  // and it tells the agent what to do next, such as falling back to a shell browser.
  const message = isPreviewAutomationError(firstFailure) ? firstFailure.message : undefined;
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
        ...(message === undefined ? {} : { message }),
      },
    },
    // Some clients show only the text content and others only structuredContent, so both carry it.
    content: [{ type: "text", text: `Preview snapshot failed: ${message ?? `${errorTag}.`}` }],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.as(result));
};

const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  // The MCP tool runner only supplies the client, so hand the save path its services here.
  const saveServices = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | Crypto.Crypto
  >();
  const built = yield* PreviewSnapshotToolkit;
  const tool = PreviewSnapshotTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("preview_snapshot", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.flatMap(({ encodedResult }) =>
            Effect.gen(function* () {
              const snapshot = encodedResult as PreviewAutomationSnapshot;
              const { screenshot, textMatches, ...page } = snapshot;
              const png = new Uint8Array(Buffer.from(screenshot.data, "base64"));
              const screenshotPath =
                payload?.save === true ? yield* saveScreenshot(snapshot.url, png) : undefined;
              if (screenshotPath !== undefined && payload?.includeImage === false) {
                // The agent only wants a file to show the user. The url keeps the site icon on the tool row.
                const saved = {
                  url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                  screenshotPath,
                };
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: saved,
                  content: [{ type: "text", text: encodeJsonText(saved) }],
                });
              }
              const metadata = {
                ...page,
                ...(payload?.findText !== undefined && textMatches !== undefined
                  ? { textMatches }
                  : {}),
                screenshot: {
                  mimeType: screenshot.mimeType,
                  width: screenshot.width,
                  height: screenshot.height,
                },
                ...(screenshotPath === undefined ? {} : { screenshotPath }),
              };
              const bounded = boundSnapshotMetadata(metadata);
              return new McpSchema.CallToolResult({
                isError: false,
                structuredContent:
                  bounded.omitted.length === 0
                    ? bounded.value
                    : { ...bounded.value, omitted: bounded.omitted },
                content: [
                  // Keep the page identity readable even if a provider truncates the snapshot.
                  {
                    type: "text",
                    text: encodeJsonText({
                      url: bounded.value.url,
                      ...(snapshot.verifiedEvidenceDraft !== undefined && {
                        verifiedEvidenceDraft: snapshot.verifiedEvidenceDraft,
                      }),
                      ...(snapshot.verifiedScreenshotDraft !== undefined && {
                        verifiedScreenshotDraft: snapshot.verifiedScreenshotDraft,
                      }),
                    }),
                  },
                  { type: "text", text: bounded.text },
                  ...(bounded.omitted.length === 0
                    ? []
                    : [
                        {
                          type: "text" as const,
                          text: `Snapshot text was bounded. Omitted: ${bounded.omitted.join("; ")}.`,
                        },
                      ]),
                  ...(payload?.includeImage === false
                    ? []
                    : [{ type: "image" as const, data: png, mimeType: screenshot.mimeType }]),
                ],
              });
            }),
          ),
          Effect.provide(saveServices),
          Effect.matchCauseEffect({
            onFailure: previewSnapshotFailure,
            onSuccess: Effect.succeed,
          }),
        );
      }),
  });
});

interface ImageToolResult {
  readonly screenshot: {
    readonly mimeType: "image/png";
    readonly data: string;
    readonly width: number;
    readonly height: number;
  };
  readonly [key: string]: unknown;
}

/**
 * Failures surface only their tag unless the tool describes them: the remote
 * message may carry renderer or device output the agent should not see, and
 * the tag is what it can act on. A describer returns a server-built message.
 */
const imageToolFailure =
  <E>(toolName: string, operation: string, failureText: string | ((error: E) => string)) =>
  (cause: Cause.Cause<E>) => {
    if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
      return Effect.failCause(cause).pipe(Effect.orDie);
    }
    const failures = cause.reasons.filter(Cause.isFailReason);
    const firstFailure = failures[0]?.error;
    const errorTag =
      typeof firstFailure === "object" &&
      firstFailure !== null &&
      "_tag" in firstFailure &&
      typeof firstFailure._tag === "string"
        ? firstFailure._tag
        : `${toolName}Error`;
    const message =
      typeof failureText === "string" || failures[0] === undefined
        ? undefined
        : failureText(failures[0].error);
    const result = new McpSchema.CallToolResult({
      isError: true,
      structuredContent: {
        error: {
          _tag: errorTag,
          operation,
          failureCount: failures.length,
          ...(message === undefined ? {} : { message }),
        },
      },
      // Some clients show only the text content and others only structuredContent, so both carry it.
      content: [
        {
          type: "text",
          text: typeof failureText === "string" ? failureText : (message ?? `${toolName} failed.`),
        },
      ],
    });
    return Effect.logWarning(`${toolName} failed`, {
      operation,
      errorTag,
      failureCount: failures.length,
    }).pipe(Effect.as(result));
  };

/**
 * `McpServer.toolkit` serializes every result as JSON text, which is the
 * wrong shape for a screenshot: the model needs image content. Tools whose
 * result carries a `screenshot` field are registered by hand so the PNG goes
 * out as an image block and the rest of the payload as JSON metadata.
 */
const registerImageTool = <T extends Tool.Any, E, R>(
  tool: T,
  handle: (payload: Tool.Parameters<T>) => Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  provide: (
    effect: Effect.Effect<{ readonly encodedResult: unknown }, E, R>,
  ) => Effect.Effect<
    { readonly encodedResult: unknown },
    E,
    McpInvocationContext.McpInvocationContext
  >,
  operation: string,
  failureText: string | ((error: E) => string),
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    yield* server.addTool({
      tool: new McpSchema.Tool({
        name: tool.name,
        description: Tool.getDescription(tool),
        inputSchema: advertisedJsonSchema(tool),
        annotations: {
          ...Context.getOption(tool.annotations, Tool.Title).pipe(
            Option.map((title) => ({ title })),
            Option.getOrUndefined,
          ),
          readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
          destructiveHint: Context.get(tool.annotations, Tool.Destructive),
          idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
          openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
        },
      }),
      annotations: tool.annotations,
      handle: (payload) =>
        Effect.withFiber((fiber) => {
          const invocation = Context.getUnsafe(
            fiber.context,
            McpInvocationContext.McpInvocationContext,
          );
          return provide(handle(payload as Tool.Parameters<T>)).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.matchCauseEffect({
              onFailure: imageToolFailure(tool.name, operation, failureText),
              onSuccess: ({ encodedResult }) => {
                const { screenshot, ...rest } = encodedResult as ImageToolResult;
                const includeImage =
                  (payload as { readonly includeImage?: boolean } | undefined)?.includeImage !==
                  false;
                const metadata = {
                  ...rest,
                  screenshot: {
                    mimeType: screenshot.mimeType,
                    width: screenshot.width,
                    height: screenshot.height,
                  },
                };
                return Effect.succeed(
                  new McpSchema.CallToolResult({
                    isError: false,
                    structuredContent: metadata,
                    content: [
                      { type: "text", text: JSON.stringify(metadata) },
                      ...(includeImage
                        ? [
                            {
                              type: "image" as const,
                              data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                              mimeType: screenshot.mimeType,
                            },
                          ]
                        : []),
                    ],
                  }),
                );
              },
            }),
          );
        }),
    });
  });

const registerDeviceScreenshot = Effect.fn("McpHttpServer.registerDeviceScreenshot")(function* () {
  const devices = yield* DeviceService.DeviceService;
  const built = yield* DeviceScreenshotToolkit;
  yield* registerImageTool(
    DeviceScreenshotTool,
    (payload) =>
      built
        .handle("device_screenshot", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) => effect.pipe(Effect.provideService(DeviceService.DeviceService, devices)),
    "screenshot",
    "Device screenshot failed.",
  );
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);

const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const htmlRender = yield* HtmlRender.HtmlRender;
  const built = yield* HtmlPreviewToolkit;
  yield* registerImageTool(
    HtmlPreviewTool,
    (payload) =>
      built
        .handle("html_preview", payload)
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption)),
    (effect) => effect.pipe(Effect.provideService(HtmlRender.HtmlRender, htmlRender)),
    "preview",
    // Parameter errors and HTML render errors are both written by the server for the agent.
    (error) =>
      isOrchestratorMcpFailure(error) || AiError.isAiError(error)
        ? error.message
        : "HTML preview failed.",
  );
});

// Native-window tools can include an image alongside a normal action result. Keep
// base64 out of both JSON channels so a visual check costs one image, not a wall of text.
function computerToolResult(encoded: unknown) {
  if (!encoded || typeof encoded !== "object" || !("screenshot" in encoded)) return;
  const { screenshot, ...outcome } = encoded;
  if (
    !screenshot ||
    typeof screenshot !== "object" ||
    !("data" in screenshot) ||
    typeof screenshot.data !== "string" ||
    !("mimeType" in screenshot) ||
    screenshot.mimeType !== "image/png"
  )
    return;
  const { data, ...image } = screenshot;
  const metadata = { ...outcome, screenshot: image };
  // Codex (including 0.160.1) sends only structuredContent to the model if it exists,
  // discarding even adjacent image blocks. Keep metadata and pixels in the same channel.
  return new McpSchema.CallToolResult({
    isError: false,
    content: [
      { type: "text", text: JSON.stringify(metadata) },
      { type: "image", data: Buffer.from(data, "base64"), mimeType: screenshot.mimeType },
    ],
  });
}

const registerToolkit = /*#__PURE__*/ Effect.fnUntraced(function* (toolkit: any) {
  const registry = yield* McpServer.McpServer;
  const built = yield* toolkit as any;
  const services = yield* Effect.context();
  for (const tool of Object.values((built as any).tools as Record<string, any>)) {
    const annotations = tool.annotations;
    const toolMeta = Context.getOrUndefined(annotations, Tool.Meta);
    const mcpTool = new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
      _meta: toolMeta,
    });
    const outputJsonSchema = tool.successSchema
      ? Tool.getJsonSchemaFromSchema(tool.successSchema)
      : undefined;
    // MCP only permits object output schemas. Union and scalar results remain
    // available as content without advertising an invalid tool descriptor.
    const outputSchema =
      outputJsonSchema?.type === "object"
        ? { ...outputJsonSchema, additionalProperties: true }
        : undefined;
    // An advertised output schema requires structuredContent on *every* success.
    // Desktop tools that can return images must be free to send just content blocks.
    const canReturnWindowImage =
      toolkit === ComputerToolkit &&
      Object.hasOwn(outputJsonSchema?.properties ?? {}, "screenshot");
    if (outputSchema && !canReturnWindowImage) {
      (mcpTool as any).outputSchema = outputSchema;
    }
    yield* registry.addTool({
      tool: mcpTool,
      annotations,
      handle(payload: any) {
        return Effect.withFiber((fiber) =>
          (built as any).handle(tool.name, payload).pipe(
            Stream.unwrap,
            Stream.run(Sink.last()),
            Effect.flatMap((opt) => Effect.fromOption(opt as Option.Option<any>)),
            Effect.provideContext(Context.merge(services, fiber.context)),
            Effect.matchCauseEffect({
              onFailure: (cause: Cause.Cause<any>) => {
                const error = Cause.squash(cause);
                const isOrchestratorFailure = (error as any)?._tag === "OrchestratorMcpFailure";
                const errorPayload = isOrchestratorFailure
                  ? { code: (error as any).code, message: (error as any).message }
                  : undefined;
                const text = errorPayload
                  ? JSON.stringify(errorPayload)
                  : typeof error === "object" &&
                      error !== null &&
                      "message" in error &&
                      typeof (error as any).message === "string"
                    ? (error as any).message
                    : Cause.pretty(cause);
                if (
                  text.includes("Invalid parameters for tool") ||
                  (error as any)?._tag === "InvalidParams"
                ) {
                  return Effect.fail(new McpSchema.InvalidParams({ message: text }));
                }
                return Effect.succeed(
                  new McpSchema.CallToolResult({
                    isError: true,
                    structuredContent: errorPayload,
                    content: [{ type: "text", text }],
                  }),
                );
              },
              onSuccess: (result: any) =>
                Effect.succeed(
                  (toolkit === ComputerToolkit && result.isFailure !== true
                    ? computerToolResult(result.encodedResult)
                    : undefined) ??
                    new McpSchema.CallToolResult({
                      isError: result.isFailure === true,
                      structuredContent:
                        result.isFailure === true
                          ? undefined
                          : typeof result.encodedResult === "object"
                            ? result.encodedResult
                            : undefined,
                      content: [{ type: "text", text: JSON.stringify(result.encodedResult) }],
                    }),
                ),
            }),
            Effect.tapCause(Effect.log),
          ),
        );
      },
    });
    // Register legacy operations in the actual registry, including the HTTP transport's
    // catalog. Overriding callTool alone does not cover the transport's internal router.
    for (const legacy of LEGACY_TOOLS) {
      const translate = LEGACY_TOOL_ALIASES[legacy.name]!;
      if (translate({}).name !== tool.name) continue;
      const legacyMcpTool = new McpSchema.Tool({
        name: legacy.name,
        description: Tool.getDescription(legacy),
        inputSchema: advertisedJsonSchema(legacy),
        annotations: {
          readOnlyHint: Context.get(legacy.annotations, Tool.Readonly),
          destructiveHint: Context.get(legacy.annotations, Tool.Destructive),
          idempotentHint: Context.get(legacy.annotations, Tool.Idempotent),
          openWorldHint: Context.get(legacy.annotations, Tool.OpenWorld),
        },
      });
      const legacyOutput = Tool.getJsonSchemaFromSchema(legacy.successSchema);
      if (legacyOutput.type === "object") {
        (legacyMcpTool as any).outputSchema = { ...legacyOutput, additionalProperties: true };
      }
      yield* registry.addTool({
        tool: legacyMcpTool,
        annotations: legacy.annotations,
        handle: (payload) =>
          Schema.decodeUnknownEffect(legacy.parametersSchema)(payload).pipe(
            Effect.mapError((error) => new McpSchema.InvalidParams({ message: error.message })),
            Effect.flatMap((args) => registry.callTool(translate(args))),
          ),
      });
    }
  }
});

const toolkit = (t: any) =>
  Layer.effectDiscard(
    registerToolkit(t).pipe(
      Effect.tapCause((cause) =>
        Effect.logError("MCP toolkit registration failed", { cause: Cause.pretty(cause) }),
      ),
    ),
  ).pipe(Layer.provide(McpServer.McpServer.layer));

export const layerHtmlToolkit = Layer.mergeAll(
  toolkit(HtmlRenderToolkit).pipe(Layer.provide(HtmlHandlers.layerRender)),
  Layer.effectDiscard(registerHtmlPreview()).pipe(Layer.provide(HtmlHandlers.layerPreview)),
).pipe(Layer.provide(HtmlRender.layer), Layer.provide(PreviewBrowser.layer));

const layerPreviewStandardToolkitRegistration = toolkit(PreviewStandardToolkit).pipe(
  Layer.provide(PreviewHandlers.layerStandard),
);

const layerPreviewSnapshotRegistration = Layer.effectDiscard(registerPreviewSnapshot()).pipe(
  Layer.provide(PreviewHandlers.layerSnapshot),
);

export const layerPreviewToolkit = Layer.mergeAll(
  layerPreviewStandardToolkitRegistration,
  layerPreviewSnapshotRegistration,
  toolkit(PreviewWorkflowToolkit).pipe(Layer.provide(PreviewWorkflowHandlers.layer)),
  toolkit(FigmaCanvas.FigmaCanvasToolkit).pipe(Layer.provide(FigmaCanvas.layer)),
);

export const layerOrchestratorToolkit = toolkit(OrchestratorToolkit).pipe(
  Layer.provide(OrchestratorHandlers.layer),
  Layer.provide(OrchestratorMcpService.layer),
  Layer.provide(ThreadMetadataMcpService.layer),
);

export const layerThreadToolkit = toolkit(ThreadToolkit).pipe(Layer.provide(ThreadHandlers.layer));

export const layerTeammateToolkit = toolkit(TeammateToolkit).pipe(
  Layer.provide(TeammateHandlers.layer),
);

const layerWorktreeToolkitRegistration = toolkit(WorktreeToolkit).pipe(
  Layer.provide(WorktreeHandlers.layer),
  Layer.provide(WorktreeMcpService.layer),
);

const layerPreviewControlsRegistration = toolkit(PreviewControlsToolkit).pipe(
  Layer.provide(PreviewControlsHandlers.layer),
);

const layerEnvironmentRegistration = toolkit(EnvironmentToolkit).pipe(
  Layer.provide(EnvironmentHandlers.layer),
);

const layerThemeRegistration = toolkit(ThemeToolkit).pipe(Layer.provide(ThemeHandlers.layer));

const layerRelayRegistration = toolkit(RelayToolkit).pipe(Layer.provide(RelayHandlers.layer));

export const layerComputerToolkit = toolkit(ComputerToolkit).pipe(
  Layer.provide(ComputerHandlers.layer),
);
const layerComputerRegistration = layerComputerToolkit.pipe(Layer.provide(ComputerUse.layer));

const layerProjectRegistration = toolkit(ProjectToolkit).pipe(Layer.provide(ProjectHandlers.layer));

const layerAttachmentRegistration = toolkit(AttachmentToolkit).pipe(
  Layer.provide(AttachmentHandlers.layer),
);

export const layerTerminalInputToolkit = toolkit(TerminalInputToolkit).pipe(
  Layer.provide(TerminalInputHandlers.layer),
);

export const layerDockPresetsToolkit = toolkit(DockPresetsToolkit).pipe(
  Layer.provide(dockPresetsHandlers),
);

const layerWorkflowRegistration = toolkit(WorkflowToolkit).pipe(
  Layer.provide(WorkflowHandlers.layer),
);

export const layerPullRequestsToolkit = toolkit(PullRequestsToolkit).pipe(
  Layer.provide(PullRequestsHandlers.layer),
);

const layerDeviceStandardToolkitRegistration = toolkit(DeviceStandardToolkit).pipe(
  Layer.provide(DeviceHandlers.layerStandard),
);

const layerDeviceScreenshotRegistration = Layer.effectDiscard(registerDeviceScreenshot()).pipe(
  Layer.provide(DeviceHandlers.layerScreenshot),
);

export const layerDeviceToolkit = Layer.mergeAll(
  layerDeviceStandardToolkitRegistration,
  layerDeviceScreenshotRegistration,
  toolkit(DeviceComparison.DeviceComparisonToolkit).pipe(Layer.provide(DeviceComparison.layer)),
);

export const LEGACY_TOOL_ALIASES: Record<string, (args: any) => { name: string; arguments: any }> =
  {
    preview_click: (args) => ({ name: "preview_act", arguments: { ...args, action: "click" } }),
    preview_type: (args) => ({ name: "preview_act", arguments: { ...args, action: "type" } }),
    preview_press: (args) => ({ name: "preview_act", arguments: { ...args, action: "press" } }),
    preview_scroll: (args) => ({ name: "preview_act", arguments: { ...args, action: "scroll" } }),
    preview_hover: (args) => ({ name: "preview_act", arguments: { ...args, action: "hover" } }),
    preview_select: (args) => ({ name: "preview_act", arguments: { ...args, action: "select" } }),
    preview_drag: (args) => ({ name: "preview_act", arguments: { ...args, action: "drag" } }),
    preview_upload: (args) => ({ name: "preview_act", arguments: { ...args, action: "upload" } }),

    t3_queue_edit: (args) => ({ name: "t3_queue", arguments: { ...args, action: "edit" } }),
    t3_queue_cancel: (args) => ({ name: "t3_queue", arguments: { ...args, action: "cancel" } }),
    t3_queue_reorder: (args) => ({ name: "t3_queue", arguments: { ...args, action: "reorder" } }),
    t3_queue_promote_to_steer: (args) => ({
      name: "t3_queue",
      arguments: { ...args, action: "promote_to_steer" },
    }),

    t3_pending_request_respond: (args) => ({
      name: "t3_pending_request",
      arguments: { ...args, action: "respond" },
    }),

    t3_thread_fork: (args) => ({
      name: "t3_thread_transfer",
      arguments: { ...args, action: "fork" },
    }),
    t3_thread_merge_back: (args) => ({
      name: "t3_thread_transfer",
      arguments: { ...args, threadId: args.sourceThreadId, action: "merge_back" },
    }),

    update_scheduled_task: (args) => ({
      name: "schedule_task",
      arguments: { ...args },
    }),
  };

export const LEGACY_TOOLS = [
  PreviewTools.PreviewClickTool,
  PreviewTools.PreviewTypeTool,
  PreviewTools.PreviewPressTool,
  PreviewTools.PreviewScrollTool,
  PreviewTools.PreviewHoverTool,
  PreviewTools.PreviewSelectTool,
  PreviewTools.PreviewDragTool,
  PreviewTools.PreviewUploadTool,
  ThreadTools.QueueEditTool,
  ThreadTools.QueueCancelTool,
  ThreadTools.QueueReorderTool,
  ThreadTools.QueuePromoteTool,
  ThreadTools.PendingRequestRespondTool,
  ThreadTools.ThreadForkTool,
  ThreadTools.ThreadMergeBackTool,
  UpdateScheduledTaskTool,
] as const satisfies ReadonlyArray<Tool.Any>;

export const layerMcpServer = McpServer.McpServer.layer;

const layerMcpTransport = McpServer.layerHttp({
  protocols: [McpProtocol.v2025_06_18],
  name: "Tabs",
  version: packageJson.version,
  path: "/mcp",
}).pipe(Layer.provide(layerMcpAuthMiddleware));

/** Every tool the Tabs MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  layerPreviewToolkit,
  layerOrchestratorToolkit,
  layerThreadToolkit,
  layerTeammateToolkit,
  layerAttachmentRegistration,
  layerTerminalInputToolkit,
  layerDockPresetsToolkit,
  layerWorkflowRegistration,
  layerProjectRegistration,
  layerEnvironmentRegistration,
  layerThemeRegistration,
  layerRelayRegistration,
  layerComputerRegistration,
  layerPreviewControlsRegistration,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerDeviceToolkit,
  layerHtmlToolkit,
);

export const layer = Layer.merge(
  layerTools,
  toolkit(FeedbackToolkit).pipe(Layer.provide(feedbackHandlers)),
).pipe(
  Layer.provideMerge(PeerRemoteChildTransport.layerHttp),
  Layer.provideMerge(layerMcpTransport),
  Layer.provideMerge(layerMcpServer),
  Layer.tapCause((cause) =>
    Effect.logError("MCP route assembly failed", { cause: Cause.pretty(cause) }),
  ),
);

type LegacyBroker = {
  readonly invoke: <A = unknown>(request: {
    readonly scope: McpInvocationContext.McpThreadInvocationScope;
    readonly operation: PreviewAutomationOperation;
    readonly input: unknown;
    readonly tabId?: PreviewTabId;
    readonly timeoutMs?: number;
  }) => Effect.Effect<A, unknown>;
};

const commonLegacyProperties = {
  tabId: { type: "string", description: "Collaborative browser tab to target." },
  timeoutMs: { type: "integer", minimum: 1, maximum: 60_000 },
};

const legacyToolDefinitions: ReadonlyArray<{
  readonly name: string;
  readonly operation: PreviewAutomationOperation;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}> = [
  {
    name: "preview_status",
    operation: "status",
    description: "Read collaborative browser status.",
    inputSchema: {},
  },
  {
    name: "preview_open",
    operation: "open",
    description: "Open the collaborative browser.",
    inputSchema: {
      url: { type: "string" },
      show: { type: "boolean" },
      reuseExistingTab: { type: "boolean" },
    },
  },
  {
    name: "preview_navigate",
    operation: "navigate",
    description: "Navigate the collaborative browser and wait for readiness.",
    inputSchema: {
      url: { type: "string" },
      target: { type: "object" },
      readiness: { enum: ["load", "domContentLoaded", "none"] },
    },
  },
  {
    name: "preview_snapshot",
    operation: "snapshot",
    description:
      "Capture visible text, accessibility data, elements, diagnostics, and a screenshot.",
    inputSchema: {},
  },
  {
    name: "preview_click",
    operation: "click",
    description: "Click an element by locator, CSS selector, or coordinates.",
    inputSchema: {
      locator: { type: "string" },
      selector: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
    },
  },
  {
    name: "preview_type",
    operation: "type",
    description: "Type text into an element or the focused control.",
    inputSchema: {
      text: { type: "string" },
      locator: { type: "string" },
      selector: { type: "string" },
      clear: { type: "boolean" },
    },
  },
  {
    name: "preview_press",
    operation: "press",
    description: "Press a keyboard key in the active browser tab.",
    inputSchema: {
      key: { type: "string" },
      modifiers: { type: "array", items: { enum: ["Alt", "Control", "Meta", "Shift"] } },
    },
  },
  {
    name: "preview_scroll",
    operation: "scroll",
    description: "Scroll the page or a selected container.",
    inputSchema: {
      deltaX: { type: "number" },
      deltaY: { type: "number" },
      locator: { type: "string" },
      selector: { type: "string" },
    },
  },
  {
    name: "preview_evaluate",
    operation: "evaluate",
    description: "Evaluate JavaScript in the page main frame.",
    inputSchema: {
      expression: { type: "string" },
      awaitPromise: { type: "boolean" },
      returnByValue: { type: "boolean" },
    },
  },
  {
    name: "preview_wait_for",
    operation: "waitFor",
    description: "Wait for page text, URL, or an element.",
    inputSchema: {
      locator: { type: "string" },
      selector: { type: "string" },
      text: { type: "string" },
      urlIncludes: { type: "string" },
    },
  },
];

const toLegacyToolResult = (result: unknown) => {
  const screenshot =
    result && typeof result === "object" && "screenshot" in result
      ? (result as { screenshot?: { data?: unknown; mimeType?: unknown } }).screenshot
      : undefined;
  const content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  > = [{ type: "text", text: JSON.stringify(result ?? null, null, 2) }];
  if (typeof screenshot?.data === "string" && typeof screenshot.mimeType === "string") {
    content.push({ type: "image", data: screenshot.data, mimeType: screenshot.mimeType });
  }
  return {
    content,
    structuredContent:
      result && typeof result === "object" ? (result as Record<string, unknown>) : { result },
  };
};

export async function handleMcpHttpRequest(options: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly broker: LegacyBroker;
  readonly extensionAiBroker?: ExtensionAiBrokerClient;
  readonly resolveProjectId?: () => Promise<string | undefined>;
  readonly runPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
}): Promise<void> {
  // Agent transports are optional until the first MCP request. In particular,
  // the SDK's protocol schemas should not be constructed on every app launch.
  const [{ Server: LegacyMcpServer }, { StreamableHTTPServerTransport }, schemas] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/server/index.js"),
      import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
      import("@modelcontextprotocol/sdk/types.js"),
    ]);
  if (options.response.destroyed) return;
  const { CallToolRequestSchema, ListToolsRequestSchema } = schemas;
  const server = new LegacyMcpServer(
    { name: "Tabs", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    let aiTools: Awaited<ReturnType<ExtensionAiBrokerClient["list"]>> = [];
    if (options.extensionAiBroker && options.resolveProjectId) {
      try {
        const projectId = await options.resolveProjectId();
        if (projectId) aiTools = await options.extensionAiBroker.list(projectId);
      } catch {
        // The desktop broker is optional; do not break existing preview tools.
      }
    }
    return {
      tools: [
        ...legacyToolDefinitions.map((definition) => ({
          name: definition.name,
          description: definition.description,
          inputSchema: {
            type: "object" as const,
            properties: { ...commonLegacyProperties, ...definition.inputSchema },
            additionalProperties: false,
          },
        })),
        ...aiTools.map((tool) => ({
          name: tool.name,
          description: `${tool.description} (isolated, JSON-only Tabs extension command)`,
          inputSchema: {
            type: "object" as const,
            properties: { input: { type: "object" as const, additionalProperties: true } },
            required: ["input"],
            additionalProperties: false,
          },
        })),
      ],
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const definition = legacyToolDefinitions.find(
      (candidate) => candidate.name === request.params.name,
    );
    if (!definition) {
      try {
        if (!options.extensionAiBroker || !options.resolveProjectId) {
          throw new Error("Extension AI tool is unavailable.");
        }
        const projectId = await options.resolveProjectId();
        if (!projectId) throw new Error("MCP project is no longer available.");
        const authorized = await options.extensionAiBroker.list(projectId);
        if (!authorized.some((tool) => tool.name === request.params.name)) {
          throw new Error("Extension AI tool is unavailable for this project.");
        }
        const input = request.params.arguments?.input;
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw new Error("Extension AI tool input must be a JSON object.");
        }
        const result = await options.extensionAiBroker.invoke(
          projectId,
          request.params.name,
          input,
        );
        if ((await options.resolveProjectId()) !== projectId) {
          throw new Error("MCP project changed during extension command.");
        }
        return toLegacyToolResult(result);
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: error instanceof Error ? error.message : "Extension AI tool failed.",
            },
          ],
        };
      }
    }
    const { tabId, timeoutMs, ...input } = request.params.arguments ?? {};
    if (!options.scope.thread) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: "Preview automation requires an active thread scope.",
          },
        ],
      };
    }
    try {
      const result = await options.runPromise(
        options.broker.invoke({
          scope: options.scope as McpInvocationContext.McpThreadInvocationScope,
          operation: definition.operation,
          input,
          ...(typeof tabId === "string" ? { tabId: tabId as PreviewTabId } : {}),
          ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
        }),
      );
      return toLegacyToolResult(result);
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: error instanceof Error ? error.message : "Preview automation failed.",
          },
        ],
      };
    }
  });
  const transport = new StreamableHTTPServerTransport({});
  options.response.once("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport as Parameters<typeof server.connect>[0]);
  await transport.handleRequest(options.request, options.response);
}
