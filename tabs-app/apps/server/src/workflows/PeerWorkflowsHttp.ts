import {
  EnvironmentHttpApi,
  PeerWorkflowError,
  type AuthSessionId,
  type PeerWorkflowTurn,
  RunId,
  ThreadId,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { failEnvironmentNotFound } from "../auth/http.ts";
import { requirePeerSession } from "../peer/PeerLinksHttp.ts";
import { PeerThreadOwnership } from "../peer/PeerThreadOwnership.ts";
import { workflowAgentId } from "./WorkflowAgentThreads.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";

const storeError = () =>
  new PeerWorkflowError({ message: "Could not record the linked workflow turn." });

export const layer = HttpApiBuilder.group(EnvironmentHttpApi, "peerWorkflows", (handlers) =>
  Effect.gen(function* () {
    const agents = yield* WorkflowAgents;
    const ownership = yield* PeerThreadOwnership;
    const sql = yield* SqlClient.SqlClient;

    const requireOwnedTurn = Effect.fn("PeerWorkflows.requireOwnedTurn")(function* (
      sessionId: AuthSessionId,
      turn: PeerWorkflowTurn,
    ) {
      const [row] = yield* sql<{ allowed: number }>`
        SELECT 1 AS allowed FROM peer_workflow_turns
        WHERE session_id = ${sessionId} AND thread_id = ${turn.threadId} AND turn_id = ${turn.turnId}
      `.pipe(Effect.mapError(storeError));
      if (!row) return yield* failEnvironmentNotFound("thread_not_found");
    });

    return handlers
      .handle("start", ({ payload }) =>
        Effect.gen(function* () {
          const { sessionId } = yield* requirePeerSession("operate");
          const key = JSON.stringify(["peer-workflow", sessionId, payload.key]);
          if (payload.thread !== undefined) {
            const owned = yield* ownership
              .allows(sessionId, payload.thread)
              .pipe(Effect.mapError(storeError));
            if (!owned) return yield* failEnvironmentNotFound("thread_not_found");
          } else if (payload.project !== undefined) {
            yield* ownership
              .grant(sessionId, ThreadId.make(workflowAgentId(key)))
              .pipe(
                Effect.mapError(
                  () => new PeerWorkflowError({ message: "Could not reserve the linked thread." }),
                ),
              );
          }
          const turn = yield* agents
            .start({
              ...payload,
              key,
              environment: undefined,
              outputSchema: payload.outputSchema,
              model: payload.model,
              thread: payload.thread,
              project: payload.project,
            })
            .pipe(Effect.mapError((error) => new PeerWorkflowError({ message: error.reason })));
          yield* sql`
            INSERT INTO peer_workflow_turns (session_id, thread_id, turn_id)
            VALUES (${sessionId}, ${turn.threadId}, ${turn.turnId})
            ON CONFLICT (session_id, thread_id, turn_id) DO NOTHING
          `.pipe(Effect.mapError(storeError));
          return { threadId: ThreadId.make(turn.threadId), turnId: RunId.make(turn.turnId) };
        }),
      )
      .handle("result", ({ payload }) =>
        Effect.gen(function* () {
          const { sessionId } = yield* requirePeerSession("operate");
          yield* requireOwnedTurn(sessionId, payload);
          const result = yield* agents.result(payload).pipe(
            Effect.timeoutOption("12 seconds"),
            Effect.mapError((error) => new PeerWorkflowError({ message: error.reason })),
          );
          return Option.getOrElse(result, () => ({ ending: "pending" as const }));
        }),
      )
      .handle("interrupt", ({ payload }) =>
        Effect.gen(function* () {
          const { sessionId } = yield* requirePeerSession("operate");
          yield* requireOwnedTurn(sessionId, payload);
          return yield* agents
            .interrupt(payload)
            .pipe(Effect.mapError((error) => new PeerWorkflowError({ message: error.reason })));
        }),
      );
  }),
);
