import { createHash } from "node:crypto";
import {
  CommandId,
  EventId,
  ProjectId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
  type ThreadHandoffImportInput,
  type ThreadHandoffImportResult,
  type ThreadLinkOrigin,
} from "@tabs/contracts";
import * as KeyedLock from "@tabs/shared/KeyedLock";
import { threadMoveMessageId } from "@tabs/shared/threadHandoff";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as EventSink from "./EventSink.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { importedMessageEvents } from "./importedHistory.ts";
import * as ThreadHandoffStore from "../peer/handoff/ThreadHandoffStore.ts";

const IMPORT_EVENT_PREFIX = "thread-import:v1";

/** The imported thread's events could not be written. */
export class ThreadImportWriteError extends Schema.TaggedError<ThreadImportWriteError>()(
  "ThreadImportWriteError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return "The thread could not be imported.";
  }
}

/** A retried import named another project than the one the thread landed in. */
export class ThreadImportProjectMismatchError extends Schema.TaggedError<ThreadImportProjectMismatchError>()(
  "ThreadImportProjectMismatchError",
  { threadId: ThreadId, existingProjectId: ProjectId },
) {
  override get message(): string {
    return `This handoff was already imported into another project (${this.existingProjectId}).`;
  }
}

/** A retried import came over another link than the one that moved the thread here. */
export class ThreadImportOtherLinkError extends Schema.TaggedError<ThreadImportOtherLinkError>()(
  "ThreadImportOtherLinkError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "This handoff was already imported over another link.";
  }
}

export type ThreadImportError =
  | ThreadImportWriteError
  | ThreadImportOtherLinkError
  | ThreadImportProjectMismatchError;

/** A checkout an import prepared for its thread. */
export interface ImportedWorkspace {
  readonly worktreePath: string;
  readonly branch: string | null;
  readonly undo: Effect.Effect<void>;
  /** Spends resources (such as a pending upload) only after the thread is durably written. */
  readonly commit?: Effect.Effect<void>;
}

/**
 * Creates a thread here from another environment's conversation. Its history is run-less and
 * marked imported, so the first run gets it as context whatever the provider. Ids derive from
 * the source thread and the handoff, so a retried import returns the first one's thread.
 */
export class ThreadImportService extends Context.Service<
  ThreadImportService,
  {
    readonly importThread: <E = never>(
      input: ThreadHandoffImportInput & {
        readonly projectId: ProjectId;
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
        readonly linkOrigin: ThreadLinkOrigin | undefined;
        /** Prepares the thread's checkout, only when this import creates the thread. */
        readonly workspace?: (threadId: ThreadId) => Effect.Effect<ImportedWorkspace, E>;
      },
    ) => Effect.Effect<ThreadHandoffImportResult, ThreadImportError | E>;
  }
>()("tabs/orchestration-v2/ThreadImportService") {}

/** The thread an import of `source` creates here, the same on every retry. */
export const importedThreadId = (source: ThreadHandoffImportInput["source"]): ThreadId => {
  const digest = createHash("sha256")
    .update(`${source.environmentId}\n${source.threadId}\n${source.handoffId}`)
    .digest("hex");
  return ThreadId.makeUnsafe(`thread:import:${digest.slice(0, 32)}`);
};

const make = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const handoffStore = yield* ThreadHandoffStore.ThreadHandoffStore;
  const imports = yield* KeyedLock.make<ThreadId>();

  const historyEvents = (
    threadId: ThreadId,
    messages: ThreadHandoffImportInput["messages"],
  ): ReadonlyArray<OrchestrationV2DomainEvent> =>
    messages.flatMap((message, index) =>
      importedMessageEvents({
        prefix: IMPORT_EVENT_PREFIX,
        threadId,
        index,
        message,
      }),
    );

  const importThread: ThreadImportService["Service"]["importThread"] = Effect.fn(
    "ThreadImportService.importThread",
  )(function* (input) {
    const threadId = importedThreadId(input.source);
    const created = yield* imports.withLock(
      threadId,
      Effect.gen(function* () {
        const existing = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })));
        let landed = existing;
        let workspace: ImportedWorkspace | undefined;
        if (existing === null) {
          workspace = input.workspace === undefined ? undefined : yield* input.workspace(threadId);
          const now = yield* DateTime.now;
          const thread: OrchestrationV2AppThread = {
            createdBy: "agent",
            creationSource: "mcp",
            id: threadId,
            projectId: input.projectId,
            title: input.title,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            branch: workspace === undefined ? (input.branch ?? null) : workspace.branch,
            worktreePath:
              workspace === undefined ? (input.worktreePath ?? null) : workspace.worktreePath,
            linkedPullRequest: null,
            branchPullRequest: null,
            activeProviderThreadId: null,
            historyOrigin: "v1_import",
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            unsettledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
            pinnedAt: input.pinnedAt ?? null,
            pinOrderKey: input.pinOrderKey ?? null,
            activeOrderKey: null,
            lastVisitedAt: null,
            deletedAt: null,
          };
          landed = yield* sink
            .write({
              events: [
                {
                  id: EventId.makeUnsafe(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
                  type: "thread.created",
                  threadId,
                  providerInstanceId: input.modelSelection.instanceId,
                  occurredAt: now,
                  payload: thread,
                },
                ...historyEvents(threadId, input.messages),
              ],
            })
            .pipe(
              Effect.as(null),
              // A concurrent retry may have written the same events first.
              Effect.catchCause((cause) =>
                threads.getThreadShell(threadId).pipe(
                  Effect.orElseSucceed(() => null),
                  Effect.filterOrElse(
                    (raced): raced is NonNullable<typeof raced> => raced !== null,
                    () => Effect.failCause(cause),
                  ),
                ),
              ),
              Effect.tapError(() => workspace?.undo ?? Effect.void),
              Effect.onInterrupt(() =>
                threads.getThreadShell(threadId).pipe(
                  Effect.flatMap((written) =>
                    written === null
                      ? (workspace?.undo ?? Effect.void)
                      : (workspace?.commit ?? Effect.void),
                  ),
                  Effect.ignore,
                ),
              ),
              Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })),
            );
          if (landed === null) {
            yield* handoffStore
              .setImportedMetadata(threadId, {
                ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
                ...(workspace && input.subagentBranches?.length
                  ? {
                      movedSubagentBranches: input.subagentBranches.map(({ branch }) => branch),
                    }
                  : {}),
              })
              .pipe(
                Effect.tapError(() => workspace?.undo ?? Effect.void),
                Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })),
              );
          }
        }
        if (landed !== null) {
          if (landed.projectId !== input.projectId) {
            return yield* new ThreadImportProjectMismatchError({
              threadId,
              existingProjectId: landed.projectId,
            });
          }
          const storedMeta = yield* handoffStore
            .getImportedMetadata(threadId)
            .pipe(Effect.mapError((cause) => new ThreadImportWriteError({ threadId, cause })));
          if (storedMeta?.linkOrigin?.sessionId !== input.linkOrigin?.sessionId) {
            return yield* new ThreadImportOtherLinkError({ threadId });
          }
        }
        if (workspace?.commit !== undefined) {
          yield* workspace.commit;
        }
        return landed === null;
      }),
    );
    const runId = yield* startContinuation(threadId, input);
    return { threadId, projectId: input.projectId, created, runId };
  });

  /** Sends the continuation prompt once; a retry replays the same command. */
  const startContinuation = (
    threadId: ThreadId,
    input: Parameters<ThreadImportService["Service"]["importThread"]>[0],
  ): Effect.Effect<RunId | null> =>
    input.continuationPrompt === undefined
      ? Effect.succeed(null)
      : threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.makeUnsafe(`command:thread-import:${threadId}:continue`),
            threadId,
            messageId: threadMoveMessageId(threadId),
            text: input.continuationPrompt,
            attachments: [],
            modelSelection: input.modelSelection,
            dispatchMode: { type: "start_immediately" },
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            Effect.flatMap(() => threads.getThreadRecords(threadId, ["runs"])),
            Effect.map(
              (records) =>
                records.runs.find((run) => run.userMessageId === threadMoveMessageId(threadId))
                  ?.id ?? null,
            ),
            Effect.catch((cause) =>
              Effect.logWarning("thread-import.continuation-failed", { threadId, cause }).pipe(
                Effect.as(null),
              ),
            ),
          );

  return ThreadImportService.of({ importThread });
});

export const layer = Layer.effect(ThreadImportService, make);
