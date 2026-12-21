// Installation-aware session release adapted under MIT. Copyright (c) 2026 T3 Tools Inc.
import * as KeyedLock from "@tabs/shared/KeyedLock";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import { resolveProjectSettings } from "@tabs/shared/projectSettings";
import {
  ModelSelection,
  OrchestrationV2DomainEvent,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2PromptSuggestionUpdate,
  OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  OrchestrationV2RuntimeRequest,
  ProviderInstanceId,
  ProviderSessionId,
  type ProviderTurnId,
  type RunId,
  ThreadId,
} from "@tabs/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { normalizeModelMetricLabel } from "../observability/Attributes.ts";
import {
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../observability/Metrics.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import {
  providerRuntimeModeLimitReason,
  runtimeModeLimitReason,
} from "../policy/runtimeModeLimit.ts";
import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import { ComputerUse } from "../computerUse/ComputerUseService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as McpProviderSession from "../mcp/McpProviderSession.ts";
import type { McpThreadCaller } from "../mcp/McpInvocationContext.ts";
import type { FigmaMcpConnection } from "../mcp/toolkits/figmaCanvas/connection.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import {
  ProviderAdapterEventStreamError,
  ProviderAdapterProtocolError,
  ProviderAdapterTurnStartError,
  ProviderAdapterV2RuntimePolicy,
  type ProviderAdapterV2Error,
  type ProviderAdapterV2InterruptInput,
  type ProviderAdapterV2Event,
  type ProviderAdapterV2EventSubscription,
  type ProviderAdapterV2SessionRuntime,
  type ProviderAdapterV2TurnInput,
} from "./ProviderAdapter.ts";
import { CommandOutputHub } from "./CommandOutputHub.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;
const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

/**
 * ProviderSessionManager owns live session residency: open sessions, idle release,
 * explicit shutdown, and release-on-runtime-failure.
 *
 * It intentionally does not resurrect persisted sessions. Process-loss recovery
 * terminalizes provider-bound work and retires non-replayable effects; a later
 * user command or durable replay-safe operation opens a session lazily.
 */
export class ProviderSessionOpenError extends Schema.TaggedError<ProviderSessionOpenError>()(
  "ProviderSessionOpenError",
  {
    instanceId: ProviderInstanceId,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open provider instance ${this.instanceId} session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionLookupError extends Schema.TaggedError<ProviderSessionLookupError>()(
  "ProviderSessionLookupError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to look up provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionCloseError extends Schema.TaggedError<ProviderSessionCloseError>()(
  "ProviderSessionCloseError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionReleaseError extends Schema.TaggedError<ProviderSessionReleaseError>()(
  "ProviderSessionReleaseError",
  {
    providerSessionId: ProviderSessionId,
    reason: ProviderSessionReleaseReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to release provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionActivityError extends Schema.TaggedError<ProviderSessionActivityError>()(
  "ProviderSessionActivityError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to update provider session activity for ${this.providerSessionId}.`;
  }
}

export const ProviderSessionManagerV2Error = Schema.Union([
  ProviderSessionOpenError,
  ProviderWorkspaceMissingError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
]);
export type ProviderSessionManagerV2Error = typeof ProviderSessionManagerV2Error.Type;

export type ProviderForceStopPlan =
  | { readonly type: "missing" }
  | {
      readonly type: "owned";
      readonly close: Effect.Effect<boolean, ProviderSessionManagerV2Error>;
    }
  | {
      readonly type: "shared";
      readonly otherThreadIds: ReadonlyArray<ThreadId>;
      readonly stop: Effect.Effect<boolean, ProviderAdapterV2Error>;
    };

export interface ProviderSessionManagerV2Shape {
  readonly subscribePromptSuggestion: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Stream.Stream<OrchestrationV2PromptSuggestionUpdate>,
    ProjectionStore.ProjectionStoreV2Error
  >;
  readonly shutdown: Effect.Effect<void>;
  readonly figmaMcpConnection: (
    caller: McpThreadCaller,
  ) => Effect.Effect<FigmaMcpConnection | undefined, never, Scope.Scope>;
  readonly open: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly initialProviderItemIdentityVersion?: 2;
  }) => Effect.Effect<ProviderAdapterV2SessionRuntime, ProviderSessionManagerV2Error>;
  readonly get: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<Option.Option<ProviderAdapterV2SessionRuntime>, ProviderSessionManagerV2Error>;
  readonly close: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /** Closes every live runtime owned by one provider instance. */
  readonly closeInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /** Claim the exact live entry before the caller settles the target and starts teardown. */
  readonly prepareForceStop: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly providerTurnId?: ProviderTurnId;
    readonly runId: RunId;
  }) => Effect.Effect<ProviderForceStopPlan>;
  readonly detach: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly detail?: string;
    /**
     * True for terminal detaches (thread archived or deleted): the thread's
     * MCP credentials are revoked immediately instead of surviving for a
     * potential re-attach.
     */
    readonly revokeMcpCredential?: boolean;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
}

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("t3/orchestration-v2/ProviderSessionManager/ProviderSessionManagerV2") {}

interface LiveSessionEntry {
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /**
   * MCP credential session id issued for each attached thread. Revocation on
   * detach/release is scoped to these ids so tearing down a superseded
   * session cannot revoke a replacement session's credential for the same
   * thread (the workspace-handoff sequence opens the replacement before the
   * outbox executes the old session's detach).
   */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly runtime: ProviderAdapterV2SessionRuntime;
  readonly exposedRuntime: ProviderAdapterV2SessionRuntime;
  readonly eventSubscribers: Ref.Ref<ReadonlyMap<number, LiveSessionSubscriber>>;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  readonly installation: ProviderInstallationGate.Session;
  readonly busyTurns: ReadonlyMap<
    string,
    {
      readonly pending: number;
      readonly settled: ReadonlySet<ProviderTurnId>;
    }
  >;
  readonly lastActivityAtMs: number;
  readonly idleFiber: Fiber.Fiber<unknown, unknown> | null;
  /** Set when idle release is deferred for pending background work; bounds total deferral. */
  readonly pinnedSinceMs: number | null;
}

interface IdleCheck {
  readonly fiber: Fiber.Fiber<unknown, unknown>;
  readonly request: Deferred.Deferred<void> | undefined;
}

function isCurrentIdleCheck(entry: LiveSessionEntry, check: IdleCheck) {
  return (
    entry.busyTurns.size === 0 &&
    entry.idleFiber === check.fiber &&
    (check.request === undefined || check.request === entry.installation.requestIdleRelease)
  );
}

const isUserPrompt = (input: ProviderAdapterV2TurnInput) =>
  input.message.createdBy === "user" &&
  input.message.scheduledTaskId === undefined &&
  input.message.senderThreadId === undefined &&
  input.restartContinuationOfRunId === undefined;

const busyTurnKey = (providerThreadId: string, runOrdinal: number) =>
  JSON.stringify([providerThreadId, runOrdinal]);

interface LiveSessionSubscriber {
  readonly queue: Queue.Queue<ProviderSessionEventSignal, Cause.Done>;
  readonly runId: RunId | undefined;
}

type ProviderSessionEventSignal =
  | { readonly type: "event"; readonly event: ProviderAdapterV2Event }
  | {
      readonly type: "failure";
      readonly cause: Cause.Cause<ProviderAdapterV2Error>;
    };

export interface ProviderSessionManagerV2LayerOptions {
  readonly idleTimeoutMs?: number;
  /** Cap on how long idle release may be deferred for pending background work. */
  readonly maxIdlePinMs?: number;
  /** Test replay harnesses can omit T3's MCP server from provider protocol fixtures. */
  readonly configureMcp?: boolean;
}

function releaseStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return reason === "runtime_error" ? "error" : "stopped";
}

function releasedRuntimeRequestStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return reason === "manual_shutdown" || reason === "server_shutdown" ? "cancelled" : "expired";
}

function sessionKey(providerSessionId: ProviderSessionId): string {
  return String(providerSessionId);
}

/**
 * Runtime requests with no provider turn belong to the live session itself.
 * Their node and transcript item are runless too, so they bypass the normal
 * per-run subscriber and are persisted by the session event pump.
 */
function sessionScopedRuntimeRequestThreadId(event: ProviderAdapterV2Event): ThreadId | undefined {
  switch (event.type) {
    case "runtime_request.updated":
      return event.runtimeRequest.providerTurnId === null ? event.threadId : undefined;
    case "node.updated":
      return event.node.runId === null && event.node.runtimeRequestId !== null
        ? event.node.threadId
        : undefined;
    case "turn_item.updated":
      return event.turnItem.runId === null &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
        ? event.turnItem.threadId
        : undefined;
    default:
      return undefined;
  }
}

function providerThreadRuntimeKey(
  providerThread: Parameters<ProviderAdapterV2SessionRuntime["resumeThread"]>[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

function providerThreadLoadKey(input: {
  readonly providerThread: Parameters<
    ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
}): string {
  return JSON.stringify({
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: input.modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
  });
}

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpSessionRegistry.McpSessionRegistry
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const { summary: managedPolicy } = yield* ManagedPolicy;
      const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const installationGate = yield* Effect.serviceOption(
        ProviderInstallationGate.ProviderInstallationGate,
      );
      const executeWhenGated = Option.isSome(installationGate)
        ? installationGate.value.execute
        : ProviderInstallationGate.executeWhenGated;
      const fileSystem = yield* FileSystem.FileSystem;
      const mcpSessionRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      /**
       * Optional so the many focused tests that assemble this layer by hand do
       * not each need a settings stub; the production composition always
       * provides it. When present, an unreadable settings file withholds
       * browser access rather than granting it — an explicit "off" silently
       * becoming "on" would violate the user's stated choice, whereas the
       * reverse costs an agent one toolset and is visible immediately (#7083).
       */
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const computer = yield* Effect.serviceOption(ComputerUse);
      // Observe only the preference. Reading all settings on every turn would also
      // materialize provider secrets, even when computer use is switched off.
      let computerPreference: McpProviderSession.ComputerUseRoute | undefined;
      if (Option.isSome(serverSettings) && serverSettings.value.observeCommits) {
        yield* serverSettings.value
          .observeCommits((settings) => {
            computerPreference = settings.computerUseEnabled
              ? settings.computerUsePreferredProvider
              : undefined;
          })
          .pipe(
            Effect.catch(() => Effect.logWarning("Could not observe the computer use preference.")),
          );
      }
      const computerUseForThread =
        (threadId: ThreadId): McpProviderSession.ComputerUseRouteReader =>
        (options) => {
          if (!computerPreference || Option.isNone(computer)) return undefined;
          // Attach and Stop can both happen between turns or while the provider is offline.
          const probe = computerPreference === "codex" ? options : undefined;
          return computer.value.windowAccess(threadId, probe) ?? computerPreference;
        };
      const suggestions = yield* SubscriptionRef.make(
        new Map<ThreadId, { completedAtMs: number; suggestion: OrchestrationV2PromptSuggestion }>(),
      );
      const promptSuggestionsEnabled = Option.isSome(serverSettings)
        ? serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.promptSuggestionsEnabled),
            Effect.orElseSucceed(() => false),
          )
        : Effect.succeed(false);
      const publishPromptSuggestion = (
        threadId: ThreadId,
        runId: RunId,
        completedAtMs: number,
        text: string,
      ) =>
        promptSuggestionsEnabled.pipe(
          Effect.flatMap((enabled) =>
            enabled
              ? SubscriptionRef.update(suggestions, (current) => {
                  if ((current.get(threadId)?.completedAtMs ?? 0) > completedAtMs) return current;
                  const updated = new Map(current);
                  updated.delete(threadId);
                  updated.set(threadId, { completedAtMs, suggestion: { runId, text } });
                  // A suggestion is only useful for a recently used thread.
                  if (updated.size > 100) {
                    const oldest = updated.keys().next();
                    if (!oldest.done) updated.delete(oldest.value);
                  }
                  return updated;
                })
              : Effect.void,
          ),
        );
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      const eventSink = yield* EventSink.EventSinkV2;
      const commandOutput = yield* Effect.serviceOption(CommandOutputHub);
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const turnAnalytics = yield* ProviderEventIngestor.ProviderTurnAnalytics;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
        function* (threadId: ThreadId) {
          if (Option.isNone(serverSettings)) return { browser: true, device: false };
          return yield* Effect.gen(function* () {
            const settings = yield* serverSettings.value.getSettings;
            const thread = yield* projectionStore.getThread(threadId);
            const entries = Object.values(settings.projectSettingsOverrides);
            const browserOverridden = entries.some(
              (entry) => entry.enableAgentBrowserAccess !== undefined,
            );
            const deviceOverridden = entries.some(
              (entry) => entry.enableAgentDeviceAccess !== undefined,
            );
            if (browserOverridden || deviceOverridden) {
              const project = Option.isSome(projectService)
                ? yield* projectService.value.getById(thread.projectId)
                : Option.none();
              if (Option.isNone(project))
                return {
                  browser: browserOverridden ? false : settings.enableAgentBrowserAccess,
                  device: deviceOverridden ? false : settings.enableAgentDeviceAccess,
                };
            }
            const effective = resolveProjectSettings(settings, thread.projectId).settings;
            return {
              browser: effective.enableAgentBrowserAccess,
              device: effective.enableAgentDeviceAccess,
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "Could not resolve agent access; withholding browser and device tools.",
                { threadId, cause },
              ).pipe(Effect.as({ browser: false, device: false })),
            ),
          );
        },
      );
      const layerScope = yield* Effect.scope;
      // Ctrl+C, or a stop that signals the whole process group, reaches the
      // provider CLIs with the server. They report their own background work
      // stopped before shutdown captures restart continuations, so provider
      // events after the signal are dropped; restart recovery owns that state.
      const shutdownSignal = { received: false };
      const onShutdownSignal = () => {
        shutdownSignal.received = true;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("SIGINT", onShutdownSignal);
          process.on("SIGTERM", onShutdownSignal);
        }),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onShutdownSignal);
            process.off("SIGTERM", onShutdownSignal);
          }),
      );
      const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
      // One retry per released entry, so a later release with the same id
      // cannot drop cleanup for threads only the earlier session served.
      const releaseRecordRetries = yield* FiberSet.make();
      const nextSubscriberId = yield* Ref.make(0);
      const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
      // Orders a thread's attach against a detach unloading it on the same session.
      const threadAttachment = yield* KeyedLock.make<string>();
      const threadAttachmentKey = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) => `${input.providerSessionId}\u0000${input.threadId}`;
      const idleTimeoutMs = Math.max(1, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
      const maxIdlePinMs = Math.max(0, options.maxIdlePinMs ?? DEFAULT_MAX_IDLE_PIN_MS);
      interface PreparedMcpCredential {
        readonly mcpCredentialId: string | undefined;
        /** True when this call minted the credential (vs reusing a live one). */
        readonly issued: boolean;
      }
      /**
       * Reservations protect a credential between prepareMcpSession handing it
       * out and the owning session entry becoming visible in `sessions`.
       * Adapters like ACP and OpenCode consume the credential eagerly during
       * openSession, so a racing release must not revoke it in that window
       * (rotating afterwards cannot repair an already-configured process).
       * The holder MUST drop the reservation once the entry is recorded or the
       * open fails.
       */
      const mcpCredentialReservations = new Map<string, number>();
      const mcpReservationKey = (threadId: ThreadId, mcpCredentialId: string) =>
        `${threadId}\0${mcpCredentialId}`;
      const reserveMcpCredential = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        mcpCredentialReservations.set(key, (mcpCredentialReservations.get(key) ?? 0) + 1);
      };
      const dropMcpCredentialReservation = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        const count = mcpCredentialReservations.get(key) ?? 0;
        if (count <= 1) {
          mcpCredentialReservations.delete(key);
        } else {
          mcpCredentialReservations.set(key, count - 1);
        }
      };
      const isMcpCredentialReserved = (threadId: ThreadId, mcpCredentialId: string) =>
        (mcpCredentialReservations.get(mcpReservationKey(threadId, mcpCredentialId)) ?? 0) > 0;
      const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
      /**
       * Resolves (or mints) the thread's MCP credential and returns it with a
       * reservation held; the caller must drop the reservation exactly once.
       * Serialized per thread so two concurrent prepares cannot interleave
       * their rotate steps and revoke each other's freshly minted credential.
       */
      const prepareMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
        backgroundWaitAvailable: boolean,
      ): Effect.Effect<PreparedMcpCredential> =>
        options.configureMcp === false
          ? Effect.sync((): PreparedMcpCredential => {
              McpProviderSession.clearMcpProviderSession(threadId);
              return { mcpCredentialId: undefined, issued: false };
            })
          : mcpPrepareLock.withLock(
              threadId,
              Effect.gen(function* () {
                // Reuse a still-valid credential for this thread instead of
                // rotating: long-lived provider processes (codex app-server)
                // build their MCP client once per conversation and keep using
                // the credential it started with, so a thread that detaches and
                // re-attaches across a workspace handoff must come back to the
                // same token or the process's tool calls fail auth.
                const { browser: browserToolsAvailable, device: deviceToolsAvailable } =
                  yield* agentAccessSettings(threadId);
                const capabilities = new Set<
                  import("../mcp/McpInvocationContext.ts").McpCapability
                >(["orchestration", "worktree", "pull-requests"]);
                if (browserToolsAvailable) capabilities.add("preview");
                if (deviceToolsAvailable) capabilities.add("device");
                if (backgroundWaitAvailable) capabilities.add("background-wait");
                const existing = McpProviderSession.readMcpProviderSession(threadId);
                if (existing !== undefined) {
                  // Reserve before the async resolve so a release cannot
                  // revoke the credential between validation and reservation.
                  reserveMcpCredential(threadId, existing.providerSessionId);
                  const rawToken = existing.authorizationHeader.replace(/^Bearer\s+/, "");
                  const resolved = yield* mcpSessionRegistry.resolve(rawToken);
                  if (
                    resolved !== undefined &&
                    resolved.thread.threadId === threadId &&
                    resolved.thread.providerInstanceId === providerInstanceId &&
                    // A reused credential must reflect the current access settings
                    // and the provider's tool capabilities.
                    resolved.capabilities.has("preview") === browserToolsAvailable &&
                    resolved.capabilities.has("device") === deviceToolsAvailable &&
                    resolved.capabilities.has("background-wait") === backgroundWaitAvailable
                  ) {
                    return { mcpCredentialId: existing.providerSessionId, issued: false };
                  }
                  dropMcpCredentialReservation(threadId, existing.providerSessionId);
                }
                yield* mcpSessionRegistry.revokeThread(threadId);
                const credential = yield* mcpSessionRegistry.issue({
                  threadId,
                  providerInstanceId,
                  browserToolsAvailable,
                  capabilities,
                });
                McpProviderSession.setMcpProviderSession({
                  ...credential.config,
                  computerUse: computerUseForThread(threadId),
                });
                reserveMcpCredential(threadId, credential.config.providerSessionId);
                return { mcpCredentialId: credential.config.providerSessionId, issued: true };
              }),
            );
      /**
       * With a credential id, revocation is scoped to that credential and the
       * config slot is cleared only while it still holds it; a replacement
       * session's newer credential survives. Without one (attach failed before
       * a credential was recorded), fall back to thread-wide revocation.
       */
      const clearMcpSession = (threadId: ThreadId, mcpCredentialId?: string) =>
        mcpCredentialId === undefined
          ? mcpSessionRegistry
              .revokeThread(threadId)
              .pipe(
                Effect.tap(() =>
                  Effect.sync(() => McpProviderSession.clearMcpProviderSession(threadId)),
                ),
              )
          : mcpSessionRegistry.revokeProviderSession(mcpCredentialId).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (
                    McpProviderSession.readMcpProviderSession(threadId)?.providerSessionId ===
                    mcpCredentialId
                  ) {
                    McpProviderSession.clearMcpProviderSession(threadId);
                  }
                }),
              ),
            );

      const publishToSubscribers = (
        subscribers: Ref.Ref<ReadonlyMap<number, LiveSessionSubscriber>>,
        signal: ProviderSessionEventSignal,
      ) =>
        Ref.get(subscribers).pipe(
          Effect.flatMap((current) =>
            Effect.forEach(current.values(), ({ queue }) => Queue.offer(queue, signal), {
              discard: true,
            }),
          ),
        );

      const failSubscribers = (entry: LiveSessionEntry, detail: string) =>
        Effect.gen(function* () {
          const error = new ProviderAdapterEventStreamError({
            driver: entry.runtime.driver,
            providerSessionId: entry.runtime.providerSessionId,
            cause: detail,
          });
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(
            subscribers.values(),
            ({ queue }) =>
              Queue.offer(queue, {
                type: "failure",
                cause: Cause.fail(error),
              }),
            { discard: true },
          );
        });

      const closeSubscribers = (entry: LiveSessionEntry, runId?: RunId) =>
        Effect.gen(function* () {
          const subscribers = yield* Ref.modify(entry.eventSubscribers, (current) => {
            if (runId === undefined) return [Array.from(current.values()), new Map()] as const;
            const next = new Map(current);
            const closing: LiveSessionSubscriber[] = [];
            for (const [id, subscriber] of current) {
              if (subscriber.runId !== runId) continue;
              closing.push(subscriber);
              next.delete(id);
            }
            return [closing, next] as const;
          });
          yield* Effect.forEach(
            subscribers,
            ({ queue }) => Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue))),
            { discard: true },
          );
        });

      // Preserve already-published terminal events while ending subscriptions.
      // Server shutdown intentionally clears them; a provider-announced Stop
      // must let consumers drain them before the stream completes.
      const endSubscribers = (entry: LiveSessionEntry) =>
        Effect.gen(function* () {
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(subscribers.values(), ({ queue }) => Queue.end(queue), {
            discard: true,
          });
        });

      const cancelIdleFiber = (fiber: LiveSessionEntry["idleFiber"]) =>
        fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);

      const writeProviderSessionEvents = (input: {
        readonly runtime: ProviderAdapterV2SessionRuntime;
        readonly threadIds: Iterable<ThreadId>;
        readonly type: "provider-session.attached" | "provider-session.updated";
        readonly payload: OrchestrationV2ProviderSession;
      }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Effect.forEach(input.threadIds, (threadId) =>
            Effect.gen(function* () {
              return {
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId: input.runtime.providerSessionId,
                }),
                type: input.type,
                threadId,
                driver: input.runtime.driver,
                providerInstanceId: input.runtime.instanceId,
                occurredAt: now,
                payload: input.payload,
              } satisfies OrchestrationV2DomainEvent;
            }),
          );
          if (events.length > 0) {
            yield* eventSink.write({ events });
          }
        });

      const writeReleasedSessionEvents = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
      }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const payload: OrchestrationV2ProviderSession = {
            ...input.entry.runtime.providerSession,
            status: releaseStatusFor(input.reason),
            updatedAt: now,
            lastError:
              input.reason === "runtime_error"
                ? (input.detail ?? "Provider runtime failed.")
                : null,
          };
          yield* writeProviderSessionEvents({
            runtime: input.entry.runtime,
            threadIds: input.entry.attachedThreadIds,
            type: "provider-session.updated",
            payload,
          });
        });

      const writeReleasedRuntimeRequestEvents = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        /** Requests created later belong to a replacement session with the same id. */
        readonly releasedAt: DateTime.Utc;
      }) =>
        Effect.gen(function* () {
          const providerSessionId = input.entry.runtime.providerSessionId;
          const now = yield* DateTime.now;
          const status = releasedRuntimeRequestStatusFor(input.reason);
          const reason =
            input.reason === "runtime_error"
              ? "Provider session failed before this runtime request was resolved."
              : "Provider session was closed before this runtime request was resolved.";

          const events: Array<OrchestrationV2DomainEvent> = [];
          for (const threadId of input.entry.attachedThreadIds) {
            const projection = yield* projectionStore.getThreadRecords(
              threadId,
              ["runtimeRequests", "nodes", "turnItems"],
              { turnItemTypes: ["approval_request", "user_input_request"] },
            );
            const releasedRequests = projection.runtimeRequests.filter(
              (request) =>
                request.status === "pending" &&
                request.responseCapability.type === "live" &&
                request.responseCapability.providerSessionId === providerSessionId &&
                DateTime.isLessThanOrEqualTo(request.createdAt, input.releasedAt),
            );

            for (const request of releasedRequests) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "runtime-request.updated",
                threadId,
                nodeId: request.nodeId,
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...request,
                  status,
                  responseCapability: {
                    type: "not_resumable",
                    reason,
                  },
                  resolvedAt: now,
                },
              });

              const requestNode = projection.nodes.find((node) => node.id === request.nodeId);
              if (requestNode !== undefined) {
                events.push({
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId,
                  }),
                  type: "node.updated",
                  threadId,
                  ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
                  nodeId: requestNode.id,
                  driver: input.entry.runtime.driver,
                  occurredAt: now,
                  payload: {
                    ...requestNode,
                    status: input.reason === "runtime_error" ? "failed" : "cancelled",
                    completedAt: now,
                  },
                });
              }

              const turnItem = projection.turnItems.find(
                (item) =>
                  (item.type === "approval_request" || item.type === "user_input_request") &&
                  item.requestId === request.id,
              );
              if (turnItem !== undefined) {
                events.push({
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId,
                  }),
                  type: "turn-item.updated",
                  threadId,
                  ...(turnItem.runId === null ? {} : { runId: turnItem.runId }),
                  ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
                  driver: input.entry.runtime.driver,
                  occurredAt: now,
                  payload: {
                    ...turnItem,
                    status: input.reason === "runtime_error" ? "failed" : "cancelled",
                    completedAt: now,
                    updatedAt: now,
                  },
                });
              }
            }
          }

          if (events.length > 0) {
            yield* eventSink.write({ events });
          }
        });

      // Records a released session as stopped and resolves the live runtime
      // requests it left. Each write runs even if the other fails. Once a
      // replacement session opens with the same id, it owns the session status,
      // so only the requests are settled.
      const writeReleaseRecords = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly releasedAt: DateTime.Utc;
        readonly replaced: boolean;
      }) =>
        Effect.all(
          [
            input.replaced
              ? Effect.succeed(Exit.void)
              : Effect.exit(writeReleasedSessionEvents(input)),
            Effect.exit(
              writeReleasedRuntimeRequestEvents(input).pipe(
                input.entry.requestEventPermit.withPermits(1),
              ),
            ),
          ],
          { concurrency: 1 },
        ).pipe(Effect.flatMap(Exit.asVoidAll));

      // The session already left the live map, so a later release finds
      // nothing to do. Without a retry the UI would keep a ready session and
      // answerable approvals until a server restart. Each attempt holds the
      // session's open lock, so it sees a replacement that opened meanwhile.
      const retryReleaseRecords = (
        input: Omit<Parameters<typeof writeReleaseRecords>[0], "replaced">,
      ) => {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const attempt = Effect.gen(function* () {
          const exit = yield* Effect.exit(
            sessionOpen.withLock(
              providerSessionId,
              Effect.gen(function* () {
                const replaced = (yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
                yield* writeReleaseRecords({ ...input, replaced });
              }),
            ),
          );
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
          yield* Effect.logWarning("orchestration-v2.provider-session-release-records-failed", {
            providerSessionId,
            cause: exit.cause,
          });
          // A failed SQL commit is a defect, so every failure but interruption
          // is retried.
          return yield* Effect.fail(exit.cause);
        });
        return attempt.pipe(
          Effect.retry({
            schedule: Schedule.exponential("1 second").pipe(
              Schedule.modifyDelay(({ duration }) =>
                Effect.succeed(Duration.min(duration, Duration.seconds(30))),
              ),
            ),
          }),
          Effect.delay("1 second"),
          FiberSet.run(releaseRecordRetries),
        );
      };

      const logReleaseFailure =
        (providerSessionId: ProviderSessionId) =>
        <E, R>(release: Effect.Effect<void, E, R>) =>
          release.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-failed", {
                providerSessionId,
                cause,
              }),
            ),
          );

      // Removes the live entry and reads the request cleanup cutoff while
      // holding the entry's request permit. A request the event pump is
      // persisting for this runtime lands before the cutoff, and once the
      // entry is gone the pump persists no more for it. A replacement's
      // requests come after its own open.
      const removeLiveEntry = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly forceOwner?: {
          readonly threadId: ThreadId;
          readonly runtime: ProviderAdapterV2SessionRuntime;
        };
        readonly onlyIfIdle?: IdleCheck;
      }): Effect.Effect<readonly [Option.Option<LiveSessionEntry>, DateTime.Utc]> =>
        Effect.gen(function* () {
          const key = sessionKey(input.providerSessionId);
          const candidate = (yield* Ref.get(sessions)).get(key);
          if (
            candidate === undefined ||
            (input.forceOwner !== undefined && candidate.runtime !== input.forceOwner.runtime)
          ) {
            return [Option.none<LiveSessionEntry>(), yield* DateTime.now] as const;
          }
          const remove = Effect.zip(
            Ref.modify(sessions, (current) => {
              const existing = current.get(key);
              if (existing !== candidate) {
                return [existing === undefined ? "gone" : "changed", current] as const;
              }
              if (
                input.onlyIfIdle !== undefined &&
                !isCurrentIdleCheck(existing, input.onlyIfIdle)
              ) {
                return ["kept", current] as const;
              }
              if (
                input.forceOwner !== undefined &&
                (existing.attachedThreadIds.size !== 1 ||
                  !existing.attachedThreadIds.has(input.forceOwner.threadId))
              ) {
                return ["kept", current] as const;
              }
              const updated = new Map(current);
              updated.delete(key);
              return ["removed", updated] as const;
            }),
            DateTime.now,
          );
          const [outcome, releasedAt] = yield* Effect.gen(function* () {
            if (
              input.onlyIfIdle &&
              Deferred.isDoneUnsafe(candidate.installation.requestIdleRelease)
            ) {
              // A run can still be preparing its turn, and a session can be
              // waiting on approval before it has a turn. Check under the same
              // permit as the event pump to preserve these live callbacks.
              for (const threadId of candidate.attachedThreadIds) {
                const working = yield* projectionStore.getThreadShell(threadId).pipe(
                  Effect.map(
                    (thread) =>
                      thread?.activityRunStatus != null ||
                      thread?.activeRunId != null ||
                      thread?.pendingRuntimeRequest != null ||
                      (thread?.pendingBackgroundTasks?.length ?? 0) > 0,
                  ),
                  Effect.orElseSucceed(() => true),
                );
                if (working) return ["kept", yield* DateTime.now] as const;
              }
            }
            return yield* remove;
          }).pipe(candidate.requestEventPermit.withPermits(1));
          // Another entry took this id while the permit was held; release it instead.
          if (outcome === "changed") return yield* removeLiveEntry(input);
          return [
            outcome === "removed" ? Option.some(candidate) : Option.none<LiveSessionEntry>(),
            releasedAt,
          ] as const;
        });

      const releaseEntry = (
        input: {
          readonly providerSessionId: ProviderSessionId;
          readonly reason: ProviderSessionReleaseReason;
          readonly detail?: string;
          readonly cancelIdleFiber?: boolean;
          readonly onlyIfIdle?: IdleCheck;
          readonly gracefulSubscribers?: boolean;
          readonly forceStopped?: boolean;
          readonly onScopeClose?: (closed: boolean) => Effect.Effect<void>;
        },
        removed?: readonly [Option.Option<LiveSessionEntry>, DateTime.Utc],
      ) =>
        Effect.acquireUseRelease(
          removed === undefined ? removeLiveEntry(input) : Effect.succeed(removed),
          ([entry, releasedAt]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                Effect.gen(function* () {
                  if (input.cancelIdleFiber !== false) {
                    yield* cancelIdleFiber(entry.idleFiber);
                  }
                  if (input.gracefulSubscribers === true) {
                    yield* endSubscribers(entry);
                  } else if (input.reason === "server_shutdown" || input.forceStopped === true) {
                    yield* closeSubscribers(entry);
                  } else {
                    yield* failSubscribers(
                      entry,
                      input.detail ?? `Provider session released: ${input.reason}.`,
                    );
                  }
                  // Scope close can wedge on a misbehaving adapter finalizer
                  // (e.g. a provider process that never yields its message
                  // stream). Time-box it so release still persists released
                  // events and leaves a diagnosable trail instead of silently
                  // parking the session as "ready" forever.
                  const closeFiber = yield* Scope.close(entry.scope, Exit.void).pipe(
                    Effect.exit,
                    Effect.forkDetach({ startImmediately: true }),
                  );
                  const closeExit = yield* Fiber.join(closeFiber).pipe(
                    Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
                  );
                  if (Option.isNone(closeExit)) {
                    yield* Effect.logWarning(
                      "orchestration-v2.provider-session-scope-close-timeout",
                      {
                        providerSessionId: input.providerSessionId,
                        reason: input.reason,
                        timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
                      },
                    );
                    yield* Fiber.join(closeFiber).pipe(
                      Effect.flatMap((exit) =>
                        Exit.isFailure(exit)
                          ? Effect.logWarning(
                              "orchestration-v2.provider-session-scope-close-failed",
                              {
                                providerSessionId: input.providerSessionId,
                                reason: input.reason,
                                cause: exit.cause,
                              },
                            )
                          : Effect.logInfo(
                              "orchestration-v2.provider-session-scope-close-completed-late",
                              {
                                providerSessionId: input.providerSessionId,
                                reason: input.reason,
                              },
                            ),
                      ),
                      Effect.forkDetach,
                    );
                  }
                  yield* (
                    input.onScopeClose?.(
                      Option.isSome(closeExit) && Exit.isSuccess(closeExit.value),
                    ) ?? Effect.void
                  );
                  const records = {
                    entry,
                    reason: input.reason,
                    ...(input.detail === undefined ? {} : { detail: input.detail }),
                    releasedAt,
                  };
                  const recordRelease =
                    input.forceStopped === true
                      ? sessionOpen.withLock(
                          input.providerSessionId,
                          Effect.gen(function* () {
                            const current = (yield* Ref.get(sessions)).get(
                              sessionKey(input.providerSessionId),
                            );
                            yield* writeReleaseRecords({
                              ...records,
                              replaced: current !== undefined && current.runtime !== entry.runtime,
                            });
                          }),
                        )
                      : writeReleaseRecords({ ...records, replaced: false });
                  const recorded = yield* Effect.exit(recordRelease);
                  if (Exit.isFailure(recorded)) {
                    yield* retryReleaseRecords(records);
                    return yield* recorded;
                  }
                  if (Option.isSome(closeExit) && Exit.isFailure(closeExit.value)) {
                    return yield* Effect.failCause(closeExit.value.cause);
                  }
                }).pipe(
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: {
                      provider: entry.runtime.driver,
                      operation: "release",
                      reason: input.reason,
                    },
                  }),
                ),
            }),
          ([entry]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                // Revoke every credential this session recorded, including for
                // threads that detached without re-attaching: the provider
                // process is gone, so nothing holds them anymore. Skip threads
                // a live replacement session took over, since credential reuse
                // means the replacement may hold this very credential.
                Ref.get(sessions).pipe(
                  Effect.flatMap((current) =>
                    Effect.forEach(
                      entry.mcpCredentialIdByThread,
                      ([threadId, mcpCredentialId]) => {
                        // Id-sensitive: a stale record for the same thread but
                        // a DIFFERENT credential (left behind by an old session
                        // the thread rotated away from) must not veto revoking
                        // this session's own credential, or it leaks forever.
                        // A reservation means an in-flight open is configuring
                        // a provider process with this credential right now;
                        // revoking it here would strand that process (eager
                        // adapters cannot pick up a rotated token).
                        const heldElsewhere =
                          isMcpCredentialReserved(threadId, mcpCredentialId) ||
                          Array.from(current.values()).some(
                            (other) =>
                              other !== entry &&
                              (other.attachedThreadIds.has(threadId) ||
                                other.mcpCredentialIdByThread.get(threadId) === mcpCredentialId),
                          );
                        return heldElsewhere
                          ? Effect.void
                          : clearMcpSession(threadId, mcpCredentialId);
                      },
                      { discard: true },
                    ),
                  ),
                ),
            }),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionReleaseError({
                providerSessionId: input.providerSessionId,
                reason: input.reason,
                cause,
              }),
            ),
          ),
        );

      const releaseIfStillIdle = Effect.fnUntraced(function* (
        providerSessionId: ProviderSessionId,
        check: IdleCheck,
      ): Effect.fn.Return<void | "retry"> {
        const key = sessionKey(providerSessionId);
        const entry = (yield* Ref.get(sessions)).get(key);
        if (entry === undefined || !isCurrentIdleCheck(entry, check)) return;
        const updating = Deferred.isDoneUnsafe(entry.installation.requestIdleRelease);
        const hasPendingWork =
          entry.runtime.hasPendingBackgroundWork === undefined
            ? false
            : yield* entry.runtime.hasPendingBackgroundWork.pipe(
                Effect.catchCause(() => Effect.succeed(updating)),
              );
        if (hasPendingWork) {
          const now = yield* Clock.currentTimeMillis;
          const pinnedSinceMs = entry.pinnedSinceMs ?? now;
          // An update may skip the timer but must never shorten a background task's lifetime.
          if (updating || now - pinnedSinceMs < maxIdlePinMs) {
            const pinned = yield* Ref.modify(sessions, (latest) => {
              const current = latest.get(key);
              if (current === undefined || !isCurrentIdleCheck(current, check)) {
                return [false, latest] as const;
              }
              return [true, new Map(latest).set(key, { ...current, pinnedSinceMs })] as const;
            });
            if (!pinned) return;
            yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
              providerSessionId,
              pinnedForMs: now - pinnedSinceMs,
            });
            return "retry";
          }
          yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
            providerSessionId,
            pinnedForMs: now - pinnedSinceMs,
          });
        }
        // An adapter probe may yield. Check the exact idle fiber and request again
        // inside the atomic removal so a busy or replaced runtime is never retired.
        yield* releaseEntry({
          providerSessionId,
          reason: "idle_timeout",
          cancelIdleFiber: false,
          onlyIfIdle: check,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
              providerSessionId,
              cause,
            }),
          ),
        );
      });

      const withActivityError = <A, E, R>(
        providerSessionId: ProviderSessionId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ProviderSessionActivityError, R> =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionActivityError({
                providerSessionId,
                cause,
              }),
            ),
          ),
        );

      const scheduleIdleReleaseInternal = Effect.fnUntraced(function* (
        providerSessionId: ProviderSessionId,
      ) {
        const key = sessionKey(providerSessionId);
        const entry = (yield* Ref.get(sessions)).get(key);
        if (entry === undefined || entry.busyTurns.size > 0) return;

        // An update can wake the check immediately, so publish its identity first.
        yield* Effect.gen(function* () {
          const fiber = yield* Effect.fiber;
          const lastActivityAtMs = yield* Clock.currentTimeMillis;
          const previous = yield* Ref.modify(sessions, (latest) => {
            const current = latest.get(key);
            if (current?.runtime !== entry.runtime || current.busyTurns.size > 0) {
              return [undefined, latest] as const;
            }
            return [
              current.idleFiber,
              new Map(latest).set(key, {
                ...current,
                idleFiber: fiber,
                lastActivityAtMs,
              }),
            ] as const;
          });
          if (previous === undefined) return;
          yield* cancelIdleFiber(previous);
          // Consume each request only once. While pinned, listen for withdrawal
          // as well as the next timer so a retry can wake this same session.
          let consumed: Deferred.Deferred<void> | undefined;
          while (true) {
            const { requestIdleRelease, idleReleaseWithdrawn } = entry.installation;
            const wake = yield* Effect.raceFirst(
              Effect.sleep(
                Duration.millis(
                  consumed === requestIdleRelease ? Math.min(1_000, idleTimeoutMs) : idleTimeoutMs,
                ),
              ).pipe(Effect.as("timer" as const)),
              consumed === requestIdleRelease
                ? Deferred.await(idleReleaseWithdrawn).pipe(Effect.as("withdrawn" as const))
                : Deferred.await(requestIdleRelease).pipe(Effect.as("update" as const)),
            );
            if (wake === "withdrawn") continue;
            if (wake === "update") consumed = requestIdleRelease;
            const outcome = yield* releaseIfStillIdle(providerSessionId, {
              fiber,
              request: consumed === requestIdleRelease ? requestIdleRelease : undefined,
            });
            // A probe can outlive a cancelled update, or an update can finish
            // before release records commit. Only the same live timer may rearm.
            if ((yield* Ref.get(sessions)).get(key)?.idleFiber !== fiber) return;
            if (outcome !== "retry" && consumed !== requestIdleRelease) return;
          }
        }).pipe(Effect.forkIn(layerScope, { startImmediately: true }));
      });

      const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
        withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

      const touchActivity = (providerSessionId: ProviderSessionId) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const lastActivityAtMs = yield* Clock.currentTimeMillis;
            yield* Ref.update(sessions, (current) => {
              const entry = current.get(sessionKey(providerSessionId));
              if (entry === undefined) {
                return current;
              }
              const updated = new Map(current);
              updated.set(sessionKey(providerSessionId), {
                ...entry,
                lastActivityAtMs,
              });
              return updated;
            });
            yield* scheduleIdleReleaseInternal(providerSessionId);
          }),
        );

      const attachThread = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        withActivityError(
          input.providerSessionId,
          Ref.modify(sessions, (current) => {
            const entry = current.get(sessionKey(input.providerSessionId));
            if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
              return [false, current] as const;
            }
            const updated = new Map(current);
            updated.set(sessionKey(input.providerSessionId), {
              ...entry,
              attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
            });
            return [true, updated] as const;
          }),
        );

      const removeThreadAttachment = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
            return current;
          }
          const attachedThreadIds = new Set(entry.attachedThreadIds);
          attachedThreadIds.delete(input.threadId);
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.delete(input.threadId);
          const updated = new Map(current);
          updated.set(key, {
            ...entry,
            attachedThreadIds,
            loadedProviderThreadKeyByThread,
          });
          return updated;
        });

      const isProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.get(sessions).pipe(
          Effect.map(
            (current) =>
              current
                .get(sessionKey(input.providerSessionId))
                ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
          ),
        );

      const markProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) {
            return current;
          }
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
          const updated = new Map(current);
          updated.set(key, { ...entry, loadedProviderThreadKeyByThread });
          return updated;
        });

      const ensureThreadAttached = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.suspend(() => {
          let preparedForCleanup: PreparedMcpCredential | undefined;
          let reservationDropped = false;
          const dropReservation = () => {
            if (!reservationDropped && preparedForCleanup?.mcpCredentialId !== undefined) {
              reservationDropped = true;
              dropMcpCredentialReservation(input.threadId, preparedForCleanup.mcpCredentialId);
            }
          };
          return Effect.gen(function* () {
            const attached = yield* threadAttachment.withLock(
              threadAttachmentKey(input),
              attachThread(input),
            );
            if (attached) {
              const current = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (current === undefined) return;
              const prepared = yield* prepareMcpSession(
                input.threadId,
                input.providerInstanceId,
                current.runtime.awaitBackgroundTasks !== undefined,
              );
              preparedForCleanup = prepared;
              if (prepared.mcpCredentialId !== undefined) {
                const mcpCredentialId = prepared.mcpCredentialId;
                yield* Ref.update(sessions, (current) => {
                  const key = sessionKey(input.providerSessionId);
                  const entry = current.get(key);
                  if (entry === undefined) return current;
                  const mcpCredentialIdByThread = new Map(entry.mcpCredentialIdByThread);
                  mcpCredentialIdByThread.set(input.threadId, mcpCredentialId);
                  const updated = new Map(current);
                  updated.set(key, { ...entry, mcpCredentialIdByThread });
                  return updated;
                });
              }
              const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (entry !== undefined) {
                yield* withActivityError(
                  input.providerSessionId,
                  writeProviderSessionEvents({
                    runtime: entry.runtime,
                    threadIds: [input.threadId],
                    type: "provider-session.attached",
                    payload: entry.runtime.providerSession,
                  }),
                );
              }
            }
          }).pipe(
            Effect.tapError(() =>
              removeThreadAttachment(input).pipe(
                // Revoke only a credential this attach freshly minted: a REUSED
                // credential is by definition held by another live provider
                // process, and revoking it thread-wide would break that
                // process's MCP client mid-conversation.
                Effect.andThen(
                  Effect.suspend(() => {
                    dropReservation();
                    return preparedForCleanup?.issued === true
                      ? clearMcpSession(input.threadId, preparedForCleanup.mcpCredentialId)
                      : Effect.void;
                  }),
                ),
              ),
            ),
            // The entry's own record (written above while the thread is
            // attached) guards the credential from here on; the reservation
            // is only needed until then. Ensuring covers defects/interrupts.
            Effect.ensuring(Effect.sync(dropReservation)),
          );
        });

      // A shared session can run multiple turns. Duplicate terminals and late
      // failures from a retired runtime may only clear their own turn.
      const markBusy = (runtime: ProviderAdapterV2SessionRuntime, turn: string) =>
        withActivityError(
          runtime.providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(runtime.providerSessionId);
            const now = yield* Clock.currentTimeMillis;
            const idleFiber = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry?.runtime !== runtime) return [null, current] as const;
              const updated = new Map(current);
              // Two attached app threads may be at the same ordinal on a shared native thread.
              const previous = entry.busyTurns.get(turn);
              updated.set(key, {
                ...entry,
                busyTurns: new Map(entry.busyTurns).set(turn, {
                  pending: (previous?.pending ?? 0) + 1,
                  settled: previous?.settled ?? new Set<ProviderTurnId>(),
                }),
                idleFiber: null,
                lastActivityAtMs: now,
                pinnedSinceMs: null,
              });
              return [entry.idleFiber, updated] as const;
            });
            yield* cancelIdleFiber(idleFiber);
          }),
        );

      const markIdle = (
        runtime: ProviderAdapterV2SessionRuntime,
        turn: string,
        terminal?: ProviderTurnId,
      ) =>
        withActivityError(
          runtime.providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(runtime.providerSessionId);
            const now = yield* Clock.currentTimeMillis;
            const matched = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry?.runtime !== runtime) return [false, current] as const;
              const active = entry.busyTurns.get(turn);
              if (terminal !== undefined && active?.settled.has(terminal))
                return [false, current] as const;
              const busyTurns = new Map(entry.busyTurns);
              if (active !== undefined && active.pending > 1) {
                busyTurns.set(turn, {
                  pending: active.pending - 1,
                  settled:
                    terminal === undefined ? active.settled : new Set(active.settled).add(terminal),
                });
              } else {
                busyTurns.delete(turn);
              }
              const updated = new Map(current);
              updated.set(key, { ...entry, busyTurns, lastActivityAtMs: now });
              return [true, updated] as const;
            });
            if (matched) yield* scheduleIdleReleaseInternal(runtime.providerSessionId);
          }),
        );

      const observeActivity = (
        providerSessionId: ProviderSessionId,
        activity: Effect.Effect<void, ProviderSessionActivityError>,
      ): Effect.Effect<void, never> =>
        activity.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
              providerSessionId,
              cause,
            }),
          ),
        );

      const makeEventSubscription = (
        subscribers: Ref.Ref<ReadonlyMap<number, LiveSessionSubscriber>>,
        runId?: RunId,
      ): Effect.Effect<ProviderAdapterV2EventSubscription> =>
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProviderSessionEventSignal, Cause.Done>();
          const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
          yield* Ref.update(subscribers, (current) => {
            const updated = new Map(current);
            updated.set(subscriberId, { queue, runId });
            return updated;
          });
          const close = Ref.modify(subscribers, (current) => {
            if (!current.has(subscriberId)) {
              return [false, current] as const;
            }
            const updated = new Map(current);
            updated.delete(subscriberId);
            return [true, updated] as const;
          }).pipe(
            Effect.flatMap((removed) =>
              removed
                ? Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid)
                : Effect.void,
            ),
          );
          const events = Stream.fromQueue(queue).pipe(
            Stream.mapEffect((signal) =>
              signal.type === "event"
                ? Effect.succeed(signal.event)
                : Effect.failCause(signal.cause),
            ),
            Stream.ensuring(close),
          );
          return { events, close } satisfies ProviderAdapterV2EventSubscription;
        });

      const authorizeThread = Effect.fnUntraced(function* (threadId: ThreadId | null | undefined) {
        if (maxRuntimeMode === undefined) return undefined;
        if (threadId == null) return "Managed access requires an app thread.";
        const thread = yield* projectionStore.getThread(threadId);
        return runtimeModeLimitReason(managedPolicy, thread.runtimeMode);
      });

      const decorateRuntime = (
        runtime: ProviderAdapterV2SessionRuntime,
        openedPolicy: ProviderAdapterV2RuntimePolicy,
        eventSubscribers: Ref.Ref<ReadonlyMap<number, LiveSessionSubscriber>>,
      ): ProviderAdapterV2SessionRuntime => {
        const providerSessionId = runtime.providerSessionId;
        const subscribeEvents = makeEventSubscription(eventSubscribers);
        const authorize = (threadId: ThreadId | null | undefined, runtimePolicy = openedPolicy) => {
          if (
            maxRuntimeMode === undefined &&
            managedPolicy?.limits?.providers?.allowedDrivers === undefined
          )
            return Effect.void;
          const denied = (detail: string, cause?: unknown) =>
            new ProviderAdapterProtocolError({ driver: runtime.driver, detail, cause });
          return Effect.gen(function* () {
            const reason =
              providerRuntimeModeLimitReason(managedPolicy, runtime.driver, openedPolicy) ??
              providerRuntimeModeLimitReason(managedPolicy, runtime.driver, runtimePolicy) ??
              (yield* authorizeThread(threadId).pipe(
                Effect.mapError((cause) =>
                  denied("Cannot verify the thread's managed access", cause),
                ),
              ));
            if (reason !== undefined) return yield* denied(reason);
          });
        };
        const withManagedPolicy = <
          T extends { readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy },
        >(
          input: T,
        ): T =>
          maxRuntimeMode === undefined
            ? input
            : {
                ...input,
                runtimePolicy: { ...(input.runtimePolicy ?? openedPolicy), maxRuntimeMode },
              };
        // Every provider's turn operations pass through here, so this is where they are
        // counted. Only turn starts are timed: until the provider accepts the turn.
        const turnMetrics =
          (operation: string, model?: string) =>
          <E, R>(effect: Effect.Effect<void, E, R>): Effect.Effect<void, E, R> =>
            withMetrics(effect, {
              counter: providerTurnsTotal,
              ...(operation === "send" ? { timer: providerTurnDuration } : {}),
              attributes: {
                provider: runtime.driver,
                operation,
                modelFamily: normalizeModelMetricLabel(model),
              },
            });
        const startIfCurrent = (
          input: Parameters<ProviderAdapterV2SessionRuntime["startTurn"]>[0],
          start: Effect.Effect<void, ProviderAdapterV2Error>,
        ) =>
          Effect.gen(function* () {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry?.runtime !== runtime || !entry.attachedThreadIds.has(input.threadId)) {
              return yield* new ProviderAdapterTurnStartError({
                driver: runtime.driver,
                threadId: input.threadId,
                providerThreadId: input.providerThread.id,
                runId: input.runId,
                cause: "The provider runtime was released before this turn started.",
              });
            }
            yield* authorize(input.threadId, input.runtimePolicy);
            return yield* start;
          });
        const busyTurn = (
          input: Parameters<ProviderAdapterV2SessionRuntime["startTurn"]>[0],
          start: Effect.Effect<void, ProviderAdapterV2Error>,
        ) => {
          const key = busyTurnKey(input.providerThread.id, input.runOrdinal);
          return observeActivity(
            providerSessionId,
            ensureThreadAttached({
              providerSessionId,
              threadId: input.threadId,
              providerInstanceId: runtime.instanceId,
            }),
          ).pipe(
            Effect.andThen(
              Effect.acquireUseRelease(
                observeActivity(providerSessionId, markBusy(runtime, key)),
                () => startIfCurrent(input, start),
                (_, exit) =>
                  Exit.isFailure(exit)
                    ? observeActivity(providerSessionId, markIdle(runtime, key))
                    : Effect.void,
              ),
            ),
          );
        };
        return {
          ...runtime,
          subscribeEvents,
          subscribeEventsForRun: (runId) => makeEventSubscription(eventSubscribers, runId),
          events: Stream.unwrap(
            subscribeEvents.pipe(Effect.map((subscription) => subscription.events)),
          ),
          ensureThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(authorize(input.threadId, input.runtimePolicy)),
              Effect.andThen(runtime.ensureThread(withManagedPolicy(input))),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                  }),
                }),
              ),
            ),
          resumeThread: (input) => {
            const threadId = input.threadId ?? input.providerThread.appThreadId;
            if (threadId === null || threadId === undefined) {
              return authorize(threadId, input.runtimePolicy).pipe(
                Effect.andThen(runtime.resumeThread(withManagedPolicy(input))),
              );
            }
            const providerThreadKey = providerThreadLoadKey({
              providerThread: input.providerThread,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(input.runtimePolicy === undefined ? {} : { runtimePolicy: input.runtimePolicy }),
            });
            return observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(
                isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
              ),
              Effect.flatMap((loaded) =>
                authorize(threadId, input.runtimePolicy).pipe(
                  Effect.andThen(
                    loaded
                      ? Effect.succeed(input.providerThread)
                      : runtime.resumeThread(withManagedPolicy(input)),
                  ),
                ),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            );
          },
          forkThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.targetThreadId,
                providerInstanceId: runtime.instanceId,
              }),
            ).pipe(
              Effect.andThen(authorize(input.targetThreadId, input.runtimePolicy)),
              Effect.andThen(runtime.forkThread(withManagedPolicy(input))),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  threadId: input.targetThreadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            ),
          ...(runtime.injectHistory === undefined
            ? {}
            : {
                injectHistory: (
                  input: Parameters<
                    NonNullable<ProviderAdapterV2SessionRuntime["injectHistory"]>
                  >[0],
                ) =>
                  authorize(input.providerThread.appThreadId).pipe(
                    Effect.andThen(runtime.injectHistory!(input)),
                  ),
              }),
          startTurn: (input) =>
            busyTurn(
              input,
              runtime.startTurn(withManagedPolicy(input)).pipe(
                turnMetrics("send", input.modelSelection.model),
                Effect.tap(() => (isUserPrompt(input) ? turnAnalytics.sent : Effect.void)),
              ),
            ),
          ...(runtime.compactThread === undefined
            ? {}
            : {
                compactThread: (
                  input: Parameters<ProviderAdapterV2SessionRuntime["startTurn"]>[0],
                ) => busyTurn(input, runtime.compactThread!(withManagedPolicy(input))),
              }),
          steerTurn: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(authorize(input.threadId)),
              Effect.andThen(runtime.steerTurn(input).pipe(turnMetrics("steer"))),
            ),
          interruptTurn: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(runtime.interruptTurn(input).pipe(turnMetrics("interrupt"))),
            ),
          respondToRuntimeRequest: (input) =>
            observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
              Effect.andThen(
                input.decision === "decline" || input.decision === "cancel"
                  ? Effect.void
                  : authorize(input.threadId),
              ),
              Effect.andThen(
                runtime
                  .respondToRuntimeRequest(input)
                  .pipe(turnMetrics("runtime-request-response")),
              ),
            ),
        };
      };

      const persistProviderSessionUpdate = (
        entry: LiveSessionEntry,
        event: Extract<ProviderAdapterV2Event, { readonly type: "provider_session.updated" }>,
      ) =>
        Effect.gen(function* () {
          const current = (yield* Ref.get(sessions)).get(
            sessionKey(entry.runtime.providerSessionId),
          );
          if (current?.runtime !== entry.runtime) {
            return;
          }
          yield* writeProviderSessionEvents({
            runtime: entry.runtime,
            threadIds: current.attachedThreadIds,
            type: "provider-session.updated",
            payload: event.providerSession,
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
              providerSessionId: entry.runtime.providerSessionId,
              cause,
            }),
          ),
        );

      const startEventPump = (entry: LiveSessionEntry) => {
        let stoppedByProvider = false;
        return entry.runtime.events.pipe(
          // Some adapters leave their stream open after shutdown.
          Stream.interruptWhen(Deferred.await(entry.installation.closed)),
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              const live = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (shutdownSignal.received || live?.runtime !== entry.runtime) return;
              if (
                event.type === "provider_session.updated" &&
                event.providerSession.status === "stopped"
              ) {
                stoppedByProvider = true;
              }
              yield* (
                event.type === "provider_session.updated"
                  ? persistProviderSessionUpdate(entry, event)
                  : Effect.void
              ).pipe(
                Effect.andThen(
                  Effect.gen(function* () {
                    // Some providers can block before a run subscriber exists
                    // (project trust, login, or session-switch hooks). Persist
                    // their runless request artifacts directly so the normal T3
                    // request UI can answer them and unblock session setup.
                    const threadId = sessionScopedRuntimeRequestThreadId(event);
                    if (threadId !== undefined) {
                      yield* Effect.gen(function* () {
                        const current = (yield* Ref.get(sessions)).get(
                          sessionKey(entry.runtime.providerSessionId),
                        );
                        if (current?.runtime !== entry.runtime) return;
                        yield* providerEventIngestor
                          .ingestNormalized({
                            providerSessionId: entry.runtime.providerSessionId,
                            providerInstanceId: entry.runtime.instanceId,
                            threadId,
                            event,
                          })
                          .pipe(
                            Effect.mapError(
                              (cause) =>
                                new ProviderAdapterEventStreamError({
                                  driver: entry.runtime.driver,
                                  providerSessionId: entry.runtime.providerSessionId,
                                  cause,
                                }),
                            ),
                          );
                      }).pipe(entry.requestEventPermit.withPermits(1));
                      return;
                    }
                    yield* publishToSubscribers(entry.eventSubscribers, { type: "event", event });
                  }),
                ),
                // A pending update can release immediately once the last turn
                // becomes idle. Deliver its terminal event first.
                Effect.andThen(
                  observeActivity(
                    entry.runtime.providerSessionId,
                    event.type === "turn.terminal"
                      ? markIdle(
                          entry.runtime,
                          busyTurnKey(event.providerThreadId, event.runOrdinal),
                          event.providerTurnId,
                        )
                      : touchActivity(entry.runtime.providerSessionId),
                  ),
                ),
              );
            }),
          ),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              // A provider that exits on the shutdown signal is released by shutdown.
              if (shutdownSignal.received) return;
              const current = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (current?.runtime !== entry.runtime) {
                return;
              }
              if (stoppedByProvider && Exit.isSuccess(exit)) {
                yield* releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  gracefulSubscribers: true,
                }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
                return;
              }
              const cause = Exit.isFailure(exit)
                ? exit.cause
                : Cause.fail(
                    new ProviderAdapterEventStreamError({
                      driver: entry.runtime.driver,
                      providerSessionId: entry.runtime.providerSessionId,
                      cause: "Provider event stream ended unexpectedly.",
                    }),
                  );
              yield* publishToSubscribers(entry.eventSubscribers, {
                type: "failure",
                cause,
              });
              yield* Ref.set(entry.eventSubscribers, new Map());
              yield* releaseEntry({
                providerSessionId: entry.runtime.providerSessionId,
                reason: "runtime_error",
                detail: Cause.pretty(cause),
              }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            }),
          ),
          Effect.forkIn(layerScope),
        );
      };

      const shutdown = Effect.gen(function* () {
        const activeSessions = [...(yield* Ref.get(sessions)).values()];
        yield* Effect.forEach(
          activeSessions,
          (entry) =>
            releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              reason: "server_shutdown",
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          { discard: true },
        );
      });
      yield* Effect.addFinalizer(() => shutdown);

      return ProviderSessionManagerV2.of({
        subscribePromptSuggestion: (threadId) =>
          projectionStore.getThread(threadId).pipe(
            Effect.map((thread) =>
              thread.deletedAt !== null
                ? Stream.succeed({ suggestion: null })
                : SubscriptionRef.changes(suggestions).pipe(
                    Stream.map((current) => current.get(threadId)?.suggestion ?? null),
                    Stream.changes,
                    Stream.map((suggestion) => ({ suggestion })),
                  ),
            ),
          ),
        shutdown,
        open: (input) =>
          sessionOpen.withLock(
            input.providerSessionId,
            Effect.gen(function* () {
              const denied = (cause: unknown) =>
                new ProviderSessionOpenError({
                  instanceId: input.modelSelection.instanceId,
                  providerSessionId: input.providerSessionId,
                  cause,
                });
              const reason = yield* authorizeThread(input.threadId).pipe(Effect.mapError(denied));
              if (reason !== undefined) return yield* denied(reason);
              const cwd = input.runtimePolicy.cwd;
              if (cwd !== null) {
                const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
                  Effect.map((stat) => stat.type === "Directory"),
                  Effect.catch((error) => Effect.succeed(error.reason._tag !== "NotFound")),
                );
                if (!workspaceIsDirectory) {
                  return yield* new ProviderWorkspaceMissingError({
                    threadId: input.threadId,
                    cwd,
                  });
                }
              }
              const key = sessionKey(input.providerSessionId);
              const existing = (yield* Ref.get(sessions)).get(key);
              if (existing !== undefined) {
                const blocked = providerRuntimeModeLimitReason(
                  managedPolicy,
                  existing.runtime.driver,
                  input.runtimePolicy,
                );
                if (blocked !== undefined) return yield* denied(blocked);
                if (
                  !existing.attachedThreadIds.has(input.threadId) &&
                  !existing.supportsMultipleProviderThreads
                ) {
                  return yield* new ProviderSessionOpenError({
                    instanceId: input.modelSelection.instanceId,
                    providerSessionId: input.providerSessionId,
                    cause: `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
                  });
                }
                yield* ensureThreadAttached({
                  providerSessionId: input.providerSessionId,
                  threadId: input.threadId,
                  providerInstanceId: existing.runtime.instanceId,
                });
                yield* touchActivity(input.providerSessionId);
                return existing.exposedRuntime;
              }

              const adapter = yield* registry.get(input.modelSelection.instanceId).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderSessionOpenError({
                      instanceId: input.modelSelection.instanceId,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
              );
              const blocked = providerRuntimeModeLimitReason(
                managedPolicy,
                adapter.driver,
                input.runtimePolicy,
              );
              if (blocked !== undefined) return yield* denied(blocked);
              const runtimePolicy =
                maxRuntimeMode === undefined
                  ? input.runtimePolicy
                  : { ...input.runtimePolicy, maxRuntimeMode };
              const preOpenBackgroundWait =
                adapter.driver === "claudeAgent" ||
                adapter.driver === "antigravity" ||
                (adapter.driver === "opencode" &&
                  McpProviderSession.readMcpProviderSession(input.threadId)?.capabilities?.has(
                    "background-wait",
                  ) === true);
              let prepared = yield* prepareMcpSession(
                input.threadId,
                input.modelSelection.instanceId,
                preOpenBackgroundWait,
              );
              // The reservation from prepare protects the credential (which
              // eager adapters bake into the provider process during
              // openSession) from racing releases until this session's entry
              // is recorded below. Dropped exactly once on every path.
              let reservationDropped = prepared.mcpCredentialId === undefined;
              const dropReservation = Effect.sync(() => {
                const { mcpCredentialId } = prepared;
                if (!reservationDropped && mcpCredentialId !== undefined) {
                  reservationDropped = true;
                  dropMcpCredentialReservation(input.threadId, mcpCredentialId);
                }
              });
              const sessionScope = yield* Scope.make();
              const installation = yield* ProviderInstallationGate.makeRunningSession(sessionScope);
              const runtime = yield* executeWhenGated(
                input.modelSelection.instanceId,
                adapter.openSession({
                  threadId: input.threadId,
                  providerSessionId: input.providerSessionId,
                  modelSelection: input.modelSelection,
                  runtimePolicy,
                  promptSuggestionsEnabled,
                  publishPromptSuggestion,
                  ...(Option.isNone(commandOutput)
                    ? {}
                    : {
                        publishCommandOutput: (threadId, itemId, chunk) =>
                          commandOutput.value.append({ threadId, itemId }, chunk),
                      }),
                  ...(input.resumeFromSession === undefined
                    ? {}
                    : { resumeFromSession: input.resumeFromSession }),
                  ...(input.initialNativeThreadId === undefined
                    ? {}
                    : { initialNativeThreadId: input.initialNativeThreadId }),
                  ...(input.initialProviderItemIdentityVersion === undefined
                    ? {}
                    : {
                        initialProviderItemIdentityVersion:
                          input.initialProviderItemIdentityVersion,
                      }),
                }),
                installation,
              ).pipe(
                Effect.provideService(Scope.Scope, sessionScope),
                // Waiting at the gate is cancellable too. Drop the reservation
                // and revoke only credentials minted for this failed open.
                Effect.onError((cause) =>
                  dropReservation.pipe(
                    Effect.andThen(
                      prepared.issued
                        ? clearMcpSession(input.threadId, prepared.mcpCredentialId)
                        : Effect.void,
                    ),
                    Effect.ensuring(
                      Cause.hasInterruptsOnly(cause)
                        ? Scope.close(sessionScope, Exit.void).pipe(Effect.forkIn(layerScope))
                        : Scope.close(sessionScope, Exit.void),
                    ),
                  ),
                ),
                Effect.mapError(
                  (cause) =>
                    new ProviderSessionOpenError({
                      instanceId: input.modelSelection.instanceId,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
                withMetrics({
                  counter: providerSessionsTotal,
                  attributes: { provider: adapter.driver, operation: "open" },
                }),
              );
              // OpenCode selects the runtime version during open and installs its
              // MCP client during turn preparation, so its capability can be exact.
              const runtimeBackgroundWait = runtime.awaitBackgroundTasks !== undefined;
              if (
                adapter.driver === "opencode" &&
                preOpenBackgroundWait !== runtimeBackgroundWait
              ) {
                const replacement = yield* prepareMcpSession(
                  input.threadId,
                  input.modelSelection.instanceId,
                  runtimeBackgroundWait,
                ).pipe(
                  Effect.onInterrupt(() =>
                    dropReservation.pipe(
                      Effect.andThen(Scope.close(sessionScope, Exit.void).pipe(Effect.ignore)),
                    ),
                  ),
                );
                yield* dropReservation;
                prepared = replacement;
                reservationDropped = prepared.mcpCredentialId === undefined;
              }
              const { mcpCredentialId } = prepared;
              const eventSubscribers = yield* Ref.make<ReadonlyMap<number, LiveSessionSubscriber>>(
                new Map(),
              );
              const exposedRuntime = decorateRuntime(runtime, runtimePolicy, eventSubscribers);
              const now = yield* Clock.currentTimeMillis;
              const entry: LiveSessionEntry = {
                attachedThreadIds: new Set([input.threadId]),
                loadedProviderThreadKeyByThread: new Map(),
                mcpCredentialIdByThread:
                  mcpCredentialId === undefined
                    ? new Map()
                    : new Map([[input.threadId, mcpCredentialId]]),
                supportsMultipleProviderThreads:
                  runtime.providerSession.capabilities.sessions
                    .supportsMultipleProviderThreadsPerSession,
                runtime,
                exposedRuntime,
                eventSubscribers,
                requestEventPermit: yield* Semaphore.make(1),
                scope: sessionScope,
                installation,
                busyTurns: new Map(),
                lastActivityAtMs: now,
                idleFiber: null,
                pinnedSinceMs: null,
              };
              yield* Ref.update(sessions, (current) => {
                const updated = new Map(current);
                updated.set(key, entry);
                return updated;
              });
              // The entry now guards the credential via its recorded id, so
              // the pre-open reservation can be dropped.
              yield* dropReservation;
              yield* withActivityError(
                input.providerSessionId,
                writeProviderSessionEvents({
                  runtime,
                  threadIds: [input.threadId],
                  type: "provider-session.attached",
                  payload: runtime.providerSession,
                }),
              ).pipe(
                Effect.onError(() =>
                  releaseEntry({
                    providerSessionId: input.providerSessionId,
                    reason: "runtime_error",
                    detail: "Failed to persist the provider-session attachment.",
                  }).pipe(logReleaseFailure(input.providerSessionId)),
                ),
              );
              yield* startEventPump(entry);
              yield* scheduleIdleRelease(input.providerSessionId);
              return exposedRuntime;
            }),
          ),
        figmaMcpConnection: (caller) =>
          Effect.gen(function* () {
            const context = yield* projectionStore
              .getRunningTurnContext(caller.threadId)
              .pipe(Effect.option);
            if (Option.isNone(context)) return undefined;
            const { run, providerThread, providerTurn } = context.value;
            const providerSessionId = providerThread?.providerSessionId;
            if (
              !run ||
              !providerTurn ||
              !providerSessionId ||
              providerThread.appThreadId !== caller.threadId ||
              providerThread.providerInstanceId !== caller.providerInstanceId ||
              providerThread.nativeThreadRef?.driver !== "codex"
            )
              return undefined;
            const callerIsCurrent = Effect.gen(function* () {
              const config = McpProviderSession.readMcpProviderSession(caller.threadId);
              if (
                config?.providerSessionId !== caller.providerSessionId ||
                config.providerInstanceId !== caller.providerInstanceId
              )
                return false;
              const credential = yield* mcpSessionRegistry.resolve(
                config.authorizationHeader.replace(/^Bearer\s+/u, ""),
              );
              return (
                credential?.thread.providerSessionId === caller.providerSessionId &&
                credential.capabilities.has("preview")
              );
            });
            if (!(yield* callerIsCurrent)) return undefined;
            const currentEntry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (
              !currentEntry?.runtime.figmaMcp ||
              !currentEntry.attachedThreadIds.has(caller.threadId) ||
              currentEntry.mcpCredentialIdByThread.get(caller.threadId) !== caller.providerSessionId
            )
              return undefined;
            const connection = yield* currentEntry.runtime.figmaMcp(providerThread);
            if (!connection) return undefined;
            const requireCurrent = Effect.gen(function* () {
              const live = yield* projectionStore
                .getRunningTurnContext(caller.threadId)
                .pipe(Effect.option);
              const sameTurn =
                Option.isSome(live) &&
                live.value.run?.id === run.id &&
                live.value.providerTurn?.id === providerTurn.id &&
                live.value.providerThread?.id === providerThread.id &&
                live.value.providerThread.providerSessionId === providerSessionId;
              const callerActive = sameTurn && (yield* callerIsCurrent);
              const current = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
              if (
                callerActive &&
                current?.runtime === currentEntry.runtime &&
                current.attachedThreadIds.has(caller.threadId) &&
                current.mcpCredentialIdByThread.get(caller.threadId) === caller.providerSessionId
              )
                return;
              return yield* new ProviderAdapterProtocolError({
                driver: providerThread.driver,
                detail: "The Figma connection no longer belongs to this active thread",
              });
            });
            return {
              list: () => requireCurrent.pipe(Effect.flatMap(connection.list)),
              call: (name, args) =>
                requireCurrent.pipe(Effect.flatMap(() => connection.call(name, args))),
            } satisfies FigmaMcpConnection;
          }),
        get: (providerSessionId) =>
          Effect.gen(function* () {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined) {
              return Option.none<ProviderAdapterV2SessionRuntime>();
            }
            yield* touchActivity(providerSessionId);
            return Option.some(entry.exposedRuntime);
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionLookupError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        closeInstance: (instanceId) =>
          Effect.gen(function* () {
            const active = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => entry.runtime.instanceId === instanceId,
            );
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId: ProviderSessionId.make(
                    `provider-session:provider-instance:${instanceId}`,
                  ),
                  cause,
                }),
            ),
          ),
        release: releaseEntry,
        prepareForceStop: (input) =>
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const entry = (yield* Ref.get(sessions)).get(key);
            if (entry === undefined) return { type: "missing" } as const;

            const shared = (current: LiveSessionEntry): ProviderForceStopPlan => {
              const others = [...current.attachedThreadIds].filter((id) => id !== input.threadId);
              const stopTurn = current.runtime.forceStopTurn;
              const turnId = input.providerTurnId;
              return {
                type: "shared",
                otherThreadIds: others,
                stop:
                  stopTurn === undefined || turnId === undefined
                    ? Effect.succeed(false)
                    : Effect.gen(function* () {
                        const live = (yield* Ref.get(sessions)).get(key);
                        if (
                          live?.runtime !== current.runtime ||
                          !live.attachedThreadIds.has(input.threadId)
                        ) {
                          return false;
                        }
                        const stopped = yield* stopTurn({
                          providerThread: input.providerThread,
                          providerTurnId: turnId,
                        } satisfies ProviderAdapterV2InterruptInput);
                        if (stopped) yield* closeSubscribers(current, input.runId);
                        return stopped;
                      }),
              };
            };
            if (entry.runtime.sharesProcessOutsideSession === true) return shared(entry);
            const removed = yield* removeLiveEntry({
              providerSessionId: input.providerSessionId,
              forceOwner: { threadId: input.threadId, runtime: entry.runtime },
            });
            if (Option.isNone(removed[0])) {
              const current = (yield* Ref.get(sessions)).get(key);
              return current === undefined
                ? { type: "missing" }
                : current.runtime === entry.runtime
                  ? shared(current)
                  : { type: "shared", otherThreadIds: [], stop: Effect.succeed(false) };
            }
            yield* closeSubscribers(removed[0].value);
            const closed = yield* Ref.make(false);
            return {
              type: "owned",
              close: releaseEntry(
                {
                  providerSessionId: input.providerSessionId,
                  reason: "manual_shutdown",
                  detail: "Force stopped by user",
                  forceStopped: true,
                  onScopeClose: (completed) => Ref.set(closed, completed),
                },
                removed,
              ).pipe(Effect.andThen(Ref.get(closed))),
            };
          }),
        detach: (input) =>
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const projection = yield* Effect.option(
                projectionStore.getThreadRecords(input.threadId, [
                  "providerThreads",
                  "providerTurns",
                ]),
              );
              if (Option.isSome(projection)) {
                const providerThreads = new Map(
                  projection.value.providerThreads
                    .filter((thread) => thread.providerSessionId === input.providerSessionId)
                    .map((thread) => [thread.id, thread] as const),
                );
                detachedProviderThreads = [...providerThreads.values()];
                const activeTurns = projection.value.providerTurns.filter(
                  (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
                );
                yield* Effect.forEach(
                  activeTurns,
                  (turn) =>
                    currentEntry.exposedRuntime
                      .interruptTurn({
                        providerThread: providerThreads.get(turn.providerThreadId)!,
                        providerTurnId: turn.id,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerTurnId: turn.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                  { concurrency: 1, discard: true },
                );
              }
            }
            const detached = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                return [Option.none<LiveSessionEntry>(), current] as const;
              }
              const attachedThreadIds = new Set(entry.attachedThreadIds);
              attachedThreadIds.delete(input.threadId);
              const loadedProviderThreadKeyByThread = new Map(
                entry.loadedProviderThreadKeyByThread,
              );
              loadedProviderThreadKeyByThread.delete(input.threadId);
              // For a plain (workspace-change) detach, the credential id stays
              // recorded: the thread may re-attach and reuse it, and
              // releaseEntry revokes it when the provider process finally goes
              // away. A terminal detach (archive/delete) prunes the record so
              // nothing vetoes the revocation below.
              const mcpCredentialIdByThread =
                input.revokeMcpCredential === true
                  ? (() => {
                      const pruned = new Map(entry.mcpCredentialIdByThread);
                      pruned.delete(input.threadId);
                      return pruned;
                    })()
                  : entry.mcpCredentialIdByThread;
              const updatedEntry = {
                ...entry,
                attachedThreadIds,
                loadedProviderThreadKeyByThread,
                mcpCredentialIdByThread,
              };
              const updated = new Map(current);
              updated.set(key, updatedEntry);
              return [Option.some(updatedEntry), updated] as const;
            });
            // Plain detaches deliberately do not revoke: a detached thread's
            // provider process may still be alive (shared multi-thread codex
            // session across a workspace handoff) and holds its MCP client's
            // credential for the thread it will re-attach with. Credentials
            // are revoked when the session entry is released (process gone)
            // or rotated on the next attach if they stopped resolving.
            // Terminal detaches (thread archived or deleted) revoke the
            // thread's credentials immediately, even on a retry where the
            // entry is already gone: there is no legitimate future re-attach,
            // and the token must not outlive the thread.
            if (input.revokeMcpCredential === true) {
              yield* clearMcpSession(input.threadId);
            }
            if (Option.isNone(detached)) {
              return;
            }
            if (
              detached.value.attachedThreadIds.size === 0 &&
              !detached.value.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
              });
              return;
            }
            // The shared runtime stays up for other threads, so unload this
            // thread's native state rather than leaving it (and its MCP
            // servers) resident until the whole runtime is released.
            const unloadThread = detached.value.exposedRuntime.unloadThread;
            if (detached.value.supportsMultipleProviderThreads && unloadThread !== undefined) {
              // Serialized with re-attachment: a thread whose next turn
              // attaches first stays loaded, and one that attaches during the
              // unload waits for it, so its resume reloads the native thread.
              yield* threadAttachment.withLock(
                threadAttachmentKey(input),
                Effect.gen(function* () {
                  const entry = (yield* Ref.get(sessions)).get(key);
                  if (
                    entry?.runtime !== detached.value.runtime ||
                    entry.attachedThreadIds.has(input.threadId)
                  ) {
                    return;
                  }
                  yield* Effect.forEach(
                    detachedProviderThreads.filter((thread) => thread.nativeThreadRef !== null),
                    (providerThread) =>
                      unloadThread({ providerThread }).pipe(
                        // Bounded so a wedged provider cannot hold up the
                        // thread's next attach.
                        Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-unload-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerThreadId: providerThread.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                    { concurrency: 1, discard: true },
                  );
                }),
              );
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.fail(
                new ProviderSessionReleaseError({
                  providerSessionId: input.providerSessionId,
                  reason: "manual_shutdown",
                  cause,
                }),
              ),
            ),
          ),
      } satisfies ProviderSessionManagerV2Shape);
    }),
  );

export const layer = layerWithOptions();
