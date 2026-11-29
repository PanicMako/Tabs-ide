import { OrchestratorMcpFailure } from "@tabs/contracts";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { readCaller, readFullAccessCaller } from "../../threadAccess.ts";
import { WORKFLOW_READ_ACTIONS, WorkflowToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`Pass \`${name}\` for this action.`))
    : Effect.succeed(value);
const refused = (error: Workflows.WorkflowError) => invalid(error.message);
const isRead = (action: string) => (WORKFLOW_READ_ACTIONS as readonly string[]).includes(action);

export const layer = WorkflowToolkit.toLayer({
  t3_workflow: (input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.thread !== undefined || scope.client === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "Durable workflow controls require an authenticated client outside a Tabs thread.",
        });
      }
      if (isRead(input.action) || input.action === "hooks") {
        yield* readCaller();
      } else {
        yield* readFullAccessCaller("This credential cannot change workflows.");
      }
      const workflows = Option.getOrElse(
        yield* Effect.serviceOption(Workflows.Workflows),
        () => Workflows.off,
      );
      switch (input.action) {
        case "list":
          return {
            runs: yield* workflows
              .list({
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.tag === undefined ? {} : { tag: input.tag }),
              })
              .pipe(Effect.mapError(refused)),
          };
        case "read": {
          const runId = yield* required(input.runId, "runId");
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
        case "questions": {
          const questions = yield* workflows.questions.pipe(Effect.mapError(refused));
          return {
            questions:
              input.kind === undefined
                ? questions
                : questions.filter((question) => question.kind === input.kind),
          };
        }
        case "hooks":
          return { hooks: yield* workflows.hooks.pipe(Effect.mapError(refused)) };
        case "start": {
          const workflow = yield* required(input.workflow, "workflow");
          const idempotencyKey = yield* required(input.idempotencyKey, "idempotencyKey");
          const { runId } = yield* workflows
            .start(workflow, input.input === undefined ? {} : input.input, { idempotencyKey })
            .pipe(Effect.mapError(refused));
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
        case "signal": {
          const value = yield* required(input.value, "value");
          const byRun = input.runId !== undefined || input.wait !== undefined;
          const byChannel = input.workflow !== undefined || input.channel !== undefined;
          const address =
            byRun && !byChannel && input.runId !== undefined && input.wait !== undefined
              ? { runId: input.runId, wait: input.wait }
              : byChannel && !byRun && input.workflow !== undefined && input.channel !== undefined
                ? { workflow: input.workflow, channel: input.channel }
                : undefined;
          if (address === undefined) {
            return yield* invalid(
              "Address a signal with either runId and wait or workflow and channel.",
            );
          }
          const crypto = yield* Crypto.Crypto;
          const id = input.signalId ?? (yield* crypto.randomUUIDv4.pipe(Effect.orDie));
          return {
            delivery: yield* workflows
              .signal(address, value, {
                id,
                answeredBy: scope.client.label,
                answeredBySession: scope.client.sessionId,
              })
              .pipe(Effect.mapError(refused)),
          };
        }
        case "withdraw": {
          const runId = yield* required(input.runId, "runId");
          const wait = yield* required(input.wait, "wait");
          const withdrawal = yield* workflows
            .withdraw(runId, wait, {
              by: scope.client.label,
              reason: input.reason,
            })
            .pipe(Effect.mapError(refused));
          return { withdrawal, ...(yield* workflows.get(runId).pipe(Effect.mapError(refused))) };
        }
        case "store":
          return {
            entries: yield* workflows.stored(input.key ?? "").pipe(Effect.mapError(refused)),
          };
        case "store_set":
        case "store_delete": {
          const key = yield* required(input.key, "key");
          if (input.action === "store_set") {
            const value = yield* required(input.value, "value");
            yield* workflows.storeSet(key, value).pipe(Effect.mapError(refused));
          } else {
            yield* workflows.storeDelete(key).pipe(Effect.mapError(refused));
          }
          return { entries: yield* workflows.stored(key).pipe(Effect.mapError(refused)) };
        }
        case "resume":
        case "cancel": {
          const runId = yield* required(input.runId, "runId");
          yield* (
            input.action === "resume"
              ? workflows.resume(runId)
              : workflows.cancel(runId, input.reason)
          ).pipe(Effect.mapError(refused));
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }
      }
    }),
});
