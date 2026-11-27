import {
  EnvironmentId,
  PEER_WORKFLOW_INTERRUPT_PATH,
  PEER_WORKFLOW_RESULT_PATH,
  PEER_WORKFLOW_START_PATH,
  PeerWorkflowError,
  PeerWorkflowInterruptResult,
  PeerWorkflowResult,
  PeerWorkflowStartInput,
  PeerWorkflowTurn,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";

import { PeerLinks } from "../peer/PeerLinks.ts";
import { WorkflowAgentError, type WorkflowAgents } from "./WorkflowAgents.ts";

type Service = WorkflowAgents["Service"];

export const make = Effect.gen(function* () {
  const peers = yield* PeerLinks;
  const fetchPeer = yield* FetchHttpClient.Fetch;

  const call = <A>(environment: string, path: string, body: unknown, success: Schema.Decoder<A>) =>
    Effect.gen(function* () {
      const peer = yield* peers.resolve(EnvironmentId.make(environment)).pipe(
        Effect.mapError((error) => ({
          message: error.message,
          retryable: error.reason === "unreachable",
        })),
      );
      if (peer.link.access !== "operate") {
        return yield* Effect.fail({
          message: "This link is read-only. Pair with permission to run agents.",
          retryable: false,
        });
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetchPeer(new URL(path, peer.origin), {
            method: "POST",
            headers: {
              authorization: `Bearer ${Redacted.value(peer.token)}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          }),
        catch: () => ({ message: "The linked environment did not answer.", retryable: true }),
      });
      const result = yield* Effect.tryPromise({
        try: () => response.json() as Promise<unknown>,
        catch: () => ({
          message: `The linked environment returned an invalid response (HTTP ${response.status}).`,
          retryable: response.status >= 500,
        }),
      });
      if (!response.ok) {
        const failure = Schema.decodeUnknownOption(PeerWorkflowError)(result);
        return yield* Effect.fail({
          message:
            failure._tag === "Some"
              ? failure.value.message
              : `The linked environment refused this workflow operation (HTTP ${response.status}).`,
          retryable: response.status === 408 || response.status === 429 || response.status >= 500,
        });
      }
      return yield* Schema.decodeUnknownEffect(success)(result).pipe(
        Effect.mapError(() => ({
          message: "The linked environment returned an unsupported workflow response.",
          retryable: false,
        })),
      );
    }).pipe(
      Effect.retry({
        times: 3,
        while: (error) => error.retryable,
        schedule: Schedule.exponential("1 second"),
      }),
      Effect.mapError(
        ({ message }) =>
          new WorkflowAgentError({ reason: `Environment ${environment}: ${message}` }),
      ),
    );

  const start = Effect.fn("WorkflowAgentLinks.start")(function* (
    input: Parameters<Service["start"]>[0],
    environment: string,
  ) {
    const { key, origin, title, prompt, outputSchema, model, project, thread, issue, launch } =
      input;
    const body = {
      key,
      origin,
      title,
      prompt,
      outputSchema,
      model:
        model === undefined
          ? undefined
          : {
              instanceId: ProviderInstanceId.make(model.instanceId),
              model: model.model,
              ...(model.options === undefined ? {} : { options: model.options }),
            },
      project,
      thread: thread === undefined ? undefined : ThreadId.make(thread),
      issue,
      launch,
    } satisfies PeerWorkflowStartInput;
    const encoded = yield* Schema.encodeEffect(PeerWorkflowStartInput)(body).pipe(
      Effect.mapError(() => new WorkflowAgentError({ reason: "Invalid linked workflow step." })),
    );
    const turn = yield* call(environment, PEER_WORKFLOW_START_PATH, encoded, PeerWorkflowTurn);
    return { ...turn, environment };
  });

  const result = Effect.fn("WorkflowAgentLinks.result")(function* (
    turn: Parameters<Service["result"]>[0],
    environment: string,
  ) {
    const body = { threadId: ThreadId.make(turn.threadId), turnId: RunId.make(turn.turnId) };
    while (true) {
      const result = yield* call(environment, PEER_WORKFLOW_RESULT_PATH, body, PeerWorkflowResult);
      if (result.ending !== "pending") return result;
      yield* Effect.sleep("1 second");
    }
  });

  const interrupt = Effect.fn("WorkflowAgentLinks.interrupt")(function* (
    target: Parameters<Service["interrupt"]>[0],
    environment: string,
  ) {
    if (target.turnId === undefined) return "ended" as const;
    return yield* call(
      environment,
      PEER_WORKFLOW_INTERRUPT_PATH,
      { threadId: ThreadId.make(target.threadId), turnId: RunId.make(target.turnId) },
      PeerWorkflowInterruptResult,
    );
  });

  return { start, result, interrupt };
});
