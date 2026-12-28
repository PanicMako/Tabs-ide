import { randomUUID } from "node:crypto";
import * as nodePath from "node:path";
import {
  CommandId,
  HANDOFF_BLOCKING_RUN_STATUSES,
  MAX_HANDOFF_SUBAGENT_BRANCHES,
  MessageId,
  type NodeId,
  type OrchestrationV2Subagent,
  type ProjectId,
  type RunId,
  type ThreadHandoffAdoptInput,
  type ThreadHandoffBundle,
  type ThreadHandoffCancelInput,
  ThreadHandoffError,
  type ThreadHandoffImportedMessage,
  type ThreadHandoffOption,
  type ThreadHandoffOptionsInput,
  type ThreadHandoffOptionsResult,
  type ThreadHandoffPeerProjectSummary,
  type ThreadHandoffProposeInput,
  type ThreadHandoffProposeResult,
  type ThreadHandoffRequestRecord,
  type ThreadHandoffStartInput,
  type ThreadHandoffState,
  type ThreadId,
  TurnItemId,
} from "@tabs/contracts";
import * as KeyedLock from "@tabs/shared/KeyedLock";
import {
  defaultHandoffTarget,
  linkOriginIsFenced,
  movedSubagentBranchName,
} from "@tabs/shared/threadHandoff";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../../serverActivation.ts";
import { PeerLinks } from "../PeerLinks.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { listWorkspaceFolders } from "../../workspace/WorkspaceFolders.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffScratch from "./HandoffScratch.ts";
import * as PeerHandoffTransport from "./PeerHandoffTransport.ts";
import * as ThreadHandoffStore from "./ThreadHandoffStore.ts";

const SWEEP_INTERVAL = Duration.seconds(30);
const MAX_SUBAGENT_REPORT_CHARS = 8_000;
const MAX_SUBAGENT_REPORTS_CHARS = 150_000;
const MAX_IMPORT_MESSAGES = 2_000;
const MAX_IMPORT_MESSAGE_CHARS = 200_000;

const stillFencedMessage = (threadId: ThreadId) =>
  threadId.startsWith("thread:import:")
    ? "This thread arrived over a limited link. Adopt it here before moving it again."
    : "This thread was started over a limited link, so it cannot move to another machine.";

const SUBAGENTS_STILL_WORK =
  "Background subagents are still working in this thread. Wait for them to finish or stop them, then move again.";

const isBlockingRunStatus = (status: string): boolean =>
  (HANDOFF_BLOCKING_RUN_STATUSES as ReadonlyArray<string>).includes(status);

const isSubagentWorkActive = (status: OrchestrationV2Subagent["status"]): boolean =>
  status === "pending" || status === "running" || status === "waiting";

const isTemporarySubagentBranchRef = (branch: string): boolean =>
  branch.startsWith(HandoffGit.MOVED_BRANCH_PREFIX);

export class ThreadHandoff extends Context.Service<
  ThreadHandoff,
  {
    readonly options: (
      input: ThreadHandoffOptionsInput,
    ) => Effect.Effect<ThreadHandoffOptionsResult, ThreadHandoffError>;
    readonly propose: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly nodeId: NodeId | null;
      readonly input: ThreadHandoffProposeInput;
    }) => Effect.Effect<ThreadHandoffProposeResult, ThreadHandoffError>;
    readonly start: (
      input: ThreadHandoffStartInput,
    ) => Effect.Effect<ThreadHandoffState, ThreadHandoffError>;
    readonly cancel: (input: ThreadHandoffCancelInput) => Effect.Effect<void, ThreadHandoffError>;
    readonly adopt: (input: ThreadHandoffAdoptInput) => Effect.Effect<void, ThreadHandoffError>;
    readonly settle: (threadId: ThreadId) => Effect.Effect<void>;
    readonly start_: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("tabs/peer/handoff/ThreadHandoff") {}

interface ResolvedSourceContext {
  readonly thread: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  };
  readonly isScratch: boolean;
  readonly scratchRoot: string | null;
  readonly workspaceRoot: string;
  readonly cwd: string;
  readonly canonicalKey: string | null;
  readonly trackedFolders: ReadonlyArray<{ readonly path: string; readonly name: string }>;
}

const make = Effect.gen(function* () {
  const store = yield* ThreadHandoffStore.ThreadHandoffStore;
  const transport = yield* PeerHandoffTransport.PeerHandoffTransport;
  const peerLinks = yield* PeerLinks;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const repoIdentity = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const git = yield* HandoffGit.HandoffGit;
  const serverEnv = yield* ServerEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const locks = yield* KeyedLock.make<ThreadId>();

  const toInternalError =
    (message: string) =>
    (cause: unknown): ThreadHandoffError =>
      cause instanceof ThreadHandoffError
        ? cause
        : new ThreadHandoffError({ reason: "failed", message, cause });

  const loadThreadOrFail = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({ reason: "failed", message: "Could not read thread.", cause }),
      ),
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.fail(
              new ThreadHandoffError({
                reason: "not_found",
                message: `Thread ${threadId} was not found.`,
              }),
            )
          : Effect.succeed(shell),
      ),
    );

  const loadThreadRecordsOrFail = (threadId: ThreadId) =>
    threads.getThreadRecords(threadId, ["runs", "messages", "subagents"]).pipe(
      Effect.mapError((cause) =>
        cause instanceof Error && cause.message.toLowerCase().includes("not found")
          ? new ThreadHandoffError({ reason: "not_found", message: cause.message, cause })
          : new ThreadHandoffError({
              reason: "failed",
              message: "Could not load thread records.",
              cause,
            }),
      ),
    );

  const ensureNotFenced = (threadId: ThreadId) =>
    store.getImportedMetadata(threadId).pipe(
      Effect.mapError(toInternalError("Could not check thread link origin.")),
      Effect.flatMap((meta) =>
        meta?.linkOrigin !== undefined && linkOriginIsFenced(meta.linkOrigin)
          ? Effect.fail(
              new ThreadHandoffError({
                reason: "refused",
                message: stillFencedMessage(threadId),
              }),
            )
          : Effect.void,
      ),
    );

  const resolveSourceContext = Effect.fn("ThreadHandoff.resolveSourceContext")(function* (thread: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  }) {
    const projectOpt = yield* projects
      .getById(thread.projectId)
      .pipe(Effect.mapError(toInternalError("Could not load thread project.")));
    if (Option.isNone(projectOpt)) {
      return yield* new ThreadHandoffError({
        reason: "not_found",
        message: "The project for this thread no longer exists.",
      });
    }
    const project = projectOpt.value;
    const scratchRootOpt = yield* managedFolders.scratchRoot;
    const scratchRoot = Option.isSome(scratchRootOpt)
      ? nodePath.resolve(scratchRootOpt.value)
      : null;
    const isScratch =
      scratchRoot !== null && nodePath.resolve(project.workspaceRoot) === scratchRoot;
    const cwd = thread.worktreePath ?? project.workspaceRoot;

    if (!isScratch) {
      const taskFolder = yield* taskFolders
        .findByWorkspacePath(cwd)
        .pipe(Effect.orElseSucceed(() => null));
      if (taskFolder !== null && taskFolder.repositories.length > 1) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message:
            "Threads spanning multiple repositories in one task folder cannot move between machines yet.",
        });
      }
    }

    const identity = isScratch
      ? null
      : (project.repositoryIdentity ?? (yield* repoIdentity.resolve(project.workspaceRoot)));

    const tracked = project.trackedFolders ?? [];
    const workspaceListing = yield* listWorkspaceFolders(project.workspaceRoot, tracked).pipe(
      Effect.orElseSucceed(() => null),
    );
    const trackedFolders = workspaceListing
      ? workspaceListing.folders.map((folder) => ({ path: folder.path, name: folder.name }))
      : tracked.map((folder) => ({
          path: path.isAbsolute(folder.path)
            ? folder.path
            : path.resolve(project.workspaceRoot, folder.path),
          name: folder.name,
        }));

    return {
      thread,
      isScratch,
      scratchRoot,
      workspaceRoot: project.workspaceRoot,
      cwd,
      canonicalKey: identity?.canonicalKey ?? null,
      trackedFolders,
    };
  });

  const collectSubagents = Effect.fn("ThreadHandoff.collectSubagents")(function* (
    source: ResolvedSourceContext,
    subagents: ReadonlyArray<OrchestrationV2Subagent>,
  ) {
    const projectThreads = yield* threads
      .listProjectThreads({ projectId: source.thread.projectId, includeSubagents: true })
      .pipe(Effect.orElseSucceed(() => []));
    const childThreadById = new Map(projectThreads.map((t) => [t.id, t] as const));

    for (const subagent of subagents) {
      if (isSubagentWorkActive(subagent.status)) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: SUBAGENTS_STILL_WORK,
        });
      }
      if (subagent.childThreadId !== null) {
        const childRecords = yield* threads
          .getThreadRecords(subagent.childThreadId, ["runs"])
          .pipe(Effect.orElseSucceed(() => null));
        if (
          childRecords !== null &&
          childRecords.runs.some((run) => isBlockingRunStatus(run.status))
        ) {
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: SUBAGENTS_STILL_WORK,
          });
        }
      }
    }

    const reportLines: Array<string> = [];
    let reportBudget = MAX_SUBAGENT_REPORTS_CHARS;
    const extras: Array<{
      readonly subagentTitle: string;
      readonly cwd?: string;
      readonly branch: string;
    }> = [];

    const sorted = [...subagents].slice(0, MAX_HANDOFF_SUBAGENT_BRANCHES);
    for (let index = 0; index < sorted.length; index++) {
      const subagent = sorted[index]!;
      const label =
        (subagent.title ?? subagent.prompt).trim().slice(0, 80) || `Subagent ${index + 1}`;
      const childThread =
        subagent.childThreadId === null ? undefined : childThreadById.get(subagent.childThreadId);
      const childCwd = childThread?.worktreePath;
      const distinctCwd =
        childCwd !== null &&
        childCwd !== undefined &&
        nodePath.resolve(childCwd) !== nodePath.resolve(source.cwd)
          ? childCwd
          : undefined;
      const childBranch = childThread?.branch;

      const branch = movedSubagentBranchName("pending", index, label);
      if (!source.isScratch && distinctCwd !== undefined) {
        if (yield* git.canPack(distinctCwd)) {
          extras.push({ subagentTitle: label, cwd: distinctCwd, branch });
        }
      } else if (
        !source.isScratch &&
        childBranch !== null &&
        childBranch !== undefined &&
        isTemporarySubagentBranchRef(childBranch)
      ) {
        extras.push({ subagentTitle: label, branch: childBranch });
      }

      if (subagent.result && reportBudget > 0) {
        const snippet = subagent.result.slice(0, Math.min(MAX_SUBAGENT_REPORT_CHARS, reportBudget));
        reportBudget -= snippet.length;
        reportLines.push(`### ${label} (${subagent.status})\n${snippet}`);
      }
    }

    return { extras, reportLines };
  });

  const buildOptionForLink = (
    link: Effect.Success<typeof peerLinks.list>[number],
    source: ResolvedSourceContext,
  ): Effect.Effect<ThreadHandoffOption> =>
    Effect.gen(function* () {
      if (link.status !== "reachable") {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason:
            link.status === "expired"
              ? "This peer link expired. Re-link both machines to move threads."
              : link.status === "revoked"
                ? "This peer link was revoked."
                : "This environment isn't reachable right now.",
        };
      }
      if (link.access !== "operate") {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason:
            "This link only allows reading threads. Re-link with Operate access to move here.",
        };
      }
      if (source.isScratch) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason: null,
        };
      }
      if (!(yield* git.canPack(source.cwd))) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason: "This thread's folder is not a Git repository.",
        };
      }
      const listed = yield* transport.listProjects(link.environmentId).pipe(
        Effect.map((ok) => ({ ok: true as const, value: ok })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );
      if (!listed.ok) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason: listed.error.message,
        };
      }
      const peerProjects: ReadonlyArray<ThreadHandoffPeerProjectSummary> = listed.value.projects;
      const toChoice = (project: ThreadHandoffPeerProjectSummary) => ({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      });
      const matches =
        source.canonicalKey === null
          ? []
          : peerProjects.filter((project) => project.canonicalKey === source.canonicalKey);

      if (matches.length === 1) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: matches[0]!.id,
          reason: null,
        };
      }
      if (matches.length > 1) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason: null,
          projectSelectionRequired: true,
          projectChoices: matches.map(toChoice),
        };
      }
      if (peerProjects.length === 0) {
        return {
          environmentId: link.environmentId,
          label: link.label,
          projectId: null,
          reason: "Open a project on that environment before moving a thread there.",
        };
      }
      return {
        environmentId: link.environmentId,
        label: link.label,
        projectId: null,
        reason: null,
        projectSelectionRequired: true,
        projectChoices: peerProjects.map(toChoice),
      };
    });

  const options: ThreadHandoff["Service"]["options"] = Effect.fn("ThreadHandoff.options")(
    function* (input) {
      const thread = yield* loadThreadOrFail(input.threadId);
      if (thread.deletedAt !== null || thread.archivedAt !== null) {
        return { options: [] };
      }
      const meta = yield* store
        .getImportedMetadata(thread.id)
        .pipe(Effect.mapError(toInternalError("Could not read thread metadata.")));
      if (meta?.linkOrigin !== undefined && linkOriginIsFenced(meta.linkOrigin)) {
        return { options: [] };
      }
      const source = yield* resolveSourceContext(thread).pipe(
        Effect.catchTag("ThreadHandoffError", (error) =>
          error.reason === "refused" ? Effect.succeed({ error }) : Effect.fail(error),
        ),
      );
      const links = yield* peerLinks.list.pipe(
        Effect.mapError(toInternalError("Could not list linked environments.")),
      );

      if ("error" in source) {
        return {
          options: links.map((link) => ({
            environmentId: link.environmentId,
            label: link.label,
            projectId: null,
            reason: source.error.message,
          })),
        };
      }

      const resolved = yield* Effect.forEach(links, (link) => buildOptionForLink(link, source), {
        concurrency: 6,
      });
      return {
        options: resolved,
        ...(source.isScratch ? { scratch: true } : {}),
      };
    },
  );

  const propose: ThreadHandoff["Service"]["propose"] = Effect.fn("ThreadHandoff.propose")(
    function* ({ threadId, runId, nodeId, input }) {
      const thread = yield* loadThreadOrFail(threadId);
      if (thread.archivedAt !== null || thread.deletedAt !== null) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "Archived or deleted threads cannot move.",
        });
      }
      yield* ensureNotFenced(threadId);

      const currentHandoff = yield* store
        .getHandoff(threadId)
        .pipe(Effect.mapError(toInternalError("Could not read thread handoff state.")));
      if (
        currentHandoff?.state === "pending" ||
        currentHandoff?.state === "departing" ||
        currentHandoff?.state === "departed"
      ) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: `This thread's move is already ${currentHandoff.state}.`,
        });
      }

      const existingRequests = yield* store
        .listRequests(threadId)
        .pipe(Effect.mapError(toInternalError("Could not read pending handoff requests.")));
      if (existingRequests.some((item) => item.handoffStatus === "pending")) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: "A move request is already waiting on the user.",
        });
      }

      const opts = yield* options({ threadId });
      const chosenOption =
        input.environmentId !== undefined
          ? opts.options.find((opt) => opt.environmentId === input.environmentId)
          : defaultHandoffTarget(opts.options, input.environmentId);

      if (input.environmentId !== undefined && chosenOption === undefined) {
        return yield* new ThreadHandoffError({
          reason: "not_found",
          message: "That linked environment was not found.",
        });
      }
      if (chosenOption !== undefined && chosenOption.reason !== null) {
        return yield* new ThreadHandoffError({
          reason: "refused",
          message: chosenOption.reason,
        });
      }

      let resolvedProjectId = input.projectId;
      if (chosenOption !== undefined) {
        if (opts.scratch === true && input.projectId !== undefined) {
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: "No project threads pick their own folder on the target machine.",
          });
        }
        if (chosenOption.projectId !== null) {
          resolvedProjectId = chosenOption.projectId;
        } else if (resolvedProjectId !== undefined && chosenOption.projectChoices) {
          const valid = chosenOption.projectChoices.some((c) => c.id === resolvedProjectId);
          if (!valid) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: "That project is not available on the target environment.",
            });
          }
        }
      }

      const now = yield* DateTime.now;
      const record: ThreadHandoffRequestRecord = {
        id: TurnItemId.makeUnsafe(`turn-item:handoff:${randomUUID()}`),
        threadId,
        runId,
        nodeId,
        ...(chosenOption
          ? { environmentId: chosenOption.environmentId, label: chosenOption.label }
          : {}),
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(input.continuationPrompt ? { continuationPrompt: input.continuationPrompt } : {}),
        handoffStatus: "pending",
        createdAt: now,
        updatedAt: now,
      };
      yield* store
        .upsertRequest(record)
        .pipe(Effect.mapError(toInternalError("Could not store handoff request.")));

      return {
        state: "proposed",
        environmentId: chosenOption?.environmentId ?? null,
        label: chosenOption?.label ?? null,
        message: chosenOption
          ? `Proposed moving this thread to ${chosenOption.label}. Waiting for the user to confirm.`
          : "Proposed moving this thread. Waiting for the user to choose a destination.",
      };
    },
  );

  const tellAgent = Effect.fn("ThreadHandoff.tellAgent")(function* (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly text: string;
    readonly summary: string;
    readonly outcome: "failed" | "cancelled";
  }) {
    const shell = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return;
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        text: input.text,
        attachments: [],
        notification: {
          source: { kind: "background_task" },
          outcome: input.outcome,
          summary: input.summary,
        },
        dispatchMode: { type: "queue_after_active" },
      })
      .pipe(Effect.ignore);
  });

  const buildImportedMessages = (
    messages: ReadonlyArray<{
      readonly role: string;
      readonly text: string;
      readonly createdAt: DateTime.Utc;
    }>,
    subagentReportLines: ReadonlyArray<string>,
  ): ReadonlyArray<ThreadHandoffImportedMessage> => {
    const converted = messages
      .filter(
        (m): m is typeof m & { readonly role: "user" | "assistant" } =>
          m.role === "user" || m.role === "assistant",
      )
      .slice(-MAX_IMPORT_MESSAGES)
      .map((m) => ({
        role: m.role,
        text: m.text.slice(0, MAX_IMPORT_MESSAGE_CHARS),
        createdAt: DateTime.formatIso(m.createdAt),
      }));

    if (subagentReportLines.length > 0 && converted.length < MAX_IMPORT_MESSAGES) {
      converted.push({
        role: "assistant",
        text: `Subagent results before move:\n\n${subagentReportLines.join("\n\n")}`.slice(
          0,
          MAX_IMPORT_MESSAGE_CHARS,
        ),
        createdAt: converted[converted.length - 1]?.createdAt ?? new Date().toISOString(),
      });
    }
    return converted;
  };

  const departLocked = (
    threadId: ThreadId,
  ): Effect.Effect<ThreadHandoffState, ThreadHandoffError> =>
    Effect.gen(function* () {
      const current = yield* store
        .getHandoff(threadId)
        .pipe(Effect.mapError(toInternalError("Could not read handoff state.")));
      if (current === null) {
        return yield* new ThreadHandoffError({
          reason: "not_found",
          message: "No handoff in progress.",
        });
      }
      if (current.state === "departed" || current.state === "failed") {
        return current;
      }

      const records = yield* loadThreadRecordsOrFail(threadId);
      let departing: Extract<ThreadHandoffState, { readonly state: "departing" }>;

      if (current.state === "pending") {
        if (records.runs.some((run) => isBlockingRunStatus(run.status))) {
          return current;
        }
        const acceptedMs = current.acceptedAt ? Date.parse(current.acceptedAt) : NaN;
        const userMessageAfterAccept =
          Number.isFinite(acceptedMs) &&
          records.messages.some(
            (m) => m.role === "user" && DateTime.toEpochMillis(m.createdAt) > acceptedMs,
          );
        if (userMessageAfterAccept) {
          yield* store
            .compareAndSetHandoff({
              threadId,
              expected: "pending",
              handoff: null,
            })
            .pipe(Effect.ignore);
          return yield* new ThreadHandoffError({
            reason: "refused",
            message: "Cancelled move because a new message arrived after it was requested.",
          });
        }

        departing = {
          state: "departing",
          handoffId: current.handoffId,
          environmentId: current.environmentId,
          label: current.label,
          ...(current.projectId === undefined ? {} : { projectId: current.projectId }),
          ...(current.continuationPrompt === undefined
            ? {}
            : { continuationPrompt: current.continuationPrompt }),
        };
        yield* store
          .compareAndSetHandoff({
            threadId,
            expected: "pending",
            handoff: departing,
          })
          .pipe(Effect.mapError(toInternalError("Could not start departing handoff.")));
      } else {
        departing = current;
      }

      const markFailed = (error: ThreadHandoffError): Effect.Effect<ThreadHandoffState> =>
        Effect.gen(function* () {
          const failed: ThreadHandoffState = {
            state: "failed",
            handoffId: departing.handoffId,
            environmentId: departing.environmentId,
            label: departing.label,
            lastError: error.message,
          };
          yield* store
            .compareAndSetHandoff({
              threadId,
              expected: "departing",
              handoff: failed,
            })
            .pipe(Effect.ignore);
          yield* store
            .markRequestsFailedForHandoff({
              threadId,
              handoffId: departing.handoffId,
              failure: error.message,
            })
            .pipe(Effect.ignore);
          yield* tellAgent({
            threadId,
            commandId: CommandId.makeUnsafe(
              `command:handoff:${threadId}:${departing.handoffId}:failed`,
            ),
            messageId: MessageId.makeUnsafe(`message:handoff-failed:${departing.handoffId}`),
            text: `The user accepted moving this thread to ${departing.label}, but the move failed: ${error.message} The thread stays here.`,
            summary: `Move to ${departing.label} failed`,
            outcome: "failed",
          });
          return failed;
        });

      const localEnvId = yield* serverEnv.getEnvironmentId;
      const source = yield* resolveSourceContext(records.thread).pipe(
        Effect.catchTag("ThreadHandoffError", (error) =>
          Effect.gen(function* () {
            yield* markFailed(error);
            return yield* error;
          }),
        ),
      );
      const { extras, reportLines } = yield* collectSubagents(source, records.subagents).pipe(
        Effect.catchTag("ThreadHandoffError", (error) =>
          Effect.gen(function* () {
            yield* markFailed(error);
            return yield* error;
          }),
        ),
      );

      // Recovery path: an earlier attempt already uploaded and sent `importThread`,
      // but the server stopped before receiving the reply.
      if (departing.confirmingImport === true) {
        const confirmPayload = {
          source: {
            environmentId: localEnvId,
            threadId,
            handoffId: departing.handoffId,
          },
          ...(departing.sentScratch !== undefined
            ? { scratch: departing.sentScratch }
            : departing.projectId !== undefined
              ? { projectId: departing.projectId }
              : {}),
          title: records.thread.title,
          modelSelection: records.thread.modelSelection,
          runtimeMode: records.thread.runtimeMode,
          interactionMode: records.thread.interactionMode,
          ...(departing.sentBundle !== undefined ? { bundle: departing.sentBundle } : {}),
          ...(departing.sentSubagentBranches === undefined
            ? {}
            : { subagentBranches: departing.sentSubagentBranches }),
          messages: buildImportedMessages(records.messages, reportLines),
          ...(departing.continuationPrompt
            ? { continuationPrompt: departing.continuationPrompt }
            : {}),
        };
        const confirmResult = yield* transport
          .importThread(departing.environmentId, confirmPayload)
          .pipe(
            Effect.map((ok) => ({ ok: true as const, value: ok })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );
        if (confirmResult.ok) {
          const departed: ThreadHandoffState = {
            state: "departed",
            handoffId: departing.handoffId,
            environmentId: departing.environmentId,
            label: departing.label,
            threadId: confirmResult.value.threadId,
          };
          yield* store
            .compareAndSetHandoff({ threadId, expected: "departing", handoff: departed })
            .pipe(Effect.ignore);
          return departed;
        }
        if (
          confirmResult.error.reason === "refused" ||
          confirmResult.error.reason === "not_found" ||
          confirmResult.error.reason === "project_required"
        ) {
          const staleAttachment = departing.sentBundle?.attachmentId ?? departing.sentScratch;
          if (staleAttachment !== undefined) {
            yield* transport
              .discardUpload(departing.environmentId, staleAttachment)
              .pipe(Effect.ignore);
          }
          yield* markFailed(confirmResult.error);
          return yield* confirmResult.error;
        }
        return departing;
      }

      // Fresh departure: pack scratch folder or git bundle, upload it, set recovery fence, then import.
      let preparedAttachmentId: string | undefined;
      let sentBundle: ThreadHandoffBundle | undefined;
      let sentScratch: string | undefined;
      let packedSubagentBranches:
        | ReadonlyArray<{ readonly branch: string; readonly commit: string }>
        | undefined;

      const cleanupUploadIfUnused = Effect.gen(function* () {
        if (preparedAttachmentId !== undefined) {
          yield* transport
            .discardUpload(departing.environmentId, preparedAttachmentId)
            .pipe(Effect.ignore);
        }
      });

      const packedData = yield* Effect.scoped(
        Effect.gen(function* () {
          const tmpDir = yield* fileSystem
            .makeTempDirectoryScoped({ prefix: "tabs-handoff-pack-" })
            .pipe(Effect.mapError(toInternalError("Could not create temporary handoff folder.")));
          if (source.isScratch) {
            if (source.scratchRoot === null) {
              return yield* new ThreadHandoffError({
                reason: "failed",
                message: "No project root is not configured on this environment.",
              });
            }
            const scratchPacked = yield* HandoffScratch.pack(
              source.scratchRoot,
              source.cwd,
              tmpDir,
            ).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            );
            const bytes = yield* fileSystem
              .readFile(scratchPacked.bundlePath)
              .pipe(Effect.mapError(toInternalError("Could not read packed scratch archive.")));
            return {
              kind: "scratch" as const,
              name: "scratch.tar",
              mimeType: "application/x-tar" as const,
              bytes,
            };
          }
          const gitPacked = yield* git
            .pack({
              cwd: source.cwd,
              handoffId: departing.handoffId,
              outDir: tmpDir,
              trackedFolders: source.trackedFolders,
              extras: extras.map((extra, index) => ({
                branch: movedSubagentBranchName(departing.handoffId, index, extra.subagentTitle),
                ...(extra.cwd === undefined ? {} : { cwd: extra.cwd }),
              })),
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new ThreadHandoffError({
                    reason: "failed",
                    message: error.message,
                    cause: error,
                  }),
              ),
            );

          const bytes = yield* fileSystem
            .readFile(gitPacked.bundlePath)
            .pipe(Effect.mapError(toInternalError("Could not read packed Git bundle.")));

          const branches = gitPacked.extras
            .filter(
              (entry): entry is typeof entry & { readonly commit: string } => entry.commit !== null,
            )
            .map((entry) => ({ branch: entry.branch, commit: entry.commit }));

          return {
            kind: "git" as const,
            name: "handoff.bundle",
            mimeType: "application/x-git-bundle" as const,
            bytes,
            branch: gitPacked.branch,
            tip: gitPacked.tip,
            snapshot: gitPacked.snapshot,
            subagentBranches: branches,
          };
        }),
      ).pipe(
        Effect.catchTag("ThreadHandoffError", (error) =>
          Effect.gen(function* () {
            yield* markFailed(error);
            return yield* error;
          }),
        ),
      );

      const uploaded = yield* Effect.gen(function* () {
        const ticket = yield* transport.prepareUpload(departing.environmentId, {
          name: packedData.name,
          mimeType: packedData.mimeType,
          sizeBytes: packedData.bytes.byteLength,
        });
        preparedAttachmentId = ticket.attachmentId;
        yield* transport.uploadBytes(
          departing.environmentId,
          ticket.relativeUrl,
          packedData.bytes,
          packedData.mimeType,
        );
        return ticket.attachmentId;
      }).pipe(
        Effect.tapError(() => cleanupUploadIfUnused),
        Effect.catchTag("ThreadHandoffError", (error) =>
          Effect.gen(function* () {
            yield* markFailed(error);
            return yield* error;
          }),
        ),
      );

      if (packedData.kind === "scratch") {
        sentScratch = uploaded;
      } else {
        sentBundle = {
          attachmentId: uploaded,
          branch: packedData.branch,
          tip: packedData.tip,
          snapshot: packedData.snapshot,
        };
        packedSubagentBranches =
          packedData.subagentBranches.length > 0 ? packedData.subagentBranches : undefined;
      }

      const confirmingState: Extract<ThreadHandoffState, { readonly state: "departing" }> = {
        ...departing,
        confirmingImport: true,
        ...(sentBundle === undefined ? {} : { sentBundle }),
        ...(sentScratch === undefined ? {} : { sentScratch }),
        ...(packedSubagentBranches === undefined
          ? {}
          : { sentSubagentBranches: packedSubagentBranches }),
      };

      yield* store
        .compareAndSetHandoff({
          threadId,
          expected: "departing",
          handoff: confirmingState,
        })
        .pipe(Effect.mapError(toInternalError("Could not persist handoff recovery checkpoint.")));

      const imported = yield* transport
        .importThread(departing.environmentId, {
          source: {
            environmentId: localEnvId,
            threadId,
            handoffId: departing.handoffId,
          },
          ...(sentScratch !== undefined
            ? { scratch: sentScratch }
            : departing.projectId !== undefined
              ? { projectId: departing.projectId }
              : {}),
          title: records.thread.title,
          modelSelection: records.thread.modelSelection,
          runtimeMode: records.thread.runtimeMode,
          interactionMode: records.thread.interactionMode,
          ...(sentBundle === undefined ? {} : { bundle: sentBundle }),
          ...(packedSubagentBranches === undefined
            ? {}
            : { subagentBranches: packedSubagentBranches }),
          messages: buildImportedMessages(records.messages, reportLines),
          ...(departing.continuationPrompt
            ? { continuationPrompt: departing.continuationPrompt }
            : {}),
          ...(records.thread.pinnedAt === null ? {} : { pinnedAt: records.thread.pinnedAt }),
          ...(records.thread.pinOrderKey === null
            ? {}
            : { pinOrderKey: records.thread.pinOrderKey }),
        })
        .pipe(
          Effect.catchTag("ThreadHandoffError", (error) =>
            Effect.gen(function* () {
              if (
                error.reason === "refused" ||
                error.reason === "not_found" ||
                error.reason === "project_required"
              ) {
                yield* cleanupUploadIfUnused;
                yield* markFailed(error);
              }
              return yield* error;
            }),
          ),
        );

      // Record durable receipt before removing source scratch folder so recovery never double-deletes.
      if (source.isScratch && source.scratchRoot !== null) {
        const receiptId = CommandId.makeUnsafe(
          `handoff-scratch:${threadId}:${departing.handoffId}`,
        );
        const inserted = yield* receipts
          .insertIfAbsent({
            commandId: receiptId,
            threadId,
            commandType: "thread.handoff.scratch-replaced",
            acceptedAt: yield* DateTime.now,
            resultSequence: 0,
            status: "accepted",
            error: null,
          })
          .pipe(Effect.orElseSucceed(() => false));
        if (inserted) {
          const resolvedCwd = nodePath.resolve(source.cwd);
          if (resolvedCwd.startsWith(`${source.scratchRoot}${nodePath.sep}`)) {
            yield* fileSystem.remove(resolvedCwd, { recursive: true }).pipe(Effect.ignore);
          }
        }
      }

      const departed: ThreadHandoffState = {
        state: "departed",
        handoffId: departing.handoffId,
        environmentId: departing.environmentId,
        label: departing.label,
        threadId: imported.threadId,
      };
      yield* store
        .compareAndSetHandoff({
          threadId,
          expected: "departing",
          handoff: departed,
        })
        .pipe(Effect.ignore);
      return departed;
    });

  const start: ThreadHandoff["Service"]["start"] = Effect.fn("ThreadHandoff.start")(
    function* (input) {
      return yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          const records = yield* loadThreadRecordsOrFail(input.threadId);
          const thread = records.thread;
          if (thread.archivedAt !== null || thread.deletedAt !== null) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: "Unarchive this thread before moving it.",
            });
          }
          yield* ensureNotFenced(thread.id);

          const existingHandoff = yield* store
            .getHandoff(thread.id)
            .pipe(Effect.mapError(toInternalError("Could not read current handoff state.")));
          if (
            existingHandoff?.state === "pending" ||
            existingHandoff?.state === "departing" ||
            existingHandoff?.state === "departed"
          ) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: `This thread's move is already ${existingHandoff.state}.`,
            });
          }

          const source = yield* resolveSourceContext(thread);
          yield* collectSubagents(source, records.subagents);

          const opts = yield* options({ threadId: thread.id });
          const option = opts.options.find((opt) => opt.environmentId === input.environmentId);
          if (option === undefined) {
            return yield* new ThreadHandoffError({
              reason: "not_found",
              message: "That linked environment was not found.",
            });
          }
          if (option.reason !== null) {
            return yield* new ThreadHandoffError({
              reason: "refused",
              message: option.reason,
            });
          }

          let targetProjectId: ProjectId | undefined;
          if (!source.isScratch) {
            if (option.projectId !== null) {
              if (input.projectId !== undefined && input.projectId !== option.projectId) {
                return yield* new ThreadHandoffError({
                  reason: "refused",
                  message: "The requested project does not match the linked destination project.",
                });
              }
              targetProjectId = option.projectId;
            } else {
              if (input.projectId === undefined) {
                return yield* new ThreadHandoffError({
                  reason: "project_required",
                  message:
                    "Choose which project on the target environment should receive this thread.",
                });
              }
              const validChoice =
                option.projectChoices?.some((choice) => choice.id === input.projectId) ?? false;
              if (!validChoice) {
                return yield* new ThreadHandoffError({
                  reason: "refused",
                  message: "Selected project is not available on the target environment.",
                });
              }
              targetProjectId = input.projectId;
            }
          }

          let continuationPrompt: string | undefined;
          if (input.turnItemId !== undefined) {
            const requests = yield* store
              .listRequests(thread.id)
              .pipe(Effect.mapError(toInternalError("Could not read handoff request.")));
            const req = requests.find((item) => item.id === input.turnItemId);
            if (req === undefined) {
              return yield* new ThreadHandoffError({
                reason: "not_found",
                message: "That move request no longer exists.",
              });
            }
            if (req.handoffStatus !== "pending") {
              return yield* new ThreadHandoffError({
                reason: "refused",
                message: `That move request is already ${req.handoffStatus}.`,
              });
            }
            continuationPrompt = req.continuationPrompt;
          }

          const handoffId = randomUUID();
          const hasBlockingRun = records.runs.some((run) => isBlockingRunStatus(run.status));
          if (hasBlockingRun) {
            const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString();
            const pendingState: ThreadHandoffState = {
              state: "pending",
              handoffId,
              environmentId: option.environmentId,
              label: option.label,
              ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
              ...(continuationPrompt === undefined ? {} : { continuationPrompt }),
              acceptedAt: nowIso,
            };
            yield* store
              .compareAndSetHandoff({
                threadId: thread.id,
                expected: existingHandoff?.state ?? null,
                handoff: pendingState,
                acceptRequestId: input.turnItemId,
              })
              .pipe(Effect.mapError(toInternalError("Could not queue pending handoff.")));
            return pendingState;
          }

          const departingState: ThreadHandoffState = {
            state: "departing",
            handoffId,
            environmentId: option.environmentId,
            label: option.label,
            ...(targetProjectId === undefined ? {} : { projectId: targetProjectId }),
            ...(continuationPrompt === undefined ? {} : { continuationPrompt }),
          };
          yield* store
            .compareAndSetHandoff({
              threadId: thread.id,
              expected: existingHandoff?.state ?? null,
              handoff: departingState,
              acceptRequestId: input.turnItemId,
            })
            .pipe(Effect.mapError(toInternalError("Could not start departing handoff.")));

          return yield* departLocked(thread.id);
        }),
      );
    },
  );

  const cancel: ThreadHandoff["Service"]["cancel"] = Effect.fn("ThreadHandoff.cancel")(
    function* (input) {
      yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.turnItemId !== undefined) {
            const requests = yield* store
              .listRequests(input.threadId)
              .pipe(Effect.mapError(toInternalError("Could not read handoff requests.")));
            const req = requests.find((item) => item.id === input.turnItemId);
            if (req === undefined) {
              return yield* new ThreadHandoffError({
                reason: "not_found",
                message: "That move request was not found.",
              });
            }
            if (req.handoffStatus === "pending") {
              yield* store
                .upsertRequest({
                  ...req,
                  handoffStatus: "declined",
                  updatedAt: yield* DateTime.now,
                })
                .pipe(Effect.mapError(toInternalError("Could not decline move request.")));
              const records = yield* loadThreadRecordsOrFail(input.threadId).pipe(
                Effect.orElseSucceed(() => null),
              );
              const stillRunning =
                records?.runs.some((run) => isBlockingRunStatus(run.status)) ?? false;
              if (!stillRunning) {
                yield* tellAgent({
                  threadId: input.threadId,
                  commandId: CommandId.makeUnsafe(
                    `command:handoff:${input.threadId}:${req.id}:declined`,
                  ),
                  messageId: MessageId.makeUnsafe(`message:handoff-declined:${req.id}`),
                  text: "The user declined moving this thread to another environment. Continue here.",
                  summary: "Move request declined",
                  outcome: "cancelled",
                });
              }
            }
          }

          const current = yield* store
            .getHandoff(input.threadId)
            .pipe(Effect.mapError(toInternalError("Could not read handoff state.")));
          if (current === null) return;
          if (input.handoffId !== undefined && current.handoffId !== input.handoffId) return;
          if (current.state === "pending" || current.state === "failed") {
            yield* store
              .compareAndSetHandoff({
                threadId: input.threadId,
                expected: current.state,
                handoff: null,
              })
              .pipe(Effect.ignore);
          }
        }),
      );
    },
  );

  const adopt: ThreadHandoff["Service"]["adopt"] = Effect.fn("ThreadHandoff.adopt")(
    function* (input) {
      yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          const adopted = yield* store
            .adoptLinkOrigin(input.threadId)
            .pipe(Effect.mapError(toInternalError("Could not adopt linked thread.")));
          if (!adopted) {
            return yield* new ThreadHandoffError({
              reason: "not_found",
              message: "This thread is not fenced by a remote environment link.",
            });
          }
        }),
      );
    },
  );

  const settle: ThreadHandoff["Service"]["settle"] = Effect.fn("ThreadHandoff.settle")(
    function* (threadId) {
      yield* locks.withLock(threadId, departLocked(threadId)).pipe(Effect.ignore);
    },
  );

  const sweepPending = store.listPendingOrDepartingThreadIds().pipe(
    Effect.flatMap((ids) =>
      Effect.forEach(ids, (threadId) => settle(threadId), { concurrency: 3 }),
    ),
    Effect.ignore,
  );

  const start_: ThreadHandoff["Service"]["start_"] = Effect.fn("ThreadHandoff.start_")(
    function* () {
      const eventFiber = yield* threads.streamDomainEvents.pipe(
        Stream.runForEach((event) => {
          if (event.type === "run.updated" && !isBlockingRunStatus(event.payload.status)) {
            return forkParked(settle(event.threadId));
          }
          return Effect.void;
        }),
        Effect.ignore,
        Effect.forkScoped,
      );

      const sweepFiber = yield* Effect.forever(
        sweepPending.pipe(Effect.andThen(Effect.sleep(SWEEP_INTERVAL))),
      ).pipe(Effect.forkScoped);

      yield* Effect.addFinalizer(() =>
        Effect.all([Fiber.interrupt(eventFiber), Fiber.interrupt(sweepFiber)], {
          discard: true,
        }).pipe(Effect.ignore),
      );
    },
  );

  return ThreadHandoff.of({
    options,
    propose,
    start,
    cancel,
    adopt,
    settle,
    start_,
  });
});

export const layer = Layer.effect(ThreadHandoff, make);
export type { ThreadHandoffState };
export const decodeHandoffError = Schema.decodeUnknownOption(ThreadHandoffError);
