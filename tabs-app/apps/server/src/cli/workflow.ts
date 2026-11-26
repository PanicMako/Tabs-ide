import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  type WorkflowRun,
  type WorkflowRunDetail,
  WorkflowRunStatus,
  WorkflowSignalInput,
  WorkflowsRpcGroup,
  WS_METHODS,
} from "@tabs/contracts";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag, GlobalFlag } from "effect/unstable/cli";
import * as CliError from "effect/unstable/cli/CliError";
import * as RpcClient from "effect/unstable/rpc/RpcClient";
import * as RpcSerialization from "effect/unstable/rpc/RpcSerialization";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { type CliAuthLocationFlags, projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

const makeWorkflowRpc = RpcClient.make(WorkflowsRpcGroup);
type WorkflowRpc = Effect.Success<typeof makeWorkflowRpc>;
type WorkflowAccess = "read" | "operate" | "hooks";

const usageError = (message: string) => new CliError.UserError({ cause: message });
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const printJson = (value: unknown) => Console.log(JSON.stringify(value));
const jsonArgument = (value: string, description: string) =>
  decodeJson(value).pipe(Effect.mapError(() => usageError(`${description} must be valid JSON.`)));

const withWorkflowRpc = Effect.fn("cli.workflow.withRpc")(function* <A, E, R>(
  flags: CliAuthLocationFlags & { readonly json?: boolean },
  access: WorkflowAccess,
  run: (rpc: WorkflowRpc) => Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, flags.json ? Option.some("Error") : logLevel);
  const state = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(state) || state.value.pid <= 0 || !isProcessAlive(state.value.pid)) {
    return yield* usageError(
      `No running Tabs server found for ${config.baseDir}. Start Tabs or run \`tabs serve\`.`,
    );
  }

  const origin = state.value.origin;
  const socketUrl = yield* Effect.try({
    try: () => {
      const url = new URL("/ws", origin);
      switch (url.protocol) {
        case "http:":
          url.protocol = "ws:";
          break;
        case "https:":
          url.protocol = "wss:";
          break;
        default:
          throw new Error("Invalid runtime origin");
      }
      url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
      return url;
    },
    catch: () => usageError("Tabs wrote an invalid server origin to its runtime state."),
  });

  return yield* Effect.gen(function* () {
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* Effect.acquireRelease(
      environmentAuth.issueSession({
        label: "tabs workflow CLI",
        ttl: Duration.minutes(2),
        scopes: [
          AuthOrchestrationReadScope,
          ...(access === "operate" ? [AuthOrchestrationOperateScope] : []),
          ...(access === "hooks" ? [AuthTerminalOperateScope] : []),
        ],
      }),
      ({ sessionId }) =>
        environmentAuth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
    );
    const { ticket } = yield* environmentAuth.issueWebSocketTicket(session);
    socketUrl.searchParams.set("wsTicket", ticket);
    const protocol = Layer.effect(
      RpcClient.Protocol,
      RpcClient.makeProtocolSocket({
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }),
    ).pipe(
      Layer.provide(
        Layer.merge(
          NodeSocket.layerWebSocket(socketUrl.href, { openTimeout: "5 seconds" }),
          RpcSerialization.layerJson,
        ),
      ),
    );
    return yield* makeWorkflowRpc.pipe(Effect.flatMap(run), Effect.provide(protocol));
  }).pipe(
    Effect.scoped,
    Effect.provide(EnvironmentAuth.layerRuntime.pipe(Layer.provide(ServerConfig.layer(config)))),
    Effect.provideService(References.MinimumLogLevel, config.logLevel),
    Effect.timeout("15 seconds"),
    Effect.mapError((error) => {
      if (error instanceof CliError.UserError) return error;
      if (isWorkflowFailure(error) || EnvironmentAuth.isServerAuthInternalError(error)) {
        return usageError(error.message);
      }
      return usageError(`Could not complete the workflow request at ${socketUrl.origin}.`);
    }),
  );
});

const isWorkflowFailure = Schema.is(
  Schema.Struct({
    _tag: Schema.Literals(["WorkflowRequestError", "EnvironmentAuthorizationError"]),
    message: Schema.String,
  }),
);

const runLine = (run: WorkflowRun) =>
  [run.runId, run.status.padEnd(9), run.workflow, run.title, run.detail ?? ""].join("  ").trimEnd();

const printRun = Effect.fn("cli.workflow.printRun")(function* (
  result: WorkflowRunDetail,
  json: boolean,
) {
  if (json) return yield* printJson(result);
  yield* Console.log(runLine(result.run));
  for (const step of result.steps) {
    yield* Console.log(
      `  ${step.status.padEnd(9)}  ${step.kind.padEnd(5)}  ${step.name}${
        step.attempts > 1 ? `  (${step.attempts} tries)` : ""
      }${step.environmentId === null ? "" : `  in ${step.environmentId}`}${
        step.detail === null ? "" : `  ${step.detail}`
      }`,
    );
  }
  if (result.run.result !== null) yield* printJson(result.run.result);
});

const readSnapshot = (rpc: WorkflowRpc) =>
  rpc[WS_METHODS.workflowsSubscribe]({}).pipe(
    Stream.runHead,
    Effect.flatMap((first) => {
      if (Option.isNone(first) || "_tag" in first.value) {
        return Effect.fail(usageError("Tabs did not return a workflow snapshot."));
      }
      return Effect.succeed(first.value);
    }),
  );

const jsonFlag = Flag.boolean("json").pipe(Flag.withDescription("Print machine-readable JSON."));
const runArgument = Argument.string("run").pipe(Argument.withDescription("Run ID."));

const startCommand = Command.make("start", {
  ...projectLocationFlags,
  workflow: Argument.string("workflow").pipe(Argument.withDescription("Workflow name.")),
  input: Flag.string("input").pipe(
    Flag.withDescription("The run's payload as JSON."),
    Flag.withDefault("{}"),
  ),
  key: Flag.string("key").pipe(
    Flag.withDescription("Idempotency key for this run. Reusing it returns the same run."),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Start a workflow run and print it."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (flags.key.trim() === "") return yield* usageError("--key cannot be blank.");
      const input = yield* jsonArgument(flags.input, "--input");
      yield* withWorkflowRpc(flags, "operate", (rpc) =>
        Effect.gen(function* () {
          const { runId } = yield* rpc[WS_METHODS.workflowsStart]({
            workflow: flags.workflow,
            input,
            idempotencyKey: flags.key,
          });
          yield* printRun(yield* rpc[WS_METHODS.workflowsGet]({ runId }), flags.json);
        }),
      );
    }),
  ),
);

const listCommand = Command.make("list", {
  ...projectLocationFlags,
  status: Flag.choice("status", WorkflowRunStatus.literals).pipe(
    Flag.withDescription("Filter by run status. Skipped top-level runs require --status skipped."),
    Flag.optional,
  ),
  tag: Flag.string("tag").pipe(Flag.withDescription("Filter by workflow tag."), Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List recent workflow runs, newest first."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "read", (rpc) =>
      Effect.gen(function* () {
        const runs = yield* rpc[WS_METHODS.workflowsList]({
          ...(Option.isSome(flags.status) ? { status: flags.status.value } : {}),
          ...(Option.isSome(flags.tag) ? { tag: flags.tag.value } : {}),
        });
        const listed = Option.isSome(flags.status)
          ? runs
          : runs.filter((run) => run.status !== "skipped" || run.parentRunId !== null);
        if (flags.json) return yield* printJson(listed);
        for (const run of listed) yield* Console.log(runLine(run));
      }),
    ),
  ),
);

const showCommand = Command.make("show", {
  ...projectLocationFlags,
  run: runArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Show a workflow run and its steps."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "read", (rpc) =>
      rpc[WS_METHODS.workflowsGet]({ runId: flags.run }).pipe(
        Effect.flatMap((result) => printRun(result, flags.json)),
      ),
    ),
  ),
);

const steer = Effect.fn("cli.workflow.steer")(function* (
  rpc: WorkflowRpc,
  action: "resume" | "cancel",
  flags: { readonly run: string; readonly json: boolean; readonly reason?: string },
) {
  const runId = flags.run;
  const before = yield* rpc[WS_METHODS.workflowsGet]({ runId });
  const canAct = action === "resume" ? before.run.status === "paused" : before.run.endedAt === null;
  if (!canAct) {
    yield* Console.error(`Run ${runId} is ${before.run.status}; nothing to ${action}.`);
    return yield* printRun(before, flags.json);
  }
  if (action === "resume") {
    yield* rpc[WS_METHODS.workflowsResume]({ runId });
  } else {
    yield* rpc[WS_METHODS.workflowsCancel]({
      runId,
      ...(flags.reason === undefined ? {} : { reason: flags.reason }),
    });
  }
  yield* printRun(yield* rpc[WS_METHODS.workflowsGet]({ runId }), flags.json);
});

const resumeCommand = Command.make("resume", {
  ...projectLocationFlags,
  run: runArgument,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Run a paused workflow's failed step again."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "operate", (rpc) => steer(rpc, "resume", flags)),
  ),
);

const cancelCommand = Command.make("cancel", {
  ...projectLocationFlags,
  run: runArgument,
  reason: Flag.string("reason").pipe(
    Flag.withDescription("Reason to save with the run."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Cancel a workflow run."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "operate", (rpc) =>
      steer(rpc, "cancel", {
        run: flags.run,
        json: flags.json,
        ...(Option.isSome(flags.reason) ? { reason: flags.reason.value } : {}),
      }),
    ),
  ),
);

const signalCommand = Command.make("signal", {
  ...projectLocationFlags,
  value: Argument.string("value").pipe(
    Argument.withDescription('The value as JSON. Questions take {"choice": ...}.'),
  ),
  run: Flag.string("run").pipe(Flag.withDescription("Run ID. Use with --wait."), Flag.optional),
  wait: Flag.string("wait").pipe(
    Flag.withDescription("Name of the wait or question in the run."),
    Flag.optional,
  ),
  workflow: Flag.string("workflow").pipe(
    Flag.withDescription("Workflow name. Use with --channel."),
    Flag.optional,
  ),
  channel: Flag.string("channel").pipe(
    Flag.withDescription("Channel the workflow waits on."),
    Flag.optional,
  ),
  id: Flag.string("id").pipe(
    Flag.withDescription("Reuse this ID to retry the same signal."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Send a signal to a run or channel, or answer an open question."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const value = yield* jsonArgument(flags.value, "The value");
      const runId = Option.getOrUndefined(flags.run);
      const wait = Option.getOrUndefined(flags.wait);
      const workflow = Option.getOrUndefined(flags.workflow);
      const channel = Option.getOrUndefined(flags.channel);
      const byRun = runId !== undefined || wait !== undefined;
      const byChannel = workflow !== undefined || channel !== undefined;
      if (byRun && byChannel) {
        return yield* usageError("Choose either --run and --wait or --workflow and --channel.");
      }
      const address =
        runId !== undefined && wait !== undefined
          ? { _tag: "run" as const, runId, wait }
          : workflow !== undefined && channel !== undefined
            ? { _tag: "channel" as const, workflow, channel }
            : undefined;
      if (address === undefined) {
        return yield* usageError("Pass both --run and --wait or both --workflow and --channel.");
      }
      const input = yield* Schema.decodeUnknownEffect(WorkflowSignalInput)({
        address,
        value,
        ...(Option.isSome(flags.id) ? { signalId: flags.id.value } : {}),
      }).pipe(Effect.mapError(() => usageError("Signal address and ID must be non-blank.")));
      yield* withWorkflowRpc(flags, "operate", (rpc) =>
        Effect.gen(function* () {
          const delivery = yield* rpc[WS_METHODS.workflowsSignal](input);
          yield* Console.log(
            delivery === "delivered" ? "Delivered." : "Kept until a run waits for it.",
          );
        }),
      );
    }),
  ),
);

const withdrawCommand = Command.make("withdraw", {
  ...projectLocationFlags,
  run: Flag.string("run").pipe(Flag.withDescription("Run ID.")),
  wait: Flag.string("wait").pipe(Flag.withDescription("Name of the question in the run.")),
  reason: Flag.string("reason").pipe(
    Flag.withDescription("Reason to save with the question."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("End an open question as if it timed out so its run can continue."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "operate", (rpc) =>
      Effect.gen(function* () {
        const runId = flags.run.trim();
        const withdrawal = yield* rpc[WS_METHODS.workflowsWithdraw]({
          runId,
          wait: flags.wait,
          ...(Option.isSome(flags.reason) ? { reason: flags.reason.value } : {}),
        });
        if (withdrawal === "not_open") {
          yield* Console.error(`Run ${runId} has no open question "${flags.wait}".`);
        }
        yield* printRun(yield* rpc[WS_METHODS.workflowsGet]({ runId }), flags.json);
      }),
    ),
  ),
);

const questionsCommand = Command.make("questions", {
  ...projectLocationFlags,
  kind: Flag.string("kind").pipe(Flag.withDescription("Filter by question kind."), Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List open workflow questions."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "read", (rpc) =>
      Effect.gen(function* () {
        const { questions } = yield* readSnapshot(rpc);
        const kind = Option.getOrUndefined(flags.kind);
        const listed = kind === undefined ? questions : questions.filter((q) => q.kind === kind);
        if (flags.json) return yield* printJson(listed);
        for (const question of listed) {
          yield* Console.log(
            [question.runId, question.name, question.kind ?? ""].join("  ").trimEnd(),
          );
          yield* printJson(question.request);
        }
      }),
    ),
  ),
);

const hooksCommand = Command.make("hooks", {
  ...projectLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List webhook paths. Each path contains a secret."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "hooks", (rpc) =>
      Effect.gen(function* () {
        const hooks = yield* rpc[WS_METHODS.workflowsHooks]({});
        if (flags.json) return yield* printJson(hooks);
        for (const hook of hooks) {
          yield* Console.log(`${hook.workflow}  ${hook.name}  ${hook.path}`);
        }
      }),
    ),
  ),
);

const storeListCommand = Command.make("list", {
  ...projectLocationFlags,
  prefix: Argument.string("prefix").pipe(
    Argument.withDescription("Only keys that start with this prefix."),
    Argument.withDefault(""),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("List entries in the workflow store."),
  Command.withHandler((flags) =>
    withWorkflowRpc(flags, "read", (rpc) =>
      Effect.gen(function* () {
        const entries = yield* rpc[WS_METHODS.workflowsStoreList]({ prefix: flags.prefix });
        if (flags.json) return yield* printJson(entries);
        for (const entry of entries) {
          yield* Console.log(entry.key);
          yield* printJson(entry.value);
        }
      }),
    ),
  ),
);

const storeKey = Argument.string("key").pipe(
  Argument.withDescription("Key in the workflow store."),
);

const storeSetCommand = Command.make("set", {
  ...projectLocationFlags,
  key: storeKey,
  value: Argument.string("value").pipe(Argument.withDescription("The value as JSON.")),
}).pipe(
  Command.withDescription("Set an entry in the workflow store."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (flags.key.trim() === "") return yield* usageError("The key must be non-blank.");
      const value = yield* jsonArgument(flags.value, "The value");
      yield* withWorkflowRpc(flags, "operate", (rpc) =>
        Effect.gen(function* () {
          yield* rpc[WS_METHODS.workflowsStoreSet]({ key: flags.key, value });
          yield* Console.log(`Set ${flags.key}.`);
        }),
      );
    }),
  ),
);

const storeDeleteCommand = Command.make("delete", {
  ...projectLocationFlags,
  key: storeKey,
}).pipe(
  Command.withDescription("Delete an entry from the workflow store."),
  Command.withHandler((flags) => {
    if (flags.key.trim() === "") return Effect.fail(usageError("The key must be non-blank."));
    return withWorkflowRpc(flags, "operate", (rpc) =>
      Effect.gen(function* () {
        yield* rpc[WS_METHODS.workflowsStoreDelete]({ key: flags.key });
        yield* Console.log(`Deleted ${flags.key}.`);
      }),
    );
  }),
);

const storeCommand = Command.make("store").pipe(
  Command.withDescription("Read and change the data workflows keep between runs."),
  Command.withSubcommands([storeListCommand, storeSetCommand, storeDeleteCommand]),
);

export const workflowCommand = Command.make("workflow").pipe(
  Command.withDescription(
    "Start, inspect, and steer durable workflows on the running Tabs server.",
  ),
  Command.withSubcommands([
    startCommand,
    listCommand,
    showCommand,
    resumeCommand,
    cancelCommand,
    signalCommand,
    withdrawCommand,
    questionsCommand,
    hooksCommand,
    storeCommand,
  ]),
);
