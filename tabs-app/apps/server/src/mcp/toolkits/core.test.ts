import { writeFileSync } from "node:fs";
import { advertisedJsonSchema } from "../advertisedJsonSchema.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ChatImageAttachment,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { McpAttachmentInput } from "./attachment/input.ts";
import { McpSchema, McpServer, Tool } from "effect/unstable/ai";
import { FetchHttpClient } from "effect/unstable/http";

import * as ServerConfig from "../../config.ts";
import { OrchestratorProjectionError } from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import type { ProviderAdapterV2SessionRuntime } from "../../orchestration-v2/ProviderAdapter.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpProviderSession from "../McpProviderSession.ts";
import { OrchestratorToolkit } from "./orchestrator/tools.ts";
import { PreviewWorkflowToolkit } from "./browserWorkflow/tools.ts";
import { PreviewToolkit } from "./preview/tools.ts";
import { PreviewControlsToolkit } from "./previewControls/tools.ts";
import { EnvironmentToolkit } from "./environment/tools.ts";
import * as EnvironmentHandlers from "./environment/handlers.ts";
import { ProjectToolkit } from "./project/tools.ts";
import { AttachmentToolkit } from "./attachment/tools.ts";
import * as AttachmentHandlers from "./attachment/handlers.ts";
import { ThreadToolkit } from "./thread/tools.ts";
import { WorktreeToolkit } from "./worktree/tools.ts";
import { DeviceToolkit } from "./device/tools.ts";
import { ComputerToolkit } from "./computer/tools.ts";
import { DockPresetsToolkit } from "./dockPresets.ts";

// Effect returns a declared tool failure as `isError` with its encoded payload
// as JSON text, never as `structuredContent`.
const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};
import { PullRequestsToolkit } from "./pullRequests/tools.ts";
import { HtmlToolkit } from "./html/tools.ts";
import {
  resolveT3McpToolDefinition,
  resolveT3McpToolPresentation,
  resolveT3McpToolSummaryAction,
} from "@tabs/shared/t3McpToolPresentation";
import { htmlRenderFromToolItem } from "@tabs/shared/toolOutput";

const decodeMcpAttachmentInput = Schema.decodeUnknownEffect(McpAttachmentInput);

it("publishes unique tool names with reference-free object-root inputs", () => {
  const names = new Set<string>();
  for (const toolkit of [
    OrchestratorToolkit,
    PreviewToolkit,
    PreviewWorkflowToolkit,
    WorktreeToolkit,
    ThreadToolkit,
    AttachmentToolkit,
    ProjectToolkit,
    EnvironmentToolkit,
    PreviewControlsToolkit,
    DeviceToolkit,
    ComputerToolkit,
    DockPresetsToolkit,
    PullRequestsToolkit,
    HtmlToolkit,
  ]) {
    for (const tool of Object.values(toolkit.tools)) {
      expect(names.has(tool.name)).toBe(false);
      names.add(tool.name);
      const schema = Tool.getJsonSchema(tool);
      expect(schema).toMatchObject({ type: "object" });
      // The published tool catalog must also work with providers without $ref support.
      expect(JSON.stringify(schema), tool.name).not.toContain('"$ref"');
      // Every published tool must have labels for its lifecycle, branding, and a summary.
      const definition = resolveT3McpToolDefinition(tool.name);
      expect(definition, tool.name).not.toBeNull();
      expect(
        definition?.labels.every((label) => label.trim().length > 0),
        tool.name,
      ).toBe(true);
      for (const name of [tool.name, `mcp__t3-code__${tool.name}`, `T3-code.${tool.name}`]) {
        expect(resolveT3McpToolPresentation(name)?.logo, name).toBe("t3-code");
        expect(resolveT3McpToolSummaryAction(name), name).not.toBeNull();
      }
    }
  }
  expect(names.has("t3_thread_launch")).toBe(true);
  expect(names.has("t3_thread_start")).toBe(false);
});

const threadId = ThreadId.make("mcp-core-thread");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "mcp-core-session",
  thread: {
    threadId,
    providerSessionId: "mcp-core-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

it.effect(
  "proposes Dock edits only for the calling thread's project",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const presets = [{ label: "Frontend", command: "bun run dev", cwd: "apps/web" }];
      const propose = (scope: McpInvocationContext.McpInvocationScope) =>
        server
          .callTool({ name: "propose_dock_presets", arguments: { presets } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const result = yield* propose(scope);
      expect(result.structuredContent).toEqual({
        dockPresetProposal: { projectId: "mcp-core-project", presets },
      });
      expect(declaredFailure(yield* propose({ ...scope, thread: undefined }))).toMatchObject({
        code: "thread_credential_required",
      });
      expect(
        declaredFailure(
          yield* propose({
            ...scope,
            thread: { ...scope.thread!, providerInstanceId: ProviderInstanceId.make("claude") },
          }),
        ),
      ).toMatchObject({ code: "parent_not_active" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerDockPresetsToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({
                  id: threadId,
                  projectId: ProjectId.make("mcp-core-project"),
                  deletedAt: null,
                  archivedAt: null,
                  activeRunId: RunId.make("mcp-core-run"),
                  providerInstanceId: ProviderInstanceId.make("codex"),
                } as OrchestrationV2ThreadShell),
            }),
          ),
        ),
      ),
    ) as any,
);

it.effect(
  "checks capability before accessing services through the production registration",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      expect(server.tools.some(({ tool }) => tool.name === "t3_thread_organize")).toBe(true);
      const result = yield* server
        .callTool({ name: "t3_thread_organize", arguments: { action: "pin" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...scope,
            capabilities: new Set<never>(),
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result)).toMatchObject({ code: "capability_denied" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
        ),
      ),
    ) as any,
);

it.effect(
  "returns a bounded public failure without serializing storage causes",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({ name: "t3_thread_organize", arguments: { action: "pin" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result)).toEqual({
        _tag: "OrchestratorMcpFailure",
        code: "orchestration_error",
        message: "The operation could not be completed.",
      });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.fail(
                  new OrchestratorProjectionError({
                    threadId,
                    cause: new Error("private-storage-path"),
                  }),
                ),
            }),
          ),
        ),
      ),
    ) as any,
);

it.effect(
  "returns an HTML render reference that Codex and Claude tool rows both carry",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "html_render",
          arguments: { html: "<p>Revenue</p>", title: "Revenue", height: 240 },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      const reference = htmlRenderFromToolItem({
        toolName: "t3-code.html_render",
        output: result.structuredContent,
      });
      expect(reference).toMatchObject({ title: "Revenue", height: 240 });
      expect(
        htmlRenderFromToolItem({ toolName: "mcp__t3-code__html_render", output: result.content }),
      ).toEqual(reference);
    }).pipe(
      Effect.provide(
        McpHttpServer.layerHtmlToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-html-render-" })),
          Layer.provide(NodeServices.layer),
          // The preview browser is not installed in a fresh home, so nothing downloads.
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              // A live run: publishing stores a page, so it needs the caller's active turn.
              getThreadShell: () =>
                Effect.succeed({
                  id: threadId,
                  deletedAt: null,
                  archivedAt: null,
                  activeRunId: RunId.make("mcp-core-run"),
                  providerInstanceId: ProviderInstanceId.make("codex"),
                } as OrchestrationV2ThreadShell),
            }),
          ),
        ),
      ),
    ) as any,
);

it("keeps MCP preference output allowlisted and Unicode-bounded", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    privateCredential: "must-not-escape",
    sourceControlWritingStyle: {
      ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
      customInstructions: "🙂".repeat(4001),
    },
  };
  const result = EnvironmentHandlers.preferences(settings);
  expect(result).not.toHaveProperty("privateCredential");
  expect(result).not.toHaveProperty("providers");
  expect(result.sourceControlWritingStyle).toMatchObject({
    customInstructions: "🙂".repeat(4000),
    truncated: true,
  });
});

it.effect("resolves reused attachment references from stored metadata", () =>
  Effect.gen(function* () {
    const stored = ChatImageAttachment.make({
      type: "image",
      id: "owned-image",
      name: "original.png",
      mimeType: "image/png",
      sizeBytes: 12,
      source: {
        kind: "snap-shot",
        capturedAt: "2026-09-10T00:00:00.000Z",
        appName: "Terminal",
        windowTitle: "Test",
        accessibility: { format: "flat-text", text: "Stored context", truncated: false },
      },
    });
    const forged = yield* decodeMcpAttachmentInput({
      type: "image",
      id: stored.id,
      name: "changed.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 99,
    });
    const result = yield* AttachmentHandlers.resolveAttachmentReferences([forged], [stored]);
    expect(result).toEqual([stored]);
    const failure = yield* AttachmentHandlers.resolveAttachmentReferences(
      [{ ...forged, id: "other-image" }],
      [stored],
    ).pipe(Effect.flip);
    expect(failure.code).toBe("invalid_request");
  }),
);

const clientScope = (
  runtimeModeCeiling: "approval-required" | "auto-accept-edits" | "auto" | "full-access",
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "client:session-1",
  thread: undefined,
  client: { sessionId: "session-1", label: "Claude Code", runtimeModeCeiling },
  issuedAt: 0,
  capabilities: new Set(["orchestration", "worktree", "pull-requests"]),
});

it.effect(
  "a client caller targets any thread within its ceiling and cannot act as a thread",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (
        name: string,
        args: Record<string, unknown>,
        invocation: McpInvocationContext.McpInvocationScope,
      ) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      const untargeted = yield* call("t3_thread_organize", { action: "pin" }, clientScope("auto"));
      expect(declaredFailure(untargeted)).toMatchObject({ code: "target_required" });

      const pinned = yield* call(
        "t3_thread_organize",
        { action: "pin", threadId: "other-project-thread" },
        clientScope("auto"),
      );
      expect(pinned.isError).toBe(false);
      expect(pinned.structuredContent).toMatchObject({ sequence: 7 });

      const aboveCeiling = yield* call(
        "t3_thread_organize",
        { action: "pin", threadId: "other-project-thread" },
        clientScope("approval-required"),
      );
      expect(declaredFailure(aboveCeiling)).toMatchObject({
        code: "runtime_mode_escalation_denied",
      });

      const forked = yield* call(
        "t3_thread_transfer",
        { action: "fork", sourcePoint: { type: "latest_stable" } },
        clientScope("auto"),
      );
      expect(declaredFailure(forked)).toMatchObject({ code: "target_required" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerThreadToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({
                  id: ThreadId.make("other-project-thread"),
                  projectId: "other-project",
                  deletedAt: null,
                } as never),
              getProjectThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: ThreadId.make("other-project-thread"),
                    projectId: "other-project",
                    runtimeMode: "auto",
                    interactionMode: "default",
                    deletedAt: null,
                  },
                } as never),
              dispatch: () => Effect.succeed({ sequence: 7 } as never),
            }),
          ),
        ),
      ),
    ) as any,
);

it.effect(
  "refuses act-as-caller tools to a client caller",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "delegate_task",
          arguments: { task: "Review", mode: "async" },
        })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            clientScope("full-access"),
          ),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result)).toMatchObject({ code: "thread_credential_required" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerOrchestratorToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
          Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
          Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
        ),
      ),
    ) as any,
);

it.effect("marks and releases a background wait only through the active Claude credential", () => {
  const threadId = ThreadId.make("mcp-background-wait-thread");
  const providerInstanceId = ProviderInstanceId.make("my-claude-instance");
  const providerSessionId = ProviderSessionId.make("live-claude-runtime");
  const providerThreadId = ProviderThreadId.make("live-claude-thread");
  const credential = { threadId, providerInstanceId, providerSessionId: "mcp-wait-token" };
  const scopeWithWait: McpInvocationContext.McpInvocationScope = {
    ...scope,
    thread: credential,
    capabilities: new Set(["orchestration", "background-wait"]),
  };
  const providerThread = {
    id: providerThreadId,
    providerSessionId,
    providerInstanceId,
    appThreadId: threadId,
    driver: ProviderDriverKind.make("claudeAgent"),
  };
  const calls: Array<{ readonly taskIds: ReadonlyArray<string>; readonly awaited: boolean }> = [];
  const runtime = {
    providerSessionId,
    instanceId: providerInstanceId,
    driver: providerThread.driver,
    awaitBackgroundTasks: (input) =>
      Effect.sync(() => {
        expect(input.providerThread).toBe(providerThread);
        calls.push({ taskIds: input.taskIds, awaited: input.awaited });
        return { matched: input.taskIds.filter((taskId) => taskId === "mine") };
      }),
  } satisfies Partial<ProviderAdapterV2SessionRuntime>;
  let activeOwner = providerThread.appThreadId;
  let foundSession = providerSessionId;
  let revokeDuringLookup = false;
  return Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        McpProviderSession.setMcpProviderSession({
          ...credential,
          environmentId: scope.environmentId,
          endpoint: "http://127.0.0.1/mcp",
          authorizationHeader: "Bearer fixture",
          browserToolsAvailable: false,
        }),
      ),
      () => Effect.sync(() => McpProviderSession.clearMcpProviderSession(threadId)),
    );
    const server = yield* McpServer.McpServer;
    const call = (
      arguments_: { readonly taskIds: ReadonlyArray<string>; readonly waiting?: boolean },
      invocation = scopeWithWait,
    ) =>
      server
        .callTool({ name: "t3_background_wait", arguments: arguments_ })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    const first = yield* call({ taskIds: ["mine", "foreign", "mine"] });
    expect(first.structuredContent).toEqual({ matched: ["mine"], unmatched: ["foreign"] });
    const released = yield* call({ taskIds: ["mine"], waiting: false });
    expect(released.structuredContent).toEqual({ matched: ["mine"], unmatched: [] });
    const unmatched = yield* call({ taskIds: ["foreign"] });
    expect(declaredFailure(unmatched)).toMatchObject({ code: "invalid_request" });
    const stale = yield* call(
      { taskIds: ["mine"] },
      {
        ...scopeWithWait,
        thread: { ...credential, providerSessionId: "previous-mcp-token" },
      },
    );
    expect(declaredFailure(stale)).toMatchObject({ code: "invalid_request" });
    const outside = yield* Effect.result(call({ taskIds: ["mine"] }, clientScope("full-access")));
    expect(outside._tag).toBe("Failure");

    activeOwner = ThreadId.make("different-thread");
    const wrongOwner = yield* call({ taskIds: ["mine"] });
    expect(declaredFailure(wrongOwner)).toMatchObject({ code: "orchestration_error" });
    activeOwner = threadId;
    foundSession = ProviderSessionId.make("previous-runtime");
    const wrongSession = yield* call({ taskIds: ["mine"] });
    expect(declaredFailure(wrongSession)).toMatchObject({ code: "orchestration_error" });
    foundSession = providerSessionId;
    revokeDuringLookup = true;
    const revoked = yield* call({ taskIds: ["mine"] });
    expect(declaredFailure(revoked)).toMatchObject({ code: "orchestration_error" });
    expect(calls).toEqual([
      { taskIds: ["mine", "foreign"], awaited: true },
      { taskIds: ["mine"], awaited: false },
      { taskIds: ["foreign"], awaited: true },
    ]);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerOrchestratorToolkit.pipe(
        Layer.provideMerge(McpServer.McpServer.layer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadRecords: (() =>
              Effect.sync(() => ({
                thread: { activeProviderThreadId: providerThreadId, deletedAt: null },
                providerThreads: [
                  activeOwner === threadId
                    ? providerThread
                    : { ...providerThread, appThreadId: activeOwner },
                ],
              }))) as ThreadManagement.ThreadManagementServiceShape["getThreadRecords"],
          }),
        ),
        Layer.provide(
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () =>
              Effect.sync(() => {
                if (revokeDuringLookup) McpProviderSession.clearMcpProviderSession(threadId);
                return Option.some({
                  ...runtime,
                  providerSessionId: foundSession,
                } as unknown as ProviderAdapterV2SessionRuntime);
              }),
          }),
        ),
        Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
        Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
        Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
      ),
    ),
  ) as Effect.Effect<void, unknown, never>;
});

it.effect(
  "a caller cannot rewrite a scheduled task that runs above its own modes",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (name: string, args: Record<string, unknown>) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope("auto")),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const update = yield* call("schedule_task", {
        scheduledTaskId: "task-full-access",
        prompt: "Run something else",
      });
      expect(declaredFailure(update)).toMatchObject({ code: "runtime_mode_escalation_denied" });
      const remove = yield* call("delete_scheduled_task", { scheduledTaskId: "task-full-access" });
      expect(declaredFailure(remove)).toMatchObject({ code: "runtime_mode_escalation_denied" });
      const allowed = yield* call("schedule_task", {
        scheduledTaskId: "task-auto",
        enabled: false,
      });
      expect(allowed.isError).toBe(false);
      const incomplete = yield* call("schedule_task", { prompt: "Run nightly" });
      expect(declaredFailure(incomplete)).toMatchObject({ code: "invalid_request" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerOrchestratorToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
          Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
          Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
          Layer.provide(
            Layer.mock(ScheduledTaskService.ScheduledTaskService)({
              list: () =>
                Effect.succeed({
                  tasks: [
                    scheduledTask("task-full-access", "full-access"),
                    scheduledTask("task-auto", "auto"),
                  ],
                }),
              upsert: (input) =>
                Effect.succeed({
                  task: { ...(scheduledTask(input.id ?? "task-auto", "auto") as object), ...input },
                } as never),
            }),
          ),
          Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
        ),
      ),
    ) as any,
);

function scheduledTask(id: string, runtimeMode: "auto" | "full-access"): never {
  return {
    id,
    title: id,
    prompt: "Check the build",
    enabled: true,
    projectId: "project-a",
    threadId: null,
    schedule: { type: "interval", everyMs: 3_600_000 },
    workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode,
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    nextRunAt: null,
    lastRunStatus: "never",
    lastRunAt: null,
    lastRunThreadId: null,
    lastRunError: null,
    runCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  } as never;
}

it.effect(
  "a caller cannot interrupt a thread that runs above its own modes",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({ name: "t3_thread_interrupt", arguments: { threadId: "full-access-thread" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope("auto")),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result)).toMatchObject({ code: "runtime_mode_escalation_denied" });
    }).pipe(
      Effect.provide(
        McpHttpServer.layerOrchestratorToolkit.pipe(
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () =>
                Effect.succeed({ projectId: "project-a", deletedAt: null } as never),
              getProjectThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: ThreadId.make("full-access-thread"),
                    projectId: "project-a",
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    deletedAt: null,
                  },
                  runs: [],
                } as never),
              interruptThread: () => Effect.die("interrupt must not dispatch above the ceiling"),
            }),
          ),
          Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
          Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
        ),
      ),
    ) as any,
);

it("keeps the complete built-in tool catalog compact without changing tool names", () => {
  const tools = [
    OrchestratorToolkit,
    PreviewToolkit,
    PreviewWorkflowToolkit,
    WorktreeToolkit,
    ThreadToolkit,
    AttachmentToolkit,
    ProjectToolkit,
    EnvironmentToolkit,
    PreviewControlsToolkit,
    DeviceToolkit,
    PullRequestsToolkit,
    HtmlToolkit,
  ].flatMap((toolkit) => Object.values(toolkit.tools));
  const describe = (compact: boolean) =>
    tools.map((tool) => ({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: compact ? advertisedJsonSchema(tool) : Tool.getJsonSchema(tool),
    }));
  const fullBytes = Buffer.byteLength(JSON.stringify(describe(false)), "utf8");
  const advertisedBytes = Buffer.byteLength(JSON.stringify(describe(true)), "utf8");
  if (process.env.TABS_MCP_BUDGET_OUTPUT)
    writeFileSync(
      process.env.TABS_MCP_BUDGET_OUTPUT,
      JSON.stringify({ tools: tools.length, fullBytes, advertisedBytes }, null, 2),
    );
  expect(advertisedBytes).toBeLessThan(fullBytes * 0.9);
  expect(advertisedBytes).toBeLessThanOrEqual(120000);
  expect(describe(true).map((tool) => tool.name)).toEqual(describe(false).map((tool) => tool.name));
});
